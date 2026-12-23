import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deserialize } from 'node:v8';
import {
  DeliveryRefusedEventSchema,
  DeliveryValidatedEventSchema,
  DoorReferenceMessageV1Schema,
  DoorSignalMessageV1Schema,
  DropCodeArmMessageV1Schema,
  TransitMessageV1Schema,
} from '@platform/contracts';
import { Miniflare } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { objetCustody } from './objet-custody';

/**
 * ═══ MESSAGES-PARTAGES-1 — custody's messages with Shop+, in the canon's
 *     shapes, at both ends ═══
 *
 * Canon 3.30.0 gives each door message between the apps ONE strict shape
 * (`shapes/door-messages.ts`, `events.ts`). Execution Contract §3:
 * « Producer/consumer conformance tests run in CI. » This file drives the
 * REAL bundled custody Worker (Miniflare, real Durable Object storage) and
 * asks four things:
 *
 *   1. SENT — every message custody sends Shop+ (the two transit facts,
 *      `delivery.validated.v1`, and each live form of `delivery.refused.v1`)
 *      parses against its canon shape, exactly as it arrived.
 *   2. CHECKED AT THE SEND — a stored message that is no longer its canon
 *      shape never leaves: nothing reaches Shop+, and the wire says so at
 *      error with the reason `shape_refused`. Proven by FORGING the stored
 *      row (the call site, not the presence of a guard) and asking the row
 *      what happened afterwards.
 *   3. READ — Shop+'s door (`/produce-shop/*`) reads the three canon
 *      messages; a body with a field the shape does not name is refused with
 *      the door's own 400 and that field, and NOTHING is logged under it (a
 *      canon retry of the same command id answers fresh, not duplicate).
 *   4. KEPT — every refusal that door gave before still reaches it, with the
 *      same answer.
 *
 * The form `{ result: 'rejected', reasons }` has no live road: the spine
 * emits it only from `resolveHoldAsRejected`, which nothing calls since the
 * door photo went. It is not hand-built here; the send check parses the
 * whole union, so it covers that form by construction.
 *
 * TWO STAND-INS, and only at the Worker's edge:
 *   · SHOP+ is a RECORDER, contract-certified (Execution Contract §3) to the
 *     real Shop+ doors `/fulfillment/progress` and `/fulfillment/transit`
 *     on what custody can observe: Bearer PROGRESS_WRITE_SECRET or the one
 *     `401 {error:'unauthorized'}`, `200 {ok:true, status:'recorded'}` on a
 *     fact. It deliberately judges NO shape: the question here is what
 *     CUSTODY lets leave, so a refusal on Shop+'s side would hide the answer.
 *   · LOGISTICS answers only `/verify/rider-code`, as its real door does: a
 *     known code is `{ok:true, riderId}`, plus `courseAcceptee` when an order
 *     is named, anything else the same 401.
 */

const SCRIPT = 'dist-worker/worker.mjs';
const SERVICE = 'custody-service';
const OPS = 'test-ops-messages-partages-0001';
const PRODUCE_KEY = 'test-produce-messages-partages-0001';
const SHOP_ARM_KEY = 'test-shop-arm-messages-partages-0001';
const SHOP_WIRE_KEY = 'test-progress-write-messages-partages';
const VERIFY_KEY = 'test-rider-verify-messages-partages';

const RIDER = 'rider-mp-0001';
const RIDER_CODE = 'SR-MP-PERSONAL-0001';
const SUPPLIER = 'supplier-mp-1';
const DOOR = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR';
const T = '2026-11-29T09:00:00.000Z';
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };

const ELIGIBILITY_OUTBOX_KEY = 'custody:eligibility-outbox:v1';
const REFUS_OUTBOX_KEY = 'custody:refus-outbox:v1';
const TRANSIT_OUTBOX_KEY = 'custody:transit-outbox:v1';

/** Shop+'s minted order shape: the only order id a log line carries. */
const minted = (): string => `ord-quote-${randomUUID()}`;

type Json = Record<string, unknown>;

const dirs: string[] = [];
function freshDir(tag: string): string {
  const d = mkdtempSync(join(tmpdir(), `custody-mp-${tag}-`));
  dirs.push(d);
  return d;
}
const live = new Set<Miniflare>();
afterAll(async () => {
  await Promise.all([...live].map((m) => m.dispose()));
  live.clear();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/* ─────────────────────────────── the two stand-ins ─────────────────────────────── */

interface ShopInbox {
  progress: Json[];
  transit: Json[];
}
const inboxVide = (): ShopInbox => ({ progress: [], transit: [] });

function shopRecorder(inbox: ShopInbox) {
  return async (request: Request): Promise<Response> => {
    if (request.headers.get('Authorization') !== `Bearer ${SHOP_WIRE_KEY}`) {
      return Response.json({ error: 'unauthorized' }, { status: 401 });
    }
    const path = new URL(request.url).pathname;
    const body = JSON.parse(await request.text()) as Json;
    if (path === '/fulfillment/progress') {
      inbox.progress.push(body);
      return Response.json({ ok: true, status: 'recorded' });
    }
    if (path === '/fulfillment/transit') {
      inbox.transit.push(body);
      return Response.json({ ok: true, status: 'recorded' });
    }
    return Response.json({ ok: false, reason: 'not_found' }, { status: 404 });
  };
}

function logisticsStub() {
  return async (request: Request): Promise<Response> => {
    if (request.headers.get('Authorization') !== `Bearer ${VERIFY_KEY}`) {
      return Response.json({ error: 'unauthorized' }, { status: 401 });
    }
    if (new URL(request.url).pathname !== '/verify/rider-code') {
      return Response.json({ ok: false, reason: 'not_found' }, { status: 404 });
    }
    const body = (await request.json().catch(() => null)) as Json | null;
    // As logistics-do.ts answers: the course question only when an order is named. The one rider here holds the course.
    if (String(body?.['code'] ?? '') === RIDER_CODE) return Response.json(body?.['orderId'] === undefined ? { ok: true, riderId: RIDER } : { ok: true, riderId: RIDER, courseAcceptee: true });
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  };
}

/* ─────────────────────────────── the harness ─────────────────────────────── */

function boot(dir: string, inbox: ShopInbox, opts: { shopWired?: boolean; lignes?: string[] } = {}): Miniflare {
  const shop = opts.shopWired !== false;
  const lignes = opts.lignes;
  const m = new Miniflare({
    modules: true,
    scriptPath: SCRIPT,
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: dir,
    serviceBindings: { LOGISTICS: logisticsStub(), ...(shop ? { SHOP_PROGRESS: shopRecorder(inbox) } : {}) },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: OPS,
      SERA_RIDER_VERIFY_SECRET: VERIFY_KEY,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SHOP_ARM_SECRET: SHOP_ARM_KEY,
      ...(shop ? { SHOP_PROGRESS_SECRET: SHOP_WIRE_KEY } : {}),
    },
    ...(lignes !== undefined
      ? {
          structuredWorkerdLogs: true,
          handleStructuredLogs: ({ message }: { message: string }) => {
            lignes.push(message);
          },
        }
      : {}),
  });
  live.add(m);
  return m;
}

async function stop(m: Miniflare): Promise<void> {
  live.delete(m);
  await m.dispose();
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

const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Poll until the condition holds or the time runs out; the assertions after it decide. */
async function attendreQue(cond: () => boolean, ms: number): Promise<void> {
  const fin = Date.now() + ms;
  while (!cond() && Date.now() < fin) await pause(100);
  await pause(250);
}

function safeJson(text: string): Json {
  try {
    const v = JSON.parse(text) as unknown;
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {};
  } catch {
    return {};
  }
}
const lignesDans = (recus: string[]): Json[] => recus.map(safeJson).filter((l) => Object.keys(l).length > 0);

/* ─────────────────────────────── the road ─────────────────────────────── */

const ouvrir = (mf: Miniflare, orderId: string, paymentMode = 'FULL_PREPAY') =>
  call(mf, 'POST', '/produce/order/open', PRODUCE_KEY, {
    orderId,
    taskId: `task-${orderId}`,
    packageId: `pkg-${orderId}`,
    correlationId: `corr-${orderId}`,
    supplierId: SUPPLIER,
    paymentMode,
  });

/** The buyer's code, through Shop+'s door, in the canon shape. */
const armeAchat = (orderId: string, commandId: string, secret: string) =>
  DropCodeArmMessageV1Schema.parse({ orderId, command_id: commandId, kind: 'buyer_drop_code', secret });

async function arme(mf: Miniflare, orderId: string, pickup: string, drop: string, paymentMode?: string): Promise<void> {
  expect((await ouvrir(mf, orderId, paymentMode)).status).toBe(200);
  expect((await call(mf, 'POST', '/produce/secrets/arm', PRODUCE_KEY, {
    orderId, command_id: `arm-p-${orderId}`, kind: 'pickup_verification_code', secret: pickup,
  })).status).toBe(200);
  expect((await call(mf, 'POST', '/produce-shop/secrets/arm', SHOP_ARM_KEY, armeAchat(orderId, `arm-d-${orderId}`, drop))).status).toBe(200);
}

async function scelle(mf: Miniflare, orderId: string, pickup: string, seal: string): Promise<void> {
  const v = await call(mf, 'POST', '/rider/verification', RIDER_CODE, {
    orderId, command_id: `v-${orderId}`, presentedPickupCode: pickup,
    checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${orderId}`,
  });
  expect(v.status, JSON.stringify(v.json)).toBe(200);
  const b = await call(mf, 'POST', '/rider/custody/begin', RIDER_CODE, {
    orderId, command_id: `b-${orderId}`, custodySealId: seal, sealPhotoRefs: [],
  });
  expect(b.status, JSON.stringify(b.json)).toBe(200);
}

async function preuve(mf: Miniflare, orderId: string, seal: string): Promise<void> {
  const e = await call(mf, 'POST', '/rider/delivery/evidence', RIDER_CODE, {
    orderId, command_id: `e-${orderId}`,
    bundle: { taskId: `task-${orderId}`, packageId: `pkg-${orderId}`, custodySealId: seal, artifacts: [], capturedAt: T },
  });
  expect(e.status, JSON.stringify(e.json)).toBe(200);
}

const inspection = (orderId: string, commandId: string, over: Json = {}): Json => ({
  orderId, command_id: commandId, inspectionCategory: 'uncategorised_conservative',
  packageOpened: false, manufacturerSealOpened: false, custodySealIntact: true, buyerAccepts: true,
  startedAt: T, completedAt: T, evidenceBundleId: `eb-door-${orderId}`, ...over,
});

/** The provider's door-payment confirmation, as Shop+ forwards it inside the canon door-signal message. */
function confirmationPorte(orderId: string, commandId: string): Json {
  return {
    name: 'payment.door_leg_confirmed.v1',
    envelope: {
      command_id: commandId, correlation_id: `corr-${orderId}`, aggregateVersion: 1,
      actor: 'shop:commerce-core', serverTime: T, version: '1',
    },
    payload: {
      provider: 'sandbox-provider', payment_attempt_id: `payatt-${commandId}`, collectRef: `collect-${orderId}`,
      amount: 11_500, fee: 0, status: 'captured', order_id: orderId, redelivery: false,
    },
  };
}

/* ─────────────────────────────── the stored rows ─────────────────────────────── */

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

const stores = (dir: string): string[] => filesUnder(dir).filter((f) => f.endsWith('.sqlite') && !f.includes('metadata'));

function readRow(dir: string, key: string, vivant = false): Json | undefined {
  for (const file of stores(dir)) {
    // While the Worker runs, read as the other live readers do: read-only, waiting out a brief lock.
    const db = vivant ? new DatabaseSync(file, { readOnly: true, timeout: 2_000 }) : new DatabaseSync(file);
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

/** A send's line can come out before its row is on the disk: the transit wire
 *  says it before writing the row at all, and a written row lands a moment
 *  later — on a busy machine, later than any fixed pause. So the Worker is
 *  stopped only once its file holds what the test is about to read. */
const surLeDisque = (dir: string, key: string, tenu: (row: Json) => boolean): Promise<void> =>
  attendreQue(() => {
    const row = readRow(dir, key, true);
    return row !== undefined && tenu(row);
  }, 15_000);

/** Rewrite ONE stored row (only the row under `key`), equal length so the
 *  serialized value stays valid; returns how many times `from` was found
 *  there, so the caller can prove the anchor matched. Through SQLite, never
 *  raw bytes (custody-storage.e2e: a raw edit breaks the WAL). */
function forgeRow(dir: string, key: string, from: string, to: string): number {
  if (from.length !== to.length) throw new Error('a forgery must not change length');
  let found = 0;
  for (const file of stores(dir)) {
    const db = new DatabaseSync(file);
    try {
      const rows = db.prepare('select key, value from _cf_KV').all() as unknown as { key: Uint8Array; value: Uint8Array }[];
      for (const row of rows) {
        if (Buffer.from(row.key).toString('latin1') !== key) continue;
        const text = Buffer.from(row.value).toString('latin1');
        found += text.split(from).length - 1;
        db.prepare('update _cf_KV set value = ? where key = ?').run(Buffer.from(text.split(from).join(to), 'latin1'), row.key);
      }
    } finally {
      db.close();
    }
  }
  return found;
}

/** Rewrite every stored row that carries `from` — how a tampered command log looks. */
function forgeEverywhere(dir: string, from: string, to: string): number {
  if (from.length !== to.length) throw new Error('a forgery must not change length');
  let forged = 0;
  for (const file of stores(dir)) {
    const db = new DatabaseSync(file);
    try {
      const rows = db.prepare('select key, value from _cf_KV').all() as unknown as { key: Uint8Array; value: Uint8Array }[];
      for (const row of rows) {
        const text = Buffer.from(row.value).toString('latin1');
        if (!text.includes(from)) continue;
        db.prepare('update _cf_KV set value = ? where key = ?').run(Buffer.from(text.split(from).join(to), 'latin1'), row.key);
        forged += 1;
      }
    } finally {
      db.close();
    }
  }
  return forged;
}

const refusSur = (inbox: ShopInbox, orderId: string): Json[] =>
  inbox.progress.filter((e) => e['name'] === 'delivery.refused.v1' && (e['payload'] as Json | undefined)?.['order_id'] === orderId);

/* ═══════════════════════ 1 · what custody sends, as it arrives ═══════════════════════ */

describe('custody SENDS Shop+ the delivered road in the canon shapes', () => {
  const inbox = inboxVide();
  const O = 'ord-mp-route';
  const PICKUP = 'PICKUP-MP-ROUTE';
  const SEAL = 'SEAL-MP-ROUTE';
  const DROP = 'DROP-MP-ROUTE';

  beforeAll(async () => {
    const mf = boot(freshDir('route'), inbox);
    await arme(mf, O, PICKUP, DROP);
    await scelle(mf, O, PICKUP, SEAL);
    expect((await call(mf, 'POST', '/rider/transit/depart', RIDER_CODE, { orderId: O, command_id: 'dep-1' })).status).toBe(200);
    expect((await call(mf, 'POST', '/rider/transit/arrive', RIDER_CODE, { orderId: O, command_id: 'arr-1' })).status).toBe(200);
    await preuve(mf, O, SEAL);
    const drop = await call(mf, 'POST', '/rider/delivery/drop', RIDER_CODE, { orderId: O, command_id: 'drop-1', dropCode: DROP });
    expect(drop.json).toMatchObject({ ok: true, status: 'custody_with_customer' });
    await attendreQue(() => inbox.transit.length >= 2 && inbox.progress.some((e) => e['name'] === 'delivery.validated.v1'), 20_000);
    await stop(mf);
  }, 90_000);

  it('the two transit facts parse as TransitMessageV1, exactly as they arrived', () => {
    expect(inbox.transit.map((b) => b['stage']).sort(), 'both stages must reach /fulfillment/transit').toEqual(['arrivee', 'en_route']);
    for (const fact of inbox.transit) {
      const lu = TransitMessageV1Schema.safeParse(fact);
      expect(lu.success, JSON.stringify(lu.error?.issues)).toBe(true);
      expect(lu.data).toEqual(fact);
      expect(fact['orderId']).toBe(O);
    }
    // The shape is strict: one more field and it is no longer this message.
    expect(TransitMessageV1Schema.safeParse({ ...inbox.transit[0], riderId: RIDER }).success).toBe(false);
  });

  it('delivery.validated.v1 parses as the canon event and names the supplier the chain was opened with', () => {
    const valides = inbox.progress.filter((e) => e['name'] === 'delivery.validated.v1');
    expect(valides.length, 'the eligibility event must reach /fulfillment/progress').toBeGreaterThanOrEqual(1);
    for (const ev of valides) {
      const lu = DeliveryValidatedEventSchema.safeParse(ev);
      expect(lu.success, JSON.stringify(lu.error?.issues)).toBe(true);
      expect(lu.data?.payload).toMatchObject({ order_id: O, task_id: `task-${O}`, settlement_eligibility: true, supplier_ref: SUPPLIER });
    }
    const payload = valides[0]!['payload'] as Json;
    expect(DeliveryValidatedEventSchema.safeParse({ ...valides[0], payload: { ...payload, amount: 1 } }).success).toBe(false);
  });
});

describe('custody SENDS Shop+ each live refused course in its canon form', () => {
  const inbox = inboxVide();
  const PICK = 'ord-mp-refus-ramassage';
  const VALIDE = 'ord-mp-refus-valide';
  const ACHETEUR = 'ord-mp-refus-acheteur';

  beforeAll(async () => {
    const mf = boot(freshDir('refus'), inbox);

    // The rider refuses the parcel at the stall: the pickup form.
    await arme(mf, PICK, 'PICKUP-MP-P', 'DROP-MP-P');
    const refusee = await call(mf, 'POST', '/rider/verification', RIDER_CODE, {
      orderId: PICK, command_id: `v-${PICK}`, presentedPickupCode: 'PICKUP-MP-P',
      checkResults: { ...ALL_PASS, emballage_intact: false }, dwellSec: 150, evidenceBundleId: `ev-${PICK}`,
    });
    expect(refusee.json).toMatchObject({ kind: 'refused' });

    // The buyer validly rejects at the door, the seal broken: the valid_rejection form.
    await arme(mf, VALIDE, 'PICKUP-MP-V', 'DROP-MP-V', DOOR);
    await scelle(mf, VALIDE, 'PICKUP-MP-V', 'SEAL-MP-V');
    expect((await call(mf, 'POST', '/rider/transit/depart', RIDER_CODE, { orderId: VALIDE, command_id: 'dep-v' })).status).toBe(200);
    expect((await call(mf, 'POST', '/rider/transit/arrive', RIDER_CODE, { orderId: VALIDE, command_id: 'arr-v' })).status).toBe(200);
    await preuve(mf, VALIDE, 'SEAL-MP-V');
    const rejet = await call(mf, 'POST', '/rider/door/inspection', RIDER_CODE,
      inspection(VALIDE, 'insp-v', { buyerAccepts: false, refusalColumn: 'valid', custodySealIntact: false }));
    expect(rejet.json).toMatchObject({ ok: true, kind: 'valid_rejection' });
    expect((await call(mf, 'POST', '/rider/return/open', RIDER_CODE, { orderId: VALIDE, command_id: 'ret-v', returnSealId: 'RETSEAL-MP-V' })).status).toBe(200);

    // The buyer cannot pay, the one window runs out: the buyer form, fee retained.
    await arme(mf, ACHETEUR, 'PICKUP-MP-A', 'DROP-MP-A', DOOR);
    await scelle(mf, ACHETEUR, 'PICKUP-MP-A', 'SEAL-MP-A');
    expect((await call(mf, 'POST', '/rider/transit/depart', RIDER_CODE, { orderId: ACHETEUR, command_id: 'dep-a' })).status).toBe(200);
    expect((await call(mf, 'POST', '/rider/transit/arrive', RIDER_CODE, { orderId: ACHETEUR, command_id: 'arr-a' })).status).toBe(200);
    await preuve(mf, ACHETEUR, 'SEAL-MP-A');
    // A money reason comes after her accord at the door.
    expect((await call(mf, 'POST', '/rider/door/inspection', RIDER_CODE, inspection(ACHETEUR, 'insp-a'))).json).toEqual({ ok: true, kind: 'accepted' });
    const fenetre = await call(mf, 'POST', '/rider/door/refusal', RIDER_CODE, { orderId: ACHETEUR, command_id: 'ref-a', reasonCode: 'insufficient_balance' });
    expect(fenetre.json).toMatchObject({ ok: true, kind: 'window_opened' });
    const expire = await objetCustody(mf, 'POST', '/door/expire', {
      orderId: ACHETEUR, command_id: 'exp-a', at: new Date(Date.now() + 16 * 60_000).toISOString(),
    });
    expect(expire.json).toMatchObject({ ok: true, kind: 'window_expired' });
    expect((await call(mf, 'POST', '/rider/return/open', RIDER_CODE, { orderId: ACHETEUR, command_id: 'ret-a', returnSealId: 'RETSEAL-MP-A' })).status).toBe(200);

    await attendreQue(() => [PICK, VALIDE, ACHETEUR].every((o) => refusSur(inbox, o).length > 0), 20_000);
    await stop(mf);
  }, 120_000);

  const lu = (orderId: string): Json => {
    const recus = refusSur(inbox, orderId);
    expect(recus.length, `delivery.refused.v1 for ${orderId} must reach /fulfillment/progress`).toBeGreaterThanOrEqual(1);
    for (const ev of recus) {
      const r = DeliveryRefusedEventSchema.safeParse(ev);
      expect(r.success, JSON.stringify(r.error?.issues)).toBe(true);
      // Each form is strict: one more field and it is no longer this event.
      expect(DeliveryRefusedEventSchema.safeParse({ ...ev, payload: { ...(ev['payload'] as Json), amount: 1 } }).success).toBe(false);
    }
    return recus[0]!['payload'] as Json;
  };

  it('a parcel the rider refused at pickup: the pickup_refusal form', () => {
    expect(lu(PICK)).toMatchObject({ order_id: PICK, task_id: `task-${PICK}`, rejection: 'pickup_refusal', failed_checks: ['emballage_intact'] });
  });

  it('a valid rejection at the door: the valid_rejection form', () => {
    expect(lu(VALIDE)).toEqual({ order_id: VALIDE, task_id: `task-${VALIDE}`, rejection: 'valid_rejection', fault_class: 'sera' });
  });

  it('a buyer-fault return after the window: the buyer form, fee retained', () => {
    expect(lu(ACHETEUR)).toMatchObject({ order_id: ACHETEUR, family: 'return', reason_code: 'insufficient_balance', fault_class: 'buyer', fee_retained: true });
  });
});

/* ═══════════════════════ 2 · checked at the send ═══════════════════════ */

describe('a stored message that is no longer its canon shape never leaves custody', () => {
  const panne = (outbox: string, orderId: string) => (l: Json): boolean =>
    l['msg'] === 'outbox_undelivered' && l['outbox'] === outbox && l['orderId'] === orderId && l['reason'] === 'shape_refused';
  const ligne = (outbox: string, orderId: string, stage?: string): Json => ({
    ts: expect.any(String),
    level: 'error',
    correlation_id: `corr-${orderId}`,
    service: SERVICE,
    msg: 'outbox_undelivered',
    outbox,
    ...(stage === undefined ? {} : { stage }),
    orderId,
    attempts: 1,
    reason: 'shape_refused',
  });

  it('transit: a stored fact whose `stage` became `etape` is refused at the send — nothing reaches Shop+, one error line, the row stays pending', async () => {
    const dir = freshDir('forge-transit');
    const O = minted();
    const inbox = inboxVide();
    let mf = boot(dir, inbox, { shopWired: false });
    await arme(mf, O, 'PICKUP-FT', 'DROP-FT');
    await scelle(mf, O, 'PICKUP-FT', 'SEAL-FT');
    expect((await call(mf, 'POST', '/rider/transit/depart', RIDER_CODE, { orderId: O, command_id: 'dep-1' })).status).toBe(200);
    await pause(1_500);
    await surLeDisque(dir, TRANSIT_OUTBOX_KEY, (r) => (r['en_route'] as Json | undefined)?.['status'] === 'unsendable_no_config');
    await stop(mf);
    expect(readRow(dir, TRANSIT_OUTBOX_KEY)).toMatchObject({ en_route: { status: 'unsendable_no_config', attempts: 0, body: { orderId: O, stage: 'en_route' } } });

    expect(forgeRow(dir, TRANSIT_OUTBOX_KEY, 'stage', 'etape'), 'the anchor must match exactly once').toBe(1);
    const forgee = (readRow(dir, TRANSIT_OUTBOX_KEY)!['en_route'] as Json)['body'] as Json;
    expect(forgee).toMatchObject({ orderId: O, etape: 'en_route' });
    expect(forgee['stage']).toBeUndefined();

    const lignes: string[] = [];
    mf = boot(dir, inbox, { lignes });
    // The rider's replayed tap is the wire's revival.
    expect((await call(mf, 'POST', '/rider/transit/depart', RIDER_CODE, { orderId: O, command_id: 'dep-2' })).json).toMatchObject({ status: 'deja' });
    await attendreQue(() => inbox.transit.length > 0 || lignesDans(lignes).some(panne(TRANSIT_OUTBOX_KEY, O)), 15_000);
    expect(inbox.transit, 'a stored fact that is not the canon shape must never reach Shop+').toEqual([]);
    expect(lignesDans(lignes).filter(panne(TRANSIT_OUTBOX_KEY, O))).toEqual([ligne(TRANSIT_OUTBOX_KEY, O, 'en_route')]);

    // THE NEXT ALARM. The rider's arrival is a fresh fact and wakes the wire at
    // once. On that pass the refused row is tried again on the wire's own terms:
    // refused again, said again, still pending one attempt further on — no new
    // resting state, no silent drop — and it holds nothing up: the canon
    // arrival beside it crosses.
    expect((await call(mf, 'POST', '/rider/transit/arrive', RIDER_CODE, { orderId: O, command_id: 'arr-1' })).status).toBe(200);
    await attendreQue(() => inbox.transit.length > 0 && lignesDans(lignes).filter(panne(TRANSIT_OUTBOX_KEY, O)).length >= 2, 15_000);
    expect(inbox.transit.map((b) => b['stage'])).toEqual(['arrivee']);
    expect(TransitMessageV1Schema.safeParse(inbox.transit[0]).success).toBe(true);
    expect(lignesDans(lignes).filter(panne(TRANSIT_OUTBOX_KEY, O))).toEqual([
      ligne(TRANSIT_OUTBOX_KEY, O, 'en_route'),
      { ...ligne(TRANSIT_OUTBOX_KEY, O, 'en_route'), attempts: 2 },
    ]);
    await surLeDisque(dir, TRANSIT_OUTBOX_KEY, (r) => (r['en_route'] as Json | undefined)?.['attempts'] === 2 && (r['arrivee'] as Json | undefined)?.['status'] === 'delivered');
    await stop(mf);
    expect(readRow(dir, TRANSIT_OUTBOX_KEY)).toMatchObject({
      en_route: { status: 'pending', attempts: 2 },
      arrivee: { status: 'delivered', attempts: 1 },
    });
  }, 90_000);

  it('eligibility: a stored delivery.validated.v1 whose `supplier_ref` became `supplier_rex` is refused at the send', async () => {
    const dir = freshDir('forge-eligibility');
    const O = minted();
    const inbox = inboxVide();
    let mf = boot(dir, inbox, { shopWired: false });
    await arme(mf, O, 'PICKUP-FE', 'DROP-FE');
    await scelle(mf, O, 'PICKUP-FE', 'SEAL-FE');
    expect((await call(mf, 'POST', '/rider/transit/depart', RIDER_CODE, { orderId: O, command_id: 'dep-fe' })).status).toBe(200);
    expect((await call(mf, 'POST', '/rider/transit/arrive', RIDER_CODE, { orderId: O, command_id: 'arr-fe' })).status).toBe(200);
    await preuve(mf, O, 'SEAL-FE');
    const drop = { orderId: O, command_id: 'drop-1', dropCode: 'DROP-FE' };
    expect((await call(mf, 'POST', '/rider/delivery/drop', RIDER_CODE, drop)).json).toMatchObject({ status: 'custody_with_customer' });
    await pause(1_500);
    await surLeDisque(dir, ELIGIBILITY_OUTBOX_KEY, (r) => r['status'] === 'unsendable_no_config');
    await stop(mf);
    expect(readRow(dir, ELIGIBILITY_OUTBOX_KEY)).toMatchObject({ status: 'unsendable_no_config', attempts: 0, event: { name: 'delivery.validated.v1' } });

    expect(forgeRow(dir, ELIGIBILITY_OUTBOX_KEY, 'supplier_ref', 'supplier_rex'), 'the anchor must match exactly once').toBe(1);
    const forge = (readRow(dir, ELIGIBILITY_OUTBOX_KEY)!['event'] as Json)['payload'] as Json;
    expect(forge).toMatchObject({ order_id: O, supplier_rex: SUPPLIER });
    expect(forge['supplier_ref']).toBeUndefined();

    const lignes: string[] = [];
    mf = boot(dir, inbox, { lignes });
    // The exact replayed drop is the eligibility wire's revival.
    expect((await call(mf, 'POST', '/rider/delivery/drop', RIDER_CODE, drop)).json).toMatchObject({ duplicate: true });
    await attendreQue(() => inbox.progress.length > 0 || lignesDans(lignes).some(panne(ELIGIBILITY_OUTBOX_KEY, O)), 15_000);
    expect(inbox.progress, 'a stored event that is not the canon shape must never reach Shop+').toEqual([]);
    expect(lignesDans(lignes).filter(panne(ELIGIBILITY_OUTBOX_KEY, O))).toEqual([ligne(ELIGIBILITY_OUTBOX_KEY, O)]);
    await surLeDisque(dir, ELIGIBILITY_OUTBOX_KEY, (r) => r['attempts'] === 1);
    await stop(mf);
    expect(readRow(dir, ELIGIBILITY_OUTBOX_KEY)).toMatchObject({ status: 'pending', attempts: 1 });
  }, 90_000);

  it('refused course: a stored delivery.refused.v1 whose `fault_class` became `fault_clasx` is refused at the send', async () => {
    const dir = freshDir('forge-refus');
    const O = minted();
    const inbox = inboxVide();
    let mf = boot(dir, inbox, { shopWired: false });
    await arme(mf, O, 'PICKUP-FR', 'DROP-FR');
    expect((await call(mf, 'POST', '/rider/verification', RIDER_CODE, {
      orderId: O, command_id: 'v-1', presentedPickupCode: 'PICKUP-FR',
      checkResults: { ...ALL_PASS, emballage_intact: false }, dwellSec: 150, evidenceBundleId: 'ev-fr',
    })).json).toMatchObject({ kind: 'refused' });
    await pause(1_500);
    await surLeDisque(dir, REFUS_OUTBOX_KEY, (r) => r['status'] === 'unsendable_no_config');
    await stop(mf);
    expect(readRow(dir, REFUS_OUTBOX_KEY)).toMatchObject({ status: 'unsendable_no_config', attempts: 0, event: { name: 'delivery.refused.v1' } });

    expect(forgeRow(dir, REFUS_OUTBOX_KEY, 'fault_class', 'fault_clasx'), 'the anchor must match exactly once').toBe(1);
    const forge = (readRow(dir, REFUS_OUTBOX_KEY)!['event'] as Json)['payload'] as Json;
    expect(forge).toMatchObject({ order_id: O, rejection: 'pickup_refusal', fault_clasx: 'seller' });
    expect(forge['fault_class']).toBeUndefined();

    const lignes: string[] = [];
    mf = boot(dir, inbox, { lignes });
    // Any touch of the file heals the refusal wire.
    expect((await call(mf, 'GET', `/ops/ledger?orderId=${O}`, OPS)).status).toBe(200);
    await attendreQue(() => inbox.progress.length > 0 || lignesDans(lignes).some(panne(REFUS_OUTBOX_KEY, O)), 15_000);
    expect(inbox.progress, 'a stored event that is not the canon shape must never reach Shop+').toEqual([]);
    expect(lignesDans(lignes).filter(panne(REFUS_OUTBOX_KEY, O))).toEqual([ligne(REFUS_OUTBOX_KEY, O)]);
    await surLeDisque(dir, REFUS_OUTBOX_KEY, (r) => r['attempts'] === 1);
    await stop(mf);
    expect(readRow(dir, REFUS_OUTBOX_KEY)).toMatchObject({ status: 'pending', attempts: 1 });
  }, 90_000);
});

/* ═══════════════════════ 3 · read at Shop+'s door ═══════════════════════ */

describe("Shop+'s door READS the three canon messages, and refuses a field they do not name", () => {
  let mf: Miniflare;
  beforeAll(() => {
    mf = boot(freshDir('lecture'), inboxVide(), { shopWired: false });
  });
  afterAll(() => stop(mf));

  it('the buyer-code arm: a field the shape does not name, or a padded order id, is refused by name, and nothing is logged under that command', async () => {
    const O = 'ord-mp-lit-arm';
    expect((await ouvrir(mf, O)).status).toBe(200);
    const canon = armeAchat(O, 'arm-lit-1', 'DROP-LIT-1');

    const inconnu = await call(mf, 'POST', '/produce-shop/secrets/arm', SHOP_ARM_KEY, { ...canon, inconnu: 'oui' });
    expect(inconnu.status).toBe(400);
    expect(inconnu.json).toEqual({ ok: false, reason: 'malformed', field: 'inconnu' });

    const rembourre = await call(mf, 'POST', '/produce-shop/secrets/arm', SHOP_ARM_KEY, { ...canon, orderId: ` ${O}` });
    expect(rembourre.status).toBe(400);
    expect(rembourre.json).toEqual({ ok: false, reason: 'malformed', field: 'orderId' });

    // The command log is the book: the canon message under the SAME id is a
    // first arm, not a replay of something the refusal wrote.
    const arme1 = await call(mf, 'POST', '/produce-shop/secrets/arm', SHOP_ARM_KEY, canon);
    expect(arme1.status).toBe(200);
    expect(arme1.json).toEqual({ ok: true, status: 'armed', kind: 'buyer_drop_code' });
  }, 60_000);

  it('the door reference: a field the shape does not name is refused by name, and nothing is logged under that command', async () => {
    const O = 'ord-mp-lit-ref';
    expect((await ouvrir(mf, O, DOOR)).status).toBe(200);
    const canon = DoorReferenceMessageV1Schema.parse({ orderId: O, command_id: 'ref-lit-1', reference: 'REF-LIT-1' });

    const inconnu = await call(mf, 'POST', '/produce-shop/door-reference', SHOP_ARM_KEY, { ...canon, montant: 11_500 });
    expect(inconnu.status).toBe(400);
    expect(inconnu.json).toEqual({ ok: false, reason: 'malformed', field: 'montant' });

    const premier = await call(mf, 'POST', '/produce-shop/door-reference', SHOP_ARM_KEY, canon);
    expect(premier.status).toBe(200);
    expect(premier.json).toEqual({ ok: true, duplicate: false });
  }, 60_000);

  it('the door signal: an `at` the shape does not name is refused by name, the door stays unpaid on the ledger, and the canon signal then pays it', async () => {
    const O = 'ord-mp-lit-signal';
    await arme(mf, O, 'PICKUP-LIT-S', 'DROP-LIT-S', DOOR);
    await scelle(mf, O, 'PICKUP-LIT-S', 'SEAL-LIT-S');
    expect((await call(mf, 'POST', '/rider/transit/depart', RIDER_CODE, { orderId: O, command_id: 'dep-lit-s' })).status).toBe(200);
    expect((await call(mf, 'POST', '/rider/transit/arrive', RIDER_CODE, { orderId: O, command_id: 'arr-lit-s' })).status).toBe(200);
    await preuve(mf, O, 'SEAL-LIT-S');
    expect((await call(mf, 'POST', '/rider/door/inspection', RIDER_CODE, inspection(O, 'insp-lit'))).json).toEqual({ ok: true, kind: 'accepted' });
    const canon = DoorSignalMessageV1Schema.parse({ orderId: O, command_id: 'sig-lit-1', event: confirmationPorte(O, 'evt-lit-1') });
    const paye = async (): Promise<boolean> => {
      const entries = (await call(mf, 'GET', `/ops/ledger?orderId=${O}`, OPS)).json['entries'] as { kind: string; payload: Json }[];
      return entries.some((e) => e.kind === 'validation_decision' && e.payload['result'] === 'door_payment_confirmed');
    };

    const date = await call(mf, 'POST', '/produce-shop/door-signal', SHOP_ARM_KEY, { ...canon, at: T });
    expect(date.status).toBe(400);
    expect(date.json).toEqual({ ok: false, reason: 'malformed', field: 'at' });
    expect(await paye(), 'a refused signal pays nothing').toBe(false);

    const signal = await call(mf, 'POST', '/produce-shop/door-signal', SHOP_ARM_KEY, canon);
    expect(signal.status).toBe(200);
    expect(signal.json).toEqual({ ok: true, duplicate: false });
    expect(await paye()).toBe(true);
  }, 60_000);
});

/* ═══════════════════════ 4 · every refusal that door gave before ═══════════════════════ */

describe("every refusal Shop+'s door gave before still reaches it, with the same answer", () => {
  let mf: Miniflare;
  beforeAll(() => {
    mf = boot(freshDir('garde'), inboxVide(), { shopWired: false });
  });
  afterAll(() => stop(mf));

  it('the router answers first: unreadable JSON, no order, an unusable order, a kind this door never arms — a field the shape does not name changes none of them', async () => {
    const res = await mf.dispatchFetch('http://custody/produce-shop/secrets/arm', {
      method: 'POST',
      headers: { Authorization: `Bearer ${SHOP_ARM_KEY}`, 'Content-Type': 'application/json' },
      body: '{pas du json',
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, reason: 'malformed' });

    const sansOrdre = await call(mf, 'POST', '/produce-shop/door-reference', SHOP_ARM_KEY, { command_id: 'x', reference: 'R', inconnu: 1 });
    expect(sansOrdre.status).toBe(400);
    expect(sansOrdre.json).toEqual({ ok: false, reason: 'order_id_required' });

    const inutilisable = await call(mf, 'POST', '/produce-shop/door-signal', SHOP_ARM_KEY, { orderId: 'o'.repeat(257), command_id: 'x', event: {}, inconnu: 1 });
    expect(inutilisable.status).toBe(400);
    expect(inutilisable.json).toEqual({ ok: false, reason: 'order_id_not_usable' });

    const sceau = await call(mf, 'POST', '/produce-shop/secrets/arm', SHOP_ARM_KEY, { orderId: 'ord-mp-garde-kind', command_id: 'x', kind: 'custody_seal', secret: 'S', inconnu: 1 });
    expect(sceau.status).toBe(403);
    expect(sceau.json).toEqual({ ok: false, reason: 'kind_not_armable_at_this_door' });
  }, 60_000);

  it('the object answers next: order_not_open, order_id_does_not_name_this_object, and its own hand checks as plain malformed', async () => {
    const ferme = await call(mf, 'POST', '/produce-shop/secrets/arm', SHOP_ARM_KEY, armeAchat('ord-mp-garde-ferme', 'arm-f', 'DROP-F'));
    expect(ferme.status).toBe(409);
    expect(ferme.json).toEqual({ ok: false, reason: 'order_not_open' });

    const ailleurs = await call(mf, 'POST', '/produce-shop/secrets/arm?orderId=ord-mp-garde-a', SHOP_ARM_KEY, armeAchat('ord-mp-garde-b', 'arm-ab', 'DROP-AB'));
    expect(ailleurs.status).toBe(400);
    expect(ailleurs.json).toEqual({ ok: false, reason: 'order_id_does_not_name_this_object' });

    const O = 'ord-mp-garde-main';
    expect((await ouvrir(mf, O, DOOR)).status).toBe(200);
    for (const [path, body] of [
      ['/produce-shop/secrets/arm', armeAchat(O, '   ', 'DROP-BLANC')],
      ['/produce-shop/secrets/arm', armeAchat(O, 'arm-long', 'S'.repeat(4097))],
      ['/produce-shop/door-reference', DoorReferenceMessageV1Schema.parse({ orderId: O, command_id: 'ref-blanc', reference: '   ' })],
      ['/produce-shop/door-signal', DoorSignalMessageV1Schema.parse({ orderId: O, command_id: '   ', event: confirmationPorte(O, 'evt-blanc') })],
    ] as const) {
      const r = await call(mf, 'POST', path, SHOP_ARM_KEY, body);
      expect(r.status, path).toBe(400);
      expect(r.json, path).toEqual({ ok: false, reason: 'malformed' });
    }
  }, 60_000);

  it('the command log answers as before: a replay is marked duplicate, a reused id with other content is refused, a too-large command is refused', async () => {
    const O = 'ord-mp-garde-log';
    expect((await ouvrir(mf, O, DOOR)).status).toBe(200);
    expect((await call(mf, 'POST', '/produce-shop/secrets/arm', SHOP_ARM_KEY, armeAchat(O, 'arm-log', 'DROP-LOG'))).status).toBe(200);
    const rejoue = await call(mf, 'POST', '/produce-shop/secrets/arm', SHOP_ARM_KEY, armeAchat(O, 'arm-log', 'DROP-LOG'));
    expect(rejoue.status).toBe(200);
    expect(rejoue.json).toMatchObject({ ok: true, status: 'armed', kind: 'buyer_drop_code', duplicate: true });

    const autre = await call(mf, 'POST', '/produce-shop/secrets/arm', SHOP_ARM_KEY, armeAchat(O, 'arm-log', 'DROP-AUTRE'));
    expect(autre.status).toBe(409);
    expect(autre.json).toEqual({ ok: false, reason: 'command_id_reused_with_other_content' });

    const gros = await call(mf, 'POST', '/produce-shop/door-signal', SHOP_ARM_KEY,
      DoorSignalMessageV1Schema.parse({ orderId: O, command_id: 'sig-gros', event: { ...confirmationPorte(O, 'evt-gros'), lest: 'x'.repeat(70_000) } }));
    expect(gros.status).toBe(413);
    expect(gros.json).toEqual({ ok: false, reason: 'command_too_large' });
  }, 60_000);

  it("the spine answers by name: door_leg_not_expected, door_references_full, door_signal_invalid (porte-custody pins producer_actor_mismatch, door_signal_not_awaited, door_signal_course_settled on this same door)", async () => {
    const PREPAYE = 'ord-mp-garde-prepaye';
    expect((await ouvrir(mf, PREPAYE)).status).toBe(200);
    const horsPorte = await call(mf, 'POST', '/produce-shop/door-reference', SHOP_ARM_KEY,
      DoorReferenceMessageV1Schema.parse({ orderId: PREPAYE, command_id: 'ref-pp', reference: 'REF-PP' }));
    expect(horsPorte.status).toBe(409);
    expect(horsPorte.json).toEqual({ ok: false, reason: 'door_leg_not_expected' });

    const O = 'ord-mp-garde-plein';
    expect((await ouvrir(mf, O, DOOR)).status).toBe(200);
    for (let i = 1; i <= 25; i += 1) {
      const r = await call(mf, 'POST', '/produce-shop/door-reference', SHOP_ARM_KEY,
        DoorReferenceMessageV1Schema.parse({ orderId: O, command_id: `ref-${i}`, reference: `REF-${i}` }));
      expect(r.json, `reference ${i}`).toEqual({ ok: true, duplicate: false });
    }
    const plein = await call(mf, 'POST', '/produce-shop/door-reference', SHOP_ARM_KEY,
      DoorReferenceMessageV1Schema.parse({ orderId: O, command_id: 'ref-26', reference: 'REF-26' }));
    expect(plein.status).toBe(409);
    expect(plein.json).toEqual({ ok: false, reason: 'door_references_full' });

    const invalide = await call(mf, 'POST', '/produce-shop/door-signal', SHOP_ARM_KEY,
      DoorSignalMessageV1Schema.parse({ orderId: O, command_id: 'sig-invalide', event: { name: 'pas.un.evenement' } }));
    expect(invalide.status).toBe(409);
    expect(invalide.json).toEqual({ ok: false, reason: 'door_signal_invalid' });
  }, 60_000);

  it('a tampered command log still answers command_log_tampered to a canon arm', async () => {
    const dir = freshDir('garde-altere');
    const O = 'ord-mp-garde-altere';
    let m = boot(dir, inboxVide(), { shopWired: false });
    expect((await ouvrir(m, O)).status).toBe(200);
    expect((await call(m, 'POST', '/produce-shop/secrets/arm', SHOP_ARM_KEY, armeAchat(O, 'arm-alt-1', 'DROP-ALT'))).status).toBe(200);
    await stop(m);
    expect(forgeEverywhere(dir, 'arm-alt-1', 'arm-alt-9')).toBeGreaterThan(0);
    m = boot(dir, inboxVide(), { shopWired: false });
    const r = await call(m, 'POST', '/produce-shop/secrets/arm', SHOP_ARM_KEY, armeAchat(O, 'arm-alt-2', 'DROP-ALT-2'));
    expect(r.status).toBe(409);
    expect(r.json).toEqual({ ok: false, reason: 'command_log_tampered' });
    await stop(m);
  }, 60_000);
});
