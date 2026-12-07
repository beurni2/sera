import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deserialize } from 'node:v8';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { objetCustody } from './objet-custody';
import { annulationAncienne, empreinte, ouvrirSousLesMemesNoms, remettre, type AnnulationAncienne } from './annulation-ancienne';
import { createManualConnectivity } from '../../../apps/rider-app/src/offline/connectivity';
import { httpShiftActs } from '../../../apps/rider-app/src/net/shift-acts';
import { httpRiderSession } from '../../../apps/rider-app/src/net/httpRiderSession';
import { httpCustodyActs } from '../../../apps/rider-app/src/net/custody-acts';
import type { CommandId } from '../../../apps/rider-app/src/offline/commandId';

/**
 * ═══ ONLY THE RIDER SÉRA ASSIGNED TAKES THE GOODS AT THE STALL — both real Workers ═══
 *
 * Sera-Build-Spec SE-I05: « Custody begins only after rider pickup
 * verification … AND custody-seal registration. Pickup also requires assigned
 * session + `pickupVerificationCode`. » SE-I04: « exactly one current
 * custodian ». So:
 *
 *   1. custody's two pickup acts (the check at the stall and the seal) are
 *      taken only from the rider who holds THIS order's accepted course, as
 *      logistics says it; anyone else is refused by name before anything is
 *      written, and logistics silent is « try again », never a pass;
 *   2. « Retirer » on the founder's console ends a course like every other
 *      ending: the pickup code the rider's phone held is replaced at custody
 *      by a fresh one nobody holds, through the producer wire (no custody
 *      ledger write), and the retired order never comes back on the board.
 *
 * Both Workers are the shipped bundles, each behind the other's binding. The
 * rider acts go through the rider app's OWN ports; the outcome is asked of
 * custody's ledger and attestations, of the board, and of the dispatch
 * object's stored snapshot — never of an answer alone. Between the Workers
 * there is only a wire that can HOLD one named call, and, on custody's side,
 * a wire that can make logistics' course answer fail (503, a throw) or come
 * back without its course field, as a logistics one release behind would. It
 * never answers in either Worker's place with a success.
 */

const OPS = 'test-ops-garde';
const INTAKE = 'test-intake-garde';
const VERIFY = 'test-verify-garde';
const CUSTODY_OPS = 'test-custody-ops-garde';
const PRODUCE_KEY = 'test-produce-key-garde';
const LIVREE_KEY = 'test-course-livree-key-garde';
const SUPPLIER = 'supplier-garde-1';
const CUSTODY_SCRIPT = join(import.meta.dirname, '..', '..', 'custody-service', 'dist-worker', 'worker.mjs');
const LONG = 60_000;

type Json = Record<string, unknown>;

interface Appel {
  path: string;
  corps: string;
  /** Custody's status, once it answered. */
  status?: number;
}

interface Hold {
  custody?: Miniflare;
  logistics?: Miniflare;
  logisticsDir: string;
  custodyDir: string;
  /** Every call logistics made to custody, in order. */
  appels: Appel[];
  /** Hold the next logistics→custody call `match` names until `lacher()`. */
  retenir: (match: (path: string, corps: string) => boolean) => { arrivee: () => Promise<void>; lacher: () => void };
  /** Custody's ask « does this rider hold this order's course »: how the wire treats it. */
  annuaire?: 'panne' | 'jette' | 'ancien';
}

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose().catch(() => undefined)));
  live = [];
});

/** The course ask is the verify door WITH an order; the identity ask carries none. */
const estQuestionCourse = (path: string, corps: string): boolean =>
  path === '/verify/rider-code' && (JSON.parse(corps) as Json)['orderId'] !== undefined;

function spawnCustody(hold: Hold): void {
  const mf = new Miniflare({
    modules: [{ type: 'ESModule', path: 'custody-worker.mjs', contents: readFileSync(CUSTODY_SCRIPT, 'utf8') }],
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: hold.custodyDir,
    serviceBindings: {
      LOGISTICS: (async (request: Request) => {
        const url = new URL(request.url);
        const corps = request.method === 'POST' ? await request.clone().text() : '';
        if (hold.annuaire !== undefined && estQuestionCourse(url.pathname, corps)) {
          if (hold.annuaire === 'panne') return new Response('logistics down', { status: 503 });
          if (hold.annuaire === 'jette') throw new Error('logistics unreachable');
          const res = (await hold.logistics!.dispatchFetch(request.url, request as never)) as unknown as Response;
          const { courseAcceptee: _retire, ...avant } = (await res.json()) as Json;
          return Response.json(avant, { status: res.status });
        }
        return hold.logistics!.dispatchFetch(request.url, request as never);
      }) as never,
    },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: CUSTODY_OPS,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
    },
  });
  live.push(mf);
  hold.custody = mf;
}

function both(logisticsDir: string = mkdtempSync(join(tmpdir(), 'garde-logistics-')), custodyDir: string = mkdtempSync(join(tmpdir(), 'garde-custody-'))): Hold {
  const hold: Hold = {
    logisticsDir,
    custodyDir,
    appels: [],
    retenir: () => ({ arrivee: async () => undefined, lacher: () => undefined }),
  };
  let quand: ((path: string, corps: string) => boolean) | undefined;
  let arrive = (): void => undefined;
  let lache: Promise<void> = Promise.resolve();
  const binding = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const corps = request.method === 'POST' ? await request.clone().text() : url.search;
    const appel: Appel = { path: url.pathname, corps };
    hold.appels.push(appel);
    if (quand?.(url.pathname, corps) === true) {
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
    serviceBindings: { CUSTODY: binding as never },
    bindings: {
      SERA_OPS_SECRET: OPS,
      SERA_INTAKE_SECRET: INTAKE,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
    },
  });
  live.push(mf);
  hold.logistics = mf;
  spawnCustody(hold);
  return hold;
}

/**
 * Shop+'s cancel as the release before this one stored it: on a course still
 * live (this release ends such a course at the cancel). Its rows, recorded by
 * that release's own bundles (see annulation-ancienne.ts), are put back under
 * fresh objects, and both Workers of this release wake on them; the answers
 * that release gave before the act come with them.
 */
async function reveille(scenario: string): Promise<{ hold: Hold; f: AnnulationAncienne }> {
  const f = annulationAncienne(scenario);
  const premier = both();
  const ouverts = await ouvrirSousLesMemesNoms(f, premier.logistics!, premier.logisticsDir, OPS, premier.custody!, premier.custodyDir);
  await premier.logistics!.dispose();
  await premier.custody!.dispose();
  live = live.filter((m) => m !== premier.logistics && m !== premier.custody);
  remettre(f, ouverts);
  return { hold: both(premier.logisticsDir, premier.custodyDir), f };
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

/** Logistics' verify door, asked directly on custody's own key. */
async function annuaire(hold: Hold, body: Json): Promise<{ status: number; json: Json }> {
  const res = await hold.logistics!.dispatchFetch('http://logistics/verify/rider-code', {
    method: 'POST',
    headers: { Authorization: `Bearer ${VERIFY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

async function custodyOps(hold: Hold, path: string, body?: unknown): Promise<{ status: number; json: Json }> {
  const res = await hold.custody!.dispatchFetch(`http://custody${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${CUSTODY_OPS}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

/** The rider door as the wire carries it: status and body exactly as custody answered. */
async function porteCoursier(hold: Hold, path: string, code: string, body: Json): Promise<{ status: number; json: Json }> {
  const res = await hold.custody!.dispatchFetch(`http://custody${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${code}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

/** A rider door on logistics, raw, as the wire carries it: the decline has no port in the rider app. */
async function porteLogistique(hold: Hold, path: string, code: string, body: Json): Promise<{ status: number; json: Json }> {
  const res = await hold.logistics!.dispatchFetch(`http://logistics${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${code}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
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

const id = (s: string) => s as CommandId;
const T = '2026-11-30T09:00:00.000Z';
const LOC = { zone: 'Gounghin, Ouagadougou', landmark: 'La pharmacie du marché', directions: '', maskedRelay: '' };
const WIN = { start: T, end: '2099-01-01T00:00:00.000Z' };
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };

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

async function faits(hold: Hold, orderId: string, colis?: Json): Promise<void> {
  await intake(hold, '/intake/funding', { orderId, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T, ...(colis === undefined ? {} : { package: colis }) });
  await intake(hold, '/intake/readiness', { orderId, ready: true, asOf: T, supplierRef: SUPPLIER });
}

/** REPRENDRE-1 — a paid order stays until its road ends; these courses leave
 *  because Shop+ cancelled them (the supplier refused). */
async function annulee(hold: Hold, orderId: string): Promise<void> {
  await intake(hold, '/intake/funding', { orderId, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: T });
}

async function commande(hold: Hold, orderId: string): Promise<string> {
  await faits(hold, orderId);
  const composed = await ops(hold, '/ops/task', { command_id: `t-${orderId}`, orderId, location: LOC, window: WIN });
  expect(composed.json['ok'], JSON.stringify(composed.json)).toBe(true);
  return composed.json['taskId'] as string;
}

async function confier(hold: Hold, taskId: string, riderId: string, commandId: string): Promise<string> {
  const granted = await ops(hold, '/ops/assign', { command_id: commandId, taskId, riderId });
  expect(granted.json['ok'], JSON.stringify(granted.json)).toBe(true);
  return (granted.json['assignment'] as Json)['assignmentId'] as string;
}

async function attendre<V>(lire: () => Promise<V> | V, fini: (v: V) => boolean, pourquoi: string): Promise<V> {
  let v = await lire();
  for (let i = 0; i < 80 && !fini(v); i += 1) {
    await new Promise((r) => setTimeout(r, 250));
    v = await lire();
  }
  if (!fini(v)) throw new Error(`${pourquoi} — last: ${JSON.stringify(v)}`);
  return v;
}

const armeRepondu = (hold: Hold, commandId: string, orderId?: string): Appel | undefined =>
  hold.appels.find((a) => a.path === '/produce/secrets/arm' && a.status !== undefined
    && (JSON.parse(a.corps) as Json)['command_id'] === commandId
    && (orderId === undefined || (JSON.parse(a.corps) as Json)['orderId'] === orderId));

/** Custody answered the course's first arm, for each of its orders. */
const pickupArme = (hold: Hold, assignmentId: string, orderIds: readonly string[]) =>
  attendre(() => orderIds.every((o) => armeRepondu(hold, `arm-pickup-${assignmentId}`, o)?.status === 200), (v) => v, 'the pickup code was never armed');

/** Accept, then the supplier types the code the rider says: the custody codes arrive on his session. */
async function accepteEtConfirme(hold: Hold, code: string, assignmentId: string, orderId: string, tag: string): Promise<{ pickup: string; scelle: string }> {
  expect((await appPorts(hold).acts.accepterCourse(code, assignmentId)).ok).toBe(true);
  const avant = await vue(hold, code);
  expect(await intake(hold, '/intake/ramassage/verify', { command_id: `r-${tag}`, orderId, code: avant?.['codeRamassage'] })).toEqual({ ok: true, verdict: 'confirme' });
  const apres = await vue(hold, code);
  expect(typeof apres?.['codeVerification'], 'the accepted, confirmed course carries its pickup code').toBe('string');
  return { pickup: apres!['codeVerification'] as string, scelle: apres!['codeScelle'] as string };
}

const verifier = (hold: Hold, code: string, orderId: string, pickup: string, tag: string) =>
  appPorts(hold).custody.verifyPickup(
    { commandId: id(`v-${tag}`), orderId, presentedPickupCode: pickup, evidenceBundleId: `ev-${tag}`, dwellSec: 150, checkResults: ALL_PASS },
    code,
  );

const sceller = (hold: Hold, code: string, orderId: string, seal: string, tag: string) =>
  appPorts(hold).custody.beginCustody({ commandId: id(`b-${tag}`), orderId, custodySealId: seal, sealPhotoRefs: [] }, code);

/** What custody's own records say about one order: ledger entries, its custodian, who checked and who sealed. */
async function registre(hold: Hold, orderId: string) {
  const led = (await custodyOps(hold, `/ops/ledger?orderId=${orderId}`)).json;
  const att = (await custodyOps(hold, `/ops/attestations?orderId=${orderId}`)).json;
  return {
    entries: ((led['entries'] as unknown[] | undefined) ?? []).length,
    custodian: (led['currentCustodian'] as string | null | undefined) ?? null,
    checks: ((att['attestations'] as Json[] | undefined) ?? []).map((r) => `${String(r['riderId'])}:${String(r['outcome'])}`),
    seals: ((att['custodyTaken'] as Json[] | undefined) ?? []).map((r) => String(r['riderId'])),
  };
}

/** Every stored value of the dispatch object, straight off its SQLite file. */
function lu<V>(dir: string, key: string): V | undefined {
  const walk = (d: string): V | undefined => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) {
        const v = walk(p);
        if (v !== undefined) return v;
      } else if (f.endsWith('.sqlite') && f !== 'metadata.sqlite') {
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
const outboxChaud = (hold: Hold): Record<string, Json> => lu<Record<string, Json>>(hold.logisticsDir, 'snap:custody-outbox:v1') ?? {};

const NOT_ASSIGNED = { kind: 'refused', reason: 'rider_not_assigned' };

describe('only the rider Séra assigned takes the goods at the stall', () => {
  it('another rider is refused by name on the check and the seal, nothing is written, and the assigned rider\'s own pickup then goes through', async () => {
    const hold = both();
    const O = 'ord-garde-autre';
    const taskId = await commande(hold, O);
    const codeA = await rider(hold, 'rider-garde-a');
    const codeB = await rider(hold, 'rider-garde-b');
    const as = await confier(hold, taskId, 'rider-garde-a', 'a-autre');
    await pickupArme(hold, as, [O]);
    const { pickup, scelle } = await accepteEtConfirme(hold, codeA, as, O, 'autre');
    const avant = await registre(hold, O);

    expect(await verifier(hold, codeB, O, pickup, 'autre-b'), 'another rider\'s check is refused by name').toEqual(NOT_ASSIGNED);
    expect(await sceller(hold, codeB, O, scelle, 'autre-b'), 'another rider\'s seal is refused by name').toEqual(NOT_ASSIGNED);
    const apres = await registre(hold, O);
    expect(apres, 'nothing was written for the other rider').toEqual(avant);
    expect(apres.checks.some((c) => c.startsWith('rider-garde-b')), 'no check by the other rider').toBe(false);

    // The assigned rider's own pickup still goes through.
    const check = await verifier(hold, codeA, O, pickup, 'autre-a');
    expect(check.kind === 'recorded' && check.body['kind'], JSON.stringify(check)).toBe('accepted');
    expect((await sceller(hold, codeA, O, scelle, 'autre-a')).kind).toBe('recorded');
    expect((await registre(hold, O)).custodian).toBe('courier:rider-garde-a');
  }, LONG);
});

describe('« Retirer » replaces the pickup code like every other ending', () => {
  it('the founder retires an accepted course after the supplier confirmed: the rider\'s code is refused by name, the ledger never names a courier, custody holds a fresh code, and the order never comes back', async () => {
    // Composed, assigned (custody answered the first pickup arm 200), accepted,
    // the supplier confirmed the code the rider said, then Shop+'s cancel
    // stored on the live course by the release before this one: its recorded
    // rows, woken here.
    const { hold, f } = await reveille('garde-retire');
    expect(empreinte(f), 'the rows as the base release wrote them').toBe('dd4ce934f307e4ad069964f3aabee8a25fa2ff965dfe804d69d82eadbb65afc8');
    const O = 'ord-garde-retire';
    const { code, assignmentId: as, pickup, scelle } = f.answers as { code: string; assignmentId: string; pickup: string; scelle: string };
    expect(f.answers['ramassage'], 'the supplier confirmed the code the rider said').toEqual({ ok: true, verdict: 'confirme' });
    expect(typeof pickup, 'the accepted, confirmed course carried its pickup code').toBe('string');
    expect(f.answers['annulation'], 'the cancel that release stored').toEqual({ ok: true, orderId: O, applied: true });

    // The replacement is held on the wire, so the rider's tap lands before custody has it.
    const tenue = hold.retenir((path, corps) => path === '/produce/secrets/arm' && corps.includes(`"arm-pickup-fin-${as}"`));
    const retire = await ops(hold, '/ops/order/retirer', { command_id: 'ret-1', orderId: O });
    expect(retire.json, JSON.stringify(retire.json)).toMatchObject({ ok: true, status: 'retire' });

    // ── The rider at the stall: custody's own answers, exactly as the wire carries them
    // (the rider app's walk of this moment copies both) ──
    const brut = {
      verification: await porteCoursier(hold, '/rider/verification', code, {
        orderId: O, command_id: 'v-retire-brut', presentedPickupCode: pickup, evidenceBundleId: 'ev-retire', dwellSec: 150, checkResults: ALL_PASS,
      }),
      sceau: await porteCoursier(hold, '/rider/custody/begin', code, { orderId: O, command_id: 'b-retire-brut', custodySealId: scelle, sealPhotoRefs: [] }),
    };
    expect(brut).toEqual({
      verification: { status: 403, json: { ok: false, reason: 'rider_not_assigned' } },
      sceau: { status: 403, json: { ok: false, reason: 'rider_not_assigned' } },
    });
    expect(await verifier(hold, code, O, pickup, 'retire')).toEqual(NOT_ASSIGNED);
    expect(await sceller(hold, code, O, scelle, 'retire')).toEqual(NOT_ASSIGNED);
    const r = await registre(hold, O);
    expect(r.custodian, 'the ledger never names a courier').toBeNull();
    expect(r.checks).toEqual([]);
    expect(r.seals).toEqual([]);
    // Nothing is in his hands, so his day can end.
    expect((await appPorts(hold).acts.endShift(code)).ok).toBe(true);

    // ── The replacement: kept in the hot outbox until custody has it, then gone ──
    await tenue.arrivee();
    expect(outboxChaud(hold)[O], 'the row waits for custody to hold the fresh code').toMatchObject({ phase: 'arm', retire: true, assignmentId: as });
    tenue.lacher();
    const remplace = await attendre(() => armeRepondu(hold, `arm-pickup-fin-${as}`, O), (a) => a !== undefined, 'the retired course\'s code was never replaced');
    expect(remplace.status, 'custody took the fresh code').toBe(200);
    expect((JSON.parse(remplace.corps) as Json)['secret'], 'the fresh code is not the one his phone held').not.toBe(pickup);
    await attendre(() => outboxChaud(hold)[O], (row) => row === undefined, 'the row stayed hot after custody took the fresh code');

    // ── The order does not come back: board, « à préparer », compose, re-run ──
    const board = (await ops(hold, '/ops/board')).json['board'] as { queued: Json[]; assignments: Json[] };
    expect(JSON.stringify(board.queued)).not.toContain(O);
    expect(JSON.stringify(board.assignments)).not.toContain(O);
    expect(JSON.stringify((await ops(hold, '/ops/a-preparer')).json)).not.toContain(O);
    expect((await ops(hold, '/ops/task', { command_id: 't-encore', orderId: O, location: LOC, window: WIN })).json['ok']).not.toBe(true);
    expect((await ops(hold, '/ops/order/retirer', { command_id: 'ret-2', orderId: O })).json).toEqual({ ok: true, status: 'inconnu' });
    expect(outboxChaud(hold)[O], 'a board read and a re-run never make it hot again').toBeUndefined();

    // ── Custody's own word, by the founder's hand, last: the old code opens nothing ──
    const sonde = await objetCustody(hold.custody!, 'POST', '/verification', {
      orderId: O, command_id: 'sonde-vieux', riderId: 'rider-garde-sonde', presentedPickupCode: pickup,
      evidenceBundleId: 'ev-sonde', dwellSec: 150, checkResults: ALL_PASS, at: T,
    });
    expect(sonde.json, JSON.stringify(sonde.json)).toMatchObject({ ok: false, reason: 'pickup_code_refused' });
    expect((await registre(hold, O)).custodian).toBeNull();
  }, LONG);

  it('take-back with the replacement held: the rider who held the code is refused by name, and he is never custodian', async () => {
    const hold = both();
    const O = 'ord-garde-reprise';
    const taskId = await commande(hold, O);
    const code = await rider(hold, 'rider-garde-reprise');
    const as = await confier(hold, taskId, 'rider-garde-reprise', 'a-reprise');
    await pickupArme(hold, as, [O]);
    const { pickup, scelle } = await accepteEtConfirme(hold, code, as, O, 'reprise');

    const tenue = hold.retenir((path, corps) => path === '/produce/secrets/arm' && corps.includes(`"arm-pickup-fin-${as}"`));
    const back = await ops(hold, '/ops/assignment/take-back', { command_id: 'tb-1', assignmentId: as, custodyNotBegun: true });
    expect(back.json['ok'], JSON.stringify(back.json)).toBe(true);
    await tenue.arrivee();

    expect(await verifier(hold, code, O, pickup, 'reprise'), 'the old code with the replacement still on the wire').toEqual(NOT_ASSIGNED);
    expect(await sceller(hold, code, O, scelle, 'reprise')).toEqual(NOT_ASSIGNED);
    const r = await registre(hold, O);
    expect(r.custodian).not.toBe('courier:rider-garde-reprise');
    expect(r.checks).toEqual([]);

    tenue.lacher();
    const remplace = await attendre(() => armeRepondu(hold, `arm-pickup-fin-${as}`, O), (a) => a !== undefined, 'the take-back never replaced the code');
    expect(remplace.status).toBe(200);
  }, LONG);

  it('take-back with nothing held: once the replacement landed, the old code is still refused and nobody is custodian', async () => {
    const hold = both();
    const O = 'ord-garde-reprise-libre';
    const taskId = await commande(hold, O);
    const code = await rider(hold, 'rider-garde-libre');
    const as = await confier(hold, taskId, 'rider-garde-libre', 'a-libre');
    await pickupArme(hold, as, [O]);
    const { pickup } = await accepteEtConfirme(hold, code, as, O, 'libre');
    expect((await ops(hold, '/ops/assignment/take-back', { command_id: 'tb-libre', assignmentId: as, custodyNotBegun: true })).json['ok']).toBe(true);
    await attendre(() => armeRepondu(hold, `arm-pickup-fin-${as}`, O)?.status, (s) => s === 200, 'the take-back never replaced the code');
    expect((await verifier(hold, code, O, pickup, 'libre')).kind).toBe('refused');
    expect((await registre(hold, O)).custodian).toBeNull();
  }, LONG);

  for (const fin of ['take-back', 'decline'] as const) {
    it(`« Retirer » after a ${fin} whose fresh code custody already holds: no second code is sent, the row leaves, the first code stays refused, and a re-run finds nothing`, async () => {
      const hold = both();
      const O = `ord-garde-fin-${fin}`;
      const riderId = `rider-garde-fin-${fin}`;
      const taskId = await commande(hold, O);
      const code = await rider(hold, riderId);
      const as = await confier(hold, taskId, riderId, `a-fin-${fin}`);
      await pickupArme(hold, as, [O]);
      const premier = (JSON.parse(armeRepondu(hold, `arm-pickup-${as}`, O)!.corps) as Json)['secret'] as string;
      if (fin === 'take-back') {
        await accepteEtConfirme(hold, code, as, O, `fin-${fin}`);
        expect((await ops(hold, '/ops/assignment/take-back', { command_id: 'tb-fin', assignmentId: as, custodyNotBegun: true })).json['ok']).toBe(true);
      } else {
        expect((await porteLogistique(hold, '/rider/assignment/decline', code, { assignmentId: as })).status).toBe(200);
      }
      await attendre(() => armeRepondu(hold, `arm-pickup-fin-${as}`, O)?.status, (s) => s === 200, `the ${fin} never replaced the code`);

      await annulee(hold, O);
      // Custody, asked at the cancel, names no courier: the waiting task already ended there, and « Retirer » finds nothing left.
      const retire = await ops(hold, '/ops/order/retirer', { command_id: `ret-fin-${fin}`, orderId: O });
      expect(retire.json, JSON.stringify(retire.json)).toMatchObject({ ok: true, status: 'inconnu' });
      expect(outboxChaud(hold)[O], 'the ending already gave custody its fresh code: the row leaves with the order').toBeUndefined();
      const arms = hold.appels
        .filter((a) => a.path === '/produce/secrets/arm' && (JSON.parse(a.corps) as Json)['orderId'] === O)
        .map((a) => [(JSON.parse(a.corps) as Json)['command_id'], a.status]);
      expect(arms, 'the first code and its one replacement, nothing refused').toEqual([[`arm-pickup-${as}`, 200], [`arm-pickup-fin-${as}`, 200]]);

      if (fin === 'take-back') expect(await verifier(hold, code, O, premier, `fin-${fin}`)).toEqual(NOT_ASSIGNED);
      const sonde = await objetCustody(hold.custody!, 'POST', '/verification', {
        orderId: O, command_id: `sonde-fin-${fin}`, riderId: 'rider-garde-sonde', presentedPickupCode: premier,
        evidenceBundleId: `ev-sonde-fin-${fin}`, dwellSec: 150, checkResults: ALL_PASS, at: T,
      });
      expect(sonde.json, JSON.stringify(sonde.json)).toMatchObject({ ok: false, reason: 'pickup_code_refused' });
      expect((await ops(hold, '/ops/order/retirer', { command_id: `ret-fin-${fin}-2`, orderId: O })).json).toEqual({ ok: true, status: 'inconnu' });
      expect((await registre(hold, O)).custodian).toBeNull();
    }, LONG);
  }

  it('« Retirer » while the fresh code is still on its way: a re-run in that window finds nothing and names nothing removed; once custody holds the code, the row leaves', async () => {
    // Composed, assigned (custody answered the first pickup arm 200), accepted,
    // the supplier confirmed the code the rider said, then Shop+'s cancel
    // stored on the live course by the release before this one: its recorded
    // rows, woken here.
    const { hold, f } = await reveille('garde-retire-tenu');
    expect(empreinte(f), 'the rows as the base release wrote them').toBe('f9aa446c456a3e64621d6364beee0c131315950cef48e91931d088901feaac53');
    const O = 'ord-garde-retire-tenu';
    const as = f.answers['assignmentId'] as string;
    expect(f.answers['ramassage'], 'the supplier confirmed the code the rider said').toEqual({ ok: true, verdict: 'confirme' });
    expect(typeof f.answers['pickup'], 'the accepted, confirmed course carried its pickup code').toBe('string');
    expect(f.answers['annulation'], 'the cancel that release stored').toEqual({ ok: true, orderId: O, applied: true });

    const tenue = hold.retenir((path, corps) => path === '/produce/secrets/arm' && corps.includes(`"arm-pickup-fin-${as}"`));
    expect((await ops(hold, '/ops/order/retirer', { command_id: 'ret-tenu-1', orderId: O })).json).toMatchObject({ ok: true, status: 'retire' });
    await tenue.arrivee();
    expect(outboxChaud(hold)[O]).toMatchObject({ phase: 'arm', retire: true, assignmentId: as });
    expect((await ops(hold, '/ops/order/retirer', { command_id: 'ret-tenu-2', orderId: O })).json, 'a re-run while the code is on its way').toEqual({ ok: true, status: 'inconnu' });

    tenue.lacher();
    const remplace = await attendre(() => armeRepondu(hold, `arm-pickup-fin-${as}`, O), (a) => a !== undefined, 'the fresh code never reached custody');
    expect(remplace.status).toBe(200);
    await attendre(() => outboxChaud(hold)[O], (row) => row === undefined, 'the row stayed after custody took the fresh code');
  }, LONG);
});

describe('the assigned rider\'s honest pickup, and the course answer the stand-ins copy', () => {
  it('a two-article package: the one code and the one seal open BOTH articles for the assigned rider, and another rider is refused on the second', async () => {
    const hold = both();
    const A = 'ord-garde-colis-a';
    const B = 'ord-garde-colis-b';
    const COLIS = { packageId: 'col-garde-1', orderIds: [A, B] };
    await faits(hold, A, COLIS);
    await faits(hold, B, COLIS);
    const composed = await ops(hold, '/ops/task', {
      command_id: 't-colis', orderId: A, location: LOC, window: WIN,
      articles: [{ orderId: A, libelle: 'Le pagne wax' }, { orderId: B, libelle: 'Les sandales' }],
    });
    expect(composed.json, JSON.stringify(composed.json)).toMatchObject({ ok: true, colis: { orderIds: [A, B] } });
    const code = await rider(hold, 'rider-garde-colis');
    const autre = await rider(hold, 'rider-garde-colis-autre');
    const as = await confier(hold, composed.json['taskId'] as string, 'rider-garde-colis', 'a-colis');
    await pickupArme(hold, as, [A, B]);
    const { pickup, scelle } = await accepteEtConfirme(hold, code, as, A, 'colis');

    expect(await verifier(hold, autre, B, pickup, 'colis-autre')).toEqual(NOT_ASSIGNED);
    for (const o of [A, B]) {
      const check = await verifier(hold, code, o, pickup, `colis-${o}`);
      expect(check.kind === 'recorded' && check.body['kind'], `${o}: ${JSON.stringify(check)}`).toBe('accepted');
      expect((await sceller(hold, code, o, scelle, `colis-${o}`)).kind, o).toBe('recorded');
    }
    for (const o of [A, B]) expect((await registre(hold, o)).custodian, o).toBe('courier:rider-garde-colis');
  }, LONG);

  it('logistics\' answer is exactly what custody\'s stand-ins give: the rider alone without an order, the course question yes only for the accepted course\'s rider', async () => {
    const hold = both();
    const O = 'ord-garde-forme';
    const taskId = await commande(hold, O);
    const code = await rider(hold, 'rider-garde-forme');
    const autre = await rider(hold, 'rider-garde-forme-autre');
    expect(await annuaire(hold, { code })).toEqual({ status: 200, json: { ok: true, riderId: 'rider-garde-forme' } });
    const as = await confier(hold, taskId, 'rider-garde-forme', 'a-forme');
    // Offered, not yet accepted: no.
    expect(await annuaire(hold, { code, orderId: O })).toEqual({ status: 200, json: { ok: true, riderId: 'rider-garde-forme', courseAcceptee: false } });
    expect((await appPorts(hold).acts.accepterCourse(code, as)).ok).toBe(true);
    expect(await annuaire(hold, { code, orderId: O })).toEqual({ status: 200, json: { ok: true, riderId: 'rider-garde-forme', courseAcceptee: true } });
    expect(await annuaire(hold, { code: autre, orderId: O })).toEqual({ status: 200, json: { ok: true, riderId: 'rider-garde-forme-autre', courseAcceptee: false } });
    expect(await annuaire(hold, { code, orderId: 'ord-jamais-vue' })).toEqual({ status: 200, json: { ok: true, riderId: 'rider-garde-forme', courseAcceptee: false } });
    // Without an order, and for a code the book does not know: today's answers, unchanged.
    expect(await annuaire(hold, { code })).toEqual({ status: 200, json: { ok: true, riderId: 'rider-garde-forme' } });
    expect((await annuaire(hold, { code: 'SR-ZZZZ-ZZZZ-ZZZZ', orderId: O })).status).toBe(401);
  }, LONG);

  it('logistics silent, down, or one release behind: the stall answers « try again » (503), writes nothing, and the same check goes through once logistics answers', async () => {
    const hold = both();
    const O = 'ord-garde-panne';
    const taskId = await commande(hold, O);
    const code = await rider(hold, 'rider-garde-panne');
    const as = await confier(hold, taskId, 'rider-garde-panne', 'a-panne');
    await pickupArme(hold, as, [O]);
    const { pickup } = await accepteEtConfirme(hold, code, as, O, 'panne');
    const avant = await registre(hold, O);

    for (const mode of ['panne', 'jette', 'ancien'] as const) {
      hold.annuaire = mode;
      const brut = await porteCoursier(hold, '/rider/verification', code, {
        orderId: O, command_id: `v-panne-${mode}`, presentedPickupCode: pickup, evidenceBundleId: 'ev-panne', dwellSec: 150, checkResults: ALL_PASS,
      });
      expect(brut, mode).toEqual({ status: 503, json: { ok: false, reason: 'rider_directory_unavailable' } });
      expect(await verifier(hold, code, O, pickup, `panne-${mode}`), mode).toEqual({ kind: 'unreachable', reason: 'rider_directory_unavailable' });
      expect(await registre(hold, O), `${mode}: nothing written`).toEqual(avant);
    }

    hold.annuaire = undefined;
    const check = await verifier(hold, code, O, pickup, 'panne-retour');
    expect(check.kind === 'recorded' && check.body['kind'], JSON.stringify(check)).toBe('accepted');
  }, LONG);
});
