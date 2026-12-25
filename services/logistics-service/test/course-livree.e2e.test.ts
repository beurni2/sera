import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { objetCustody } from './objet-custody';
import { createManualConnectivity } from '../../../apps/rider-app/src/offline/connectivity';
import { httpShiftActs } from '../../../apps/rider-app/src/net/shift-acts';
import { httpRiderSession } from '../../../apps/rider-app/src/net/httpRiderSession';

/**
 * ═══ COURSE-LIVRÉE — the drop confirmation frees the rider, REAL against REAL ═══
 *
 * Founder (2026-08-13): « once delivery and everything is confirmé … on
 * rider's sera app make it close nicely and return to the initial state
 * waiting for another order ». The app half is proven (it resets when
 * `/rider/moi` answers `assignment: null`); this file proves the SERVICE half
 * across the real seam, in BOTH directions at once:
 *
 *   logistics ──/produce/order/open + /produce/secrets/arm──▶ custody
 *   custody  ──/produce/course-livree (the NEW wire)────────▶ logistics
 *
 * NO STUB CARRIES EITHER SEAM: the two Miniflares below each run the OTHER
 * Worker's shipped bundle behind the service binding, so the rider's whole
 * course — compose, assign, accept, machine-verified pickup, seal, drop —
 * runs on the same bytes wrangler deploys. The proof is asked of the
 * LOGISTICS ledger (the door's own idempotent state answer), never of the
 * response that happened to come back.
 */

const OPS = 'test-ops-course-livree';
const INTAKE = 'test-intake-course-livree';
const VERIFY = 'test-verify-course-livree';
const CUSTODY_OPS = 'test-custody-ops-course-livree';
const PRODUCE_KEY = 'test-produce-key-course-livree';
const SHOP_ARM_KEY = 'test-shop-arm-key-course-livree';
const LIVREE_KEY = 'test-course-livree-key-0001';

const CUSTODY_SCRIPT = join(import.meta.dirname, '..', '..', 'custody-service', 'dist-worker', 'worker.mjs');

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose()));
  live = [];
});

/** Mutable holder so the logistics Worker's CUSTODY binding always reaches
 *  the CURRENT custody instance — the no-config rest test reboots custody
 *  with the secret armed, exactly as a founder `wrangler secret put` would. */
interface Hold {
  custody?: Miniflare;
  logistics?: Miniflare;
}

function spawnCustody(hold: Hold, dir: string, opts: { livreeWired?: boolean; shop?: (request: Request) => Promise<Response> } = {}): Miniflare {
  const mf = new Miniflare({
    // Handed over as contents, not a path: workerd refuses a scriptPath that
    // climbs out of the starting directory (the vrai-produce precedent).
    modules: [{ type: 'ESModule', path: 'custody-worker.mjs', contents: readFileSync(CUSTODY_SCRIPT, 'utf8') }],
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: dir,
    serviceBindings: {
      // THE REAL LOGISTICS WORKER answers this binding — the new wire's
      // target, and the rider-code directory both.
      LOGISTICS: (request: Request) => hold.logistics!.dispatchFetch(request.url, request as never) as never,
      ...(opts.shop !== undefined ? { SHOP_PROGRESS: opts.shop as never } : {}),
    },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: CUSTODY_OPS,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SHOP_ARM_SECRET: SHOP_ARM_KEY,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      // SHOP_PROGRESS is deliberately UNWIRED, but in the one test where
      // Shop+ is silent: the eligibility wire rests no_config while the
      // course-livrée wire delivers — its own key, so neither wire can mask
      // the other's fate.
      ...(opts.shop !== undefined ? { SHOP_PROGRESS_SECRET: 'test-shop-progress-livree-0001' } : {}),
      ...(opts.livreeWired !== false ? { SERA_COURSE_LIVREE_SECRET: LIVREE_KEY } : {}),
    },
  });
  live.push(mf);
  hold.custody = mf;
  return mf;
}

function spawnLogistics(hold: Hold): Miniflare {
  const mf = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'course-livree-logistics-')),
    serviceBindings: {
      CUSTODY: (request: Request) => hold.custody!.dispatchFetch(request.url, request as never) as never,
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
  hold.logistics = mf;
  return mf;
}

type Json = Record<string, unknown>;

async function ops(mf: Miniflare, path: string, body?: unknown): Promise<Json> {
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${OPS}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return (await res.json()) as Json;
}

/** Same door, but the STATUS comes home too — the REFUS-NOMMÉ certification
 *  pins a 409's exact bytes, which `ops()` above deliberately flattens. */
async function opsRaw(mf: Miniflare, path: string, body: unknown): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${OPS}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Json };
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

/** The rider's own hand at the CUSTODY Worker — resolved against the REAL
 *  logistics directory over the binding, never a stubbed identity. */
async function riderCustody(mf: Miniflare, path: string, code: string, body: unknown): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://custody${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${code}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

async function livreeDoor(mf: Miniflare, key: string, body: unknown): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch('http://logistics/produce/course-livree', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

function appPorts(mf: Miniflare) {
  const fetchFn = ((url: string, init?: RequestInit) => mf.dispatchFetch(url, init as never)) as never;
  const net = createManualConnectivity('online');
  return { acts: httpShiftActs('http://logistics', net, fetchFn), session: httpRiderSession('http://logistics', net, fetchFn) };
}

const T = '2026-08-13T09:00:00.000Z';
const LOC = { zone: 'Zogona, Ouagadougou', landmark: "À l'échangeur", directions: '', maskedRelay: '' };
const WIN = { start: T, end: '2026-08-13T16:00:00.000Z' };
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };

async function courseConfiee(
  mf: Miniflare,
  orderId: string,
  riderId: string,
  prefix: string,
  composeId?: string,
  // PORTE-DISPATCH: the door mode walks the SAME road — the fact arrives
  // exactly as Shop+ posts it, mode verbatim, no amount.
  paymentMode = 'FULL_PREPAY',
) {
  await intake(mf, '/intake/funding', { orderId, status: 'funded', paymentMode, asOf: T });
  await intake(mf, '/intake/readiness', { orderId, ready: true, asOf: T, supplierRef: 'supplier-livree-1' });
  const composed = await ops(mf, '/ops/task', { command_id: composeId ?? `${prefix}-t`, orderId, location: LOC, window: WIN });
  expect(composed['ok'], JSON.stringify(composed)).toBe(true);
  // Register only when this rider is new to the roster (the seam test
  // gives a second course to the rider whose first one was delivered).
  const roster = (await ops(mf, '/ops/riders')) as { riders?: { riderId: string }[] };
  if (!(roster.riders ?? []).some((r) => r.riderId === riderId)) {
    await ops(mf, '/ops/riders', { riderId, displayName: riderId, phoneAlias: prefix });
    await ops(mf, '/ops/riders/certify', { riderId, certified: true });
  }
  const code = (await ops(mf, '/ops/rider-code/mint', { riderId }))['code'] as string;
  const { acts, session } = appPorts(mf);
  await acts.ackPrivacy(code);
  const shift = await acts.startShift(code);
  // A rider given a second course is still on shift from the first.
  if (!shift.ok && !(shift.reason === 'refused' && shift.refus === 'already_on_shift')) throw new Error(`start refused: ${JSON.stringify(shift)}`);
  const granted = await ops(mf, '/ops/assign', { command_id: `${prefix}-a`, taskId: composed['taskId'], riderId });
  expect(granted['ok'], JSON.stringify(granted)).toBe(true);
  const assignmentId = (granted['assignment'] as Json)['assignmentId'] as string;
  const accepted = await acts.accepterCourse(code, assignmentId);
  expect(accepted.ok, JSON.stringify(accepted)).toBe(true);
  // The supplier confirms the code the rider says: what the custody codes wait on.
  const lu = await appPorts(mf).session.signIn(code);
  if (!lu.ok) throw new Error('sign-in refused');
  expect(await intake(mf, '/intake/ramassage/verify', { command_id: `${prefix}-ram`, orderId, code: lu.session.assignment?.codeRamassage })).toEqual({ ok: true, verdict: 'confirme' });
  return { session, acts, code, assignmentId, taskId: composed['taskId'] as string };
}

/** The chain is open on the REAL custody worker once its ledger answers. */
async function attendreChaine(custody: Miniflare, orderId: string): Promise<void> {
  for (let i = 0; i < 80; i += 1) {
    const res = await custody.dispatchFetch(`http://custody/ops/ledger?orderId=${orderId}`, {
      headers: { Authorization: `Bearer ${CUSTODY_OPS}` },
    });
    await res.text();
    if (res.status === 200) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('custody chain never opened');
}

/** `/rider/moi`, raw off the wire — the read the app's reset turns on. */
async function moiAssignment(mf: Miniflare, code: string): Promise<unknown> {
  const res = await mf.dispatchFetch('http://logistics/rider/moi', {
    headers: { Authorization: `Bearer ${code}` },
  });
  expect(res.status).toBe(200);
  const json = (await res.json()) as Json;
  return (json['rider'] as Json)['assignment'];
}

/** Drive the rider's real road on custody up to and INCLUDING the drop. */
async function routeJusquAuDrop(
  custody: Miniflare,
  logistics: Miniflare,
  orderId: string,
  code: string,
  prefix: string,
  dropCode: string,
  /** A time the rider's requests claim — custody must never record it. */
  at?: string,
): Promise<void> {
  const dit = at === undefined ? {} : { at };
  await attendreChaine(custody, orderId);
  const { session } = appPorts(logistics);
  const moi = await session.signIn(code);
  if (!moi.ok) throw new Error('sign-in refused');
  const assignment = moi.session.assignment as unknown as Json;
  const pv = assignment['codeVerification'] as string;
  const sc = assignment['codeScelle'] as string;
  expect(typeof pv).toBe('string');
  expect(typeof sc).toBe('string');

  const verified = await riderCustody(custody, '/rider/verification', code, {
    orderId, command_id: `${prefix}-v`, presentedPickupCode: pv,
    checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${prefix}`, ...dit,
  });
  expect(verified.status, JSON.stringify(verified.json)).toBe(200);

  const began = await riderCustody(custody, '/rider/custody/begin', code, {
    orderId, command_id: `${prefix}-b`, custodySealId: sc, sealPhotoRefs: [], ...dit,
  });
  expect(began.status, JSON.stringify(began.json)).toBe(200);
  const chain = began.json['chain'] as Json;

  // Shop+ arms the buyer's code through ITS producer door — the real road.
  const armed = await custody.dispatchFetch('http://custody/produce-shop/secrets/arm', {
    method: 'POST',
    headers: { Authorization: `Bearer ${SHOP_ARM_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ orderId, command_id: `${prefix}-arm-drop`, kind: 'buyer_drop_code', secret: dropCode }),
  });
  expect(armed.status).toBe(200);
  await armed.text();

  // On the road, then at her door: every door act comes after the arrival.
  for (const etape of ['depart', 'arrive'] as const) expect((await riderCustody(custody, `/rider/transit/${etape}`, code, { orderId: orderId, command_id: `${etape}-${orderId}` })).status).toBe(200);
  const evidence = await riderCustody(custody, '/rider/delivery/evidence', code, {
    orderId, command_id: `${prefix}-e`,
    bundle: {
      taskId: chain['task_id'], packageId: chain['package_id'], custodySealId: sc,
      artifacts: [], capturedAt: '2026-08-13T10:00:00.000Z',
    },
    ...dit,
  });
  expect(evidence.status, JSON.stringify(evidence.json)).toBe(200);

  const drop = await riderCustody(custody, '/rider/delivery/drop', code, {
    orderId, command_id: `${prefix}-d`, dropCode, ...dit,
  });
  expect(drop.status, JSON.stringify(drop.json)).toBe(200);
  expect(drop.json).toMatchObject({ ok: true, status: 'custody_with_customer' });
}

describe('COURSE-LIVRÉE — the seam, end to end, and the rider walks free', () => {
  it('drop on the REAL custody worker → the wire crosses → /rider/moi null, board clear, delivered on the ledger, remove unblocked, rider assignable again', async () => {
    const hold: Hold = {};
    spawnLogistics(hold);
    spawnCustody(hold, mkdtempSync(join(tmpdir(), 'course-livree-custody-')));
    const logistics = hold.logistics!;
    const custody = hold.custody!;

    const O = 'ord-livree-seam-1';
    const RIDER = 'rider-livree-1';
    const { code, assignmentId } = await courseConfiee(logistics, O, RIDER, 's1');

    // Before the drop the course is live: the book still serves it.
    expect(await moiAssignment(logistics, code)).not.toBeNull();

    await routeJusquAuDrop(custody, logistics, O, code, 's1', 'DROP-LIVREE-0001');

    // ═══ THE WIRE: custody's alarm posts the confirmation; the LOGISTICS
    // ledger — not the response — is what must say the course ended. ═══
    let assignment: unknown = 'unread';
    for (let i = 0; i < 80; i += 1) {
      assignment = await moiAssignment(logistics, code);
      if (assignment === null) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    expect(assignment, 'the rider must return to the waiting state').toBeNull();

    // The board's active assignments drop the course.
    const board = (await ops(logistics, '/ops/board'))['board'] as { assignments: Json[] };
    expect(board.assignments.some((a) => a['assignmentId'] === assignmentId)).toBe(false);

    // ASK THE LEDGER by name: the door's state answer reads 'delivered'.
    const probe = await livreeDoor(logistics, LIVREE_KEY, { orderId: O, command_id: 'probe-1', at: T });
    expect(probe.status).toBe(200);
    expect(probe.json).toMatchObject({ ok: true, status: 'deja_livree' });
    const recorded = probe.json['assignment'] as Json;
    expect(recorded).toMatchObject({ assignmentId, orderId: O, riderId: RIDER, status: 'delivered' });
    const deliveredAt = recorded['deliveredAt'];
    expect(typeof deliveredAt).toBe('string');

    // ═══ IDEMPOTENT REPLAY: a redelivered drop moves NOTHING — same instant
    // on the ledger after the replay, and the replayed answer says deja. ═══
    const redrop = await riderCustody(custody, '/rider/delivery/drop', code, {
      orderId: O, command_id: 's1-d', dropCode: 'DROP-LIVREE-0001',
    });
    expect(redrop.status).toBe(200);
    expect(redrop.json['duplicate']).toBe(true);
    await new Promise((r) => setTimeout(r, 1_000));
    const after = await livreeDoor(logistics, LIVREE_KEY, { orderId: O, command_id: 'probe-2', at: T });
    expect(after.json).toMatchObject({ ok: true, status: 'deja_livree' });
    expect((after.json['assignment'] as Json)['deliveredAt']).toBe(deliveredAt);

    // ═══ THE RIDER IS FREE. The same riderId is ASSIGNABLE again: if the
    // delivered course's anchored lease had not released (cause
    // 'completed'), THE authority would refuse this acquire
    // 'rider_already_leased' whatever the roster says. The outcome, not the
    // guard. Asked before any removal: a removed number is never registered
    // again, so this is the one moment the same riderId can be asked. ═══
    const again = await courseConfiee(logistics, 'ord-livree-seam-2', RIDER, 's2');
    expect(again.assignmentId).toBeTruthy();
    expect(await moiAssignment(logistics, again.code)).not.toBeNull();

    // …and Remove stops refusing rider_carrying: the second course taken back
    // from him, neither it nor the delivered one keeps him « carrying ».
    const repris = await ops(logistics, '/ops/assignment/take-back', { command_id: 's2-tb', assignmentId: again.assignmentId, custodyNotBegun: true });
    expect(repris['ok'], JSON.stringify(repris)).toBe(true);
    const removed = await ops(logistics, '/ops/riders/remove', { riderId: RIDER, custodyNotBegun: true });
    expect(removed).toMatchObject({ ok: true, status: 'removed' });
  }, 120_000);

  it('Shop+ takes every message and never answers: the rider is free within seconds of her code, not after Shop+’s ten seconds a message', async () => {
    const hold: Hold = {};
    spawnLogistics(hold);
    // Down from the departure on, so her code lands while a message is already
    // out at Shop+: the wait the course's end must not share.
    const recus: string[] = [];
    let rendre: () => void = () => {};
    const silence = new Promise<void>((r) => { rendre = r; });
    spawnCustody(hold, mkdtempSync(join(tmpdir(), 'course-livree-custody-')), {
      shop: async (request) => {
        recus.push(new URL(request.url).pathname);
        await silence;
        return Response.json({ ok: false, reason: 'unavailable' }, { status: 503 });
      },
    });
    const logistics = hold.logistics!;
    try {
      const { code } = await courseConfiee(logistics, 'ord-livree-muet', 'rider-livree-muet', 'mu');
      await routeJusquAuDrop(hold.custody!, logistics, 'ord-livree-muet', code, 'mu', 'DROP-LIVREE-MUET');
      const remis = Date.now();
      expect(recus, 'the departure is out at Shop+, unanswered').toEqual(['/fulfillment/transit']);
      while ((await moiAssignment(logistics, code)) !== null && Date.now() - remis < 40_000) await new Promise((r) => setTimeout(r, 100));
      expect(Date.now() - remis, 'he waits for his next course').toBeLessThan(5_000);
      expect(recus, 'Shop+’s other messages still leave one after the other').toEqual(['/fulfillment/transit']);
    } finally {
      rendre();
    }
  }, 120_000);

  it('the rider’s requests claim 2020: the course closes on Séra’s clock, on the logistics ledger and in the fleet count', async () => {
    const hold: Hold = {};
    spawnLogistics(hold);
    spawnCustody(hold, mkdtempSync(join(tmpdir(), 'course-livree-custody-heure-')));
    const logistics = hold.logistics!;
    const custody = hold.custody!;

    const O = 'ord-livree-heure-1';
    const RIDER = 'rider-livree-heure';
    const { code } = await courseConfiee(logistics, O, RIDER, 'h1');
    const before = Date.now();
    await routeJusquAuDrop(custody, logistics, O, code, 'h1', 'DROP-LIVREE-HEURE', '2020-01-01T00:00:00.000Z');
    const dropped = Date.now();

    let assignment: unknown = 'unread';
    for (let i = 0; i < 80; i += 1) {
      assignment = await moiAssignment(logistics, code);
      if (assignment === null) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    expect(assignment, 'the course closed').toBeNull();

    // ASK THE LEDGER: the instant logistics recorded the delivery at.
    const probe = await livreeDoor(logistics, LIVREE_KEY, { orderId: O, command_id: 'probe-heure', at: T });
    expect(probe.json).toMatchObject({ ok: true, status: 'deja_livree' });
    const deliveredAt = (probe.json['assignment'] as Json)['deliveredAt'];
    expect(typeof deliveredAt).toBe('string');
    const t = Date.parse(deliveredAt as string);
    expect(t >= before - 2_000 && t <= dropped + 2_000, `deliveredAt=${String(deliveredAt)} must be Séra's clock at the drop`).toBe(true);

    // The fleet book counts it among this fortnight's deliveries.
    const flotte = await ops(logistics, '/ops/flotte');
    expect((flotte['utilisation'] as Json)['livrees'], JSON.stringify(flotte['utilisation'])).toBe(1);
  }, 120_000);

  it('an order the book never carried settles as aucune_course — 200, never a retrying refusal', async () => {
    const hold: Hold = {};
    spawnLogistics(hold);
    spawnCustody(hold, mkdtempSync(join(tmpdir(), 'course-livree-custody-inconnu-')));
    const logistics = hold.logistics!;
    const res = await livreeDoor(logistics, LIVREE_KEY, { orderId: 'ord-jamais-vu', command_id: 'x-1', at: T });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ok: true, status: 'aucune_course' });
    // Malformed stays a 400 — a producer bug is a repeating refusal, honestly.
    expect((await livreeDoor(logistics, LIVREE_KEY, { orderId: 'ord-x' })).status).toBe(400);
  }, 60_000);
});

describe('PORTE-DISPATCH — a pay-at-door order becomes dispatchable (founder bug 2026-08-13)', () => {
  /**
   * FOUNDER BUG (2026-08-13): « the creer course is not working if the buyer
   * chooses the pay at the door. » Shop+ confirms a door order on its
   * D-funded leg and posts {orderId, status:'funded', paymentMode:
   * quote.paymentMode, asOf} to /intake/funding; only Séra's stale E1
   * FULL_PREPAY-only bound refused it — at the compose gate AND on the
   * founder's /ops/a-preparer list. This walk drives the whole dispatch road
   * for the door mode on the real bundles: intake → the awaiting list NAMES
   * it → compose admits → assign admits → the rider accepts → custody's file
   * opens HOLDING the door mode. That last fact is asked of custody's own
   * persisted chain (an IDENTICAL re-open absorbs `already_open`; the same
   * chain re-asked under FULL_PREPAY refuses by name), never of the produce
   * response. Downstream stays custody's: its SE-I11 door-payment gate is
   * pinned in custody-service/test/door-flow.test.ts.
   */
  const DOOR = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR';

  it('door-funded + ready → listed on /ops/a-preparer → compose, assign, accept run → custody opens the file with the door mode', async () => {
    const hold: Hold = {};
    spawnLogistics(hold);
    spawnCustody(hold, mkdtempSync(join(tmpdir(), 'course-livree-custody-porte-')));
    const logistics = hold.logistics!;
    const custody = hold.custody!;

    const O = 'ord-porte-dispatch-1';
    // The fact EXACTLY as Shop+ posts it: status funded, mode verbatim, no amount.
    await intake(logistics, '/intake/funding', { orderId: O, status: 'funded', paymentMode: DOOR, asOf: T });
    await intake(logistics, '/intake/readiness', { orderId: O, ready: true, asOf: T, supplierRef: 'supplier-livree-1' });

    // The founder's awaiting list must NAME the door order — before the fix
    // it never appeared, so « créer la course » had nothing to start from.
    const attente = (await ops(logistics, '/ops/a-preparer'))['attente'] as Json[];
    expect(
      attente.find((r) => r['orderId'] === O),
      'a funded+ready door order must appear on /ops/a-preparer',
    ).toMatchObject({ orderId: O, paymentMode: DOOR });

    // Compose + assign + accept — the same helper the FULL_PREPAY seam walks,
    // on the door mode (before the fix: 422 payment_mode_not_available_e1 at compose).
    const { code, taskId } = await courseConfiee(logistics, O, 'rider-porte-1', 'pd1', undefined, DOOR);
    expect(await moiAssignment(logistics, code)).not.toBeNull();

    // The custody file opens off the real produce wire…
    await attendreChaine(custody, O);
    // …and custody HOLDS the door mode. Its chain equality includes
    // paymentMode, so the identical re-open absorbing while the FULL_PREPAY
    // re-ask refuses is custody's own storage answering which mode it holds.
    const chainOpen = async (paymentMode: string): Promise<{ status: number; json: Json }> => {
      const { status, json } = await objetCustody(custody, 'POST', '/order/open', {
        orderId: O,
        taskId,
        packageId: `pkg-${O}`,
        correlationId: `corr-${O}`,
        supplierId: 'supplier-livree-1',
        paymentMode,
      });
      return { status, json };
    };
    const held = await chainOpen(DOOR);
    expect(held.status, JSON.stringify(held.json)).toBe(200);
    expect(held.json['status']).toBe('already_open');
    const denied = await chainOpen('FULL_PREPAY');
    expect(denied.status).toBe(409);
    expect(denied.json).toMatchObject({ ok: false, reason: 'chain_already_open_with_other_ids' });
  }, 120_000);

  /**
   * ═══ THE FOUNDER'S DROP (2026-08-14) — from his refused code to the FULL
   * §6.3 road, on the real Workers ═══
   *
   * He drove a pay-at-door course to the door and typed the buyer's code:
   * « Séra a refusé ». The reproduction pinned the true terminal — 409
   * `inspection_not_accepted`, the unwired door stage — and PORTE-CUSTODY
   * built the wire the same day (founder ruling (b): category-less products
   * inspect under `uncategorised_conservative`, outer packaging only). This
   * walk now crosses the WHOLE §6.3 sequence between the two REAL Workers,
   * refusal by named refusal: the drop refuses until the inspection is
   * recorded (his exact moment, kept as the mid-road pin) · refuses again
   * until the provider-actored `payment.door_leg_confirmed.v1` arrives on
   * Shop+'s producer door (SE-I11 — the rider asserts nothing) · then the
   * same code delivers, custody→customer, and the course-livrée wire walks
   * the rider free. Each drop attempt carries a FRESH command_id — a drop
   * refusal is a committed outcome and replays byte-for-byte, so a retry
   * under the same id would replay the 409 forever; the state-duplicate
   * branch is what makes fresh ids retry-safe after a lost 200.
   */
  it('the founder\'s door road, whole: refused by name at each unearned step, delivered once inspection + provider signal land, rider walks free', async () => {
    const hold: Hold = {};
    spawnLogistics(hold);
    spawnCustody(hold, mkdtempSync(join(tmpdir(), 'course-livree-custody-porte-drop-')));
    const logistics = hold.logistics!;
    const custody = hold.custody!;

    const O = 'ord-porte-drop-1';
    await intake(logistics, '/intake/funding', { orderId: O, status: 'funded', paymentMode: DOOR, asOf: T });
    await intake(logistics, '/intake/readiness', { orderId: O, ready: true, asOf: T, supplierRef: 'supplier-livree-1' });
    const { code } = await courseConfiee(logistics, O, 'rider-porte-2', 'pd2', undefined, DOOR);
    await attendreChaine(custody, O);

    const { session } = appPorts(logistics);
    const moi = await session.signIn(code);
    if (!moi.ok) throw new Error('sign-in refused');
    const assignment = moi.session.assignment as unknown as Json;
    const pv = assignment['codeVerification'] as string;
    const sc = assignment['codeScelle'] as string;

    const verified = await riderCustody(custody, '/rider/verification', code, {
      orderId: O, command_id: 'pd2-v', presentedPickupCode: pv,
      checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: 'ev-pd2',
    });
    expect(verified.status, JSON.stringify(verified.json)).toBe(200);
    const began = await riderCustody(custody, '/rider/custody/begin', code, {
      orderId: O, command_id: 'pd2-b', custodySealId: sc, sealPhotoRefs: [],
    });
    expect(began.status, JSON.stringify(began.json)).toBe(200);
    const chain = began.json['chain'] as Json;
    const armed = await custody.dispatchFetch('http://custody/produce-shop/secrets/arm', {
      method: 'POST',
      headers: { Authorization: `Bearer ${SHOP_ARM_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId: O, command_id: 'pd2-arm-drop', kind: 'buyer_drop_code', secret: 'DROP-PORTE-0001' }),
    });
    expect(armed.status).toBe(200);
    await armed.text();
    // On the road, then at her door: every door act comes after the arrival.
    for (const etape of ['depart', 'arrive'] as const) expect((await riderCustody(custody, `/rider/transit/${etape}`, code, { orderId: O, command_id: `${etape}-${O}` })).status).toBe(200);
    const evidence = await riderCustody(custody, '/rider/delivery/evidence', code, {
      orderId: O, command_id: 'pd2-e',
      bundle: {
        taskId: chain['task_id'], packageId: chain['package_id'], custodySealId: sc,
        artifacts: [], capturedAt: '2026-08-14T10:00:00.000Z',
      },
    });
    expect(evidence.status, JSON.stringify(evidence.json)).toBe(200);

    // The founder's exact moment: the RIGHT code, and the ledger refuses —
    // by name here, where his screen said only « Séra a refusé ».
    const drop = await riderCustody(custody, '/rider/delivery/drop', code, {
      orderId: O, command_id: 'pd2-d1', dropCode: 'DROP-PORTE-0001',
    });
    expect(drop.status, JSON.stringify(drop.json)).toBe(409);
    expect(drop.json).toMatchObject({ ok: false, reason: 'inspection_not_accepted' });

    // ═══ THE RACE (verifier BLOCKER, closed 2026-08-14): she pays on her
    // page BEFORE the rider records her accord. The signal arrives NOT
    // awaited — refused by name, and COMMITTED: this exact outer id will
    // answer this exact 409 forever. Shop+'s wire therefore mints a fresh
    // outer id per attempt; the spine's own idempotency keys on the EVENT's
    // envelope id, which is what keeps the alert single and the
    // consumption absorbed across re-judgments. ═══
    const doorEvent = {
      name: 'payment.door_leg_confirmed.v1',
      envelope: {
        command_id: 'door-webhook-pd2-1', correlation_id: `corr-${O}`, aggregateVersion: 1,
        actor: 'payment-provider:sandbox', serverTime: T, version: '1',
      },
      payload: {
        provider: 'sandbox-provider', payment_attempt_id: 'payatt-pd2', collectRef: `collect-${O}`,
        amount: 11_500, fee: 0, status: 'captured', order_id: O, redelivery: 0,
      },
    };
    const posteSignal = async (outerId: string): Promise<{ status: number; json: Json }> => {
      const res = await custody.dispatchFetch('http://custody/produce-shop/door-signal', {
        method: 'POST',
        headers: { Authorization: `Bearer ${SHOP_ARM_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId: O, command_id: outerId, event: doorEvent }),
      });
      return { status: res.status, json: (await res.json()) as Json };
    };
    const tot = await posteSignal('door-signal-door-webhook-pd2-1-a0');
    expect(tot.status).toBe(409);
    expect(tot.json).toMatchObject({ ok: false, reason: 'door_signal_not_awaited' });

    // The rider records the OBSERVABLE session — buyer accepts, seal intact,
    // nothing opened — under the founder's conservative fallback category.
    const inspection = await riderCustody(custody, '/rider/door/inspection', code, {
      orderId: O, command_id: 'pd2-insp',
      inspectionCategory: 'uncategorised_conservative',
      packageOpened: false, manufacturerSealOpened: false, custodySealIntact: true,
      buyerAccepts: true,
      startedAt: '2026-08-14T10:01:00.000Z', completedAt: '2026-08-14T10:03:00.000Z',
      evidenceBundleId: 'ev-pd2',
    });
    expect(inspection.status, JSON.stringify(inspection.json)).toBe(200);
    expect(inspection.json).toMatchObject({ ok: true, kind: 'accepted' });

    // Her accord landed while the provider's word sat refused « not
    // awaited »: custody judges that same word again at once (still only the
    // PROVIDER's word, SE-I11), so her code delivers now.
    const dropApresAccord = await riderCustody(custody, '/rider/delivery/drop', code, {
      orderId: O, command_id: 'pd2-d2', dropCode: 'DROP-PORTE-0001',
    });
    expect(dropApresAccord.status, JSON.stringify(dropApresAccord.json)).toBe(200);
    expect(dropApresAccord.json).toMatchObject({ ok: true, status: 'custody_with_customer' });

    // The frozen early id replays its recorded refusal VERBATIM — the exact
    // stranding a reused outer id would have shipped. The FRESH attempt id
    // (Shop+'s `-a1`, same event bytes, actor `payment-provider:sandbox` —
    // the byte the LIVE wire carries; a kinder actor here once hid a dead
    // wire, §9.8) now finds that payment already counted.
    const rejoue = await posteSignal('door-signal-door-webhook-pd2-1-a0');
    expect(rejoue).toEqual({ status: tot.status, json: { ...tot.json, duplicate: true } });
    // Shop+'s fresh attempt for the same payment, already counted: absorbed.
    const signal = await posteSignal('door-signal-door-webhook-pd2-1-a1');
    expect(signal).toEqual({ status: 200, json: { ok: true, duplicate: true } });
    // Custody's own ledger counts her payment once — the first word, judged
    // again at her accord — never the fresh attempt as a second.
    const grand = await custody.dispatchFetch(`http://custody/ops/ledger?orderId=${O}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
    expect(grand.status).toBe(200);
    const paiements = (((await grand.json()) as Json)['entries'] as Json[])
      .filter((e) => e['kind'] === 'validation_decision' && (e['payload'] as Json | undefined)?.['result'] === 'door_payment_confirmed');
    expect(paiements.map((e) => (e['payload'] as Json)['command_id']), 'one payment counted, not two').toEqual([doorEvent.envelope.command_id]);

    // ═══ And the course-livrée wire ends the course: the LOGISTICS ledger —
    // never the response — walks the rider back to waiting. ═══
    let apres: unknown = 'unread';
    for (let i = 0; i < 80; i += 1) {
      apres = await moiAssignment(logistics, code);
      if (apres === null) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    expect(apres, 'after the door delivery the rider must return to waiting').toBeNull();
  }, 120_000);
});

describe('REFUS-NOMMÉ — the compose door re-asked for a DELIVERED course (contract certification for the Boutik+ console)', () => {
  /**
   * FOUNDER BUG (2026-08-13): « Créer la course » on a re-relayed sandbox
   * order answered the console's GENERIC banner. This pin establishes what the
   * REAL door actually says to the console's exact deterministic command shape
   * (`cmd-boutik-tache-${orderId}`, boutik sera-service.ts) once the course is
   * DELIVERED — because COURSE-LIVRÉE deliberately leaves the delivered queue
   * row `assigned`, and only `/ops/order/retirer` clears it. NO service code
   * changes here: Séra's refusal is correct by design; the console must NAME
   * it instead of saying « Réessayez ».
   */
  it('same command_id replays {ok:true,duplicate:true,taskId}; a DIFFERENT command_id gets the 409 order_already_has_task with taskId + status', async () => {
    const hold: Hold = {};
    spawnLogistics(hold);
    spawnCustody(hold, mkdtempSync(join(tmpdir(), 'course-livree-custody-refus-')));
    const logistics = hold.logistics!;
    const custody = hold.custody!;

    const O = 'ord-refus-nomme-1';
    // THE APP'S EXACT SHAPE — deterministic per order, so a console re-relay
    // of a course the SAME console composed arrives as the SAME command_id.
    const APP_CMD = `cmd-boutik-tache-${O}`;
    const { code, taskId } = await courseConfiee(logistics, O, 'rider-refus-1', 'rn1', APP_CMD);
    await routeJusquAuDrop(custody, logistics, O, code, 'rn1', 'DROP-REFUS-0001');

    // The course is DELIVERED on logistics' own ledger before any re-compose.
    let assignment: unknown = 'unread';
    for (let i = 0; i < 80; i += 1) {
      assignment = await moiAssignment(logistics, code);
      if (assignment === null) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    expect(assignment, 'the delivered course must have ended on logistics').toBeNull();

    // ═══ FACT 1 — the SAME command (a console re-composing the course IT
    // composed): the door answers the compose's own replay — 200, duplicate,
    // the OLD taskId. NOT a refusal; the console's port maps this to ok. ═══
    const replay = await opsRaw(logistics, '/ops/task', { command_id: APP_CMD, orderId: O, location: LOC, window: WIN });
    expect(replay.status).toBe(200);
    expect(replay.json).toEqual({ ok: true, admitted: true, duplicate: true, taskId });

    // ═══ FACT 2 — ANY OTHER command for the same order: the named, permanent
    // 409. These are the CERTIFIED BYTES the Boutik+ walk's double answers —
    // the only door answer that produces the founder's refusal banner. ═══
    const refused = await opsRaw(logistics, '/ops/task', { command_id: 'cmd-autre-provenance-1', orderId: O, location: LOC, window: WIN });
    expect(refused.status).toBe(409);
    expect(refused.json).toEqual({ ok: false, reason: 'order_already_has_task', taskId, status: 'assigned' });

    // Neither probe moved anything: the course stays ended, the row stays his
    // to retire — `/ops/order/retirer` remains the one cleanup door.
    expect(await moiAssignment(logistics, code)).toBeNull();
  }, 120_000);
});

describe('the door — custody\'s key and nothing else opens it', () => {
  it('wrong key and no key are the one uniform 401; unwired fails CLOSED; a rider\'s own code opens neither road to it', async () => {
    const hold: Hold = {};
    spawnLogistics(hold);
    spawnCustody(hold, mkdtempSync(join(tmpdir(), 'course-livree-custody-auth-')));
    const logistics = hold.logistics!;

    const wrong = await livreeDoor(logistics, 'not-the-key', { orderId: 'o', command_id: 'c', at: T });
    expect(wrong.status).toBe(401);
    const naked = await logistics.dispatchFetch('http://logistics/produce/course-livree', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId: 'o', command_id: 'c', at: T }),
    });
    expect(naked.status).toBe(401);
    expect(await naked.json()).toEqual(wrong.json);

    // A RIDER'S PERSONAL CODE — a valid one — opens neither road to this
    // door: a carrier must never validate their own delivery.
    await ops(logistics, '/ops/riders', { riderId: 'rider-auth-1', displayName: 'R', phoneAlias: 'a' });
    const code = (await ops(logistics, '/ops/rider-code/mint', { riderId: 'rider-auth-1' }))['code'] as string;
    const viaBearer = await livreeDoor(logistics, code, { orderId: 'o', command_id: 'c', at: T });
    expect(viaBearer.status).toBe(401);
    const viaRiderRoad = await logistics.dispatchFetch('http://logistics/rider/produce/course-livree', {
      method: 'POST',
      headers: { Authorization: `Bearer ${code}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId: 'o', command_id: 'c', at: T }),
    });
    expect(viaRiderRoad.status).toBe(404);
    await viaRiderRoad.text();

    // Unwired Worker: the right key is still refused — fail closed.
    const bare = new Miniflare({
      modules: true,
      scriptPath: 'dist-worker/worker.mjs',
      durableObjects: { LOGISTICS: 'LogisticsDO' },
      durableObjectsPersist: mkdtempSync(join(tmpdir(), 'course-livree-logistics-unwired-')),
      bindings: { SERA_OPS_SECRET: OPS },
    });
    live.push(bare);
    const closed = await livreeDoor(bare, LIVREE_KEY, { orderId: 'o', command_id: 'c', at: T });
    expect(closed.status).toBe(401);
  }, 60_000);
});

describe('the wire rests honestly without its key, and a replayed drop revives it', () => {
  it('no SERA_COURSE_LIVREE_SECRET on custody → the course stays live; key armed + drop replayed → the confirmation crosses', async () => {
    const hold: Hold = {};
    spawnLogistics(hold);
    const custodyDir = mkdtempSync(join(tmpdir(), 'course-livree-custody-rest-'));
    spawnCustody(hold, custodyDir, { livreeWired: false });
    const logistics = hold.logistics!;

    const O = 'ord-livree-rest-1';
    const { code } = await courseConfiee(logistics, O, 'rider-livree-rest', 'r1');
    await routeJusquAuDrop(hold.custody!, logistics, O, code, 'r1', 'DROP-LIVREE-REST');

    // The wire has no key: the row must REST, and the course must stay live
    // on logistics — an honest state, never a silent half-delivery.
    await new Promise((r) => setTimeout(r, 2_000));
    expect(await moiAssignment(logistics, code)).not.toBeNull();

    // The founder arms the secret (custody reboots with it, same storage);
    // the redelivered drop is the recovery hook that revives the resting row.
    await hold.custody!.dispose();
    live = live.filter((m) => m !== hold.custody);
    spawnCustody(hold, custodyDir);
    const redrop = await riderCustody(hold.custody!, '/rider/delivery/drop', code, {
      orderId: O, command_id: 'r1-d', dropCode: 'DROP-LIVREE-REST',
    });
    expect(redrop.status).toBe(200);
    expect(redrop.json['duplicate']).toBe(true);

    let assignment: unknown = 'unread';
    for (let i = 0; i < 80; i += 1) {
      assignment = await moiAssignment(logistics, code);
      if (assignment === null) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    expect(assignment, 'the revived wire must free the rider').toBeNull();
    const probe = await livreeDoor(logistics, LIVREE_KEY, { orderId: O, command_id: 'probe-rest', at: T });
    expect(probe.json).toMatchObject({ ok: true, status: 'deja_livree' });
    expect((probe.json['assignment'] as Json)['status']).toBe('delivered');
  }, 120_000);

  it('a RE-TYPED code (fresh command_id) also revives the resting row — the state-duplicate is a recovery moment', async () => {
    /**
     * ═══ VERIFIER MAJOR (2026-08-13), PINNED ═══ The rider app stops
     * redelivering the moment it hears its 200, so the exact-replay hook
     * above may NEVER fire for a row that rested unarmed — and the founder's
     * actual recovery is typing the drop code again, which arrives under a
     * FRESH command_id and lands in the spine's state-duplicate branch
     * (« deja_livree »). Before the fix that branch revived nothing and the
     * rest state was practically unrevivable; this walk drives the re-typed
     * road end to end and asks the LOGISTICS ledger for the rider's freedom.
     */
    const hold: Hold = {};
    spawnLogistics(hold);
    const custodyDir = mkdtempSync(join(tmpdir(), 'course-livree-custody-retype-'));
    spawnCustody(hold, custodyDir, { livreeWired: false });
    const logistics = hold.logistics!;

    const O = 'ord-livree-retype-1';
    const { code } = await courseConfiee(logistics, O, 'rider-livree-retype', 'r2');
    await routeJusquAuDrop(hold.custody!, logistics, O, code, 'r2', 'DROP-LIVREE-RETYPE');

    await new Promise((r) => setTimeout(r, 2_000));
    expect(await moiAssignment(logistics, code), 'unarmed, the course must rest live').not.toBeNull();

    // The founder arms the secret; the rider (or he) types the code AGAIN —
    // a NEW command_id, never the app outbox's original.
    await hold.custody!.dispose();
    live = live.filter((m) => m !== hold.custody);
    spawnCustody(hold, custodyDir);
    const retype = await riderCustody(hold.custody!, '/rider/delivery/drop', code, {
      orderId: O, command_id: 'r2-d-retype', dropCode: 'DROP-LIVREE-RETYPE',
    });
    expect(retype.status).toBe(200);
    expect(retype.json['status'], 'the spine answers the re-typed code by state').toBe('deja_livree');

    let assignment: unknown = 'unread';
    for (let i = 0; i < 80; i += 1) {
      assignment = await moiAssignment(logistics, code);
      if (assignment === null) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    expect(assignment, 'the re-typed code must revive the wire and free the rider').toBeNull();
    const probe = await livreeDoor(logistics, LIVREE_KEY, { orderId: O, command_id: 'probe-retype', at: T });
    expect(probe.json).toMatchObject({ ok: true, status: 'deja_livree' });
  }, 120_000);
});
