import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deserialize, serialize } from 'node:v8';
import { TransitMessageV1Schema } from '@platform/contracts';
import { Miniflare } from 'miniflare';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { httpCustodyActs } from '../../../apps/rider-app/src/net/custody-acts';

/**
 * ═══ THE RIDER'S ARRIVAL ALWAYS REACHES SHOP+ ═══
 *
 * Her code page opens on the rider's arrival fact (founder ruling,
 * VRAI-ROUTE: « the code appears only after the rider's arrival fact »), and
 * that fact reaches her only as the transit wire's `arrivee` message. So the
 * message must leave whatever else the wire is doing when « Je suis arrivé »
 * lands:
 *
 *   · a departure message still out at Shop+ when the arrival commits — the
 *     arrival is sent too, once;
 *   · a file whose book says « arrived » with no arrival message in its
 *     outbox — the next touch of the file (the rider's re-tap, or logistics'
 *     `/wires/reviver` on the founder's board read) rebuilds it from the
 *     book's own instant, and sends it once;
 *   · that rebuild is written even while another message's retry holds the
 *     wake, and goes out at that wake;
 *   · it never invents an arrival the book does not hold, and never touches
 *     an arrival message that exists, whatever its state.
 *
 * Driven on the REAL bundled custody Worker through the rider app's OWN
 * custody port. Shop+ is stood in by its transit door, answering exactly
 * what the real door answers (certified below, line by line). Outcomes are
 * asked of Shop+'s record and of custody's own stored outbox, never believed
 * from an answer alone.
 */

const SCRIPT = 'dist-worker/worker.mjs';
const OPS = 'test-ops-secret-arrivee-0001';
const PRODUCE_KEY = 'test-produce-secret-arrivee-1';
const SHOP_ARM_KEY = 'test-shop-arm-secret-arrivee';
const SHOP_SERA_KEY = 'test-shop-progress-arrivee-01';
const SHOP_BOUTIK_KEY = 'test-shop-boutik-arrivee-0001';
const VERIFY_KEY = 'test-rider-verify-arrivee-001';
const LIVREE_KEY = 'test-course-livree-arrivee-01';
const TIMEOUT = 60_000;

const R1 = 'rider-arrivee-0001';
const R1_CODE = 'SR-ARRIVEE-PERSONAL-0001';
const SUPPLIER = 'supplier-arrivee-1';
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };

const TRANSIT_KEY = 'custody:transit:v1';
const TRANSIT_OUTBOX_KEY = 'custody:transit-outbox:v1';
/** Every wire's first retry: `min(30 s · 2^attempts, 1 h)` after one failed send. */
const FIRST_BACKOFF_MS = 60_000;

type Json = Record<string, unknown>;
type Stage = 'en_route' | 'arrivee';

const dirs: string[] = [];
function freshDir(tag: string): string {
  const d = mkdtempSync(join(tmpdir(), `custody-arrivee-${tag}-`));
  dirs.push(d);
  return d;
}
// Disposed after each test, passed or failed: a failed assertion must not leave workerd running.
const live: Miniflare[] = [];
let release: () => void = () => {};
afterEach(async () => {
  release();
  await Promise.all(live.splice(0).map((m) => m.dispose()));
});
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** Shop+'s side of the transit wire: what it knows, what it recorded, what reached its door. */
interface ShopBook {
  /** Orders Shop+ holds (its order object exists). */
  orders: Set<string>;
  /** What Shop+ has on record — first write wins per stage. */
  transit: Map<string, { departedAt?: string; arrivedAt?: string }>;
  /** Every send that passed the door's checks, in arrival order. */
  hits: { at: number; orderId: string; stage: Stage; asOf: string }[];
  /** A stage's sends held open by the test until `release()`. */
  hold: { stage: Stage; until: Promise<void> } | null;
  /** How many sends of a stage Shop+ is down for (503) before it answers. */
  down: Record<Stage, number>;
}
const shopBook = (): ShopBook => ({ orders: new Set(), transit: new Map(), hits: [], hold: null, down: { en_route: 0, arrivee: 0 } });

/**
 * Shop+'s `/fulfillment/transit` door, NO KINDER THAN THE REAL ONE
 * (Execution Contract §3). Certified against the Shop+ repository's
 * storefront Worker, read for this file:
 *
 *   · worker/index.ts:1439-1440 — POST only, anything else the one 401;
 *   · worker/index.ts:1443-1447 with worker/auth.ts:245-260 and 187 — no
 *     known key is the one 401 `{error:'unauthorized'}`; Boutik+'s
 *     credential is 403 `wrong_writer`;
 *   · worker/index.ts:1448-1465 — a body that is not an object is 400
 *     `malformed`; any key but `orderId`, `stage`, `asOf` is 400
 *     `unknown_field` naming it; a blank or over-256 order, another stage or
 *     an unreadable instant is 400 `malformed`;
 *   · worker/index.ts:1468-1471 — then the canon `TransitMessageV1Schema`,
 *     400 `malformed` naming the field;
 *   · worker/order-do.ts:1979-2009 — an order Shop+ does not hold is 404
 *     `unknown_order` (the producer retries); the first write of a stage is
 *     200 `recorded`, every later one 200 `already_recorded` with the
 *     FIRST instant.
 *
 * An outage (503) is not a door answer: it is the network or the Worker
 * down, which every wire must survive.
 */
function shopTransitDoor(book: ShopBook) {
  return async (request: Request): Promise<Response> => {
    if (new URL(request.url).pathname !== '/fulfillment/transit') return Response.json({ ok: false, reason: 'not_found' }, { status: 404 });
    if (request.method !== 'POST') return Response.json({ error: 'unauthorized' }, { status: 401 });
    const auth = request.headers.get('Authorization') ?? '';
    const key = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : '';
    if (key === SHOP_BOUTIK_KEY) return Response.json({ ok: false, reason: 'wrong_writer' }, { status: 403 });
    if (key !== SHOP_SERA_KEY) return Response.json({ error: 'unauthorized' }, { status: 401 });
    const body = (await request.json().catch(() => null)) as Json | null;
    if (body === null || typeof body !== 'object' || Array.isArray(body)) return Response.json({ ok: false, reason: 'malformed' }, { status: 400 });
    for (const k of Object.keys(body)) {
      if (k !== 'orderId' && k !== 'stage' && k !== 'asOf') return Response.json({ ok: false, reason: 'unknown_field', field: k }, { status: 400 });
    }
    const { orderId, stage, asOf } = body;
    if (
      typeof orderId !== 'string' || orderId === '' || orderId.length > 256 ||
      (stage !== 'en_route' && stage !== 'arrivee') ||
      typeof asOf !== 'string' || Number.isNaN(Date.parse(asOf))
    ) {
      return Response.json({ ok: false, reason: 'malformed' }, { status: 400 });
    }
    const canon = TransitMessageV1Schema.safeParse(body);
    if (!canon.success) {
      return Response.json({ ok: false, reason: 'malformed', field: canon.error.issues[0]?.path.map(String).join('.') ?? '' }, { status: 400 });
    }
    book.hits.push({ at: Date.now(), orderId, stage, asOf });
    if (book.hold !== null && book.hold.stage === stage) await book.hold.until;
    if (book.down[stage] > 0) {
      book.down[stage] -= 1;
      return new Response('unavailable', { status: 503 });
    }
    if (!book.orders.has(orderId)) return Response.json({ ok: false, reason: 'unknown_order' }, { status: 404 });
    const record = book.transit.get(orderId) ?? {};
    const already = stage === 'en_route' ? record.departedAt : record.arrivedAt;
    if (already !== undefined) return Response.json({ ok: true, status: 'already_recorded', at: already });
    book.transit.set(orderId, stage === 'en_route' ? { ...record, departedAt: asOf } : { ...record, arrivedAt: asOf });
    return Response.json({ ok: true, status: 'recorded', at: asOf });
  };
}

/** Logistics as the rider door meets it: R1's code opens it, and he holds the course. */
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

function boot(dir: string, book: ShopBook, shop = true): Miniflare {
  const mf = new Miniflare({
    modules: true,
    scriptPath: SCRIPT,
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: dir,
    serviceBindings: { LOGISTICS: logisticsStub(), ...(shop ? { SHOP_PROGRESS: shopTransitDoor(book) } : {}) },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: OPS,
      SERA_RIDER_VERIFY_SECRET: VERIFY_KEY,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SHOP_ARM_SECRET: SHOP_ARM_KEY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
      ...(shop ? { SHOP_PROGRESS_SECRET: SHOP_SERA_KEY } : {}),
    },
  });
  live.push(mf);
  return mf;
}

async function stop(mf: Miniflare): Promise<void> {
  live.splice(live.indexOf(mf), 1);
  await mf.dispose();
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

/** Opened at logistics' door, the pickup code armed, then R1 verifies and seals: he holds the parcel. */
async function heldByR1(mf: Miniflare, book: ShopBook, orderId: string): Promise<void> {
  book.orders.add(orderId);
  expect((await call(mf, 'POST', '/produce/order/open', PRODUCE_KEY, {
    orderId, taskId: `task-${orderId}`, packageId: `pkg-${orderId}`, correlationId: `corr-${orderId}`,
    supplierId: SUPPLIER, paymentMode: 'FULL_PREPAY',
  })).status).toBe(200);
  expect((await call(mf, 'POST', '/produce/secrets/arm', PRODUCE_KEY, {
    orderId, command_id: `arm-p-${orderId}`, kind: 'pickup_verification_code', secret: `PICKUP-${orderId}`,
  })).status).toBe(200);
  const acts = appPort(mf);
  expect((await acts.verifyPickup({
    commandId: id(`v-${orderId}`), orderId, presentedPickupCode: `PICKUP-${orderId}`,
    evidenceBundleId: `ev-${orderId}`, dwellSec: 150, checkResults: ALL_PASS,
  }, R1_CODE)).kind).toBe('recorded');
  expect((await acts.beginCustody({ commandId: id(`b-${orderId}`), orderId, custodySealId: `SEAL-${orderId}`, sealPhotoRefs: [] }, R1_CODE)).kind).toBe('recorded');
}

async function depart(mf: Miniflare, orderId: string, commandId: string): Promise<Json> {
  const a = await appPort(mf).depart(R1_CODE, orderId, id(commandId));
  expect(a.kind, JSON.stringify(a)).toBe('recorded');
  return (a as { body: Json }).body;
}
async function arrive(mf: Miniflare, orderId: string, commandId: string): Promise<Json> {
  const a = await appPort(mf).arrive(R1_CODE, orderId, id(commandId));
  expect(a.kind, JSON.stringify(a)).toBe('recorded');
  return (a as { body: Json }).body;
}

async function waitFor(what: string, ok: () => boolean, ms = 10_000, seen?: () => unknown): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${what} never happened${seen === undefined ? '' : ` — ${JSON.stringify(seen())}`}`);
}
const heard = (book: ShopBook) => () => ({ shopHeard: book.hits.map((h) => h.stage) });
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hitsOf = (book: ShopBook, orderId: string, stage: Stage) => book.hits.filter((h) => h.orderId === orderId && h.stage === stage);

function filesUnder(dir: string): string[] {
  const found: string[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else found.push(p);
    }
  };
  walk(dir);
  return found;
}
const storeFiles = (dir: string) => filesUnder(dir).filter((f) => f.endsWith('.sqlite') && !f.includes('metadata'));

/** The stored row under `key`, decoded — read while no runtime is up (one order per store here). */
function readRow(dir: string, key: string): Json | undefined {
  for (const file of storeFiles(dir)) {
    const db = new DatabaseSync(file);
    try {
      const rows = db.prepare('select key, value from _cf_KV').all() as unknown as { key: Uint8Array; value: Uint8Array }[];
      for (const row of rows) {
        if (Buffer.from(row.key).toString('latin1') === key) return deserialize(Buffer.from(row.value)) as Json;
      }
    } finally {
      db.close();
    }
  }
  return undefined;
}

/** Overwrite the stored row under `key` — written while no runtime is up. */
function writeRow(dir: string, key: string, value: unknown): number {
  let n = 0;
  for (const file of storeFiles(dir)) {
    const db = new DatabaseSync(file);
    try {
      const rows = db.prepare('select key from _cf_KV').all() as unknown as { key: Uint8Array }[];
      for (const row of rows) {
        if (Buffer.from(row.key).toString('latin1') !== key) continue;
        db.prepare('update _cf_KV set value = ? where key = ?').run(serialize(value), row.key);
        n += 1;
      }
    } finally {
      db.close();
    }
  }
  return n;
}

/**
 * A file whose book says « arrived » while its outbox holds no arrival
 * message, and Shop+ has no arrival on record: written into the stopped
 * store — the outbox loses its `arrivee` row, Shop+ its arrival.
 */
function arrivalMessageMissing(dir: string, book: ShopBook, orderId: string): void {
  const outbox = readRow(dir, TRANSIT_OUTBOX_KEY) as Record<Stage, Json> | undefined;
  expect(outbox?.arrivee, 'an arrival message to remove').toBeDefined();
  const { arrivee: _gone, ...rest } = outbox!;
  expect(writeRow(dir, TRANSIT_OUTBOX_KEY, rest)).toBe(1);
  const record = book.transit.get(orderId) ?? {};
  delete record.arrivedAt;
  book.transit.set(orderId, record);
  book.hits = [];
}

describe('the rider\'s arrival always reaches Shop+', () => {
  it('« Je suis arrivé » while the departure message is still out at Shop+: both reach Shop+, once each, and the outbox counts one send for each', async () => {
    const book = shopBook();
    const dir = freshDir('pendant');
    const A = 'ord-arrivee-pendant';
    const mf = boot(dir, book);
    await heldByR1(mf, book, A);

    const until = new Promise<void>((r) => { release = r; });
    book.hold = { stage: 'en_route', until };
    await depart(mf, A, `dep-${A}`);
    await waitFor('the departure message, held at Shop+', () => hitsOf(book, A, 'en_route').length === 1);

    const arrived = await arrive(mf, A, `arr-${A}`);
    expect(arrived['status']).toBe('arrived');
    // Shop+ answers the departure only now.
    release();
    book.hold = null;

    await waitFor('Shop+ records the arrival', () => book.transit.get(A)?.arrivedAt !== undefined, 20_000, heard(book));
    expect(book.transit.get(A)).toEqual({ departedAt: hitsOf(book, A, 'en_route')[0]!.asOf, arrivedAt: arrived['at'] });
    await pause(1_000);
    expect(hitsOf(book, A, 'en_route'), 'one departure send').toHaveLength(1);
    expect(hitsOf(book, A, 'arrivee'), 'one arrival send').toHaveLength(1);
    await stop(mf);

    expect(readRow(dir, TRANSIT_OUTBOX_KEY)).toMatchObject({
      en_route: { status: 'delivered', attempts: 1 },
      arrivee: { status: 'delivered', attempts: 1, body: { orderId: A, stage: 'arrivee', asOf: arrived['at'] } },
    });
  }, TIMEOUT);

  it('a file whose book says « arrived » with no arrival message: the rider\'s re-tap sends it, once, at the book\'s own instant', async () => {
    const book = shopBook();
    const dir = freshDir('retap');
    const A = 'ord-arrivee-retap';
    let mf = boot(dir, book);
    await heldByR1(mf, book, A);
    await depart(mf, A, `dep-${A}`);
    const arrived = await arrive(mf, A, `arr-${A}`);
    await waitFor('the healthy arrival', () => book.transit.get(A)?.arrivedAt !== undefined);
    await pause(500);
    await stop(mf);

    arrivalMessageMissing(dir, book, A);
    expect(readRow(dir, TRANSIT_KEY), 'custody\'s book still says arrived').toMatchObject({ arrivedAt: arrived['at'], arrivedBy: R1 });
    mf = boot(dir, book);

    const retap = await arrive(mf, A, `arr-again-${A}`);
    expect(retap, 'the re-tap answers the original instant').toMatchObject({ ok: true, status: 'deja', at: arrived['at'] });
    await waitFor('Shop+ records the arrival', () => book.transit.get(A)?.arrivedAt !== undefined, 10_000, heard(book));
    expect(book.transit.get(A)?.arrivedAt, 'at custody\'s own instant, never the re-tap\'s').toBe(arrived['at']);
    await pause(1_000);
    expect(hitsOf(book, A, 'arrivee')).toHaveLength(1);
    expect(hitsOf(book, A, 'en_route'), 'the delivered departure is not sent again').toHaveLength(0);
    await stop(mf);
    expect((readRow(dir, TRANSIT_OUTBOX_KEY) as Json)['arrivee']).toMatchObject({ status: 'delivered', attempts: 1 });
  }, TIMEOUT);

  it('the same file, touched by logistics\' `/wires/reviver` (the founder\'s board read): the arrival is sent, once', async () => {
    const book = shopBook();
    const dir = freshDir('reviver');
    const A = 'ord-arrivee-reviver';
    let mf = boot(dir, book);
    await heldByR1(mf, book, A);
    await depart(mf, A, `dep-${A}`);
    const arrived = await arrive(mf, A, `arr-${A}`);
    await waitFor('the healthy arrival', () => book.transit.get(A)?.arrivedAt !== undefined);
    await pause(500);
    await stop(mf);

    arrivalMessageMissing(dir, book, A);
    mf = boot(dir, book);
    const revive = await call(mf, 'POST', '/produce/wires/reviver', PRODUCE_KEY, { orderId: A });
    expect(revive.status, JSON.stringify(revive.json)).toBe(200);
    await waitFor('Shop+ records the arrival', () => book.transit.get(A)?.arrivedAt !== undefined, 10_000, heard(book));
    expect(book.transit.get(A)?.arrivedAt).toBe(arrived['at']);
    await pause(1_000);
    expect(hitsOf(book, A, 'arrivee')).toHaveLength(1);
  }, TIMEOUT);

  it('rebuilt while the departure\'s retry holds the wake: written at once, and sent at that wake beside the departure', async () => {
    const book = shopBook();
    book.down.en_route = 1;
    const dir = freshDir('reveil');
    const A = 'ord-arrivee-reveil';
    let mf = boot(dir, book);
    await heldByR1(mf, book, A);
    await depart(mf, A, `dep-${A}`);
    await waitFor('the departure message, refused once', () => hitsOf(book, A, 'en_route').length === 1);
    await pause(500);
    await stop(mf);
    expect((readRow(dir, TRANSIT_OUTBOX_KEY) as Json)['en_route']).toMatchObject({ status: 'pending', attempts: 1 });
    const firstTry = hitsOf(book, A, 'en_route')[0]!.at;

    // The book says he arrived; no arrival message was ever written.
    const at = new Date().toISOString();
    expect(writeRow(dir, TRANSIT_KEY, { ...(readRow(dir, TRANSIT_KEY) as Json), arrivedAt: at, arrivedBy: R1 })).toBe(1);
    mf = boot(dir, book);
    expect(await arrive(mf, A, `arr-again-${A}`)).toMatchObject({ ok: true, status: 'deja', at });

    await waitFor('the departure, sent again at its retry', () => book.transit.get(A)?.departedAt !== undefined, FIRST_BACKOFF_MS + 15_000);
    await waitFor('the arrival, sent at the same wake', () => book.transit.get(A)?.arrivedAt !== undefined, 3_000, heard(book));
    expect(book.transit.get(A)?.arrivedAt).toBe(at);
    expect(hitsOf(book, A, 'arrivee')[0]!.at - firstTry, 'never before the departure\'s own retry').toBeGreaterThanOrEqual(FIRST_BACKOFF_MS - 2_000);
  }, 120_000);

  it('a resting arrival message, re-tapped while the departure\'s retry holds the wake: marked to go at once, and sent at that wake, once', async () => {
    const book = shopBook();
    const dir = freshDir('repos-reveil');
    const A = 'ord-arrivee-repos-reveil';
    // No Shop+ key yet: both messages come to rest, honestly unsendable.
    let mf = boot(dir, book, false);
    await heldByR1(mf, book, A);
    await depart(mf, A, `dep-${A}`);
    const arrived = await arrive(mf, A, `arr-${A}`);
    await pause(1_500);
    await stop(mf);
    expect(readRow(dir, TRANSIT_OUTBOX_KEY)).toMatchObject({
      en_route: { status: 'unsendable_no_config', attempts: 0 },
      arrivee: { status: 'unsendable_no_config', attempts: 0 },
    });

    // The key is set; Shop+ is down for one departure send.
    book.down.en_route = 1;
    mf = boot(dir, book);
    expect(await depart(mf, A, `dep-again-${A}`), 'his re-tap of the departure').toMatchObject({ ok: true, status: 'deja' });
    await waitFor('the departure message, refused once', () => hitsOf(book, A, 'en_route').length === 1, 10_000, heard(book));
    const firstTry = hitsOf(book, A, 'en_route')[0]!.at;
    // The departure's retry now holds the wake, a backoff away.
    await pause(500);
    expect(await arrive(mf, A, `arr-again-${A}`), 'his re-tap of the arrival').toMatchObject({ ok: true, status: 'deja', at: arrived['at'] });

    await waitFor('the departure, sent again at its retry', () => book.transit.get(A)?.departedAt !== undefined, FIRST_BACKOFF_MS + 15_000, heard(book));
    await waitFor('the arrival, sent at the same wake', () => book.transit.get(A)?.arrivedAt !== undefined, 3_000, heard(book));
    expect(book.transit.get(A)?.arrivedAt, 'at custody\'s own instant').toBe(arrived['at']);
    expect(hitsOf(book, A, 'arrivee')[0]!.at - firstTry, 'never before the departure\'s own retry').toBeGreaterThanOrEqual(FIRST_BACKOFF_MS - 2_000);
    await pause(1_000);
    expect(hitsOf(book, A, 'arrivee'), 'one arrival send').toHaveLength(1);
    expect(hitsOf(book, A, 'en_route'), 'the refused send, then its retry').toHaveLength(2);
    await stop(mf);
    expect(readRow(dir, TRANSIT_OUTBOX_KEY)).toMatchObject({
      en_route: { status: 'delivered', attempts: 2 },
      arrivee: { status: 'delivered', attempts: 1 },
    });
  }, 150_000);
});

describe('the arrival rules that stand', () => {
  it('a healthy Shop+ gets the departure, then the arrival, once each; a re-tap of either answers « deja » with the first instant and sends nothing', async () => {
    const book = shopBook();
    const dir = freshDir('sain');
    const A = 'ord-arrivee-sain';
    const mf = boot(dir, book);
    await heldByR1(mf, book, A);
    const departed = await depart(mf, A, `dep-${A}`);
    await waitFor('the departure at Shop+', () => book.transit.get(A)?.departedAt !== undefined);
    const arrived = await arrive(mf, A, `arr-${A}`);
    await waitFor('the arrival at Shop+', () => book.transit.get(A)?.arrivedAt !== undefined);
    expect(book.transit.get(A)).toEqual({ departedAt: departed['at'], arrivedAt: arrived['at'] });
    expect(book.hits.map((h) => h.stage)).toEqual(['en_route', 'arrivee']);

    expect(await depart(mf, A, `dep-${A}`)).toMatchObject({ ok: true, status: 'deja', at: departed['at'] });
    expect(await arrive(mf, A, `arr-${A}`)).toMatchObject({ ok: true, status: 'deja', at: arrived['at'] });
    expect(await arrive(mf, A, `arr-other-${A}`)).toMatchObject({ ok: true, status: 'deja', at: arrived['at'] });
    await pause(1_000);
    expect(book.hits.map((h) => h.stage), 'nothing sent twice').toEqual(['en_route', 'arrivee']);
    await stop(mf);
    expect(readRow(dir, TRANSIT_OUTBOX_KEY)).toMatchObject({ en_route: { status: 'delivered', attempts: 1 }, arrivee: { status: 'delivered', attempts: 1 } });
  }, TIMEOUT);

  it('Shop+ down for the departure: retried on its backoff, then the arrival — nothing lost, each recorded once', async () => {
    const book = shopBook();
    book.down.en_route = 1;
    const dir = freshDir('recul');
    const A = 'ord-arrivee-recul';
    const mf = boot(dir, book);
    await heldByR1(mf, book, A);
    const departed = await depart(mf, A, `dep-${A}`);
    await waitFor('the departure, sent again on its backoff', () => book.transit.get(A)?.departedAt !== undefined, FIRST_BACKOFF_MS + 15_000);
    const [first, second] = hitsOf(book, A, 'en_route');
    expect(second!.at - first!.at, 'the first backoff').toBeGreaterThanOrEqual(FIRST_BACKOFF_MS - 2_000);
    const arrived = await arrive(mf, A, `arr-${A}`);
    await waitFor('the arrival at Shop+', () => book.transit.get(A)?.arrivedAt !== undefined);
    expect(book.transit.get(A)).toEqual({ departedAt: departed['at'], arrivedAt: arrived['at'] });
    await pause(500);
    await stop(mf);
    expect(readRow(dir, TRANSIT_OUTBOX_KEY)).toMatchObject({ en_route: { status: 'delivered', attempts: 2 }, arrivee: { status: 'delivered', attempts: 1 } });
  }, 120_000);

  it('no arrival is ever made up: a file that has only departed, touched by `/wires/reviver` and a re-tap of the departure, sends no arrival and stores none', async () => {
    const book = shopBook();
    const dir = freshDir('invente');
    const A = 'ord-arrivee-invente';
    const mf = boot(dir, book);
    await heldByR1(mf, book, A);
    await depart(mf, A, `dep-${A}`);
    await waitFor('the departure at Shop+', () => book.transit.get(A)?.departedAt !== undefined);
    expect((await call(mf, 'POST', '/produce/wires/reviver', PRODUCE_KEY, { orderId: A })).status).toBe(200);
    expect(await depart(mf, A, `dep-again-${A}`)).toMatchObject({ ok: true, status: 'deja' });
    await pause(1_500);
    expect(hitsOf(book, A, 'arrivee')).toHaveLength(0);
    expect(book.transit.get(A)?.arrivedAt).toBeUndefined();
    await stop(mf);
    expect((readRow(dir, TRANSIT_OUTBOX_KEY) as Json)['arrivee']).toBeUndefined();
    expect((readRow(dir, TRANSIT_KEY) as Json)['arrivedAt']).toBeUndefined();
  }, TIMEOUT);

  it('an arrival message that exists is left as it is: one resting with no Shop+ key stays at rest through `/wires/reviver`', async () => {
    const book = shopBook();
    const dir = freshDir('repos');
    const A = 'ord-arrivee-repos';
    // No Shop+ key: both messages come to rest, honestly unsendable.
    let mf = boot(dir, book, false);
    await heldByR1(mf, book, A);
    await depart(mf, A, `dep-${A}`);
    await arrive(mf, A, `arr-${A}`);
    await pause(1_500);
    await stop(mf);
    const before = readRow(dir, TRANSIT_OUTBOX_KEY) as Json;
    expect(before).toMatchObject({ en_route: { status: 'unsendable_no_config', attempts: 0 }, arrivee: { status: 'unsendable_no_config', attempts: 0 } });

    // The key is set; logistics' board read touches the file. Nothing in
    // this order revives a resting transit message on that touch.
    mf = boot(dir, book);
    expect((await call(mf, 'POST', '/produce/wires/reviver', PRODUCE_KEY, { orderId: A })).status).toBe(200);
    await pause(1_500);
    expect(book.hits, 'nothing sent').toEqual([]);
    await stop(mf);
    expect(readRow(dir, TRANSIT_OUTBOX_KEY), 'the rows are as they were').toEqual(before);
  }, TIMEOUT);
});

describe('the Shop+ stand-in is no kinder than the real transit door', () => {
  const door = shopTransitDoor({ ...shopBook(), orders: new Set(['ord-x']) });
  const send = (body: unknown, opts: { key?: string; method?: string; raw?: string } = {}) =>
    door(new Request('https://shop/fulfillment/transit', {
      method: opts.method ?? 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${opts.key ?? SHOP_SERA_KEY}` },
      ...(opts.method === 'GET' ? {} : { body: opts.raw ?? JSON.stringify(body) }),
    }));
  const answer = async (r: Promise<Response>) => { const res = await r; return { status: res.status, json: await res.json() as Json }; };
  const good = { orderId: 'ord-x', stage: 'en_route', asOf: '2026-12-02T10:00:00.000Z' };

  it('answers what the real door answers, refusal by refusal, then first-wins per stage', async () => {
    expect(await answer(send(good, { method: 'GET' }))).toEqual({ status: 401, json: { error: 'unauthorized' } });
    expect(await answer(send(good, { key: 'not-a-key' }))).toEqual({ status: 401, json: { error: 'unauthorized' } });
    expect(await answer(send(good, { key: SHOP_BOUTIK_KEY }))).toEqual({ status: 403, json: { ok: false, reason: 'wrong_writer' } });
    expect(await answer(send(null, { raw: 'pas du json' }))).toEqual({ status: 400, json: { ok: false, reason: 'malformed' } });
    expect(await answer(send([good]))).toEqual({ status: 400, json: { ok: false, reason: 'malformed' } });
    expect(await answer(send({ ...good, extra: 1 }))).toEqual({ status: 400, json: { ok: false, reason: 'unknown_field', field: 'extra' } });
    expect(await answer(send({ ...good, orderId: '' }))).toEqual({ status: 400, json: { ok: false, reason: 'malformed' } });
    expect(await answer(send({ ...good, orderId: 'o'.repeat(257) }))).toEqual({ status: 400, json: { ok: false, reason: 'malformed' } });
    expect(await answer(send({ ...good, stage: 'livree' }))).toEqual({ status: 400, json: { ok: false, reason: 'malformed' } });
    expect(await answer(send({ ...good, asOf: 'hier' }))).toEqual({ status: 400, json: { ok: false, reason: 'malformed' } });
    expect(await answer(send({ ...good, orderId: ' ord-x ' })), 'canon refuses an untrimmed id').toMatchObject({ status: 400, json: { ok: false, reason: 'malformed', field: 'orderId' } });
    expect(await answer(send({ ...good, orderId: 'ord-unknown' }))).toEqual({ status: 404, json: { ok: false, reason: 'unknown_order' } });
    expect(await answer(send(good))).toEqual({ status: 200, json: { ok: true, status: 'recorded', at: good.asOf } });
    expect(await answer(send({ ...good, asOf: '2026-12-02T11:00:00.000Z' })), 'the first instant stands').toEqual({ status: 200, json: { ok: true, status: 'already_recorded', at: good.asOf } });
    expect(await answer(send({ ...good, stage: 'arrivee' }))).toEqual({ status: 200, json: { ok: true, status: 'recorded', at: good.asOf } });
  });
});
