import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route, type Screen } from './rendu';
import { __resetFiles } from './doubles/expo-file-system';
import { __modeChargement } from './doubles/expo-audio';
import { freshCourse, logistiqueCourse, type CourseState } from './doubles/logistique-course';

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

interface Monde { annulee: boolean }

function logistics(st: CourseState, m: Monde): Route {
  const course = logistiqueCourse(st, ORDER);
  return (path, body) => {
    if (m.annulee && path === '/rider/moi') {
      const r = course(path, body)!;
      const rider = { ...(r.json['rider'] as Record<string, unknown>), assignment: null };
      return { status: 200, json: { ...r.json, rider } };
    }
    if (m.annulee && path === '/rider/assignment/ack') return { status: 409, json: { ok: false, reason: 'not_active', anchored: false } };
    return course(path, body);
  };
}

const ecran = (s: Screen): string => JSON.stringify(s.texts());
const RIDER_ACTS = ['/rider/verification', '/rider/custody/begin', '/rider/transit/depart', '/rider/transit/arrive', '/rider/delivery/evidence', '/rider/door/inspection', '/rider/delivery/drop'];

describe('the order is cancelled while its course is on his phone', () => {
  it('an offer: the cancel lands, he taps « Accepter la course »: he is told, the course leaves, and he is back in service', async () => {
    const st = freshCourse();
    const m: Monde = { annulee: false };
    const w = wire([logistics(st, m)]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Entrer');
    expect(s.canPress('Accepter la course'), ecran(s)).toBe(true);

    m.annulee = true;
    await s.press('Accepter la course');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(s.shows('Accepter la course'), `the ended offer is not offered again: ${ecran(s)}`).toBe(false);
    expect(s.shows('Séra a repris cette course.'), ecran(s)).toBe(true);
    expect(s.shows('En ligne'), `still in service: ${ecran(s)}`).toBe(true);
    expect(s.canPress('Fermer'), ecran(s)).toBe(true);
    await s.press('Fermer');
    expect(s.shows('Séra a repris cette course.'), ecran(s)).toBe(false);
    expect(s.shows('En ligne'), ecran(s)).toBe(true);
    expect(w.calls.filter((c) => c.path === '/rider/assignment/ack')).toHaveLength(1);
    expect(w.calls.some((c) => RIDER_ACTS.includes(c.path)), 'nothing is ever sent to custody').toBe(false);
    s.unmount();
  }, 30_000);

  it('an accepted course, before any check at the stall: the cancel lands, his phone reads his session: he is told, the course leaves, and he is back in service', async () => {
    const st = freshCourse();
    const m: Monde = { annulee: false };
    const w = wire([logistics(st, m)]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Entrer');
    await s.press('Accepter la course');
    expect(s.shows('Course acceptée'), ecran(s)).toBe(true);

    m.annulee = true;
    await s.poll();
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.texts().length, 'the tree survived the read').toBeGreaterThan(0);
    expect(s.shows('Course acceptée'), `the course left his screen: ${ecran(s)}`).toBe(false);
    expect(s.shows('Séra a repris cette course.'), ecran(s)).toBe(true);
    expect(s.shows('En ligne'), `still in service: ${ecran(s)}`).toBe(true);
    expect(s.canPress('Fermer'), ecran(s)).toBe(true);
    await s.press('Fermer');
    expect(s.shows('Séra a repris cette course.'), ecran(s)).toBe(false);
    expect(s.shows('En ligne'), ecran(s)).toBe(true);
    expect(w.calls.some((c) => RIDER_ACTS.includes(c.path)), 'nothing is ever sent to custody').toBe(false);
    s.unmount();
  }, 30_000);
});
