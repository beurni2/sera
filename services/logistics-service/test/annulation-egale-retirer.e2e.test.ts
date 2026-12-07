import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deserialize } from 'node:v8';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { objetCustody } from './objet-custody';
import { annulationAncienne, empreinte, ouvrirSousLesMemesNoms, remettre } from './annulation-ancienne';
import { createManualConnectivity } from '../../../apps/rider-app/src/offline/connectivity';
import { httpShiftActs } from '../../../apps/rider-app/src/net/shift-acts';
import { httpRiderSession } from '../../../apps/rider-app/src/net/httpRiderSession';

/**
 * ═══ SHOP+'S CANCEL ENDS A LIVE COURSE AS « RETIRER » DID — both real Workers ═══
 *
 * The release before this one stored Shop+'s cancel on a course still live,
 * and the founder's « Retirer » ended it. This release ends such a course at
 * the cancel itself. Both endings are played here on the same world — an
 * order with its brief, assigned, accepted, the supplier confirmed the code
 * the rider said, the rider's SOS raised, a second order waiting:
 *
 *   - the CANCEL: played live on this release;
 *   - « RETIRER »: the base release's own rows after it stored the cancel
 *     (recorded by its bundles, see annulation-ancienne.ts), put back under
 *     fresh objects, and this release woken on them to press « Retirer ».
 *
 * Four points must read the same, each asked of the board, the rider's own
 * ports, custody's records and the dispatch object's stored rows — never of
 * an answer alone. Two points differ by design, and are asserted as such:
 * what is kept in storage (the cancel keeps the order's record on its 30-day
 * clock, like every cancelled road; « Retirer » keeps none), and the name of
 * the refusal when the order is composed again.
 */

const OPS = 'test-ops-garde';
const INTAKE = 'test-intake-garde';
const VERIFY = 'test-verify-garde';
const CUSTODY_OPS = 'test-custody-ops-garde';
const PRODUCE_KEY = 'test-produce-key-garde';
const LIVREE_KEY = 'test-course-livree-key-garde';
const SUPPLIER = 'supplier-garde-1';
const CUSTODY_SCRIPT = join(import.meta.dirname, '..', '..', 'custody-service', 'dist-worker', 'worker.mjs');
const LONG = 90_000;

type Json = Record<string, unknown>;

interface Appel {
  path: string;
  corps: string;
  status?: number;
}

interface Hold {
  custody?: Miniflare;
  logistics?: Miniflare;
  logisticsDir: string;
  custodyDir: string;
  /** Every call logistics made to custody, in order. */
  appels: Appel[];
}

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose().catch(() => undefined)));
  live = [];
});

function both(logisticsDir: string = mkdtempSync(join(tmpdir(), 'egale-logistics-')), custodyDir: string = mkdtempSync(join(tmpdir(), 'egale-custody-'))): Hold {
  const hold: Hold = { logisticsDir, custodyDir, appels: [] };
  const custody = new Miniflare({
    modules: [{ type: 'ESModule', path: 'custody-worker.mjs', contents: readFileSync(CUSTODY_SCRIPT, 'utf8') }],
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: custodyDir,
    serviceBindings: { LOGISTICS: ((request: Request) => hold.logistics!.dispatchFetch(request.url, request as never)) as never },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: CUSTODY_OPS,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
    },
  });
  live.push(custody);
  hold.custody = custody;
  const binding = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const appel: Appel = { path: url.pathname, corps: request.method === 'POST' ? await request.clone().text() : url.search };
    hold.appels.push(appel);
    const res = (await custody.dispatchFetch(request.url, request as never)) as unknown as Response;
    appel.status = res.status;
    return res;
  };
  const logistics = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: logisticsDir,
    serviceBindings: { CUSTODY: binding as never },
    bindings: {
      SERA_OPS_SECRET: OPS,
      SERA_INTAKE_SECRET: INTAKE,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
    },
  });
  live.push(logistics);
  hold.logistics = logistics;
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

async function custodyOps(hold: Hold, path: string): Promise<Json> {
  const res = await hold.custody!.dispatchFetch(`http://custody${path}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
  return (await res.json()) as Json;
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

function appPorts(hold: Hold) {
  const viaLogistics = ((url: string, init?: RequestInit) => hold.logistics!.dispatchFetch(url, init as never)) as never;
  const net = createManualConnectivity('online');
  return { acts: httpShiftActs('http://logistics', net, viaLogistics), session: httpRiderSession('http://logistics', net, viaLogistics) };
}

const T = '2026-11-30T09:00:00.000Z';
const LOC = { zone: 'Gounghin, Ouagadougou', landmark: 'La pharmacie du marché', directions: '', maskedRelay: '' };
const WIN = { start: T, end: '2099-01-01T00:00:00.000Z' };
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };
const AUDIO = 'media/11111111-2222-4333-8444-555555555555';
const PHOTO = 'media/9f1c2d3e-4b5a-4c6d-8e9f-0a1b2c3d4e5f';
const O = 'ord-compare-o';
const B = 'ord-compare-b';
const RIDER = 'rider-compare';

async function vue(hold: Hold, code: string): Promise<Json | null> {
  const signed = await appPorts(hold).session.signIn(code);
  if (!signed.ok) throw new Error(`sign-in refused: ${JSON.stringify(signed)}`);
  return (signed.session.assignment as unknown as Json | null) ?? null;
}

async function faits(hold: Hold, orderId: string): Promise<void> {
  await intake(hold, '/intake/funding', { orderId, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T });
  await intake(hold, '/intake/readiness', { orderId, ready: true, asOf: T, supplierRef: SUPPLIER });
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

const armeRepondu = (hold: Hold, commandId: string): Appel | undefined =>
  hold.appels.find((a) => a.path === '/produce/secrets/arm' && a.status !== undefined
    && (JSON.parse(a.corps) as Json)['command_id'] === commandId && (JSON.parse(a.corps) as Json)['orderId'] === O);

/** Every stored row of the dispatch object, straight off its SQLite file. */
function lignes(dir: string): { key: string; value: unknown }[] {
  const out: { key: string; value: unknown }[] = [];
  const walk = (d: string): void => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (f.endsWith('.sqlite') && f !== 'metadata.sqlite') {
        // The Worker keeps writing this file while the test reads it.
        const db = new DatabaseSync(p, { readOnly: true, timeout: 2_000 });
        try {
          for (const row of db.prepare('SELECT key, value FROM _cf_KV').all() as { key: string; value: Uint8Array }[]) {
            out.push({ key: String(row.key), value: deserialize(Buffer.from(row.value)) });
          }
        } finally {
          db.close();
        }
      }
    }
  };
  walk(dir);
  return out;
}
const outboxChaud = (hold: Hold): Record<string, Json> =>
  (lignes(hold.logisticsDir).find((r) => r.key === 'snap:custody-outbox:v1')?.value as Record<string, Json> | undefined) ?? {};

/** Every stored row that names the order, by key; ids and the clock's date said by kind. */
function magasins(dir: string): string[] {
  const texte = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => (x instanceof Map ? [...x.entries()] : x instanceof Set ? [...x] : x)) ?? '';
  return lignes(dir)
    .filter((r) => r.key.includes(O) || texte(r.value).includes(O))
    .map((r) => r.key
      .replace(O, '<O>')
      .replace(/as-[0-9a-f-]{36}/, '<affectation>')
      .replace(/task-[0-9a-f-]{36}/, '<tache>')
      .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/, '<date>'))
    .sort();
}

/** Ends the course, then measures. `code`, `assignmentId` and `pickup` are what the rider's phone held. */
interface Course { hold: Hold; code: string; assignmentId: string; pickup: string; scelle: string; taskB: string; avant: string[] }

async function mesurer(c: Course) {
  const { hold, code, assignmentId, pickup, scelle, taskB } = c;
  const fresh = await attendre(() => armeRepondu(hold, `arm-pickup-fin-${assignmentId}`), (a) => a?.status === 200, 'custody never took the fresh code');
  await attendre(() => outboxChaud(hold)[O], (row) => row === undefined, 'the row stayed after custody took the fresh code');
  const board = (await ops(hold, '/ops/board')).json['board'] as { queued: Json[]; riders: Json[]; assignments: Json[] };
  const led = await custodyOps(hold, `/ops/ledger?orderId=${O}`);
  const att = await custodyOps(hold, `/ops/attestations?orderId=${O}`);
  const mesure = {
    // ── SAME 1 — the board is clear of the order ──
    tableau: { queued: board.queued.map((q) => q['orderId']), assignments: board.assignments.map((a) => a['orderId']) },
    // ── SAME 2 — the rider is free, can be given another course, and the stall refuses him ──
    coursier: {
      assignable: board.riders.find((r) => r['riderId'] === RIDER)?.['assignable'],
      ecran: await vue(hold, code),
      aPreparerNommeO: JSON.stringify((await ops(hold, '/ops/a-preparer')).json).includes(O),
      verification: await porteCoursier(hold, '/rider/verification', code, {
        orderId: O, command_id: 'v-compare', presentedPickupCode: pickup, evidenceBundleId: 'ev-compare', dwellSec: 150, checkResults: ALL_PASS,
      }),
      sceau: await porteCoursier(hold, '/rider/custody/begin', code, { orderId: O, command_id: 'b-compare', custodySealId: scelle, sealPhotoRefs: [] }),
    },
    // ── SAME 3 — custody holds a fresh code nobody holds; the old one opens nothing; no courier named ──
    custody: {
      codeFrais: { status: fresh.status, autreQueLeVieux: (JSON.parse(fresh.corps) as Json)['secret'] !== pickup },
      ligneSortante: outboxChaud(hold)[O] ?? null,
      registre: {
        entries: ((led['entries'] as unknown[] | undefined) ?? []).length,
        custodian: led['currentCustodian'] ?? null,
        checks: (att['attestations'] as unknown[] | undefined) ?? [],
        seals: (att['custodyTaken'] as unknown[] | undefined) ?? [],
      },
      vieuxCode: (await objetCustody(hold.custody!, 'POST', '/verification', {
        orderId: O, command_id: 'sonde-compare', riderId: 'rider-sonde', presentedPickupCode: pickup,
        evidenceBundleId: 'ev-sonde', dwellSec: 150, checkResults: ALL_PASS, at: T,
      })).json,
    },
    // ── the two designed differences: what is kept, and the refusal's name ──
    magasins: { avant: c.avant, apres: magasins(hold.logisticsDir) },
    recomposer: (await ops(hold, '/ops/task', { command_id: 't-encore', orderId: O, location: LOC, window: WIN })).json,
    // ── nothing to find afterwards ──
    retirerEncore: (await ops(hold, '/ops/order/retirer', { command_id: 'ret-encore', orderId: O })).json,
  };
  // ── SAME 4 — everything else untouched: the other order, the rider's row, his code, his SOS ──
  const reste = {
    autreCommande: (await ops(hold, '/ops/assign', { command_id: 'b-assign', taskId: taskB, riderId: RIDER })).json['ok'],
    coursiers: ((await ops(hold, '/ops/riders')).json['riders'] as Json[]).map((r) => r['riderId']),
    codes: ((await ops(hold, '/ops/rider-codes')).json['codes'] as Json[]).map((r) => r['riderId']),
    sos: ((await ops(hold, '/ops/sos')).json['incidents'] as Json[]).length,
  };
  return { ...mesure, reste };
}

/** The cancel, played live on this release. */
async function parAnnulation() {
  const hold = both();
  await faits(hold, O);
  const composed = await ops(hold, '/ops/task', { command_id: `t-${O}`, orderId: O, location: LOC, window: WIN, repereAudioRef: AUDIO, preuvePhotoRefs: [PHOTO] });
  expect(composed.json['ok'], JSON.stringify(composed.json)).toBe(true);
  await faits(hold, B);
  const composedB = await ops(hold, '/ops/task', { command_id: `t-${B}`, orderId: B, location: LOC, window: WIN });
  expect(composedB.json['ok'], JSON.stringify(composedB.json)).toBe(true);
  await ops(hold, '/ops/riders', { riderId: RIDER, displayName: RIDER, phoneAlias: RIDER });
  await ops(hold, '/ops/riders/certify', { riderId: RIDER, certified: true });
  const code = (await ops(hold, '/ops/rider-code/mint', { riderId: RIDER })).json['code'] as string;
  const { acts } = appPorts(hold);
  await acts.ackPrivacy(code);
  expect((await acts.startShift(code)).ok).toBe(true);
  const granted = await ops(hold, '/ops/assign', { command_id: 'a-compare', taskId: composed.json['taskId'], riderId: RIDER });
  expect(granted.json['ok'], JSON.stringify(granted.json)).toBe(true);
  const assignmentId = (granted.json['assignment'] as Json)['assignmentId'] as string;
  await attendre(() => armeRepondu(hold, `arm-pickup-${assignmentId}`)?.status, (s) => s === 200, 'the pickup code was never armed');
  expect((await acts.accepterCourse(code, assignmentId)).ok).toBe(true);
  const lu = await vue(hold, code);
  expect(await intake(hold, '/intake/ramassage/verify', { command_id: 'r-compare', orderId: O, code: lu?.['codeRamassage'] })).toEqual({ ok: true, verdict: 'confirme' });
  const carried = (await vue(hold, code))!;
  expect(typeof carried['codeVerification'], 'the accepted, confirmed course carries its pickup code').toBe('string');
  const sos = await hold.logistics!.dispatchFetch('http://logistics/rider/sos', {
    method: 'POST',
    headers: { Authorization: `Bearer ${code}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ command_id: 'sos-compare', kind: 'accident', at: T }),
  });
  expect(sos.status, await sos.text()).toBe(200);
  const avant = magasins(hold.logisticsDir);

  // ═══ THE ENDING — Shop+'s cancel ═══
  expect(await intake(hold, '/intake/funding', { orderId: O, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: T })).toEqual({ ok: true, orderId: O, applied: true });
  const m = await mesurer({
    hold, code, assignmentId, pickup: carried['codeVerification'] as string, scelle: carried['codeScelle'] as string,
    taskB: composedB.json['taskId'] as string, avant,
  });
  return { ...m, acte: null };
}

/** « Retirer », pressed on this release woken on the rows the base release stored with the cancel. */
async function parRetirer() {
  const f = annulationAncienne('comparaison-retirer');
  expect(empreinte(f), 'the rows as the base release wrote them').toBe('5a52e665f6920171a3bc6d0a7957fc90ba9906f80a065beb591efa47ffe7c056');
  expect(f.answers['ramassage'], 'the supplier confirmed the code the rider said').toEqual({ ok: true, verdict: 'confirme' });
  expect(f.answers['annulation'], 'the cancel that release stored').toEqual({ ok: true, orderId: O, applied: true });
  const premier = both();
  const ouverts = await ouvrirSousLesMemesNoms(f, premier.logistics!, premier.logisticsDir, OPS, premier.custody!, premier.custodyDir);
  await premier.logistics!.dispose();
  await premier.custody!.dispose();
  live = live.filter((m) => m !== premier.logistics && m !== premier.custody);
  remettre(f, ouverts);
  const hold = both(premier.logisticsDir, premier.custodyDir);
  const { code, assignmentId, pickup, scelle, taskB } = f.answers as { code: string; assignmentId: string; pickup: string; scelle: string; taskB: string };
  const avant = magasins(hold.logisticsDir);

  // ═══ THE ENDING — « Retirer » ═══
  const acte = (await ops(hold, '/ops/order/retirer', { command_id: 'ret-compare', orderId: O })).json;
  const m = await mesurer({ hold, code, assignmentId, pickup, scelle, taskB, avant });
  return { ...m, acte };
}

describe('Shop+\'s cancel ends a live course as « Retirer » did — both real Workers', () => {
  it('an accepted, supplier-confirmed course: the board, the rider, custody and everything else end the same; only what is kept and the refusal\'s name differ, by design', async () => {
    const annulation = await parAnnulation();
    const retrait = await parRetirer();

    // Both start from the same world: the same rows name the order before the ending.
    const MONDE = [
      'course-affectation:v1:<affectation>', 'course-tache:v1:<tache>', 'snap:book:v1', 'snap:custody-facts:v1',
      'snap:custody-outbox:v1', 'snap:lease:v1', 'snap:projections:v1', 'snap:queue:v1',
    ];
    expect(annulation.magasins.avant).toEqual(MONDE);
    expect(retrait.magasins.avant).toEqual(MONDE);

    // ── SAME 1 — the board is clear of the order; the other one waits ──
    expect(annulation.tableau).toEqual({ queued: [B], assignments: [] });
    expect(retrait.tableau).toEqual(annulation.tableau);

    // ── SAME 2 — the rider is free, his screen shows no course, « à préparer » does not name it, the stall refuses him ──
    const REFUSE = { status: 403, json: { ok: false, reason: 'rider_not_assigned' } };
    expect(annulation.coursier).toEqual({ assignable: true, ecran: null, aPreparerNommeO: false, verification: REFUSE, sceau: REFUSE });
    expect(retrait.coursier).toEqual(annulation.coursier);

    // ── SAME 3 — custody took a fresh code, the old one opens nothing, no courier is named ──
    expect(annulation.custody).toEqual({
      codeFrais: { status: 200, autreQueLeVieux: true },
      ligneSortante: null,
      registre: { entries: 0, custodian: null, checks: [], seals: [] },
      vieuxCode: { ok: false, kind: 'invalid', reason: 'pickup_code_refused', detail: 'secret_mismatch' },
    });
    expect(retrait.custody).toEqual(annulation.custody);

    // ── SAME 4 — the other order, the rider's row, his code and his SOS are untouched ──
    expect(annulation.reste).toEqual({ autreCommande: true, coursiers: [RIDER], codes: [RIDER], sos: 1 });
    expect(retrait.reste).toEqual(annulation.reste);

    // Afterwards « Retirer » finds nothing, on both.
    expect(annulation.retirerEncore).toEqual({ ok: true, status: 'inconnu' });
    expect(retrait.retirerEncore).toEqual(annulation.retirerEncore);

    // ══ DESIGNED DIFFERENCE 1 — what is kept ══
    // The cancel keeps the order's record and exactly one 30-day finder, like every cancelled road; the hot rows no longer name it.
    expect(annulation.magasins.apres).toEqual(['course-affectation:v1:<affectation>', 'course-efface:v1:<date>:<O>', 'course-tache:v1:<tache>', 'course:v1:<O>']);
    // « Retirer » keeps no record and no finder, and says what it emptied.
    expect(retrait.magasins.apres.filter((k) => k.startsWith('course:v1:') || k.startsWith('course-efface:v1:'))).toEqual([]);
    expect(retrait.acte).toEqual({
      ok: true,
      status: 'retire',
      removed: { tasks: 1, assignments: 1, leases: 1, briefs: 1, ramassage: 1, codesVerification: 1, custodyOutbox: 1, funding: 1, readiness: 1 },
    });
    expect(retrait.magasins.apres).not.toEqual(annulation.magasins.apres);

    // ══ DESIGNED DIFFERENCE 2 — the refusal's name when the order is composed again ══
    expect(annulation.recomposer).toEqual({ ok: false, admitted: false, reason: 'order_cancelled' });
    expect(retrait.recomposer).toEqual({ ok: false, admitted: false, reason: 'funding_projection_stale' });
  }, LONG);
});
