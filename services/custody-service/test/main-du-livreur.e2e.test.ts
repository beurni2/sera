import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { lignesDuJournal } from './porte-banc';
import { httpCustodyActs, type CustodyAnswer } from '../../../apps/rider-app/src/net/custody-acts';

/**
 * ═══ CUSTODY'S FILE NAMES THE HAND, WHATEVER LOGISTICS' BOOK SAYS ═══
 *
 * SE-I04: « Every package has exactly one current custodian; task status
 * alone MUST NOT be custody truth. » Logistics' book says whose course an
 * order is on; custody's file says whose hands the parcel is in. The two can
 * part — a book put back to an earlier moment can hand a finished course to
 * another rider — and then the book's rider must not act on a parcel the file
 * places with someone else. Every door act after the seal holds that line in
 * custody's own object: refused `409 not_the_custodian`, nothing written.
 *
 * And a parcel the founder declared lost while it was going home is no
 * longer the rider's to hand over: the two keys at the stall are refused
 * `custody_not_with_courier`, nothing written, the parcel still lost.
 *
 * The REAL bundled custody Worker, driven by the rider app's OWN custody port
 * (`httpCustodyActs`). The logistics stand-in is porte-holder.e2e's, certified
 * there, with ONE difference: its book is per order, so it can say « this
 * order's course is R2's » (`courseAcceptee: true`) while custody's file holds
 * R1. The outcome is asked of custody's ledger, events, head, attestations and
 * command rows, and of what each receiver saw.
 */

const SCRIPT = 'dist-worker/worker.mjs';
const OPS = 'test-ops-secret-main-0001';
const PRODUCE_KEY = 'test-produce-secret-main-0001';
const SHOP_ARM_KEY = 'test-shop-arm-secret-main-0001';
const SHOP_WIRE_KEY = 'test-progress-secret-main-01';
const VERIFY_KEY = 'test-rider-verify-secret-main';
const LIVREE_KEY = 'test-course-livree-secret-main';
const TIMEOUT = 60_000;

const R1 = 'rider-main-0001';
const R1_CODE = 'SR-MAIN-PERSONAL-0001';
const R2 = 'rider-main-0002';
const R2_CODE = 'SR-MAIN-PERSONAL-0002';
const SUPPLIER = 'supplier-main-1';
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };
const T = '2026-12-09T09:00:00.000Z';
const DOOR = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR';

type Json = Record<string, unknown>;
interface Seen {
  shop: { path: string; body: Json }[];
  logistics: { path: string; body: Json }[];
}
/** Logistics' book: whose course each order is on. */
type Livre = Map<string, string>;

const dirs: string[] = [];
let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose().catch(() => undefined)));
  live = [];
});
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function shopStub(seen: Seen) {
  return async (request: Request): Promise<Response> => {
    if (request.headers.get('Authorization') !== `Bearer ${SHOP_WIRE_KEY}`) return Response.json({ error: 'unauthorized' }, { status: 401 });
    seen.shop.push({ path: new URL(request.url).pathname, body: (await request.json().catch(() => ({}))) as Json });
    return Response.json({ ok: true, status: 'recorded' });
  };
}

function logisticsStub(seen: Seen, livre: Livre) {
  return async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;
    const auth = request.headers.get('Authorization') ?? '';
    if (path === '/verify/rider-code') {
      if (auth !== `Bearer ${VERIFY_KEY}`) return Response.json({ error: 'unauthorized' }, { status: 401 });
      const body = (await request.json().catch(() => null)) as Json | null;
      const code = String(body?.['code'] ?? '');
      const riderId = code === R1_CODE ? R1 : code === R2_CODE ? R2 : null;
      if (riderId === null) return Response.json({ error: 'unauthorized' }, { status: 401 });
      // As logistics-do.ts answers: the course question only when an order is named.
      if (body?.['orderId'] === undefined) return Response.json({ ok: true, riderId });
      return Response.json({ ok: true, riderId, courseAcceptee: livre.get(String(body['orderId'])) === riderId });
    }
    if (path.startsWith('/produce/')) {
      if (auth !== `Bearer ${LIVREE_KEY}`) return Response.json({ error: 'unauthorized' }, { status: 401 });
      seen.logistics.push({ path, body: (await request.json().catch(() => ({}))) as Json });
      return Response.json({ ok: true, status: 'recorded' });
    }
    return Response.json({ ok: false, reason: 'not_found' }, { status: 404 });
  };
}

interface Banc {
  mf: Miniflare;
  dir: string;
  seen: Seen;
  livre: Livre;
}

function banc(tag: string): Banc {
  const dir = mkdtempSync(join(tmpdir(), `custody-main-${tag}-`));
  dirs.push(dir);
  const seen: Seen = { shop: [], logistics: [] };
  const livre: Livre = new Map();
  const mf = new Miniflare({
    modules: true,
    scriptPath: SCRIPT,
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: dir,
    serviceBindings: { LOGISTICS: logisticsStub(seen, livre), SHOP_PROGRESS: shopStub(seen) },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: OPS,
      SERA_RIDER_VERIFY_SECRET: VERIFY_KEY,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SHOP_ARM_SECRET: SHOP_ARM_KEY,
      SHOP_PROGRESS_SECRET: SHOP_WIRE_KEY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
    },
  });
  live.push(mf);
  return { mf, dir, seen, livre };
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

/** The rider app's own port, pointed at the real Worker. */
function port(mf: Miniflare) {
  const fetchFn = ((url: string, init?: RequestInit) => mf.dispatchFetch(url, init as never)) as unknown as typeof globalThis.fetch;
  return httpCustodyActs('http://custody', { current: () => 'online' as const }, fetchFn as never);
}
const id = (s: string) => s as never;
const recorded = (a: CustodyAnswer, what: string): void => expect(a.kind, `${what}: ${JSON.stringify(a)}`).toBe('recorded');

/** Opened, both machine codes armed; R1's course in logistics' book; R1 checks and seals: the parcel is R1's. */
async function sienne(b: Banc, O: string): Promise<void> {
  b.livre.set(O, R1);
  expect((await call(b.mf, 'POST', '/produce/order/open', PRODUCE_KEY, {
    orderId: O, taskId: `task-${O}`, packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: SUPPLIER, paymentMode: DOOR,
  })).status).toBe(200);
  expect((await call(b.mf, 'POST', '/produce/secrets/arm', PRODUCE_KEY, { orderId: O, command_id: `arm-p-${O}`, kind: 'pickup_verification_code', secret: `PICKUP-${O}` })).status).toBe(200);
  expect((await call(b.mf, 'POST', '/produce-shop/secrets/arm', SHOP_ARM_KEY, { orderId: O, command_id: `arm-d-${O}`, kind: 'buyer_drop_code', secret: `DROP-${O}` })).status).toBe(200);
  const acts = port(b.mf);
  recorded(await acts.verifyPickup({ commandId: id(`v-${O}`), orderId: O, presentedPickupCode: `PICKUP-${O}`, evidenceBundleId: `ev-${O}`, dwellSec: 150, checkResults: ALL_PASS }, R1_CODE), 'check');
  recorded(await acts.beginCustody({ commandId: id(`b-${O}`), orderId: O, custodySealId: `SEAL-${O}`, sealPhotoRefs: [] }, R1_CODE), 'seal');
  expect(await gardien(b.mf, O)).toBe(`courier:${R1}`);
}
const enRoute = async (b: Banc, O: string): Promise<void> => recorded(await port(b.mf).depart(R1_CODE, O, id(`dep-${O}`)), 'depart');
const arrive = async (b: Banc, O: string): Promise<void> => recorded(await port(b.mf).arrive(R1_CODE, O, id(`arr-${O}`)), 'arrive');
const preuve = (O: string, cmd: string) => ({
  commandId: id(cmd), orderId: O, custodySealId: `SEAL-${O}`, taskId: `task-${O}`, packageId: `pkg-${O}`, artifacts: [], capturedAt: T,
});
const aPreuve = async (b: Banc, O: string): Promise<void> => recorded(await port(b.mf).submitDeliveryEvidence(preuve(O, `e-${O}`), R1_CODE), 'evidence');
const inspection = (O: string, cmd: string, buyerAccepts: boolean) => ({
  commandId: id(cmd), orderId: O, inspectionCategory: 'uncategorised_conservative',
  packageOpened: false, manufacturerSealOpened: false, custodySealIntact: true,
  buyerAccepts, ...(buyerAccepts ? {} : { refusalColumn: 'valid' as const }),
  startedAt: T, completedAt: T, evidenceBundleId: `eb-door-${O}`,
});
/** Her accord at the door: a pay-at-door course then waits for her payment, or her refusal of it. */
const accord = async (b: Banc, O: string): Promise<void> => recorded(await port(b.mf).recordDoorInspection(inspection(O, `i-${O}`, true), R1_CODE), 'accord');
/** Her valid refusal at the door: the parcel goes home on the seller's or Séra's fault. */
const refusValide = async (b: Banc, O: string): Promise<void> => recorded(await port(b.mf).recordDoorInspection(inspection(O, `i-${O}`, false), R1_CODE), 'valid refusal');
const retourOuvert = async (b: Banc, O: string): Promise<void> =>
  recorded(await port(b.mf).openReturn({ commandId: id(`ro-${O}`), orderId: O, returnSealId: `RETSEAL-${O}` }, R1_CODE), 'return open');
async function clesArmees(b: Banc, O: string): Promise<{ sellerKey: string; riderKey: string }> {
  const cles = { sellerKey: `VEND-${O}`, riderKey: `LIVR-${O}` };
  for (const [kind, secret] of [['seller_return_acceptance', cles.sellerKey], ['rider_return_confirmation', cles.riderKey]] as const) {
    expect((await call(b.mf, 'POST', '/produce/secrets/arm', PRODUCE_KEY, { orderId: O, command_id: `arm-${kind}-${O}`, kind, secret })).status).toBe(200);
  }
  return cles;
}

async function gardien(mf: Miniflare, O: string): Promise<unknown> {
  return (await call(mf, 'GET', `/ops/ledger?orderId=${O}`, OPS)).json['currentCustodian'];
}

/** Everything a refused act could touch: the ledger, events, head, attestations, the command rows, and each receiver. */
async function photo(b: Banc, O: string): Promise<string> {
  // The wires flush on an alarm: wait until both receivers have been quiet for a full second.
  let n = -1;
  for (let i = 0; i < 40 && n !== b.seen.shop.length + b.seen.logistics.length; i += 1) {
    n = b.seen.shop.length + b.seen.logistics.length;
    await new Promise((r) => setTimeout(r, 1_000));
  }
  const ledger = (await call(b.mf, 'GET', `/ops/ledger?orderId=${O}`, OPS)).json;
  const events = (await call(b.mf, 'GET', `/ops/events?orderId=${O}`, OPS)).json;
  const head = (await call(b.mf, 'GET', `/ops/ledger/verify?orderId=${O}`, OPS)).json;
  const att = (await call(b.mf, 'GET', `/ops/attestations?orderId=${O}`, OPS)).json;
  return JSON.stringify({ ledger, events, head, att, lignes: lignesDuJournal(b.dir), shop: b.seen.shop, logistics: b.seen.logistics });
}

const PAS_LA_MAIN = { kind: 'refused', reason: 'not_the_custodian' };

/** Logistics' book now names R2 for the order; R2 acts; custody refuses by name and nothing moves. */
async function r2Refuse(b: Banc, O: string, acte: (acts: ReturnType<typeof port>) => Promise<CustodyAnswer>): Promise<void> {
  const avant = await photo(b, O);
  b.livre.set(O, R2);
  const answer = await acte(port(b.mf));
  expect(answer, 'refused by name').toMatchObject(PAS_LA_MAIN);
  expect(await photo(b, O), 'nothing written, nothing sent').toBe(avant);
  expect(await gardien(b.mf, O), 'the parcel is still R1\'s').toBe(`courier:${R1}`);
}

describe('logistics\' book names R2, custody\'s file holds R1: every door act after the seal is R1\'s alone', () => {
  it('« En route », before R1 left', async () => {
    const b = banc('dep');
    const O = 'ord-main-dep';
    await sienne(b, O);
    await r2Refuse(b, O, (a) => a.depart(R2_CODE, O, id('r2-dep')));
    // R1's own act still goes through: the refusal named the hand, not the road.
    b.livre.set(O, R1);
    recorded(await port(b.mf).depart(R1_CODE, O, id(`dep-${O}`)), 'R1 departs');
  }, TIMEOUT);

  it('« En route », after R1 left: no « already done » for another hand', async () => {
    const b = banc('dep-deja');
    const O = 'ord-main-dep-deja';
    await sienne(b, O);
    await enRoute(b, O);
    await r2Refuse(b, O, (a) => a.depart(R2_CODE, O, id('r2-dep-deja')));
  }, TIMEOUT);

  it('« Je suis arrivé », R1 on the road', async () => {
    const b = banc('arr');
    const O = 'ord-main-arr';
    await sienne(b, O);
    await enRoute(b, O);
    await r2Refuse(b, O, (a) => a.arrive(R2_CODE, O, id('r2-arr')));
  }, TIMEOUT);

  it('« Je suis arrivé », after R1 arrived: no « already done » for another hand', async () => {
    const b = banc('arr-deja');
    const O = 'ord-main-arr-deja';
    await sienne(b, O);
    await enRoute(b, O);
    await arrive(b, O);
    await r2Refuse(b, O, (a) => a.arrive(R2_CODE, O, id('r2-arr-deja')));
  }, TIMEOUT);

  it('the photo at her door', async () => {
    const b = banc('preuve');
    const O = 'ord-main-preuve';
    await sienne(b, O);
    await enRoute(b, O);
    await arrive(b, O);
    await r2Refuse(b, O, (a) => a.submitDeliveryEvidence(preuve(O, 'r2-preuve'), R2_CODE));
  }, TIMEOUT);

  it('her accord at the door', async () => {
    const b = banc('accord');
    const O = 'ord-main-accord';
    await sienne(b, O);
    await enRoute(b, O);
    await arrive(b, O);
    await aPreuve(b, O);
    await r2Refuse(b, O, (a) => a.recordDoorInspection(inspection(O, 'r2-accord', true), R2_CODE));
  }, TIMEOUT);

  it('her code, the hand-over', async () => {
    const b = banc('remise');
    const O = 'ord-main-remise';
    await sienne(b, O);
    await enRoute(b, O);
    await arrive(b, O);
    await aPreuve(b, O);
    await r2Refuse(b, O, (a) => a.confirmDrop({ commandId: id('r2-remise'), orderId: O, dropCode: `DROP-${O}` }, R2_CODE));
  }, TIMEOUT);

  it('a refusal at the door', async () => {
    const b = banc('refus');
    const O = 'ord-main-refus';
    await sienne(b, O);
    await enRoute(b, O);
    await arrive(b, O);
    await aPreuve(b, O);
    await accord(b, O);
    await r2Refuse(b, O, (a) => a.refuseAtDoor({ commandId: id('r2-refus'), orderId: O, reasonCode: 'insufficient_balance' }, R2_CODE));
  }, TIMEOUT);

  it('the end of her window', async () => {
    const b = banc('delai');
    const O = 'ord-main-delai';
    await sienne(b, O);
    await enRoute(b, O);
    await arrive(b, O);
    await aPreuve(b, O);
    await accord(b, O);
    recorded(await port(b.mf).refuseAtDoor({ commandId: id(`r-${O}`), orderId: O, reasonCode: 'insufficient_balance' }, R1_CODE), 'R1 refusal');
    await r2Refuse(b, O, (a) => a.expireWindow(R2_CODE, O, id('r2-delai')));
  }, TIMEOUT);

  it('« Préparer le retour »', async () => {
    const b = banc('retour');
    const O = 'ord-main-retour';
    await sienne(b, O);
    await enRoute(b, O);
    await arrive(b, O);
    await aPreuve(b, O);
    await refusValide(b, O);
    await r2Refuse(b, O, (a) => a.openReturn({ commandId: id('r2-retour'), orderId: O, returnSealId: `RETSEAL-${O}` }, R2_CODE));
  }, TIMEOUT);

  it('the two keys at the stall — and the keys R2 tried are not spent', async () => {
    const b = banc('remise-retour');
    const O = 'ord-main-remise-retour';
    await sienne(b, O);
    await enRoute(b, O);
    await arrive(b, O);
    await aPreuve(b, O);
    await refusValide(b, O);
    await retourOuvert(b, O);
    const cles = await clesArmees(b, O);
    await r2Refuse(b, O, (a) => a.completeReturn({ commandId: id('r2-cles'), orderId: O, ...cles }, R2_CODE));
    b.livre.set(O, R1);
    recorded(await port(b.mf).completeReturn({ commandId: id(`h-${O}`), orderId: O, ...cles }, R1_CODE), 'R1 hands it home');
    expect(await gardien(b.mf, O)).toBe(`seller:${SUPPLIER}`);
  }, TIMEOUT);

  it('control — a rider logistics\' book does not name is stopped at the door, before custody\'s object', async () => {
    const b = banc('livre');
    const O = 'ord-main-livre';
    await sienne(b, O);
    await enRoute(b, O);
    await arrive(b, O);
    const avant = await photo(b, O);
    const answer = await port(b.mf).submitDeliveryEvidence(preuve(O, 'r2-hors-livre'), R2_CODE);
    expect(answer).toMatchObject({ kind: 'refused', reason: 'rider_not_assigned' });
    expect(await photo(b, O)).toBe(avant);
  }, TIMEOUT);
});

describe('a parcel declared lost while it was going home', () => {
  it('the holder\'s two keys at the stall are refused by name; nothing written; the parcel stays lost', async () => {
    const b = banc('perdu');
    const O = 'ord-main-perdu';
    await sienne(b, O);
    await enRoute(b, O);
    await arrive(b, O);
    await aPreuve(b, O);
    await refusValide(b, O);
    await retourOuvert(b, O);
    const cles = await clesArmees(b, O);
    expect((await call(b.mf, 'POST', '/produce/colis/perdu', PRODUCE_KEY, { orderId: O, command_id: `perdu-${O}`, amount: 9_000 })).status).toBe(200);
    expect(await gardien(b.mf, O)).toBe('lost:sera');
    const avant = await photo(b, O);
    const answer = await port(b.mf).completeReturn({ commandId: id(`h-${O}`), orderId: O, ...cles }, R1_CODE);
    expect(answer).toMatchObject({ kind: 'refused', reason: 'custody_not_with_courier' });
    const [a, c] = [JSON.parse(avant), JSON.parse(await photo(b, O))] as Record<string, unknown>[];
    for (const k of ['ledger', 'events', 'head', 'shop', 'logistics']) expect(c![k], `${k}: nothing written, nothing sent`).toEqual(a![k]);
    // Like every act that reaches custody's rules, the attempt is kept on record — as refused, moving nothing.
    expect((c!['lignes'] as { rows: number }).rows, 'one row: the refused attempt').toBe((a!['lignes'] as { rows: number }).rows + 1);
    const actes = (c!['att'] as { doorActs: Json[] }).doorActs;
    expect(actes.slice(0, -1)).toEqual((a!['att'] as { doorActs: Json[] }).doorActs);
    expect(actes.at(-1)).toMatchObject({ kind: 'return_handover', riderId: R1, outcome: 'custody_not_with_courier', recorded: false });
    expect(await gardien(b.mf, O)).toBe('lost:sera');
  }, TIMEOUT);
});
