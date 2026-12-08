import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deserialize, serialize } from 'node:v8';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { objetCustody } from './objet-custody';
import { stockes } from './banc-deux';
import { createManualConnectivity } from '../../../apps/rider-app/src/offline/connectivity';
import { httpShiftActs } from '../../../apps/rider-app/src/net/shift-acts';
import { httpRiderSession } from '../../../apps/rider-app/src/net/httpRiderSession';
import { httpCustodyActs } from '../../../apps/rider-app/src/net/custody-acts';
import type { CommandId } from '../../../apps/rider-app/src/offline/commandId';
import { httpCourses } from '../../../apps/dispatch-console/src/courses-port';

/**
 * ═══ REPRENDRE-1 — A PAID ORDER STAYS ON THE BOARD UNTIL ITS ROAD ENDS,
 *     AND A COURSE GIVEN AGAIN CAN TAKE CUSTODY — both real Workers ═══
 *
 * Sera-Build-Spec SE-I05: « Custody begins only after rider pickup
 * verification … AND custody-seal registration. Pickup also requires assigned
 * session + `pickupVerificationCode`. » §6.5: « package never unowned ». So:
 *
 *   1. « Retirer » on the founder's console clears a course from the board;
 *      an order Shop+ says is paid is not cleared while its road has not
 *      ended — refused by name, nothing written, the course still his rider's;
 *   2. the way to move a paid course to another rider is « Reprendre » (the
 *      take-back) and giving it again: the second rider's pickup code reaches
 *      custody, and his check, seal and handover go through on the chain
 *      custody opened the first time — the same task, the same package.
 *
 * Both Workers are the shipped bundles, each behind the other's binding. The
 * founder's acts go through the DISPATCH CONSOLE'S OWN PORT and the rider's
 * through the RIDER APP'S OWN PORTS; the outcome is asked of custody's ledger,
 * attestations and events, of the board, and of the dispatch object's stored
 * snapshot — never of an answer alone. Between the Workers there is only a
 * wire that records each call and custody's answer to it; it never answers in
 * either Worker's place.
 */

const OPS = 'test-ops-reprendre';
const INTAKE = 'test-intake-reprendre';
const VERIFY = 'test-verify-reprendre';
const CUSTODY_OPS = 'test-custody-ops-reprendre';
const PRODUCE_KEY = 'test-produce-key-reprendre';
const SHOP_ARM_KEY = 'test-shop-arm-key-reprendre';
const LIVREE_KEY = 'test-course-livree-key-reprendre';
const SUPPLIER = 'supplier-reprendre-1';
const CUSTODY_SCRIPT = join(import.meta.dirname, '..', '..', 'custody-service', 'dist-worker', 'worker.mjs');
const LONG = 60_000;

type Json = Record<string, unknown>;

interface Appel {
  path: string;
  corps: string;
  /** Custody's status and body, once it answered. */
  status?: number;
  reponse?: string;
}

interface Hold {
  custody?: Miniflare;
  logistics?: Miniflare;
  logisticsDir: string;
  /** Every call logistics made to custody, in order. */
  appels: Appel[];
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
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'reprendre-custody-')),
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

function both(): Hold {
  const hold: Hold = { logisticsDir: mkdtempSync(join(tmpdir(), 'reprendre-logistics-')), appels: [] };
  spawnLogistics(hold);
  spawnCustody(hold);
  return hold;
}

/** Logistics on its own stored state: started again after `arreterLogistics`, it wakes on what it kept. */
function spawnLogistics(hold: Hold): void {
  const binding = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const corps = request.method === 'POST' ? await request.clone().text() : url.search;
    const appel: Appel = { path: url.pathname, corps };
    hold.appels.push(appel);
    const res = (await hold.custody!.dispatchFetch(request.url, request as never)) as unknown as Response;
    appel.status = res.status;
    appel.reponse = await res.clone().text();
    return res;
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
}

async function arreterLogistics(hold: Hold): Promise<void> {
  const mf = hold.logistics!;
  live = live.filter((m) => m !== mf);
  await mf.dispose();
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

async function custodyOps(hold: Hold, path: string, body?: unknown): Promise<{ status: number; json: Json }> {
  const res = await hold.custody!.dispatchFetch(`http://custody${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${CUSTODY_OPS}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

/** A rider door on custody, raw, as the wire carries it. */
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
  const viaCustody = ((url: string, init?: RequestInit) => hold.custody!.dispatchFetch(url, init as never)) as never;
  const net = createManualConnectivity('online');
  return {
    acts: httpShiftActs('http://logistics', net, viaLogistics),
    session: httpRiderSession('http://logistics', net, viaLogistics),
    custody: httpCustodyActs('http://custody', { current: () => 'online' as const }, viaCustody),
  };
}

/** THE DISPATCH CONSOLE'S OWN PORT, pointed at the Worker as the browser points it. */
function desk(hold: Hold) {
  const fetchFn = ((url: string, init?: RequestInit) => hold.logistics!.dispatchFetch(url, init as never)) as never;
  return httpCourses('http://logistics', OPS, fetchFn);
}

const id = (s: string) => s as CommandId;
const T = '2026-11-30T09:00:00.000Z';
const T_PLUS_16 = '2026-11-30T09:16:00.000Z';
const DOOR = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR';
const LOC = { zone: 'Dassasgho, Ouagadougou', landmark: 'Le kiosque vert', directions: '', maskedRelay: '' };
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

/** Shop+ says paid, Boutik+ says ready, the founder composes. `tour` > 1 composes again. */
async function commande(hold: Hold, orderId: string, tour = 1, paymentMode = 'FULL_PREPAY'): Promise<string> {
  if (tour === 1) {
    await intake(hold, '/intake/funding', { orderId, status: 'funded', paymentMode, asOf: T });
    await intake(hold, '/intake/readiness', { orderId, ready: true, asOf: T, supplierRef: SUPPLIER });
  }
  const composed = await ops(hold, '/ops/task', { command_id: `t-${orderId}-${tour}`, orderId, location: LOC, window: WIN });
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

const corpsDe = (a: Appel): Json => JSON.parse(a.corps) as Json;

const armeRepondu = (hold: Hold, commandId: string, orderId: string): Appel | undefined =>
  hold.appels.find((a) => a.path === '/produce/secrets/arm' && a.status !== undefined
    && corpsDe(a)['command_id'] === commandId && corpsDe(a)['orderId'] === orderId);

/** Every answered open of this order's chain, with custody's word on it. */
const ouvertures = (hold: Hold, orderId: string) =>
  hold.appels
    .filter((a) => a.path === '/produce/order/open' && a.status !== undefined && corpsDe(a)['orderId'] === orderId)
    .map((a) => ({ taskId: corpsDe(a)['taskId'], status: a.status, reponse: JSON.parse(a.reponse ?? 'null') as unknown }));

/** Every stored value of the dispatch object, straight off its SQLite file. */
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
const outboxChaud = (hold: Hold): Record<string, Json> => lu<Record<string, Json>>(hold.logisticsDir, 'snap:custody-outbox:v1') ?? {};

/** Rewrites one stored value while no logistics runtime is up; answers how many rows it rewrote. */
function ecrireStocke(dir: string, key: string, value: unknown): number {
  let n = 0;
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.sqlite') && e.name !== 'metadata.sqlite') {
        const db = new DatabaseSync(p);
        try {
          for (const row of db.prepare('SELECT key FROM _cf_KV').all() as { key: string }[]) {
            if (row.key !== key) continue;
            db.prepare('UPDATE _cf_KV SET value = ? WHERE key = ?').run(serialize(value), row.key);
            n += 1;
          }
        } finally {
          db.close();
        }
      }
    }
  };
  walk(dir);
  return n;
}

/** What a removal or an ending would write: the course, its task, its lease, its facts, its codes, its road into custody. */
const ACTE = ['snap:queue:v1', 'snap:book:v1', 'snap:lease:v1', 'snap:projections:v1', 'snap:briefs:v1', 'snap:ramassage:v1', 'snap:code-verification:v1', 'snap:custody-outbox:v1', 'snap:colis-courses:v1'] as const;
const cliches = (hold: Hold, orderId: string): Json => ({
  ...Object.fromEntries(ACTE.map((k) => [k, lu<unknown>(hold.logisticsDir, k) ?? null])),
  archive: lu<unknown>(hold.logisticsDir, `course:v1:${orderId}`) ?? null,
});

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
    checks: ((att['attestations'] as Json[] | undefined) ?? []).map((r) => String(r['riderId'])),
    seals: ((att['custodyTaken'] as Json[] | undefined) ?? []).map((r) => String(r['riderId'])),
  };
}

/** Sealed goods handed over: the buyer's code armed (Shop+'s door), the handoff evidence named by `chaine`, the drop. */
async function livrer(hold: Hold, code: string, orderId: string, scelle: string, chaine: { taskId: string; packageId: string }, tag: string): Promise<void> {
  const arme = await hold.custody!.dispatchFetch('http://custody/produce-shop/secrets/arm', {
    method: 'POST',
    headers: { Authorization: `Bearer ${SHOP_ARM_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ orderId, command_id: `arm-remise-${tag}`, kind: 'buyer_drop_code', secret: `DROP-${tag}` }),
  });
  expect(arme.status, await arme.text()).toBe(200);
  const { custody } = appPorts(hold);
  // On the road, then at her door: every door act comes after the arrival.
  expect((await custody.depart(code, orderId, id(`depart-${orderId}`))).kind).toBe('recorded');
  expect((await custody.arrive(code, orderId, id(`arrive-${orderId}`))).kind).toBe('recorded');
  expect(await custody.submitDeliveryEvidence(
    { commandId: id(`e-${tag}`), orderId, custodySealId: scelle, taskId: chaine.taskId, packageId: chaine.packageId, artifacts: [], capturedAt: T },
    code,
  ), 'the handover evidence, named by the chain his session carries, is taken').toMatchObject({ kind: 'recorded' });
  expect(await custody.confirmDrop({ commandId: id(`d-${tag}`), orderId, dropCode: `DROP-${tag}` }, code)).toMatchObject({ kind: 'recorded', body: { status: 'custody_with_customer' } });
}

describe('« Retirer » refuses a paid order until its road has ended', () => {
  it('a paid order on an accepted course, before the stall: refused by name through the console\'s own port and at the door, nothing written, the course still his rider\'s, and it is still a course that can be declared lost', async () => {
    const hold = both();
    const O = 'ord-reprendre-payee';
    const taskId = await commande(hold, O);
    const codeA = await rider(hold, 'rider-reprendre-a');
    const as = await confier(hold, taskId, 'rider-reprendre-a', 'a-payee');
    await attendre(() => armeRepondu(hold, `arm-pickup-${as}`, O)?.status, (s) => s === 200, 'the pickup code was never armed');
    await attendre(() => outboxChaud(hold)[O]?.['phase'], (p) => p === 'done', 'the road into custody never settled');
    expect((await appPorts(hold).acts.accepterCourse(codeA, as)).ok).toBe(true);
    const avant = cliches(hold, O);
    const appelsAvant = hold.appels.length;

    expect(await desk(hold).retirer(O), 'the console\'s own port reads the refusal by name').toEqual({ kind: 'refused', reason: 'commande_payee_en_cours' });
    expect(await ops(hold, '/ops/order/retirer', { command_id: 'ret-payee-brut', orderId: O }), 'the door names the paid order').toEqual({
      status: 409,
      json: { ok: false, reason: 'commande_payee_en_cours', orderIds: [O] },
    });

    // Nothing was written: the course, its task, its lease, its facts, its codes, its road into custody.
    expect(cliches(hold, O), 'nothing was written').toEqual(avant);
    // No replacement code went out: the rider's code still opens his pickup.
    expect(hold.appels.slice(appelsAvant).filter((a) => a.path === '/produce/secrets/arm'), 'no replacement code went to custody').toEqual([]);
    const board = (await ops(hold, '/ops/board')).json['board'] as { assignments: Json[] };
    expect(board.assignments.map((a) => [a['assignmentId'], a['orderId'], a['status']]), 'the board still carries the course').toEqual([[as, O, 'acknowledged']]);
    expect((await vue(hold, codeA))?.['assignmentId'], 'his session still carries it').toBe(as);

    // Still a course: the lost-parcel door finds it, and says the goods are not with the rider yet.
    expect(await ops(hold, '/ops/colis/perdu', { command_id: 'perdu-payee', orderId: O, montants: [{ orderId: O, amount: 5000 }] })).toEqual({
      status: 409,
      json: { ok: false, reason: 'pas_chez_le_livreur' },
    });
  }, LONG);
});

describe('a course given again after « Reprendre » can take custody', () => {
  it('taken back before the stall and given to another rider: his code reaches custody, and his check, seal and handover go through on the chain custody first opened', async () => {
    const hold = both();
    const O = 'ord-reprendre-redonne';
    const T1 = await commande(hold, O);
    const codeA = await rider(hold, 'rider-reprendre-a');
    const codeB = await rider(hold, 'rider-reprendre-b');
    const as1 = await confier(hold, T1, 'rider-reprendre-a', 'a-redonne-1');
    await attendre(() => armeRepondu(hold, `arm-pickup-${as1}`, O)?.status, (s) => s === 200, 'the first pickup code was never armed');
    await accepteEtConfirme(hold, codeA, as1, O, 'redonne-a');

    const reprise = await ops(hold, '/ops/assignment/take-back', { command_id: 'rep-redonne', assignmentId: as1, custodyNotBegun: true });
    expect(reprise.status, JSON.stringify(reprise.json)).toBe(200);
    expect((reprise.json['assignment'] as Json)['status']).toBe('taken_back_by_dispatch');
    expect(await vue(hold, codeA), 'the first rider no longer carries it').toBeNull();

    const T2 = await commande(hold, O, 2);
    expect(T2, 'composed again: a fresh task').not.toBe(T1);
    const as2 = await confier(hold, T2, 'rider-reprendre-b', 'a-redonne-2');
    await attendre(
      () => ({ arme: armeRepondu(hold, `arm-pickup-${as2}`, O)?.status, ouvertures: ouvertures(hold, O) }),
      (v) => v.arme !== undefined || v.ouvertures.some((o) => o.status !== 200),
      'custody never answered the course given again',
    );
    expect(armeRepondu(hold, `arm-pickup-${as2}`, O)?.status, `custody holds the second rider's pickup code — the chain's opens: ${JSON.stringify(ouvertures(hold, O))}`).toBe(200);
    // The first assign opened the chain with its own task; the course given again opened it with the same one.
    expect(ouvertures(hold, O).map((o) => [o.taskId, o.status, (o.reponse as Json)['status']])).toEqual([
      [T1, 200, 'open'],
      [T1, 200, 'already_open'],
    ]);

    const { pickup, scelle } = await accepteEtConfirme(hold, codeB, as2, O, 'redonne-b');
    const check = await verifier(hold, codeB, O, pickup, 'redonne-b');
    expect(check.kind === 'recorded' && check.body['kind'], `his check at the stall is taken: ${JSON.stringify(check)}`).toBe('accepted');
    const sceau = await sceller(hold, codeB, O, scelle, 'redonne-b');
    expect(sceau, 'his seal is taken, on the chain custody first opened').toMatchObject({
      kind: 'recorded',
      body: { status: 'custody_with_courier', chain: { task_id: T1, package_id: `pkg-${O}` } },
    });

    // Custody's own records: the second rider holds it, he alone checked and sealed, every event names the first task.
    const r = await registre(hold, O);
    expect({ custodian: r.custodian, checks: r.checks, seals: r.seals }).toEqual({
      custodian: 'courier:rider-reprendre-b',
      checks: ['rider-reprendre-b'],
      seals: ['rider-reprendre-b'],
    });
    const events = (await custodyOps(hold, `/ops/events?orderId=${O}`)).json['events'] as { name: string; payload: Json }[];
    const taches = [...new Set(events.flatMap((e) => (e.payload['task_id'] === undefined ? [] : [e.payload['task_id']])))];
    expect(taches, 'custody\'s chain keeps the first task').toEqual([T1]);
    expect(outboxChaud(hold)[O], 'the road into custody settled under the first task').toMatchObject({ phase: 'done', taskId: T1, assignmentId: as2 });

    // His session names the same chain, and the handover names it back.
    const vb = await vue(hold, codeB);
    expect(vb?.['chaine'], 'his session names the chain custody opened').toEqual({ taskId: T1, packageId: `pkg-${O}` });
    await livrer(hold, codeB, O, scelle, vb!['chaine'] as { taskId: string; packageId: string }, 'redonne');
    expect((await registre(hold, O)).custodian).toBe('customer');
    await attendre(() => vue(hold, codeB), (a) => a === null, 'the delivered course never closed');
    const board = (await ops(hold, '/ops/board')).json['board'] as { queued: Json[]; assignments: Json[] };
    expect(JSON.stringify([board.queued, board.assignments]), 'the road ended: the order left the board').not.toContain(O);
  }, LONG);
});

/** Custody's reschedule wire into logistics, as custody sends it (its own key). */
async function produireReprogrammation(hold: Hold, body: Json): Promise<{ status: number; json: Json }> {
  const res = await hold.logistics!.dispatchFetch('http://logistics/produce/reprogrammation', {
    method: 'POST',
    headers: { Authorization: `Bearer ${LIVREE_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

describe('a course given again reaches « Prochain passage à fixer »', () => {
  it('given again after « Reprendre », sealed, the buyer absent: custody\'s reschedule reaches the founder\'s desk on the live course, the next passage opens, the second passage\'s drop is taken; custody\'s word arriving again records nothing', async () => {
    const hold = both();
    const O = 'ord-reprendre-passage';
    const T1 = await commande(hold, O);
    const codeA = await rider(hold, 'rider-passage-a');
    const codeB = await rider(hold, 'rider-passage-b');
    const as1 = await confier(hold, T1, 'rider-passage-a', 'a-passage-1');
    await attendre(() => armeRepondu(hold, `arm-pickup-${as1}`, O)?.status, (s) => s === 200, 'the first pickup code was never armed');
    await accepteEtConfirme(hold, codeA, as1, O, 'passage-a');
    expect(await desk(hold).reprendre(as1, true)).toMatchObject({ kind: 'ok' });

    const T2 = await commande(hold, O, 2);
    const as2 = await confier(hold, T2, 'rider-passage-b', 'a-passage-2');
    await attendre(() => armeRepondu(hold, `arm-pickup-${as2}`, O)?.status, (s) => s === 200, 'the second pickup code was never armed');
    const { pickup, scelle } = await accepteEtConfirme(hold, codeB, as2, O, 'passage-b');
    const check = await verifier(hold, codeB, O, pickup, 'passage-b');
    expect(check.kind === 'recorded' && check.body['kind'], JSON.stringify(check)).toBe('accepted');
    expect(await sceller(hold, codeB, O, scelle, 'passage-b')).toMatchObject({ kind: 'recorded', body: { status: 'custody_with_courier' } });

    // At the buyer's door: her code armed, the handover evidence taken, nobody there.
    const chaine = (await vue(hold, codeB))!['chaine'] as { taskId: string; packageId: string };
    expect(chaine).toEqual({ taskId: T1, packageId: `pkg-${O}` });
    const arme = await hold.custody!.dispatchFetch('http://custody/produce-shop/secrets/arm', {
      method: 'POST',
      headers: { Authorization: `Bearer ${SHOP_ARM_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId: O, command_id: 'arm-remise-passage', kind: 'buyer_drop_code', secret: 'DROP-passage' }),
    });
    expect(arme.status, await arme.text()).toBe(200);
    // On the road, then at her door: every door act comes after the arrival.
    expect((await appPorts(hold).custody.depart(codeB, O, id(`depart-${O}`))).kind).toBe('recorded');
    expect((await appPorts(hold).custody.arrive(codeB, O, id(`arrive-${O}`))).kind).toBe('recorded');
    expect(await appPorts(hold).custody.submitDeliveryEvidence(
      { commandId: id('e-passage'), orderId: O, custodySealId: scelle, taskId: chaine.taskId, packageId: chaine.packageId, artifacts: [], capturedAt: T },
      codeB,
    )).toMatchObject({ kind: 'recorded' });
    const refus = await porteCoursier(hold, '/rider/door/refusal', codeB, { orderId: O, command_id: 'passage-ref', reasonCode: 'honest_absence' });
    expect(refus.status, JSON.stringify(refus.json)).toBe(200);
    const expire = await objetCustody(hold.custody!, 'POST', '/door/expire', { orderId: O, command_id: 'passage-exp', at: new Date(Date.now() + 16 * 60_000).toISOString() });
    expect(expire.status, JSON.stringify(expire.json)).toBe(200);
    const parole = expire.json['outcome'] as Json;
    expect(parole, 'custody\'s word names its chain\'s task').toMatchObject({ family: 'reschedule', reasonCode: 'honest_absence', orderId: O, taskId: T1 });

    // The founder's desk lists it, through the console's own port, on the course rider B carries.
    const listed = await attendre(
      () => desk(hold).reprogrammations(),
      (a) => a.kind === 'ok' && a.value.length === 1,
      'the reschedule never reached the founder\'s desk',
    );
    expect(listed).toMatchObject({ kind: 'ok', value: [{ orderId: O, taskId: T2, riderName: 'rider-passage-b', reasonCode: 'honest_absence' }] });
    const avant = (await ops(hold, '/ops/board')).json['board'] as Json;
    expect(avant['aReprogrammer']).toMatchObject([{ orderId: O, taskId: T2, assignmentId: as2, riderId: 'rider-passage-b' }]);
    expect((await registre(hold, O)).custodian, 'rider B still carries it').toBe('courier:rider-passage-b');
    // The same word again while the row is open: settled, nothing added.
    expect(await produireReprogrammation(hold, { command_id: 'passage-encore-1', orderId: O, at: T, outcome: parole }))
      .toEqual({ status: 200, json: { ok: true, status: 'tache_differente' } });
    expect(await desk(hold).reprogrammations()).toMatchObject({ kind: 'ok', value: [{ orderId: O, taskId: T2 }] });

    // The founder fixes the next passage: the follow-up opens on the live course.
    const start = new Date(Date.now() + 60 * 60_000).toISOString();
    const end = new Date(Date.now() + 3 * 60 * 60_000).toISOString();
    const fixe = await desk(hold).reprogrammer(O, { start, end }, 'cmd-passage-fix');
    expect(fixe.kind, JSON.stringify(fixe)).toBe('ok');
    if (fixe.kind !== 'ok') return;
    const T3 = fixe.value.taskId;
    expect([T1, T2]).not.toContain(T3);
    expect((await ops(hold, '/ops/reprogrammer', { command_id: 'cmd-passage-fix', orderId: O, fenetre: { start, end } })).json)
      .toEqual({ ok: true, duplicate: true, taskId: T3, priorTaskIds: [T2], passage: 2 });
    expect(await desk(hold).reprogrammations()).toEqual({ kind: 'ok', value: [] });
    const board = (await ops(hold, '/ops/board')).json['board'] as Json;
    expect((board['assignments'] as Json[]).filter((a) => a['orderId'] === O)).toMatchObject([{ assignmentId: as2, taskId: T3, riderId: 'rider-passage-b', status: 'acknowledged' }]);
    expect(await vue(hold, codeB), 'rider B reads « 2e passage », the window, and the chain custody holds')
      .toMatchObject({ assignmentId: as2, taskId: T3, passage: 2, fenetre: { start, end }, chaine: { taskId: T1, packageId: `pkg-${O}` } });

    // Custody's word arriving again after the follow-up opened: settled by name, nothing recorded.
    expect(await produireReprogrammation(hold, { command_id: 'passage-encore-2', orderId: O, at: T, outcome: parole }))
      .toEqual({ status: 200, json: { ok: true, status: 'tache_differente' } });
    expect(await desk(hold).reprogrammations()).toEqual({ kind: 'ok', value: [] });

    // The second passage: the ordinary drop with her code. Ask the ledger.
    expect(await appPorts(hold).custody.confirmDrop({ commandId: id('d-passage'), orderId: O, dropCode: 'DROP-passage' }, codeB))
      .toMatchObject({ kind: 'recorded', body: { status: 'custody_with_customer' } });
    expect((await registre(hold, O)).custodian).toBe('customer');
    await attendre(() => vue(hold, codeB), (a) => a === null, 'the delivered course never closed');
    const fin = (await ops(hold, '/ops/board')).json['board'] as { queued: Json[]; assignments: Json[] };
    expect(JSON.stringify([fin.queued, fin.assignments]), 'the road ended: the order left the board').not.toContain(O);
  }, LONG);
});

describe('« Reprendre » through the console\'s own port', () => {
  it('without the founder\'s « the rider does not have it » the door refuses and nothing moves; with it, the course leaves the board and the order waits to be composed again', async () => {
    const hold = both();
    const O = 'ord-reprendre-port';
    const taskId = await commande(hold, O);
    const codeA = await rider(hold, 'rider-reprendre-port');
    const as = await confier(hold, taskId, 'rider-reprendre-port', 'a-port');
    await attendre(() => armeRepondu(hold, `arm-pickup-${as}`, O)?.status, (s) => s === 200, 'the pickup code was never armed');
    expect((await appPorts(hold).acts.accepterCourse(codeA, as)).ok).toBe(true);
    const d = desk(hold);

    expect(await d.reprendre(as, false), 'no sentence, no take-back').toEqual({ kind: 'refused', reason: 'custody_bound_not_asserted' });
    expect((await vue(hold, codeA))?.['assignmentId'], 'the course is still his').toBe(as);

    expect(await d.reprendre(as, true)).toMatchObject({ kind: 'ok' });
    expect(await vue(hold, codeA), 'his session no longer carries it').toBeNull();
    const board = (await ops(hold, '/ops/board')).json['board'] as { assignments: Json[] };
    expect(JSON.stringify(board.assignments)).not.toContain(O);
    expect(JSON.stringify((await ops(hold, '/ops/a-preparer')).json), 'the order waits in « à préparer »').toContain(O);
  }, LONG);
});

describe('the rules that stay as they were', () => {
  it('an order Shop+ cancelled is ended by the cancel itself — the pickup code the rider held replaced at custody, its record kept on the 30-day clock — and « Retirer » then finds it gone and changes nothing; one only Boutik+ spoke of is retired as before; an order never known answers `inconnu`', async () => {
    const hold = both();
    const O = 'ord-reprendre-annulee';
    const AUTRE = 'ord-reprendre-autre';
    const R = 'rider-reprendre-annulee';
    const taskId = await commande(hold, O);
    const taskAutre = await commande(hold, AUTRE);
    const code = await rider(hold, R);
    const as = await confier(hold, taskId, R, 'a-annulee');
    await attendre(() => armeRepondu(hold, `arm-pickup-${as}`, O)?.status, (s) => s === 200, 'the pickup code was never armed');
    const { pickup } = await accepteEtConfirme(hold, code, as, O, 'annulee');
    // The supplier refused: Shop+ cancels — and the cancel is the act.
    expect(await intake(hold, '/intake/funding', { orderId: O, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: T })).toEqual({ ok: true, orderId: O, applied: true });

    const remplace = await attendre(() => armeRepondu(hold, `arm-pickup-fin-${as}`, O), (a) => a !== undefined, 'the cancelled course\'s code was never replaced');
    expect(remplace.status, 'custody took the fresh code').toBe(200);
    expect(corpsDe(remplace)['secret'], 'the fresh code is not the one his phone held').not.toBe(pickup);
    await attendre(() => outboxChaud(hold)[O], (row) => row === undefined, 'the fresh code\'s row never left');
    expect((await registre(hold, O)).custodian, 'the ledger never names a courier').toBeNull();
    const board = (await ops(hold, '/ops/board')).json['board'] as { queued: Json[]; assignments: Json[]; riders: Json[] };
    expect(JSON.stringify([board.queued, board.assignments])).not.toContain(O);
    expect(board.riders.find((r) => r['riderId'] === R), 'the rider is free').toMatchObject({ assignable: true });
    expect(await vue(hold, code), 'his screen shows no course').toBeNull();
    expect(JSON.stringify((await ops(hold, '/ops/a-preparer')).json), 'not back on « à préparer »').not.toContain(O);
    // Its record keeps the task, on exactly one 30-day clock.
    const fiche = stockes(hold.logisticsDir, `course:v1:${O}`).get(`course:v1:${O}`) as { tasks?: [string, Json][] } | undefined;
    expect(fiche?.tasks?.map(([t]) => t), 'the order\'s record keeps its task').toContain(taskId);
    expect([...stockes(hold.logisticsDir, 'course-efface:v1:').keys()].filter((k) => k.endsWith(`:${O}`)), 'one 30-day finder').toHaveLength(1);
    // Composed again: refused by its cancel.
    expect(await ops(hold, '/ops/task', { command_id: 't-encore-annulee', orderId: O, location: LOC, window: WIN }))
      .toEqual({ status: 422, json: { ok: false, admitted: false, reason: 'order_cancelled' } });

    // « Retirer » afterwards: nothing left to take, and nothing written — the board, the stores, custody.
    const boardAvant = (await ops(hold, '/ops/board')).json;
    const custodyAvant = await registre(hold, O);
    const storesAvant = stockes(hold.logisticsDir, '');
    expect(await desk(hold).retirer(O)).toEqual({ kind: 'ok', value: 'inconnu' });
    expect(stockes(hold.logisticsDir, ''), 'no stored row changed').toEqual(storesAvant);
    expect((await ops(hold, '/ops/board')).json).toEqual(boardAvant);
    expect(await registre(hold, O)).toEqual(custodyAvant);

    // The other order: untouched, and given to the rider the cancel freed.
    expect(board.queued.map((q) => q['orderId'])).toEqual([AUTRE]);
    expect((await ops(hold, '/ops/assign', { command_id: 'a-autre', taskId: taskAutre, riderId: R })).json['ok']).toBe(true);

    const PRETE = 'ord-reprendre-prete';
    await intake(hold, '/intake/readiness', { orderId: PRETE, ready: true, asOf: T, supplierRef: SUPPLIER });
    expect((await ops(hold, '/ops/order/retirer', { command_id: 'ret-prete', orderId: PRETE })).json).toMatchObject({ ok: true, status: 'retire', removed: { funding: 0, readiness: 1 } });
    expect(await ops(hold, '/ops/order/retirer', { command_id: 'ret-jamais', orderId: 'ord-reprendre-jamais-vue' })).toEqual({ status: 200, json: { ok: true, status: 'inconnu' } });
  }, LONG);

  it('an order whose kept funding fact says « unfunded » (no such fact crosses the wire today; one kept from before is not « paid »): retired as before', async () => {
    const hold = both();
    const O = 'ord-reprendre-non-payee';
    await intake(hold, '/intake/funding', { orderId: O, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T });
    await intake(hold, '/intake/readiness', { orderId: O, ready: true, asOf: T, supplierRef: SUPPLIER });
    await arreterLogistics(hold);
    const projections = lu<{ funding: Record<string, Json> }>(hold.logisticsDir, 'snap:projections:v1')!;
    expect(projections.funding[O], 'the fact as Shop+ sent it').toMatchObject({ status: 'funded' });
    const garde = { ...projections, funding: { ...projections.funding, [O]: { ...projections.funding[O], status: 'unfunded' } } };
    expect(ecrireStocke(hold.logisticsDir, 'snap:projections:v1', garde)).toBe(1);
    spawnLogistics(hold);
    // Paid, it would be refused (409); only the kept « unfunded » lets it leave.
    expect((await ops(hold, '/ops/order/retirer', { command_id: 'ret-non-payee', orderId: O })).json)
      .toMatchObject({ ok: true, status: 'retire', removed: { funding: 1, readiness: 1 } });
  }, LONG);

  it('a paid order waiting for a rider stays, composed or not', async () => {
    const hold = both();
    const ATTEND = 'ord-reprendre-attend';
    await commande(hold, ATTEND);
    const FAITS = 'ord-reprendre-faits';
    await intake(hold, '/intake/funding', { orderId: FAITS, status: 'funded', paymentMode: DOOR, asOf: T });
    await intake(hold, '/intake/readiness', { orderId: FAITS, ready: true, asOf: T, supplierRef: SUPPLIER });
    for (const O of [ATTEND, FAITS]) {
      expect(await ops(hold, '/ops/order/retirer', { command_id: `ret-${O}`, orderId: O }), O).toEqual({
        status: 409,
        json: { ok: false, reason: 'commande_payee_en_cours', orderIds: [O] },
      });
    }
    const board = (await ops(hold, '/ops/board')).json['board'] as { queued: Json[] };
    expect(board.queued.map((q) => q['orderId']), 'the composed one is still on the board').toEqual([ATTEND]);
    expect(JSON.stringify((await ops(hold, '/ops/a-preparer')).json), 'the other still waits to be composed').toContain(FAITS);
  }, LONG);

  it('the goods checked at the stall and not sealed: the take-back and « Retirer » answer as before, ahead of the paid-order rule, and the rider then seals', async () => {
    const hold = both();
    const O = 'ord-reprendre-verifiee';
    const taskId = await commande(hold, O);
    const code = await rider(hold, 'rider-reprendre-verifiee');
    const as = await confier(hold, taskId, 'rider-reprendre-verifiee', 'a-verifiee');
    await attendre(() => armeRepondu(hold, `arm-pickup-${as}`, O)?.status, (s) => s === 200, 'the pickup code was never armed');
    const { pickup, scelle } = await accepteEtConfirme(hold, code, as, O, 'verifiee');
    const check = await verifier(hold, code, O, pickup, 'verifiee');
    expect(check.kind === 'recorded' && check.body['kind'], JSON.stringify(check)).toBe('accepted');

    const VERIFIE = { status: 409, json: { ok: false, reason: 'pickup_verified_not_sealed', orderIds: [O] } };
    expect(await ops(hold, '/ops/assignment/take-back', { command_id: 'rep-verifiee', assignmentId: as, custodyNotBegun: true })).toEqual(VERIFIE);
    expect(await desk(hold).reprendre(as, true)).toEqual({ kind: 'refused', reason: 'pickup_verified_not_sealed' });
    expect(await ops(hold, '/ops/order/retirer', { command_id: 'ret-verifiee', orderId: O })).toEqual(VERIFIE);
    expect((await vue(hold, code))?.['assignmentId'], 'the course is still his').toBe(as);
    const avant = await desk(hold).board();
    expect(avant.kind === 'ok' ? avant.value.find((r) => r.orderId === O)?.reprise : avant, 'checked, not sealed: the board still offers it back').toEqual({ assignmentId: as });
    expect(await sceller(hold, code, O, scelle, 'verifiee')).toMatchObject({ kind: 'recorded', body: { status: 'custody_with_courier' } });
    expect((await registre(hold, O)).custodian).toBe('courier:rider-reprendre-verifiee');
    // Sealed, and his session read: custody holds the parcel with him, so the console's reading of the real board offers nothing back.
    expect((await vue(hold, code))?.['assignmentId']).toBe(as);
    const apres = await desk(hold).board();
    expect(apres.kind, JSON.stringify(apres)).toBe('ok');
    const rangee = apres.kind === 'ok' ? apres.value.find((r) => r.orderId === O) : undefined;
    expect(rangee, 'the course is still on the board').toMatchObject({ orderId: O, etat: 'confiee' });
    expect(rangee?.reprise, 'no « Reprendre » once he carries it').toBeUndefined();
  }, LONG);

  it('a paid package a rider carries: one article is refused as before (`colis_en_course`); the whole bag is refused naming every paid article still on the road', async () => {
    const hold = both();
    const A = 'ord-reprendre-colis-a';
    const B = 'ord-reprendre-colis-b';
    const COLIS = { packageId: `col-${A}`, orderIds: [A, B] };
    for (const o of [A, B]) {
      await intake(hold, '/intake/funding', { orderId: o, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T, package: COLIS });
      await intake(hold, '/intake/readiness', { orderId: o, ready: true, asOf: T, supplierRef: SUPPLIER });
    }
    const composed = await ops(hold, '/ops/task', {
      command_id: `t-${A}`, orderId: A, location: LOC, window: WIN,
      articles: [{ orderId: A, libelle: 'Le pagne wax' }, { orderId: B, libelle: 'Les sandales' }],
    });
    expect(composed.json['ok'], JSON.stringify(composed.json)).toBe(true);
    const code = await rider(hold, 'rider-reprendre-colis');
    const as = await confier(hold, composed.json['taskId'] as string, 'rider-reprendre-colis', 'a-colis');
    expect((await appPorts(hold).acts.accepterCourse(code, as)).ok).toBe(true);

    expect(await ops(hold, '/ops/order/retirer', { command_id: 'ret-colis-a', orderId: A })).toEqual({
      status: 409,
      json: { ok: false, reason: 'colis_en_course', orderIds: [A, B] },
    });
    expect(await ops(hold, '/ops/order/retirer', { command_id: 'ret-colis-entier', orderId: B, colisEntier: true })).toEqual({
      status: 409,
      json: { ok: false, reason: 'commande_payee_en_cours', orderIds: [A, B] },
    });
    const board = (await ops(hold, '/ops/board')).json['board'] as { assignments: Json[]; colisEnCourse: Json };
    expect(board.assignments.map((a) => a['assignmentId'])).toEqual([as]);
    expect(board.colisEnCourse[as]).toMatchObject({ orderIds: [A, B] });
  }, LONG);

  it('delivered: the road ended, and « Retirer » refuses nothing — the board no longer holds the order', async () => {
    const hold = both();
    const O = 'ord-reprendre-livree';
    const taskId = await commande(hold, O);
    const code = await rider(hold, 'rider-reprendre-livree');
    const as = await confier(hold, taskId, 'rider-reprendre-livree', 'a-livree');
    await attendre(() => armeRepondu(hold, `arm-pickup-${as}`, O)?.status, (s) => s === 200, 'the pickup code was never armed');
    const { pickup, scelle } = await accepteEtConfirme(hold, code, as, O, 'livree');
    expect((await verifier(hold, code, O, pickup, 'livree')).kind).toBe('recorded');
    expect((await sceller(hold, code, O, scelle, 'livree')).kind).toBe('recorded');
    await livrer(hold, code, O, scelle, (await vue(hold, code))!['chaine'] as { taskId: string; packageId: string }, 'livree');
    await attendre(() => vue(hold, code), (a) => a === null, 'the delivered course never closed');

    expect(await ops(hold, '/ops/order/retirer', { command_id: 'ret-livree', orderId: O })).toEqual({ status: 200, json: { ok: true, status: 'inconnu' } });
    const board = (await ops(hold, '/ops/board')).json['board'] as { queued: Json[]; assignments: Json[] };
    expect(JSON.stringify([board.queued, board.assignments])).not.toContain(O);
  }, LONG);

  it('handed back to its supplier: refused while on the road, and once the two keys closed the return, « Retirer » refuses nothing', async () => {
    const hold = both();
    const O = 'ord-reprendre-rendue';
    const RIDER = 'rider-reprendre-rendue';
    const taskId = await commande(hold, O, 1, DOOR);
    const code = await rider(hold, RIDER);
    const as = await confier(hold, taskId, RIDER, 'a-rendue');
    await attendre(() => armeRepondu(hold, `arm-pickup-${as}`, O)?.status, (s) => s === 200, 'the pickup code was never armed');
    const { pickup, scelle } = await accepteEtConfirme(hold, code, as, O, 'rendue');
    expect((await verifier(hold, code, O, pickup, 'rendue')).kind).toBe('recorded');
    expect((await sceller(hold, code, O, scelle, 'rendue')).kind).toBe('recorded');
    // Paid at the door's mode and on the road: it stays.
    expect(await ops(hold, '/ops/order/retirer', { command_id: 'ret-rendue-route', orderId: O })).toEqual({
      status: 409,
      json: { ok: false, reason: 'commande_payee_en_cours', orderIds: [O] },
    });

    // At the buyer's door: her code armed, the evidence, then she cannot pay and the window runs out.
    const arme = await hold.custody!.dispatchFetch('http://custody/produce-shop/secrets/arm', {
      method: 'POST',
      headers: { Authorization: `Bearer ${SHOP_ARM_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId: O, command_id: 'arm-remise-rendue', kind: 'buyer_drop_code', secret: 'DROP-rendue' }),
    });
    expect(arme.status, await arme.text()).toBe(200);
    const chaine = (await vue(hold, code))!['chaine'] as { taskId: string; packageId: string };
    // On the road, then at her door: every door act comes after the arrival.
    expect((await appPorts(hold).custody.depart(code, O, id(`depart-${O}`))).kind).toBe('recorded');
    expect((await appPorts(hold).custody.arrive(code, O, id(`arrive-${O}`))).kind).toBe('recorded');
    expect(await appPorts(hold).custody.submitDeliveryEvidence(
      { commandId: id('e-rendue'), orderId: O, custodySealId: scelle, taskId: chaine.taskId, packageId: chaine.packageId, artifacts: [], capturedAt: T },
      code,
    )).toMatchObject({ kind: 'recorded' });
    // A money reason comes after her accord at the door.
    expect((await porteCoursier(hold, '/rider/door/inspection', code, {
      orderId: O, command_id: 'acc-rendue', inspectionCategory: 'uncategorised_conservative', packageOpened: false, manufacturerSealOpened: false,
      custodySealIntact: true, buyerAccepts: true, startedAt: T, completedAt: T, evidenceBundleId: `sans-photo-porte-${O}`,
    })).status, 'her accord at the door').toBe(200);
    const refus = await porteCoursier(hold, '/rider/door/refusal', code, { orderId: O, command_id: 'ref-rendue', reasonCode: 'insufficient_balance' });
    expect(refus.json, JSON.stringify(refus.json)).toMatchObject({ ok: true, kind: 'window_opened' });
    const expire = await objetCustody(hold.custody!, 'POST', '/door/expire', { orderId: O, command_id: 'exp-rendue', at: new Date(Date.now() + 16 * 60_000).toISOString() });
    expect(expire.json['outcome'], JSON.stringify(expire.json)).toMatchObject({ family: 'return' });

    // The road home: the return opened on the new seal, the supplier confirms the rider's code, the two keys hand it over.
    const scelleRetour = (await vue(hold, code))!['codeScelleRetour'] as string;
    const ouvert = await porteCoursier(hold, '/rider/return/open', code, { orderId: O, command_id: 'ret-open-rendue', returnSealId: scelleRetour, at: T_PLUS_16 });
    expect(ouvert.json, JSON.stringify(ouvert.json)).toMatchObject({ ok: true, kind: 'return_opened' });
    const codeRetour = (await attendre(() => vue(hold, code), (a) => typeof a?.['codeRetour'] === 'string', 'the return never reached the rider'))!['codeRetour'] as string;
    expect(await intake(hold, '/intake/retour/verify', { command_id: 'sv-rendue', orderId: O, code: codeRetour })).toEqual({ ok: true, verdict: 'confirme', orderIds: [O] });
    // The supplier's key is released only once both keys are armed on custody.
    const codeFournisseur = (await attendre(() => vue(hold, code), (a) => typeof a?.['codeRetourFournisseur'] === 'string', 'the supplier key never reached the rider'))!['codeRetourFournisseur'] as string;
    const remis = await attendre(
      () => porteCoursier(hold, '/rider/return/handover', code, { orderId: O, command_id: `ho-rendue-${Date.now()}`, sellerKey: codeFournisseur, riderKey: codeRetour, at: T_PLUS_16 }),
      (r) => r.status === 200,
      'the two keys never opened the handover',
    );
    expect(remis.json).toMatchObject({ ok: true, kind: 'returned_to_supplier' });
    expect((await registre(hold, O)).custodian).toBe(`seller:${SUPPLIER}`);
    await attendre(() => vue(hold, code), (a) => a === null, 'the returned course never closed');

    expect(await ops(hold, '/ops/order/retirer', { command_id: 'ret-rendue', orderId: O })).toEqual({ status: 200, json: { ok: true, status: 'inconnu' } });
    const board = (await ops(hold, '/ops/board')).json['board'] as { queued: Json[]; assignments: Json[] };
    expect(JSON.stringify([board.queued, board.assignments])).not.toContain(O);
  }, 120_000);
});
