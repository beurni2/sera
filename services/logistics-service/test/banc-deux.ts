import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deserialize } from 'node:v8';
import { Miniflare } from 'miniflare';
import { createManualConnectivity } from '../../../apps/rider-app/src/offline/connectivity';
import { httpShiftActs } from '../../../apps/rider-app/src/net/shift-acts';
import { httpRiderSession } from '../../../apps/rider-app/src/net/httpRiderSession';
import { httpCourses } from '../../../apps/dispatch-console/src/courses-port';

/**
 * ═══ THE TWO SHIPPED WORKERS, WIRED TO EACH OTHER — a set-up, not a test ═══
 *
 * Logistics' `CUSTODY` binding reaches the real custody Worker and custody's
 * `LOGISTICS` binding the real logistics Worker, as manifeste.e2e and
 * colis-perdu.e2e wire them. The rider app's own ports make the rider's
 * gestures and the dispatch console's own port makes the founder's.
 *
 * The wire between them RECORDS every call logistics makes, and can bend the
 * road in exactly two ways, never more:
 *
 *   · SILENT — while `silencieuse` is set, every call throws, as a Worker
 *     that is down does;
 *   · HELD — the one call `retenir` names waits until the test lets it go,
 *     then reaches the real custody and gets custody's own answer. An
 *     outbound call never holds the object's input gate, so other requests
 *     run while it waits (stockage-borne.e2e's hold).
 *
 * It never answers in custody's place. The logistics object keeps its state
 * in `dir`, so a test can stop it, edit what it stored and start the same
 * object again (`redemarrer`), as reprendre.e2e edits a kept fact; custody's
 * objects keep theirs in `dirCustody` (`redemarrerCustody`), so a test can put
 * one order's file back to an earlier moment. It throws rather than asserting.
 */

export const OPS = 'test-ops-banc';
export const INTAKE = 'test-intake-banc';
export const VERIFY = 'test-verify-banc';
export const CUSTODY_OPS = 'test-custody-ops-banc';
export const PRODUCE_KEY = 'test-produce-key-banc';
const SHOP_ARM_KEY = 'test-shop-arm-key-banc';
export const LIVREE_KEY = 'test-course-livree-key-banc';
export const SUPPLIER = 'supplier-banc-1';

const ICI = import.meta.dirname;
const LOGISTICS_SCRIPT = join(ICI, '..', 'dist-worker', 'worker.mjs');
const CUSTODY_SCRIPT = join(ICI, '..', '..', 'custody-service', 'dist-worker', 'worker.mjs');

export const T = '2026-12-03T09:00:00.000Z';
export const LOC = { zone: 'Zogona, Ouagadougou', landmark: "À l'échangeur", directions: 'Après le rond-point', maskedRelay: '' };
export const WIN = { start: T, end: '2026-12-03T16:00:00.000Z' };
export const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };

export type Json = Record<string, unknown>;

export interface Banc {
  logistics: Miniflare;
  custody: Miniflare;
  /** Where the logistics object keeps its state. */
  readonly dir: string;
  /** Where custody's objects keep theirs. */
  readonly dirCustody: string;
  /** Every call logistics made to custody: path and body (a GET's query). */
  readonly appels: { path: string; corps: string }[];
  silencieuse: boolean;
  retenir(match: (path: string, corps: string) => boolean): { arrivee: () => Promise<void>; lacher: () => void };
  /**
   * Stops logistics, runs `pendant` on its stored state, starts the same object
   * again — with no custody binding, or no key to custody's produce door, when
   * `sans` says so (a release whose settings are missing one).
   */
  redemarrer(pendant?: (dir: string) => void, sans?: Sans): Promise<void>;
  /** Stops custody, runs `pendant` on its stored state, starts the same objects again. */
  redemarrerCustody(pendant?: (dir: string) => void): Promise<void>;
  fermer(): Promise<void>;
}

/** What a logistics start may be missing. */
export interface Sans {
  custody?: boolean;
  cleProduce?: boolean;
}

export function banc(): Banc {
  const dir = mkdtempSync(join(tmpdir(), 'banc-logistics-'));
  const dirCustody = mkdtempSync(join(tmpdir(), 'banc-custody-'));
  const appels: { path: string; corps: string }[] = [];
  let quand: ((path: string, corps: string) => boolean) | undefined;
  let arrive = (): void => undefined;
  let lache: Promise<void> = Promise.resolve();
  const b = {
    dir,
    dirCustody,
    appels,
    silencieuse: false,
  } as Banc;
  const demarrerCustody = (): Miniflare => new Miniflare({
    modules: [{ type: 'ESModule', path: 'custody-worker.mjs', contents: readFileSync(CUSTODY_SCRIPT, 'utf8') }],
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: dirCustody,
    serviceBindings: { LOGISTICS: ((request: Request) => b.logistics.dispatchFetch(request.url, request as never)) as never },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: CUSTODY_OPS,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SHOP_ARM_SECRET: SHOP_ARM_KEY,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
    },
  });
  const binding = async (request: Request): Promise<Response> => {
    if (b.silencieuse) throw new Error('custody is down');
    const url = new URL(request.url);
    const corps = request.method === 'POST' ? await request.clone().text() : url.search;
    appels.push({ path: url.pathname, corps });
    if (quand?.(url.pathname, corps) === true) {
      quand = undefined;
      arrive();
      await lache;
    }
    return b.custody.dispatchFetch(request.url, request as never) as never;
  };
  const demarrer = (sans: Sans = {}): Miniflare =>
    new Miniflare({
      modules: true,
      scriptPath: LOGISTICS_SCRIPT,
      durableObjects: { LOGISTICS: 'LogisticsDO' },
      durableObjectsPersist: dir,
      serviceBindings: sans.custody === true ? {} : { CUSTODY: binding as never },
      bindings: {
        SERA_OPS_SECRET: OPS,
        SERA_INTAKE_SECRET: INTAKE,
        SERA_RIDER_VERIFY_SECRET: VERIFY,
        ...(sans.cleProduce === true ? {} : { SERA_PRODUCE_SECRET: PRODUCE_KEY }),
        SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
      },
    });
  Object.assign(b, {
    logistics: demarrer(),
    custody: demarrerCustody(),
    retenir: (match: (path: string, corps: string) => boolean) => {
      let lacher = (): void => undefined;
      lache = new Promise<void>((r) => (lacher = r));
      const arrivee = new Promise<void>((r) => (arrive = r));
      quand = match;
      return {
        arrivee: () => Promise.race([arrivee, new Promise<never>((_, non) => setTimeout(() => non(new Error('the held custody call never came')), 15_000))]),
        lacher: () => lacher(),
      };
    },
    redemarrer: async (pendant?: (d: string) => void, sans?: Sans) => {
      await b.logistics.dispose();
      pendant?.(dir);
      b.logistics = demarrer(sans);
    },
    redemarrerCustody: async (pendant?: (d: string) => void) => {
      await b.custody.dispose();
      pendant?.(dirCustody);
      b.custody = demarrerCustody();
    },
    fermer: async () => {
      await Promise.all([b.logistics.dispose(), b.custody.dispose()]);
    },
  });
  return b;
}

export async function ops(b: Banc, path: string, body?: unknown): Promise<{ status: number; json: Json }> {
  const res = await b.logistics.dispatchFetch(`http://logistics${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${OPS}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

export async function intake(b: Banc, path: string, body: unknown): Promise<{ status: number; json: Json }> {
  const res = await b.logistics.dispatchFetch(`http://logistics${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${INTAKE}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

async function intakeOk(b: Banc, path: string, body: unknown): Promise<Json> {
  const r = await intake(b, path, body);
  if (r.status !== 200) throw new Error(`${path} answered ${r.status}: ${JSON.stringify(r.json)}`);
  return r.json;
}

export async function riderCustody(b: Banc, path: string, code: string, body: unknown): Promise<{ status: number; json: Json }> {
  const res = await b.custody.dispatchFetch(`http://custody${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${code}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

export async function riderDoor(b: Banc, path: string, code: string, body: unknown = {}): Promise<{ status: number; json: Json }> {
  const res = await b.logistics.dispatchFetch(`http://logistics${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${code}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

export function appPorts(b: Banc) {
  const fetchFn = ((url: string, init?: RequestInit) => b.logistics.dispatchFetch(url, init as never)) as never;
  const net = createManualConnectivity('online');
  return { acts: httpShiftActs('http://logistics', net, fetchFn), session: httpRiderSession('http://logistics', net, fetchFn) };
}

/** The dispatch console's OWN port. */
export function desk(b: Banc) {
  const fetchFn = ((url: string, init?: RequestInit) => b.logistics.dispatchFetch(url, init as never)) as never;
  return httpCourses('http://logistics', OPS, fetchFn);
}

export async function moi(b: Banc, code: string): Promise<Json> {
  const res = await b.logistics.dispatchFetch('http://logistics/rider/moi', { headers: { Authorization: `Bearer ${code}` } });
  if (res.status !== 200) throw new Error(`/rider/moi answered ${res.status}`);
  return ((await res.json()) as Json)['rider'] as Json;
}

export async function tableau(b: Banc): Promise<Json> {
  return (await ops(b, '/ops/board')).json['board'] as Json;
}

/** Custody's own ledger: who holds the order's package now. */
export async function gardien(b: Banc, orderId: string): Promise<unknown> {
  const res = await b.custody.dispatchFetch(`http://custody/ops/ledger?orderId=${orderId}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
  return ((await res.json()) as Json)['currentCustodian'];
}

export async function attendre<V>(lire: () => Promise<V>, fini: (v: V) => boolean, pourquoi: string, maxMs = 30_000): Promise<V> {
  let v = await lire();
  for (let i = 0; i < maxMs / 250 && !fini(v); i += 1) {
    await new Promise((r) => setTimeout(r, 250));
    v = await lire();
  }
  if (!fini(v)) throw new Error(`${pourquoi} — last: ${JSON.stringify(v)}`);
  return v;
}

/** A rider registered, certified, with a code, his privacy notice read and on shift. */
export async function coursier(b: Banc, riderId: string, tag: string): Promise<string> {
  await ops(b, '/ops/riders', { riderId, displayName: `Boss ${tag}`, phoneAlias: tag });
  await ops(b, '/ops/riders/certify', { riderId, certified: true });
  const code = (await ops(b, '/ops/rider-code/mint', { riderId })).json['code'] as string;
  const { acts } = appPorts(b);
  await acts.ackPrivacy(code);
  const shift = await acts.startShift(code);
  if (!shift.ok) throw new Error(`start refused: ${JSON.stringify(shift)}`);
  return code;
}

/** Paid and ready (one order, or a package of several), composed: answers the task. */
export async function commande(
  b: Banc, orderIds: readonly string[], tag: string,
  paymentMode: 'FULL_PREPAY' | 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR' = 'FULL_PREPAY',
): Promise<string> {
  const COLIS = { packageId: `col-${tag}`, orderIds: [...orderIds] };
  for (const o of orderIds) {
    await intakeOk(b, '/intake/funding', { orderId: o, status: 'funded', paymentMode, asOf: T, ...(orderIds.length > 1 ? { package: COLIS } : {}) });
    await intakeOk(b, '/intake/readiness', { orderId: o, ready: true, asOf: T, supplierRef: SUPPLIER });
  }
  const composed = await ops(b, '/ops/task', {
    command_id: `${tag}-t`, orderId: orderIds[0], location: LOC, window: WIN,
    ...(orderIds.length > 1 ? { articles: orderIds.map((o, i) => ({ orderId: o, libelle: `Article ${i + 1}` })) } : {}),
  });
  if (composed.status !== 200) throw new Error(`compose answered ${composed.status}: ${JSON.stringify(composed.json)}`);
  return composed.json['taskId'] as string;
}

/** The founder gives the task to the rider: answers the assignment. */
export async function confier(b: Banc, taskId: string, riderId: string, tag: string): Promise<string> {
  const granted = await ops(b, '/ops/assign', { command_id: `${tag}-a`, taskId, riderId });
  if (granted.status !== 200) throw new Error(`assign answered ${granted.status}: ${JSON.stringify(granted.json)}`);
  return (granted.json['assignment'] as Json)['assignmentId'] as string;
}

/** Accepted on the rider's own port, and the supplier confirms the code the rider says. */
export async function accepter(b: Banc, code: string, assignmentId: string, orderId: string, tag: string): Promise<void> {
  const accepted = await appPorts(b).acts.accepterCourse(code, assignmentId);
  if (!accepted.ok) throw new Error(`accept refused: ${JSON.stringify(accepted)}`);
  const lu = await appPorts(b).session.signIn(code);
  if (!lu.ok) throw new Error('sign-in refused');
  await intakeOk(b, '/intake/ramassage/verify', { command_id: `${tag}-ram`, orderId, code: lu.session.assignment?.codeRamassage });
}

/** A course from paid to accepted, its stall code confirmed. */
export async function courseAcceptee(b: Banc, orderIds: readonly string[], riderId: string, code: string, tag: string): Promise<{ taskId: string; assignmentId: string }> {
  const taskId = await commande(b, orderIds, tag);
  const assignmentId = await confier(b, taskId, riderId, tag);
  await accepter(b, code, assignmentId, orderIds[0]!, tag);
  return { taskId, assignmentId };
}

/** Each named article checked at the stall on the rider's own door (and sealed unless told otherwise). */
export async function prisEnCharge(
  b: Banc, orderIds: readonly string[], code: string, opts: { sceller?: boolean; dwellSec?: number } = {},
): Promise<{ codeScelle: string; chains: Record<string, Json> }> {
  for (const o of orderIds) {
    await attendre(async () => {
      const res = await b.custody.dispatchFetch(`http://custody/ops/ledger?orderId=${o}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
      await res.text();
      return res.status;
    }, (s) => s === 200, `custody chain ${o} never opened`);
  }
  const signed = await appPorts(b).session.signIn(code);
  if (!signed.ok) throw new Error('sign-in refused');
  const a = signed.session.assignment!;
  const chains: Record<string, Json> = {};
  for (const o of orderIds) {
    const v = await riderCustody(b, '/rider/verification', code, {
      orderId: o, command_id: `v-${o}`, presentedPickupCode: a.codeVerification, checkResults: ALL_PASS, dwellSec: opts.dwellSec ?? 150, evidenceBundleId: `ev-${o}`,
    });
    if (v.json['kind'] !== 'accepted') throw new Error(`check refused: ${JSON.stringify(v.json)}`);
    if (opts.sceller === false) continue;
    const s = await riderCustody(b, '/rider/custody/begin', code, { orderId: o, command_id: `b-${o}`, custodySealId: a.codeScelle, sealPhotoRefs: [] });
    if (s.status !== 200) throw new Error(`seal refused: ${JSON.stringify(s.json)}`);
    chains[o] = s.json['chain'] as Json;
  }
  return { codeScelle: a.codeScelle as string, chains };
}

/** One article carried to her door and dropped with her code, on the rider's own door. */
export async function livrerArticle(b: Banc, orderId: string, code: string, chain: Json, codeScelle: string): Promise<void> {
  const drop = `DROP-${orderId}`;
  const armed = await b.custody.dispatchFetch('http://custody/produce-shop/secrets/arm', {
    method: 'POST', headers: { Authorization: `Bearer ${SHOP_ARM_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ orderId, command_id: `arm-${orderId}`, kind: 'buyer_drop_code', secret: drop }),
  });
  if (armed.status !== 200) throw new Error(`drop code not armed: ${armed.status}`);
  await armed.text();
  for (const etape of ['depart', 'arrive'] as const) {
    const r = await riderCustody(b, `/rider/transit/${etape}`, code, { orderId, command_id: `${etape}-${orderId}` });
    if (r.status !== 200) throw new Error(`${etape}: ${JSON.stringify(r.json)}`);
  }
  const e = await riderCustody(b, '/rider/delivery/evidence', code, {
    orderId, command_id: `e-${orderId}`, bundle: { taskId: chain['task_id'], packageId: chain['package_id'], custodySealId: codeScelle, artifacts: [], capturedAt: T },
  });
  if (e.status !== 200) throw new Error(`evidence: ${JSON.stringify(e.json)}`);
  await riderCustody(b, '/rider/door/inspection', code, {
    orderId, command_id: `i-${orderId}`, inspectionCategory: 'uncategorised_conservative', packageOpened: false, manufacturerSealOpened: false,
    custodySealIntact: true, buyerAccepts: true, startedAt: T, completedAt: T, evidenceBundleId: `sans-photo-porte-${orderId}`,
  });
  const d = await riderCustody(b, '/rider/delivery/drop', code, { orderId, command_id: `d-${orderId}`, dropCode: drop });
  if (d.status !== 200) throw new Error(`drop: ${JSON.stringify(d.json)}`);
}

/** Every stored value of the logistics object whose key starts with `prefix`, read off its SQLite file. */
export function stockes(dir: string, prefix: string): Map<string, unknown> {
  const out = new Map<string, unknown>();
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.sqlite') && e.name !== 'metadata.sqlite') {
        // The Worker keeps writing this file while the test reads it; without a
        // busy wait a read that lands on a write throws « database is locked ».
        const db = new DatabaseSync(p, { readOnly: true, timeout: 2_000 });
        try {
          for (const row of db.prepare('SELECT key, value FROM _cf_KV').all() as { key: string; value: Uint8Array }[]) {
            if (row.key.startsWith(prefix)) out.set(row.key, deserialize(Buffer.from(row.value)));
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
