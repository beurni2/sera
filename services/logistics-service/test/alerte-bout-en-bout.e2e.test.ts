import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deserialize } from 'node:v8';
import { DeliveryValidatedEventSchema, PlatformEventSchema, TransitMessageV1Schema } from '@platform/contracts';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { objetCustody } from './objet-custody';

/**
 * ═══ CUSTODY'S « MESSAGE NOT DELIVERED » ALERT REACHES THE FOUNDER'S LIST,
 * ON BOTH REAL WORKERS ═══
 *
 * Custody raises ONE `reconciliation.alert.v1` (scenario
 * `message_not_delivered`) when one of its messages to Shop+ is still not
 * delivered after its window, and sends it on its own key to logistics'
 * `/produce/alerte`. Each side has proved its half alone; here the two real
 * bundles are wired to each other on workerd, and the outcome is asked of
 * the books — logistics' list at `GET /ops/alertes` and its stored alert,
 * custody's own alert row — never of an answer alone:
 *
 *   1. the list shows exactly one line, since custody's own raise instant;
 *   2. custody's next passes add no second line;
 *   3. the founder's ack closes it, and a later pass of custody does not
 *      reopen it — logistics' stored alert keeps its ack, custody's row is
 *      untouched;
 *   4. control: a message Shop+ took inside its window raises nothing.
 *
 * Only Shop+'s two doors are stood in (custody's own test's stand-in, cited
 * below); the window shrinks only through custody's own
 * `MESSAGE_NOT_DELIVERED_MS`, which reads below the hour and never above it.
 */

const OPS = 'test-ops-bout';
const INTAKE = 'test-intake-bout';
const VERIFY = 'test-verify-bout';
const CUSTODY_OPS = 'test-custody-ops-bout';
const PRODUCE_KEY = 'test-produce-key-bout';
const SHOP_ARM_KEY = 'test-shop-arm-key-bout';
const LIVREE_KEY = 'test-course-livree-key-bout';
const SHOP_SERA_KEY = 'test-shop-progress-bout';
const SUPPLIER = 'supplier-bout-1';
const CUSTODY_SCRIPT = join(import.meta.dirname, '..', '..', 'custody-service', 'dist-worker', 'worker.mjs');
const LOGISTICS_SCRIPT = join(import.meta.dirname, '..', 'dist-worker', 'worker.mjs');
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };
/** Custody's own test window (message-non-livre.e2e.test.ts). */
const WINDOW_MS = 4_000;
const LONG = 90_000;
const ALERTE_TRANSIT_KEY = 'custody:alerte-message-transit-outbox:v1';

type Json = Record<string, unknown>;

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose().catch(() => undefined)));
  live = [];
});

interface Hit {
  at: number;
  orderId: string;
  stage?: string;
}
interface World {
  orders: Set<string>;
  /** Per order, how many transit sends Shop+ is down for (503) before it answers. */
  transitDown: Map<string, number>;
  eligible: Set<string>;
  transit: Map<string, Set<string>>;
  progress: Hit[];
  transits: Hit[];
}
const world = (): World => ({ orders: new Set(), transitDown: new Map(), eligible: new Set(), transit: new Map(), progress: [], transits: [] });

/**
 * Shop+'s two doors these messages reach, each no kinder than the real one
 * (the Shop+ repository's storefront Worker): `/fulfillment/progress` for
 * `delivery.validated.v1` (worker/index.ts:1267-1285, 1384-1418;
 * order-do.ts:1718-1773) and `/fulfillment/transit` (worker/index.ts:
 * 1439-1475; order-do.ts:1979-2009). The key, then the canon shape, then an
 * unknown order 404 or the first-wins 200. Down is a 503: the network or the
 * Worker, which every wire must survive. Custody's own alert test stands
 * Shop+ in on these same terms (message-non-livre.e2e.test.ts).
 */
function shopDoors(w: World) {
  return async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;
    if (request.method !== 'POST' || request.headers.get('Authorization') !== `Bearer ${SHOP_SERA_KEY}`) return Response.json({ error: 'unauthorized' }, { status: 401 });
    const raw = (await request.json().catch(() => null)) as Json | null;
    if (path === '/fulfillment/progress') {
      if (!DeliveryValidatedEventSchema.safeParse(raw).success) return Response.json({ ok: false, reason: 'event_not_canonical' }, { status: 400 });
      const orderId = (raw!['payload'] as Json)['order_id'] as string;
      w.progress.push({ at: Date.now(), orderId });
      if (!w.orders.has(orderId)) return Response.json({ ok: false, reason: 'unknown_order' }, { status: 404 });
      if (w.eligible.has(orderId)) return Response.json({ ok: true, status: 'duplicate' });
      w.eligible.add(orderId);
      return Response.json({ ok: true, status: 'recorded' });
    }
    if (path === '/fulfillment/transit') {
      if (!TransitMessageV1Schema.safeParse(raw).success) return Response.json({ ok: false, reason: 'malformed' }, { status: 400 });
      const { orderId, stage } = raw as { orderId: string; stage: string };
      w.transits.push({ at: Date.now(), orderId, stage });
      const down = w.transitDown.get(orderId) ?? 0;
      if (down > 0) {
        w.transitDown.set(orderId, down - 1);
        return new Response('unavailable', { status: 503 });
      }
      if (!w.orders.has(orderId)) return Response.json({ ok: false, reason: 'unknown_order' }, { status: 404 });
      const stages = w.transit.get(orderId) ?? new Set<string>();
      const status = stages.has(stage) ? 'already_recorded' : 'recorded';
      stages.add(stage);
      w.transit.set(orderId, stages);
      return Response.json({ ok: true, status });
    }
    return Response.json({ ok: false, reason: 'not_found' }, { status: 404 });
  };
}

interface Paire {
  custody: Miniflare;
  logistics: Miniflare;
  custodyDir: string;
  logisticsDir: string;
  /** What custody sent to logistics and what logistics answered — for a failure's message only. */
  envois: { path: string; status: number }[];
}

/**
 * Both real Workers, wired to each other as the founder's board test wires
 * them (tableau-a-temps.e2e.test.ts): custody's `LOGISTICS` reaches the real
 * logistics, logistics' `CUSTODY` reaches the real custody. The wire from
 * custody only notes what passed; it never answers in logistics' place.
 */
function paire(w: World): Paire {
  const custodyDir = mkdtempSync(join(tmpdir(), 'bout-custody-'));
  const logisticsDir = mkdtempSync(join(tmpdir(), 'bout-logistics-'));
  const envois: Paire['envois'] = [];
  let custody: Miniflare | undefined;
  const logistics = new Miniflare({
    modules: [{ type: 'ESModule', path: 'logistics-worker.mjs', contents: readFileSync(LOGISTICS_SCRIPT, 'utf8') }],
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: logisticsDir,
    serviceBindings: { CUSTODY: ((request: Request) => custody!.dispatchFetch(request.url, request as never)) as never },
    bindings: {
      SERA_OPS_SECRET: OPS,
      SERA_INTAKE_SECRET: INTAKE,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
    },
  });
  live.push(logistics);
  custody = new Miniflare({
    modules: [{ type: 'ESModule', path: 'custody-worker.mjs', contents: readFileSync(CUSTODY_SCRIPT, 'utf8') }],
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: custodyDir,
    serviceBindings: {
      LOGISTICS: (async (request: Request) => {
        const path = new URL(request.url).pathname;
        const res = (await logistics.dispatchFetch(request.url, request as never)) as unknown as Response;
        envois.push({ path, status: res.status });
        return res;
      }) as never,
      SHOP_PROGRESS: shopDoors(w) as never,
    },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: CUSTODY_OPS,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SHOP_ARM_SECRET: SHOP_ARM_KEY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
      SHOP_PROGRESS_SECRET: SHOP_SERA_KEY,
      MESSAGE_NOT_DELIVERED_MS: String(WINDOW_MS),
    },
  });
  live.push(custody);
  return { custody, logistics, custodyDir, logisticsDir, envois };
}

async function founder(p: Paire, method: string, path: string, body?: unknown): Promise<{ status: number; json: Json }> {
  const res = await p.logistics.dispatchFetch(`http://logistics${path}`, {
    method,
    headers: { Authorization: `Bearer ${OPS}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

/** The founder's list, as his ops door reads it. */
async function alertes(p: Paire): Promise<Json[]> {
  const res = await founder(p, 'GET', '/ops/alertes');
  expect(res.status).toBe(200);
  expect(res.json['ok']).toBe(true);
  return res.json['alertes'] as Json[];
}

async function step(mf: Miniflare, O: string, path: string, body: Json, expectJson: Json): Promise<void> {
  const r = await objetCustody(mf, 'POST', path, { orderId: O, ...body });
  expect(r.json, `${path}: ${r.text}`).toMatchObject(expectJson);
}

/** Opened, codes armed, checked and sealed (the test harness's road to the object). */
async function sealed(mf: Miniflare, O: string): Promise<void> {
  await step(mf, O, '/order/open', { taskId: `task-${O}`, packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: SUPPLIER }, { ok: true });
  await step(mf, O, '/secrets/arm', { command_id: `arm-p-${O}`, kind: 'pickup_verification_code', secret: `PICK-${O}` }, { ok: true });
  await step(mf, O, '/secrets/arm', { command_id: `arm-d-${O}`, kind: 'buyer_drop_code', secret: `DROP-${O}` }, { ok: true });
  await step(mf, O, '/verification', { command_id: `v-${O}`, riderId: 'rider-bout-0001', presentedPickupCode: `PICK-${O}`, checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${O}` }, { ok: true });
  await step(mf, O, '/custody/begin', { command_id: `b-${O}`, riderId: 'rider-bout-0001', custodySealId: `SEAL-${O}`, sealPhotoRefs: [] }, { ok: true });
}

/** The proof and the buyer's code at the door: the drop commits and arms its wires, so custody runs a pass now. */
async function drop(mf: Miniflare, O: string): Promise<void> {
  await step(mf, O, '/delivery/evidence', {
    command_id: `e-${O}`,
    bundle: { taskId: `task-${O}`, packageId: `pkg-${O}`, custodySealId: `SEAL-${O}`, artifacts: [], capturedAt: new Date().toISOString() },
  }, { ok: true, status: 'evidence_recorded' });
  await step(mf, O, '/delivery/drop', { command_id: `drop-${O}`, dropCode: `DROP-${O}` }, { ok: true, status: 'custody_with_customer' });
}

interface Rangee {
  raw: Buffer;
  value: Json;
}

/** One stored row under `key`, raw and decoded, straight off a Worker's SQLite files while it runs. */
function rangee(dir: string, key: string, orderId: string): Rangee | undefined {
  const walk = (d: string): Rangee | undefined => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const path = join(d, e.name);
      if (e.isDirectory()) {
        const found = walk(path);
        if (found !== undefined) return found;
      } else if (e.name.endsWith('.sqlite') && e.name !== 'metadata.sqlite') {
        // The Worker keeps writing this file while the test reads it; without a
        // busy wait a read that lands on a write throws « database is locked ».
        const db = new DatabaseSync(path, { readOnly: true, timeout: 2_000 });
        try {
          for (const row of db.prepare('SELECT key, value FROM _cf_KV').all() as unknown as { key: string | Uint8Array; value: Uint8Array }[]) {
            if (Buffer.from(row.key as never).toString('latin1') !== key) continue;
            const raw = Buffer.from(row.value);
            const value = deserialize(raw) as Json;
            // Custody keeps one object, so one file, per order.
            if (JSON.stringify(value).includes(`"${orderId}"`)) return { raw, value };
          }
        } finally {
          db.close();
        }
      }
    }
    return undefined;
  };
  return walk(dir);
}
const alerteCustody = (p: Paire, orderId: string) => rangee(p.custodyDir, ALERTE_TRANSIT_KEY, orderId);
const alerteLogistics = (p: Paire, id: string, orderId: string) => rangee(p.logisticsDir, `alerte:v1:${id}`, orderId);

async function attendre<V>(lire: () => V | Promise<V>, fini: (v: V) => boolean, pourquoi: () => string, ms = 15_000): Promise<V> {
  const jusqua = Date.now() + ms;
  let v = await lire();
  while (!fini(v) && Date.now() < jusqua) {
    await pause(100);
    v = await lire();
  }
  if (!fini(v)) throw new Error(`${pourquoi()} — last: ${JSON.stringify(v)}`);
  return v;
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('custody\'s « message not delivered » alert, from custody\'s detector to the founder\'s list', () => {
  it('a transit message Shop+ never takes: one line since custody\'s instant; custody\'s next passes add none; the founder\'s ack closes it and a later pass does not reopen it', async () => {
    const w = world();
    const C = 'ord-bout-transit';
    w.orders.add(C);
    w.transitDown.set(C, Number.POSITIVE_INFINITY);
    const p = paire(w);

    await sealed(p.custody, C);
    await step(p.custody, C, '/transit/depart', { command_id: `dep-${C}` }, { ok: true, status: 'departed' });
    await attendre(() => w.transits.some((h) => h.orderId === C), Boolean, () => 'C\'s first transit try never went out');

    // 1. The founder's list, then custody's own row for the instant it raised.
    const liste = await attendre(
      () => alertes(p),
      (l) => l.length > 0,
      () => `the alert never reached the founder's list; custody's sends to logistics: ${JSON.stringify(p.envois)}`,
    );
    const levee = await attendre(
      () => alerteCustody(p, C),
      (r) => r?.value['status'] === 'delivered',
      () => 'custody never recorded its alert as taken by logistics',
    );
    const event = PlatformEventSchema.parse(levee!.value['body']);
    expect(event.name).toBe('reconciliation.alert.v1');
    expect(event.payload, 'custody sent exactly the ruled keys').toEqual({ scenario: 'message_not_delivered', order_id: C, message: 'transit' });
    const ligne = { id: `message_not_delivered:${C}:transit`, scenario: 'message_not_delivered', orderId: C, message: 'transit', since: event.envelope.serverTime };
    expect(liste, 'one line, since custody\'s own raise instant').toEqual([ligne]);

    // 2. More passes of custody: the arrival is tried (and refused) too.
    await step(p.custody, C, '/transit/arrive', { command_id: `arr-${C}` }, { ok: true, status: 'arrived' });
    await attendre(() => w.transits.some((h) => h.orderId === C && h.stage === 'arrivee'), Boolean, () => 'the arrival\'s pass never ran');
    await pause(WINDOW_MS + 2_000);
    expect(await alertes(p), 'custody\'s next passes add no second line').toEqual([ligne]);
    const avantAck = alerteCustody(p, C)!;
    expect(avantAck.raw.equals(levee!.raw), 'custody\'s alert row, unchanged by its passes').toBe(true);

    // 3. The founder closes it; the drop runs a later pass of custody.
    const ack = await founder(p, 'POST', '/ops/alertes/ack', { id: ligne.id, by: 'founder' });
    expect(ack.status).toBe(200);
    expect(ack.json).toMatchObject({ ok: true, duplicate: false });
    expect(await alertes(p), 'his ack closes it').toEqual([]);
    const fermee = alerteLogistics(p, ligne.id, C);
    expect(fermee?.value, 'logistics stores his ack on the alert').toEqual({ ...ligne, recuAt: expect.any(String), acknowledgedAt: expect.any(String), acknowledgedBy: 'founder' });

    await drop(p.custody, C);
    await attendre(() => w.progress.some((h) => h.orderId === C), Boolean, () => 'the drop\'s pass never ran');
    await pause(WINDOW_MS + 2_000);
    expect(await alertes(p), 'a later pass of custody does not reopen it').toEqual([]);
    expect(alerteLogistics(p, ligne.id, C)!.raw.equals(fermee!.raw), 'logistics\' stored alert keeps its ack').toBe(true);
    expect(alerteCustody(p, C)!.raw.equals(avantAck.raw), 'custody\'s alert row, unchanged since before the ack').toBe(true);
    expect(w.eligible.has(C), 'Shop+ took the delivery message on that pass').toBe(true);
  }, LONG);

  it('control: a transit message refused once and taken inside its window raises nothing, even on a pass after the window', async () => {
    const w = world();
    const D = 'ord-bout-rattrape';
    w.orders.add(D);
    w.transitDown.set(D, 1);
    const p = paire(w);

    // Its departure is refused once, then the arrival's wake delivers both.
    await sealed(p.custody, D);
    await step(p.custody, D, '/transit/depart', { command_id: `dep-${D}` }, { ok: true, status: 'departed' });
    await attendre(() => w.transits.some((h) => h.orderId === D), Boolean, () => 'D\'s refused departure never went out');
    const premier = w.transits.find((h) => h.orderId === D)!.at;
    await step(p.custody, D, '/transit/arrive', { command_id: `arr-${D}` }, { ok: true, status: 'arrived' });
    await attendre(() => w.transit.get(D)?.size === 2, Boolean, () => 'D\'s two messages were never taken');
    expect(Math.max(...w.transits.filter((h) => h.orderId === D).map((h) => h.at)) - premier, 'taken inside the window').toBeLessThan(WINDOW_MS);

    // A pass of custody after the window: the drop.
    await pause(WINDOW_MS);
    await drop(p.custody, D);
    await attendre(() => w.progress.some((h) => h.orderId === D), Boolean, () => 'the drop\'s pass never ran');
    await pause(WINDOW_MS + 2_000);
    expect(await alertes(p), 'nothing on the founder\'s list').toEqual([]);
    expect(alerteCustody(p, D), 'custody raised nothing').toBeUndefined();
  }, LONG);
});
