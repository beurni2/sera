import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { objetCustody } from './objet-custody';
import { createManualConnectivity } from '../../../apps/rider-app/src/offline/connectivity';
import { httpShiftActs } from '../../../apps/rider-app/src/net/shift-acts';
import { httpRiderSession } from '../../../apps/rider-app/src/net/httpRiderSession';
import { httpCourses } from '../../../apps/dispatch-console/src/courses-port';

/**
 * ═══ EVERY ARTICLE OF A PACKAGE ENDS SOMEWHERE — REAL AGAINST REAL ═══
 *
 * Sera-Build-Spec §6.5 (« dispatcher applies retry/reschedule/return/incident
 * … no generic failed terminal; package never unowned … The course closes, and
 * the rider is freed, once every article it carries is delivered, back home or
 * declared lost »), SE3 (COLIS-FOURNISSEUR-1: « each order keeps its own
 * custody file, its own inspection at the door and its own drop ») and §6.1
 * (« rider refuses custody, buyer refunded … order fails pre-round-trip »).
 *
 * Two rules, each asked of custody's LEDGER and of logistics' book (the board,
 * `/rider/moi`, the fleet count, the settled answers), never of one answer:
 *
 *  - A package is rescheduled on its first order's word. A later article's
 *    word that arrives while the first article is still on the road, with no
 *    word of its own, is refused by name (`tete_en_route`) so custody sends it
 *    again; once the first article is in the return bag or settled, the same
 *    word puts the package on the founder's desk.
 *  - An article the rider refused at the stall, or checked and never sealed,
 *    was never carried. Once Shop+ says it is cancelled AND custody says
 *    custody never began (an accepted check is first cancelled by custody's
 *    own act), the course records it `non_enlevee`: it is never counted on
 *    the fleet book, never « going home », and the course closes once every
 *    article it carries has ended.
 *
 * Two Miniflares run the shipped bundles, each behind the other's binding:
 *
 *   console  ──/ops/*──▶ logistics ──/produce/*──▶ custody
 *   custody  ──/produce/reprogrammation · retour-ouvert · course-livree · course-retournee──▶ logistics
 *
 * THE BINDING between the two Workers forwards every call to the REAL custody
 * and records it (path, order, status). Custody's own wires to logistics go
 * straight through, except one path the test may hold back (503, as an
 * unreachable logistics answers): custody keeps the row and sends it again on
 * its own backoff. What logistics answered each wire that reached it is
 * recorded with its status, never altered. Nothing answers in either Worker's
 * place. Shop+ is a recorder certified to its real `/fulfillment/progress`
 * and `/fulfillment/transit` answers (see renvoi-finit.e2e.test.ts); Shop+'s
 * cancellation reaches logistics' funding intake exactly as its outbox sends
 * it (shop-plus order-do.ts `annulationPourSera`).
 */

const OPS = 'test-ops-colis-fin';
const INTAKE = 'test-intake-colis-fin';
const VERIFY = 'test-verify-colis-fin';
const CUSTODY_OPS = 'test-custody-ops-colis-fin';
const PRODUCE_KEY = 'test-produce-key-colis-fin';
const SHOP_ARM_KEY = 'test-shop-arm-key-colis-fin';
const LIVREE_KEY = 'test-course-livree-key-colis-fin';
const SERA_PROGRESS = 'test-sera-progress-colis-fin';
const SUPPLIER = 'supplier-colis-fin-1';
const DOOR = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR';
const LONG = 300_000;

const CUSTODY_SCRIPT = join(import.meta.dirname, '..', '..', 'custody-service', 'dist-worker', 'worker.mjs');

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose()));
  live = [];
});

type Json = Record<string, unknown>;

interface Hold {
  custody?: Miniflare;
  logistics?: Miniflare;
  shop: Json[];
  /** Every call logistics made to custody: path, order, custody's status. */
  relais: { method: string; path: string; orderId: string; status: number }[];
  /** Custody's wire on this path does not reach logistics while set. */
  retenu?: string;
  /** While set, custody does not answer logistics at all (a Worker that is down). */
  custodeMuette?: boolean;
  /** Every custody wire that reached logistics, with logistics' status and answer. */
  cables: { path: string; orderId: string; status: number; json: Json }[];
}

async function shopRecorder(hold: Hold, request: Request): Promise<Response> {
  if (request.headers.get('Authorization') !== `Bearer ${SERA_PROGRESS}`) return Response.json({ error: 'unauthorized' }, { status: 401 });
  const path = new URL(request.url).pathname;
  if (path === '/fulfillment/transit') {
    const body = (await request.json().catch(() => null)) as unknown;
    if (body === null || typeof body !== 'object' || Array.isArray(body)) return Response.json({ ok: false, reason: 'malformed' }, { status: 400 });
    const b = body as Json;
    const extra = Object.keys(b).find((k) => k !== 'orderId' && k !== 'stage' && k !== 'asOf');
    if (extra !== undefined) return Response.json({ ok: false, reason: 'unknown_field', field: extra }, { status: 400 });
    if (typeof b['orderId'] !== 'string' || b['orderId'] === '' || (b['stage'] !== 'en_route' && b['stage'] !== 'arrivee')
      || typeof b['asOf'] !== 'string' || Number.isNaN(Date.parse(b['asOf']))) {
      return Response.json({ ok: false, reason: 'malformed' }, { status: 400 });
    }
    return Response.json({ ok: true, status: 'recorded' });
  }
  if (path !== '/fulfillment/progress') return Response.json({ ok: false, reason: 'not_found' }, { status: 404 });
  hold.shop.push((await request.json()) as Json);
  return Response.json({ ok: true, status: 'recorded' });
}

function both(): { logistics: Miniflare; custody: Miniflare; hold: Hold } {
  const hold: Hold = { shop: [], relais: [], cables: [] };
  hold.custody = new Miniflare({
    modules: [{ type: 'ESModule', path: 'custody-worker.mjs', contents: readFileSync(CUSTODY_SCRIPT, 'utf8') }],
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'colis-fin-custody-')),
    serviceBindings: {
      LOGISTICS: (async (request: Request) => {
        const path = new URL(request.url).pathname;
        if (hold.retenu !== undefined && path === hold.retenu) return Response.json({ ok: false, reason: 'unavailable' }, { status: 503 });
        const body = (await request.clone().json().catch(() => null)) as Json | null;
        const res = await hold.logistics!.dispatchFetch(request.url, request as never);
        hold.cables.push({ path, orderId: String(body?.['orderId'] ?? ''), status: res.status, json: (await res.clone().json().catch(() => null)) as Json });
        return res;
      }) as never,
      SHOP_PROGRESS: ((request: Request) => shopRecorder(hold, request)) as never,
    },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: CUSTODY_OPS,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SHOP_ARM_SECRET: SHOP_ARM_KEY,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
      SHOP_PROGRESS_SECRET: SERA_PROGRESS,
    },
  } as never);
  live.push(hold.custody);
  hold.logistics = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'colis-fin-logistics-')),
    serviceBindings: {
      CUSTODY: (async (request: Request) => {
        if (hold.custodeMuette === true) throw new Error('custody is down');
        const url = new URL(request.url);
        const body = request.method === 'POST' ? ((await request.clone().json().catch(() => null)) as Json | null) : null;
        const orderId = String(body?.['orderId'] ?? url.searchParams.get('orderId') ?? '');
        const res = await hold.custody!.dispatchFetch(request.url, request as never);
        hold.relais.push({ method: request.method, path: url.pathname, orderId, status: res.status });
        return res;
      }) as never,
    },
    bindings: {
      SERA_OPS_SECRET: OPS,
      SERA_INTAKE_SECRET: INTAKE,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
    },
  });
  live.push(hold.logistics);
  return { logistics: hold.logistics, custody: hold.custody, hold };
}

async function ops(mf: Miniflare, path: string, body?: unknown): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${OPS}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

async function intake(mf: Miniflare, path: string, body: unknown): Promise<Json> {
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${INTAKE}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as Json;
  expect(res.status, `${path}: ${JSON.stringify(json)}`).toBe(200);
  return json;
}

/** Shop+'s fact on the intake door, answered as it is (not asserted). */
async function intakeBrut(mf: Miniflare, path: string, body: unknown): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${INTAKE}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

async function riderCustody(mf: Miniflare, path: string, code: string, body: unknown): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://custody${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${code}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

async function custodyOps(mf: Miniflare, path: string): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://custody/ops${path}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
  return { status: res.status, json: (await res.json()) as Json };
}

async function produceDoor(mf: Miniflare, path: string, body: unknown): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
    method: 'POST', headers: { Authorization: `Bearer ${LIVREE_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

const registre = async (custody: Miniflare, orderId: string): Promise<{ custodian: unknown; entries: number }> => {
  const l = (await custodyOps(custody, `/ledger?orderId=${orderId}`)).json;
  return { custodian: l['currentCustodian'] ?? null, entries: (l['entries'] as unknown[] | undefined)?.length ?? 0 };
};
const ladder = async (custody: Miniflare, orderId: string): Promise<unknown> =>
  (await objetCustody(custody, 'POST', '/wires/reviver', { orderId })).json['ladder'];

function appPorts(mf: Miniflare) {
  const fetchFn = ((url: string, init?: RequestInit) => mf.dispatchFetch(url, init as never)) as never;
  const net = createManualConnectivity('online');
  return { acts: httpShiftActs('http://logistics', net, fetchFn), session: httpRiderSession('http://logistics', net, fetchFn) };
}

/** The dispatch console's OWN port. */
function desk(mf: Miniflare) {
  const fetchFn = ((url: string, init?: RequestInit) => mf.dispatchFetch(url, init as never)) as never;
  return httpCourses('http://logistics', OPS, fetchFn);
}

async function moi(mf: Miniflare, code: string): Promise<Json | null> {
  const res = await mf.dispatchFetch('http://logistics/rider/moi', { headers: { Authorization: `Bearer ${code}` } });
  expect(res.status).toBe(200);
  return ((await res.json()) as { rider: Json }).rider['assignment'] as Json | null;
}

/** What the rider's phone reads: the course's return fields and articles, and the manifest's stops. */
async function ceQueVoitLeCoursier(mf: Miniflare, code: string): Promise<Json> {
  const res = await mf.dispatchFetch('http://logistics/rider/moi', { headers: { Authorization: `Bearer ${code}` } });
  const r = ((await res.json()) as { rider: Json }).rider;
  const a = r['assignment'] as Json;
  const m = r['manifest'] as Json;
  return {
    codeRetour: typeof a['codeRetour'], retourConfirmeAt: a['retourConfirmeAt'], codeRetourFournisseur: a['codeRetourFournisseur'],
    retourDecideAt: a['retourDecideAt'] === null ? null : typeof a['retourDecideAt'], passage: a['passage'], window: a['window'], ackDeadline: typeof a['ackDeadline'], etats: etats(a),
    stops: (m['stops'] as Json[]).map((x) => x['kind']), inventaire: (m['custodyInventory'] as unknown[]).length,
  };
}

async function attendre<T>(lire: () => Promise<T>, fini: (v: T) => boolean, pourquoi: string, maxMs = 30_000): Promise<T> {
  let v: T = await lire();
  for (let i = 0; i < maxMs / 250 && !fini(v); i += 1) {
    await new Promise((r) => setTimeout(r, 250));
    v = await lire();
  }
  if (!fini(v)) throw new Error(`${pourquoi} — last: ${JSON.stringify(v)}`);
  return v;
}

const T = '2026-12-01T09:00:00.000Z';
const LOC = { zone: 'Zogona, Ouagadougou', landmark: "À l'échangeur", directions: '', maskedRelay: '' };
const WIN = { start: T, end: '2026-12-01T16:00:00.000Z' };
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };
const plus16 = (): string => new Date(Date.now() + 16 * 60_000).toISOString();
const futur = () => ({ start: new Date(Date.now() + 3_600_000).toISOString(), end: new Date(Date.now() + 7_200_000).toISOString() });
const etats = (a: Json | null): unknown[] => ((a?.['colis'] as { articles: Json[] } | null | undefined)?.articles ?? []).map((x) => x['etat']);
/** The rider app's own reading of « part of the package is going home », on the session's article states. */
const repartEnPartie = (a: Json | null): boolean => etats(a).some((e) => e === 'en_retour' || e === 'retournee');
const colisDuTableau = async (logistics: Miniflare, assignmentId: string): Promise<Json | undefined> =>
  (((await ops(logistics, '/ops/board')).json['board'] as Json)['colisEnCourse'] as Record<string, Json>)[assignmentId];
const cablesVers = (hold: Hold, path: string, orderId: string) => hold.cables.filter((c) => c.path === path && c.orderId === orderId);

/** One package, accepted, the stall's code confirmed. */
async function confie(logistics: Miniflare, orderIds: string[], riderId: string, prefix: string, mode = 'FULL_PREPAY') {
  const colis = { package: { packageId: `col-${prefix}`, orderIds } };
  for (const o of orderIds) {
    await intake(logistics, '/intake/funding', { orderId: o, status: 'funded', paymentMode: mode, asOf: T, ...colis });
    await intake(logistics, '/intake/readiness', { orderId: o, ready: true, asOf: T, supplierRef: SUPPLIER });
  }
  const composed = await ops(logistics, '/ops/task', {
    command_id: `${prefix}-t`, orderId: orderIds[0], location: LOC, window: WIN,
    articles: orderIds.map((o, i) => ({ orderId: o, libelle: `Article ${i + 1}` })),
  });
  expect(composed.status, JSON.stringify(composed.json)).toBe(200);
  await ops(logistics, '/ops/riders', { riderId, displayName: `Boss ${prefix}`, phoneAlias: prefix });
  await ops(logistics, '/ops/riders/certify', { riderId, certified: true });
  const code = (await ops(logistics, '/ops/rider-code/mint', { riderId })).json['code'] as string;
  const { acts, session } = appPorts(logistics);
  await acts.ackPrivacy(code);
  expect((await acts.startShift(code)).ok).toBe(true);
  const granted = await ops(logistics, '/ops/assign', { command_id: `${prefix}-a`, taskId: composed.json['taskId'], riderId });
  expect(granted.json['ok'], JSON.stringify(granted.json)).toBe(true);
  const assignmentId = (granted.json['assignment'] as Json)['assignmentId'] as string;
  expect((await acts.accepterCourse(code, assignmentId)).ok).toBe(true);
  const lu = await session.signIn(code);
  if (!lu.ok) throw new Error('sign-in refused');
  expect(await intake(logistics, '/intake/ramassage/verify', { command_id: `${prefix}-ram`, orderId: orderIds[0], code: lu.session.assignment?.codeRamassage }))
    .toEqual({ ok: true, verdict: 'confirme' });
  return { code, assignmentId, taskId: composed.json['taskId'] as string, colis: colis.package };
}

/**
 * At the stall: the rider refuses `refuses` (a failed check — custody never
 * begins on them) and takes the others under seal; each taken article is then
 * armed with the buyer's code by Shop+, on the road, at her door with its
 * evidence. Shop+ is told of each refusal by custody, and answers Séra with
 * the order `cancelled` (ANNULE-ENLEVEMENT-1) — sent here by the caller, when
 * the story needs it.
 */
async function alEtal(custody: Miniflare, logistics: Miniflare, orderIds: string[], refuses: string[], code: string, prefix: string) {
  for (const o of orderIds) await attendre(async () => (await custodyOps(custody, `/ledger?orderId=${o}`)).status, (s) => s === 200, `chain ${o}`);
  const signed = await appPorts(logistics).session.signIn(code);
  if (!signed.ok) throw new Error('sign-in refused');
  const a = signed.session.assignment!;
  for (const o of orderIds) {
    const refuse = refuses.includes(o);
    const v = await riderCustody(custody, '/rider/verification', code, {
      orderId: o, command_id: `${prefix}-v-${o}`, presentedPickupCode: a.codeVerification,
      checkResults: refuse ? { ...ALL_PASS, produit_conforme: false } : ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${o}`,
    });
    expect(v.json, `verification ${o}`).toMatchObject({ ok: true, kind: refuse ? 'refused' : 'accepted' });
    if (refuse) continue;
    const b = await riderCustody(custody, '/rider/custody/begin', code, { orderId: o, command_id: `${prefix}-b-${o}`, custodySealId: a.codeScelle, sealPhotoRefs: [] });
    expect(b.status, JSON.stringify(b.json)).toBe(200);
    const chain = b.json['chain'] as Json;
    const armed = await custody.dispatchFetch('http://custody/produce-shop/secrets/arm', {
      method: 'POST', headers: { Authorization: `Bearer ${SHOP_ARM_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId: o, command_id: `${prefix}-arm-${o}`, kind: 'buyer_drop_code', secret: `DROP-${prefix}` }),
    });
    expect(armed.status).toBe(200);
    await armed.text();
    for (const etape of ['depart', 'arrive'] as const) {
      expect((await riderCustody(custody, `/rider/transit/${etape}`, code, { orderId: o, command_id: `${prefix}-${etape}-${o}` })).status).toBe(200);
    }
    const e = await riderCustody(custody, '/rider/delivery/evidence', code, {
      orderId: o, command_id: `${prefix}-e-${o}`,
      bundle: { taskId: chain['task_id'], packageId: chain['package_id'], custodySealId: a.codeScelle, artifacts: [], capturedAt: T },
    });
    expect(e.status, JSON.stringify(e.json)).toBe(200);
  }
  for (const o of orderIds) {
    // Refused at the stall, custody never began: its ledger names no courier, ever.
    expect((await registre(custody, o)).custodian, o).toEqual(refuses.includes(o) ? null : expect.stringMatching(/^courier:/));
  }
  return { scelleRetour: a.codeScelleRetour as string, drop: `DROP-${prefix}` };
}

/** Shop+'s cancellation of an order refused at the stall, as its outbox sends it. */
const annule = (logistics: Miniflare, orderId: string, colis: Json, mode = 'FULL_PREPAY') =>
  intake(logistics, '/intake/funding', { orderId, status: 'cancelled', paymentMode: mode, asOf: new Date().toISOString(), package: colis });

const inspection = (orderId: string, command_id: string, accepte: boolean) => ({
  orderId, command_id, inspectionCategory: 'uncategorised_conservative', packageOpened: false, manufacturerSealOpened: false,
  custodySealIntact: true, buyerAccepts: accepte, ...(accepte ? {} : { refusalColumn: 'valid' }), startedAt: T, completedAt: T,
  evidenceBundleId: `sans-photo-porte-${orderId}`,
});

/** Shop+'s door to custody (its own key), as its flusher sends. */
const shopProduce = (custody: Miniflare, path: string, body: Json) =>
  custody.dispatchFetch(`http://custody/produce-shop${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${SHOP_ARM_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).then(async (r) => ({ status: r.status, json: (await r.json()) as Json }));

/** The provider's confirmation of a door collection, as Shop+ forwards it verbatim (colis.e2e's form). */
const paiementPorte = (commandId: string, reference: string) => ({
  name: 'payment.door_leg_confirmed.v1',
  envelope: { command_id: commandId, correlation_id: `corr-${reference}`, aggregateVersion: 1, actor: 'payment-provider:sandbox', serverTime: T, version: '1' },
  payload: { provider: 'sandbox-provider', payment_attempt_id: `payatt-${reference}`, collectRef: `collect-${reference}`, amount: 10_000, fee: 0, status: 'held', order_id: reference, redelivery: 0 },
});

/** She keeps this article and gives her code: custody hands it over, logistics hears it. */
async function remise(hold: Hold, custody: Miniflare, code: string, orderId: string, drop: string, prefix: string) {
  expect((await riderCustody(custody, '/rider/door/inspection', code, inspection(orderId, `${prefix}-i-${orderId}`, true))).json).toMatchObject({ ok: true, kind: 'accepted' });
  const d = await riderCustody(custody, '/rider/delivery/drop', code, { orderId, command_id: `${prefix}-d-${orderId}`, dropCode: drop });
  expect(d.json, `drop ${orderId}`).toMatchObject({ ok: true, status: 'custody_with_customer' });
  await attendre(async () => cablesVers(hold, '/produce/course-livree', orderId).some((c) => c.status === 200), (ok) => ok, `course-livree(${orderId}) never reached logistics`);
}

/** The supplier confirms the rider's code; both keys hand every listed article back. */
async function chezLeVendeur(custody: Miniflare, logistics: Miniflare, code: string, orderIds: string[], prefix: string) {
  const ouvert = await attendre(() => moi(logistics, code), (a) => typeof a?.['codeRetour'] === 'string', 'no rider key');
  const verdict = await intake(logistics, '/intake/retour/verify', { command_id: `${prefix}-sv`, orderId: orderIds[0], code: ouvert!['codeRetour'] });
  expect(verdict).toMatchObject({ ok: true, verdict: 'confirme' });
  expect([...(verdict['orderIds'] as string[])].sort()).toEqual([...orderIds].sort());
  const cles = await attendre(() => moi(logistics, code), (a) => typeof a?.['codeRetourFournisseur'] === 'string', 'the seller key never released');
  for (const o of orderIds) {
    const home = await attendre(
      () => riderCustody(custody, '/rider/return/handover', code, { orderId: o, command_id: `${prefix}-ho-${o}-${Date.now()}`, sellerKey: cles!['codeRetourFournisseur'], riderKey: cles!['codeRetour'] }),
      (r) => r.json['kind'] === 'returned_to_supplier',
      `the two keys never handed ${o} back`,
    );
    expect(home.status).toBe(200);
    expect((await registre(custody, o)).custodian).toBe(`seller:${SUPPLIER}`);
  }
}

describe('a later article\'s reschedule waits for the first article\'s word, then reaches the founder', () => {
  it('pay at the door: she refuses A into the return bag but its message to logistics is late; B\'s payment fails and its window passes: B\'s word is refused by name while A is still on the road, custody sends it again once A\'s bag landed, the package reaches the desk to go home, and both articles reach the seller', async () => {
    const { logistics, custody, hold } = both();
    const A = 'ord-cfin-ta';
    const B = 'ord-cfin-tb';
    const RIDER = 'rider-cfin-t';
    const { code, assignmentId } = await confie(logistics, [A, B], RIDER, 'ct', DOOR);
    const { scelleRetour } = await alEtal(custody, logistics, [A, B], [], code, 'ct');

    // A refused at her door, re-sealed for home — custody's message to logistics does not get through yet.
    hold.retenu = '/produce/retour-ouvert';
    expect((await riderCustody(custody, '/rider/door/inspection', code, inspection(A, 'ct-i-a', false))).json).toMatchObject({ ok: true, kind: 'valid_rejection' });
    expect((await riderCustody(custody, '/rider/return/open', code, { orderId: A, command_id: 'ct-ro-a', returnSealId: scelleRetour })).json).toMatchObject({ ok: true, kind: 'return_opened' });
    expect(etats(await moi(logistics, code)), 'logistics has not heard A go into the bag').toEqual(['en_cours', 'en_cours']);

    // B alone: she keeps it, her payment fails at the provider, the window passes.
    expect((await riderCustody(custody, '/rider/door/inspection', code, inspection(B, 'ct-i-b', true))).json).toMatchObject({ ok: true, kind: 'accepted' });
    expect((await riderCustody(custody, '/rider/door/refusal', code, { orderId: B, command_id: 'ct-ref-b', reasonCode: 'provider_failure' })).json).toMatchObject({ ok: true, kind: 'window_opened' });
    expect((await objetCustody(custody, 'POST', '/door/expire', { orderId: B, command_id: 'ct-exp-b', at: plus16() })).json['outcome']).toMatchObject({ family: 'reschedule' });

    const premier = await attendre(async () => cablesVers(hold, '/produce/reprogrammation', B), (l) => l.length > 0, 'B\'s word never reached logistics');
    expect(premier[0], 'B\'s word, while A is still on the road in logistics\' book').toMatchObject({ status: 409, json: { ok: false, reason: 'tete_en_route' } });
    expect((await ops(logistics, '/ops/board')).json['board']).toMatchObject({ aReprogrammer: [] });

    // A's message gets through on custody's next try; B's word is sent again and lands.
    hold.retenu = undefined;
    await attendre(() => moi(logistics, code), (a) => JSON.stringify(etats(a)) === JSON.stringify(['en_retour', 'en_cours']), 'A\'s bag never reached logistics', 150_000);
    const rows = await attendre(() => desk(logistics).reprogrammations(), (r) => r.kind === 'ok' && r.value.length > 0, 'the package never reached the desk', 150_000);
    expect(rows, 'on the desk under its first order, to go home only').toMatchObject({ kind: 'ok', value: [{ orderId: A, retourSeul: true }] });
    expect(repartEnPartie(await moi(logistics, code)), 'his phone reads the same fact as the desk').toBe(true);
    expect(cablesVers(hold, '/produce/reprogrammation', B).at(-1)).toMatchObject({ status: 200, json: { ok: true, status: 'enregistre' } });
    expect(((await ops(logistics, '/ops/board')).json['board'] as { aReprogrammer: Json[] }).aReprogrammer.map((r) => r['assignmentId'])).toEqual([assignmentId]);
    // While the founder decides, the rider's phone reads the pagne going home with his key, the sandals still his, and no decision.
    const attente = {
      codeRetour: 'string', retourConfirmeAt: null, codeRetourFournisseur: null, retourDecideAt: null, passage: 1, window: WIN, ackDeadline: 'string',
      etats: ['en_retour', 'en_cours'], stops: ['livraison', 'retour'], inventaire: 2,
    };
    expect(await ceQueVoitLeCoursier(logistics, code)).toEqual(attente);

    const answer = await ops(logistics, '/ops/retour/decider', { command_id: 'cmd-ct-1', orderId: A });
    expect(answer, JSON.stringify(answer)).toMatchObject({ status: 200, json: { ok: true, status: 'retour_decide', renvoyes: [B], termines: [{ orderId: A, fin: 'en_retour' }] } });
    // The decision reaches his phone: its instant, the sandals still `en_cours`, and the return the one stop left.
    expect(await ceQueVoitLeCoursier(logistics, code)).toEqual({ ...attente, retourDecideAt: 'string', stops: ['retour'] });
    expect(await ladder(custody, B)).toBe('return');
    expect((await riderCustody(custody, '/rider/return/open', code, { orderId: B, command_id: 'ct-ro-b', returnSealId: scelleRetour })).json).toMatchObject({ ok: true, kind: 'return_opened' });
    await attendre(() => moi(logistics, code), (a) => JSON.stringify(etats(a)) === JSON.stringify(['en_retour', 'en_retour']), 'B never joined the bag');
    await chezLeVendeur(custody, logistics, code, [A, B], 'ct');
    await attendre(() => moi(logistics, code), (a) => a === null, 'the package course never closed');
    expect((await appPorts(logistics).acts.endShift(code)).ok).toBe(true);
  }, LONG);

  it('pay at the door: while the package waits to go home the buyer comes back and pays the sandals: custody takes her code, the desk stops asking, the pagne still goes home on the two keys, and the course closes', async () => {
    const { logistics, custody, hold } = both();
    const A = 'ord-cfin-ba';
    const B = 'ord-cfin-bb';
    const { code } = await confie(logistics, [A, B], 'rider-cfin-b', 'cb', DOOR);
    const { scelleRetour, drop } = await alEtal(custody, logistics, [A, B], [], code, 'cb');
    expect((await riderCustody(custody, '/rider/door/inspection', code, inspection(A, 'cb-i-a', false))).json).toMatchObject({ ok: true, kind: 'valid_rejection' });
    expect((await riderCustody(custody, '/rider/return/open', code, { orderId: A, command_id: 'cb-ro-a', returnSealId: scelleRetour })).json).toMatchObject({ ok: true, kind: 'return_opened' });
    await attendre(() => moi(logistics, code), (a) => JSON.stringify(etats(a)) === JSON.stringify(['en_retour', 'en_cours']), 'A\'s bag never reached logistics');
    expect((await riderCustody(custody, '/rider/door/inspection', code, inspection(B, 'cb-i-b', true))).json).toMatchObject({ ok: true, kind: 'accepted' });
    expect((await riderCustody(custody, '/rider/door/refusal', code, { orderId: B, command_id: 'cb-ref-b', reasonCode: 'provider_failure' })).json).toMatchObject({ ok: true, kind: 'window_opened' });
    expect((await objetCustody(custody, 'POST', '/door/expire', { orderId: B, command_id: 'cb-exp-b', at: plus16() })).json['outcome']).toMatchObject({ family: 'reschedule' });
    const rows = await attendre(() => desk(logistics).reprogrammations(), (r) => r.kind === 'ok' && r.value.length > 0, 'the package never reached the desk');
    expect(rows).toMatchObject({ kind: 'ok', value: [{ orderId: A, retourSeul: true }] });
    expect(repartEnPartie(await moi(logistics, code)), 'his phone reads the same fact as the desk').toBe(true);

    // She is back: the window spent, the sandals get this visit's own inspection; she keeps
    // them, the provider confirms her payment, and her code hands them over.
    expect((await riderCustody(custody, '/rider/door/inspection', code, inspection(B, 'cb-i-b2', true))).json).toMatchObject({ ok: true, kind: 'accepted' });
    expect(await shopProduce(custody, '/door-reference', { orderId: B, command_id: `door-ref-${B}`, reference: 'collecte-cb' })).toMatchObject({ status: 200, json: { ok: true } });
    expect(await shopProduce(custody, '/door-signal', { orderId: B, command_id: `door-signal-${B}`, event: paiementPorte('whk-cb', 'collecte-cb') })).toMatchObject({ status: 200, json: { ok: true } });
    expect((await riderCustody(custody, '/rider/delivery/drop', code, { orderId: B, command_id: 'cb-d-b', dropCode: drop })).json).toMatchObject({ ok: true, status: 'custody_with_customer' });
    await attendre(async () => cablesVers(hold, '/produce/course-livree', B).some((c) => c.status === 200), (ok) => ok, 'course-livree(B) never reached logistics');
    expect(etats(await moi(logistics, code))).toEqual(['en_retour', 'livree']);
    // His phone: the pagne going home with his key, the sandals handed over, the return the one stop left.
    expect(await ceQueVoitLeCoursier(logistics, code)).toEqual({
      codeRetour: 'string', retourConfirmeAt: null, codeRetourFournisseur: null, retourDecideAt: null, passage: 1, window: WIN, ackDeadline: 'string',
      etats: ['en_retour', 'livree'], stops: ['retour'], inventaire: 1,
    });
    // Nothing is left for the founder to decide: the desk no longer asks.
    expect(await desk(logistics).reprogrammations()).toEqual({ kind: 'ok', value: [] });
    expect(((await ops(logistics, '/ops/board')).json['board'] as { aReprogrammer: Json[] }).aReprogrammer).toEqual([]);

    // The pagne's road home is unchanged: the two keys hand it back and the course closes.
    await chezLeVendeur(custody, logistics, code, [A], 'cb');
    await attendre(() => moi(logistics, code), (a) => a === null, 'the package course never closed');
    expect((await registre(custody, B)).custodian).toBe('customer');
    expect((await appPorts(logistics).acts.endShift(code)).ok).toBe(true);
  }, LONG);

  it('whole-bag absence, B\'s window passes first: B\'s word is refused by name, A\'s word lands, the founder fixes the next passage, and B\'s word sent again is settled by name with nothing recorded for B; both are handed over and the course closes', async () => {
    const { logistics, custody, hold } = both();
    const A = 'ord-cfin-pa';
    const B = 'ord-cfin-pb';
    const { code, assignmentId, taskId } = await confie(logistics, [A, B], 'rider-cfin-p', 'cp');
    const { drop } = await alEtal(custody, logistics, [A, B], [], code, 'cp');
    for (const o of [A, B]) {
      expect((await riderCustody(custody, '/rider/door/refusal', code, { orderId: o, command_id: `cp-ref-${o}`, reasonCode: 'honest_absence' })).json).toMatchObject({ ok: true, kind: 'window_opened' });
    }
    expect((await objetCustody(custody, 'POST', '/door/expire', { orderId: B, command_id: `cp-exp-${B}`, at: plus16() })).json['outcome']).toMatchObject({ family: 'reschedule', taskId });
    const premier = await attendre(async () => cablesVers(hold, '/produce/reprogrammation', B), (l) => l.length > 0, 'B\'s word never reached logistics');
    expect(premier[0], 'A has not spoken yet').toMatchObject({ status: 409, json: { ok: false, reason: 'tete_en_route' } });

    expect((await objetCustody(custody, 'POST', '/door/expire', { orderId: A, command_id: `cp-exp-${A}`, at: plus16() })).json['outcome']).toMatchObject({ family: 'reschedule', taskId });
    await attendre(async () => cablesVers(hold, '/produce/reprogrammation', A), (l) => l.some((c) => c.status === 200), 'A\'s word never reached logistics');
    expect(cablesVers(hold, '/produce/reprogrammation', A).at(-1)).toMatchObject({ status: 200, json: { ok: true, status: 'enregistre' } });
    const rows = await desk(logistics).reprogrammations();
    expect(rows).toMatchObject({ kind: 'ok', value: [{ orderId: A }] });
    if (rows.kind !== 'ok') return;
    expect(rows.value).toHaveLength(1);
    const fixed = await desk(logistics).reprogrammer(A, futur(), 'cmd-cp-fix');
    expect(fixed.kind, JSON.stringify(fixed)).toBe('ok');
    expect((await moi(logistics, code))?.['passage'], 'the course moved on to its next passage').toBe(2);
    expect(cablesVers(hold, '/produce/reprogrammation', B), 'B\'s word has not been sent again yet: the story is staged as told').toHaveLength(1);

    // Custody sends B's word again on its own backoff, about the passage the course has moved past.
    const encore = await attendre(async () => cablesVers(hold, '/produce/reprogrammation', B), (l) => l.length > 1, 'B\'s word was never sent again', 150_000);
    expect(encore.at(-1), 'settled by name: the sender stops').toMatchObject({ status: 200, json: { ok: true, status: 'colis_suit_la_tete' } });
    expect(await desk(logistics).reprogrammations(), 'nothing recorded for B').toEqual({ kind: 'ok', value: [] });
    expect(((await ops(logistics, '/ops/board')).json['board'] as { aReprogrammer: Json[] }).aReprogrammer).toEqual([]);
    expect((await moi(logistics, code))?.['passage']).toBe(2);

    for (const o of [A, B]) await remise(hold, custody, code, o, drop, 'cp');
    await attendre(() => moi(logistics, code), (a) => a === null, 'the package course never closed');
    expect(((await ops(logistics, '/ops/board')).json['board'] as { assignments: Json[] }).assignments.map((a) => a['assignmentId'])).not.toContain(assignmentId);
  }, LONG);

  it('control: a whole-bag absence is rescheduled once, under its first order; the next passage is fixed; both are handed over and the course closes', async () => {
    const { logistics, custody, hold } = both();
    const A = 'ord-cfin-wa';
    const B = 'ord-cfin-wb';
    const { code, assignmentId } = await confie(logistics, [A, B], 'rider-cfin-w', 'cw');
    const { drop } = await alEtal(custody, logistics, [A, B], [], code, 'cw');
    for (const o of [A, B]) {
      expect((await riderCustody(custody, '/rider/door/refusal', code, { orderId: o, command_id: `cw-ref-${o}`, reasonCode: 'honest_absence' })).json).toMatchObject({ ok: true, kind: 'window_opened' });
    }
    for (const o of [A, B]) {
      expect((await objetCustody(custody, 'POST', '/door/expire', { orderId: o, command_id: `cw-exp-${o}`, at: plus16() })).json['outcome']).toMatchObject({ family: 'reschedule' });
    }
    const rows = await attendre(() => desk(logistics).reprogrammations(), (r) => r.kind === 'ok' && r.value.length > 0, 'the package never reached the desk');
    expect(rows).toMatchObject({ kind: 'ok', value: [{ orderId: A }] });
    if (rows.kind !== 'ok') return;
    expect(rows.value).toHaveLength(1);
    expect(rows.value[0]?.retourSeul ?? false).toBe(false);
    expect(repartEnPartie(await moi(logistics, code)), 'his phone reads the same fact as the desk').toBe(false);
    const fixed = await desk(logistics).reprogrammer(A, futur(), 'cmd-cw-fix');
    expect(fixed.kind, JSON.stringify(fixed)).toBe('ok');
    for (const o of [A, B]) await remise(hold, custody, code, o, drop, 'cw');
    await attendre(() => moi(logistics, code), (a) => a === null, 'the package course never closed');
    expect(((await ops(logistics, '/ops/board')).json['board'] as { assignments: Json[] }).assignments.map((a) => a['assignmentId'])).not.toContain(assignmentId);
  }, LONG);
});

describe('an article the rider refused at the stall ends « never picked up », and the course closes on what it carries', () => {
  it('A refused at the stall, B carried, the buyer absent: the package reaches the desk under the course\'s own name and is NOT going home; the next passage is fixed; B is handed over on the second passage and the course closes; A\'s file never moves and the fleet counts B alone', async () => {
    const { logistics, custody, hold } = both();
    const A = 'ord-cfin-sa';
    const B = 'ord-cfin-sb';
    const { code, assignmentId, colis } = await confie(logistics, [A, B], 'rider-cfin-s', 'cs');
    const { drop } = await alEtal(custody, logistics, [A, B], [A], code, 'cs');
    const ledgerA = await registre(custody, A);
    await annule(logistics, A, colis);
    expect(await colisDuTableau(logistics, assignmentId), 'the board says A never left its seller').toMatchObject({ orderIds: [A, B], reglement: { [A]: 'non_enlevee' } });

    expect((await riderCustody(custody, '/rider/door/refusal', code, { orderId: B, command_id: 'cs-ref-b', reasonCode: 'honest_absence' })).json).toMatchObject({ ok: true, kind: 'window_opened' });
    expect((await objetCustody(custody, 'POST', '/door/expire', { orderId: B, command_id: 'cs-exp-b', at: plus16() })).json['outcome']).toMatchObject({ family: 'reschedule' });
    const rows = await attendre(() => desk(logistics).reprogrammations(), (r) => r.kind === 'ok' && r.value.length > 0, 'the package never reached the desk');
    expect(rows, 'on the desk under the course\'s own name').toMatchObject({ kind: 'ok', value: [{ orderId: A }] });
    expect(((await ops(logistics, '/ops/board')).json['board'] as Json)['aReprogrammer'], 'the row names the live course').toMatchObject([{ orderId: A, assignmentId }]);
    if (rows.kind !== 'ok') return;
    expect(rows.value).toHaveLength(1);
    expect(rows.value[0]?.retourSeul ?? false, 'an article left at the stall is not going home').toBe(false);
    expect(repartEnPartie(await moi(logistics, code)), 'his phone reads the same fact as the desk').toBe(false);

    const avantPassage = hold.relais.length;
    const fixed = await desk(logistics).reprogrammer(A, futur(), 'cmd-cs-fix');
    expect(fixed.kind, JSON.stringify(fixed)).toBe('ok');
    expect((await moi(logistics, code))!['passage'], 'his phone reads the second passage').toBe(2);
    expect(await desk(logistics).reprogrammations(), 'the row has left the desk').toEqual({ kind: 'ok', value: [] });
    expect(await colisDuTableau(logistics, assignmentId), 'the follow-up still carries B, and A still ended at its seller').toMatchObject({ orderIds: [A, B], reglement: { [A]: 'non_enlevee' } });
    expect(((await colisDuTableau(logistics, assignmentId))!['reglement'] as Json)[B]).toBeUndefined();

    await remise(hold, custody, code, B, drop, 'cs');
    await attendre(() => moi(logistics, code), (a) => a === null, 'the package course never closed');
    expect((await appPorts(logistics).acts.endShift(code)).ok).toBe(true);
    expect((await registre(custody, B)).custodian).toBe('customer');
    expect(await registre(custody, A), 'A\'s file never moved').toEqual(ledgerA);
    expect(hold.relais.slice(avantPassage).filter((r) => r.orderId === A && r.method !== 'GET'), 'nothing was asked of A for the second passage').toEqual([]);
    expect((await ops(logistics, '/ops/flotte')).json['coursesCount'], 'the fleet counts the article carried, never the one left at the stall').toBe(1);
  }, LONG);

  it('A refused at the stall, B carried, the buyer absent: from the desk, « Renvoyer au vendeur » is accepted, B alone goes home on the two keys, the course closes; A\'s file never moves and the fleet counts B alone', async () => {
    const { logistics, custody, hold } = both();
    const A = 'ord-cfin-va';
    const B = 'ord-cfin-vb';
    const { code, assignmentId, colis } = await confie(logistics, [A, B], 'rider-cfin-v', 'cv');
    const { scelleRetour } = await alEtal(custody, logistics, [A, B], [A], code, 'cv');
    const ledgerA = await registre(custody, A);
    await annule(logistics, A, colis);
    expect(await colisDuTableau(logistics, assignmentId)).toMatchObject({ reglement: { [A]: 'non_enlevee' } });
    expect((await riderCustody(custody, '/rider/door/refusal', code, { orderId: B, command_id: 'cv-ref-b', reasonCode: 'honest_absence' })).json).toMatchObject({ ok: true, kind: 'window_opened' });
    expect((await objetCustody(custody, 'POST', '/door/expire', { orderId: B, command_id: 'cv-exp-b', at: plus16() })).json['outcome']).toMatchObject({ family: 'reschedule' });
    const rows = await attendre(() => desk(logistics).reprogrammations(), (r) => r.kind === 'ok' && r.value.length > 0, 'the package never reached the desk');
    expect(rows).toMatchObject({ kind: 'ok', value: [{ orderId: A }] });

    const avant = hold.relais.length;
    const renvoi = await ops(logistics, '/ops/retour/decider', { command_id: 'cmd-cv-renvoi', orderId: A });
    expect(renvoi, 'only the article carried is sent home; the one left at the stall is said as it is').toMatchObject({
      status: 200, json: { ok: true, status: 'retour_decide', renvoyes: [B], termines: [{ orderId: A, fin: 'non_enlevee' }] },
    });
    expect(hold.relais.slice(avant).filter((r) => r.path === '/produce/return/apply').map((r) => r.orderId), 'custody is asked for B alone').toEqual([B]);
    expect(await desk(logistics).reprogrammations(), 'nothing is left for the founder to decide').toEqual({ kind: 'ok', value: [] });
    expect(await ladder(custody, B)).toBe('return');
    expect((await riderCustody(custody, '/rider/return/open', code, { orderId: B, command_id: 'cv-ro-b', returnSealId: scelleRetour })).json).toMatchObject({ ok: true, kind: 'return_opened' });
    await chezLeVendeur(custody, logistics, code, [B], 'cv');
    await attendre(() => moi(logistics, code), (a) => a === null, 'the package course never closed');
    expect((await appPorts(logistics).acts.endShift(code)).ok).toBe(true);
    expect(await registre(custody, A), 'A\'s file never moved').toEqual(ledgerA);
    expect((await ops(logistics, '/ops/flotte')).json['coursesCount'], 'the fleet counts the article carried, never the one left at the stall').toBe(1);
  }, LONG);

  it('A refused at the stall, B carried: a new task naming A while the course is live is refused by name; the next passage the founder fixes is still admitted and the course moves onto it; B is handed over and the course closes', async () => {
    const { logistics, custody, hold } = both();
    const A = 'ord-cfin-ma';
    const B = 'ord-cfin-mb';
    const { code, assignmentId, colis } = await confie(logistics, [A, B], 'rider-cfin-m', 'cm');
    const { drop } = await alEtal(custody, logistics, [A, B], [A], code, 'cm');
    await annule(logistics, A, colis);
    expect(await colisDuTableau(logistics, assignmentId)).toMatchObject({ reglement: { [A]: 'non_enlevee' } });

    expect(await intakeBrut(logistics, '/intake/task-ready', {
      name: 'logistics.task_ready.v1',
      envelope: { command_id: 'cm-ready', correlation_id: 'corr-cm', aggregateVersion: 1, actor: 'boutik-plus:offer-service', serverTime: T, version: '1' },
      payload: { task: { type: 'delivery', id: 'task-cm-producteur', orderId: A, location: LOC, window: WIN, status: 'ready' } },
    }), 'a new task under the article left at the stall, while its course is live').toEqual({ status: 422, json: { ok: false, admitted: false, reason: 'colis_tete_attendue' } });

    expect((await riderCustody(custody, '/rider/door/refusal', code, { orderId: B, command_id: 'cm-ref-b', reasonCode: 'honest_absence' })).json).toMatchObject({ ok: true, kind: 'window_opened' });
    expect((await objetCustody(custody, 'POST', '/door/expire', { orderId: B, command_id: 'cm-exp-b', at: plus16() })).json['outcome']).toMatchObject({ family: 'reschedule' });
    await attendre(() => desk(logistics).reprogrammations(), (r) => r.kind === 'ok' && r.value.length > 0, 'the package never reached the desk');
    const fixed = await desk(logistics).reprogrammer(A, futur(), 'cmd-cm-fix');
    expect(fixed.kind, JSON.stringify(fixed)).toBe('ok');
    expect((await moi(logistics, code))!['passage'], 'the course moved onto its next passage').toBe(2);

    await remise(hold, custody, code, B, drop, 'cm');
    await attendre(() => moi(logistics, code), (a) => a === null, 'the package course never closed');
    expect((await appPorts(logistics).acts.endShift(code)).ok).toBe(true);
  }, LONG);

  it('A refused at the stall, Shop+ cancels it, B delivered: the course closes delivered; a message about A answers what it is, never « already returned »', async () => {
    const { logistics, custody, hold } = both();
    const A = 'ord-cfin-da';
    const B = 'ord-cfin-db';
    const { code, assignmentId, colis } = await confie(logistics, [A, B], 'rider-cfin-d', 'cd');
    const { drop } = await alEtal(custody, logistics, [A, B], [A], code, 'cd');
    await annule(logistics, A, colis);
    expect(await colisDuTableau(logistics, assignmentId)).toMatchObject({ reglement: { [A]: 'non_enlevee' } });
    expect((await produceDoor(logistics, '/produce/course-retournee', { command_id: 'cd-probe-a1', orderId: A, at: T })).json).toEqual({ ok: true, status: 'non_enlevee' });
    expect(await colisDuTableau(logistics, assignmentId), 'the probe wrote nothing').toMatchObject({ reglement: { [A]: 'non_enlevee' } });

    await remise(hold, custody, code, B, drop, 'cd');
    await attendre(() => moi(logistics, code), (a) => a === null, 'the package course never closed');
    expect((await appPorts(logistics).acts.endShift(code)).ok).toBe(true);
    expect((await produceDoor(logistics, '/produce/course-livree', { command_id: 'cd-probe-b', orderId: B, at: T })).json).toMatchObject({ ok: true, status: 'deja_livree' });
    expect((await produceDoor(logistics, '/produce/course-retournee', { command_id: 'cd-probe-a2', orderId: A, at: T })).json).toEqual({ ok: true, status: 'non_enlevee' });
    expect((await ops(logistics, '/ops/flotte')).json['coursesCount']).toBe(1);
    expect(await desk(logistics).retirer(A), 'the ended course left the board').toEqual({ kind: 'ok', value: 'inconnu' });
  }, LONG);

  it('B delivered first, then Shop+\'s cancellation of A lands: the course closes delivered on that message', async () => {
    const { logistics, custody, hold } = both();
    const A = 'ord-cfin-ra';
    const B = 'ord-cfin-rb';
    const { code, assignmentId, colis } = await confie(logistics, [A, B], 'rider-cfin-r', 'cr');
    const { drop } = await alEtal(custody, logistics, [A, B], [A], code, 'cr');
    await remise(hold, custody, code, B, drop, 'cr');
    expect(await moi(logistics, code), 'A has no ending yet: the course is still his').not.toBeNull();
    expect(await colisDuTableau(logistics, assignmentId)).toMatchObject({ reglement: { [B]: 'livree' } });

    await annule(logistics, A, colis);
    await attendre(() => moi(logistics, code), (a) => a === null, 'the package course never closed');
    expect((await appPorts(logistics).acts.endShift(code)).ok).toBe(true);
    expect((await ops(logistics, '/ops/flotte')).json['coursesCount']).toBe(1);
  }, LONG);

  it('B delivered, then Shop+ sends the cancellation of A twice at once: the copy that waited on custody while the other closed the course is kept in the closed course\'s record, never back on the live book: « Retirer » finds nothing left of A', async () => {
    const { logistics, custody, hold } = both();
    const A = 'ord-cfin-da';
    const B = 'ord-cfin-db';
    const { code, colis } = await confie(logistics, [A, B], 'rider-cfin-d', 'cd');
    const { drop } = await alEtal(custody, logistics, [A, B], [A], code, 'cd');
    await remise(hold, custody, code, B, drop, 'cd');
    expect(await moi(logistics, code), 'A has no ending yet: the course is still his').not.toBeNull();

    // The first copy's question to custody about A is held until the other copy has closed the course.
    const reel = custody;
    let tenir = true;
    let arrivee!: () => void;
    let lacher!: () => void;
    const arrive = new Promise<void>((r) => { arrivee = r; });
    const lache = new Promise<void>((r) => { lacher = r; });
    hold.custody = {
      dispatchFetch: async (url: string, init: Request) => {
        const u = new URL(url);
        if (tenir && u.pathname === '/produce/custodian' && u.searchParams.get('orderId') === A) {
          tenir = false;
          arrivee();
          await lache;
        }
        return reel.dispatchFetch(url, init as never);
      },
    } as never;
    const fait = { orderId: A, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: new Date().toISOString(), package: colis };
    const premier = intakeBrut(logistics, '/intake/funding', fait);
    await arrive;
    expect(await intakeBrut(logistics, '/intake/funding', fait), 'the other copy').toEqual({ status: 200, json: { ok: true, orderId: A, applied: true } });
    expect(await moi(logistics, code), 'the other copy closed the course').toBeNull();
    lacher();
    expect(await premier, 'the copy that waited').toEqual({ status: 200, json: { ok: true, orderId: A, applied: true } });

    expect(await desk(logistics).retirer(A), 'nothing of A is back on the live book').toEqual({ kind: 'ok', value: 'inconnu' });
    expect((await ops(logistics, '/ops/flotte')).json['coursesCount']).toBe(1);
  }, LONG);

  it('custody silent when Shop+\'s cancellation lands: refused by name and nothing is kept; the same fact sent again once custody answers is applied and the article ends « never picked up »', async () => {
    const { logistics, custody, hold } = both();
    const A = 'ord-cfin-ma';
    const B = 'ord-cfin-mb';
    const { code, assignmentId, colis } = await confie(logistics, [A, B], 'rider-cfin-m', 'cm');
    await alEtal(custody, logistics, [A, B], [A], code, 'cm');
    const fait = { orderId: A, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: new Date().toISOString(), package: colis };

    hold.custodeMuette = true;
    expect(await intakeBrut(logistics, '/intake/funding', fait)).toEqual({ status: 503, json: { ok: false, reason: 'custody_unverifiable' } });
    hold.custodeMuette = false;
    expect(((await colisDuTableau(logistics, assignmentId))!['reglement'] as Json)[A], 'no ending was written').toBeUndefined();
    expect(await ops(logistics, '/ops/order/retirer', { command_id: 'cm-ret-1', orderId: A, colisEntier: true }), 'the cancellation was not kept: A still reads as paid')
      .toEqual({ status: 409, json: { ok: false, reason: 'commande_payee_en_cours', orderIds: [A, B] } });

    expect(await intakeBrut(logistics, '/intake/funding', fait), 'the same fact, sent again').toEqual({ status: 200, json: { ok: true, orderId: A, applied: true } });
    expect(await colisDuTableau(logistics, assignmentId)).toMatchObject({ reglement: { [A]: 'non_enlevee' } });
    expect(await ops(logistics, '/ops/order/retirer', { command_id: 'cm-ret-2', orderId: A, colisEntier: true }), 'the cancellation is kept now')
      .toEqual({ status: 409, json: { ok: false, reason: 'commande_payee_en_cours', orderIds: [B] } });
    expect(await moi(logistics, code), 'B is still his: the course stays').not.toBeNull();
  }, LONG);

  it('control: a cancellation of an article whose custody began never makes it « never picked up »; the course ends on its delivered articles', async () => {
    const { logistics, custody, hold } = both();
    const A = 'ord-cfin-ca';
    const B = 'ord-cfin-cb';
    const { code, assignmentId, colis } = await confie(logistics, [A, B], 'rider-cfin-c', 'cc');
    const { drop } = await alEtal(custody, logistics, [A, B], [], code, 'cc');
    // She takes A before Shop+'s cancellation of it reaches Séra (a cancel that
    // lands first is refused at her door: commande-annulee-porte).
    await remise(hold, custody, code, A, drop, 'cc');
    await annule(logistics, A, colis);
    expect(((await colisDuTableau(logistics, assignmentId))!['reglement'] as Json)[A], 'A was handed over: never « never picked up »').toBe('livree');
    expect(await moi(logistics, code), 'B is still with him: the course stays').not.toBeNull();
    await remise(hold, custody, code, B, drop, 'cc');
    await attendre(() => moi(logistics, code), (a) => a === null, 'the package course never closed');
    expect((await ops(logistics, '/ops/flotte')).json['coursesCount']).toBe(2);
  }, LONG);

  it('an article whose check at the stall was accepted but never sealed, then cancelled: custody is asked once to cancel its check, it ends « never picked up », and the course stays for the article still carried', async () => {
    const { logistics, custody, hold } = both();
    const A = 'ord-cfin-ka';
    const B = 'ord-cfin-kb';
    const { code, assignmentId, colis } = await confie(logistics, [A, B], 'rider-cfin-k', 'ck');
    for (const o of [A, B]) await attendre(async () => (await custodyOps(custody, `/ledger?orderId=${o}`)).status, (s) => s === 200, `chain ${o}`);
    const signed = await appPorts(logistics).session.signIn(code);
    if (!signed.ok) throw new Error('sign-in refused');
    const a = signed.session.assignment!;
    for (const o of [A, B]) {
      const v = await riderCustody(custody, '/rider/verification', code, {
        orderId: o, command_id: `ck-v-${o}`, presentedPickupCode: a.codeVerification, checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${o}`,
      });
      expect(v.json, `verification ${o}`).toMatchObject({ ok: true, kind: 'accepted' });
    }
    expect((await riderCustody(custody, '/rider/custody/begin', code, { orderId: B, command_id: 'ck-b-b', custodySealId: a.codeScelle, sealPhotoRefs: [] })).status).toBe(200);
    // Custody's own word on A: checked and accepted at the stall, never sealed, held by no one.
    const mot = await custody.dispatchFetch(`http://custody/produce/custodian?orderId=${A}`, { headers: { Authorization: `Bearer ${PRODUCE_KEY}` } });
    expect(await mot.json()).toMatchObject({ ok: true, open: true, pickupVerifiedBy: expect.any(String), custodyBegun: false, currentCustodian: null });

    expect(await annule(logistics, A, colis)).toEqual({ ok: true, orderId: A, applied: true });
    expect(hold.relais.filter((r) => r.path === '/produce/pickup/annuler' && r.orderId === A).map((r) => r.status), 'custody is asked once to cancel A\'s check').toEqual([200]);
    expect(((await colisDuTableau(logistics, assignmentId))!['reglement'] as Json)[A], 'A was never sealed: « never picked up »').toBe('non_enlevee');
    expect(await moi(logistics, code), 'the course stays: B is still carried').not.toBeNull();
  }, LONG);

  it('an article whose custody file was never opened, then cancelled, ends « never picked up »; B handed over and the course closes delivered', async () => {
    const { logistics, custody, hold } = both();
    const A = 'ord-cfin-ja';
    const B = 'ord-cfin-jb';
    // Custody never receives the opening of A's file: that one call fails as a custody that is down would.
    const reel = custody;
    hold.custody = {
      dispatchFetch: async (url: string, init: Request) => {
        if (new URL(url).pathname === '/produce/order/open' && ((await init.clone().json()) as Json)['orderId'] === A) throw new Error('custody is down');
        return reel.dispatchFetch(url, init as never);
      },
    } as never;
    const { code, assignmentId, colis } = await confie(logistics, [A, B], 'rider-cfin-j', 'cj');
    const { drop } = await alEtal(custody, logistics, [B], [], code, 'cj');
    expect((await custodyOps(custody, `/ledger?orderId=${A}`)).status, 'A\'s file was never opened').not.toBe(200);
    const mot = await custody.dispatchFetch(`http://custody/produce/custodian?orderId=${A}`, { headers: { Authorization: `Bearer ${PRODUCE_KEY}` } });
    expect(await mot.json()).toMatchObject({ ok: true, open: false });

    expect(await annule(logistics, A, colis)).toEqual({ ok: true, orderId: A, applied: true });
    expect(await colisDuTableau(logistics, assignmentId)).toMatchObject({ reglement: { [A]: 'non_enlevee' } });
    await remise(hold, custody, code, B, drop, 'cj');
    await attendre(() => moi(logistics, code), (x) => x === null, 'the package course never closed');
    expect((await ops(logistics, '/ops/flotte')).json['coursesCount'], 'the fleet counts the article carried').toBe(1);
  }, LONG);

  it('control: a package whose first article Shop+ cancelled before any rider took it is never filed or given under that article\'s name: a task naming it is refused by name, and the one already waiting is not given to a rider', async () => {
    const { logistics } = both();
    const A = 'ord-cfin-qa';
    const B = 'ord-cfin-qb';
    const RIDER = 'rider-cfin-q';
    const colis = { packageId: 'col-cq', orderIds: [A, B] };
    for (const o of [A, B]) {
      await intake(logistics, '/intake/funding', { orderId: o, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T, package: colis });
      await intake(logistics, '/intake/readiness', { orderId: o, ready: true, asOf: T, supplierRef: SUPPLIER });
    }
    const composed = await ops(logistics, '/ops/task', {
      command_id: 'cq-t', orderId: A, location: LOC, window: WIN,
      articles: [{ orderId: A, libelle: 'Article 1' }, { orderId: B, libelle: 'Article 2' }],
    });
    expect(composed.status, JSON.stringify(composed.json)).toBe(200);
    await ops(logistics, '/ops/riders', { riderId: RIDER, displayName: 'Boss cq', phoneAlias: 'cq' });
    await ops(logistics, '/ops/riders/certify', { riderId: RIDER, certified: true });
    const code = (await ops(logistics, '/ops/rider-code/mint', { riderId: RIDER })).json['code'] as string;
    const { acts } = appPorts(logistics);
    await acts.ackPrivacy(code);
    expect((await acts.startShift(code)).ok).toBe(true);
    await annule(logistics, A, colis);

    expect(await intakeBrut(logistics, '/intake/task-ready', {
      name: 'logistics.task_ready.v1',
      envelope: { command_id: 'cq-ready', correlation_id: 'corr-cq', aggregateVersion: 1, actor: 'boutik-plus:offer-service', serverTime: T, version: '1' },
      payload: { task: { type: 'delivery', id: 'task-cq-producteur', orderId: A, location: LOC, window: WIN, status: 'ready' } },
    }), 'a new task under the article that no longer travels').toEqual({ status: 422, json: { ok: false, admitted: false, reason: 'colis_tete_attendue' } });
    const granted = await ops(logistics, '/ops/assign', { command_id: 'cq-a', taskId: composed.json['taskId'], riderId: RIDER });
    expect(granted, 'the waiting task is not given: the task check fails at the lease').toEqual({ status: 409, json: { ok: false, stage: 'lease', reason: 'eligibility_not_attested' } });
    expect(await moi(logistics, code), 'no rider holds a course named by it').toBeNull();
  }, LONG);

  it('the way out of that: pay at the door, the first article cancelled before any rider took the package; the other two come back as one bag to « à préparer » by themselves, « Retirer » on it from the console changes nothing for them, and they are composed again and go to a rider', async () => {
    const { logistics } = both();
    const A = 'ord-cfin-ta';
    const B = 'ord-cfin-tb';
    const C = 'ord-cfin-tc';
    const RIDER = 'rider-cfin-t';
    const colis = { packageId: 'col-ct', orderIds: [A, B, C] };
    for (const o of [A, B, C]) {
      await intake(logistics, '/intake/funding', { orderId: o, status: 'funded', paymentMode: DOOR, asOf: T, package: colis });
      await intake(logistics, '/intake/readiness', { orderId: o, ready: true, asOf: T, supplierRef: SUPPLIER });
    }
    const composed = await ops(logistics, '/ops/task', {
      command_id: 'ct-t', orderId: A, location: LOC, window: WIN,
      articles: [{ orderId: A, libelle: 'Article 1' }, { orderId: B, libelle: 'Article 2' }, { orderId: C, libelle: 'Article 3' }],
    });
    expect(composed.status, JSON.stringify(composed.json)).toBe(200);
    await ops(logistics, '/ops/riders', { riderId: RIDER, displayName: 'Boss ct', phoneAlias: 'ct' });
    await ops(logistics, '/ops/riders/certify', { riderId: RIDER, certified: true });
    const code = (await ops(logistics, '/ops/rider-code/mint', { riderId: RIDER })).json['code'] as string;
    const { acts } = appPorts(logistics);
    await acts.ackPrivacy(code);
    expect((await acts.startShift(code)).ok).toBe(true);
    await annule(logistics, A, colis, DOOR);

    // As the control above, the waiting course is not given; its task ended with the cancel.
    expect(await ops(logistics, '/ops/assign', { command_id: 'ct-a0', taskId: composed.json['taskId'], riderId: RIDER }))
      .toEqual({ status: 409, json: { ok: false, stage: 'lease', reason: 'eligibility_not_attested' } });
    // The other two come back as one bag under B, before any « Retirer ».
    const avant = (await ops(logistics, '/ops/a-preparer')).json['attente'] as Json[];
    expect(avant.map((l) => [l['orderId'], l['colis']]), 'the other two come back as one line').toEqual([[B, { packageId: 'col-ct', orderIds: [B, C] }]]);

    expect(await desk(logistics).retirer(A)).toEqual({ kind: 'ok', value: 'retire' });
    const attente = (await ops(logistics, '/ops/a-preparer')).json['attente'] as Json[];
    expect(attente.map((l) => [l['orderId'], l['colis']]), '« Retirer » on A changes nothing for them').toEqual([[B, { packageId: 'col-ct', orderIds: [B, C] }]]);

    const recompose = await ops(logistics, '/ops/task', {
      command_id: 'ct-t2', orderId: B, location: LOC, window: WIN,
      articles: [{ orderId: B, libelle: 'Article 2' }, { orderId: C, libelle: 'Article 3' }],
    });
    expect(recompose.json, JSON.stringify(recompose.json)).toMatchObject({ ok: true, admitted: true, colis: { orderIds: [B, C] } });
    const granted = await ops(logistics, '/ops/assign', { command_id: 'ct-a', taskId: recompose.json['taskId'], riderId: RIDER });
    expect(granted.json['ok'], JSON.stringify(granted.json)).toBe(true);
    expect(await moi(logistics, code)).toMatchObject({ orderId: B, assignmentId: (granted.json['assignment'] as Json)['assignmentId'] });
  }, LONG);

  it('control: every article refused at the stall: nothing closes by itself, and « Retirer le colis » ends the course as before', async () => {
    const { logistics, custody, hold } = both();
    const A = 'ord-cfin-xa';
    const B = 'ord-cfin-xb';
    const { code, colis } = await confie(logistics, [A, B], 'rider-cfin-x', 'cx');
    await alEtal(custody, logistics, [A, B], [A, B], code, 'cx');
    for (const o of [A, B]) await annule(logistics, o, colis);
    await new Promise((r) => setTimeout(r, 500));
    expect(await moi(logistics, code), 'a course that carried nothing does not end by itself').not.toBeNull();
    expect((await ops(logistics, '/ops/order/retirer', { command_id: 'cx-ret', orderId: A, colisEntier: true })).json).toMatchObject({ ok: true, status: 'retire' });
    expect(await moi(logistics, code)).toBeNull();
    expect((await ops(logistics, '/ops/flotte')).json['coursesCount']).toBe(0);
  }, LONG);
});

describe('the package endings that already held keep holding', () => {
  it('control: the first article\'s own word records the next passage under it, as before: B handed over, A absent, the passage is fixed, A handed over and the course closes', async () => {
    const { logistics, custody, hold } = both();
    const A = 'ord-cfin-ha';
    const B = 'ord-cfin-hb';
    const { code } = await confie(logistics, [A, B], 'rider-cfin-h', 'ch');
    const { drop } = await alEtal(custody, logistics, [A, B], [], code, 'ch');
    await remise(hold, custody, code, B, drop, 'ch');
    expect((await riderCustody(custody, '/rider/door/refusal', code, { orderId: A, command_id: 'ch-ref-a', reasonCode: 'honest_absence' })).json).toMatchObject({ ok: true, kind: 'window_opened' });
    expect((await objetCustody(custody, 'POST', '/door/expire', { orderId: A, command_id: 'ch-exp-a', at: plus16() })).json['outcome']).toMatchObject({ family: 'reschedule' });
    const mot = await attendre(async () => cablesVers(hold, '/produce/reprogrammation', A), (l) => l.length > 0, 'A\'s word never reached logistics');
    expect(mot[0]).toMatchObject({ status: 200, json: { ok: true, status: 'enregistre' } });
    const rows = await attendre(() => desk(logistics).reprogrammations(), (r) => r.kind === 'ok' && r.value.length > 0, 'the package never reached the desk');
    expect(rows).toMatchObject({ kind: 'ok', value: [{ orderId: A }] });
    if (rows.kind !== 'ok') return;
    expect(rows.value).toHaveLength(1);
    expect(rows.value[0]?.retourSeul ?? false).toBe(false);
    const fixed = await desk(logistics).reprogrammer(A, futur(), 'cmd-ch-fix');
    expect(fixed.kind, JSON.stringify(fixed)).toBe('ok');
    await remise(hold, custody, code, A, drop, 'ch');
    await attendre(() => moi(logistics, code), (a) => a === null, 'the package course never closed');
    expect((await appPorts(logistics).acts.endShift(code)).ok).toBe(true);
  }, LONG);

  it('control: a package fully delivered closes on its last handover, and the shift ends', async () => {
    const { logistics, custody, hold } = both();
    const A = 'ord-cfin-la';
    const B = 'ord-cfin-lb';
    const { code, assignmentId } = await confie(logistics, [A, B], 'rider-cfin-l', 'cl');
    const { drop } = await alEtal(custody, logistics, [A, B], [], code, 'cl');
    await remise(hold, custody, code, A, drop, 'cl');
    expect(await moi(logistics, code), 'B is still with him').not.toBeNull();
    await remise(hold, custody, code, B, drop, 'cl');
    await attendre(() => moi(logistics, code), (a) => a === null, 'the package course never closed');
    expect(await colisDuTableau(logistics, assignmentId)).toBeUndefined();
    for (const o of [A, B]) expect((await registre(custody, o)).custodian).toBe('customer');
    expect((await ops(logistics, '/ops/flotte')).json['coursesCount']).toBe(2);
    expect((await appPorts(logistics).acts.endShift(code)).ok).toBe(true);
  }, LONG);

  it('control: a package fully refused at her door closes once both are back with the seller, and the shift ends', async () => {
    const { logistics, custody } = both();
    const A = 'ord-cfin-ua';
    const B = 'ord-cfin-ub';
    const { code, assignmentId } = await confie(logistics, [A, B], 'rider-cfin-u', 'cu');
    const { scelleRetour } = await alEtal(custody, logistics, [A, B], [], code, 'cu');
    for (const o of [A, B]) {
      expect((await riderCustody(custody, '/rider/door/inspection', code, inspection(o, `cu-i-${o}`, false))).json).toMatchObject({ ok: true, kind: 'valid_rejection' });
      expect((await riderCustody(custody, '/rider/return/open', code, { orderId: o, command_id: `cu-ro-${o}`, returnSealId: scelleRetour })).json).toMatchObject({ ok: true, kind: 'return_opened' });
    }
    await attendre(() => moi(logistics, code), (a) => JSON.stringify(etats(a)) === JSON.stringify(['en_retour', 'en_retour']), 'the bag never held both');
    await chezLeVendeur(custody, logistics, code, [A, B], 'cu');
    await attendre(() => moi(logistics, code), (a) => a === null, 'the package course never closed');
    expect(await colisDuTableau(logistics, assignmentId)).toBeUndefined();
    expect((await appPorts(logistics).acts.endShift(code)).ok).toBe(true);
  }, LONG);
});
