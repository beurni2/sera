import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deserialize, serialize } from 'node:v8';
import { isDeepStrictEqual } from 'node:util';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { createManualConnectivity } from '../../../apps/rider-app/src/offline/connectivity';
import { httpShiftActs } from '../../../apps/rider-app/src/net/shift-acts';
import { httpRiderSession } from '../../../apps/rider-app/src/net/httpRiderSession';
import { FLEET_OVERHEAD_ITEMS, parseHypotheses } from '../src/delivery-cost.js';
import {
  FLOTTE_VIDE,
  addEntry,
  closeShift,
  confierMoto,
  declareMoto,
  documentsDus,
  logCourse,
  openShift,
  utilisation,
  type CourseLog,
  type FleetEntry,
  type FlotteSnapshot,
  type ShiftRecord,
} from '../src/flotte.js';

/**
 * ═══ THE FLEET BOOK STAYS SMALL WHERE IT IS HOT — on the REAL Worker ═══
 *
 * The fleet book (SE7.2) keeps its motorcycles and the founder's cost
 * hypotheses in one hot value, and its history — every shift, every closed
 * course, every fuel, repair, odometer and paper line — one stored row per
 * item, read by bounded ranges. This file holds that against the real bundle,
 * through the Worker's own doors, the rider app's own ports and, where a
 * course closes the way it does on the road, the REAL custody Worker; every
 * size and every row is read back from the object's SQLite file, never from a
 * response:
 *
 *   R1 a launch mix leaves the hot value flat while one row per item exists;
 *   R2 with the fleet history at the per-value cap, a rider still starts his
 *      shift and custody's closing wire still closes the course;
 *   R3 a save the storage refuses at a closing door or a fleet desk door
 *      fails by name and leaves nothing of the act stored;
 *   R4 a book stored before this change moves out once, answers the desk
 *      byte for byte as before, moves nothing more on the next load, and a
 *      move stopped between two writes finishes with no row lost or doubled.
 *
 * Counts: the default run is sized for every push; `FLOTTE_COURSES=2000` is
 * the long run.
 */

const OPS = 'test-ops-flotte-bornee';
const INTAKE = 'test-intake-flotte-bornee';
const VERIFY = 'test-verify-flotte-bornee';
const LIVREE = 'test-livree-flotte-bornee';
const PRODUCE = 'test-produce-flotte-bornee';
const CUSTODY_OPS = 'test-custody-ops-flotte-bornee';
const SHOP_ARM = 'test-shop-arm-flotte-bornee';
const CUSTODY_SCRIPT = join(import.meta.dirname, '..', '..', 'custody-service', 'dist-worker', 'worker.mjs');

/** The largest `snap:flotte:v1` this runtime stores, measured on it (one byte more is refused). */
const PLAFOND = 2_199_980;
/** How far under that the seeded history stops (test-only). */
const MARGE = 50;
/** How much the hot fleet value may move between day 1 and the last day: a counter's digits (test-only). */
const BORNE_PLATE = 256;

const N = Number(process.env['FLOTTE_COURSES'] ?? 200);
const PAR_JOUR = 10;
const JOUR = 86_400_000;

type Json = Record<string, unknown>;

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose()));
  live = [];
});

function logistique(dir: string = mkdtempSync(join(tmpdir(), 'flotte-bornee-')), custody?: (request: Request) => Promise<Response>): { mf: Miniflare; dir: string } {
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

async function arreter(mf: Miniflare): Promise<void> {
  live = live.filter((m) => m !== mf);
  await mf.dispose();
}

/** The REAL custody Worker, whose LOGISTICS binding reaches the real logistics Worker. */
function custodyVraie(logistics: () => Miniflare): Miniflare {
  const mf = new Miniflare({
    modules: [{ type: 'ESModule', path: 'custody-worker.mjs', contents: readFileSync(CUSTODY_SCRIPT, 'utf8') }],
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'flotte-bornee-custody-')),
    serviceBindings: { LOGISTICS: ((request: Request) => logistics().dispatchFetch(request.url, request as never)) as never },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: CUSTODY_OPS,
      SERA_PRODUCE_SECRET: PRODUCE,
      SHOP_ARM_SECRET: SHOP_ARM,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_COURSE_LIVREE_SECRET: LIVREE,
    },
  });
  live.push(mf);
  return mf;
}

// ── Storage, straight off the object's SQLite file ──────────────────────────

function fichiers(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (f.endsWith('.sqlite') && f !== 'metadata.sqlite') out.push(p);
    }
  };
  walk(dir);
  return out;
}

function stored(dir: string): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  for (const p of fichiers(dir)) {
    // The Worker keeps writing this file while the test reads it; without a
    // busy wait a read that lands on a write throws « database is locked ».
    const db = new DatabaseSync(p, { readOnly: true, timeout: 2_000 });
    for (const row of db.prepare('SELECT key, value FROM _cf_KV').all() as { key: string; value: Uint8Array }[]) out.set(row.key, row.value);
    db.close();
  }
  return out;
}

const valeur = <T>(v: Uint8Array): T => deserialize(Buffer.from(v)) as T;

function lu<T>(dir: string, key: string): T | undefined {
  const v = stored(dir).get(key);
  return v === undefined ? undefined : valeur<T>(v);
}

/** Every stored fleet value: the hot one and each history row. */
function flotteStockee(dir: string): Map<string, Uint8Array> {
  return new Map([...stored(dir)].filter(([k]) => k === 'snap:flotte:v1' || k.startsWith('flotte-')));
}

/** The bytes the fleet book takes in storage, hot value and rows together. */
function tailleFlotte(dir: string): number {
  return [...flotteStockee(dir).values()].reduce((n, v) => n + v.byteLength, 0);
}

const rangees = (m: Map<string, Uint8Array>, prefix: string): string[] => [...m.keys()].filter((k) => k.startsWith(prefix)).sort();

/** The history as stored, wherever it is stored: inside the hot value, or one row per item. */
function histoire(dir: string): { entries: FleetEntry[]; shifts: ShiftRecord[]; courses: CourseLog[] } {
  const m = flotteStockee(dir);
  const chaud = valeur<Partial<FlotteSnapshot>>(m.get('snap:flotte:v1')!);
  const lignes = <T>(prefix: string): T[] => rangees(m, prefix).map((k) => valeur<T>(m.get(k)!));
  return {
    entries: [...(chaud.entries ?? []), ...lignes<FleetEntry>('flotte-entree:v1:')],
    shifts: [...(chaud.shifts ?? []), ...lignes<ShiftRecord>('flotte-quart:v1:')],
    courses: [...(chaud.courses ?? []), ...lignes<CourseLog>('flotte-course:v1:')],
  };
}

/** Writes values into a STOPPED object's storage (the retrait-ancien precedent). */
function ecrireStocke(dir: string, valeurs: readonly (readonly [string, unknown])[], seulementSiPresent = false): number {
  let n = 0;
  for (const p of fichiers(dir)) {
    const db = new DatabaseSync(p);
    try {
      const cles = new Set((db.prepare('SELECT key FROM _cf_KV').all() as { key: string }[]).map((r) => r.key));
      if (!cles.has('snap:flotte:v1')) continue;
      for (const [key, value] of valeurs) {
        if (seulementSiPresent && !cles.has(key)) continue;
        db.prepare('INSERT OR REPLACE INTO _cf_KV (key, value) VALUES (?, ?)').run(key, serialize(value));
        n += 1;
      }
    } finally {
      db.close();
    }
  }
  return n;
}

// ── The doors ───────────────────────────────────────────────────────────────

function portes(mf: Miniflare) {
  const call = async (key: string, path: string, body?: unknown): Promise<{ status: number; json: Json }> => {
    const res = await mf.dispatchFetch(`http://logistics${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Json };
  };
  const texte = async (path: string): Promise<{ status: number; text: string }> => {
    const res = await mf.dispatchFetch(`http://logistics${path}`, { headers: { Authorization: `Bearer ${OPS}` } });
    return { status: res.status, text: await res.text() };
  };
  const fetchFn = ((url: string, init?: RequestInit) => mf.dispatchFetch(url, init as never)) as never;
  const net = createManualConnectivity('online');
  return {
    ops: (path: string, body?: unknown) => call(OPS, path, body),
    texte,
    intake: (path: string, body: unknown) => call(INTAKE, path, body),
    produce: (path: string, body: unknown) => call(LIVREE, path, body),
    acts: httpShiftActs('http://logistics', net, fetchFn),
    session: httpRiderSession('http://logistics', net, fetchFn),
  };
}

type Portes = ReturnType<typeof portes>;

const LOC = { zone: 'Zogona, Ouagadougou', landmark: "À l'échangeur", directions: '', maskedRelay: '' };
const fenetre = () => ({ start: new Date().toISOString(), end: new Date(Date.now() + 8 * 3_600_000).toISOString() });
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };

async function inscrire(d: Portes, riderId: string): Promise<string> {
  expect((await d.ops('/ops/riders', { riderId, displayName: riderId, phoneAlias: riderId })).status).toBe(200);
  expect((await d.ops('/ops/riders/certify', { riderId, certified: true })).status).toBe(200);
  const code = (await d.ops('/ops/rider-code/mint', { riderId })).json['code'] as string;
  expect((await d.acts.ackPrivacy(code)).ok).toBe(true);
  return code;
}

async function moto(d: Portes, commandId: string, label: string, riderId?: string): Promise<string> {
  const declaree = await d.ops('/ops/flotte/moto', { command_id: commandId, label, fleetTranche: 1 });
  expect(declaree.status, JSON.stringify(declaree.json)).toBe(200);
  const vehicleId = (declaree.json['moto'] as Json)['vehicleId'] as string;
  if (riderId !== undefined) expect((await d.ops('/ops/flotte/moto/confier', { command_id: `c-${commandId}`, vehicleId, riderId })).status).toBe(200);
  return vehicleId;
}

async function faits(d: Portes, orderId: string, asOf: string, supplierRef = 'sup-flotte-bornee'): Promise<void> {
  expect((await d.intake('/intake/funding', { orderId, status: 'funded', paymentMode: 'FULL_PREPAY', asOf })).status).toBe(200);
  expect((await d.intake('/intake/readiness', { orderId, ready: true, asOf, supplierRef })).status).toBe(200);
}

async function courseAcceptee(d: Portes, code: string, riderId: string, orderId: string, tag: string, assignId = `a-${tag}`): Promise<{ taskId: string; assignmentId: string }> {
  const composed = await d.ops('/ops/task', { command_id: `t-${tag}`, orderId, location: LOC, window: fenetre() });
  expect(composed.status, JSON.stringify(composed.json)).toBe(200);
  const taskId = composed.json['taskId'] as string;
  const granted = await d.ops('/ops/assign', { command_id: assignId, taskId, riderId });
  expect(granted.status, JSON.stringify(granted.json)).toBe(200);
  const assignmentId = (granted.json['assignment'] as Json)['assignmentId'] as string;
  expect(await d.acts.accepterCourse(code, assignmentId)).toEqual({ ok: true });
  return { taskId, assignmentId };
}

async function attendre(pret: () => Promise<boolean> | boolean, essais: number, pas: number): Promise<boolean> {
  for (let i = 0; i < essais; i += 1) {
    if (await pret()) return true;
    await new Promise((r) => setTimeout(r, pas));
  }
  return false;
}

async function custodyRider(custody: Miniflare, path: string, code: string, body: unknown): Promise<{ status: number; json: Json }> {
  const res = await custody.dispatchFetch(`http://custody${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${code}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

/** The rider's real road on custody, from the stall to the buyer's hand. */
async function routeJusquAuDrop(custody: Miniflare, d: Portes, orderId: string, code: string, tag: string): Promise<void> {
  const ouverte = await attendre(async () => {
    const res = await custody.dispatchFetch(`http://custody/ops/ledger?orderId=${orderId}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
    await res.text();
    return res.status === 200;
  }, 80, 250);
  expect(ouverte, 'custody opened the chain').toBe(true);
  const moi = await d.session.signIn(code);
  if (!moi.ok) throw new Error('sign-in refused');
  const assignment = moi.session.assignment as unknown as Json;
  const pv = assignment['codeVerification'] as string;
  const sc = assignment['codeScelle'] as string;
  const verifie = await custodyRider(custody, '/rider/verification', code, { orderId, command_id: `${tag}-v`, presentedPickupCode: pv, checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${tag}` });
  expect(verifie.status, JSON.stringify(verifie.json)).toBe(200);
  const scelle = await custodyRider(custody, '/rider/custody/begin', code, { orderId, command_id: `${tag}-b`, custodySealId: sc, sealPhotoRefs: [] });
  expect(scelle.status, JSON.stringify(scelle.json)).toBe(200);
  const chain = scelle.json['chain'] as Json;
  const arme = await custody.dispatchFetch('http://custody/produce-shop/secrets/arm', {
    method: 'POST',
    headers: { Authorization: `Bearer ${SHOP_ARM}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ orderId, command_id: `${tag}-arm-drop`, kind: 'buyer_drop_code', secret: `DROP-${tag}` }),
  });
  expect(arme.status).toBe(200);
  await arme.text();
  for (const etape of ['depart', 'arrive'] as const) expect((await custodyRider(custody, `/rider/transit/${etape}`, code, { orderId, command_id: `${tag}-${etape}` })).status).toBe(200);
  const preuve = await custodyRider(custody, '/rider/delivery/evidence', code, {
    orderId,
    command_id: `${tag}-e`,
    bundle: { taskId: chain['task_id'], packageId: chain['package_id'], custodySealId: sc, artifacts: [], capturedAt: new Date().toISOString() },
  });
  expect(preuve.status, JSON.stringify(preuve.json)).toBe(200);
  const drop = await custodyRider(custody, '/rider/delivery/drop', code, { orderId, command_id: `${tag}-d`, dropCode: `DROP-${tag}` });
  expect(drop.json).toMatchObject({ ok: true, status: 'custody_with_customer' });
}

// ── A book in the shape stored before this change ───────────────────────────

const seq = (i: number): string => String(i).padStart(10, '0');
const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');
const isoMs = (ms: number): string => new Date(ms).toISOString();

/**
 * A month of a three-rider fleet as the fleet rules themselves wrote it:
 * motos (one renamed by a later command, one retired), papers, repairs,
 * charges and readings, a shift per rider per day (one still open), ten
 * closed courses a day with their instant written three ways, one course
 * delivered then returned, one dated ahead and one past year 9999.
 */
function ancienneFlotte(nowMs: number): FlotteSnapshot {
  let n = 0;
  const mint = (p: string) => () => `${p}-${String((n += 1)).padStart(6, '0')}`;
  const base = Math.floor(nowMs / 60_000) * 60_000 - 30 * JOUR;
  let f: FlotteSnapshot = FLOTTE_VIDE;
  const declarer = (commandId: string, label: string, extra: { vehicleId?: string; status?: 'retired'; odometerKm?: number } = {}): string => {
    const r = declareMoto(f, { commandId, label, fleetTranche: 1, ...extra }, isoMs(base - JOUR), mint('moto'));
    if (!r.ok) throw new Error(commandId);
    f = r.snap;
    return r.moto.vehicleId;
  };
  const motos = [declarer('anc-m-c', 'Moto C', { odometerKm: 1_000 }), declarer('anc-m-b', 'Moto B', { odometerKm: 2_000 }), declarer('anc-m-a', 'Moto A2', { odometerKm: 3_000 })];
  declarer('anc-m-a-renommee', 'Moto A', { vehicleId: motos[2]! });
  declarer('anc-m-d', 'Moto D', { status: 'retired' });
  const riders = ['anc-r-1', 'anc-r-2', 'anc-r-3'];
  for (const [i, r] of riders.slice(0, 2).entries()) {
    const c = confierMoto(f, motos[i]!, r);
    if (!c.ok) throw new Error(r);
    f = c.snap;
  }
  const odo = [1_000, 2_000, 3_000];
  const kinds = ['energie', 'maintenance', 'compteur', 'document'] as const;
  for (let i = 0; i < 260; i += 1) {
    const m = i % 3;
    const kind = kinds[i % 4]!;
    if (kind === 'compteur') odo[m] = odo[m]! + 37;
    const r = addEntry(
      f,
      {
        commandId: `anc-e-${i}`,
        vehicleId: motos[m]!,
        kind,
        ...(kind === 'energie' ? { kwh: 2.5, costFcfa: 300 } : {}),
        ...(kind === 'maintenance' ? { note: `entretien ${i}`, costFcfa: 5_000 } : {}),
        ...(kind === 'compteur' ? { odometerKm: odo[m]! } : {}),
        ...(kind === 'document' ? { doc: { kind: i % 8 === 3 ? 'assurance' : 'visite_technique', expiresAt: isoMs(nowMs + ((i % 50) - 10) * JOUR) } } : {}),
      },
      isoMs(base + Math.floor((i * 30 * JOUR) / 260)),
      mint('entree'),
    );
    if (!r.ok) throw new Error(`anc-e-${i}`);
    f = r.snap;
  }
  const ecrit = (ms: number, k: number): string =>
    k % 3 === 0 ? isoMs(ms).replace('.000Z', 'Z') : k % 3 === 1 ? isoMs(ms + 3_600_000).replace('.000Z', '+01:00') : isoMs(ms);
  for (let jour = 0; jour < 30; jour += 1) {
    const debut = base + jour * JOUR + 3_600_000;
    for (const r of riders) f = openShift(f, r, isoMs(debut), mint('shift'));
    for (let k = 0; k < PAR_JOUR; k += 1) {
      const r = riders[k % 3]!;
      f = logCourse(f, { orderId: `anc-o-${jour}-${k}`, riderId: r, kind: k === 7 ? 'retournee' : 'livree', at: ecrit(debut + (k + 1) * 20 * 60_000, k) });
    }
    if (jour === 25) {
      f = logCourse(f, { orderId: 'ord-anc-double', riderId: riders[0]!, kind: 'livree', at: isoMs(debut + 5 * 3_600_000) });
      f = logCourse(f, { orderId: 'ord-anc-double', riderId: riders[0]!, kind: 'retournee', at: isoMs(debut + 6 * 3_600_000) });
    }
    for (const r of riders) if (!(jour === 29 && r === 'anc-r-2')) f = closeShift(f, r, isoMs(debut + 9 * 3_600_000));
  }
  f = logCourse(f, { orderId: 'ord-anc-demain', riderId: riders[1]!, kind: 'livree', at: isoMs(nowMs + 3_600_000) });
  f = logCourse(f, { orderId: 'ord-anc-lointaine', riderId: riders[2]!, kind: 'livree', at: '+010000-01-01T00:00:00.000Z' });
  const H = { riderCostPerShiftFcfa: 8_000, deliveriesPerShift: 8, electricityPerDeliveryFcfa: 100, failedAttemptRate: 0.2, monthlyFleetOverheadFcfa: Object.fromEntries(FLEET_OVERHEAD_ITEMS.map((k) => [k, 10_000])), monthlyDispatchOverheadFcfa: 60_000, monthlyDeliveries: 600 };
  return { ...f, hypotheses: parseHypotheses({ low: H, base: H, high: { ...H, riderCostPerShiftFcfa: 16_000 } }) };
}

/** One row per item, in the order they were written, under keys written out here by hand. */
function lignesAttendues(f: FlotteSnapshot): [string, unknown][] {
  return [
    ...f.entries.map((e, i): [string, unknown] => [`flotte-entree:v1:${seq(i)}`, e]),
    ...f.shifts.map((s, i): [string, unknown] => [`flotte-quart:v1:${seq(i)}`, s]),
    ...f.courses.flatMap((c, i): [string, unknown][] => {
      const k = `flotte-course:v1:${isoMs(Date.parse(c.at))}:${seq(i)}`;
      return [[k, c], [`flotte-course-vue:v1:${c.kind}:${sha(c.orderId)}`, k]];
    }),
    ...Object.entries(f.replays).map(([commandId, id]): [string, unknown] => {
      const rang = f.entries.findIndex((e) => e.entryId === id);
      return [`flotte-rejeu:v1:${sha(commandId)}`, rang < 0 ? { commandId, id } : { commandId, id, entree: `flotte-entree:v1:${seq(rang)}` }];
    }),
  ];
}

function chaudeAttendue(f: FlotteSnapshot): Json {
  const ouverts: Record<string, number> = {};
  f.shifts.forEach((s, i) => {
    if (s.endedAt === null && ouverts[s.riderId] === undefined) ouverts[s.riderId] = i;
  });
  return { motos: f.motos, hypotheses: f.hypotheses, ouverts, compteurs: { entrees: f.entries.length, quarts: f.shifts.length, courses: f.courses.length } };
}

/** The founder's desk answer as the handler before this change wrote it, for the instant it answered. */
function bureauAvant(f: FlotteSnapshot, now: string): string {
  return JSON.stringify({
    ok: true,
    motos: Object.values(f.motos).sort((a, b) => (a.label < b.label ? -1 : 1)),
    entries: f.entries.slice(-200).reverse(),
    shifts: f.shifts.slice(-50).reverse(),
    coursesCount: f.courses.length,
    hypotheses: f.hypotheses,
    utilisation: utilisation(f, now),
    documentsDus: documentsDus(f, now),
  });
}

/** The instant the desk answered: its 14-day window ends there. */
const instantDu = (text: string): string => isoMs(Date.parse(((JSON.parse(text) as Json)['utilisation'] as Json)['since'] as string) + 14 * JOUR);

function verifierLignes(dir: string, f: FlotteSnapshot): void {
  const m = flotteStockee(dir);
  const attendues = lignesAttendues(f);
  expect.soft([...m.keys()].filter((k) => k !== 'snap:flotte:v1').sort(), 'every row once, nothing more').toEqual(attendues.map(([k]) => k).sort());
  const fausses = attendues.filter(([k, v]) => m.get(k) === undefined || !isDeepStrictEqual(valeur(m.get(k)!), v)).map(([k]) => k);
  expect.soft(fausses.length, `rows missing or not as written: ${fausses.slice(0, 3).join(', ')}`).toBe(0);
  expect.soft(valeur(m.get('snap:flotte:v1')!), 'the hot value keeps no history').toEqual(chaudeAttendue(f));
}

describe('the fleet book stays small where it is hot, on the real Worker', () => {
  it(`R1 — a launch mix of ${N} closed courses, a shift per rider per day and one charge per moto per day leaves the hot fleet value flat, with one stored row per item`, async () => {
    const { mf, dir } = logistique();
    const d = portes(mf);
    const RIDERS = ['rider-lancement-1', 'rider-lancement-2', 'rider-lancement-3', 'rider-lancement-4'];
    const codes: string[] = [];
    const motos: string[] = [];
    for (const [i, r] of RIDERS.entries()) {
      codes.push(await inscrire(d, r));
      motos.push(await moto(d, `m-lancement-${i}`, `Moto ${i}`, r));
    }
    const asOf = new Date().toISOString();
    const jours = Math.ceil(N / PAR_JOUR);
    let repere = 0;
    let k = 0;
    for (let jour = 0; jour < jours; jour += 1) {
      for (const code of codes) expect((await d.acts.startShift(code)).ok).toBe(true);
      for (let i = 0; i < PAR_JOUR && k < N; i += 1, k += 1) {
        const r = k % RIDERS.length;
        const O = `ord-lancement-${k}`;
        await faits(d, O, asOf);
        await courseAcceptee(d, codes[r]!, RIDERS[r]!, O, `l-${k}`);
        const porte = k % 10 === 7 ? '/produce/course-retournee' : '/produce/course-livree';
        const ferme = await d.produce(porte, { command_id: `f-${k}`, orderId: O, at: new Date().toISOString() });
        expect(ferme.status, JSON.stringify(ferme.json)).toBe(200);
      }
      for (const code of codes) expect((await d.acts.endShift(code)).ok).toBe(true);
      for (const [i, v] of motos.entries()) {
        expect((await d.ops('/ops/flotte/moto/entree', { command_id: `charge-${jour}-${i}`, vehicleId: v, kind: 'energie', kwh: 2.4, costFcfa: 300 })).status).toBe(200);
      }
      if (jour === 0) repere = stored(dir).get('snap:flotte:v1')!.byteLength;
    }
    const m = flotteStockee(dir);
    const chaud = m.get('snap:flotte:v1')!.byteLength;
    console.log(`FLOTTE hot value after day 1: ${repere} B · after ${N} courses over ${jours} days: ${chaud} B · history rows: ${m.size - 1} · fleet total ${tailleFlotte(dir)} B`);

    expect.soft(chaud - repere, 'the hot fleet value stays flat').toBeLessThanOrEqual(BORNE_PLATE);
    expect.soft(rangees(m, 'flotte-course:v1:').length, 'one row per closed course').toBe(N);
    expect.soft(rangees(m, 'flotte-course-vue:v1:').length, 'one guard per closed course').toBe(N);
    expect.soft(rangees(m, 'flotte-quart:v1:').length, 'one row per shift').toBe(RIDERS.length * jours);
    expect.soft(rangees(m, 'flotte-entree:v1:').length, 'one row per charge').toBe(motos.length * jours);
    expect.soft(rangees(m, 'flotte-rejeu:v1:').length, 'one replay row per moto and per line').toBe(motos.length + motos.length * jours);
    const h = histoire(dir);
    expect(h.courses.length).toBe(N);
    expect(h.courses.filter((c) => c.kind === 'retournee').length).toBe(Math.floor((N + 2) / 10));
    expect(h.shifts.every((s) => s.endedAt !== null)).toBe(true);
    expect((await d.ops('/ops/flotte')).json['coursesCount']).toBe(N);
  }, 600_000);

  it('R2 — with the fleet history at the per-value cap, a rider starts his shift and custody\'s closing wire closes the course, through the real custody Worker', async () => {
    let lg!: Miniflare;
    const custody = custodyVraie(() => lg);
    const { mf, dir } = logistique(undefined, (request) => custody.dispatchFetch(request.url, request as never) as never);
    lg = mf;
    const d = portes(mf);
    const [R1, R2] = ['rider-plafond-1', 'rider-plafond-2'];
    const code1 = await inscrire(d, R1);
    const code2 = await inscrire(d, R2);
    const vehicleId = await moto(d, 'm-plafond', 'Moto plafond', R1);
    expect((await d.acts.startShift(code1)).ok).toBe(true);
    const O = 'ord-plafond';
    await faits(d, O, new Date().toISOString());
    await courseAcceptee(d, code1, R1, O, 'plafond');
    const ram = await d.session.signIn(code1);
    if (!ram.ok) throw new Error('sign-in refused');
    expect((await d.intake('/intake/ramassage/verify', { command_id: 'plafond-ram', orderId: O, code: ram.session.assignment?.codeRamassage })).json).toEqual({ ok: true, verdict: 'confirme' });
    const ouverte = await attendre(async () => {
      const res = await custody.dispatchFetch(`http://custody/ops/ledger?orderId=${O}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
      await res.text();
      return res.status === 200;
    }, 80, 250);
    expect(ouverte, 'custody opened the chain').toBe(true);

    // The fleet book's own history, grown through the founder's line door to just under the cap.
    const MORCEAU = 400_000;
    let surcout = 0;
    let i = 0;
    const noter = async (longueur: number): Promise<void> => {
      const avant = tailleFlotte(dir);
      const r = await d.ops('/ops/flotte/moto/entree', { command_id: `plafond-${String(i).padStart(3, '0')}`, vehicleId, kind: 'maintenance', note: 'n'.repeat(longueur) });
      i += 1;
      expect(r.status, JSON.stringify(r.json)).toBe(200);
      surcout = tailleFlotte(dir) - avant - longueur;
    };
    while (PLAFOND - MARGE - tailleFlotte(dir) > MORCEAU + 100_000) await noter(MORCEAU);
    await noter(PLAFOND - MARGE - tailleFlotte(dir) - surcout);
    const seme = tailleFlotte(dir);
    console.log(`FLOTTE at the cap: fleet history ${seme} B (cap ${PLAFOND} B) · hot value ${stored(dir).get('snap:flotte:v1')!.byteLength} B`);
    expect(seme).toBeGreaterThan(PLAFOND - 2 * MARGE);
    expect(seme).toBeLessThanOrEqual(PLAFOND);

    // A second rider starts his shift: the start is stored with its fleet row.
    const debut = await d.acts.startShift(code2);
    expect.soft(debut, 'the shift start succeeds').toMatchObject({ ok: true });
    expect.soft(histoire(dir).shifts.filter((s) => s.riderId === R2 && s.endedAt === null), 'his open shift is stored').toHaveLength(1);

    // The first rider takes it to the buyer on custody; custody's own wire closes the course.
    await routeJusquAuDrop(custody, d, O, code1, 'plafond');
    const fermee = await attendre(() => stored(dir).has(`course:v1:${O}`), 80, 250);
    expect.soft(fermee, 'custody\'s wire closed the course and its record is stored').toBe(true);
    expect.soft(histoire(dir).courses.filter((c) => c.orderId === O), 'counted once, on his moto').toEqual([expect.objectContaining({ orderId: O, riderId: R1, vehicleId, kind: 'livree' })]);
    const moi = await d.session.signIn(code1);
    expect.soft(moi.ok && moi.session.assignment, 'he is free').toBeNull();
    expect.soft(await d.acts.endShift(code1), 'he ends his shift').toMatchObject({ ok: true });
  }, 180_000);

  /*
   * A close whose record is larger than one stored value can hold: the
   * course's assign command id (900 000 characters) sits twice in the book and
   * once in the lease, each value under the cap, and three times in the one
   * record. (A supplier number is at most 256 characters.)
   */
  const TROP = 'S'.repeat(900_000);

  it('R3 — a refused save at the course-close door answers persist_failed and stores nothing of the close, the fleet row included', async () => {
    const { mf, dir } = logistique();
    const d = portes(mf);
    const RIDER = 'rider-ferme-nom';
    const code = await inscrire(d, RIDER);
    await moto(d, 'm-ferme-nom', 'Moto F', RIDER);
    expect((await d.acts.startShift(code)).ok).toBe(true);
    const O = 'ord-ferme-nom';
    await faits(d, O, new Date().toISOString());
    const { assignmentId } = await courseAcceptee(d, code, RIDER, O, 'fn', TROP);

    expect(await d.produce('/produce/course-livree', { command_id: 'l-fn', orderId: O, at: new Date().toISOString() })).toEqual({ status: 500, json: { ok: false, reason: 'persist_failed' } });
    expect(lu(dir, `course:v1:${O}`)).toBeUndefined();
    expect(JSON.stringify(lu(dir, 'snap:book:v1'))).toContain(assignmentId);
    expect.soft(histoire(dir).courses.filter((c) => c.orderId === O), 'no fleet row for a close that was not stored').toEqual([]);
    // Memory came back from storage: the board still shows the course, the desk counts nothing.
    expect(JSON.stringify((await d.ops('/ops/board')).json)).toContain(assignmentId);
    expect((await d.ops('/ops/flotte')).json['coursesCount']).toBe(0);
    // The next writes are stored.
    for (const n of [1, 2]) expect((await d.ops('/ops/riders', { riderId: `rider-apres-${n}`, displayName: 'Après', phoneAlias: `ap${n}` })).status).toBe(200);
    expect(JSON.stringify(lu(dir, 'snap:registry:v1'))).toContain('rider-apres-2');
  });

  it('R3 — a refused save at a fleet desk door answers persist_failed, stores nothing of the act, and the next line is stored', async () => {
    const { mf, dir } = logistique();
    const d = portes(mf);
    const vehicleId = await moto(d, 'm-bureau-nom', 'Moto N');
    const avant = flotteStockee(dir);

    // The two desk doors whose input can outgrow one stored value: a line's note, a moto's label.
    expect.soft(await d.ops('/ops/flotte/moto/entree', { command_id: 'e-trop', vehicleId, kind: 'maintenance', note: 'n'.repeat(PLAFOND) }), 'a line too large').toEqual({ status: 500, json: { ok: false, reason: 'persist_failed' } });
    expect.soft(await d.ops('/ops/flotte/moto', { command_id: 'm-trop', label: 'L'.repeat(PLAFOND), fleetTranche: 1 }), 'a label too large').toEqual({ status: 500, json: { ok: false, reason: 'persist_failed' } });
    expect(flotteStockee(dir)).toEqual(avant);
    const bureau = (await d.ops('/ops/flotte')).json;
    expect(bureau['entries']).toEqual([]);
    expect((bureau['motos'] as Json[]).map((x) => x['label'])).toEqual(['Moto N']);

    const notee = await d.ops('/ops/flotte/moto/entree', { command_id: 'e-apres', vehicleId, kind: 'energie', kwh: 1, costFcfa: 150 });
    expect(notee.status).toBe(200);
    expect(histoire(dir).entries.map((e) => e.entryId)).toEqual([(notee.json['entry'] as Json)['entryId']]);
  });

  it('R4 — a book stored before this change moves out once on the first load: the desk answers byte for byte as before, every row stored once, the next load moves nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'flotte-bornee-ancienne-'));
    let { mf } = logistique(dir);
    // A first save puts every hot value on disk; then the object stops.
    expect((await portes(mf).ops('/ops/riders', { riderId: 'rider-ancien', displayName: 'Ancien', phoneAlias: 'anc' })).status).toBe(200);
    await arreter(mf);
    const f = ancienneFlotte(Date.now());
    expect(ecrireStocke(dir, [['snap:flotte:v1', f]], true)).toBe(1);
    console.log(`FLOTTE old book: ${f.entries.length} lines, ${f.shifts.length} shifts, ${f.courses.length} courses, ${Object.keys(f.replays).length} replays · ${lignesAttendues(f).length} rows to move · old hot value ${stored(dir).get('snap:flotte:v1')!.byteLength} B`);

    ({ mf } = logistique(dir));
    const premier = await portes(mf).texte('/ops/flotte');
    expect(premier.status).toBe(200);
    expect(premier.text, 'the desk answers as before').toBe(bureauAvant(f, instantDu(premier.text)));
    verifierLignes(dir, f);
    const apresPremier = flotteStockee(dir);

    await arreter(mf);
    ({ mf } = logistique(dir));
    const d = portes(mf);
    const second = await d.texte('/ops/flotte');
    expect(second.text, 'the desk answers as before, again').toBe(bureauAvant(f, instantDu(second.text)));
    expect(flotteStockee(dir), 'the second load moves nothing').toEqual(apresPremier);

    // Every fleet door answers its replays and refusals as before.
    const e7 = f.entries[7]!;
    const rejouee = await d.ops('/ops/flotte/moto/entree', { command_id: 'anc-e-7', vehicleId: e7.vehicleId, kind: 'energie' });
    expect(JSON.stringify(rejouee)).toBe(JSON.stringify({ status: 200, json: { ok: true, status: 'deja_notee', entry: e7, moto: f.motos[e7.vehicleId] } }));
    const renommee = await d.ops('/ops/flotte/moto', { command_id: 'anc-m-a-renommee', label: 'ignorée', fleetTranche: 9 });
    expect(JSON.stringify(renommee)).toBe(JSON.stringify({ status: 200, json: { ok: true, status: 'deja_declaree', moto: f.motos[f.replays['anc-m-a-renommee']!] } }));
    const motoC = f.replays['anc-m-c']!;
    expect(await d.ops('/ops/flotte/moto/entree', { command_id: 'anc-recule', vehicleId: motoC, kind: 'compteur', odometerKm: f.motos[motoC]!.odometerKm - 1 })).toEqual({ status: 409, json: { ok: false, reason: 'odometer_goes_backwards' } });
    expect(await d.ops('/ops/flotte/moto/entree', { command_id: 'anc-inconnue', vehicleId: 'moto-inconnue', kind: 'energie' })).toEqual({ status: 404, json: { ok: false, reason: 'unknown_vehicle' } });
    // A new line follows the moved ones.
    const nouvelle = await d.ops('/ops/flotte/moto/entree', { command_id: 'anc-nouvelle', vehicleId: motoC, kind: 'energie', kwh: 1, costFcfa: 100 });
    expect(nouvelle.status).toBe(200);
    expect.soft(lu<FleetEntry>(dir, `flotte-entree:v1:${seq(f.entries.length)}`), 'the next line is the next row').toEqual(nouvelle.json['entry']);
  }, 120_000);

  it('R4 — a move stopped between two writes finishes on the next load with no row lost or doubled', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'flotte-bornee-moitie-'));
    let { mf } = logistique(dir);
    expect((await portes(mf).ops('/ops/riders', { riderId: 'rider-moitie', displayName: 'Moitié', phoneAlias: 'moi' })).status).toBe(200);
    await arreter(mf);
    const f = ancienneFlotte(Date.now());
    const lignes = lignesAttendues(f);
    // As a move leaves it once its first write (128 keys, the platform's most per write) is stored and the object stops: the hot value still old.
    expect(ecrireStocke(dir, [['snap:flotte:v1', f], ...lignes.slice(0, 128)])).toBe(129);
    expect(rangees(flotteStockee(dir), 'flotte-')).toHaveLength(128);

    ({ mf } = logistique(dir));
    const lu1 = await portes(mf).texte('/ops/flotte');
    expect(lu1.text, 'the desk answers as before').toBe(bureauAvant(f, instantDu(lu1.text)));
    verifierLignes(dir, f);
  }, 120_000);
});
