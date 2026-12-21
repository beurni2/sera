import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * The fresh start is over (founder's card 2026-12-13, « Yes, remove them »):
 * the erase door, its run and its driver are gone. Asked of the REAL bundle
 * under workerd: even with the old one-run key set on the Worker, the door's
 * addresses answer exactly what addresses that never existed answer, and the
 * custody file and its claim keep what they hold. Each object is also asked
 * directly at the path the door used inside it, beside a path that never
 * existed, so the object's own handler is proven gone, not only the Worker's.
 */

type Json = Record<string, unknown>;
const RACINE = join(process.cwd(), '..', '..');
const LIMITE = 60_000;
const OPS = 'test-retiree-ops-custody';
const PRODUCE = 'test-retiree-produce-custody';
const SHOP_ARM = 'test-retiree-shop-arm-custody';
const RESTAURATION = 'test-retiree-restauration-custody';
const ANCIENNE = 'test-retiree-ancienne-cle';
const ACTIONS = ['effacer', 'redemarrer', 'lire'] as const;
const O = 'ord-retiree-1';

const mf = new Miniflare({
  modules: true,
  scriptPath: 'dist-worker/worker.mjs',
  compatibilityDate: '2025-07-05',
  compatibilityFlags: ['nodejs_compat'],
  durableObjects: {
    CUSTODY: { className: 'CustodyDO', useSQLite: true },
    PACKAGE_CLAIM: { className: 'PackageClaimDO', useSQLite: true },
  },
  durableObjectsPersist: mkdtempSync(join(tmpdir(), 'custody-retiree-')),
  bindings: {
    SERA_CUSTODY_OPS_SECRET: OPS,
    SERA_PRODUCE_SECRET: PRODUCE,
    SHOP_ARM_SECRET: SHOP_ARM,
    RESTAURATION_CLE: RESTAURATION,
    REMISE_A_ZERO_CLE: ANCIENNE,
  },
});
afterAll(() => mf.dispose(), LIMITE);

async function appel(method: string, path: string, cle: string, body?: unknown): Promise<{ status: number; text: string }> {
  const res = await mf.dispatchFetch(`http://custody${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cle}` },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, text: await res.text() };
}

async function idDe(classe: 'CUSTODY' | 'PACKAGE_CLAIM', nom: string): Promise<string> {
  const ns = await mf.getDurableObjectNamespace(classe);
  return ns.idFromName(nom).toString();
}

async function auDedans(classe: 'CUSTODY' | 'PACKAGE_CLAIM', nom: string, chemin: string): Promise<{ status: number; text: string }> {
  const ns = await mf.getDurableObjectNamespace(classe);
  const r = await ns.get(ns.idFromName(nom)).fetch(`https://remise${chemin}`, { method: 'POST', headers: { 'X-Package-Object': nom } });
  return { status: r.status, text: await r.text() };
}

async function dossierOuvert(): Promise<boolean> {
  return (await appel('GET', `/ops/ledger?orderId=${O}`, OPS)).status === 200;
}

async function reclame(): Promise<boolean> {
  const ns = await mf.getDurableObjectNamespace('PACKAGE_CLAIM');
  const r = await ns.get(ns.idFromName(`pkg-${O}`)).fetch('https://package/claim', { method: 'GET', headers: { 'X-Package-Object': `pkg-${O}` } });
  return r.status === 200;
}

describe('the fresh-start door is gone from custody-service', () => {
  it(
    'with the old key still set, its addresses answer as addresses that never existed, and the file and its claim keep what they hold',
    async () => {
      await mf.ready;
      const ouvert = await appel('POST', '/produce/order/open', PRODUCE, {
        orderId: O,
        taskId: `task-${O}`,
        packageId: `pkg-${O}`,
        correlationId: `corr-${O}`,
        supplierId: 'supplier-retiree',
        paymentMode: 'FULL_PREPAY',
      });
      expect(ouvert.status, ouvert.text).toBe(200);
      expect(await dossierOuvert()).toBe(true);
      expect(await reclame()).toBe(true);
      const ids: Json = { CUSTODY: await idDe('CUSTODY', O), PACKAGE_CLAIM: await idDe('PACKAGE_CLAIM', `pkg-${O}`) };

      for (const cle of [ANCIENNE, OPS, PRODUCE, SHOP_ARM, RESTAURATION]) {
        for (const classe of ['CUSTODY', 'PACKAGE_CLAIM']) {
          for (const action of ACTIONS) {
            const corps = { classe, id: ids[classe], action };
            expect(await appel('POST', '/ops/remise-a-zero', cle, corps), `${classe} ${action}`).toStrictEqual(
              await appel('POST', '/ops/porte-qui-n-a-jamais-existe', cle, corps),
            );
          }
        }
        for (const devant of ['', '/ops', '/produce', '/produce-shop']) {
          for (const action of ACTIONS) {
            expect(await appel('POST', `${devant}/__remise-a-zero/${action}`, cle), `${devant}/__remise-a-zero/${action}`).toStrictEqual(
              await appel('POST', `${devant}/__porte-qui-n-a-jamais-existe/${action}`, cle),
            );
          }
        }
      }
      for (const [classe, nom] of [['CUSTODY', O], ['PACKAGE_CLAIM', `pkg-${O}`]] as const) {
        for (const action of ACTIONS) {
          expect(await auDedans(classe, nom, `/__remise-a-zero/${action}`), `inside ${classe} ${action}`).toStrictEqual(
            await auDedans(classe, nom, `/__porte-qui-n-a-jamais-existe/${action}`),
          );
        }
      }
      expect(await dossierOuvert(), 'the file is still there').toBe(true);
      expect(await reclame(), 'the claim is still there').toBe(true);
    },
    LIMITE,
  );

  it('its run and its driver are gone from the repository', () => {
    expect(existsSync(join(RACINE, '.github', 'workflows', 'remise-a-zero.yml'))).toBe(false);
    expect(existsSync(join(RACINE, 'scripts', 'remise-a-zero.mjs'))).toBe(false);
  });
});
