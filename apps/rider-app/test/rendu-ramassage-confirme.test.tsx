import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route, type Screen } from './rendu';
import { __resetFiles } from './doubles/expo-file-system';
import { __modeChargement } from './doubles/expo-audio';
import { freshCourse, logistiqueCourse } from './doubles/logistique-course';
import { scelle, trajet } from './doubles/reponses-sera';

/**
 * ═══ RENDU — THE STALL WAITS FOR THE SUPPLIER'S WORD ═══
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
 * ⚠ TODAY'S SHAPE ONLY, through `doubles/logistique-course.ts` (certified by
 *  logistics' `prise-en-charge.e2e.test.ts`): both codes only on an accepted
 *  course the supplier confirmed. The older rider view, which carried the
 *  codes before the confirmation, is given by no release at or above the
 *  floors, so no walk is fed it: the app's own hold on the code until the
 *  confirmation (App.tsx, `codeVerification` read only once
 *  `ramassageConfirmeAt` is set) is not walked. The waiting road on today's
 *  shape is `rendu-prise`'s.
 * Custody answers as `rendu-prise`'s does. Only `globalThis.fetch` is faked;
 * nothing here claims anything about appearance.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const ORDER = 'ord-rendu-confirme';
const PICKUP = 'K7M-9PQ';
const SEAL = 'SC-4K7M-9PQR';

const custody: Route = (path) => {
  if (path === '/rider/verification') return { status: 200, json: { ok: true, kind: 'accepted', ledgerSeq: 1, chainValid: true } };
  if (path === '/rider/custody/begin') return scelle({ taskId: 'task-1', packageId: 'pkg-1' });
  if (path === '/rider/transit/depart') return trajet('departed');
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
  await s.press('Me connecter');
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
    expect(s.canPress('Confirmer le départ'), ecran(s)).toBe(true);
    s.unmount();
  });
});
