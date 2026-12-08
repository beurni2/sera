import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deserialize, serialize } from 'node:v8';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { objetCustody } from './objet-custody';

/**
 * ═══ A ROLLBACK'S « REPLAY DIVERGED » DOES NOT SPEND THE FILE'S ONE ALARM ═══
 *
 * Custody raises ONE « impossible custody » alert per file. A rollback to an
 * older custody release can make a file answer « replay diverged » (the older
 * code rebuilds a different ledger from the same commands): that raises the
 * file's alert, the founder reads it and closes it, and moving forward again
 * cures the file. Then, later, a real damage to the same file must still
 * reach the founder's list as a new, open alert — not be swallowed because
 * the file's one alert was already spent on the rollback.
 *
 * The older release is played by the only faithful stand-in a test has: the
 * file's head is made to disagree with its rebuilt ledger (exactly what a
 * diverging replay looks like to the check), then put back byte for byte (the
 * roll forward). The real damage is a same-length rewrite of the file's chain
 * row. Both real Workers, wired to each other; the outcome asked of the
 * founder's list at `GET /ops/alertes`.
 */

const OPS = 'test-ops-garde-retour';
const INTAKE = 'test-intake-garde-retour';
const VERIFY = 'test-verify-garde-retour';
const CUSTODY_OPS = 'test-custody-ops-garde-retour';
const PRODUCE_KEY = 'test-produce-key-garde-retour';
const SHOP_ARM_KEY = 'test-shop-arm-key-garde-retour';
const LIVREE = 'test-course-livree-key-garde-retour';
const SUPPLIER = 'supplier-garde-retour';
const CUSTODY_SCRIPT = join(import.meta.dirname, '..', '..', 'custody-service', 'dist-worker', 'worker.mjs');
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };
const HEAD = 'custody:ledger-head:v1';
const CHAIN = 'custody:chain:v1';

type Json = Record<string, unknown>;

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose()));
  live = [];
});
interface Hold { custody?: Miniflare; logistics?: Miniflare }

function spawnLogistics(hold: Hold): Miniflare {
  const mf = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'garde-retour-logistics-')),
    serviceBindings: { CUSTODY: (request: Request) => hold.custody!.dispatchFetch(request.url, request as never) as never },
    bindings: { SERA_OPS_SECRET: OPS, SERA_INTAKE_SECRET: INTAKE, SERA_RIDER_VERIFY_SECRET: VERIFY, SERA_PRODUCE_SECRET: PRODUCE_KEY, SERA_COURSE_LIVREE_SECRET: LIVREE },
  });
  live.push(mf);
  hold.logistics = mf;
  return mf;
}
function spawnCustody(hold: Hold, dir: string): Miniflare {
  const mf = new Miniflare({
    modules: [{ type: 'ESModule', path: 'custody-worker.mjs', contents: readFileSync(CUSTODY_SCRIPT, 'utf8') }],
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: dir,
    serviceBindings: { LOGISTICS: (request: Request) => hold.logistics!.dispatchFetch(request.url, request as never) as never },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: CUSTODY_OPS, SERA_PRODUCE_SECRET: PRODUCE_KEY, SHOP_ARM_SECRET: SHOP_ARM_KEY,
      SERA_RIDER_VERIFY_SECRET: VERIFY, SERA_COURSE_LIVREE_SECRET: LIVREE,
    },
  });
  live.push(mf);
  hold.custody = mf;
  return mf;
}
async function arreter(mf: Miniflare): Promise<void> {
  live = live.filter((m) => m !== mf);
  await mf.dispose();
}
async function call(mf: Miniflare, host: string, key: string, method: string, path: string, body?: unknown): Promise<{ status: number; text: string; json: Json }> {
  const res = await mf.dispatchFetch(`http://${host}${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let json: Json = {};
  try { json = JSON.parse(text) as Json; } catch { json = {}; }
  return { status: res.status, text, json };
}
const ops = (mf: Miniflare, path: string, body?: unknown) => call(mf, 'logistics', OPS, body === undefined ? 'GET' : 'POST', path, body);
const registre = (mf: Miniflare, O: string) => call(mf, 'custody', CUSTODY_OPS, 'GET', `/ops/ledger?orderId=${O}`);

async function ouvertes(mf: Miniflare): Promise<Json[]> {
  const res = await ops(mf, '/ops/alertes');
  expect(res.status, res.text.slice(0, 200)).toBe(200);
  return res.json['alertes'] as Json[];
}
/** The founder's list until it holds the alert with this detail, or the time runs out. */
async function attendreDetail(mf: Miniflare, id: string, detail: string, ms = 15_000): Promise<Json | string> {
  const until = Date.now() + ms;
  let vu: Json[] = [];
  while (Date.now() < until) {
    vu = await ouvertes(mf);
    const hit = vu.find((a) => a['id'] === id && a['detail'] === detail);
    if (hit !== undefined) return hit;
    await new Promise((r) => setTimeout(r, 200));
  }
  return `the founder's list never showed ${id} « ${detail} » — seen: ${JSON.stringify(vu)}`;
}

function fichiers(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.sqlite') && !p.includes('metadata')) out.push(p);
    }
  };
  walk(dir);
  return out;
}
/** One stored row's raw bytes, from a STOPPED custody object. */
function lireBrut(dir: string, key: string): Buffer {
  for (const p of fichiers(dir)) {
    const db = new DatabaseSync(p, { readOnly: true });
    try {
      const row = db.prepare('SELECT value FROM _cf_KV WHERE key = ?').get(key) as { value: Uint8Array } | undefined;
      if (row !== undefined) return Buffer.from(row.value);
    } finally {
      db.close();
    }
  }
  throw new Error(`${key} not stored`);
}
function ecrireBrut(dir: string, key: string, value: Buffer): void {
  let n = 0;
  for (const p of fichiers(dir)) {
    const db = new DatabaseSync(p);
    try {
      n += Number(db.prepare('UPDATE _cf_KV SET value = ? WHERE key = ?').run(value, key).changes);
    } finally {
      db.close();
    }
  }
  expect(n, key).toBe(1);
}

describe('a rollback\'s « replay diverged » alert, closed, does not silence a later real damage', () => {
  it('replay diverged → alert, closed by the founder → moved forward, the file reads again → its chain damaged → a new open alert on his list', async () => {
    const hold: Hold = {};
    const logistics = spawnLogistics(hold);
    const dir = mkdtempSync(join(tmpdir(), 'garde-retour-custody-'));
    let custody = spawnCustody(hold, dir);
    const O = 'ord-garde-retour';
    expect((await objetCustody(custody, 'POST', '/order/open', { orderId: O, taskId: `task-${O}`, packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: SUPPLIER })).status).toBe(200);
    expect((await objetCustody(custody, 'POST', '/secrets/arm', { orderId: O, command_id: `arm-p-${O}`, kind: 'pickup_verification_code', secret: `PICK-${O}` })).status).toBe(200);
    const v = await objetCustody(custody, 'POST', '/verification', {
      orderId: O, command_id: `v-${O}`, riderId: 'rider-garde-0001', presentedPickupCode: `PICK-${O}`, checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${O}`,
    });
    expect(v.status, v.text).toBe(200);
    await arreter(custody);

    // The older release: the same commands rebuild a ledger the head does not name.
    const tete = lireBrut(dir, HEAD);
    const vraie = deserialize(tete) as Json;
    ecrireBrut(dir, HEAD, serialize({ ...vraie, ledgerHash: `${'0'.repeat(63)}1` }));
    custody = spawnCustody(hold, dir);
    expect((await registre(custody, O)).text).toBe('{"ok":false,"reason":"replay_diverged"}');
    const id = `impossible_custody:${O}`;
    const premiere = await attendreDetail(logistics, id, 'replay_diverged');
    expect(premiere, 'the rollback raised the file\'s alert').toMatchObject({ id, detail: 'replay_diverged' });
    expect((await ops(logistics, '/ops/alertes/ack', { id, by: 'founder' })).status).toBe(200);
    expect(await ouvertes(logistics), 'closed by the founder').toEqual([]);
    await arreter(custody);

    // Moved forward: the head is the one the file wrote, and the file reads again.
    ecrireBrut(dir, HEAD, tete);
    custody = spawnCustody(hold, dir);
    expect((await registre(custody, O)).status, 'the roll forward cured the file').toBe(200);
    await arreter(custody);

    // Later, a real damage: the chain row rewritten, same length.
    const chaine = lireBrut(dir, CHAIN).toString('latin1');
    expect(chaine.includes(SUPPLIER)).toBe(true);
    ecrireBrut(dir, CHAIN, Buffer.from(chaine.split(SUPPLIER).join(SUPPLIER.replace('garde', 'gardE')), 'latin1'));
    custody = spawnCustody(hold, dir);
    expect((await registre(custody, O)).text).toBe('{"ok":false,"reason":"chain_tampered"}');
    const seconde = await attendreDetail(logistics, id, 'chain_tampered');
    expect(seconde, 'the real damage reaches his list, open').toMatchObject({ id, detail: 'chain_tampered' });
  }, 90_000);
});
