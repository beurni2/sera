import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { stockes } from './banc-deux';

/**
 * ═══ A RIDER NUMBER THAT BELONGED TO A REMOVED RIDER IS NOT GIVEN AGAIN ═══
 *
 * A rider removed from the roster leaves his number behind in Séra's records
 * (his alerts, his days on the fleet book, his closed courses). A new person
 * registered under the same number would inherit them. So « Retirer » writes
 * the mark that this number was removed (`rider-retire:v1:<riderId>`) in the
 * same write as the removal, and once the book holds it the register door
 * refuses that number by name, `409 rider_id_retired`, and writes nothing.
 *
 * Founder choice 11 (the reader first): the release before this one READS
 * the mark; this one writes it. A removal made by a release that wrote no
 * mark is stood in by taking the mark out of a stopped object's own file:
 * that number registers again, as it always did.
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

/** Takes one stored value out of a STOPPED object's own file; answers how many rows went. */
function oterMarque(dir: string, key: string): number {
  let n = 0;
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.sqlite') && e.name !== 'metadata.sqlite') {
        const db = new DatabaseSync(p);
        try {
          n += Number(db.prepare('DELETE FROM _cf_KV WHERE key = ?').run(key).changes);
        } finally {
          db.close();
        }
      }
    }
  };
  walk(dir);
  return n;
}

describe('a removed number is marked at « Retirer » and refused at the register door', () => {
  it('« Retirer » writes the mark with the removal: after a restart the same number is refused by name and nothing is written; another number registers', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'numero-retire-'));
    let mf = demarrer(dir);
    expect((await inscrire(mf, 'rider-ancien', 'Awa')).status).toBe(200);
    expect((await ops(mf, '/ops/riders/remove', { riderId: 'rider-ancien', custodyNotBegun: true })).status).toBe(200);
    await arreter(mf);

    // Asked of the stopped object's own file: the mark landed with the removal.
    const marque = stockes(dir, 'rider-retire:v1:').get('rider-retire:v1:rider-ancien') as Json | undefined;
    expect(marque, 'the mark in the book').toEqual({ riderId: 'rider-ancien', at: expect.any(String) });
    expect(Number.isNaN(Date.parse(String(marque?.['at']))), 'the mark is dated').toBe(false);

    mf = demarrer(dir);
    const r = await inscrire(mf, 'rider-ancien', 'Moussa');
    expect(r, 'the removed number, given again').toEqual({ status: 409, json: { ok: false, reason: 'rider_id_retired' } });
    const registre = JSON.stringify(stockes(dir, 'snap:registry:v1').get('snap:registry:v1') ?? null);
    expect(registre.includes('Moussa'), 'nothing written for the new person').toBe(false);
    expect((await inscrire(mf, 'rider-nouveau', 'Moussa')).status, 'another number').toBe(200);
  }, 60_000);

  it('no mark (a removal made by a release that wrote none): the number registers again, as it always did', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'numero-sans-marque-'));
    let mf = demarrer(dir);
    expect((await inscrire(mf, 'rider-ancien', 'Awa')).status).toBe(200);
    expect((await ops(mf, '/ops/riders/remove', { riderId: 'rider-ancien', custodyNotBegun: true })).status).toBe(200);
    await arreter(mf);

    expect(oterMarque(dir, 'rider-retire:v1:rider-ancien'), 'the mark taken out of the file, once').toBe(1);
    mf = demarrer(dir);
    expect((await inscrire(mf, 'rider-ancien', 'Moussa')).status).toBe(200);
  }, 60_000);
});
