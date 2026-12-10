import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deserialize } from 'node:v8';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { objetCustody } from './objet-custody';
import { httpCustodyActs, type CustodyAnswer } from '../../../apps/rider-app/src/net/custody-acts';
import { createManualConnectivity } from '../../../apps/rider-app/src/offline/connectivity';
import { httpShiftActs } from '../../../apps/rider-app/src/net/shift-acts';
import { httpRiderSession } from '../../../apps/rider-app/src/net/httpRiderSession';

/**
 * ═══ PORTE-FICHIER-1 — A PARCEL'S FILE TAKES ROWS ONLY FROM THE RIDER WHO
 * HOLDS ITS COURSE, A WRONG PICKUP CHECK OR RETURN KEY LOCKS AFTER FIVE, AND
 * THE RIDER DOOR HAS A CEILING PER ADDRESS ═══
 *
 * SE-I05: « Pickup also requires assigned session + `pickupVerificationCode`.
 * Delivery requires assigned session + `buyerDropCode` + … ». Sera-Build-Spec
 * §2, the rider app MUST NOT reach « unassigned data ». §6.5: « custody stays
 * with courier/hub until a supplier two-key return handoff ».
 *
 * NO STAND-IN CARRIES THE SEAM. Custody's shipped bundle runs behind the REAL
 * logistics Worker, bundled here in memory from its own source (its
 * `dist-worker` is not built before this package's tests). Logistics' answer
 * to « does this rider hold this order's accepted course » is its own book's.
 * Between the two Workers sit two pass-throughs that only COUNT and RECORD:
 * nothing answers in either Worker's place. Shop+'s progress door is the one
 * stand-in (another repository): it records what reached it and answers
 * `200`, as `porte-holder.e2e.test.ts` certifies it.
 *
 * Every outcome is asked of the custody FILE — its attestations, ledger,
 * events and head, and, once the runtime is down, its stored rows — never of
 * the response alone.
 */

const CUSTODY_SCRIPT = join(import.meta.dirname, '..', 'dist-worker', 'worker.mjs');
const LOGISTICS_ENTRY = join(import.meta.dirname, '..', '..', 'logistics-service', 'worker', 'index.ts');

const OPS = 'test-ops-porte-fichier';
const INTAKE = 'test-intake-porte-fichier';
const VERIFY = 'test-verify-porte-fichier';
const CUSTODY_OPS = 'test-custody-ops-porte-fichier';
const PRODUCE_KEY = 'test-produce-key-porte-fichier';
const SHOP_ARM_KEY = 'test-shop-arm-key-porte-fichier';
const SHOP_WIRE_KEY = 'test-shop-wire-key-porte-fichier';
const LIVREE_KEY = 'test-course-livree-key-porte-fichier';
const SUPPLIER = 'supplier-porte-fichier-1';
const TIMEOUT = 180_000;

const T = '2026-12-02T09:00:00.000Z';
const LOC = { zone: 'Zogona, Ouagadougou', landmark: "À l'échangeur", directions: '', maskedRelay: '' };
const WIN = { start: T, end: '2026-12-02T16:00:00.000Z' };
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };
const DOOR = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR';

type Json = Record<string, unknown>;

let logisticsBundle = '';
beforeAll(async () => {
  // The same flags as logistics' own `bundle:worker`, written to memory only.
  const out = await build({
    entryPoints: [LOGISTICS_ENTRY],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    conditions: ['import'],
    define: { __SERA_RELEASE__: "'dev'", __SERA_CANON__: "'dev'" },
    write: false,
    logLevel: 'silent',
  });
  logisticsBundle = out.outputFiles[0]!.text;
}, 60_000);

const dirs: string[] = [];
const freshDir = (tag: string): string => {
  const d = mkdtempSync(join(tmpdir(), `porte-fichier-${tag}-`));
  dirs.push(d);
  return d;
};
let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose().catch(() => undefined)));
  live = [];
});
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** What crossed between the two Workers, recorded by the pass-throughs. */
interface Seen {
  /** Every call custody made to logistics (the rider-code book included). */
  versLogistique: { path: string; body: Json }[];
  /** Every producer arm logistics made at custody, with custody's status. */
  arms: { orderId: string; kind: string; status: number }[];
  /** What reached Shop+'s progress door. */
  shop: { path: string; body: Json }[];
}

/** Read by the pass-throughs on every call, so a relaunched custody is the one they reach. */
interface Hold {
  custody?: Miniflare;
  logistics?: Miniflare;
  /** An arm of this kind does not land: the transport answers 503 and keeps
   *  logistics' own request, to be delivered late (`livrerRetenus`). */
  retenir?: string;
  retenus: { url: string; headers: Record<string, string>; text: string }[];
  /** Logistics answers who the code is and leaves the course out. */
  sansCourse?: boolean;
}

interface World {
  hold: Hold;
  logistics: Miniflare;
  custody: Miniflare;
  custodyDir: string;
  seen: Seen;
}

function spawnLogistics(hold: Hold, seen: Seen): Miniflare {
  const mf = new Miniflare({
    modules: [{ type: 'ESModule', path: 'logistics-worker.mjs', contents: logisticsBundle }],
    compatibilityDate: '2025-07-05',
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: freshDir('logistics'),
    serviceBindings: {
      CUSTODY: async (request: Request) => {
        const path = new URL(request.url).pathname;
        const text = request.method === 'GET' ? '' : await request.text();
        if (path === '/produce/secrets/arm' && hold.retenir !== undefined && (JSON.parse(text) as Json)['kind'] === hold.retenir) {
          hold.retenus.push({ url: request.url, headers: Object.fromEntries(request.headers), text });
          return Response.json({ ok: false, reason: 'held_in_transit' }, { status: 503 });
        }
        const res = (await hold.custody!.dispatchFetch(request.url, {
          method: request.method,
          headers: Object.fromEntries(request.headers),
          ...(text !== '' ? { body: text } : {}),
        })) as unknown as Response;
        if (path === '/produce/secrets/arm') {
          const body = JSON.parse(text) as Json;
          seen.arms.push({ orderId: String(body['orderId']), kind: String(body['kind']), status: res.status });
        }
        return res;
      },
    },
    bindings: {
      SERA_OPS_SECRET: OPS,
      SERA_INTAKE_SECRET: INTAKE,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
    },
  });
  live.push(mf);
  return mf;
}

function spawnCustody(
  hold: Hold,
  seen: Seen,
  dir: string,
  opts: { shopWired?: boolean; ceiling?: number } = {},
): Miniflare {
  const mf = new Miniflare({
    modules: [{ type: 'ESModule', path: 'custody-worker.mjs', contents: readFileSync(CUSTODY_SCRIPT, 'utf8') }],
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: dir,
    serviceBindings: {
      // A pass-through that only counts: the REAL logistics answers.
      LOGISTICS: async (request: Request) => {
        const text = request.method === 'GET' ? '' : await request.text();
        let body: Json = {};
        try { body = JSON.parse(text) as Json; } catch { /* not JSON */ }
        seen.versLogistique.push({ path: new URL(request.url).pathname, body });
        const res = (await hold.logistics!.dispatchFetch(request.url, {
          method: request.method,
          headers: Object.fromEntries(request.headers),
          ...(text !== '' ? { body: text } : {}),
        })) as unknown as Response;
        if (hold.sansCourse !== true || new URL(request.url).pathname !== '/verify/rider-code') return res;
        const reste = (await res.json()) as Json;
        delete reste['courseAcceptee'];
        return Response.json(reste, { status: res.status });
      },
      SHOP_PROGRESS: async (request: Request) => {
        if (request.headers.get('Authorization') !== `Bearer ${SHOP_WIRE_KEY}`) {
          return Response.json({ error: 'unauthorized' }, { status: 401 });
        }
        seen.shop.push({ path: new URL(request.url).pathname, body: (await request.json().catch(() => ({}))) as Json });
        return Response.json({ ok: true, status: 'recorded' });
      },
    },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: CUSTODY_OPS,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SHOP_ARM_SECRET: SHOP_ARM_KEY,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
      ...(opts.shopWired === true ? { SHOP_PROGRESS_SECRET: SHOP_WIRE_KEY } : {}),
    },
    ...(opts.ceiling !== undefined
      ? { ratelimits: { LIMITE_PORTE_LIVREUR: { namespace_id: '3001', simple: { limit: opts.ceiling, period: 60 } } } }
      : {}),
  });
  live.push(mf);
  hold.custody = mf;
  return mf;
}

function monde(opts: { shopWired?: boolean; ceiling?: number } = {}): World {
  const seen: Seen = { versLogistique: [], arms: [], shop: [] };
  const hold: Hold = { retenus: [] };
  hold.logistics = spawnLogistics(hold, seen);
  const custodyDir = freshDir('custody');
  spawnCustody(hold, seen, custodyDir, opts);
  return { hold, logistics: hold.logistics, custody: hold.custody!, custodyDir, seen };
}

/** Custody again, on the same store — the founder setting a secret and redeploying. */
async function relancerCustody(w: World, opts: { shopWired?: boolean }): Promise<void> {
  await w.custody.dispose();
  live = live.filter((m) => m !== w.custody);
  w.custody = spawnCustody(w.hold, w.seen, w.custodyDir, opts);
}

async function ops(mf: Miniflare, path: string, body?: unknown): Promise<Json> {
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${OPS}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return (await res.json()) as Json;
}

async function intake(mf: Miniflare, path: string, body: unknown): Promise<Json> {
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${INTAKE}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(res.status, path).toBe(200);
  return (await res.json()) as Json;
}

async function custodyCall(mf: Miniflare, method: string, path: string, auth: string, body?: unknown, ip?: string): Promise<{ status: number; json: Json; headers: Headers }> {
  const res = await mf.dispatchFetch(`http://custody${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${auth}`,
      'Content-Type': 'application/json',
      ...(ip !== undefined ? { 'CF-Connecting-IP': ip } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: Json = {};
  try { json = JSON.parse(text) as Json; } catch { json = { __raw: text.slice(0, 200) }; }
  return { status: res.status, json, headers: res.headers as unknown as Headers };
}

/** The rider app's own custody port, pointed at the real custody Worker. */
function appCustody(w: World) {
  const fetchFn = ((url: string, init?: RequestInit) => w.custody.dispatchFetch(url, init as never)) as never;
  return httpCustodyActs('http://custody', { current: () => 'online' as const }, fetchFn);
}

function appLogistique(mf: Miniflare) {
  const fetchFn = ((url: string, init?: RequestInit) => mf.dispatchFetch(url, init as never)) as never;
  const net = createManualConnectivity('online');
  return { acts: httpShiftActs('http://logistics', net, fetchFn), session: httpRiderSession('http://logistics', net, fetchFn) };
}
const id = (s: string) => s as never;
/** « La cliente est d'accord », through the app's own port: on a pay-at-door order a money reason comes after it. */
async function sonAccord(acts: ReturnType<typeof appCustody>, orderId: string, code: string, tag: string): Promise<void> {
  expect(await acts.recordDoorInspection({
    commandId: id(`${tag}-acc`), orderId, inspectionCategory: 'uncategorised_conservative', packageOpened: false, manufacturerSealOpened: false,
    custodySealIntact: true, buyerAccepts: true, startedAt: T, completedAt: T, evidenceBundleId: `eb-${tag}-acc`,
  } as never, code)).toMatchObject({ kind: 'recorded', body: { kind: 'accepted' } });
}

/** A certified rider with a personal code, as the founder makes one. */
async function riderAvecCode(mf: Miniflare, riderId: string, alias: string): Promise<string> {
  const roster = (await ops(mf, '/ops/riders')) as { riders?: { riderId: string }[] };
  if (!(roster.riders ?? []).some((r) => r.riderId === riderId)) {
    await ops(mf, '/ops/riders', { riderId, displayName: riderId, phoneAlias: alias });
    await ops(mf, '/ops/riders/certify', { riderId, certified: true });
  }
  return (await ops(mf, '/ops/rider-code/mint', { riderId }))['code'] as string;
}

/** A course composed, assigned to `riderId`, accepted on his phone, the ramassage confirmed — logistics' whole road. */
async function courseConfiee(mf: Miniflare, orderId: string, riderId: string, prefix: string, paymentMode = 'FULL_PREPAY') {
  await intake(mf, '/intake/funding', { orderId, status: 'funded', paymentMode, asOf: T });
  await intake(mf, '/intake/readiness', { orderId, ready: true, asOf: T, supplierRef: SUPPLIER });
  const composed = await ops(mf, '/ops/task', { command_id: `${prefix}-t`, orderId, location: LOC, window: WIN });
  expect(composed['ok'], JSON.stringify(composed)).toBe(true);
  const code = await riderAvecCode(mf, riderId, prefix);
  const { acts, session } = appLogistique(mf);
  await acts.ackPrivacy(code);
  const shift = await acts.startShift(code);
  if (!shift.ok && (shift as { refus?: string; reason?: string }).refus !== 'already_on_shift' && (shift as { reason?: string }).reason !== 'already_on_shift') {
    throw new Error(`start refused: ${JSON.stringify(shift)}`);
  }
  const granted = await ops(mf, '/ops/assign', { command_id: `${prefix}-a`, taskId: composed['taskId'], riderId });
  expect(granted['ok'], JSON.stringify(granted)).toBe(true);
  const assignmentId = (granted['assignment'] as Json)['assignmentId'] as string;
  const accepted = await acts.accepterCourse(code, assignmentId);
  expect(accepted.ok, JSON.stringify(accepted)).toBe(true);
  const lu = await session.signIn(code);
  if (!lu.ok) throw new Error('sign-in refused');
  expect(await intake(mf, '/intake/ramassage/verify', { command_id: `${prefix}-ram`, orderId, code: lu.session.assignment?.codeRamassage })).toEqual({ ok: true, verdict: 'confirme' });
  return { code, assignmentId };
}

async function attendre<T>(what: string, probe: () => Promise<T | undefined>): Promise<T> {
  for (let i = 0; i < 120; i += 1) {
    const v = await probe();
    if (v !== undefined) return v;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`never: ${what}`);
}

/** The custody file is open, and logistics' arm of `kind` for this order has landed (custody answered 200). */
async function arme(w: World, orderId: string, kind: string): Promise<void> {
  await attendre(`${kind} armed on ${orderId}`, async () =>
    w.seen.arms.some((a) => a.orderId === orderId && a.kind === kind && a.status === 200) ? true : undefined);
}

/** The held arms land: logistics' own requests, delivered late, unchanged. */
async function livrerRetenus(w: World): Promise<void> {
  w.hold.retenir = undefined;
  for (const r of w.hold.retenus.splice(0)) {
    const res = (await w.hold.custody!.dispatchFetch(r.url, { method: 'POST', headers: r.headers, body: r.text })) as unknown as Response;
    const body = JSON.parse(r.text) as Json;
    w.seen.arms.push({ orderId: String(body['orderId']), kind: String(body['kind']), status: res.status });
  }
}

async function assignmentDe(mf: Miniflare, code: string): Promise<Json | null> {
  const res = await mf.dispatchFetch('http://logistics/rider/moi', { headers: { Authorization: `Bearer ${code}` } });
  expect(res.status).toBe(200);
  const json = (await res.json()) as Json;
  return ((json['rider'] as Json)['assignment'] ?? null) as Json | null;
}

/** The holder's road on custody up to (and excluding) the door acts: verified, sealed, on the road, arrived, evidence held. */
async function jusquaLaPorte(w: World, orderId: string, code: string, prefix: string, drop: string): Promise<{ seal: string }> {
  await arme(w, orderId, 'pickup_verification_code');
  const a = (await assignmentDe(w.logistics, code))!;
  const acts = appCustody(w);
  const pv = a['codeVerification'] as string;
  const sc = a['codeScelle'] as string;
  const v = await acts.verifyPickup({ commandId: id(`${prefix}-v`), orderId, presentedPickupCode: pv, evidenceBundleId: `ev-${prefix}`, dwellSec: 150, checkResults: ALL_PASS }, code);
  expect(v, JSON.stringify(v)).toMatchObject({ kind: 'recorded', body: { kind: 'accepted' } });
  const b = await acts.beginCustody({ commandId: id(`${prefix}-b`), orderId, custodySealId: sc, sealPhotoRefs: [] }, code);
  expect(b.kind, JSON.stringify(b)).toBe('recorded');
  const chain = (b as { body: Json }).body['chain'] as Json;
  const armed = await custodyCall(w.custody, 'POST', '/produce-shop/secrets/arm', SHOP_ARM_KEY, { orderId, command_id: `${prefix}-arm-drop`, kind: 'buyer_drop_code', secret: drop });
  expect(armed.status).toBe(200);
  expect((await acts.depart(code, orderId, id(`${prefix}-dep`))).kind).toBe('recorded');
  expect((await acts.arrive(code, orderId, id(`${prefix}-arr`))).kind).toBe('recorded');
  const e = await acts.submitDeliveryEvidence({
    commandId: id(`${prefix}-e`), orderId, custodySealId: sc,
    taskId: String(chain['task_id']), packageId: String(chain['package_id']),
    artifacts: [], capturedAt: T,
  }, code);
  expect(e.kind, JSON.stringify(e)).toBe('recorded');
  return { seal: sc };
}

/** The rider acts a file can take, each with a body the Worker would read whole. */
function lesOnzeActes(acts: ReturnType<typeof appCustody>, orderId: string, code: string, tag: string, k: { pickup: string; seal: string; drop: string; seller: string; rider: string }) {
  return [
    ['verification', () => acts.verifyPickup({ commandId: id(`${tag}-v`), orderId, presentedPickupCode: k.pickup, evidenceBundleId: `ev-${tag}`, dwellSec: 150, checkResults: ALL_PASS }, code)],
    ['custody/begin', () => acts.beginCustody({ commandId: id(`${tag}-b`), orderId, custodySealId: k.seal, sealPhotoRefs: [] }, code)],
    ['transit/depart', () => acts.depart(code, orderId, id(`${tag}-dep`))],
    ['transit/arrive', () => acts.arrive(code, orderId, id(`${tag}-arr`))],
    ['delivery/evidence', () => acts.submitDeliveryEvidence({ commandId: id(`${tag}-e`), orderId, custodySealId: k.seal, taskId: `task-${orderId}`, packageId: `pkg-${orderId}`, artifacts: [], capturedAt: T }, code)],
    ['delivery/drop', () => acts.confirmDrop({ commandId: id(`${tag}-d`), orderId, dropCode: k.drop }, code)],
    ['door/inspection', () => acts.recordDoorInspection({
      commandId: id(`${tag}-i`), orderId, inspectionCategory: 'uncategorised_conservative', packageOpened: false, manufacturerSealOpened: false,
      custodySealIntact: true, buyerAccepts: true, startedAt: T, completedAt: T, evidenceBundleId: `eb-${tag}`,
    } as never, code)],
    ['return/open', () => acts.openReturn({ commandId: id(`${tag}-o`), orderId, returnSealId: `RS-${tag}` }, code)],
    ['door/refusal', () => acts.refuseAtDoor({ commandId: id(`${tag}-r`), orderId, reasonCode: 'insufficient_balance' }, code)],
    ['door/expire', () => acts.expireWindow(code, orderId, id(`${tag}-x`))],
    ['return/handover', () => acts.completeReturn({ commandId: id(`${tag}-h`), orderId, sellerKey: k.seller, riderKey: k.rider }, code)],
  ] as const;
}

/** Everything a refused act could have touched, read through the founder's door. */
async function fichier(w: World, orderId: string): Promise<string> {
  const read = async (p: string) => (await custodyCall(w.custody, 'GET', `${p}?orderId=${orderId}`, CUSTODY_OPS)).json;
  return JSON.stringify({
    ledger: await read('/ops/ledger'),
    events: await read('/ops/events'),
    head: await read('/ops/ledger/verify'),
    att: await read('/ops/attestations'),
    lock: await read('/ops/drop-code/lock'),
  });
}

/** The file's rider rows: checks, seals and door acts, as the attestations list them. */
async function lignes(w: World, orderId: string): Promise<{ total: number; json: string }> {
  const att = (await custodyCall(w.custody, 'GET', `/ops/attestations?orderId=${orderId}`, CUSTODY_OPS)).json;
  const n = (k: string) => ((att[k] ?? []) as unknown[]).length;
  return { total: n('attestations') + n('custodyTaken') + n('doorActs'), json: JSON.stringify(att) };
}

async function alertes(w: World, orderId: string, scenario: string): Promise<Json[]> {
  const events = ((await custodyCall(w.custody, 'GET', `/ops/events?orderId=${orderId}`, CUSTODY_OPS)).json['events'] ?? []) as Json[];
  return events.filter((e) => e['name'] === 'reconciliation.alert.v1' && (e['payload'] as Json)['scenario'] === scenario);
}

/** The rider door's questions to logistics since a mark — never custody's
 *  own message wires, which leave on their alarm. */
function questionsDepuis(w: World, depuis: number): { path: string; body: Json }[] {
  return w.seen.versLogistique.slice(depuis).filter((c) => c.path === '/verify/rider-code');
}

/** Every value custody stored, decoded — read once the runtime is down. */
function stockage(dir: string): string[] {
  const files: string[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.sqlite') && !p.includes('metadata')) files.push(p);
    }
  };
  walk(dir);
  const out: string[] = [];
  for (const file of files) {
    const db = new DatabaseSync(file);
    try {
      if (db.prepare("select name from sqlite_master where type = 'table' and name = '_cf_KV'").all().length === 0) continue;
      const rows = db.prepare('select key, value from _cf_KV').all() as unknown as { key: Uint8Array; value: Uint8Array }[];
      for (const row of rows) out.push(`${Buffer.from(row.key).toString('latin1')}=${JSON.stringify(deserialize(Buffer.from(row.value)))}`);
    } finally {
      db.close();
    }
  }
  return out;
}

const refusePasAssigne = (answer: CustodyAnswer, what: string): void => {
  expect(answer, what).toEqual({ kind: 'refused', reason: 'rider_not_assigned' });
};
/** The same, reported for every act rather than stopping at the first. */
const refusePasAssigneTous = (answer: CustodyAnswer, what: string): void => {
  expect.soft(answer, what).toEqual({ kind: 'refused', reason: 'rider_not_assigned' });
};

describe('only the rider who holds the course writes into a parcel\'s file', () => {
  it('another rider\'s every write act — before the seal and after it — is refused before anything is written, and his name is nowhere in the file', async () => {
    const w = monde();
    const O = 'ord-fichier-etranger';
    const HOLDER = 'rider-fichier-titulaire';
    const STRANGER = 'rider-fichier-etranger';
    const { code } = await courseConfiee(w.logistics, O, HOLDER, 'e1');
    const strangerCode = await riderAvecCode(w.logistics, STRANGER, 'e2');
    await arme(w, O, 'pickup_verification_code');
    const acts = appCustody(w);
    const a = (await assignmentDe(w.logistics, code))!;
    const k = { pickup: a['codeVerification'] as string, seal: a['codeScelle'] as string, drop: 'DROP-ETRANGER', seller: 'AAA-AAA', rider: 'BBB-BBB' };

    // ── before the seal: nobody holds it; the stranger writes nothing ──
    const avant = await fichier(w, O);
    for (const [what, act] of lesOnzeActes(acts, O, strangerCode, 'pre', k)) refusePasAssigneTous(await act(), `before the seal: ${what}`);
    expect.soft(await fichier(w, O), 'the file did not move before the seal').toBe(avant);

    // ── the holder verifies and seals: his course, his acts ──
    const v = await acts.verifyPickup({ commandId: id('e1-v'), orderId: O, presentedPickupCode: k.pickup, evidenceBundleId: 'ev-e1', dwellSec: 150, checkResults: ALL_PASS }, code);
    expect(v).toMatchObject({ kind: 'recorded', body: { kind: 'accepted' } });
    expect((await acts.beginCustody({ commandId: id('e1-b'), orderId: O, custodySealId: k.seal, sealPhotoRefs: [] }, code)).kind).toBe('recorded');

    // ── after the seal: the same, every act ──
    const apres = await fichier(w, O);
    for (const [what, act] of lesOnzeActes(acts, O, strangerCode, 'post', k)) refusePasAssigneTous(await act(), `after the seal: ${what}`);
    expect.soft(await fichier(w, O), 'the file did not move after the seal').toBe(apres);
    expect.soft((await lignes(w, O)).json, 'his name is in no attestation').not.toContain(STRANGER);

    // An order with no custody file at all: the refusal comes from the door, not the object.
    const NF = 'ord-fichier-jamais-ouvert';
    const sansFichier = await custodyCall(w.custody, 'POST', '/rider/door/refusal', strangerCode, { orderId: NF, command_id: 'nf-r', reasonCode: 'insufficient_balance' });
    expect.soft(sansFichier).toMatchObject({ status: 403, json: { ok: false, reason: 'rider_not_assigned' } });
    // The two closing acts go on to the object under the router's mark: the
    // same 403 there, never a word on whether the file exists, nothing opened.
    const fermants: [string, Json][] = [
      ['/rider/delivery/drop', { orderId: NF, command_id: 'nf-d', dropCode: 'DROP-NF' }],
      ['/rider/return/handover', { orderId: NF, command_id: 'nf-h', sellerKey: 'AAA-AAA', riderKey: 'BBB-BBB' }],
    ];
    for (const [path, body] of fermants) {
      expect.soft(await custodyCall(w.custody, 'POST', path, strangerCode, body), `${path} on an unopened order`).toMatchObject({ status: 403, json: { ok: false, reason: 'rider_not_assigned' } });
    }
    expect.soft(await custodyCall(w.custody, 'GET', `/ops/ledger?orderId=${NF}`, CUSTODY_OPS), 'still no file').toMatchObject({ status: 409, json: { reason: 'order_not_open' } });

    await w.custody.dispose();
    live = live.filter((m) => m !== w.custody);
    const stored = stockage(w.custodyDir);
    // The read is real: the holder's own acts are in the store.
    expect(stored.filter((row) => row.includes(HOLDER)).length, 'the holder is in the store').toBeGreaterThan(0);
    expect(stored.filter((row) => row.includes(STRANGER)), 'his name in no stored value').toEqual([]);
  }, TIMEOUT);

  it('the holder runs his whole course on the same doors — pickup, seal, road, door, a refusal and its window, a return and its two-key handover; a door act costs ONE call to logistics, a pickup act two', async () => {
    const w = monde();
    const O = 'ord-fichier-titulaire';
    const HOLDER = 'rider-fichier-route';
    const { code } = await courseConfiee(w.logistics, O, HOLDER, 'r1', DOOR);
    const acts = appCustody(w);
    await jusquaLaPorte(w, O, code, 'r1', 'DROP-R1');
    await sonAccord(acts, O, code, 'r1');

    // A door act asks logistics ONCE: identity and course in one answer.
    // (Only the door's questions are counted: custody's own message wires
    // to logistics leave on their alarm, at their own time.)
    const avantRefus = w.seen.versLogistique.length;
    const refus = await acts.refuseAtDoor({ commandId: id('r1-ref'), orderId: O, reasonCode: 'insufficient_balance' }, code);
    expect(refus, JSON.stringify(refus)).toMatchObject({ kind: 'recorded', body: { kind: 'window_opened' } });
    const appels = questionsDepuis(w, avantRefus);
    expect(appels.map((c) => c.body)).toEqual([{ code, orderId: O }]);

    // His own tap on the window is judged by custody's clock — a refusal he may send, and it is written.
    const tot = await acts.expireWindow(code, O, id('r1-x1'));
    expect(tot).toEqual({ kind: 'refused', reason: 'window_not_expired' });
    // The window passes on custody's clock (the test harness's road to the object attests it).
    const expired = await objetCustody(w.custody, 'POST', '/door/expire', { orderId: O, command_id: 'r1-exp', at: new Date(Date.now() + 16 * 60_000).toISOString() });
    expect(expired.status, expired.text).toBe(200);
    const scelleRetour = (await assignmentDe(w.logistics, code))!['codeScelleRetour'] as string;
    const ouvert = await acts.openReturn({ commandId: id('r1-o'), orderId: O, returnSealId: scelleRetour }, code);
    expect(ouvert, JSON.stringify(ouvert)).toMatchObject({ kind: 'recorded', body: { kind: 'return_opened' } });

    const codeRetour = await attendre('the rider key on the session', async () => {
      const x = await assignmentDe(w.logistics, code);
      return typeof x?.['codeRetour'] === 'string' ? (x['codeRetour'] as string) : undefined;
    });
    const verdict = await w.logistics.dispatchFetch('http://logistics/intake/retour/verify', {
      method: 'POST',
      headers: { Authorization: `Bearer ${INTAKE}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ command_id: 'r1-sv', orderId: O, code: codeRetour }),
    });
    expect(((await verdict.json()) as Json)['verdict']).toBe('confirme');
    await arme(w, O, 'seller_return_acceptance');
    const codeVendeur = await attendre('the seller key once armed', async () => {
      const x = await assignmentDe(w.logistics, code);
      return typeof x?.['codeRetourFournisseur'] === 'string' ? (x['codeRetourFournisseur'] as string) : undefined;
    });

    // The handover is a door act too: one question.
    const avantRemise = w.seen.versLogistique.length;
    const remise = await acts.completeReturn({ commandId: id('r1-h'), orderId: O, sellerKey: codeVendeur, riderKey: codeRetour }, code);
    expect(remise, JSON.stringify(remise)).toMatchObject({ kind: 'recorded', body: { kind: 'returned_to_supplier' } });
    expect(questionsDepuis(w, avantRemise).map((c) => c.body)).toEqual([{ code, orderId: O }]);
    expect((await custodyCall(w.custody, 'GET', `/ops/ledger?orderId=${O}`, CUSTODY_OPS)).json['currentCustodian']).toBe(`seller:${SUPPLIER}`);
    // A pickup act still asks twice: who the code is, then the course.
    const avantPrise = w.seen.versLogistique.length;
    await acts.verifyPickup({ commandId: id('r1-v-again'), orderId: O, presentedPickupCode: 'X', evidenceBundleId: 'ev', dwellSec: 150, checkResults: ALL_PASS }, code);
    expect(questionsDepuis(w, avantPrise).map((c) => c.body), 'a pickup act: identity, then the course').toEqual([{ code }, { code, orderId: O }]);
  }, TIMEOUT);
});

describe('an answer that does not say whether he holds the course is no answer', () => {
  it('logistics names the rider and leaves the course out: his door acts, the drop too, are refused 503 by name and nothing is written', async () => {
    const w = monde();
    const O = 'ord-fichier-sans-reponse';
    const { code } = await courseConfiee(w.logistics, O, 'rider-fichier-sans-reponse', 's1');
    await arme(w, O, 'pickup_verification_code');
    const avant = await fichier(w, O);
    w.hold.sansCourse = true;
    const actes = [
      ['/rider/door/refusal', { orderId: O, command_id: 's1-ref', reasonCode: 'insufficient_balance' }],
      ['/rider/delivery/drop', { orderId: O, command_id: 's1-drop', dropCode: 'DROP-S1' }],
      ['/rider/return/handover', { orderId: O, command_id: 's1-ho', sellerKey: 'AAA-AAA', riderKey: 'BBB-BBB' }],
    ] as const;
    for (const [path, body] of actes) {
      expect(await custodyCall(w.custody, 'POST', path, code, body), path).toMatchObject({ status: 503, json: { ok: false, reason: 'rider_directory_unavailable' } });
    }
    expect(await fichier(w, O), 'the file did not move').toBe(avant);
  }, TIMEOUT);

  it('the same silence on the door\'s inspection and on the delivery evidence: both refused 503 by name, and nothing is written', async () => {
    const w = monde();
    const O = 'ord-fichier-sans-reponse-porte';
    const { code } = await courseConfiee(w.logistics, O, 'rider-fichier-sans-reponse-porte', 's2');
    await arme(w, O, 'pickup_verification_code');
    const avant = await fichier(w, O);
    w.hold.sansCourse = true;
    const actes = [
      ['/rider/door/inspection', {
        orderId: O, command_id: 's2-insp', inspectionCategory: 'uncategorised_conservative', packageOpened: false, manufacturerSealOpened: false,
        custodySealIntact: true, buyerAccepts: true, startedAt: T, completedAt: T, evidenceBundleId: 'eb-s2-insp',
      }],
      ['/rider/delivery/evidence', { orderId: O, command_id: 's2-ev', bundle: { orderId: O } }],
    ] as const;
    for (const [path, body] of actes) {
      expect(await custodyCall(w.custody, 'POST', path, code, body), path).toEqual({ status: 503, json: { ok: false, reason: 'rider_directory_unavailable' }, headers: expect.anything() });
    }
    expect(await fichier(w, O), 'the file did not move').toBe(avant);
  }, TIMEOUT);
});

describe('a closed file answers its closing rider\'s replay and re-type, and nobody else', () => {
  it('the drop: after the course closed, a stranger is refused and writes nothing; the deliverer\'s exact replay answers « duplicate » and revives the stranded Shop+ message; his re-typed code answers « deja_livree » and revives it too', async () => {
    // Shop+'s progress door is NOT configured at first: the delivery's message to Shop+ rests.
    const w = monde({ shopWired: false });
    const A = 'ord-fichier-livree-a';
    const B = 'ord-fichier-livree-b';
    const RA = 'rider-fichier-livre-a';
    const RB = 'rider-fichier-livre-b';
    const STRANGER = 'rider-fichier-livre-x';
    const ca = await courseConfiee(w.logistics, A, RA, 'la');
    const cb = await courseConfiee(w.logistics, B, RB, 'lb');
    const strangerCode = await riderAvecCode(w.logistics, STRANGER, 'lx');
    const acts = appCustody(w);
    await jusquaLaPorte(w, A, ca.code, 'la', 'DROP-LA');
    await jusquaLaPorte(w, B, cb.code, 'lb', 'DROP-LB');
    expect(await acts.confirmDrop({ commandId: id('la-d'), orderId: A, dropCode: 'DROP-LA' }, ca.code)).toMatchObject({ kind: 'recorded', body: { status: 'custody_with_customer' } });
    expect(await acts.confirmDrop({ commandId: id('lb-d'), orderId: B, dropCode: 'DROP-LB' }, cb.code)).toMatchObject({ kind: 'recorded', body: { status: 'custody_with_customer' } });
    // Logistics closes both courses on custody's word.
    await attendre('course A closed', async () => ((await assignmentDe(w.logistics, ca.code)) === null ? true : undefined));
    await attendre('course B closed', async () => ((await assignmentDe(w.logistics, cb.code)) === null ? true : undefined));

    // The founder sets Shop+'s key and redeploys: the rested messages stay at rest until something revives them.
    await relancerCustody(w, { shopWired: true });
    const validated = (orderId: string) => w.seen.shop.filter((m) => m.body['name'] === 'delivery.validated.v1' && JSON.stringify(m.body).includes(orderId));
    await new Promise((r) => setTimeout(r, 1_500));
    expect(validated(A), 'nothing is sent before the revive').toEqual([]);

    // ── a stranger on the delivered file: refused, nothing written ──
    const avantA = await fichier(w, A);
    refusePasAssigne(await appCustody(w).confirmDrop({ commandId: id('lx-d'), orderId: A, dropCode: 'DROP-LA' }, strangerCode), 'a stranger\'s right code on a delivered file');
    refusePasAssigne(await appCustody(w).confirmDrop({ commandId: id('la-d'), orderId: A, dropCode: 'DROP-LA' }, strangerCode), 'a stranger sending the deliverer\'s command id');
    expect(await fichier(w, A), 'the stranger wrote nothing').toBe(avantA);

    // ── the deliverer's EXACT replay: today's duplicate, and the stranded message leaves ──
    const replay = await custodyCall(w.custody, 'POST', '/rider/delivery/drop', ca.code, { orderId: A, command_id: 'la-d', dropCode: 'DROP-LA' });
    expect(replay).toMatchObject({ status: 200, json: { ok: true, status: 'custody_with_customer', duplicate: true } });
    await attendre('A\'s message reached Shop+', async () => (validated(A).length > 0 ? true : undefined));
    expect(validated(A), 'sent once').toHaveLength(1);
    expect(await fichier(w, A), 'a replay writes nothing').toBe(avantA);

    // ── the deliverer's RE-TYPED code under a fresh id: today's « deja_livree », and the message leaves ──
    const avantB = await lignes(w, B);
    const retape = await custodyCall(w.custody, 'POST', '/rider/delivery/drop', cb.code, { orderId: B, command_id: 'lb-d-retape', dropCode: 'DROP-LB' });
    expect(retape).toMatchObject({ status: 200, json: { ok: true, status: 'deja_livree' } });
    await attendre('B\'s message reached Shop+', async () => (validated(B).length > 0 ? true : undefined));
    expect(validated(B), 'sent once').toHaveLength(1);
    expect((await lignes(w, B)).total, 'the re-type is counted, not written again').toBe(avantB.total);
    expect((await custodyCall(w.custody, 'GET', `/ops/attestations?orderId=${B}`, CUSTODY_OPS)).json['repetitions']).toEqual({ deja_livree: 1 });
  }, TIMEOUT);

  it('the two-key handover: after the course closed `returned`, a stranger is refused and writes nothing; the closing rider\'s exact replay answers « duplicate »; his fresh re-send takes today\'s road', async () => {
    const w = monde();
    const O = 'ord-fichier-rendu';
    const HOLDER = 'rider-fichier-rendu';
    const STRANGER = 'rider-fichier-rendu-x';
    const { code } = await courseConfiee(w.logistics, O, HOLDER, 'h1', DOOR);
    const strangerCode = await riderAvecCode(w.logistics, STRANGER, 'hx');
    const acts = appCustody(w);
    await jusquaLaPorte(w, O, code, 'h1', 'DROP-H1');
    await sonAccord(acts, O, code, 'h1');
    expect(await acts.refuseAtDoor({ commandId: id('h1-ref'), orderId: O, reasonCode: 'insufficient_balance' }, code)).toMatchObject({ kind: 'recorded' });
    expect((await objetCustody(w.custody, 'POST', '/door/expire', { orderId: O, command_id: 'h1-exp', at: new Date(Date.now() + 16 * 60_000).toISOString() })).status).toBe(200);
    const scelleRetour = (await assignmentDe(w.logistics, code))!['codeScelleRetour'] as string;
    expect(await acts.openReturn({ commandId: id('h1-o'), orderId: O, returnSealId: scelleRetour }, code)).toMatchObject({ kind: 'recorded' });
    const codeRetour = await attendre('the rider key', async () => {
      const x = await assignmentDe(w.logistics, code);
      return typeof x?.['codeRetour'] === 'string' ? (x['codeRetour'] as string) : undefined;
    });
    await w.logistics.dispatchFetch('http://logistics/intake/retour/verify', {
      method: 'POST', headers: { Authorization: `Bearer ${INTAKE}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ command_id: 'h1-sv', orderId: O, code: codeRetour }),
    }).then((r) => r.text());
    await arme(w, O, 'seller_return_acceptance');
    const codeVendeur = await attendre('the seller key once armed', async () => {
      const x = await assignmentDe(w.logistics, code);
      return typeof x?.['codeRetourFournisseur'] === 'string' ? (x['codeRetourFournisseur'] as string) : undefined;
    });
    expect(await acts.completeReturn({ commandId: id('h1-h'), orderId: O, sellerKey: codeVendeur, riderKey: codeRetour }, code)).toMatchObject({ kind: 'recorded', body: { kind: 'returned_to_supplier' } });
    await attendre('the course closed `returned`', async () => ((await assignmentDe(w.logistics, code)) === null ? true : undefined));

    const avant = await fichier(w, O);
    refusePasAssigne(await acts.completeReturn({ commandId: id('hx-h'), orderId: O, sellerKey: codeVendeur, riderKey: codeRetour }, strangerCode), 'a stranger on a returned file');
    refusePasAssigne(await acts.completeReturn({ commandId: id('h1-h'), orderId: O, sellerKey: codeVendeur, riderKey: codeRetour }, strangerCode), 'a stranger sending the closer\'s command id');
    expect(await fichier(w, O), 'the stranger wrote nothing').toBe(avant);

    const replay = await custodyCall(w.custody, 'POST', '/rider/return/handover', code, { orderId: O, command_id: 'h1-h', sellerKey: codeVendeur, riderKey: codeRetour });
    expect(replay).toMatchObject({ status: 200, json: { ok: true, kind: 'returned_to_supplier', duplicate: true } });
    expect(await fichier(w, O), 'a replay writes nothing').toBe(avant);

    // The keys are single-use: the same pair again changes nothing and answers what was recorded.
    const avantLignes = await lignes(w, O);
    const renvoi = await custodyCall(w.custody, 'POST', '/rider/return/handover', code, { orderId: O, command_id: 'h1-h-encore', sellerKey: codeVendeur, riderKey: codeRetour });
    expect(renvoi.status).toBe(200);
    expect(renvoi.json).toEqual({ ok: true, kind: 'returned_to_supplier', duplicate: true });
    expect(await fichier(w, O), 'the ledger and its head, the events and the logged rows are unchanged').toBe(avant);
    expect((await lignes(w, O)).total).toBe(avantLignes.total);

    // Other keys on a closed return are refused by name, and that act is logged.
    const autres = await custodyCall(w.custody, 'POST', '/rider/return/handover', code, { orderId: O, command_id: 'h1-h-autres', sellerKey: 'AUTRE-CLE-VENDEUR', riderKey: codeRetour });
    expect(autres).toMatchObject({ status: 409, json: { ok: false, reason: 'return_not_open' } });
    expect((await lignes(w, O)).total).toBe(avantLignes.total + 1);
  }, TIMEOUT);
});

describe('a rider whose course was taken back gets no answer from his old act\'s record', () => {
  /** The founder takes the course back from R1 before any seal and gives it to R2; custody holds R2's pickup code. */
  async function redonnee(w: World, O: string, assignmentId: string, R2: string, prefix: string, paymentMode?: string): Promise<string> {
    const pickups = () => w.seen.arms.filter((a) => a.orderId === O && a.kind === 'pickup_verification_code' && a.status === 200).length;
    const avant = pickups();
    const reprise = await ops(w.logistics, '/ops/assignment/take-back', { command_id: `${prefix}-rep`, assignmentId, custodyNotBegun: true });
    expect((reprise['assignment'] as Json | undefined)?.['status'], JSON.stringify(reprise)).toBe('taken_back_by_dispatch');
    const { code } = await courseConfiee(w.logistics, O, R2, prefix, paymentMode);
    await attendre('R2\'s pickup code armed', async () => (pickups() > avant ? true : undefined));
    return code;
  }

  it('the drop: R1 sent it before the seal and it was refused on the record; R2 sealed and delivered; R1\'s exact re-send is refused by name, writes nothing and revives no message, while R2\'s exact replay still answers « duplicate »', async () => {
    const w = monde({ shopWired: false });
    const O = 'ord-fichier-repris-livre';
    const DROP = 'DROP-REPRIS';
    const r1 = await courseConfiee(w.logistics, O, 'rider-fichier-repris-1', 'p1');
    await arme(w, O, 'pickup_verification_code');
    const avantSceau = await custodyCall(w.custody, 'POST', '/rider/delivery/drop', r1.code, { orderId: O, command_id: 'p1-d', dropCode: DROP });
    expect(avantSceau, 'before the seal: the spine\'s refusal').toMatchObject({ status: 409, json: { ok: false, reason: 'not_validated' } });

    const code2 = await redonnee(w, O, r1.assignmentId, 'rider-fichier-repris-2', 'p2');
    await jusquaLaPorte(w, O, code2, 'p2', DROP);
    expect(await appCustody(w).confirmDrop({ commandId: id('p2-d'), orderId: O, dropCode: DROP }, code2)).toMatchObject({ kind: 'recorded', body: { status: 'custody_with_customer' } });
    await attendre('R2\'s course closed', async () => ((await assignmentDe(w.logistics, code2)) === null ? true : undefined));

    // Shop+'s key set and custody redeployed: the delivery's message rests until something revives it.
    await relancerCustody(w, { shopWired: true });
    const validated = () => w.seen.shop.filter((m) => m.body['name'] === 'delivery.validated.v1' && JSON.stringify(m.body).includes(O));
    await new Promise((r) => setTimeout(r, 1_500));
    expect(validated(), 'nothing is sent before a revive').toEqual([]);

    const avant = await fichier(w, O);
    const encore = await custodyCall(w.custody, 'POST', '/rider/delivery/drop', r1.code, { orderId: O, command_id: 'p1-d', dropCode: DROP });
    expect(encore, 'R1\'s exact re-send').toMatchObject({ status: 403, json: { ok: false, reason: 'rider_not_assigned' } });
    await new Promise((r) => setTimeout(r, 1_500));
    expect(validated(), 'his re-send revived no message').toEqual([]);
    expect(await fichier(w, O), 'his re-send wrote nothing').toBe(avant);

    // R2 closed the file: his exact replay is answered, and it does revive the message.
    const replay = await custodyCall(w.custody, 'POST', '/rider/delivery/drop', code2, { orderId: O, command_id: 'p2-d', dropCode: DROP });
    expect(replay).toMatchObject({ status: 200, json: { ok: true, status: 'custody_with_customer', duplicate: true } });
    await attendre('the message reached Shop+', async () => (validated().length > 0 ? true : undefined));
    expect(validated(), 'sent once').toHaveLength(1);
  }, TIMEOUT);

  it('the two-key handover: R1 sent it before any return and it was refused on the record; R2 handed the parcel back; R1\'s exact re-send is refused by name and writes nothing, while R2\'s exact replay still answers « duplicate »', async () => {
    const w = monde();
    const O = 'ord-fichier-repris-rendu';
    const r1 = await courseConfiee(w.logistics, O, 'rider-fichier-repris-h1', 'q1', DOOR);
    await arme(w, O, 'pickup_verification_code');
    const corps = { orderId: O, command_id: 'q1-h', sellerKey: 'AAA-AAA', riderKey: 'BBB-BBB' };
    const avantRetour = await custodyCall(w.custody, 'POST', '/rider/return/handover', r1.code, corps);
    expect(avantRetour, 'before any return: the spine\'s refusal').toMatchObject({ status: 409, json: { ok: false, reason: 'return_not_open' } });

    const code2 = await redonnee(w, O, r1.assignmentId, 'rider-fichier-repris-h2', 'q2', DOOR);
    const acts = appCustody(w);
    await jusquaLaPorte(w, O, code2, 'q2', 'DROP-Q2');
    await sonAccord(acts, O, code2, 'q2');
    expect(await acts.refuseAtDoor({ commandId: id('q2-ref'), orderId: O, reasonCode: 'insufficient_balance' }, code2)).toMatchObject({ kind: 'recorded' });
    expect((await objetCustody(w.custody, 'POST', '/door/expire', { orderId: O, command_id: 'q2-exp', at: new Date(Date.now() + 16 * 60_000).toISOString() })).status).toBe(200);
    const scelleRetour = (await assignmentDe(w.logistics, code2))!['codeScelleRetour'] as string;
    expect(await acts.openReturn({ commandId: id('q2-o'), orderId: O, returnSealId: scelleRetour }, code2)).toMatchObject({ kind: 'recorded' });
    const codeRetour = await attendre('the rider key', async () => {
      const x = await assignmentDe(w.logistics, code2);
      return typeof x?.['codeRetour'] === 'string' ? (x['codeRetour'] as string) : undefined;
    });
    await w.logistics.dispatchFetch('http://logistics/intake/retour/verify', {
      method: 'POST', headers: { Authorization: `Bearer ${INTAKE}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ command_id: 'q2-sv', orderId: O, code: codeRetour }),
    }).then((r) => r.text());
    await arme(w, O, 'seller_return_acceptance');
    const codeVendeur = await attendre('the seller key once armed', async () => {
      const x = await assignmentDe(w.logistics, code2);
      return typeof x?.['codeRetourFournisseur'] === 'string' ? (x['codeRetourFournisseur'] as string) : undefined;
    });
    const fin = { orderId: O, command_id: 'q2-h', sellerKey: codeVendeur, riderKey: codeRetour };
    expect(await custodyCall(w.custody, 'POST', '/rider/return/handover', code2, fin)).toMatchObject({ status: 200, json: { ok: true, kind: 'returned_to_supplier' } });
    await attendre('R2\'s course closed `returned`', async () => ((await assignmentDe(w.logistics, code2)) === null ? true : undefined));

    const avant = await fichier(w, O);
    const encore = await custodyCall(w.custody, 'POST', '/rider/return/handover', r1.code, corps);
    expect(encore, 'R1\'s exact re-send').toMatchObject({ status: 403, json: { ok: false, reason: 'rider_not_assigned' } });
    expect(await fichier(w, O), 'his re-send wrote nothing').toBe(avant);

    const replay = await custodyCall(w.custody, 'POST', '/rider/return/handover', code2, fin);
    expect(replay).toMatchObject({ status: 200, json: { ok: true, kind: 'returned_to_supplier', duplicate: true } });
    expect(await fichier(w, O), 'a replay writes nothing').toBe(avant);
  }, TIMEOUT);
});

describe('wrong pickup checks and wrong return keys lock after five, and only the founder unlocks', () => {
  it('pickup: four wrong checks are refused and written; the fifth locks with ONE alert; every later check is refused and NOT written; the founder\'s unlock lifts it and the right check passes', async () => {
    const w = monde();
    const O = 'ord-fichier-prise';
    const { code } = await courseConfiee(w.logistics, O, 'rider-fichier-prise', 'p1');
    await arme(w, O, 'pickup_verification_code');
    const right = (await assignmentDe(w.logistics, code))!['codeVerification'] as string;
    const check = (n: string, presented: string) => custodyCall(w.custody, 'POST', '/rider/verification', code, {
      orderId: O, command_id: `p1-${n}`, presentedPickupCode: presented, checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-p1-${n}`,
    });

    for (let i = 1; i <= 4; i += 1) {
      const before = (await lignes(w, O)).total;
      const r = await check(`w${i}`, `FAUX-${i}`);
      expect(r, `wrong check ${i}`).toMatchObject({ status: 409, json: { ok: false, kind: 'invalid', reason: 'pickup_code_refused' } });
      expect((await lignes(w, O)).total, `wrong check ${i} is written`).toBe(before + 1);
    }
    const cinquieme = await check('w5', 'FAUX-5');
    expect(cinquieme, 'the fifth wrong check').toMatchObject({ status: 409, json: { ok: false, reason: 'pickup_check_locked' } });
    const verrou = await lignes(w, O);
    for (let i = 6; i <= 20; i += 1) {
      expect(await check(`w${i}`, `FAUX-${i}`), `wrong check ${i} while locked`).toEqual({ status: 409, json: { ok: false, reason: 'pickup_check_locked' }, headers: expect.anything() });
    }
    expect(await check('right-locked', right), 'the right check while locked').toMatchObject({ status: 409, json: { ok: false, reason: 'pickup_check_locked' } });
    expect((await lignes(w, O)).total, 'nothing is written while locked').toBe(verrou.total);

    const alerts = await alertes(w, O, 'pickup_check_locked');
    expect(alerts, 'ONE alert per lock').toHaveLength(1);
    expect(alerts[0]!['payload']).toEqual({ scenario: 'pickup_check_locked', order_id: O, refusals: 5 });
    expect((alerts[0]!['envelope'] as Json)['command_id']).toBe(`pickup-check-locked-${O}-1`);
    const lu = (await custodyCall(w.custody, 'GET', `/ops/drop-code/lock?orderId=${O}`, CUSTODY_OPS)).json;
    expect(lu).toMatchObject({ ok: true, locked: false, pickupCheck: { locked: true }, returnHandover: { locked: false } });

    // Control: the lock is this file's alone — another order's stall check passes at once.
    const O2 = 'ord-fichier-prise-voisine';
    const voisin = await courseConfiee(w.logistics, O2, 'rider-fichier-prise-voisin', 'p1v');
    await arme(w, O2, 'pickup_verification_code');
    const juste = (await assignmentDe(w.logistics, voisin.code))!['codeVerification'] as string;
    expect(await custodyCall(w.custody, 'POST', '/rider/verification', voisin.code, {
      orderId: O2, command_id: 'p1v-check', presentedPickupCode: juste, checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: 'ev-p1v',
    }), 'another order\'s first check').toMatchObject({ status: 200, json: { ok: true, kind: 'accepted' } });
    expect((await custodyCall(w.custody, 'GET', `/ops/drop-code/lock?orderId=${O2}`, CUSTODY_OPS)).json)
      .toMatchObject({ locked: false, pickupCheck: { locked: false }, returnHandover: { locked: false } });
    expect(await alertes(w, O2, 'pickup_check_locked')).toEqual([]);

    expect(await custodyCall(w.custody, 'POST', '/ops/drop-code/unlock', CUSTODY_OPS, { orderId: O, command_id: 'p1-debloque-autre', lock: 'autre' }), 'a lock that is not one of ours')
      .toMatchObject({ status: 400, json: { ok: false, reason: 'malformed' } });
    const unlock = await custodyCall(w.custody, 'POST', '/ops/drop-code/unlock', CUSTODY_OPS, { orderId: O, command_id: 'p1-debloque', lock: 'pickup_check' });
    expect(unlock).toMatchObject({ status: 200, json: { ok: true, status: 'debloque' } });
    expect((await custodyCall(w.custody, 'GET', `/ops/drop-code/lock?orderId=${O}`, CUSTODY_OPS)).json).toMatchObject({ pickupCheck: { locked: false } });
    expect(await check('right', right), 'the right check after the unlock').toMatchObject({ status: 200, json: { ok: true, kind: 'accepted' } });
  }, TIMEOUT);

  it('pickup control: a check sent before the code has reached custody never strikes — seven of them lock nothing, and once the code lands the same check passes', async () => {
    const w = monde();
    const O = 'ord-fichier-prise-pas-encore';
    w.hold.retenir = 'pickup_verification_code';
    const { code } = await courseConfiee(w.logistics, O, 'rider-fichier-prise-attente', 'p0');
    await attendre('the pickup code held in transit', async () => (w.hold.retenus.length > 0 ? true : undefined));
    const right = (await assignmentDe(w.logistics, code))!['codeVerification'] as string;
    const check = (n: string) => custodyCall(w.custody, 'POST', '/rider/verification', code, {
      orderId: O, command_id: `p0-${n}`, presentedPickupCode: right, checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-p0-${n}`,
    });
    for (let i = 1; i <= 7; i += 1) {
      expect(await check(`a${i}`), `check ${i} before the code`).toMatchObject({ status: 409, json: { ok: false, kind: 'invalid', reason: 'pickup_code_not_yet' } });
    }
    expect((await custodyCall(w.custody, 'GET', `/ops/drop-code/lock?orderId=${O}`, CUSTODY_OPS)).json).toMatchObject({ pickupCheck: { locked: false } });
    expect(await alertes(w, O, 'pickup_check_locked')).toEqual([]);
    await livrerRetenus(w);
    await arme(w, O, 'pickup_verification_code');
    expect(await check('juste'), 'the same check once the code landed').toMatchObject({ status: 200, json: { ok: true, kind: 'accepted' } });
  }, TIMEOUT);

  it('pickup: checks re-sent after a goods refusal count too — the fifth locks, later ones are not written', async () => {
    const w = monde();
    const O = 'ord-fichier-prise-refusee';
    const { code } = await courseConfiee(w.logistics, O, 'rider-fichier-prise-refus', 'p2');
    await arme(w, O, 'pickup_verification_code');
    const right = (await assignmentDe(w.logistics, code))!['codeVerification'] as string;
    const check = (n: string) => custodyCall(w.custody, 'POST', '/rider/verification', code, {
      orderId: O, command_id: `p2-${n}`, presentedPickupCode: right, checkResults: { ...ALL_PASS, emballage_intact: false }, dwellSec: 150, evidenceBundleId: `ev-p2-${n}`,
    });
    expect(await check('refus'), 'the goods refusal is a recorded fact').toMatchObject({ status: 200, json: { ok: true, kind: 'refused' } });
    for (let i = 1; i <= 4; i += 1) expect(await check(`r${i}`), `re-sent ${i}`).toMatchObject({ status: 200, json: { kind: 'refused' } });
    expect(await check('r5'), 'the fifth re-send').toMatchObject({ status: 409, json: { ok: false, reason: 'pickup_check_locked' } });
    const verrou = await lignes(w, O);
    for (let i = 6; i <= 12; i += 1) expect(await check(`r${i}`)).toMatchObject({ status: 409, json: { reason: 'pickup_check_locked' } });
    expect((await lignes(w, O)).total).toBe(verrou.total);
    expect(await alertes(w, O, 'pickup_check_locked')).toHaveLength(1);
  }, TIMEOUT);

  it('pickup: a check outside the policy strikes too — the fifth locks with ONE alert, later ones are not written', async () => {
    const w = monde();
    const O = 'ord-fichier-prise-hors-liste';
    const { code } = await courseConfiee(w.logistics, O, 'rider-fichier-prise-hors-liste', 'p3');
    await arme(w, O, 'pickup_verification_code');
    const right = (await assignmentDe(w.logistics, code))!['codeVerification'] as string;
    const check = (n: string) => custodyCall(w.custody, 'POST', '/rider/verification', code, {
      orderId: O, command_id: `p3-${n}`, presentedPickupCode: right, checkResults: { ...ALL_PASS, controle_inconnu: true }, dwellSec: 150, evidenceBundleId: `ev-p3-${n}`,
    });
    for (let i = 1; i <= 4; i += 1) {
      expect(await check(`h${i}`), `outside the policy ${i}`).toMatchObject({ status: 409, json: { ok: false, kind: 'invalid', reason: 'check_not_in_policy' } });
    }
    expect(await check('h5'), 'the fifth').toMatchObject({ status: 409, json: { ok: false, reason: 'pickup_check_locked' } });
    const verrou = await lignes(w, O);
    expect(await check('h6'), 'while locked').toMatchObject({ status: 409, json: { ok: false, reason: 'pickup_check_locked' } });
    expect((await lignes(w, O)).total, 'nothing is written while locked').toBe(verrou.total);
    expect(await alertes(w, O, 'pickup_check_locked')).toHaveLength(1);
  }, TIMEOUT);

  it('return: four wrong keys are refused and written; the fifth locks with ONE alert; later pairs — the right one too — are refused and NOT written; the founder\'s unlock lifts it and the right pair hands the parcel back', async () => {
    const w = monde();
    const O = 'ord-fichier-cles';
    const { code } = await courseConfiee(w.logistics, O, 'rider-fichier-cles', 'k1', DOOR);
    const acts = appCustody(w);
    await jusquaLaPorte(w, O, code, 'k1', 'DROP-K1');
    await sonAccord(acts, O, code, 'k1');
    expect(await acts.refuseAtDoor({ commandId: id('k1-ref'), orderId: O, reasonCode: 'insufficient_balance' }, code)).toMatchObject({ kind: 'recorded' });
    expect((await objetCustody(w.custody, 'POST', '/door/expire', { orderId: O, command_id: 'k1-exp', at: new Date(Date.now() + 16 * 60_000).toISOString() })).status).toBe(200);
    const scelleRetour = (await assignmentDe(w.logistics, code))!['codeScelleRetour'] as string;
    expect(await acts.openReturn({ commandId: id('k1-o'), orderId: O, returnSealId: scelleRetour }, code)).toMatchObject({ kind: 'recorded' });
    const codeRetour = await attendre('the rider key', async () => {
      const x = await assignmentDe(w.logistics, code);
      return typeof x?.['codeRetour'] === 'string' ? (x['codeRetour'] as string) : undefined;
    });
    await w.logistics.dispatchFetch('http://logistics/intake/retour/verify', {
      method: 'POST', headers: { Authorization: `Bearer ${INTAKE}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ command_id: 'k1-sv', orderId: O, code: codeRetour }),
    }).then((r) => r.text());
    await arme(w, O, 'seller_return_acceptance');
    const codeVendeur = await attendre('the seller key once armed', async () => {
      const x = await assignmentDe(w.logistics, code);
      return typeof x?.['codeRetourFournisseur'] === 'string' ? (x['codeRetourFournisseur'] as string) : undefined;
    });
    const remise = (n: string, seller: string, rider: string) => custodyCall(w.custody, 'POST', '/rider/return/handover', code, { orderId: O, command_id: `k1-${n}`, sellerKey: seller, riderKey: rider });

    for (let i = 1; i <= 4; i += 1) {
      const before = (await lignes(w, O)).total;
      // A wrong seller key, then a wrong rider key: each strikes.
      const r = i % 2 === 1 ? await remise(`w${i}`, `ZZ${i}-ZZZ`, codeRetour) : await remise(`w${i}`, codeVendeur, `YY${i}-YYY`);
      expect(r, `wrong pair ${i}`).toMatchObject({ status: 409, json: { ok: false, reason: 'return_two_key_refused' } });
      expect((await lignes(w, O)).total, `wrong pair ${i} is written`).toBe(before + 1);
    }
    expect(await remise('w5', 'ZZ5-ZZZ', codeRetour), 'the fifth wrong pair').toMatchObject({ status: 409, json: { ok: false, reason: 'return_handover_locked' } });
    const verrou = await lignes(w, O);
    for (let i = 6; i <= 20; i += 1) expect(await remise(`w${i}`, `ZZ${i}-ZZZ`, codeRetour), `pair ${i} while locked`).toMatchObject({ status: 409, json: { ok: false, reason: 'return_handover_locked' } });
    expect(await remise('right-locked', codeVendeur, codeRetour), 'the right pair while locked').toMatchObject({ status: 409, json: { reason: 'return_handover_locked' } });
    expect((await lignes(w, O)).total, 'nothing is written while locked').toBe(verrou.total);
    expect((await custodyCall(w.custody, 'GET', `/ops/ledger?orderId=${O}`, CUSTODY_OPS)).json['currentCustodian']).toBe('courier:rider-fichier-cles');

    const alerts = await alertes(w, O, 'return_handover_locked');
    expect(alerts, 'ONE alert per lock').toHaveLength(1);
    expect(alerts[0]!['payload']).toEqual({ scenario: 'return_handover_locked', order_id: O, refusals: 5 });
    expect((alerts[0]!['envelope'] as Json)['command_id']).toBe(`return-handover-locked-${O}-1`);
    expect((await custodyCall(w.custody, 'GET', `/ops/drop-code/lock?orderId=${O}`, CUSTODY_OPS)).json).toMatchObject({ locked: false, pickupCheck: { locked: false }, returnHandover: { locked: true } });

    // The buyer's code unlock does not lift the return lock: the road names its lock.
    expect(await custodyCall(w.custody, 'POST', '/ops/drop-code/unlock', CUSTODY_OPS, { orderId: O, command_id: 'k1-debloque-achat' })).toMatchObject({ status: 200, json: { ok: true, status: 'pas_bloque' } });
    expect(await remise('right-still', codeVendeur, codeRetour)).toMatchObject({ status: 409, json: { reason: 'return_handover_locked' } });
    expect(await custodyCall(w.custody, 'POST', '/ops/drop-code/unlock', CUSTODY_OPS, { orderId: O, command_id: 'k1-debloque', lock: 'return_handover' })).toMatchObject({ status: 200, json: { ok: true, status: 'debloque' } });
    expect(await remise('right', codeVendeur, codeRetour), 'the right pair after the unlock').toMatchObject({ status: 200, json: { ok: true, kind: 'returned_to_supplier' } });
    expect((await custodyCall(w.custody, 'GET', `/ops/ledger?orderId=${O}`, CUSTODY_OPS)).json['currentCustodian']).toBe(`seller:${SUPPLIER}`);
  }, TIMEOUT);
});

describe('a return key not armed yet is not a wrong key', () => {
  it('before the supplier\'s key lands, every press answers the two-key refusal, is written, strikes nothing and locks nothing; once it lands, the same rider\'s press hands the parcel back', async () => {
    const w = monde();
    const O = 'ord-fichier-pas-arme';
    w.hold.retenir = 'seller_return_acceptance';
    const { code } = await courseConfiee(w.logistics, O, 'rider-fichier-pas-arme', 'u1', DOOR);
    const acts = appCustody(w);
    await jusquaLaPorte(w, O, code, 'u1', 'DROP-U1');
    await sonAccord(acts, O, code, 'u1');
    expect(await acts.refuseAtDoor({ commandId: id('u1-ref'), orderId: O, reasonCode: 'insufficient_balance' }, code)).toMatchObject({ kind: 'recorded' });
    expect((await objetCustody(w.custody, 'POST', '/door/expire', { orderId: O, command_id: 'u1-exp', at: new Date(Date.now() + 16 * 60_000).toISOString() })).status).toBe(200);
    const scelleRetour = (await assignmentDe(w.logistics, code))!['codeScelleRetour'] as string;
    expect(await acts.openReturn({ commandId: id('u1-o'), orderId: O, returnSealId: scelleRetour }, code)).toMatchObject({ kind: 'recorded' });
    const codeRetour = await attendre('the rider key', async () => {
      const x = await assignmentDe(w.logistics, code);
      return typeof x?.['codeRetour'] === 'string' ? (x['codeRetour'] as string) : undefined;
    });
    await w.logistics.dispatchFetch('http://logistics/intake/retour/verify', {
      method: 'POST', headers: { Authorization: `Bearer ${INTAKE}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ command_id: 'u1-sv', orderId: O, code: codeRetour }),
    }).then((r) => r.text());
    await arme(w, O, 'rider_return_confirmation');
    await attendre('the seller key held in transit', async () => (w.hold.retenus.length > 0 ? true : undefined));
    // The RIGHT key, still on its way: logistics' own arm message carries it.
    const codeVendeur = (JSON.parse(w.hold.retenus[0]!.text) as Json)['secret'] as string;
    expect((await assignmentDe(w.logistics, code))!['codeRetourFournisseur'], 'the session shows no seller key while it is held').toBeNull();

    const avant = (await lignes(w, O)).total;
    for (let i = 1; i <= 7; i += 1) {
      const r = await acts.completeReturn({ commandId: id(`u1-h${i}`), orderId: O, sellerKey: codeVendeur, riderKey: codeRetour }, code);
      expect(r, `press ${i} before the arm`).toEqual({ kind: 'refused', reason: 'return_two_key_refused' });
    }
    expect((await lignes(w, O)).total, 'every press stays on the record').toBe(avant + 7);
    expect((await custodyCall(w.custody, 'GET', `/ops/drop-code/lock?orderId=${O}`, CUSTODY_OPS)).json).toMatchObject({ returnHandover: { locked: false } });
    expect(await alertes(w, O, 'return_handover_locked'), 'no alert').toEqual([]);

    await livrerRetenus(w);
    await arme(w, O, 'seller_return_acceptance');
    // Logistics learns the key landed on its next try, after its own backoff
    // (a minute after the held one): a longer wait than `attendre`'s.
    let codeSession: string | undefined;
    for (let i = 0; i < 360 && codeSession === undefined; i += 1) {
      const x = await assignmentDe(w.logistics, code);
      if (typeof x?.['codeRetourFournisseur'] === 'string') codeSession = x['codeRetourFournisseur'] as string;
      else await new Promise((r) => setTimeout(r, 250));
    }
    expect(codeSession, 'the session shows the key that landed').toBe(codeVendeur);
    const remise = await acts.completeReturn({ commandId: id('u1-h8'), orderId: O, sellerKey: codeSession!, riderKey: codeRetour }, code);
    expect(remise, JSON.stringify(remise)).toMatchObject({ kind: 'recorded', body: { kind: 'returned_to_supplier' } });
    expect((await custodyCall(w.custody, 'GET', `/ops/ledger?orderId=${O}`, CUSTODY_OPS)).json['currentCustodian']).toBe(`seller:${SUPPLIER}`);
  }, TIMEOUT);
});

describe('the rider door has a ceiling per address, asked before logistics', () => {
  const A = '203.0.113.41';
  const B = '198.51.100.42';

  beforeAll(async () => {
    // Miniflare's limiter is a fixed window on the wall clock: never straddle a minute.
    const reste = 60_000 - (Date.now() % 60_000);
    if (reste < 20_000) await new Promise((r) => setTimeout(r, reste + 50));
  }, 30_000);

  it('past the ceiling one address is answered 429 by name, with Retry-After, and logistics is never asked; another address still reaches the door', async () => {
    const w = monde({ ceiling: 3 });
    const code = await riderAvecCode(w.logistics, 'rider-fichier-plafond', 'pl');
    const knock = (ip: string, n: string) => custodyCall(w.custody, 'POST', '/rider/door/refusal', code, { orderId: 'ord-fichier-plafond', command_id: `pl-${n}`, reasonCode: 'insufficient_balance' }, ip);
    for (let i = 1; i <= 3; i += 1) expect((await knock(A, `a${i}`)).status, `knock ${i} reaches the door`).not.toBe(429);
    const asked = questionsDepuis(w, 0).length;
    expect(asked, 'each knock within the ceiling asked logistics').toBe(3);
    const trop = await knock(A, 'a4');
    expect(trop.status).toBe(429);
    expect(trop.json).toEqual({ ok: false, reason: 'too_many_requests' });
    expect(trop.headers.get('retry-after')).toBe('60');
    // Even a path the door does not know is the ceiling's first.
    expect((await custodyCall(w.custody, 'POST', '/rider/nulle-part', code, {}, A)).status).toBe(429);
    expect(questionsDepuis(w, 0).length, 'logistics was never asked past the ceiling').toBe(asked);
    expect((await knock(B, 'b1')).status, 'another address has its own budget').not.toBe(429);
    expect(questionsDepuis(w, 0).length).toBe(asked + 1);
  }, TIMEOUT);

  it('the drop is the ceiling\'s too: past it, the buyer\'s code is answered 429 by name and logistics is never asked', async () => {
    const reste = 60_000 - (Date.now() % 60_000);
    if (reste < 20_000) await new Promise((r) => setTimeout(r, reste + 50));
    const w = monde({ ceiling: 3 });
    const code = await riderAvecCode(w.logistics, 'rider-fichier-plafond-remise', 'pr');
    const knock = (n: string) => custodyCall(w.custody, 'POST', '/rider/delivery/drop', code, { orderId: 'ord-fichier-plafond-remise', command_id: `pr-${n}`, dropCode: 'DROP-PR' }, A);
    for (let i = 1; i <= 3; i += 1) expect((await knock(`a${i}`)).status, `knock ${i} reaches the door`).not.toBe(429);
    const asked = questionsDepuis(w, 0).length;
    const trop = await knock('a4');
    expect({ status: trop.status, json: trop.json }).toEqual({ status: 429, json: { ok: false, reason: 'too_many_requests' } });
    expect(questionsDepuis(w, 0).length, 'logistics was never asked past the ceiling').toBe(asked);
  }, TIMEOUT);

  it('an address past the rider ceiling still reaches the founder\'s door and the producers\' door, answered as a fresh address is', async () => {
    const w = monde({ ceiling: 3 });
    const code = await riderAvecCode(w.logistics, 'rider-fichier-plafond-portes', 'pp');
    const O = 'ord-fichier-plafond-portes';
    const knock = (n: string) => custodyCall(w.custody, 'POST', '/rider/door/refusal', code, { orderId: O, command_id: `pp-${n}`, reasonCode: 'insufficient_balance' }, A);
    for (let i = 1; i <= 3; i += 1) expect((await knock(`a${i}`)).status, `knock ${i} reaches the door`).not.toBe(429);
    expect((await knock('a4')).status, 'A is past the rider ceiling').toBe(429);

    const FRESH = '192.0.2.43';
    const portes = [
      ['the founder\'s read', (ip: string) => custodyCall(w.custody, 'GET', `/ops/ledger?orderId=${O}`, CUSTODY_OPS, undefined, ip)],
      ['the producers\' read', (ip: string) => custodyCall(w.custody, 'GET', `/produce/custodian?orderId=${O}`, PRODUCE_KEY, undefined, ip)],
    ] as const;
    for (const [what, call] of portes) {
      const depuisA = await call(A);
      expect(depuisA.status, `${what} from A`).not.toBe(429);
      const frais = await call(FRESH);
      expect({ status: depuisA.status, json: depuisA.json }, `${what} from A answers as from a fresh address`).toEqual({ status: frais.status, json: frais.json });
    }
  }, TIMEOUT);

  it('an IPv6 caller counts by his first 48 bits: every /64 of one /48 shares one budget, another /48 has its own; an IPv4 address is still itself', async () => {
    const reste = 60_000 - (Date.now() % 60_000);
    if (reste < 20_000) await new Promise((r) => setTimeout(r, reste + 50));
    const w = monde({ ceiling: 3 });
    const code = await riderAvecCode(w.logistics, 'rider-fichier-plafond-48', 'p48');
    const knock = (ip: string, n: string) => custodyCall(w.custody, 'POST', '/rider/door/refusal', code, { orderId: 'ord-fichier-plafond-48', command_id: `p48-${n}`, reasonCode: 'insufficient_balance' }, ip);
    // Three /64s of 2001:db8:bb::/48, one written the long way.
    const ips = ['2001:db8:bb:1::1', '2001:0DB8:00BB:0002:0:0:0:1', '2001:db8:bb:ff::7'];
    for (const [i, ip] of ips.entries()) expect((await knock(ip, `v6-${i}`)).status, `${ip} within the /48's budget`).not.toBe(429);
    const asked = questionsDepuis(w, 0).length;
    const trop = await knock('2001:db8:bb:4::1', 'v6-trop');
    expect(trop.status, 'a fourth /64 of the same /48 is past its budget').toBe(429);
    expect(trop.json).toEqual({ ok: false, reason: 'too_many_requests' });
    expect(questionsDepuis(w, 0).length, 'logistics was never asked past the ceiling').toBe(asked);
    expect((await knock('2001:db8:bc:1::1', 'v6-autre')).status, 'another /48 has its own budget').not.toBe(429);

    for (let i = 1; i <= 3; i += 1) expect((await knock('203.0.113.46', `v4-${i}`)).status, `IPv4 knock ${i}`).not.toBe(429);
    expect((await knock('203.0.113.46', 'v4-trop')).status, 'one IPv4 address past its budget').toBe(429);
    expect((await knock('203.0.113.47', 'v4-autre')).status, 'the next IPv4 address is its own').not.toBe(429);
  }, TIMEOUT);

  it('with no ceiling bound, the door stays open', async () => {
    const w = monde();
    const code = await riderAvecCode(w.logistics, 'rider-fichier-ouvert', 'ou');
    for (let i = 1; i <= 8; i += 1) {
      const r = await custodyCall(w.custody, 'POST', '/rider/door/refusal', code, { orderId: 'ord-fichier-ouvert', command_id: `ou-${i}`, reasonCode: 'insufficient_balance' }, A);
      expect(r.status, `knock ${i}`).not.toBe(429);
    }
  }, TIMEOUT);
});
