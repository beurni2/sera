import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route } from './rendu';
import { __resetFiles } from './doubles/expo-file-system';
import { __modeChargement } from './doubles/expo-audio';
import { freshCourse, logistiqueCourse } from './doubles/logistique-course';

/**
 * ═══ RENDU — A RIDER THE FOUNDER KEEPS AWAY FROM THIS SUPPLIER, AT THE STALL ═══
 *
 * Founder choice 10: the founder's list « this rider never carries for this
 * supplier ». A course given before he was put on it stays on his phone, but
 * custody refuses his check at the stall, or his seal, by name: `403
 * rider_excluded_for_supplier`. The phone has no sentence of its own for it,
 * and needs none: he reads « Séra a refusé. », then the one next step,
 * « Appelez Séra pour savoir quoi faire. ». Nothing says the parcel is his,
 * the road stays shut, and SOS is there.
 *
 * ⚠ CUSTODY ANSWERS AS THE REAL WORKERS DO:
 * `services/logistics-service/test/coursier-exclu-fournisseur.e2e.test.ts`
 * drives both shipped Workers and asserts this exact status and body on the
 * raw rider door, for the check and for the seal. The course, the codes and
 * the stall answer as in `rendu-course`. Only `globalThis.fetch` is faked;
 * nothing here claims anything about appearance.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const ORDER = 'ord-rendu-exclu';
const PICKUP = 'K7M-9PQ';
const SEAL = 'SC-4K7M-9PQR';
const REFUS = { status: 403, json: { ok: false, reason: 'rider_excluded_for_supplier' } };

const refuseLeControle: Route = (path) => {
  if (path === '/rider/verification') return REFUS;
  if (path === '/rider/custody/begin') return REFUS;
  return null;
};

const refuseLeSceau: Route = (path) => {
  if (path === '/rider/verification') return { status: 200, json: { ok: true, kind: 'accepted', ledgerSeq: 1, chainValid: true } };
  if (path === '/rider/custody/begin') return REFUS;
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

async function aLEtal(custody: Route) {
  const state = freshCourse();
  state.ramassageConfirmeAt = '2026-12-08T10:00:00.000Z';
  state.codeVerification = PICKUP;
  state.codeScelle = SEAL;
  const w = wire([logistiqueCourse(state, ORDER), custody]);
  const s = await mountRider();
  await s.type(CODE);
  await s.press('Me connecter');
  await s.press('Accepter la course');
  await s.press('Oui', 2);
  await s.press('Oui', 1);
  await s.press('Oui', 0);
  await s.press('Envoyer la vérification');
  for (let i = 0; i < 4; i += 1) await s.settle();
  return { s, w };
}

describe('a rider kept away from this supplier, at the stall', () => {
  it('his check refused by name: « Séra a refusé. », the next step said, nothing sealed, the road shut, SOS there', async () => {
    const { s, w } = await aLEtal(refuseLeControle);
    const ecran = JSON.stringify(s.texts());
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(w.calls.some((c) => c.path === '/rider/verification' && c.method === 'POST'), 'the check left the phone').toBe(true);
    expect(s.shows('Séra a refusé.'), ecran).toBe(true);
    expect(s.shows('Appelez Séra pour savoir quoi faire.'), `the next step is said: ${ecran}`).toBe(true);
    expect(s.shows('Colis sous votre garde.'), ecran).toBe(false);
    expect(w.calls.filter((c) => c.path === '/rider/custody/begin'), 'nothing is sealed after a refused check').toEqual([]);
    expect(s.canPress('Confirmer le départ'), 'the road stays shut').toBe(false);
    expect(s.canPress('SOS'), 'a way out').toBe(true);
    s.unmount();
  });

  it('his check accepted, his seal refused by name: « Séra a refusé. », the next step said, the road shut, SOS there', async () => {
    const { s, w } = await aLEtal(refuseLeSceau);
    const ecran = JSON.stringify(s.texts());
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(w.calls.some((c) => c.path === '/rider/custody/begin' && c.method === 'POST'), 'the seal left the phone by itself').toBe(true);
    expect(s.shows('Séra a refusé.'), ecran).toBe(true);
    expect(s.shows('Appelez Séra pour savoir quoi faire.'), `the next step is said: ${ecran}`).toBe(true);
    expect(s.shows('Colis sous votre garde.'), ecran).toBe(false);
    expect(s.canPress('Confirmer le départ'), 'the road stays shut').toBe(false);
    expect(s.canPress('SOS'), 'a way out of the act that fired by itself').toBe(true);
    s.unmount();
  });
});
