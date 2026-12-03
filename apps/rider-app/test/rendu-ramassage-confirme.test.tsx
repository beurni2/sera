import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route, type Screen } from './rendu';
import { __resetFiles } from './doubles/expo-file-system';
import { __modeChargement } from './doubles/expo-audio';
import { freshCourse, logistiqueCourse } from './doubles/logistique-course';

/**
 * ═══ RENDU — THE STALL WAITS FOR THE SUPPLIER'S WORD, ON ANY LOGISTICS ═══
 *
 * Law 3: pickup verification → custody seal → custody begins, and the
 * supplier hands over before the rider verifies (§6.2, steps 1→3). The phone
 * presents the pickup code only once the session carries the supplier's
 * confirmation (`ramassageConfirmeAt`), whatever else the session carries —
 * the phone keeps this rule itself, on every logistics shape it can be served.
 * Until then the stall says « Séra attend encore l'accord du
 * fournisseur », the send stays pressable, and nothing about custody leaves
 * the phone; once the confirmation arrives the same tap sends.
 *
 * ⚠ THE TWO LOGISTICS SHAPES ARE CERTIFIED:
 *  · the older rider view (`git show 993e601:services/logistics-service/
 *    worker/logistics-do.ts`, :3050-3091 and the dispatch mint at :1660):
 *    the pickup code and the seal are minted at dispatch and ride every read,
 *    while `ramassageConfirmeAt` stays null until the supplier confirms;
 *  · today's, through `doubles/logistique-course.ts` (certified by
 *    logistics' `prise-en-charge.e2e.test.ts`): both codes only on an
 *    accepted course the supplier confirmed.
 * Custody answers as `rendu-prise`'s does. Only `globalThis.fetch` is faked;
 * nothing here claims anything about appearance.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const ORDER = 'ord-rendu-confirme';
const PICKUP = 'K7M-9PQ';
const SEAL = 'SC-4K7M-9PQR';

interface Ancienne {
  status: 'active_unacknowledged' | 'acknowledged';
  ramassageConfirmeAt: string | null;
}

/** The older rider view: codes minted at dispatch and carried on every read. */
function logistiqueAncienne(state: Ancienne): Route {
  return (path) => {
    if (path === '/rider/moi') {
      return {
        status: 200,
        json: {
          ok: true,
          rider: {
            riderId: 'rider-rendu', displayName: 'Boss', certified: true, privacyAckOk: true,
            shift: { status: 'on_shift' },
            assignment: {
              assignmentId: 'as-1', taskId: 'task-1', orderId: ORDER, status: state.status,
              ackDeadline: null, window: null,
              location: { landmark: 'La pharmacie du marché', directions: 'Après le carrefour', zone: 'Gounghin, Ouagadougou' },
              preuvePhotoRefs: [], repereAudioRef: null,
              codeRamassage: 'ABC-DEF',
              ramassageConfirmeAt: state.ramassageConfirmeAt,
              codeVerification: PICKUP,
              paymentMode: 'FULL_PREPAY',
              codeScelle: SEAL,
              codeScelleRetour: null,
            },
          },
        },
      };
    }
    if (path === '/rider/assignment/ack') {
      state.status = 'acknowledged';
      return { status: 200, json: { ok: true } };
    }
    return null;
  };
}

const custody: Route = (path) => {
  if (path === '/rider/verification') return { status: 200, json: { ok: true, kind: 'accepted', ledgerSeq: 1, chainValid: true } };
  if (path === '/rider/custody/begin') return { status: 200, json: { ok: true, status: 'custody_with_courier', chain: { task_id: 'task-1', package_id: 'pkg-1' } } };
  if (path === '/rider/transit/depart') return { status: 200, json: { ok: true, status: 'departed' } };
  return null;
};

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

async function aLEtal(routes: readonly Route[]) {
  const w = wire(routes);
  const s = await mountRider();
  await s.type(CODE);
  await s.press('Entrer');
  await s.press('Accepter la course');
  await s.press('Oui', 2);
  await s.press('Oui', 1);
  await s.press('Oui', 0);
  return { s, w };
}

const ecran = (s: Screen): string => JSON.stringify(s.texts());
const custodyActs = (w: ReturnType<typeof wire>) =>
  w.calls.filter((c) => c.path === '/rider/verification' || c.path === '/rider/custody/begin');

describe('the pickup code leaves the phone only after the supplier confirmed', () => {
  it('the session carries the codes but no confirmation: the waiting sentence, nothing sent, the send still there; once confirmed, the same tap sends and the road opens', async () => {
    const state: Ancienne = { status: 'active_unacknowledged', ramassageConfirmeAt: null };
    const { s, w } = await aLEtal([logistiqueAncienne(state), custody]);
    await s.press('Envoyer la vérification');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(custodyActs(w), `no custody act before the supplier confirms: ${ecran(s)}`).toEqual([]);
    expect(s.shows("Séra attend encore l'accord du fournisseur."), ecran(s)).toBe(true);
    expect(s.canPress('Envoyer la vérification'), 'the send stays reachable').toBe(true);
    expect(s.canPress('En route')).toBe(false);

    state.ramassageConfirmeAt = '2026-12-02T10:00:00.000Z';
    await s.poll();
    await s.press('Envoyer la vérification');
    const sent = w.calls.filter((c) => c.path === '/rider/verification');
    expect(sent, `after the confirmation the act goes out: ${ecran(s)}`).toHaveLength(1);
    expect(sent[0]?.body?.['presentedPickupCode']).toBe(PICKUP);
    expect(w.calls.some((c) => c.path === '/rider/custody/begin'), 'the seal follows the accepted check').toBe(true);
    expect(s.canPress('En route'), ecran(s)).toBe(true);
    s.unmount();
  });

  it('control — today’s session, codes and confirmation both present: the tap sends at once and the road opens', async () => {
    const state = freshCourse();
    state.ramassageConfirmeAt = '2026-12-02T10:00:00.000Z';
    state.codeVerification = PICKUP;
    state.codeScelle = SEAL;
    const { s, w } = await aLEtal([logistiqueCourse(state, ORDER), custody]);
    await s.press('Envoyer la vérification');
    const sent = w.calls.filter((c) => c.path === '/rider/verification');
    expect(sent, ecran(s)).toHaveLength(1);
    expect(sent[0]?.body?.['presentedPickupCode']).toBe(PICKUP);
    expect(s.canPress('En route'), ecran(s)).toBe(true);
    s.unmount();
  });
});
