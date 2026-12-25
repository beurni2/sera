import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deserialize } from 'node:v8';
import { DeliveryValidatedEventSchema, PlatformEventSchema } from '@platform/contracts';
import { Miniflare } from 'miniflare';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { objetCustody } from './objet-custody';

/**
 * ═══ A SEND TO ANOTHER APP WAITS A BOUNDED TIME ═══
 *
 * Every message custody sends to Shop+ or to logistics leaves from the one
 * alarm pass, in one line per neighbour (DEUX-FILES-1), one after the other
 * within a line. A receiver that takes the request and never answers is a
 * real outage shape (Execution Contract §3: « simulate timeouts »): Shop+'s
 * delivery door awaits its accounts book inside the order's own lock. So each
 * send is given ten seconds — the same bound Shop+'s own flusher and
 * Boutik+'s readiness call keep — and a send that runs past it is one failed
 * try: the row stays pending, its attempts count it, and its line goes on to
 * the next message for the same neighbour. Logistics' line never waits for it.
 *
 * Driven on the REAL bundled custody Worker. Shop+'s progress door and
 * logistics' course-closed door are stood in, each answering exactly what
 * its real door answers (cited below) — or, for the order under test,
 * nothing at all. Outcomes are asked of the receivers' logs and of custody's
 * own stored rows.
 */

const SCRIPT = 'dist-worker/worker.mjs';
const OPS = 'test-ops-secret-borne-000001';
const SHOP_SERA_KEY = 'test-shop-progress-borne-0001';
const SHOP_BOUTIK_KEY = 'test-shop-boutik-borne-00001';
const LIVREE_KEY = 'test-course-livree-borne-0001';
const SUPPLIER = 'supplier-borne-1';
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };

const ELIGIBILITY_OUTBOX_KEY = 'custody:eligibility-outbox:v1';
const COURSE_LIVREE_OUTBOX_KEY = 'custody:course-livree-outbox:v1';
/** The bound under test, with the slack a loaded test machine needs either side. */
const LIMIT_MS = 10_000;

type Json = Record<string, unknown>;

const dirs: string[] = [];
function freshDir(tag: string): string {
  const d = mkdtempSync(join(tmpdir(), `custody-borne-${tag}-`));
  dirs.push(d);
  return d;
}
const live: Miniflare[] = [];
let release: () => void = () => {};
afterEach(async () => {
  release();
  await Promise.all(live.splice(0).map((m) => m.dispose()));
});
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

interface Hit {
  at: number;
  orderId: string;
}
interface World {
  /** Orders Shop+ holds. */
  orders: Set<string>;
  /** Orders whose delivery Shop+ has on record. */
  eligible: Set<string>;
  /** Every delivery message that reached Shop+'s door. */
  shop: Hit[];
  /** Orders whose delivery message Shop+ takes and never answers. */
  silent: Set<string>;
  silence: Promise<void>;
  /** Every course-closed message that reached logistics. */
  livree: Hit[];
}

/**
 * Shop+'s `/fulfillment/progress` door for `delivery.validated.v1` (the one
 * message these tests send; its other events are not stood in), NO
 * KINDER THAN THE REAL ONE — the Shop+ repository's storefront Worker:
 *
 *   · worker/index.ts:1267-1285 with auth.ts:187 and 245-260 — POST only;
 *     no known key is the one 401 `{error:'unauthorized'}`, before any parse;
 *   · worker/index.ts:1384-1388 — a canonical event named
 *     `delivery.validated.v1`; Boutik+'s credential on it is 403
 *     `wrong_writer`;
 *   · worker/index.ts:1389-1402 — a blank or over-256 `order_id`, a result
 *     other than `validated`, no `settlement_eligibility: true`, no
 *     `supplier_ref`: 400 `event_not_canonical`;
 *   · worker/index.ts:1406-1410 — then `DeliveryValidatedEventSchema`, 400
 *     `event_not_canonical`;
 *   · worker/index.ts:1418 — anything else is 400 `event_not_canonical`;
 *   · worker/order-do.ts:1718-1773 — an order Shop+ does not hold is 404
 *     `unknown_order`; a second copy is 200 `duplicate`; the first is
 *     recorded, 200. The order's handler awaits Shop+'s accounts book
 *     inside the order's lock (order-do.ts:1721-1728): the wait this file
 *     stands in with `silent`.
 */
function shopProgressDoor(w: World) {
  return async (request: Request): Promise<Response> => {
    if (request.method !== 'POST' || new URL(request.url).pathname !== '/fulfillment/progress') return Response.json({ error: 'unauthorized' }, { status: 401 });
    const auth = request.headers.get('Authorization') ?? '';
    const key = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : '';
    if (key !== SHOP_SERA_KEY && key !== SHOP_BOUTIK_KEY) return Response.json({ error: 'unauthorized' }, { status: 401 });
    const raw: unknown = await request.json().catch(() => null);
    const event = PlatformEventSchema.safeParse(raw);
    if (!event.success || event.data.name !== 'delivery.validated.v1') return Response.json({ ok: false, reason: 'event_not_canonical' }, { status: 400 });
    if (key === SHOP_BOUTIK_KEY) return Response.json({ ok: false, reason: 'wrong_writer' }, { status: 403 });
    const p = event.data.payload as Json;
    const orderId = p['order_id'];
    if (
      typeof orderId !== 'string' || orderId === '' || orderId.length > 256 ||
      p['result'] !== 'validated' || p['settlement_eligibility'] !== true ||
      typeof p['supplier_ref'] !== 'string' || p['supplier_ref'] === ''
    ) {
      return Response.json({ ok: false, reason: 'event_not_canonical' }, { status: 400 });
    }
    if (!DeliveryValidatedEventSchema.safeParse(raw).success) return Response.json({ ok: false, reason: 'event_not_canonical' }, { status: 400 });
    w.shop.push({ at: Date.now(), orderId });
    if (w.silent.has(orderId)) await w.silence;
    if (!w.orders.has(orderId)) return Response.json({ ok: false, reason: 'unknown_order' }, { status: 404 });
    if (w.eligible.has(orderId)) return Response.json({ ok: true, status: 'duplicate' });
    w.eligible.add(orderId);
    return Response.json({ ok: true, status: 'recorded' });
  };
}

/**
 * Logistics' `/produce/course-livree` as custody meets it
 * (services/logistics-service/worker/logistics-do.ts, the route after
 * `/produce/alerte`): custody's course-closed key, then a body with a
 * `command_id`, an `orderId` and an ISO `at`, or the one 400 `malformed`;
 * a readable close is 200.
 */
function logisticsDoor(w: World) {
  return async (request: Request): Promise<Response> => {
    if (request.headers.get('Authorization') !== `Bearer ${LIVREE_KEY}`) return Response.json({ error: 'unauthorized' }, { status: 401 });
    const path = new URL(request.url).pathname;
    if (path !== '/produce/course-livree') return Response.json({ ok: false, reason: 'not_found' }, { status: 404 });
    const body = (await request.json().catch(() => null)) as Json | null;
    const str = (v: unknown) => typeof v === 'string' && v.trim() !== '';
    if (body === null || !str(body['command_id']) || !str(body['orderId']) || !str(body['at']) || Number.isNaN(Date.parse(body['at'] as string))) {
      return Response.json({ ok: false, reason: 'malformed' }, { status: 400 });
    }
    w.livree.push({ at: Date.now(), orderId: body['orderId'] as string });
    return Response.json({ ok: true, status: 'livree' });
  };
}

function boot(dir: string, w: World): Miniflare {
  const mf = new Miniflare({
    modules: true,
    scriptPath: SCRIPT,
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: dir,
    serviceBindings: { LOGISTICS: logisticsDoor(w), SHOP_PROGRESS: shopProgressDoor(w) },
    bindings: { SERA_CUSTODY_OPS_SECRET: OPS, SERA_COURSE_LIVREE_SECRET: LIVREE_KEY, SHOP_PROGRESS_SECRET: SHOP_SERA_KEY },
  });
  live.push(mf);
  return mf;
}

async function stop(mf: Miniflare): Promise<void> {
  live.splice(live.indexOf(mf), 1);
  await mf.dispose();
}

/** Opened, codes armed, checked, sealed, evidence recorded, her code presented: delivered (the test harness's road to the object). */
async function delivered(mf: Miniflare, O: string): Promise<void> {
  const step = async (path: string, body: Json, expectJson: Json) => {
    const r = await objetCustody(mf, 'POST', path, { orderId: O, ...body });
    expect(r.json, `${path}: ${r.text}`).toMatchObject(expectJson);
  };
  await step('/order/open', { taskId: `task-${O}`, packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: SUPPLIER }, { ok: true });
  await step('/secrets/arm', { command_id: `arm-p-${O}`, kind: 'pickup_verification_code', secret: `PICK-${O}` }, { ok: true });
  await step('/secrets/arm', { command_id: `arm-d-${O}`, kind: 'buyer_drop_code', secret: `DROP-${O}` }, { ok: true });
  await step('/verification', { command_id: `v-${O}`, riderId: 'rider-borne-0001', presentedPickupCode: `PICK-${O}`, checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${O}` }, { ok: true });
  await step('/custody/begin', { command_id: `b-${O}`, riderId: 'rider-borne-0001', custodySealId: `SEAL-${O}`, sealPhotoRefs: [] }, { ok: true });
  await step('/delivery/evidence', {
    command_id: `e-${O}`,
    bundle: { taskId: `task-${O}`, packageId: `pkg-${O}`, custodySealId: `SEAL-${O}`, artifacts: [], capturedAt: new Date().toISOString() },
  }, { ok: true, status: 'evidence_recorded' });
  await step('/delivery/drop', { command_id: `drop-${O}`, dropCode: `DROP-${O}` }, { ok: true, status: 'custody_with_customer' });
}

async function waitFor(what: string, ok: () => boolean, ms = 10_000): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${what} never happened`);
}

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

/** One order's stored row under `key`, decoded — read while no runtime is up. */
function readRowOf(dir: string, key: string, orderId: string): Json | undefined {
  for (const file of filesUnder(dir).filter((f) => f.endsWith('.sqlite') && !f.includes('metadata'))) {
    const db = new DatabaseSync(file);
    try {
      const rows = db.prepare('select key, value from _cf_KV').all() as unknown as { key: Uint8Array; value: Uint8Array }[];
      for (const row of rows) {
        if (Buffer.from(row.key).toString('latin1') !== key) continue;
        const value = deserialize(Buffer.from(row.value)) as Json;
        if (JSON.stringify(value).includes(`"${orderId}"`)) return value;
      }
    } finally {
      db.close();
    }
  }
  return undefined;
}

const world = (): World => ({ orders: new Set(), eligible: new Set(), shop: [], silent: new Set(), silence: new Promise<void>((r) => { release = r; }), livree: [] });
const of = (hits: Hit[], orderId: string) => hits.filter((h) => h.orderId === orderId);

describe('a send that is never answered is one failed try, inside ten seconds', () => {
  it('Shop+ takes the delivery message and never answers: the course-closed message leaves at once, the delivery row stays pending on one try after ten seconds, and another order is delivered meanwhile', async () => {
    const w = world();
    const dir = freshDir('silence');
    const A = 'ord-borne-silence';
    const B = 'ord-borne-autre';
    w.orders.add(A);
    w.orders.add(B);
    w.silent.add(A);
    const mf = boot(dir, w);

    await delivered(mf, A);
    await waitFor('A\'s delivery message, taken by Shop+', () => of(w.shop, A).length === 1);
    const sentAt = of(w.shop, A)[0]!.at;

    await delivered(mf, B);
    await waitFor('B delivered at Shop+ and closed at logistics', () => w.eligible.has(B) && of(w.livree, B).length === 1);
    expect(Date.now() - sentAt, 'B was not held by A\'s unanswered send').toBeLessThan(LIMIT_MS - 1_000);

    await waitFor('A\'s course-closed message at logistics', () => of(w.livree, A).length === 1, 25_000);
    const gap = of(w.livree, A)[0]!.at - sentAt;
    expect(gap, `logistics heard +${gap} ms after the unanswered send`).toBeLessThan(2_000);
    // Custody journals the failed try once the ten seconds have run: its row
    // is read after that, never while the send is still out.
    await new Promise((r) => setTimeout(r, sentAt + LIMIT_MS + 1_500 - Date.now()));
    expect(w.eligible.has(A), 'Shop+ recorded nothing for A').toBe(false);
    await stop(mf);

    expect(readRowOf(dir, ELIGIBILITY_OUTBOX_KEY, A), 'one failed try, still pending').toMatchObject({ status: 'pending', attempts: 1 });
    expect(readRowOf(dir, COURSE_LIVREE_OUTBOX_KEY, A)).toMatchObject({ status: 'delivered', attempts: 1 });
    expect(readRowOf(dir, ELIGIBILITY_OUTBOX_KEY, B)).toMatchObject({ status: 'delivered', attempts: 1 });
  }, 60_000);
});

describe('the stand-ins are no kinder than the real doors', () => {
  it('Shop+\'s progress door refuses what the real door refuses', async () => {
    const w = world();
    w.orders.add('ord-x');
    const door = shopProgressDoor(w);
    const event = (payload: Json): Json => ({
      name: 'delivery.validated.v1',
      envelope: { command_id: 'c-x', correlation_id: 'corr-x', aggregateVersion: 1, actor: 'custody-service', serverTime: '2026-12-02T10:00:00.000Z', version: '1' },
      payload,
    });
    const ids = { task_id: 'task-x', validation_id: 'val-x' };
    const good = event({ order_id: 'ord-x', ...ids, result: 'validated', settlement_eligibility: true, supplier_ref: 'sup-x' });
    const send = async (body: unknown, key = SHOP_SERA_KEY, method = 'POST') => {
      const res = await door(new Request('https://shop/fulfillment/progress', {
        method, headers: { Authorization: `Bearer ${key}` }, ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
      }));
      return { status: res.status, json: await res.json() as Json };
    };
    expect(await send(good, SHOP_SERA_KEY, 'GET')).toEqual({ status: 401, json: { error: 'unauthorized' } });
    expect(await send(good, 'not-a-key')).toEqual({ status: 401, json: { error: 'unauthorized' } });
    expect(await send(good, SHOP_BOUTIK_KEY)).toEqual({ status: 403, json: { ok: false, reason: 'wrong_writer' } });
    for (const [why, body] of [
      ['not an event', { order_id: 'ord-x' }],
      ['an event this door does not take', { ...good, name: 'pickup.verification_recorded.v1' }],
      ['no supplier', event({ order_id: 'ord-x', ...ids, result: 'validated', settlement_eligibility: true })],
      ['not validated', event({ order_id: 'ord-x', ...ids, result: 'review_hold', settlement_eligibility: false, supplier_ref: 'sup-x' })],
      ['a blank order', event({ order_id: '', ...ids, result: 'validated', settlement_eligibility: true, supplier_ref: 'sup-x' })],
      ['not the canon shape (no validation id)', event({ order_id: 'ord-x', task_id: 'task-x', result: 'validated', settlement_eligibility: true, supplier_ref: 'sup-x' })],
    ] as const) {
      expect(await send(body), why).toEqual({ status: 400, json: { ok: false, reason: 'event_not_canonical' } });
    }
    expect(await send(event({ order_id: 'ord-unknown', ...ids, result: 'validated', settlement_eligibility: true, supplier_ref: 'sup-x' })))
      .toEqual({ status: 404, json: { ok: false, reason: 'unknown_order' } });
    expect(await send(good)).toEqual({ status: 200, json: { ok: true, status: 'recorded' } });
    expect(await send(good)).toEqual({ status: 200, json: { ok: true, status: 'duplicate' } });
  });
});

/**
 * The never-answering door above is driven on one send. The other five carry
 * the same bound and are pinned at their CALL SITES: a send to another app
 * that left without it could hold up every message after it.
 */
describe('every send to another app waits at most ten seconds (call sites)', () => {
  const src = readFileSync('worker/custody-do.ts', 'utf8');

  it('six sends — four to Shop+, two to logistics — and each one carries the ten-second signal', () => {
    expect(src).toContain('const ENVOI_LIMITE_MS = 10_000;');
    expect(src.match(/\benv\.(SHOP_PROGRESS|LOGISTICS)\b/g) ?? []).toHaveLength(6);
    expect((src.match(/\b(shop|logistics)\.fetch\(/g) ?? []).length).toBe(6);
    const envois = [...src.matchAll(/\b(shop|logistics)\.fetch\(new Request\(/g)];
    expect(envois.map((m) => m[1])).toEqual(['shop', 'shop', 'shop', 'shop', 'logistics', 'logistics']);
    for (const m of envois) {
      const fin = src.indexOf('}));', m.index);
      expect(fin, m[0]).toBeGreaterThan(m.index!);
      expect(src.slice(m.index, fin), `${m[0]} at char ${m.index}`).toContain('signal: AbortSignal.timeout(ENVOI_LIMITE_MS),');
    }
    expect(src.match(/AbortSignal\.timeout\(ENVOI_LIMITE_MS\)/g) ?? []).toHaveLength(6);
  });
});
