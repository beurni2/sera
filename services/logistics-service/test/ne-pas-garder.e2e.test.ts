import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * ═══ NO CACHE KEEPS AN ANSWER OF THIS SERVICE — THE REAL WORKER, EVERY DOOR ═══
 *
 * Every answer but the liveness probe is private (a rider's course, the
 * founder's board, a refusal naming an order): it carries
 * `Cache-Control: private, no-store`, so a browser, a proxy or the phone's
 * own cache keeps none of it. The walk takes every path the Worker's own
 * list names, plus one it does not, with no key and with each key, by GET,
 * POST and the preflight, and reads the header on whatever comes back.
 */

const SCRIPT = 'dist-worker/worker.mjs';
const OPS = 'test-ops-ne-pas-garder';
const INTAKE = 'test-intake-ne-pas-garder';
const VERIFY = 'test-verify-ne-pas-garder';
const LIVREE = 'test-livree-ne-pas-garder';
const PRIVE = 'private, no-store';

const index = readFileSync('worker/index.ts', 'utf8');
const debut = index.indexOf('const ROUTES: ReadonlySet<string> = new Set([');
const ROUTES = [...index.slice(debut, index.indexOf(']);', debut)).replace(/\/\/.*$/gm, '').matchAll(/'([^']*)'/g)].map((m) => m[1]!);

let mf: Miniflare;
let dir: string;
let codeRider = '';

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'logistics-ne-pas-garder-'));
  mf = new Miniflare({
    modules: true,
    scriptPath: SCRIPT,
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: dir,
    bindings: {
      SERA_OPS_SECRET: OPS,
      SERA_INTAKE_SECRET: INTAKE,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_COURSE_LIVREE_SECRET: LIVREE,
      SERA_CONSOLE_ORIGIN: 'https://console.example',
    },
  });
  const appel = (path: string, body: unknown) =>
    mf.dispatchFetch(`http://logistics${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${OPS}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  await (await appel('/ops/riders', { riderId: 'rider-npg', displayName: 'rider-npg', phoneAlias: 'rider-npg' })).text();
  await (await appel('/ops/riders/certify', { riderId: 'rider-npg', certified: true })).text();
  codeRider = ((await (await appel('/ops/rider-code/mint', { riderId: 'rider-npg' })).json()) as { code: string }).code;
}, 60_000);

afterAll(async () => {
  await mf?.dispose();
  rmSync(dir, { recursive: true, force: true });
});

async function entete(path: string, method: string, key?: string): Promise<{ status: number; cache: string | null }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Origin: 'https://console.example' };
  if (key !== undefined) headers['Authorization'] = `Bearer ${key}`;
  if (method === 'OPTIONS') headers['Access-Control-Request-Method'] = 'POST';
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
    method,
    headers,
    ...(method === 'POST' ? { body: '{}' } : {}),
  });
  await res.arrayBuffer();
  return { status: res.status, cache: res.headers.get('Cache-Control') };
}

describe('every answer of the logistics Worker but /health says « do not keep »', () => {
  it('every named path and one unnamed, with no key and each key, by GET, POST and the preflight', async () => {
    expect(ROUTES.length).toBeGreaterThan(40);
    const cles = [undefined, OPS, INTAKE, VERIFY, LIVREE, codeRider];
    const manquants: string[] = [];
    let lus = 0;
    for (const path of [...ROUTES.filter((r) => r !== '/health'), '/pas-une-route']) {
      for (const method of ['GET', 'POST', 'OPTIONS']) {
        for (const key of method === 'OPTIONS' ? [undefined] : cles) {
          const r = await entete(path, method, key);
          lus += 1;
          if (r.cache !== PRIVE) manquants.push(`${method} ${path} (${r.status}) -> ${r.cache}`);
        }
      }
    }
    expect(manquants).toEqual([]);
    expect(lus).toBeGreaterThan(500);
  }, 120_000);

  it('the answers that carry data: the founder’s board and the rider’s own view', async () => {
    expect(await entete('/ops/board', 'GET', OPS)).toEqual({ status: 200, cache: PRIVE });
    expect(await entete('/rider/moi', 'GET', codeRider)).toEqual({ status: 200, cache: PRIVE });
  }, 60_000);

  it('the liveness probe is left as it was', async () => {
    expect(await entete('/health', 'GET')).toEqual({ status: 200, cache: null });
  }, 60_000);

  it('/health by any other method is stamped like every other answer', async () => {
    for (const method of ['HEAD', 'POST', 'OPTIONS']) expect((await entete('/health', method)).cache, method).toBe(PRIVE);
  }, 60_000);
});
