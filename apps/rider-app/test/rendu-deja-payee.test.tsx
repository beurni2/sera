import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route, type Screen, type Wire } from './rendu';
import { __resetFiles } from './doubles/expo-file-system';
import { __modeChargement } from './doubles/expo-audio';
import { freshCourse, logistiqueCourse } from './doubles/logistique-course';
import { fenetreExpiree, fenetreOuverte, issue, scelle, trajet } from './doubles/reponses-sera';

/**
 * ═══ RENDU — « ELLE A DÉJÀ PAYÉ » AFTER HER WINDOW SENT THE PARCEL HOME ═══
 *
 * At a pay-at-door, her window ended unpaid and the screen said « La
 * livraison s'arrête ici ». Then custody heard the provider: she paid before
 * her window ended. Custody undoes the return, so « Préparer le retour » is
 * answered « she already paid ». The rider's screen must leave the road home
 * for good — on this phone and after a relaunch — and give him her code,
 * which then hands the parcel over. Any other refusal of the return keeps
 * today's answer, and a lost network keeps today's retry.
 *
 * And inside the window her refusal at the door opened, she may still say
 * yes: her accord is answered as every accord is, and her code then hands
 * the parcel over.
 *
 * These walks mount the REAL app and press the REAL controls; only
 * `globalThis.fetch` and the native doubles are faked.
 *
 * ⚠ THE STAND-INS ARE NO KINDER THAN THE REAL SERVICES (Execution Contract §3):
 * `/rider/moi` is `logistiqueCourse` (certified by its own e2e) with the
 * fields the Worker adds, the return seal among them. Custody answers as
 * `custody-do.ts` records: a command id already answered gets its recorded
 * answer; « Préparer le retour » after her late payment counted is
 * `409 { ok: false, reason: 'door_already_paid' }` (the spine's `openReturn`
 * under rule 3); her accord after her refusal inside the window is
 * `200 { ok: true, kind: 'accepted' }` (rule 3), and her code is refused
 * `door_payment_not_confirmed` until her payment counts.
 *
 * Its bound, like every double here: nothing about appearance.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const ORDER = 'ord-deja-payee';
const PORTE = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR';
const WINDOW_END = '2026-12-06T09:15:00.000Z';
const RETSEAL = 'RS-7KQ2-MP4X';
const DROP = '482913';
const ARRETE = "La livraison s'arrête ici.";
const PREPARER = 'Enregistrer le retour';
const DEJA_PAYE = 'Elle a déjà payé. Le paiement est confirmé.';
const DEJA_PAYE_AIDE = 'Demandez-lui son code pour finir la livraison.';
const CODE_ECRAN = 'Code de remise';
const REMETTRE = 'Valider le code';
const LIVRE = 'Livré. Merci.';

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

function course(): Route {
  const st = freshCourse();
  st.ramassageConfirmeAt = '2026-12-06T08:00:00.000Z';
  st.codeVerification = 'K7M-9PQ';
  st.codeScelle = 'SC-4K7M-9PQR';
  const inner = logistiqueCourse(st, ORDER);
  return (path, body) => {
    const r = inner(path, body);
    if (r !== null && path === '/rider/moi') {
      const a = (r.json['rider'] as { assignment: Record<string, unknown> | null }).assignment;
      if (a !== null) {
        Object.assign(a, {
          paymentMode: PORTE, chaine: { taskId: `task-${ORDER}`, packageId: `pkg-${ORDER}` }, passage: 1,
          codeScelleRetour: a['status'] === 'acknowledged' ? RETSEAL : null, retourDecideAt: null,
        });
      }
    }
    return r;
  };
}

interface Monde {
  /** Her accord is on custody's file. */
  accord: boolean;
  /** Her refusal at the door is her inspection (card B). */
  refusInspection: boolean;
  /** The window's reason, once a window is open. */
  fenetre: string | null;
  /** The window ended into a return (not opened). */
  retourDecide: boolean;
  /** Her payment counted (late, before the window's end: the return undone). */
  payee: boolean;
  returnOpen: boolean;
  /** What custody answers « Préparer le retour » with, when not the road's own answer. */
  refusRetour: string | null;
  horsReseau: boolean;
  vus: Map<string, { status: number; json: Record<string, unknown> }>;
}
const monde = (): Monde => ({ accord: false, refusInspection: false, fenetre: null, retourDecide: false, payee: false, returnOpen: false, refusRetour: null, horsReseau: false, vus: new Map() });

function custody(m: Monde): Route {
  const r = (status: number, json: Record<string, unknown>) => ({ status, json });
  return (path, body) => {
    if (!path.startsWith('/rider/') || path === '/rider/moi' || path.startsWith('/rider/shift') || path === '/rider/assignment/ack') return null;
    const o = String(body?.['orderId'] ?? (body?.['bundle'] as Record<string, unknown> | undefined)?.['orderId'] ?? ORDER);
    if (path === '/rider/return/open' && m.horsReseau) throw new TypeError('Network request failed');
    const id = String(body?.['command_id']);
    const prior = m.vus.get(`${path}|${id}`);
    if (prior !== undefined) return prior;
    const garde = (a: { status: number; json: Record<string, unknown> }) => {
      m.vus.set(`${path}|${id}`, a);
      return a;
    };
    if (path === '/rider/verification') return garde(r(200, { ok: true, kind: 'accepted', ledgerSeq: 1, chainValid: true }));
    if (path === '/rider/custody/begin') return garde(scelle({ taskId: `task-${o}`, packageId: `pkg-${o}` }));
    if (path === '/rider/transit/depart') return garde(trajet('departed'));
    if (path === '/rider/transit/arrive') return garde(trajet('arrived'));
    if (path === '/rider/delivery/evidence') return garde(r(200, { ok: true, status: 'evidence_recorded' }));
    if (path === '/rider/door/inspection') {
      if (body?.['buyerAccepts'] === true) {
        if (m.retourDecide && !m.payee) return garde(r(409, { ok: false, reason: 'return_in_progress' }));
        const deja = m.accord;
        m.accord = true;
        return garde(r(200, { ok: true, kind: 'accepted', ...(deja ? { duplicate: true } : {}) }));
      }
      // Her refusal inside the window her absence opened replaces the absence: same end, her reason.
      m.refusInspection = true;
      m.fenetre = 'change_of_mind';
      return garde(r(200, {
        ok: true, kind: 'invalid_rejection',
        ladder: { ok: true, outcome: issue({ taskId: `task-${o}`, orderId: o, family: 'retry', reasonCode: 'change_of_mind', faultClass: 'buyer', number: 1, windowExpiresAt: WINDOW_END }) },
      }));
    }
    if (path === '/rider/door/refusal') {
      const reason = String(body?.['reasonCode']);
      m.fenetre = reason;
      return garde(fenetreOuverte({ taskId: `task-${o}`, orderId: o, family: 'retry', reasonCode: reason, faultClass: 'buyer', number: 1, windowExpiresAt: WINDOW_END }));
    }
    if (path === '/rider/door/expire') {
      if (m.payee) return garde(r(409, { ok: false, reason: 'door_already_paid' }));
      const family = m.fenetre === 'honest_absence' ? 'reschedule' : 'return';
      m.retourDecide = family === 'return';
      return garde(fenetreExpiree({ taskId: `task-${o}`, orderId: o, family, reasonCode: m.fenetre ?? '', faultClass: 'buyer', number: 2, at: '2026-12-06T09:16:00.000Z' }));
    }
    if (path === '/rider/return/open') {
      if (m.refusRetour !== null) return garde(r(409, { ok: false, reason: m.refusRetour }));
      if (m.payee) return garde(r(409, { ok: false, reason: 'door_already_paid' }));
      if (!m.retourDecide) return garde(r(409, { ok: false, reason: 'no_valid_rejection' }));
      m.returnOpen = true;
      return garde(r(200, { ok: true, kind: 'return_opened' }));
    }
    if (path === '/rider/delivery/drop') {
      if (m.retourDecide && !m.payee) return garde(r(409, { ok: false, reason: 'return_in_progress' }));
      if (!m.accord) return garde(r(409, { ok: false, reason: 'inspection_not_accepted' }));
      if (!m.payee) return garde(r(409, { ok: false, reason: 'door_payment_not_confirmed' }));
      if (body?.['dropCode'] !== DROP) return garde(r(409, { ok: false, reason: 'secret_mismatch' }));
      return garde(r(200, { ok: true, status: 'custody_with_customer' }));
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
/** Her accord, « Argent pas prêt », and the window's end: the parcel is going home. */
async function retourDecide(s: Screen): Promise<void> {
  await s.press('Enregistrer son accord');
  await s.press('Un souci ?');
  await s.press('Argent pas prêt');
  await s.press('Enregistrer la situation');
  await s.press('Vérifier la fin du délai');
  expect(s.shows(ARRETE), ecran(s)).toBe(true);
  expect(s.canPress(PREPARER), ecran(s)).toBe(true);
}
const ouvertures = (w: Wire) => w.calls.filter((c) => c.path === '/rider/return/open');
const ecran = (s: Screen): string => JSON.stringify(s.texts());

describe('« Préparer le retour » answered « she already paid »', () => {
  it('the line shows, the road home leaves the screen, her code is asked, and it hands the parcel over', async () => {
    const m = monde();
    const w = wire([course(), custody(m)]);
    const s = await mountRider();
    await aLaPorte(s);
    await retourDecide(s);

    m.payee = true;
    await s.press(PREPARER);
    expect(ouvertures(w)).toHaveLength(1);
    expect(s.shows(DEJA_PAYE), ecran(s)).toBe(true);
    expect(s.shows(ARRETE), `the road home has left the screen: ${ecran(s)}`).toBe(false);
    expect(s.shows(PREPARER), ecran(s)).toBe(false);
    // Pack R51 — her payment inside the wait is its own page first; it does
    // not yet say what comes next (her accord may come before her code).
    expect(s.shows(DEJA_PAYE_AIDE), ecran(s)).toBe(false);
    await s.press('Reprendre la remise');
    expect(s.shows(CODE_ECRAN), ecran(s)).toBe(true);
    expect(s.shows(DEJA_PAYE_AIDE), ecran(s)).toBe(true);
    expect(s.shows('Le paiement reste à confirmer'), 'Séra just said she paid').toBe(false);

    await s.type(DROP);
    await s.press(REMETTRE);
    expect(w.calls.filter((c) => c.path === '/rider/delivery/drop').map((c) => c.body?.['dropCode'])).toEqual([DROP]);
    expect(s.shows(LIVRE), ecran(s)).toBe(true);
    s.unmount();
  }, 30_000);

  it('relaunched after the answer: the phone does not bring the road home back; her code is still the way on', async () => {
    const m = monde();
    const lo = course();
    wire([lo, custody(m)]);
    const first = await mountRider();
    await aLaPorte(first);
    await retourDecide(first);
    m.payee = true;
    await first.press(PREPARER);
    expect(first.shows(DEJA_PAYE), ecran(first)).toBe(true);
    for (let i = 0; i < 4; i += 1) await first.settle();
    first.unmount();

    const w = wire([lo, custody(m)]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows(ARRETE), `relaunch must not land on the road home: ${ecran(s)}`).toBe(false);
    expect(s.shows(PREPARER), ecran(s)).toBe(false);
    // Her accord is asked again on a relaunch (custody answers it by what it holds), then her code.
    await s.press("Continuer l'inspection");
    await s.press('Enregistrer son accord');
    expect(s.shows(CODE_ECRAN), ecran(s)).toBe(true);
    await s.type(DROP);
    await s.press(REMETTRE);
    expect(s.shows(LIVRE), ecran(s)).toBe(true);
    expect(ouvertures(w)).toHaveLength(0);
    s.unmount();
  }, 30_000);

  it('relaunched once the window had sent it home, answered « she already paid », relaunched again: no road home; her code is the way on', async () => {
    const m = monde();
    const lo = course();
    wire([lo, custody(m)]);
    const first = await mountRider();
    await aLaPorte(first);
    await retourDecide(first);
    for (let i = 0; i < 4; i += 1) await first.settle();
    first.unmount();

    // Relaunched on the road home: this session never saw the arrival.
    wire([lo, custody(m)]);
    const second = await mountRider();
    await second.type(CODE);
    await second.press('Me connecter');
    for (let i = 0; i < 4; i += 1) await second.settle();
    expect(second.canPress(PREPARER), `the road home, restored: ${ecran(second)}`).toBe(true);
    m.payee = true;
    await second.press(PREPARER);
    for (let i = 0; i < 4; i += 1) await second.settle();
    // This session never held her accord: it is asked again, as on any relaunch.
    expect(second.shows(ARRETE), `the road home has left the screen: ${ecran(second)}`).toBe(false);
    expect(second.shows(PREPARER), ecran(second)).toBe(false);
    // The door was already at work (the road home was asked): no first page,
    // her payment's page (pack R51), then her accord.
    await second.press('Reprendre la remise');
    expect(second.canPress('Enregistrer son accord'), ecran(second)).toBe(true);
    second.unmount();

    const w = wire([lo, custody(m)]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows(ARRETE), `relaunch must not land on the road home: ${ecran(s)}`).toBe(false);
    expect(s.shows(PREPARER), ecran(s)).toBe(false);
    await s.press("Continuer l'inspection");
    await s.press('Enregistrer son accord');
    expect(s.shows(CODE_ECRAN), ecran(s)).toBe(true);
    await s.type(DROP);
    await s.press(REMETTRE);
    expect(s.shows(LIVRE), ecran(s)).toBe(true);
    expect(ouvertures(w)).toHaveLength(0);
    s.unmount();
  }, 30_000);

  it('control — another refusal of the return keeps today\'s answer and the road home stays', async () => {
    const m = monde();
    const w = wire([course(), custody(m)]);
    const s = await mountRider();
    await aLaPorte(s);
    await retourDecide(s);

    m.refusRetour = 'not_the_custodian';
    await s.press(PREPARER);
    expect(ouvertures(w)).toHaveLength(1);
    expect(s.shows('Séra a refusé.'), ecran(s)).toBe(true);
    expect(s.shows(ARRETE), ecran(s)).toBe(true);
    // Pack R55: refused by name — Séra's read is the way on, never a replay.
    expect(s.canPress('Actualiser'), ecran(s)).toBe(true);
    expect(s.canPress(PREPARER), ecran(s)).toBe(false);
    expect(s.shows(DEJA_PAYE), ecran(s)).toBe(false);
    expect(s.shows(CODE_ECRAN), ecran(s)).toBe(false);
    s.unmount();
  }, 30_000);

  it('control — the network lost on « Préparer le retour »: today\'s retry, and the same act opens the return', async () => {
    const m = monde();
    const w = wire([course(), custody(m)]);
    const s = await mountRider();
    await aLaPorte(s);
    await retourDecide(s);

    m.horsReseau = true;
    await s.press(PREPARER);
    expect(s.shows(ARRETE), ecran(s)).toBe(true);
    expect(s.canPress('Réessayer'), `the way home must stay pressable (pack R55): ${ecran(s)}`).toBe(true);
    expect(s.shows(DEJA_PAYE), ecran(s)).toBe(false);

    m.horsReseau = false;
    await s.press('Réessayer');
    const ids = ouvertures(w).map((c) => c.body?.['command_id']);
    expect(ids).toHaveLength(2);
    expect(ids[1], 'the retry is the same act').toBe(ids[0]);
    expect(m.returnOpen).toBe(true);
    expect(s.texts().includes('Rendre au vendeur'), ecran(s)).toBe(true);
    s.unmount();
  }, 30_000);
});

/**
 * Her « déjà payé » answer is this course's alone. The course can leave the
 * session while that answer is still on its way: custody declares the parcel
 * lost from the founder's desk (« only while a courier is the current
 * custodian »), logistics closes the course and frees the rider, and the
 * founder offers him the next one. The act waits up to 15 s and the session is
 * read every 20 s, so the answer and the read that brings the next course can
 * land together. The phone must then keep nothing of it for the next course.
 *
 * The next course is `logistiqueCourse` under its own assignment id (logistics
 * mints one at every assign). The held answer is custody's own, unchanged; only
 * its arrival time moves, as a slow network moves it, and it is dropped, as
 * `fetch` drops it, if the act gives up first.
 */
describe('« déjà payé » arrives with the next course', () => {
  it('the answer for the course that left lands with the read that brings the next one: the phone keeps nothing of it for the next course', async () => {
    const disk = await import('./doubles/expo-file-system');
    const SUIVANTE = 'ord-course-suivante';
    const m = monde();
    let suivanteOfferte = false;
    const suivante = logistiqueCourse(freshCourse(), SUIVANTE);
    const laSuivante: Route = (path, body) => {
      if (!suivanteOfferte) return null;
      const r = suivante(path, body);
      if (r !== null && path === '/rider/moi') {
        Object.assign((r.json['rider'] as { assignment: Record<string, unknown> }).assignment, { assignmentId: 'as-2', taskId: 'task-2' });
      }
      return r;
    };
    const w = wire([laSuivante, course(), custody(m)]);

    const fauxFetch = globalThis.fetch;
    let retenir = false;
    let lacher: (() => void) | null = null;
    (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit): Promise<Response> => {
      const path = new URL(input, 'http://sera.test').pathname;
      if (retenir && path === '/rider/return/open') {
        retenir = false;
        const reponse = await fauxFetch(input, init);
        await new Promise<void>((ok, non) => {
          lacher = ok;
          init?.signal?.addEventListener('abort', () => non(new DOMException('The operation was aborted.', 'AbortError')));
        });
        return reponse;
      }
      const reponse = await fauxFetch(input, init);
      if (path === '/rider/moi' && suivanteOfferte && lacher !== null) {
        const l: () => void = lacher;
        lacher = null;
        l();
      }
      return reponse;
    };
    const memoire = (): unknown => {
      const brut = disk.__files()['sera-act-memory.json'];
      return brut === undefined ? undefined : (JSON.parse(brut) as Record<string, unknown>)['custody-act-memory.v1'];
    };

    const s = await mountRider();
    await aLaPorte(s);
    await retourDecide(s);
    for (let i = 0; i < 4; i += 1) await s.settle();
    const avant = memoire();
    expect(avant, 'the course that is leaving is the one the phone keeps').toMatchObject({ orderId: ORDER, assignmentId: 'as-1' });

    // Ten seconds before the next read of the session, « Préparer le retour »: custody's answer is on its way.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    m.payee = true;
    retenir = true;
    await s.press(PREPARER);
    expect(ouvertures(w)).toHaveLength(1);
    expect(lacher, 'the answer is still on its way').not.toBeNull();

    // The course left the session meanwhile and the next one is offered; the read and the answer land together.
    suivanteOfferte = true;
    await s.poll();
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(lacher, 'the answer landed').toBeNull();
    expect(memoire(), 'nothing of the course that left is kept for the next one').toEqual(avant);
    expect(s.canPress('Accepter la course'), `the next course is offered: ${ecran(s)}`).toBe(true);
    expect(s.shows(DEJA_PAYE), ecran(s)).toBe(false);
    s.unmount();
  }, 30_000);
});

describe('inside the window her refusal opened, she says yes after all', () => {
  it('her accord is answered as every accord is; her payment counts and her code hands the parcel over', async () => {
    const m = monde();
    const w = wire([course(), custody(m)]);
    const s = await mountRider();
    await aLaPorte(s);
    await s.press('Un souci ?');
    await s.press('Cliente absente');
    await s.press('Enregistrer la situation');
    await s.press('Réessayer');
    // Back at her door inside the window: she no longer wants it (card B).
    await s.press('La cliente ne veut plus');
    expect(w.calls.filter((c) => c.path === '/rider/door/inspection').map((c) => c.body?.['buyerAccepts'])).toEqual([false]);
    expect(s.canPress('Réessayer'), ecran(s)).toBe(true);

    await s.press('Réessayer');
    await s.press('Enregistrer son accord');
    expect(m.accord).toBe(true);
    expect(s.shows(CODE_ECRAN), ecran(s)).toBe(true);
    m.payee = true;
    await s.type(DROP);
    await s.press(REMETTRE);
    expect(s.shows(LIVRE), ecran(s)).toBe(true);
    s.unmount();
  }, 30_000);
});
