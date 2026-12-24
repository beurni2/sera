import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { mountRider, wire, wiredEnv, type Route, type Screen } from './rendu';
import { __resetFiles } from './doubles/expo-file-system';
import { __modeChargement } from './doubles/expo-audio';
import { affectation, moi } from './doubles/reponses-sera';

/**
 * ═══ RENDU — A COURSE TAKEN BACK AND REPLACED IN ONE READ STILL SAYS WHY ═══
 *
 * Séra can take a course back at the stall and give the rider another before
 * his phone reads again. The phone then sees a different course where his
 * was, never an empty screen — and the rider must still be told the one true
 * thing about the course that left (« Séra a repris cette course. ») with its
 * next step, above the new course, until he closes it. The new course stays
 * his to work: its check reaches custody under its own order.
 *
 * These walks mount the REAL app and press the REAL controls; only
 * `globalThis.fetch` and the native doubles are faked. The stand-ins are
 * `rendu-course-fermee.test.tsx`'s, certified there, with the course's ids
 * read from one place so the book can hand him another course in one read.
 *
 * Its bound, like every double here: nothing about appearance.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const RIDER = 'rider-remplacee';
const DROP = 'DROP-RENDU-REMPLACEE';

const REPRISE = 'Séra a repris cette course.';
const FERMEE = 'Séra a fermé cette course.';
const AIDE = 'Si vous avez encore le colis, gardez-le et appelez Séra.';

interface Course {
  orderId: string;
  assignmentId: string;
  taskId: string;
  packageId: string;
  pickup: string;
  seal: string;
}
const course = (n: number): Course => ({
  orderId: `ord-remplacee-${n}`, assignmentId: `as-remplacee-${n}`, taskId: `task-remplacee-${n}`, packageId: `pkg-remplacee-${n}`,
  // Séra's code alphabet has no 0, 1, I, L, O or U: the phone drops a code written outside it.
  pickup: `K7M-9P${'23456789'[n]}`, seal: `SC-4K7M-9PQ${'23456789'[n]}`,
});

type Answer = { status: number; json: Record<string, unknown> };
const ACCEPTEE = { ok: true, kind: 'accepted', ledgerSeq: 1, chainValid: true };

interface Monde {
  course: Course | null;
  verifiees: Set<string>;
  /** Custody's custodian fact, per order. */
  gardien: Map<string, string>;
  partie: boolean;
  arrivee: boolean;
  preuve: boolean;
  /** The next course is only offered; the book ended the offer before he answers. */
  offreFinie?: boolean;
  /** His session's read fails: the platform's 5xx, no reason of the door's. */
  lectureEnPanne?: boolean;
  readonly vus: Map<string, Answer>;
}
const monde = (c: Course): Monde => ({ course: c, verifiees: new Set(), gardien: new Map(), partie: false, arrivee: false, preuve: false, vus: new Map() });

function logistics(m: Monde): Route {
  return (path) => {
    if (path === '/rider/moi') {
      if (m.lectureEnPanne === true) return { status: 503, json: { ok: false } };
      const c = m.course;
      const tenu = c !== null && m.gardien.get(c.orderId) === `courier:${RIDER}`;
      const stops = c === null
        ? []
        : tenu
          ? [{ stopId: `livraison-${c.assignmentId}`, kind: 'livraison', assignmentId: c.assignmentId, taskId: c.taskId, orderId: c.orderId }]
          : [
              { stopId: `ramassage-${c.assignmentId}`, kind: 'ramassage', assignmentId: c.assignmentId, taskId: c.taskId, orderId: c.orderId },
              { stopId: `livraison-${c.assignmentId}`, kind: 'livraison', assignmentId: c.assignmentId, taskId: c.taskId, orderId: c.orderId },
            ];
      const inventaire = tenu && c !== null ? [c.packageId] : [];
      return moi({
        riderId: RIDER,
        manifest: {
              id: `man-${RIDER}`, riderId: RIDER, version: tenu ? 2 : 1,
              status: stops.length === 0 && inventaire.length === 0 ? 'closed' : 'active',
              orderedStops: stops.map((s) => s.stopId),
              custodyInventory: inventaire,
              stops,
              currentStop: stops[0] ?? null,
              custodyReadings: c === null ? [] : [{ orderId: c.orderId, reading: m.gardien.get(c.orderId) === undefined ? 'inconnue' : tenu ? 'coursier' : 'ailleurs', asOf: '2026-12-03T09:00:00.000Z' }],
            },
        finDeServiceAutorisee: false,
        assignment: c === null ? null : affectation({
          assignmentId: c.assignmentId,
          taskId: c.taskId,
          orderId: c.orderId,
          status: m.offreFinie === true ? 'active_unacknowledged' : 'acknowledged',
          codeRamassage: 'ABC-DEF',
          ramassageConfirmeAt: m.offreFinie === true ? null : '2026-12-03T08:00:00.000Z',
          codeVerification: c.pickup,
          codeScelle: c.seal,
          paymentMode: 'FULL_PREPAY',
          chaine: { taskId: c.taskId, packageId: c.packageId },
        }),
      });
    }
    // `annulee-en-attente.e2e`: his accept of an offer that ended.
    if (path === '/rider/assignment/ack' && m.offreFinie === true) return { status: 409, json: { ok: false, reason: 'not_active', anchored: false } };
    if (path === '/rider/assignment/ack') return { status: 200, json: { ok: true, status: 'acknowledged', pending: false, anchored: true, duplicate: true } };
    if (path === '/rider/shift/end') return { status: 200, json: { ok: true, state: { status: 'off_shift' }, pending: false } };
    return null;
  };
}

function custody(m: Monde): Route {
  return (path, body) => {
    if (!path.startsWith('/rider/') || path === '/rider/moi' || path.startsWith('/rider/shift') || path === '/rider/assignment/ack') return null;
    const id = String(body?.['command_id']);
    const prior = m.vus.get(id);
    if (prior !== undefined) return { status: prior.status, json: { ...prior.json, duplicate: true } };
    const commit = (a: Answer): Answer => {
      m.vus.set(id, a);
      return a;
    };
    const c = m.course;
    const o = String(body?.['orderId']);
    if (c === null || o !== c.orderId) return commit({ status: 403, json: { ok: false, reason: 'rider_not_assigned' } });
    if (path === '/rider/verification') {
      if (m.verifiees.has(o) || body?.['presentedPickupCode'] !== c.pickup) {
        return commit({ status: 409, json: { ok: false, kind: 'invalid', reason: 'pickup_code_refused', detail: 'secret_already_used' } });
      }
      m.verifiees.add(o);
      return commit({ status: 200, json: ACCEPTEE });
    }
    if (path === '/rider/custody/begin') {
      if (!m.verifiees.has(o)) return commit({ status: 409, json: { ok: false, reason: 'verification_not_accepted' } });
      if (m.gardien.has(o)) return commit({ status: 409, json: { ok: false, reason: 'seal_already_used' } });
      m.gardien.set(o, `courier:${RIDER}`);
      return commit({ status: 200, json: { ok: true, status: 'custody_with_courier', riderId: RIDER, chain: { task_id: c.taskId, package_id: c.packageId } } });
    }
    if (path === '/rider/transit/depart') {
      if (m.gardien.get(o) !== `courier:${RIDER}`) return { status: 409, json: { ok: false, reason: 'custody_not_with_courier' } };
      m.partie = true;
      return { status: 200, json: { ok: true, status: 'departed', at: '2026-12-03T09:10:00.000Z' } };
    }
    if (path === '/rider/transit/arrive') {
      if (!m.partie) return { status: 409, json: { ok: false, reason: 'not_departed' } };
      m.arrivee = true;
      return { status: 200, json: { ok: true, status: 'arrived', at: '2026-12-03T09:30:00.000Z' } };
    }
    if (path === '/rider/delivery/evidence') {
      if (!m.arrivee) return { status: 409, json: { ok: false, reason: 'not_arrived' } };
      if (m.preuve) return commit({ status: 409, json: { ok: false, reason: 'evidence_already_submitted' } });
      m.preuve = true;
      return commit({ status: 200, json: { ok: true, status: 'evidence_recorded' } });
    }
    if (path === '/rider/delivery/drop') {
      if (body?.['dropCode'] !== DROP) return commit({ status: 409, json: { ok: false, reason: 'drop_code_refused' } });
      m.gardien.set(o, 'customer');
      return commit({ status: 200, json: { ok: true, status: 'custody_with_customer' } });
    }
    return null;
  };
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  __resetFiles();
  __modeChargement(null);
  wiredEnv();
});
afterEach(() => {
  vi.useRealTimers();
});

const ecran = (s: Screen): string => JSON.stringify(s.texts());

async function ouvrir(m: Monde) {
  const w = wire([logistics(m), custody(m)]);
  const s = await mountRider();
  await s.type(CODE);
  await s.press('Me connecter');
  expect(s.shows('Vérifier le colis'), ecran(s)).toBe(true);
  return { s, w };
}

describe('a course taken back and replaced before the phone reads again', () => {
  it('taken back at the stall, another course in the same read: « Séra a repris cette course. » above the new course; « Fermer » clears it and the new course is worked', async () => {
    const [premiere, seconde] = [course(1), course(2)];
    const m = monde(premiere);
    const { s, w } = await ouvrir(m);
    await s.press('Oui', 2);

    m.course = seconde;
    await s.poll();
    expect(s.texts().length, 'the tree survived the poll').toBeGreaterThan(0);
    expect(s.shows(REPRISE), `the rider is told why his course left: ${ecran(s)}`).toBe(true);
    expect(s.shows(AIDE), `and what to do: ${ecran(s)}`).toBe(true);
    expect(s.shows(FERMEE), 'one card, the one that is true').toBe(false);
    expect(s.shows('Vérifier le colis'), `the new course is on screen: ${ecran(s)}`).toBe(true);
    expect(s.canPress('SOS'), 'SOS stays pressable over the card').toBe(true);

    expect(s.canPress('Fermer'), ecran(s)).toBe(true);
    await s.press('Fermer');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(s.shows(REPRISE), 'the card closed').toBe(false);
    expect(s.shows('Vérifier le colis'), `the new course stayed: ${ecran(s)}`).toBe(true);

    await s.press('Oui', 2);
    await s.press('Oui', 1);
    await s.press('Oui', 0);
    await s.press('Envoyer la vérification');
    const checks = w.calls.filter((c) => c.path === '/rider/verification');
    expect(checks.map((c) => c.body?.['orderId']), 'the check went out under the new order only').toEqual([seconde.orderId]);
    expect(m.gardien.get(seconde.orderId), `the new course reached its seal: ${ecran(s)}`).toBe(`courier:${RIDER}`);
    expect(s.canPress('Confirmer le départ'), ecran(s)).toBe(true);
    s.unmount();
  });

  it('replaced, « Fermer », the phone killed, then Séra takes the new course back before any seal: the relaunch still says « Séra a repris cette course. »', async () => {
    const [premiere, seconde] = [course(5), course(6)];
    const m = monde(premiere);
    const { s } = await ouvrir(m);
    await s.press('Oui', 2);

    m.course = seconde;
    await s.poll();
    expect(s.shows(REPRISE), ecran(s)).toBe(true);
    expect(s.shows('Vérifier le colis'), `the new course is on screen: ${ecran(s)}`).toBe(true);
    await s.press('Fermer');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(s.shows(REPRISE), 'the card closed').toBe(false);

    // The phone is killed with the new course live; Séra takes it back before any seal.
    s.unmount();
    m.course = null;
    wire([logistics(m), custody(m)]);
    const s2 = await mountRider();
    await s2.type(CODE);
    await s2.press('Me connecter');
    expect(s2.texts().length, 'the tree survived the launch').toBeGreaterThan(0);
    expect(s2.shows(REPRISE), `the new course's record outlived « Fermer »: ${ecran(s2)}`).toBe(true);
    expect(s2.shows(AIDE), ecran(s2)).toBe(true);
    // R15, with its one way on.
    expect(s2.shows('Course non disponible'), ecran(s2)).toBe(true);
    expect(s2.canPress('Actualiser'), ecran(s2)).toBe(true);
    s2.unmount();
  });

  it('the check of the course that left answers AFTER the read that brought the new one: the answer is not the new course\'s — no seal for it, its own check page', async () => {
    const disk = await import('./doubles/expo-file-system');
    const [premiere, seconde] = [course(1), course(2)];
    const m = monde(premiere);
    const w = wire([logistics(m), custody(m)]);
    // Custody's answer to the first course's check is held on the road: it
    // reached custody (the check is recorded) and comes back late, as a slow
    // network brings it back. The act waits 15 s; the session is read every 20 s.
    const dessous = globalThis.fetch;
    let lacher: (() => void) | null = null;
    let retenue = false;
    (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit): Promise<Response> => {
      const reponse = await dessous(input, init);
      if (!retenue && new URL(input, 'http://sera.test').pathname === '/rider/verification') {
        retenue = true;
        await new Promise<void>((ok, non) => {
          lacher = ok;
          init?.signal?.addEventListener('abort', () => non(new DOMException('The operation was aborted.', 'AbortError')));
        });
      }
      return reponse;
    };
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    expect(s.shows('Vérifier le colis'), ecran(s)).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    await s.press('Oui', 2);
    await s.press('Oui', 1);
    await s.press('Oui', 0);
    await s.press('Envoyer la vérification');
    expect(m.verifiees.has(premiere.orderId), 'custody recorded the first course\'s check').toBe(true);
    expect(lacher as (() => void) | null, 'its answer is still on the road').not.toBeNull();

    // Séra takes the first course back and gives him another; the read lands before the answer.
    m.course = seconde;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    await s.settle();
    expect(s.shows(REPRISE), `the new course is on screen, with why the first left: ${ecran(s)}`).toBe(true);

    const l: () => void = lacher!;
    l();
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.texts().length, 'the tree survived the late answer').toBeGreaterThan(0);
    const sceaux = w.calls.filter((c) => c.path === '/rider/custody/begin').map((c) => c.body?.['orderId']);
    expect(sceaux, `no seal fired for the new course on the old course's check: ${ecran(s)}`).toEqual([]);
    expect(s.shows('Séra a refusé.'), ecran(s)).toBe(false);
    expect(s.canPress('Envoyer la vérification') || s.shows('Vérifier le colis'), `the new course's own check page: ${ecran(s)}`).toBe(true);
    const brut = disk.__files()['sera-act-memory.json'];
    const garde = brut === undefined ? undefined : (JSON.parse(brut) as Record<string, unknown>)['custody-act-memory.v1'] as { orderId?: string } | undefined;
    expect(garde?.orderId, 'the phone remembers no step for the new course').not.toBe(seconde.orderId);

    // The new course is still his to work: its own check, its own seal.
    await s.press('Fermer');
    await s.press('Oui', 2);
    await s.press('Oui', 1);
    await s.press('Oui', 0);
    await s.press('Envoyer la vérification');
    expect(m.gardien.get(seconde.orderId), `the new course reached its own seal: ${ecran(s)}`).toBe(`courier:${RIDER}`);
    s.unmount();
  });

  it('delivered, and another course in the same read before he pressed anything: « Livré. Merci. » above the new course until « Fermer »; the new one, taken back before its seal, is told by its own fact', async () => {
    const [premiere, seconde] = [course(5), course(6)];
    const m = monde(premiere);
    const { s } = await ouvrir(m);
    await s.press('Oui', 2);
    await s.press('Oui', 1);
    await s.press('Oui', 0);
    await s.press('Envoyer la vérification');
    await s.press('Confirmer le départ');
    await s.press('Je suis arrivé');
    await s.press("Continuer l'inspection");
    if (s.canPress('Continuer la remise')) await s.press('Continuer la remise');
    await s.type(DROP);
    await s.press('Valider le code');
    expect(s.shows('Livré. Merci.'), ecran(s)).toBe(true);

    m.course = seconde;
    m.partie = false;
    m.arrivee = false;
    m.preuve = false;
    await s.poll();
    expect(s.texts().length, 'the tree survived the poll').toBeGreaterThan(0);
    expect(s.shows('Livré. Merci.'), `his delivery is still said: ${ecran(s)}`).toBe(true);
    expect(s.shows('Vérifier le colis'), `above the new course: ${ecran(s)}`).toBe(true);
    expect(s.shows(REPRISE) || s.shows(FERMEE), 'one card, the one that is true').toBe(false);
    await s.press('Fermer');
    expect(s.shows('Livré. Merci.'), 'the card closed').toBe(false);
    expect(s.shows('Vérifier le colis'), ecran(s)).toBe(true);

    // The first course's end is not the second's: taken back at the stall, it says so.
    m.course = null;
    await s.poll();
    expect(s.shows(REPRISE), `the second course left before its seal: ${ecran(s)}`).toBe(true);
    expect(s.shows('Livré. Merci.') || s.shows(FERMEE), 'one card, the one that is true').toBe(false);
    s.unmount();
  });

  it('delivered, the course gone in one read and another one in the next: « Livré. Merci. » stays above it, and goes once the new parcel is in his hands, before he reaches her door', async () => {
    const [premiere, seconde] = [course(5), course(6)];
    const m = monde(premiere);
    const { s } = await ouvrir(m);
    const verifier = async (): Promise<void> => {
      await s.press('Oui', 2);
      await s.press('Oui', 1);
      await s.press('Oui', 0);
      await s.press('Envoyer la vérification');
      expect(s.canPress('Confirmer le départ'), ecran(s)).toBe(true);
    };
    await verifier();
    await s.press('Confirmer le départ');
    await s.press('Je suis arrivé');
    await s.press("Continuer l'inspection");
    if (s.canPress('Continuer la remise')) await s.press('Continuer la remise');
    await s.type(DROP);
    await s.press('Valider le code');
    m.course = null;
    await s.poll();
    expect(s.shows('Livré. Merci.'), ecran(s)).toBe(true);

    m.course = seconde;
    m.partie = false;
    m.arrivee = false;
    m.preuve = false;
    await s.poll();
    expect(s.shows('Vérifier le colis'), ecran(s)).toBe(true);
    expect(s.shows('Livré. Merci.') && s.canPress('Fermer'), `he has not closed it: ${ecran(s)}`).toBe(true);
    await s.poll(3);
    expect(s.shows('Livré. Merci.'), ecran(s)).toBe(true);

    await verifier();
    expect(m.gardien.get(seconde.orderId)).toBe(`courier:${RIDER}`);
    expect(s.shows('Livré. Merci.'), `never over the parcel he now holds: ${ecran(s)}`).toBe(false);
    await s.press('Confirmer le départ');
    await s.press('Je suis arrivé');
    await s.press("Continuer l'inspection");
    expect(s.shows('Livré. Merci.') || s.shows('Séra a confirmé la remise.'), ecran(s)).toBe(false);
    s.unmount();
  });

  it('delivered, then a new offer in the same read that Séra ended before he took it, and the read after it fails: « Livré. Merci. » above never hides the answer he is waiting for', async () => {
    const [premiere, seconde] = [course(5), course(6)];
    const m = monde(premiere);
    const { s } = await ouvrir(m);
    await s.press('Oui', 2);
    await s.press('Oui', 1);
    await s.press('Oui', 0);
    await s.press('Envoyer la vérification');
    await s.press('Confirmer le départ');
    await s.press('Je suis arrivé');
    await s.press("Continuer l'inspection");
    if (s.canPress('Continuer la remise')) await s.press('Continuer la remise');
    await s.type(DROP);
    await s.press('Valider le code');
    m.course = seconde;
    m.offreFinie = true;
    await s.poll();
    expect(s.shows('Livré. Merci.') && s.canPress('Accepter la course'), ecran(s)).toBe(true);

    m.lectureEnPanne = true;
    await s.press('Accepter la course');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows('Cette course est repartie dans la file.'), `his tap is answered: ${ecran(s)}`).toBe(true);
    expect(s.shows('Livré. Merci.'), ecran(s)).toBe(true);
    expect(s.canPress('Accepter la course'), `a way on stays pressable: ${ecran(s)}`).toBe(true);
    s.unmount();
  });

  it('control — a course closed with its parcel in his hands: « Séra a fermé cette course. » stays above the new course, even once he holds the new parcel; in a later read, the new course takes its place as before', async () => {
    const [premiere, seconde] = [course(1), course(2)];
    const m = monde(premiere);
    const { s } = await ouvrir(m);
    const verifier = async (): Promise<void> => {
      await s.press('Oui', 2);
      await s.press('Oui', 1);
      await s.press('Oui', 0);
      await s.press('Envoyer la vérification');
      expect(s.canPress('Confirmer le départ'), ecran(s)).toBe(true);
    };
    await verifier();
    m.course = seconde;
    await s.poll();
    expect(s.shows(FERMEE), ecran(s)).toBe(true);
    await verifier();
    expect(s.shows(FERMEE) && s.shows(AIDE), `the first parcel may still be with him: ${ecran(s)}`).toBe(true);

    m.course = null;
    await s.poll();
    expect(s.shows(FERMEE), ecran(s)).toBe(true);
    m.course = course(3);
    await s.poll();
    expect(s.shows('Vérifier le colis'), ecran(s)).toBe(true);
    expect(s.shows(FERMEE), ecran(s)).toBe(false);
    s.unmount();
  });

  it('control — a course this phone handed to the buyer, then a new course in the same read: no card, the new course', async () => {
    const [premiere, seconde] = [course(3), course(4)];
    const m = monde(premiere);
    const { s } = await ouvrir(m);
    await s.press('Oui', 2);
    await s.press('Oui', 1);
    await s.press('Oui', 0);
    await s.press('Envoyer la vérification');
    await s.press('Confirmer le départ');
    await s.press('Je suis arrivé');
    // Pack R33 « Arrivée chez la cliente », then R35 on a prepaid order.
    await s.press("Continuer l'inspection");
    if (s.canPress('Continuer la remise')) await s.press('Continuer la remise');
    await s.type(DROP);
    await s.press('Valider le code');
    expect(m.gardien.get(premiere.orderId)).toBe('customer');
    await s.press('Revenir en service');

    m.course = seconde;
    m.partie = false;
    m.arrivee = false;
    m.preuve = false;
    await s.poll();
    expect(s.texts().length, 'the tree survived the poll').toBeGreaterThan(0);
    expect(s.shows(REPRISE) || s.shows(FERMEE), `no card after his own delivery: ${ecran(s)}`).toBe(false);
    expect(s.shows('Vérifier le colis'), `the new course is on screen: ${ecran(s)}`).toBe(true);
    s.unmount();
  });
});
