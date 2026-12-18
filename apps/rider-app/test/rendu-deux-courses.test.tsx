import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route, type Screen, type Wire } from './rendu';
import { __resetFiles } from './doubles/expo-file-system';
import { __modeChargement } from './doubles/expo-audio';
import { freshCourse, logistiqueCourse, type CourseState } from './doubles/logistique-course';
import { moi, scelle, trajet } from './doubles/reponses-sera';

/**
 * ═══ RENDU — TWO COURSES IN A ROW ON ONE PHONE: THE SECOND STARTS EMPTY ═══
 *
 * What the rider answered on one course belongs to that course: the three
 * checks at the stall and the buyer's answer at the door. The next course —
 * another order, or the same order given to him again — opens with the
 * checklist unanswered and the door not yet asked, so nothing he said for the
 * last parcel is sent for this one, and nothing he said there blocks it:
 *  · a « Non » at the stall, then a new course: « Envoyer la vérification »
 *    waits for this course's three answers;
 *  · the buyer refused, the parcel went home, then a new course: once its
 *    check is accepted the seal goes and « En route » opens;
 *  · a pay-at-door delivery, then another pay-at-door course: at that door
 *    « La cliente est d'accord » is asked again;
 *  · the same order taken back and given to him again: the checklist is
 *    empty again.
 * The saved stage of each course (batch 20) stays its own: these walks only
 * read what the screen offers.
 *
 * These walks mount the REAL app and press the REAL controls; only
 * `globalThis.fetch` and the native doubles are faked.
 *
 * ⚠ THE STAND-INS ARE NO KINDER THAN THE REAL SERVICES (Execution Contract §3):
 *  · `/rider/moi` is `logistiqueCourse`, certified by its own e2e; the
 *    fields it does not carry are added as the Worker serves them
 *    (`paymentMode`, `chaine`, the return codes once the return opened and
 *    the supplier confirmed); a course the book no longer gives him is
 *    `assignment: null`;
 *  · custody answers each act as `custody-do.ts` does, per order: a check
 *    with a « Non » is `{ ok, kind: 'refused' }`, an all-« Oui » check is
 *    accepted; the seal needs an accepted check; evidence needs the arrival;
 *    her accord `{ ok, kind: 'accepted' }`, her valid refusal
 *    `{ ok, kind: 'valid_rejection' }`; the return opens only on a valid
 *    refusal (`return_opened`) and is handed back only once open
 *    (`returned_to_supplier`); on a pay-at-door order her code is refused
 *    `inspection_not_accepted` without her accord and
 *    `door_payment_not_confirmed` until the provider's confirmation, which
 *    no rider act can give (the test sets it, as Shop+ would).
 *
 * Its bound, like every double here: nothing about appearance.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const PICKUP = 'K7M-9PQ';
const SEAL = 'SC-4K7M-9PQR';
const PREPAID = 'FULL_PREPAY';
const PORTE = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR';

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

/** A course whose supplier already confirmed: codes on the read once he accepts. */
function confirmee(): CourseState {
  const st = freshCourse();
  st.ramassageConfirmeAt = '2026-12-06T08:00:00.000Z';
  st.codeVerification = PICKUP;
  st.codeScelle = SEAL;
  return st;
}

/** One course as logistics serves it, with the fields its read adds; `extra` is read live. */
function course(state: CourseState, order: string, extra: Record<string, unknown>): Route {
  const inner = logistiqueCourse(state, order);
  return (path, body) => {
    const r = inner(path, body);
    if (r !== null && path === '/rider/moi') {
      const a = (r.json['rider'] as { assignment: Record<string, unknown> }).assignment;
      Object.assign(a, { chaine: { taskId: `task-${order}`, packageId: `pkg-${order}` }, ...extra });
    }
    return r;
  };
}

/** No course for him: the book no longer gives him one. */
const aucune: Route = (path) =>
  path === '/rider/moi'
    ? moi({ riderId: 'rider-rendu', assignment: null })
    : null;

interface Dossier { verifiee: boolean; tenu: boolean; arrive: boolean; accord: boolean; refusValide: boolean; retourOuvert: boolean; rendu: boolean; paye: boolean; livre: boolean }
function custody(modeDe: (order: string) => string, dossiers: Map<string, Dossier>): Route {
  const dossier = (o: string): Dossier => {
    let d = dossiers.get(o);
    if (d === undefined) {
      d = { verifiee: false, tenu: false, arrive: false, accord: false, refusValide: false, retourOuvert: false, rendu: false, paye: false, livre: false };
      dossiers.set(o, d);
    }
    return d;
  };
  const r = (status: number, json: Record<string, unknown>) => ({ status, json });
  return (path, body) => {
    const bundle = body?.['bundle'] as Record<string, unknown> | undefined;
    const o = String(body?.['orderId'] ?? bundle?.['orderId'] ?? '');
    const d = dossier(o);
    if (path === '/rider/verification') {
      const reponses = Object.values((body?.['checkResults'] ?? {}) as Record<string, boolean>);
      if (reponses.some((v) => v !== true)) return r(200, { ok: true, kind: 'refused', ledgerSeq: 1, chainValid: true });
      d.verifiee = true;
      return r(200, { ok: true, kind: 'accepted', ledgerSeq: 1, chainValid: true });
    }
    if (path === '/rider/custody/begin') {
      if (!d.verifiee) return r(409, { ok: false, reason: 'verification_not_accepted' });
      d.tenu = true;
      return scelle({ taskId: `task-${o}`, packageId: `pkg-${o}` });
    }
    if (path === '/rider/transit/depart') return d.tenu ? trajet('departed') : r(409, { ok: false, reason: 'custody_not_with_courier' });
    if (path === '/rider/transit/arrive') {
      if (!d.tenu) return r(409, { ok: false, reason: 'custody_not_with_courier' });
      d.arrive = true;
      return trajet('arrived');
    }
    if (path === '/rider/delivery/evidence') return d.arrive ? r(200, { ok: true, status: 'evidence_recorded' }) : r(409, { ok: false, reason: 'not_arrived' });
    if (path === '/rider/door/inspection') {
      if (!d.arrive) return r(409, { ok: false, reason: 'not_arrived' });
      if (body?.['buyerAccepts'] === true) {
        d.accord = true;
        return r(200, { ok: true, kind: 'accepted' });
      }
      d.refusValide = true;
      return r(200, { ok: true, kind: 'valid_rejection', faultClass: 'seller' });
    }
    if (path === '/rider/return/open') {
      if (!d.refusValide) return r(409, { ok: false, reason: 'no_valid_rejection' });
      d.retourOuvert = true;
      return r(200, { ok: true, kind: 'return_opened' });
    }
    if (path === '/rider/return/handover') {
      if (!d.retourOuvert) return r(409, { ok: false, reason: 'return_not_open' });
      d.rendu = true;
      d.tenu = false;
      return r(200, { ok: true, kind: 'returned_to_supplier' });
    }
    if (path === '/rider/delivery/drop') {
      if (d.refusValide) return r(409, { ok: false, reason: 'return_in_progress' });
      if (modeDe(o) === PORTE) {
        if (!d.accord) return r(409, { ok: false, reason: 'inspection_not_accepted' });
        if (!d.paye) return r(409, { ok: false, reason: 'door_payment_not_confirmed' });
      }
      if (body?.['dropCode'] !== `DROP-${o}`) return r(409, { ok: false, reason: 'drop_code_refused' });
      d.livre = true;
      d.tenu = false;
      return r(200, { ok: true, status: 'custody_with_customer' });
    }
    return null;
  };
}

async function entrer(s: Screen): Promise<void> {
  await s.type(CODE);
  await s.press('Me connecter');
}
async function repondre(s: Screen, reponses: readonly ('Oui' | 'Non')[] = ['Oui', 'Oui', 'Oui']): Promise<void> {
  // Bottom up, so each « Oui »/« Non » index still names its own question.
  for (let i = 2; i >= 0; i -= 1) await s.press(reponses[i]!, i);
}
async function jusquALaPorte(s: Screen): Promise<void> {
  await s.press('Accepter la course');
  await repondre(s);
  await s.press('Envoyer la vérification');
  for (let i = 0; i < 4; i += 1) await s.settle();
  await s.press('Confirmer le départ');
  await s.press('Je suis arrivé');
  for (let i = 0; i < 4; i += 1) await s.settle();
  // Pack R33 « Arrivée chez la cliente », then R35 on a prepaid order.
  await s.press("Continuer l'inspection");
  if (s.canPress('Continuer la remise')) await s.press('Continuer la remise');
}
const pour = (w: Wire, order: string, path: string) => w.calls.filter((c) => c.path === path && JSON.stringify(c.body ?? {}).includes(order));
const ecran = (s: Screen): string => JSON.stringify(s.texts());

describe('two courses in a row on one phone', () => {
  it('a « Non » at the stall, then a new course: « Envoyer la vérification » waits for this course\'s three answers', async () => {
    let cur: 'A' | 'B' | null = 'A';
    const routes = { A: course(confirmee(), 'ord-A', { paymentMode: PREPAID }), B: course(confirmee(), 'ord-B', { paymentMode: PREPAID }) };
    const w = wire([(p, b) => (cur === null ? aucune(p, b) : routes[cur](p, b)), custody(() => PREPAID, new Map())]);
    const s = await mountRider();
    await entrer(s);
    await s.press('Accepter la course');
    await repondre(s, ['Non', 'Oui', 'Oui']);
    await s.press('Envoyer la vérification');
    for (let i = 0; i < 4; i += 1) await s.settle();
    cur = null;
    await s.poll();
    cur = 'B';
    await s.poll();

    await s.press('Accepter la course');
    expect(s.canPress('Envoyer la vérification'), `B's checklist starts unanswered: ${ecran(s)}`).toBe(false);
    await repondre(s);
    expect(s.canPress('Envoyer la vérification'), ecran(s)).toBe(true);
    await s.press('Envoyer la vérification');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(pour(w, 'ord-B', '/rider/verification').map((c) => c.body?.['checkResults'])).toEqual([{ produit_conforme: true, quantite_complete: true, emballage_intact: true }]);
    expect(s.canPress('Confirmer le départ'), ecran(s)).toBe(true);
    s.unmount();
  }, 30_000);

  it('the buyer refused and the parcel went home, then a new course: its check accepted, the seal goes and « En route » opens', async () => {
    let cur: 'A' | 'B' | null = 'A';
    // Course A carries no voice note from her (`repereAudioRef` null, as the Worker gives a brief without one).
    const retourA: Record<string, unknown> = { paymentMode: PREPAID, repereAudioRef: null, codeRetour: null, retourConfirmeAt: null, codeRetourFournisseur: null, passage: 1 };
    const routes = { A: course(confirmee(), 'ord-A', retourA), B: course(confirmee(), 'ord-B', { paymentMode: PREPAID }) };
    const w = wire([(p, b) => (cur === null ? aucune(p, b) : routes[cur](p, b)), custody(() => PREPAID, new Map())]);
    const s = await mountRider();
    await entrer(s);
    await jusquALaPorte(s);
    await s.press('La cliente refuse le colis');
    await s.press('Oui, intact');
    await s.press('Enregistrer le constat');
    await s.press('Enregistrer le retour');
    Object.assign(retourA, { codeRetour: 'RTR-K7M', codeRetourFournisseur: 'F2N-8QW', retourConfirmeAt: '2026-12-06T09:00:00.000Z' });
    await s.poll();
    await s.press('Valider la remise au vendeur');
    expect(s.shows('Colis rendu au vendeur.'), ecran(s)).toBe(true);
    cur = null;
    await s.press('Revenir en service');
    await s.poll();
    cur = 'B';
    await s.poll();

    await s.press('Accepter la course');
    await repondre(s);
    await s.press('Envoyer la vérification');
    for (let i = 0; i < 6; i += 1) await s.settle();
    expect(pour(w, 'ord-B', '/rider/custody/begin'), 'the seal is sent for B').toHaveLength(1);
    expect(s.canPress('Confirmer le départ'), ecran(s)).toBe(true);
    await s.press('Confirmer le départ');
    expect(s.canPress('Je suis arrivé'), ecran(s)).toBe(true);
    s.unmount();
  }, 40_000);

  it('a pay-at-door delivery, then another pay-at-door course: at that door « La cliente est d\'accord » is asked again', async () => {
    let cur: 'A' | 'B' | null = 'A';
    const dossiers = new Map<string, Dossier>();
    const routes = { A: course(confirmee(), 'ord-A', { paymentMode: PORTE }), B: course(confirmee(), 'ord-B', { paymentMode: PORTE }) };
    const w = wire([(p, b) => (cur === null ? aucune(p, b) : routes[cur](p, b)), custody(() => PORTE, dossiers)]);
    const s = await mountRider();
    await entrer(s);
    await jusquALaPorte(s);
    await s.press('Enregistrer son accord');
    dossiers.get('ord-A')!.paye = true;
    await s.type('DROP-ord-A');
    await s.press('Valider le code');
    expect(s.shows('Livré. Merci.'), ecran(s)).toBe(true);
    cur = null;
    await s.press('Revenir en service');
    await s.poll();
    cur = 'B';
    await s.poll();

    await jusquALaPorte(s);
    expect(s.shows('La cliente regarde le colis.') && s.canPress('Enregistrer son accord'), `her accord is asked at B's door: ${ecran(s)}`).toBe(true);
    await s.press('Enregistrer son accord');
    expect(pour(w, 'ord-B', '/rider/door/inspection'), 'her accord is sent for B').toHaveLength(1);
    dossiers.get('ord-B')!.paye = true;
    await s.type('DROP-ord-B');
    await s.press('Valider le code');
    expect(s.shows('Livré. Merci.'), ecran(s)).toBe(true);
    s.unmount();
  }, 40_000);

  it('the same order taken back and given to him again: the checklist is empty again', async () => {
    let cur: 'premiere' | 'seconde' = 'premiere';
    const routes = {
      premiere: course(confirmee(), 'ord-meme', { paymentMode: PREPAID }),
      seconde: course(confirmee(), 'ord-meme', { paymentMode: PREPAID, assignmentId: 'as-2' }),
    };
    const w = wire([(p, b) => routes[cur](p, b), custody(() => PREPAID, new Map())]);
    const s = await mountRider();
    await entrer(s);
    await s.press('Accepter la course');
    await repondre(s);
    expect(s.canPress('Envoyer la vérification')).toBe(true);
    // Taken back before he sent it, and the same order given to him again at once.
    cur = 'seconde';
    await s.poll();

    await s.press('Accepter la course');
    expect(s.canPress('Envoyer la vérification'), `the checklist starts unanswered: ${ecran(s)}`).toBe(false);
    expect(pour(w, 'ord-meme', '/rider/verification'), 'nothing was sent for him').toHaveLength(0);
    await repondre(s);
    await s.press('Envoyer la vérification');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.canPress('Confirmer le départ'), ecran(s)).toBe(true);
    s.unmount();
  }, 30_000);
});
