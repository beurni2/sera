import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterAll, afterEach, describe, expect, it } from 'vitest';

/**
 * ═══ THE OBJECT KEEPS ITS OWN HOLDER RULE, BENEATH THE ROUTER'S ═══
 *
 * The router asks logistics whether a rider holds the order's accepted course
 * before any rider act reaches the custody object. The object keeps its own
 * rule as well, on what its ledger says, so the two never have to agree by
 * luck:
 *
 *   · the road's « already left » / « already arrived » answer, and the
 *     message to Shop+ it re-arms, belong to the road's courier alone —
 *     anyone else is refused by name, and nothing is sent for him;
 *   · a seal refused because another rider checked the parcel says so by
 *     name, without naming that rider to whoever asked.
 *
 * Each act is sent to the REAL bundled custody Worker's object (miniflare,
 * real storage) as the router builds it for a rider logistics vouched for:
 * the order's name in `X-Custody-Object`, his id in `X-Rider-Authenticated`
 * (worker/index.ts, the object request). The holder's own acts go through the
 * real rider door. What was sent is asked of the Shop+ stand-in, and the file
 * of the founder's reads — never of the answer alone.
 */

const SCRIPT = 'dist-worker/worker.mjs';
const OPS = 'test-ops-secret-main-colis-0001';
const PRODUCE_KEY = 'test-produce-secret-main-colis-01';
const SHOP_ARM_KEY = 'test-shop-arm-secret-main-colis-1';
const VERIFY_KEY = 'test-rider-verify-main-colis-0001';
const SHOP_WIRE_KEY = 'test-progress-main-colis-0001';

const RIDER = 'rider-main-colis-0001';
const RIDER_CODE = 'SR-MAIN-COLIS-PERSONAL-0001';
const AUTRE = 'rider-main-colis-0002';

const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };

type Json = Record<string, unknown>;
type Answer = { status: number; json: Json };
/** What Shop+'s transit door received. */
type Boite = { transit: { stage: string; orderId: string }[] };

const dirs: string[] = [];
let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose()));
  live = [];
});
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function freshDir(tag: string): string {
  const dir = mkdtempSync(join(tmpdir(), `custody-main-colis-${tag}-`));
  dirs.push(dir);
  return dir;
}

/** `boite` given: Shop+'s transit door is wired and records what it receives; absent, the message rests unsent. */
function boot(dir: string, boite?: Boite): Miniflare {
  const mf = new Miniflare({
    modules: true,
    scriptPath: SCRIPT,
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: dir,
    serviceBindings: {
      LOGISTICS: async (request: Request) => {
        if (new URL(request.url).pathname !== '/verify/rider-code') return Response.json({ ok: true });
        if (request.headers.get('Authorization') !== `Bearer ${VERIFY_KEY}`) return Response.json({ error: 'unauthorized' }, { status: 401 });
        const body = (await request.json().catch(() => null)) as Json | null;
        if (String(body?.['code'] ?? '') !== RIDER_CODE) return Response.json({ error: 'unauthorized' }, { status: 401 });
        return Response.json(body?.['orderId'] === undefined ? { ok: true, riderId: RIDER } : { ok: true, riderId: RIDER, courseAcceptee: true });
      },
      ...(boite !== undefined
        ? {
            SHOP_PROGRESS: async (request: Request) => {
              if (request.headers.get('Authorization') !== `Bearer ${SHOP_WIRE_KEY}`) return Response.json({ error: 'unauthorized' }, { status: 401 });
              const body = (await request.json().catch(() => ({}))) as Json;
              if (new URL(request.url).pathname === '/fulfillment/transit') boite.transit.push({ stage: String(body['stage']), orderId: String(body['orderId']) });
              return Response.json({ ok: true, status: 'recorded' });
            },
          }
        : {}),
    },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: OPS,
      SERA_RIDER_VERIFY_SECRET: VERIFY_KEY,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SHOP_ARM_SECRET: SHOP_ARM_KEY,
      SERA_COURSE_LIVREE_SECRET: 'test-livree-main-colis',
      ...(boite !== undefined ? { SHOP_PROGRESS_SECRET: SHOP_WIRE_KEY } : {}),
    },
  });
  live.push(mf);
  return mf;
}

async function stop(mf: Miniflare): Promise<void> {
  live.splice(live.indexOf(mf), 1);
  await mf.dispose();
}

async function call(mf: Miniflare, method: string, path: string, auth: string, body?: unknown): Promise<Answer> {
  const res = await mf.dispatchFetch(`http://custody${path}`, {
    method,
    headers: { Authorization: `Bearer ${auth}`, 'Content-Type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: Json = {};
  try { json = JSON.parse(text) as Json; } catch { json = { __raw: text.slice(0, 200) }; }
  return { status: res.status, json };
}
const rider = (mf: Miniflare, path: string, body: Json) => call(mf, 'POST', `/rider${path}`, RIDER_CODE, body);

/** The object request the router builds for a rider logistics vouched for: the order's name, and his id. */
async function acteDuLivreur(mf: Miniflare, path: string, body: Json, riderId: string): Promise<Answer> {
  const orderId = body['orderId'] as string;
  const ns = await mf.getDurableObjectNamespace('CUSTODY');
  const res = await ns.get(ns.idFromName(orderId)).fetch(`https://custody${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Custody-Object': orderId, 'X-Rider-Authenticated': riderId },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json: Json = {};
  try { json = JSON.parse(text) as Json; } catch { json = { __raw: text.slice(0, 200) }; }
  return { status: res.status, json };
}

const attendre = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(what: string, ok: () => boolean, ms = 10_000): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (ok()) return;
    await attendre(100);
  }
  throw new Error(`${what} never happened`);
}

/** Opened through the producer doors, both machine codes armed. */
async function ouvert(mf: Miniflare, O: string): Promise<void> {
  expect((await call(mf, 'POST', '/produce/order/open', PRODUCE_KEY, {
    orderId: O, taskId: `task-${O}`, packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: 'supplier-main-colis-1', paymentMode: 'FULL_PREPAY',
  })).status).toBe(200);
  expect((await call(mf, 'POST', '/produce/secrets/arm', PRODUCE_KEY, { orderId: O, command_id: `arm-p-${O}`, kind: 'pickup_verification_code', secret: `PICKUP-${O}` })).status).toBe(200);
  expect((await call(mf, 'POST', '/produce-shop/secrets/arm', SHOP_ARM_KEY, { orderId: O, command_id: `arm-d-${O}`, kind: 'buyer_drop_code', secret: `DROP-${O}` })).status).toBe(200);
}
const verifie = (mf: Miniflare, O: string) =>
  rider(mf, '/verification', { orderId: O, command_id: `v-${O}`, presentedPickupCode: `PICKUP-${O}`, checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${O}` });

/** The founder's reads of the file: ledger, head, events, the acts it logged. */
async function photo(mf: Miniflare, O: string): Promise<string> {
  const ledger = (await call(mf, 'GET', `/ops/ledger?orderId=${O}`, OPS)).json;
  const head = (await call(mf, 'GET', `/ops/ledger/verify?orderId=${O}`, OPS)).json;
  const events = (await call(mf, 'GET', `/ops/events?orderId=${O}`, OPS)).json;
  const att = (await call(mf, 'GET', `/ops/attestations?orderId=${O}`, OPS)).json;
  return JSON.stringify({ ledger, head, events, att });
}

describe('the road\'s « already » answers belong to the road\'s courier', () => {
  it('after the departure: another rider is refused by name and nothing is sent for him; the courier\'s own re-tap still answers « already left » and sends the message', async () => {
    const dir = freshDir('depart');
    const O = 'ord-main-colis-depart';
    let mf = boot(dir);
    await ouvert(mf, O);
    expect((await verifie(mf, O)).status).toBe(200);
    expect((await rider(mf, '/custody/begin', { orderId: O, command_id: `b-${O}`, custodySealId: `SEAL-${O}`, sealPhotoRefs: [] })).status).toBe(200);
    const dep = await rider(mf, '/transit/depart', { orderId: O, command_id: `dep-${O}` });
    expect(dep.json).toMatchObject({ ok: true, status: 'departed' });
    // The message to Shop+ rests unsent: its door is not wired yet.
    await attendre(1_500);
    await stop(mf);

    const boite: Boite = { transit: [] };
    mf = boot(dir, boite);
    const avant = await photo(mf, O);
    const autre = await acteDuLivreur(mf, '/transit/depart', { orderId: O, command_id: `dep-autre-${O}` }, AUTRE);
    await attendre(1_500);
    expect(boite.transit, 'nothing is sent for another rider').toEqual([]);
    expect(await photo(mf, O)).toBe(avant);
    expect(autre).toEqual({ status: 409, json: { ok: false, reason: 'not_the_custodian' } });

    const encore = await rider(mf, '/transit/depart', { orderId: O, command_id: `dep-encore-${O}` });
    expect(encore.json).toEqual({ ok: true, status: 'deja', at: dep.json['at'] });
    await waitFor('the courier\'s re-tap sends the departure', () => boite.transit.some((t) => t.stage === 'en_route'));
  }, 60_000);

  it('after the arrival: another rider is refused by name and nothing is sent for him; the courier\'s own re-tap still answers « already arrived » and sends the message', async () => {
    const dir = freshDir('arrive');
    const O = 'ord-main-colis-arrive';
    let mf = boot(dir);
    await ouvert(mf, O);
    expect((await verifie(mf, O)).status).toBe(200);
    expect((await rider(mf, '/custody/begin', { orderId: O, command_id: `b-${O}`, custodySealId: `SEAL-${O}`, sealPhotoRefs: [] })).status).toBe(200);
    expect((await rider(mf, '/transit/depart', { orderId: O, command_id: `dep-${O}` })).status).toBe(200);
    const arr = await rider(mf, '/transit/arrive', { orderId: O, command_id: `arr-${O}` });
    expect(arr.json).toMatchObject({ ok: true, status: 'arrived' });
    await attendre(1_500);
    await stop(mf);

    const boite: Boite = { transit: [] };
    mf = boot(dir, boite);
    const avant = await photo(mf, O);
    const autre = await acteDuLivreur(mf, '/transit/arrive', { orderId: O, command_id: `arr-autre-${O}` }, AUTRE);
    await attendre(1_500);
    expect(boite.transit, 'nothing is sent for another rider').toEqual([]);
    expect(await photo(mf, O)).toBe(avant);
    expect(autre).toEqual({ status: 409, json: { ok: false, reason: 'not_the_custodian' } });

    const encore = await rider(mf, '/transit/arrive', { orderId: O, command_id: `arr-encore-${O}` });
    expect(encore.json).toEqual({ ok: true, status: 'deja', at: arr.json['at'] });
    await waitFor('the courier\'s re-tap sends the arrival', () => boite.transit.some((t) => t.stage === 'arrivee'));
  }, 60_000);
});

describe('a seal refused because another rider checked the parcel names nobody', () => {
  it('another rider\'s seal after the courier\'s check: refused by name, no rider named, nothing written; the courier then seals', async () => {
    const mf = boot(freshDir('sceau'));
    const O = 'ord-main-colis-sceau';
    await ouvert(mf, O);
    expect((await verifie(mf, O)).status).toBe(200);
    const avant = await photo(mf, O);

    const autre = await acteDuLivreur(mf, '/custody/begin', { orderId: O, command_id: `b-autre-${O}`, custodySealId: `SEAL-${O}`, sealPhotoRefs: [] }, AUTRE);
    expect(autre).toEqual({ status: 409, json: { ok: false, reason: 'rider_did_not_verify_this_pickup' } });
    expect(await photo(mf, O)).toBe(avant);

    expect((await rider(mf, '/custody/begin', { orderId: O, command_id: `b-${O}`, custodySealId: `SEAL-${O}`, sealPhotoRefs: [] })).json).toMatchObject({ ok: true });
  }, 60_000);
});
