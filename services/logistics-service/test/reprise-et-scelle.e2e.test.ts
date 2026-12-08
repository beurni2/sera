import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deserialize } from 'node:v8';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { objetCustody } from './objet-custody';
import { createManualConnectivity } from '../../../apps/rider-app/src/offline/connectivity';
import { httpShiftActs } from '../../../apps/rider-app/src/net/shift-acts';
import { httpRiderSession } from '../../../apps/rider-app/src/net/httpRiderSession';

/**
 * ═══ « REPRENDRE » AND THE SEAL, AT THE SAME MOMENT — BOTH REAL WORKERS ═══
 *
 * « Reprendre » asks custody before it takes a course back, and custody's
 * answer travels back over the network. If the rider checks the goods and
 * seals the parcel while that answer is on its way, the answer is already
 * old when it arrives. The founder ruled how that race ends: exactly as it
 * ends when the seal lands first — the course stays with the rider who
 * sealed, and the founder hears 409 `custody_begun`.
 *
 * And when a rider holds a parcel no course carries, the way out is the
 * assign door: the rider who holds a task's parcel may be given that task,
 * and no other rider may.
 *
 * Both Workers run their shipped bundles behind each other's bindings. The
 * bindings only HOLD one answer on its way back — custody already answered,
 * the answer is late — and never change it. The outcome is read from
 * custody's ledger, logistics' board and the rider's own session.
 */

const OPS = 'test-ops-reprise-scelle';
const INTAKE = 'test-intake-reprise-scelle';
const VERIFY = 'test-verify-reprise-scelle';
const CUSTODY_OPS = 'test-custody-ops-reprise-scelle';
const PRODUCE_KEY = 'test-produce-key-reprise-scelle';
const LIVREE_KEY = 'test-course-livree-key-reprise-scelle';
const SUPPLIER = 'supplier-reprise-scelle-1';
const CUSTODY_SCRIPT = join(import.meta.dirname, '..', '..', 'custody-service', 'dist-worker', 'worker.mjs');

type Json = Record<string, unknown>;

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose().catch(() => undefined)));
  live = [];
});

type Question = (path: string, corps: string, search: string) => boolean;

/**
 * One binding's road, passed through untouched — except that `retenir` holds
 * the NEXT answer matching its question until `lacher` (the other side has
 * already acted, its answer is late), and `retenirDemande` holds the NEXT
 * request before it reaches the other side (the message is late), as a slow
 * network does, and `couper` drops the next one. Nothing is ever changed.
 */
function route(cible: () => Miniflare) {
  const tenue = (match: Question, quoi: string) => {
    let lacher = (): void => undefined;
    const lache = new Promise<void>((r) => (lacher = r));
    let arrive = (): void => undefined;
    const arrivee = new Promise<void>((r) => (arrive = r));
    return {
      match,
      arrive: () => arrive(),
      lache,
      handle: {
        arrivee: () => Promise.race([arrivee, new Promise<never>((_, non) => setTimeout(() => non(new Error(`the held ${quoi} never came`)), 10_000))]),
        lacher: () => lacher(),
      },
    };
  };
  let reponseTenue: ReturnType<typeof tenue> | undefined;
  let demandeTenue: ReturnType<typeof tenue> | undefined;
  let coupee: Question | undefined;
  const passer = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const corps = request.method === 'GET' ? '' : await request.clone().text();
    if (coupee?.(url.pathname, corps, url.search) === true) {
      coupee = undefined;
      throw new Error('network cut');
    }
    const avant = demandeTenue;
    if (avant?.match(url.pathname, corps, url.search) === true) {
      demandeTenue = undefined;
      avant.arrive();
      await avant.lache;
    }
    const reponse = (await cible().dispatchFetch(request.url, request as never)) as unknown as Response;
    const apres = reponseTenue;
    if (apres?.match(url.pathname, corps, url.search) !== true) return reponse;
    reponseTenue = undefined;
    const texte = await reponse.text();
    apres.arrive();
    await apres.lache;
    return new Response(texte, { status: reponse.status, headers: { 'Content-Type': 'application/json' } });
  };
  const retenir = (match: Question) => {
    reponseTenue = tenue(match, 'answer');
    return reponseTenue.handle;
  };
  const retenirDemande = (match: Question) => {
    demandeTenue = tenue(match, 'request');
    return demandeTenue.handle;
  };
  /** The next request matching the question never arrives: the network fails. */
  const couper = (match: Question) => {
    coupee = match;
  };
  return { passer, retenir, retenirDemande, couper };
}

interface Banc {
  logistics: Miniflare;
  /** Logistics' object store, so a test can read a stored row. */
  dossier: string;
  custody: Miniflare;
  /** logistics → custody */
  versCustody: ReturnType<typeof route>;
  /** custody → logistics */
  versLogistique: ReturnType<typeof route>;
}

function banc(): Banc {
  const hold: { logistics?: Miniflare; custody?: Miniflare } = {};
  const versCustody = route(() => hold.custody!);
  const versLogistique = route(() => hold.logistics!);
  hold.custody = new Miniflare({
    modules: [{ type: 'ESModule', path: 'custody-worker.mjs', contents: readFileSync(CUSTODY_SCRIPT, 'utf8') }],
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'reprise-scelle-custody-')),
    serviceBindings: { LOGISTICS: versLogistique.passer as never },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: CUSTODY_OPS,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
    },
  });
  live.push(hold.custody);
  const dossier = mkdtempSync(join(tmpdir(), 'reprise-scelle-logistics-'));
  hold.logistics = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: dossier,
    serviceBindings: { CUSTODY: versCustody.passer as never },
    bindings: {
      SERA_OPS_SECRET: OPS,
      SERA_INTAKE_SECRET: INTAKE,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
    },
  });
  live.push(hold.logistics);
  return { logistics: hold.logistics, dossier, custody: hold.custody, versCustody, versLogistique };
}

async function appel(mf: Miniflare, host: string, key: string, path: string, body?: unknown): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://${host}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

const ops = (b: Banc, path: string, body?: unknown) => appel(b.logistics, 'logistics', OPS, path, body);
const intake = (b: Banc, path: string, body: unknown) => appel(b.logistics, 'logistics', INTAKE, path, body);
/** The rider's act at custody's real rider door, with his own code. */
const auGardien = (b: Banc, code: string, path: string, body: unknown) => appel(b.custody, 'custody', code, `/rider${path}`, body);

function ports(b: Banc) {
  const fetchFn = ((url: string, init?: RequestInit) => b.logistics.dispatchFetch(url, init as never)) as never;
  const net = createManualConnectivity('online');
  return { acts: httpShiftActs('http://logistics', net, fetchFn), session: httpRiderSession('http://logistics', net, fetchFn) };
}

const T = new Date().toISOString();
const LOC = { zone: 'Dapoya, Ouagadougou', landmark: 'Derrière la mosquée', directions: '', maskedRelay: '' };
const WIN = { start: T, end: '2099-01-01T00:00:00.000Z' };
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };

async function attendre<V>(lire: () => Promise<V>, fini: (v: V) => boolean, pourquoi: string): Promise<V> {
  let v = await lire();
  for (let i = 0; i < 80 && !fini(v); i += 1) {
    await new Promise((r) => setTimeout(r, 250));
    v = await lire();
  }
  if (!fini(v)) throw new Error(`${pourquoi} — last: ${JSON.stringify(v)}`);
  return v;
}

async function coursier(b: Banc, riderId: string): Promise<string> {
  await ops(b, '/ops/riders', { riderId, displayName: riderId, phoneAlias: riderId });
  await ops(b, '/ops/riders/certify', { riderId, certified: true });
  const code = (await ops(b, '/ops/rider-code/mint', { riderId })).json['code'] as string;
  const { acts } = ports(b);
  await acts.ackPrivacy(code);
  expect((await acts.startShift(code)).ok).toBe(true);
  return code;
}

async function commande(b: Banc, orderId: string): Promise<void> {
  expect((await intake(b, '/intake/funding', { orderId, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T })).status).toBe(200);
  expect((await intake(b, '/intake/readiness', { orderId, ready: true, asOf: T, supplierRef: SUPPLIER })).status).toBe(200);
}

async function tache(b: Banc, orderId: string, tag: string): Promise<string> {
  const composed = await ops(b, '/ops/task', { command_id: `t-${tag}`, orderId, location: LOC, window: WIN });
  expect(composed.json['ok'], JSON.stringify(composed.json)).toBe(true);
  return composed.json['taskId'] as string;
}

/**
 * A course given to the rider, accepted, its code confirmed at the stall, its
 * custody file open: the rider's session now carries the pickup code and the
 * seal — nothing checked, nothing sealed yet.
 */
async function courseALEtal(b: Banc, orderId: string, riderId: string, code: string, tag: string) {
  await commande(b, orderId);
  const taskId = await tache(b, orderId, tag);
  const granted = await ops(b, '/ops/assign', { command_id: `a-${tag}`, taskId, riderId });
  expect(granted.json['ok'], JSON.stringify(granted.json)).toBe(true);
  const assignmentId = (granted.json['assignment'] as Json)['assignmentId'] as string;
  expect((await ports(b).acts.accepterCourse(code, assignmentId)).ok).toBe(true);
  const avant = await ports(b).session.signIn(code);
  if (!avant.ok) throw new Error('sign-in refused');
  expect((await intake(b, '/intake/ramassage/verify', { command_id: `ram-${tag}`, orderId, code: avant.session.assignment?.codeRamassage })).json).toEqual({ ok: true, verdict: 'confirme' });
  await attendre(() => appel(b.custody, 'custody', CUSTODY_OPS, `/ops/ledger?orderId=${orderId}`), (r) => r.status === 200, 'the custody file never opened');
  const a = await attendre(
    async () => {
      const s = await ports(b).session.signIn(code);
      return s.ok ? (s.session.assignment as unknown as Json | null) : null;
    },
    (x) => typeof x?.['codeVerification'] === 'string' && typeof x?.['codeScelle'] === 'string',
    'the custody codes never reached the rider',
  );
  return { taskId, assignmentId, pickup: a!['codeVerification'] as string, scelle: a!['codeScelle'] as string };
}

const gardien = async (b: Banc, orderId: string) => (await appel(b.custody, 'custody', CUSTODY_OPS, `/ops/ledger?orderId=${orderId}`)).json['currentCustodian'];
const tableau = async (b: Banc) => (await ops(b, '/ops/board')).json['board'] as { queued: Json[]; riders: Json[]; assignments: Json[] };
const verifier = (b: Banc, code: string, orderId: string, pickup: string, tag: string) =>
  auGardien(b, code, '/verification', { orderId, command_id: `v-${tag}`, presentedPickupCode: pickup, checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${tag}` });
const sceller = (b: Banc, code: string, orderId: string, scelle: string, tag: string) =>
  auGardien(b, code, '/custody/begin', { orderId, command_id: `b-${tag}`, custodySealId: scelle, sealPhotoRefs: [] });

const ledger = async (b: Banc, orderId: string) => JSON.stringify((await appel(b.custody, 'custody', CUSTODY_OPS, `/ops/ledger?orderId=${orderId}`)).json);
const NON_ACCEPTEE = { status: 403, json: { ok: false, reason: 'rider_not_assigned' } };

/** One stored row of logistics' object, decoded from its file. */
function ligne(dossier: string, key: string): Json | undefined {
  const files: string[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.sqlite') && !p.includes('metadata')) files.push(p);
    }
  };
  walk(dossier);
  for (const file of files) {
    // The Worker keeps writing this file while the test reads it; without a
    // busy wait a read that lands on a write throws « database is locked ».
    const db = new DatabaseSync(file, { readOnly: true, timeout: 2_000 });
    try {
      const rows = db.prepare('select key, value from _cf_KV').all() as unknown as { key: Uint8Array; value: Uint8Array }[];
      for (const row of rows) {
        if (Buffer.from(row.key).toString('latin1') === key) return deserialize(Buffer.from(row.value)) as Json;
      }
    } finally {
      db.close();
    }
  }
  return undefined;
}

/** Logistics' first custody read for « Reprendre » and its second, the one asked under the mark. */
const lectureDe = (orderId: string, n: number) => {
  let lus = 0;
  return (path: string, _c: string, search: string) => path === '/produce/custodian' && search.includes(orderId) && (lus += 1) === n;
};

/** A rider who holds a parcel no course carries, as the ledger and the book then show it. */
async function colisSansCourse(tag: string) {
  const b = banc();
  const X = `rider-${tag}-x`;
  const Y = `rider-${tag}-y`;
  const codeX = await coursier(b, X);
  const codeY = await coursier(b, Y);
  const O = `ord-${tag}-1`;
  // The order went to Y first, who accepted it and had it taken back before the stall: his course, with its codes, stays in the book.
  await commande(b, O);
  const avantY = await ops(b, '/ops/assign', { command_id: `a-${tag}-y0`, taskId: await tache(b, O, `${tag}-y0`), riderId: Y });
  const courseY = (avantY.json['assignment'] as Json)['assignmentId'] as string;
  expect((await ports(b).acts.accepterCourse(codeY, courseY)).ok).toBe(true);
  expect((await ops(b, '/ops/assignment/take-back', { command_id: `tb-${tag}-y0`, assignmentId: courseY, custodyNotBegun: true })).json).toMatchObject({ ok: true });
  const { assignmentId, pickup, scelle } = await courseALEtal(b, O, X, codeX, tag);
  const premiere = b.versCustody.retenir(lectureDe(O, 1));
  const reprise = ops(b, '/ops/assignment/take-back', { command_id: `tb-${tag}`, assignmentId, custodyNotBegun: true });
  await premiere.arrivee();
  const ouiCheck = b.versLogistique.retenir((path, corps) => path === '/verify/rider-code' && corps.includes(O));
  const check = verifier(b, codeX, O, pickup, tag);
  await ouiCheck.arrivee();
  const ouiSceau = b.versLogistique.retenir((path, corps) => path === '/verify/rider-code' && corps.includes(O));
  const sceau = sceller(b, codeX, O, scelle, tag);
  await ouiSceau.arrivee();
  const rearme = b.versCustody.retenirDemande((path, corps) => path === '/produce/secrets/arm' && corps.includes(O) && corps.includes('pickup_verification_code'));
  premiere.lacher();
  // Under the mark custody still had nothing to say: « Reprendre » finishes before either act is written.
  expect((await reprise).json).toMatchObject({ ok: true, assignment: { assignmentId, status: 'taken_back_by_dispatch' } });
  ouiCheck.lacher();
  expect((await check).status).toBe(200);
  ouiSceau.lacher();
  const scelle1 = await sceau;
  expect(scelle1.status, JSON.stringify(scelle1.json)).toBe(200);
  rearme.lacher();
  expect(await gardien(b, O), 'the ledger: the parcel is his').toBe(`courier:${X}`);
  return { b, X, Y, codeX, O, scelle, chain: scelle1.json['chain'] as Json };
}

describe('« Reprendre » while the rider checks or seals: the race ends as if his act had landed first', () => {
  it('custody’s first answer to « Reprendre » is late; meanwhile the rider checks and seals → custody is asked again under the mark (a seal tried then is refused, nothing written) → the founder hears 409 custody_begun, the course is still the rider’s, nothing of it waits in the queue, and his next act on the road is accepted', async () => {
    const b = banc();
    const X = 'rider-reprise-scelle-x';
    const code = await coursier(b, X);
    const O = 'ord-reprise-scelle-1';
    const { assignmentId, taskId, pickup, scelle } = await courseALEtal(b, O, X, code, 'r1');

    // « Reprendre » asks custody; custody answers « nothing begun », and that answer is held on its way back.
    const premiere = b.versCustody.retenir(lectureDe(O, 1));
    const reprise = ops(b, '/ops/assignment/take-back', { command_id: 'tb-r1', assignmentId, custodyNotBegun: true });
    await premiere.arrivee();
    // Meanwhile, at the stall: the rider checks the goods and seals them, through custody's real rider door.
    expect((await verifier(b, code, O, pickup, 'r1')).status).toBe(200);
    expect((await sceller(b, code, O, scelle, 'r1')).status).toBe(200);
    const seconde = b.versCustody.retenir(lectureDe(O, 1));
    premiere.lacher();
    await seconde.arrivee();
    // The course is marked while custody is asked again: a seal tried now is refused at custody's door, and its ledger does not move.
    const avant = await ledger(b, O);
    expect(await sceller(b, code, O, scelle, 'r1-sous-la-marque'), 'a seal under the mark').toEqual(NON_ACCEPTEE);
    expect(await ledger(b, O), 'nothing written for it').toBe(avant);
    seconde.lacher();

    const reponse = await reprise;
    // Read together: the founder's answer, custody's ledger, the board, the rider's session.
    const apres = await tableau(b);
    const moi = await ports(b).session.signIn(code);
    expect({
      reponse,
      gardien: await gardien(b, O),
      course: apres.assignments.find((a) => a['assignmentId'] === assignmentId),
      enFile: apres.queued.filter((q) => q['orderId'] === O),
      session: moi.ok ? (moi.session.assignment as unknown as Json | null)?.['assignmentId'] : moi,
    }).toMatchObject({
      reponse: { status: 409, json: { ok: false, reason: 'custody_begun', orderIds: [O] } },
      gardien: `courier:${X}`,
      course: { assignmentId, taskId, orderId: O, riderId: X, status: 'acknowledged' },
      enFile: [],
      session: assignmentId,
    });

    // His next act on the road: custody asks logistics, and logistics says the course is his.
    const depart = await auGardien(b, code, '/transit/depart', { orderId: O, command_id: 'depart-r1' });
    expect(depart.status, JSON.stringify(depart.json)).toBe(200);

    // « Reprendre » again, the answer on time this time: the same refusal, by the same name.
    expect(await ops(b, '/ops/assignment/take-back', { command_id: 'tb-r1-bis', assignmentId, custodyNotBegun: true })).toEqual({
      status: 409,
      json: { ok: false, reason: 'custody_begun', orderIds: [O] },
    });
  }, 60_000);

  it('the rider checks the goods while custody’s first answer travels; under the mark his seal is refused and nothing is written → the founder hears 409 pickup_verified_not_sealed, the course stays his, and his seal then lands', async () => {
    const b = banc();
    const X = 'rider-reprise-verifie-x';
    const code = await coursier(b, X);
    const O = 'ord-reprise-verifie-1';
    const { assignmentId, pickup, scelle } = await courseALEtal(b, O, X, code, 'r3');

    const premiere = b.versCustody.retenir(lectureDe(O, 1));
    const reprise = ops(b, '/ops/assignment/take-back', { command_id: 'tb-r3', assignmentId, custodyNotBegun: true });
    await premiere.arrivee();
    expect((await verifier(b, code, O, pickup, 'r3')).status).toBe(200);
    const seconde = b.versCustody.retenir(lectureDe(O, 1));
    premiere.lacher();
    await seconde.arrivee();
    const avant = await ledger(b, O);
    expect(await sceller(b, code, O, scelle, 'r3-sous-la-marque'), 'a seal under the mark').toEqual(NON_ACCEPTEE);
    expect(await ledger(b, O), 'nothing written for it').toBe(avant);
    expect(await gardien(b, O), 'not sealed').not.toBe(`courier:${X}`);
    seconde.lacher();

    expect(await reprise).toEqual({ status: 409, json: { ok: false, reason: 'pickup_verified_not_sealed', orderIds: [O] } });
    expect((await tableau(b)).assignments.find((a) => a['assignmentId'] === assignmentId)).toMatchObject({ riderId: X, status: 'acknowledged' });
    // The mark is gone with the answer: his seal goes through, and custody's ledger names him.
    const scelleApres = await sceller(b, code, O, scelle, 'r3-apres');
    expect(scelleApres.status, JSON.stringify(scelleApres.json)).toBe(200);
    expect(await gardien(b, O)).toBe(`courier:${X}`);
  }, 60_000);

  it('while one « Reprendre » holds the mark, a second « Reprendre » of the same course hears 503 custody_unverifiable and a check tried then is refused with nothing written; the first then takes the course back exactly as before, and a third hears « already taken back »', async () => {
    const b = banc();
    const X = 'rider-reprise-double-x';
    const code = await coursier(b, X);
    const O = 'ord-reprise-double-1';
    const { assignmentId, pickup } = await courseALEtal(b, O, X, code, 'r4');

    const seconde = b.versCustody.retenir(lectureDe(O, 2));
    const reprise = ops(b, '/ops/assignment/take-back', { command_id: 'tb-r4', assignmentId, custodyNotBegun: true });
    await seconde.arrivee();
    expect(await ops(b, '/ops/assignment/take-back', { command_id: 'tb-r4-double', assignmentId, custodyNotBegun: true }), 'a second « Reprendre » while the first decides').toEqual({
      status: 503,
      json: { ok: false, reason: 'custody_unverifiable' },
    });
    const avant = await ledger(b, O);
    expect(await verifier(b, code, O, pickup, 'r4-sous-la-marque'), 'a check under the mark').toEqual(NON_ACCEPTEE);
    expect(await ledger(b, O), 'nothing written for it').toBe(avant);
    seconde.lacher();

    expect((await reprise).json).toMatchObject({ ok: true, duplicate: false, assignment: { assignmentId, status: 'taken_back_by_dispatch' } });
    expect((await ops(b, '/ops/assignment/take-back', { command_id: 'tb-r4-encore', assignmentId, custodyNotBegun: true })).json).toMatchObject({ ok: true, duplicate: true });
  }, 60_000);

  it('a rider holds a parcel no course carries and is then put on the founder\'s list for its supplier: he is still the one given its task (the parcel goes on with him), and nobody else is', async () => {
    const { b, X, Y, O } = await colisSansCourse('exclu-tenu');
    expect((await ops(b, '/ops/riders/exclusions', { riderId: X, supplierId: SUPPLIER, exclu: true })).status).toBe(200);
    const T2 = await tache(b, O, 'exclu-tenu-bis');
    expect(await ops(b, '/ops/assign', { command_id: 'a-et-y', taskId: T2, riderId: Y })).toEqual({
      status: 409,
      json: { ok: false, reason: 'custody_begun', orderIds: [O] },
    });
    const rendu = await ops(b, '/ops/assign', { command_id: 'a-et-x', taskId: T2, riderId: X });
    expect(rendu.status, `the holder is given the task of the parcel he holds: ${JSON.stringify(rendu.json)}`).toBe(200);
  }, 60_000);

  it('a rider holds a parcel no course carries: another rider is refused that task (409 custody_begun), he alone may be given it, with the codes he sealed under, and his door proof is accepted', async () => {
    const { b, X, Y, codeX, O, scelle, chain } = await colisSansCourse('reprise-tard');

    // The founder composes the order again; the board shows the task.
    const T2 = await tache(b, O, 'r2-bis');
    expect((await tableau(b)).queued.map((q) => q['taskId'])).toContain(T2);

    // Another rider for that task — Y, whose own course on this order is still in the book: refused by the name « Reprendre » uses, and no course is given to him.
    expect(await ops(b, '/ops/assign', { command_id: 'a-r2-y', taskId: T2, riderId: Y })).toEqual({
      status: 409,
      json: { ok: false, reason: 'custody_begun', orderIds: [O] },
    });
    expect((await tableau(b)).assignments.some((a) => a['riderId'] === Y), 'no course was given to him').toBe(false);

    // A task for ANOTHER order is still not his while he holds this parcel.
    const O2 = 'ord-reprise-tard-2';
    await commande(b, O2);
    const autre = await tache(b, O2, 'r2-autre');
    expect(await ops(b, '/ops/assign', { command_id: 'a-r2-x-autre', taskId: autre, riderId: X })).toEqual({
      status: 409,
      json: { ok: false, reason: 'rider_already_has_active_assignment' },
    });

    // The task of the parcel he holds: his, and its road into custody has nothing to send.
    const rendu = await ops(b, '/ops/assign', { command_id: 'a-r2-x', taskId: T2, riderId: X });
    expect(rendu.status, JSON.stringify(rendu.json)).toBe(200);
    const nouvelle = (rendu.json['assignment'] as Json)['assignmentId'] as string;
    expect((ligne(b.dossier, 'snap:custody-outbox:v1') as Record<string, Json>)[O], 'the row is at rest').toMatchObject({ assignmentId: nouvelle, phase: 'done' });
    expect((await ports(b).acts.accepterCourse(codeX, nouvelle)).ok).toBe(true);

    // On the road with the seal his session shows: the one custody registered, so his door proof is accepted.
    const lu = await ports(b).session.signIn(codeX);
    if (!lu.ok) throw new Error('sign-in refused');
    const sceauSession = (lu.session.assignment as unknown as Json)['codeScelle'];
    expect.soft(sceauSession, 'the seal he sealed under').toBe(scelle);
    for (const etape of ['depart', 'arrive'] as const) {
      const r = await auGardien(b, codeX, `/transit/${etape}`, { orderId: O, command_id: `${etape}-r2` });
      expect(r.status, JSON.stringify(r.json)).toBe(200);
    }
    const preuve = await auGardien(b, codeX, '/delivery/evidence', {
      orderId: O, command_id: 'e-r2',
      bundle: { taskId: chain['task_id'], packageId: chain['package_id'], custodySealId: sceauSession, artifacts: [], capturedAt: T },
    });
    expect(preuve.status, JSON.stringify(preuve.json)).toBe(200);
  }, 60_000);

  it('custody places the parcel with a rider while no course of his on it is in the book: no rider is given its task, its holder included — 409 custody_begun, never fresh codes', async () => {
    const b = banc();
    const X = 'rider-reprise-sans-codes-x';
    await coursier(b, X);
    const O = 'ord-reprise-sans-codes-1';
    await commande(b, O);
    const T1 = await tache(b, O, 'sans-codes');
    // Custody's file reaches « sealed by X » on the test harness's road to the object, founder-attested: no course of his ever carried it here.
    const objet = async (path: string, body: Json) => expect((await objetCustody(b.custody, 'POST', path, body)).status, path).toBe(200);
    await objet('/order/open', { orderId: O, taskId: T1, packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: SUPPLIER, paymentMode: 'FULL_PREPAY' });
    await objet('/secrets/arm', { orderId: O, command_id: 'sc-arm', kind: 'pickup_verification_code', secret: 'PICKUP-SC' });
    await objet('/verification', { orderId: O, command_id: 'sc-v', riderId: X, presentedPickupCode: 'PICKUP-SC', checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: 'ev-sc', at: T });
    await objet('/custody/begin', { orderId: O, command_id: 'sc-b', riderId: X, custodySealId: 'SEAL-SC', sealPhotoRefs: [], at: T });
    expect(await gardien(b, O)).toBe(`courier:${X}`);

    expect(await ops(b, '/ops/assign', { command_id: 'a-sans-codes-x', taskId: T1, riderId: X })).toEqual({
      status: 409,
      json: { ok: false, reason: 'custody_begun', orderIds: [O] },
    });
    expect((await tableau(b)).assignments.some((a) => a['orderId'] === O), 'no course for the order').toBe(false);
  }, 60_000);
});

describe('« Confier » sent again after its rider sealed', () => {
  it('the same command over the live course his seal now holds answers as the first did (duplicate, same course), and his course and codes are unchanged', async () => {
    const b = banc();
    const X = 'rider-confier-rejoue-x';
    const code = await coursier(b, X);
    const O = 'ord-confier-rejoue-1';
    const { taskId, assignmentId, pickup, scelle } = await courseALEtal(b, O, X, code, 'confier-rejoue');
    expect((await verifier(b, code, O, pickup, 'confier-rejoue')).status).toBe(200);
    const scelleOk = await sceller(b, code, O, scelle, 'confier-rejoue');
    expect(scelleOk.status, JSON.stringify(scelleOk.json)).toBe(200);
    expect(await gardien(b, O)).toBe(`courier:${X}`);

    const encore = await ops(b, '/ops/assign', { command_id: 'a-confier-rejoue', taskId, riderId: X });
    expect(encore.status, JSON.stringify(encore.json)).toBe(200);
    expect(encore.json).toMatchObject({ ok: true, duplicate: true, assignment: { assignmentId, riderId: X } });
    expect((await tableau(b)).assignments.find((a) => a['assignmentId'] === assignmentId)).toMatchObject({ riderId: X, status: 'acknowledged' });
    const apres = await ports(b).session.signIn(code);
    if (!apres.ok) throw new Error('sign-in refused');
    expect(apres.session.assignment).toMatchObject({ assignmentId, codeVerification: pickup, codeScelle: scelle });
    expect(await gardien(b, O)).toBe(`courier:${X}`);
  }, 60_000);
});

describe('a rider who holds a parcel no course carries keeps his code', () => {
  it('with nothing else asked of logistics: « Retirer le code » and a new code are refused by name (409 rider_carrying) while the ledger places the parcel with him, and his code still opens his door', async () => {
    const { b, X, codeX } = await colisSansCourse('code-porte');
    expect(await ops(b, '/ops/rider-code/revoke', { riderId: X })).toEqual({ status: 409, json: { ok: false, reason: 'rider_carrying' } });
    expect(await ops(b, '/ops/rider-code/mint', { riderId: X })).toEqual({ status: 409, json: { ok: false, reason: 'rider_carrying' } });
    const porte = await appel(b.logistics, 'logistics', VERIFY, '/verify/rider-code', { code: codeX });
    expect(porte.status, 'his code still opens his door').toBe(200);
  }, 60_000);

  it('custody silent about his taken-back course: 503 custody_unverifiable, his code untouched; custody back: 409 rider_carrying', async () => {
    const { b, X, codeX, O } = await colisSansCourse('code-muet');
    const lecture = (path: string, _c: string, search: string) => path === '/produce/custodian' && search.includes(O);
    b.versCustody.couper(lecture);
    expect(await ops(b, '/ops/rider-code/revoke', { riderId: X })).toEqual({ status: 503, json: { ok: false, reason: 'custody_unverifiable' } });
    b.versCustody.couper(lecture);
    expect(await ops(b, '/ops/rider-code/mint', { riderId: X })).toEqual({ status: 503, json: { ok: false, reason: 'custody_unverifiable' } });
    expect((await appel(b.logistics, 'logistics', VERIFY, '/verify/rider-code', { code: codeX })).status, 'his code untouched').toBe(200);
    expect(await ops(b, '/ops/rider-code/revoke', { riderId: X })).toEqual({ status: 409, json: { ok: false, reason: 'rider_carrying' } });
  }, 60_000);

  it('« Retirer le coursier » is refused by name too (409 rider_carrying), the bound asserted or not; custody silent: 503 custody_unverifiable; nothing is removed and his code still opens his door', async () => {
    const { b, X, codeX, O } = await colisSansCourse('retrait-porte');
    b.versCustody.couper((path, _c, search) => path === '/produce/custodian' && search.includes(O));
    expect(await ops(b, '/ops/riders/remove', { riderId: X, custodyNotBegun: true })).toEqual({ status: 503, json: { ok: false, reason: 'custody_unverifiable' } });
    expect(await ops(b, '/ops/riders/remove', { riderId: X, custodyNotBegun: true })).toEqual({ status: 409, json: { ok: false, reason: 'rider_carrying' } });
    expect(await ops(b, '/ops/riders/remove', { riderId: X })).toEqual({ status: 409, json: { ok: false, reason: 'rider_carrying' } });
    expect(((await tableau(b)).riders).some((r) => r['riderId'] === X), 'still on the roster').toBe(true);
    expect((await appel(b.logistics, 'logistics', VERIFY, '/verify/rider-code', { code: codeX })).status, 'his code still opens his door').toBe(200);
  }, 60_000);

  it('a course given to him while custody answers about his taken-back one: « Retirer le code » hears 409 rider_carrying, and his code still opens his door', async () => {
    const b = banc();
    const X = 'rider-code-course-x';
    const code = await coursier(b, X);
    const O1 = 'ord-code-course-1';
    await commande(b, O1);
    const premiere = await ops(b, '/ops/assign', { command_id: 'a-code-course-1', taskId: await tache(b, O1, 'code-course-1'), riderId: X });
    const course1 = (premiere.json['assignment'] as Json)['assignmentId'] as string;
    expect((await ports(b).acts.accepterCourse(code, course1)).ok).toBe(true);
    expect((await ops(b, '/ops/assignment/take-back', { command_id: 'tb-code-course-1', assignmentId: course1, custodyNotBegun: true })).json).toMatchObject({ ok: true });
    const O2 = 'ord-code-course-2';
    await commande(b, O2);
    const T2 = await tache(b, O2, 'code-course-2');

    const lecture = b.versCustody.retenir((path, _c, search) => path === '/produce/custodian' && search.includes(O1));
    const retrait = ops(b, '/ops/rider-code/revoke', { riderId: X });
    await lecture.arrivee();
    const donnee = await ops(b, '/ops/assign', { command_id: 'a-code-course-2', taskId: T2, riderId: X });
    expect(donnee.json, JSON.stringify(donnee.json)).toMatchObject({ ok: true });
    lecture.lacher();
    expect(await retrait).toEqual({ status: 409, json: { ok: false, reason: 'rider_carrying' } });
    expect((await appel(b.logistics, 'logistics', VERIFY, '/verify/rider-code', { code })).status, 'his code still opens his door').toBe(200);
  }, 60_000);

  it('a rider who holds a parcel and has no code may be given one — it is how he finishes — and that code then stays while he holds it', async () => {
    const b = banc();
    const X = 'rider-premier-code-x';
    await coursier(b, X);
    expect((await ops(b, '/ops/rider-code/revoke', { riderId: X })).status, 'nothing carried yet: his code may go').toBe(200);
    const O = 'ord-premier-code-1';
    await commande(b, O);
    const T1 = await tache(b, O, 'premier-code');
    const objet = async (path: string, body: Json) => expect((await objetCustody(b.custody, 'POST', path, body)).status, path).toBe(200);
    await objet('/order/open', { orderId: O, taskId: T1, packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: SUPPLIER, paymentMode: 'FULL_PREPAY' });
    await objet('/secrets/arm', { orderId: O, command_id: 'pc-arm', kind: 'pickup_verification_code', secret: 'PICKUP-PC' });
    await objet('/verification', { orderId: O, command_id: 'pc-v', riderId: X, presentedPickupCode: 'PICKUP-PC', checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: 'ev-pc', at: T });
    await objet('/custody/begin', { orderId: O, command_id: 'pc-b', riderId: X, custodySealId: 'SEAL-PC', sealPhotoRefs: [], at: T });
    // The founder offers him the task: refused, and logistics now holds custody's word.
    expect((await ops(b, '/ops/assign', { command_id: 'a-premier-code-x', taskId: T1, riderId: X })).json).toMatchObject({ reason: 'custody_begun' });

    const premier = await ops(b, '/ops/rider-code/mint', { riderId: X });
    expect(premier.status, JSON.stringify(premier.json)).toBe(200);
    expect(await ops(b, '/ops/rider-code/mint', { riderId: X })).toEqual({ status: 409, json: { ok: false, reason: 'rider_carrying' } });
    expect(await ops(b, '/ops/rider-code/revoke', { riderId: X })).toEqual({ status: 409, json: { ok: false, reason: 'rider_carrying' } });
    expect((await appel(b.logistics, 'logistics', VERIFY, '/verify/rider-code', { code: premier.json['code'] })).status).toBe(200);
  }, 60_000);
});
