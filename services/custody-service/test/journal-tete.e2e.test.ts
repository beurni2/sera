import { createHash } from 'node:crypto';
import { readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deserialize } from 'node:v8';
import { afterEach, describe, expect, it } from 'vitest';
import { PREPAID, accord, aLaPorte, porte, registre, remise, sain, type Json, type Porte } from './porte-banc';

/**
 * ═══ THE STORED HEAD IS THE FOLD OF THE STORED ROWS — BEFORE AND AFTER A RESTART ═══
 *
 * The custody file's head (`custody:ledger-head:v1`) names how many acts the
 * file logged and a running hash over them: each logged row, in arrival
 * order, folded as `sha256(previous ‖ key-sorted JSON of the row)` from
 * sixty-four zeros; and the hash of the order's chain. Every file written so
 * far was written that way, and every later act must extend the same fold.
 *
 * This file folds the rows itself, off the object's own SQLite table, and
 * asks the stored head to be exactly that — on a file built by the real
 * bundled Worker (`porte-banc.ts`), then again after the Worker is started
 * anew on the same file and acts are written by the reloaded object. The
 * Worker's own verification (`/ledger/verify`) must agree.
 */

let ouverts: Porte[] = [];
afterEach(async () => {
  for (const p of ouverts) {
    await p.fermer();
    rmSync(p.dir, { recursive: true, force: true });
  }
  ouverts = [];
});

const GENESE = '0'.repeat(64);

/** Key-sorted JSON, as the object writes it for its hashes. */
function trie(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(trie);
  if (v !== null && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v as Json).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, trie(x)]));
  }
  return v;
}
const sha = (...parts: string[]): string => parts.reduce((h, p) => h.update(p, 'utf8'), createHash('sha256')).digest('hex');

function sqliteSous(dir: string): string[] {
  const found: string[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const f = join(d, name);
      if (statSync(f).isDirectory()) walk(f);
      else if (f.endsWith('.sqlite') && !f.includes('metadata')) found.push(f);
    }
  };
  walk(dir);
  return found;
}

/** The order's file as stored: its chain, its head, and its command rows in key order. */
function fichier(dir: string): { chain: Json; tete: Json; lignes: Json[] } {
  const found = sqliteSous(dir).flatMap((f) => {
    const db = new DatabaseSync(f, { readOnly: true, timeout: 2_000 });
    try {
      const rows = db.prepare('select key, value from _cf_KV order by key').all() as unknown as { key: Uint8Array | string; value: Uint8Array }[];
      const lu = new Map(rows.map((r) => [Buffer.from(r.key as never).toString(), deserialize(Buffer.from(r.value)) as Json]));
      const chain = lu.get('custody:chain:v1');
      if (chain === undefined) return [];
      const lignes = [...lu.entries()].filter(([k]) => k.startsWith('custody:cmd:')).map(([, v]) => v);
      return [{ chain, tete: lu.get('custody:ledger-head:v1')!, lignes }];
    } finally {
      db.close();
    }
  });
  expect(found).toHaveLength(1);
  return found[0]!;
}

/** The head's three log fields, asked of the stored rows and of the stored head. */
function tetePlie(dir: string): { attendu: Json; stocke: Json } {
  const f = fichier(dir);
  const logHash = f.lignes.reduce<string>((h, row) => sha(h, JSON.stringify(trie(row))), GENESE);
  return {
    attendu: { chainHash: sha(JSON.stringify(trie(f.chain))), logLength: f.lignes.length, logHash },
    stocke: { chainHash: f.tete['chainHash'], logLength: f.tete['logLength'], logHash: f.tete['logHash'] },
  };
}

describe('the head the object stores is the fold of the rows it stores', () => {
  it('a file built to her door, then started anew: the reloaded object\'s acts extend the same fold, and the Worker verifies it', async () => {
    const p = porte('tete-pliee');
    ouverts.push(p);
    const O = 'ord-tete-pliee';
    await aLaPorte(p.mf, O, PREPAID);
    const avant = tetePlie(p.dir);
    expect(avant.attendu['logLength'], 'the acts to her door are logged').toBeGreaterThan(5);
    expect(avant.stocke, 'as written by the object that built it').toEqual(avant.attendu);

    await p.redemarrer();
    await sain(p.mf, O);
    expect((await accord(p.mf, O)).json).toEqual({ ok: true, kind: 'accepted' });
    expect((await remise(p.mf, O, `d-${O}`)).json).toMatchObject({ ok: true, status: 'custody_with_customer' });
    expect((await registre(p.mf, O)).custodian).toBe('customer');

    const apres = tetePlie(p.dir);
    expect(apres.attendu['logLength'], 'her accord and her code were logged after the restart').toBe((avant.attendu['logLength'] as number) + 2);
    expect(apres.stocke, 'extended by the reloaded object').toEqual(apres.attendu);
    await sain(p.mf, O);
    await p.redemarrer();
    await sain(p.mf, O);
  }, 90_000);
});
