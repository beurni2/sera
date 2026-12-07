import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deserialize } from 'node:v8';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { createManualConnectivity } from '../../../apps/rider-app/src/offline/connectivity';
import { httpShiftActs } from '../../../apps/rider-app/src/net/shift-acts';
import { httpRiderSession } from '../../../apps/rider-app/src/net/httpRiderSession';

/**
 * ═══ « LE COURSIER NE REVIENT PAS » — BOTH REAL WORKERS ═══
 *
 * The rule book: « If the rider who checked the goods at the supplier leaves
 * before sealing them, the founder may cancel that check from his desk.
 * Custody never began, so nothing changes hands; a new pickup code is made
 * and another rider does the pickup. »
 *
 * A checked pickup spends the order's only pickup code. Until the founder
 * cancels the check, no new course is given for that order (its road into
 * custody could never arm a code); after it, the next course — to anyone,
 * the rider who checked included — gets fresh codes and its road comes to
 * rest. Both Workers run their shipped bundles behind each other's bindings;
 * the bindings only HOLD a message on its way, or cut it, and never change
 * it. The outcome is read from custody's ledger, logistics' stored rows and
 * board, and the riders' own sessions.
 */

const OPS = 'test-ops-coursier-absent';
const INTAKE = 'test-intake-coursier-absent';
const VERIFY = 'test-verify-coursier-absent';
const CUSTODY_OPS = 'test-custody-ops-coursier-absent';
const PRODUCE_KEY = 'test-produce-key-coursier-absent';
const LIVREE_KEY = 'test-course-livree-key-coursier-absent';
const SUPPLIER = 'supplier-coursier-absent-1';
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
 * network does, `couper` drops the next one, and `perdreReponse` lets the
 * next one through and loses its answer. Nothing is ever changed.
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
  let perdue: Question | undefined;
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
    if (perdue?.(url.pathname, corps, url.search) === true) {
      perdue = undefined;
      await reponse.text();
      throw new Error('answer lost');
    }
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
  /** The next request matching the question is acted on, and its answer never comes back. */
  const perdreReponse = (match: Question) => {
    perdue = match;
  };
  return { passer, retenir, retenirDemande, couper, perdreReponse };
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
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'coursier-absent-custody-')),
    serviceBindings: { LOGISTICS: versLogistique.passer as never },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: CUSTODY_OPS,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
    },
  });
  live.push(hold.custody);
  const dossier = mkdtempSync(join(tmpdir(), 'coursier-absent-logistics-'));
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

/** Logistics' n-th custody read of one order. */
const lectureDe = (orderId: string, n: number) => {
  let lus = 0;
  return (path: string, _c: string, search: string) => path === '/produce/custodian' && search.includes(orderId) && (lus += 1) === n;
};

const absent = (b: Banc, command_id: string, orderId: string) => ops(b, '/ops/course/coursier-absent', { command_id, orderId });
const custodian = async (b: Banc, orderId: string) => (await appel(b.custody, 'custody', CUSTODY_OPS, `/ops/custodian?orderId=${orderId}`)).json;
const rangee = (b: Banc, orderId: string) => (ligne(b.dossier, 'snap:custody-outbox:v1') as Record<string, Json> | undefined)?.[orderId];
const actifs = async (b: Banc, orderId: string) =>
  (await tableau(b)).assignments.filter((a) => a['orderId'] === orderId && ['active_unacknowledged', 'ack_pending_offline', 'acknowledged'].includes(a['status'] as string));

/** The rider's session codes once his course is accepted and the stall confirmed it. */
async function codesDe(b: Banc, code: string): Promise<{ pickup: string; scelle: string }> {
  const a = await attendre(
    async () => {
      const s = await ports(b).session.signIn(code);
      return s.ok ? (s.session.assignment as unknown as Json | null) : null;
    },
    (x) => typeof x?.['codeVerification'] === 'string' && typeof x?.['codeScelle'] === 'string',
    'the custody codes never reached the rider',
  );
  return { pickup: a!['codeVerification'] as string, scelle: a!['codeScelle'] as string };
}

/**
 * A new course for the order, accepted, and confirmed at the stall through
 * Séra's own intake door. Whether Boutik+ sends that second confirmation is
 * Boutik+'s side, and is not proven here.
 */
async function nouvelleCourse(b: Banc, O: string, taskId: string, riderId: string, code: string, tag: string) {
  const granted = await ops(b, '/ops/assign', { command_id: `a-${tag}`, taskId, riderId });
  expect(granted.status, JSON.stringify(granted.json)).toBe(200);
  const assignmentId = (granted.json['assignment'] as Json)['assignmentId'] as string;
  expect((await ports(b).acts.accepterCourse(code, assignmentId)).ok).toBe(true);
  const s = await ports(b).session.signIn(code);
  if (!s.ok) throw new Error('sign-in refused');
  expect((await intake(b, '/intake/ramassage/verify', { command_id: `ram-${tag}`, orderId: O, code: s.session.assignment?.codeRamassage })).json).toEqual({ ok: true, verdict: 'confirme' });
  return { assignmentId, ...(await codesDe(b, code)) };
}

/**
 * The state no course carries: X checked the goods while « Reprendre » took
 * his course back. « Reprendre »'s first custody answer is held; meanwhile
 * custody asks logistics whether X's check is on his course — « yes », held
 * on its way back — and the take-back's fresh pickup code is slow on the
 * road too. The take-back finishes first; then X's check lands and spends
 * the code, and the fresh code reaches a spent file, is refused there, and
 * its row comes to rest.
 */
async function verifieSansCourse(tag: string) {
  const b = banc();
  const X = `rider-${tag}-x`;
  const Y = `rider-${tag}-y`;
  const codeX = await coursier(b, X);
  const codeY = await coursier(b, Y);
  const O = `ord-${tag}-1`;
  const { assignmentId, pickup, scelle } = await courseALEtal(b, O, X, codeX, tag);
  const premiere = b.versCustody.retenir(lectureDe(O, 1));
  const reprise = ops(b, '/ops/assignment/take-back', { command_id: `tb-${tag}`, assignmentId, custodyNotBegun: true });
  await premiere.arrivee();
  const ouiCheck = b.versLogistique.retenir((path, corps) => path === '/verify/rider-code' && corps.includes(O));
  const check = verifier(b, codeX, O, pickup, tag);
  await ouiCheck.arrivee();
  const rearme = b.versCustody.retenirDemande((path, corps) => path === '/produce/secrets/arm' && corps.includes(O) && corps.includes('pickup_verification_code'));
  premiere.lacher();
  expect((await reprise).json).toMatchObject({ ok: true, assignment: { assignmentId, status: 'taken_back_by_dispatch' } });
  ouiCheck.lacher();
  const verifie = await check;
  expect(verifie.status, JSON.stringify(verifie.json)).toBe(200);
  rearme.lacher();
  await attendre(async () => rangee(b, O), (r) => r?.['phase'] === 'done' && r['armId'] === `arm-pickup-fin-${assignmentId}`, 'the take-back row never came to rest');
  expect(await custodian(b, O), 'custody: X checked, nobody sealed').toMatchObject({ pickupVerifiedBy: X, custodyBegun: false });
  expect(await actifs(b, O), 'no course carries the order').toEqual([]);
  return { b, X, Y, codeX, codeY, O, pickup, scelle };
}

describe('« Le coursier ne revient pas »: a pickup checked and never sealed is cancelled from the desk, and another course does the pickup', () => {
  it('X checked the goods while « Reprendre » took his course back → a new task for the order is refused to anyone, X included (409 pickup_verified_not_sealed), and no course is given', async () => {
    const { b, X, Y, O } = await verifieSansCourse('reste');
    const T2 = await tache(b, O, 'reste-bis');
    expect(await ops(b, '/ops/assign', { command_id: 'a-reste-y', taskId: T2, riderId: Y }), 'another rider').toEqual({
      status: 409,
      json: { ok: false, reason: 'pickup_verified_not_sealed', orderIds: [O] },
    });
    expect(await ops(b, '/ops/assign', { command_id: 'a-reste-x', taskId: T2, riderId: X }), 'the rider who checked').toEqual({
      status: 409,
      json: { ok: false, reason: 'pickup_verified_not_sealed', orderIds: [O] },
    });
    expect(await actifs(b, O), 'no course was given').toEqual([]);
    expect((await tableau(b)).queued.map((q) => q['taskId']), 'the task still waits').toContain(T2);
  }, 60_000);

  it('the founder cancels X’s check → another rider is given the order with fresh codes, checks with the new code and seals; the ledger names one courier, X is refused, a late repeat of the cancel moves nothing, and every custody row comes to rest', async () => {
    const { b, X, Y, codeX, codeY, O, pickup: ancien, scelle: ancienScelle } = await verifieSansCourse('autre');
    const T2 = await tache(b, O, 'autre-bis');

    expect(await absent(b, 'abs-autre', O)).toEqual({ status: 200, json: { ok: true, status: 'annule', orderIds: [O] } });
    // Custody: the check stands for nobody, nothing changed hands, the ledger keeps the cancel.
    expect(await custodian(b, O)).toMatchObject({ pickupVerifiedBy: null, custodyBegun: false, currentCustodian: null, controleRamassage: null });
    const entrees = (await appel(b.custody, 'custody', CUSTODY_OPS, `/ops/ledger?orderId=${O}`)).json['entries'] as Json[];
    expect(entrees.filter((e) => e['kind'] === 'pickup_verification').map((e) => (e['payload'] as Json)['result'])).toEqual(['accepted', 'voided']);
    // A fresh code nobody holds reaches custody, and its row comes to rest.
    await attendre(async () => rangee(b, O), (r) => r?.['phase'] === 'done' && r['armId'] === 'arm-pickup-absent-abs-autre', 'the fresh code never reached custody');

    const y = await nouvelleCourse(b, O, T2, Y, codeY, 'autre-y');
    expect(y.pickup, 'a fresh pickup code').not.toBe(ancien);
    expect(y.scelle, 'a fresh seal').not.toBe(ancienScelle);
    await attendre(async () => rangee(b, O), (r) => r?.['phase'] === 'done' && r['assignmentId'] === y.assignmentId, 'the new course’s row never came to rest');
    const ligneY = rangee(b, O)!;
    expect(ligneY['armId'], 'armed under its own course, never at rest on a refusal').toBeUndefined();
    // The new course's arm, asked again: armed, and not reported spent by the cancelled check.
    const rejeu = await appel(b.custody, 'custody', PRODUCE_KEY, '/produce/secrets/arm', {
      orderId: O, command_id: `arm-pickup-${y.assignmentId}`, kind: 'pickup_verification_code', secret: ligneY['code'],
    });
    expect(rejeu).toEqual({ status: 200, json: { ok: true, status: 'armed', kind: 'pickup_verification_code', duplicate: true } });

    // Y checks with the new code. A late repeat of the cancel then moves nothing: Y's check and Y's course stand.
    const check = await verifier(b, codeY, O, y.pickup, 'autre-y');
    expect(check.status, JSON.stringify(check.json)).toBe(200);
    expect(await absent(b, 'abs-autre', O), 'the same cancel, late').toEqual({ status: 200, json: { ok: true, status: 'annule', orderIds: [O], duplicate: true } });
    expect(await custodian(b, O)).toMatchObject({ pickupVerifiedBy: Y, custodyBegun: false });
    expect((await actifs(b, O)).map((a) => [a['assignmentId'], a['riderId'], a['status']])).toEqual([[y.assignmentId, Y, 'acknowledged']]);

    const sceau = await sceller(b, codeY, O, y.scelle, 'autre-y');
    expect(sceau.status, JSON.stringify(sceau.json)).toBe(200);
    expect(await gardien(b, O)).toBe(`courier:${Y}`);
    // X is refused: no course of his carries the order, and custody writes nothing for him.
    const avant = await ledger(b, O);
    expect(await sceller(b, codeX, O, ancienScelle, 'autre-x')).toEqual(NON_ACCEPTEE);
    expect(await verifier(b, codeX, O, ancien, 'autre-x-encore')).toEqual(NON_ACCEPTEE);
    expect(await ledger(b, O)).toBe(avant);
    const couriers = ((await appel(b.custody, 'custody', CUSTODY_OPS, `/ops/ledger?orderId=${O}`)).json['entries'] as Json[])
      .filter((e) => e['kind'] === 'custody_transition')
      .map((e) => (e['payload'] as Json)['to'])
      .filter((to) => typeof to === 'string' && to.startsWith('courier:'));
    expect(couriers, 'one courier, ever').toEqual([`courier:${Y}`]);
    // Each check said once: attempt 1 (X), attempt 2 (Y).
    const evenements = (await appel(b.custody, 'custody', CUSTODY_OPS, `/ops/events?orderId=${O}`)).json['events'] as Json[];
    expect(evenements.filter((e) => e['name'] === 'pickup.verification_recorded.v1').map((e) => [(e['payload'] as Json)['attempt'], (e['payload'] as Json)['result']])).toEqual([
      [1, 'accepted'],
      [2, 'accepted'],
    ]);
  }, 90_000);

  it('after the cancel, the rider who checked may be given the order again: fresh codes, his new check and seal are accepted', async () => {
    const { b, X, codeX, O, pickup: ancien } = await verifieSansCourse('meme');
    const T2 = await tache(b, O, 'meme-bis');
    expect((await absent(b, 'abs-meme', O)).status).toBe(200);
    const x = await nouvelleCourse(b, O, T2, X, codeX, 'meme-x');
    expect(x.pickup).not.toBe(ancien);
    await attendre(async () => rangee(b, O), (r) => r?.['phase'] === 'done' && r['assignmentId'] === x.assignmentId, 'the new course’s row never came to rest');
    // His cancelled check, sent again with the old code, is not his answer any more: the old code is refused.
    const encore = await verifier(b, codeX, O, ancien, 'meme-x-ancien');
    expect([encore.status, encore.json['reason']]).toEqual([409, 'pickup_code_refused']);
    expect((await verifier(b, codeX, O, x.pickup, 'meme-x')).status).toBe(200);
    expect((await sceller(b, codeX, O, x.scelle, 'meme-x')).status).toBe(200);
    expect(await gardien(b, O)).toBe(`courier:${X}`);
  }, 90_000);

  it('a parcel of two articles, its second checked while « Reprendre » took the course back: the cancel sent under the parcel’s first article (as the desk sends it) cancels the checked one, and another rider is given the parcel', async () => {
    const b = banc();
    const X = 'rider-colis-x';
    const Y = 'rider-colis-y';
    const codeX = await coursier(b, X);
    const codeY = await coursier(b, Y);
    const A = 'ord-colis-a';
    const B = 'ord-colis-b';
    const COLIS = { packageId: 'col-absent-1', orderIds: [A, B] };
    for (const o of [A, B]) {
      expect((await intake(b, '/intake/funding', { orderId: o, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T, package: COLIS })).status).toBe(200);
      expect((await intake(b, '/intake/readiness', { orderId: o, ready: true, asOf: T, supplierRef: SUPPLIER })).status).toBe(200);
    }
    const T1 = await tache(b, A, 'colis');
    const granted = await ops(b, '/ops/assign', { command_id: 'a-colis', taskId: T1, riderId: X });
    expect(granted.json['ok'], JSON.stringify(granted.json)).toBe(true);
    const assignmentId = (granted.json['assignment'] as Json)['assignmentId'] as string;
    expect((await ports(b).acts.accepterCourse(codeX, assignmentId)).ok).toBe(true);
    const s = await ports(b).session.signIn(codeX);
    if (!s.ok) throw new Error('sign-in refused');
    expect((await intake(b, '/intake/ramassage/verify', { command_id: 'ram-colis', orderId: A, code: s.session.assignment?.codeRamassage })).json).toEqual({ ok: true, verdict: 'confirme' });
    for (const o of [A, B]) await attendre(() => appel(b.custody, 'custody', CUSTODY_OPS, `/ops/ledger?orderId=${o}`), (r) => r.status === 200, `the custody file of ${o} never opened`);
    const { pickup } = await codesDe(b, codeX);

    // The race, on the parcel's second article only (the first stays unchecked).
    const premiere = b.versCustody.retenir(lectureDe(A, 1));
    const reprise = ops(b, '/ops/assignment/take-back', { command_id: 'tb-colis', assignmentId, custodyNotBegun: true });
    await premiere.arrivee();
    const ouiCheck = b.versLogistique.retenir((path, corps) => path === '/verify/rider-code' && corps.includes(B));
    const check = verifier(b, codeX, B, pickup, 'colis-b');
    await ouiCheck.arrivee();
    const rearme = b.versCustody.retenirDemande((path, corps) => path === '/produce/secrets/arm' && corps.includes(B) && corps.includes('pickup_verification_code'));
    premiere.lacher();
    expect((await reprise).json).toMatchObject({ ok: true, assignment: { assignmentId, status: 'taken_back_by_dispatch' } });
    ouiCheck.lacher();
    const verifie = await check;
    expect(verifie.status, JSON.stringify(verifie.json)).toBe(200);
    rearme.lacher();
    await attendre(async () => rangee(b, B), (r) => r?.['phase'] === 'done' && r['armId'] === `arm-pickup-fin-${assignmentId}`, 'the take-back row never came to rest');
    expect(await custodian(b, B), 'custody: X checked the second article, nobody sealed').toMatchObject({ pickupVerifiedBy: X, custodyBegun: false });
    expect(await custodian(b, A), 'the first article was never checked').toMatchObject({ pickupVerifiedBy: null, custodyBegun: false });

    const T2 = await tache(b, A, 'colis-bis');
    expect(await ops(b, '/ops/assign', { command_id: 'a-colis-y-avant', taskId: T2, riderId: Y }), 'held by the check on its second article').toEqual({
      status: 409,
      json: { ok: false, reason: 'pickup_verified_not_sealed', orderIds: [B] },
    });
    // The desk names the parcel by its first article.
    expect(await absent(b, 'abs-colis', A)).toEqual({ status: 200, json: { ok: true, status: 'annule', orderIds: [B] } });
    expect(await custodian(b, B), 'the check on the second article is cancelled').toMatchObject({ pickupVerifiedBy: null, custodyBegun: false });
    const y = await ops(b, '/ops/assign', { command_id: 'a-colis-y', taskId: T2, riderId: Y });
    expect(y.status, JSON.stringify(y.json)).toBe(200);
    expect((await actifs(b, A)).map((a) => a['riderId'])).toEqual([Y]);
  }, 90_000);

  it('X checked on his live course and never came back: « Reprendre » is refused as before; the cancel takes his course back with a fresh code, his seal is refused, and another rider does the pickup', async () => {
    const b = banc();
    const X = 'rider-vivant-x';
    const Y = 'rider-vivant-y';
    const codeX = await coursier(b, X);
    const codeY = await coursier(b, Y);
    const O = 'ord-vivant-1';
    const { assignmentId, pickup, scelle } = await courseALEtal(b, O, X, codeX, 'vivant');
    expect((await verifier(b, codeX, O, pickup, 'vivant')).status).toBe(200);
    expect(await ops(b, '/ops/assignment/take-back', { command_id: 'tb-vivant', assignmentId, custodyNotBegun: true })).toEqual({
      status: 409,
      json: { ok: false, reason: 'pickup_verified_not_sealed', orderIds: [O] },
    });

    expect(await absent(b, 'abs-vivant', O)).toEqual({ status: 200, json: { ok: true, status: 'annule', orderIds: [O] } });
    // The board lists live courses only; the book keeps his, taken back.
    expect((await tableau(b)).assignments.some((a) => a['assignmentId'] === assignmentId), 'his course left the board').toBe(false);
    const livre = ligne(b.dossier, 'snap:book:v1') as unknown as { assignments: [string, Json][] };
    expect(Object.fromEntries(livre.assignments)[assignmentId]).toMatchObject({ riderId: X, status: 'taken_back_by_dispatch' });
    expect(((await ops(b, '/ops/a-preparer')).json['attente'] as Json[]).map((r) => r['orderId']), 'the order waits to be given again').toContain(O);
    await attendre(async () => rangee(b, O), (r) => r?.['phase'] === 'done' && r['armId'] === `arm-pickup-fin-${assignmentId}`, 'the fresh code never reached custody');
    const avant = await ledger(b, O);
    expect(await sceller(b, codeX, O, scelle, 'vivant-apres'), 'his seal, after').toEqual(NON_ACCEPTEE);
    expect(await ledger(b, O)).toBe(avant);

    const y = await nouvelleCourse(b, O, await tache(b, O, 'vivant-bis'), Y, codeY, 'vivant-y');
    expect((await verifier(b, codeY, O, y.pickup, 'vivant-y')).status).toBe(200);
    expect((await sceller(b, codeY, O, y.scelle, 'vivant-y')).status).toBe(200);
    expect(await gardien(b, O)).toBe(`courier:${Y}`);
  }, 90_000);

  it('custody cancels the check and its answer is lost before the course is taken back: the founder hears 503 custody_unreachable; the same command again finishes the act — his course is taken back with a fresh code — and another rider does the pickup; a third time moves nothing', async () => {
    const b = banc();
    const X = 'rider-perdu-x';
    const Y = 'rider-perdu-y';
    const codeX = await coursier(b, X);
    const codeY = await coursier(b, Y);
    const O = 'ord-perdu-1';
    const { assignmentId, pickup, scelle } = await courseALEtal(b, O, X, codeX, 'perdu');
    expect((await verifier(b, codeX, O, pickup, 'perdu')).status).toBe(200);

    b.versCustody.perdreReponse((path) => path === '/produce/pickup/annuler');
    expect(await absent(b, 'abs-perdu', O)).toEqual({ status: 503, json: { ok: false, reason: 'custody_unreachable' } });
    expect(await custodian(b, O), 'custody cancelled the check').toMatchObject({ pickupVerifiedBy: null, custodyBegun: false });
    expect((await tableau(b)).assignments.find((a) => a['assignmentId'] === assignmentId), 'his course still stands').toMatchObject({ riderId: X });

    expect(await absent(b, 'abs-perdu', O), 'the same command again').toEqual({ status: 200, json: { ok: true, status: 'annule', orderIds: [O], duplicate: true } });
    expect((await tableau(b)).assignments.some((a) => a['assignmentId'] === assignmentId), 'it finished taking his course back').toBe(false);
    const livre = ligne(b.dossier, 'snap:book:v1') as unknown as { assignments: [string, Json][] };
    expect(Object.fromEntries(livre.assignments)[assignmentId]).toMatchObject({ riderId: X, status: 'taken_back_by_dispatch' });
    expect(((await ops(b, '/ops/a-preparer')).json['attente'] as Json[]).map((r) => r['orderId']), 'the order waits to be given again').toContain(O);
    await attendre(async () => rangee(b, O), (r) => r?.['phase'] === 'done' && r['armId'] === `arm-pickup-fin-${assignmentId}`, 'the fresh code never reached custody');
    expect(await sceller(b, codeX, O, scelle, 'perdu-apres'), 'his seal, after').toEqual(NON_ACCEPTEE);
    const y = await nouvelleCourse(b, O, await tache(b, O, 'perdu-bis'), Y, codeY, 'perdu-y');
    expect(await absent(b, 'abs-perdu', O), 'a third time, over the course given since').toEqual({ status: 200, json: { ok: true, status: 'annule', orderIds: [O], duplicate: true } });
    expect((await tableau(b)).assignments.find((a) => a['assignmentId'] === y.assignmentId), 'the course given since is not touched').toMatchObject({ riderId: Y });
    expect((await verifier(b, codeY, O, y.pickup, 'perdu-y')).status).toBe(200);
    expect((await sceller(b, codeY, O, y.scelle, 'perdu-y')).status).toBe(200);
    expect(await gardien(b, O)).toBe(`courier:${Y}`);
  }, 90_000);

  it('the door’s refusals: malformed, nothing checked, a sealed parcel, custody silent, custody cut while cancelling (a retry then finishes), and custody’s own doors carry no cancel for a rider or the ops key', async () => {
    const b = banc();
    const X = 'rider-refus-x';
    const codeX = await coursier(b, X);
    const O = 'ord-refus-1';
    const { pickup } = await courseALEtal(b, O, X, codeX, 'refus');

    expect(await ops(b, '/ops/course/coursier-absent', { orderId: O }), 'no command id').toEqual({ status: 400, json: { ok: false, reason: 'malformed' } });
    expect(await absent(b, 'abs-rien', O), 'nothing checked yet').toEqual({ status: 409, json: { ok: false, reason: 'pickup_not_verified' } });
    expect(await absent(b, 'abs-inconnu', 'ord-refus-inconnu'), 'an order custody never opened').toEqual({ status: 409, json: { ok: false, reason: 'pickup_not_verified' } });
    expect((await verifier(b, codeX, O, pickup, 'refus')).status).toBe(200);

    // Custody's own doors: the cancel is the producer door's alone.
    expect(await auGardien(b, codeX, '/pickup/annuler', { orderId: O, command_id: 'abs-rider' }), 'the rider door').toEqual({ status: 404, json: { ok: false, reason: 'not_found' } });
    expect(await appel(b.custody, 'custody', CUSTODY_OPS, '/ops/pickup/annuler', { orderId: O, command_id: 'abs-ops' }), 'the ops door').toEqual({ status: 404, json: { ok: false, reason: 'not_found' } });
    expect(await custodian(b, O)).toMatchObject({ pickupVerifiedBy: X });

    b.versCustody.couper((path, _c, search) => path === '/produce/custodian' && search.includes(O));
    expect(await absent(b, 'abs-muet', O), 'custody silent').toEqual({ status: 503, json: { ok: false, reason: 'custody_unverifiable' } });
    b.versCustody.couper((path) => path === '/produce/pickup/annuler');
    expect(await absent(b, 'abs-coupe', O), 'custody cut while cancelling').toEqual({ status: 503, json: { ok: false, reason: 'custody_unreachable' } });
    expect(await custodian(b, O), 'nothing cancelled').toMatchObject({ pickupVerifiedBy: X });
    expect(await absent(b, 'abs-coupe', O), 'the retry finishes').toEqual({ status: 200, json: { ok: true, status: 'annule', orderIds: [O] } });
    expect(await absent(b, 'abs-coupe', O), 'and once more: custody’s record').toEqual({ status: 200, json: { ok: true, status: 'annule', orderIds: [O], duplicate: true } });

    // A sealed parcel: the courier's. Another order, checked and sealed.
    const O2 = 'ord-refus-2';
    const Z = 'rider-refus-z';
    const codeZ = await coursier(b, Z);
    const z = await courseALEtal(b, O2, Z, codeZ, 'refus-z');
    expect((await verifier(b, codeZ, O2, z.pickup, 'refus-z')).status).toBe(200);
    expect((await sceller(b, codeZ, O2, z.scelle, 'refus-z')).status).toBe(200);
    expect(await absent(b, 'abs-scelle', O2), 'a sealed parcel').toEqual({ status: 409, json: { ok: false, reason: 'custody_begun', orderIds: [O2] } });
    expect(await gardien(b, O2)).toBe(`courier:${Z}`);
  }, 90_000);

  it('a refused cancel leaves no record: asked before X checked, the door said no; once X has checked, the same command cancels his check and takes his course back', async () => {
    const b = banc();
    const X = 'rider-sans-trace-x';
    const codeX = await coursier(b, X);
    const O = 'ord-sans-trace-1';
    const { assignmentId, pickup } = await courseALEtal(b, O, X, codeX, 'sans-trace');

    const avant = await ledger(b, O);
    expect(await absent(b, 'abs-tot', O), 'nothing checked yet').toEqual({ status: 409, json: { ok: false, reason: 'pickup_not_verified' } });
    expect(await ledger(b, O), 'the refusal wrote nothing').toBe(avant);

    expect((await verifier(b, codeX, O, pickup, 'sans-trace')).status).toBe(200);
    expect(await absent(b, 'abs-tot', O), 'the same command, now that X checked').toEqual({ status: 200, json: { ok: true, status: 'annule', orderIds: [O] } });
    expect(await custodian(b, O), 'custody cancelled the check').toMatchObject({ pickupVerifiedBy: null, custodyBegun: false });
    const livre = ligne(b.dossier, 'snap:book:v1') as unknown as { assignments: [string, Json][] };
    expect(Object.fromEntries(livre.assignments)[assignmentId]).toMatchObject({ riderId: X, status: 'taken_back_by_dispatch' });
  }, 90_000);
});

describe('« Le coursier ne revient pas » with custody unwired', () => {
  it('a logistics with no custody binding answers 503 custody_non_relie and moves nothing', async () => {
    const seul = new Miniflare({
      modules: true,
      scriptPath: 'dist-worker/worker.mjs',
      durableObjects: { LOGISTICS: 'LogisticsDO' },
      durableObjectsPersist: mkdtempSync(join(tmpdir(), 'coursier-absent-seul-')),
      bindings: { SERA_OPS_SECRET: OPS, SERA_INTAKE_SECRET: INTAKE, SERA_RIDER_VERIFY_SECRET: VERIFY },
    });
    live.push(seul);
    expect(await appel(seul, 'logistics', OPS, '/ops/course/coursier-absent', { command_id: 'abs-seul', orderId: 'ord-seul-1' })).toEqual({
      status: 503,
      json: { ok: false, reason: 'custody_non_relie' },
    });
  }, 60_000);
});
