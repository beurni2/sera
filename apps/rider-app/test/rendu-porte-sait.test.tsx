import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route, type Screen } from './rendu';
import { __resetFiles } from './doubles/expo-file-system';
import { __modeChargement } from './doubles/expo-audio';
import { accepte, affectation, fenetreExpiree, fenetreOuverte, issue, moi, scelle, trajet } from './doubles/reponses-sera';

/**
 * ═══ RENDU — THE DOOR FOLLOWS WHAT CUSTODY ALREADY KNOWS, DRIVEN ═══
 *
 * Custody judges every door act against what the file already holds: her
 * door payment the provider confirmed, the rider's arrival, the attempt's one
 * inspection, a return home already decided. These walks mount the REAL app
 * and press the REAL controls (only `globalThis.fetch` is faked) and ask the
 * four questions of each answer: did the tree survive · is the next act
 * present, pressable and wired · does an act that fires by itself leave a way
 * out · does the rider reach the next step.
 *
 * ⚠ THE CUSTODY STAND-IN IS CERTIFIED TO THE CUSTODY WORKER'S DOOR RULES, and
 * never kinder. `services/custody-service/test/porte-verite.e2e.test.ts`
 * drives the real Worker through the same acts and requires these answers:
 * a door act through the rider's door before custody holds his arrival —
 * evidence, inspection, refusal, the window's expiry, and the opening of a
 * return decided at her door — is `409 not_arrived` and is NOT logged (a
 * later send under the same id is judged afresh); a prepaid file refuses the two money reasons
 * `nothing_due_at_door`; once her door payment is confirmed every refusal
 * reason but `change_of_mind` is `door_already_paid`, and so is the expiry of
 * a window she paid inside — until her change of mind is recorded on that
 * window, same end (renaming it, or recording it again when the window was
 * already hers: porte-verite.e2e :273 and :291), and its expiry then
 * follows that reason; after her inspection the two absence reasons are
 * `buyer_was_present`; a second inspection of the same kind answers what was
 * recorded with `duplicate: true`, and a contrary one is refused by a name
 * that says what was recorded (`inspection_already_accepted`,
 * `inspection_already_refused_valid`, `inspection_already_refused_buyer_risk`);
 * her refusal at inspection (`buyer_risk`, not final on a single order)
 * inside a window opened for her absence takes the absence's place, same end,
 * and inside any other window is `ladder_already_open` (porte-verite.e2e
 * « absent, she comes back and refuses » and « inside a window opened for
 * money »); a decided return refuses the inspection — also after one was
 * recorded — and the drop `return_in_progress` (a refusal there is the one
 * window already decided, `ladder_already_open`); a window that already ended
 * answers a second expiry with the end it recorded, `duplicate: true`, logging
 * nothing, while nothing has closed its road since (custody-do
 * `repeatedExpiry`); a window's end on a delivered order is
 * `order_already_delivered`, before any other refusal (custody-spine
 * `escalateExpiredWindow`:
 * « if (this.eligibilityEmittedForOrder.has(this.chain.order_id)) { return { ok: false, reason: 'order_already_delivered' }; } »),
 * and so is a refusal on a delivered order, before its reason is judged
 * (custody-spine `recordDoorRefusal`, the same line, its first check); a return opens once — the same seal again answers
 * `return_opened` with `duplicate: true`, another seal `return_in_progress`;
 * a proof sent while the return is decided or open is `return_in_progress`,
 * after the held-proof answer; the drop waits for the
 * pickup verification (`not_validated`); a reschedule ends the
 * attempt and its inspection. Every other answer is the one
 * the shipped Worker already gives (`rendu-retour`'s stand-in, same law):
 * refusals commit and replay verbatim for a reused command id.
 *
 * Its bound, like every double here: it says nothing about appearance, and
 * it does not model the wires between Workers (the cross-Worker walks in
 * logistics-service/test own those). Where a walk needs custody to hold no
 * arrival for the attempt the phone is at, the TEST sets that state — the
 * stand-in still answers by the Worker's rule for the state it is in.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const ORDER = 'ord-rendu-porte-sait';
const SEAL = 'SC-4K7M-9PQR';
const RETSEAL = 'RS-7Q2N-4KPM';
const PICKUP = 'K7M-9PQ';
const DROP = 'DROP-RENDU-PORTE-SAIT';
const WINDOW_END = '2026-12-01T09:15:00.000Z';
const DOOR = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR';
const PREPAID = 'FULL_PREPAY';
const ESCALATING = ['insufficient_balance', 'change_of_mind', 'repeated_abuse', 'fraud'];
const TAXONOMY = [...ESCALATING, 'honest_absence', 'unusable_location', 'provider_failure'];
const MONEY = ['insufficient_balance', 'provider_failure'];
const ABSENCE = ['honest_absence', 'unusable_location'];

const PAYE = 'Elle a déjà payé. Le paiement est confirmé.';
const PAYE_SUITE = 'Demandez-lui son code pour finir la livraison.';
const PRESENTE = "La cliente est venue voir le colis : elle n'est pas absente.";
const AUTRE = 'Choisissez une autre raison, ou appelez Séra.';
const PAS_ARRIVE = "Séra n'a pas encore noté votre arrivée.";

interface CourseState {
  status: 'active_unacknowledged' | 'acknowledged';
  paymentMode: string;
  /** The passage the founder fixed, as logistics' riderView carries it (1 until then). */
  passage?: number;
  window?: { start: string; end: string } | null;
}

function logistics(state: CourseState): Route {
  return (path) => {
    if (path === '/rider/moi') {
      return moi({
        riderId: 'rider-porte-sait',
        assignment: affectation({
          assignmentId: 'as-porte-sait-1', taskId: 'task-porte-sait-1', orderId: ORDER, status: state.status,
          codeRamassage: state.status === 'acknowledged' ? 'ABC-DEF' : null,
          ramassageConfirmeAt: '2026-12-01T08:00:00.000Z',
          codeVerification: state.status === 'acknowledged' ? PICKUP : null,
          codeScelle: state.status === 'acknowledged' ? SEAL : null,
          codeScelleRetour: state.status === 'acknowledged' ? RETSEAL : null,
          paymentMode: state.paymentMode,
          passage: state.passage ?? 1,
          ...(state.window === undefined || state.window === null ? {} : { window: state.window }),
          // The chain ids custody was opened with — what a relaunched phone builds its proof from.
          chaine: { taskId: 'task-porte-sait-1', packageId: 'pkg-porte-sait-1' },
        }),
      });
    }
    if (path === '/rider/assignment/ack') {
      state.status = 'acknowledged';
      return accepte();
    }
    return null;
  };
}

type Answer = { status: number; json: Record<string, unknown> };

interface Monde {
  mode: string;
  /** Custody holds the rider's arrival for this attempt. */
  arrivee: boolean;
  preuveTenue: boolean;
  /** The pickup verification custody validated (the drop's first gate). */
  verifie: boolean;
  /** The attempt's one inspection, as custody recorded it. */
  inspection: null | 'accepted' | 'valid_rejection' | 'buyer_risk';
  faute: 'seller' | 'sera' | null;
  /** The ONE window, its reason, and whether her payment landed inside it. */
  fenetre: { reason: string; payeeDedans: boolean } | null;
  /** The provider confirmed her door payment — never the rider (SE-I11); the TEST flips it. */
  paye: boolean;
  /** Custody's clock says the window has passed. The TEST moves it. */
  expire: boolean;
  expireVers: 'return' | 'reschedule' | null;
  /** The window's end custody answered 200 — what it answers again while the road stands. */
  finEnregistree: Answer | null;
  retourOuvert: boolean;
  /** The seal the return was opened with. */
  sceauRetour: string | null;
  livree: boolean;
  /** Custody names this rider the parcel's custodian. The TEST takes it away. */
  gardien: boolean;
  recorded: Map<string, Answer>;
}

const freshMonde = (mode: string): Monde => ({
  mode, arrivee: false, preuveTenue: false, verifie: false, inspection: null, faute: null, fenetre: null, paye: false,
  expire: false, expireVers: null, finEnregistree: null, retourOuvert: false, sceauRetour: null, livree: false, gardien: true, recorded: new Map(),
});

/** Custody's road acts that ask for the custodian before the arrival — after a command it already answered is replayed from its log (custody-do.ts). */
const GARDE = [
  '/rider/transit/depart', '/rider/transit/arrive', '/rider/delivery/evidence', '/rider/delivery/drop',
  '/rider/door/inspection', '/rider/door/refusal', '/rider/door/expire', '/rider/return/open',
];

function custody(m: Monde): Route {
  const commit = (id: string, a: Answer): Answer => {
    m.recorded.set(id, a);
    return a;
  };
  const refus = (reason: string): Answer => ({ status: 409, json: { ok: false, reason } });
  const retourDecide = (): boolean => m.retourOuvert || m.expireVers === 'return' || m.inspection === 'valid_rejection';
  return (path, body) => {
    // A command custody already answered is answered again from its log, even
    // to a rider it no longer names; only a fresh act asks who holds the parcel.
    const id = String(body?.['command_id']);
    const prior = m.recorded.get(id);
    if (prior !== undefined) return { status: prior.status, json: { ...prior.json, duplicate: true } };
    if (!m.gardien && GARDE.includes(path)) return refus('not_the_custodian');
    if (path === '/rider/verification') {
      m.verifie = true;
      return { status: 200, json: { ok: true, kind: 'accepted', ledgerSeq: 1, chainValid: true } };
    }
    if (path === '/rider/custody/begin') {
      return scelle({ taskId: 'task-porte-sait-1', packageId: 'pkg-porte-sait-1' });
    }
    if (path === '/rider/transit/depart') return trajet('departed');
    if (path === '/rider/transit/arrive') {
      if (m.arrivee) return { status: 200, json: { ok: true, status: 'deja' } };
      m.arrivee = true;
      return trajet('arrived');
    }
    // The arrival is checked at the door, before the act reaches the file — nothing is logged.
    // Opening a return asks for it only when the return was decided at her door.
    const porte = ['/rider/delivery/evidence', '/rider/door/inspection', '/rider/door/refusal', '/rider/door/expire'];
    const retourDePorte = !m.retourOuvert && (m.inspection === 'valid_rejection' || m.expireVers === 'return');
    if ((porte.includes(path) || (path === '/rider/return/open' && retourDePorte)) && !m.arrivee) return refus('not_arrived');
    if (path === '/rider/delivery/evidence') {
      if (m.preuveTenue) return refus('evidence_already_submitted');
      // A parcel going home takes no delivery proof; a proof already held answers as held, first.
      if (retourDecide()) return refus('return_in_progress');
      m.preuveTenue = true;
      return { status: 200, json: { ok: true, status: 'evidence_recorded' } };
    }
    if (path === '/rider/door/inspection') {
      const accepte = body?.['buyerAccepts'] === true;
      const risque = !accepte && body?.['refusalColumn'] === 'buyer_risk';
      // A return the window decided after her inspection stays decided.
      if ((m.inspection === 'accepted' || m.inspection === 'buyer_risk') && m.expireVers === 'return') return commit(id, refus('return_in_progress'));
      if (m.inspection === 'accepted') {
        return commit(id, accepte ? { status: 200, json: { ok: true, kind: 'accepted', duplicate: true } } : refus('inspection_already_accepted'));
      }
      if (m.inspection === 'buyer_risk') {
        return commit(id, risque
          ? { status: 200, json: { ok: true, kind: 'invalid_rejection', ladder: { ok: true, outcome: issue({ taskId: 'task-porte-sait-1', orderId: ORDER, family: 'retry', reasonCode: 'change_of_mind', faultClass: 'buyer', number: 1, windowExpiresAt: WINDOW_END }) }, duplicate: true } }
          : refus('inspection_already_refused_buyer_risk'));
      }
      if (m.inspection === 'valid_rejection') {
        return commit(id, !accepte && body?.['refusalColumn'] === 'valid'
          ? { status: 200, json: { ok: true, kind: 'valid_rejection', faultClass: m.faute, duplicate: true } }
          : refus('inspection_already_refused_valid'));
      }
      if (retourDecide()) return commit(id, refus('return_in_progress'));
      if (accepte) {
        m.inspection = 'accepted';
        return commit(id, { status: 200, json: { ok: true, kind: 'accepted' } });
      }
      if (risque) {
        // Final only on a package's article; this is a single order.
        if (body?.['definitive'] === true) return commit(id, refus('change_of_mind_not_in_package'));
        // Inside a window opened for her absence her refusal takes the absence's
        // place, same end (card B); inside any other window it is refused.
        if (m.fenetre !== null && (m.expireVers !== null || !ABSENCE.includes(m.fenetre.reason))) return commit(id, refus('ladder_already_open'));
        m.fenetre = { reason: 'change_of_mind', payeeDedans: m.fenetre?.payeeDedans ?? false };
        m.inspection = 'buyer_risk';
        return commit(id, {
          status: 200,
          json: { ok: true, kind: 'invalid_rejection', ladder: { ok: true, outcome: issue({ taskId: 'task-porte-sait-1', orderId: ORDER, family: 'retry', reasonCode: 'change_of_mind', faultClass: 'buyer', number: 1, windowExpiresAt: WINDOW_END }) } },
        });
      }
      if (body?.['refusalColumn'] !== 'valid') return commit(id, refus('refusal_column_missing'));
      m.inspection = 'valid_rejection';
      // door-flow.ts: seal broken → Séra's fault, intact → the seller's.
      m.faute = body?.['custodySealIntact'] === true ? 'seller' : 'sera';
      return commit(id, { status: 200, json: { ok: true, kind: 'valid_rejection', faultClass: m.faute } });
    }
    if (path === '/rider/door/refusal') {
      const reason = String(body?.['reasonCode']);
      // A delivered order takes no refusal: custody says so before it judges the reason.
      if (m.livree) return commit(id, refus('order_already_delivered'));
      if (!TAXONOMY.includes(reason)) return commit(id, refus('reason_not_in_taxonomy'));
      // Going home already (her valid refusal, or the return opened); a return
      // only DECIDED by the window is the one window, below.
      if (m.inspection === 'valid_rejection' || m.retourOuvert) return commit(id, refus('return_in_progress'));
      if (m.mode === PREPAID && MONEY.includes(reason)) return commit(id, refus('nothing_due_at_door'));
      if (m.paye && reason !== 'change_of_mind') return commit(id, refus('door_already_paid'));
      if (m.inspection !== null && ABSENCE.includes(reason)) return commit(id, refus('buyer_was_present'));
      // She paid inside the window, then changed her mind: recorded on that window, same end.
      if (m.fenetre !== null && m.fenetre.payeeDedans && m.expireVers === null && reason === 'change_of_mind') {
        m.fenetre = { reason, payeeDedans: false };
        return commit(id, fenetreOuverte({ taskId: 'task-porte-sait-1', orderId: ORDER, family: 'retry', reasonCode: reason, faultClass: 'buyer', number: 1, windowExpiresAt: WINDOW_END }));
      }
      if (m.fenetre !== null) return commit(id, refus('ladder_already_open'));
      m.fenetre = { reason, payeeDedans: false };
      return commit(id, fenetreOuverte({ taskId: 'task-porte-sait-1', orderId: ORDER, family: 'retry', reasonCode: reason, faultClass: 'buyer', number: 1, windowExpiresAt: WINDOW_END }));
    }
    if (path === '/rider/door/expire') {
      // The end sent again while nothing has closed its road: the end on record, nothing logged.
      if (m.finEnregistree !== null && !m.livree && m.inspection !== 'valid_rejection' && !m.retourOuvert) {
        return { status: 200, json: { ...m.finEnregistree.json, duplicate: true } };
      }
      // A delivered order's window has nothing left to end: custody says so first.
      if (m.livree) return commit(id, refus('order_already_delivered'));
      if (m.retourOuvert || m.inspection === 'valid_rejection') return commit(id, refus('return_in_progress'));
      if (m.fenetre === null) return commit(id, refus('no_buyer_fault_refusal'));
      // The window ended and its road has closed since: there is no second end to decide.
      if (m.expireVers !== null) return commit(id, refus('attempt_out_of_sequence'));
      if (m.fenetre.payeeDedans) return commit(id, refus('door_already_paid'));
      if (!m.expire) return commit(id, refus('window_not_expired'));
      const family = ESCALATING.includes(m.fenetre.reason) ? 'return' : 'reschedule';
      m.expireVers = family;
      // A reschedule ends the attempt: the next passage gets its own one inspection.
      if (family === 'reschedule' && m.inspection === 'accepted') m.inspection = null;
      m.finEnregistree = fenetreExpiree({ taskId: 'task-porte-sait-1', orderId: ORDER, family, reasonCode: m.fenetre.reason, faultClass: 'buyer', number: 2 });
      return commit(id, m.finEnregistree);
    }
    if (path === '/rider/return/open') {
      // A return opens once: the same seal again is the opening on record; another seal is refused.
      if (m.retourOuvert) {
        return commit(id, body?.['returnSealId'] === m.sceauRetour ? { status: 200, json: { ok: true, kind: 'return_opened', duplicate: true } } : refus('return_in_progress'));
      }
      if (m.inspection !== 'valid_rejection' && m.expireVers !== 'return') return commit(id, refus('no_valid_rejection'));
      m.retourOuvert = true;
      m.sceauRetour = String(body?.['returnSealId']);
      return commit(id, { status: 200, json: { ok: true, kind: 'return_opened' } });
    }
    if (path === '/rider/delivery/drop') {
      if (!m.verifie) return commit(id, refus('not_validated'));
      if (retourDecide()) return commit(id, refus('return_in_progress'));
      if (m.mode === DOOR) {
        if (m.inspection !== 'accepted') return commit(id, refus('inspection_not_accepted'));
        if (!m.paye) return commit(id, refus('door_payment_not_confirmed'));
      }
      if (body?.['dropCode'] !== DROP) return commit(id, refus('drop_code_refused'));
      m.livree = true;
      return commit(id, { status: 200, json: { ok: true, status: 'custody_with_customer' } });
    }
    return null;
  };
}

/** Her door payment, confirmed by the provider: inside an open window, custody remembers it was paid there. */
function elleAPaye(m: Monde): void {
  m.paye = true;
  if (m.fenetre !== null) m.fenetre.payeeDedans = true;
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

/** Sign in → accept → checks → verification (the seal fires itself) → « En route » → « Je suis arrivé ».
 *  `reseau` shapes the phone's network before the mount — the ports take `fetch` when the app starts. */
async function aLaPorte(routes: readonly Route[], reseau?: () => void) {
  const w = wire(routes);
  reseau?.();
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
  // Pack R33 « Arrivée chez la cliente », then R35 on a prepaid order: the
  // door's own screens, before any act.
  await s.press("Continuer l'inspection");
  if (s.canPress('Continuer la remise')) await s.press('Continuer la remise');
  return { s, w };
}

/** The phone is killed and opened again: only the act memory on disk and the session survive. */
async function relance(s: Screen, routes: readonly Route[]) {
  s.unmount();
  const w = wire(routes);
  const s2 = await mountRider();
  await s2.type(CODE);
  await s2.press('Me connecter');
  return { s: s2, w };
}

/** The phone loses the answer to the next act on `path`: custody recorded it, the phone never hears back. */
function perdreReponse(path: string): void {
  const reel = globalThis.fetch;
  let fait = false;
  (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit) => {
    const res = await reel(input, init);
    if (!fait && new URL(input, 'http://sera.test').pathname === path) {
      fait = true;
      throw new TypeError('Network request failed');
    }
    return res;
  };
}

/** The next act on `path` never leaves the phone: nothing reaches custody. */
function couperEnvoi(path: string): { coupe: boolean } {
  const reel = globalThis.fetch;
  const etat = { coupe: false };
  (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit) => {
    if (!etat.coupe && new URL(input, 'http://sera.test').pathname === path) {
      etat.coupe = true;
      throw new TypeError('Network request failed');
    }
    return reel(input, init);
  };
  return etat;
}

const ecran = (s: Screen): string => JSON.stringify(s.texts());

describe('a prepaid single order: her refusal of a wrong or damaged parcel is offered, and nothing asks her for money', () => {
  it('« La cliente refuse le colis » is under the code card; the seal question follows; no fee for her; « Préparer le retour » opens the return', async () => {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: PREPAID };
    const m = freshMonde(PREPAID);
    const { s, w } = await aLaPorte([logistics(state), custody(m)]);

    expect(s.shows('Code de remise'), ecran(s)).toBe(true);
    expect(s.canPress('La cliente refuse le colis'), `her valid refusal must be offered on a prepaid order: ${ecran(s)}`).toBe(true);
    await s.press('La cliente refuse le colis');
    expect(s.shows('Le scellé Séra est-il intact ?'), ecran(s)).toBe(true);
    await s.press('Oui, intact');
    await s.press('Enregistrer le constat');

    const act = w.calls.find((c) => c.path === '/rider/door/inspection');
    expect(act, 'the refusal never reached custody — a dead control').toBeDefined();
    expect(act?.body).toMatchObject({ orderId: ORDER, buyerAccepts: false, refusalColumn: 'valid', custodySealIntact: true });
    expect(s.shows("La cliente refuse le colis. C'est son droit."), ecran(s)).toBe(true);
    expect(s.shows('Aucun frais pour la cliente.')).toBe(true);
    expect(s.shows('Code de remise'), 'the code card is behind him now').toBe(false);

    await s.press('Enregistrer le retour');
    const ouvert = w.calls.find((c) => c.path === '/rider/return/open');
    expect(ouvert?.body).toEqual({ orderId: ORDER, command_id: ouvert?.body?.['command_id'], returnSealId: RETSEAL });
    expect(m.retourOuvert, 'custody opened the return').toBe(true);
    expect(w.calls.some((c) => c.path === '/rider/delivery/drop'), 'her code was never presented').toBe(false);
  });

  it('« Un souci ? » on a prepaid order shows no money reason; the others are all there', async () => {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: PREPAID };
    const { s } = await aLaPorte([logistics(state), custody(freshMonde(PREPAID))]);
    await s.press('Un souci ?');
    expect(s.shows('Quel est le blocage ?'), ecran(s)).toBe(true);
    for (const label of ['Cliente absente', 'Lieu introuvable', 'La cliente ne veut plus', 'Refus répétés', 'Tromperie']) {
      expect(s.canPress(label), `« ${label} »`).toBe(true);
    }
    expect(s.shows('Argent pas prêt'), `nothing is owed at her door: ${ecran(s)}`).toBe(false);
    expect(s.shows('Panne du paiement')).toBe(false);
  });
});

describe('her door payment, confirmed, is the road to her hands', () => {
  it('she paid inside the window: « Le temps est passé » is refused because she paid, the screen says so, and her code hands it over', async () => {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: DOOR };
    const m = freshMonde(DOOR);
    const { s, w } = await aLaPorte([logistics(state), custody(m)]);
    await s.press('Enregistrer son accord');
    await s.press('Un souci ?');
    await s.press('Argent pas prêt');
    await s.press('Enregistrer la situation');
    expect(s.shows('On attend un peu'), ecran(s)).toBe(true);

    elleAPaye(m);
    m.expire = true;
    await s.press('Vérifier la fin du délai');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(s.shows(PAYE), ecran(s)).toBe(true);
    // Pack R51 — its own page first; nothing is charged again.
    expect(s.shows("Paiement confirmé pendant l'attente"), ecran(s)).toBe(true);
    expect(s.shows('Code de remise'), ecran(s)).toBe(false);
    expect(s.shows(PAYE_SUITE), 'the next step is said on the door, not on this page').toBe(false);
    await s.press('Reprendre la remise');
    expect(s.shows('Code de remise'), `the next step is her code: ${ecran(s)}`).toBe(true);
    expect(s.shows(PAYE_SUITE)).toBe(true);
    expect(s.shows("La livraison s'arrête ici.")).toBe(false);

    await s.type(DROP);
    await s.press('Valider le code');
    expect(s.shows('Livré. Merci.'), ecran(s)).toBe(true);
    expect(m.livree).toBe(true);
    expect(w.calls.some((c) => c.path === '/rider/return/open')).toBe(false);
  });

  it('she paid inside the window and then will not take it: « La cliente ne veut plus » is still hers, the window comes back, and its passing leads to « Préparer le retour »', async () => {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: DOOR };
    const m = freshMonde(DOOR);
    const { s, w } = await aLaPorte([logistics(state), custody(m)]);
    await s.press('Enregistrer son accord');
    await s.press('Un souci ?');
    await s.press('Argent pas prêt');
    await s.press('Enregistrer la situation');
    expect(s.shows('On attend un peu'), ecran(s)).toBe(true);

    elleAPaye(m);
    m.expire = true;
    await s.press('Vérifier la fin du délai');
    expect(s.shows(PAYE), ecran(s)).toBe(true);
    await s.press('Reprendre la remise');
    expect(s.shows('Code de remise'), ecran(s)).toBe(true);
    expect(s.canPress('La cliente ne veut plus'), `paying does not take away her change of mind: ${ecran(s)}`).toBe(true);

    await s.press('La cliente ne veut plus');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(m.fenetre, 'custody renamed the open window on her change of mind').toEqual({ reason: 'change_of_mind', payeeDedans: false });
    expect(s.shows('On attend un peu'), `the window is back: ${ecran(s)}`).toBe(true);
    expect(s.shows(PAYE), 'the paid line was the answer before').toBe(false);
    expect(s.canPress('Vérifier la fin du délai'), ecran(s)).toBe(true);

    await s.press('Vérifier la fin du délai');
    expect(m.expireVers, 'the window passed into the return').toBe('return');
    expect(s.shows("La livraison s'arrête ici."), ecran(s)).toBe(true);
    await s.press('Enregistrer le retour');
    expect(m.retourOuvert, 'custody opened the return').toBe(true);

    const actes = w.calls.filter((c) => ['/rider/door/refusal', '/rider/door/expire', '/rider/return/open'].includes(c.path));
    expect(actes.map((c) => [c.path, c.body?.['reasonCode'] ?? null])).toEqual([
      ['/rider/door/refusal', 'insufficient_balance'],
      ['/rider/door/expire', null],
      ['/rider/door/refusal', 'change_of_mind'],
      ['/rider/door/expire', null],
      ['/rider/return/open', null],
    ]);
    const ids = actes.map((c) => c.body?.['command_id']);
    expect(ids.every((id) => typeof id === 'string' && id !== '')).toBe(true);
    expect(new Set(ids).size, `each act under its own command id: ${JSON.stringify(ids)}`).toBe(ids.length);
    expect(w.calls.some((c) => c.path === '/rider/delivery/drop'), 'her code was never presented').toBe(false);
  });

  it('the window her change of mind opened, she paid inside it, and she still will not take it: « La cliente ne veut plus » is recorded again, the window comes back, and its passing leads to « Préparer le retour »', async () => {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: DOOR };
    const m = freshMonde(DOOR);
    const { s, w } = await aLaPorte([logistics(state), custody(m)]);
    await s.press('Enregistrer son accord');
    await s.press('Un souci ?');
    await s.press('La cliente ne veut plus');
    await s.press('Enregistrer la situation');
    expect(s.shows('On attend un peu'), ecran(s)).toBe(true);

    elleAPaye(m);
    m.expire = true;
    await s.press('Vérifier la fin du délai');
    expect(s.shows(PAYE), ecran(s)).toBe(true);
    await s.press('Reprendre la remise');
    expect(s.canPress('La cliente ne veut plus'), `paying does not take away her change of mind: ${ecran(s)}`).toBe(true);

    await s.press('La cliente ne veut plus');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(m.fenetre, 'custody recorded her change of mind on the same window').toEqual({ reason: 'change_of_mind', payeeDedans: false });
    expect(s.shows('On attend un peu'), `the window is back: ${ecran(s)}`).toBe(true);
    await s.press('Vérifier la fin du délai');
    expect(m.expireVers, 'the window passed into the return').toBe('return');
    expect(s.shows("La livraison s'arrête ici."), ecran(s)).toBe(true);
    await s.press('Enregistrer le retour');
    expect(m.retourOuvert, 'custody opened the return').toBe(true);

    const actes = w.calls.filter((c) => ['/rider/door/refusal', '/rider/door/expire', '/rider/return/open'].includes(c.path));
    expect(actes.map((c) => [c.path, c.body?.['reasonCode'] ?? null])).toEqual([
      ['/rider/door/refusal', 'change_of_mind'],
      ['/rider/door/expire', null],
      ['/rider/door/refusal', 'change_of_mind'],
      ['/rider/door/expire', null],
      ['/rider/return/open', null],
    ]);
    const ids = actes.map((c) => c.body?.['command_id']);
    expect(new Set(ids).size, `each act under its own command id: ${JSON.stringify(ids)}`).toBe(ids.length);
    expect(w.calls.some((c) => c.path === '/rider/delivery/drop'), 'her code was never presented').toBe(false);
  });

  it('she paid, then « Argent pas prêt » is pressed: the screen says she paid; her code still works, and a change of mind is still hers to say', async () => {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: DOOR };
    const m = freshMonde(DOOR);
    const { s } = await aLaPorte([logistics(state), custody(m)]);
    await s.press('Enregistrer son accord');
    elleAPaye(m);

    await s.press('Un souci ?');
    await s.press('Argent pas prêt');
    await s.press('Enregistrer la situation');
    expect(s.shows(PAYE), ecran(s)).toBe(true);
    expect(s.shows('Code de remise'), 'the handover is still there').toBe(true);
    await s.type(DROP);
    expect(s.canPress('Valider le code')).toBe(true);

    await s.press('Un souci ?');
    await s.press('La cliente ne veut plus');
    await s.press('Enregistrer la situation');
    expect(s.shows('On attend un peu'), `her change of mind is recorded: ${ecran(s)}`).toBe(true);
  });
});

describe('the attempt’s one inspection: the screen follows what custody recorded', () => {
  it('her refusal was recorded, the answer was lost, the phone was killed: « La cliente est d’accord » on the relaunched phone leads to the road home, never to her code', async () => {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: DOOR };
    const m = freshMonde(DOOR);
    const premier = await aLaPorte([logistics(state), custody(m)], () => perdreReponse('/rider/door/inspection'));
    await premier.s.press('La cliente refuse le colis');
    await premier.s.press('Oui, intact');
    await premier.s.press('Enregistrer le constat');
    expect(m.inspection, 'custody recorded her refusal').toBe('valid_rejection');
    expect(premier.s.shows("La cliente refuse le colis. C'est son droit."), 'the phone never heard it').toBe(false);

    const { s, w } = await relance(premier.s, [logistics(state), custody(m)]);
    expect(s.texts().length, 'the tree survived the relaunch').toBeGreaterThan(0);
    // R33 is the screen's own page: a relaunched phone turns it again.
    await s.press("Continuer l'inspection");
    await s.press('Enregistrer son accord');
    expect(s.shows("La cliente refuse le colis. C'est son droit."), `the road home: ${ecran(s)}`).toBe(true);
    expect(s.shows('Code de remise'), 'never her code over a recorded refusal').toBe(false);
    expect(s.canPress('Enregistrer le retour')).toBe(true);
    await s.press('Enregistrer le retour');
    expect(w.calls.some((c) => c.path === '/rider/return/open')).toBe(true);
    expect(m.retourOuvert).toBe(true);
  });

  it('control — the relaunched rider sends her refusal again: custody answers it as recorded, and the road home opens', async () => {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: DOOR };
    const m = freshMonde(DOOR);
    const premier = await aLaPorte([logistics(state), custody(m)], () => perdreReponse('/rider/door/inspection'));
    await premier.s.press('La cliente refuse le colis');
    await premier.s.press('Oui, intact');
    await premier.s.press('Enregistrer le constat');

    const { s } = await relance(premier.s, [logistics(state), custody(m)]);
    await s.press('La cliente refuse le colis');
    await s.press('Oui, intact');
    await s.press('Enregistrer le constat');
    expect(s.shows("La cliente refuse le colis. C'est son droit."), ecran(s)).toBe(true);
    await s.press('Enregistrer le retour');
    expect(m.retourOuvert).toBe(true);
  });

  it('her accord was recorded, the answer was lost, the phone was killed: « La cliente refuse le colis » on the relaunched phone is answered by her accord — the code card, never the road home', async () => {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: DOOR };
    const m = freshMonde(DOOR);
    const premier = await aLaPorte([logistics(state), custody(m)], () => perdreReponse('/rider/door/inspection'));
    await premier.s.press('Enregistrer son accord');
    expect(m.inspection, 'custody recorded her accord').toBe('accepted');
    expect(premier.s.shows('Code de remise'), 'the phone never heard it').toBe(false);

    const { s, w } = await relance(premier.s, [logistics(state), custody(m)]);
    await s.press('La cliente refuse le colis');
    await s.press('Oui, intact');
    await s.press('Enregistrer le constat');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(s.shows('Code de remise'), `her code is the road: ${ecran(s)}`).toBe(true);
    expect(s.shows("L'accord de la cliente est noté.")).toBe(true);
    expect(s.shows('Demandez-lui son code. Un souci ? Appelez Séra.')).toBe(true);
    expect(s.shows("La cliente refuse le colis. C'est son droit."), 'never the road home over her recorded accord').toBe(false);
    expect(m.inspection).toBe('accepted');
    elleAPaye(m);
    await s.type(DROP);
    await s.press('Valider le code');
    expect(s.shows('Livré. Merci.'), ecran(s)).toBe(true);
    expect(w.calls.some((c) => c.path === '/rider/return/open')).toBe(false);
  });

  it('after her accord, « Cliente absente » is refused because she was there: the screen says so, and her code and « Un souci ? » stay', async () => {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: DOOR };
    const m = freshMonde(DOOR);
    const { s } = await aLaPorte([logistics(state), custody(m)]);
    await s.press('Enregistrer son accord');
    await s.press('Un souci ?');
    await s.press('Cliente absente');
    await s.press('Enregistrer la situation');
    expect(s.shows(PRESENTE), ecran(s)).toBe(true);
    expect(s.shows(AUTRE)).toBe(true);
    expect(s.shows('Code de remise')).toBe(true);
    expect(s.canPress('Un souci ?')).toBe(true);
    expect(m.fenetre, 'no window opened').toBe(null);
  });
});

describe('a door act custody refuses for want of his arrival leaves him the arrival, then his act', () => {
  it('the inspection: the line says Séra has not noted his arrival, « Je suis arrivé » sends it, and he records her accord himself', async () => {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: DOOR };
    const m = freshMonde(DOOR);
    const { s, w } = await aLaPorte([logistics(state), custody(m)]);
    expect(s.canPress('Enregistrer son accord'), ecran(s)).toBe(true);
    // Custody holds no arrival for the attempt the phone stands at.
    m.arrivee = false;

    await s.press('Enregistrer son accord');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(s.shows(PAS_ARRIVE), ecran(s)).toBe(true);
    expect(s.canPress('Je suis arrivé'), `the way out is the arrival: ${ecran(s)}`).toBe(true);
    const arriveesAvant = w.calls.filter((c) => c.path === '/rider/transit/arrive').length;

    await s.press('Je suis arrivé');
    expect(w.calls.filter((c) => c.path === '/rider/transit/arrive').length).toBe(arriveesAvant + 1);
    expect(m.arrivee).toBe(true);
    expect(w.calls.filter((c) => c.path === '/rider/door/inspection'), 'his act is his to send again, never fired for him').toHaveLength(1);
    expect(s.canPress('Enregistrer son accord'), ecran(s)).toBe(true);
    await s.press('Enregistrer son accord');
    expect(s.shows('Code de remise'), ecran(s)).toBe(true);
  });

  it('the proof that fires by itself: refused for want of his arrival on a relaunched phone, it leaves « Je suis arrivé » and a retry, and the code card follows', async () => {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: PREPAID };
    const m = freshMonde(PREPAID);
    const routes = [logistics(state), custody(m)];
    wire(routes);
    const envoi = couperEnvoi('/rider/delivery/evidence');
    const s0 = await mountRider();
    await s0.type(CODE);
    await s0.press('Me connecter');
    await s0.press('Accepter la course');
    await s0.press('Oui', 2);
    await s0.press('Oui', 1);
    await s0.press('Oui', 0);
    await s0.press('Envoyer la vérification');
    await s0.press('Confirmer le départ');
    await s0.press('Je suis arrivé');
    expect(envoi.coupe, 'the proof fired by itself and never left the phone').toBe(true);
    expect(m.preuveTenue).toBe(false);
    // Custody holds no arrival for the attempt the phone stands at.
    m.arrivee = false;

    const { s, w } = await relance(s0, routes);
    expect(s.texts().length, 'the tree survived the relaunch').toBeGreaterThan(0);
    expect(w.calls.some((c) => c.path === '/rider/delivery/evidence'), 'the proof fired by itself').toBe(true);
    expect(s.shows(PAS_ARRIVE), ecran(s)).toBe(true);
    expect(s.canPress('Je suis arrivé'), `the way out is the arrival: ${ecran(s)}`).toBe(true);
    await s.press('Je suis arrivé');
    expect(m.arrivee).toBe(true);
    expect(s.canPress('Réessayer'), ecran(s)).toBe(true);
    await s.press('Réessayer');
    expect(m.preuveTenue).toBe(true);
    await s.press("Continuer l'inspection");
    await s.press('Continuer la remise');
    expect(s.shows('Code de remise'), ecran(s)).toBe(true);
  });

  it('the window\'s end and the road home: refused for want of his arrival, each leaves « Je suis arrivé », and the same act then goes through', async () => {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: DOOR };
    const m = freshMonde(DOOR);
    const { s, w } = await aLaPorte([logistics(state), custody(m)]);
    await s.press('Enregistrer son accord');
    await s.press('Un souci ?');
    await s.press('Argent pas prêt');
    await s.press('Enregistrer la situation');
    expect(s.shows('On attend un peu'), ecran(s)).toBe(true);

    // Custody holds no arrival for this attempt (the TEST sets that state).
    m.arrivee = false;
    m.expire = true;
    await s.press('Vérifier la fin du délai');
    expect(s.shows(PAS_ARRIVE), ecran(s)).toBe(true);
    expect(s.canPress('Je suis arrivé'), ecran(s)).toBe(true);
    await s.press('Je suis arrivé');
    expect(m.arrivee, 'his arrival reached custody').toBe(true);
    await s.press('Vérifier la fin du délai');
    expect(s.shows("La livraison s'arrête ici."), ecran(s)).toBe(true);

    m.arrivee = false;
    await s.press('Enregistrer le retour');
    expect(s.shows(PAS_ARRIVE), ecran(s)).toBe(true);
    // Pack R55 « Retour non enregistré »: his arrival, then the same act again.
    expect(s.texts(), ecran(s)).toContain('Retour non enregistré');
    expect(m.retourOuvert).toBe(false);
    await s.press('Je suis arrivé');
    await s.press('Réessayer');
    expect(m.retourOuvert, 'custody opened the return').toBe(true);

    for (const path of ['/rider/door/expire', '/rider/return/open']) {
      const ids = w.calls.filter((c) => c.path === path).map((c) => c.body?.['command_id']);
      expect(ids, `${path}: the same act, judged afresh after his arrival`).toHaveLength(2);
      expect(ids[0]).toBe(ids[1]);
    }
  });
});

describe('a return already decided, and the door that asks for no second window', () => {
  it('the window decided her return while the answer was lost and the phone was killed: her code is refused because the return is decided, the road home takes the screen, and « Préparer le retour » opens it', async () => {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: PREPAID };
    const m = freshMonde(PREPAID);
    const premier = await aLaPorte([logistics(state), custody(m)], () => perdreReponse('/rider/door/expire'));
    await premier.s.press('Un souci ?');
    await premier.s.press('La cliente ne veut plus');
    await premier.s.press('Enregistrer la situation');
    expect(premier.s.shows('On attend un peu'), ecran(premier.s)).toBe(true);
    m.expire = true;
    await premier.s.press('Vérifier la fin du délai');
    expect(m.expireVers, 'custody decided the return home').toBe('return');
    expect(premier.s.shows("La livraison s'arrête ici."), 'the phone never heard it').toBe(false);

    const { s, w } = await relance(premier.s, [logistics(state), custody(m)]);
    await s.press("Continuer l'inspection");
    await s.press('Continuer la remise');
    expect(s.shows('Code de remise'), ecran(s)).toBe(true);
    await s.type(DROP);
    await s.press('Valider le code');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(m.livree, 'nothing handed over').toBe(false);
    expect(s.shows('Le retour chez le vendeur est déjà décidé.'), ecran(s)).toBe(true);
    expect(s.shows('Code de remise'), 'the code card is behind him now').toBe(false);
    expect(s.canPress('Enregistrer le retour'), ecran(s)).toBe(true);
    await s.press('Enregistrer le retour');
    const ouvert = w.calls.find((c) => c.path === '/rider/return/open');
    expect(ouvert?.body).toMatchObject({ orderId: ORDER, returnSealId: RETSEAL });
    expect(m.retourOuvert).toBe(true);
  });

  it('the window\'s end landed, its answer was lost and the phone was killed: on the relaunched phone the window is still there, « Le temps est passé » is answered as recorded, and « Préparer le retour » opens the road home', async () => {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: PREPAID };
    const m = freshMonde(PREPAID);
    const premier = await aLaPorte([logistics(state), custody(m)], () => perdreReponse('/rider/door/expire'));
    await premier.s.press('Un souci ?');
    await premier.s.press('La cliente ne veut plus');
    await premier.s.press('Enregistrer la situation');
    m.expire = true;
    await premier.s.press('Vérifier la fin du délai');
    expect(m.expireVers, 'custody decided the return home').toBe('return');
    expect(premier.s.shows("La livraison s'arrête ici."), 'the phone never heard it').toBe(false);
    const premiereFin = premier.w.calls.find((c) => c.path === '/rider/door/expire')?.body?.['command_id'];

    const { s, w } = await relance(premier.s, [logistics(state), custody(m)]);
    expect(s.texts().length, 'the tree survived the relaunch').toBeGreaterThan(0);
    await s.press('Un souci ?');
    await s.press('La cliente ne veut plus');
    await s.press('Enregistrer la situation');
    expect(s.shows('On attend un peu'), `the window custody holds is shown again: ${ecran(s)}`).toBe(true);
    expect(s.canPress('Vérifier la fin du délai'), ecran(s)).toBe(true);
    await s.press('Vérifier la fin du délai');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    const fin = w.calls.find((c) => c.path === '/rider/door/expire');
    expect(fin, 'the window\'s end was sent again').toBeDefined();
    expect(fin?.body?.['command_id'], 'a relaunched phone sends under a fresh id').not.toBe(premiereFin);
    expect(s.shows("La livraison s'arrête ici."), `custody's recorded end is the screen: ${ecran(s)}`).toBe(true);
    expect(s.shows('Séra a refusé.'), 'never a refusal for an end custody already holds').toBe(false);
    expect(s.canPress('Enregistrer le retour'), ecran(s)).toBe(true);
    await s.press('Enregistrer le retour');
    const ouvert = w.calls.find((c) => c.path === '/rider/return/open');
    expect(ouvert?.body).toMatchObject({ orderId: ORDER, returnSealId: RETSEAL });
    expect(m.retourOuvert, 'custody opened the return').toBe(true);
    expect(s.texts().includes('Rendre au vendeur'), `the road home is the screen: ${ecran(s)}`).toBe(true);
    expect(s.canPress('SOS'), 'a way out').toBe(true);
  });

  it('a later passage: the door offers her accord, her valid refusal and the call line — no act that asks for a second window — and her refusal takes the road home', async () => {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: DOOR };
    const m = freshMonde(DOOR);
    const { s, w } = await aLaPorte([logistics(state), custody(m)]);
    await s.press('Un souci ?');
    await s.press('Cliente absente');
    await s.press('Enregistrer la situation');
    m.expire = true;
    await s.press('Vérifier la fin du délai');
    expect(m.expireVers).toBe('reschedule');
    expect(s.shows('On repasse un autre jour.'), ecran(s)).toBe(true);
    state.passage = 2;
    state.window = { start: '2026-12-02T10:00:00.000Z', end: '2026-12-02T12:00:00.000Z' };
    await s.poll();
    expect(s.shows('2e passage'), ecran(s)).toBe(true);
    // Pack R52 « Nouveau passage » — read before her door.
    await s.press('Voir le prochain arrêt');

    // Custody keeps ONE window per order: nothing on this door can ask for another.
    expect(s.canPress('Enregistrer son accord')).toBe(true);
    expect(s.canPress('La cliente refuse le colis')).toBe(true);
    expect(s.canPress('Un souci ?'), ecran(s)).toBe(false);
    expect(s.shows('Encore un souci ? Appelez Séra.')).toBe(true);

    await s.press('La cliente refuse le colis');
    await s.press('Oui, intact');
    await s.press('Enregistrer le constat');
    expect(s.shows("La cliente refuse le colis. C'est son droit."), ecran(s)).toBe(true);
    await s.press('Enregistrer le retour');
    expect(m.retourOuvert).toBe(true);
    expect(w.calls.filter((c) => c.path === '/rider/door/refusal'), 'only the first day’s reason').toHaveLength(1);
    expect(w.calls.filter((c) => c.path === '/rider/door/inspection').every((c) => c.body?.['refusalColumn'] !== 'buyer_risk')).toBe(true);
  });
});

describe('absent, she comes back inside her window (card B)', () => {
  it('she no longer wants it: « La cliente ne veut plus » records her refusal in the absence\'s place, the window comes back with the same hour, and its end leads to « Préparer le retour »', async () => {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: DOOR };
    const m = freshMonde(DOOR);
    const { s, w } = await aLaPorte([logistics(state), custody(m)]);
    await s.press('Un souci ?');
    await s.press('Cliente absente');
    await s.press('Enregistrer la situation');
    expect(s.shows('On attend un peu'), ecran(s)).toBe(true);
    const heure = s.texts().find((x) => x.startsWith('Nouvel essai avant :'));
    expect(heure, ecran(s)).toBeDefined();

    await s.press('Réessayer');
    expect(s.canPress('Enregistrer son accord'), ecran(s)).toBe(true);
    expect(s.canPress('La cliente ne veut plus'), `her change of mind is hers to say: ${ecran(s)}`).toBe(true);
    await s.press('La cliente ne veut plus');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(m.fenetre, 'custody put her change of mind in the absence\'s place').toEqual({ reason: 'change_of_mind', payeeDedans: false });
    expect(s.shows('On attend un peu'), `the window is back: ${ecran(s)}`).toBe(true);
    expect(s.texts().find((x) => x.startsWith('Nouvel essai avant :')), 'the same hour').toBe(heure);

    m.expire = true;
    await s.press('Vérifier la fin du délai');
    expect(m.expireVers, 'her change of mind ends in the return').toBe('return');
    expect(s.shows("La livraison s'arrête ici."), ecran(s)).toBe(true);
    await s.press('Enregistrer le retour');
    expect(m.retourOuvert, 'custody opened the return').toBe(true);

    const actes = w.calls.filter((c) => ['/rider/door/refusal', '/rider/door/inspection', '/rider/door/expire', '/rider/return/open'].includes(c.path));
    expect(actes.map((c) => c.path)).toEqual(['/rider/door/refusal', '/rider/door/inspection', '/rider/door/expire', '/rider/return/open']);
    const avis = actes[1]!.body ?? {};
    expect(avis).toMatchObject({ orderId: ORDER, buyerAccepts: false, refusalColumn: 'buyer_risk' });
    expect('definitive' in avis, 'never final on a single order').toBe(false);
    const ids = actes.map((c) => c.body?.['command_id']);
    expect(new Set(ids).size, `each act under its own command id: ${JSON.stringify(ids)}`).toBe(ids.length);
    expect(w.calls.some((c) => c.path === '/rider/delivery/drop'), 'her code was never presented').toBe(false);
  });

  it('a window opened for money: her change of mind is not offered at the door', async () => {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: DOOR };
    const m = freshMonde(DOOR);
    const { s, w } = await aLaPorte([logistics(state), custody(m)]);
    await s.press('Enregistrer son accord');
    await s.press('Un souci ?');
    await s.press('Argent pas prêt');
    await s.press('Enregistrer la situation');
    await s.press('Réessayer');
    expect(s.shows('Code de remise'), `her accord is held: her code is the next step: ${ecran(s)}`).toBe(true);
    await s.type(DROP);
    expect(s.canPress('Valider le code'), `her code, typed, can be sent: ${ecran(s)}`).toBe(true);
    expect(s.shows('Vérifier la fin du délai'), `the window is there: ${ecran(s)}`).toBe(true);
    expect(s.shows('La cliente ne veut plus'), `not on a money window: ${ecran(s)}`).toBe(false);
    expect(w.calls.filter((c) => c.path === '/rider/door/inspection').map((c) => c.body?.['buyerAccepts']), 'her one accord, before the reason; nothing asked again on the money window').toEqual([true]);
    const porte = w.calls.filter((c) => c.path === '/rider/door/inspection' || c.path === '/rider/door/refusal');
    expect(porte.map((c) => [c.path, c.body?.['buyerAccepts'] ?? c.body?.['reasonCode']]), 'her accord comes before the money reason').toEqual([
      ['/rider/door/inspection', true],
      ['/rider/door/refusal', 'insufficient_balance'],
    ]);
  });
});

describe('a later passage says « Appelez Séra » once: a refusal custody names leaves no second call line', () => {
  /** The first passage ends absent into « On repasse un autre jour »; the founder fixes the second. */
  async function deuxiemePassage(mode: string) {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: mode };
    const m = freshMonde(mode);
    const { s, w } = await aLaPorte([logistics(state), custody(m)]);
    await s.press('Un souci ?');
    await s.press('Cliente absente');
    await s.press('Enregistrer la situation');
    m.expire = true;
    await s.press('Vérifier la fin du délai');
    expect(m.expireVers).toBe('reschedule');
    state.passage = 2;
    state.window = { start: '2026-12-02T10:00:00.000Z', end: '2026-12-02T12:00:00.000Z' };
    await s.poll();
    expect(s.shows('2e passage'), ecran(s)).toBe(true);
    // Pack R52 « Nouveau passage » — read before her door.
    await s.press('Voir le prochain arrêt');
    expect(s.shows('Encore un souci ? Appelez Séra.')).toBe(true);
    // The door's acts of the first passage stand: no R33/R35 page again.
    expect(s.shows("Continuer l'inspection")).toBe(false);
    return { s, w, m };
  }
  const appels = (s: Screen): string[] => s.texts().filter((t) => /appelez séra/i.test(t));

  it('pay at the door: her accord refused by custody shows the refusal and one call line; her accord and her refusal are still there to press', async () => {
    const { s, m } = await deuxiemePassage(DOOR);
    m.gardien = false;
    await s.press('Enregistrer son accord');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(s.shows('Séra a refusé.'), ecran(s)).toBe(true);
    expect(appels(s), ecran(s)).toEqual(['Encore un souci ? Appelez Séra.']);
    expect(s.canPress('Enregistrer son accord')).toBe(true);
    expect(s.canPress('La cliente refuse le colis')).toBe(true);
  });

  it('pay at the door: her code refused by custody shows the refusal and one call line; the code card is still there', async () => {
    const { s, m } = await deuxiemePassage(DOOR);
    await s.press('Enregistrer son accord');
    elleAPaye(m);
    m.gardien = false;
    await s.type(DROP);
    await s.press('Valider le code');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(s.shows('Séra a refusé.'), ecran(s)).toBe(true);
    expect(appels(s), ecran(s)).toEqual(['Encore un souci ? Appelez Séra.']);
    expect(s.canPress('Valider le code')).toBe(true);
    expect(m.livree).toBe(false);
  });

  it('prepaid: her refusal under the code card, refused by custody, shows the refusal and one call line; the code card is still there', async () => {
    const { s, m } = await deuxiemePassage(PREPAID);
    m.gardien = false;
    await s.press('La cliente refuse le colis');
    await s.press('Oui, intact');
    await s.press('Enregistrer le constat');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(s.shows('Séra a refusé.'), ecran(s)).toBe(true);
    expect(appels(s), ecran(s)).toEqual(['Encore un souci ? Appelez Séra.']);
    await s.type(DROP);
    expect(s.canPress('Valider le code')).toBe(true);
  });
});

/**
 * ═══ Séra R4 phase 7 — when the door does not go as planned, pack R46–R53 ═══
 *
 * The reason list, what the seal looks like, the wait Séra opened and its
 * answer that the wait is not over, her payment inside the wait, the delivery
 * stopped for today and the new visit Séra fixed: each its own page under
 * « Remise », the parcel still his. Picking an answer sends nothing; the
 * page's one primary action records it. Only Séra's clock ends the wait.
 */
/** What the four-stage strip announces (its accessibility label — no appearance). */
const etape = (s: Screen): string | null => {
  const n = s.tree.root.findAll((x) => typeof x.props['accessibilityLabel'] === 'string' && String(x.props['accessibilityLabel']).startsWith('Étape en cours :'));
  return n.length === 0 ? null : String(n[0]!.props['accessibilityLabel']);
};
const actesSur = (w: { calls: { path: string; body: Record<string, unknown> | null }[] }, path: string) => w.calls.filter((c) => c.path === path);

describe('Séra R4 phase 7 — « Quel est le blocage ? », « On attend un peu », « Délai non terminé », « Livraison interrompue », « Nouveau passage »', () => {
  it('R46: picking a reason sends nothing, « Retour » leaves nothing behind, a reopened list starts empty, and « Enregistrer la situation » sends the last one picked — then R49 with Séra’s hour', async () => {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: PREPAID };
    const m = freshMonde(PREPAID);
    const { s, w } = await aLaPorte([logistics(state), custody(m)]);
    await s.press('Un souci ?');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(s.texts(), ecran(s)).toContain('Quel est le blocage ?');
    expect(etape(s)).toBe('Étape en cours : Remise');
    expect(s.texts(), 'the parcel is still his').toContain('Garde confirmée : vous');
    expect(s.shows('Un souci ?'), 'the list is its own page').toBe(false);
    expect(s.canPress('Enregistrer la situation'), 'nothing picked yet').toBe(false);
    await s.press('Lieu introuvable');
    expect(actesSur(w, '/rider/door/refusal'), 'picking is not recording').toHaveLength(0);
    expect(s.canPress('Enregistrer la situation')).toBe(true);

    await s.press('Retour');
    expect(s.shows('Code de remise'), ecran(s)).toBe(true);
    expect(actesSur(w, '/rider/door/refusal')).toHaveLength(0);

    await s.press('Un souci ?');
    expect(s.canPress('Enregistrer la situation'), `a reopened list starts with nothing picked: ${ecran(s)}`).toBe(false);
    await s.press('Lieu introuvable');
    await s.press('Cliente absente');
    await s.press('Enregistrer la situation');
    expect(actesSur(w, '/rider/door/refusal').map((c) => c.body?.['reasonCode'])).toEqual(['honest_absence']);

    // Pack R49 — the wait: Séra's hour, never a countdown of the phone's.
    expect(s.texts(), ecran(s)).toContain('On attend un peu');
    expect(etape(s)).toBe('Étape en cours : Remise');
    expect(s.texts()).toContain('Garde confirmée : vous');
    expect(s.shows('Délai fourni par Séra')).toBe(true);
    expect(s.shows('Nouvel essai avant : 09:15'), ecran(s)).toBe(true);
    expect(s.shows('Seul Séra peut dire que le délai est fini.')).toBe(true);
    expect(s.canPress('Réessayer')).toBe(true);
    expect(s.canPress('Vérifier la fin du délai')).toBe(true);
    await s.press('Réessayer');
    expect(s.shows('Code de remise'), `back at her door inside the wait: ${ecran(s)}`).toBe(true);
  });

  it('R50: Séra says the wait is not over — its hour stays, there is no second check on that page, « Retour au délai » sends nothing, and the next check is a NEW act Séra judges again — then R53', async () => {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: PREPAID };
    const m = freshMonde(PREPAID);
    const { s, w } = await aLaPorte([logistics(state), custody(m)]);
    await s.press('Un souci ?');
    await s.press('Cliente absente');
    await s.press('Enregistrer la situation');
    await s.press('Vérifier la fin du délai');
    expect(actesSur(w, '/rider/door/expire')).toHaveLength(1);
    expect(s.texts(), ecran(s)).toContain('Délai non terminé');
    expect(etape(s)).toBe('Étape en cours : Remise');
    expect(s.texts()).toContain('Garde confirmée : vous');
    expect(s.shows('Le délai court encore.')).toBe(true);
    expect(s.shows("Revenez au délai, et vérifiez encore à l'heure écrite."), 'the way on is named').toBe(true);
    expect(s.shows('vérifiez à nouveau ici'), 'never « ici » on a page with no check').toBe(false);
    expect(s.shows('Nouvel essai avant : 09:15'), 'the hour Séra gave stays').toBe(true);
    expect(s.shows('Vérifier la fin du délai'), 'no second check from this page').toBe(false);
    expect(m.expireVers).toBeNull();

    await s.press('Retour au délai');
    expect(actesSur(w, '/rider/door/expire'), 'going back sends nothing').toHaveLength(1);
    expect(s.texts(), ecran(s)).toContain('On attend un peu');

    m.expire = true;
    await s.press('Vérifier la fin du délai');
    const ids = actesSur(w, '/rider/door/expire').map((c) => c.body?.['command_id']);
    expect(ids).toHaveLength(2);
    expect(ids[1], 'Séra keeps its first answer under its id: the next check is a new act').not.toBe(ids[0]);
    expect(m.expireVers).toBe('reschedule');

    // Pack R53 — stopped for today, never a dead end.
    expect(s.texts(), ecran(s)).toContain('Livraison interrompue');
    expect(s.shows('On repasse un autre jour.')).toBe(true);
    expect(etape(s)).toBe('Étape en cours : Remise');
    expect(s.texts()).toContain('Garde confirmée : vous');
    expect(s.canPress('Voir la prochaine action')).toBe(true);
    expect(s.canPress('La cliente est là')).toBe(true);
  });

  it('R53 « Voir la prochaine action » reads Séra on his tap: nothing new is said plainly, no network is said plainly, and a new visit is R52 « Nouveau passage » before her door', async () => {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: PREPAID };
    const m = freshMonde(PREPAID);
    // Séra's read can fail on demand (the same 503 logistics answers when down).
    const panne = { on: false };
    const lecturePanne: Route = (path) => (panne.on && path === '/rider/moi' ? { status: 503, json: { ok: false } } : null);
    const { s, w } = await aLaPorte([lecturePanne, logistics(state), custody(m)]);
    await s.press('Un souci ?');
    await s.press('Cliente absente');
    await s.press('Enregistrer la situation');
    m.expire = true;
    await s.press('Vérifier la fin du délai');
    expect(s.texts(), ecran(s)).toContain('Livraison interrompue');

    const lectures = (): number => actesSur(w, '/rider/moi').length;
    const avant = lectures();
    await s.press('Voir la prochaine action');
    expect(lectures(), 'his tap reads Séra now').toBe(avant + 1);
    expect(s.shows('Pas encore de nouvelle de Séra.'), ecran(s)).toBe(true);
    expect(s.texts()).toContain('Livraison interrompue');
    // She came, then went: the page is back without an answer it did not ask.
    await s.press('La cliente est là');
    await s.press("La cliente n'est pas là");
    expect(s.texts(), ecran(s)).toContain('Livraison interrompue');
    expect(s.shows('Pas encore de nouvelle de Séra.'), 'an old read is not said again').toBe(false);
    await s.press('Voir la prochaine action');
    expect(s.shows('Pas encore de nouvelle de Séra.'), ecran(s)).toBe(true);

    panne.on = true;
    await s.press('Voir la prochaine action');
    expect(s.shows('Pas encore de nouvelle de Séra.'), 'a read that did not land says nothing about Séra').toBe(false);
    expect(s.shows('Pas de réponse de Séra.'), ecran(s)).toBe(true);
    expect(s.canPress('Voir la prochaine action'), 'the way on stays').toBe(true);
    panne.on = false;

    // Séra fixed the next visit: his tap brings it, no poll needed.
    state.passage = 2;
    state.window = { start: '2026-12-02T10:00:00.000Z', end: '2026-12-02T12:00:00.000Z' };
    await s.press('Voir la prochaine action');
    expect(s.texts(), ecran(s)).toContain('Nouveau passage');
    expect(etape(s)).toBe('Étape en cours : Remise');
    expect(s.texts()).toContain('Garde confirmée : vous');
    expect(s.shows('2e passage')).toBe(true);
    expect(s.shows('Prochain passage :'), ecran(s)).toBe(true);
    expect(s.shows('Code de remise'), 'the visit is read before her door').toBe(false);
    const actes = w.calls.length;
    await s.press('Voir le prochain arrêt');
    expect(w.calls.length, 'turning the page sends nothing').toBe(actes);
    expect(s.shows('Code de remise'), ecran(s)).toBe(true);
    expect(s.shows('Nouveau passage')).toBe(false);
    await s.type(DROP);
    await s.press('Valider le code');
    expect(m.livree).toBe(true);
  });

  it('R51: Séra says she paid inside the wait — its own page, « Reprendre la remise », then her code once; no money act of any kind', async () => {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: DOOR };
    const m = freshMonde(DOOR);
    const { s, w } = await aLaPorte([logistics(state), custody(m)]);
    await s.press('Enregistrer son accord');
    await s.press('Un souci ?');
    await s.press('Argent pas prêt');
    await s.press('Enregistrer la situation');
    elleAPaye(m);
    await s.press('Vérifier la fin du délai');
    expect(s.texts(), ecran(s)).toContain("Paiement confirmé pendant l'attente");
    expect(etape(s)).toBe('Étape en cours : Remise');
    expect(s.texts()).toContain('Garde confirmée : vous');
    expect(s.shows(PAYE)).toBe(true);
    expect(s.shows('Code de remise')).toBe(false);
    const avant = w.calls.length;
    await s.press('Reprendre la remise');
    expect(w.calls.length, 'resuming sends nothing').toBe(avant);
    expect(s.shows('Code de remise'), ecran(s)).toBe(true);
    expect(s.shows("Accord enregistré. Le paiement reste à confirmer."), 'Séra just said she paid').toBe(false);
    await s.type(DROP);
    await s.press('Valider le code');
    expect(m.livree).toBe(true);
    const apres = w.calls.slice(avant).map((c) => c.path).filter((p) => p !== '/rider/moi');
    expect(apres, 'her code, and nothing else').toEqual(['/rider/delivery/drop']);
  });

  it('R48 « Problème avec le produit »: only the seal is asked, picking sends nothing, « Retour » leaves nothing behind, and the service names the fault', async () => {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: DOOR };
    const m = freshMonde(DOOR);
    const { s, w } = await aLaPorte([logistics(state), custody(m)]);
    await s.press('La cliente refuse le colis');
    expect(s.texts(), ecran(s)).toContain('Problème avec le produit');
    expect(etape(s)).toBe('Étape en cours : Remise');
    expect(s.texts()).toContain('Garde confirmée : vous');
    expect(s.shows('Le scellé Séra est-il intact ?')).toBe(true);
    expect(s.shows('Un souci ?'), 'one problem at a time').toBe(false);
    expect(s.canPress('Enregistrer le constat'), 'nothing picked yet').toBe(false);
    await s.press('Non, abîmé');
    expect(actesSur(w, '/rider/door/inspection'), 'picking is not recording').toHaveLength(0);
    await s.press('Retour');
    expect(s.canPress('Enregistrer son accord'), ecran(s)).toBe(true);
    expect(actesSur(w, '/rider/door/inspection')).toHaveLength(0);

    await s.press('La cliente refuse le colis');
    expect(s.canPress('Enregistrer le constat'), 'a reopened page starts with nothing picked').toBe(false);
    await s.press('Oui, intact');
    await s.press('Enregistrer le constat');
    expect(actesSur(w, '/rider/door/inspection').map((c) => [c.body?.['buyerAccepts'], c.body?.['refusalColumn'], c.body?.['custodySealIntact']])).toEqual([
      [false, 'valid', true],
    ]);
    expect(m.faute, 'the service named it from the seal').toBe('seller');
    expect(s.shows("La cliente refuse le colis. C'est son droit."), ecran(s)).toBe(true);
  });

  it('card B after Séra said the wait is not over (asked from her door): her change of mind brings back « On attend un peu », never « Délai non terminé », and the next check is a new act', async () => {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: DOOR };
    const m = freshMonde(DOOR);
    const { s, w } = await aLaPorte([logistics(state), custody(m)]);
    await s.press('Un souci ?');
    await s.press('Cliente absente');
    await s.press('Enregistrer la situation');
    await s.press('Réessayer');
    await s.press('Vérifier la fin du délai');
    expect(s.shows('Le délai court encore.'), `answered on her door: ${ecran(s)}`).toBe(true);
    expect(s.texts()).not.toContain('Délai non terminé');

    await s.press('La cliente ne veut plus');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(m.fenetre).toEqual({ reason: 'change_of_mind', payeeDedans: false });
    expect(s.texts(), `the renamed wait, not an old answer: ${ecran(s)}`).toContain('On attend un peu');
    expect(s.texts()).not.toContain('Délai non terminé');
    expect(s.canPress('Vérifier la fin du délai'), ecran(s)).toBe(true);

    m.expire = true;
    await s.press('Vérifier la fin du délai');
    const ids = actesSur(w, '/rider/door/expire').map((c) => c.body?.['command_id']);
    expect(ids).toHaveLength(2);
    expect(ids[1], 'the renamed wait is a new question').not.toBe(ids[0]);
    expect(m.expireVers).toBe('return');
    expect(s.shows("La livraison s'arrête ici."), ecran(s)).toBe(true);
  });

  it('a new visit forgets the last visit’s open page: R48 open with a pick, Séra fixes passage 2 — R52, then her accord asked afresh, no problem page, nothing picked', async () => {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: DOOR };
    const m = freshMonde(DOOR);
    const { s, w } = await aLaPorte([logistics(state), custody(m)]);
    await s.press('Un souci ?');
    await s.press('Cliente absente');
    await s.press('Enregistrer la situation');
    m.expire = true;
    await s.press('Vérifier la fin du délai');
    expect(s.texts(), ecran(s)).toContain('Livraison interrompue');
    await s.press('La cliente est là');
    await s.press('La cliente refuse le colis');
    expect(s.texts(), ecran(s)).toContain('Problème avec le produit');
    await s.press('Non, abîmé');

    state.passage = 2;
    state.window = { start: '2026-12-02T10:00:00.000Z', end: '2026-12-02T12:00:00.000Z' };
    await s.poll();
    expect(s.texts(), ecran(s)).toContain('Nouveau passage');
    await s.press('Voir le prochain arrêt');
    expect(s.texts(), `the last visit's page stays behind: ${ecran(s)}`).not.toContain('Problème avec le produit');
    expect(s.canPress('Enregistrer son accord'), ecran(s)).toBe(true);
    await s.press('La cliente refuse le colis');
    expect(s.canPress('Enregistrer le constat'), 'nothing picked from the last visit').toBe(false);
    expect(actesSur(w, '/rider/door/inspection'), 'nothing was recorded on the way').toHaveLength(0);
  });

  it('a new visit closes « Quel est le blocage ? » left open: Séra fixes passage 2 while the list is up — R52, then her door, no list, nothing sent', async () => {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: PREPAID };
    const m = freshMonde(PREPAID);
    const { s, w } = await aLaPorte([logistics(state), custody(m)]);
    await s.press('Un souci ?');
    await s.press('Cliente absente');
    expect(s.texts(), ecran(s)).toContain('Quel est le blocage ?');

    state.passage = 2;
    state.window = { start: '2026-12-02T10:00:00.000Z', end: '2026-12-02T12:00:00.000Z' };
    await s.poll();
    expect(s.texts(), ecran(s)).toContain('Nouveau passage');
    await s.press('Voir le prochain arrêt');
    expect(s.texts(), `the last visit's list stays behind: ${ecran(s)}`).not.toContain('Quel est le blocage ?');
    // A new visit opens on her door's first page again (pack R33).
    expect(s.canPress("Continuer l'inspection"), ecran(s)).toBe(true);
    expect(actesSur(w, '/rider/door/refusal'), 'picking was never recording').toHaveLength(0);
  });
});

describe('pack 09 — « Le paiement reste à confirmer » only while Séra has not said she paid', () => {
  it('her accord recorded: the code page says the payment is still open; a reason Séra answers « déjà payé » takes the line away', async () => {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: DOOR };
    const m = freshMonde(DOOR);
    const { s, w } = await aLaPorte([logistics(state), custody(m)]);
    await s.press('Enregistrer son accord');
    expect(s.shows('Code de remise'), ecran(s)).toBe(true);
    expect(s.shows('Accord enregistré. Le paiement reste à confirmer.'), ecran(s)).toBe(true);
    elleAPaye(m);
    await s.press('Un souci ?');
    await s.press('Argent pas prêt');
    await s.press('Enregistrer la situation');
    expect(actesSur(w, '/rider/door/refusal')).toHaveLength(1);
    expect(s.shows('Elle a déjà payé'), ecran(s)).toBe(true);
    expect(s.shows('Code de remise'), ecran(s)).toBe(true);
    expect(s.shows('Le paiement reste à confirmer'), 'Séra just said she paid').toBe(false);
  });
});

describe('pack 02 — Android Back on a door page with its own « Retour »', () => {
  it('R46: Back is its « Retour » — the list closes, nothing is recorded, a reopened list starts empty; on her door Back is the phone\'s', async () => {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: PREPAID };
    const m = freshMonde(PREPAID);
    const { s, w } = await aLaPorte([logistics(state), custody(m)]);
    await s.press('Un souci ?');
    await s.press('Lieu introuvable');
    const retour = await s.back();
    expect(retour.handled, 'Back left the app from the list').toBe(true);
    expect(s.texts(), ecran(s)).not.toContain('Quel est le blocage ?');
    expect(s.shows('Code de remise'), ecran(s)).toBe(true);
    expect(actesSur(w, '/rider/door/refusal'), 'Back recorded the reason picked').toHaveLength(0);
    await s.press('Un souci ?');
    expect(s.canPress('Enregistrer la situation'), 'a reopened list starts with nothing picked').toBe(false);
    await s.press('Retour');
    const porte = await s.back();
    expect(porte.handled, 'a closed list still holds Back').toBe(false);
    expect(s.shows('Code de remise'), ecran(s)).toBe(true);
  });

  it('R48: Back is its « Retour » — the seal question closes, her accord page is back, nothing is recorded', async () => {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: DOOR };
    const m = freshMonde(DOOR);
    const { s, w } = await aLaPorte([logistics(state), custody(m)]);
    await s.press('La cliente refuse le colis');
    await s.press('Non, abîmé');
    expect((await s.back()).handled).toBe(true);
    expect(s.texts(), ecran(s)).not.toContain('Problème avec le produit');
    expect(s.canPress('Enregistrer son accord'), ecran(s)).toBe(true);
    expect(actesSur(w, '/rider/door/inspection'), 'Back recorded her refusal').toHaveLength(0);
  });

  it('R50: Back is « Retour au délai » — the wait is back with Séra\'s hour, and nothing is sent', async () => {
    const state: CourseState = { status: 'active_unacknowledged', paymentMode: PREPAID };
    const m = freshMonde(PREPAID);
    const { s, w } = await aLaPorte([logistics(state), custody(m)]);
    await s.press('Un souci ?');
    await s.press('Cliente absente');
    await s.press('Enregistrer la situation');
    await s.press('Vérifier la fin du délai');
    expect(s.texts(), ecran(s)).toContain('Délai non terminé');
    expect((await s.back()).handled).toBe(true);
    expect(s.texts(), ecran(s)).toContain('On attend un peu');
    expect(s.shows('Nouvel essai avant : 09:15'), ecran(s)).toBe(true);
    expect(actesSur(w, '/rider/door/expire'), 'Back sent nothing').toHaveLength(1);
  });
});
