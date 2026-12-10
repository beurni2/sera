import { execSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { substitutsRefuses, wire, wiredEnv } from './rendu';

/**
 * ═══ RENDU-RÉEL — a stand-in for Séra may only say what Séra's door says ═══
 *
 * Execution Contract §3: « both the live producer and the mock MUST pass the
 * same conformance suite ». Every walk scripts the answers of the logistics
 * and custody Workers; until now they were certified by hand. The harness now
 * checks every answer given at either Séra base against the forms Séra's own
 * workerd suites recorded (`@platform/recorded-answers`), and a walk that heard
 * one outside them fails after it runs. Certified here against itself, through
 * the REAL `wire()` and a real fetch.
 *
 * ITS BOUND: it proves a stand-in never says what the real door never says (a
 * status, a field, a reason word). It does not prove the stand-in picks the
 * answer the real door would pick for that request.
 */

const appDir = join(import.meta.dirname, '..');
const appel = async (url: string, init?: RequestInit) => (globalThis.fetch as (u: string, i?: RequestInit) => Promise<Response>)(url, init);
const avec = async (f: () => Promise<void>) => {
  wiredEnv();
  try {
    await f();
  } finally {
    substitutsRefuses();
    delete (globalThis as { fetch?: unknown }).fetch;
  }
};

describe('a stand-in for Séra may only say what Séra says', () => {
  it('refuses, by door, an answer no recording holds — at the logistics base and at the custody base', async () => {
    await avec(async () => {
      wire([
        (path) => (path === '/rider/moi' ? { status: 200, json: { ok: true, invente: true } } : null),
        (path) => (path === '/rider/transit/depart' ? { status: 200, json: { ok: true, invente: 'parti' } } : null),
      ]);
      await appel('http://logistics.test/rider/moi');
      await appel('http://custody.test/rider/transit/depart', { method: 'POST', body: '{}' });
      const refus = substitutsRefuses();
      expect(refus).toHaveLength(2);
      expect(refus[0]).toMatch(/GET \/rider\/moi/);
      expect(refus[1]).toMatch(/POST \/rider\/transit\/depart/);
    });
  });

  it("judges the harness's own unrouted answer on a Séra door too — a door is never silently 404", async () => {
    await avec(async () => {
      wire([]);
      await appel('http://custody.test/rider/delivery/drop', { method: 'POST', body: '{}' });
      expect(substitutsRefuses()).toEqual([expect.stringMatching(/POST \/rider\/delivery\/drop/)]);
    });
  });

  it('leaves alone what is not a Séra base, and an outage (5xx) that names no reason', async () => {
    await avec(async () => {
      wire([
        (path) => (path === '/upload' ? { status: 200, json: { anything: true } } : null),
        (path) => (path === '/rider/verification' ? { status: 503, json: { ok: false } } : null),
      ]);
      await appel('http://media.test/upload', { method: 'POST', body: '{}' });
      await appel('http://custody.test/rider/verification', { method: 'POST', body: '{}' });
      // the same path on another origin is not Séra's door
      await appel('http://elsewhere.test/rider/moi');
      expect(substitutsRefuses()).toEqual([]);
    });
  });

  it('the end-of-walk check is WIRED: a walk whose every assertion passes still fails on an unreal Séra copy', () => {
    let code = 0;
    let sortie = '';
    try {
      sortie = execSync('pnpm exec vitest run --config test/fixtures/substitut-irreel/vitest.config.ts', { cwd: appDir, encoding: 'utf8', stdio: 'pipe' });
    } catch (e) {
      const err = e as { status: number; stdout: string; stderr: string };
      code = err.status;
      sortie = `${err.stdout}${err.stderr}`;
    }
    expect(code, sortie).toBe(1);
    expect(sortie).toContain('a stand-in said what the real door never says');
    expect(sortie).toMatch(/POST \/rider\/transit\/depart/);
  }, 60_000);
});
