import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DeliveryValidatedEventSchema } from '@platform/contracts';
import { Miniflare } from 'miniflare';
import { afterAll, describe, expect, it } from 'vitest';
import { httpCustodyActs } from '../../../apps/rider-app/src/net/custody-acts';

/**
 * ═══ A CODE STILL ON ITS WAY IS TOLD AS « WAITING », NEVER AS « WRONG » ═══
 *
 * The buyer's code reaches custody from Shop+, the pickup code from
 * logistics, each on its own wire. A rider at her door, or at the stall, can
 * present the right code a moment before custody holds it. That is a
 * waiting truth: nothing is wrong with the code, and the same code works the
 * moment its arm lands. So custody answers it by name — `drop_code_not_yet`,
 * `pickup_code_not_yet` — and:
 *
 *   · it is never a strike (CODE-BLOQUE-1: « A code not armed yet never
 *     counts »), never moves the parcel, never writes the ledger;
 *   · a code that IS armed and wrong is still `drop_code_refused` /
 *     `pickup_code_refused`, and still strikes; the five-try lock is unchanged;
 *   · the answer is logged like any refusal, so the same command id replays
 *     it — the app's next tap is a fresh act;
 *   · the pickup arm's redelivery never reads a waiting answer as the code
 *     having been used.
 *
 * Driven on the REAL bundled custody Worker through the rider app's OWN
 * custody port, the ledger and the receivers asked for every outcome.
 */

const SCRIPT = 'dist-worker/worker.mjs';
const OPS = 'test-ops-secret-pasencore-01';
const PRODUCE_KEY = 'test-produce-secret-pasencore';
const SHOP_ARM_KEY = 'test-shop-arm-secret-pasenc1';
const SHOP_WIRE_KEY = 'test-progress-secret-pasenc01';
const VERIFY_KEY = 'test-rider-verify-pasencore01';
const LIVREE_KEY = 'test-course-livree-pasencore1';
const TIMEOUT = 90_000;

const R1 = 'rider-pasencore-0001';
const R1_CODE = 'SR-PASENCORE-PERSONAL-0001';
const SUPPLIER = 'supplier-pasencore-1';
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };

const dirs: string[] = [];
function freshDir(tag: string): string {
  const d = mkdtempSync(join(tmpdir(), `custody-pasencore-${tag}-`));
  dirs.push(d);
  return d;
}
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

type Json = Record<string, unknown>;
interface Seen {
  shop: { path: string; body: Json }[];
}

/**
 * Shop+'s progress door for the one message these tests send: its key, then
 * a canonical `delivery.validated.v1` (DeliveryValidatedEventSchema, the
 * check the real door runs after its field checks) or its one 400.
 */
function shopStub(seen: Seen) {
  return async (request: Request): Promise<Response> => {
    if (request.headers.get('Authorization') !== `Bearer ${SHOP_WIRE_KEY}`) {
      return Response.json({ error: 'unauthorized' }, { status: 401 });
    }
    const body = (await request.json().catch(() => null)) as Json | null;
    if (!DeliveryValidatedEventSchema.safeParse(body).success) return Response.json({ ok: false, reason: 'event_not_canonical' }, { status: 400 });
    seen.shop.push({ path: new URL(request.url).pathname, body: body! });
    return Response.json({ ok: true, status: 'recorded' });
  };
}

function logisticsStub() {
  return async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;
    const auth = request.headers.get('Authorization') ?? '';
    if (path === '/verify/rider-code') {
      if (auth !== `Bearer ${VERIFY_KEY}`) return Response.json({ error: 'unauthorized' }, { status: 401 });
      const body = (await request.json().catch(() => null)) as Json | null;
      if (body?.['code'] !== R1_CODE) return Response.json({ error: 'unauthorized' }, { status: 401 });
      return Response.json(body['orderId'] === undefined ? { ok: true, riderId: R1 } : { ok: true, riderId: R1, courseAcceptee: true });
    }
    if (path.startsWith('/produce/')) {
      if (auth !== `Bearer ${LIVREE_KEY}`) return Response.json({ error: 'unauthorized' }, { status: 401 });
      return Response.json({ ok: true, status: 'recorded' });
    }
    return Response.json({ ok: false, reason: 'not_found' }, { status: 404 });
  };
}

function boot(dir: string, seen: Seen): Miniflare {
  return new Miniflare({
    modules: true,
    scriptPath: SCRIPT,
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: dir,
    serviceBindings: { LOGISTICS: logisticsStub(), SHOP_PROGRESS: shopStub(seen) },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: OPS,
      SERA_RIDER_VERIFY_SECRET: VERIFY_KEY,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SHOP_ARM_SECRET: SHOP_ARM_KEY,
      SHOP_PROGRESS_SECRET: SHOP_WIRE_KEY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
    },
  });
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

function appPort(mf: Miniflare) {
  const fetchFn = ((url: string, init?: RequestInit) => mf.dispatchFetch(url, init as never)) as unknown as typeof globalThis.fetch;
  return httpCustodyActs('http://custody', { current: () => 'online' as const }, fetchFn as never);
}
const id = (s: string) => s as never;

async function open(mf: Miniflare, orderId: string): Promise<void> {
  expect((await call(mf, 'POST', '/produce/order/open', PRODUCE_KEY, {
    orderId, taskId: `task-${orderId}`, packageId: `pkg-${orderId}`, correlationId: `corr-${orderId}`,
    supplierId: SUPPLIER, paymentMode: 'FULL_PREPAY',
  })).status).toBe(200);
}
const armPickup = (mf: Miniflare, orderId: string) => call(mf, 'POST', '/produce/secrets/arm', PRODUCE_KEY, {
  orderId, command_id: `arm-p-${orderId}`, kind: 'pickup_verification_code', secret: `PICKUP-${orderId}`,
});
async function armDrop(mf: Miniflare, orderId: string, drop: string): Promise<void> {
  const r = await call(mf, 'POST', '/produce-shop/secrets/arm', SHOP_ARM_KEY, {
    orderId, command_id: `arm-d-${orderId}`, kind: 'buyer_drop_code', secret: drop,
  });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
}

const verifyBody = (orderId: string, commandId: string, code = `PICKUP-${orderId}`) => ({
  command_id: commandId, orderId, presentedPickupCode: code, evidenceBundleId: `ev-${orderId}`, dwellSec: 150, checkResults: ALL_PASS,
});
const verify = (mf: Miniflare, orderId: string, commandId: string, code = `PICKUP-${orderId}`) =>
  appPort(mf).verifyPickup({
    commandId: id(commandId), orderId, presentedPickupCode: code, evidenceBundleId: `ev-${orderId}`, dwellSec: 150, checkResults: ALL_PASS,
  }, R1_CODE);

/** Verified, sealed, on the road, at her door with the handoff photographed: R1 holds the parcel. */
async function atTheDoor(mf: Miniflare, orderId: string): Promise<void> {
  const acts = appPort(mf);
  expect((await armPickup(mf, orderId)).status).toBe(200);
  expect((await verify(mf, orderId, `v-${orderId}`)).kind).toBe('recorded');
  expect((await acts.beginCustody({ commandId: id(`b-${orderId}`), orderId, custodySealId: `SEAL-${orderId}`, sealPhotoRefs: [] }, R1_CODE)).kind).toBe('recorded');
  expect((await acts.depart(R1_CODE, orderId, id(`dep-${orderId}`))).kind).toBe('recorded');
  expect((await acts.arrive(R1_CODE, orderId, id(`arr-${orderId}`))).kind).toBe('recorded');
  expect(await acts.submitDeliveryEvidence({
    commandId: id(`e-${orderId}`), orderId, custodySealId: `SEAL-${orderId}`,
    taskId: `task-${orderId}`, packageId: `pkg-${orderId}`, artifacts: [], capturedAt: new Date().toISOString(),
  }, R1_CODE)).toMatchObject({ kind: 'recorded' });
  expect(await custodian(mf, orderId)).toBe(`courier:${R1}`);
}

const drop = (mf: Miniflare, orderId: string, commandId: string, code: string) =>
  appPort(mf).confirmDrop({ commandId: id(commandId), orderId, dropCode: code }, R1_CODE);

async function custodian(mf: Miniflare, orderId: string): Promise<unknown> {
  return (await call(mf, 'GET', `/ops/ledger?orderId=${orderId}`, OPS)).json['currentCustodian'];
}
async function ledger(mf: Miniflare, orderId: string): Promise<Json> {
  return (await call(mf, 'GET', `/ops/ledger?orderId=${orderId}`, OPS)).json;
}
async function lockAlerts(mf: Miniflare, orderId: string): Promise<unknown[]> {
  const events = (await call(mf, 'GET', `/ops/events?orderId=${orderId}`, OPS)).json['events'] as { name: string; payload: Json }[];
  return events.filter((e) => e.name === 'reconciliation.alert.v1' && e.payload['scenario'] === 'drop_code_locked');
}
async function locked(mf: Miniflare, orderId: string): Promise<unknown> {
  return (await call(mf, 'GET', `/ops/drop-code/lock?orderId=${orderId}`, OPS)).json['locked'];
}
async function waitFor(what: string, ok: () => boolean, ms = 10_000): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${what} never happened`);
}
const refused = (reason: string) => ({ kind: 'refused', reason });

describe('a code still on its way is told as waiting', () => {
  it('the buyer\'s right code before its arm: waiting, five times, no strike, the parcel stays with the rider; once armed, four wrong codes still do not lock, and the same code delivers', async () => {
    const seen: Seen = { shop: [] };
    const mf = boot(freshDir('drop'), seen);
    const U = 'ord-pasencore-drop';
    const RIGHT = 'DROP-PASENCORE-1';
    await open(mf, U);
    await atTheDoor(mf, U);
    const before = await ledger(mf, U);

    for (let i = 1; i <= 5; i += 1) {
      expect(await drop(mf, U, `early-${i}`, RIGHT), `early try ${i}`).toEqual(refused('drop_code_not_yet'));
    }
    expect(await custodian(mf, U)).toBe(`courier:${R1}`);
    expect(await ledger(mf, U), 'the ledger did not move').toEqual(before);
    expect(await locked(mf, U)).toBe(false);
    expect(await lockAlerts(mf, U)).toEqual([]);
    // Logged like any refusal: the same command id replays the same answer.
    expect(await call(mf, 'POST', '/rider/delivery/drop', R1_CODE, { command_id: 'early-1', orderId: U, dropCode: RIGHT }))
      .toEqual({ status: 409, json: { ok: false, reason: 'drop_code_not_yet', duplicate: true } });

    // Her code lands. The five waiting tries counted nothing: four wrong codes are refused, not locked.
    await armDrop(mf, U, RIGHT);
    for (let i = 1; i <= 4; i += 1) {
      expect(await drop(mf, U, `wrong-${i}`, `WRONG-${i}`), `wrong try ${i}`).toEqual(refused('drop_code_refused'));
    }
    expect(await locked(mf, U)).toBe(false);

    const done = await drop(mf, U, 'right-after-arm', RIGHT);
    expect(done, JSON.stringify(done)).toMatchObject({ kind: 'recorded', body: { status: 'custody_with_customer' } });
    expect(await custodian(mf, U)).toBe('customer');
    await waitFor('the delivery message at Shop+', () => seen.shop.some((h) => (h.body['payload'] as Json)['order_id'] === U));
    await new Promise((r) => setTimeout(r, 500));
    expect(seen.shop.filter((h) => (h.body['payload'] as Json)['order_id'] === U), 'once').toHaveLength(1);
    await mf.dispose();
  }, TIMEOUT);

  it('the pickup code before its arm: waiting, nothing written; the arm\'s redelivery does not call it used; once armed, a fresh check is accepted and the seal begins custody', async () => {
    const seen: Seen = { shop: [] };
    const mf = boot(freshDir('pickup'), seen);
    const P = 'ord-pasencore-pickup';
    await open(mf, P);
    const before = await ledger(mf, P);

    expect(await verify(mf, P, 'v-early'), 'the check before the arm').toEqual(refused('pickup_code_not_yet'));
    expect(await ledger(mf, P), 'the ledger did not move').toEqual(before);
    expect(await call(mf, 'POST', '/rider/verification', R1_CODE, verifyBody(P, 'v-early')), 'the same id replays the logged answer')
      .toEqual({ status: 409, json: { ok: false, kind: 'invalid', reason: 'pickup_code_not_yet', detail: 'secret_unknown', duplicate: true } });

    const armed = await armPickup(mf, P);
    expect(armed).toEqual({ status: 200, json: { ok: true, status: 'armed', kind: 'pickup_verification_code' } });
    const redelivered = await armPickup(mf, P);
    expect(redelivered.status).toBe(200);
    expect(redelivered.json['spent'], 'a waiting answer never spent the code').toBeUndefined();

    const accepted = await verify(mf, P, 'v-after-arm');
    expect(accepted, JSON.stringify(accepted)).toMatchObject({ kind: 'recorded', body: { ok: true, kind: 'accepted' } });
    const sealed = await appPort(mf).beginCustody({ commandId: id(`b-${P}`), orderId: P, custodySealId: `SEAL-${P}`, sealPhotoRefs: [] }, R1_CODE);
    expect(sealed).toMatchObject({ kind: 'recorded', body: { status: 'custody_with_courier' } });
    expect(await custodian(mf, P)).toBe(`courier:${R1}`);
    expect((await armPickup(mf, P)).json['spent'], 'now the code was used').toBe(true);
    await mf.dispose();
  }, TIMEOUT);
});

describe('the code rules that stand', () => {
  it('an armed, wrong pickup code is still refused as wrong', async () => {
    const mf = boot(freshDir('pickup-faux'), { shop: [] });
    const W = 'ord-pasencore-pickup-faux';
    await open(mf, W);
    expect((await armPickup(mf, W)).status).toBe(200);
    const before = await ledger(mf, W);
    expect(await verify(mf, W, 'v-wrong', 'PICKUP-NOT-THIS-ONE')).toEqual(refused('pickup_code_refused'));
    expect(await call(mf, 'POST', '/rider/verification', R1_CODE, verifyBody(W, 'v-wrong', 'PICKUP-NOT-THIS-ONE')))
      .toEqual({ status: 409, json: { ok: false, kind: 'invalid', reason: 'pickup_code_refused', detail: 'secret_mismatch', duplicate: true } });
    expect(await ledger(mf, W)).toEqual(before);
    expect(await verify(mf, W, 'v-right')).toMatchObject({ kind: 'recorded', body: { kind: 'accepted' } });
    await mf.dispose();
  }, TIMEOUT);

  it('an armed buyer\'s code: wrong is refused as wrong and strikes; the fifth locks; the right code is then refused as locked', async () => {
    const mf = boot(freshDir('lock'), { shop: [] });
    const L = 'ord-pasencore-lock';
    const RIGHT = 'DROP-PASENCORE-LOCK';
    await open(mf, L);
    await atTheDoor(mf, L);
    await armDrop(mf, L, RIGHT);
    for (let i = 1; i <= 4; i += 1) expect(await drop(mf, L, `w-${i}`, `WRONG-L-${i}`), `wrong try ${i}`).toEqual(refused('drop_code_refused'));
    expect(await drop(mf, L, 'w-5', 'WRONG-L-5')).toEqual(refused('drop_code_locked'));
    expect(await drop(mf, L, 'right-locked', RIGHT)).toEqual(refused('drop_code_locked'));
    expect(await locked(mf, L)).toBe(true);
    expect(await lockAlerts(mf, L)).toHaveLength(1);
    expect(await custodian(mf, L)).toBe(`courier:${R1}`);
    await mf.dispose();
  }, TIMEOUT);
});
