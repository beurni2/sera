import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { objetCustody } from './objet-custody';

/**
 * ═══ WHAT LANDED ONCE IS ANSWERED FROM THE RECORD ═══
 *
 * The rider app keeps an act's id in memory only, so a phone that dies after
 * an act reached custody sends it again, after the relaunch, under a FRESH id.
 * Each act on the road home is judged against what the file already holds:
 *
 *   · a return home opens once — the same seal again is answered « opened »
 *     from the record, another seal is refused by name, and the ledger holds
 *     one return seal;
 *   · a parcel going home takes no delivery proof — refused by name, no proof
 *     and no decision on the ledger — while a proof already held still
 *     answers « already held »;
 *   · the window's end, sent again, answers the outcome custody recorded, as
 *     long as nothing has moved the course since; the handover, sent again
 *     with the same two keys, answers « returned ». Neither writes a ledger
 *     row or an event, and any other act still gets its true refusal.
 *
 * Driven on the REAL bundled custody Worker (miniflare, real object storage)
 * through the doors the rider, Shop+ and logistics really use; the outcome is
 * asked of the LEDGER and the event list, never of the answer alone. The
 * window's end is moved by the test harness's road to the object
 * (`objetCustody`, the one instant a test can move), as in porte-verite.
 */

const SCRIPT = 'dist-worker/worker.mjs';
const OPS = 'test-ops-secret-retour-une-0001';
const PRODUCE_KEY = 'test-produce-secret-retour-une-01';
const SHOP_ARM_KEY = 'test-shop-arm-secret-retour-une-1';
const VERIFY_KEY = 'test-rider-verify-retour-une-0001';

const RIDER = 'rider-retour-une-0001';
const RIDER_CODE = 'SR-RETOUR-UNE-PERSONAL-0001';
/** Another rider logistics vouches for, who never held this parcel. */
const AUTRE = 'rider-retour-une-0002';
const AUTRE_CODE = 'SR-RETOUR-UNE-PERSONAL-0002';

const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };
const T = '2026-12-01T09:00:00.000Z';
const DOOR = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR';

type Json = Record<string, unknown>;
type Answer = { status: number; json: Json };

const dirs: string[] = [];
let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose()));
  live = [];
});
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function boot(tag: string): Miniflare {
  const dir = mkdtempSync(join(tmpdir(), `custody-retour-une-${tag}-`));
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
        if (new URL(request.url).pathname !== '/verify/rider-code') return Response.json({ ok: true });
        if (request.headers.get('Authorization') !== `Bearer ${VERIFY_KEY}`) return Response.json({ error: 'unauthorized' }, { status: 401 });
        const body = (await request.json().catch(() => null)) as Json | null;
        const code = String(body?.['code'] ?? '');
        const riderId = code === RIDER_CODE ? RIDER : code === AUTRE_CODE ? AUTRE : null;
        if (riderId === null) return Response.json({ error: 'unauthorized' }, { status: 401 });
        return Response.json(body?.['orderId'] === undefined ? { ok: true, riderId } : { ok: true, riderId, courseAcceptee: true });
      },
    },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: OPS,
      SERA_RIDER_VERIFY_SECRET: VERIFY_KEY,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SHOP_ARM_SECRET: SHOP_ARM_KEY,
      SERA_COURSE_LIVREE_SECRET: 'test-livree-retour-une',
    },
  });
  live.push(mf);
  return mf;
}

async function call(mf: Miniflare, method: string, path: string, auth: string, body?: unknown): Promise<Answer> {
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

/** Opened through the producer doors, checked, sealed, on the road and arrived; `avecPreuve` lands her proof. */
async function aLaPorte(mf: Miniflare, O: string, avecPreuve: boolean): Promise<void> {
  expect((await call(mf, 'POST', '/produce/order/open', PRODUCE_KEY, {
    orderId: O, taskId: `task-${O}`, packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: 'supplier-retour-une-1', paymentMode: DOOR,
  })).status).toBe(200);
  expect((await call(mf, 'POST', '/produce/secrets/arm', PRODUCE_KEY, { orderId: O, command_id: `arm-p-${O}`, kind: 'pickup_verification_code', secret: `PICKUP-${O}` })).status).toBe(200);
  expect((await call(mf, 'POST', '/produce-shop/secrets/arm', SHOP_ARM_KEY, { orderId: O, command_id: `arm-d-${O}`, kind: 'buyer_drop_code', secret: `DROP-${O}` })).status).toBe(200);
  expect((await rider(mf, '/verification', { orderId: O, command_id: `v-${O}`, presentedPickupCode: `PICKUP-${O}`, checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${O}` })).status).toBe(200);
  expect((await rider(mf, '/custody/begin', { orderId: O, command_id: `b-${O}`, custodySealId: `SEAL-${O}`, sealPhotoRefs: [] })).status).toBe(200);
  expect((await rider(mf, '/transit/depart', { orderId: O, command_id: `dep-${O}` })).status).toBe(200);
  expect((await rider(mf, '/transit/arrive', { orderId: O, command_id: `arr-${O}` })).status).toBe(200);
  if (avecPreuve) expect((await preuve(mf, O, `e-${O}`)).json).toEqual({ ok: true, status: 'evidence_recorded' });
}

const preuve = (mf: Miniflare, O: string, cmd: string) =>
  rider(mf, '/delivery/evidence', { orderId: O, command_id: cmd, bundle: { taskId: `task-${O}`, packageId: `pkg-${O}`, custodySealId: `SEAL-${O}`, artifacts: [], capturedAt: T } });
const probleme = (mf: Miniflare, O: string, cmd: string) => rider(mf, '/door/inspection', {
  orderId: O, command_id: cmd, inspectionCategory: 'uncategorised_conservative',
  packageOpened: false, manufacturerSealOpened: false, custodySealIntact: true, buyerAccepts: false, refusalColumn: 'valid',
  startedAt: T, completedAt: T, evidenceBundleId: `eb-door-${O}`,
});
/** « La cliente est d'accord »: on this pay-at-door order a money reason comes after it. */
const accord = (mf: Miniflare, O: string, cmd: string) => rider(mf, '/door/inspection', {
  orderId: O, command_id: cmd, inspectionCategory: 'uncategorised_conservative',
  packageOpened: false, manufacturerSealOpened: false, custodySealIntact: true, buyerAccepts: true,
  startedAt: T, completedAt: T, evidenceBundleId: `eb-door-${O}`,
});
const refus = (mf: Miniflare, O: string, cmd: string, reasonCode: string) => rider(mf, '/door/refusal', { orderId: O, command_id: cmd, reasonCode });
const finDeFenetre = async (mf: Miniflare, O: string, cmd: string): Promise<Answer> => {
  const r = await objetCustody(mf, 'POST', '/door/expire', { orderId: O, command_id: cmd, at: plus16() });
  return { status: r.status, json: r.json };
};
const finTapee = (mf: Miniflare, O: string, cmd: string) => rider(mf, '/door/expire', { orderId: O, command_id: cmd });
const retourOuvert = (mf: Miniflare, O: string, cmd: string, seal = `RETSEAL-${O}`) => rider(mf, '/return/open', { orderId: O, command_id: cmd, returnSealId: seal });
const renvoiFondateur = (mf: Miniflare, O: string, cmd: string) => call(mf, 'POST', '/produce/return/apply', PRODUCE_KEY, { orderId: O, command_id: cmd });
const remiseFournisseur = (mf: Miniflare, O: string, cmd: string, sellerKey = `SELLERKEY-${O}`, riderKey = `RIDERKEY-${O}`) =>
  rider(mf, '/return/handover', { orderId: O, command_id: cmd, sellerKey, riderKey });

/** Logistics arms the two return keys through the produce door, as it does live. */
async function clesDuRetour(mf: Miniflare, O: string): Promise<void> {
  expect((await call(mf, 'POST', '/produce/secrets/arm', PRODUCE_KEY, { orderId: O, command_id: `arm-rr-${O}`, kind: 'rider_return_confirmation', secret: `RIDERKEY-${O}` })).status).toBe(200);
  expect((await call(mf, 'POST', '/produce/secrets/arm', PRODUCE_KEY, { orderId: O, command_id: `arm-rs-${O}`, kind: 'seller_return_acceptance', secret: `SELLERKEY-${O}` })).status).toBe(200);
}

/** The founder's read of the file: the ledger (entries and custodian) and the event list. */
async function dossier(mf: Miniflare, O: string): Promise<{ custodian: unknown; entries: { kind: string; payload: Json }[]; events: { name: string }[] }> {
  const ledger = (await call(mf, 'GET', `/ops/ledger?orderId=${O}`, OPS)).json;
  const events = (await call(mf, 'GET', `/ops/events?orderId=${O}`, OPS)).json['events'] as { name: string }[];
  return { custodian: ledger['currentCustodian'], entries: ledger['entries'] as { kind: string; payload: Json }[], events };
}
/** The door acts the file logged, as the founder's attestations list them. */
async function actesLogues(mf: Miniflare, O: string): Promise<unknown[]> {
  return (await call(mf, 'GET', `/ops/attestations?orderId=${O}`, OPS)).json['doorActs'] as unknown[];
}
const scellesRetour = (d: { entries: { kind: string; payload: Json }[] }): number =>
  d.entries.filter((e) => e.kind === 'custody_seal_registered' && e.payload['sealKind'] === 'return_seal').length;
async function sain(mf: Miniflare, O: string): Promise<void> {
  expect((await call(mf, 'GET', `/ops/ledger/verify?orderId=${O}`, OPS)).json).toMatchObject({ valid: true, headMatches: true });
}

describe('a return home opens once: the same seal again is answered from the record', () => {
  it('her valid refusal: the opening sent again under a new id answers « opened », and the ledger holds one return seal', async () => {
    const mf = boot('rv');
    const O = 'ord-retour-une-rv';
    await aLaPorte(mf, O, true);
    expect((await probleme(mf, O, 'i-1')).status).toBe(200);
    expect(await retourOuvert(mf, O, 'ro-1')).toEqual({ status: 200, json: { ok: true, kind: 'return_opened' } });
    const avant = await dossier(mf, O);
    expect(scellesRetour(avant)).toBe(1);

    const encore = await retourOuvert(mf, O, 'ro-2');
    expect(await dossier(mf, O), 'no ledger row, no event').toEqual(avant);
    expect(encore).toEqual({ status: 200, json: { ok: true, kind: 'return_opened', duplicate: true } });
    await sain(mf, O);
  }, 60_000);

  it('the same seal sent again twice under new ids answers « opened » each time and logs nothing; another rider with that seal is refused as before', async () => {
    const mf = boot('rl');
    const O = 'ord-retour-une-rl';
    await aLaPorte(mf, O, true);
    expect((await probleme(mf, O, 'i-1')).status).toBe(200);
    expect(await retourOuvert(mf, O, 'ro-1')).toEqual({ status: 200, json: { ok: true, kind: 'return_opened' } });
    const avant = await dossier(mf, O);
    const actesAvant = await actesLogues(mf, O);

    expect(await retourOuvert(mf, O, 'ro-2')).toEqual({ status: 200, json: { ok: true, kind: 'return_opened', duplicate: true } });
    expect(await retourOuvert(mf, O, 'ro-3')).toEqual({ status: 200, json: { ok: true, kind: 'return_opened', duplicate: true } });
    expect(await actesLogues(mf, O), 'no act is logged for the repeats').toEqual(actesAvant);
    expect(await dossier(mf, O), 'no ledger row, no event').toEqual(avant);

    const autre = await call(mf, 'POST', '/rider/return/open', AUTRE_CODE, { orderId: O, command_id: 'ro-autre', returnSealId: `RETSEAL-${O}` });
    expect(autre).toEqual({ status: 409, json: { ok: false, reason: 'not_the_custodian' } });
    expect(await actesLogues(mf, O)).toEqual(actesAvant);
    expect(await dossier(mf, O)).toEqual(avant);
    await sain(mf, O);
  }, 60_000);

  it('another seal on a return already open is refused by name, and nothing reaches the ledger', async () => {
    const mf = boot('rs');
    const O = 'ord-retour-une-rs';
    await aLaPorte(mf, O, true);
    expect((await probleme(mf, O, 'i-1')).status).toBe(200);
    expect((await retourOuvert(mf, O, 'ro-1')).status).toBe(200);
    const avant = await dossier(mf, O);

    const autre = await retourOuvert(mf, O, 'ro-2', `AUTRE-SCELLE-${O}`);
    expect(await dossier(mf, O), 'no ledger row, no event').toEqual(avant);
    expect(autre).toEqual({ status: 409, json: { ok: false, reason: 'return_in_progress' } });
    await sain(mf, O);
  }, 60_000);

  it('the window ended on the buyer\'s refusal: the opening sent again answers « opened », one return seal', async () => {
    const mf = boot('rb');
    const O = 'ord-retour-une-rb';
    await aLaPorte(mf, O, true);
    expect((await accord(mf, O, 'i-1')).status).toBe(200);
    expect((await refus(mf, O, 'r-1', 'insufficient_balance')).status).toBe(200);
    expect((await finDeFenetre(mf, O, 'x-1')).json).toMatchObject({ ok: true, kind: 'window_expired', outcome: { family: 'return', faultClass: 'buyer' } });
    expect(await retourOuvert(mf, O, 'ro-1')).toEqual({ status: 200, json: { ok: true, kind: 'return_opened' } });
    const avant = await dossier(mf, O);

    const encore = await retourOuvert(mf, O, 'ro-2');
    expect(await dossier(mf, O), 'no ledger row, no event').toEqual(avant);
    expect(encore).toEqual({ status: 200, json: { ok: true, kind: 'return_opened', duplicate: true } });
    expect(scellesRetour(avant)).toBe(1);
  }, 60_000);

  it('the founder sent the course home: the opening sent again answers « opened », one return seal', async () => {
    const mf = boot('rf');
    const O = 'ord-retour-une-rf';
    await aLaPorte(mf, O, true);
    expect((await refus(mf, O, 'r-1', 'honest_absence')).status).toBe(200);
    expect((await finDeFenetre(mf, O, 'x-1')).json).toMatchObject({ ok: true, outcome: { family: 'reschedule' } });
    expect((await renvoiFondateur(mf, O, 'ra-1')).json).toMatchObject({ ok: true, kind: 'return_applied' });
    expect(await retourOuvert(mf, O, 'ro-1')).toEqual({ status: 200, json: { ok: true, kind: 'return_opened' } });
    const avant = await dossier(mf, O);

    const encore = await retourOuvert(mf, O, 'ro-2');
    expect(await dossier(mf, O), 'no ledger row, no event').toEqual(avant);
    expect(encore).toEqual({ status: 200, json: { ok: true, kind: 'return_opened', duplicate: true } });
    expect(scellesRetour(avant)).toBe(1);
  }, 60_000);
});

describe('a parcel going home takes no delivery proof', () => {
  it('her valid refusal before any proof: a proof is refused by name, and no proof and no decision reach the ledger', async () => {
    const mf = boot('pv');
    const O = 'ord-retour-une-pv';
    await aLaPorte(mf, O, false);
    expect((await probleme(mf, O, 'i-1')).status).toBe(200);
    const avant = await dossier(mf, O);

    const tardive = await preuve(mf, O, 'e-1');
    const apres = await dossier(mf, O);
    expect(apres, 'no proof and no decision on the ledger').toEqual(avant);
    expect(tardive).toEqual({ status: 409, json: { ok: false, reason: 'return_in_progress' } });
    expect(apres.entries.some((e) => e.kind === 'delivery_evidence')).toBe(false);
    expect(apres.entries.some((e) => e.kind === 'validation_decision' && e.payload['result'] === 'validated')).toBe(false);
  }, 60_000);

  it('the return opened, then a proof: refused by name, nothing on the ledger', async () => {
    const mf = boot('po');
    const O = 'ord-retour-une-po';
    await aLaPorte(mf, O, false);
    expect((await probleme(mf, O, 'i-1')).status).toBe(200);
    expect((await retourOuvert(mf, O, 'ro-1')).status).toBe(200);
    const avant = await dossier(mf, O);

    const tardive = await preuve(mf, O, 'e-1');
    expect(await dossier(mf, O), 'no proof and no decision on the ledger').toEqual(avant);
    expect(tardive).toEqual({ status: 409, json: { ok: false, reason: 'return_in_progress' } });
    await sain(mf, O);
  }, 60_000);

  it('the founder sent the course home after an absence: a proof is refused by name, nothing on the ledger', async () => {
    const mf = boot('pf');
    const O = 'ord-retour-une-pf';
    await aLaPorte(mf, O, false);
    expect((await refus(mf, O, 'r-1', 'honest_absence')).status).toBe(200);
    expect((await finDeFenetre(mf, O, 'x-1')).json).toMatchObject({ ok: true, outcome: { family: 'reschedule' } });
    expect((await renvoiFondateur(mf, O, 'ra-1')).json).toMatchObject({ ok: true, kind: 'return_applied' });
    const avant = await dossier(mf, O);

    const tardive = await preuve(mf, O, 'e-1');
    expect(await dossier(mf, O), 'no proof and no decision on the ledger').toEqual(avant);
    expect(tardive).toEqual({ status: 409, json: { ok: false, reason: 'return_in_progress' } });
  }, 60_000);

  it('a proof already held still answers « already held » once the return is decided', async () => {
    const mf = boot('ph');
    const O = 'ord-retour-une-ph';
    await aLaPorte(mf, O, true);
    expect((await probleme(mf, O, 'i-1')).status).toBe(200);
    const avant = await dossier(mf, O);

    expect(await preuve(mf, O, 'e-2')).toEqual({ status: 409, json: { ok: false, reason: 'evidence_already_submitted' } });
    expect(await dossier(mf, O)).toEqual(avant);
  }, 60_000);
});

describe('an act that already landed, sent again under a new id, is answered from the record', () => {
  it('the window\'s end on her refusal: sent again, it answers the outcome custody recorded, the ledger does not move, and the return then opens', async () => {
    const mf = boot('fb');
    const O = 'ord-retour-une-fb';
    await aLaPorte(mf, O, true);
    expect((await accord(mf, O, 'i-1')).status).toBe(200);
    expect((await refus(mf, O, 'r-1', 'insufficient_balance')).status).toBe(200);
    const fin = await finDeFenetre(mf, O, 'x-1');
    expect(fin.json).toMatchObject({ ok: true, kind: 'window_expired', outcome: { family: 'return', faultClass: 'buyer', attempt: { number: 2 } } });
    const avant = await dossier(mf, O);

    expect(await finTapee(mf, O, 'x-2')).toEqual({ status: 200, json: { ok: true, kind: 'window_expired', outcome: fin.json['outcome'], duplicate: true } });
    expect(await dossier(mf, O), 'no ledger row, no event').toEqual(avant);
    // The road goes on from the answer: the return opens on her seal.
    expect(await retourOuvert(mf, O, 'ro-1')).toEqual({ status: 200, json: { ok: true, kind: 'return_opened' } });
    await sain(mf, O);
  }, 60_000);

  it('the window\'s end on an absence: sent again, it answers the reschedule custody recorded, the ledger does not move', async () => {
    const mf = boot('fa');
    const O = 'ord-retour-une-fa';
    await aLaPorte(mf, O, true);
    expect((await refus(mf, O, 'r-1', 'honest_absence')).status).toBe(200);
    const fin = await finDeFenetre(mf, O, 'x-1');
    expect(fin.json).toMatchObject({ ok: true, kind: 'window_expired', outcome: { family: 'reschedule' } });
    const avant = await dossier(mf, O);

    expect(await finTapee(mf, O, 'x-2')).toEqual({ status: 200, json: { ok: true, kind: 'window_expired', outcome: fin.json['outcome'], duplicate: true } });
    expect(await dossier(mf, O)).toEqual(avant);
  }, 60_000);

  it('once the founder has moved the course since, the window\'s end sent again gets its true refusal', async () => {
    const mf = boot('fm');
    const O = 'ord-retour-une-fm';
    await aLaPorte(mf, O, true);
    expect((await refus(mf, O, 'r-1', 'honest_absence')).status).toBe(200);
    expect((await finDeFenetre(mf, O, 'x-1')).json).toMatchObject({ ok: true, outcome: { family: 'reschedule' } });
    expect((await renvoiFondateur(mf, O, 'ra-1')).json).toMatchObject({ ok: true, kind: 'return_applied' });
    const avant = await dossier(mf, O);

    expect(await finTapee(mf, O, 'x-2')).toEqual({ status: 409, json: { ok: false, reason: 'attempt_out_of_sequence' } });
    expect(await dossier(mf, O)).toEqual(avant);
  }, 60_000);

  it('once the return has opened, the window\'s end sent again gets its true refusal, and nothing reaches the ledger', async () => {
    const mf = boot('fo');
    const O = 'ord-retour-une-fo';
    await aLaPorte(mf, O, true);
    expect((await accord(mf, O, 'i-1')).status).toBe(200);
    expect((await refus(mf, O, 'r-1', 'insufficient_balance')).status).toBe(200);
    expect((await finDeFenetre(mf, O, 'x-1')).json).toMatchObject({ ok: true, kind: 'window_expired', outcome: { family: 'return' } });
    expect((await retourOuvert(mf, O, 'ro-1')).status).toBe(200);
    const avant = await dossier(mf, O);

    expect(await finTapee(mf, O, 'x-2')).toEqual({ status: 409, json: { ok: false, reason: 'return_in_progress' } });
    expect(await dossier(mf, O)).toEqual(avant);
  }, 60_000);

  it('the handover with the same two keys, sent again, answers « returned »; the ledger does not move and the parcel stays with the supplier', async () => {
    const mf = boot('hm');
    const O = 'ord-retour-une-hm';
    await aLaPorte(mf, O, true);
    expect((await accord(mf, O, 'i-1')).status).toBe(200);
    expect((await refus(mf, O, 'r-1', 'insufficient_balance')).status).toBe(200);
    expect((await finDeFenetre(mf, O, 'x-1')).status).toBe(200);
    expect((await retourOuvert(mf, O, 'ro-1')).status).toBe(200);
    await clesDuRetour(mf, O);
    expect(await remiseFournisseur(mf, O, 'h-1')).toEqual({ status: 200, json: { ok: true, kind: 'returned_to_supplier' } });
    const avant = await dossier(mf, O);
    expect(avant.custodian).toBe('seller:supplier-retour-une-1');

    expect(await remiseFournisseur(mf, O, 'h-2')).toEqual({ status: 200, json: { ok: true, kind: 'returned_to_supplier', duplicate: true } });
    expect(await dossier(mf, O), 'no ledger row, no event').toEqual(avant);
    await sain(mf, O);
  }, 60_000);

  it('other keys after the return closed still get the true refusal, and nothing reaches the ledger', async () => {
    const mf = boot('hx');
    const O = 'ord-retour-une-hx';
    await aLaPorte(mf, O, true);
    expect((await accord(mf, O, 'i-1')).status).toBe(200);
    expect((await refus(mf, O, 'r-1', 'insufficient_balance')).status).toBe(200);
    expect((await finDeFenetre(mf, O, 'x-1')).status).toBe(200);
    expect((await retourOuvert(mf, O, 'ro-1')).status).toBe(200);
    await clesDuRetour(mf, O);
    expect((await remiseFournisseur(mf, O, 'h-1')).status).toBe(200);
    const avant = await dossier(mf, O);

    expect(await remiseFournisseur(mf, O, 'h-2', 'AUTRE-CLE-VENDEUR', `RIDERKEY-${O}`)).toEqual({ status: 409, json: { ok: false, reason: 'return_not_open' } });
    expect(await dossier(mf, O)).toEqual(avant);
  }, 60_000);
});
