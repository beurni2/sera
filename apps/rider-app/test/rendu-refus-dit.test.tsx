import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route } from './rendu';
import { __resetFiles } from './doubles/expo-file-system';
import { __modeChargement } from './doubles/expo-audio';
import { freshCourse, logistiqueCourse } from './doubles/logistique-course';
import { scelle, trajet } from './doubles/reponses-sera';

/**
 * ═══ RENDU — A REFUSAL ALWAYS SAYS WHAT TO DO NEXT ═══
 *
 * When custody refuses an act by a name the screen has no sentence of its
 * own for, the rider reads « Séra a refusé. » and, under it, the one next
 * step: « Appelez Séra pour savoir quoi faire. » (§5: what-happens-next
 * always stated). The way out stays on screen.
 *
 * ⚠ CUSTODY ANSWERS AS `custody-do.ts` DOES: through the rider door, the
 * departure of a package whose current custodian is another hand is
 * `409 not_the_custodian` (:3200), written nowhere. A door bundle whose seal
 * is not the one registered at the seal is refused and committed,
 * `409 evidence_seal_mismatch` (custody-spine.ts:537-538, custody-do.ts:3314-
 * 3317). The check, the seal and the road answer as in `rendu-course`. Only
 * `globalThis.fetch` is faked; nothing here claims anything about appearance.
 *
 * The door's own card already says its way out (« Appelez Séra pour finir la
 * remise. »), so there the rider reads ONE call-Séra line, never two.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const ORDER = 'ord-rendu-refus-dit';
const PICKUP = 'K7M-9PQ';
const SEAL = 'SC-4K7M-9PQR';

const custody: Route = (path) => {
  if (path === '/rider/verification') return { status: 200, json: { ok: true, kind: 'accepted', ledgerSeq: 1, chainValid: true } };
  if (path === '/rider/custody/begin') return scelle({ taskId: 'task-1', packageId: 'pkg-1' });
  if (path === '/rider/transit/depart') return { status: 409, json: { ok: false, reason: 'not_the_custodian' } };
  return null;
};

/** The road answers; the door bundle is refused by its name. */
const custodyALaPorte: Route = (path) => {
  if (path === '/rider/verification') return { status: 200, json: { ok: true, kind: 'accepted', ledgerSeq: 1, chainValid: true } };
  if (path === '/rider/custody/begin') return scelle({ taskId: 'task-1', packageId: 'pkg-1' });
  if (path === '/rider/transit/depart') return trajet('departed');
  if (path === '/rider/transit/arrive') return trajet('arrived');
  if (path === '/rider/delivery/evidence') return { status: 409, json: { ok: false, reason: 'evidence_seal_mismatch' } };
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

describe('a refusal custody names says what to do next', () => {
  it('« En route » refused by a name the screen has no sentence for: « Séra a refusé. », then « Appelez Séra pour savoir quoi faire. », and SOS is there', async () => {
    const state = freshCourse();
    state.ramassageConfirmeAt = '2026-12-03T10:00:00.000Z';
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
    await s.press('Confirmer le départ');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(w.calls.some((c) => c.path === '/rider/transit/depart'), 'the act reached custody').toBe(true);
    const ecran = JSON.stringify(s.texts());
    expect(s.shows('Séra a refusé.'), ecran).toBe(true);
    expect(s.shows('Appelez Séra pour savoir quoi faire.'), `the next step is said: ${ecran}`).toBe(true);
    expect(s.canPress('SOS'), 'a way out').toBe(true);
    s.unmount();
  });

  it('the door bundle refused by name: « Séra a refusé. », then the card’s own way out — one call-Séra line, not two — and SOS is there', async () => {
    const state = freshCourse();
    state.ramassageConfirmeAt = '2026-12-03T10:00:00.000Z';
    state.codeVerification = PICKUP;
    state.codeScelle = SEAL;
    const w = wire([logistiqueCourse(state, ORDER), custodyALaPorte]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    await s.press('Accepter la course');
    await s.press('Oui', 2);
    await s.press('Oui', 1);
    await s.press('Oui', 0);
    await s.press('Envoyer la vérification');
    await s.press('Confirmer le départ');
    await s.press('Je suis arrivé');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(w.calls.some((c) => c.path === '/rider/delivery/evidence'), 'the bundle reached custody').toBe(true);
    const ecran = JSON.stringify(s.texts());
    expect(s.shows('Séra a refusé.'), ecran).toBe(true);
    expect(s.shows("Séra n'a pas pu enregistrer la preuve. Gardez le colis et appelez Séra pour finir la remise."), `the card's own way out: ${ecran}`).toBe(true);
    expect(s.texts().filter((t) => /appelez séra/i.test(t)), `one call-Séra line: ${ecran}`).toHaveLength(1);
    expect(s.canPress('SOS'), 'a way out').toBe(true);
    // Pack R34: a read of Séra, which sends no act.
    expect(s.canPress('Actualiser'), `a read is offered: ${ecran}`).toBe(true);
    const avant = w.calls.length;
    await s.press('Actualiser');
    expect(w.calls.slice(avant).map((c) => c.path), 'only his session is read').toEqual(['/rider/moi']);
    s.unmount();
  });
});
