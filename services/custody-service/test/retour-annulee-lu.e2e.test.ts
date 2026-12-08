import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, type Plugin } from 'esbuild';
import { Miniflare } from 'miniflare';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { OPS, aLaPorte, call, evenements, registre, remise, rider } from './porte-banc';

/**
 * ═══ THE FOUNDER'S RETURN OF A CANCELLED ORDER: THIS RELEASE READS IT, NO DOOR WRITES IT ═══
 *
 * Founder choice 4: a parcel whose order Shop+ cancelled after the seal is
 * never handed over; « Renvoyer au vendeur » sends it home. It opens the
 * return with no refusal outcome and no fee — Shop+'s cancel already
 * settled the money. It is a new form in the custody file, so it ships in
 * two releases (Execution Contract §7.1): this one READS it, the next one
 * writes it.
 *
 * So the file is written here by the test's own build: the same custody
 * source, bundled in memory with the flags of its own `bundle:worker`, with
 * one edit (checked to apply exactly once) that lets the founder's return
 * door build the new form when the body says `annulee: true`. The unedited
 * source then wakes on that file: it must rebuild the same ledger and events,
 * vouch for the file, and serve what follows — the drop still refused, the
 * two-key handover at the stall moving the parcel home. And the unedited
 * door, asked the same, writes nothing of the kind.
 */

const ENTREE = join(import.meta.dirname, '..', 'worker', 'index.ts');
const ANCRE = "        kind: 'apply_return',\n        command_id: (body['command_id'] as string).trim(),";
const ECRIVAIN =
  "        ...(body['annulee'] === true ? { kind: 'cancelled_order_return', attribution: 'founder_attested' } : { kind: 'apply_return' }),\n" +
  "        command_id: (body['command_id'] as string).trim(),";
// porte-banc.ts's test values: a file stored under them is read back under the same.
const PRODUCE_KEY = 'test-produce-secret-porte-banc';
const SHOP_ARM_KEY = 'test-shop-arm-secret-porte-banc';
const VERIFY_KEY = 'test-rider-verify-secret-porte-banc';
const RIDER = 'rider-porte-banc-1';
const RIDER_CODE = 'SR-PORTE-BANC-PERSONAL-1';

type Json = Record<string, unknown>;

async function paquet(ecrivain: boolean): Promise<string> {
  let posee = 0;
  const porte: Plugin = {
    name: 'ecrivain',
    setup(b) {
      b.onLoad({ filter: /custody-do\.ts$/ }, (args) => {
        const src = readFileSync(args.path, 'utf8');
        if (!ecrivain) return { contents: src, loader: 'ts' };
        if (src.split(ANCRE).length !== 2) throw new Error('the founder return door was not found exactly once');
        posee += 1;
        return { contents: src.replace(ANCRE, ECRIVAIN), loader: 'ts' };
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
    plugins: [porte],
  });
  if (ecrivain && posee !== 1) throw new Error(`the writer edit applied ${posee} times`);
  return out.outputFiles[0]!.text;
}

const paquets = { ecrivain: '', aujourdhui: '' };
beforeAll(async () => {
  [paquets.ecrivain, paquets.aujourdhui] = await Promise.all([paquet(true), paquet(false)]);
  expect(paquets.ecrivain).not.toBe(paquets.aujourdhui);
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
      SERA_COURSE_LIVREE_SECRET: 'test-livree-retour-annulee',
    },
  });
  live.push(mf);
  return mf;
}

async function lu(mf: Miniflare, O: string): Promise<{ verdict: Json; registre: Awaited<ReturnType<typeof registre>>; evenements: Awaited<ReturnType<typeof evenements>> }> {
  return {
    verdict: (await call(mf, 'GET', `/ops/ledger/verify?orderId=${O}`, OPS)).json,
    registre: await registre(mf, O),
    evenements: await evenements(mf, O),
  };
}

describe('the founder\'s return of a cancelled order — written by the test\'s build, read by this release', () => {
  it('the file reads whole and the same; the return opened with no refusal and no fee; the handover at the stall moves the parcel home', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'retour-annulee-'));
    dirs.push(dir);
    const O = 'ord-ran-1';

    const ecrit = demarrer(paquets.ecrivain, dir);
    await aLaPorte(ecrit, O, 'FULL_PREPAY');
    const decide = await call(ecrit, 'POST', '/produce/return/apply', PRODUCE_KEY, { orderId: O, command_id: 'ran-1', annulee: true });
    expect(decide.status, JSON.stringify(decide.json)).toBe(200);
    const avant = await lu(ecrit, O);
    expect(avant.verdict).toMatchObject({ ok: true, valid: true, headMatches: true });
    expect(avant.registre.entries.at(-1)).toMatchObject({ kind: 'validation_decision', payload: { result: 'cancelled_order_return_opened' } });
    expect(Object.keys(avant.registre.entries.at(-1)!.payload), 'no family, no reason, no fee').toEqual(['result']);
    expect(avant.evenements.map((e) => e.name), 'no refusal is told to Shop+').not.toContain('delivery.refused.v1');
    expect(avant.evenements.at(-1)).toMatchObject({ name: 'return.logistics_requested.v1', payload: { order_id: O } });
    // Field names only: the hashes are hex and can hold the letters by chance.
    const noms = (v: unknown): string[] => (v === null || typeof v !== 'object' ? [] : Array.isArray(v) ? v.flatMap(noms) : Object.entries(v).flatMap(([k, x]) => [k, ...noms(x)]));
    const ecrits = noms([avant.registre.entries.at(-1), avant.evenements.at(-1)]);
    expect(ecrits, 'the decision wrote fields').toContain('payload');
    expect(ecrits.filter((k) => /fee/i.test(k)), 'no fee field on what the decision wrote').toEqual([]);
    await ecrit.dispose();
    live = live.filter((m) => m !== ecrit);

    const relu = demarrer(paquets.aujourdhui, dir);
    expect(await lu(relu, O), 'this release rebuilds the same file').toEqual(avant);
    expect(avant.registre.custodian).toBe(`courier:${RIDER}`);
    expect((await remise(relu, O, 'ran-drop')).json, 'never handed over').toMatchObject({ ok: false, reason: 'return_in_progress' });
    for (const [kind, secret] of [['seller_return_acceptance', 'VEND-RAN'], ['rider_return_confirmation', 'LIVR-RAN']] as const) {
      expect((await call(relu, 'POST', '/produce/secrets/arm', PRODUCE_KEY, { orderId: O, command_id: `arm-${kind}`, kind, secret })).status).toBe(200);
    }
    const rendu = await rider(relu, '/return/handover', { orderId: O, command_id: 'ran-h', sellerKey: 'VEND-RAN', riderKey: 'LIVR-RAN' });
    expect(rendu.status, JSON.stringify(rendu.json)).toBe(200);
    expect((await registre(relu, O)).custodian, 'home, on the two keys').toBe('seller:supplier-porte-banc');
    expect((await call(relu, 'GET', `/ops/ledger/verify?orderId=${O}`, OPS)).json).toMatchObject({ ok: true, valid: true, headMatches: true });
  }, 240_000);

  it('this release\'s own door, asked the same, writes nothing of the kind', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'retour-annulee-'));
    dirs.push(dir);
    const O = 'ord-ran-2';
    const mf = demarrer(paquets.aujourdhui, dir);
    await aLaPorte(mf, O, 'FULL_PREPAY');
    const avant = await registre(mf, O);
    expect(await call(mf, 'POST', '/produce/return/apply', PRODUCE_KEY, { orderId: O, command_id: 'ran-2', annulee: true }))
      .toMatchObject({ status: 409, json: { ok: false, reason: 'no_reschedule_to_return' } });
    expect((await registre(mf, O)).entries, 'today\'s answer: the ledger is as it was').toEqual(avant.entries);
  }, 240_000);
});
