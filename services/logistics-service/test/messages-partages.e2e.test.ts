import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CodeCheckAnswerV1Schema,
  CodeCheckAskV1Schema,
  FundingMessageV1Schema,
  ReadinessMessageV1Schema,
  ReturnCheckAnswerV1Schema,
} from '@platform/contracts';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { createManualConnectivity } from '../../../apps/rider-app/src/offline/connectivity';
import { httpShiftActs } from '../../../apps/rider-app/src/net/shift-acts';
import { httpRiderSession } from '../../../apps/rider-app/src/net/httpRiderSession';
import { objetCustody } from './objet-custody';

/**
 * ═══ MESSAGES-PARTAGES-1 — logistics' messages with Shop+ and Boutik+, in
 *     the canon's shapes, at both ends ═══
 *
 * Canon 3.30.0 gives each door message between the apps ONE strict shape
 * (`shapes/door-messages.ts`). Execution Contract §3: « Producer/consumer
 * conformance tests run in CI. » This file drives the REAL logistics Worker
 * bundle and, where a course needs one, the REAL custody Worker bundle behind
 * its service binding (retour-vivant.e2e's pattern: no stand-in at all):
 *
 *   · READ — `/intake/funding` (Shop+) and `/intake/readiness` (Boutik+) read
 *     the canon messages; a field the shape does not name, and the spellings
 *     no app sends (`unfunded`, `ready: false`, `stale`, a mode the canon does
 *     not know, a padded id), are refused with the door's own 400 and that
 *     field. The founder's « à préparer » list is the book: a refused fact
 *     puts nothing on it.
 *   · READ — `/intake/ramassage/verify` and `/intake/retour/verify` (Boutik+)
 *     read the canon ask; a refused ask confirms nothing, asked of the rider's
 *     own `/rider/moi`.
 *   · SENT — the ramassage door answers the canon `CodeCheckAnswerV1`, the
 *     return door the canon `ReturnCheckAnswerV1` (canon 3.31.0), both verdicts.
 *   · KEPT — every hand check still answers first, exactly as before.
 */

const OPS = 'test-ops-messages-partages';
const INTAKE = 'test-intake-messages-partages';
const VERIFY = 'test-verify-messages-partages';
const CUSTODY_OPS = 'test-custody-ops-messages-partages';
const PRODUCE_KEY = 'test-produce-key-messages-partages';
const SHOP_ARM_KEY = 'test-shop-arm-key-messages-partages';
const LIVREE_KEY = 'test-course-livree-key-messages-partages';
const SUPPLIER = 'supplier-mp-logistique-1';

const CUSTODY_SCRIPT = join(import.meta.dirname, '..', '..', 'custody-service', 'dist-worker', 'worker.mjs');

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose()));
  live = [];
});

interface Hold {
  custody?: Miniflare;
  logistics?: Miniflare;
}

function spawnCustody(hold: Hold): Miniflare {
  const mf = new Miniflare({
    modules: [{ type: 'ESModule', path: 'custody-worker.mjs', contents: readFileSync(CUSTODY_SCRIPT, 'utf8') }],
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'mp-custody-')),
    serviceBindings: {
      LOGISTICS: (request: Request) => hold.logistics!.dispatchFetch(request.url, request as never) as never,
    },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: CUSTODY_OPS,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SHOP_ARM_SECRET: SHOP_ARM_KEY,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
    },
  });
  live.push(mf);
  hold.custody = mf;
  return mf;
}

function spawnLogistics(hold: Hold): Miniflare {
  const mf = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'mp-logistics-')),
    serviceBindings: {
      CUSTODY: (request: Request) => hold.custody!.dispatchFetch(request.url, request as never) as never,
    },
    bindings: {
      SERA_OPS_SECRET: OPS,
      SERA_INTAKE_SECRET: INTAKE,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
    },
  });
  live.push(mf);
  hold.logistics = mf;
  return mf;
}

type Json = Record<string, unknown>;

async function porte(mf: Miniflare, path: string, key: string, body: unknown): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

async function ops(mf: Miniflare, path: string, body?: unknown): Promise<Json> {
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${OPS}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return (await res.json()) as Json;
}

/** The founder's « à préparer » list: the orders the book holds as paid AND ready. */
async function aPreparer(mf: Miniflare): Promise<string[]> {
  return ((await ops(mf, '/ops/a-preparer'))['attente'] as { orderId: string }[]).map((l) => l.orderId);
}

async function riderCustody(mf: Miniflare, path: string, code: string, body: unknown): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://custody${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${code}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

function appPorts(mf: Miniflare) {
  const fetchFn = ((url: string, init?: RequestInit) => mf.dispatchFetch(url, init as never)) as never;
  const net = createManualConnectivity('online');
  return { acts: httpShiftActs('http://logistics', net, fetchFn), session: httpRiderSession('http://logistics', net, fetchFn) };
}

const T = '2026-11-28T09:00:00.000Z';
const AVANT = '2026-11-28T08:00:00.000Z';
const LOC = { zone: 'Zogona, Ouagadougou', landmark: "À l'échangeur", directions: '', maskedRelay: '' };
const WIN = { start: T, end: '2026-11-28T16:00:00.000Z' };
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };
const DOOR = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR';

/** Shop+'s funding message and Boutik+'s readiness message, built through the canon shapes. */
const fonds = (orderId: string, over: Json = {}) =>
  FundingMessageV1Schema.parse({ orderId, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T, ...over });
const pret = (orderId: string, over: Json = {}) => ReadinessMessageV1Schema.parse({ orderId, ready: true, asOf: T, ...over });

const refuse = (field: string): Json => ({ ok: false, reason: 'malformed', field });

/** `/rider/moi`, raw off the wire — the rider's own view of the course. */
async function moiAssignment(mf: Miniflare, code: string): Promise<Json> {
  const res = await mf.dispatchFetch('http://logistics/rider/moi', { headers: { Authorization: `Bearer ${code}` } });
  expect(res.status).toBe(200);
  return ((await res.json()) as { rider: { assignment: Json } }).rider.assignment;
}

async function attendreMoi(mf: Miniflare, code: string, done: (a: Json) => boolean, why: string): Promise<Json> {
  let a: Json = {};
  for (let i = 0; i < 80; i += 1) {
    a = await moiAssignment(mf, code);
    if (done(a)) return a;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`${why} — last /rider/moi: ${JSON.stringify(a)}`);
}

/** Paid at the door, ready, composed, assigned and ACCEPTED — the supplier has not yet confirmed the rider's code. */
async function courseAcceptee(mf: Miniflare, orderId: string, riderId: string, prefix: string): Promise<string> {
  expect((await porte(mf, '/intake/funding', INTAKE, fonds(orderId, { paymentMode: DOOR }))).status).toBe(200);
  expect((await porte(mf, '/intake/readiness', INTAKE, pret(orderId, { supplierRef: SUPPLIER }))).status).toBe(200);
  const composed = await ops(mf, '/ops/task', { command_id: `${prefix}-t`, orderId, location: LOC, window: WIN });
  expect(composed['ok'], JSON.stringify(composed)).toBe(true);
  await ops(mf, '/ops/riders', { riderId, displayName: riderId, phoneAlias: prefix });
  await ops(mf, '/ops/riders/certify', { riderId, certified: true });
  const code = (await ops(mf, '/ops/rider-code/mint', { riderId }))['code'] as string;
  const { acts } = appPorts(mf);
  await acts.ackPrivacy(code);
  const shift = await acts.startShift(code);
  expect(shift.ok, JSON.stringify(shift)).toBe(true);
  const granted = await ops(mf, '/ops/assign', { command_id: `${prefix}-a`, taskId: composed['taskId'], riderId });
  expect(granted['ok'], JSON.stringify(granted)).toBe(true);
  const assignmentId = (granted['assignment'] as Json)['assignmentId'] as string;
  const accepted = await acts.accepterCourse(code, assignmentId);
  expect(accepted.ok, JSON.stringify(accepted)).toBe(true);
  return code;
}

/** Both verdicts of a code check: each must be exactly the canon answer. */
function estLaReponseCanon(json: Json, verdict: 'confirme' | 'non_confirme'): void {
  const lu = CodeCheckAnswerV1Schema.safeParse(json);
  expect(lu.success, JSON.stringify(json)).toBe(true);
  expect(json).toEqual({ ok: true, verdict });
}

/* ═══════════════════════ the two intake doors ═══════════════════════ */

describe('Shop+ funding at /intake/funding — read in the canon shape', () => {
  it('the canon message is applied; one field the shape does not name is refused by name, and the order stays off the list until the canon message comes', async () => {
    const mf = spawnLogistics({});
    const O1 = 'ord-mp-fonds-1';
    const O2 = 'ord-mp-fonds-2';
    expect((await porte(mf, '/intake/funding', INTAKE, fonds(O1))).json).toEqual({ ok: true, orderId: O1, applied: true });
    expect((await porte(mf, '/intake/readiness', INTAKE, pret(O1))).json).toEqual({ ok: true, orderId: O1, applied: true });
    expect(await aPreparer(mf)).toContain(O1);

    const inconnu = await porte(mf, '/intake/funding', INTAKE, { ...fonds(O2), montant: 11_500 });
    expect(inconnu.status).toBe(400);
    expect(inconnu.json).toEqual(refuse('montant'));
    expect((await porte(mf, '/intake/readiness', INTAKE, pret(O2))).status).toBe(200);
    expect(await aPreparer(mf), 'a refused fact puts nothing on the list').not.toContain(O2);

    expect((await porte(mf, '/intake/funding', INTAKE, fonds(O2))).json).toEqual({ ok: true, orderId: O2, applied: true });
    expect(await aPreparer(mf)).toContain(O2);
  }, 60_000);

  it('the spellings no app sends are refused by name: unfunded, stale, a mode the canon does not know, a padded order id', async () => {
    const mf = spawnLogistics({});
    const O = 'ord-mp-fonds-epel';
    for (const [over, field] of [
      [{ status: 'unfunded' }, 'status'],
      [{ stale: false }, 'stale'],
      [{ paymentMode: 'CASH_ON_DOOR' }, 'paymentMode'],
      [{ orderId: ` ${O} ` }, 'orderId'],
    ] as const) {
      const r = await porte(mf, '/intake/funding', INTAKE, { ...fonds(O), ...over });
      expect(r.status, field).toBe(400);
      expect(r.json, field).toEqual(refuse(field));
    }
    expect((await porte(mf, '/intake/readiness', INTAKE, pret(O))).status).toBe(200);
    expect(await aPreparer(mf), 'none of the four refused facts was stored').not.toContain(O);
  }, 60_000);

  it('a canon message with its package is applied; a package that does not list the order still answers package_malformed', async () => {
    const mf = spawnLogistics({});
    const A = 'ord-mp-colis-a';
    const B = 'ord-mp-colis-b';
    const colis = { packageId: 'pkg-mp-colis-1', orderIds: [A, B] };
    expect((await porte(mf, '/intake/funding', INTAKE, fonds(A, { package: colis }))).json).toEqual({ ok: true, orderId: A, applied: true });
    const etranger = await porte(mf, '/intake/funding', INTAKE, { ...fonds('ord-mp-colis-c'), package: colis });
    expect(etranger.status).toBe(400);
    expect(etranger.json).toEqual({ ok: false, reason: 'package_malformed' });
  }, 60_000);
});

describe('Boutik+ readiness at /intake/readiness — read in the canon shape', () => {
  it('the canon message is applied with and without the supplier; a field the shape does not name, ready:false, stale and a padded supplier are refused by name', async () => {
    const mf = spawnLogistics({});
    expect((await porte(mf, '/intake/readiness', INTAKE, pret('ord-mp-pret-1'))).json).toEqual({ ok: true, orderId: 'ord-mp-pret-1', applied: true });
    expect((await porte(mf, '/intake/readiness', INTAKE, pret('ord-mp-pret-2', { supplierRef: SUPPLIER }))).json)
      .toEqual({ ok: true, orderId: 'ord-mp-pret-2', applied: true });

    const O = 'ord-mp-pret-3';
    for (const [over, field] of [
      [{ photoRef: 'media/colis.jpg' }, 'photoRef'],
      [{ ready: false }, 'ready'],
      [{ stale: false }, 'stale'],
      [{ supplierRef: ` ${SUPPLIER} ` }, 'supplierRef'],
    ] as const) {
      const r = await porte(mf, '/intake/readiness', INTAKE, { ...pret(O), ...over });
      expect(r.status, field).toBe(400);
      expect(r.json, field).toEqual(refuse(field));
    }
    expect((await porte(mf, '/intake/funding', INTAKE, fonds(O))).status).toBe(200);
    expect(await aPreparer(mf), 'none of the four refused facts was stored').not.toContain(O);
  }, 60_000);

  it('a supplier number is letters, digits and dashes: a space, an underscore, an accent, an apostrophe or a 257th character is refused by name and nothing is stored; F-0012 reaches custody exactly as sent', async () => {
    const hold: Hold = {};
    const custody = spawnCustody(hold);
    const mf = spawnLogistics(hold);
    const O = 'ord-mp-numero-1';
    for (const [quoi, numero] of [
      ['a space', 'F 0012'],
      ['an underscore', 'F_0012'],
      ['an accent', 'F-0012é'],
      ['an apostrophe', "F-0012'"],
      ['a 257th character', `F-${'0'.repeat(255)}`],
    ] as const) {
      const r = await porte(mf, '/intake/readiness', INTAKE, { ...pret(O), supplierRef: numero });
      expect(r.status, quoi).toBe(400);
      expect(r.json, quoi).toEqual(refuse('supplierRef'));
    }
    expect((await porte(mf, '/intake/funding', INTAKE, fonds(O))).status).toBe(200);
    expect(await aPreparer(mf), 'none of the five refused numbers was stored').not.toContain(O);
    expect((await porte(mf, '/intake/readiness', INTAKE, pret('ord-mp-numero-2', { supplierRef: `F-${'0'.repeat(254)}` }))).json, '256 characters')
      .toEqual({ ok: true, orderId: 'ord-mp-numero-2', applied: true });

    expect((await porte(mf, '/intake/readiness', INTAKE, pret(O, { supplierRef: 'F-0012' }))).json).toEqual({ ok: true, orderId: O, applied: true });
    const composed = await ops(mf, '/ops/task', { command_id: 'num-t', orderId: O, location: LOC, window: WIN });
    expect(composed['ok'], JSON.stringify(composed)).toBe(true);
    const riderId = 'rider-mp-numero';
    await ops(mf, '/ops/riders', { riderId, displayName: riderId, phoneAlias: 'num' });
    await ops(mf, '/ops/riders/certify', { riderId, certified: true });
    const code = (await ops(mf, '/ops/rider-code/mint', { riderId }))['code'] as string;
    const { acts } = appPorts(mf);
    await acts.ackPrivacy(code);
    expect((await acts.startShift(code)).ok).toBe(true);
    const granted = await ops(mf, '/ops/assign', { command_id: 'num-a', taskId: composed['taskId'], riderId });
    expect(granted['ok'], JSON.stringify(granted)).toBe(true);
    let ouvert = 0;
    for (let i = 0; i < 80 && ouvert !== 200; i += 1) {
      const lu = await custody.dispatchFetch(`http://custody/ops/ledger?orderId=${O}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
      await lu.arrayBuffer();
      ouvert = lu.status;
      if (ouvert !== 200) await new Promise((r) => setTimeout(r, 250));
    }
    expect(ouvert, 'custody opened the order’s file').toBe(200);
    // Custody keeps the first chain it was told; a re-open says whether this is it.
    const chaine = { orderId: O, taskId: composed['taskId'], packageId: `pkg-${O}`, correlationId: `corr-${O}`, paymentMode: 'FULL_PREPAY' };
    expect((await objetCustody(custody, 'POST', '/order/open', { ...chaine, supplierId: 'F-0012' })).json, 'the number custody holds').toMatchObject({ status: 'already_open' });
    expect((await objetCustody(custody, 'POST', '/order/open', { ...chaine, supplierId: 'f-0012' })).json).toEqual({ ok: false, reason: 'chain_already_open_with_other_ids' });
  }, 90_000);
});

describe('the hand checks at both intake doors still answer first, exactly as before', () => {
  it('plain malformed (no field), as_of_in_future, older_fact_ignored', async () => {
    const mf = spawnLogistics({});
    for (const [path, body] of [
      ['/intake/funding', { ...fonds('ord-mp-main-1'), status: 'peut-être' }],
      ['/intake/funding', { ...fonds('ord-mp-main-2'), stale: 'oui' }],
      ['/intake/funding', { ...fonds('ord-mp-main-3'), asOf: 'hier' }],
      ['/intake/readiness', { ...pret('ord-mp-main-4'), asOf: 'hier' }],
      ['/intake/readiness', { ...pret('ord-mp-main-5'), supplierRef: 42 }],
      ['/intake/readiness', { ...pret('ord-mp-main-6'), ready: 'oui' }],
    ] as const) {
      const r = await porte(mf, path, INTAKE, body);
      expect(r.status, `${path} ${JSON.stringify(body)}`).toBe(400);
      expect(r.json, `${path} ${JSON.stringify(body)}`).toEqual({ ok: false, reason: 'malformed' });
    }

    const futur = await porte(mf, '/intake/funding', INTAKE, fonds('ord-mp-futur', { asOf: '2099-01-01T00:00:00.000Z' }));
    expect(futur.status).toBe(422);
    expect(futur.json).toEqual({ ok: false, reason: 'as_of_in_future' });

    expect((await porte(mf, '/intake/readiness', INTAKE, pret('ord-mp-vieux'))).status).toBe(200);
    expect((await porte(mf, '/intake/readiness', INTAKE, pret('ord-mp-vieux', { asOf: AVANT }))).json)
      .toEqual({ ok: true, orderId: 'ord-mp-vieux', applied: false, reason: 'older_fact_ignored' });
  }, 60_000);
});

/* ═══════════════════════ the supplier's two code checks ═══════════════════════ */

/** A course the rider has accepted, on both real Workers: the supplier has not yet typed his code. */
async function ramassageEnAttente(O: string, prefix: string) {
  const hold: Hold = {};
  const logistics = spawnLogistics(hold);
  const custody = spawnCustody(hold);
  const code = await courseAcceptee(logistics, O, `rider-${prefix}`, prefix);
  const avant = await moiAssignment(logistics, code);
  expect(avant).toMatchObject({ ramassageConfirmeAt: null, codeVerification: null });
  expect(typeof avant['codeRamassage']).toBe('string');
  return { logistics, custody, code, codeRamassage: avant['codeRamassage'] as string };
}

/** …then confirmed at the stall, carried to the buyer's door, validly refused (seal broken) and sent home:
 *  the rider now holds his return code and the supplier has not yet typed it. Judged by the rider's own
 *  view and custody's answers, never by a code-check answer body, so it stands apart from the answer tests. */
async function retourEnAttente(O: string, prefix: string) {
  const { logistics, custody, code, codeRamassage } = await ramassageEnAttente(O, prefix);
  const ram = await porte(logistics, '/intake/ramassage/verify', INTAKE, CodeCheckAskV1Schema.parse({ command_id: `${prefix}-ram`, orderId: O, code: codeRamassage }));
  expect(ram.status).toBe(200);
  const a = await attendreMoi(logistics, code, (x) => typeof x['codeVerification'] === 'string', 'the custody codes never reached the rider');
  const sc = a['codeScelle'] as string;
  const v = await riderCustody(custody, '/rider/verification', code, {
    orderId: O, command_id: `${prefix}-v`, presentedPickupCode: a['codeVerification'], checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${prefix}`,
  });
  expect(v.status, JSON.stringify(v.json)).toBe(200);
  const b = await riderCustody(custody, '/rider/custody/begin', code, { orderId: O, command_id: `${prefix}-b`, custodySealId: sc, sealPhotoRefs: [] });
  expect(b.status, JSON.stringify(b.json)).toBe(200);
  const chain = b.json['chain'] as Json;
  // On the road, then at her door: every door act comes after the arrival.
  for (const etape of ['depart', 'arrive'] as const) expect((await riderCustody(custody, `/rider/transit/${etape}`, code, { orderId: O, command_id: `${etape}-${O}` })).status).toBe(200);
  const e = await riderCustody(custody, '/rider/delivery/evidence', code, {
    orderId: O, command_id: `${prefix}-e`,
    bundle: { taskId: chain['task_id'], packageId: chain['package_id'], custodySealId: sc, artifacts: [], capturedAt: T },
  });
  expect(e.status, JSON.stringify(e.json)).toBe(200);
  const rejet = await riderCustody(custody, '/rider/door/inspection', code, {
    orderId: O, command_id: `${prefix}-i`, inspectionCategory: 'uncategorised_conservative',
    packageOpened: false, manufacturerSealOpened: false, custodySealIntact: false, buyerAccepts: false, refusalColumn: 'valid',
    startedAt: T, completedAt: T, evidenceBundleId: `eb-${prefix}`,
  });
  expect(rejet.json, JSON.stringify(rejet.json)).toMatchObject({ ok: true, kind: 'valid_rejection' });
  const ouvert = await riderCustody(custody, '/rider/return/open', code, { orderId: O, command_id: `${prefix}-r`, returnSealId: a['codeScelleRetour'] });
  expect(ouvert.status, JSON.stringify(ouvert.json)).toBe(200);
  const retour = await attendreMoi(logistics, code, (x) => typeof x['codeRetour'] === 'string', 'the retour-ouvert wire never reached logistics');
  expect(retour).toMatchObject({ retourConfirmeAt: null, codeRetourFournisseur: null });
  return { logistics, code, codeRetour: retour['codeRetour'] as string };
}

describe("the supplier's code checks — the ask is READ in the canon shape", () => {
  it('ramassage: an ask with a field the shape does not name, or a padded order id, is refused by name and confirms nothing; the canon ask confirms', async () => {
    const O = 'ord-mp-ramassage-lu';
    const { logistics, code, codeRamassage } = await ramassageEnAttente(O, 'mprl');
    const ask = CodeCheckAskV1Schema.parse({ command_id: 'mprl-v1', orderId: O, code: codeRamassage });

    const inconnu = await porte(logistics, '/intake/ramassage/verify', INTAKE, { ...ask, riderId: 'rider-mprl' });
    expect(inconnu.status).toBe(400);
    expect(inconnu.json).toEqual(refuse('riderId'));
    const rembourre = await porte(logistics, '/intake/ramassage/verify', INTAKE, { ...ask, orderId: ` ${O}` });
    expect(rembourre.status).toBe(400);
    expect(rembourre.json).toEqual(refuse('orderId'));
    // The rider's own view is the book: nothing was confirmed, no custody code was released.
    expect(await moiAssignment(logistics, code)).toMatchObject({ ramassageConfirmeAt: null, codeVerification: null });

    const sansCode = await porte(logistics, '/intake/ramassage/verify', INTAKE, { command_id: 'mprl-v2', orderId: O });
    expect(sansCode.status).toBe(400);
    expect(sansCode.json).toEqual({ ok: false, reason: 'malformed' });

    expect((await porte(logistics, '/intake/ramassage/verify', INTAKE, ask)).status).toBe(200);
    const apres = await moiAssignment(logistics, code);
    expect(typeof apres['ramassageConfirmeAt']).toBe('string');
    expect(typeof apres['codeVerification']).toBe('string');
  }, 120_000);

  it('retour: an ask with a field the shape does not name is refused by name, confirms nothing and releases no key; the canon ask confirms', async () => {
    const O = 'ord-mp-retour-lu';
    const { logistics, code, codeRetour } = await retourEnAttente(O, 'mptl');
    const ask = CodeCheckAskV1Schema.parse({ command_id: 'mptl-sv1', orderId: O, code: codeRetour });

    const inconnu = await porte(logistics, '/intake/retour/verify', INTAKE, { ...ask, supplierRef: SUPPLIER });
    expect(inconnu.status).toBe(400);
    expect(inconnu.json).toEqual(refuse('supplierRef'));
    // The book: nothing confirmed, the supplier's key not released onto the rider's session.
    expect(await moiAssignment(logistics, code)).toMatchObject({ retourConfirmeAt: null, codeRetourFournisseur: null });

    const sansCommande = await porte(logistics, '/intake/retour/verify', INTAKE, { orderId: O, code: codeRetour });
    expect(sansCommande.status).toBe(400);
    expect(sansCommande.json).toEqual({ ok: false, reason: 'malformed' });

    expect((await porte(logistics, '/intake/retour/verify', INTAKE, ask)).status).toBe(200);
    const apres = await moiAssignment(logistics, code);
    expect(typeof apres['retourConfirmeAt']).toBe('string');
    expect(typeof apres['codeRetourFournisseur']).toBe('string');
  }, 120_000);
});

describe("the supplier's code checks — the answer is SENT in the canon shape", () => {
  it('ramassage: both verdicts come back as exactly CodeCheckAnswerV1', async () => {
    const O = 'ord-mp-ramassage-dit';
    const { logistics, code, codeRamassage } = await ramassageEnAttente(O, 'mprd');
    const faux = await porte(logistics, '/intake/ramassage/verify', INTAKE, CodeCheckAskV1Schema.parse({ command_id: 'mprd-v1', orderId: O, code: 'ZZZ-ZZZ' }));
    expect(faux.status).toBe(200);
    estLaReponseCanon(faux.json, 'non_confirme');
    const vrai = await porte(logistics, '/intake/ramassage/verify', INTAKE, CodeCheckAskV1Schema.parse({ command_id: 'mprd-v2', orderId: O, code: codeRamassage }));
    expect(vrai.status).toBe(200);
    estLaReponseCanon(vrai.json, 'confirme');
    expect(typeof (await moiAssignment(logistics, code))['ramassageConfirmeAt']).toBe('string');
    // The shape is strict: one more field and it is no longer the answer.
    expect(CodeCheckAnswerV1Schema.safeParse({ ...vrai.json, riderId: 'x' }).success).toBe(false);
  }, 120_000);

  it('retour: both verdicts come back as exactly ReturnCheckAnswerV1', async () => {
    const O = 'ord-mp-retour-dit';
    const { logistics, code, codeRetour } = await retourEnAttente(O, 'mptd');
    const faux = await porte(logistics, '/intake/retour/verify', INTAKE, CodeCheckAskV1Schema.parse({ command_id: 'mptd-sv1', orderId: O, code: 'ZZZ-ZZZ' }));
    expect(faux.status).toBe(200);
    expect(ReturnCheckAnswerV1Schema.safeParse(faux.json).success, JSON.stringify(faux.json)).toBe(true);
    expect(faux.json).toEqual({ ok: true, verdict: 'non_confirme' });
    const vrai = await porte(logistics, '/intake/retour/verify', INTAKE, CodeCheckAskV1Schema.parse({ command_id: 'mptd-sv2', orderId: O, code: codeRetour }));
    expect(vrai.status).toBe(200);
    expect(ReturnCheckAnswerV1Schema.safeParse(vrai.json).success, JSON.stringify(vrai.json)).toBe(true);
    expect(vrai.json).toEqual({ ok: true, verdict: 'confirme', orderIds: [O] });
    expect(typeof (await moiAssignment(logistics, code))['retourConfirmeAt']).toBe('string');
    expect(ReturnCheckAnswerV1Schema.safeParse({ ...vrai.json, supplierRef: 'x' }).success).toBe(false);
  }, 120_000);
});
