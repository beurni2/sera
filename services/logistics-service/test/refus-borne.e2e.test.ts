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
import { annulationAncienne, empreinte, ouvrirSousLesMemesNoms, remettre, type AnnulationAncienne } from './annulation-ancienne';

/**
 * ═══ A REFUSED ORDER LEAVES THE HOT FACTS — on the REAL Worker ═══
 *
 * A paid order its supplier refuses reaches dispatch as two facts on Shop+'s
 * funding wire, `funded` then `cancelled`, and never a course. Once no task,
 * no course and no package course carries it, its facts leave the hot
 * projections in the same save, for the order's own record — the record a
 * closed course's facts already live in — and every later fact for it is
 * answered there, by the same rules. « Retirer » keeps custody's word on an
 * order it forgets only when that word places the parcel with a courier.
 * Every size and fact is read back from the object's SQLite file.
 */

const OPS = 'test-ops-refus-borne';
const INTAKE = 'test-intake-refus-borne';
const VERIFY = 'test-verify-refus-borne';
const LIVREE = 'test-livree-refus-borne';
const PRODUCE = 'test-produce-refus-borne';
const CUSTODY_OPS = 'test-custody-ops-refus-borne';
const CUSTODY_SCRIPT = join(import.meta.dirname, '..', '..', 'custody-service', 'dist-worker', 'worker.mjs');

/** How many paid orders the supplier refuses in R5 (test-only). */
const N_REFUS = Number(process.env['REFUS_COMMANDES'] ?? 300);
/** How far the hot projections may move while they are refused: a counter's digits (test-only). */
const BORNE_PLATE = 256;
const HEURE = 3_600_000;

type Json = Record<string, unknown>;

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose()));
  live = [];
});

function logistique(custody?: (request: Request) => Promise<Response>, dir: string = mkdtempSync(join(tmpdir(), 'refus-borne-'))): { mf: Miniflare; dir: string } {
  const mf = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: dir,
    ...(custody !== undefined ? { serviceBindings: { CUSTODY: custody as never } } : {}),
    bindings: {
      SERA_OPS_SECRET: OPS,
      SERA_INTAKE_SECRET: INTAKE,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_COURSE_LIVREE_SECRET: LIVREE,
      ...(custody !== undefined ? { SERA_PRODUCE_SECRET: PRODUCE } : {}),
    },
  });
  live.push(mf);
  return { mf, dir };
}

/**
 * The REAL custody Worker behind logistics' binding. `retenirReponse` holds
 * one custody ANSWER on its way back — custody has already answered, the
 * answer is late — while other requests run, as a slow network does.
 */
function custodyVraie(logistics: () => Miniflare, dir: string = mkdtempSync(join(tmpdir(), 'refus-borne-custody-'))) {
  const custody = new Miniflare({
    modules: [{ type: 'ESModule', path: 'custody-worker.mjs', contents: readFileSync(CUSTODY_SCRIPT, 'utf8') }],
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: dir,
    serviceBindings: { LOGISTICS: ((request: Request) => logistics().dispatchFetch(request.url, request as never)) as never },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: CUSTODY_OPS,
      SERA_PRODUCE_SECRET: PRODUCE,
      SHOP_ARM_SECRET: 'test-shop-arm-refus-borne',
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_COURSE_LIVREE_SECRET: LIVREE,
    },
  });
  live.push(custody);
  let quand: ((path: string, search: string) => boolean) | undefined;
  let arrive = (): void => undefined;
  let lache: Promise<void> = Promise.resolve();
  const binding = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const reponse = (await custody.dispatchFetch(request.url, request as never)) as unknown as Response;
    if (quand?.(url.pathname, url.search) !== true) return reponse;
    quand = undefined;
    const corps = await reponse.text();
    arrive();
    await lache;
    return new Response(corps, { status: reponse.status, headers: { 'Content-Type': 'application/json' } });
  };
  const retenirReponse = (match: (path: string, search: string) => boolean) => {
    let lacher = (): void => undefined;
    lache = new Promise<void>((r) => (lacher = r));
    const arrivee = new Promise<void>((r) => (arrive = r));
    quand = match;
    return {
      arrivee: () => Promise.race([arrivee, new Promise<never>((_, non) => setTimeout(() => non(new Error('the held custody answer never came')), 10_000))]),
      lacher: () => lacher(),
    };
  };
  return { custody, dir, binding, retenirReponse };
}

/**
 * Shop+'s cancel as the release before this one stored it: on a course still
 * live (this release ends such a course at the cancel). Its rows, recorded by
 * that release's own bundles (see annulation-ancienne.ts), are put back under
 * fresh objects, and both Workers of this release wake on them; the answers
 * that release gave before the act come with them.
 */
async function reveille(scenario: string): Promise<{ vraie: ReturnType<typeof custodyVraie>; mf: Miniflare; dir: string; f: AnnulationAncienne }> {
  const f = annulationAncienne(scenario);
  let avant!: Miniflare;
  const premiere = custodyVraie(() => avant);
  const ouverte = logistique(premiere.binding);
  avant = ouverte.mf;
  const ouverts = await ouvrirSousLesMemesNoms(f, ouverte.mf, ouverte.dir, OPS, premiere.custody, premiere.dir);
  await ouverte.mf.dispose();
  await premiere.custody.dispose();
  live = live.filter((m) => m !== ouverte.mf && m !== premiere.custody);
  remettre(f, ouverts);
  let lg!: Miniflare;
  const vraie = custodyVraie(() => lg, premiere.dir);
  const { mf, dir } = logistique(vraie.binding, ouverte.dir);
  lg = mf;
  return { vraie, mf, dir, f };
}

function stored(dir: string): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  const walk = (d: string): void => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (f.endsWith('.sqlite') && f !== 'metadata.sqlite') {
        // The Worker keeps writing this file while the test reads it; without a
        // busy wait a read that lands on a write throws « database is locked ».
        const db = new DatabaseSync(p, { readOnly: true, timeout: 2_000 });
        for (const row of db.prepare('SELECT key, value FROM _cf_KV').all() as { key: string; value: Uint8Array }[]) out.set(row.key, row.value);
        db.close();
      }
    }
  };
  walk(dir);
  return out;
}

function lu<T>(dir: string, key: string): T | undefined {
  const v = stored(dir).get(key);
  return v === undefined ? undefined : (deserialize(Buffer.from(v)) as T);
}

const taille = (dir: string, key: string): number => stored(dir).get(key)?.byteLength ?? 0;

type Projections = { funding: Record<string, Json>; readiness: Record<string, Json>; colis: Record<string, Json> };
const chaudes = (dir: string): Projections => lu<Projections>(dir, 'snap:projections:v1')!;
const estChaude = (dir: string, orderId: string): boolean => {
  const p = chaudes(dir);
  return p.funding[orderId] !== undefined || p.readiness[orderId] !== undefined || p.colis[orderId] !== undefined;
};

function portes(mf: Miniflare) {
  const call = async (key: string, path: string, body?: unknown): Promise<{ status: number; json: Json }> => {
    const res = await mf.dispatchFetch(`http://logistics${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Json };
  };
  const fetchFn = ((url: string, init?: RequestInit) => mf.dispatchFetch(url, init as never)) as never;
  const net = createManualConnectivity('online');
  return {
    ops: (path: string, body?: unknown) => call(OPS, path, body),
    intake: (path: string, body: unknown) => call(INTAKE, path, body),
    produce: (path: string, body: unknown) => call(LIVREE, path, body),
    acts: httpShiftActs('http://logistics', net, fetchFn),
    session: httpRiderSession('http://logistics', net, fetchFn),
  };
}

type Portes = ReturnType<typeof portes>;

const LOC = { zone: 'Gounghin, Ouagadougou', landmark: 'Face à la pharmacie', directions: '', maskedRelay: '' };
const fenetre = () => ({ start: new Date().toISOString(), end: new Date(Date.now() + 8 * HEURE).toISOString() });
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };

/** Four instants in the past, in order: what the facts say they are « as of ». */
function instants(): [string, string, string, string] {
  const now = Date.now();
  return [new Date(now - 4 * HEURE).toISOString(), new Date(now - 3 * HEURE).toISOString(), new Date(now - 2 * HEURE).toISOString(), new Date(now - HEURE).toISOString()];
}

const finance = (orderId: string, status: 'funded' | 'cancelled', asOf: string, colis?: Json) => ({ orderId, status, paymentMode: 'FULL_PREPAY', asOf, ...(colis !== undefined ? { package: colis } : {}) });

async function intake(d: Portes, path: string, body: unknown): Promise<Json> {
  const r = await d.intake(path, body);
  expect(r.status, `${path} ${JSON.stringify(r.json)}`).toBe(200);
  return r.json;
}

/** Boutik+'s task wire, as the producer posts it. */
const evenement = (commandId: string, orderId: string, taskId: string, asOf: string, task: Json = {}) => ({
  name: 'logistics.task_ready.v1',
  envelope: { command_id: commandId, correlation_id: `corr-${orderId}`, aggregateVersion: 1, actor: 'boutik-plus:offer-service', serverTime: asOf, version: '1' },
  payload: { task: { type: 'delivery', id: taskId, orderId, location: LOC, window: fenetre(), status: 'ready', ...task } },
});

const REFUSEE = { status: 422, json: { ok: false, admitted: false, reason: 'order_cancelled' } };

/** Every answer a later fact or act gets for a refused order: the answers this door gives while its facts are hot. */
async function memesReponses(d: Portes, orderId: string, t: [string, string, string, string], avecPret: boolean, tag: string): Promise<void> {
  const [t0, t1, t2, t3] = t;
  expect(await d.intake('/intake/funding', finance(orderId, 'funded', t1))).toEqual({ status: 200, json: { ok: true, orderId, applied: false, reason: 'older_fact_ignored' } });
  expect(await d.intake('/intake/funding', finance(orderId, 'funded', t3))).toEqual({ status: 200, json: { ok: true, orderId, applied: false, reason: 'order_cancelled' } });
  expect(await d.intake('/intake/funding', finance(orderId, 'cancelled', t2))).toEqual({ status: 200, json: { ok: true, orderId, applied: true } });
  if (avecPret) {
    expect(await d.intake('/intake/readiness', { orderId, ready: true, asOf: t0, supplierRef: 'sup-refus' })).toEqual({ status: 200, json: { ok: true, orderId, applied: false, reason: 'older_fact_ignored' } });
  }
  expect(await d.ops('/ops/task', { command_id: `t-${tag}`, orderId, location: LOC, window: fenetre() })).toEqual(REFUSEE);
  expect(await d.intake('/intake/task-ready', evenement(`tr-${tag}`, orderId, `task-${tag}`, t3))).toEqual(REFUSEE);
  // A wire the queue refuses before its gate keeps its own answer.
  expect(await d.intake('/intake/task-ready', evenement(`tr-${tag}-x`, orderId, `task-${tag}-x`, t3, { champEnTrop: 'x' }))).toEqual({ status: 422, json: { ok: false, admitted: false, reason: 'task_not_canonical' } });
}

async function inscrire(d: Portes, riderId: string): Promise<string> {
  expect((await d.ops('/ops/riders', { riderId, displayName: riderId, phoneAlias: riderId })).status).toBe(200);
  expect((await d.ops('/ops/riders/certify', { riderId, certified: true })).status).toBe(200);
  const code = (await d.ops('/ops/rider-code/mint', { riderId })).json['code'] as string;
  expect((await d.acts.ackPrivacy(code)).ok).toBe(true);
  expect((await d.acts.startShift(code)).ok).toBe(true);
  return code;
}

async function confiee(d: Portes, orderId: string, riderId: string, tag: string, asOf: string): Promise<{ taskId: string; assignmentId: string }> {
  await intake(d, '/intake/funding', finance(orderId, 'funded', asOf));
  await intake(d, '/intake/readiness', { orderId, ready: true, asOf, supplierRef: 'sup-refus' });
  const composed = await d.ops('/ops/task', { command_id: `t-${tag}`, orderId, location: LOC, window: fenetre() });
  expect(composed.status, JSON.stringify(composed.json)).toBe(200);
  const taskId = composed.json['taskId'] as string;
  const granted = await d.ops('/ops/assign', { command_id: `a-${tag}`, taskId, riderId });
  expect(granted.status, JSON.stringify(granted.json)).toBe(200);
  return { taskId, assignmentId: (granted.json['assignment'] as Json)['assignmentId'] as string };
}

async function jusqua(pret: () => boolean, pourquoi: string): Promise<void> {
  for (let i = 0; i < 80; i += 1) {
    if (pret()) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(pourquoi);
}

const sortie = (dir: string, orderId: string): Json | undefined => lu<Record<string, Json>>(dir, 'snap:custody-outbox:v1')?.[orderId];

async function custodyRider(custody: Miniflare, path: string, code: string, body: unknown): Promise<{ status: number; json: Json }> {
  const res = await custody.dispatchFetch(`http://custody${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${code}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

describe('a refused order leaves the hot facts, on the real Worker', () => {
  it(`R5 — ${N_REFUS} paid orders the supplier refused leave the hot projections where they were and « à préparer » as it was; each one's facts are in its record, and every later fact answers as before`, async () => {
    const { mf, dir } = logistique();
    const d = portes(mf);
    const t = instants();
    const [, t1, t2] = t;
    // Two orders waiting for a course: the list the founder works from.
    for (const o of ['ord-vivante-1', 'ord-vivante-2']) {
      await intake(d, '/intake/funding', finance(o, 'funded', t1));
      await intake(d, '/intake/readiness', { orderId: o, ready: true, asOf: t1, supplierRef: 'sup-vivant' });
    }
    const avant = taille(dir, 'snap:projections:v1');
    const listeAvant = await d.ops('/ops/a-preparer');
    expect((listeAvant.json['attente'] as Json[]).map((l) => l['orderId'])).toEqual(['ord-vivante-1', 'ord-vivante-2']);

    const ids = Array.from({ length: N_REFUS }, (_, i) => `ord-refusee-${String(i).padStart(4, '0')}`);
    for (const [i, o] of ids.entries()) {
      await intake(d, '/intake/funding', finance(o, 'funded', t1));
      // Half of them had been marked ready by the supplier before the refusal.
      if (i % 2 === 0) await intake(d, '/intake/readiness', { orderId: o, ready: true, asOf: t1, supplierRef: 'sup-refus' });
      expect(await intake(d, '/intake/funding', finance(o, 'cancelled', t2))).toEqual({ ok: true, orderId: o, applied: true });
    }
    const apres = taille(dir, 'snap:projections:v1');
    console.log(`REFUS hot projections: ${avant} B before · ${apres} B after ${N_REFUS} refused orders`);
    expect.soft(apres - avant, 'the hot projections stay where they were').toBeLessThanOrEqual(BORNE_PLATE);
    expect.soft(ids.filter((o) => estChaude(dir, o)), 'no refused order is hot').toEqual([]);
    const cles = stored(dir);
    const sansDossier = ids.filter((o) => {
      const v = cles.get(`course:v1:${o}`);
      const r = v === undefined ? undefined : (deserialize(Buffer.from(v)) as Json);
      return r?.['orderId'] !== o || (r['funding'] as Json | undefined)?.['status'] !== 'cancelled' || (r['funding'] as Json)['asOf'] !== t2;
    });
    expect.soft(sansDossier.length, `refused orders whose record does not hold the cancel: ${sansDossier.slice(0, 3).join(', ')}`).toBe(0);
    expect.soft(lu<Json>(dir, `course:v1:${ids[0]}`)?.['readiness'], 'the supplier\'s word moved with it').toEqual({ ready: true, asOf: t1, stale: false, supplierRef: 'sup-refus' });
    expect(await d.ops('/ops/a-preparer')).toEqual(listeAvant);

    for (const [i, o] of [[0, ids[0]!], [1, ids[1]!], [N_REFUS - 1, ids[N_REFUS - 1]!]] as const) await memesReponses(d, o, t, i % 2 === 0, `rj-${i}`);
    // The answers above moved nothing back.
    expect(await d.ops('/ops/a-preparer')).toEqual(listeAvant);
    expect.soft(taille(dir, 'snap:projections:v1') - avant, 'still where they were').toBeLessThanOrEqual(BORNE_PLATE);
    expect.soft(estChaude(dir, ids[0]!), 'a later fact does not bring it back').toBe(false);
    expect.soft(lu<Json>(dir, `course:v1:${ids[0]}`)?.['funding']).toEqual({ status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: t2, stale: false });
  }, 300_000);

  it('R5 — a refused order whose record holds its facts answers the founder\'s « Retirer » as an order the board does not hold, and custody\'s return wire as an order no course carries', async () => {
    const { mf, dir } = logistique();
    const d = portes(mf);
    const [, t1, t2] = instants();
    const O = 'ord-refusee-retiree';
    await intake(d, '/intake/funding', finance(O, 'funded', t1));
    await intake(d, '/intake/funding', finance(O, 'cancelled', t2));
    expect.soft(estChaude(dir, O), 'its facts left the hot projections').toBe(false);
    // Both answers differ from the ones given while its facts were hot (`retire`, and 409 `aucune_course`).
    expect.soft(await d.produce('/produce/retour-ouvert', { command_id: 'ro-refusee', orderId: O, at: new Date().toISOString() }), 'custody\'s return wire').toEqual({ status: 200, json: { ok: true, status: 'aucune_course' } });
    expect.soft(await d.ops('/ops/order/retirer', { command_id: 'r-refusee', orderId: O }), '« Retirer »').toEqual({ status: 200, json: { ok: true, status: 'inconnu' } });
    expect(lu<Json>(dir, `course:v1:${O}`)?.['funding']).toMatchObject({ status: 'cancelled', asOf: t2 });
  });

  it('R5 — a package leaves whole, once every one of its orders is refused; a package with one order still paid stays hot, whole', async () => {
    const { mf, dir } = logistique();
    const d = portes(mf);
    const [, t1, t2] = instants();
    const P1 = { packageId: 'col-refuse', orderIds: ['ord-col-a1', 'ord-col-b1'] };
    const P2 = { packageId: 'col-moitie', orderIds: ['ord-col-a2', 'ord-col-b2'] };
    for (const P of [P1, P2]) {
      for (const o of P.orderIds) {
        await intake(d, '/intake/funding', finance(o, 'funded', t1, P));
        await intake(d, '/intake/readiness', { orderId: o, ready: true, asOf: t1, supplierRef: 'sup-colis' });
      }
    }
    await intake(d, '/intake/funding', finance('ord-col-a1', 'cancelled', t2));
    await intake(d, '/intake/funding', finance('ord-col-a2', 'cancelled', t2));
    // One order of each still paid: both packages hot, whole.
    for (const o of [...P1.orderIds, ...P2.orderIds]) expect(estChaude(dir, o), o).toBe(true);
    const liste = await d.ops('/ops/a-preparer');
    expect((liste.json['attente'] as Json[]).map((l) => l['orderId'])).toEqual(['ord-col-b1', 'ord-col-b2']);

    await intake(d, '/intake/funding', finance('ord-col-b1', 'cancelled', t2));
    expect.soft(P1.orderIds.filter((o) => estChaude(dir, o)), 'the refused package left whole').toEqual([]);
    for (const o of P1.orderIds) expect.soft(lu<Json>(dir, `course:v1:${o}`), `${o}'s record`).toMatchObject({ orderId: o, funding: { status: 'cancelled' }, colis: { packageId: 'col-refuse', orderIds: P1.orderIds } });
    for (const o of P2.orderIds) expect(estChaude(dir, o), o).toBe(true);
    expect(lu(dir, 'course:v1:ord-col-a2')).toBeUndefined();
    expect((await d.ops('/ops/a-preparer')).json['attente']).toEqual([{ orderId: 'ord-col-b2', paymentMode: 'FULL_PREPAY', fundedAsOf: t1, readyAsOf: t1 }]);

    // Later facts and acts for the refused package answer as they did.
    expect(await d.intake('/intake/funding', finance('ord-col-a1', 'funded', t1, P1))).toEqual({ status: 200, json: { ok: true, orderId: 'ord-col-a1', applied: false, reason: 'older_fact_ignored' } });
    expect(await d.intake('/intake/funding', finance('ord-col-a1', 'funded', t1, { packageId: 'col-autre', orderIds: ['ord-col-a1', 'ord-x'] }))).toEqual({ status: 409, json: { ok: false, reason: 'package_contradicts_stored' } });
    expect(await d.ops('/ops/task', { command_id: 't-col-a1', orderId: 'ord-col-a1', location: LOC, window: fenetre() })).toEqual(REFUSEE);
    // Boutik+'s console may still name every article of the bag: its record names them all.
    const noms = [{ orderId: 'ord-col-a1', libelle: 'Pagne wax' }, { orderId: 'ord-col-b1', libelle: 'Savon noir' }];
    expect(await d.ops('/ops/task', { command_id: 't-col-noms', orderId: 'ord-col-a1', location: LOC, window: fenetre(), articles: noms })).toEqual(REFUSEE);
    expect(await d.intake('/intake/task-ready', evenement('tr-col-b1', 'ord-col-b1', 'task-col-b1', t2))).toEqual(REFUSEE);
    expect.soft(P1.orderIds.filter((o) => estChaude(dir, o)), 'still left').toEqual([]);
  });

  it('a task the producer\'s wire admitted, then « Retirer » and the cancel sent again: the same wire for that task answers « cancelled »', async () => {
    const { mf, dir } = logistique();
    const d = portes(mf);
    const [, t1, t2, t3] = instants();
    const O = 'ord-tache-retiree';
    await intake(d, '/intake/funding', finance(O, 'funded', t1));
    await intake(d, '/intake/readiness', { orderId: O, ready: true, asOf: t1, supplierRef: 'sup-refus' });
    const fil = evenement('tr-tache', O, 'task-tache', t1);
    expect(await d.intake('/intake/task-ready', fil)).toMatchObject({ status: 200, json: { ok: true, admitted: true } });
    await intake(d, '/intake/funding', finance(O, 'cancelled', t2));
    expect(estChaude(dir, O), 'a task carries it').toBe(true);
    expect((await d.ops('/ops/order/retirer', { command_id: 'r-tache', orderId: O })).json).toMatchObject({ ok: true, status: 'retire' });
    // Shop+ sends its cancel again: nothing carries the order any more, its facts move.
    expect(await intake(d, '/intake/funding', finance(O, 'cancelled', t2))).toEqual({ ok: true, orderId: O, applied: true });
    expect(lu<Json>(dir, `course:v1:${O}`)?.['funding']).toMatchObject({ status: 'cancelled', asOf: t2 });
    expect(estChaude(dir, O), 'no hot fact left').toBe(false);
    expect.soft(await d.intake('/intake/task-ready', fil), 'the same wire again').toEqual(REFUSEE);
    expect.soft(await d.intake('/intake/task-ready', evenement('tr-tache-2', O, 'task-tache', t3)), 'a new command, the same task').toEqual(REFUSEE);
  });

  it('an order another order\'s package names stays hot when it is refused: that package is still ready to compose', async () => {
    const { mf, dir } = logistique();
    const d = portes(mf);
    const [, t1, t2] = instants();
    const X = 'ord-nommee-x';
    const Y = 'ord-nommee-y';
    const P = { packageId: 'col-nomme', orderIds: [X, Y] };
    // Shop+'s first fact for X names no package; Y's names the package of both.
    await intake(d, '/intake/funding', finance(X, 'funded', t1));
    await intake(d, '/intake/funding', finance(Y, 'funded', t1, P));
    await intake(d, '/intake/readiness', { orderId: Y, ready: true, asOf: t1, supplierRef: 'sup-colis' });
    const attente = [{ orderId: Y, paymentMode: 'FULL_PREPAY', fundedAsOf: t1, readyAsOf: t1 }];
    await intake(d, '/intake/funding', finance(X, 'cancelled', t2));
    expect.soft(estChaude(dir, X), 'X stays hot').toBe(true);
    expect.soft(lu(dir, `course:v1:${X}`), 'no record for X').toBeUndefined();
    // The cancel sent again, naming the package this time.
    await intake(d, '/intake/funding', finance(X, 'cancelled', t2, P));
    expect.soft(estChaude(dir, X), 'X still hot').toBe(true);
    expect.soft(lu(dir, `course:v1:${X}`), 'still no record for X').toBeUndefined();
    expect.soft((await d.ops('/ops/a-preparer')).json['attente'], 'Y waits to be composed').toEqual(attente);
    const compose = await d.ops('/ops/task', { command_id: 't-nommee-y', orderId: Y, location: LOC, window: fenetre() });
    expect(compose.status, JSON.stringify(compose.json)).toBe(200);
  });

  it('control — an order refused while a task or a rider\'s course carries it stays hot, with its cancel', async () => {
    const { mf, dir } = logistique();
    const d = portes(mf);
    const [, t1, t2] = instants();
    const RIDER = 'rider-refus-controle';
    await inscrire(d, RIDER);
    // A task composed, no rider yet.
    const T = 'ord-refus-tache';
    await intake(d, '/intake/funding', finance(T, 'funded', t1));
    await intake(d, '/intake/readiness', { orderId: T, ready: true, asOf: t1, supplierRef: 'sup-refus' });
    expect((await d.ops('/ops/task', { command_id: 't-refus-tache', orderId: T, location: LOC, window: fenetre() })).status).toBe(200);
    // A course offered to a rider.
    const C = 'ord-refus-course';
    await confiee(d, C, RIDER, 'refus-course', t1);
    for (const o of [T, C]) {
      await intake(d, '/intake/funding', finance(o, 'cancelled', t2));
      expect(chaudes(dir).funding[o], o).toMatchObject({ status: 'cancelled', asOf: t2 });
      expect(lu(dir, `course:v1:${o}`), o).toBeUndefined();
    }
  });

  it('control — an order delivered and then cancelled is not a refused one: the task wire answers as before', async () => {
    const { mf, dir } = logistique();
    const d = portes(mf);
    const [, t1, t2, t3] = instants();
    const RIDER = 'rider-livree-annulee';
    const code = await inscrire(d, RIDER);
    const O = 'ord-livree-annulee';
    const { assignmentId } = await confiee(d, O, RIDER, 'la', t1);
    expect(await d.acts.accepterCourse(code, assignmentId)).toEqual({ ok: true });
    expect((await d.produce('/produce/course-livree', { command_id: 'l-la', orderId: O, at: new Date().toISOString() })).status).toBe(200);
    expect(await d.intake('/intake/funding', finance(O, 'cancelled', t2))).toEqual({ status: 200, json: { ok: true, orderId: O, applied: true } });
    const dossier = lu<Json>(dir, `course:v1:${O}`);
    expect(dossier?.['funding']).toMatchObject({ status: 'cancelled', asOf: t2 });
    expect((dossier?.['assignments'] as unknown[]).length).toBe(1);
    expect(await d.intake('/intake/task-ready', evenement('tr-la', O, 'task-la', t3))).toEqual({ status: 422, json: { ok: false, admitted: false, reason: 'funding_projection_stale' } });
  });

  it('R6 — « Retirer » on an order custody does not place with a courier leaves no custody fact for it', async () => {
    // The rider on shift, the order funded and ready as of t1, composed and
    // offered to him, custody's chain open, the board read once (it answered
    // 200 and kept custody's word), then Shop+'s cancel as of t2 stored on the
    // live offer by the release before this one, its pickup row at rest: the
    // recorded rows, woken here.
    const { vraie, mf, dir, f } = await reveille('refus-r6-ordinaire');
    expect(empreinte(f), 'the rows as the base release wrote them').toBe('9eca12674086c691b3a9e24999354efac98476c3cb01bf3451ceb5839c0add43');
    const d = portes(mf);
    const t2 = f.answers['t2'] as string;
    const RIDER = 'rider-retire-ordinaire';
    const O = 'ord-retire-ordinaire';
    // The board asked custody and kept its word.
    const fait = f.answers['fact'] as Json | undefined;
    console.log(`REFUS custody's word kept by the board before « Retirer »: ${JSON.stringify(fait)}`);
    expect(fait, 'the board stored custody\'s word first').toBeDefined();
    expect(fait?.['custodian']).not.toBe(`courier:${RIDER}`);
    expect(f.answers['annulation'], 'the cancel that release stored').toEqual({ ok: true, orderId: O, applied: true });

    await jusqua(() => sortie(dir, O)?.['phase'] === 'done', 'the pickup code never reached custody');
    // The fresh code « Retirer » sends to custody: custody's answer is late.
    const tenue = vraie.retenirReponse((path) => path === '/produce/secrets/arm');
    const retrait = await d.ops('/ops/order/retirer', { command_id: 'r-ordinaire', orderId: O });
    expect(retrait.json).toMatchObject({ ok: true, status: 'retire' });
    expect.soft(lu<Record<string, Json>>(dir, 'snap:custody-facts:v1')?.[O], 'no custody fact for the order it forgot').toBeUndefined();
    await tenue.arrivee();
    // Shop+ sends its cancel again while that code is on its way: the order keeps its row, stays hot, and has no record.
    expect(await d.intake('/intake/funding', finance(O, 'cancelled', t2))).toEqual({ status: 200, json: { ok: true, orderId: O, applied: true } });
    expect.soft(sortie(dir, O), 'the row carrying the fresh code').toMatchObject({ retire: true });
    expect.soft(chaudes(dir).funding[O], 'the cancel stays hot').toMatchObject({ status: 'cancelled', asOf: t2 });
    expect.soft(lu(dir, `course:v1:${O}`), 'no record while the row is on its way').toBeUndefined();
    tenue.lacher();
    await jusqua(() => sortie(dir, O) === undefined, 'the fresh code never reached custody');
  }, 60_000);

  it('R6 — « Retirer » on an order whose rider reaches the stall while it is asking: his check and his seal are refused under its mark, it ends, and custody never places the parcel with him', async () => {
    // The rider on shift, the order funded and ready as of t1, composed,
    // assigned and accepted, the supplier confirmed the code the rider said,
    // custody's chain open, his session carrying the pickup and seal codes,
    // then Shop+'s cancel as of t2 stored on the live course by the release
    // before this one: the recorded rows, woken here.
    const { vraie, mf, dir, f } = await reveille('refus-r6-course');
    expect(empreinte(f), 'the rows as the base release wrote them').toBe('ff7ffd7b2eab91204410cfef8ee2768cc3407db9a87f31dd8f795e2fd0d01c87');
    const d = portes(mf);
    const { code } = f.answers as { code: string };
    const RIDER = 'rider-retire-course';
    const O = 'ord-retire-course';
    expect(f.answers['ramassage'], 'the supplier confirmed the code the rider said').toEqual({ ok: true, verdict: 'confirme' });
    const a = f.answers['course'] as Json;
    expect(f.answers['annulation'], 'the cancel that release stored').toEqual({ ok: true, orderId: O, applied: true });

    // « Retirer » asks custody twice before it forgets the course; the second answer, read under its mark, arrives late.
    let lus = 0;
    const tenue = vraie.retenirReponse((path, search) => path === '/produce/custodian' && search.includes(O) && (lus += 1) === 2);
    const retrait = d.ops('/ops/order/retirer', { command_id: 'r-course', orderId: O });
    let fini: Awaited<typeof retrait> | undefined;
    try {
      await tenue.arrivee();
      // Meanwhile the rider checks the goods at the stall and tries to seal them: under the mark the course is not his.
      const controle = await custodyRider(vraie.custody, '/rider/verification', code, { orderId: O, command_id: 'rc-v', presentedPickupCode: a['codeVerification'], checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: 'ev-rc' });
      expect(controle, 'the stall check under the mark').toEqual({ status: 403, json: { ok: false, reason: 'rider_not_assigned' } });
      const scelle = await custodyRider(vraie.custody, '/rider/custody/begin', code, { orderId: O, command_id: 'rc-b', custodySealId: a['codeScelle'], sealPhotoRefs: [] });
      expect(scelle, 'the seal under the mark').toEqual({ status: 403, json: { ok: false, reason: 'rider_not_assigned' } });
    } finally {
      // The held answer is let go and « Retirer » awaited whatever happened above: nothing is left in flight when the Workers go.
      tenue.lacher();
      fini = await retrait;
    }
    expect(fini.json).toMatchObject({ ok: true, status: 'retire' });

    // Custody's own ledger, asked: no check accepted, no seal, never with him.
    const registre = await vraie.custody.dispatchFetch(`http://custody/ops/custodian?orderId=${O}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
    const mot = (await registre.json()) as Json;
    expect(mot, 'custody\'s word: nobody checked it and no courier took it').toMatchObject({ ok: true, pickupVerifiedBy: null, custodyBegun: false });
    expect(mot['currentCustodian'], 'custody never places the parcel with him').not.toBe(`courier:${RIDER}`);
    expect(lu<Record<string, Json>>(dir, 'snap:custody-facts:v1')?.[O]?.['custodian'], 'nor does logistics').not.toBe(`courier:${RIDER}`);
    await jusqua(() => sortie(dir, O) === undefined, 'the row carrying the fresh code never left');
  }, 60_000);
});
