import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, type Plugin } from 'esbuild';
import { Miniflare } from 'miniflare';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { OPS, aLaPorte, call, delai, evenements, refus, registre } from './porte-banc';

/**
 * ═══ A FILE WHOSE DOOR WINDOW RAN OUT READS THE SAME WHEN THE WINDOW CONSTANT CHANGES ═══
 *
 * The custody object rebuilds every file from its command log on every wake.
 * A refusal at the door opens the one waiting window; its end, once reached,
 * moves the ladder on. If the window replayed from today's constant, a
 * release that changed it would rebuild a different ledger from the same
 * commands — a file closed under 15 minutes, read again under 20, finds its
 * window « not yet over » — and the file would no longer be readable. The
 * window in force for a recorded act is the one that act was taken under.
 *
 * The same custody source is bundled here in memory three times, with the
 * flags of its own `bundle:worker`: as it stands, and with only the window
 * constant set to 20 and to 10 minutes (the edit is checked to apply exactly
 * once). The file is written by the first and read by the others. Outcomes
 * are read from the object's own verdict, its ledger and its events.
 */

const ENTREE = join(import.meta.dirname, '..', 'worker', 'index.ts');
const ANCRE = 'retryWindowMin: 15,';
// porte-banc.ts's test values: a file stored under them is read back under the same.
const PRODUCE_KEY = 'test-produce-secret-porte-banc';
const SHOP_ARM_KEY = 'test-shop-arm-secret-porte-banc';
const VERIFY_KEY = 'test-rider-verify-secret-porte-banc';
const RIDER = 'rider-porte-banc-1';
const RIDER_CODE = 'SR-PORTE-BANC-PERSONAL-1';

type Json = Record<string, unknown>;

async function paquet(minutes: number | null): Promise<string> {
  let posee = 0;
  const fenetre: Plugin = {
    name: 'fenetre',
    setup(b) {
      b.onLoad({ filter: /refusal-ladder\.ts$/ }, (args) => {
        const src = readFileSync(args.path, 'utf8');
        if (minutes === null) return { contents: src, loader: 'ts' };
        if (src.split(ANCRE).length !== 2) throw new Error('the window constant was not found exactly once');
        posee += 1;
        return { contents: src.replace(ANCRE, `retryWindowMin: ${minutes},`), loader: 'ts' };
      });
    },
  };
  const out = await build({
    entryPoints: [ENTREE],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    conditions: ['import'],
    external: ['node:crypto'],
    define: { __SERA_RELEASE__: "'dev'", __SERA_CANON__: "'dev'" },
    write: false,
    logLevel: 'silent',
    plugins: [fenetre],
  });
  if (minutes !== null && posee !== 1) throw new Error(`the window edit applied ${posee} times`);
  return out.outputFiles[0]!.text;
}

const paquets: Record<'aujourdhui' | 'vingt' | 'dix', string> = { aujourdhui: '', vingt: '', dix: '' };
beforeAll(async () => {
  [paquets.aujourdhui, paquets.vingt, paquets.dix] = await Promise.all([paquet(null), paquet(20), paquet(10)]);
  expect(paquets.vingt).not.toBe(paquets.aujourdhui);
}, 120_000);

const dirs: string[] = [];
let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose().catch(() => undefined)));
  live = [];
});
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function demarrer(script: string, dir: string): Miniflare {
  const mf = new Miniflare({
    modules: [{ type: 'ESModule', path: 'custody-worker.mjs', contents: script }],
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: dir,
    serviceBindings: {
      // porte-banc.ts's logistics stand-in, as certified there.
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
      SERA_COURSE_LIVREE_SECRET: 'test-livree-porte-banc',
    },
  });
  live.push(mf);
  return mf;
}

async function lu(mf: Miniflare, O: string): Promise<{ verdict: Json; registre: unknown; evenements: unknown }> {
  return {
    verdict: (await call(mf, 'GET', `/ops/ledger/verify?orderId=${O}`, OPS)).json,
    registre: await registre(mf, O),
    evenements: await evenements(mf, O),
  };
}

describe('a door window that ran out, read by a release with another window constant — the custody Worker', () => {
  it('the file written under 15 minutes reads the same under 20 and under 10: whole, the same ledger, the same events', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fenetre-fichier-'));
    dirs.push(dir);
    const O = 'ord-fen-1';

    const ecrit = demarrer(paquets.aujourdhui, dir);
    await aLaPorte(ecrit, O, 'FULL_PREPAY');
    expect((await refus(ecrit, O, 'r1', 'honest_absence')).json).toMatchObject({ ok: true, kind: 'window_opened' });
    const fin = await delai(ecrit, O, 'x1');
    expect(fin.json, fin.text).toMatchObject({ outcome: { family: 'reschedule' } });
    const avant = await lu(ecrit, O);
    expect(avant.verdict).toMatchObject({ ok: true, valid: true, headMatches: true });
    await ecrit.dispose();
    live = live.filter((m) => m !== ecrit);

    for (const [nom, script] of [['20 minutes', paquets.vingt], ['10 minutes', paquets.dix], ['the same release', paquets.aujourdhui]] as const) {
      const relu = demarrer(script, dir);
      expect(await lu(relu, O), `read under ${nom}`).toEqual(avant);
      await relu.dispose();
      live = live.filter((m) => m !== relu);
    }
  }, 240_000);
});
