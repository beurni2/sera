import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route, type Screen } from './rendu';
import { __modeChargement } from './doubles/expo-audio';

/**
 * ═══ RENDU — A PHONE THAT KEPT NOTHING RESUMES FROM WHAT THE SESSION SAYS ═══
 *
 * The phone's own memory of a course (order and stage, `act-memory`) is one
 * way a relaunch finds its place. The session is the other: logistics names
 * the rider's ONE current stop, and it names « livraison » or « retour » only
 * when custody's own answer places the package with him (SE-I03, SE-I04: the
 * stop is derived from custody, never from task status). So a phone with no
 * usable memory — a new phone, or a disk that refused the write — relaunched
 * mid-course must open on the road, one `deja` tap from where custody is,
 * and never on the stall's checklist for a package already in his hands.
 *
 * These walks mount the REAL app and press the REAL controls; only
 * `globalThis.fetch` and the native doubles are faked.
 *
 * ⚠ THE TWO STAND-INS ARE CERTIFIED, NEVER KINDER:
 *  · logistics' manifest is `route-manifest.ts` `deriveManifest` for one
 *    active course: custody's custodian fact `courier:<rider>` → the stops
 *    `livraison` (or `retour` once a return is decided), the package in
 *    `custodyInventory`, `version` 1 + held; no such fact → `ramassage` then
 *    `livraison`, an empty inventory. `currentStop` is the head of the stops.
 *  · custody answers the road as `custody-do.ts` does: a departure or an
 *    arrival already held answers `{ ok: true, status: 'deja' }` under any new
 *    id (:3189-3192, :3219-3221); before the seal the departure is
 *    `custody_not_with_courier` (:3198), an arrival before the departure
 *    `not_departed` (:3227); door evidence before the arrival is `not_arrived`
 *    (:3312), a second bundle `evidence_already_submitted`
 *    (custody-spine.ts:516). The check already accepted, sent again under a
 *    fresh id by the same rider with the same code and the same answers, is
 *    answered with its recorded acceptance, `duplicate: true`, logging nothing
 *    (`repeatedAcceptedCheck`); the seal that began his custody, sent again
 *    while the ledger still names him, the same (`repeatedSeal`); any other
 *    second check is refused (`pickup_code_refused`, `secret_already_used`),
 *    any other second seal `seal_already_used`. A world seeded past the check
 *    holds no answers to compare, so a check sent again there is refused —
 *    harsher, never kinder. Answers to a reused command id replay with
 *    `duplicate: true`.
 *
 * Its bound, like every double here: nothing about appearance.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const ORDER = 'ord-rendu-reprise';
const RIDER = 'rider-reprise';
const PICKUP = 'K7M-9PQ';
const SEAL = 'SC-4K7M-9PQR';
const DROP = 'DROP-RENDU-REPRISE';
const TASK = 'task-reprise-1';
const PKG = 'pkg-reprise-1';

type Answer = { status: number; json: Record<string, unknown> };

const ACCEPTEE = { ok: true, kind: 'accepted', ledgerSeq: 1, chainValid: true };
const SCELLEE = { ok: true, status: 'custody_with_courier', riderId: RIDER, chain: { task_id: TASK, package_id: PKG } };

interface Monde {
  verifiee: boolean;
  /** The accepted check's answers as sent (null in a world seeded past the check). */
  reponses: string | null;
  /** The seal that began his custody. */
  sceau: string | null;
  /** Custody's custodian fact for the order — `courier:<rider>` once sealed, `customer` once handed over. */
  gardien: string | null;
  partie: boolean;
  arrivee: boolean;
  preuve: boolean;
  livree: boolean;
  readonly vus: Map<string, Answer>;
}

const monde = (): Monde => ({ verifiee: false, reponses: null, sceau: null, gardien: null, partie: false, arrivee: false, preuve: false, livree: false, vus: new Map() });

/** A course in his hands since his phone's previous life: checked, sealed, departed, arrived, its door evidence held. */
const aLaPorteDepuisAvant = (): Monde => ({ ...monde(), verifiee: true, sceau: SEAL, gardien: `courier:${RIDER}`, partie: true, arrivee: true, preuve: true });

function logistics(m: Monde): Route {
  return (path) => {
    if (path === '/rider/moi') {
      const tenu = m.gardien === `courier:${RIDER}`;
      const stops = tenu
        ? [{ stopId: 'livraison-as-reprise', kind: 'livraison', assignmentId: 'as-reprise', taskId: TASK, orderId: ORDER }]
        : [
            { stopId: 'ramassage-as-reprise', kind: 'ramassage', assignmentId: 'as-reprise', taskId: TASK, orderId: ORDER },
            { stopId: 'livraison-as-reprise', kind: 'livraison', assignmentId: 'as-reprise', taskId: TASK, orderId: ORDER },
          ];
      return {
        status: 200,
        json: {
          ok: true,
          rider: {
            riderId: RIDER, displayName: 'Boss', certified: true, privacyAckOk: true,
            shift: { status: 'on_shift' },
            manifest: {
              id: `man-${RIDER}`, riderId: RIDER, version: tenu ? 2 : 1, status: 'active',
              orderedStops: stops.map((s) => s.stopId),
              custodyInventory: tenu ? [PKG] : [],
              stops,
              currentStop: stops[0],
              custodyReadings: [{ orderId: ORDER, reading: m.gardien === null ? 'inconnue' : tenu ? 'coursier' : 'ailleurs', asOf: '2026-12-02T09:00:00.000Z' }],
            },
            finDeServiceAutorisee: false,
            assignment: {
              assignmentId: 'as-reprise', taskId: TASK, orderId: ORDER, status: 'acknowledged',
              ackDeadline: null,
              location: { landmark: 'La pharmacie du marché', directions: 'Après le carrefour', zone: 'Gounghin, Ouagadougou' },
              preuvePhotoRefs: [], repereAudioRef: null,
              codeRamassage: 'ABC-DEF',
              ramassageConfirmeAt: '2026-12-02T08:00:00.000Z',
              codeVerification: PICKUP,
              codeScelle: SEAL,
              codeScelleRetour: null,
              paymentMode: 'FULL_PREPAY',
              codeRetour: null, retourConfirmeAt: null, codeRetourFournisseur: null,
              passage: 1, window: null,
              chaine: { taskId: TASK, packageId: PKG },
              retourDecideAt: null,
            },
          },
        },
      };
    }
    if (path === '/rider/assignment/ack') return { status: 200, json: { ok: true, status: 'acknowledged', pending: false, anchored: true, duplicate: true } };
    return null;
  };
}

function custody(m: Monde): Route {
  return (path, body) => {
    if (!path.startsWith('/rider/')) return null;
    const id = String(body?.['command_id']);
    const prior = m.vus.get(id);
    if (prior !== undefined) return { status: prior.status, json: { ...prior.json, duplicate: true } };
    const commit = (a: Answer): Answer => {
      m.vus.set(id, a);
      return a;
    };
    if (path === '/rider/verification') {
      if (m.verifiee && body?.['presentedPickupCode'] === PICKUP && m.reponses !== null && m.reponses === JSON.stringify(body?.['checkResults'])) {
        return { status: 200, json: { ...ACCEPTEE, duplicate: true } };
      }
      if (m.verifiee || body?.['presentedPickupCode'] !== PICKUP) {
        return commit({ status: 409, json: { ok: false, kind: 'invalid', reason: 'pickup_code_refused', detail: 'secret_already_used' } });
      }
      m.verifiee = true;
      m.reponses = JSON.stringify(body?.['checkResults']);
      return commit({ status: 200, json: ACCEPTEE });
    }
    if (path === '/rider/custody/begin') {
      if (!m.verifiee) return commit({ status: 409, json: { ok: false, reason: 'verification_not_accepted' } });
      if (m.gardien === `courier:${RIDER}` && m.sceau !== null && body?.['custodySealId'] === m.sceau) {
        return { status: 200, json: { ...SCELLEE, duplicate: true } };
      }
      if (m.gardien !== null) return commit({ status: 409, json: { ok: false, reason: 'seal_already_used' } });
      m.gardien = `courier:${RIDER}`;
      m.sceau = String(body?.['custodySealId']);
      return commit({ status: 200, json: SCELLEE });
    }
    if (path === '/rider/transit/depart') {
      if (m.partie) return { status: 200, json: { ok: true, status: 'deja', at: '2026-12-02T09:10:00.000Z' } };
      if (m.gardien !== `courier:${RIDER}`) return { status: 409, json: { ok: false, reason: 'custody_not_with_courier' } };
      m.partie = true;
      return { status: 200, json: { ok: true, status: 'departed', at: '2026-12-02T09:10:00.000Z' } };
    }
    if (path === '/rider/transit/arrive') {
      if (m.arrivee) return { status: 200, json: { ok: true, status: 'deja', at: '2026-12-02T09:30:00.000Z' } };
      if (!m.partie) return { status: 409, json: { ok: false, reason: 'not_departed' } };
      m.arrivee = true;
      return { status: 200, json: { ok: true, status: 'arrived', at: '2026-12-02T09:30:00.000Z' } };
    }
    if (path === '/rider/delivery/evidence') {
      if (!m.arrivee) return { status: 409, json: { ok: false, reason: 'not_arrived' } };
      if (m.preuve) return commit({ status: 409, json: { ok: false, reason: 'evidence_already_submitted' } });
      m.preuve = true;
      return commit({ status: 200, json: { ok: true, status: 'evidence_recorded' } });
    }
    if (path === '/rider/delivery/drop') {
      if (body?.['dropCode'] !== DROP) return commit({ status: 409, json: { ok: false, reason: 'drop_code_refused' } });
      m.livree = true;
      m.gardien = 'customer';
      return commit({ status: 200, json: { ok: true, status: 'custody_with_customer' } });
    }
    return null;
  };
}

/** Imported after the module reset, so the disk this test reads and fills is the disk the app writes to. */
let disk: typeof import('./doubles/expo-file-system');

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  disk = await import('./doubles/expo-file-system');
  disk.__resetFiles();
  __modeChargement(null);
  wiredEnv();
});
afterEach(() => {
  vi.useRealTimers();
});

async function ouvrir(routes: readonly Route[]) {
  const w = wire(routes);
  const s = await mountRider();
  await s.type(CODE);
  await s.press('Entrer');
  return { s, w };
}

const ecran = (s: Screen): string => JSON.stringify(s.texts());
const verifiee = (w: ReturnType<typeof wire>): boolean =>
  w.calls.some((c) => c.path === '/rider/verification' || c.path === '/rider/custody/begin');

/** The road from « En route », one `deja` at a time, to her code and her hands. */
async function jusquALaRemise(s: Screen, m: Monde): Promise<void> {
  expect(s.canPress('En route'), `the road is the next step: ${ecran(s)}`).toBe(true);
  await s.press('En route');
  expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
  expect(s.canPress('Je suis arrivé'), `custody's departure moved him on: ${ecran(s)}`).toBe(true);
  await s.press('Je suis arrivé');
  expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
  expect(s.shows('Le code de la cliente'), `her code is the next step: ${ecran(s)}`).toBe(true);
  await s.type(DROP);
  await s.press('Confirmer la remise');
  expect(m.livree, `custody handed it over: ${ecran(s)}`).toBe(true);
  expect(s.shows('Livré. Merci.'), ecran(s)).toBe(true);
}

describe('a phone that kept no memory of the course resumes where custody is', () => {
  it('a new phone, the package in his hands and the door reached before: the road, never the checklist, and her code hands it over', async () => {
    const m = aLaPorteDepuisAvant();
    const { s, w } = await ouvrir([logistics(m), custody(m)]);
    expect(s.texts().length, 'the tree survived the launch').toBeGreaterThan(0);
    expect(s.shows('Vérifier le colis'), `no stall checklist over a package in his hands: ${ecran(s)}`).toBe(false);
    expect(s.canPress('Envoyer la vérification')).toBe(false);
    // The session carries custody, not the departure: one tap below where custody is.
    expect(s.canPress('Je suis arrivé'), 'the floor never claims the road').toBe(false);
    expect(disk.__files()['sera-act-memory.json'], 'nothing is written before custody answers').toBeUndefined();

    await jusquALaRemise(s, m);
    const route = w.calls.filter((c) => c.path === '/rider/transit/depart' || c.path === '/rider/transit/arrive');
    expect(route.map((c) => c.path), 'each road act asked custody once').toEqual(['/rider/transit/depart', '/rider/transit/arrive']);
    expect(verifiee(w), 'the spent pickup code never went out again').toBe(false);
    s.unmount();
  });

  it('a full disk: the course went on the road, the phone was killed, and the relaunch resumes on the road', async () => {
    const m = monde();
    disk.__refuseWrites('sera-act-memory');
    const premiere = await ouvrir([logistics(m), custody(m)]);
    await premiere.s.press('Oui', 2);
    await premiere.s.press('Oui', 1);
    await premiere.s.press('Oui', 0);
    await premiere.s.press('Envoyer la vérification');
    expect(m.gardien, 'sealed in the phone’s first life').toBe(`courier:${RIDER}`);
    await premiere.s.press('En route');
    expect(m.partie).toBe(true);
    expect(disk.__files()['sera-act-memory.json'], 'the disk kept nothing').toBeUndefined();
    premiere.s.unmount();

    const { s, w } = await ouvrir([logistics(m), custody(m)]);
    expect(s.texts().length, 'the tree survived the relaunch').toBeGreaterThan(0);
    expect(s.shows('Vérifier le colis'), `no stall checklist over a package in his hands: ${ecran(s)}`).toBe(false);
    await jusquALaRemise(s, m);
    expect(verifiee(w), 'the spent pickup code never went out again').toBe(false);
    s.unmount();
  });

  it('the check landed, the seal never answered, and the disk kept nothing: the relaunch sends the same check under a new id, custody answers what it recorded, and the seal follows', async () => {
    const m = monde();
    disk.__refuseWrites('sera-act-memory');
    let coupe = true;
    const sceauCoupe: Route = (path) =>
      coupe && path === '/rider/custody/begin' ? { status: 503, json: { ok: false, reason: 'internal_error' } } : null;
    const premiere = await ouvrir([sceauCoupe, logistics(m), custody(m)]);
    await premiere.s.press('Oui', 2);
    await premiere.s.press('Oui', 1);
    await premiere.s.press('Oui', 0);
    await premiere.s.press('Envoyer la vérification');
    expect(m.verifiee, 'custody accepted the check in the phone’s first life').toBe(true);
    expect(m.gardien, 'the seal never landed').toBeNull();
    expect(premiere.s.texts().length, 'the tree survived the failed seal').toBeGreaterThan(0);
    expect(disk.__files()['sera-act-memory.json'], 'the disk kept nothing').toBeUndefined();
    premiere.s.unmount();

    coupe = false;
    const { s, w } = await ouvrir([sceauCoupe, logistics(m), custody(m)]);
    expect(s.texts().length, 'the tree survived the relaunch').toBeGreaterThan(0);
    expect(s.shows('Vérifier le colis'), `nothing is in his hands: the stall again: ${ecran(s)}`).toBe(true);
    await s.press('Oui', 2);
    await s.press('Oui', 1);
    await s.press('Oui', 0);
    await s.press('Envoyer la vérification');
    const verifs = w.calls.filter((c) => c.path === '/rider/verification');
    expect(verifs, 'the check went out once in this life').toHaveLength(1);
    const premierId = premiere.w.calls.find((c) => c.path === '/rider/verification')?.body?.['command_id'];
    expect(verifs[0]?.body?.['command_id'], 'a phone that kept nothing sends it under a new id').not.toBe(premierId);
    expect(m.gardien, `custody's recorded acceptance let the seal follow: ${ecran(s)}`).toBe(`courier:${RIDER}`);
    expect(s.canPress('En route'), `the road is the next step: ${ecran(s)}`).toBe(true);
    await jusquALaRemise(s, m);
    s.unmount();
  });

  it('control — nothing in his hands yet: the stall’s checklist is the screen, and the road is not offered', async () => {
    const m = monde();
    const { s, w } = await ouvrir([logistics(m), custody(m)]);
    expect(s.shows('Étape en cours : ramassage'), ecran(s)).toBe(true);
    expect(s.shows('Vérifier le colis'), ecran(s)).toBe(true);
    expect(s.canPress('En route'), 'no road before the seal').toBe(false);
    await s.press('Oui', 2);
    await s.press('Oui', 1);
    await s.press('Oui', 0);
    await s.press('Envoyer la vérification');
    expect(verifiee(w)).toBe(true);
    expect(s.canPress('En route'), ecran(s)).toBe(true);
    s.unmount();
  });
});
