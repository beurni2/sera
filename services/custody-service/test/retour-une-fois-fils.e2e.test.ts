import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deserialize } from 'node:v8';
import { Miniflare } from 'miniflare';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { objetCustody } from './objet-custody';

/**
 * ═══ AN ACT ANSWERED FROM THE RECORD REVIVES ITS MESSAGE TO LOGISTICS ═══
 *
 * The return opened with the same seal, the window's end and the handover
 * with the same two keys, each sent again under a fresh id, are answered
 * from what custody recorded and write nothing. Like the buyer's code
 * re-typed (« deja_livree »), that answer is a recovery moment for the
 * message the act armed: a row that rested `unsendable_no_config` while the
 * logistics key was missing goes back to pending, and leaves on the wake.
 * A window's end sent again once the parcel was declared lost, or delivered
 * on the next passage, gets its true refusal and revives nothing.
 *
 * Driven on the REAL bundled custody Worker (miniflare, real object storage),
 * first without the key, then restarted over the SAME storage with it, with
 * logistics stood in as its `/produce/` doors answer: 200 to every settled
 * message (logistics-do.ts answers each by name with a 200), and the rider's
 * code. What was sent is asked of the stand-in, and the row's state of the
 * store, read while no runtime is up.
 */

const SCRIPT = 'dist-worker/worker.mjs';
const OPS = 'test-ops-retour-fils-0001';
const LIVREE_KEY = 'test-livree-retour-fils-0001';
const PRODUCE_KEY = 'test-produce-retour-fils-0001';
const SHOP_ARM_KEY = 'test-shop-arm-retour-fils-01';
const VERIFY_KEY = 'test-rider-verify-retour-fils';
const RIDER = 'rider-retour-fils-0001';
const RIDER_CODE = 'SR-RETOUR-FILS-PERSONAL-0001';
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };
const T = '2026-12-01T09:00:00.000Z';
const DOOR = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR';

const RETOUR_OUVERT_KEY = 'custody:retour-ouvert-outbox:v1';
const COURSE_RETOURNEE_KEY = 'custody:course-retournee-outbox:v1';
const REPROGRAMMATION_KEY = 'custody:reprogrammation-outbox:v1';

type Json = Record<string, unknown>;
type Envoi = { path: string; body: Json };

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
  const dir = mkdtempSync(join(tmpdir(), `custody-retour-fils-${tag}-`));
  dirs.push(dir);
  return dir;
}

/** Logistics stood in: the rider's code, and every `/produce/` message, recorded and answered 200. */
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
    envois.push({ path, body: body ?? {} });
    return Response.json({ ok: true });
  };
}

/** `cle` false: the logistics key is not set yet, so every message to logistics rests unsent. */
function boot(dir: string, envois: Envoi[], cle: boolean): Miniflare {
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

/** Opened through the producer doors, checked, sealed, on the road and arrived, proof held; refused at her door on `raison`, and the window ended. */
async function fenetreFinie(mf: Miniflare, O: string, raison: string, paymentMode: string = DOOR): Promise<void> {
  expect((await call(mf, 'POST', '/produce/order/open', PRODUCE_KEY, {
    orderId: O, taskId: `task-${O}`, packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: 'supplier-retour-fils-1', paymentMode,
  })).status).toBe(200);
  expect((await call(mf, 'POST', '/produce/secrets/arm', PRODUCE_KEY, { orderId: O, command_id: `arm-p-${O}`, kind: 'pickup_verification_code', secret: `PICKUP-${O}` })).status).toBe(200);
  expect((await call(mf, 'POST', '/produce-shop/secrets/arm', SHOP_ARM_KEY, { orderId: O, command_id: `arm-d-${O}`, kind: 'buyer_drop_code', secret: `DROP-${O}` })).status).toBe(200);
  expect((await rider(mf, '/verification', { orderId: O, command_id: `v-${O}`, presentedPickupCode: `PICKUP-${O}`, checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${O}` })).status).toBe(200);
  expect((await rider(mf, '/custody/begin', { orderId: O, command_id: `b-${O}`, custodySealId: `SEAL-${O}`, sealPhotoRefs: [] })).status).toBe(200);
  expect((await rider(mf, '/transit/depart', { orderId: O, command_id: `dep-${O}` })).status).toBe(200);
  expect((await rider(mf, '/transit/arrive', { orderId: O, command_id: `arr-${O}` })).status).toBe(200);
  expect((await rider(mf, '/delivery/evidence', { orderId: O, command_id: `e-${O}`, bundle: { taskId: `task-${O}`, packageId: `pkg-${O}`, custodySealId: `SEAL-${O}`, artifacts: [], capturedAt: T } })).status).toBe(200);
  // A money reason comes after her accord at the door; her absence needs none.
  if (raison === 'insufficient_balance' || raison === 'provider_failure') {
    expect((await rider(mf, '/door/inspection', {
      orderId: O, command_id: `i-${O}`, inspectionCategory: 'uncategorised_conservative', packageOpened: false, manufacturerSealOpened: false,
      custodySealIntact: true, buyerAccepts: true, startedAt: T, completedAt: T, evidenceBundleId: `eb-door-${O}`,
    })).status).toBe(200);
  }
  expect((await rider(mf, '/door/refusal', { orderId: O, command_id: 'r-1', reasonCode: raison })).status).toBe(200);
  const fin = await objetCustody(mf, 'POST', '/door/expire', { orderId: O, command_id: 'x-1', at: new Date(Date.now() + 16 * 60_000).toISOString() });
  expect(fin.status, fin.text).toBe(200);
}

const retourOuvert = (mf: Miniflare, O: string, cmd: string) => rider(mf, '/return/open', { orderId: O, command_id: cmd, returnSealId: `RETSEAL-${O}` });
const remise = (mf: Miniflare, O: string, cmd: string) => rider(mf, '/return/handover', { orderId: O, command_id: cmd, sellerKey: `SELLERKEY-${O}`, riderKey: `RIDERKEY-${O}` });

/** Logistics arms the two return keys through the produce door, as it does live. */
async function clesDuRetour(mf: Miniflare, O: string): Promise<void> {
  expect((await call(mf, 'POST', '/produce/secrets/arm', PRODUCE_KEY, { orderId: O, command_id: `arm-rr-${O}`, kind: 'rider_return_confirmation', secret: `RIDERKEY-${O}` })).status).toBe(200);
  expect((await call(mf, 'POST', '/produce/secrets/arm', PRODUCE_KEY, { orderId: O, command_id: `arm-rs-${O}`, kind: 'seller_return_acceptance', secret: `SELLERKEY-${O}` })).status).toBe(200);
}

/** The wake has run without the key, then the runtime is down: the row is read from the store. */
async function reposeSansCle(mf: Miniflare, dir: string, key: string): Promise<void> {
  await attendre(2_000);
  await stop(mf);
  expect(readRow(dir, key), `${key} rests unsent`).toMatchObject({ status: 'unsendable_no_config' });
}

describe('an act answered from the record revives the message it armed', () => {
  it('the return opened, its message rested without the key: the same seal sent again under a new id, once the key is set, sends it', async () => {
    const dir = freshDir('ouvert');
    const O = 'ord-retour-fils-ouvert';
    const envois: Envoi[] = [];
    let mf = boot(dir, envois, false);
    await fenetreFinie(mf, O, 'insufficient_balance');
    expect(await retourOuvert(mf, O, 'ro-1')).toEqual({ status: 200, json: { ok: true, kind: 'return_opened' } });
    await reposeSansCle(mf, dir, RETOUR_OUVERT_KEY);
    expect(envois).toEqual([]);

    mf = boot(dir, envois, true);
    expect(await retourOuvert(mf, O, 'ro-2')).toEqual({ status: 200, json: { ok: true, kind: 'return_opened', duplicate: true } });
    await waitFor('the return-opened message reaching logistics', () => envois.some((e) => e.path === '/produce/retour-ouvert'));
    expect(envois.find((e) => e.path === '/produce/retour-ouvert')!.body).toMatchObject({ orderId: O, command_id: `retour-ouvert-${O}` });
    await attendre(500);
    await stop(mf);
    expect(readRow(dir, RETOUR_OUVERT_KEY)).toMatchObject({ status: 'delivered' });
  }, 60_000);

  it('the window\'s end on an absence, its message rested without the key: the end sent again under a new id, once the key is set, sends it', async () => {
    const dir = freshDir('reprog');
    const O = 'ord-retour-fils-reprog';
    const envois: Envoi[] = [];
    let mf = boot(dir, envois, false);
    await fenetreFinie(mf, O, 'honest_absence');
    await reposeSansCle(mf, dir, REPROGRAMMATION_KEY);
    expect(envois).toEqual([]);

    mf = boot(dir, envois, true);
    const fin = await rider(mf, '/door/expire', { orderId: O, command_id: 'x-2' });
    expect(fin).toMatchObject({ status: 200, json: { ok: true, kind: 'window_expired', outcome: { family: 'reschedule' }, duplicate: true } });
    await waitFor('the reschedule message reaching logistics', () => envois.some((e) => e.path === '/produce/reprogrammation'));
    expect(envois.find((e) => e.path === '/produce/reprogrammation')!.body).toMatchObject({ orderId: O, command_id: `reprogrammation-${O}` });
    await attendre(500);
    await stop(mf);
    expect(readRow(dir, REPROGRAMMATION_KEY)).toMatchObject({ status: 'delivered' });
  }, 60_000);

  it('the window ended in a reschedule and the founder then declared the parcel lost: the end sent again gets its true refusal, and its message is not revived', async () => {
    const dir = freshDir('perdu');
    const O = 'ord-retour-fils-perdu';
    const envois: Envoi[] = [];
    let mf = boot(dir, envois, false);
    await fenetreFinie(mf, O, 'honest_absence');
    expect(await call(mf, 'POST', '/produce/colis/perdu', PRODUCE_KEY, { orderId: O, command_id: 'perdu-1', amount: 9_000 })).toEqual({ status: 200, json: { ok: true, status: 'declare' } });
    await reposeSansCle(mf, dir, REPROGRAMMATION_KEY);

    mf = boot(dir, envois, true);
    expect(await rider(mf, '/door/expire', { orderId: O, command_id: 'x-2' })).toEqual({ status: 409, json: { ok: false, reason: 'colis_declare_perdu' } });
    await attendre(2_000);
    await stop(mf);
    expect(envois.filter((e) => e.path === '/produce/reprogrammation'), 'the reschedule message is not sent').toEqual([]);
    expect(readRow(dir, REPROGRAMMATION_KEY), 'nor revived').toMatchObject({ status: 'unsendable_no_config' });
  }, 60_000);

  it('the window ended in a reschedule and the next passage delivered: the end sent again gets its true refusal, and its message is not revived', async () => {
    const dir = freshDir('livre');
    const O = 'ord-retour-fils-livre';
    const envois: Envoi[] = [];
    let mf = boot(dir, envois, false);
    await fenetreFinie(mf, O, 'honest_absence', 'FULL_PREPAY');
    expect(await rider(mf, '/delivery/drop', { orderId: O, command_id: 'drop-1', dropCode: `DROP-${O}` })).toEqual({ status: 200, json: { ok: true, status: 'custody_with_customer' } });
    await reposeSansCle(mf, dir, REPROGRAMMATION_KEY);

    mf = boot(dir, envois, true);
    expect(await rider(mf, '/door/expire', { orderId: O, command_id: 'x-2' })).toEqual({ status: 409, json: { ok: false, reason: 'order_already_delivered' } });
    await attendre(2_000);
    await stop(mf);
    expect(envois.filter((e) => e.path === '/produce/reprogrammation'), 'the reschedule message is not sent').toEqual([]);
    expect(readRow(dir, REPROGRAMMATION_KEY), 'nor revived').toMatchObject({ status: 'unsendable_no_config' });
  }, 60_000);

  it('the handover, its message rested without the key: the same two keys sent again under a new id, once the key is set, send it', async () => {
    const dir = freshDir('remise');
    const O = 'ord-retour-fils-remise';
    const envois: Envoi[] = [];
    let mf = boot(dir, envois, false);
    await fenetreFinie(mf, O, 'insufficient_balance');
    expect((await retourOuvert(mf, O, 'ro-1')).status).toBe(200);
    await clesDuRetour(mf, O);
    expect(await remise(mf, O, 'h-1')).toEqual({ status: 200, json: { ok: true, kind: 'returned_to_supplier' } });
    await reposeSansCle(mf, dir, COURSE_RETOURNEE_KEY);
    expect(envois).toEqual([]);

    mf = boot(dir, envois, true);
    expect(await remise(mf, O, 'h-2')).toEqual({ status: 200, json: { ok: true, kind: 'returned_to_supplier', duplicate: true } });
    await waitFor('the course-returned message reaching logistics', () => envois.some((e) => e.path === '/produce/course-retournee'));
    expect(envois.find((e) => e.path === '/produce/course-retournee')!.body).toMatchObject({ orderId: O, command_id: `course-retournee-${O}` });
    await attendre(500);
    await stop(mf);
    expect(readRow(dir, COURSE_RETOURNEE_KEY)).toMatchObject({ status: 'delivered' });
  }, 60_000);
});
