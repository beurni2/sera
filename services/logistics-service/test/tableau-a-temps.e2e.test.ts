import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deserialize } from 'node:v8';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { colisEnMainBoutik, PLANCHES } from './bureau-colis-perdu';
import { createManualConnectivity } from '../../../apps/rider-app/src/offline/connectivity';
import { httpShiftActs } from '../../../apps/rider-app/src/net/shift-acts';
import { httpRiderSession } from '../../../apps/rider-app/src/net/httpRiderSession';
import { httpCustodyActs } from '../../../apps/rider-app/src/net/custody-acts';
import type { CommandId } from '../../../apps/rider-app/src/offline/commandId';
import { httpCourses } from '../../../apps/dispatch-console/src/courses-port';

/**
 * ═══ THE FOUNDER'S BOARD ANSWERS ON TIME, AND SAYS WHERE CUSTODY PLACES EACH PARCEL ═══
 *
 * Both Workers are the real bundles, wired to each other. Between them sits a
 * wire that records every call logistics makes to custody (path, order,
 * status, instant), can HOLD one named call, or can answer like a custody
 * that is down (503). It never answers in custody's place with a success.
 * The founder's console reads through its OWN port; the rider acts through
 * the rider app's OWN ports; Boutik+'s « colis perdu » desk is read through
 * its certified stand-in (`bureau-colis-perdu.ts`). Outcomes are asked of
 * custody's ledger and of the dispatch object's stored state, never of an
 * answer alone:
 *
 *   1. a wire revival custody never answers costs the board read its own
 *      time bound, never the whole read;
 *   2. the board re-reads, inside its 30-call budget, custody's word on every
 *      live article the last stored word does not place with its rider — so
 *      a sealed parcel is on the desk at once — and says when the budget or
 *      custody cut that (`gardiensPartiel`);
 *   3. a pickup code whose road into custody is resting on a long backoff
 *      is sent again soon after custody answers, on the rider's own read,
 *      never faster than the ruled pace of one wake a minute per course.
 */

const OPS = 'test-ops-a-temps';
const INTAKE = 'test-intake-a-temps';
const VERIFY = 'test-verify-a-temps';
const CUSTODY_OPS = 'test-custody-ops-a-temps';
const PRODUCE_KEY = 'test-produce-key-a-temps';
const SHOP_ARM_KEY = 'test-shop-arm-key-a-temps';
const LIVREE_KEY = 'test-course-livree-key-a-temps';
const SUPPLIER = 'supplier-a-temps-1';
const CUSTODY_SCRIPT = join(import.meta.dirname, '..', '..', 'custody-service', 'dist-worker', 'worker.mjs');
const LONG = 90_000;
/** The rider app's own session poll (apps/rider-app/App.tsx, MOI_POLL_MS). */
const MOI_POLL_MS = 20_000;
/** The ruled pace of a wake: once a minute per course. */
const PAS_MS = 60_000;
/** A late code reaches custody within one pace plus one rider read. */
const BORNE_MS = PAS_MS + MOI_POLL_MS;
/** The 10 top-level keys of the recorded board form with a lock list cut short. */
const FORME_CODES_COUPES = ['aReprogrammer', 'assignments', 'codesBloques', 'codesBloquesPartiel', 'colisEnCourse', 'enDeuxiemePassage', 'finDeService', 'manifestes', 'queued', 'riders'];
/** The 9 top-level keys of the recorded board form with no custody to ask. */
const FORME_SANS_CUSTODY = ['aReprogrammer', 'assignments', 'codesBloquesPartiel', 'colisEnCourse', 'enDeuxiemePassage', 'finDeService', 'manifestes', 'queued', 'riders'];

type Json = Record<string, unknown>;

interface Appel {
  path: string;
  orderId: string;
  /** When the call reached the wire. */
  at: number;
  /** What custody (or the down wire) answered, once it did. */
  status?: number;
}

interface Hold {
  logisticsDir: string;
  custody?: Miniflare;
  logistics?: Miniflare;
  /** Every call logistics made to custody, in order. */
  appels: Appel[];
  /** While set, a call this names is answered as a custody that is down. */
  enPanne?: (path: string, orderId: string) => boolean;
  /** Hold the next call `match` names until `lacher()`; `arrivee()` resolves when it came. */
  retenir: (match: (path: string, orderId: string) => boolean) => { arrivee: () => Promise<void>; lacher: () => void };
}

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose().catch(() => undefined)));
  live = [];
});

function spawnCustody(hold: Hold): void {
  const mf = new Miniflare({
    modules: [{ type: 'ESModule', path: 'custody-worker.mjs', contents: readFileSync(CUSTODY_SCRIPT, 'utf8') }],
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'a-temps-custody-')),
    serviceBindings: {
      LOGISTICS: ((request: Request) => hold.logistics!.dispatchFetch(request.url, request as never)) as never,
    },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: CUSTODY_OPS,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SHOP_ARM_SECRET: SHOP_ARM_KEY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
    },
  });
  live.push(mf);
  hold.custody = mf;
}

/** Both Workers; `sansCustody` leaves logistics with no custody binding at all. */
function both(sansCustody = false): Hold {
  const hold: Hold = {
    logisticsDir: mkdtempSync(join(tmpdir(), 'a-temps-logistics-')),
    appels: [],
    retenir: () => ({ arrivee: async () => undefined, lacher: () => undefined }),
  };
  let quand: ((path: string, orderId: string) => boolean) | undefined;
  let arrive = (): void => undefined;
  let lache: Promise<void> = Promise.resolve();
  const binding = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const corps = request.method === 'POST' ? ((await request.clone().json().catch(() => null)) as Json | null) : null;
    const orderId = url.searchParams.get('orderId') ?? (typeof corps?.['orderId'] === 'string' ? corps['orderId'] : '');
    const appel: Appel = { path: url.pathname, orderId, at: Date.now() };
    hold.appels.push(appel);
    if (hold.enPanne?.(url.pathname, orderId) === true) {
      appel.status = 503;
      return new Response('custody down', { status: 503 });
    }
    if (quand?.(url.pathname, orderId) === true) {
      quand = undefined;
      const attente = lache;
      arrive();
      await attente;
    }
    const res = (await hold.custody!.dispatchFetch(request.url, request as never)) as unknown as Response;
    appel.status = res.status;
    return res;
  };
  hold.retenir = (match) => {
    let lacher = (): void => undefined;
    lache = new Promise<void>((r) => (lacher = r));
    const arrivee = new Promise<void>((r) => (arrive = r));
    quand = match;
    return {
      arrivee: () => Promise.race([arrivee, new Promise<never>((_, non) => setTimeout(() => non(new Error('the held custody call never came')), 15_000))]),
      lacher: () => lacher(),
    };
  };
  const mf = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: hold.logisticsDir,
    ...(sansCustody ? {} : { serviceBindings: { CUSTODY: binding as never } }),
    bindings: {
      SERA_OPS_SECRET: OPS,
      SERA_INTAKE_SECRET: INTAKE,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
      ...(sansCustody ? {} : { SERA_PRODUCE_SECRET: PRODUCE_KEY }),
    },
  });
  live.push(mf);
  hold.logistics = mf;
  if (!sansCustody) spawnCustody(hold);
  return hold;
}

async function ops(hold: Hold, path: string, body?: unknown): Promise<{ status: number; json: Json }> {
  const res = await hold.logistics!.dispatchFetch(`http://logistics${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${OPS}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

async function intake(hold: Hold, path: string, body: unknown): Promise<Json> {
  const res = await hold.logistics!.dispatchFetch(`http://logistics${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${INTAKE}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(res.status, path).toBe(200);
  return (await res.json()) as Json;
}

async function custodyOps(hold: Hold, path: string): Promise<{ status: number; json: Json }> {
  const res = await hold.custody!.dispatchFetch(`http://custody${path}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
  return { status: res.status, json: (await res.json()) as Json };
}

function appPorts(hold: Hold) {
  const viaLogistics = ((url: string, init?: RequestInit) => hold.logistics!.dispatchFetch(url, init as never)) as never;
  const viaCustody = ((url: string, init?: RequestInit) => hold.custody!.dispatchFetch(url, init as never)) as never;
  const net = createManualConnectivity('online');
  return {
    acts: httpShiftActs('http://logistics', net, viaLogistics),
    session: httpRiderSession('http://logistics', net, viaLogistics),
    custody: httpCustodyActs('http://custody', { current: () => 'online' as const }, viaCustody),
  };
}

/** The dispatch console's OWN port. */
function desk(hold: Hold) {
  const fetchFn = ((url: string, init?: RequestInit) => hold.logistics!.dispatchFetch(url, init as never)) as never;
  return httpCourses('http://logistics', OPS, fetchFn);
}

const id = (s: string) => s as CommandId;
const T = '2026-12-01T09:00:00.000Z';
const LOC = { zone: 'Zogona, Ouagadougou', landmark: "À l'échangeur", directions: '', maskedRelay: '' };
const WIN = { start: T, end: '2099-01-01T00:00:00.000Z' };
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };
const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The rider's own read of his session (GET /rider/moi), through his app's port. */
async function vue(hold: Hold, code: string): Promise<Json | null> {
  const signed = await appPorts(hold).session.signIn(code);
  if (!signed.ok) throw new Error(`sign-in refused: ${JSON.stringify(signed)}`);
  return (signed.session.assignment as unknown as Json | null) ?? null;
}

async function rider(hold: Hold, riderId: string): Promise<string> {
  await ops(hold, '/ops/riders', { riderId, displayName: riderId, phoneAlias: riderId });
  await ops(hold, '/ops/riders/certify', { riderId, certified: true });
  const code = (await ops(hold, '/ops/rider-code/mint', { riderId })).json['code'] as string;
  const { acts } = appPorts(hold);
  await acts.ackPrivacy(code);
  expect((await acts.startShift(code)).ok).toBe(true);
  return code;
}

/** A paid, ready order (one article, or a package of several) with its task composed. */
async function commande(hold: Hold, orderIds: string[], prefix: string): Promise<string> {
  const colis = orderIds.length > 1 ? { package: { packageId: `col-${prefix}`, orderIds } } : {};
  for (const o of orderIds) {
    await intake(hold, '/intake/funding', { orderId: o, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T, ...colis });
    await intake(hold, '/intake/readiness', { orderId: o, ready: true, asOf: T, supplierRef: SUPPLIER });
  }
  const composed = await ops(hold, '/ops/task', {
    command_id: `t-${prefix}`, orderId: orderIds[0], location: LOC, window: WIN,
    ...(orderIds.length > 1 ? { articles: orderIds.map((o, i) => ({ orderId: o, libelle: `Article ${i + 1}` })) } : {}),
  });
  expect(composed.json['ok'], JSON.stringify(composed.json)).toBe(true);
  return composed.json['taskId'] as string;
}

async function confier(hold: Hold, taskId: string, riderId: string, commandId: string): Promise<string> {
  const granted = await ops(hold, '/ops/assign', { command_id: commandId, taskId, riderId });
  expect(granted.json['ok'], JSON.stringify(granted.json)).toBe(true);
  return (granted.json['assignment'] as Json)['assignmentId'] as string;
}

async function attendre<V>(lire: () => V | Promise<V>, fini: (v: V) => boolean, pourquoi: string, ms = 20_000): Promise<V> {
  const jusqua = Date.now() + ms;
  let v = await lire();
  while (!fini(v) && Date.now() < jusqua) {
    await dormir(250);
    v = await lire();
  }
  if (!fini(v)) throw new Error(`${pourquoi} — last: ${JSON.stringify(v)}`);
  return v;
}

const appelsDe = (hold: Hold, path: string, orderId: string) => hold.appels.filter((a) => a.path === path && a.orderId === orderId);
const ouvertures = (hold: Hold, orderId: string) => appelsDe(hold, '/produce/order/open', orderId).length;
const armeRecu = (hold: Hold, orderId: string) => appelsDe(hold, '/produce/secrets/arm', orderId).find((a) => a.status === 200);

/** Every article's pickup code is held by custody (its road in is done). */
const armes = (hold: Hold, orderIds: string[]) =>
  attendre(() => orderIds.filter((o) => armeRecu(hold, o) === undefined), (restent) => restent.length === 0, 'a pickup code never reached custody', 30_000);

/** A course offered, its codes in custody, accepted by its rider. */
async function courseAcceptee(hold: Hold, orderIds: string[], riderId: string, prefix: string) {
  const taskId = await commande(hold, orderIds, prefix);
  const code = await rider(hold, riderId);
  const assignmentId = await confier(hold, taskId, riderId, `a-${prefix}`);
  await armes(hold, orderIds);
  expect((await appPorts(hold).acts.accepterCourse(code, assignmentId)).ok).toBe(true);
  return { code, assignmentId };
}

/** The supplier types the code the rider says: the custody codes arrive on his session. */
async function confirme(hold: Hold, code: string, orderId: string, tag: string): Promise<{ pickup: string; scelle: string }> {
  const avant = await vue(hold, code);
  expect(await intake(hold, '/intake/ramassage/verify', { command_id: `r-${tag}`, orderId, code: avant?.['codeRamassage'] })).toEqual({ ok: true, verdict: 'confirme' });
  const apres = await vue(hold, code);
  expect(typeof apres?.['codeVerification'], 'the confirmed course carries its pickup code').toBe('string');
  return { pickup: apres!['codeVerification'] as string, scelle: apres!['codeScelle'] as string };
}

const verifier = (hold: Hold, code: string, orderId: string, pickup: string, tag: string) =>
  appPorts(hold).custody.verifyPickup(
    { commandId: id(`v-${tag}`), orderId, presentedPickupCode: pickup, evidenceBundleId: `ev-${tag}`, dwellSec: 150, checkResults: ALL_PASS },
    code,
  );

const sceller = (hold: Hold, code: string, orderId: string, seal: string, tag: string) =>
  appPorts(hold).custody.beginCustody({ commandId: id(`b-${tag}`), orderId, custodySealId: seal, sealPhotoRefs: [] }, code);

const courant = async (hold: Hold, orderId: string) => (await custodyOps(hold, `/ops/ledger?orderId=${orderId}`)).json['currentCustodian'];

/** Checked and sealed at the stall, through the rider's own custody port: the ledger places it with him. */
async function scelle(hold: Hold, code: string, orderId: string, codes: { pickup: string; scelle: string }, riderId: string): Promise<Json> {
  const check = await verifier(hold, code, orderId, codes.pickup, orderId);
  expect(check.kind === 'recorded' && check.body['kind'], JSON.stringify(check)).toBe('accepted');
  const sceau = await sceller(hold, code, orderId, codes.scelle, orderId);
  expect(sceau.kind === 'recorded' && sceau.body['status'], JSON.stringify(sceau)).toBe('custody_with_courier');
  expect(await courant(hold, orderId)).toBe(`courier:${riderId}`);
  return (sceau as { body: Json }).body['chain'] as Json;
}

/** One stored value of the dispatch object, straight off its SQLite file. */
function lu<V>(dir: string, key: string): V | undefined {
  const walk = (d: string): V | undefined => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) {
        const v = walk(p);
        if (v !== undefined) return v;
      } else if (e.name.endsWith('.sqlite') && e.name !== 'metadata.sqlite') {
        // The Worker keeps writing this file while the test reads it; without a
        // busy wait a read that lands on a write throws « database is locked ».
        const db = new DatabaseSync(p, { readOnly: true, timeout: 2_000 });
        try {
          for (const row of db.prepare('SELECT key, value FROM _cf_KV').all() as { key: string; value: Uint8Array }[]) {
            if (row.key === key) return deserialize(Buffer.from(row.value)) as V;
          }
        } finally {
          db.close();
        }
      }
    }
    return undefined;
  };
  return walk(dir);
}
const faitsStockes = (hold: Hold) => lu<Record<string, { custodian: string | null; asOf: string }>>(hold.logisticsDir, 'snap:custody-facts:v1') ?? {};

/** One founder's board read, and the custody calls it made. */
async function lire(hold: Hold) {
  const debut = hold.appels.length;
  const { status, json } = await ops(hold, '/ops/board');
  expect(status, JSON.stringify(json)).toBe(200);
  const appels = hold.appels.slice(debut);
  const de = (path: string) => appels.filter((a) => a.path === path).map((a) => a.orderId);
  return {
    json,
    board: json['board'] as Json,
    total: appels.length,
    revivals: de('/produce/wires/reviver').length,
    verrous: de('/produce/drop-code/lock'),
    gardiens: de('/produce/custodian').sort(),
  };
}

const lectures = (board: Json, riderId: string) =>
  ((board['manifestes'] as Record<string, Json>)[riderId]?.['custodyReadings'] as Json[] | undefined) ?? [];

describe('Boutik+\'s « colis perdu » desk rule, as its certified stand-in', () => {
  it('gives, on every branch, the answer Boutik+\'s own function gives', () => {
    for (const p of PLANCHES) expect(colisEnMainBoutik(p.board), p.nom).toEqual(p.attendu);
  });
});

describe('the founder\'s board answers on time while a wire revival hangs', () => {
  it('a revival custody never answers: the console still gets the board, inside its own time limit', async () => {
    const hold = both();
    const O = 'ord-tat-pendu';
    await courseAcceptee(hold, [O], 'rider-tat-pendu', 'tat-pendu');
    const tenue = hold.retenir((path, orderId) => path === '/produce/wires/reviver' && orderId === O);
    try {
      const debut = Date.now();
      const answer = await desk(hold).board();
      const ms = Date.now() - debut;
      // The revival was really asked, and is still held.
      await tenue.arrivee();
      expect(answer.kind, `the console's board read ended « ${answer.kind} » after ${ms} ms`).toBe('ok');
      if (answer.kind !== 'ok') return;
      expect(answer.value).toEqual([expect.objectContaining({ orderId: O, etat: 'confiee' })]);
      expect(ms, 'one held revival costs the read its own bound, never the console\'s whole wait').toBeLessThan(12_000);
    } finally {
      tenue.lacher();
    }
  }, LONG);

  it('control: an answered revival is asked once per course and not again within the minute', async () => {
    const hold = both();
    const O = 'ord-tat-revive';
    await courseAcceptee(hold, [O], 'rider-tat-revive', 'tat-revive');
    expect((await desk(hold).board()).kind).toBe('ok');
    expect((await desk(hold).board()).kind).toBe('ok');
    expect(appelsDe(hold, '/produce/wires/reviver', O).map((a) => a.status)).toEqual([200]);
  }, LONG);
});

describe('the lost-parcel desk reads custody\'s record, not the rider\'s last read', () => {
  it('a package sealed by its rider after his last read: one board read offers it, the readings say « coursier », and the fresh word is stored', async () => {
    const hold = both();
    const [A, B] = ['ord-tat-colis-a', 'ord-tat-colis-b'];
    const RIDER = 'rider-tat-colis';
    const { code } = await courseAcceptee(hold, [A, B], RIDER, 'tat-colis');
    const codes = await confirme(hold, code, A, 'tat-colis');
    // His last read was at the stall, before the check: custody placed nothing with him then.
    const auComptoir = faitsStockes(hold);
    for (const o of [A, B]) {
      expect(auComptoir[o]?.custodian, o).toBeNull();
      expect(typeof auComptoir[o]?.asOf, o).toBe('string');
    }
    for (const o of [A, B]) await scelle(hold, code, o, codes, RIDER);

    const lecture = await lire(hold);
    expect(colisEnMainBoutik(lecture.json), 'Boutik+\'s desk offers the sealed package').toEqual([{ orderId: A, commandes: [A, B], riderId: RIDER, nom: RIDER }]);
    expect(lectures(lecture.board, RIDER).map((r) => [r['orderId'], r['reading']])).toEqual([[A, 'coursier'], [B, 'coursier']]);
    expect(lecture.gardiens, 'custody\'s word asked for each article the stored word did not place with him').toEqual([A, B].sort());
    expect('gardiensPartiel' in lecture.board).toBe(false);
    const stockes = faitsStockes(hold);
    expect([stockes[A]?.custodian, stockes[B]?.custodian], 'the fresh word is stored, not only shown').toEqual([`courier:${RIDER}`, `courier:${RIDER}`]);

    const encore = await lire(hold);
    expect(encore.gardiens, 'a word that already places them with him is not asked again').toEqual([]);
    expect(colisEnMainBoutik(encore.json)).toEqual([{ orderId: A, commandes: [A, B], riderId: RIDER, nom: RIDER }]);
  }, LONG);

  it('control: sealed, and the rider has read since: the board asks custody nothing and the desk offers it', async () => {
    const hold = both();
    const O = 'ord-tat-relu';
    const RIDER = 'rider-tat-relu';
    const { code } = await courseAcceptee(hold, [O], RIDER, 'tat-relu');
    await scelle(hold, code, O, await confirme(hold, code, O, 'tat-relu'), RIDER);
    await vue(hold, code);
    const lecture = await lire(hold);
    expect(lecture.gardiens).toEqual([]);
    expect(colisEnMainBoutik(lecture.json)).toEqual([{ orderId: O, commandes: [O], riderId: RIDER, nom: RIDER }]);
  }, LONG);

  it('control: checked and not sealed: custody places nothing with the rider, the reading stays « ailleurs » and the desk offers nothing', async () => {
    const hold = both();
    const O = 'ord-tat-verifie';
    const RIDER = 'rider-tat-verifie';
    const { code } = await courseAcceptee(hold, [O], RIDER, 'tat-verifie');
    const codes = await confirme(hold, code, O, 'tat-verifie');
    const check = await verifier(hold, code, O, codes.pickup, O);
    expect(check.kind === 'recorded' && check.body['kind'], JSON.stringify(check)).toBe('accepted');
    expect(String(await courant(hold, O))).not.toMatch(/^courier:/);
    const lecture = await lire(hold);
    expect(lectures(lecture.board, RIDER).map((r) => r['reading'])).toEqual(['ailleurs']);
    expect(colisEnMainBoutik(lecture.json)).toEqual([]);
  }, LONG);
});

describe('one board read makes at most 30 custody calls, and says what it could not re-read', () => {
  /** Two packages of ten articles on live courses, each rider's last read dated before any check. */
  async function deuxColis(hold: Hold): Promise<string[][]> {
    const colis: string[][] = [];
    for (let p = 0; p < 2; p += 1) {
      const ids = Array.from({ length: 10 }, (_, i) => `ord-tat-cap-${p}-${i}`);
      const { code } = await courseAcceptee(hold, ids, `rider-tat-cap-${p}`, `tat-cap-${p}`);
      await vue(hold, code);
      colis.push(ids);
    }
    const faits = faitsStockes(hold);
    for (const o of colis.flat()) expect(typeof faits[o]?.asOf, `${o} has a dated word`).toBe('string');
    return colis;
  }

  it('control: the revivals first (their own cap of 20), the lock reads with what is left, never more than 30', async () => {
    const hold = both();
    await deuxColis(hold);
    const une = await lire(hold);
    expect([une.revivals, une.verrous.length]).toEqual([20, 10]);
    expect(une.total).toBeLessThanOrEqual(30);
    const deux = await lire(hold);
    expect([deux.revivals, deux.verrous.length]).toEqual([0, 20]);
    expect(deux.total).toBeLessThanOrEqual(30);
  }, 180_000);

  it('custody\'s word is re-read with what the revivals and lock reads leave, in board order, and a cut is said', async () => {
    const hold = both();
    const [premier] = await deuxColis(hold);
    const une = await lire(hold);
    expect(une.gardiens, 'nothing is left for re-reads on the first read').toEqual([]);
    expect(une.board['gardiensPartiel'], 'the cut is said').toBe(true);
    expect(une.total).toBe(30);
    const deux = await lire(hold);
    expect(deux.gardiens, 'the first articles in board order are re-read').toEqual([...premier!].sort());
    expect(deux.total).toBe(30);
    expect(deux.board['gardiensPartiel'], 'the second package was cut, and that is said').toBe(true);
  }, 180_000);

  it('control: a lock read custody fails, every reading fresh: the board keeps the recorded form of a cut lock list', async () => {
    const hold = both();
    const [A, B] = ['ord-tat-coupe-a', 'ord-tat-coupe-b'];
    const RIDER = 'rider-tat-coupe';
    const DROP = 'DROP-TAT-COUPE';
    const { code, assignmentId } = await courseAcceptee(hold, [A, B], RIDER, 'tat-coupe');
    const codes = await confirme(hold, code, A, 'tat-coupe');
    const chaines: Record<string, Json> = {};
    for (const o of [A, B]) chaines[o] = await scelle(hold, code, o, codes, RIDER);
    await vue(hold, code);
    const arme = await hold.custody!.dispatchFetch('http://custody/produce-shop/secrets/arm', {
      method: 'POST',
      headers: { Authorization: `Bearer ${SHOP_ARM_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId: A, command_id: `arm-${A}`, kind: 'buyer_drop_code', secret: DROP }),
    });
    expect(arme.status, await arme.text()).toBe(200);
    const { custody } = appPorts(hold);
    expect((await custody.depart(code, A, id(`depart-${A}`))).kind).toBe('recorded');
    expect((await custody.arrive(code, A, id(`arrive-${A}`))).kind).toBe('recorded');
    expect(await custody.submitDeliveryEvidence(
      { commandId: id(`e-${A}`), orderId: A, custodySealId: codes.scelle, taskId: chaines[A]!['task_id'] as string, packageId: chaines[A]!['package_id'] as string, artifacts: [], capturedAt: T },
      code,
    )).toMatchObject({ kind: 'recorded' });
    for (let i = 1; i <= 4; i += 1) expect(await custody.confirmDrop({ commandId: id(`d-${i}`), orderId: A, dropCode: `FAUX-${i}` }, code), `try ${i}`).toEqual({ kind: 'refused', reason: 'drop_code_refused' });
    expect(await custody.confirmDrop({ commandId: id('d-5'), orderId: A, dropCode: 'FAUX-5' }, code)).toEqual({ kind: 'refused', reason: 'drop_code_locked' });

    hold.enPanne = (path, orderId) => path === '/produce/drop-code/lock' && orderId === B;
    const lecture = await lire(hold);
    expect(Object.keys(lecture.board).sort()).toEqual(FORME_CODES_COUPES);
    expect(lecture.board['codesBloques']).toEqual([{ assignmentId, riderId: RIDER, orderIds: [A], depuis: expect.any(String) }]);
    expect(lecture.board['codesBloquesPartiel']).toBe(true);
    expect(lecture.gardiens).toEqual([]);
    expect(lectures(lecture.board, RIDER).map((r) => r['reading'])).toEqual(['coursier', 'coursier']);
  }, LONG);

  it('control: no custody to ask: the board keeps the recorded form, the reading « inconnue », undated', async () => {
    const hold = both(true);
    const O = 'ord-tat-sans-fil';
    const RIDER = 'rider-tat-sans-fil';
    const taskId = await commande(hold, [O], 'tat-sans-fil');
    const code = await rider(hold, RIDER);
    const assignmentId = await confier(hold, taskId, RIDER, 'a-tat-sans-fil');
    expect((await appPorts(hold).acts.accepterCourse(code, assignmentId)).ok).toBe(true);
    await vue(hold, code);
    const lecture = await lire(hold);
    expect(Object.keys(lecture.board).sort()).toEqual(FORME_SANS_CUSTODY);
    expect(lectures(lecture.board, RIDER)).toEqual([{ orderId: O, reading: 'inconnue', asOf: null }]);
  }, LONG);

  it('custody does not answer one article\'s fresh read: the board says so, and that article keeps its stored word and its date', async () => {
    const hold = both();
    const O = 'ord-tat-muet';
    const RIDER = 'rider-tat-muet';
    const { code } = await courseAcceptee(hold, [O], RIDER, 'tat-muet');
    const codes = await confirme(hold, code, O, 'tat-muet');
    await scelle(hold, code, O, codes, RIDER);
    const avant = faitsStockes(hold)[O];
    expect(avant?.custodian, 'his last read was at the stall').toBeNull();
    hold.enPanne = (path, orderId) => path === '/produce/custodian' && orderId === O;
    const lecture = await lire(hold);
    expect(appelsDe(hold, '/produce/custodian', O).at(-1)?.status, 'the fresh read was asked, and custody did not answer').toBe(503);
    expect(lecture.board['gardiensPartiel'], 'the unanswered read is said').toBe(true);
    expect(lectures(lecture.board, RIDER)).toEqual([{ orderId: O, reading: 'ailleurs', asOf: avant!.asOf }]);
    expect(faitsStockes(hold)[O], 'the stored word and its date stand').toEqual(avant);
    expect(colisEnMainBoutik(lecture.json)).toEqual([]);
  }, LONG);

  it('the budget never splits a course: a course whose articles do not all fit is not read fresh this time, its stored words stand, and the cut is said', async () => {
    const hold = both();
    // Two packages (a package holds at most ten orders), every article
    // sealed with its rider after his last read, at the stall.
    const A = Array.from({ length: 8 }, (_, i) => `ord-tat-entier-a-${i}`);
    const B = Array.from({ length: 10 }, (_, i) => `ord-tat-entier-b-${i}`);
    const [RA, RB] = ['rider-tat-entier-a', 'rider-tat-entier-b'];
    for (const [ids, riderId, prefix] of [[A, RA, 'tat-entier-a'], [B, RB, 'tat-entier-b']] as const) {
      const { code } = await courseAcceptee(hold, [...ids], riderId, prefix);
      const codes = await confirme(hold, code, ids[0], prefix);
      for (const o of ids) await scelle(hold, code, o, codes, riderId);
    }
    const avant = faitsStockes(hold);
    for (const o of [...A, ...B]) expect(avant[o]?.custodian, o).toBeNull();

    // First read: 18 revivals, 12 lock reads, nothing left for re-reads.
    const une = await lire(hold);
    expect([une.revivals, une.verrous.length, une.gardiens.length]).toEqual([18, 12, 0]);
    // Second read, inside the minute: 18 lock reads leave 12 — all of A's 8, and only 4 of B's 10.
    const deux = await lire(hold);
    expect([deux.revivals, deux.verrous.length]).toEqual([0, 18]);
    expect(deux.gardiens, 'custody is asked for whole courses only: A, and nothing of B').toEqual([...A].sort());
    expect(deux.board['gardiensPartiel'], 'the cut is said').toBe(true);
    const apres = faitsStockes(hold);
    for (const o of A) expect(apres[o]?.custodian, o).toBe(`courier:${RA}`);
    for (const o of B) expect(apres[o], `${o}: the stored word and its date stand`).toEqual(avant[o]);
    expect(new Set(lectures(deux.board, RB).map((r) => r['reading'])), 'never one article with him and its package-mates elsewhere').toEqual(new Set(['ailleurs']));
    expect(colisEnMainBoutik(deux.json), 'the desk is offered whole packages only').toEqual([{ orderId: A[0], commandes: A, riderId: RA, nom: RA }]);
  }, 180_000);
});

describe('a late pickup code is sent again soon after custody answers, never faster than the pace', () => {
  /** O's road into custody fails twice (assign O, then assign P), so its next try is booked two minutes out. */
  async function deuxEchecs(hold: Hold, prefix: string) {
    const [O, P] = [`ord-${prefix}-o`, `ord-${prefix}-p`];
    hold.enPanne = (path) => path === '/produce/order/open' || path === '/produce/secrets/arm';
    const tO = await commande(hold, [O], `${prefix}-o`);
    const tP = await commande(hold, [P], `${prefix}-p`);
    const code = await rider(hold, `rider-${prefix}`);
    await rider(hold, `rider-${prefix}-2`);
    const aO = await confier(hold, tO, `rider-${prefix}`, `a-${prefix}-o`);
    await attendre(() => ouvertures(hold, O), (n) => n === 1, 'the first try never went out');
    // He accepts and waits at the stall.
    expect((await appPorts(hold).acts.accepterCourse(code, aO)).ok).toBe(true);
    await confier(hold, tP, `rider-${prefix}-2`, `a-${prefix}-p`);
    await attendre(() => [ouvertures(hold, O), ouvertures(hold, P)], ([o, p]) => o === 2 && p === 1, 'the second try never went out');
    return { O, P, code };
  }

  it(`custody back after two failed tries: the code reaches custody within ${BORNE_MS / 1000} s on the rider's own reads, and his check is accepted on custody's record`, async () => {
    const hold = both();
    const { O, code } = await deuxEchecs(hold, 'tat-tard');
    hold.enPanne = undefined;
    const t0 = Date.now();
    let lus = 0;
    let arrivee: number | undefined;
    while (Date.now() - t0 <= BORNE_MS) {
      if (Date.now() - t0 >= lus * MOI_POLL_MS) {
        await vue(hold, code);
        lus += 1;
      }
      const recu = armeRecu(hold, O);
      if (recu !== undefined) {
        arrivee = recu.at - t0;
        break;
      }
      await dormir(250);
    }
    expect(arrivee, `the pickup code had not reached custody ${BORNE_MS} ms (one pace plus one rider read) after custody answered again, over ${lus} rider reads`).toBeDefined();
    expect(arrivee!).toBeLessThanOrEqual(BORNE_MS);
    const codes = await confirme(hold, code, O, 'tat-tard');
    const check = await verifier(hold, code, O, codes.pickup, 'tat-tard');
    expect(check.kind === 'recorded' && check.body['kind'], JSON.stringify(check)).toBe('accepted');
    const att = (await custodyOps(hold, `/ops/attestations?orderId=${O}`)).json['attestations'] as Json[];
    expect(att.filter((r) => r['outcome'] === 'accepted').map((r) => r['riderId'])).toEqual(['rider-tat-tard']);
  }, 180_000);

  it('custody back after two failed tries: the founder\'s own board read sends the code again at once', async () => {
    const hold = both();
    const { O } = await deuxEchecs(hold, 'tat-tableau');
    hold.enPanne = undefined;
    const t0 = Date.now();
    expect((await desk(hold).board()).kind).toBe('ok');
    const recu = await attendre(() => armeRecu(hold, O), (a) => a !== undefined, 'the board read never sent the code again', 15_000);
    expect(recu!.at - t0).toBeLessThanOrEqual(BORNE_MS);
  }, LONG);

  it('control: a try already booked within the minute: his reads send nothing early, and the booked try goes out on time', async () => {
    const hold = both();
    const O = 'ord-tat-reserve';
    hold.enPanne = (path) => path === '/produce/order/open' || path === '/produce/secrets/arm';
    const taskId = await commande(hold, [O], 'tat-reserve');
    const code = await rider(hold, 'rider-tat-reserve');
    const assignmentId = await confier(hold, taskId, 'rider-tat-reserve', 'a-tat-reserve');
    await attendre(() => ouvertures(hold, O), (n) => n === 1, 'the first try never went out');
    const echec = appelsDe(hold, '/produce/order/open', O)[0]!.at;
    expect((await appPorts(hold).acts.accepterCourse(code, assignmentId)).ok).toBe(true);
    hold.enPanne = undefined;
    for (let i = 0; i < 3; i += 1) {
      await vue(hold, code);
      await dormir(500);
    }
    await dormir(1_500);
    expect(ouvertures(hold, O), 'a read never runs ahead of a try booked within the pace').toBe(1);
    const recu = await attendre(() => armeRecu(hold, O), (a) => a !== undefined, 'the booked try never went out', 75_000);
    expect(recu!.at - echec, 'the booked try went out on its time').toBeLessThanOrEqual(PAS_MS + 5_000);
  }, 150_000);

  it('control: custody still down: five reads in a row add at most one try', async () => {
    const hold = both();
    const { O, code } = await deuxEchecs(hold, 'tat-panne');
    const avant = ouvertures(hold, O);
    for (let i = 0; i < 5; i += 1) {
      await vue(hold, code);
      await dormir(500);
    }
    await dormir(2_000);
    expect(ouvertures(hold, O) - avant, 'never faster than one wake per pace').toBeLessThanOrEqual(1);
  }, LONG);
});
