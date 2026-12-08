import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deserialize } from 'node:v8';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { objetCustody } from './objet-custody';
import { createManualConnectivity } from '../../../apps/rider-app/src/offline/connectivity';
import { httpShiftActs } from '../../../apps/rider-app/src/net/shift-acts';
import { httpRiderSession } from '../../../apps/rider-app/src/net/httpRiderSession';

/**
 * ═══ RETOUR-VIVANT-1 — THE ROAD HOME, REAL AGAINST REAL ═══
 *
 * SE6.2's two-key handover needs two Workers to agree: CUSTODY holds the
 * rule (both keys or neither, custody courier → seller), LOGISTICS holds the
 * keys' plaintext and the course. The custody seam
 * (custody-service/test/retour-vivant.e2e.test.ts) proved the rule over a
 * contract-certified logistics stub; THIS file removes the stub. The two
 * Miniflares below each run the OTHER Worker's shipped bundle behind the
 * service binding, so the whole return — refusal, expiry, return-open, the
 * fifth wire, the two minted keys, the supplier's confirmation at the intake
 * door, the handover, the sixth wire, the rider walking free — runs on the
 * bytes wrangler deploys:
 *
 *   custody  ──/produce/retour-ouvert──────────▶ logistics  (mint two keys)
 *   logistics ──/produce/secrets/arm ×2────────▶ custody    (arm them, alarm)
 *   Boutik+  ──/intake/retour/verify──────────▶ logistics  (the supplier's word)
 *   rider    ──/rider/return/handover──────────▶ custody    (both keys)
 *   custody  ──/produce/course-retournee───────▶ logistics  (course `returned`)
 *
 * The proof is asked of the LEDGERS — custody's custodian, logistics' own
 * state answer on its produce door and its `/rider/moi` — never of the
 * response that happened to come back.
 */

const OPS = 'test-ops-retour-vivant';
const INTAKE = 'test-intake-retour-vivant';
const VERIFY = 'test-verify-retour-vivant';
const CUSTODY_OPS = 'test-custody-ops-retour-vivant';
const PRODUCE_KEY = 'test-produce-key-retour-vivant';
const SHOP_ARM_KEY = 'test-shop-arm-key-retour-vivant';
const LIVREE_KEY = 'test-course-livree-key-retour-vivant';
const SUPPLIER = 'supplier-retour-vivant-1';

const CUSTODY_SCRIPT = join(import.meta.dirname, '..', '..', 'custody-service', 'dist-worker', 'worker.mjs');

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose()));
  live = [];
});

interface Hold {
  custody?: Miniflare;
  logistics?: Miniflare;
  /** Custody's object store, so a test can read a stored row. */
  custodyDir?: string;
  /** Set by a test that must know when logistics' pickup-code arms landed:
   *  each arm's command and custody's status, read off the wire, never altered. */
  armes?: { commandId: string; status: number }[];
}

function spawnCustody(hold: Hold): Miniflare {
  hold.custodyDir = mkdtempSync(join(tmpdir(), 'retour-vivant-custody-'));
  const mf = new Miniflare({
    modules: [{ type: 'ESModule', path: 'custody-worker.mjs', contents: readFileSync(CUSTODY_SCRIPT, 'utf8') }],
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: hold.custodyDir,
    serviceBindings: {
      LOGISTICS: (request: Request) => hold.logistics!.dispatchFetch(request.url, request as never) as never,
    },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: CUSTODY_OPS,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SHOP_ARM_SECRET: SHOP_ARM_KEY,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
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
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'retour-vivant-logistics-')),
    serviceBindings: {
      CUSTODY: async (request: Request) => {
        const arme = hold.armes !== undefined && new URL(request.url).pathname === '/produce/secrets/arm'
          ? ((await request.clone().json()) as Json)['command_id'] as string
          : undefined;
        const res = await hold.custody!.dispatchFetch(request.url, request as never);
        if (arme !== undefined) hold.armes!.push({ commandId: arme, status: res.status });
        return res as never;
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

async function intake(mf: Miniflare, path: string, body: unknown): Promise<Json> {
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${INTAKE}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(res.status, path).toBe(200);
  return (await res.json()) as Json;
}

/** The supplier's word, exactly as Boutik+'s fulfillment-service will post
 *  it: the intake key, the order, the code he was TOLD. Status comes home so
 *  the door's refusals can be pinned. */
async function supplierTypes(mf: Miniflare, key: string, body: unknown): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch('http://logistics/intake/retour/verify', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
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

async function produceDoor(mf: Miniflare, path: string, key: string, body: unknown): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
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

const T = '2026-09-17T09:00:00.000Z';
const T_PLUS_16 = '2026-09-17T09:16:00.000Z';
const LOC = { zone: 'Zogona, Ouagadougou', landmark: "À l'échangeur", directions: '', maskedRelay: '' };
const WIN = { start: T, end: '2026-09-17T16:00:00.000Z' };
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };
const DOOR = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR';

async function courseConfiee(mf: Miniflare, orderId: string, riderId: string, prefix: string) {
  await intake(mf, '/intake/funding', { orderId, status: 'funded', paymentMode: DOOR, asOf: T });
  await intake(mf, '/intake/readiness', { orderId, ready: true, asOf: T, supplierRef: SUPPLIER });
  const composed = await ops(mf, '/ops/task', { command_id: `${prefix}-t`, orderId, location: LOC, window: WIN });
  expect(composed['ok'], JSON.stringify(composed)).toBe(true);
  const roster = (await ops(mf, '/ops/riders')) as { riders?: { riderId: string }[] };
  if (!(roster.riders ?? []).some((r) => r.riderId === riderId)) {
    await ops(mf, '/ops/riders', { riderId, displayName: riderId, phoneAlias: prefix });
    await ops(mf, '/ops/riders/certify', { riderId, certified: true });
  }
  const code = (await ops(mf, '/ops/rider-code/mint', { riderId }))['code'] as string;
  const { acts } = appPorts(mf);
  await acts.ackPrivacy(code);
  const shift = await acts.startShift(code);
  // A rider still on shift from his returned course starts nothing new —
  // the door names it, and it is the state this file wants him in.
  if (!shift.ok && (shift as { refus?: string }).refus !== 'already_on_shift') throw new Error(`start refused: ${JSON.stringify(shift)}`);
  const granted = await ops(mf, '/ops/assign', { command_id: `${prefix}-a`, taskId: composed['taskId'], riderId });
  expect(granted['ok'], JSON.stringify(granted)).toBe(true);
  const assignmentId = (granted['assignment'] as Json)['assignmentId'] as string;
  const accepted = await acts.accepterCourse(code, assignmentId);
  expect(accepted.ok, JSON.stringify(accepted)).toBe(true);
  // The supplier confirms the code the rider says: what the custody codes wait on.
  const lu = await appPorts(mf).session.signIn(code);
  if (!lu.ok) throw new Error('sign-in refused');
  expect(await intake(mf, '/intake/ramassage/verify', { command_id: `${prefix}-ram`, orderId, code: lu.session.assignment?.codeRamassage })).toEqual({ ok: true, verdict: 'confirme' });
  return { code, assignmentId, taskId: composed['taskId'] as string };
}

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

async function custodian(custody: Miniflare, orderId: string): Promise<unknown> {
  const res = await custody.dispatchFetch(`http://custody/ops/ledger?orderId=${orderId}`, {
    headers: { Authorization: `Bearer ${CUSTODY_OPS}` },
  });
  return ((await res.json()) as Json)['currentCustodian'];
}

/** `/rider/moi`, raw off the wire — the read the app's return screen turns on. */
async function moiAssignment(mf: Miniflare, code: string): Promise<Json | null> {
  const res = await mf.dispatchFetch('http://logistics/rider/moi', { headers: { Authorization: `Bearer ${code}` } });
  expect(res.status).toBe(200);
  const json = (await res.json()) as Json;
  return (json['rider'] as Json)['assignment'] as Json | null;
}

async function attendreMoi(mf: Miniflare, code: string, done: (a: Json | null) => boolean, why: string): Promise<Json | null> {
  let a: Json | null = null;
  for (let i = 0; i < 80; i += 1) {
    a = await moiAssignment(mf, code);
    if (done(a)) return a;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`${why} — last /rider/moi: ${JSON.stringify(a)}`);
}

/** The rider's road on custody, up to the door: verified, sealed, the
 *  buyer's code armed by Shop+, evidence recorded — the state the ladder
 *  and the inspection both start from. */
async function jusquaLaPorte(custody: Miniflare, logistics: Miniflare, orderId: string, code: string, prefix: string): Promise<void> {
  await attendreChaine(custody, orderId);
  const { session } = appPorts(logistics);
  const moi = await session.signIn(code);
  if (!moi.ok) throw new Error('sign-in refused');
  const assignment = moi.session.assignment as unknown as Json;
  const pv = assignment['codeVerification'] as string;
  const sc = assignment['codeScelle'] as string;
  const verified = await riderCustody(custody, '/rider/verification', code, {
    orderId, command_id: `${prefix}-v`, presentedPickupCode: pv, checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${prefix}`,
  });
  expect(verified.status, JSON.stringify(verified.json)).toBe(200);
  const began = await riderCustody(custody, '/rider/custody/begin', code, { orderId, command_id: `${prefix}-b`, custodySealId: sc, sealPhotoRefs: [] });
  expect(began.status, JSON.stringify(began.json)).toBe(200);
  const chain = began.json['chain'] as Json;
  const armed = await custody.dispatchFetch('http://custody/produce-shop/secrets/arm', {
    method: 'POST',
    headers: { Authorization: `Bearer ${SHOP_ARM_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ orderId, command_id: `${prefix}-arm-drop`, kind: 'buyer_drop_code', secret: `DROP-${prefix}` }),
  });
  expect(armed.status).toBe(200);
  await armed.text();
  // On the road, then at her door: every door act comes after the arrival.
  for (const etape of ['depart', 'arrive'] as const) expect((await riderCustody(custody, `/rider/transit/${etape}`, code, { orderId: orderId, command_id: `${etape}-${orderId}` })).status).toBe(200);
  const evidence = await riderCustody(custody, '/rider/delivery/evidence', code, {
    orderId, command_id: `${prefix}-e`,
    bundle: { taskId: chain['task_id'], packageId: chain['package_id'], custodySealId: sc, artifacts: [], capturedAt: T },
  });
  expect(evidence.status, JSON.stringify(evidence.json)).toBe(200);
}

const CODE_SHAPE = /^[A-Z0-9]{3}-[A-Z0-9]{3}$/;

describe('RETOUR-VIVANT-1 — the road home crosses BOTH real Workers', () => {
  it('buyer-fault ladder → return opened on custody → logistics mints the keys → the supplier confirms the rider’s code → both keys open the handover → custody with the seller → the course closes `returned` → the rider is free and assignable again', async () => {
    const hold: Hold = {};
    spawnLogistics(hold);
    spawnCustody(hold);
    const logistics = hold.logistics!;
    const custody = hold.custody!;

    const O = 'ord-retour-vivant-1';
    const RIDER = 'rider-retour-vivant-1';
    const { code, assignmentId } = await courseConfiee(logistics, O, RIDER, 'rv1');

    // No return is open: the supplier's door judges nothing, and the session
    // carries no key — honest nulls, never a key nobody minted.
    const avant = await supplierTypes(logistics, INTAKE, { command_id: 'sv-0', orderId: O, code: 'ABC-DEF' });
    expect(avant.status).toBe(200);
    expect(avant.json).toEqual({ ok: true, verdict: 'non_confirme' });
    const moiAvant = await moiAssignment(logistics, code);
    expect(moiAvant).toMatchObject({ codeRetour: null, retourConfirmeAt: null, codeRetourFournisseur: null });

    await jusquaLaPorte(custody, logistics, O, code, 'rv1');

    // ═══ THE LADDER, on the real custody Worker: one window, expired unresolved
    // on an escalating reason → the return arm, buyer fault. A money reason
    // comes after her accord at the door. ═══
    expect((await riderCustody(custody, '/rider/door/inspection', code, {
      orderId: O, command_id: 'rv1-acc', inspectionCategory: 'uncategorised_conservative', packageOpened: false, manufacturerSealOpened: false,
      custodySealIntact: true, buyerAccepts: true, startedAt: T, completedAt: T, evidenceBundleId: `sans-photo-porte-${O}`,
    })).status, 'her accord at the door').toBe(200);
    const refused = await riderCustody(custody, '/rider/door/refusal', code, { orderId: O, command_id: 'rv1-ref', reasonCode: 'insufficient_balance' });
    expect(refused.status, JSON.stringify(refused.json)).toBe(200);
    expect(refused.json).toMatchObject({ ok: true, kind: 'window_opened' });
    // The window runs on CUSTODY's clock (the rider door ignores `at`); the
    // test harness's road to the object attests the expiry at now + 16 min — the one lever.
    const expired = await objetCustody(custody, 'POST', '/door/expire', { orderId: O, command_id: 'rv1-exp', at: new Date(Date.now() + 16 * 60_000).toISOString() });
    expect(expired.status, JSON.stringify(expired.json)).toBe(200);
    expect(expired.json['outcome']).toMatchObject({ family: 'return', faultClass: 'buyer' });
    // The NEW return seal (§6.4) rides the session from the first poll,
    // minted by the REAL logistics beside the outbound seal, its own shape.
    const scelleRetour = (await moiAssignment(logistics, code))!['codeScelleRetour'] as string;
    expect(scelleRetour).toMatch(/^RS-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(scelleRetour).not.toBe(moiAvant!['codeScelle']);
    const opened = await riderCustody(custody, '/rider/return/open', code, { orderId: O, command_id: 'rv1-ret', returnSealId: scelleRetour, at: T_PLUS_16 });
    expect(opened.status, JSON.stringify(opened.json)).toBe(200);
    expect(opened.json).toMatchObject({ ok: true, kind: 'return_opened' });

    // ═══ THE FIFTH WIRE crossed to the REAL logistics: it minted the rider's
    // key onto his session. The seller's key is NOT there yet — the supplier
    // has not spoken. ═══
    const ouvert = await attendreMoi(logistics, code, (a) => a !== null && typeof a['codeRetour'] === 'string', 'the retour-ouvert wire never reached logistics');
    const codeRetour = ouvert!['codeRetour'] as string;
    expect(codeRetour).toMatch(CODE_SHAPE);
    expect(ouvert).toMatchObject({ assignmentId, retourConfirmeAt: null, codeRetourFournisseur: null });

    // A wrong code at the supplier's counter: not confirmed, nothing released.
    const faux = await supplierTypes(logistics, INTAKE, { command_id: 'sv-1', orderId: O, code: 'ZZZ-ZZZ' });
    expect(faux.json).toEqual({ ok: true, verdict: 'non_confirme' });
    expect(await moiAssignment(logistics, code)).toMatchObject({ retourConfirmeAt: null, codeRetourFournisseur: null });
    // The intake door answers a VERDICT and never a key.
    expect(JSON.stringify(faux.json)).not.toContain(codeRetour);

    // The rider SAYS his code; the supplier TYPES it (case and dashes
    // forgiven, characters never): confirmed → his acceptance key is
    // released onto the rider's session.
    const vrai = await supplierTypes(logistics, INTAKE, { command_id: 'sv-2', orderId: O, code: codeRetour.toLowerCase().replace('-', ' ') });
    expect(vrai.json).toEqual({ ok: true, verdict: 'confirme', orderIds: [O] });
    expect(JSON.stringify(vrai.json)).not.toMatch(/code[A-Z]/);
    // The supplier's key is released only once both keys are armed on custody.
    const confirme = await attendreMoi(logistics, code, (a) => typeof a?.['codeRetourFournisseur'] === 'string', 'the supplier key never reached the rider');
    expect(typeof confirme!['retourConfirmeAt']).toBe('string');
    const codeFournisseur = confirme!['codeRetourFournisseur'] as string;
    expect(codeFournisseur).toMatch(CODE_SHAPE);
    expect(codeFournisseur).not.toBe(codeRetour);
    // First-wins: retyping re-hears « confirmé », the instant never moves.
    expect((await supplierTypes(logistics, INTAKE, { command_id: 'sv-3', orderId: O, code: codeRetour })).json).toEqual({ ok: true, verdict: 'confirme', orderIds: [O] });
    expect((await moiAssignment(logistics, code))!['retourConfirmeAt']).toBe(confirme!['retourConfirmeAt']);

    // ═══ THE HANDOVER on custody with the two keys LOGISTICS minted and
    // armed from its alarm. A refused attempt burns nothing, so each retry
    // is a fresh act until the arm has landed — exactly a rider re-tapping. ═══
    expect(await custodian(custody, O)).toBe(`courier:${RIDER}`);
    let home: { status: number; json: Json } = { status: 0, json: {} };
    for (let i = 0; i < 40; i += 1) {
      home = await riderCustody(custody, '/rider/return/handover', code, { orderId: O, command_id: `rv1-ho-${i}`, sellerKey: codeFournisseur, riderKey: codeRetour, at: T_PLUS_16 });
      if (home.status === 200) break;
      expect(home.json).toMatchObject({ ok: false, reason: 'return_two_key_refused' });
      await new Promise((r) => setTimeout(r, 250));
    }
    expect(home.status, JSON.stringify(home.json)).toBe(200);
    expect(home.json).toMatchObject({ ok: true, kind: 'returned_to_supplier' });
    // THE CUSTODY LEDGER'S WORD: the package is with its seller, by the id
    // logistics' readiness fact named.
    expect(await custodian(custody, O)).toBe(`seller:${SUPPLIER}`);

    // ═══ THE SIXTH WIRE: the LOGISTICS ledger closes the course and walks
    // the rider back to waiting. ═══
    await attendreMoi(logistics, code, (a) => a === null, 'the course-retournée wire never freed the rider');
    const board = (await ops(logistics, '/ops/board'))['board'] as { assignments: Json[] };
    expect(board.assignments.some((a) => a['assignmentId'] === assignmentId)).toBe(false);
    // Ask the door by name: its idempotent state answer reads `returned`, and
    // a redelivery moves nothing.
    const probe = await produceDoor(logistics, '/produce/course-retournee', LIVREE_KEY, { orderId: O, command_id: 'probe-rv1', at: T_PLUS_16 });
    expect(probe.status).toBe(200);
    expect(probe.json).toMatchObject({ ok: true, status: 'deja_retournee', assignment: { assignmentId, orderId: O, riderId: RIDER, status: 'returned' } });
    // His console lost the answer and retries after the close: the command
    // that confirmed is answered from the closed course's record, the same
    // word as before; the later retype confirmed nothing and hears no.
    expect((await supplierTypes(logistics, INTAKE, { command_id: 'sv-2', orderId: O, code: codeRetour.toLowerCase().replace('-', ' ') })).json).toEqual({ ok: true, verdict: 'confirme', orderIds: [O] });
    expect((await supplierTypes(logistics, INTAKE, { command_id: 'sv-3', orderId: O, code: codeRetour })).json).toEqual({ ok: true, verdict: 'non_confirme' });
    // …and a re-opened return for the same closed course settles by name too.
    const reouvert = await produceDoor(logistics, '/produce/retour-ouvert', LIVREE_KEY, { orderId: O, command_id: 'probe-rv1-o', at: T_PLUS_16 });
    expect(reouvert.json).toEqual({ ok: true, status: 'aucune_course' });

    // The buyer's code can no longer move the package anywhere.
    const rows = async () => JSON.stringify(await (await custody.dispatchFetch(`http://custody/ops/attestations?orderId=${O}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } })).json());
    const rowsAvant = await rows();
    const drop = await riderCustody(custody, '/rider/delivery/drop', code, { orderId: O, command_id: 'rv1-d-late', dropCode: 'DROP-rv1' });
    expect(drop.status).toBe(403);
    expect(await rows(), 'the refused act wrote nothing').toBe(rowsAvant);

    // ═══ THE RIDER IS FREE: the same rider takes a new course — if the
    // returned course's lease had not released, the authority would refuse
    // this acquire whatever the roster says. ═══
    const again = await courseConfiee(logistics, 'ord-retour-vivant-2', RIDER, 'rv2');
    expect(again.assignmentId).toBeTruthy();
    expect(await moiAssignment(logistics, again.code)).toMatchObject({ assignmentId: again.assignmentId, codeRetour: null });
  }, 120_000);

  it('the doors: the supplier’s verdict door is the intake key’s alone; the two produce doors are custody’s key’s alone and answer unknown orders by name — a return no course carries is kept for later; the rider road opens none of them', async () => {
    const hold: Hold = {};
    spawnLogistics(hold);
    spawnCustody(hold);
    const logistics = hold.logistics!;

    // Intake door: the ops key does not open it, nor does no key.
    expect((await supplierTypes(logistics, OPS, { command_id: 'x', orderId: 'o', code: 'AAA-AAA' })).status).toBe(401);
    expect((await supplierTypes(logistics, 'not-the-key', { command_id: 'x', orderId: 'o', code: 'AAA-AAA' })).status).toBe(401);
    // An order it never carried: a verdict, never a throw — and never « confirmé ».
    expect((await supplierTypes(logistics, INTAKE, { command_id: 'x', orderId: 'ord-jamais-vu', code: 'AAA-AAA' })).json).toEqual({ ok: true, verdict: 'non_confirme' });
    expect((await supplierTypes(logistics, INTAKE, { command_id: 'x', orderId: 'o' })).status).toBe(400);

    // Produce doors: custody's key, and only it.
    for (const path of ['/produce/retour-ouvert', '/produce/course-retournee']) {
      expect((await produceDoor(logistics, path, 'not-the-key', { orderId: 'o', command_id: 'c', at: T })).status).toBe(401);
      expect((await produceDoor(logistics, path, INTAKE, { orderId: 'o', command_id: 'c', at: T })).status).toBe(401);
      const unknown = await produceDoor(logistics, path, LIVREE_KEY, { orderId: 'ord-jamais-vu', command_id: 'c', at: T });
      // A return opened while no course carries the order is not settled: custody keeps its message and sends it again.
      expect(unknown).toEqual(path === '/produce/retour-ouvert'
        ? { status: 409, json: { ok: false, reason: 'aucune_course' } }
        : { status: 200, json: { ok: true, status: 'aucune_course' } });
      expect((await produceDoor(logistics, path, LIVREE_KEY, { orderId: 'o', command_id: 'c' })).status).toBe(400);
    }

    // A rider's personal code — a valid one — opens none of the three.
    await ops(logistics, '/ops/riders', { riderId: 'rider-doors-1', displayName: 'R', phoneAlias: 'a' });
    const code = (await ops(logistics, '/ops/rider-code/mint', { riderId: 'rider-doors-1' }))['code'] as string;
    for (const path of ['/rider/produce/retour-ouvert', '/rider/produce/course-retournee', '/rider/intake/retour/verify']) {
      const res = await logistics.dispatchFetch(`http://logistics${path}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${code}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId: 'o', command_id: 'c', at: T, code: 'AAA-AAA' }),
      });
      expect(res.status, path).toBe(404);
      await res.text();
    }
  }, 60_000);
});

/**
 * ═══ THE LOST UPDATE (seen ONCE under parallel load, closed) ═══
 *
 * The arm flush runs on the alarm and awaits custody twice; an outbound
 * fetch does not hold the object's input gate, so the supplier's
 * `/intake/retour/verify` can land BETWEEN those awaits. A flush that wrote
 * back the row it captured before its awaits erased his `confirmeAt` — the
 * cross-Worker seam read a null confirmation exactly once. This walk forces
 * that interleaving deterministically: a custody STAND-IN (this file's one
 * double, bounded to the produce door's two answers) types the supplier's
 * confirmation into the REAL logistics Worker while it is still answering
 * the rider-key arm, and the session must still carry the confirmation.
 */
describe('the arm flush cannot erase the supplier’s confirmation', () => {
  it('the supplier types the rider’s code while custody is still answering the arm → /rider/moi keeps retourConfirmeAt', async () => {
    const hold: Hold = {};
    const custodyStandIn = new Miniflare({
      modules: true,
      script: `export default { async fetch(request, env) {
        const path = new URL(request.url).pathname;
        if (path === '/produce/order/open') return Response.json({ ok: true, status: 'opened' });
        if (path === '/produce/secrets/arm') {
          const body = await request.json();
          if (body.kind === 'rider_return_confirmation') {
            // The supplier at his console, at exactly this instant.
            const res = await env.LOGISTICS.fetch(new Request('https://logistics/intake/retour/verify', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.INTAKE },
              body: JSON.stringify({ command_id: 'sv-race', orderId: body.orderId, code: body.secret }),
            }));
            const verdict = await res.json();
            return Response.json({ ok: true, armed: true, verdict: verdict.verdict });
          }
          return Response.json({ ok: true, armed: true });
        }
        return Response.json({ ok: false, reason: 'not_found' }, { status: 404 });
      } }`,
      serviceBindings: {
        LOGISTICS: (request: Request) => hold.logistics!.dispatchFetch(request.url, request as never) as never,
      },
      bindings: { INTAKE },
    });
    live.push(custodyStandIn);
    hold.custody = custodyStandIn;
    spawnLogistics(hold);
    const logistics = hold.logistics!;

    const O = 'ord-retour-race-1';
    const { code } = await courseConfiee(logistics, O, 'rider-retour-race', 'rr1');
    // custody says the return opened (the real wire's exact body).
    const ouvert = await produceDoor(logistics, '/produce/retour-ouvert', LIVREE_KEY, { orderId: O, command_id: `retour-ouvert-${O}`, at: T });
    expect(ouvert.json).toEqual({ ok: true, status: 'retour_ouvert' });
    // The alarm arms the rider's key; the stand-in confirms it mid-flight.
    const confirme = await attendreMoi(logistics, code, (a) => a !== null && typeof a['retourConfirmeAt'] === 'string' && typeof a['codeRetourFournisseur'] === 'string', 'the confirmation typed mid-arm was erased by the flush, or its seller key never showed');
    expect(confirme!['retourConfirmeAt']).toEqual(expect.any(String));
    expect(confirme!['codeRetourFournisseur']).toMatch(CODE_SHAPE);
    // …and it STAYS after the flush wrote its own state back: the arm is done
    // (custody answered both), and the confirmation is still there.
    await new Promise((r) => setTimeout(r, 1_500));
    const apres = await moiAssignment(logistics, code);
    expect(apres!['retourConfirmeAt']).toBe(confirme!['retourConfirmeAt']);
  }, 60_000);
});

/** A row of custody's object store, decoded — custody's own word on a message it owes logistics. */
function ligneCustody(dir: string, key: string): Json | undefined {
  const files: string[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.sqlite') && !p.includes('metadata')) files.push(p);
    }
  };
  walk(dir);
  for (const file of files) {
    // Custody's Worker keeps writing this file while the test polls it (its
    // retry alarm); without a busy wait a read that lands on a write throws
    // « database is locked » instead of seeing the row a moment later.
    const db = new DatabaseSync(file, { readOnly: true, timeout: 2_000 });
    try {
      const rows = db.prepare('select key, value from _cf_KV').all() as unknown as { key: Uint8Array; value: Uint8Array }[];
      for (const row of rows) {
        if (Buffer.from(row.key).toString('latin1') === key) return deserialize(Buffer.from(row.value)) as Json;
      }
    } finally {
      db.close();
    }
  }
  return undefined;
}
const RETOUR_OUVERT_ROW = 'custody:retour-ouvert-outbox:v1';

async function attendreLigne(hold: Hold, done: (row: Json | undefined) => boolean, why: string, ms: number): Promise<Json | undefined> {
  let row: Json | undefined;
  for (const fin = Date.now() + ms; Date.now() < fin; ) {
    row = ligneCustody(hold.custodyDir!, RETOUR_OUVERT_ROW);
    if (done(row)) return row;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${why} — last row: ${JSON.stringify(row)}`);
}

/**
 * ═══ « REPRENDRE » FOLLOWS CUSTODY'S PARCEL RECORD ═══
 *
 * Founder ruling (2026-12-01, « Séra refuses it »): « If Séra's parcel record
 * says the rider already has the parcel, « Reprendre » is refused whatever
 * you pressed, and the screen says what to do instead. » The take-back door
 * asks custody's own record (the produce door's custodian read) and refuses,
 * by name and naming the articles, when custody has begun on any of them —
 * so the course, the rider's session and the ledger stay as they were, and
 * the road home still runs on the two keys. And custody's « a return
 * opened » message is never answered as settled while no course carries the
 * order: custody keeps it and sends it again.
 */
describe('« Reprendre » follows custody\'s parcel record, and an opened return is never lost', () => {
  it('a sealed course: the take-back is refused by name whatever was pressed, the course, the rider\'s session and the ledger stay as they were; a valid rejection at the door then takes the parcel home on the two keys', async () => {
    const hold: Hold = {};
    spawnLogistics(hold);
    spawnCustody(hold);
    const logistics = hold.logistics!;
    const custody = hold.custody!;
    const O = 'ord-reprise-tenue-1';
    const RIDER = 'rider-reprise-tenue-1';
    const { code, assignmentId } = await courseConfiee(logistics, O, RIDER, 'rt1');
    await jusquaLaPorte(custody, logistics, O, code, 'rt1');
    expect(await custodian(custody, O)).toBe(`courier:${RIDER}`);
    const sessionAvant = await moiAssignment(logistics, code);
    const courseAvant = ((await ops(logistics, '/ops/board'))['board'] as { assignments: Json[] }).assignments.find((a) => a['assignmentId'] === assignmentId);
    expect(courseAvant).toMatchObject({ riderId: RIDER, status: 'acknowledged' });

    const res = await logistics.dispatchFetch('http://logistics/ops/assignment/take-back', {
      method: 'POST',
      headers: { Authorization: `Bearer ${OPS}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ command_id: 'rt1-tb', assignmentId, custodyNotBegun: true }),
    });
    expect({ status: res.status, json: await res.json() }).toEqual({ status: 409, json: { ok: false, reason: 'custody_begun', orderIds: [O] } });

    // Nothing moved: the course is still his, his session is as it was, the ledger still names him.
    const courseApres = ((await ops(logistics, '/ops/board'))['board'] as { assignments: Json[] }).assignments.find((a) => a['assignmentId'] === assignmentId);
    expect(courseApres).toEqual(courseAvant);
    expect(await moiAssignment(logistics, code)).toEqual(sessionAvant);
    expect(await custodian(custody, O)).toBe(`courier:${RIDER}`);

    // The road home still runs: a valid rejection at the door, the return opened, the two keys.
    const inspection = await riderCustody(custody, '/rider/door/inspection', code, {
      orderId: O, command_id: 'rt1-i', inspectionCategory: 'uncategorised_conservative', packageOpened: false, manufacturerSealOpened: false,
      custodySealIntact: true, buyerAccepts: false, refusalColumn: 'valid', startedAt: T, completedAt: T, evidenceBundleId: 'eb-rt1',
    });
    expect(inspection.json, JSON.stringify(inspection.json)).toMatchObject({ ok: true, kind: 'valid_rejection' });
    const scelleRetour = (await moiAssignment(logistics, code))!['codeScelleRetour'] as string;
    const opened = await riderCustody(custody, '/rider/return/open', code, { orderId: O, command_id: 'rt1-ret', returnSealId: scelleRetour });
    expect(opened.json, JSON.stringify(opened.json)).toMatchObject({ ok: true, kind: 'return_opened' });
    const ouvert = await attendreMoi(logistics, code, (a) => a !== null && typeof a['codeRetour'] === 'string', 'the return never reached logistics');
    const codeRetour = ouvert!['codeRetour'] as string;
    expect((await supplierTypes(logistics, INTAKE, { command_id: 'rt1-sv', orderId: O, code: codeRetour })).json).toEqual({ ok: true, verdict: 'confirme', orderIds: [O] });
    // The supplier's key is released only once both keys are armed on custody.
    const codeFournisseur = (await attendreMoi(logistics, code, (a) => typeof a?.['codeRetourFournisseur'] === 'string', 'the supplier key never reached the rider'))!['codeRetourFournisseur'] as string;
    let home: { status: number; json: Json } = { status: 0, json: {} };
    for (let i = 0; i < 40; i += 1) {
      home = await riderCustody(custody, '/rider/return/handover', code, { orderId: O, command_id: `rt1-ho-${i}`, sellerKey: codeFournisseur, riderKey: codeRetour });
      if (home.status === 200) break;
      expect(home.json).toMatchObject({ ok: false, reason: 'return_two_key_refused' });
      await new Promise((r) => setTimeout(r, 250));
    }
    expect(home.json, JSON.stringify(home.json)).toMatchObject({ ok: true, kind: 'returned_to_supplier' });
    expect(await custodian(custody, O)).toBe(`seller:${SUPPLIER}`);

    // Once the course has closed, a late « return opened » settles by name: its road has ended.
    await attendreMoi(logistics, code, (a) => a === null, 'the returned course never closed');
    expect(await produceDoor(logistics, '/produce/retour-ouvert', LIVREE_KEY, { orderId: O, command_id: 'rt1-ro-tard', at: T })).toEqual({
      status: 200, json: { ok: true, status: 'aucune_course' },
    });
  }, 120_000);

  it('custody says a return opened while no course carries the order: logistics does not answer it as settled, custody keeps the message, and once a course carries the order the next send opens the return', async () => {
    const hold: Hold = { armes: [] };
    spawnLogistics(hold);
    spawnCustody(hold);
    const logistics = hold.logistics!;
    const custody = hold.custody!;
    const O = 'ord-retour-sans-course-1';
    const RIDER = 'rider-retour-sans-course-1';

    // The order is paid, ready and composed — and no course carries it yet.
    await intake(logistics, '/intake/funding', { orderId: O, status: 'funded', paymentMode: DOOR, asOf: T });
    await intake(logistics, '/intake/readiness', { orderId: O, ready: true, asOf: T, supplierRef: SUPPLIER });
    const composed = await ops(logistics, '/ops/task', { command_id: 'rsc-t', orderId: O, location: LOC, window: WIN });
    expect(composed['ok'], JSON.stringify(composed)).toBe(true);

    // The rider who will hold the parcel had his own course on it, accepted
    // and taken back before custody's file goes further: a sealed parcel's
    // courier is given back only the codes of his own taken-back course.
    await ops(logistics, '/ops/riders', { riderId: RIDER, displayName: RIDER, phoneAlias: 'rsc' });
    await ops(logistics, '/ops/riders/certify', { riderId: RIDER, certified: true });
    const code = (await ops(logistics, '/ops/rider-code/mint', { riderId: RIDER }))['code'] as string;
    const { acts } = appPorts(logistics);
    await acts.ackPrivacy(code);
    expect((await acts.startShift(code)).ok).toBe(true);
    const sienne = await ops(logistics, '/ops/assign', { command_id: 'rsc-a0', taskId: composed['taskId'], riderId: RIDER });
    expect(sienne['ok'], JSON.stringify(sienne)).toBe(true);
    const sienneId = (sienne['assignment'] as Json)['assignmentId'] as string;
    expect((await acts.accepterCourse(code, sienneId)).ok).toBe(true);
    expect(await ops(logistics, '/ops/assignment/take-back', { command_id: 'rsc-tb', assignmentId: sienneId, custodyNotBegun: true })).toMatchObject({ ok: true });
    // The take-back arms a fresh pickup code on custody; the founder's arm
    // below must land after it, or it would be replaced.
    for (let i = 0; i < 80 && !hold.armes!.some((a) => a.commandId === `arm-pickup-fin-${sienneId}` && a.status === 200); i += 1) {
      await new Promise((r) => setTimeout(r, 250));
    }
    expect(hold.armes!.filter((a) => a.commandId === `arm-pickup-fin-${sienneId}`).map((a) => a.status)).toEqual([200]);
    const recomposed = await ops(logistics, '/ops/task', { command_id: 'rsc-t2', orderId: O, location: LOC, window: WIN });
    expect(recomposed['ok'], JSON.stringify(recomposed)).toBe(true);

    // Custody's file reaches an opened return founder-attested, on the test harness's road to the object —
    // the chain exactly as logistics will open it.
    const objet = async (path: string, body: Json): Promise<Json> => {
      const r = await objetCustody(custody, 'POST', path, body);
      expect(r.status, `${path} ${r.text}`).toBe(200);
      return r.json;
    };
    await objet('/order/open', { orderId: O, taskId: composed['taskId'], packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: SUPPLIER, paymentMode: DOOR });
    await objet('/secrets/arm', { orderId: O, command_id: 'rsc-arm-p', kind: 'pickup_verification_code', secret: 'PICKUP-RSC' });
    await objet('/verification', { orderId: O, command_id: 'rsc-v', riderId: RIDER, presentedPickupCode: 'PICKUP-RSC', checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: 'ev-rsc', at: T });
    await objet('/custody/begin', { orderId: O, command_id: 'rsc-b', riderId: RIDER, custodySealId: 'SEAL-RSC', sealPhotoRefs: [], at: T });
    await objet('/delivery/evidence', { orderId: O, command_id: 'rsc-e', at: T, bundle: { taskId: composed['taskId'], packageId: `pkg-${O}`, custodySealId: 'SEAL-RSC', artifacts: [], capturedAt: T } });
    expect((await objet('/door/inspection', {
      orderId: O, command_id: 'rsc-i', inspectionCategory: 'uncategorised_conservative', packageOpened: false, manufacturerSealOpened: false,
      custodySealIntact: true, buyerAccepts: false, refusalColumn: 'valid', startedAt: T, completedAt: T, evidenceBundleId: 'eb-rsc',
    }))['kind']).toBe('valid_rejection');
    expect((await objet('/return/open', { orderId: O, command_id: 'rsc-ret', returnSealId: 'RS-RSC', at: T }))['kind']).toBe('return_opened');

    // Custody's message has been sent once and answered: custody still owes it — the row is pending, not settled.
    const apresPremier = await attendreLigne(hold, (row) => row !== undefined && (row['attempts'] as number) >= 1, 'custody never sent the return', 20_000);
    expect(apresPremier).toMatchObject({ status: 'pending', attempts: 1 });
    expect(await custodian(custody, O)).toBe(`courier:${RIDER}`);

    // A course now carries the order: custody's next send opens the return on it.
    const granted = await ops(logistics, '/ops/assign', { command_id: 'rsc-a', taskId: recomposed['taskId'], riderId: RIDER });
    expect(granted['ok'], JSON.stringify(granted)).toBe(true);
    expect(await attendreLigne(hold, (row) => row?.['status'] === 'delivered', 'the next send never opened the return', 150_000)).toMatchObject({ status: 'delivered' });
    const ouvert = await attendreMoi(logistics, code, (a) => a !== null && typeof a['codeRetour'] === 'string', 'the return never reached the course');
    expect(ouvert).toMatchObject({ assignmentId: (granted['assignment'] as Json)['assignmentId'] });
  }, 240_000);

  it('an order the desk retired after custody opened its return: logistics settles the message by name and custody\'s row comes to rest; an order logistics never knew is still kept for later', async () => {
    const hold: Hold = {};
    spawnLogistics(hold);
    spawnCustody(hold);
    const logistics = hold.logistics!;
    const custody = hold.custody!;
    const O = 'ord-retour-retiree-1';
    const RIDER = 'rider-retour-retiree-1';

    await intake(logistics, '/intake/funding', { orderId: O, status: 'funded', paymentMode: DOOR, asOf: T });
    await intake(logistics, '/intake/readiness', { orderId: O, ready: true, asOf: T, supplierRef: SUPPLIER });
    const composed = await ops(logistics, '/ops/task', { command_id: 'rr-t', orderId: O, location: LOC, window: WIN });
    expect(composed['ok'], JSON.stringify(composed)).toBe(true);

    // Custody's file reaches an opened return on the test harness's road to the object, as in the walk above.
    const objet = async (path: string, body: Json): Promise<Json> => {
      const r = await objetCustody(custody, 'POST', path, body);
      expect(r.status, `${path} ${r.text}`).toBe(200);
      return r.json;
    };
    await objet('/order/open', { orderId: O, taskId: composed['taskId'], packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: SUPPLIER, paymentMode: DOOR });
    await objet('/secrets/arm', { orderId: O, command_id: 'rr-arm-p', kind: 'pickup_verification_code', secret: 'PICKUP-RR' });
    await objet('/verification', { orderId: O, command_id: 'rr-v', riderId: RIDER, presentedPickupCode: 'PICKUP-RR', checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: 'ev-rr', at: T });
    await objet('/custody/begin', { orderId: O, command_id: 'rr-b', riderId: RIDER, custodySealId: 'SEAL-RR', sealPhotoRefs: [], at: T });
    await objet('/delivery/evidence', { orderId: O, command_id: 'rr-e', at: T, bundle: { taskId: composed['taskId'], packageId: `pkg-${O}`, custodySealId: 'SEAL-RR', artifacts: [], capturedAt: T } });
    expect((await objet('/door/inspection', {
      orderId: O, command_id: 'rr-i', inspectionCategory: 'uncategorised_conservative', packageOpened: false, manufacturerSealOpened: false,
      custodySealIntact: true, buyerAccepts: false, refusalColumn: 'valid', startedAt: T, completedAt: T, evidenceBundleId: 'eb-rr',
    }))['kind']).toBe('valid_rejection');
    expect((await objet('/return/open', { orderId: O, command_id: 'rr-ret', returnSealId: 'RS-RR', at: T }))['kind']).toBe('return_opened');
    expect(await attendreLigne(hold, (row) => row !== undefined && (row['attempts'] as number) >= 1, 'custody never sent the return', 20_000)).toMatchObject({ status: 'pending', attempts: 1 });

    // Shop+ cancels and the desk retires the order whole: no course will carry it again.
    await intake(logistics, '/intake/funding', { orderId: O, status: 'cancelled', paymentMode: DOOR, asOf: T });
    const retire = await ops(logistics, '/ops/order/retirer', { command_id: 'rr-retire', orderId: O });
    expect(retire['status'], JSON.stringify(retire)).toBe('retire');

    // Its message now settles by name, and custody's row comes to rest on its next send.
    expect(await produceDoor(logistics, '/produce/retour-ouvert', LIVREE_KEY, { orderId: O, command_id: 'rr-direct', at: T })).toEqual({
      status: 200, json: { ok: true, status: 'aucune_course' },
    });
    expect(await attendreLigne(hold, (row) => row?.['status'] === 'delivered', 'custody\'s row never came to rest', 150_000)).toMatchObject({ status: 'delivered', attempts: 2 });
    // An order logistics never knew is still kept for later.
    expect(await produceDoor(logistics, '/produce/retour-ouvert', LIVREE_KEY, { orderId: 'ord-jamais-connue-rr', command_id: 'rr-inconnue', at: T })).toEqual({
      status: 409, json: { ok: false, reason: 'aucune_course' },
    });
  }, 240_000);
});
