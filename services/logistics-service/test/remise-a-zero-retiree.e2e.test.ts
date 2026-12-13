import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * The fresh start is over (founder's card 2026-12-13, « Yes, remove them »):
 * the erase door, its run and its driver are gone. Asked of the REAL bundle
 * under workerd: even with the old one-run key set on the Worker, the door's
 * addresses (and the object path the founder's door forwards) answer exactly
 * what addresses that never existed answer, and the book keeps its rider.
 * The book's object is also asked directly at the path the door used inside
 * it: the Worker hands every path to the object whole, so only a direct ask
 * reaches the object's own handler.
 */

const RACINE = join(process.cwd(), '..', '..');
const LIMITE = 60_000;
const OPS = 'test-retiree-ops-logistics';
const INTAKE = 'test-retiree-intake-logistics';
const INTAKE_SHOP = 'test-retiree-intake-shop-logistics';
const INTAKE_BOUTIK = 'test-retiree-intake-boutik-logistics';
const VERIFY = 'test-retiree-verify-logistics';
const COURSE_LIVREE = 'test-retiree-course-livree-logistics';
const RESTAURATION = 'test-retiree-restauration-logistics';
const ANCIENNE = 'test-retiree-ancienne-cle';
const ACTIONS = ['effacer', 'redemarrer', 'lire'] as const;
const RIDER = 'rider-retiree-1';

const mf = new Miniflare({
  modules: true,
  scriptPath: 'dist-worker/worker.mjs',
  compatibilityDate: '2025-07-05',
  durableObjects: { LOGISTICS: { className: 'LogisticsDO', useSQLite: true } },
  durableObjectsPersist: mkdtempSync(join(tmpdir(), 'logistics-retiree-')),
  bindings: {
    SERA_OPS_SECRET: OPS,
    SERA_INTAKE_SECRET: INTAKE,
    SERA_INTAKE_SHOP_SECRET: INTAKE_SHOP,
    SERA_INTAKE_BOUTIK_SECRET: INTAKE_BOUTIK,
    SERA_RIDER_VERIFY_SECRET: VERIFY,
    SERA_COURSE_LIVREE_SECRET: COURSE_LIVREE,
    RESTAURATION_CLE: RESTAURATION,
    REMISE_A_ZERO_CLE: ANCIENNE,
  },
});
afterAll(() => mf.dispose(), LIMITE);

async function appel(method: string, path: string, cle: string, body?: unknown): Promise<{ status: number; text: string }> {
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cle}` },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, text: await res.text() };
}

async function auDedans(chemin: string): Promise<{ status: number; text: string }> {
  const ns = await mf.getDurableObjectNamespace('LOGISTICS');
  const r = await ns.get(ns.idFromName('logistique')).fetch(`https://remise${chemin}`, { method: 'POST' });
  return { status: r.status, text: await r.text() };
}

async function tient(): Promise<boolean> {
  const riders = await appel('GET', '/ops/riders', OPS);
  expect(riders.status).toBe(200);
  return riders.text.includes(RIDER);
}

describe('the fresh-start door is gone from logistics-service', () => {
  it(
    'with the old key still set, its addresses answer as addresses that never existed, and the book keeps its rider',
    async () => {
      await mf.ready;
      const inscrit = await appel('POST', '/ops/riders', OPS, { riderId: RIDER, displayName: `Rider ${RIDER}`, phoneAlias: `alias-${RIDER}`, certified: true });
      expect(inscrit.status, inscrit.text).toBe(200);
      expect(await tient()).toBe(true);
      const ns = await mf.getDurableObjectNamespace('LOGISTICS');
      const id = ns.idFromName('logistique').toString();

      for (const cle of [ANCIENNE, OPS, INTAKE, INTAKE_SHOP, INTAKE_BOUTIK, VERIFY, COURSE_LIVREE, RESTAURATION]) {
        for (const action of ACTIONS) {
          const corps = { classe: 'LOGISTICS', id, action };
          expect(await appel('POST', '/ops/remise-a-zero', cle, corps), action).toStrictEqual(
            await appel('POST', '/ops/porte-qui-n-a-jamais-existe', cle, corps),
          );
          for (const devant of ['', '/ops', '/intake', '/verify', '/produce']) {
            expect(await appel('POST', `${devant}/__remise-a-zero/${action}`, cle), `${devant}/__remise-a-zero/${action}`).toStrictEqual(
              await appel('POST', `${devant}/__porte-qui-n-a-jamais-existe/${action}`, cle),
            );
          }
        }
      }
      for (const action of ACTIONS) {
        expect(await auDedans(`/__remise-a-zero/${action}`), `inside the book: ${action}`).toStrictEqual(
          await auDedans(`/__porte-qui-n-a-jamais-existe/${action}`),
        );
      }
      expect(await tient(), 'the book still knows its rider').toBe(true);
    },
    LIMITE,
  );

  it('its run and its driver are gone from the repository', () => {
    expect(existsSync(join(RACINE, '.github', 'workflows', 'remise-a-zero.yml'))).toBe(false);
    expect(existsSync(join(RACINE, 'scripts', 'remise-a-zero.mjs'))).toBe(false);
  });
});
