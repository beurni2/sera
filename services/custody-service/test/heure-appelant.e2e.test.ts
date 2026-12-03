import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { objetCustody } from './objet-custody';

/**
 * ═══ A FACT DATED IN THE FUTURE IS REFUSED (HEURE-SERVEUR-1) ═══
 *
 * Three custody acts keep the instant their caller sends: the founder's
 * « Colis perdu » and his unlock of a code, from his console or relayed by
 * logistics, and his return of a rescheduled course, relayed by logistics.
 * Each caller stamps its own clock, so an honest instant is « now » give or
 * take the hop. An instant further ahead than the bound a service's stated
 * time already has (five minutes, logistics' `as_of_in_future`) is refused by
 * name, 422 `at_in_future`, before anything is written; an instant within it
 * is the caller's own clock and is kept.
 *
 * Driven on the REAL bundled custody Worker (miniflare, real object storage)
 * through the founder's door and logistics' produce door; the outcome is asked
 * of the founder's reads of the file (ledger, head, events, logged acts),
 * never of the answer alone.
 */

const SCRIPT = 'dist-worker/worker.mjs';
const OPS = 'test-ops-secret-heure-appel-0001';
const PRODUCE_KEY = 'test-produce-secret-heure-appel-1';
const SHOP_ARM_KEY = 'test-shop-arm-secret-heure-appel';
const VERIFY_KEY = 'test-rider-verify-heure-appel-01';

const RIDER = 'rider-heure-appel-0001';
const RIDER_CODE = 'SR-HEURE-APPEL-PERSONAL-0001';

const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };
const T = '2026-12-01T09:00:00.000Z';
const DOOR = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR';
const MONTANT = 9_000;

type Json = Record<string, unknown>;
type Answer = { status: number; json: Json };

const dirs: string[] = [];
let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose()));
  live = [];
});
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function boot(tag: string): Miniflare {
  const dir = mkdtempSync(join(tmpdir(), `custody-heure-appel-${tag}-`));
  dirs.push(dir);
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
    },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: OPS,
      SERA_RIDER_VERIFY_SECRET: VERIFY_KEY,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SHOP_ARM_SECRET: SHOP_ARM_KEY,
      SERA_COURSE_LIVREE_SECRET: 'test-livree-heure-appel',
    },
  });
  live.push(mf);
  return mf;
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

/** An instant `minutes` ahead of this clock — the Worker's own, in the same process. */
const enAvance = (minutes: number): string => new Date(Date.now() + minutes * 60_000).toISOString();
const ANNEE_LOINTAINE = '2999-01-01T00:00:00.000Z';
const REFUSE: Answer = { status: 422, json: { ok: false, reason: 'at_in_future' } };

/** Opened through the producer doors, checked, sealed, on the road and arrived; `avecPreuve` lands her proof. */
async function enRoute(mf: Miniflare, O: string, avecPreuve = false, paymentMode: string = DOOR): Promise<void> {
  expect((await call(mf, 'POST', '/produce/order/open', PRODUCE_KEY, {
    orderId: O, taskId: `task-${O}`, packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: 'supplier-heure-appel-1', paymentMode,
  })).status).toBe(200);
  expect((await call(mf, 'POST', '/produce/secrets/arm', PRODUCE_KEY, { orderId: O, command_id: `arm-p-${O}`, kind: 'pickup_verification_code', secret: `PICKUP-${O}` })).status).toBe(200);
  expect((await call(mf, 'POST', '/produce-shop/secrets/arm', SHOP_ARM_KEY, { orderId: O, command_id: `arm-d-${O}`, kind: 'buyer_drop_code', secret: `DROP-${O}` })).status).toBe(200);
  expect((await rider(mf, '/verification', { orderId: O, command_id: `v-${O}`, presentedPickupCode: `PICKUP-${O}`, checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${O}` })).status).toBe(200);
  expect((await rider(mf, '/custody/begin', { orderId: O, command_id: `b-${O}`, custodySealId: `SEAL-${O}`, sealPhotoRefs: [] })).status).toBe(200);
  expect((await rider(mf, '/transit/depart', { orderId: O, command_id: `dep-${O}` })).status).toBe(200);
  expect((await rider(mf, '/transit/arrive', { orderId: O, command_id: `arr-${O}` })).status).toBe(200);
  if (avecPreuve) {
    expect((await rider(mf, '/delivery/evidence', { orderId: O, command_id: `e-${O}`, bundle: { taskId: `task-${O}`, packageId: `pkg-${O}`, custodySealId: `SEAL-${O}`, artifacts: [], capturedAt: T } })).status).toBe(200);
  }
}

/** Everything the founder can read of the file: ledger, head, events, the acts it logged. */
async function photo(mf: Miniflare, O: string): Promise<string> {
  const ledger = (await call(mf, 'GET', `/ops/ledger?orderId=${O}`, OPS)).json;
  const head = (await call(mf, 'GET', `/ops/ledger/verify?orderId=${O}`, OPS)).json;
  const events = (await call(mf, 'GET', `/ops/events?orderId=${O}`, OPS)).json;
  const att = (await call(mf, 'GET', `/ops/attestations?orderId=${O}`, OPS)).json;
  return JSON.stringify({ ledger, head, events, att });
}

/** Five wrong codes at her door: the buyer's code is locked. */
async function codeBloque(mf: Miniflare, O: string): Promise<void> {
  for (let i = 1; i <= 5; i += 1) await rider(mf, '/delivery/drop', { orderId: O, command_id: `faux-${i}`, dropCode: `FAUX-${i}` });
  expect((await call(mf, 'GET', `/ops/drop-code/lock?orderId=${O}`, OPS)).json).toMatchObject({ locked: true });
}

describe('« Colis perdu » keeps only an instant that is not in the future', () => {
  it('on the founder\'s door: an instant ten minutes ahead, or in a far year, is refused by name and nothing is written', async () => {
    const mf = boot('perdu-ops');
    const O = 'ord-heure-appel-perdu-ops';
    await enRoute(mf, O);
    const avant = await photo(mf, O);

    const dix = await call(mf, 'POST', '/ops/colis/perdu', OPS, { orderId: O, command_id: 'perdu-1', amount: MONTANT, at: enAvance(10) });
    const loin = await call(mf, 'POST', '/ops/colis/perdu', OPS, { orderId: O, command_id: 'perdu-2', amount: MONTANT, at: ANNEE_LOINTAINE });
    expect(JSON.parse(await photo(mf, O)), 'nothing reaches the file').toEqual(JSON.parse(avant));
    expect(dix).toEqual(REFUSE);
    expect(loin).toEqual(REFUSE);
  }, 60_000);

  it('relayed on logistics\' door: the same refusal, nothing written; an instant a minute ahead is the caller\'s own clock and is kept', async () => {
    const mf = boot('perdu-produce');
    const O = 'ord-heure-appel-perdu-produce';
    await enRoute(mf, O);
    const avant = await photo(mf, O);

    const loin = await call(mf, 'POST', '/produce/colis/perdu', PRODUCE_KEY, { orderId: O, command_id: 'perdu-1', amount: MONTANT, at: ANNEE_LOINTAINE });
    expect(JSON.parse(await photo(mf, O)), 'nothing reaches the file').toEqual(JSON.parse(avant));
    expect(loin).toEqual(REFUSE);

    expect(await call(mf, 'POST', '/produce/colis/perdu', PRODUCE_KEY, { orderId: O, command_id: 'perdu-2', amount: MONTANT, at: enAvance(1) })).toEqual({ status: 200, json: { ok: true, status: 'declare' } });
  }, 60_000);
});

describe('the unlock of her code keeps only an instant that is not in the future', () => {
  it('on the founder\'s door and on logistics\' door: refused by name, the code stays locked and nothing is written; an instant a minute ahead unlocks it', async () => {
    const mf = boot('debloque');
    const O = 'ord-heure-appel-debloque';
    await enRoute(mf, O, true, 'FULL_PREPAY');
    await codeBloque(mf, O);
    const avant = await photo(mf, O);

    const ops = await call(mf, 'POST', '/ops/drop-code/unlock', OPS, { orderId: O, command_id: 'u-1', at: enAvance(10) });
    const relai = await call(mf, 'POST', '/produce/drop-code/unlock', PRODUCE_KEY, { orderId: O, command_id: 'u-2', at: ANNEE_LOINTAINE });
    expect(JSON.parse(await photo(mf, O)), 'nothing reaches the file').toEqual(JSON.parse(avant));
    expect((await call(mf, 'GET', `/ops/drop-code/lock?orderId=${O}`, OPS)).json).toMatchObject({ locked: true });
    expect(ops).toEqual(REFUSE);
    expect(relai).toEqual(REFUSE);

    expect((await call(mf, 'POST', '/ops/drop-code/unlock', OPS, { orderId: O, command_id: 'u-3', at: enAvance(1) })).json).toEqual({ ok: true, status: 'debloque' });
  }, 60_000);
});

describe('the founder\'s return of a rescheduled course keeps only an instant that is not in the future', () => {
  it('relayed on logistics\' door: refused by name, the course stays rescheduled and nothing is written; an instant a minute ahead sends it home', async () => {
    const mf = boot('renvoi');
    const O = 'ord-heure-appel-renvoi';
    await enRoute(mf, O, true);
    expect((await rider(mf, '/door/refusal', { orderId: O, command_id: 'r-1', reasonCode: 'honest_absence' })).status).toBe(200);
    expect((await objetCustody(mf, 'POST', '/door/expire', { orderId: O, command_id: 'x-1', at: enAvance(16) })).json).toMatchObject({ ok: true, outcome: { family: 'reschedule' } });
    const avant = await photo(mf, O);

    const loin = await call(mf, 'POST', '/produce/return/apply', PRODUCE_KEY, { orderId: O, command_id: 'ra-1', at: enAvance(10) });
    expect(JSON.parse(await photo(mf, O)), 'nothing reaches the file').toEqual(JSON.parse(avant));
    expect(loin).toEqual(REFUSE);

    expect((await call(mf, 'POST', '/produce/return/apply', PRODUCE_KEY, { orderId: O, command_id: 'ra-2', at: enAvance(1) })).json).toMatchObject({ ok: true, kind: 'return_applied', outcome: { family: 'return' } });
  }, 60_000);
});

/**
 * Each of the three routes, brought to the point where the founder's act can
 * land, with the act it takes: « Colis perdu » on a parcel on the road, the
 * unlock on a locked code, the return on a rescheduled course.
 */
const ROUTES: readonly { nom: string; prepare: (mf: Miniflare, O: string) => Promise<void>; acte: (mf: Miniflare, O: string, id: string, at: string) => Promise<Answer> }[] = [
  {
    nom: '« Colis perdu »',
    prepare: (mf, O) => enRoute(mf, O),
    acte: (mf, O, id, at) => call(mf, 'POST', '/produce/colis/perdu', PRODUCE_KEY, { orderId: O, command_id: id, amount: MONTANT, at }),
  },
  {
    nom: 'the unlock of her code',
    prepare: async (mf, O) => {
      await enRoute(mf, O, true, 'FULL_PREPAY');
      await codeBloque(mf, O);
    },
    acte: (mf, O, id, at) => call(mf, 'POST', '/produce/drop-code/unlock', PRODUCE_KEY, { orderId: O, command_id: id, at }),
  },
  {
    nom: 'the founder\'s return',
    prepare: async (mf, O) => {
      await enRoute(mf, O, true);
      expect((await rider(mf, '/door/refusal', { orderId: O, command_id: 'r-1', reasonCode: 'honest_absence' })).status).toBe(200);
      expect((await objetCustody(mf, 'POST', '/door/expire', { orderId: O, command_id: 'x-1', at: enAvance(16) })).json).toMatchObject({ ok: true, outcome: { family: 'reschedule' } });
    },
    acte: (mf, O, id, at) => call(mf, 'POST', '/produce/return/apply', PRODUCE_KEY, { orderId: O, command_id: id, at }),
  },
];

describe('the bound is five minutes, logistics\' own', () => {
  ROUTES.forEach((route, i) => {
    it(`${route.nom}: six minutes ahead is refused by name and nothing is written; four minutes ahead is kept`, async () => {
      const mf = boot(`borne-${i}`);
      const O = `ord-heure-appel-borne-${i}`;
      await route.prepare(mf, O);
      const avant = await photo(mf, O);

      expect(await route.acte(mf, O, 'six', enAvance(6))).toEqual(REFUSE);
      expect(JSON.parse(await photo(mf, O)), 'nothing reaches the file').toEqual(JSON.parse(avant));
      const quatre = await route.acte(mf, O, 'quatre', enAvance(4));
      expect(quatre.status, JSON.stringify(quatre.json)).toBe(200);
      expect(quatre.json).toMatchObject({ ok: true });
    }, 60_000);
  });

  it('custody\'s bound is the same number as the one logistics keeps on a stated time', () => {
    const borne = (file: string, name: string): number => {
      const m = readFileSync(file, 'utf8').match(new RegExp(`const ${name} = ([0-9_ *]+);`));
      expect(m, `${name} in ${file}`).not.toBeNull();
      return m![1]!.split('*').map((x) => Number(x.trim().replace(/_/g, ''))).reduce((a, b) => a * b, 1);
    };
    const custody = borne('worker/custody-do.ts', 'AT_MAX_AHEAD_MS');
    expect(Number.isSafeInteger(custody)).toBe(true);
    expect(custody).toBe(borne('../logistics-service/worker/logistics-do.ts', 'AS_OF_MAX_AHEAD_MS'));
  });
});

describe('an act already on record, sent again under its own id, answers its record whatever instant it now carries', () => {
  ROUTES.forEach((route, i) => {
    it(`${route.nom}: recorded four minutes ahead, the same id ten minutes ahead answers what was recorded and writes nothing; a fresh id ten minutes ahead is still refused`, async () => {
      const mf = boot(`redit-${i}`);
      const O = `ord-heure-appel-redit-${i}`;
      await route.prepare(mf, O);
      const premier = await route.acte(mf, O, 'acte-1', enAvance(4));
      expect(premier.status, JSON.stringify(premier.json)).toBe(200);
      const avant = await photo(mf, O);

      expect(await route.acte(mf, O, 'acte-1', enAvance(10))).toEqual({ status: 200, json: { ...premier.json, duplicate: true } });
      expect(JSON.parse(await photo(mf, O)), 'nothing new is written').toEqual(JSON.parse(avant));
      expect(await route.acte(mf, O, 'acte-2', enAvance(10))).toEqual(REFUSE);
      expect(JSON.parse(await photo(mf, O)), 'nothing reaches the file').toEqual(JSON.parse(avant));
    }, 60_000);
  });
});
