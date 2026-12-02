import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Miniflare } from 'miniflare';
import { afterAll, describe, expect, it } from 'vitest';
import { objetCustody } from './objet-custody';

/**
 * ═══ A FILE WRITTEN UNDER THE EARLIER DOOR RULES STILL READS THE SAME ═══
 *
 * The custody object rebuilds its ledger by replaying every logged command
 * on wake, and checks the result against the head it recorded. The door's
 * rules now follow what the file already knows; a command logged before that
 * was judged under the earlier rules and must replay to the very ledger it
 * built, or the founder's file would read « replay diverged » for an order
 * nobody touched.
 *
 * Each fixture is a custody file's stored rows exactly as the product wrote
 * them under the earlier rules (the object's own SQLite table, base64), with
 * the ledger and the answers it gave at the time. One per door act whose rule
 * changed: a second-passage inspection after an accepted first one, a
 * buyer-risk inspection inside an open window, an expiry after her door
 * payment, and her code after the window's end. Each
 * is put back under a fresh object, which then wakes on it.
 */

const SCRIPT = 'dist-worker/worker.mjs';
const OPS = 'test-ops-secret-verite-0001';
const PRODUCE_KEY = 'test-produce-secret-verite-0001';
const SHOP_ARM_KEY = 'test-shop-arm-secret-verite-0001';
const VERIFY_KEY = 'test-rider-verify-secret-verite';
const RIDER = 'rider-verite-0001';
const RIDER_CODE = 'SR-VERITE-PERSONAL-0001';
const T = '2026-12-01T09:00:00.000Z';
const DOOR = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR';

type Json = Record<string, unknown>;
type Answer = { status: number; json: Json };
type Fixture = { orderId: string; answers: Record<string, Answer>; ledger: Json; rows: [string, string][] };

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function boot(dir: string): Miniflare {
  return new Miniflare({
    modules: true,
    scriptPath: SCRIPT,
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: dir,
    serviceBindings: {
      LOGISTICS: async (request: Request) => {
        if (new URL(request.url).pathname !== '/verify/rider-code') return Response.json({ ok: true });
        if (request.headers.get('Authorization') !== `Bearer ${VERIFY_KEY}`) return Response.json({ error: 'unauthorized' }, { status: 401 });
        const body = (await request.json().catch(() => null)) as Json | null;
        if (String(body?.['code'] ?? '') !== RIDER_CODE) return Response.json({ error: 'unauthorized' }, { status: 401 });
        return Response.json(body?.['orderId'] === undefined ? { ok: true, riderId: RIDER } : { ok: true, riderId: RIDER, courseAcceptee: true });
      },
    },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: OPS,
      SERA_RIDER_VERIFY_SECRET: VERIFY_KEY,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SHOP_ARM_SECRET: SHOP_ARM_KEY,
      SERA_COURSE_LIVREE_SECRET: 'test-livree-verite',
    },
  });
}

async function call(mf: Miniflare, method: string, path: string, auth: string, body?: unknown): Promise<Answer> {
  const res = await mf.dispatchFetch(`http://custody${path}`, {
    method,
    headers: { Authorization: `Bearer ${auth}`, 'Content-Type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, json: (await res.json()) as Json };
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

/** The store that holds this order's custody file: the one whose chain row exists. */
function storeOf(dir: string): string {
  const stores = filesUnder(dir).filter((f) => f.endsWith('.sqlite') && !f.includes('metadata')).filter((f) => {
    const db = new DatabaseSync(f);
    try {
      const rows = db.prepare('select key from _cf_KV').all() as unknown as { key: Uint8Array | string }[];
      return rows.some((r) => Buffer.from(r.key).toString() === 'custody:chain:v1');
    } finally { db.close(); }
  });
  expect(stores).toHaveLength(1);
  return stores[0]!;
}

/** Every row of the file replaced by the fixture's, keys in the storage class the table already uses. */
function putBack(file: string, rows: [string, string][]): void {
  const db = new DatabaseSync(file);
  try {
    const present = db.prepare('select key from _cf_KV limit 1').get() as { key: Uint8Array | string };
    const asText = typeof present.key === 'string';
    db.prepare('delete from _cf_KV').run();
    for (const [k, v] of rows) {
      const key = Buffer.from(k, 'base64');
      db.prepare('insert into _cf_KV (key, value) values (?, ?)').run(asText ? key.toString() : new Uint8Array(key), new Uint8Array(Buffer.from(v, 'base64')));
    }
    const back = db.prepare('select count(*) as n from _cf_KV').get() as { n: number };
    expect(back.n).toBe(rows.length);
  } finally { db.close(); }
}

const fixture = (name: string): Fixture => JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', `${name}.json`), 'utf8')) as Fixture;

/** A fresh object opened under the same order, then its rows replaced by the old file's, then woken. */
async function reveille(name: string): Promise<{ mf: Miniflare; f: Fixture }> {
  const f = fixture(name);
  const dir = mkdtempSync(join(tmpdir(), `custody-verite-journal-${name}-`));
  dirs.push(dir);
  const first = boot(dir);
  expect((await call(first, 'POST', '/produce/order/open', PRODUCE_KEY, {
    orderId: f.orderId, taskId: `task-${f.orderId}`, packageId: `pkg-${f.orderId}`, correlationId: `corr-${f.orderId}`, supplierId: 'supplier-verite-1', paymentMode: DOOR,
  })).status).toBe(200);
  await first.dispose();
  putBack(storeOf(dir), f.rows);
  return { mf: boot(dir), f };
}

const inspection = (O: string, cmd: string, over: Json = {}): Json => ({
  orderId: O, command_id: cmd, inspectionCategory: 'uncategorised_conservative',
  packageOpened: false, manufacturerSealOpened: false, custodySealIntact: true, buyerAccepts: true,
  startedAt: T, completedAt: T, evidenceBundleId: `eb-door-${O}`, ...over,
});

/** The same act sent again: the answer it got then, marked as a repeat. */
const redit = (a: Answer | undefined): Answer => ({ status: a!.status, json: { ...a!.json, duplicate: true } });

async function memeDossier(mf: Miniflare, f: Fixture): Promise<void> {
  expect((await call(mf, 'GET', `/ops/ledger/verify?orderId=${f.orderId}`, OPS)).json).toEqual({ ok: true, valid: true, headMatches: true });
  expect((await call(mf, 'GET', `/ops/ledger?orderId=${f.orderId}`, OPS)).json).toEqual(f.ledger);
}

describe('a custody file logged under the earlier door rules replays to the ledger it built', () => {
  it('an old file — accepted on the first passage, rescheduled, inspected on the second — replays to the ledger it built', async () => {
    const { mf, f } = await reveille('ancien-journal-2e-passage');
    try {
      await memeDossier(mf, f);
      const encore = await call(mf, 'POST', '/rider/door/inspection', RIDER_CODE, inspection(f.orderId, 'i-2', { buyerAccepts: false, refusalColumn: 'valid' }));
      expect(encore).toEqual(redit(f.answers['jour2']));
      await memeDossier(mf, f);
    } finally { await mf.dispose(); }
  }, 60_000);

  it('an old file — an absence window, then her refusal at inspection — replays to the ledger it built', async () => {
    const { mf, f } = await reveille('ancien-journal-refus-dans-fenetre');
    try {
      await memeDossier(mf, f);
      const encore = await call(mf, 'POST', '/rider/door/inspection', RIDER_CODE, inspection(f.orderId, 'i-1', { buyerAccepts: false, refusalColumn: 'buyer_risk' }));
      expect(encore).toEqual(redit(f.answers['inspection']));
      await memeDossier(mf, f);
    } finally { await mf.dispose(); }
  }, 60_000);

  it('an old file — her door payment inside the window, then the window\'s expiry — replays to the ledger it built', async () => {
    const { mf, f } = await reveille('ancien-journal-delai-apres-paiement');
    try {
      await memeDossier(mf, f);
      const encore = await objetCustody(mf, 'POST', '/door/expire', { orderId: f.orderId, command_id: 'x-1', at: new Date(Date.now() + 16 * 60_000).toISOString() });
      expect({ status: encore.status, json: encore.json }).toEqual(redit(f.answers['expiry']));
      await memeDossier(mf, f);
    } finally { await mf.dispose(); }
  }, 60_000);

  it('an old file — her door payment, her change of mind, the window\'s end, then her code — replays to the ledger it built', async () => {
    const { mf, f } = await reveille('ancien-journal-remise-apres-retour');
    try {
      await memeDossier(mf, f);
      expect((f.ledger['currentCustodian'] as string), 'the old file ends in her hands').toBe('customer');
      const encore = await call(mf, 'POST', '/rider/delivery/drop', RIDER_CODE, { orderId: f.orderId, command_id: 'd-1', dropCode: `DROP-${f.orderId}` });
      expect(encore).toEqual(redit(f.answers['drop']));
      await memeDossier(mf, f);
    } finally { await mf.dispose(); }
  }, 60_000);
});
