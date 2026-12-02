import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { DeliveryRefusedEventSchema, PackageLostEventSchema } from '@platform/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { objetCustody } from './objet-custody';
import { createManualConnectivity } from '../../../apps/rider-app/src/offline/connectivity';
import { httpShiftActs } from '../../../apps/rider-app/src/net/shift-acts';
import { httpRiderSession } from '../../../apps/rider-app/src/net/httpRiderSession';
import { httpCourses } from '../../../apps/dispatch-console/src/courses-port';

/**
 * ═══ « RENVOYER AU VENDEUR » FINISHES FOR EVERY ARTICLE STILL WITH THE
 * RIDER, AND « COLIS PERDU » DECLARES WHAT HE STILL HOLDS — REAL AGAINST REAL ═══
 *
 * Sera-Build-Spec §6.5 (« dispatcher applies retry/reschedule/return/incident;
 * custody stays with courier/hub until a supplier two-key return handoff +
 * inspection; no generic failed terminal; package never unowned ») and SE3
 * (COLIS-FOURNISSEUR-1: « each order keeps its own custody file, its own
 * inspection at the door and its own drop »). Founder rulings: the
 * dispatcher's return on a rescheduled course sends it home with no fee
 * (REPROGRAMMATION-2, 2026-09-17); on a half-finished package, « Articles
 * already delivered or already going home keep their road. The rest go home
 * or are declared lost, and the rider's course can close. » (2026-12-01).
 *
 * Two Miniflares run the shipped bundles, each behind the other's binding;
 * the founder acts through the console's OWN port (or the ops door it calls),
 * the rider through the app's own ports and the custody rider door:
 *
 *   console  ──/ops/retour/decider · /ops/reprogrammer · /ops/colis/perdu──▶ logistics ──/produce/*──▶ custody
 *   custody  ──/produce/reprogrammation · retour-ouvert · course-livree · course-retournee──▶ logistics
 *   custody  ──delivery.refused.v1 · package.lost.v1──▶ Shop+ recorder
 *
 * Asked of custody's LEDGER (current custodian, events, claims), logistics'
 * book (`/rider/moi`, the board, its settled answers) and what reached Shop+ —
 * never of one answer alone.
 *
 * THE BINDING between the two Workers forwards every call to the REAL custody
 * and records it (path, order, status). The test may make ONE call fail: cut
 * before custody is reached (a 503, custody untouched), or lost after custody
 * answered (the request applied, the answer thrown away). Nothing answers in
 * custody's place. Custody's own wires to logistics go straight through,
 * except one path the test may hold back (503, as an unreachable logistics
 * answers): custody keeps the row and sends it again later. What logistics
 * answered each wire that reached it is recorded, never altered.
 *
 * THE SHOP+ STAND-IN is a recorder, certified to Shop+'s real
 * `/fulfillment/progress` on what custody can observe: an unknown key is the
 * one 401 `{error:'unauthorized'}`; a fact with Séra's key is
 * `200 {ok:true, status:'recorded'}`. It judges no shape: the shape of what
 * left custody is asserted here against the canon schemas.
 */

const OPS = 'test-ops-renvoi';
const INTAKE = 'test-intake-renvoi';
const VERIFY = 'test-verify-renvoi';
const CUSTODY_OPS = 'test-custody-ops-renvoi';
const PRODUCE_KEY = 'test-produce-key-renvoi';
const SHOP_ARM_KEY = 'test-shop-arm-key-renvoi';
const LIVREE_KEY = 'test-course-livree-key-renvoi';
const SERA_PROGRESS = 'test-sera-progress-renvoi';
const SUPPLIER = 'supplier-renvoi-1';
const DOOR = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR';

const CUSTODY_SCRIPT = join(import.meta.dirname, '..', '..', 'custody-service', 'dist-worker', 'worker.mjs');

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose()));
  live = [];
});

type Json = Record<string, unknown>;

interface Hold {
  custody?: Miniflare;
  logistics?: Miniflare;
  /** Every fact custody sent to Shop+'s progress door. */
  shop: Json[];
  /** Every message custody sent to Shop+'s transit door (the rider's road). */
  transit: Json[];
  /** Every call logistics made to custody: path, order, custody's status. */
  relais: { path: string; orderId: string; status: number }[];
  /** ONE call cut before custody is reached. */
  coupure?: { path: string; orderId: string };
  /** ONE call applied by custody whose answer never comes back. */
  reponsePerdue?: { path: string; orderId?: string };
  /** Custody's wire on this path does not reach logistics while set. */
  retenu?: string;
  /** Every custody wire that reached logistics, with logistics' answer. */
  cables: { path: string; orderId: string; json: Json }[];
}

/**
 * Shop+'s two doors Séra writes to. `/fulfillment/transit` answers as the
 * storefront Worker does (shop-plus services/storefront-service/worker/
 * index.ts from l.1439): the body is exactly {orderId, stage: en_route|
 * arrivee, asOf (a date)} — another key is 400 `unknown_field`, any other
 * shape 400 `malformed` — and an order Shop+ knows is recorded (200).
 */
async function shopRecorder(hold: Hold, request: Request): Promise<Response> {
  if (request.headers.get('Authorization') !== `Bearer ${SERA_PROGRESS}`) return Response.json({ error: 'unauthorized' }, { status: 401 });
  const path = new URL(request.url).pathname;
  if (path === '/fulfillment/transit') {
    const body = (await request.json().catch(() => null)) as unknown;
    if (body === null || typeof body !== 'object' || Array.isArray(body)) return Response.json({ ok: false, reason: 'malformed' }, { status: 400 });
    const b = body as Json;
    const extra = Object.keys(b).find((k) => k !== 'orderId' && k !== 'stage' && k !== 'asOf');
    if (extra !== undefined) return Response.json({ ok: false, reason: 'unknown_field', field: extra }, { status: 400 });
    if (typeof b['orderId'] !== 'string' || b['orderId'] === '' || (b['stage'] !== 'en_route' && b['stage'] !== 'arrivee')
      || typeof b['asOf'] !== 'string' || Number.isNaN(Date.parse(b['asOf']))) {
      return Response.json({ ok: false, reason: 'malformed' }, { status: 400 });
    }
    hold.transit.push(b);
    return Response.json({ ok: true, status: 'recorded' });
  }
  if (path !== '/fulfillment/progress') return Response.json({ ok: false, reason: 'not_found' }, { status: 404 });
  hold.shop.push((await request.json()) as Json);
  return Response.json({ ok: true, status: 'recorded' });
}

function both(): { logistics: Miniflare; custody: Miniflare; hold: Hold } {
  const hold: Hold = { shop: [], transit: [], relais: [], cables: [] };
  hold.custody = new Miniflare({
    modules: [{ type: 'ESModule', path: 'custody-worker.mjs', contents: readFileSync(CUSTODY_SCRIPT, 'utf8') }],
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'renvoi-custody-')),
    serviceBindings: {
      LOGISTICS: (async (request: Request) => {
        const path = new URL(request.url).pathname;
        if (hold.retenu !== undefined && path === hold.retenu) return Response.json({ ok: false, reason: 'unavailable' }, { status: 503 });
        const body = (await request.clone().json().catch(() => null)) as Json | null;
        const res = await hold.logistics!.dispatchFetch(request.url, request as never);
        hold.cables.push({ path, orderId: String(body?.['orderId'] ?? ''), json: (await res.clone().json().catch(() => null)) as Json });
        return res;
      }) as never,
      SHOP_PROGRESS: ((request: Request) => shopRecorder(hold, request)) as never,
    },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: CUSTODY_OPS,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SHOP_ARM_SECRET: SHOP_ARM_KEY,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
      SHOP_PROGRESS_SECRET: SERA_PROGRESS,
    },
  } as never);
  live.push(hold.custody);
  hold.logistics = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'renvoi-logistics-')),
    serviceBindings: {
      CUSTODY: (async (request: Request) => {
        const url = new URL(request.url);
        const body = request.method === 'POST' ? ((await request.clone().json().catch(() => null)) as Json | null) : null;
        const orderId = String(body?.['orderId'] ?? url.searchParams.get('orderId') ?? '');
        const coupure = hold.coupure;
        if (coupure !== undefined && coupure.path === url.pathname && coupure.orderId === orderId) {
          hold.coupure = undefined;
          hold.relais.push({ path: url.pathname, orderId, status: 503 });
          return Response.json({ ok: false, reason: 'unavailable' }, { status: 503 });
        }
        const res = await hold.custody!.dispatchFetch(request.url, request as never);
        hold.relais.push({ path: url.pathname, orderId, status: res.status });
        const perdue = hold.reponsePerdue;
        if (perdue !== undefined && perdue.path === url.pathname && (perdue.orderId === undefined || perdue.orderId === orderId)) {
          hold.reponsePerdue = undefined;
          await res.text();
          throw new Error('connection lost after custody answered');
        }
        return res;
      }) as never,
    },
    bindings: {
      SERA_OPS_SECRET: OPS,
      SERA_INTAKE_SECRET: INTAKE,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
    },
  });
  live.push(hold.logistics);
  return { logistics: hold.logistics, custody: hold.custody, hold };
}

async function ops(mf: Miniflare, path: string, body?: unknown): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${OPS}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

async function intake(mf: Miniflare, path: string, body: unknown): Promise<Json> {
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${INTAKE}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as Json;
  expect(res.status, `${path}: ${JSON.stringify(json)}`).toBe(200);
  return json;
}

async function riderCustody(mf: Miniflare, path: string, code: string, body: unknown): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://custody${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${code}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

async function custodyOps(mf: Miniflare, path: string, body?: unknown): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://custody/ops${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${CUSTODY_OPS}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

async function produceDoor(mf: Miniflare, path: string, body: unknown): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
    method: 'POST', headers: { Authorization: `Bearer ${LIVREE_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

const custodian = async (custody: Miniflare, orderId: string): Promise<unknown> =>
  (await custodyOps(custody, `/ledger?orderId=${orderId}`)).json['currentCustodian'];
const events = async (custody: Miniflare, orderId: string): Promise<{ name: string; payload: Json }[]> =>
  (await custodyOps(custody, `/events?orderId=${orderId}`)).json['events'] as { name: string; payload: Json }[];
const claims = async (custody: Miniflare, orderId: string): Promise<unknown> =>
  (await custodyOps(custody, `/liability-claims?orderId=${orderId}`)).json['claims'];
const ladder = async (custody: Miniflare, orderId: string): Promise<unknown> =>
  (await objetCustody(custody, 'POST', '/wires/reviver', { orderId })).json['ladder'];

function appPorts(mf: Miniflare) {
  const fetchFn = ((url: string, init?: RequestInit) => mf.dispatchFetch(url, init as never)) as never;
  const net = createManualConnectivity('online');
  return { acts: httpShiftActs('http://logistics', net, fetchFn), session: httpRiderSession('http://logistics', net, fetchFn) };
}

/** The dispatch console's OWN port. */
function desk(mf: Miniflare) {
  const fetchFn = ((url: string, init?: RequestInit) => mf.dispatchFetch(url, init as never)) as never;
  return httpCourses('http://logistics', OPS, fetchFn);
}

async function moi(mf: Miniflare, code: string): Promise<Json | null> {
  const res = await mf.dispatchFetch('http://logistics/rider/moi', { headers: { Authorization: `Bearer ${code}` } });
  expect(res.status).toBe(200);
  return ((await res.json()) as { rider: Json }).rider['assignment'] as Json | null;
}

async function attendre<T>(lire: () => Promise<T>, fini: (v: T) => boolean, pourquoi: string, maxMs = 30_000): Promise<T> {
  let v: T = await lire();
  for (let i = 0; i < maxMs / 250 && !fini(v); i += 1) {
    await new Promise((r) => setTimeout(r, 250));
    v = await lire();
  }
  if (!fini(v)) throw new Error(`${pourquoi} — last: ${JSON.stringify(v)}`);
  return v;
}

const T = '2026-12-01T09:00:00.000Z';
const LOC = { zone: 'Zogona, Ouagadougou', landmark: "À l'échangeur", directions: '', maskedRelay: '' };
const WIN = { start: T, end: '2026-12-01T16:00:00.000Z' };
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };
const plus16 = (): string => new Date(Date.now() + 16 * 60_000).toISOString();
const futur = () => ({ start: new Date(Date.now() + 3_600_000).toISOString(), end: new Date(Date.now() + 7_200_000).toISOString() });
const etats = (a: Json | null): unknown[] => ((a?.['colis'] as { articles: Json[] } | null | undefined)?.articles ?? []).map((x) => x['etat']);

/** One course of the given articles (a package when several), accepted, the stall's code confirmed. */
async function confie(logistics: Miniflare, orderIds: string[], riderId: string, prefix: string, mode = 'FULL_PREPAY') {
  const colis = orderIds.length > 1 ? { package: { packageId: `col-${prefix}`, orderIds } } : {};
  for (const o of orderIds) {
    await intake(logistics, '/intake/funding', { orderId: o, status: 'funded', paymentMode: mode, asOf: T, ...colis });
    await intake(logistics, '/intake/readiness', { orderId: o, ready: true, asOf: T, supplierRef: SUPPLIER });
  }
  const composed = await ops(logistics, '/ops/task', {
    command_id: `${prefix}-t`, orderId: orderIds[0], location: LOC, window: WIN,
    ...(orderIds.length > 1 ? { articles: orderIds.map((o, i) => ({ orderId: o, libelle: `Article ${i + 1}` })) } : {}),
  });
  expect(composed.status, JSON.stringify(composed.json)).toBe(200);
  await ops(logistics, '/ops/riders', { riderId, displayName: `Boss ${prefix}`, phoneAlias: prefix });
  await ops(logistics, '/ops/riders/certify', { riderId, certified: true });
  const code = (await ops(logistics, '/ops/rider-code/mint', { riderId })).json['code'] as string;
  const { acts, session } = appPorts(logistics);
  await acts.ackPrivacy(code);
  expect((await acts.startShift(code)).ok).toBe(true);
  const granted = await ops(logistics, '/ops/assign', { command_id: `${prefix}-a`, taskId: composed.json['taskId'], riderId });
  expect(granted.json['ok'], JSON.stringify(granted.json)).toBe(true);
  const assignmentId = (granted.json['assignment'] as Json)['assignmentId'] as string;
  expect((await acts.accepterCourse(code, assignmentId)).ok).toBe(true);
  const lu = await session.signIn(code);
  if (!lu.ok) throw new Error('sign-in refused');
  expect(await intake(logistics, '/intake/ramassage/verify', { command_id: `${prefix}-ram`, orderId: orderIds[0], code: lu.session.assignment?.codeRamassage }))
    .toEqual({ ok: true, verdict: 'confirme' });
  return { code, assignmentId, taskId: composed.json['taskId'] as string };
}

/** Verified at the stall, sealed, the buyer's code armed by Shop+, the door evidence recorded — every article. */
async function aLaPorte(custody: Miniflare, logistics: Miniflare, orderIds: string[], code: string, prefix: string) {
  for (const o of orderIds) await attendre(async () => (await custodyOps(custody, `/ledger?orderId=${o}`)).status, (s) => s === 200, `chain ${o}`);
  const signed = await appPorts(logistics).session.signIn(code);
  if (!signed.ok) throw new Error('sign-in refused');
  const a = signed.session.assignment!;
  for (const o of orderIds) {
    const v = await riderCustody(custody, '/rider/verification', code, { orderId: o, command_id: `${prefix}-v-${o}`, presentedPickupCode: a.codeVerification, checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${o}` });
    expect(v.json, `verification ${o}`).toMatchObject({ ok: true, kind: 'accepted' });
    const b = await riderCustody(custody, '/rider/custody/begin', code, { orderId: o, command_id: `${prefix}-b-${o}`, custodySealId: a.codeScelle, sealPhotoRefs: [] });
    expect(b.status, JSON.stringify(b.json)).toBe(200);
    const chain = b.json['chain'] as Json;
    const armed = await custody.dispatchFetch('http://custody/produce-shop/secrets/arm', {
      method: 'POST', headers: { Authorization: `Bearer ${SHOP_ARM_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId: o, command_id: `${prefix}-arm-${o}`, kind: 'buyer_drop_code', secret: `DROP-${prefix}` }),
    });
    expect(armed.status).toBe(200);
    await armed.text();
    // On the road, then at her door: every door act comes after the arrival.
    for (const etape of ['depart', 'arrive'] as const) {
      expect((await riderCustody(custody, `/rider/transit/${etape}`, code, { orderId: o, command_id: `${prefix}-${etape}-${o}` })).status).toBe(200);
    }
    const e = await riderCustody(custody, '/rider/delivery/evidence', code, {
      orderId: o, command_id: `${prefix}-e-${o}`,
      bundle: { taskId: chain['task_id'], packageId: chain['package_id'], custodySealId: a.codeScelle, artifacts: [], capturedAt: T },
    });
    expect(e.status, JSON.stringify(e.json)).toBe(200);
  }
  for (const o of orderIds) expect(await custodian(custody, o), o).toMatch(/^courier:/);
  return { scelleRetour: a.codeScelleRetour as string, drop: `DROP-${prefix}` };
}

const inspection = (orderId: string, command_id: string, accepte: boolean) => ({
  orderId, command_id, inspectionCategory: 'uncategorised_conservative', packageOpened: false, manufacturerSealOpened: false,
  custodySealIntact: true, buyerAccepts: accepte, ...(accepte ? {} : { refusalColumn: 'valid' }), startedAt: T, completedAt: T,
  evidenceBundleId: `sans-photo-porte-${orderId}`,
});

/** The buyer is absent at the door: every article's window, expired by custody's clock into `reschedule`, the course on the desk. */
async function absente(custody: Miniflare, logistics: Miniflare, orderIds: string[], code: string, prefix: string, reasonCode = 'honest_absence') {
  for (const o of orderIds) {
    const r = await riderCustody(custody, '/rider/door/refusal', code, { orderId: o, command_id: `${prefix}-ref-${o}`, reasonCode });
    expect(r.json, `refusal ${o}`).toMatchObject({ ok: true, kind: 'window_opened' });
  }
  for (const o of orderIds) {
    const x = await objetCustody(custody, 'POST', '/door/expire', { orderId: o, command_id: `${prefix}-exp-${o}`, at: plus16() });
    expect(x.json['outcome'], `expiry ${o}`).toMatchObject({ family: 'reschedule' });
  }
  await attendre(() => desk(logistics).reprogrammations(), (a) => a.kind === 'ok' && a.value.some((r) => r.orderId === orderIds[0]), 'the reschedule never reached the desk');
}

/** She keeps this article and gives her code: custody hands it over, logistics hears it. */
async function remise(custody: Miniflare, logistics: Miniflare, code: string, orderId: string, drop: string, prefix: string) {
  expect((await riderCustody(custody, '/rider/door/inspection', code, inspection(orderId, `${prefix}-i-${orderId}`, true))).json).toMatchObject({ ok: true, kind: 'accepted' });
  const d = await riderCustody(custody, '/rider/delivery/drop', code, { orderId, command_id: `${prefix}-d-${orderId}`, dropCode: drop });
  expect(d.json, `drop ${orderId}`).toMatchObject({ ok: true, status: 'custody_with_customer' });
  await attendre(() => produceDoor(logistics, '/produce/course-livree', { command_id: `${prefix}-probe-${orderId}`, orderId, at: T }), (r) => r.json['status'] === 'deja_livree', `course-livree(${orderId}) never settled`);
}

/** Her valid refusal of this article at the door, re-sealed for home; logistics hears the bag open. */
async function refusValable(custody: Miniflare, logistics: Miniflare, code: string, orderId: string, scelleRetour: string, prefix: string) {
  expect((await riderCustody(custody, '/rider/door/inspection', code, inspection(orderId, `${prefix}-i-${orderId}`, false))).json).toMatchObject({ ok: true, kind: 'valid_rejection' });
  expect((await riderCustody(custody, '/rider/return/open', code, { orderId, command_id: `${prefix}-ro-${orderId}`, returnSealId: scelleRetour })).json).toMatchObject({ ok: true, kind: 'return_opened' });
  await attendre(() => moi(logistics, code), (a) => typeof a?.['codeRetour'] === 'string', 'the return bag never reached logistics');
}

/** The supplier confirms the rider's code; both keys hand every listed article back. */
async function chezLeVendeur(custody: Miniflare, logistics: Miniflare, code: string, orderIds: string[], prefix: string) {
  const ouvert = await attendre(() => moi(logistics, code), (a) => typeof a?.['codeRetour'] === 'string', 'no rider key');
  const verdict = await intake(logistics, '/intake/retour/verify', { command_id: `${prefix}-sv`, orderId: orderIds[0], code: ouvert!['codeRetour'] });
  expect(verdict).toMatchObject({ ok: true, verdict: 'confirme' });
  expect([...(verdict['orderIds'] as string[])].sort()).toEqual([...orderIds].sort());
  const cles = await attendre(() => moi(logistics, code), (a) => typeof a?.['codeRetourFournisseur'] === 'string', 'the seller key never released');
  for (const o of orderIds) {
    const home = await attendre(
      () => riderCustody(custody, '/rider/return/handover', code, { orderId: o, command_id: `${prefix}-ho-${o}-${Date.now()}`, sellerKey: cles!['codeRetourFournisseur'], riderKey: cles!['codeRetour'] }),
      (r) => r.json['kind'] === 'returned_to_supplier',
      `the two keys never handed ${o} back`,
    );
    expect(home.status).toBe(200);
    expect(await custodian(custody, o)).toBe(`seller:${SUPPLIER}`);
  }
}

const decider = (logistics: Miniflare, orderId: string, commandId: string) => ops(logistics, '/ops/retour/decider', { command_id: commandId, orderId });
const relaisVers = (hold: Hold, path: string) => hold.relais.filter((r) => r.path === path).map((r) => r.orderId);
const refusPour = (hold: Hold, orderId: string) =>
  hold.shop.filter((e) => e['name'] === 'delivery.refused.v1' && (e['payload'] as Json)['order_id'] === orderId);

describe('the dispatcher\'s return after a payment-provider failure opens on the rider\'s road', () => {
  it('pay at the door, her payment fails at the provider, the window passes, the founder sends it home → the return opens with no fee and the provider\'s fault on the record → the supplier\'s two keys → custody with the seller → the rider ends his shift', async () => {
    const { logistics, custody, hold } = both();
    const O = 'ord-renvoi-fournisseur';
    const RIDER = 'rider-renvoi-fournisseur';
    const { code } = await confie(logistics, [O], RIDER, 'rf', DOOR);
    const { scelleRetour } = await aLaPorte(custody, logistics, [O], code, 'rf');
    expect((await riderCustody(custody, '/rider/door/inspection', code, inspection(O, 'rf-i', true))).json).toMatchObject({ ok: true, kind: 'accepted' });
    await absente(custody, logistics, [O], code, 'rf', 'provider_failure');

    const decided = await desk(logistics).renvoyer(O, 'cmd-rf-1');
    expect(decided.kind, JSON.stringify(decided)).toBe('ok');
    expect((await moi(logistics, code))?.['retourDecideAt']).toEqual(expect.any(String));

    const opened = await riderCustody(custody, '/rider/return/open', code, { orderId: O, command_id: 'rf-ro', returnSealId: scelleRetour });
    expect(opened, `the rider opens the return the founder decided: ${JSON.stringify(opened)}`).toMatchObject({ status: 200, json: { ok: true, kind: 'return_opened' } });
    const refus = (await events(custody, O)).find((e) => e.name === 'delivery.refused.v1');
    expect(refus?.payload).toEqual({ order_id: O, task_id: expect.any(String), family: 'return', reason_code: 'provider_failure', fault_class: 'payment_provider', fee_retained: false });

    await chezLeVendeur(custody, logistics, code, [O], 'rf');
    await attendre(() => moi(logistics, code), (a) => a === null, 'the course never closed');
    expect((await appPorts(logistics).acts.endShift(code)).ok).toBe(true);
    const sent = await attendre(async () => refusPour(hold, O), (l) => l.length >= 1, 'Shop+ never heard the refusal');
    expect(DeliveryRefusedEventSchema.safeParse(sent[0]).success).toBe(true);
    expect(sent[0]!['payload']).toMatchObject({ fault_class: 'payment_provider', fee_retained: false });
  }, 120_000);
});

describe('« Renvoyer au vendeur » on a package decides each article still with the rider', () => {
  it('both articles rescheduled, she then takes A at the door; the founder sends the rest home → A is never asked, B is decided, the rider\'s session carries it, B reaches the seller, A stays hers, the course closes, Shop+ hears B\'s refusal', async () => {
    const { logistics, custody, hold } = both();
    const A = 'ord-renvoi-pa';
    const B = 'ord-renvoi-pb';
    const RIDER = 'rider-renvoi-p';
    const { code, assignmentId } = await confie(logistics, [A, B], RIDER, 'rp');
    const { scelleRetour, drop } = await aLaPorte(custody, logistics, [A, B], code, 'rp');
    await absente(custody, logistics, [A, B], code, 'rp');
    await remise(custody, logistics, code, A, drop, 'rp');
    expect(etats(await moi(logistics, code))).toEqual(['livree', 'en_cours']);

    const answer = await decider(logistics, A, 'cmd-rp-1');
    expect(answer, `the decision lands on what is still with the rider: ${JSON.stringify(answer)}`).toMatchObject({
      status: 200, json: { ok: true, status: 'retour_decide', renvoyes: [B], termines: [{ orderId: A, fin: 'livree' }] },
    });
    expect(relaisVers(hold, '/produce/return/apply'), 'a delivered article is never asked to go home').toEqual([B]);
    expect(await ladder(custody, B)).toBe('return');
    expect((await moi(logistics, code))?.['retourDecideAt']).toBe(answer.json['decideAt']);

    expect((await riderCustody(custody, '/rider/return/open', code, { orderId: B, command_id: 'rp-ro-b', returnSealId: scelleRetour })).json).toMatchObject({ ok: true, kind: 'return_opened' });
    await chezLeVendeur(custody, logistics, code, [B], 'rp');
    expect(await custodian(custody, A)).toBe('customer');
    await attendre(() => moi(logistics, code), (a) => a === null, 'the package course never closed');
    expect((await ops(logistics, '/ops/board')).json['board']).not.toMatchObject({ assignments: expect.arrayContaining([expect.objectContaining({ assignmentId })]) });
    expect((await produceDoor(logistics, '/produce/course-retournee', { command_id: 'rp-probe-b', orderId: B, at: T })).json).toEqual({ ok: true, status: 'deja_retournee' });
    const sent = await attendre(async () => refusPour(hold, B), (l) => l.length >= 1, 'Shop+ never heard B\'s refusal');
    expect(DeliveryRefusedEventSchema.safeParse(sent[0]).success).toBe(true);
    expect(sent[0]!['payload']).toMatchObject({ family: 'return', reason_code: 'honest_absence', fee_retained: false });
    expect(refusPour(hold, A)).toEqual([]);
  }, 180_000);

  it('both rescheduled, she validly refuses A at the door: the course stays on the desk for B, no passage can be fixed over the bag going home, and sending it home finishes like the delivered case', async () => {
    const { logistics, custody, hold } = both();
    const A = 'ord-renvoi-va';
    const B = 'ord-renvoi-vb';
    const RIDER = 'rider-renvoi-v';
    const { code, assignmentId } = await confie(logistics, [A, B], RIDER, 'rv');
    const { scelleRetour } = await aLaPorte(custody, logistics, [A, B], code, 'rv');
    await absente(custody, logistics, [A, B], code, 'rv');
    await refusValable(custody, logistics, code, A, scelleRetour, 'rv');
    expect(etats(await moi(logistics, code))).toEqual(['en_retour', 'en_cours']);

    // B is still rescheduled on its own ledger: the course stays on the desk.
    expect(await ladder(custody, B)).toBe('reschedule');
    const board = (await ops(logistics, '/ops/board')).json['board'] as { aReprogrammer: Json[] };
    expect(board.aReprogrammer.map((r) => r['assignmentId']), 'the course is still to decide').toEqual([assignmentId]);
    expect(board.aReprogrammer[0], 'the row says it can only go home').toMatchObject({ retourSeul: true });

    const answer = await decider(logistics, A, 'cmd-rv-1');
    expect(answer).toMatchObject({ status: 200, json: { ok: true, status: 'retour_decide', renvoyes: [B], termines: [{ orderId: A, fin: 'en_retour' }] } });
    expect(relaisVers(hold, '/produce/return/apply'), 'an article already going home is never asked again').toEqual([B]);
    expect((await moi(logistics, code))?.['retourDecideAt']).toBe(answer.json['decideAt']);
    expect((await ops(logistics, '/ops/board')).json['board']).toMatchObject({ aReprogrammer: [] });

    expect((await riderCustody(custody, '/rider/return/open', code, { orderId: B, command_id: 'rv-ro-b', returnSealId: scelleRetour })).json).toMatchObject({ ok: true, kind: 'return_opened' });
    await attendre(() => moi(logistics, code), (a) => JSON.stringify(etats(a)) === JSON.stringify(['en_retour', 'en_retour']), 'B never joined the bag');
    await chezLeVendeur(custody, logistics, code, [A, B], 'rv');
    await attendre(() => moi(logistics, code), (a) => a === null, 'the package course never closed');
    await attendre(async () => refusPour(hold, B), (l) => l.length >= 1, 'Shop+ never heard B\'s refusal');
  }, 180_000);

  it('custody\'s word counts when logistics has not heard yet: A\'s return is open on custody but its wire is late — the decision reaches B, A is reported going home and is never decided over', async () => {
    const { logistics, custody, hold } = both();
    const A = 'ord-renvoi-la';
    const B = 'ord-renvoi-lb';
    const { code } = await confie(logistics, [A, B], 'rider-renvoi-l', 'rlt');
    const { scelleRetour } = await aLaPorte(custody, logistics, [A, B], code, 'rlt');
    await absente(custody, logistics, [A, B], code, 'rlt');
    hold.retenu = '/produce/retour-ouvert';
    expect((await riderCustody(custody, '/rider/door/inspection', code, inspection(A, 'rlt-i-a', false))).json).toMatchObject({ ok: true, kind: 'valid_rejection' });
    expect((await riderCustody(custody, '/rider/return/open', code, { orderId: A, command_id: 'rlt-ro-a', returnSealId: scelleRetour })).json).toMatchObject({ ok: true, kind: 'return_opened' });
    expect(etats(await moi(logistics, code)), 'logistics has not heard of the bag').toEqual(['en_cours', 'en_cours']);

    const answer = await decider(logistics, A, 'cmd-rlt-1');
    expect(answer, JSON.stringify(answer)).toMatchObject({ status: 200, json: { ok: true, status: 'retour_decide', renvoyes: [B], termines: [{ orderId: A, fin: 'en_retour' }] } });
    expect(await ladder(custody, B)).toBe('return');
    expect((await moi(logistics, code))?.['retourDecideAt']).toBe(answer.json['decideAt']);
    const entreesA = (await custodyOps(custody, `/ledger?orderId=${A}`)).json['entries'] as Json[];
    expect(entreesA.filter((e) => (e['payload'] as Json)['result'] === 'dispatcher_return_applied'), 'A was never decided over').toHaveLength(0);
    expect(await custodian(custody, A)).toBe('courier:rider-renvoi-l');
    hold.retenu = undefined;
    expect((await riderCustody(custody, '/rider/return/open', code, { orderId: B, command_id: 'rlt-ro-b', returnSealId: scelleRetour })).json).toMatchObject({ ok: true, kind: 'return_opened' });
  }, 120_000);

  it('a package partly going home can only go home: « Fixer le passage » is refused by name and nothing moves', async () => {
    const { logistics, custody, hold } = both();
    const A = 'ord-renvoi-ra';
    const B = 'ord-renvoi-rb';
    const { code } = await confie(logistics, [A, B], 'rider-renvoi-r', 'rr');
    const { scelleRetour } = await aLaPorte(custody, logistics, [A, B], code, 'rr');
    await absente(custody, logistics, [A, B], code, 'rr');
    await refusValable(custody, logistics, code, A, scelleRetour, 'rr');
    expect(etats(await moi(logistics, code))).toEqual(['en_retour', 'en_cours']);

    const tasksBefore = ((await ops(logistics, '/ops/board')).json['board'] as { assignments: Json[] }).assignments.map((a) => a['taskId']);
    const fixed = await desk(logistics).reprogrammer(A, futur(), 'cmd-rr-fix');
    expect(fixed, JSON.stringify(fixed)).toEqual({ kind: 'refused', reason: 'colis_en_retour' });
    expect(((await ops(logistics, '/ops/board')).json['board'] as { assignments: Json[] }).assignments.map((a) => a['taskId'])).toEqual(tasksBefore);
    expect(await ladder(custody, B)).toBe('reschedule');
    expect(etats(await moi(logistics, code))).toEqual(['en_retour', 'en_cours']);
    expect(relaisVers(hold, '/produce/return/apply')).toEqual([]);
  }, 120_000);

  it('a three-article package: a second article joining the bag still leaves the third on the desk, and sending it home reaches only the third', async () => {
    const { logistics, custody, hold } = both();
    const A = 'ord-renvoi-ta';
    const B = 'ord-renvoi-tb';
    const C = 'ord-renvoi-tc';
    const { code, assignmentId } = await confie(logistics, [A, B, C], 'rider-renvoi-t', 'rt');
    const { scelleRetour } = await aLaPorte(custody, logistics, [A, B, C], code, 'rt');
    await absente(custody, logistics, [A, B, C], code, 'rt');
    await refusValable(custody, logistics, code, A, scelleRetour, 'rt');
    expect(etats(await moi(logistics, code))).toEqual(['en_retour', 'en_cours', 'en_cours']);
    const board1 = (await ops(logistics, '/ops/board')).json['board'] as { aReprogrammer: Json[] };
    expect(board1.aReprogrammer.map((r) => r['assignmentId']), 'the first article in the bag leaves the rest on the desk').toEqual([assignmentId]);

    await refusValable(custody, logistics, code, B, scelleRetour, 'rt');
    await attendre(() => moi(logistics, code), (a) => JSON.stringify(etats(a)) === JSON.stringify(['en_retour', 'en_retour', 'en_cours']), 'B never joined the bag');
    const board2 = (await ops(logistics, '/ops/board')).json['board'] as { aReprogrammer: Json[] };
    expect(board2.aReprogrammer.map((r) => r['assignmentId']), 'a second article joining the bag leaves the third on the desk').toEqual([assignmentId]);
    expect(board2.aReprogrammer[0]).toMatchObject({ retourSeul: true });

    const answer = await decider(logistics, A, 'cmd-rt-1');
    expect(answer).toMatchObject({ status: 200, json: { ok: true, status: 'retour_decide', renvoyes: [C], termines: [{ orderId: A, fin: 'en_retour' }, { orderId: B, fin: 'en_retour' }] } });
    expect(relaisVers(hold, '/produce/return/apply')).toEqual([C]);
  }, 180_000);

  it('pay at the door: she validly refuses A (the first article) at once, then B\'s payment fails at the provider and its window passes alone → the package is on the desk to go home, the decision reaches B only, both reach the seller, the course closes and the shift ends', async () => {
    const { logistics, custody, hold } = both();
    const A = 'ord-renvoi-ha';
    const B = 'ord-renvoi-hb';
    const RIDER = 'rider-renvoi-h';
    const { code, assignmentId } = await confie(logistics, [A, B], RIDER, 'rh', DOOR);
    const { scelleRetour } = await aLaPorte(custody, logistics, [A, B], code, 'rh');
    await refusValable(custody, logistics, code, A, scelleRetour, 'rh');
    expect(etats(await moi(logistics, code))).toEqual(['en_retour', 'en_cours']);

    // B alone: she keeps it, her payment fails at the provider, the window passes.
    expect((await riderCustody(custody, '/rider/door/inspection', code, inspection(B, 'rh-i-b', true))).json).toMatchObject({ ok: true, kind: 'accepted' });
    expect((await riderCustody(custody, '/rider/door/refusal', code, { orderId: B, command_id: 'rh-ref-b', reasonCode: 'provider_failure' })).json).toMatchObject({ ok: true, kind: 'window_opened' });
    expect((await objetCustody(custody, 'POST', '/door/expire', { orderId: B, command_id: 'rh-exp-b', at: plus16() })).json['outcome']).toMatchObject({ family: 'reschedule' });

    const rows = await attendre(
      () => desk(logistics).reprogrammations(),
      (a) => a.kind === 'ok' && a.value.length > 0,
      'the package never reached the desk',
    );
    expect(rows, 'the package is on the desk under its first order, and may only go home').toMatchObject({
      kind: 'ok', value: [{ orderId: A, retourSeul: true }],
    });
    const board = (await ops(logistics, '/ops/board')).json['board'] as { aReprogrammer: Json[] };
    expect(board.aReprogrammer.map((r) => r['assignmentId'])).toEqual([assignmentId]);

    const answer = await decider(logistics, A, 'cmd-rh-1');
    expect(answer, JSON.stringify(answer)).toMatchObject({ status: 200, json: { ok: true, status: 'retour_decide', renvoyes: [B], termines: [{ orderId: A, fin: 'en_retour' }] } });
    expect(relaisVers(hold, '/produce/return/apply'), 'the article already going home is never asked').toEqual([B]);
    expect(await ladder(custody, B)).toBe('return');

    expect((await riderCustody(custody, '/rider/return/open', code, { orderId: B, command_id: 'rh-ro-b', returnSealId: scelleRetour })).json).toMatchObject({ ok: true, kind: 'return_opened' });
    await attendre(() => moi(logistics, code), (a) => JSON.stringify(etats(a)) === JSON.stringify(['en_retour', 'en_retour']), 'B never joined the bag');
    await chezLeVendeur(custody, logistics, code, [A, B], 'rh');
    await attendre(() => moi(logistics, code), (a) => a === null, 'the package course never closed');
    expect((await produceDoor(logistics, '/produce/course-retournee', { command_id: 'rh-probe-b', orderId: B, at: T })).json).toEqual({ ok: true, status: 'deja_retournee' });
    expect((await appPorts(logistics).acts.endShift(code)).ok).toBe(true);
    const sent = await attendre(async () => refusPour(hold, B), (l) => l.length >= 1, 'Shop+ never heard B\'s refusal');
    expect(sent[0]!['payload']).toMatchObject({ family: 'return', reason_code: 'provider_failure', fault_class: 'payment_provider', fee_retained: false });
  }, 180_000);

  it('a package where an article is only delivered keeps « Fixer le passage » exactly as before', async () => {
    const { logistics, custody } = both();
    const A = 'ord-renvoi-fa';
    const B = 'ord-renvoi-fb';
    const { code, assignmentId } = await confie(logistics, [A, B], 'rider-renvoi-f', 'rx');
    const { drop } = await aLaPorte(custody, logistics, [A, B], code, 'rx');
    await absente(custody, logistics, [A, B], code, 'rx');
    await remise(custody, logistics, code, A, drop, 'rx');
    const row = ((await ops(logistics, '/ops/board')).json['board'] as { aReprogrammer: Json[] }).aReprogrammer;
    expect(row.map((r) => r['assignmentId'])).toEqual([assignmentId]);
    expect(row[0]?.['retourSeul'] ?? false).toBe(false);
    const fixed = await desk(logistics).reprogrammer(A, futur(), 'cmd-rx-fix');
    expect(fixed.kind, JSON.stringify(fixed)).toBe('ok');
  }, 120_000);

  it('nothing rescheduled on a package: the decision is still refused by name, and nothing is relayed', async () => {
    const { logistics, custody, hold } = both();
    const A = 'ord-renvoi-na';
    const B = 'ord-renvoi-nb';
    const { code } = await confie(logistics, [A, B], 'rider-renvoi-n', 'rn');
    await aLaPorte(custody, logistics, [A, B], code, 'rn');
    expect(await desk(logistics).renvoyer(A, 'cmd-rn-1')).toEqual({ kind: 'refused', reason: 'course_non_reprogrammee' });
    expect(relaisVers(hold, '/produce/return/apply')).toEqual([]);
  }, 120_000);
});

describe('the decision reaches logistics\' book after a lost answer', () => {
  it('a single course: custody applies the return but its answer is lost; a fresh attempt (the page was reloaded) answers the decision and the rider\'s session carries it', async () => {
    const { logistics, custody, hold } = both();
    const O = 'ord-renvoi-perdue';
    const { code } = await confie(logistics, [O], 'rider-renvoi-perdue', 'rl');
    await aLaPorte(custody, logistics, [O], code, 'rl');
    await absente(custody, logistics, [O], code, 'rl');

    hold.reponsePerdue = { path: '/produce/return/apply' };
    expect(await desk(logistics).renvoyer(O, 'cmd-rl-1')).toEqual({ kind: 'refused', reason: 'custody_unreachable' });
    expect(await ladder(custody, O), 'custody holds the decision').toBe('return');
    expect((await moi(logistics, code))?.['retourDecideAt']).toBeNull();

    const fresh = await desk(logistics).renvoyer(O, 'cmd-rl-2');
    expect(fresh.kind, JSON.stringify(fresh)).toBe('ok');
    expect((await moi(logistics, code))?.['retourDecideAt']).toEqual(expect.any(String));
    const applied = (await custodyOps(custody, `/ledger?orderId=${O}`)).json['entries'] as Json[];
    expect(applied.filter((e) => (e['payload'] as Json)['result'] === 'dispatcher_return_applied'), 'one decision on the ledger').toHaveLength(1);
  }, 120_000);

  it('a package whose relay failed half-way finishes on the next attempt under a fresh id', async () => {
    const { logistics, custody, hold } = both();
    const A = 'ord-renvoi-ma';
    const B = 'ord-renvoi-mb';
    const { code } = await confie(logistics, [A, B], 'rider-renvoi-m', 'rm');
    await aLaPorte(custody, logistics, [A, B], code, 'rm');
    await absente(custody, logistics, [A, B], code, 'rm');

    hold.coupure = { path: '/produce/return/apply', orderId: A };
    expect(await desk(logistics).renvoyer(A, 'cmd-rm-1')).toEqual({ kind: 'refused', reason: 'custody_unreachable' });
    expect(await ladder(custody, B), 'B took the decision before A was cut').toBe('return');
    expect(await ladder(custody, A)).toBe('reschedule');

    const fresh = await decider(logistics, A, 'cmd-rm-2');
    expect(fresh, `the next attempt finishes: ${JSON.stringify(fresh)}`).toMatchObject({ status: 200, json: { ok: true, status: 'retour_decide', termines: [] } });
    expect([...(fresh.json['renvoyes'] as string[])].sort()).toEqual([A, B]);
    expect(await ladder(custody, A)).toBe('return');
    expect((await moi(logistics, code))?.['retourDecideAt']).toBe(fresh.json['decideAt']);
  }, 120_000);

  it('the same command id after a half-way failure replays what each article already holds and finishes', async () => {
    const { logistics, custody, hold } = both();
    const A = 'ord-renvoi-sa';
    const B = 'ord-renvoi-sb';
    const { code } = await confie(logistics, [A, B], 'rider-renvoi-s', 'rs');
    await aLaPorte(custody, logistics, [A, B], code, 'rs');
    await absente(custody, logistics, [A, B], code, 'rs');
    hold.coupure = { path: '/produce/return/apply', orderId: A };
    expect(await desk(logistics).renvoyer(A, 'cmd-rs-1')).toEqual({ kind: 'refused', reason: 'custody_unreachable' });
    const again = await desk(logistics).renvoyer(A, 'cmd-rs-1');
    expect(again.kind, JSON.stringify(again)).toBe('ok');
    for (const o of [A, B]) expect(await ladder(custody, o), o).toBe('return');
    expect((await moi(logistics, code))?.['retourDecideAt']).toEqual(expect.any(String));
  }, 120_000);
});

describe('« Colis perdu » declares the articles the rider still holds', () => {
  it('B was handed to her, A\'s return bag was sealed and lost on the road: declaring A alone moves A to the lost terminal with one claim and one lost fact, B stays hers, the course closes and the rider is free', async () => {
    const { logistics, custody, hold } = both();
    const A = 'ord-perdu-pa';
    const B = 'ord-perdu-pb';
    const RIDER = 'rider-perdu-p';
    const { code } = await confie(logistics, [A, B], RIDER, 'lp');
    const { scelleRetour, drop } = await aLaPorte(custody, logistics, [A, B], code, 'lp');
    await refusValable(custody, logistics, code, A, scelleRetour, 'lp');
    await remise(custody, logistics, code, B, drop, 'lp');
    expect(etats(await moi(logistics, code))).toEqual(['en_retour', 'livree']);

    const declared = await ops(logistics, '/ops/colis/perdu', { command_id: 'lp-1', orderId: B, montants: [{ orderId: A, amount: 9_000 }] });
    expect(declared).toEqual({ status: 200, json: { ok: true, status: 'declare' } });
    expect(await custodian(custody, A)).toBe('lost:sera');
    expect(await claims(custody, A)).toEqual([{ orderId: A, cause: 'sera_loss', amount: 9_000, evidenceBundleId: `ev-${A}`, state: 'opened' }]);
    expect(await custodian(custody, B)).toBe('customer');
    expect(await claims(custody, B)).toEqual([]);
    expect(relaisVers(hold, '/produce/colis/perdu'), 'only the article he holds is declared').toEqual([A]);
    await attendre(() => moi(logistics, code), (a) => a === null, 'the course never closed');
    expect((await appPorts(logistics).acts.endShift(code)).ok).toBe(true);
    const lost = await attendre(async () => hold.shop.filter((e) => e['name'] === 'package.lost.v1'), (l) => l.length >= 1, 'Shop+ never heard the loss');
    await new Promise((r) => setTimeout(r, 1_000));
    expect(hold.shop.filter((e) => e['name'] === 'package.lost.v1')).toHaveLength(1);
    expect(PackageLostEventSchema.safeParse(lost[0]).success).toBe(true);
    expect((lost[0]!['payload'] as Json)['orderId']).toBe(A);
    // The book closed the course `lost`: a repeat of the same declaration answers from the record.
    expect(await ops(logistics, '/ops/colis/perdu', { command_id: 'lp-1', orderId: B, montants: [{ orderId: A, amount: 9_000 }] }))
      .toEqual({ status: 200, json: { ok: true, status: 'deja_declare' } });
    expect(await claims(custody, A)).toHaveLength(1);
  }, 180_000);

  it('B handed to her but its wire to logistics late, A declared lost: the course stays open until B\'s wire arrives, then closes lost; the repeat declaration answers from the record and tells A\'s file only', async () => {
    const { logistics, custody, hold } = both();
    const A = 'ord-perdu-ta';
    const B = 'ord-perdu-tb';
    const RIDER = 'rider-perdu-t';
    const { code } = await confie(logistics, [A, B], RIDER, 'lt');
    const { scelleRetour, drop } = await aLaPorte(custody, logistics, [A, B], code, 'lt');
    await refusValable(custody, logistics, code, A, scelleRetour, 'lt');

    // B is handed over on custody, but its wire to logistics is held back.
    hold.retenu = '/produce/course-livree';
    expect((await riderCustody(custody, '/rider/door/inspection', code, inspection(B, 'lt-i-b', true))).json).toMatchObject({ ok: true, kind: 'accepted' });
    expect((await riderCustody(custody, '/rider/delivery/drop', code, { orderId: B, command_id: 'lt-d-b', dropCode: drop })).json).toMatchObject({ ok: true, status: 'custody_with_customer' });
    expect(await custodian(custody, B)).toBe('customer');
    expect(etats(await moi(logistics, code)), 'logistics has not heard B was handed over').toEqual(['en_retour', 'en_cours']);

    const declared = await ops(logistics, '/ops/colis/perdu', { command_id: 'lt-1', orderId: A, montants: [{ orderId: A, amount: 9_000 }] });
    expect(declared).toEqual({ status: 200, json: { ok: true, status: 'declare' } });
    expect(await custodian(custody, A)).toBe('lost:sera');
    expect(await moi(logistics, code), 'B is not settled in the book yet: the course stays open').not.toBeNull();

    // B's wire is let through: custody sends it again on its own retry.
    hold.retenu = undefined;
    const fermeture = await attendre(
      async () => hold.cables.filter((c) => c.path === '/produce/course-livree' && c.orderId === B),
      (l) => l.length >= 1,
      'B\'s delivered wire never reached logistics',
      150_000,
    );
    expect(fermeture[0]!.json, 'lost wins: the course closes lost').toMatchObject({ ok: true, status: 'perdue' });
    await attendre(() => moi(logistics, code), (a) => a === null, 'the course never closed');
    expect((await appPorts(logistics).acts.endShift(code)).ok).toBe(true);

    expect(relaisVers(hold, '/produce/colis/perdu')).toEqual([A]);
    expect(await ops(logistics, '/ops/colis/perdu', { command_id: 'lt-1', orderId: A, montants: [{ orderId: A, amount: 9_000 }] }))
      .toEqual({ status: 200, json: { ok: true, status: 'deja_declare' } });
    expect(relaisVers(hold, '/produce/colis/perdu'), 'the repeat tells A\'s file again, never B\'s').toEqual([A, A]);
    expect(await custodian(custody, B)).toBe('customer');
    expect(await claims(custody, A)).toHaveLength(1);
    expect(await claims(custody, B)).toEqual([]);
  }, 300_000);

  it('a declaration naming an article no longer with the rider is refused by that article\'s name, and nothing moves', async () => {
    const { logistics, custody, hold } = both();
    const A = 'ord-perdu-na';
    const B = 'ord-perdu-nb';
    const RIDER = 'rider-perdu-n';
    const { code } = await confie(logistics, [A, B], RIDER, 'ln');
    const { scelleRetour, drop } = await aLaPorte(custody, logistics, [A, B], code, 'ln');
    await refusValable(custody, logistics, code, A, scelleRetour, 'ln');
    await remise(custody, logistics, code, B, drop, 'ln');

    const refused = await ops(logistics, '/ops/colis/perdu', { command_id: 'ln-1', orderId: A, montants: [{ orderId: A, amount: 4_000 }, { orderId: B, amount: 6_000 }] });
    expect(refused).toEqual({ status: 409, json: { ok: false, reason: 'pas_chez_le_livreur', orderIds: [B] } });
    expect(await custodian(custody, A)).toBe(`courier:${RIDER}`);
    expect(await custodian(custody, B)).toBe('customer');
    expect(await claims(custody, A)).toEqual([]);
    expect(relaisVers(hold, '/produce/colis/perdu')).toEqual([]);
    expect(await moi(logistics, code)).not.toBeNull();
  }, 120_000);

  it('a whole parcel still with the rider is declared as before', async () => {
    const { logistics, custody } = both();
    const A = 'ord-perdu-wa';
    const B = 'ord-perdu-wb';
    const { code } = await confie(logistics, [A, B], 'rider-perdu-w', 'lw');
    await aLaPorte(custody, logistics, [A, B], code, 'lw');
    expect(await ops(logistics, '/ops/colis/perdu', { command_id: 'lw-0', orderId: A, montants: [{ orderId: A, amount: 1_000 }] }))
      .toEqual({ status: 400, json: { ok: false, reason: 'montants_incomplets' } });
    expect(await ops(logistics, '/ops/colis/perdu', { command_id: 'lw-1', orderId: A, montants: [{ orderId: A, amount: 1_000 }, { orderId: B, amount: 2_000 }] }))
      .toEqual({ status: 200, json: { ok: true, status: 'declare' } });
    for (const o of [A, B]) expect(await custodian(custody, o), o).toBe('lost:sera');
    expect(await moi(logistics, code)).toBeNull();
  }, 120_000);
});

describe('controls: the roads that already finished keep their answers', () => {
  it('honest absence on a single course: the founder\'s return opens with the buyer\'s fault on the record and no fee', async () => {
    const { logistics, custody } = both();
    const O = 'ord-renvoi-absente';
    const { code } = await confie(logistics, [O], 'rider-renvoi-absente', 'ra');
    const { scelleRetour } = await aLaPorte(custody, logistics, [O], code, 'ra');
    await absente(custody, logistics, [O], code, 'ra');
    const decided = await desk(logistics).renvoyer(O, 'cmd-ra-1');
    expect(decided.kind).toBe('ok');
    expect((await riderCustody(custody, '/rider/return/open', code, { orderId: O, command_id: 'ra-ro', returnSealId: scelleRetour })).json).toMatchObject({ ok: true, kind: 'return_opened' });
    expect((await events(custody, O)).find((e) => e.name === 'delivery.refused.v1')?.payload)
      .toMatchObject({ family: 'return', reason_code: 'honest_absence', fault_class: 'buyer', fee_retained: false });
  }, 120_000);
});
