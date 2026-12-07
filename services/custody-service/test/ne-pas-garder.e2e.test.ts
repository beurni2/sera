import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * ═══ NO CACHE KEEPS AN ANSWER OF THIS SERVICE — THE REAL WORKER, EVERY DOOR ═══
 *
 * Every answer but the liveness probe is private (a ledger, a custodian, a
 * refusal naming an order): it carries `Cache-Control: private, no-store`,
 * so a browser, a proxy or a phone's own cache keeps none of it. The walk
 * takes every path the Worker's doors name, plus one they do not, with no
 * key and with each key, with and without an order, by GET, POST and the
 * preflight, and reads the header on whatever comes back.
 */

const SCRIPT = 'dist-worker/worker.mjs';
const OPS = 'test-custody-ops-ne-pas-garder';
const PRODUCE = 'test-produce-ne-pas-garder';
const SHOP_ARM = 'test-shop-arm-ne-pas-garder';
const VERIFY = 'test-verify-ne-pas-garder';
const RIDER_CODE = 'SR-NPGA-NPGA-NPGA';
const PRIVE = 'private, no-store';

const index = readFileSync('worker/index.ts', 'utf8');
const litteraux = (de: string): string[] => {
  const debut = index.indexOf(de);
  expect(debut, de).toBeGreaterThanOrEqual(0);
  return [...index.slice(debut, index.indexOf(']', debut)).replace(/\/\/.*$/gm, '').matchAll(/'([^']*)'/g)].map((m) => m[1]!);
};
const chemin = (r: string): string => r.slice(r.indexOf(' ') + 1);
const CHEMINS = [
  '/ops/restauration',
  ...litteraux('const ROUTES_OBJET = [').map((r) => `/ops${r}`),
  ...litteraux('const RIDER_ROUTES: ReadonlySet<string> = new Set([').map((r) => `/rider${chemin(r)}`),
  ...litteraux('const PRODUCE_ROUTES: ReadonlySet<string> = new Set([').map((r) => `/produce${chemin(r)}`),
  ...litteraux('const PRODUCE_SHOP_ROUTES: ReadonlySet<string> = new Set([').map((r) => `/produce-shop${chemin(r)}`),
  '/pas-une-route',
];

let mf: Miniflare;
let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'custody-ne-pas-garder-'));
  mf = new Miniflare({
    modules: true,
    scriptPath: SCRIPT,
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: dir,
    serviceBindings: {
      // Logistics knows one rider, whose course on the order is accepted.
      LOGISTICS: async (request: Request) => {
        const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
        if (request.headers.get('Authorization') !== `Bearer ${VERIFY}` || body?.['code'] !== RIDER_CODE) {
          return Response.json({ error: 'unauthorized' }, { status: 401 });
        }
        return Response.json(body['orderId'] === undefined ? { ok: true, riderId: 'rider-npg' } : { ok: true, riderId: 'rider-npg', courseAcceptee: true });
      },
    },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: OPS,
      SERA_PRODUCE_SECRET: PRODUCE,
      SHOP_ARM_SECRET: SHOP_ARM,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
    },
  });
});

afterAll(async () => {
  await mf?.dispose();
  rmSync(dir, { recursive: true, force: true });
});

async function entete(path: string, method: string, key?: string, orderId?: string): Promise<{ status: number; cache: string | null }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (key !== undefined) headers['Authorization'] = `Bearer ${key}`;
  if (method === 'OPTIONS') headers['Access-Control-Request-Method'] = 'POST';
  const query = method === 'GET' && orderId !== undefined ? `?orderId=${orderId}` : '';
  const res = await mf.dispatchFetch(`http://custody${path}${query}`, {
    method,
    headers,
    ...(method === 'POST' ? { body: JSON.stringify(orderId === undefined ? {} : { orderId }) } : {}),
  });
  await res.arrayBuffer();
  return { status: res.status, cache: res.headers.get('Cache-Control') };
}

describe('every answer of the custody Worker but /health says « do not keep »', () => {
  it('every named path and one unnamed, with no key and each key, with and without an order, by GET, POST and the preflight', async () => {
    expect(CHEMINS.length).toBeGreaterThan(40);
    const cles = [undefined, OPS, PRODUCE, SHOP_ARM, RIDER_CODE];
    const manquants: string[] = [];
    let lus = 0;
    for (const path of CHEMINS) {
      for (const method of ['GET', 'POST', 'OPTIONS']) {
        for (const key of method === 'OPTIONS' ? [undefined] : cles) {
          for (const orderId of [undefined, 'ord-npg-1']) {
            const r = await entete(path, method, key, orderId);
            lus += 1;
            if (r.cache !== PRIVE) manquants.push(`${method} ${path} ${orderId ?? ''} (${r.status}) -> ${r.cache}`);
          }
        }
      }
    }
    expect(manquants).toEqual([]);
    expect(lus).toBeGreaterThan(800);
  }, 120_000);

  it('the answers that carry data: an opened file’s ledger and its custodian', async () => {
    const open = await mf.dispatchFetch('http://custody/produce/order/open', {
      method: 'POST',
      headers: { Authorization: `Bearer ${PRODUCE}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId: 'ord-npg-2', taskId: 'task-npg-2', packageId: 'pkg-ord-npg-2', correlationId: 'corr-ord-npg-2', supplierId: 'F-0012', paymentMode: 'FULL_PREPAY' }),
    });
    expect(open.status, await open.text()).toBe(200);
    expect(await entete('/ops/ledger', 'GET', OPS, 'ord-npg-2')).toEqual({ status: 200, cache: PRIVE });
    expect(await entete('/produce/custodian', 'GET', PRODUCE, 'ord-npg-2')).toEqual({ status: 200, cache: PRIVE });
  }, 60_000);

  it('the liveness probe is left as it was', async () => {
    expect(await entete('/health', 'GET')).toEqual({ status: 200, cache: null });
  }, 60_000);

  it('/health by any other method is stamped like every other answer', async () => {
    for (const method of ['HEAD', 'POST', 'OPTIONS']) expect((await entete('/health', method)).cache, method).toBe(PRIVE);
  }, 60_000);
});
