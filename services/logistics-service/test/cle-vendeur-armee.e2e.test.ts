import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { createManualConnectivity } from '../../../apps/rider-app/src/offline/connectivity';
import { httpShiftActs } from '../../../apps/rider-app/src/net/shift-acts';
import { httpRiderSession } from '../../../apps/rider-app/src/net/httpRiderSession';
import { httpCustodyActs } from '../../../apps/rider-app/src/net/custody-acts';
import type { CommandId } from '../../../apps/rider-app/src/offline/commandId';

/**
 * ═══ THE SELLER'S RETURN KEY REACHES THE PHONE ONLY ONCE CUSTODY HOLDS IT ═══
 *
 * Sera-Build-Spec §6.5: « custody stays with courier/hub until a supplier
 * two-key return handoff + inspection ». PORTE-FICHIER-1 (founder's card
 * 2026-12-02, « Lock it, you unlock »): five wrong key pairs at the handover
 * lock it. SAC-RETOUR-1: an article joining the bag after the supplier
 * confirmed gets the bag a fresh seller key, armed on every article's file.
 *
 * The rider's session carries the seller key only once the supplier
 * confirmed AND custody holds this round's key on every article's file; until
 * then it shows none, and the app shows its wait. The phone only ever
 * presents a pair custody already holds.
 *
 * Both Workers run their shipped bundles behind each other's bindings; the
 * rider acts through the app's OWN ports; the outcome is read from custody's
 * ledger and custody's own lock read. The logistics → custody binding is
 * TAPPED: it records each arm and custody's answer, and can hold ONE call in
 * transit until the walk lets it go — never answering in custody's place.
 */

const OPS = 'test-ops-cle-armee';
const INTAKE = 'test-intake-cle-armee';
const VERIFY = 'test-verify-cle-armee';
const CUSTODY_OPS = 'test-custody-ops-cle-armee';
const PRODUCE_KEY = 'test-produce-key-cle-armee';
const LIVREE_KEY = 'test-course-livree-key-cle-armee';
const SUPPLIER = 'supplier-cle-armee-1';
const CUSTODY_SCRIPT = join(import.meta.dirname, '..', '..', 'custody-service', 'dist-worker', 'worker.mjs');

type Json = Record<string, unknown>;

/** One arm logistics sent to custody, and custody's status for it. */
interface Arme {
  orderId: string;
  kind: string;
  commandId: string;
  status?: number;
}

interface Hold {
  custody?: Miniflare;
  logistics?: Miniflare;
  armes: Arme[];
  /** Hold the next logistics→custody call `match` names until `lacher()`. */
  retenir: (match: (path: string, corps: string) => boolean) => { arrivee: () => Promise<void>; lacher: () => void };
}

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose().catch(() => undefined)));
  live = [];
});

function both(): Hold {
  const hold: Hold = { armes: [], retenir: () => ({ arrivee: async () => undefined, lacher: () => undefined }) };
  const custody = new Miniflare({
    modules: [{ type: 'ESModule', path: 'custody-worker.mjs', contents: readFileSync(CUSTODY_SCRIPT, 'utf8') }],
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'cle-armee-custody-')),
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

  let quand: ((path: string, corps: string) => boolean) | undefined;
  let arrive = (): void => undefined;
  let lache: Promise<void> = Promise.resolve();
  hold.retenir = (match) => {
    let lacher = (): void => undefined;
    lache = new Promise<void>((r) => (lacher = r));
    const arrivee = new Promise<void>((r) => (arrive = r));
    quand = match;
    return {
      arrivee: () => Promise.race([arrivee, new Promise<never>((_, non) => setTimeout(() => non(new Error('the held custody call never came')), 15_000))]),
      lacher: () => lacher(),
    };
  };
  const versCustody = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const corps = request.method === 'POST' ? await request.clone().text() : '';
    let arme: Arme | undefined;
    if (url.pathname === '/produce/secrets/arm') {
      const lu = JSON.parse(corps) as Json;
      arme = { orderId: String(lu['orderId']), kind: String(lu['kind']), commandId: String(lu['command_id']) };
      hold.armes.push(arme);
    }
    if (quand?.(url.pathname, corps) === true) {
      quand = undefined;
      const attente = lache;
      arrive();
      await attente;
    }
    const res = (await hold.custody!.dispatchFetch(request.url, request as never)) as unknown as Response;
    if (arme !== undefined) arme.status = res.status;
    return res;
  };
  const logistics = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'cle-armee-logistics-')),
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
  return hold;
}

async function ops(hold: Hold, path: string, body?: unknown): Promise<Json> {
  const res = await hold.logistics!.dispatchFetch(`http://logistics${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${OPS}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return (await res.json()) as Json;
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

/** The founder's door on custody: one file's ledger, or its locks. */
async function custodyOps(hold: Hold, path: string): Promise<{ status: number; json: Json }> {
  const res = await hold.custody!.dispatchFetch(`http://custody${path}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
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
const T = '2026-12-02T09:00:00.000Z';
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

/** Custody said yes to this seller-key arm. */
const armee = (hold: Hold, orderId: string, commandId: string): boolean =>
  hold.armes.some((a) => a.orderId === orderId && a.kind === 'seller_return_acceptance' && a.commandId === commandId && a.status === 200);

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
  const A = `ord-cle-${tag}-a`;
  const B = `ord-cle-${tag}-b`;
  const colis = { packageId: `col-cle-${tag}`, orderIds: [A, B] };
  for (const o of [A, B]) {
    expect((await intake(hold, '/intake/funding', { orderId: o, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T, package: colis })).status).toBe(200);
    expect((await intake(hold, '/intake/readiness', { orderId: o, ready: true, asOf: T, supplierRef: SUPPLIER })).status).toBe(200);
  }
  const composed = await ops(hold, '/ops/task', {
    command_id: `t-${tag}`, orderId: A, location: LOC, window: WIN,
    articles: [{ orderId: A, libelle: 'Le pagne wax' }, { orderId: B, libelle: 'Les sandales' }],
  });
  expect(composed['ok'], JSON.stringify(composed)).toBe(true);
  const riderId = `rider-cle-${tag}`;
  await ops(hold, '/ops/riders', { riderId, displayName: riderId, phoneAlias: riderId });
  await ops(hold, '/ops/riders/certify', { riderId, certified: true });
  const code = (await ops(hold, '/ops/rider-code/mint', { riderId }))['code'] as string;
  const ports = appPorts(hold);
  await ports.acts.ackPrivacy(code);
  expect((await ports.acts.startShift(code)).ok).toBe(true);
  const granted = await ops(hold, '/ops/assign', { command_id: `a-${tag}`, taskId: composed['taskId'], riderId });
  expect(granted['ok'], JSON.stringify(granted)).toBe(true);
  const assignmentId = (granted['assignment'] as Json)['assignmentId'] as string;
  expect((await ports.acts.accepterCourse(code, assignmentId)).ok).toBe(true);
  for (const o of [A, B]) await attendre(() => custodyOps(hold, `/ops/ledger?orderId=${o}`), (r) => r.status === 200, `chain ${o} never opened`);

  const avant = await vue(hold, code);
  expect((await intake(hold, '/intake/ramassage/verify', { command_id: `ram-${tag}`, orderId: A, code: avant?.['codeRamassage'] })).json).toEqual({ ok: true, verdict: 'confirme' });
  const a = await attendre(() => vue(hold, code), (x) => typeof x?.['codeVerification'] === 'string', 'the custody codes never reached the rider');
  const scelle = a!['codeScelle'] as string;
  for (const o of [A, B]) {
    const v = await ports.custody.verifyPickup({ commandId: id(`v-${o}`), orderId: o, presentedPickupCode: a!['codeVerification'] as string, evidenceBundleId: `ev-${o}`, dwellSec: 150, checkResults: ALL_PASS }, code);
    expect(v, `verification ${o}`).toMatchObject({ kind: 'recorded', body: { kind: 'accepted' } });
    const b = await ports.custody.beginCustody({ commandId: id(`b-${o}`), orderId: o, custodySealId: scelle, sealPhotoRefs: [] }, code);
    expect(b, `seal ${o}`).toMatchObject({ kind: 'recorded', body: { status: 'custody_with_courier' } });
    const chain = (b as { body: Json }).body['chain'] as Json;
    expect((await ports.custody.depart(code, o, id(`depart-${o}`))).kind).toBe('recorded');
    expect((await ports.custody.arrive(code, o, id(`arrive-${o}`))).kind).toBe('recorded');
    const e = await ports.custody.submitDeliveryEvidence({
      commandId: id(`e-${o}`), orderId: o, custodySealId: scelle,
      taskId: chain['task_id'] as string, packageId: chain['package_id'] as string, artifacts: [], capturedAt: T,
    }, code);
    expect(e, `evidence ${o}`).toMatchObject({ kind: 'recorded', body: { status: 'evidence_recorded' } });
  }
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

describe('the seller\'s return key reaches the phone only once custody holds it — both real Workers', () => {
  it('B joins after the supplier confirmed: while the new key\'s arm is on the road the session shows no seller key; once it lands the key shows, one handover per article with the session\'s keys hands each back, and the handover is not locked', async () => {
    const c = await colisALaPorte('k1');
    const { hold, code, A, B, assignmentId } = c;

    // A goes home first: the supplier confirms, the first seller key lands, the session shows it.
    await refuseEtRentre(c, A);
    const ouvert = await attendre(() => vue(hold, code), (x) => typeof x?.['codeRetour'] === 'string', 'the return never reached logistics');
    const cleCoursier = ouvert!['codeRetour'] as string;
    expect((await intake(hold, '/intake/retour/verify', { command_id: 'sv1-k1', orderId: A, code: cleCoursier })).json).toEqual({ ok: true, verdict: 'confirme', orderIds: [A] });
    await attendre(() => armee(hold, A, `arm-retour-seller-${assignmentId}`), (v) => v, 'A\'s first seller key never landed');
    const premiere = await attendre(() => vue(hold, code), (x) => typeof x?.['codeRetourFournisseur'] === 'string', 'the first seller key was never shown');
    const cleVendeur1 = premiere!['codeRetourFournisseur'] as string;

    // B joins: the bag's seller key is minted again, and its first arm is held on the road.
    const tenue = hold.retenir((path, corps) => path === '/produce/secrets/arm' && corps.includes(`"arm-retour-seller-1-${assignmentId}"`));
    await refuseEtRentre(c, B);
    await tenue.arrivee();
    // The supplier confirms the bag again while that arm is still on its way.
    expect((await intake(hold, '/intake/retour/verify', { command_id: 'sv2-k1', orderId: A, code: cleCoursier })).json).toEqual({ ok: true, verdict: 'confirme', orderIds: [A, B] });
    const pendant = await vue(hold, code);
    tenue.lacher();
    expect(pendant!['retourConfirmeAt'], 'the supplier did confirm').toEqual(expect.any(String));
    expect(pendant!['codeRetourFournisseur'], 'no seller key while custody does not hold it yet').toBeNull();

    // The arm lands: the new key shows, and it is not the old one.
    const apres = await attendre(() => vue(hold, code), (x) => typeof x?.['codeRetourFournisseur'] === 'string', 'the new seller key was never shown');
    const cleVendeur2 = apres!['codeRetourFournisseur'] as string;
    expect(cleVendeur2).not.toBe(cleVendeur1);
    for (const o of [A, B]) expect(armee(hold, o, `arm-retour-seller-1-${assignmentId}`), `${o} holds the new key`).toBe(true);

    // One handover per article with the session's keys: each goes home at the first press.
    for (const o of [A, B]) {
      const rendu = await c.ports.custody.completeReturn({ commandId: id(`h-${o}-k1`), orderId: o, sellerKey: cleVendeur2, riderKey: cleCoursier }, code);
      expect(rendu, o).toMatchObject({ kind: 'recorded', body: { kind: 'returned_to_supplier' } });
      expect((await custodyOps(hold, `/ops/ledger?orderId=${o}`)).json['currentCustodian'], o).toBe(`seller:${SUPPLIER}`);
      const verrou = (await custodyOps(hold, `/ops/drop-code/lock?orderId=${o}`)).json;
      expect(verrou['returnHandover'], `${o}: the handover is not locked`).toEqual({ locked: false, since: null });
    }
  }, 60_000);
});
