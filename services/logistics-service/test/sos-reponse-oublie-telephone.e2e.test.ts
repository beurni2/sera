import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { serialize } from 'node:v8';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { stockes } from './banc-deux';

/**
 * ═══ AN SOS WITH NO NAME FORGETS THE PHONE ONCE SÉRA ANSWERED ═══
 *
 * Founder ruling (2026-11-30): an alert from a phone with no code is kept
 * under the phone's own id, so one phone holds at most one OPEN alert. That
 * id is needed only while the alert is open: once a person at Séra answered
 * it, the stored row keeps who answered and when, and the phone's id leaves
 * the row. Rows answered before this release, still holding it, lose it at
 * the next answer the founder gives.
 *
 * The real logistics Worker; the outcome read off its own SQLite file — the
 * row itself, never the door's answer (the door never showed the id).
 */

const OPS = 'test-ops-sos-oubli';
const INTAKE = 'test-intake-sos-oubli';
const VERIFY = 'test-verify-sos-oubli';
const P1 = '0b6f2a52-5d0e-4c1e-9c41-6a1d7a3f0001';
const P2 = '0b6f2a52-5d0e-4c1e-9c41-6a1d7a3f0002';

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

async function sansNom(mf: Miniflare, commandId: string, phoneId: string): Promise<void> {
  const res = await mf.dispatchFetch('http://logistics/sos/inconnu', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ command_id: commandId, phoneId, hours: 'in_hours', raisedAt: '2026-12-08T09:00:00.000Z' }),
  });
  expect(res.status).toBe(200);
  await res.text();
}
async function repondre(mf: Miniflare, commandId: string): Promise<void> {
  const res = await mf.dispatchFetch('http://logistics/ops/sos/ack', {
    method: 'POST',
    headers: { Authorization: `Bearer ${OPS}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ command_id: commandId, by: 'fondateur' }),
  });
  expect(res.status).toBe(200);
  await res.text();
}
const ligne = (dir: string, commandId: string): Record<string, unknown> =>
  stockes(dir, `sos:${commandId}`).get(`sos:${commandId}`) as Record<string, unknown>;

/** Writes one stored row into a STOPPED object's storage (the retrait-ancien precedent). */
function ecrire(dir: string, key: string, value: unknown): void {
  let n = 0;
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.sqlite') && e.name !== 'metadata.sqlite') {
        const db = new DatabaseSync(p);
        try {
          n += Number(db.prepare('UPDATE _cf_KV SET value = ? WHERE key = ?').run(serialize(value), key).changes);
        } finally {
          db.close();
        }
      }
    }
  };
  walk(dir);
  expect(n, key).toBe(1);
}

describe('an unnamed SOS keeps the phone id only while it is open', () => {
  it('open, the row holds the phone id; answered, the row no longer does, and keeps who answered', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sos-oubli-'));
    const mf = demarrer(dir);
    await sansNom(mf, 'cmd-oubli-1', P1);
    expect(ligne(dir, 'cmd-oubli-1'), 'open: the one-per-phone rule needs it').toMatchObject({ state: 'open', phoneId: P1 });

    await repondre(mf, 'cmd-oubli-1');
    const apres = ligne(dir, 'cmd-oubli-1');
    expect(apres, 'answered: who and when stay').toMatchObject({ state: 'acknowledged', acknowledgedBy: 'fondateur', unnamed: true });
    expect(Object.keys(apres), 'answered: the phone id has left the row').not.toContain('phoneId');

    // Unchanged: the same phone may raise again once its alert was answered.
    await sansNom(mf, 'cmd-oubli-2', P1);
    expect(ligne(dir, 'cmd-oubli-2')).toMatchObject({ state: 'open', phoneId: P1 });
  }, 60_000);

  it('a row answered before this release, still holding the phone id, loses it at the founder\'s next answer, and nothing else of it changes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sos-oubli-ancien-'));
    let mf = demarrer(dir);
    await sansNom(mf, 'cmd-ancien', P1);
    await repondre(mf, 'cmd-ancien');
    await sansNom(mf, 'cmd-nouveau', P2);
    await mf.dispose();
    live = live.filter((m) => m !== mf);

    // As a release before this one stored it: answered, the phone id kept.
    const ancien = { ...ligne(dir, 'cmd-ancien'), phoneId: P1 };
    ecrire(dir, 'sos:cmd-ancien', ancien);
    mf = demarrer(dir);
    await repondre(mf, 'cmd-nouveau');

    const { phoneId: _parti, ...reste } = ancien;
    expect(ligne(dir, 'cmd-ancien'), 'the old answered row, without the phone id and otherwise as it was').toEqual(reste);
    expect(Object.keys(ligne(dir, 'cmd-nouveau'))).not.toContain('phoneId');
  }, 60_000);
});
