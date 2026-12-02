import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deserialize, serialize } from 'node:v8';
import {
  DeliveryRefusedEventSchema,
  DeliveryValidatedEventSchema,
  PackageLostEventSchema,
  PlatformEventSchema,
  TransitMessageV1Schema,
} from '@platform/contracts';
import { Miniflare } from 'miniflare';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { objetCustody } from './objet-custody';

/**
 * ═══ A MESSAGE TO SHOP+ STILL NOT DELIVERED AN HOUR AFTER ITS FIRST TRY
 * TELLS THE FOUNDER — ONCE ═══
 *
 * Custody's messages to Shop+ retry for ever on their backoff (30 s → 1 h);
 * silence would be a lie about money and about her code page. But a retry
 * nobody sees is a problem nobody fixes. So when a message to Shop+ is still
 * not delivered one hour after its first try, custody raises ONE
 * `reconciliation.alert.v1` for that order and that message, on the
 * detectors' wire to logistics' `/produce/alerte` (Execution Contract §6
 * l.127: alert when … « settlement is eligible but not submitted »):
 *
 *   · payload exactly `{ scenario: 'message_not_delivered', order_id, message }`,
 *     `message` one of `livraison` · `refus` · `transit` · `perdu` — the four
 *     custody books that send to Shop+; no amount, no name, no phone, no code;
 *   · never before the hour; never twice for one order and message; never
 *     for a message delivered inside the hour;
 *   · it repairs, retries, releases and decides nothing: the message keeps
 *     its own row, its own attempts and its own backoff.
 *
 * The hour shrinks for a test the way the proof window does
 * (`EVIDENCE_AGING_MS`): `MESSAGE_NOT_DELIVERED_MS`, read below the hour and
 * never above it. Driven on the REAL bundled custody Worker; Shop+'s two
 * doors and logistics' alert door are stood in (cited below).
 */

const SCRIPT = 'dist-worker/worker.mjs';
const OPS = 'test-ops-secret-nonlivre-001';
const SHOP_SERA_KEY = 'test-shop-progress-nonlivre1';
const LIVREE_KEY = 'test-course-livree-nonlivre1';
const SUPPLIER = 'supplier-nonlivre-1';
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };
const WINDOW_MS = 4_000;
const SLACK_MS = 250;
const ONE_HOUR_MS = 60 * 60_000;
const MESSAGES = ['livraison', 'refus', 'transit', 'perdu'];

const ELIGIBILITY_OUTBOX_KEY = 'custody:eligibility-outbox:v1';
const REFUS_OUTBOX_KEY = 'custody:refus-outbox:v1';
const LOST_OUTBOX_KEY = 'custody:lost-outbox:v1';

type Json = Record<string, unknown>;

const dirs: string[] = [];
function freshDir(tag: string): string {
  const d = mkdtempSync(join(tmpdir(), `custody-nonlivre-${tag}-`));
  dirs.push(d);
  return d;
}
const live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.splice(0).map((m) => m.dispose()));
});
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

interface Hit {
  at: number;
  orderId: string;
  stage?: string;
}
interface World {
  orders: Set<string>;
  /** Orders whose delivery message Shop+ is down for (503), every time. */
  progressDown: Set<string>;
  /** Per order, how many transit sends Shop+ is down for (503) before it answers. */
  transitDown: Map<string, number>;
  eligible: Set<string>;
  /** The refusal and lost-parcel messages Shop+ recorded, as `message:order`. */
  kept: Set<string>;
  transit: Map<string, Set<string>>;
  progress: Hit[];
  transits: Hit[];
  alerts: { at: number; body: Json }[];
}

/**
 * Shop+'s two doors these messages reach, each no kinder than the real one
 * (the Shop+ repository's storefront Worker): `/fulfillment/progress` for
 * `delivery.validated.v1` (worker/index.ts:1267-1285, 1384-1418;
 * order-do.ts:1718-1773), `delivery.refused.v1` and `package.lost.v1`
 * (worker/index.ts:1340-1383; order-do.ts:1839-1874, 1923-1941), each
 * checked against its own canon shape; and `/fulfillment/transit`
 * (worker/index.ts:1439-1475; order-do.ts:1979-2009). The key, then the canon
 * shape, then an unknown order 404 or the first-wins 200. Down is a 503: the
 * network or the Worker, which every wire must survive.
 */
function shopDoors(w: World) {
  return async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;
    if (request.method !== 'POST' || request.headers.get('Authorization') !== `Bearer ${SHOP_SERA_KEY}`) return Response.json({ error: 'unauthorized' }, { status: 401 });
    const raw = (await request.json().catch(() => null)) as Json | null;
    if (path === '/fulfillment/progress') {
      const message = DeliveryValidatedEventSchema.safeParse(raw).success ? 'livraison'
        : DeliveryRefusedEventSchema.safeParse(raw).success ? 'refus'
          : PackageLostEventSchema.safeParse(raw).success ? 'perdu'
            : null;
      if (message === null) return Response.json({ ok: false, reason: 'event_not_canonical' }, { status: 400 });
      const payload = raw!['payload'] as Json;
      const orderId = (message === 'perdu' ? payload['orderId'] : payload['order_id']) as string;
      w.progress.push({ at: Date.now(), orderId, stage: message });
      if (w.progressDown.has(orderId)) return new Response('unavailable', { status: 503 });
      if (!w.orders.has(orderId)) return Response.json({ ok: false, reason: 'unknown_order' }, { status: 404 });
      const [seen, id] = message === 'livraison' ? [w.eligible, orderId] : [w.kept, `${message}:${orderId}`];
      if (seen.has(id)) return Response.json({ ok: true, status: 'duplicate' });
      seen.add(id);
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

/**
 * Logistics' `/produce/alerte`, read as its `lireAlerte` reads an alert
 * (services/logistics-service/worker/logistics-do.ts:511-562): a canonical
 * event named `reconciliation.alert.v1`, an `order_id` that is a non-blank
 * id of at most 256 characters, and for the scenario exactly its own payload
 * keys — anything else is the one 400 `malformed`. For
 * `message_not_delivered` its keys are the ones agreed for this wire with
 * logistics' alert door: `scenario`, `order_id` and `message`, the
 * message one of the closed four, with custody's instant as `serverTime`.
 * Logistics' alert door reads this scenario (its `lireAlerte`); it ships
 * before custody (release order), and the real seam, custody into
 * logistics' book, runs in logistics' test/alerte-bout-en-bout.e2e.test.ts.
 */
function alerteLisible(raw: unknown): boolean {
  const parsed = PlatformEventSchema.safeParse(raw);
  if (!parsed.success || parsed.data.name !== 'reconciliation.alert.v1') return false;
  const p = parsed.data.payload;
  const id = (v: unknown): boolean => typeof v === 'string' && v.trim().length > 0 && v.length <= 256;
  if (!id(p['order_id']) || p['scenario'] !== 'message_not_delivered') return false;
  return Object.keys(p).every((k) => ['scenario', 'order_id', 'message'].includes(k))
    && typeof p['message'] === 'string' && MESSAGES.includes(p['message'])
    && Number.isFinite(Date.parse(parsed.data.envelope.serverTime));
}

function logisticsDoor(w: World) {
  return async (request: Request): Promise<Response> => {
    if (request.headers.get('Authorization') !== `Bearer ${LIVREE_KEY}`) return Response.json({ error: 'unauthorized' }, { status: 401 });
    const path = new URL(request.url).pathname;
    const body = (await request.json().catch(() => null)) as Json | null;
    if (path === '/produce/alerte') {
      if (!alerteLisible(body)) return Response.json({ ok: false, reason: 'malformed' }, { status: 400 });
      const repeat = w.alerts.some((a) => JSON.stringify(a.body) === JSON.stringify(body));
      w.alerts.push({ at: Date.now(), body: body! });
      return Response.json({ ok: true, duplicate: repeat });
    }
    if (path === '/produce/course-livree') return Response.json({ ok: true, status: 'livree' });
    return Response.json({ ok: false, reason: 'not_found' }, { status: 404 });
  };
}

function boot(dir: string, w: World, shop = true): Miniflare {
  const mf = new Miniflare({
    modules: true,
    scriptPath: SCRIPT,
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: dir,
    serviceBindings: { LOGISTICS: logisticsDoor(w), ...(shop ? { SHOP_PROGRESS: shopDoors(w) } : {}) },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: OPS,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
      ...(shop ? { SHOP_PROGRESS_SECRET: SHOP_SERA_KEY } : {}),
      MESSAGE_NOT_DELIVERED_MS: String(WINDOW_MS),
    },
  });
  live.push(mf);
  return mf;
}

async function stop(mf: Miniflare): Promise<void> {
  live.splice(live.indexOf(mf), 1);
  await mf.dispose();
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
  await step(mf, O, '/verification', { command_id: `v-${O}`, riderId: 'rider-nonlivre-0001', presentedPickupCode: `PICK-${O}`, checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${O}` }, { ok: true });
  await step(mf, O, '/custody/begin', { command_id: `b-${O}`, riderId: 'rider-nonlivre-0001', custodySealId: `SEAL-${O}`, sealPhotoRefs: [] }, { ok: true });
}

async function delivered(mf: Miniflare, O: string): Promise<void> {
  await sealed(mf, O);
  await step(mf, O, '/delivery/evidence', {
    command_id: `e-${O}`,
    bundle: { taskId: `task-${O}`, packageId: `pkg-${O}`, custodySealId: `SEAL-${O}`, artifacts: [], capturedAt: new Date().toISOString() },
  }, { ok: true, status: 'evidence_recorded' });
  await step(mf, O, '/delivery/drop', { command_id: `drop-${O}`, dropCode: `DROP-${O}` }, { ok: true, status: 'custody_with_customer' });
}

async function ops(mf: Miniflare, path: string): Promise<Json> {
  const res = await mf.dispatchFetch(`http://custody${path}`, { headers: { Authorization: `Bearer ${OPS}` } });
  return (await res.json()) as Json;
}

/** The founder's own door, as « Colis perdu » is declared on it. */
async function opsPost(mf: Miniflare, path: string, body: Json): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://custody${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${OPS}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

async function waitFor(what: string, ok: () => boolean, ms = 10_000): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${what} never happened`);
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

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

/** Overwrite one order's stored row under `key` — written while no runtime is up. */
function writeRowOf(dir: string, key: string, orderId: string, value: unknown): number {
  let n = 0;
  for (const file of filesUnder(dir).filter((f) => f.endsWith('.sqlite') && !f.includes('metadata'))) {
    const db = new DatabaseSync(file);
    try {
      const rows = db.prepare('select key, value from _cf_KV').all() as unknown as { key: Uint8Array; value: Uint8Array }[];
      for (const row of rows) {
        if (Buffer.from(row.key).toString('latin1') !== key) continue;
        if (!JSON.stringify(deserialize(Buffer.from(row.value))).includes(`"${orderId}"`)) continue;
        db.prepare('update _cf_KV set value = ? where key = ?').run(serialize(value), row.key);
        n += 1;
      }
    } finally {
      db.close();
    }
  }
  return n;
}

const world = (): World => ({
  orders: new Set(), progressDown: new Set(), transitDown: new Map(), eligible: new Set(), kept: new Set(),
  transit: new Map(), progress: [], transits: [], alerts: [],
});
const alertsFor = (w: World, orderId: string) => w.alerts.filter((a) => (a.body['payload'] as Json)['order_id'] === orderId);

describe('a message to Shop+ still not delivered after its window tells the founder once', () => {
  it('the delivery message and the transit message each raise one alert, after the window and never before; a message delivered inside the window raises none; later passes raise nothing more; the alert moves nothing', async () => {
    const w = world();
    const dir = freshDir('fenetre');
    const A = 'ord-nonlivre-livraison';
    const C = 'ord-nonlivre-transit';
    const B = 'ord-nonlivre-rattrape';
    for (const o of [A, B, C]) w.orders.add(o);
    w.progressDown.add(A);
    w.transitDown.set(C, Number.POSITIVE_INFINITY);
    w.transitDown.set(B, 1);
    const mf = boot(dir, w);

    // A — delivered; Shop+ is down for its delivery message.
    await delivered(mf, A);
    await waitFor('A\'s first delivery try', () => w.progress.some((h) => h.orderId === A));
    const firstA = w.progress.find((h) => h.orderId === A)!.at;
    const ledgerA = await ops(mf, `/ops/ledger?orderId=${A}`);

    // C — on the road; Shop+ is down for its transit messages.
    await sealed(mf, C);
    await step(mf, C, '/transit/depart', { command_id: `dep-${C}` }, { ok: true, status: 'departed' });
    await waitFor('C\'s first transit try', () => w.transits.some((h) => h.orderId === C));
    const firstC = w.transits.find((h) => h.orderId === C)!.at;

    // B — its departure is refused once, then the arrival's wake delivers both, well inside the window.
    await sealed(mf, B);
    await step(mf, B, '/transit/depart', { command_id: `dep-${B}` }, { ok: true, status: 'departed' });
    await waitFor('B\'s refused departure', () => w.transits.some((h) => h.orderId === B));
    await step(mf, B, '/transit/arrive', { command_id: `arr-${B}` }, { ok: true, status: 'arrived' });
    await waitFor('B\'s two messages recorded', () => w.transit.get(B)?.size === 2);

    await waitFor('A\'s alert', () => alertsFor(w, A).length > 0, 15_000);
    await waitFor('C\'s alert', () => alertsFor(w, C).length > 0, 15_000);

    for (const [O, message, first] of [[A, 'livraison', firstA], [C, 'transit', firstC]] as const) {
      const [alert] = alertsFor(w, O);
      expect(alert!.at - first, `${O}: alert +${alert!.at - first} ms after the first try — never before the window`).toBeGreaterThanOrEqual(WINDOW_MS - SLACK_MS);
      const event = PlatformEventSchema.parse(alert!.body);
      expect(event.name).toBe('reconciliation.alert.v1');
      expect(event.envelope.command_id).toBe(`alerte-message_not_delivered-${O}-${message}`);
      expect(event.payload, 'exactly the ruled keys').toEqual({ scenario: 'message_not_delivered', order_id: O, message });
    }

    // More passes on C: its arrival is tried (and refused) too. Still one alert per order and message.
    await step(mf, C, '/transit/arrive', { command_id: `arr-${C}` }, { ok: true, status: 'arrived' });
    await waitFor('C\'s arrival tried', () => w.transits.some((h) => h.orderId === C && h.stage === 'arrivee'));
    await pause(WINDOW_MS + 2_000);
    expect(alertsFor(w, A), 'A: one alert').toHaveLength(1);
    expect(alertsFor(w, C), 'C: one alert for its transit messages').toHaveLength(1);
    expect(alertsFor(w, B), 'B was delivered inside the window').toHaveLength(0);
    expect(w.alerts, 'no other alert').toHaveLength(2);

    // The alert moved nothing: no ledger entry, the delivery message still waits on its own row.
    expect(await ops(mf, `/ops/ledger?orderId=${A}`)).toEqual(ledgerA);
    expect(w.eligible.has(A)).toBe(false);
    await stop(mf);
    const rowA = readRowOf(dir, ELIGIBILITY_OUTBOX_KEY, A);
    expect(rowA, 'still pending, its attempts its own sends').toMatchObject({ status: 'pending', attempts: w.progress.filter((h) => h.orderId === A).length });
  }, 90_000);
});

/** The one alert for this order and message: after the window, its own id, exactly the ruled keys. */
function theOneAlert(w: World, O: string, message: string, first: number): void {
  const mine = alertsFor(w, O);
  expect(mine, `${O}: exactly one alert`).toHaveLength(1);
  const [alert] = mine;
  expect(alert!.at - first, `${O}: alert +${alert!.at - first} ms after the first try — never before the window`).toBeGreaterThanOrEqual(WINDOW_MS - SLACK_MS);
  const event = PlatformEventSchema.parse(alert!.body);
  expect(event.name).toBe('reconciliation.alert.v1');
  expect(event.envelope.command_id).toBe(`alerte-message_not_delivered-${O}-${message}`);
  expect(event.payload, 'exactly the ruled keys').toEqual({ scenario: 'message_not_delivered', order_id: O, message });
}

/** The row's first-try stamp is the first try's own instant (a stamp reset at a later try is a window late). */
function stampedAtFirstTry(row: Json | undefined, first: number): void {
  expect(typeof row?.['firstTriedAt'], 'the row carries its first try').toBe('number');
  expect(Math.abs((row!['firstTriedAt'] as number) - first), 'the first try\'s instant, kept across tries').toBeLessThanOrEqual(1_000);
}

describe('the refusal and lost-parcel messages tell the founder too', () => {
  it('a pickup refused while Shop+ never takes its message: one alert naming « refus », after the window; custody\'s file still holds the message undelivered, stamped at its first try', async () => {
    const w = world();
    const dir = freshDir('refus');
    const R = 'ord-nonlivre-refus';
    w.orders.add(R);
    w.progressDown.add(R);
    const mf = boot(dir, w);

    await step(mf, R, '/order/open', { taskId: `task-${R}`, packageId: `pkg-${R}`, correlationId: `corr-${R}`, supplierId: SUPPLIER }, { ok: true });
    await step(mf, R, '/secrets/arm', { command_id: `arm-p-${R}`, kind: 'pickup_verification_code', secret: `PICK-${R}` }, { ok: true });
    await step(mf, R, '/verification', {
      command_id: `v-${R}`, riderId: 'rider-nonlivre-0001', presentedPickupCode: `PICK-${R}`,
      checkResults: { ...ALL_PASS, emballage_intact: false }, dwellSec: 150, evidenceBundleId: `ev-${R}`,
    }, { ok: true, kind: 'refused' });
    await waitFor('R\'s first refusal try', () => w.progress.some((h) => h.orderId === R && h.stage === 'refus'));
    const first = w.progress.find((h) => h.orderId === R)!.at;

    await waitFor('R\'s alert', () => alertsFor(w, R).length > 0, 15_000);
    await pause(2_000);
    theOneAlert(w, R, 'refus', first);
    expect(w.alerts, 'no other alert').toHaveLength(1);

    const tries = w.progress.filter((h) => h.orderId === R);
    expect(tries.every((h) => h.stage === 'refus'), 'only the refusal message went to Shop+').toBe(true);
    await stop(mf);
    const row = readRowOf(dir, REFUS_OUTBOX_KEY, R);
    expect(row, 'still undelivered in custody\'s own file, its attempts its own sends').toMatchObject({ status: 'pending', attempts: tries.length });
    stampedAtFirstTry(row, first);
  }, 60_000);

  it('a parcel declared lost while Shop+ never takes its message: one alert naming « perdu », after the window; custody\'s file still holds the message undelivered, stamped at its first try', async () => {
    const w = world();
    const dir = freshDir('perdu');
    const L = 'ord-nonlivre-perdu';
    w.orders.add(L);
    w.progressDown.add(L);
    const mf = boot(dir, w);

    await sealed(mf, L);
    expect(await opsPost(mf, '/ops/colis/perdu', { orderId: L, command_id: `perdu-${L}`, amount: 9_000 }))
      .toEqual({ status: 200, json: { ok: true, status: 'declare' } });
    await waitFor('L\'s first lost-parcel try', () => w.progress.some((h) => h.orderId === L && h.stage === 'perdu'));
    const first = w.progress.find((h) => h.orderId === L)!.at;

    await waitFor('L\'s alert', () => alertsFor(w, L).length > 0, 15_000);
    await pause(2_000);
    theOneAlert(w, L, 'perdu', first);
    expect(w.alerts, 'no other alert').toHaveLength(1);

    const tries = w.progress.filter((h) => h.orderId === L);
    expect(tries.every((h) => h.stage === 'perdu'), 'only the lost-parcel message went to Shop+').toBe(true);
    await stop(mf);
    const row = readRowOf(dir, LOST_OUTBOX_KEY, L);
    expect(row, 'still undelivered in custody\'s own file, its attempts its own sends').toMatchObject({ status: 'pending', attempts: tries.length });
    stampedAtFirstTry(row, first);
  }, 60_000);

  it('a message tried once, then resting for want of Shop+\'s key, keeps its first try\'s instant and still raises its one alert; the alert moves nothing', async () => {
    const w = world();
    const dir = freshDir('repos');
    const P = 'ord-nonlivre-repos';
    w.orders.add(P);
    w.progressDown.add(P);
    let mf = boot(dir, w);

    await sealed(mf, P);
    expect(await opsPost(mf, '/ops/colis/perdu', { orderId: P, command_id: `perdu-${P}`, amount: 9_000 }))
      .toEqual({ status: 200, json: { ok: true, status: 'declare' } });
    await waitFor('P\'s one try', () => w.progress.some((h) => h.orderId === P && h.stage === 'perdu'));
    const first = w.progress.find((h) => h.orderId === P)!.at;
    await pause(1_000);
    expect(alertsFor(w, P), 'stopped well inside the window').toEqual([]);
    await stop(mf);

    const tried = readRowOf(dir, LOST_OUTBOX_KEY, P);
    expect(tried, 'tried once, refused').toMatchObject({ status: 'pending', attempts: 1 });
    stampedAtFirstTry(tried, first);
    // Shop+'s key is gone: the row has come to rest without it, its stamp kept.
    const resting = { ...tried!, status: 'unsendable_no_config' };
    expect(writeRowOf(dir, LOST_OUTBOX_KEY, P, resting), 'one row seeded').toBe(1);

    mf = boot(dir, w, false);
    await waitFor('P\'s alert', () => alertsFor(w, P).length > 0, 15_000);
    await pause(2_000);
    theOneAlert(w, P, 'perdu', first);
    expect(w.alerts, 'no other alert').toHaveLength(1);
    expect(w.progress.filter((h) => h.orderId === P), 'nothing more reached Shop+').toHaveLength(1);
    await stop(mf);
    expect(readRowOf(dir, LOST_OUTBOX_KEY, P), 'still resting, exactly as it was').toEqual(resting);
  }, 60_000);
});

describe('the window can shrink for a test and never loosen', () => {
  it('above one hour is one hour; below is kept; missing or unreadable is one hour', async () => {
    const { fenetreMessageMs } = (await import('../worker/custody-do.js')) as unknown as { fenetreMessageMs: (raw: string | undefined) => number };
    expect(typeof fenetreMessageMs, 'the window reader').toBe('function');
    expect(fenetreMessageMs(String(ONE_HOUR_MS + 1))).toBe(ONE_HOUR_MS);
    expect(fenetreMessageMs(String(2 * ONE_HOUR_MS))).toBe(ONE_HOUR_MS);
    expect(fenetreMessageMs(String(ONE_HOUR_MS))).toBe(ONE_HOUR_MS);
    expect(fenetreMessageMs(String(ONE_HOUR_MS - 1))).toBe(ONE_HOUR_MS - 1);
    expect(fenetreMessageMs('4000')).toBe(4000);
    expect(fenetreMessageMs(undefined)).toBe(ONE_HOUR_MS);
    expect(fenetreMessageMs('')).toBe(ONE_HOUR_MS);
    expect(fenetreMessageMs('une heure')).toBe(ONE_HOUR_MS);
    expect(fenetreMessageMs('0')).toBe(ONE_HOUR_MS);
    expect(fenetreMessageMs('-4000')).toBe(ONE_HOUR_MS);
    expect(fenetreMessageMs('4000.5')).toBe(ONE_HOUR_MS);
  });
});

describe('the logistics stand-in is no kinder than the alert door', () => {
  const evenement = (payload: Json, serverTime = '2026-12-02T08:00:00.000Z'): Json => ({
    name: 'reconciliation.alert.v1',
    envelope: { command_id: 'alerte-x', correlation_id: 'corr-x', aggregateVersion: 0, actor: 'custody-service:ops-monitor', serverTime, version: '1' },
    payload,
  });
  const good = { scenario: 'message_not_delivered', order_id: 'ord-x', message: 'livraison' };

  it('reads the four messages, and refuses anything else', () => {
    for (const message of MESSAGES) expect(alerteLisible(evenement({ ...good, message })), message).toBe(true);
    for (const [why, body] of [
      ['not a canonical event', { name: 'reconciliation.alert.v1', payload: good }],
      ['another event name', { ...evenement(good), name: 'ops.observation.v1' }],
      ['a message sent to logistics, not to Shop+', evenement({ ...good, message: 'reprogrammation' })],
      ['a return message', evenement({ ...good, message: 'retour' })],
      ['no message', evenement({ scenario: 'message_not_delivered', order_id: 'ord-x' })],
      ['an amount beside it', evenement({ ...good, amount: 12_500 })],
      ['a phone beside it', evenement({ ...good, phone: '+22670000000' })],
      ['no order', evenement({ ...good, order_id: undefined })],
      ['a blank order', evenement({ ...good, order_id: '   ' })],
      ['an order longer than 256', evenement({ ...good, order_id: 'o'.repeat(257) })],
      ['another scenario', evenement({ ...good, scenario: 'message_delayed' })],
    ] as const) {
      expect(alerteLisible(body), why).toBe(false);
    }
  });
});
