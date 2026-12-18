import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route, type Screen, type Wire } from './rendu';
import { __resetFiles } from './doubles/expo-file-system';
import { __modeChargement } from './doubles/expo-audio';
import { freshCourse, logistiqueCourse } from './doubles/logistique-course';
import { fenetreOuverte, scelle, trajet } from './doubles/reponses-sera';

/**
 * ═══ RENDU — AT A PAY-AT-DOOR, HER ACCORD COMES BEFORE THE MONEY REASONS ═══
 *
 * On a pay-at-door order the provider's confirmation of her payment counts
 * only once her accord is on file. So before « La cliente est d'accord », the
 * rider's « Un souci ? » offers the reasons that do not touch her payment;
 * « Argent pas prêt » and « Panne du paiement » appear once her accord is
 * held — and choosing one opens the window, with « Le temps est passé »
 * within reach. A prepaid order never offers them: nothing is owed at her
 * door. The four questions: the tree survives each tap, the primary action is
 * there and wired, and the rider reaches the next step.
 *
 * These walks mount the REAL app and press the REAL controls; only
 * `globalThis.fetch` and the native doubles are faked.
 *
 * ⚠ THE STAND-INS ARE NO KINDER THAN THE REAL SERVICES (Execution Contract §3):
 * `/rider/moi` is `logistiqueCourse` (certified by its own e2e) with the
 * fields the Worker adds; custody answers the road as `custody-do.ts` does,
 * her accord `{ ok, kind: 'accepted' }` and a refusal at the door
 * `{ ok, kind: 'window_opened', outcome }` with the ladder's canon outcome
 * (`rendu-porte-sait` answers the same).
 *
 * Its bound, like every double here: nothing about appearance.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const PREPAID = 'FULL_PREPAY';
const PORTE = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR';
const WINDOW_END = '2026-12-06T09:15:00.000Z';
const ARGENT = 'Argent pas prêt';
const PANNE = 'Panne du paiement';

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

function course(order: string, mode: string): Route {
  const st = freshCourse();
  st.ramassageConfirmeAt = '2026-12-06T08:00:00.000Z';
  st.codeVerification = 'K7M-9PQ';
  st.codeScelle = 'SC-4K7M-9PQR';
  const inner = logistiqueCourse(st, order);
  return (path, body) => {
    const r = inner(path, body);
    if (r !== null && path === '/rider/moi') {
      const a = (r.json['rider'] as { assignment: Record<string, unknown> }).assignment;
      Object.assign(a, { paymentMode: mode, chaine: { taskId: `task-${order}`, packageId: `pkg-${order}` }, passage: 1 });
    }
    return r;
  };
}

function custody(): Route {
  const r = (status: number, json: Record<string, unknown>) => ({ status, json });
  return (path, body) => {
    const o = String(body?.['orderId'] ?? (body?.['bundle'] as Record<string, unknown> | undefined)?.['orderId'] ?? '');
    if (path === '/rider/verification') return r(200, { ok: true, kind: 'accepted', ledgerSeq: 1, chainValid: true });
    if (path === '/rider/custody/begin') return scelle({ taskId: `task-${o}`, packageId: `pkg-${o}` });
    if (path === '/rider/transit/depart') return trajet('departed');
    if (path === '/rider/transit/arrive') return trajet('arrived');
    if (path === '/rider/delivery/evidence') return r(200, { ok: true, status: 'evidence_recorded' });
    if (path === '/rider/door/inspection') return r(200, { ok: true, kind: 'accepted' });
    if (path === '/rider/door/refusal') {
      const reason = String(body?.['reasonCode']);
      return fenetreOuverte({ taskId: `task-${o}`, orderId: o, family: 'retry', reasonCode: reason, faultClass: reason === 'provider_failure' ? 'payment_provider' : 'buyer', number: 1, windowExpiresAt: WINDOW_END });
    }
    return null;
  };
}

async function aLaPorte(s: Screen): Promise<void> {
  await s.type(CODE);
  await s.press('Me connecter');
  await s.press('Accepter la course');
  for (let i = 2; i >= 0; i -= 1) await s.press('Oui', i);
  await s.press('Envoyer la vérification');
  for (let i = 0; i < 4; i += 1) await s.settle();
  await s.press('Confirmer le départ');
  await s.press('Je suis arrivé');
  for (let i = 0; i < 4; i += 1) await s.settle();
  // Pack R33 « Arrivée chez la cliente », then R35 on a prepaid order.
  await s.press("Continuer l'inspection");
  if (s.canPress('Continuer la remise')) await s.press('Continuer la remise');
}
const refus = (w: Wire) => w.calls.filter((c) => c.path === '/rider/door/refusal').map((c) => c.body?.['reasonCode']);
const ecran = (s: Screen): string => JSON.stringify(s.texts());

describe('the reasons a rider can give at the door', () => {
  it('pay-at-door: before her accord no money reason is offered; once it is held, « Argent pas prêt » opens the window', async () => {
    const w = wire([course('ord-porte', PORTE), custody()]);
    const s = await mountRider();
    await aLaPorte(s);
    expect(s.canPress('Enregistrer son accord'), ecran(s)).toBe(true);

    await s.press('Un souci ?');
    expect(s.shows('Quel est le blocage ?'), ecran(s)).toBe(true);
    expect(s.canPress('Cliente absente'), ecran(s)).toBe(true);
    expect(s.shows(ARGENT) || s.shows(PANNE), `no money reason before her accord: ${ecran(s)}`).toBe(false);
    await s.press('Retour');

    await s.press('Enregistrer son accord');
    expect(s.shows('Code de remise'), ecran(s)).toBe(true);
    await s.press('Un souci ?');
    expect(s.canPress(ARGENT) && s.canPress(PANNE), ecran(s)).toBe(true);
    await s.press(ARGENT);
    await s.press('Enregistrer la situation');
    expect(refus(w)).toEqual(['insufficient_balance']);
    expect(s.canPress('Vérifier la fin du délai'), ecran(s)).toBe(true);
    s.unmount();
  }, 30_000);

  it('control — prepaid: no money reason is ever offered, and « Cliente absente » opens the window', async () => {
    const w = wire([course('ord-prepaye', PREPAID), custody()]);
    const s = await mountRider();
    await aLaPorte(s);
    await s.press('Un souci ?');
    expect(s.shows(ARGENT) || s.shows(PANNE), ecran(s)).toBe(false);
    await s.press('Cliente absente');
    await s.press('Enregistrer la situation');
    expect(refus(w)).toEqual(['honest_absence']);
    expect(s.canPress('Vérifier la fin du délai'), ecran(s)).toBe(true);
    s.unmount();
  }, 30_000);
});
