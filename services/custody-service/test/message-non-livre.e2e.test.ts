import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deserialize } from 'node:v8';
import { DeliveryValidatedEventSchema, PlatformEventSchema, TransitMessageV1Schema } from '@platform/contracts';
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
  transit: Map<string, Set<string>>;
  progress: Hit[];
  transits: Hit[];
  alerts: { at: number; body: Json }[];
}

/**
 * Shop+'s two doors these messages reach, each no kinder than the real one
 * (the Shop+ repository's storefront Worker): `/fulfillment/progress` for
 * `delivery.validated.v1` (worker/index.ts:1267-1285, 1384-1418;
 * order-do.ts:1718-1773) and `/fulfillment/transit` (worker/index.ts:
 * 1439-1475; order-do.ts:1979-2009). The key, then the canon shape, then an
 * unknown order 404 or the first-wins 200. Down is a 503: the network or the
 * Worker, which every wire must survive.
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
      if (w.progressDown.has(orderId)) return new Response('unavailable', { status: 503 });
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

/**
 * Logistics' `/produce/alerte`, read as its `lireAlerte` reads an alert
 * (services/logistics-service/worker/logistics-do.ts:511-562): a canonical
 * event named `reconciliation.alert.v1`, an `order_id` that is a non-blank
 * id of at most 256 characters, and for the scenario exactly its own payload
 * keys — anything else is the one 400 `malformed`. For
 * `message_not_delivered` its keys are the ones agreed for this wire with
 * logistics' alert door: `scenario`, `order_id` and `message`, the
 * message one of the closed four, with custody's instant as `serverTime`.
 * At this commit logistics does not read this scenario yet; it ships first
 * (release order), and the real seam runs in logistics' own alert test.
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

function boot(dir: string, w: World): Miniflare {
  const mf = new Miniflare({
    modules: true,
    scriptPath: SCRIPT,
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: dir,
    serviceBindings: { LOGISTICS: logisticsDoor(w), SHOP_PROGRESS: shopDoors(w) },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: OPS,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
      SHOP_PROGRESS_SECRET: SHOP_SERA_KEY,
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

const world = (): World => ({
  orders: new Set(), progressDown: new Set(), transitDown: new Map(), eligible: new Set(),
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
