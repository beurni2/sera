import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { objetCustody } from './objet-custody';

/**
 * ═══ THE DOOR FOLLOWS WHAT CUSTODY ALREADY KNOWS ═══
 *
 * Every act at the buyer's door is judged against what the file already
 * holds: her door payment the provider confirmed, the rider's arrival, the
 * attempt's one inspection, a return home already decided. Each rule is
 * driven here on the REAL bundled custody Worker (miniflare, real object
 * storage) through the doors the rider, Shop+ and the founder really use, and
 * the outcome is asked of the LEDGER, the event list and the founder's
 * attestations — never of the answer alone.
 *
 * Founder rulings kept here: « the code appears only after the rider's
 * arrival fact »; ONE inspection per delivery attempt; after her confirmed
 * door payment, only a change of mind may still be recorded (and the founder
 * is told); an absent buyer who comes back and refuses replaces the absence
 * with her refusal, same window end; a return home once decided stays decided.
 */

const SCRIPT = 'dist-worker/worker.mjs';
const OPS = 'test-ops-secret-verite-0001';
const PRODUCE_KEY = 'test-produce-secret-verite-0001';
const SHOP_ARM_KEY = 'test-shop-arm-secret-verite-0001';
const VERIFY_KEY = 'test-rider-verify-secret-verite';

const RIDER = 'rider-verite-0001';
const RIDER_CODE = 'SR-VERITE-PERSONAL-0001';

const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };
const T = '2026-12-01T09:00:00.000Z';
const DOOR = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR';
const PREPAID = 'FULL_PREPAY';

type Json = Record<string, unknown>;
type Mode = typeof DOOR | typeof PREPAID;

const dirs: string[] = [];
let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose()));
  live = [];
});
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** What the custody Worker sent logistics, path by path. */
type Logistique = { paths: string[] };

function boot(tag: string, logistique: Logistique = { paths: [] }): Miniflare {
  const dir = mkdtempSync(join(tmpdir(), `custody-verite-${tag}-`));
  dirs.push(dir);
  const mf = new Miniflare({
    modules: true,
    scriptPath: SCRIPT,
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: dir,
    serviceBindings: {
      LOGISTICS: async (request: Request) => {
        const path = new URL(request.url).pathname;
        if (path === '/verify/rider-code') {
          if (request.headers.get('Authorization') !== `Bearer ${VERIFY_KEY}`) return Response.json({ error: 'unauthorized' }, { status: 401 });
          const body = (await request.json().catch(() => null)) as Json | null;
          if (String(body?.['code'] ?? '') !== RIDER_CODE) return Response.json({ error: 'unauthorized' }, { status: 401 });
          return Response.json(body?.['orderId'] === undefined ? { ok: true, riderId: RIDER } : { ok: true, riderId: RIDER, courseAcceptee: true });
        }
        logistique.paths.push(path);
        return Response.json({ ok: true });
      },
    },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: OPS,
      SERA_RIDER_VERIFY_SECRET: VERIFY_KEY,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SHOP_ARM_SECRET: SHOP_ARM_KEY,
      SERA_COURSE_LIVREE_SECRET: 'test-livree-verite',
    },
  });
  live.push(mf);
  return mf;
}

async function call(mf: Miniflare, method: string, path: string, auth: string, body?: unknown): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://custody${path}`, {
    method,
    headers: { Authorization: `Bearer ${auth}`, 'Content-Type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: Json = {};
  try { json = JSON.parse(text) as Json; } catch { json = { __raw: text.slice(0, 200) }; }
  return { status: res.status, json };
}

const rider = (mf: Miniflare, path: string, body: Json) => call(mf, 'POST', `/rider${path}`, RIDER_CODE, body);
const plus16 = (): string => new Date(Date.now() + 16 * 60_000).toISOString();

/** Opened through the producer doors, both machine codes armed; `colis` opens it as a package's article. */
async function ouvert(mf: Miniflare, O: string, mode: Mode, colis = false): Promise<void> {
  expect((await call(mf, 'POST', '/produce/order/open', PRODUCE_KEY, {
    orderId: O, taskId: `task-${O}`, packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: 'supplier-verite-1', paymentMode: mode,
    ...(colis ? { colis: true } : {}),
  })).status).toBe(200);
  expect((await call(mf, 'POST', '/produce/secrets/arm', PRODUCE_KEY, { orderId: O, command_id: `arm-p-${O}`, kind: 'pickup_verification_code', secret: `PICKUP-${O}` })).status).toBe(200);
  expect((await call(mf, 'POST', '/produce-shop/secrets/arm', SHOP_ARM_KEY, { orderId: O, command_id: `arm-d-${O}`, kind: 'buyer_drop_code', secret: `DROP-${O}` })).status).toBe(200);
}

/** Checked and sealed: the parcel is the rider's. */
async function enGarde(mf: Miniflare, O: string): Promise<void> {
  expect((await rider(mf, '/verification', { orderId: O, command_id: `v-${O}`, presentedPickupCode: `PICKUP-${O}`, checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${O}` })).status).toBe(200);
  expect((await rider(mf, '/custody/begin', { orderId: O, command_id: `b-${O}`, custodySealId: `SEAL-${O}`, sealPhotoRefs: [] })).status).toBe(200);
}

async function arrive(mf: Miniflare, O: string): Promise<void> {
  expect((await rider(mf, '/transit/depart', { orderId: O, command_id: `dep-${O}` })).status).toBe(200);
  expect((await rider(mf, '/transit/arrive', { orderId: O, command_id: `arr-${O}` })).status).toBe(200);
}

const preuve = (mf: Miniflare, O: string, cmd = `e-${O}`) =>
  rider(mf, '/delivery/evidence', { orderId: O, command_id: cmd, bundle: { taskId: `task-${O}`, packageId: `pkg-${O}`, custodySealId: `SEAL-${O}`, artifacts: [], capturedAt: T } });

/** Opened, sealed, on the road, arrived, evidence landed: the rider at her door. */
async function aLaPorte(mf: Miniflare, O: string, mode: Mode, colis = false): Promise<void> {
  await ouvert(mf, O, mode, colis);
  await enGarde(mf, O);
  await arrive(mf, O);
  expect((await preuve(mf, O)).status).toBe(200);
}

const inspection = (O: string, cmd: string, over: Json = {}): Json => ({
  orderId: O, command_id: cmd, inspectionCategory: 'uncategorised_conservative',
  packageOpened: false, manufacturerSealOpened: false, custodySealIntact: true, buyerAccepts: true,
  startedAt: T, completedAt: T, evidenceBundleId: `eb-door-${O}`, ...over,
});
const accord = (mf: Miniflare, O: string, cmd = `i-${O}`) => rider(mf, '/door/inspection', inspection(O, cmd));
const probleme = (mf: Miniflare, O: string, cmd: string, sceauIntact = true) =>
  rider(mf, '/door/inspection', inspection(O, cmd, { buyerAccepts: false, refusalColumn: 'valid', custodySealIntact: sceauIntact }));
const neVeutPlus = (mf: Miniflare, O: string, cmd: string) =>
  rider(mf, '/door/inspection', inspection(O, cmd, { buyerAccepts: false, refusalColumn: 'buyer_risk' }));
const refus = (mf: Miniflare, O: string, cmd: string, reasonCode: string, extra: Json = {}) =>
  rider(mf, '/door/refusal', { orderId: O, command_id: cmd, reasonCode, ...extra });
const delai = (mf: Miniflare, O: string, cmd: string) => objetCustody(mf, 'POST', '/door/expire', { orderId: O, command_id: cmd, at: plus16() });
const retourOuvert = (mf: Miniflare, O: string, cmd: string) => rider(mf, '/return/open', { orderId: O, command_id: cmd, returnSealId: `RETSEAL-${O}` });
const remise = (mf: Miniflare, O: string, cmd: string) => rider(mf, '/delivery/drop', { orderId: O, command_id: cmd, dropCode: `DROP-${O}` });
const renvoiFondateur = (mf: Miniflare, O: string, cmd: string) => call(mf, 'POST', '/produce/return/apply', PRODUCE_KEY, { orderId: O, command_id: cmd });

/** Shop+ forwards the provider's confirmation of her door payment. */
function paye(mf: Miniflare, O: string, cmd: string, evt = `evt-${cmd}`) {
  return call(mf, 'POST', '/produce-shop/door-signal', SHOP_ARM_KEY, {
    orderId: O,
    command_id: cmd,
    event: {
      name: 'payment.door_leg_confirmed.v1',
      envelope: { command_id: evt, correlation_id: `corr-${O}`, aggregateVersion: 1, actor: 'shop:commerce-core', serverTime: T, version: '1' },
      payload: { provider: 'sandbox-provider', payment_attempt_id: `payatt-${evt}`, collectRef: `collect-${O}`, amount: 11_500, fee: 0, status: 'captured', order_id: O, redelivery: 0 },
    },
  });
}

async function registre(mf: Miniflare, O: string): Promise<{ custodian: unknown; entries: { kind: string; payload: Json }[] }> {
  const json = (await call(mf, 'GET', `/ops/ledger?orderId=${O}`, OPS)).json;
  return { custodian: json['currentCustodian'], entries: json['entries'] as { kind: string; payload: Json }[] };
}
async function decisions(mf: Miniflare, O: string): Promise<Json[]> {
  return (await registre(mf, O)).entries.filter((e) => e.kind === 'validation_decision').map((e) => e.payload);
}
const resultats = async (mf: Miniflare, O: string): Promise<unknown[]> => (await decisions(mf, O)).map((p) => p['result']);
async function evenements(mf: Miniflare, O: string): Promise<{ name: string; payload: Json }[]> {
  return (await call(mf, 'GET', `/ops/events?orderId=${O}`, OPS)).json['events'] as { name: string; payload: Json }[];
}
const alertes = async (mf: Miniflare, O: string, scenario: string) =>
  (await evenements(mf, O)).filter((e) => e.name === 'reconciliation.alert.v1' && e.payload['scenario'] === scenario);
/** Everything the founder can read of the file: ledger, head, events, the door acts it logged. */
async function photo(mf: Miniflare, O: string): Promise<string> {
  const ledger = (await call(mf, 'GET', `/ops/ledger?orderId=${O}`, OPS)).json;
  const head = (await call(mf, 'GET', `/ops/ledger/verify?orderId=${O}`, OPS)).json;
  const events = (await call(mf, 'GET', `/ops/events?orderId=${O}`, OPS)).json;
  const att = (await call(mf, 'GET', `/ops/attestations?orderId=${O}`, OPS)).json;
  return JSON.stringify({ ledger, head, events, att });
}
async function sain(mf: Miniflare, O: string): Promise<void> {
  expect((await call(mf, 'GET', `/ops/ledger/verify?orderId=${O}`, OPS)).json).toMatchObject({ valid: true, headMatches: true });
}

describe('her door payment, confirmed by the provider, is the road', () => {
  it('paid INSIDE the window: « Le temps est passé » is refused by name, nothing turns her refusal into a return, and her code then hands it over', async () => {
    const mf = boot('r1');
    const O = 'ord-verite-r1';
    await aLaPorte(mf, O, DOOR);
    expect((await accord(mf, O)).json).toEqual({ ok: true, kind: 'accepted' });
    expect((await refus(mf, O, 'r-1', 'insufficient_balance')).json).toMatchObject({ ok: true, kind: 'window_opened' });
    expect((await paye(mf, O, 'sig-1')).json).toEqual({ ok: true, duplicate: false });

    const avant = await resultats(mf, O);
    const expiry = await delai(mf, O, 'x-1');
    expect({ status: expiry.status, json: expiry.json }).toEqual({ status: 409, json: { ok: false, reason: 'door_already_paid' } });
    expect(await resultats(mf, O), 'no ladder row once she paid').toEqual(avant);
    expect((await evenements(mf, O)).map((e) => e.name), 'no refused-course fact for Shop+').not.toContain('delivery.refused.v1');

    expect((await remise(mf, O, 'd-1')).json).toMatchObject({ ok: true, status: 'custody_with_customer' });
    expect((await registre(mf, O)).custodian).toBe('customer');
    await sain(mf, O);
  }, 60_000);

  it('paid INSIDE the window, through his own door: « Le temps est passé » and « Préparer le retour » are both refused by name, and the parcel stays his', async () => {
    const mf = boot('r1-porte');
    const O = 'ord-verite-r1-porte';
    await aLaPorte(mf, O, DOOR);
    expect((await accord(mf, O)).json).toEqual({ ok: true, kind: 'accepted' });
    expect((await refus(mf, O, 'r-1', 'insufficient_balance')).json).toMatchObject({ ok: true, kind: 'window_opened' });
    expect((await paye(mf, O, 'sig-1')).json).toEqual({ ok: true, duplicate: false });

    const avant = await resultats(mf, O);
    const fin = await rider(mf, '/door/expire', { orderId: O, command_id: 'x-porte' });
    expect({ status: fin.status, json: fin.json }).toEqual({ status: 409, json: { ok: false, reason: 'door_already_paid' } });
    const retour = await retourOuvert(mf, O, 'ro-porte');
    expect({ status: retour.status, json: retour.json }).toEqual({ status: 409, json: { ok: false, reason: 'door_already_paid' } });
    expect(await resultats(mf, O), 'no ladder row once she paid').toEqual(avant);
    expect((await registre(mf, O)).custodian, 'the parcel stays in his hands').toBe(`courier:${RIDER}`);
  }, 60_000);

  it('paid AFTER the window already sent it home and the return is open: the signal is settled by name, ONE alert, and no payment row lands on the ledger', async () => {
    const mf = boot('r1-tard');
    const O = 'ord-verite-r1-tard';
    await aLaPorte(mf, O, DOOR);
    expect((await accord(mf, O)).status).toBe(200);
    expect((await refus(mf, O, 'r-1', 'insufficient_balance')).status).toBe(200);
    expect((await delai(mf, O, 'x-1')).json).toMatchObject({ outcome: { family: 'return' } });
    // Rule 3 judges the provider's own time of her payment against the
    // window's nominal end. Here the end is called early and the payment is
    // heard now, inside that nominal end, so rule 3 would undo a return not
    // yet opened. No door in production can date a window in the past (the
    // rider's door ignores a body `at`; the founder's door has no refusal),
    // so the return is opened first and her payment is heard after it.
    expect((await retourOuvert(mf, O, 'o-1')).json).toMatchObject({ ok: true, kind: 'return_opened' });

    const late = await paye(mf, O, 'sig-late');
    expect(late).toEqual({ status: 409, json: { ok: false, reason: 'door_signal_course_settled' } });
    expect((await paye(mf, O, 'sig-late-again', 'evt-sig-late')).json).toEqual({ ok: false, reason: 'door_signal_course_settled' });
    expect(await alertes(mf, O, 'door_paid_but_course_refused')).toHaveLength(1);
    expect(await resultats(mf, O)).not.toContain('door_payment_confirmed');
  }, 60_000);

  it('control — a payment inside the window, then her code: custody reaches her, as today', async () => {
    const mf = boot('r1-ctl');
    const O = 'ord-verite-r1-ctl';
    await aLaPorte(mf, O, DOOR);
    expect((await accord(mf, O)).status).toBe(200);
    expect((await refus(mf, O, 'r-1', 'insufficient_balance')).status).toBe(200);
    expect((await paye(mf, O, 'sig-1')).json).toEqual({ ok: true, duplicate: false });
    expect((await remise(mf, O, 'd-1')).json).toMatchObject({ ok: true, status: 'custody_with_customer' });
    expect((await registre(mf, O)).custodian).toBe('customer');
  }, 60_000);

  it('control — absent, she comes back inside the window, accepts and pays: the expiry is refused by name and her code hands it over', async () => {
    const mf = boot('r1-revenue');
    const O = 'ord-verite-r1-revenue';
    await aLaPorte(mf, O, DOOR);
    expect((await refus(mf, O, 'r-1', 'honest_absence')).json).toMatchObject({ ok: true, kind: 'window_opened' });
    expect((await accord(mf, O)).json).toEqual({ ok: true, kind: 'accepted' });
    expect((await paye(mf, O, 'sig-1')).json).toEqual({ ok: true, duplicate: false });
    const expiry = await delai(mf, O, 'x-1');
    expect({ status: expiry.status, json: expiry.json }).toEqual({ status: 409, json: { ok: false, reason: 'door_already_paid' } });
    expect((await remise(mf, O, 'd-1')).json).toMatchObject({ ok: true, status: 'custody_with_customer' });
    expect((await registre(mf, O)).custodian).toBe('customer');
    await sain(mf, O);
  }, 60_000);
});

describe('after her payment is confirmed, only a change of mind may still be recorded', () => {
  it('« Argent pas prêt », every other reason, abuse and fraud: refused by name, the ledger unchanged', async () => {
    const mf = boot('r2');
    const O = 'ord-verite-r2';
    await aLaPorte(mf, O, DOOR);
    expect((await accord(mf, O)).status).toBe(200);
    expect((await paye(mf, O, 'sig-1')).json).toEqual({ ok: true, duplicate: false });
    const avant = await registre(mf, O);
    for (const reason of ['insufficient_balance', 'provider_failure', 'honest_absence', 'unusable_location', 'repeated_abuse', 'fraud']) {
      const r = await refus(mf, O, `r-${reason}`, reason);
      expect({ reason, status: r.status, json: r.json }).toEqual({ reason, status: 409, json: { ok: false, reason: 'door_already_paid' } });
    }
    expect(await registre(mf, O)).toEqual(avant);
    expect((await remise(mf, O, 'd-1')).json, 'the drop is still her road').toMatchObject({ ok: true, status: 'custody_with_customer' });
  }, 60_000);

  it('control — she paid, then changed her mind: the usual window opens, the founder gets ONE alert, and the window ends in the buyer-fault return, fee kept', async () => {
    const mf = boot('r2-avis');
    const O = 'ord-verite-r2-avis';
    await aLaPorte(mf, O, DOOR);
    expect((await accord(mf, O)).status).toBe(200);
    expect((await paye(mf, O, 'sig-1')).status).toBe(200);
    expect((await refus(mf, O, 'r-1', 'change_of_mind')).json).toMatchObject({ ok: true, kind: 'window_opened' });
    expect((await refus(mf, O, 'r-1', 'change_of_mind')).json, 'a replay is the same act').toMatchObject({ duplicate: true });
    const alerte = await alertes(mf, O, 'door_paid_then_refused');
    expect(alerte).toHaveLength(1);
    expect(alerte[0]!.payload).toEqual({ scenario: 'door_paid_then_refused', order_id: O, reason_code: 'change_of_mind' });

    expect((await delai(mf, O, 'x-1')).json).toMatchObject({ ok: true, outcome: { family: 'return', reasonCode: 'change_of_mind', faultClass: 'buyer' } });
    expect((await retourOuvert(mf, O, 'o-1')).json).toMatchObject({ ok: true, kind: 'return_opened' });
    const refuse = (await evenements(mf, O)).filter((e) => e.name === 'delivery.refused.v1');
    expect(refuse.map((e) => e.payload)).toEqual([expect.objectContaining({ family: 'return', reason_code: 'change_of_mind', fault_class: 'buyer', fee_retained: true })]);
  }, 60_000);

  it('paid while a window was open, then she changes her mind: her reason replaces it, same end, ONE alert, and the expiry goes to the buyer-fault return; fraud there is refused', async () => {
    const mf = boot('q3');
    const O = 'ord-verite-q3';
    await aLaPorte(mf, O, DOOR);
    expect((await accord(mf, O)).status).toBe(200);
    const fenetre = await refus(mf, O, 'r-1', 'insufficient_balance');
    const fin = ((fenetre.json['outcome'] as Json)['attempt'] as Json)['windowExpiresAt'];
    expect((await paye(mf, O, 'sig-1')).status).toBe(200);

    expect((await refus(mf, O, 'r-fraude', 'fraud')).json).toEqual({ ok: false, reason: 'door_already_paid' });
    const avis = await refus(mf, O, 'r-avis', 'change_of_mind');
    expect({ status: avis.status, json: avis.json }).toMatchObject({
      status: 200, json: { ok: true, outcome: { family: 'retry', reasonCode: 'change_of_mind', faultClass: 'buyer', attempt: { windowExpiresAt: fin } } },
    });
    expect(await alertes(mf, O, 'door_paid_then_refused')).toHaveLength(1);
    expect((await delai(mf, O, 'x-1')).json).toMatchObject({ ok: true, outcome: { family: 'return', reasonCode: 'change_of_mind', faultClass: 'buyer' } });
  }, 60_000);

  it('paid inside a window her change of mind opened, then she says it again: recorded, same end, nothing named as replaced, ONE alert, and the expiry goes to the buyer-fault return', async () => {
    const mf = boot('q3-avis');
    const O = 'ord-verite-q3-avis';
    await aLaPorte(mf, O, DOOR);
    expect((await accord(mf, O)).status).toBe(200);
    const fenetre = await refus(mf, O, 'r-1', 'change_of_mind');
    const fin = ((fenetre.json['outcome'] as Json)['attempt'] as Json)['windowExpiresAt'];
    expect((await paye(mf, O, 'sig-1')).status).toBe(200);
    expect((await delai(mf, O, 'x-0')).json, 'her payment holds the window').toEqual({ ok: false, reason: 'door_already_paid' });
    expect(await alertes(mf, O, 'door_paid_then_refused')).toHaveLength(0);

    const avis = await refus(mf, O, 'r-2', 'change_of_mind');
    expect({ status: avis.status, json: avis.json }).toMatchObject({
      status: 200, json: { ok: true, kind: 'window_opened', outcome: { family: 'retry', reasonCode: 'change_of_mind', faultClass: 'buyer', attempt: { windowExpiresAt: fin } } },
    });
    const lignes = (await decisions(mf, O)).filter((p) => ['door_refusal_recorded', 'door_payment_confirmed'].includes(String(p['result'])));
    expect(lignes.map((p) => p['result']), 'her two refusals, her payment between them').toEqual(['door_refusal_recorded', 'door_payment_confirmed', 'door_refusal_recorded']);
    expect(lignes[2], 'nothing was replaced').toEqual({ result: 'door_refusal_recorded', family: 'retry', reasonCode: 'change_of_mind' });
    const alerte = await alertes(mf, O, 'door_paid_then_refused');
    expect(alerte).toHaveLength(1);
    expect(alerte[0]!.payload).toEqual({ scenario: 'door_paid_then_refused', order_id: O, reason_code: 'change_of_mind' });
    expect((await refus(mf, O, 'r-3', 'change_of_mind')).json, 'once recorded, the window is the one window').toEqual({ ok: false, reason: 'ladder_already_open' });

    expect((await delai(mf, O, 'x-1')).json).toMatchObject({ ok: true, outcome: { family: 'return', reasonCode: 'change_of_mind', faultClass: 'buyer' } });
    expect((await retourOuvert(mf, O, 'o-1')).json).toMatchObject({ ok: true, kind: 'return_opened' });
    expect(await alertes(mf, O, 'door_paid_then_refused'), 'the founder is told once').toHaveLength(1);
    await sain(mf, O);
  }, 60_000);
});

describe('nothing is owed at the door of a prepaid order', () => {
  it('« Argent pas prêt » and « Panne du paiement » are refused by name on FULL_PREPAY, nothing written', async () => {
    const mf = boot('r3');
    const O = 'ord-verite-r3';
    await aLaPorte(mf, O, PREPAID);
    const avant = await photo(mf, O);
    for (const reason of ['insufficient_balance', 'provider_failure']) {
      const r = await refus(mf, O, `r-${reason}`, reason);
      expect({ reason, status: r.status, json: r.json }).toEqual({ reason, status: 409, json: { ok: false, reason: 'nothing_due_at_door' } });
    }
    const apres = JSON.parse(await photo(mf, O)) as Json;
    expect(JSON.stringify([apres['ledger'], apres['head'], apres['events']])).toBe(JSON.stringify((({ ledger, head, events }) => [ledger, head, events])(JSON.parse(avant) as Json)));
    expect((await refus(mf, O, 'r-absente', 'honest_absence')).json, 'an absence still opens its window').toMatchObject({ ok: true, kind: 'window_opened' });
  }, 60_000);
});

describe('a return home once decided stays decided', () => {
  it('window expired into the buyer-fault return: a later « problème » is refused return_in_progress, no claim opens, and the return that opens is the buyer-fault one', async () => {
    const mf = boot('r5');
    const O = 'ord-verite-r5';
    await aLaPorte(mf, O, PREPAID);
    expect((await refus(mf, O, 'r-1', 'change_of_mind')).status).toBe(200);
    expect((await delai(mf, O, 'x-1')).json).toMatchObject({ outcome: { family: 'return', faultClass: 'buyer' } });
    const late = await probleme(mf, O, 'i-late');
    expect({ status: late.status, json: late.json }).toEqual({ status: 409, json: { ok: false, reason: 'return_in_progress' } });
    expect((await evenements(mf, O)).map((e) => e.name)).not.toContain('protection.claim_opened.v1');
    expect((await retourOuvert(mf, O, 'o-1')).json).toMatchObject({ ok: true, kind: 'return_opened' });
    const refuse = (await evenements(mf, O)).filter((e) => e.name === 'delivery.refused.v1').map((e) => e.payload);
    expect(refuse).toEqual([expect.objectContaining({ family: 'return', fault_class: 'buyer', fee_retained: true })]);
  }, 60_000);

  it('the founder\'s « Renvoyer au vendeur »: a later « problème » is refused return_in_progress, nothing written', async () => {
    const mf = boot('r5-fondateur');
    const O = 'ord-verite-r5-f';
    await aLaPorte(mf, O, PREPAID);
    expect((await refus(mf, O, 'r-1', 'honest_absence')).status).toBe(200);
    expect((await delai(mf, O, 'x-1')).json).toMatchObject({ outcome: { family: 'reschedule' } });
    expect((await renvoiFondateur(mf, O, 'ra-1')).json).toMatchObject({ ok: true, kind: 'return_applied' });
    const avant = await registre(mf, O);
    const late = await probleme(mf, O, 'i-late');
    expect({ status: late.status, json: late.json }).toEqual({ status: 409, json: { ok: false, reason: 'return_in_progress' } });
    expect(await registre(mf, O)).toEqual(avant);
  }, 60_000);

  it('her accord, « Argent pas prêt », the window ends in the buyer-fault return: her accord sent again is refused return_in_progress, nothing written', async () => {
    const mf = boot('r5-accord');
    const O = 'ord-verite-r5-accord';
    await aLaPorte(mf, O, DOOR);
    expect((await accord(mf, O, 'i-1')).json).toEqual({ ok: true, kind: 'accepted' });
    expect((await refus(mf, O, 'r-1', 'insufficient_balance')).status).toBe(200);
    expect((await delai(mf, O, 'x-1')).json).toMatchObject({ outcome: { family: 'return', faultClass: 'buyer' } });
    const avant = await registre(mf, O);
    const encore = await accord(mf, O, 'i-2');
    expect({ status: encore.status, json: encore.json }).toEqual({ status: 409, json: { ok: false, reason: 'return_in_progress' } });
    expect(await registre(mf, O), 'nothing written').toEqual(avant);
    expect((await remise(mf, O, 'd-1')).json, 'and her code is refused by the same name').toEqual({ ok: false, reason: 'return_in_progress' });
  }, 60_000);

  it('control — a package article\'s final change of mind: the same choice again is already recorded, any other is change_of_mind_recorded', async () => {
    const mf = boot('r5-colis');
    const O = 'ord-verite-r5-colis';
    await aLaPorte(mf, O, DOOR, true);
    const avis = (cmd: string) => rider(mf, '/door/inspection', inspection(O, cmd, { buyerAccepts: false, refusalColumn: 'buyer_risk', definitive: true }));
    expect((await avis('i-avis')).json).toMatchObject({ ok: true, kind: 'invalid_rejection', ladder: { ok: true, outcome: { family: 'return', reasonCode: 'change_of_mind' } } });
    const avant = await registre(mf, O);
    const reseal = await avis('i-avis-2');
    expect({ status: reseal.status, json: reseal.json }).toEqual({ status: 409, json: { ok: false, reason: 'inspection_already_recorded' } });
    const autre = await accord(mf, O, 'i-accord');
    expect({ status: autre.status, json: autre.json }).toEqual({ status: 409, json: { ok: false, reason: 'change_of_mind_recorded' } });
    expect(await registre(mf, O)).toEqual(avant);
  }, 60_000);

  it('a decided return, not yet opened, refuses her code by name (ladder, the founder\'s, and after a paid change of mind); custody stays with the rider', async () => {
    const mf = boot('drop-guard');
    const cas: [string, Mode, (O: string) => Promise<void>][] = [
      ['ord-verite-dg-echelle', PREPAID, async (O) => {
        expect((await refus(mf, O, 'r-1', 'change_of_mind')).status).toBe(200);
        expect((await delai(mf, O, 'x-1')).json).toMatchObject({ outcome: { family: 'return' } });
      }],
      ['ord-verite-dg-fondateur', PREPAID, async (O) => {
        expect((await refus(mf, O, 'r-1', 'honest_absence')).status).toBe(200);
        expect((await delai(mf, O, 'x-1')).json).toMatchObject({ outcome: { family: 'reschedule' } });
        expect((await renvoiFondateur(mf, O, 'ra-1')).json).toMatchObject({ ok: true, kind: 'return_applied' });
      }],
      ['ord-verite-dg-payee', DOOR, async (O) => {
        expect((await accord(mf, O)).status).toBe(200);
        expect((await paye(mf, O, 'sig-1')).status).toBe(200);
        expect((await refus(mf, O, 'r-1', 'change_of_mind')).status).toBe(200);
        expect((await delai(mf, O, 'x-1')).json).toMatchObject({ outcome: { family: 'return' } });
      }],
    ];
    for (const [O, mode, chemin] of cas) {
      await aLaPorte(mf, O, mode);
      await chemin(O);
      const d = await remise(mf, O, 'd-1');
      expect({ O, status: d.status, json: d.json }).toEqual({ O, status: 409, json: { ok: false, reason: 'return_in_progress' } });
      expect((await registre(mf, O)).custodian, O).toBe(`courier:${RIDER}`);
    }
  }, 90_000);
});

describe('the rider acts at her door only after his arrival', () => {
  it('sealed, never departed, never arrived: evidence, inspection, refusal and expiry are each refused not_arrived and nothing is logged; after the arrival they answer as before', async () => {
    const mf = boot('r6');
    const O = 'ord-verite-r6';
    await ouvert(mf, O, DOOR);
    await enGarde(mf, O);
    const avant = await photo(mf, O);
    const actes: [string, () => Promise<{ status: number; json: Json }>][] = [
      ['evidence', () => preuve(mf, O, 'e-stall')],
      ['inspection', () => accord(mf, O, 'i-stall')],
      ['refusal', () => refus(mf, O, 'r-stall', 'honest_absence')],
      ['expiry', () => rider(mf, '/door/expire', { orderId: O, command_id: 'x-stall' })],
    ];
    for (const [quoi, acte] of actes) {
      const r = await acte();
      expect({ quoi, status: r.status, json: r.json }).toEqual({ quoi, status: 409, json: { ok: false, reason: 'not_arrived' } });
    }
    expect(await photo(mf, O), 'nothing logged, nothing written, nothing sent').toBe(avant);

    expect((await rider(mf, '/transit/depart', { orderId: O, command_id: 'dep-1' })).status).toBe(200);
    const enRoute = await preuve(mf, O, 'e-road');
    expect({ status: enRoute.status, json: enRoute.json }, 'on the road is not at her door').toEqual({ status: 409, json: { ok: false, reason: 'not_arrived' } });
    expect((await rider(mf, '/transit/arrive', { orderId: O, command_id: 'arr-1' })).status).toBe(200);
    expect((await preuve(mf, O, 'e-stall')).json).toMatchObject({ ok: true, status: 'evidence_recorded' });
    expect((await accord(mf, O, 'i-stall')).json).toEqual({ ok: true, kind: 'accepted' });
    expect((await refus(mf, O, 'r-door', 'provider_failure')).json).toMatchObject({ ok: true, kind: 'window_opened' });
    const fenetre = await rider(mf, '/door/expire', { orderId: O, command_id: 'x-stall' });
    expect({ status: fenetre.status, json: fenetre.json }, 'the same id, judged on custody\'s clock').toEqual({ status: 409, json: { ok: false, reason: 'window_not_expired' } });
  }, 60_000);

  it('a return decided at her door waits for his arrival; the founder\'s « Renvoyer au vendeur » never does', async () => {
    const mf = boot('r6-retour');
    // Her valid refusal, attested at the founder's door before the rider said he arrived.
    const O = 'ord-verite-r6-retour';
    await ouvert(mf, O, PREPAID);
    await enGarde(mf, O);
    const atteste = await objetCustody(mf, 'POST', '/door/inspection', { ...inspection(O, 'i-atteste', { buyerAccepts: false, refusalColumn: 'valid' }), at: T });
    expect(atteste.json).toMatchObject({ ok: true, kind: 'valid_rejection' });
    const avant = await photo(mf, O);
    const tot = await retourOuvert(mf, O, 'o-stall');
    expect({ status: tot.status, json: tot.json }).toEqual({ status: 409, json: { ok: false, reason: 'not_arrived' } });
    expect(await photo(mf, O), 'nothing logged, nothing written, nothing sent').toBe(avant);
    await arrive(mf, O);
    expect((await retourOuvert(mf, O, 'o-stall')).json, 'the same id, after his arrival').toMatchObject({ ok: true, kind: 'return_opened' });

    // The founder sent it home after an absence the founder's door recorded: no arrival on file, and none asked.
    const F = 'ord-verite-r6-fondateur';
    await ouvert(mf, F, PREPAID);
    await enGarde(mf, F);
    expect((await objetCustody(mf, 'POST', '/door/refusal', { orderId: F, command_id: 'r-atteste', reasonCode: 'honest_absence', at: T })).json).toMatchObject({ ok: true });
    expect((await delai(mf, F, 'x-1')).json).toMatchObject({ outcome: { family: 'reschedule' } });
    expect((await renvoiFondateur(mf, F, 'ra-1')).json).toMatchObject({ ok: true, kind: 'return_applied' });
    expect((await retourOuvert(mf, F, 'o-1')).json, 'his road home opens without an arrival').toMatchObject({ ok: true, kind: 'return_opened' });
  }, 60_000);

  it('control — the founder-attested door keeps its attestation: evidence with no rider header, no arrival, is recorded as before', async () => {
    const mf = boot('r6-ctl');
    const O = 'ord-verite-r6-ctl';
    await ouvert(mf, O, PREPAID);
    await enGarde(mf, O);
    const ev = await objetCustody(mf, 'POST', '/delivery/evidence', {
      orderId: O, command_id: 'o-e', at: T, bundle: { taskId: `task-${O}`, packageId: `pkg-${O}`, custodySealId: `SEAL-${O}`, artifacts: [], capturedAt: T },
    });
    expect(ev.status, JSON.stringify(ev.json)).toBe(200);
  }, 60_000);
});

describe('one inspection per attempt, answered by what custody recorded', () => {
  it('a repeated inspection is answered by what was recorded; a contradiction is refused by a name that says what was recorded; the road home then opens and Shop+ hears it', async () => {
    const mf = boot('r7');
    const O = 'ord-verite-r7';
    await aLaPorte(mf, O, DOOR);
    expect((await probleme(mf, O, 'i-1')).json).toEqual({ ok: true, kind: 'valid_rejection', faultClass: 'seller' });
    const avant = await registre(mf, O);
    const encore = await probleme(mf, O, 'i-1-relance');
    expect({ status: encore.status, json: encore.json }).toEqual({ status: 200, json: { ok: true, kind: 'valid_rejection', faultClass: 'seller', duplicate: true } });
    const contraire = await accord(mf, O, 'i-accord-apres');
    expect({ status: contraire.status, json: contraire.json }).toEqual({ status: 409, json: { ok: false, reason: 'inspection_already_refused_valid' } });
    expect(await registre(mf, O), 'neither wrote anything').toEqual(avant);
    expect((await evenements(mf, O)).filter((e) => e.name === 'protection.claim_opened.v1')).toHaveLength(1);

    expect((await retourOuvert(mf, O, 'o-1')).json).toMatchObject({ ok: true, kind: 'return_opened' });
    expect((await registre(mf, O)).entries.filter((e) => e.kind === 'custody_seal_registered' && e.payload['sealKind'] === 'return_seal')).toHaveLength(1);
    expect((await evenements(mf, O)).filter((e) => e.name === 'delivery.refused.v1')).toHaveLength(1);
  }, 60_000);

  it('her accord repeated is her accord; then a « problème » is refused inspection_already_accepted', async () => {
    const mf = boot('r7-accord');
    const O = 'ord-verite-r7-a';
    await aLaPorte(mf, O, DOOR);
    expect((await accord(mf, O, 'i-1')).json).toEqual({ ok: true, kind: 'accepted' });
    const encore = await accord(mf, O, 'i-1-relance');
    expect({ status: encore.status, json: encore.json }).toEqual({ status: 200, json: { ok: true, kind: 'accepted', duplicate: true } });
    const contraire = await probleme(mf, O, 'i-probleme');
    expect({ status: contraire.status, json: contraire.json }).toEqual({ status: 409, json: { ok: false, reason: 'inspection_already_accepted' } });
  }, 60_000);

  it('day 1 accepted, « Panne du paiement », the window ends in a reschedule; on the next passage her valid refusal is recorded, its claim opens, and the return opens', async () => {
    const mf = boot('r8');
    const O = 'ord-verite-r8';
    await aLaPorte(mf, O, DOOR);
    expect((await accord(mf, O, 'i-jour1')).status).toBe(200);
    expect((await refus(mf, O, 'r-1', 'provider_failure')).status).toBe(200);
    expect((await delai(mf, O, 'x-1')).json).toMatchObject({ outcome: { family: 'reschedule' } });
    const jour2 = await probleme(mf, O, 'i-jour2');
    expect({ status: jour2.status, json: jour2.json }).toEqual({ status: 200, json: { ok: true, kind: 'valid_rejection', faultClass: 'seller' } });
    expect((await evenements(mf, O)).filter((e) => e.name === 'protection.claim_opened.v1')).toHaveLength(1);
    expect((await retourOuvert(mf, O, 'o-1')).json).toMatchObject({ ok: true, kind: 'return_opened' });
  }, 60_000);

  it('control — no day-1 inspection: absent, reschedule, then her valid refusal on the next passage, as today', async () => {
    const mf = boot('r8-ctl');
    const O = 'ord-verite-r8-ctl';
    await aLaPorte(mf, O, DOOR);
    expect((await refus(mf, O, 'r-1', 'honest_absence')).status).toBe(200);
    expect((await delai(mf, O, 'x-1')).json).toMatchObject({ outcome: { family: 'reschedule' } });
    expect((await probleme(mf, O, 'i-jour2')).json).toEqual({ ok: true, kind: 'valid_rejection', faultClass: 'seller' });
  }, 60_000);

  it('she was there: after her accord, « absente » and « lieu introuvable » are refused by name, the ledger unchanged', async () => {
    const mf = boot('r9');
    const O = 'ord-verite-r9';
    await aLaPorte(mf, O, DOOR);
    expect((await accord(mf, O)).status).toBe(200);
    const avant = await registre(mf, O);
    for (const reason of ['honest_absence', 'unusable_location']) {
      const r = await refus(mf, O, `r-${reason}`, reason);
      expect({ reason, status: r.status, json: r.json }).toEqual({ reason, status: 409, json: { ok: false, reason: 'buyer_was_present' } });
    }
    expect(await registre(mf, O)).toEqual(avant);
  }, 60_000);

  it('control — after her accord, « Panne du paiement » still opens its window', async () => {
    const mf = boot('r9-ctl');
    const O = 'ord-verite-r9-ctl';
    await aLaPorte(mf, O, DOOR);
    expect((await accord(mf, O)).status).toBe(200);
    expect((await refus(mf, O, 'r-1', 'provider_failure')).json).toMatchObject({ ok: true, kind: 'window_opened' });
  }, 60_000);

  it('her refusal at inspection is the attempt\'s one inspection: a later « problème, sceau intact » is refused by name, no claim', async () => {
    const mf = boot('r10');
    const O = 'ord-verite-r10';
    await aLaPorte(mf, O, DOOR);
    expect((await neVeutPlus(mf, O, 'i-1')).json).toMatchObject({ ok: true, kind: 'invalid_rejection', ladder: { ok: true, outcome: { family: 'retry' } } });
    const apres = await probleme(mf, O, 'i-2');
    expect({ status: apres.status, json: apres.json }).toEqual({ status: 409, json: { ok: false, reason: 'inspection_already_refused_buyer_risk' } });
    expect((await evenements(mf, O)).map((e) => e.name)).not.toContain('protection.claim_opened.v1');
  }, 60_000);

  it('absent, she comes back and refuses: her reason replaces the absence, same window end, and the ledger says so; the window then ends in the buyer-fault return', async () => {
    for (const absence of ['honest_absence', 'unusable_location']) {
      const mf = boot(`r10-b-${absence}`);
      const O = `ord-verite-r10-b-${absence}`;
      await aLaPorte(mf, O, DOOR);
      const fenetre = await refus(mf, O, 'r-1', absence);
      const fin = ((fenetre.json['outcome'] as Json)['attempt'] as Json)['windowExpiresAt'];
      const elle = await neVeutPlus(mf, O, 'i-1');
      expect({ absence, status: elle.status, json: elle.json }).toMatchObject({
        absence, status: 200,
        json: { ok: true, kind: 'invalid_rejection', ladder: { ok: true, outcome: { family: 'retry', reasonCode: 'change_of_mind', faultClass: 'buyer', attempt: { windowExpiresAt: fin } } } },
      });
      const remplace = (await decisions(mf, O)).filter((p) => p['result'] === 'door_refusal_recorded');
      expect(remplace.at(-1), absence).toMatchObject({ reasonCode: 'change_of_mind', replaces: absence });
      expect((await delai(mf, O, 'x-1')).json).toMatchObject({ outcome: { family: 'return', reasonCode: 'change_of_mind', faultClass: 'buyer' } });
      await mf.dispose();
      live = live.filter((m) => m !== mf);
    }
  }, 90_000);

  it('her accord, then a window opened for money: her refusal at inspection is refused inspection_already_accepted and nothing is written', async () => {
    const mf = boot('r10-c');
    const O = 'ord-verite-r10-c';
    await aLaPorte(mf, O, DOOR);
    // A money reason comes after her accord, so her accord is this attempt's one inspection.
    expect((await accord(mf, O)).status).toBe(200);
    expect((await refus(mf, O, 'r-1', 'insufficient_balance')).status).toBe(200);
    const avant = await registre(mf, O);
    const elle = await neVeutPlus(mf, O, 'i-1');
    expect({ status: elle.status, json: elle.json }).toEqual({ status: 409, json: { ok: false, reason: 'inspection_already_accepted' } });
    expect(await registre(mf, O)).toEqual(avant);
  }, 60_000);

  it('absent, she comes back with a real problem: the return opens, and the old window\'s expiry is refused — no ladder row, no reschedule sent to logistics', async () => {
    const logistique: Logistique = { paths: [] };
    const mf = boot('r11', logistique);
    const O = 'ord-verite-r11';
    await aLaPorte(mf, O, DOOR);
    expect((await refus(mf, O, 'r-1', 'honest_absence')).status).toBe(200);
    expect((await probleme(mf, O, 'i-1')).json).toMatchObject({ ok: true, kind: 'valid_rejection' });
    expect((await retourOuvert(mf, O, 'o-1')).json).toMatchObject({ ok: true, kind: 'return_opened' });
    const avant = await resultats(mf, O);
    const x = await delai(mf, O, 'x-1');
    expect({ status: x.status, json: x.json }).toEqual({ status: 409, json: { ok: false, reason: 'return_in_progress' } });
    expect(await resultats(mf, O)).toEqual(avant);
    await new Promise((r) => setTimeout(r, 2_000));
    expect(logistique.paths).not.toContain('/produce/reprogrammation');
  }, 60_000);
});

describe('a course that will not be delivered settles her late payment, and the founder is told once', () => {
  it('declared lost, then her door payment: settled by name, ONE alert, nothing after the lost terminal', async () => {
    const mf = boot('r12');
    const O = 'ord-verite-r12';
    await aLaPorte(mf, O, DOOR);
    expect((await accord(mf, O)).status).toBe(200);
    expect((await call(mf, 'POST', '/ops/colis/perdu', OPS, { orderId: O, command_id: 'perdu-1', amount: 9_000, at: T })).json).toEqual({ ok: true, status: 'declare' });
    const avant = await resultats(mf, O);
    expect(await paye(mf, O, 'sig-1')).toEqual({ status: 409, json: { ok: false, reason: 'door_signal_course_settled' } });
    expect(await alertes(mf, O, 'door_paid_but_course_refused')).toHaveLength(1);
    expect(await resultats(mf, O)).toEqual(avant);
  }, 60_000);

  it('refused at pickup — custody never began — then her door payment: settled by name, ONE alert', async () => {
    const mf = boot('r13');
    const O = 'ord-verite-r13';
    await ouvert(mf, O, DOOR);
    const refusee = await rider(mf, '/verification', {
      orderId: O, command_id: `v-${O}`, presentedPickupCode: `PICKUP-${O}`, checkResults: { ...ALL_PASS, emballage_intact: false }, dwellSec: 150, evidenceBundleId: `ev-${O}`,
    });
    expect(refusee.json).toMatchObject({ kind: 'refused' });
    expect(await paye(mf, O, 'sig-1')).toEqual({ status: 409, json: { ok: false, reason: 'door_signal_course_settled' } });
    expect((await paye(mf, O, 'sig-1-bis', 'evt-sig-1')).json).toEqual({ ok: false, reason: 'door_signal_course_settled' });
    const alerte = await alertes(mf, O, 'door_paid_but_course_refused');
    expect(alerte).toHaveLength(1);
    expect(alerte[0]!.payload).toMatchObject({ order_id: O });
  }, 60_000);

  it('control — paid before her accord on a live course: still the transient door_signal_not_awaited, so Shop+ keeps carrying it', async () => {
    const mf = boot('r13-ctl');
    const O = 'ord-verite-r13-ctl';
    await aLaPorte(mf, O, DOOR);
    expect(await paye(mf, O, 'sig-1')).toEqual({ status: 409, json: { ok: false, reason: 'door_signal_not_awaited' } });
  }, 60_000);

  it('control — the founder sent it home after a payment-provider failure, then her door payment: settled by name, ONE alert', async () => {
    const mf = boot('lot13');
    const O = 'ord-verite-lot13';
    await aLaPorte(mf, O, DOOR);
    expect((await accord(mf, O)).status).toBe(200);
    expect((await refus(mf, O, 'r-1', 'provider_failure')).status).toBe(200);
    expect((await delai(mf, O, 'x-1')).json).toMatchObject({ outcome: { family: 'reschedule' } });
    expect((await renvoiFondateur(mf, O, 'ra-1')).json).toMatchObject({ ok: true, kind: 'return_applied' });
    expect(await paye(mf, O, 'sig-1')).toEqual({ status: 409, json: { ok: false, reason: 'door_signal_course_settled' } });
    expect(await alertes(mf, O, 'door_paid_but_course_refused')).toHaveLength(1);
    expect(await resultats(mf, O)).not.toContain('door_payment_confirmed');
  }, 60_000);
});

describe('the rule an act is judged by is the object\'s own, never the request\'s', () => {
  it('a body that asks for the old rule still gets the new one, on the rider\'s door and on the founder-attested road', async () => {
    const mf = boot('q1');
    const O = 'ord-verite-q1';
    await aLaPorte(mf, O, DOOR);
    expect((await accord(mf, O)).status).toBe(200);
    expect((await paye(mf, O, 'sig-1')).status).toBe(200);
    const avant = await registre(mf, O);
    const r = await refus(mf, O, 'r-1', 'insufficient_balance', { doorRule: 1 });
    expect({ status: r.status, json: r.json }).toEqual({ status: 409, json: { ok: false, reason: 'door_already_paid' } });
    const f = await objetCustody(mf, 'POST', '/door/refusal', { orderId: O, command_id: 'r-2', reasonCode: 'insufficient_balance', at: T, doorRule: 1 });
    expect({ status: f.status, json: f.json }).toEqual({ status: 409, json: { ok: false, reason: 'door_already_paid' } });
    expect(await registre(mf, O)).toEqual(avant);
  }, 60_000);
});
