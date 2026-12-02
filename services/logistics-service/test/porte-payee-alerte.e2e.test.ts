import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { createManualConnectivity } from '../../../apps/rider-app/src/offline/connectivity';
import { httpShiftActs } from '../../../apps/rider-app/src/net/shift-acts';
import { httpRiderSession } from '../../../apps/rider-app/src/net/httpRiderSession';

/**
 * ═══ HER DOOR PAYMENT AND A COURSE THAT WILL NOT END IN HER HANDS: THE FOUNDER IS TOLD ═══
 *
 * Two door moments put money the provider confirmed beside a parcel that is
 * not handed over: she paid at the door and then changed her mind, or she
 * paid after the course was already refused home. Custody records each one as
 * a `reconciliation.alert.v1`; this file proves the alert crosses the real
 * wire to the founder's own read, `GET /ops/alertes` on logistics, as ONE row
 * per order however often it is sent — and carries no amount and no name.
 *
 * Both Workers run their shipped bundles side by side (the RETOUR-VIVANT
 * harness): the rider's acts go to custody through the doors the app uses,
 * Shop+'s confirmation of her payment through its own door, and the outcome
 * is asked of logistics' alert book, never of an answer.
 */

const OPS = 'test-ops-porte-payee';
const INTAKE = 'test-intake-porte-payee';
const VERIFY = 'test-verify-porte-payee';
const CUSTODY_OPS = 'test-custody-ops-porte-payee';
const PRODUCE_KEY = 'test-produce-key-porte-payee';
const SHOP_ARM_KEY = 'test-shop-arm-key-porte-payee';
const LIVREE_KEY = 'test-course-livree-key-porte-payee';
const SUPPLIER = 'supplier-porte-payee-1';

const CUSTODY_SCRIPT = join(import.meta.dirname, '..', '..', 'custody-service', 'dist-worker', 'worker.mjs');

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose()));
  live = [];
});

interface Hold {
  custody?: Miniflare;
  logistics?: Miniflare;
}

function spawnCustody(hold: Hold): Miniflare {
  const mf = new Miniflare({
    modules: [{ type: 'ESModule', path: 'custody-worker.mjs', contents: readFileSync(CUSTODY_SCRIPT, 'utf8') }],
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'porte-payee-custody-')),
    serviceBindings: {
      LOGISTICS: (request: Request) => hold.logistics!.dispatchFetch(request.url, request as never) as never,
    },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: CUSTODY_OPS,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SHOP_ARM_SECRET: SHOP_ARM_KEY,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
    },
  });
  live.push(mf);
  hold.custody = mf;
  return mf;
}

function spawnLogistics(hold: Hold): Miniflare {
  const mf = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'porte-payee-logistics-')),
    serviceBindings: {
      CUSTODY: (request: Request) => hold.custody!.dispatchFetch(request.url, request as never) as never,
    },
    bindings: {
      SERA_OPS_SECRET: OPS,
      SERA_INTAKE_SECRET: INTAKE,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
    },
  });
  live.push(mf);
  hold.logistics = mf;
  return mf;
}

type Json = Record<string, unknown>;

async function ops(mf: Miniflare, path: string, body?: unknown): Promise<Json> {
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${OPS}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return (await res.json()) as Json;
}

async function intake(mf: Miniflare, path: string, body: unknown): Promise<Json> {
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${INTAKE}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(res.status, path).toBe(200);
  return (await res.json()) as Json;
}

async function post(mf: Miniflare, host: string, path: string, key: string, body: unknown): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://${host}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Json };
}
const riderCustody = (mf: Miniflare, path: string, code: string, body: unknown) => post(mf, 'custody', path, code, body);

async function custodyOps(custody: Miniflare, path: string): Promise<{ status: number; json: Json }> {
  const res = await custody.dispatchFetch(`http://custody${path}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
  const text = await res.text();
  return { status: res.status, json: (text === '' ? {} : JSON.parse(text)) as Json };
}

function appPorts(mf: Miniflare) {
  const fetchFn = ((url: string, init?: RequestInit) => mf.dispatchFetch(url, init as never)) as never;
  const net = createManualConnectivity('online');
  return { acts: httpShiftActs('http://logistics', net, fetchFn), session: httpRiderSession('http://logistics', net, fetchFn) };
}

const T = '2026-09-17T09:00:00.000Z';
const LOC = { zone: 'Zogona, Ouagadougou', landmark: "À l'échangeur", directions: '', maskedRelay: '' };
const WIN = { start: T, end: '2026-09-17T16:00:00.000Z' };
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };
const DOOR = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR';

/** A door-payment course composed, assigned, accepted, and its pickup code confirmed by the supplier. */
async function courseConfiee(mf: Miniflare, orderId: string, riderId: string, prefix: string): Promise<string> {
  await intake(mf, '/intake/funding', { orderId, status: 'funded', paymentMode: DOOR, asOf: T });
  await intake(mf, '/intake/readiness', { orderId, ready: true, asOf: T, supplierRef: SUPPLIER });
  const composed = await ops(mf, '/ops/task', { command_id: `${prefix}-t`, orderId, location: LOC, window: WIN });
  expect(composed['ok'], JSON.stringify(composed)).toBe(true);
  await ops(mf, '/ops/riders', { riderId, displayName: riderId, phoneAlias: prefix });
  await ops(mf, '/ops/riders/certify', { riderId, certified: true });
  const code = (await ops(mf, '/ops/rider-code/mint', { riderId }))['code'] as string;
  const { acts, session } = appPorts(mf);
  await acts.ackPrivacy(code);
  expect((await acts.startShift(code)).ok).toBe(true);
  const granted = await ops(mf, '/ops/assign', { command_id: `${prefix}-a`, taskId: composed['taskId'], riderId });
  expect(granted['ok'], JSON.stringify(granted)).toBe(true);
  const accepted = await acts.accepterCourse(code, (granted['assignment'] as Json)['assignmentId'] as string);
  expect(accepted.ok, JSON.stringify(accepted)).toBe(true);
  const lu = await session.signIn(code);
  if (!lu.ok) throw new Error('sign-in refused');
  expect(await intake(mf, '/intake/ramassage/verify', { command_id: `${prefix}-ram`, orderId, code: lu.session.assignment?.codeRamassage })).toEqual({ ok: true, verdict: 'confirme' });
  return code;
}

/** Verified, sealed, her code armed by Shop+, on the road, arrived, evidence recorded: at her door. */
async function jusquaLaPorte(custody: Miniflare, logistics: Miniflare, orderId: string, code: string, prefix: string): Promise<void> {
  for (let i = 0; i < 80 && (await custodyOps(custody, `/ops/ledger?orderId=${orderId}`)).status !== 200; i += 1) {
    await new Promise((r) => setTimeout(r, 250));
  }
  const moi = await appPorts(logistics).session.signIn(code);
  if (!moi.ok) throw new Error('sign-in refused');
  const assignment = moi.session.assignment as unknown as Json;
  const sc = assignment['codeScelle'] as string;
  expect((await riderCustody(custody, '/rider/verification', code, {
    orderId, command_id: `${prefix}-v`, presentedPickupCode: assignment['codeVerification'], checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${prefix}`,
  })).status).toBe(200);
  const began = await riderCustody(custody, '/rider/custody/begin', code, { orderId, command_id: `${prefix}-b`, custodySealId: sc, sealPhotoRefs: [] });
  expect(began.status, JSON.stringify(began.json)).toBe(200);
  const chain = began.json['chain'] as Json;
  expect((await post(custody, 'custody', '/produce-shop/secrets/arm', SHOP_ARM_KEY, { orderId, command_id: `${prefix}-arm-drop`, kind: 'buyer_drop_code', secret: `DROP-${prefix}` })).status).toBe(200);
  for (const etape of ['depart', 'arrive'] as const) {
    expect((await riderCustody(custody, `/rider/transit/${etape}`, code, { orderId, command_id: `${prefix}-${etape}` })).status).toBe(200);
  }
  expect((await riderCustody(custody, '/rider/delivery/evidence', code, {
    orderId, command_id: `${prefix}-e`, bundle: { taskId: chain['task_id'], packageId: chain['package_id'], custodySealId: sc, artifacts: [], capturedAt: T },
  })).status).toBe(200);
}

const inspection = (orderId: string, command_id: string, over: Json = {}): Json => ({
  orderId, command_id, inspectionCategory: 'uncategorised_conservative', packageOpened: false, manufacturerSealOpened: false,
  custodySealIntact: true, buyerAccepts: true, startedAt: T, completedAt: T, evidenceBundleId: `eb-door-${orderId}`, ...over,
});

/** Shop+ forwards the provider's confirmation of her door payment. */
const paye = (custody: Miniflare, orderId: string, evt: string) => post(custody, 'custody', '/produce-shop/door-signal', SHOP_ARM_KEY, {
  orderId,
  command_id: `sig-${evt}`,
  event: {
    name: 'payment.door_leg_confirmed.v1',
    envelope: { command_id: evt, correlation_id: `corr-${orderId}`, aggregateVersion: 1, actor: 'shop:commerce-core', serverTime: T, version: '1' },
    payload: { provider: 'sandbox-provider', payment_attempt_id: `payatt-${evt}`, collectRef: `collect-${orderId}`, amount: 11_500, fee: 0, status: 'captured', order_id: orderId, redelivery: 0 },
  },
});

async function alertesDe(logistics: Miniflare, orderId: string): Promise<Json[]> {
  const read = await ops(logistics, '/ops/alertes');
  expect(read['ok']).toBe(true);
  return (read['alertes'] as Json[]).filter((a) => a['orderId'] === orderId);
}

async function attendreAlerte(logistics: Miniflare, id: string, ms = 15_000): Promise<Json> {
  const until = Date.now() + ms;
  let vu: Json[] = [];
  while (Date.now() < until) {
    vu = (await ops(logistics, '/ops/alertes'))['alertes'] as Json[] ?? [];
    const hit = vu.find((a) => a['id'] === id);
    if (hit !== undefined) return hit;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`alert ${id} never reached the founder's read — seen: ${JSON.stringify(vu)}`);
}

/** The alert custody recorded for this order and scenario, as custody holds it. */
async function alerteCustody(custody: Miniflare, orderId: string, scenario: string): Promise<Json[]> {
  const events = (await custodyOps(custody, `/ops/events?orderId=${orderId}`)).json['events'] as Json[];
  return events.filter((e) => e['name'] === 'reconciliation.alert.v1' && (e['payload'] as Json)['scenario'] === scenario);
}

describe('her confirmed door payment beside a parcel not handed over reaches the founder once', () => {
  it('she paid at the door, then changed her mind: ONE « door_paid_then_refused » line on his read, no amount, no name; a resend stays one line', async () => {
    const hold: Hold = {};
    spawnLogistics(hold);
    spawnCustody(hold);
    const logistics = hold.logistics!;
    const custody = hold.custody!;
    const O = 'ord-porte-payee-avis';
    const code = await courseConfiee(logistics, O, 'rider-porte-payee-1', 'ppa');
    await jusquaLaPorte(custody, logistics, O, code, 'ppa');

    expect((await riderCustody(custody, '/rider/door/inspection', code, inspection(O, 'ppa-i'))).json).toEqual({ ok: true, kind: 'accepted' });
    expect(await paye(custody, O, 'evt-ppa')).toEqual({ status: 200, json: { ok: true, duplicate: false } });
    const avis = await riderCustody(custody, '/rider/door/refusal', code, { orderId: O, command_id: 'ppa-r', reasonCode: 'change_of_mind' });
    expect(avis.json, 'a change of mind after her payment is still recorded').toMatchObject({ ok: true, kind: 'window_opened' });

    const id = `door_paid_then_refused:${O}`;
    const ligne = await attendreAlerte(logistics, id);
    const [enregistree] = await alerteCustody(custody, O, 'door_paid_then_refused');
    expect(enregistree, 'custody recorded the alert it sent').toBeDefined();
    expect(enregistree!['payload']).toEqual({ scenario: 'door_paid_then_refused', order_id: O, reason_code: 'change_of_mind' });
    expect(ligne).toEqual({ id, scenario: 'door_paid_then_refused', orderId: O, since: (enregistree!['envelope'] as Json)['serverTime'] });

    // At-least-once: the very event sent again, and the rider's act sent again.
    expect(await post(logistics, 'logistics', '/produce/alerte', LIVREE_KEY, enregistree)).toEqual({ status: 200, json: { ok: true, duplicate: true } });
    expect((await riderCustody(custody, '/rider/door/refusal', code, { orderId: O, command_id: 'ppa-r', reasonCode: 'change_of_mind' })).status).toBe(200);
    await new Promise((r) => setTimeout(r, 2_500));
    expect(await alerteCustody(custody, O, 'door_paid_then_refused')).toHaveLength(1);
    expect(await alertesDe(logistics, O), 'one line for one cause').toEqual([ligne]);
    expect(JSON.stringify(ligne)).not.toMatch(/11.?500|amount|montant|rider-porte-payee/);
  }, 90_000);

  it('the course was already refused home, then her payment is confirmed: ONE « door_paid_but_course_refused » line on his read; Shop+ sending it again stays one line', async () => {
    const hold: Hold = {};
    spawnLogistics(hold);
    spawnCustody(hold);
    const logistics = hold.logistics!;
    const custody = hold.custody!;
    const O = 'ord-porte-payee-refusee';
    const code = await courseConfiee(logistics, O, 'rider-porte-payee-2', 'ppr');
    await jusquaLaPorte(custody, logistics, O, code, 'ppr');

    const probleme = await riderCustody(custody, '/rider/door/inspection', code, inspection(O, 'ppr-i', { buyerAccepts: false, refusalColumn: 'valid' }));
    expect(probleme.json).toMatchObject({ ok: true, kind: 'valid_rejection' });
    expect(await paye(custody, O, 'evt-ppr')).toEqual({ status: 409, json: { ok: false, reason: 'door_signal_course_settled' } });

    const id = `door_paid_but_course_refused:${O}`;
    const ligne = await attendreAlerte(logistics, id);
    const [enregistree] = await alerteCustody(custody, O, 'door_paid_but_course_refused');
    expect(enregistree, 'custody recorded the alert it sent').toBeDefined();
    expect(ligne).toEqual({ id, scenario: 'door_paid_but_course_refused', orderId: O, since: (enregistree!['envelope'] as Json)['serverTime'] });

    expect(await paye(custody, O, 'evt-ppr'), 'Shop+ carries it again').toMatchObject({ status: 409, json: { ok: false, reason: 'door_signal_course_settled' } });
    expect(await post(logistics, 'logistics', '/produce/alerte', LIVREE_KEY, enregistree)).toEqual({ status: 200, json: { ok: true, duplicate: true } });
    await new Promise((r) => setTimeout(r, 2_500));
    expect(await alertesDe(logistics, O), 'one line for one cause').toEqual([ligne]);
    expect(JSON.stringify(ligne)).not.toMatch(/11.?500|amount|montant|fee|rider-porte-payee/);
  }, 90_000);

  it('read strictly: an unknown reason, fault or key, or a missing fee mark, is the one 400 and stores nothing; « unknown » is a fault custody may write', async () => {
    const hold: Hold = {};
    const logistics = spawnLogistics(hold);
    const O = 'ord-porte-payee-strict';
    const produce = (body: unknown) => post(logistics, 'logistics', '/produce/alerte', LIVREE_KEY, body);
    const evenement = (scenario: string, payload: Json): Json => ({
      name: 'reconciliation.alert.v1',
      envelope: { command_id: `strict-${scenario}`, correlation_id: `corr-${O}`, aggregateVersion: 3, actor: 'custody-service:e1', serverTime: T, version: '1' },
      payload: { scenario, order_id: O, ...payload },
    });
    const illisibles: [string, Json][] = [
      ['a reason other than her change of mind', evenement('door_paid_then_refused', { reason_code: 'fraud' })],
      ['no reason', evenement('door_paid_then_refused', {})],
      ['an amount beside her change of mind', evenement('door_paid_then_refused', { reason_code: 'change_of_mind', amount: 11_500 })],
      ['a fault outside the canon', evenement('door_paid_but_course_refused', { fault_class: 'nobody', fee_retained: false })],
      ['a fee mark that is not yes or no', evenement('door_paid_but_course_refused', { fault_class: 'seller', fee_retained: 'oui' })],
      ['no fee mark', evenement('door_paid_but_course_refused', { fault_class: 'seller' })],
      ['an amount on a settled course', evenement('door_paid_but_course_refused', { fault_class: 'seller', fee_retained: false, amount: 11_500 })],
    ];
    for (const [nom, body] of illisibles) {
      expect(await produce(body), nom).toEqual({ status: 400, json: { ok: false, reason: 'malformed' } });
    }
    expect(await alertesDe(logistics, O), 'an unreadable body stores nothing').toEqual([]);

    expect(await produce(evenement('door_paid_but_course_refused', { fault_class: 'unknown', fee_retained: false }))).toEqual({ status: 200, json: { ok: true, duplicate: false } });
    expect(await produce(evenement('door_paid_then_refused', { reason_code: 'change_of_mind' }))).toEqual({ status: 200, json: { ok: true, duplicate: false } });
    expect(await alertesDe(logistics, O)).toEqual(expect.arrayContaining([
      { id: `door_paid_but_course_refused:${O}`, scenario: 'door_paid_but_course_refused', orderId: O, since: T },
      { id: `door_paid_then_refused:${O}`, scenario: 'door_paid_then_refused', orderId: O, since: T },
    ]));
    expect(await alertesDe(logistics, O)).toHaveLength(2);
  }, 60_000);
});
