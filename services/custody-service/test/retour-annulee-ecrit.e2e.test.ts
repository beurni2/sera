import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { build, type Plugin } from 'esbuild';
import { Miniflare } from 'miniflare';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { OPS, T, aLaPorte, call, evenements, lignesDuJournal, registre, remise, retourOuvert, rider } from './porte-banc';

/**
 * ═══ THE FOUNDER'S RETURN OF A CANCELLED ORDER: WRITTEN BY ITS OWN DOOR, READ BY THE RELEASE BEFORE ═══
 *
 * Founder choice 4 (card 2026-12-08): « Renvoyer au vendeur » takes home the
 * sealed parcel of an order Shop+ cancelled after the seal — no refusal, no
 * outcome, no fee; the cancel already settled the money. Logistics relays his
 * word to custody's producer door `POST /produce/return/annulee` on its own
 * key; custody opens the return on the file and moves nothing: the parcel is
 * the rider's until the supplier's two-key handover at the stall (§6.5,
 * SE-I04). The same word again — under its id, or a fresh one after a lost
 * answer — is the decision already on the file, with no new row.
 *
 * The form it writes was taught to custody one release before (Execution
 * Contract §7.1): custody-deploy 45 (51ba827, live) reads it. So the file
 * this door writes is woken on 45's own build — its custody source taken
 * from git at that commit, bundled with `bundle:worker`'s flags — and must
 * rebuild the same ledger and events and serve the road home.
 *
 * Only logistics' producer key opens the door: never a rider, never Shop+.
 */

const ICI = import.meta.dirname;
const SERVICE = join(ICI, '..');
const RACINE = join(SERVICE, '..', '..');
const ENTREE = join(SERVICE, 'worker', 'index.ts');
/** custody-deploy 45: the live release, the first to read the founder's return of a cancelled order. */
const LIVE = '51ba8273e860f915b9cf16a1c0eb8454c70e09fa';
// porte-banc.ts's test values: a file stored under them is read back under the same.
const PRODUCE_KEY = 'test-produce-secret-porte-banc';
const SHOP_ARM_KEY = 'test-shop-arm-secret-porte-banc';
const VERIFY_KEY = 'test-rider-verify-secret-porte-banc';
const RIDER = 'rider-porte-banc-1';
const RIDER_CODE = 'SR-PORTE-BANC-PERSONAL-1';

type Json = Record<string, unknown>;

/** The custody Worker as built at `sha`: every file of its own source read from git, the rest resolved as here. */
async function paquetA(sha: string): Promise<string> {
  const deGit: Plugin = {
    name: 'source-a-la-version',
    setup(b) {
      b.onLoad({ filter: /services[\\/]custody-service[\\/](src|worker)[\\/].*\.ts$/ }, (args) => ({
        contents: execFileSync('git', ['show', `${sha}:${relative(RACINE, args.path).split('\\').join('/')}`], { cwd: RACINE, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }),
        loader: 'ts',
        resolveDir: dirname(args.path),
      }));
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
    plugins: [deGit],
  });
  return out.outputFiles[0]!.text;
}

const paquets = { live: '', ici: '' };
beforeAll(async () => {
  expect(execFileSync('git', ['cat-file', '-t', LIVE], { cwd: RACINE, encoding: 'utf8' }).trim()).toBe('commit');
  paquets.live = await paquetA(LIVE);
  paquets.ici = readFileSync(join(SERVICE, 'dist-worker', 'worker.mjs'), 'utf8');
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
      SERA_COURSE_LIVREE_SECRET: 'test-livree-retour-annulee-ecrit',
    },
  });
  live.push(mf);
  return mf;
}

function dossier(): string {
  const dir = mkdtempSync(join(tmpdir(), 'retour-annulee-ecrit-'));
  dirs.push(dir);
  return dir;
}

const renvoi = (mf: Miniflare, O: string, cmd: string): ReturnType<typeof call> =>
  call(mf, 'POST', '/produce/return/annulee', PRODUCE_KEY, { orderId: O, command_id: cmd, at: T });

async function lu(mf: Miniflare, O: string): Promise<{ verdict: Json; registre: Awaited<ReturnType<typeof registre>>; evenements: Awaited<ReturnType<typeof evenements>> }> {
  return {
    verdict: (await call(mf, 'GET', `/ops/ledger/verify?orderId=${O}`, OPS)).json,
    registre: await registre(mf, O),
    evenements: await evenements(mf, O),
  };
}

describe('the founder\'s return of a cancelled order — its own producer door', () => {
  it('opens the return with no refusal and no fee, the parcel still the rider\'s; the same word again writes nothing; the file wakes the same on custody-deploy 45, where the two keys bring it home', async () => {
    const dir = dossier();
    const O = 'ord-rae-1';
    const ici = demarrer(paquets.ici, dir);
    await aLaPorte(ici, O, 'FULL_PREPAY');
    const avant = await registre(ici, O);

    const ouvert = await renvoi(ici, O, 'rae-1');
    expect(ouvert, 'the founder\'s word, relayed on logistics\' key').toEqual({ status: 200, json: { ok: true, kind: 'return_opened' } });
    const apres = await lu(ici, O);
    expect(apres.verdict).toMatchObject({ ok: true, valid: true, headMatches: true });
    expect(apres.registre.entries.slice(0, avant.entries.length), 'nothing before it moved').toEqual(avant.entries);
    expect(apres.registre.entries.slice(avant.entries.length)).toEqual([expect.objectContaining({ kind: 'validation_decision', payload: { result: 'cancelled_order_return_opened' } })]);
    expect(apres.registre.custodian, 'the decision moves nothing').toBe(`courier:${RIDER}`);
    expect(apres.evenements.map((e) => e.name), 'no refusal is told to Shop+').not.toContain('delivery.refused.v1');
    expect(apres.evenements.at(-1)).toMatchObject({ name: 'return.logistics_requested.v1', payload: { order_id: O } });
    // Field names and words only: the chain's hex codes change every run and can hold the letters « fee » by chance.
    const mots = (v: unknown): string[] => v !== null && typeof v === 'object'
      ? Object.entries(v).flatMap(([k, x]) => [k, ...mots(x)])
      : typeof v === 'string' && !/^[0-9a-f]{64}$/.test(v) ? [v] : [];
    expect(mots([apres.registre.entries.at(-1), apres.evenements.at(-1)]).filter((m) => /fee/i.test(m)), 'no fee on what the decision wrote').toEqual([]);

    expect(await renvoi(ici, O, 'rae-1'), 'the same id: its recorded answer, said again').toEqual({ status: 200, json: { ...ouvert.json, duplicate: true } });
    expect(await renvoi(ici, O, 'rae-1-encore'), 'a fresh id after a lost answer: the decision already on the file')
      .toEqual({ status: 200, json: { ok: true, kind: 'return_opened', status: 'deja_ouvert' } });
    expect(await lu(ici, O), 'neither wrote a row').toEqual(apres);
    await ici.dispose();
    live = live.filter((m) => m !== ici);

    const relu = demarrer(paquets.live, dir);
    expect(await lu(relu, O), 'custody-deploy 45 rebuilds the same file').toEqual(apres);
    expect((await remise(relu, O, 'rae-drop')).json, 'never handed over').toMatchObject({ ok: false, reason: 'return_in_progress' });
    for (const [kind, secret] of [['seller_return_acceptance', 'VEND-RAE'], ['rider_return_confirmation', 'LIVR-RAE']] as const) {
      expect((await call(relu, 'POST', '/produce/secrets/arm', PRODUCE_KEY, { orderId: O, command_id: `arm-${kind}`, kind, secret })).status).toBe(200);
    }
    const rendu = await rider(relu, '/return/handover', { orderId: O, command_id: 'rae-h', sellerKey: 'VEND-RAE', riderKey: 'LIVR-RAE' });
    expect(rendu.status, JSON.stringify(rendu.json)).toBe(200);
    expect((await registre(relu, O)).custodian, 'home, on the two keys').toBe('seller:supplier-porte-banc');
    expect((await call(relu, 'GET', `/ops/ledger/verify?orderId=${O}`, OPS)).json).toMatchObject({ ok: true, valid: true, headMatches: true });
  }, 240_000);

  it('the rider\'s « Préparer le retour » after it meets the opening already on the file: answered as opened, no row written, and the file still wakes the same on custody-deploy 45', async () => {
    const dir = dossier();
    const O = 'ord-rae-4';
    const ici = demarrer(paquets.ici, dir);
    await aLaPorte(ici, O, 'FULL_PREPAY');
    expect((await renvoi(ici, O, 'rae-4')).status).toBe(200);
    const avant = await lu(ici, O);
    const lignes = lignesDuJournal(dir);

    expect(await retourOuvert(ici, O, 'rae-4-seal'), 'his seal act: the opening on the file')
      .toEqual({ status: 200, json: { ok: true, kind: 'return_opened', duplicate: true } });
    expect(await retourOuvert(ici, O, 'rae-4-seal-2'), 'again, under a fresh id').toEqual({ status: 200, json: { ok: true, kind: 'return_opened', duplicate: true } });
    expect(lignesDuJournal(dir), 'no command row written').toEqual(lignes);
    expect(await lu(ici, O), 'the ledger and events as they were').toEqual(avant);
    expect((await registre(ici, O)).custodian).toBe(`courier:${RIDER}`);
    await ici.dispose();
    live = live.filter((m) => m !== ici);

    const relu = demarrer(paquets.live, dir);
    expect(await lu(relu, O), 'custody-deploy 45 rebuilds the same file').toEqual(avant);
  }, 240_000);

  it('a parcel not yet sealed is refused by name and nothing is written', async () => {
    const O = 'ord-rae-2';
    const mf = demarrer(paquets.ici, dossier());
    expect((await call(mf, 'POST', '/produce/order/open', PRODUCE_KEY, {
      orderId: O, taskId: `task-${O}`, packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: 'supplier-porte-banc', paymentMode: 'FULL_PREPAY',
    })).status).toBe(200);
    const avant = await registre(mf, O);
    expect(await renvoi(mf, O, 'rae-2')).toEqual({ status: 409, json: { ok: false, reason: 'custody_not_with_courier' } });
    expect((await registre(mf, O)).entries).toEqual(avant.entries);
  }, 240_000);

  it('only logistics\' producer key opens it: the rider\'s code and Shop+\'s key reach no such door', async () => {
    const O = 'ord-rae-3';
    const mf = demarrer(paquets.ici, dossier());
    await aLaPorte(mf, O, 'FULL_PREPAY');
    const avant = await registre(mf, O);
    expect(await rider(mf, '/return/annulee', { orderId: O, command_id: 'rae-3-r', at: T })).toMatchObject({ status: 404, json: { ok: false, reason: 'not_found' } });
    expect(await call(mf, 'POST', '/produce-shop/return/annulee', SHOP_ARM_KEY, { orderId: O, command_id: 'rae-3-s', at: T }))
      .toMatchObject({ status: 404, json: { ok: false, reason: 'not_found' } });
    expect((await registre(mf, O)).entries).toEqual(avant.entries);
    // The door is real for the right key: the control that the two refusals above are the router's, not a missing door.
    expect((await renvoi(mf, O, 'rae-3-p')).status).toBe(200);
  }, 240_000);
});
