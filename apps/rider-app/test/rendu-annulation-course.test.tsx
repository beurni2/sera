import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route, type Screen } from './rendu';
import { __resetFiles } from './doubles/expo-file-system';
import { __modeChargement } from './doubles/expo-audio';
import { freshCourse, logistiqueCourse, type CourseState } from './doubles/logistique-course';
import { moi } from './doubles/reponses-sera';

/**
 * ═══ RENDU — THE ORDER IS CANCELLED WHILE THE COURSE IS ON HIS PHONE ═══
 *
 * Shop+ cancels an order no rider has sealed: logistics ends its course with
 * no return to the queue and frees him. On his phone the course leaves, and
 * he is told in the words the app already has — never a blank screen, never
 * a button that does nothing, and he is back in service with nothing to do.
 * Two moments: the course still OFFERED when he taps « Accepter la course »,
 * and a course he ACCEPTED, before any check at the stall, when his phone
 * next reads his session.
 *
 * These walks mount the REAL app and press the REAL controls; only
 * `globalThis.fetch` and the native doubles are faked.
 *
 * ⚠ THE STAND-IN: `logistiqueCourse` (certified by its own e2e), and once the
 * cancel has landed, what the Worker serves for a course the cancel ended —
 * certified on the real Worker: for the offer by
 * `services/logistics-service/test/annulee-en-attente.e2e.test.ts` (his
 * session carries no course, and his accept of the ended offer answers 409
 * `{ ok: false, reason: 'not_active', anchored: false }`), for the accepted
 * course by `reprendre.e2e.test.ts` and `retirer-scelle.e2e.test.ts` (his
 * session carries no course).
 *
 * Its bound, like every double here: nothing about appearance.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const ORDER = 'ord-annulee-1';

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

interface Monde { annulee: boolean; lectureEnPanne?: boolean }

function logistics(st: CourseState, m: Monde): Route {
  const course = logistiqueCourse(st, ORDER);
  return (path, body) => {
    // Logistics' own read names no 5xx; a read that fails is the platform's
    // 5xx with no reason of the door's (the harness leaves those to the network).
    if (m.lectureEnPanne === true && path === '/rider/moi') return { status: 503, json: { ok: false } };
    if (m.annulee && path === '/rider/moi') return moi({ shift: st.shift, assignment: null });
    if (m.annulee && path === '/rider/assignment/ack') return { status: 409, json: { ok: false, reason: 'not_active', anchored: false } };
    return course(path, body);
  };
}

const ecran = (s: Screen): string => JSON.stringify(s.texts());
const FILE = 'Cette course est repartie dans la file.';
const RIDER_ACTS = ['/rider/verification', '/rider/custody/begin', '/rider/transit/depart', '/rider/transit/arrive', '/rider/delivery/evidence', '/rider/door/inspection', '/rider/delivery/drop'];

describe('the order is cancelled while its course is on his phone', () => {
  it('an offer: the cancel lands, he taps « Accepter la course »: he is told, the course leaves, and he is back in service', async () => {
    const st = freshCourse();
    const m: Monde = { annulee: false };
    const w = wire([logistics(st, m)]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    expect(s.canPress('Accepter la course'), ecran(s)).toBe(true);

    m.annulee = true;
    await s.press('Accepter la course');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(s.shows('Accepter la course'), `the ended offer is not offered again: ${ecran(s)}`).toBe(false);
    expect(s.shows('Séra a repris cette course.'), ecran(s)).toBe(true);
    // The card says what is true; the queue sentence, untrue here, has gone.
    expect(s.shows(FILE), `no « back in the queue » once the card shows: ${ecran(s)}`).toBe(false);
    expect(s.shows('En ligne'), `still in service: ${ecran(s)}`).toBe(true);
    // R15: the one way on is a fresh read; once it lands the card is done.
    expect(s.canPress('Actualiser'), ecran(s)).toBe(true);
    expect(s.shows('Fermer'), ecran(s)).toBe(false);
    await s.press('Actualiser');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows('Séra a repris cette course.'), ecran(s)).toBe(false);
    expect(s.shows(FILE), ecran(s)).toBe(false);
    expect(s.shows('En ligne'), ecran(s)).toBe(true);
    expect(w.calls.filter((c) => c.path === '/rider/assignment/ack')).toHaveLength(1);
    expect(w.calls.some((c) => RIDER_ACTS.includes(c.path)), 'nothing is ever sent to custody').toBe(false);
    s.unmount();
  }, 30_000);

  it('an offer, his « Accepter la course » refused, and the read of his session after it fails: the refusal\'s sentence stays, the tree survives, and a way on stays pressable', async () => {
    const st = freshCourse();
    const m: Monde = { annulee: false };
    const w = wire([logistics(st, m)]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    expect(s.canPress('Accepter la course'), ecran(s)).toBe(true);

    m.annulee = true;
    m.lectureEnPanne = true;
    await s.press('Accepter la course');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(w.calls.filter((c) => c.path === '/rider/moi').length, 'his session was asked again').toBeGreaterThan(1);
    // No new session, so no card: the refusal's own sentence is what he has.
    expect(s.shows(FILE), ecran(s)).toBe(true);
    expect(s.shows('Séra a repris cette course.'), ecran(s)).toBe(false);
    // His read failed, so the offer is still what Séra last said: « Accepter » is still the way on.
    expect(s.canPress('Accepter la course'), `a way on stays pressable: ${ecran(s)}`).toBe(true);
    expect(w.calls.some((c) => RIDER_ACTS.includes(c.path)), 'nothing is ever sent to custody').toBe(false);
    s.unmount();
  }, 30_000);

  it('an accepted course, before any check at the stall: the cancel lands, his phone reads his session: he is told, the course leaves, and he is back in service', async () => {
    const st = freshCourse();
    const m: Monde = { annulee: false };
    const w = wire([logistics(st, m)]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    await s.press('Accepter la course');
    // R16: the accepted course shows the way to the pickup first.
    expect(s.shows('Aller au ramassage'), ecran(s)).toBe(true);

    m.annulee = true;
    await s.poll();
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.texts().length, 'the tree survived the read').toBeGreaterThan(0);
    expect(s.shows('Aller au ramassage'), `the course left his screen: ${ecran(s)}`).toBe(false);
    expect(s.shows('Continuer le ramassage'), ecran(s)).toBe(false);
    expect(s.shows('Séra a repris cette course.'), ecran(s)).toBe(true);
    expect(s.shows('En ligne'), `still in service: ${ecran(s)}`).toBe(true);
    expect(s.canPress('Actualiser'), ecran(s)).toBe(true);
    await s.press('Actualiser');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows('Séra a repris cette course.'), ecran(s)).toBe(false);
    expect(s.shows('En ligne'), ecran(s)).toBe(true);
    expect(w.calls.some((c) => RIDER_ACTS.includes(c.path)), 'nothing is ever sent to custody').toBe(false);
    s.unmount();
  }, 30_000);
});
