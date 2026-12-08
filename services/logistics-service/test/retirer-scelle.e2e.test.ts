import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { objetCustody } from './objet-custody';
import { stockes } from './banc-deux';
import { createManualConnectivity } from '../../../apps/rider-app/src/offline/connectivity';
import { httpShiftActs } from '../../../apps/rider-app/src/net/shift-acts';
import { httpRiderSession } from '../../../apps/rider-app/src/net/httpRiderSession';
import { httpCourses } from '../../../apps/dispatch-console/src/courses-port';

/**
 * ═══ « RETIRER » KEEPS A COURSE WHOSE PARCEL CUSTODY PLACES WITH ITS RIDER — REAL AGAINST REAL ═══
 *
 * Sera-Build-Spec SE-I04 (« Every package has exactly one current custodian;
 * task status alone MUST NOT be custody truth »), SE-I05 (« Custody begins
 * only after rider pickup verification … AND custody-seal registration ») and
 * §6.5 (« custody stays with courier/hub until a supplier two-key return
 * handoff + inspection; … package never unowned »). Founder card, 2026-12-01:
 * « If Séra's parcel record says the rider already has the parcel, « Reprendre »
 * is refused whatever you pressed, and the screen says what to do instead. »
 *
 * The founder's « Retirer » asks custody, fresh, for every article of an
 * accepted course (the read it already makes for the checked-not-sealed
 * rule). An article custody places in a courier's hands keeps its course:
 * 409 `custody_begun` naming those articles, after `colis_en_course`,
 * `pickup_verified_not_sealed` and `commande_payee_en_cours`, and nothing is
 * written. The course, the rider's session and the ledger stay as they were,
 * and the parcel's road home stays open: a missed delivery comes back to the
 * founder's desk, and « Renvoyer au vendeur » takes it back on the two keys.
 *
 * Asked of custody's LEDGER and of logistics' book (the board, `/rider/moi`),
 * through the console's OWN port where the founder acts. The harness is
 * colis-fin.e2e.test.ts's: two Miniflares on the shipped bundles, each behind
 * the other's recording binding; nothing answers in either Worker's place.
 */

const OPS = 'test-ops-retirer-scelle';
const INTAKE = 'test-intake-retirer-scelle';
const VERIFY = 'test-verify-retirer-scelle';
const CUSTODY_OPS = 'test-custody-ops-retirer-scelle';
const PRODUCE_KEY = 'test-produce-key-retirer-scelle';
const SHOP_ARM_KEY = 'test-shop-arm-key-retirer-scelle';
const LIVREE_KEY = 'test-course-livree-key-retirer-scelle';
const SERA_PROGRESS = 'test-sera-progress-retirer-scelle';
const SUPPLIER = 'supplier-retirer-scelle-1';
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
  /** Where the dispatch object keeps its rows. */
  logisticsDir: string;
  shop: Json[];
  /** Every call logistics made to custody: method, path, order, custody's status. */
  relais: { method: string; path: string; orderId: string; status: number }[];
  /** Custody's wire on this path does not reach logistics while set. */
  retenu?: string;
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
  const hold: Hold = { shop: [], relais: [], cables: [], logisticsDir: mkdtempSync(join(tmpdir(), 'retirer-scelle-logistics-')) };
  hold.custody = new Miniflare({
    modules: [{ type: 'ESModule', path: 'custody-worker.mjs', contents: readFileSync(CUSTODY_SCRIPT, 'utf8') }],
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'retirer-scelle-custody-')),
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
    durableObjectsPersist: hold.logisticsDir,
    serviceBindings: {
      CUSTODY: (async (request: Request) => {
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
const colisDuTableau = async (logistics: Miniflare, assignmentId: string): Promise<Json | undefined> =>
  (((await ops(logistics, '/ops/board')).json['board'] as Json)['colisEnCourse'] as Record<string, Json>)[assignmentId];
const cablesVers = (hold: Hold, path: string, orderId: string) => hold.cables.filter((c) => c.path === path && c.orderId === orderId);

/** One package, accepted, the stall's code confirmed. */
async function confie(logistics: Miniflare, orderIds: string[], riderId: string, prefix: string, mode = 'FULL_PREPAY') {
  const colis = { package: { packageId: `col-${prefix}`, orderIds } };
  const seul = orderIds.length === 1;
  for (const o of orderIds) {
    await intake(logistics, '/intake/funding', { orderId: o, status: 'funded', paymentMode: mode, asOf: T, ...(seul ? {} : colis) });
    await intake(logistics, '/intake/readiness', { orderId: o, ready: true, asOf: T, supplierRef: SUPPLIER });
  }
  const composed = await ops(logistics, '/ops/task', {
    command_id: `${prefix}-t`, orderId: orderIds[0], location: LOC, window: WIN,
    ...(seul ? {} : { articles: orderIds.map((o, i) => ({ orderId: o, libelle: `Article ${i + 1}` })) }),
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

/** A `cancelled` funding fact, in the shape Shop+'s outbox sends. */
const annule = (logistics: Miniflare, orderId: string, colis?: Json, mode = 'FULL_PREPAY') =>
  intake(logistics, '/intake/funding', { orderId, status: 'cancelled', paymentMode: mode, asOf: new Date().toISOString(), ...(colis === undefined ? {} : { package: colis }) });

const inspection = (orderId: string, command_id: string, accepte: boolean) => ({
  orderId, command_id, inspectionCategory: 'uncategorised_conservative', packageOpened: false, manufacturerSealOpened: false,
  custodySealIntact: true, buyerAccepts: accepte, ...(accepte ? {} : { refusalColumn: 'valid' }), startedAt: T, completedAt: T,
  evidenceBundleId: `sans-photo-porte-${orderId}`,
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

/** What the founder's board says of the courses — the part « Retirer » would change. */
const tableau = async (logistics: Miniflare): Promise<Json> => {
  const b = (await ops(logistics, '/ops/board')).json['board'] as Json;
  return { queued: b['queued'], assignments: b['assignments'], colisEnCourse: b['colisEnCourse'] };
};
/** Every call logistics made to custody since `depuis`, other than a read of the custodian. */
const ecrituresVersCustody = (hold: Hold, depuis: number) => hold.relais.slice(depuis).filter((r) => r.method !== 'GET');

describe('« Retirer » keeps a course whose parcel custody places with its rider', () => {
  it('a sealed order Shop+ then cancelled: « Retirer » is refused by name through the console\'s own port and at the door, the same command again answers the same, nothing in the book or on the ledger moves; the missed delivery reaches the desk, « Renvoyer au vendeur » takes it home on the two keys, and the ended course is then gone from the board', async () => {
    const { logistics, custody, hold } = both();
    const O = 'ord-rscelle-1';
    const RIDER = 'rider-rscelle-1';
    const { code, assignmentId } = await confie(logistics, [O], RIDER, 'r1');
    const { scelleRetour } = await alEtal(custody, logistics, [O], [], code, 'r1');
    await annule(logistics, O);

    const livre = await tableau(logistics);
    const session = await moi(logistics, code);
    const registreAvant = await registre(custody, O);
    const depuis = hold.relais.length;

    expect(await desk(logistics).retirer(O), 'the console\'s own port reads the refusal by name').toEqual({ kind: 'refused', reason: 'custody_begun' });
    const porte = await ops(logistics, '/ops/order/retirer', { command_id: 'r1-ret', orderId: O });
    expect(porte, 'the door names the article the rider holds').toEqual({ status: 409, json: { ok: false, reason: 'custody_begun', orderIds: [O] } });
    expect(await ops(logistics, '/ops/order/retirer', { command_id: 'r1-ret', orderId: O }), 'the same command again').toEqual(porte);

    expect(await tableau(logistics), 'the board is as it was').toEqual(livre);
    expect(await moi(logistics, code), 'his session is as it was').toEqual(session);
    expect(await registre(custody, O), 'the ledger is as it was').toEqual(registreAvant);
    expect((await registre(custody, O)).custodian).toBe(`courier:${RIDER}`);
    expect(ecrituresVersCustody(hold, depuis), 'nothing was asked of custody but its word').toEqual([]);

    // Its road home: the buyer is not there, the window passes, the founder sends it back.
    expect((await riderCustody(custody, '/rider/door/refusal', code, { orderId: O, command_id: 'r1-ref', reasonCode: 'honest_absence' })).json).toMatchObject({ ok: true, kind: 'window_opened' });
    expect((await objetCustody(custody, 'POST', '/door/expire', { orderId: O, command_id: 'r1-exp', at: plus16() })).json['outcome']).toMatchObject({ family: 'reschedule' });
    await attendre(() => desk(logistics).reprogrammations(), (r) => r.kind === 'ok' && r.value.some((x) => x.orderId === O), 'the missed delivery never reached the desk');
    const renvoi = await desk(logistics).renvoyer(O, 'cmd-r1-renvoi');
    expect(renvoi.kind, JSON.stringify(renvoi)).toBe('ok');
    expect(await ladder(custody, O)).toBe('return');
    expect((await riderCustody(custody, '/rider/return/open', code, { orderId: O, command_id: 'r1-ro', returnSealId: scelleRetour })).json).toMatchObject({ ok: true, kind: 'return_opened' });
    await chezLeVendeur(custody, logistics, code, [O], 'r1');
    await attendre(() => moi(logistics, code), (a) => a === null, 'the course never closed');
    expect((await appPorts(logistics).acts.endShift(code)).ok).toBe(true);
    expect(JSON.stringify((await tableau(logistics))['assignments'])).not.toContain(assignmentId);
    expect(await desk(logistics).retirer(O), 'a course that ended is no longer on the board').toEqual({ kind: 'ok', value: 'inconnu' });
  }, LONG);

  it('a package both sealed and both cancelled: « Retirer le colis » names both; once she has one, it names only the one he still holds', async () => {
    const { logistics, custody, hold } = both();
    // A bag both sealed and both cancelled in his hands: both are named.
    const X = 'ord-rscelle-px';
    const Y = 'ord-rscelle-py';
    const sac = await confie(logistics, [X, Y], 'rider-rscelle-x', 'rx');
    await alEtal(custody, logistics, [X, Y], [], sac.code, 'rx');
    for (const o of [X, Y]) await annule(logistics, o, sac.colis);
    const session = await moi(logistics, sac.code);
    expect(await ops(logistics, '/ops/order/retirer', { command_id: 'rp-ret-1', orderId: X, colisEntier: true }))
      .toEqual({ status: 409, json: { ok: false, reason: 'custody_begun', orderIds: [X, Y] } });
    expect(await moi(logistics, sac.code)).toEqual(session);

    // Another bag: she takes A before Shop+'s cancellation of it reaches Séra (a
    // cancel that lands first is refused at her door: commande-annulee-porte),
    // then both are cancelled: only the one he still holds is named.
    const A = 'ord-rscelle-pa';
    const B = 'ord-rscelle-pb';
    const { code, colis } = await confie(logistics, [A, B], 'rider-rscelle-p', 'rp');
    const { drop } = await alEtal(custody, logistics, [A, B], [], code, 'rp');
    await remise(hold, custody, code, A, drop, 'rp');
    expect((await registre(custody, A)).custodian).toBe('customer');
    for (const o of [A, B]) await annule(logistics, o, colis);
    expect(await ops(logistics, '/ops/order/retirer', { command_id: 'rp-ret-2', orderId: B, colisEntier: true }))
      .toEqual({ status: 409, json: { ok: false, reason: 'custody_begun', orderIds: [B] } });
    expect(etats(await moi(logistics, code))).toEqual(['livree', 'en_cours']);
  }, LONG);

  it('control: an order Shop+ cancelled before anything happened at the stall is ended by the cancel itself, its rider is free, and « Retirer » then finds it gone and changes nothing', async () => {
    const { logistics, custody, hold } = both();
    const O = 'ord-rscelle-avant';
    const AUTRE = 'ord-rscelle-autre';
    const R = 'rider-rscelle-avant';
    const { code, taskId } = await confie(logistics, [O], R, 'ra');
    await attendre(async () => (await custodyOps(custody, `/ledger?orderId=${O}`)).status, (s) => s === 200, `chain ${O}`);
    await intake(logistics, '/intake/funding', { orderId: AUTRE, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T });
    await intake(logistics, '/intake/readiness', { orderId: AUTRE, ready: true, asOf: T, supplierRef: SUPPLIER });
    const autre = await ops(logistics, '/ops/task', { command_id: 'ra-autre-t', orderId: AUTRE, location: LOC, window: WIN });
    expect(autre.status, JSON.stringify(autre.json)).toBe(200);
    const pickup = (await moi(logistics, code))?.['codeVerification'] as string;
    expect(typeof pickup).toBe('string');
    const depuis = hold.relais.length;
    expect(await annule(logistics, O)).toEqual({ ok: true, orderId: O, applied: true });
    expect(await moi(logistics, code)).toBeNull();
    expect((await registre(custody, O)).custodian).toBeNull();
    // Custody now holds a fresh pickup code: the one his phone held is refused there.
    await attendre(async () => hold.relais.slice(depuis).some((r) => r.method === 'POST' && r.path === '/produce/secrets/arm' && r.orderId === O && r.status === 200), (v) => v, 'the fresh code never reached custody');
    expect((await objetCustody(custody, 'POST', '/verification', { orderId: O, command_id: 'ra-sonde', riderId: 'rider-rscelle-sonde', presentedPickupCode: pickup, evidenceBundleId: 'ev-ra-sonde', dwellSec: 150, checkResults: ALL_PASS, at: T })).json)
      .toMatchObject({ ok: false, reason: 'pickup_code_refused' });
    await attendre(async () => (stockes(hold.logisticsDir, 'snap:custody-outbox:v1').get('snap:custody-outbox:v1') as Json | undefined)?.[O], (row) => row === undefined, 'the fresh code\'s row never left');
    const board = (await ops(logistics, '/ops/board')).json['board'] as { queued: Json[]; assignments: Json[]; riders: Json[] };
    expect(JSON.stringify([board.queued, board.assignments])).not.toContain(O);
    expect(board.riders.find((r) => r['riderId'] === R), 'the rider is free').toMatchObject({ assignable: true });
    expect(JSON.stringify((await ops(logistics, '/ops/a-preparer')).json), 'not back on « à préparer »').not.toContain(O);
    // Its record keeps the task, on exactly one 30-day clock; composed again, refused by its cancel.
    const fiche = stockes(hold.logisticsDir, `course:v1:${O}`).get(`course:v1:${O}`) as { tasks?: [string, Json][] } | undefined;
    expect(fiche?.tasks?.map(([t]) => t), 'the order\'s record keeps its task').toContain(taskId);
    expect([...stockes(hold.logisticsDir, 'course-efface:v1:').keys()].filter((k) => k.endsWith(`:${O}`)), 'one 30-day finder').toHaveLength(1);
    expect(await ops(logistics, '/ops/task', { command_id: 'ra-encore', orderId: O, location: LOC, window: WIN }))
      .toEqual({ status: 422, json: { ok: false, admitted: false, reason: 'order_cancelled' } });

    // « Retirer » afterwards: nothing left to take, and nothing written — the board, the stores, custody.
    const boardAvant = (await ops(logistics, '/ops/board')).json;
    const custodyAvant = [(await custodyOps(custody, `/ledger?orderId=${O}`)).json, (await custodyOps(custody, `/attestations?orderId=${O}`)).json];
    const storesAvant = stockes(hold.logisticsDir, '');
    const ecrits = hold.relais.length;
    expect(await desk(logistics).retirer(O)).toEqual({ kind: 'ok', value: 'inconnu' });
    expect(stockes(hold.logisticsDir, ''), 'no stored row changed').toEqual(storesAvant);
    expect(hold.relais.slice(ecrits).filter((r) => r.method !== 'GET'), 'nothing sent to custody').toEqual([]);
    expect((await ops(logistics, '/ops/board')).json).toEqual(boardAvant);
    expect([(await custodyOps(custody, `/ledger?orderId=${O}`)).json, (await custodyOps(custody, `/attestations?orderId=${O}`)).json]).toEqual(custodyAvant);

    // The other order: untouched, and given to the rider the cancel freed.
    expect(board.queued.map((q) => q['orderId'])).toEqual([AUTRE]);
    expect((await ops(logistics, '/ops/assign', { command_id: 'ra-autre-a', taskId: autre.json['taskId'], riderId: R })).json['ok']).toBe(true);
  }, LONG);

  it('control: « Retirer » of a course already delivered answers as before, and the parcel stays hers', async () => {
    const { logistics, custody, hold } = both();
    const O = 'ord-rscelle-fini';
    const { code } = await confie(logistics, [O], 'rider-rscelle-fini', 'rf');
    const { drop } = await alEtal(custody, logistics, [O], [], code, 'rf');
    await remise(hold, custody, code, O, drop, 'rf');
    await attendre(() => moi(logistics, code), (a) => a === null, 'the course never closed');
    const avant = await tableau(logistics);
    expect(await ops(logistics, '/ops/order/retirer', { command_id: 'rf-ret', orderId: O })).toEqual({ status: 200, json: { ok: true, status: 'inconnu' } });
    expect(await tableau(logistics)).toEqual(avant);
    expect((await registre(custody, O)).custodian).toBe('customer');
  }, LONG);

  it('control: a take-back before anything at the stall frees the course, and the same command again answers the same', async () => {
    const { logistics, custody } = both();
    const O = 'ord-rscelle-tb';
    const { code, assignmentId } = await confie(logistics, [O], 'rider-rscelle-tb', 'rt');
    await attendre(async () => (await custodyOps(custody, `/ledger?orderId=${O}`)).status, (s) => s === 200, `chain ${O}`);
    const premier = await ops(logistics, '/ops/assignment/take-back', { command_id: 'rt-tb', assignmentId, custodyNotBegun: true });
    expect(premier).toMatchObject({ status: 200, json: { ok: true, duplicate: false, leaseReleased: true, assignment: { assignmentId, orderId: O, status: 'taken_back_by_dispatch' } } });
    expect(await moi(logistics, code)).toBeNull();
    const encore = await ops(logistics, '/ops/assignment/take-back', { command_id: 'rt-tb', assignmentId, custodyNotBegun: true });
    // The same course, named as a repeat: nothing is released twice.
    expect(encore).toEqual({ status: 200, json: { ...premier.json, duplicate: true, leaseReleased: false } });
    expect((await registre(custody, O)).custodian).toBeNull();
  }, LONG);
});
