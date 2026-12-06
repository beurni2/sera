import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ReturnCheckAnswerV1Schema } from '@platform/contracts';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { createManualConnectivity } from '../../../apps/rider-app/src/offline/connectivity';
import { httpShiftActs } from '../../../apps/rider-app/src/net/shift-acts';
import { httpRiderSession } from '../../../apps/rider-app/src/net/httpRiderSession';
import { httpCustodyActs } from '../../../apps/rider-app/src/net/custody-acts';
import type { CommandId } from '../../../apps/rider-app/src/offline/commandId';

/**
 * ═══ SAC-RETOUR-1 — THE RETURN BAG AND THE SUPPLIER'S WORD, BOTH REAL WORKERS ═══
 *
 * Sera-Build-Spec §6.5: « custody stays with courier/hub until a supplier
 * two-key return handoff + inspection ». SE3: a package's orders each keep
 * their own custody file. Canon 3.31.0 (message 10): the return check's
 * answer names « the order numbers of the bag this confirmation covers ».
 *
 * So the supplier's confirmation releases his key for the bag AS IT STANDS.
 * An article that joins the bag after he confirmed waits for his next
 * confirmation: the bag gets a fresh seller key nobody holds, armed on every
 * article's own file, and the rider's session shows no seller key until the
 * supplier confirms again. And each « confirmé » names the bag.
 *
 * Both Workers run their shipped bundles behind each other's bindings; the
 * rider acts through the app's OWN ports; the outcome is read from custody's
 * ledger for each article. The logistics → custody binding is TAPPED, never
 * altered: it records what custody answered each arm, so the test knows an
 * arm has landed before it presents a key.
 *
 * Beside the two runs that prove it: the controls (two articles refused
 * before any confirmation share one; an article already home never gets a
 * key that opens anything; custody repeating « return opened » starts
 * nothing; an article confirmed but not yet handed over when the next one
 * joins), and the flush that waits while the bag grows, on a custody
 * stand-in certified against what the real custody answered here.
 */

const OPS = 'test-ops-sac';
const INTAKE = 'test-intake-sac';
const VERIFY = 'test-verify-sac';
const CUSTODY_OPS = 'test-custody-ops-sac';
const PRODUCE_KEY = 'test-produce-key-sac';
const LIVREE_KEY = 'test-course-livree-key-sac';
const SUPPLIER = 'supplier-sac-1';
const CUSTODY_SCRIPT = join(import.meta.dirname, '..', '..', 'custody-service', 'dist-worker', 'worker.mjs');

type Json = Record<string, unknown>;

/** One arm logistics sent to custody, and custody's answer to it. */
interface Arme {
  orderId: string;
  kind: string;
  commandId: string;
  status?: number;
  reponse?: Json;
}

interface Hold {
  custody?: Miniflare;
  logistics?: Miniflare;
  armes: Arme[];
}

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose().catch(() => undefined)));
  live = [];
});

function both(): Hold {
  const hold: Hold = { armes: [] };
  const custody = new Miniflare({
    modules: [{ type: 'ESModule', path: 'custody-worker.mjs', contents: readFileSync(CUSTODY_SCRIPT, 'utf8') }],
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'sac-custody-')),
    serviceBindings: {
      LOGISTICS: (request: Request) => hold.logistics!.dispatchFetch(request.url, request as never) as never,
    },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: CUSTODY_OPS,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
    },
  });
  live.push(custody);
  hold.custody = custody;
  logistique(hold);
  return hold;
}

/**
 * The real logistics Worker behind `hold.custody`. The tap: what was asked
 * and what custody said, nothing changed on the wire.
 */
function logistique(hold: Hold): void {
  const versCustody = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    let arme: Arme | undefined;
    if (url.pathname === '/produce/secrets/arm') {
      const corps = (await request.clone().json()) as Json;
      arme = { orderId: String(corps['orderId']), kind: String(corps['kind']), commandId: String(corps['command_id']) };
      hold.armes.push(arme);
    }
    const res = (await hold.custody!.dispatchFetch(request.url, request as never)) as unknown as Response;
    if (arme !== undefined) {
      arme.reponse = (await res.clone().json()) as Json;
      arme.status = res.status;
    }
    return res;
  };
  const logistics = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'sac-logistics-')),
    serviceBindings: { CUSTODY: versCustody as never },
    bindings: {
      SERA_OPS_SECRET: OPS,
      SERA_INTAKE_SECRET: INTAKE,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
    },
  });
  live.push(logistics);
  hold.logistics = logistics;
}

async function ops(hold: Hold, path: string, body?: unknown): Promise<{ status: number; json: Json }> {
  const res = await hold.logistics!.dispatchFetch(`http://logistics${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${OPS}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

/** Boutik+'s side of the counter: the intake key, the order, the code he was told. */
async function intake(hold: Hold, path: string, body: unknown): Promise<{ status: number; json: Json }> {
  const res = await hold.logistics!.dispatchFetch(`http://logistics${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${INTAKE}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

/** Custody's produce wire into logistics (the real wire's key and body). */
async function produit(hold: Hold, path: string, body: unknown): Promise<{ status: number; json: Json }> {
  const res = await hold.logistics!.dispatchFetch(`http://logistics${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${LIVREE_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

async function ledger(hold: Hold, orderId: string): Promise<{ status: number; json: Json }> {
  const res = await hold.custody!.dispatchFetch(`http://custody/ops/ledger?orderId=${orderId}`, {
    headers: { Authorization: `Bearer ${CUSTODY_OPS}` },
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

const id = (s: string) => s as CommandId;
const T = '2026-11-30T09:00:00.000Z';
const LOC = { zone: 'Gounghin, Ouagadougou', landmark: 'La pharmacie du marché', directions: '', maskedRelay: '' };
const WIN = { start: T, end: '2099-01-01T00:00:00.000Z' };
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };

async function attendre<V>(lire: () => Promise<V> | V, fini: (v: V) => boolean, pourquoi: string): Promise<V> {
  let v = await lire();
  for (let i = 0; i < 80 && !fini(v); i += 1) {
    await new Promise((r) => setTimeout(r, 250));
    v = await lire();
  }
  if (!fini(v)) throw new Error(`${pourquoi} — last: ${JSON.stringify(v)}`);
  return v;
}

/** The rider's session, through the app's own parser. */
async function vue(hold: Hold, code: string): Promise<Json | null> {
  const signed = await appPorts(hold).session.signIn(code);
  if (!signed.ok) throw new Error(`sign-in refused: ${JSON.stringify(signed)}`);
  return (signed.session.assignment as unknown as Json | null) ?? null;
}

const etat = (a: Json | null, orderId: string): unknown =>
  ((a?.['colis'] as { articles: Json[] } | null | undefined)?.articles ?? []).find((x) => x['orderId'] === orderId)?.['etat'];

/** Custody said yes to this article's seller key at least once. */
const vendeurArme = (hold: Hold, orderId: string): boolean =>
  hold.armes.some((a) => a.orderId === orderId && a.kind === 'seller_return_acceptance' && a.status === 200);

/** What custody answered one arm: its status and its body, word for word. */
interface Reponse {
  status: number | undefined;
  reponse: Json | undefined;
}
const reponseDe = (a: Arme | undefined): Reponse | undefined => (a === undefined ? undefined : { status: a.status, reponse: a.reponse });

/**
 * What the REAL custody Worker answered, recorded by R1 and C4 below and read
 * by the stand-in's certification at the end of this file, so the stand-in is
 * never kinder than custody. The tests of one file run in order; the stand-in
 * walk run alone fails by name instead of certifying against nothing.
 */
const reelles: {
  neufCoursier?: Reponse;
  neufVendeur?: Reponse;
  rejeu?: Reponse;
  dejaUtilisee?: Reponse;
  remplace?: Reponse;
  autreContenu?: Reponse;
} = {};

interface Course {
  hold: Hold;
  code: string;
  riderId: string;
  assignmentId: string;
  A: string;
  B: string;
  scelleRetour: string;
  ports: ReturnType<typeof appPorts>;
}

/** A two-article package, picked up, sealed, at the buyer's door with its evidence. */
async function colisALaPorte(tag: string): Promise<Course> {
  const hold = both();
  const A = `ord-sac-${tag}-a`;
  const B = `ord-sac-${tag}-b`;
  const colis = { packageId: `col-sac-${tag}`, orderIds: [A, B] };
  for (const o of [A, B]) {
    expect((await intake(hold, '/intake/funding', { orderId: o, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T, package: colis })).status).toBe(200);
    expect((await intake(hold, '/intake/readiness', { orderId: o, ready: true, asOf: T, supplierRef: SUPPLIER })).status).toBe(200);
  }
  const composed = await ops(hold, '/ops/task', {
    command_id: `t-${tag}`, orderId: A, location: LOC, window: WIN,
    articles: [{ orderId: A, libelle: 'Le pagne wax' }, { orderId: B, libelle: 'Les sandales' }],
  });
  expect(composed.json['ok'], JSON.stringify(composed.json)).toBe(true);
  const riderId = `rider-sac-${tag}`;
  await ops(hold, '/ops/riders', { riderId, displayName: riderId, phoneAlias: riderId });
  await ops(hold, '/ops/riders/certify', { riderId, certified: true });
  const code = (await ops(hold, '/ops/rider-code/mint', { riderId })).json['code'] as string;
  const ports = appPorts(hold);
  await ports.acts.ackPrivacy(code);
  expect((await ports.acts.startShift(code)).ok).toBe(true);
  const granted = await ops(hold, '/ops/assign', { command_id: `a-${tag}`, taskId: composed.json['taskId'], riderId });
  expect(granted.json['ok'], JSON.stringify(granted.json)).toBe(true);
  const assignmentId = (granted.json['assignment'] as Json)['assignmentId'] as string;
  expect((await ports.acts.accepterCourse(code, assignmentId)).ok).toBe(true);
  for (const o of [A, B]) await attendre(() => ledger(hold, o), (r) => r.status === 200, `chain ${o} never opened`);

  const avant = await vue(hold, code);
  expect((await intake(hold, '/intake/ramassage/verify', { command_id: `ram-${tag}`, orderId: A, code: avant?.['codeRamassage'] })).json).toEqual({ ok: true, verdict: 'confirme' });
  const a = await attendre(() => vue(hold, code), (x) => typeof x?.['codeVerification'] === 'string', 'the custody codes never reached the rider');
  const pickup = a!['codeVerification'] as string;
  const scelle = a!['codeScelle'] as string;
  for (const o of [A, B]) {
    const v = await ports.custody.verifyPickup({ commandId: id(`v-${o}`), orderId: o, presentedPickupCode: pickup, evidenceBundleId: `ev-${o}`, dwellSec: 150, checkResults: ALL_PASS }, code);
    expect(v, `verification ${o}`).toMatchObject({ kind: 'recorded', body: { kind: 'accepted' } });
    const b = await ports.custody.beginCustody({ commandId: id(`b-${o}`), orderId: o, custodySealId: scelle, sealPhotoRefs: [] }, code);
    expect(b, `seal ${o}`).toMatchObject({ kind: 'recorded', body: { status: 'custody_with_courier' } });
    const chain = (b as { body: Json }).body['chain'] as Json;
    // On the road, then at her door: every door act comes after the arrival.
    expect((await ports.custody.depart(code, o, id(`depart-${o}`))).kind).toBe('recorded');
    expect((await ports.custody.arrive(code, o, id(`arrive-${o}`))).kind).toBe('recorded');
    const e = await ports.custody.submitDeliveryEvidence({
      commandId: id(`e-${o}`), orderId: o, custodySealId: scelle,
      taskId: chain['task_id'] as string, packageId: chain['package_id'] as string, artifacts: [], capturedAt: T,
    }, code);
    expect(e, `evidence ${o}`).toMatchObject({ kind: 'recorded', body: { status: 'evidence_recorded' } });
  }
  for (const o of [A, B]) expect((await ledger(hold, o)).json['currentCustodian'], o).toBe(`courier:${riderId}`);
  return { hold, code, riderId, assignmentId, A, B, scelleRetour: a!['codeScelleRetour'] as string, ports };
}

/** She refuses this article at her door (valid column), and the rider re-seals it for home. */
async function refuseEtRentre(c: Course, orderId: string): Promise<void> {
  const refus = await c.ports.custody.recordDoorInspection({
    commandId: id(`i-${orderId}`), orderId, inspectionCategory: 'uncategorised_conservative', packageOpened: false,
    manufacturerSealOpened: false, custodySealIntact: true, buyerAccepts: false, refusalColumn: 'valid',
    startedAt: T, completedAt: T, evidenceBundleId: `sans-photo-porte-${orderId}`,
  }, c.code);
  expect(refus, `refusal ${orderId}`).toMatchObject({ kind: 'recorded', body: { kind: 'valid_rejection' } });
  const ouvert = await c.ports.custody.openReturn({ commandId: id(`r-${orderId}`), orderId, returnSealId: c.scelleRetour }, c.code);
  expect(ouvert, `return ${orderId}`).toMatchObject({ kind: 'recorded', body: { kind: 'return_opened' } });
}

/**
 * The road up to the late article: A refused and re-sealed, the supplier
 * confirms the bag once, A handed over on the two keys; then B refused and
 * re-sealed by the rider's own acts, and logistics has heard B's return.
 */
async function jusquAuRetourDeB(tag: string) {
  const c = await colisALaPorte(tag);
  await refuseEtRentre(c, c.A);
  const ouvert = await attendre(() => vue(c.hold, c.code), (x) => typeof x?.['codeRetour'] === 'string', 'the return never reached logistics');
  const cleCoursier = ouvert!['codeRetour'] as string;
  const premiere = await intake(c.hold, '/intake/retour/verify', { command_id: `sv1-${tag}`, orderId: c.A, code: cleCoursier });
  expect(premiere.status).toBe(200);
  expect(premiere.json).toMatchObject({ ok: true, verdict: 'confirme' });
  const confirme = await attendre(() => vue(c.hold, c.code), (x) => typeof x?.['codeRetourFournisseur'] === 'string', 'the seller key was never released');
  const cleVendeur1 = confirme!['codeRetourFournisseur'] as string;
  await attendre(() => vendeurArme(c.hold, c.A), (v) => v, 'A was never armed');
  const rendA = await c.ports.custody.completeReturn({ commandId: id(`h-a-${tag}`), orderId: c.A, sellerKey: cleVendeur1, riderKey: cleCoursier }, c.code);
  expect(rendA).toMatchObject({ kind: 'recorded', body: { kind: 'returned_to_supplier' } });
  await attendre(() => vue(c.hold, c.code), (x) => etat(x, c.A) === 'retournee', 'A’s handover never reached the package');
  expect((await ledger(c.hold, c.A)).json['currentCustodian']).toBe(`seller:${SUPPLIER}`);

  await refuseEtRentre(c, c.B);
  await attendre(() => vue(c.hold, c.code), (x) => etat(x, c.B) === 'en_retour', 'B’s return never reached logistics');
  return { c, cleCoursier, cleVendeur1, premiere: premiere.json };
}

describe('SAC-RETOUR-1 — an article joining a confirmed return bag waits for the supplier’s next confirmation', () => {
  it('A handed over on the first confirmation; B joins later: the seller key the rider already held never opens B, his session shows no seller key, and after the supplier confirms again B crosses on the new key and the course closes', async () => {
    const { c, cleCoursier, cleVendeur1 } = await jusquAuRetourDeB('r1');
    const { hold, code, A, B, riderId, assignmentId } = c;

    // B's own file holds the seller key logistics armed for it.
    await attendre(() => vendeurArme(hold, B), (v) => v, 'B was never armed');
    // What the real custody answered on A's file, kept for the stand-in's certification.
    const surA = (kind: string, commandId: string) => hold.armes.filter((a) => a.orderId === A && a.kind === kind && a.commandId === commandId);
    reelles.neufCoursier = reponseDe(surA('rider_return_confirmation', `arm-retour-rider-${assignmentId}`)[0]);
    reelles.neufVendeur = reponseDe(surA('seller_return_acceptance', `arm-retour-seller-${assignmentId}`)[0]);
    reelles.rejeu = reponseDe(surA('rider_return_confirmation', `arm-retour-rider-${assignmentId}`)[1]);
    reelles.dejaUtilisee = reponseDe(surA('seller_return_acceptance', `arm-retour-seller-1-${assignmentId}`)[0]);
    const avecAncienne = await c.ports.custody.completeReturn({ commandId: id('h-b-ancienne'), orderId: B, sellerKey: cleVendeur1, riderKey: cleCoursier }, code);
    // The answer and B's own ledger, read together.
    expect(
      { reponse: avecAncienne, gardien: (await ledger(hold, B)).json['currentCustodian'] },
      'the key released before B joined does not open B, and B stays with the rider',
    ).toEqual({ reponse: { kind: 'refused', reason: 'return_two_key_refused' }, gardien: `courier:${riderId}` });

    // The rider's session waits for the supplier: no seller key, no confirmation; his own key unchanged.
    const attente = await vue(hold, code);
    expect(attente).toMatchObject({ codeRetour: cleCoursier, retourConfirmeAt: null, codeRetourFournisseur: null });

    // The supplier confirms again, at his own console.
    const seconde = await intake(hold, '/intake/retour/verify', { command_id: 'sv2-r1', orderId: B, code: cleCoursier });
    expect(seconde.json).toMatchObject({ ok: true, verdict: 'confirme' });
    const reconfirme = await attendre(() => vue(hold, code), (x) => typeof x?.['codeRetourFournisseur'] === 'string', 'the new seller key was never released');
    const cleVendeur2 = reconfirme!['codeRetourFournisseur'] as string;
    expect(cleVendeur2, 'a fresh seller key').not.toBe(cleVendeur1);
    expect(typeof reconfirme!['retourConfirmeAt']).toBe('string');

    const rendB = await c.ports.custody.completeReturn({ commandId: id('h-b-nouvelle'), orderId: B, sellerKey: cleVendeur2, riderKey: cleCoursier }, code);
    expect(rendB).toMatchObject({ kind: 'recorded', body: { kind: 'returned_to_supplier' } });
    expect((await ledger(hold, B)).json['currentCustodian']).toBe(`seller:${SUPPLIER}`);
    expect((await ledger(hold, A)).json['currentCustodian']).toBe(`seller:${SUPPLIER}`);
    await attendre(() => vue(hold, code), (x) => x === null, 'the package course never closed');
  }, 60_000);

  it('each « confirmé » names the whole bag at that moment, articles already handed over included, and parses as the canon ReturnCheckAnswerV1; « non confirmé » names nothing', async () => {
    const { c, cleCoursier, premiere } = await jusquAuRetourDeB('r2');
    const { hold, A, B } = c;

    expect(premiere, 'the first confirmation: the bag held A').toEqual({ ok: true, verdict: 'confirme', orderIds: [A] });
    expect(ReturnCheckAnswerV1Schema.parse(premiere)).toEqual(premiere);

    const faux = await intake(hold, '/intake/retour/verify', { command_id: 'sv-faux-r2', orderId: B, code: 'ZZZ-ZZZ' });
    expect(faux).toEqual({ status: 200, json: { ok: true, verdict: 'non_confirme' } });
    expect(ReturnCheckAnswerV1Schema.parse(faux.json)).toEqual(faux.json);

    const seconde = await intake(hold, '/intake/retour/verify', { command_id: 'sv2-r2', orderId: B, code: cleCoursier });
    expect(seconde.status).toBe(200);
    expect(seconde.json, 'asked on B, the answer names the bag: A (already home) and B').toEqual({ ok: true, verdict: 'confirme', orderIds: [A, B] });
    expect(ReturnCheckAnswerV1Schema.parse(seconde.json)).toEqual(seconde.json);
    // He types it again: the same word, the same bag.
    const encore = await intake(hold, '/intake/retour/verify', { command_id: 'sv3-r2', orderId: A, code: cleCoursier });
    expect(encore.json).toEqual({ ok: true, verdict: 'confirme', orderIds: [A, B] });
  }, 60_000);
  it('two articles refused at the same door before any confirmation share one confirmation: one « confirmé » names both, one seller key under the bag’s first arm, and both cross on it', async () => {
    const c = await colisALaPorte('c1');
    const { hold, code, A, B, assignmentId } = c;
    await refuseEtRentre(c, A);
    await refuseEtRentre(c, B);
    const ouvert = await attendre(() => vue(hold, code), (x) => etat(x, B) === 'en_retour' && typeof x?.['codeRetour'] === 'string', 'the bag never held both');
    await attendre(() => vendeurArme(hold, A) && vendeurArme(hold, B), (v) => v, 'the bag was never armed');
    expect(ouvert).toMatchObject({ retourConfirmeAt: null, codeRetourFournisseur: null });
    const cleCoursier = ouvert!['codeRetour'] as string;

    const confirme = await intake(hold, '/intake/retour/verify', { command_id: 'sv-c1', orderId: A, code: cleCoursier });
    expect(confirme.json).toEqual({ ok: true, verdict: 'confirme', orderIds: [A, B] });
    const vu = await attendre(() => vue(hold, code), (x) => typeof x?.['codeRetourFournisseur'] === 'string', 'the seller key was never released');
    const cleVendeur = vu!['codeRetourFournisseur'] as string;
    expect(
      [...new Set(hold.armes.filter((a) => a.kind === 'seller_return_acceptance').map((a) => a.commandId))],
      'no second round: every seller arm is the bag’s first',
    ).toEqual([`arm-retour-seller-${assignmentId}`]);

    for (const o of [A, B]) {
      const rendu = await c.ports.custody.completeReturn({ commandId: id(`h-${o}`), orderId: o, sellerKey: cleVendeur, riderKey: cleCoursier }, code);
      expect(rendu, o).toMatchObject({ kind: 'recorded', body: { kind: 'returned_to_supplier' } });
      expect((await ledger(hold, o)).json['currentCustodian'], o).toBe(`seller:${SUPPLIER}`);
    }
    await attendre(() => vue(hold, code), (x) => x === null, 'the package course never closed');
  }, 60_000);

  it('an article already handed over is never given a key that opens anything: custody refuses the new round’s seller key on its file as spent, the flush counts that as settled, and the article stays with its supplier', async () => {
    const { c, cleCoursier } = await jusquAuRetourDeB('c2');
    const { hold, code, A, B, assignmentId } = c;
    await attendre(() => vendeurArme(hold, B), (v) => v, 'B was never armed');

    // Every seller key logistics asked custody to put on A's file, and custody's own answer.
    expect(
      hold.armes.filter((a) => a.orderId === A && a.kind === 'seller_return_acceptance').map((a) => ({ commandId: a.commandId, ...reponseDe(a) })),
      'on A’s file the new round’s key was refused as spent: nothing new was put there',
    ).toEqual([
      { commandId: `arm-retour-seller-${assignmentId}`, status: 200, reponse: { ok: true, status: 'armed', kind: 'seller_return_acceptance' } },
      { commandId: `arm-retour-seller-1-${assignmentId}`, status: 409, reponse: { ok: false, reason: 'secret_already_used' } },
    ]);

    // The supplier confirms again; B crosses on the new key (the flush went past A), A stays home.
    expect((await intake(hold, '/intake/retour/verify', { command_id: 'sv2-c2', orderId: B, code: cleCoursier })).json).toEqual({ ok: true, verdict: 'confirme', orderIds: [A, B] });
    const reconfirme = await attendre(() => vue(hold, code), (x) => typeof x?.['codeRetourFournisseur'] === 'string', 'the new seller key was never released');
    const cleVendeur2 = reconfirme!['codeRetourFournisseur'] as string;
    const surA = await c.ports.custody.completeReturn({ commandId: id('h-a-encore-c2'), orderId: A, sellerKey: cleVendeur2, riderKey: cleCoursier }, code);
    expect({ reponse: surA, gardien: (await ledger(hold, A)).json['currentCustodian'] }).toEqual({
      reponse: { kind: 'refused', reason: 'return_not_open' },
      gardien: `seller:${SUPPLIER}`,
    });
    const rendB = await c.ports.custody.completeReturn({ commandId: id('h-b-c2'), orderId: B, sellerKey: cleVendeur2, riderKey: cleCoursier }, code);
    expect(rendB).toMatchObject({ kind: 'recorded', body: { kind: 'returned_to_supplier' } });
    await attendre(() => vue(hold, code), (x) => x === null, 'the package course never closed');
  }, 60_000);

  it('custody saying again that a return opened, for an article already in the bag, answers « déjà ouvert » and starts nothing: the same two keys, the same confirmation, no new arm', async () => {
    const { c, cleCoursier } = await jusquAuRetourDeB('c3');
    const { hold, code, A, B } = c;
    await attendre(() => vendeurArme(hold, B), (v) => v, 'B was never armed');
    expect((await intake(hold, '/intake/retour/verify', { command_id: 'sv2-c3', orderId: B, code: cleCoursier })).json).toEqual({ ok: true, verdict: 'confirme', orderIds: [A, B] });
    const avant = await attendre(() => vue(hold, code), (x) => typeof x?.['codeRetourFournisseur'] === 'string', 'the new seller key was never released');
    const armesAvant = hold.armes.length;
    const cles = (x: Json | null) => ({ codeRetour: x?.['codeRetour'], retourConfirmeAt: x?.['retourConfirmeAt'], codeRetourFournisseur: x?.['codeRetourFournisseur'] });

    // B joined after a confirmation, A before: custody's redelivery for either changes nothing.
    for (const o of [B, A]) {
      expect(await produit(hold, '/produce/retour-ouvert', { command_id: `retour-ouvert-encore-${o}`, orderId: o, at: T }), o).toEqual({
        status: 200,
        json: { ok: true, status: 'deja_ouvert' },
      });
    }
    // Long enough for an alarm the repeat might have started to have run.
    await new Promise((r) => setTimeout(r, 1_500));
    expect(cles(await vue(hold, code))).toEqual(cles(avant));
    expect(hold.armes.length, 'no new arm').toBe(armesAvant);

    const rendB = await c.ports.custody.completeReturn({ commandId: id('h-b-c3'), orderId: B, sellerKey: avant!['codeRetourFournisseur'] as string, riderKey: cleCoursier }, code);
    expect(rendB, 'the key the supplier’s confirmation released still opens B').toMatchObject({ kind: 'recorded', body: { kind: 'returned_to_supplier' } });
    await attendre(() => vue(hold, code), (x) => x === null, 'the package course never closed');
  }, 60_000);

  it('A confirmed but not yet handed over when B joins: the key the rider held no longer opens A either; after the supplier confirms again both cross on the new key', async () => {
    const c = await colisALaPorte('c4');
    const { hold, code, A, B, riderId, assignmentId } = c;
    await refuseEtRentre(c, A);
    const ouvert = await attendre(() => vue(hold, code), (x) => typeof x?.['codeRetour'] === 'string', 'the return never reached logistics');
    const cleCoursier = ouvert!['codeRetour'] as string;
    expect((await intake(hold, '/intake/retour/verify', { command_id: 'sv1-c4', orderId: A, code: cleCoursier })).json).toEqual({ ok: true, verdict: 'confirme', orderIds: [A] });
    const confirme = await attendre(() => vue(hold, code), (x) => typeof x?.['codeRetourFournisseur'] === 'string', 'the seller key was never released');
    const cleVendeur1 = confirme!['codeRetourFournisseur'] as string;
    await attendre(() => vendeurArme(hold, A), (v) => v, 'A was never armed');

    await refuseEtRentre(c, B);
    await attendre(() => vendeurArme(hold, B), (v) => v, 'B was never armed');
    expect(await vue(hold, code)).toMatchObject({ codeRetour: cleCoursier, retourConfirmeAt: null, codeRetourFournisseur: null });
    const avecAncienne = await c.ports.custody.completeReturn({ commandId: id('h-a-ancienne-c4'), orderId: A, sellerKey: cleVendeur1, riderKey: cleCoursier }, code);
    expect(
      { reponse: avecAncienne, gardien: (await ledger(hold, A)).json['currentCustodian'] },
      'the key released before B joined no longer opens A, and A stays with the rider',
    ).toEqual({ reponse: { kind: 'refused', reason: 'return_two_key_refused' }, gardien: `courier:${riderId}` });
    // The new round's key replaced A's unused one: custody's own answer, kept for the stand-in.
    reelles.remplace = reponseDe(hold.armes.find((a) => a.orderId === A && a.commandId === `arm-retour-seller-1-${assignmentId}`));
    expect(reelles.remplace).toEqual({ status: 200, reponse: { ok: true, status: 'armed', kind: 'seller_return_acceptance' } });

    expect((await intake(hold, '/intake/retour/verify', { command_id: 'sv2-c4', orderId: A, code: cleCoursier })).json).toEqual({ ok: true, verdict: 'confirme', orderIds: [A, B] });
    const reconfirme = await attendre(() => vue(hold, code), (x) => typeof x?.['codeRetourFournisseur'] === 'string', 'the new seller key was never released');
    const cleVendeur2 = reconfirme!['codeRetourFournisseur'] as string;
    expect(cleVendeur2).not.toBe(cleVendeur1);

    // Why each round arms under its own id: custody refuses the first round's id carrying the new key.
    const res = await hold.custody!.dispatchFetch('http://custody/produce/secrets/arm', {
      method: 'POST',
      headers: { Authorization: `Bearer ${PRODUCE_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId: A, command_id: `arm-retour-seller-${assignmentId}`, kind: 'seller_return_acceptance', secret: cleVendeur2 }),
    });
    reelles.autreContenu = { status: res.status, reponse: (await res.json()) as Json };
    expect(reelles.autreContenu).toEqual({ status: 409, reponse: { ok: false, reason: 'command_id_reused_with_other_content' } });

    for (const o of [A, B]) {
      const rendu = await c.ports.custody.completeReturn({ commandId: id(`h-${o}-c4`), orderId: o, sellerKey: cleVendeur2, riderKey: cleCoursier }, code);
      expect(rendu, o).toMatchObject({ kind: 'recorded', body: { kind: 'returned_to_supplier' } });
      expect((await ledger(hold, o)).json['currentCustodian'], o).toBe(`seller:${SUPPLIER}`);
    }
    await attendre(() => vue(hold, code), (x) => x === null, 'the package course never closed');
  }, 60_000);
});

/**
 * ═══ THE FLUSH THAT WAITS WHILE THE BAG GROWS — ON A CERTIFIED CUSTODY STAND-IN ═══
 *
 * The arm flush awaits custody, and an outbound fetch does not hold the
 * object's input gate: the supplier's confirmation AND the next article's
 * « return opened » can both land while it waits. Whatever that flush arms
 * after them carries the seller key the new round replaced. This walk forces
 * that interleaving: a custody STAND-IN (this file's one double) types the
 * supplier's confirmation, then sends custody's « return opened » for B, into
 * the REAL logistics Worker while it is still answering A's rider-key arm.
 * Every article must end up holding the new round's seller key.
 *
 * THE STAND-IN'S BOUNDS — one key per kind per order file: a key not yet used
 * is replaced, a spent one refused `secret_already_used`; a command id is
 * remembered per file: the same content replays its first answer with
 * `duplicate: true` (and `superseded` as custody-do adds it), other content is
 * refused `command_id_reused_with_other_content`; `/rider/return/handover`
 * spends both keys or neither. It models nothing else: no auth, no ledger, no
 * pickup-code spent flag. Its arm answers are CERTIFIED first, word for word,
 * against what the real custody Worker answered in R1 and C4 above.
 */
const DOUBLURE = `
const fichiers = new Map();
const journal = [];
let course = null;
const fichier = (o) => {
  if (!fichiers.has(o)) fichiers.set(o, { log: [], cles: {} });
  return fichiers.get(o);
};
export default { async fetch(request, env) {
  const path = new URL(request.url).pathname;
  if (path === '/produce/order/open') return Response.json({ ok: true, status: 'opened' });
  if (path === '/produce/secrets/arm') {
    const b = await request.json();
    if (course === null && b.orderId === env.PREMIER && b.kind === 'rider_return_confirmation') {
      course = {};
      // The supplier at his console, then custody's word that B came home, while this arm is in flight.
      const verdict = await env.LOGISTICS.fetch(new Request('https://logistics/intake/retour/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.INTAKE },
        body: JSON.stringify({ command_id: 'sv-pendant-le-flush', orderId: b.orderId, code: b.secret }),
      }));
      course.verdict = await verdict.json();
      const jointe = await env.LOGISTICS.fetch(new Request('https://logistics/produce/retour-ouvert', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.LIVREE },
        body: JSON.stringify({ command_id: 'retour-ouvert-' + env.JOINT, orderId: env.JOINT, at: env.AT }),
      }));
      course.jointe = await jointe.json();
    }
    const f = fichier(b.orderId);
    const repondre = (status, reponse) => {
      journal.push({ orderId: b.orderId, kind: b.kind, commandId: b.command_id, secret: b.secret, status, reponse });
      return Response.json(reponse, { status });
    };
    const prior = f.log.find((l) => l.commandId === b.command_id);
    if (prior !== undefined) {
      if (prior.kind !== b.kind || prior.secret !== b.secret) return repondre(409, { ok: false, reason: 'command_id_reused_with_other_content' });
      const reponse = { ...prior.reponse, duplicate: true };
      if (prior.status === 200) {
        const armes = f.log.filter((l) => l.kind === b.kind && l.status === 200);
        const dernier = armes[armes.length - 1];
        if (dernier.commandId !== b.command_id && dernier.secret !== b.secret) reponse.superseded = true;
      }
      return repondre(prior.status, reponse);
    }
    const cle = f.cles[b.kind];
    const [status, reponse] = cle !== undefined && cle.used
      ? [409, { ok: false, reason: 'secret_already_used' }]
      : [200, { ok: true, status: 'armed', kind: b.kind }];
    if (status === 200) f.cles[b.kind] = { secret: b.secret, used: false };
    f.log.push({ commandId: b.command_id, kind: b.kind, secret: b.secret, status, reponse });
    return repondre(status, reponse);
  }
  if (path === '/rider/return/handover') {
    const b = await request.json();
    const f = fichier(b.orderId);
    const s = f.cles.seller_return_acceptance;
    const r = f.cles.rider_return_confirmation;
    if (s === undefined || r === undefined || s.used || r.used || s.secret !== b.sellerKey || r.secret !== b.riderKey) {
      return Response.json({ ok: false, reason: 'return_two_key_refused' }, { status: 409 });
    }
    s.used = true;
    r.used = true;
    return Response.json({ ok: true, kind: 'returned_to_supplier' });
  }
  if (path === '/stand-in/etat') {
    const cles = {};
    for (const [o, f] of fichiers) cles[o] = Object.fromEntries(Object.entries(f.cles).map(([k, c]) => [k, c.secret]));
    return Response.json({ course, journal, cles });
  }
  return Response.json({ ok: false, reason: 'not_found' }, { status: 404 });
} };
`;

interface EtatDoublure {
  course: { verdict: Json; jointe: Json } | null;
  journal: (Arme & { secret: string })[];
  cles: Record<string, Record<string, string>>;
}

describe('SAC-RETOUR-1 — the arm flush cannot keep a seller key the bag outgrew while it waited', () => {
  it('the supplier confirms and B joins while custody is still answering A’s arm → every article ends on the new round’s seller key', async () => {
    const A = 'ord-sac-c5-a';
    const B = 'ord-sac-c5-b';
    const hold: Hold = { armes: [] };
    const doublure = new Miniflare({
      modules: true,
      script: DOUBLURE,
      serviceBindings: {
        LOGISTICS: (request: Request) => hold.logistics!.dispatchFetch(request.url, request as never) as never,
      },
      bindings: { INTAKE, LIVREE: LIVREE_KEY, PREMIER: A, JOINT: B, AT: T },
    });
    live.push(doublure);
    hold.custody = doublure;
    logistique(hold);

    // ① CERTIFICATION: the stand-in answers what the real custody answered, word for word.
    expect(reelles, 'R1 and C4 record the real answers first (run the whole file)').toEqual({
      neufCoursier: expect.anything(), neufVendeur: expect.anything(), rejeu: expect.anything(),
      dejaUtilisee: expect.anything(), remplace: expect.anything(), autreContenu: expect.anything(),
    });
    const arme = async (commandId: string, kind: string, secret: string): Promise<Reponse> => {
      const res = await doublure.dispatchFetch('http://custody/produce/secrets/arm', {
        method: 'POST',
        headers: { Authorization: `Bearer ${PRODUCE_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId: 'ord-sac-certif', command_id: commandId, kind, secret }),
      });
      return { status: res.status, reponse: (await res.json()) as Json };
    };
    expect(await arme('certif-rider', 'rider_return_confirmation', 'R-1'), 'a first arm').toEqual(reelles.neufCoursier);
    expect(await arme('certif-seller', 'seller_return_acceptance', 'S-1'), 'a first arm').toEqual(reelles.neufVendeur);
    expect(await arme('certif-seller-1', 'seller_return_acceptance', 'S-2'), 'a key not yet used, replaced').toEqual(reelles.remplace);
    expect(await arme('certif-seller', 'seller_return_acceptance', 'S-2'), 'an id reused with another key').toEqual(reelles.autreContenu);
    const remise = await doublure.dispatchFetch('http://custody/rider/return/handover', {
      method: 'POST',
      body: JSON.stringify({ orderId: 'ord-sac-certif', sellerKey: 'S-2', riderKey: 'R-1' }),
    });
    expect(remise.status).toBe(200);
    await remise.text();
    expect(await arme('certif-rider', 'rider_return_confirmation', 'R-1'), 'the same id and content, after the keys were spent').toEqual(reelles.rejeu);
    expect(await arme('certif-seller-2', 'seller_return_acceptance', 'S-3'), 'a new key on a spent file').toEqual(reelles.dejaUtilisee);

    // ② THE COURSE: a two-article package with the rider, on the REAL logistics Worker.
    const colis = { packageId: 'col-sac-c5', orderIds: [A, B] };
    for (const o of [A, B]) {
      expect((await intake(hold, '/intake/funding', { orderId: o, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T, package: colis })).status).toBe(200);
      expect((await intake(hold, '/intake/readiness', { orderId: o, ready: true, asOf: T, supplierRef: SUPPLIER })).status).toBe(200);
    }
    const composed = await ops(hold, '/ops/task', {
      command_id: 't-c5', orderId: A, location: LOC, window: WIN,
      articles: [{ orderId: A, libelle: 'Le pagne wax' }, { orderId: B, libelle: 'Les sandales' }],
    });
    expect(composed.json['ok'], JSON.stringify(composed.json)).toBe(true);
    const riderId = 'rider-sac-c5';
    await ops(hold, '/ops/riders', { riderId, displayName: riderId, phoneAlias: riderId });
    await ops(hold, '/ops/riders/certify', { riderId, certified: true });
    const code = (await ops(hold, '/ops/rider-code/mint', { riderId })).json['code'] as string;
    const ports = appPorts(hold);
    await ports.acts.ackPrivacy(code);
    expect((await ports.acts.startShift(code)).ok).toBe(true);
    const granted = await ops(hold, '/ops/assign', { command_id: 'a-c5', taskId: composed.json['taskId'], riderId });
    expect(granted.json['ok'], JSON.stringify(granted.json)).toBe(true);
    const assignmentId = (granted.json['assignment'] as Json)['assignmentId'] as string;
    expect((await ports.acts.accepterCourse(code, assignmentId)).ok).toBe(true);

    // ③ custody says A's return opened; the alarm's flush meets the race on A's first arm.
    expect(await produit(hold, '/produce/retour-ouvert', { command_id: `retour-ouvert-${A}`, orderId: A, at: T })).toEqual({
      status: 200,
      json: { ok: true, status: 'retour_ouvert' },
    });
    const etatDoublure = async (): Promise<EtatDoublure> => (await (await doublure.dispatchFetch('http://custody/stand-in/etat')).json()) as EtatDoublure;
    const pendant = await attendre(
      etatDoublure,
      (e) => e.journal.some((a) => a.orderId === B && a.kind === 'seller_return_acceptance' && a.status === 200),
      'B was never armed',
    );
    // The race happened as written: confirmed on the bag of A, then B joined.
    expect(pendant.course).toEqual({ verdict: { ok: true, verdict: 'confirme', orderIds: [A] }, jointe: { ok: true, status: 'retour_complete' } });
    // …and the flush, resumed in the first round, armed A's seller key under the first round's id.
    const remplacee = pendant.journal.find((a) => a.orderId === A && a.commandId === `arm-retour-seller-${assignmentId}`);
    expect(remplacee?.status, 'the first round’s seller arm on A landed after the bag grew').toBe(200);

    const attente = await vue(hold, code);
    expect(attente).toMatchObject({ retourConfirmeAt: null, codeRetourFournisseur: null });
    const cleCoursier = attente!['codeRetour'] as string;
    expect((await intake(hold, '/intake/retour/verify', { command_id: 'sv2-c5', orderId: B, code: cleCoursier })).json).toEqual({ ok: true, verdict: 'confirme', orderIds: [A, B] });
    const reconfirme = await attendre(() => vue(hold, code), (x) => typeof x?.['codeRetourFournisseur'] === 'string', 'the new seller key was never released');
    const cleVendeur2 = reconfirme!['codeRetourFournisseur'] as string;
    expect(cleVendeur2).not.toBe(remplacee!.secret);

    const { cles } = await etatDoublure();
    const retour = (o: string) => ({ rider: cles[o]?.['rider_return_confirmation'], seller: cles[o]?.['seller_return_acceptance'] });
    expect(
      { [A]: retour(A), [B]: retour(B) },
      'every article holds the key the supplier’s new confirmation released, none the key the bag outgrew',
    ).toEqual({ [A]: { rider: cleCoursier, seller: cleVendeur2 }, [B]: { rider: cleCoursier, seller: cleVendeur2 } });
  }, 60_000);
});

/**
 * ═══ THE SUPPLIER'S CONSOLE LOST THE ANSWER — ITS RETRY AFTER THE CLOSE ═══
 *
 * Boutik+ asks this door, then writes the return in its own book. If the
 * answer is lost between the two (a crash, a cut line), its retry repeats
 * the same command. Before the course closes the live course answers it
 * again; after the course closes and moves to its record there is no live
 * course left to judge, and the retry must still hear what was answered.
 * So the command that confirmed a round, replayed with the same code, is
 * answered from the closed course's record with the bag that round covered
 * — and nothing else is: another code, an order that round did not cover,
 * a command that confirmed nothing, all hear « non confirmé ».
 */
describe('a confirmation the supplier’s console lost is heard again after the course closed', () => {
  it('each round’s confirming command, replayed with the same code once the course has closed, answers « confirmé » for the bag it covered; another code, another order, a later retype or an unknown command answers « non confirmé », and the closed course stays as it was', async () => {
    const { c, cleCoursier, premiere } = await jusquAuRetourDeB('rj');
    const { hold, code, A, B } = c;
    expect(premiere, 'round 1 covered A').toEqual({ ok: true, verdict: 'confirme', orderIds: [A] });

    const seconde = await intake(hold, '/intake/retour/verify', { command_id: 'sv2-rj', orderId: B, code: cleCoursier });
    expect(seconde.json, 'round 2 covers the whole bag').toEqual({ ok: true, verdict: 'confirme', orderIds: [A, B] });
    // He types it again while the course is live: the same word, but this
    // command is not the one that confirmed the round.
    const retape = await intake(hold, '/intake/retour/verify', { command_id: 'sv3-rj', orderId: B, code: cleCoursier });
    expect(retape.json).toEqual({ ok: true, verdict: 'confirme', orderIds: [A, B] });
    const reconfirme = await attendre(() => vue(hold, code), (x) => typeof x?.['codeRetourFournisseur'] === 'string', 'the new seller key was never released');
    const rendB = await c.ports.custody.completeReturn({ commandId: id('h-b-rj'), orderId: B, sellerKey: reconfirme!['codeRetourFournisseur'] as string, riderKey: cleCoursier }, code);
    expect(rendB).toMatchObject({ kind: 'recorded', body: { kind: 'returned_to_supplier' } });
    await attendre(() => vue(hold, code), (x) => x === null, 'the package course never closed');
    const ferme = async () => (await produit(hold, '/produce/course-retournee', { command_id: 'sonde-rj', orderId: A, at: T })).json;
    const avant = await ferme();
    expect(avant, 'the course is closed, by its own door’s word').toMatchObject({ ok: true, status: 'deja_retournee' });

    const rejoue = (command_id: string, orderId: string, code: string) => intake(hold, '/intake/retour/verify', { command_id, orderId, code });
    const un = await rejoue(`sv1-rj`, A, cleCoursier);
    expect(un, 'round 1’s command, replayed: the bag it covered').toEqual({ status: 200, json: { ok: true, verdict: 'confirme', orderIds: [A] } });
    expect(ReturnCheckAnswerV1Schema.parse(un.json)).toEqual(un.json);
    const deux = await rejoue('sv2-rj', B, cleCoursier);
    expect(deux, 'round 2’s command, replayed: the bag it covered').toEqual({ status: 200, json: { ok: true, verdict: 'confirme', orderIds: [A, B] } });
    expect(ReturnCheckAnswerV1Schema.parse(deux.json)).toEqual(deux.json);

    const non = { status: 200, json: { ok: true, verdict: 'non_confirme' } };
    expect(await rejoue('sv1-rj', A, 'ZZZ-ZZZ'), 'another code').toEqual(non);
    expect(await rejoue('sv1-rj', B, cleCoursier), 'an order round 1 did not cover').toEqual(non);
    expect(await rejoue('sv3-rj', B, cleCoursier), 'a retype that confirmed nothing new').toEqual(non);
    expect(await rejoue('sv-jamais-rj', A, cleCoursier), 'a command never heard').toEqual(non);
    expect(await ferme(), 'a replay writes nothing').toEqual(avant);
  }, 60_000);
});
