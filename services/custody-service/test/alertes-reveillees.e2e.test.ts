import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deserialize } from 'node:v8';
import { PlatformEventSchema } from '@platform/contracts';
import { Miniflare } from 'miniflare';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { objetCustody } from './objet-custody';

/**
 * ═══ AN ALERT THAT RESTED UNSENT LEAVES ONCE THE KEY IS SET ═══
 *
 * Every custody alert to the founder's read on logistics is an outbox row
 * sent on the `/produce/` door. With the logistics key or binding missing,
 * the row rests `unsendable_no_config` — an honest resting state, never a
 * silent drop. Like every other wire's resting row, it is revived by the
 * file's next touch once the key is set, and leaves on the next wake: the
 * proof left undecided, her door payment beside a refusal, and a file that
 * cannot vouch for its own history (whose touch is refused, and still revives
 * its alert).
 *
 * Driven on the REAL bundled custody Worker (miniflare, real object storage),
 * first without the key, then restarted over the SAME storage with it, with
 * logistics stood in as its `/produce/alerte` door answers a readable alert.
 * What was sent is asked of the stand-in, and the row's state of the store,
 * read while no runtime is up.
 */

const SCRIPT = 'dist-worker/worker.mjs';
const OPS = 'test-ops-alertes-reveil-0001';
const LIVREE_KEY = 'test-livree-alertes-reveil-0001';
const PRODUCE_KEY = 'test-produce-alertes-reveil-0001';
const SHOP_ARM_KEY = 'test-shop-arm-alertes-reveil-01';
const VERIFY_KEY = 'test-rider-verify-alertes-reveil';
const RIDER = 'rider-alertes-reveil-0001';
const RIDER_CODE = 'SR-ALERTES-REVEIL-PERSONAL-0001';
const SUPPLIER = 'supplier-alertes-reveil-1';
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };
const T = '2026-12-01T09:00:00.000Z';
const DOOR = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR';

const ALERTE_GARDE_KEY = 'custody:alerte-garde-outbox:v1';
const ALERTE_PREUVE_KEY = 'custody:alerte-preuve-outbox:v1';
const ALERTE_PAYEE_REFUS_KEY = 'custody:alerte-porte-payee-refus-outbox:v1';

type Json = Record<string, unknown>;
type Envoi = { at: number; body: Json };

const dirs: string[] = [];
let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose()));
  live = [];
});
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function freshDir(tag: string): string {
  const dir = mkdtempSync(join(tmpdir(), `custody-alertes-reveil-${tag}-`));
  dirs.push(dir);
  return dir;
}

/** Logistics stood in: the rider's code, and the alert door, which records every readable alert it is sent. */
function logistique(envois: Envoi[]) {
  return async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;
    const body = (await request.json().catch(() => null)) as Json | null;
    if (path === '/verify/rider-code') {
      if (request.headers.get('Authorization') !== `Bearer ${VERIFY_KEY}`) return Response.json({ error: 'unauthorized' }, { status: 401 });
      if (String(body?.['code'] ?? '') !== RIDER_CODE) return Response.json({ error: 'unauthorized' }, { status: 401 });
      return Response.json(body?.['orderId'] === undefined ? { ok: true, riderId: RIDER } : { ok: true, riderId: RIDER, courseAcceptee: true });
    }
    if (request.headers.get('Authorization') !== `Bearer ${LIVREE_KEY}`) return Response.json({ error: 'unauthorized' }, { status: 401 });
    if (path === '/produce/alerte') {
      if (!PlatformEventSchema.safeParse(body).success) return Response.json({ ok: false, reason: 'malformed' }, { status: 400 });
      envois.push({ at: Date.now(), body: body! });
      return Response.json({ ok: true, duplicate: false });
    }
    return Response.json({ ok: true });
  };
}

/** `cle` false: the logistics key is not set yet, so every alert rests unsent. */
function boot(dir: string, envois: Envoi[], cle: boolean, bindings: Record<string, string> = {}): Miniflare {
  const mf = new Miniflare({
    modules: true,
    scriptPath: SCRIPT,
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: dir,
    serviceBindings: { LOGISTICS: logistique(envois) },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: OPS,
      SERA_RIDER_VERIFY_SECRET: VERIFY_KEY,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SHOP_ARM_SECRET: SHOP_ARM_KEY,
      ...(cle ? { SERA_COURSE_LIVREE_SECRET: LIVREE_KEY } : {}),
      ...bindings,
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
const rider = (mf: Miniflare, path: string, body: Json) => call(mf, 'POST', `/rider${path}`, RIDER_CODE, body);

const attendre = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(what: string, ok: () => boolean, ms = 10_000): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (ok()) return;
    await attendre(100);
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

/** The stored row under `key`, decoded — read while no runtime is up. */
function readRow(dir: string, key: string): Json | undefined {
  for (const file of filesUnder(dir).filter((f) => f.endsWith('.sqlite') && !f.includes('metadata'))) {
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

/** Rewrite stored command bytes, same length — the damage `custody-storage.e2e` inflicts. */
function forgeInStoredCommands(dir: string, from: string, to: string): number {
  if (from.length !== to.length) throw new Error('a forgery must not change length');
  let forged = 0;
  for (const file of filesUnder(dir).filter((f) => f.endsWith('.sqlite') && !f.includes('metadata'))) {
    const db = new DatabaseSync(file);
    try {
      const rows = db.prepare('select key, value from _cf_KV').all() as unknown as { key: Uint8Array; value: Uint8Array }[];
      for (const row of rows) {
        const text = Buffer.from(row.value).toString('latin1');
        if (!Buffer.from(row.key).toString('latin1').startsWith('custody:cmd:') || !text.includes(from)) continue;
        db.prepare('update _cf_KV set value = ? where key = ?').run(Buffer.from(text.split(from).join(to), 'latin1'), row.key);
        forged += 1;
      }
    } finally {
      db.close();
    }
  }
  return forged;
}

/** Opened, both codes armed, checked and sealed founder-attested (the test harness's road to the object). */
async function sealed(mf: Miniflare, O: string, riderId = 'rider-AAAA-0001'): Promise<void> {
  expect((await objetCustody(mf, 'POST', '/order/open', { orderId: O, taskId: `task-${O}`, packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: SUPPLIER })).status).toBe(200);
  expect((await objetCustody(mf, 'POST', '/secrets/arm', { orderId: O, command_id: `arm-p-${O}`, kind: 'pickup_verification_code', secret: `PICK-${O}` })).status).toBe(200);
  expect((await objetCustody(mf, 'POST', '/secrets/arm', { orderId: O, command_id: `arm-d-${O}`, kind: 'buyer_drop_code', secret: `DROP-${O}` })).status).toBe(200);
  const v = await objetCustody(mf, 'POST', '/verification', {
    orderId: O, command_id: `v-${O}`, riderId, presentedPickupCode: `PICK-${O}`, checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${O}`,
  });
  expect(v.status, v.text).toBe(200);
  const b = await objetCustody(mf, 'POST', '/custody/begin', { orderId: O, command_id: `b-${O}`, riderId, custodySealId: `SEAL-${O}`, sealPhotoRefs: [] });
  expect(b.status, b.text).toBe(200);
}

/** Evidence recorded with no decision: a decision id already on record leaves it undecided (detecteurs' road). */
async function evidenceUndecided(mf: Miniflare, O: string): Promise<void> {
  expect((await objetCustody(mf, 'POST', '/delivery/decide', { orderId: O, command_id: `auto-decide-e-${O}` })).json).toMatchObject({ ok: false, reason: 'validation_before_evidence' });
  expect((await objetCustody(mf, 'POST', '/delivery/evidence', {
    orderId: O, command_id: `e-${O}`,
    bundle: { taskId: `task-${O}`, packageId: `pkg-${O}`, custodySealId: `SEAL-${O}`, artifacts: [], capturedAt: new Date().toISOString() },
  })).json).toMatchObject({ ok: true, status: 'evidence_recorded' });
}

/** At her door through the real doors: opened, sealed, arrived, proof held, the goods accepted, her door payment confirmed. */
async function payeeALaPorte(mf: Miniflare, O: string): Promise<void> {
  expect((await call(mf, 'POST', '/produce/order/open', PRODUCE_KEY, {
    orderId: O, taskId: `task-${O}`, packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: SUPPLIER, paymentMode: DOOR,
  })).status).toBe(200);
  expect((await call(mf, 'POST', '/produce/secrets/arm', PRODUCE_KEY, { orderId: O, command_id: `arm-p-${O}`, kind: 'pickup_verification_code', secret: `PICKUP-${O}` })).status).toBe(200);
  expect((await call(mf, 'POST', '/produce-shop/secrets/arm', SHOP_ARM_KEY, { orderId: O, command_id: `arm-d-${O}`, kind: 'buyer_drop_code', secret: `DROP-${O}` })).status).toBe(200);
  expect((await rider(mf, '/verification', { orderId: O, command_id: `v-${O}`, presentedPickupCode: `PICKUP-${O}`, checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${O}` })).status).toBe(200);
  expect((await rider(mf, '/custody/begin', { orderId: O, command_id: `b-${O}`, custodySealId: `SEAL-${O}`, sealPhotoRefs: [] })).status).toBe(200);
  expect((await rider(mf, '/transit/depart', { orderId: O, command_id: `dep-${O}` })).status).toBe(200);
  expect((await rider(mf, '/transit/arrive', { orderId: O, command_id: `arr-${O}` })).status).toBe(200);
  expect((await rider(mf, '/delivery/evidence', { orderId: O, command_id: `e-${O}`, bundle: { taskId: `task-${O}`, packageId: `pkg-${O}`, custodySealId: `SEAL-${O}`, artifacts: [], capturedAt: T } })).status).toBe(200);
  expect((await rider(mf, '/door/inspection', {
    orderId: O, command_id: `i-${O}`, inspectionCategory: 'uncategorised_conservative', packageOpened: false, manufacturerSealOpened: false,
    custodySealIntact: true, buyerAccepts: true, startedAt: T, completedAt: T, evidenceBundleId: `eb-door-${O}`,
  })).json).toEqual({ ok: true, kind: 'accepted' });
  expect((await call(mf, 'POST', '/produce-shop/door-signal', SHOP_ARM_KEY, {
    orderId: O,
    command_id: `sig-${O}`,
    event: {
      name: 'payment.door_leg_confirmed.v1',
      envelope: { command_id: `evt-${O}`, correlation_id: `corr-${O}`, aggregateVersion: 1, actor: 'shop:commerce-core', serverTime: T, version: '1' },
      payload: { provider: 'sandbox-provider', payment_attempt_id: `payatt-${O}`, collectRef: `collect-${O}`, amount: 11_500, fee: 0, status: 'captured', order_id: O, redelivery: 0 },
    },
  })).json).toEqual({ ok: true, duplicate: false });
}

const scenarioDe = (e: Envoi): unknown => PlatformEventSchema.parse(e.body).payload['scenario'];

describe('an alert that rested unsent leaves once the logistics key is set', () => {
  it('the proof left undecided: rested without the key, sent on the first touch after the key is set', async () => {
    const dir = freshDir('preuve');
    const O = 'ord-alertes-reveil-preuve';
    const envois: Envoi[] = [];
    let mf = boot(dir, envois, false, { EVIDENCE_AGING_MS: '1000' });
    await sealed(mf, O);
    await evidenceUndecided(mf, O);
    await attendre(3_000);
    await stop(mf);
    expect(readRow(dir, ALERTE_PREUVE_KEY), 'the alert rests unsent').toMatchObject({ status: 'unsendable_no_config' });
    expect(envois).toEqual([]);

    mf = boot(dir, envois, true, { EVIDENCE_AGING_MS: '1000' });
    expect((await call(mf, 'GET', `/ops/ledger?orderId=${O}`, OPS)).status).toBe(200);
    await waitFor('the proof alert reaching logistics', () => envois.length === 1);
    expect(scenarioDe(envois[0]!)).toBe('evidence_not_validated_aging');
    await attendre(500);
    await stop(mf);
    expect(readRow(dir, ALERTE_PREUVE_KEY)).toMatchObject({ status: 'delivered' });
    expect(envois).toHaveLength(1);
  }, 60_000);

  it('her door payment beside her refusal: rested without the key, sent on the first touch after the key is set', async () => {
    const dir = freshDir('payee');
    const O = 'ord-alertes-reveil-payee';
    const envois: Envoi[] = [];
    let mf = boot(dir, envois, false);
    await payeeALaPorte(mf, O);
    expect((await rider(mf, '/door/refusal', { orderId: O, command_id: `r-${O}`, reasonCode: 'change_of_mind' })).json).toMatchObject({ ok: true, kind: 'window_opened' });
    await attendre(2_000);
    await stop(mf);
    expect(readRow(dir, ALERTE_PAYEE_REFUS_KEY), 'the alert rests unsent').toMatchObject({ status: 'unsendable_no_config' });
    expect(envois).toEqual([]);

    mf = boot(dir, envois, true);
    expect((await call(mf, 'GET', `/ops/ledger?orderId=${O}`, OPS)).status).toBe(200);
    await waitFor('the door-payment alert reaching logistics', () => envois.length === 1);
    expect(scenarioDe(envois[0]!)).toBe('door_paid_then_refused');
    await attendre(500);
    await stop(mf);
    expect(readRow(dir, ALERTE_PAYEE_REFUS_KEY)).toMatchObject({ status: 'delivered' });
    expect(envois).toHaveLength(1);
  }, 60_000);

  it('a file that cannot vouch for its history: its alert rested without the key, and the next touch — refused as before — sends it once the key is set', async () => {
    const dir = freshDir('garde');
    const O = 'ord-alertes-reveil-garde';
    const envois: Envoi[] = [];
    let mf = boot(dir, envois, false);
    await sealed(mf, O);
    await stop(mf);
    expect(forgeInStoredCommands(dir, 'rider-AAAA-0001', 'rider-BBBB-0001')).toBeGreaterThan(0);

    mf = boot(dir, envois, false);
    expect(await call(mf, 'GET', `/ops/ledger?orderId=${O}`, OPS)).toEqual({ status: 409, json: { ok: false, reason: 'command_log_tampered' } });
    await attendre(2_000);
    await stop(mf);
    expect(readRow(dir, ALERTE_GARDE_KEY), 'the alert rests unsent').toMatchObject({ status: 'unsendable_no_config' });
    expect(envois).toEqual([]);

    mf = boot(dir, envois, true);
    expect(await call(mf, 'GET', `/ops/ledger?orderId=${O}`, OPS), 'the answer is the one it gives today').toEqual({ status: 409, json: { ok: false, reason: 'command_log_tampered' } });
    await waitFor('the file\'s alert reaching logistics', () => envois.length === 1);
    expect(PlatformEventSchema.parse(envois[0]!.body).payload).toMatchObject({ scenario: 'impossible_custody', order_id: O, detail: 'command_log_tampered' });
    await attendre(500);
    await stop(mf);
    expect(readRow(dir, ALERTE_GARDE_KEY)).toMatchObject({ status: 'delivered' });
    expect(envois).toHaveLength(1);
  }, 60_000);
});
