import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { serialize } from 'node:v8';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { stockes } from './banc-deux';

/**
 * ═══ A RIDER NUMBER THAT BELONGED TO A REMOVED RIDER IS NOT GIVEN AGAIN ═══
 *
 * A rider removed from the roster leaves his number behind in Séra's records
 * (his alerts, his days on the fleet book, his closed courses). A new person
 * registered under the same number would inherit them. So once the book holds
 * the mark that this number was removed (`rider-retire:v1:<riderId>`), the
 * register door refuses that number by name, `409 rider_id_retired`, and
 * writes nothing.
 *
 * Founder choice 11 (the reader first): THIS release only READS the mark; the
 * release after it writes it at « Retirer ». So the mark here is written the
 * way that later release will write it, into a stopped object's own file, and
 * the real logistics Worker is started again over it. Until the mark exists,
 * nothing changes: a removed number registers again as it does today.
 */

const OPS = 'test-ops-numero-retire';
const INTAKE = 'test-intake-numero-retire';
const VERIFY = 'test-verify-numero-retire';
type Json = Record<string, unknown>;

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose()));
  live = [];
});

function demarrer(dir: string): Miniflare {
  const mf = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: dir,
    bindings: { SERA_OPS_SECRET: OPS, SERA_INTAKE_SECRET: INTAKE, SERA_RIDER_VERIFY_SECRET: VERIFY },
  });
  live.push(mf);
  return mf;
}
async function arreter(mf: Miniflare): Promise<void> {
  live = live.filter((m) => m !== mf);
  await mf.dispose();
}
async function ops(mf: Miniflare, path: string, body?: unknown): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${OPS}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: (await res.json()) as Json };
}
const inscrire = (mf: Miniflare, riderId: string, nom: string) => ops(mf, '/ops/riders', { riderId, displayName: nom, phoneAlias: `alias-${nom}` });

/** Writes one new value into a STOPPED object's own file. */
function ecrireMarque(dir: string, key: string, value: unknown): void {
  let n = 0;
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.sqlite') && e.name !== 'metadata.sqlite') {
        const db = new DatabaseSync(p);
        try {
          const cles = new Set((db.prepare('SELECT key FROM _cf_KV').all() as { key: string }[]).map((r) => r.key));
          if (!cles.has('snap:registry:v1')) continue;
          db.prepare('INSERT INTO _cf_KV (key, value) VALUES (?, ?)').run(key, serialize(value));
          n += 1;
        } finally {
          db.close();
        }
      }
    }
  };
  walk(dir);
  expect(n, `${key} written into the book`).toBe(1);
}

describe('a number marked as removed is refused at the register door', () => {
  it('the mark in the book: the same number is refused by name and nothing is written; another number registers', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'numero-retire-'));
    let mf = demarrer(dir);
    expect((await inscrire(mf, 'rider-ancien', 'Awa')).status).toBe(200);
    expect((await ops(mf, '/ops/riders/remove', { riderId: 'rider-ancien', custodyNotBegun: true })).status).toBe(200);
    await arreter(mf);

    ecrireMarque(dir, 'rider-retire:v1:rider-ancien', { riderId: 'rider-ancien', at: '2026-12-08T09:00:00.000Z' });
    mf = demarrer(dir);
    const r = await inscrire(mf, 'rider-ancien', 'Moussa');
    expect(r, 'the removed number, given again').toEqual({ status: 409, json: { ok: false, reason: 'rider_id_retired' } });
    const registre = JSON.stringify(stockes(dir, 'snap:registry:v1').get('snap:registry:v1') ?? null);
    expect(registre.includes('Moussa'), 'nothing written for the new person').toBe(false);
    expect((await inscrire(mf, 'rider-nouveau', 'Moussa')).status, 'another number').toBe(200);
  }, 60_000);

  it('no mark yet (a removal before the release that writes it): the number registers again, as today', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'numero-sans-marque-'));
    const mf = demarrer(dir);
    expect((await inscrire(mf, 'rider-ancien', 'Awa')).status).toBe(200);
    expect((await ops(mf, '/ops/riders/remove', { riderId: 'rider-ancien', custodyNotBegun: true })).status).toBe(200);
    expect((await inscrire(mf, 'rider-ancien', 'Moussa')).status).toBe(200);
  }, 60_000);
});
