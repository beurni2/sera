import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { objetCustody } from './objet-custody';

/**
 * ═══ THE THREE LOCKS ON THE TWO REAL WORKERS — the founder's board and his unlock ═══
 *
 * Both shipped bundles, wired to each other: logistics' `CUSTODY` binding
 * reaches the real custody Worker, custody's `LOGISTICS` binding the real
 * logistics Worker. Every lock is made the way a rider makes it, on custody's
 * own rider door, never written into a file by hand:
 *
 *   · a package course of two articles: X's pickup check refused five times
 *     (locked), Y checked, sealed, carried to the door and its buyer's code
 *     refused five times (locked) — one course, two kinds;
 *   · a pay-at-door course whose buyer could not pay: the return opened, the
 *     supplier confirmed, five wrong key pairs at the handover (locked).
 *
 * Between logistics and custody sits a wire that RECORDS every call. It can
 * bend the road in exactly two ways, each bounded, and never more:
 *
 *   · VERSION — a lock read answered as the custody before this release
 *     answered it: custody's REAL answer with `pickupCheck` and
 *     `returnHandover` removed. Nothing is added and no other value changes.
 *   · NETWORK — silent once on one article's unlock (503), as a dropped call
 *     is. The next unlock of that article reaches the real custody.
 *
 * It never answers in custody's place with a success.
 *
 * Shared by `verrous-bloques.e2e.test.ts` (the console's own port) and the
 * console's walk `apps/dispatch-console/e2e/verrous.wired.spec.ts` (the real
 * built page), so it throws rather than asserting: it is set-up, not a test.
 */

export const OPS = 'test-ops-verrous';
const INTAKE = 'test-intake-verrous';
const VERIFY = 'test-verify-verrous';
export const CUSTODY_OPS = 'test-custody-ops-verrous';
const PRODUCE_KEY = 'test-produce-key-verrous';
const SHOP_ARM_KEY = 'test-shop-arm-key-verrous';
const LIVREE_KEY = 'test-course-livree-key-verrous';
const SUPPLIER = 'supplier-verrous-1';

const ICI = import.meta.dirname;
const LOGISTICS_SCRIPT = join(ICI, '..', 'dist-worker', 'worker.mjs');
const CUSTODY_SCRIPT = join(ICI, '..', '..', 'custody-service', 'dist-worker', 'worker.mjs');

const T = '2026-12-02T09:00:00.000Z';
const LOC = { zone: 'Zogona, Ouagadougou', landmark: "À l'échangeur", directions: '', maskedRelay: '' };
const WIN = { start: T, end: '2026-12-02T16:00:00.000Z' };
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };
const DOOR = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR';

type Json = Record<string, unknown>;

/** One call logistics made to custody, as it crossed the wire. */
export interface Appel {
  readonly path: string;
  readonly orderId: string;
  readonly body: Json | null;
  status?: number;
}

export interface Monde {
  readonly logistics: Miniflare;
  readonly custody: Miniflare;
  /** Every call logistics made to custody, in order. */
  readonly fil: Appel[];
  /** Lock reads answered as custody answered them before the two new locks. */
  ancienneCustody: boolean;
  /** Orders whose NEXT unlock relay custody does not answer (503), once each. */
  readonly muetUneFois: Set<string>;
  fermer(): Promise<void>;
}

export async function monde(): Promise<Monde> {
  const dirs: string[] = [];
  const dir = (tag: string): string => {
    const d = mkdtempSync(join(tmpdir(), `verrous-${tag}-`));
    dirs.push(d);
    return d;
  };
  const hold: { logistics?: Miniflare; custody?: Miniflare } = {};
  const fil: Appel[] = [];
  const w = { fil, ancienneCustody: false, muetUneFois: new Set<string>() } as Partial<Monde> & { fil: Appel[]; ancienneCustody: boolean; muetUneFois: Set<string> };

  const custody = new Miniflare({
    modules: [{ type: 'ESModule', path: 'custody-worker.mjs', contents: readFileSync(CUSTODY_SCRIPT, 'utf8') }],
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: dir('custody'),
    serviceBindings: {
      LOGISTICS: (async (request: Request) => hold.logistics!.dispatchFetch(request.url, request as never)) as never,
    },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: CUSTODY_OPS,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SHOP_ARM_SECRET: SHOP_ARM_KEY,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
    },
  });
  hold.custody = custody;

  const logistics = new Miniflare({
    modules: [{ type: 'ESModule', path: 'logistics-worker.mjs', contents: readFileSync(LOGISTICS_SCRIPT, 'utf8') }],
    compatibilityDate: '2025-07-05',
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: dir('logistics'),
    serviceBindings: {
      CUSTODY: (async (request: Request) => {
        const url = new URL(request.url);
        const text = request.method === 'GET' ? '' : await request.text();
        let body: Json | null = null;
        try { body = text === '' ? null : (JSON.parse(text) as Json); } catch { body = null; }
        const orderId = url.searchParams.get('orderId') ?? (typeof body?.['orderId'] === 'string' ? body['orderId'] : '');
        const appel: Appel = { path: url.pathname, orderId, body };
        fil.push(appel);
        if (url.pathname === '/produce/drop-code/unlock' && w.muetUneFois.delete(orderId)) {
          appel.status = 503;
          return Response.json({ ok: false, reason: 'unavailable' }, { status: 503 });
        }
        const res = (await custody.dispatchFetch(request.url, {
          method: request.method,
          headers: Object.fromEntries(request.headers),
          ...(text !== '' ? { body: text } : {}),
        })) as unknown as Response;
        appel.status = res.status;
        if (url.pathname === '/produce/drop-code/lock' && w.ancienneCustody) {
          const lu = (await res.json()) as Json;
          delete lu['pickupCheck'];
          delete lu['returnHandover'];
          return Response.json(lu, { status: res.status });
        }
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
  hold.logistics = logistics;

  return Object.assign(w, {
    logistics,
    custody,
    async fermer(): Promise<void> {
      await Promise.all([logistics.dispose().catch(() => undefined), custody.dispose().catch(() => undefined)]);
      for (const d of dirs) rmSync(d, { recursive: true, force: true });
    },
  }) as Monde;
}

async function appeler(mf: Miniflare, host: string, method: string, path: string, auth: string, body?: unknown): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://${host}${path}`, {
    method,
    headers: { Authorization: `Bearer ${auth}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let json: Json = {};
  try { json = JSON.parse(text) as Json; } catch { json = { __brut: text.slice(0, 200) }; }
  return { status: res.status, json };
}

/** The founder's door on logistics. */
export const ops = (w: Monde, path: string, body?: unknown) =>
  appeler(w.logistics, 'logistics', body === undefined ? 'GET' : 'POST', path, OPS, body);
const intake = async (w: Monde, path: string, body: unknown): Promise<Json> => {
  const r = await appeler(w.logistics, 'logistics', 'POST', path, INTAKE, body);
  if (r.status !== 200) throw new Error(`${path} → ${r.status} ${JSON.stringify(r.json)}`);
  return r.json;
};
const riderLogistique = (w: Monde, method: string, path: string, code: string, body?: unknown) => appeler(w.logistics, 'logistics', method, path, code, body);
const riderCustody = (w: Monde, path: string, code: string, body: unknown) => appeler(w.custody, 'custody', 'POST', path, code, body);

/** Custody's own word on one file's three locks, asked on the founder's custody door. */
export async function verrouLu(w: Monde, orderId: string): Promise<{ locked: boolean; pickupCheck: boolean; returnHandover: boolean }> {
  const r = await appeler(w.custody, 'custody', 'GET', `/ops/drop-code/lock?orderId=${encodeURIComponent(orderId)}`, CUSTODY_OPS);
  const json = r.json;
  const pc = json['pickupCheck'] as Json | undefined;
  const rh = json['returnHandover'] as Json | undefined;
  if (r.status !== 200 || typeof json['locked'] !== 'boolean' || typeof pc?.['locked'] !== 'boolean' || typeof rh?.['locked'] !== 'boolean') {
    throw new Error(`lock read ${orderId} → ${r.status} ${JSON.stringify(json)}`);
  }
  return { locked: json['locked'] as boolean, pickupCheck: pc['locked'] as boolean, returnHandover: rh['locked'] as boolean };
}

async function attendre<V>(quoi: string, sonde: () => Promise<V | undefined>): Promise<V> {
  for (let i = 0; i < 160; i += 1) {
    const v = await sonde();
    if (v !== undefined) return v;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`never: ${quoi}`);
}

/** Logistics' arm of `kind` for this order has landed at custody (custody said 200). */
const arme = (w: Monde, orderId: string, kind: string) =>
  attendre(`${kind} armed on ${orderId}`, async () =>
    w.fil.some((a) => a.path === '/produce/secrets/arm' && a.orderId === orderId && a.body?.['kind'] === kind && a.status === 200) ? true : undefined);

async function assignment(w: Monde, code: string): Promise<Json> {
  const r = await riderLogistique(w, 'GET', '/rider/moi', code);
  const a = (r.json['rider'] as Json | undefined)?.['assignment'] as Json | null | undefined;
  if (r.status !== 200 || a === null || a === undefined) throw new Error(`/rider/moi → ${r.status} ${JSON.stringify(r.json)}`);
  return a;
}

function attendu(r: { status: number; json: Json }, status: number, quoi: string, extra?: Json): void {
  const ok = r.status === status && Object.entries(extra ?? {}).every(([k, v]) => r.json[k] === v);
  if (!ok) throw new Error(`${quoi} → ${r.status} ${JSON.stringify(r.json)}`);
}

/** A course composed of `orderIds`, given to a new rider, accepted, its ramassage confirmed. */
async function courseConfiee(w: Monde, orderIds: string[], riderId: string, prefix: string, paymentMode: string): Promise<{ code: string; assignmentId: string }> {
  const colis = orderIds.length > 1 ? { package: { packageId: `col-${prefix}`, orderIds } } : {};
  for (const o of orderIds) {
    await intake(w, '/intake/funding', { orderId: o, status: 'funded', paymentMode, asOf: T, ...colis });
    await intake(w, '/intake/readiness', { orderId: o, ready: true, asOf: T, supplierRef: SUPPLIER });
  }
  const composed = await ops(w, '/ops/task', {
    command_id: `${prefix}-t`, orderId: orderIds[0], location: LOC, window: WIN,
    ...(orderIds.length > 1 ? { articles: orderIds.map((o, i) => ({ orderId: o, libelle: `Article ${i + 1}` })) } : {}),
  });
  attendu(composed, 200, 'compose');
  await ops(w, '/ops/riders', { riderId, displayName: `Boss ${prefix}`, phoneAlias: prefix });
  await ops(w, '/ops/riders/certify', { riderId, certified: true });
  const code = (await ops(w, '/ops/rider-code/mint', { riderId })).json['code'] as string;
  attendu(await riderLogistique(w, 'POST', '/rider/ack-privacy', code), 200, 'privacy');
  attendu(await riderLogistique(w, 'POST', '/rider/shift/start', code), 200, 'shift');
  const granted = await ops(w, '/ops/assign', { command_id: `${prefix}-a`, taskId: composed.json['taskId'], riderId });
  attendu(granted, 200, 'assign', { ok: true });
  const assignmentId = (granted.json['assignment'] as Json)['assignmentId'] as string;
  attendu(await riderLogistique(w, 'POST', '/rider/assignment/ack', code, { assignmentId }), 200, 'accept');
  const a = await assignment(w, code);
  await intake(w, '/intake/ramassage/verify', { command_id: `${prefix}-ram`, orderId: orderIds[0], code: a['codeRamassage'] });
  for (const o of orderIds) await arme(w, o, 'pickup_verification_code');
  return { code, assignmentId };
}

/** One article checked, sealed, on the road, at the door with its evidence. */
async function jusquaLaPorte(w: Monde, orderId: string, code: string, prefix: string): Promise<void> {
  const a = await assignment(w, code);
  attendu(await riderCustody(w, '/rider/verification', code, {
    orderId, command_id: `${prefix}-v`, presentedPickupCode: a['codeVerification'], evidenceBundleId: `ev-${prefix}`, dwellSec: 150, checkResults: ALL_PASS,
  }), 200, `verification ${orderId}`, { kind: 'accepted' });
  const b = await riderCustody(w, '/rider/custody/begin', code, { orderId, command_id: `${prefix}-b`, custodySealId: a['codeScelle'], sealPhotoRefs: [] });
  attendu(b, 200, `seal ${orderId}`);
  const chain = b.json['chain'] as Json;
  attendu(await appeler(w.custody, 'custody', 'POST', '/produce-shop/secrets/arm', SHOP_ARM_KEY, {
    orderId, command_id: `${prefix}-arm-drop`, kind: 'buyer_drop_code', secret: `DROP-${prefix}`,
  }), 200, `drop arm ${orderId}`);
  for (const etape of ['depart', 'arrive'] as const) attendu(await riderCustody(w, `/rider/transit/${etape}`, code, { orderId, command_id: `${prefix}-${etape}` }), 200, `${etape} ${orderId}`);
  attendu(await riderCustody(w, '/rider/delivery/evidence', code, {
    orderId, command_id: `${prefix}-e`,
    bundle: { taskId: chain['task_id'], packageId: chain['package_id'], custodySealId: a['codeScelle'], artifacts: [], capturedAt: T },
  }), 200, `evidence ${orderId}`);
}

/** Five refused pickup checks on one article: its check locks. */
async function verificationVerrouillee(w: Monde, orderId: string, code: string, ids: string): Promise<void> {
  for (let i = 1; i <= 5; i += 1) {
    attendu(await riderCustody(w, '/rider/verification', code, {
      orderId, command_id: `${ids}${i}`, presentedPickupCode: `FAUX-${i}`, evidenceBundleId: `ev-${ids}${i}`, dwellSec: 150, checkResults: ALL_PASS,
    }), 409, `wrong check ${i} on ${orderId}`, i === 5 ? { reason: 'pickup_check_locked' } : { reason: 'pickup_code_refused' });
  }
}

/** A pay-at-door article at the door, her accord, then refused (the buyer
 *  could not pay), on its way home with the supplier's confirmation, then five
 *  wrong key pairs at the handover: its return handover locks. */
async function retourVerrouille(w: Monde, orderId: string, code: string, ids: string): Promise<void> {
  attendu(await riderCustody(w, '/rider/door/inspection', code, {
    orderId, command_id: `${ids}acc`, inspectionCategory: 'uncategorised_conservative', packageOpened: false, manufacturerSealOpened: false,
    custodySealIntact: true, buyerAccepts: true, startedAt: T, completedAt: T, evidenceBundleId: `sans-photo-porte-${orderId}`,
  }), 200, `accord ${orderId}`);
  attendu(await riderCustody(w, '/rider/door/refusal', code, { orderId, command_id: `${ids}ref`, reasonCode: 'insufficient_balance' }), 200, `refusal ${orderId}`);
  const expire = await objetCustody(w.custody, 'POST', '/door/expire', { orderId, command_id: `${ids}exp`, at: new Date(Date.now() + 16 * 60_000).toISOString() });
  if (expire.status !== 200) throw new Error(`expire ${orderId} → ${expire.status} ${expire.text}`);
  const scelleRetour = (await assignment(w, code))['codeScelleRetour'];
  attendu(await riderCustody(w, '/rider/return/open', code, { orderId, command_id: `${ids}open`, returnSealId: scelleRetour }), 200, `return open ${orderId}`);
  const codeRetour = await attendre('the rider key', async () => {
    const v = (await assignment(w, code))['codeRetour'];
    return typeof v === 'string' ? v : undefined;
  });
  await intake(w, '/intake/retour/verify', { command_id: `${ids}sv`, orderId, code: codeRetour });
  await arme(w, orderId, 'seller_return_acceptance');
  for (let i = 1; i <= 5; i += 1) {
    attendu(await riderCustody(w, '/rider/return/handover', code, { orderId, command_id: `${ids}h${i}`, sellerKey: `ZZ${i}-ZZZ`, riderKey: codeRetour }),
      409, `wrong pair ${i} on ${orderId}`, { reason: i === 5 ? 'return_handover_locked' : 'return_two_key_refused' });
  }
}

export interface TroisVerrous {
  /** The package course: X's pickup check locked, Y's buyer's code locked. */
  readonly colis: { readonly assignmentId: string; readonly riderId: string; readonly X: string; readonly Y: string };
  /** The pay-at-door course whose return handover locked. */
  readonly retour: { readonly assignmentId: string; readonly riderId: string; readonly R: string };
}

export async function troisVerrous(w: Monde, tag: string): Promise<TroisVerrous> {
  const X = `ord-${tag}-x`;
  const Y = `ord-${tag}-y`;
  const R = `ord-${tag}-r`;
  const riderColis = `rider-${tag}-colis`;
  const riderRetour = `rider-${tag}-retour`;

  // ── The package course ──
  const colis = await courseConfiee(w, [X, Y], riderColis, `${tag}c`, 'FULL_PREPAY');
  await verificationVerrouillee(w, X, colis.code, `${tag}-px`);
  await jusquaLaPorte(w, Y, colis.code, `${tag}y`);
  attendu(await riderCustody(w, '/rider/door/inspection', colis.code, {
    orderId: Y, command_id: `${tag}-yi`, inspectionCategory: 'uncategorised_conservative', packageOpened: false, manufacturerSealOpened: false,
    custodySealIntact: true, buyerAccepts: true, startedAt: T, completedAt: T, evidenceBundleId: `sans-photo-porte-${Y}`,
  }), 200, 'inspection Y');
  for (let i = 1; i <= 5; i += 1) {
    attendu(await riderCustody(w, '/rider/delivery/drop', colis.code, { orderId: Y, command_id: `${tag}-yd${i}`, dropCode: `FAUX-${i}` }),
      409, `wrong drop ${i} on Y`, { reason: i === 5 ? 'drop_code_locked' : 'drop_code_refused' });
  }

  // ── The return course ──
  const retour = await courseConfiee(w, [R], riderRetour, `${tag}r`, DOOR);
  await jusquaLaPorte(w, R, retour.code, `${tag}r`);
  await retourVerrouille(w, R, retour.code, `${tag}-r`);

  return {
    colis: { assignmentId: colis.assignmentId, riderId: riderColis, X, Y },
    retour: { assignmentId: retour.assignmentId, riderId: riderRetour, R },
  };
}

/**
 * One prepaid article: four wrong pickup checks, the right one, the seal and
 * the road to her door — then one more wrong check, the fifth refusal of the
 * file. It strikes after the step it guards is done: no lock holds.
 */
export async function controleApresScelle(w: Monde, tag: string): Promise<{ X: string }> {
  const X = `ord-${tag}-x`;
  const course = await courseConfiee(w, [X], `rider-${tag}`, tag, 'FULL_PREPAY');
  for (let i = 1; i <= 4; i += 1) {
    attendu(await riderCustody(w, '/rider/verification', course.code, {
      orderId: X, command_id: `${tag}-p${i}`, presentedPickupCode: `FAUX-${i}`, evidenceBundleId: `ev-${tag}-p${i}`, dwellSec: 150, checkResults: ALL_PASS,
    }), 409, `wrong check ${i} on ${X}`, { reason: 'pickup_code_refused' });
  }
  await jusquaLaPorte(w, X, course.code, `${tag}x`);
  attendu(await riderCustody(w, '/rider/verification', course.code, {
    orderId: X, command_id: `${tag}-p5`, presentedPickupCode: 'FAUX-5', evidenceBundleId: `ev-${tag}-p5`, dwellSec: 150, checkResults: ALL_PASS,
  }), 409, `a check after the seal on ${X}`);
  return { X };
}

/**
 * One prepaid article: four wrong pickup checks, the right one, then one more
 * wrong check — the fifth refusal, after the check passed, so no lock holds —
 * then the founder cancels that check from his desk (« Le coursier ne revient
 * pas »): the check is to pass again, and the five refusals lock it.
 */
export async function controleAnnule(w: Monde, tag: string): Promise<{ X: string }> {
  const X = `ord-${tag}-x`;
  const course = await courseConfiee(w, [X], `rider-${tag}`, tag, 'FULL_PREPAY');
  for (let i = 1; i <= 4; i += 1) {
    attendu(await riderCustody(w, '/rider/verification', course.code, {
      orderId: X, command_id: `${tag}-p${i}`, presentedPickupCode: `FAUX-${i}`, evidenceBundleId: `ev-${tag}-p${i}`, dwellSec: 150, checkResults: ALL_PASS,
    }), 409, `wrong check ${i} on ${X}`, { reason: 'pickup_code_refused' });
  }
  const a = await assignment(w, course.code);
  attendu(await riderCustody(w, '/rider/verification', course.code, {
    orderId: X, command_id: `${tag}-v`, presentedPickupCode: a['codeVerification'], evidenceBundleId: `ev-${tag}-v`, dwellSec: 150, checkResults: ALL_PASS,
  }), 200, `verification ${X}`, { kind: 'accepted' });
  attendu(await riderCustody(w, '/rider/verification', course.code, {
    orderId: X, command_id: `${tag}-p5`, presentedPickupCode: 'FAUX-5', evidenceBundleId: `ev-${tag}-p5`, dwellSec: 150, checkResults: ALL_PASS,
  }), 409, `a stray check after the right one on ${X}`);
  attendu(await ops(w, '/ops/course/coursier-absent', { command_id: `${tag}-absent`, orderId: X }), 200, `the founder cancels the check on ${X}`, { status: 'annule' });
  return { X };
}

export interface DeuxVerrousUneCourse {
  readonly assignmentId: string;
  readonly riderId: string;
  /** Its pickup check locked: never picked up. */
  readonly X: string;
  /** Carried, refused at the door, its return handover locked. */
  readonly Y: string;
}

/**
 * ONE pay-at-door course of two articles holding both new locks: X's pickup
 * check refused five times, the course going on with Y alone, Y refused at
 * the door and on its way home, five wrong key pairs at its handover.
 */
export async function deuxVerrousUneCourse(w: Monde, tag: string): Promise<DeuxVerrousUneCourse> {
  const X = `ord-${tag}-x`;
  const Y = `ord-${tag}-y`;
  const riderId = `rider-${tag}`;
  const course = await courseConfiee(w, [X, Y], riderId, tag, DOOR);
  await verificationVerrouillee(w, X, course.code, `${tag}-px`);
  await jusquaLaPorte(w, Y, course.code, `${tag}y`);
  await retourVerrouille(w, Y, course.code, `${tag}-y`);
  return { assignmentId: course.assignmentId, riderId, X, Y };
}
