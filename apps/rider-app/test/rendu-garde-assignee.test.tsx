import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route } from './rendu';
import { __resetFiles } from './doubles/expo-file-system';
import { __modeChargement } from './doubles/expo-audio';
import { freshCourse, logistiqueCourse, type CourseState } from './doubles/logistique-course';
import { moi } from './doubles/reponses-sera';

/**
 * ═══ RENDU-RÉEL — the course is taken back while the rider stands at the stall ═══
 *
 * The founder retires the order from his console after the supplier confirmed.
 * The rider's phone has not polled since, so the stall screen still holds the
 * codes. He answers the three checks and taps « Envoyer la vérification »:
 * the screen must say Séra refused, never « Colis sous votre garde. », never
 * open the road, and the next poll must free him.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const ORDER = 'ord-rendu-garde';
const PICKUP = 'K7M-9PQ';
const SEAL = 'SC-4K7M-9PQR';

/**
 * Custody's answer to a pickup act once the course is no longer the rider's.
 * ⚠ COPIED FROM THE REAL WORKERS, not written from memory:
 * `services/logistics-service/test/garde-assignee.e2e.test.ts` drives both
 * shipped Workers through « Retirer » and asserts this exact status and body
 * on the raw rider door.
 */
const VERIF_APRES_RETRAIT = { status: 403, json: { ok: false, reason: 'rider_not_assigned' } };
const SCEAU_APRES_RETRAIT = { status: 403, json: { ok: false, reason: 'rider_not_assigned' } };

interface Etat { retire: boolean }

/** The certified course stand-in until « Retirer »; then the rider has no course, as `/rider/moi` says it. */
function logistics(course: CourseState, etat: Etat): Route {
  const avecCourse = logistiqueCourse(course, ORDER);
  return (path, body) => {
    if (path === '/rider/moi' && etat.retire) {
      return moi({
        riderId: 'rider-rendu',
        assignment: null,
      });
    }
    return avecCourse(path, body);
  };
}

/** Custody is only reached after « Retirer » in this walk; any earlier call answers 404 and is recorded. */
function custody(etat: Etat): Route {
  return (path) => {
    if (!etat.retire) return null;
    if (path === '/rider/verification') return VERIF_APRES_RETRAIT;
    if (path === '/rider/custody/begin') return SCEAU_APRES_RETRAIT;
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

describe('the course is taken back while the rider stands at the stall', () => {
  it('his check is refused by name, nothing is sealed, the road stays shut, and the next poll frees him', async () => {
    const course = freshCourse();
    course.ramassageConfirmeAt = '2026-12-01T10:00:00.000Z';
    course.codeVerification = PICKUP;
    course.codeScelle = SEAL;
    const etat: Etat = { retire: false };
    const w = wire([logistics(course, etat), custody(etat)]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    await s.press('Accepter la course');
    await s.press('Oui', 2);
    await s.press('Oui', 1);
    await s.press('Oui', 0);

    // The founder retires the order; the phone has not polled since.
    etat.retire = true;
    await s.press('Envoyer la vérification');
    await s.settle();

    expect(s.texts().length, 'the tree unmounted').toBeGreaterThan(0);
    expect(w.calls.some((c) => c.path === '/rider/verification' && c.method === 'POST'), 'the check never left the phone').toBe(true);
    expect(s.shows('Colis sous votre garde.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(false);
    expect(w.calls.filter((c) => c.path === '/rider/custody/begin'), 'nothing is sealed after a refused check').toEqual([]);
    expect(s.canPress('Confirmer le départ'), 'the road stays shut').toBe(false);
    expect(s.shows('Séra a refusé.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);

    await s.poll();
    // R15: the course taken back is said, with one way on — a fresh read.
    expect(s.shows('Course non disponible'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('Séra a repris cette course.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.canPress('Envoyer la vérification'), 'the stall is gone with the course').toBe(false);
    await s.press('Actualiser');
    await s.settle();
    expect(s.shows("En attente d'une course"), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
  });
});
