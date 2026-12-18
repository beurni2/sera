import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route } from './rendu';
import { __resetFiles } from './doubles/expo-file-system';
import { __modeChargement } from './doubles/expo-audio';
import { accepte, affectation, fenetreExpiree, fenetreOuverte, moi, scelle, trajet } from './doubles/reponses-sera';

/**
 * ═══ RENDU-COLIS-FIN — EVERY ARTICLE OF THE BAG HAS A ROAD, ON THE RIDER'S SCREEN ═══
 *
 * Sera-Build-Spec §6.5: the package goes home in the return bag, custody
 * staying with the courier until the supplier's two-key handoff; §6.4: a
 * window that passes without a buyer-fault escalation is a reschedule the
 * founder settles. The road, as the phone really allows it: a pay-at-door
 * package of two articles; she refuses the pagne for a real problem (into the
 * return bag at once) and keeps the sandals, whose payment then fails at the
 * provider (« Un souci ? » → « Panne du paiement »); the window passes. The
 * sandals wait for the founder while the pagne is already going home; he
 * sends them home too. This walk asks the four questions on that road: the
 * tree survives every tap and every minute of the wait · during the wait a
 * way on stays in reach · « Préparer le retour » is present, pressable and
 * reaches the sandals' own ledger · the rider reaches the two keys and
 * « Revenir en service ». The buyer who comes back after the window passed
 * (« La cliente est là ») is walked on that package and on a course of one
 * pay-at-door order (`seul`: the session carries no package, as the real
 * Worker answers it): custody asks that visit's own accord before her code,
 * so the walks read each inspection's command id off the wire.
 *
 * ⚠ WHAT THE STAND-INS ANSWER. Only `globalThis.fetch` is faked; nothing of the
 * app is stubbed. Logistics' `/rider/moi` follows what the real logistics
 * Worker answers on this road. `services/logistics-service/test/colis-fin.e2e.test.ts`
 * (« pay at the door: she refuses A into the return bag… ») asserts on both
 * real Workers the session the rider reads while the founder decides — the
 * pagne `en_retour` with the rider's return key, the sandals `en_cours`, no
 * decision, no seller key, the course window and ack deadline kept, the
 * manifest's stops livraison+retour — and after his decision: its instant,
 * the sandals still `en_cours`, the return the one stop left. The steps around
 * them follow the logistics seam tests the other package walks cite: the
 * manifest goes ramassage+livraison → livraison once custody is with the
 * rider; the sandals' window and its passing are custody's alone and the
 * session does not carry them; the supplier's confirmation adds its instant
 * and the seller key in a later step; the course is gone from the session
 * once both articles are handed back.
 * Custody is ONE LEDGER PER ORDER with each command id remembered per order
 * and its answer replayed, on custody-spine's bounds: the attempt's one
 * inspection (an accepted one answered as recorded, `duplicate: true`; a
 * contrary act `inspection_already_accepted` / `inspection_already_refused_valid`;
 * a return opened or decided `return_in_progress`); « Un souci ? » opens THAT
 * order's one window (`ladder_already_open` after), refuses the absence reasons
 * once she inspected (`buyer_was_present`) and any reason but her change of
 * mind once her door leg is paid (`door_already_paid`); `expireWindow` answers
 * `window_not_expired` before custody's clock passed it, then `reschedule` for
 * a non-escalating reason, which ends the attempt and clears its inspection
 * where custody-spine.ts:1128 does — the next visit gets its own one inspection; a pay-at-door drop needs THAT order's accepted
 * inspection and provider-confirmed door leg; a door act before custody holds
 * the arrival — the window's expiry, and the opening of a return decided at
 * her door (never the founder's) among them — is `not_arrived`, not logged;
 * `openReturn` opens only on a valid refusal, a ladder ended on `return`, or
 * the founder's decision applied to THAT order (`no_valid_rejection`
 * otherwise) and only with the course's return seal; `completeReturnHandover`
 * only on an open return and the pair armed on THAT file. What custody
 * answers again (custody-do): the window's end sent again while nothing has
 * closed its road since — not delivered, not going home, no founder's return
 * over it — is the end it recorded, `duplicate: true`, logging nothing; a
 * window's end on a delivered order is `order_already_delivered`, before any
 * other refusal (custody-spine `escalateExpiredWindow`:
 * « if (this.eligibilityEmittedForOrder.has(this.chain.order_id)) { return { ok: false, reason: 'order_already_delivered' }; } »); a
 * return opens once — the same seal again answers `return_opened` with
 * `duplicate: true`, another seal `return_in_progress`; after the handover the
 * same two keys answer it as recorded, `duplicate: true`, logging nothing,
 * other keys `return_not_open`; a proof sent while the return is decided or
 * open is `return_in_progress`, after the held-proof answer. What it does NOT
 * model: the wires between the two Workers — the logistics seam test owns them.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const A = 'ord-colis-fin-a';
const B = 'ord-colis-fin-b';
const SEAL = 'SC-4K7M-9PQR';
const RETSEAL = 'RS-7Q2N-4KPM';
const PICKUP = 'K7M-9PQ';
const DROP = 'DROP-COLIS-FIN';
const TASK = 'task-colis-fin-1';
const PORTE = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR';
const CLE_COURSIER = 'R84-TYX';
const CLE_VENDEUR = 'F2N-8QW';
const WINDOW_END = '2026-12-01T09:15:00.000Z';
const DECIDE_AT = '2026-12-01T10:00:00.000Z';
const ACK_DEADLINE = '2026-12-01T08:05:00.000Z';
const WIN = { start: '2026-12-01T09:00:00.000Z', end: '2026-12-01T16:00:00.000Z' };
/** The 2nd passage the founder fixes: the follow-up task and its window (custody's chain keeps the first task). */
const TASK_2 = 'task-colis-fin-2';
const WIN_2 = { start: '2026-12-02T09:00:00.000Z', end: '2026-12-02T16:00:00.000Z' };
/** What the phone says while part of the package rides home and the rest waits for Séra. */
const NON_REPASSE = 'Pas de nouveau passage : une partie du colis repart chez le vendeur.';
const GARDEZ_TOUT = 'Gardez tout le colis avec vous. Séra vous dira ici quoi faire.';
const ESCALATING = ['insufficient_balance', 'change_of_mind', 'repeated_abuse', 'fraud'];
const ABSENCE = ['honest_absence', 'unusable_location'];

type Etat = 'en_cours' | 'livree' | 'en_retour' | 'retournee';
/** The manifest's stops, as the real Worker moved them on this road. */
type Etapes = 'ramassage' | 'livraison' | 'livraison_retour' | 'retour';

interface CourseState {
  status: 'active_unacknowledged' | 'acknowledged';
  etapes: Etapes;
  etats: Record<string, Etat>;
  codeRetour: string | null;
  retourConfirmeAt: string | null;
  codeRetourFournisseur: string | null;
  retourDecideAt: string | null;
  closed: boolean;
  /** A course of ONE pay-at-door order (the pagne alone): no package on the session. */
  seul?: boolean;
  /** 2 once the founder fixed the next passage: the session carries the follow-up task and its window. */
  passage?: number;
}

const ASSIGNMENT = 'as-colis-fin-1';
const tacheDe = (state: CourseState): string => ((state.passage ?? 1) >= 2 ? TASK_2 : TASK);
const stop = (kind: 'ramassage' | 'livraison' | 'retour', taskId: string) => ({ stopId: `${kind}-${ASSIGNMENT}`, kind, assignmentId: ASSIGNMENT, taskId, orderId: A });

const tenu = (state: CourseState, orderId: string): boolean => state.etats[orderId] !== 'livree' && state.etats[orderId] !== 'retournee';
const ordres = (state: CourseState): string[] => (state.seul === true ? [A] : [A, B]);

/** The rider's manifest (logistics-do), as recorded on the real Worker at each step. */
function manifeste(state: CourseState): Record<string, unknown> {
  if (state.closed) {
    return { id: 'man-rider-colis-fin', riderId: 'rider-colis-fin', version: 1, orderedStops: [], custodyInventory: [], status: 'closed', stops: [], currentStop: null, custodyReadings: [] };
  }
  const t = tacheDe(state);
  const stops = {
    ramassage: [stop('ramassage', t), stop('livraison', t)],
    livraison: [stop('livraison', t)],
    livraison_retour: [stop('livraison', t), stop('retour', t)],
    retour: [stop('retour', t)],
  }[state.etapes];
  const avecLui = state.etapes !== 'ramassage';
  return {
    id: 'man-rider-colis-fin', riderId: 'rider-colis-fin', version: 3,
    orderedStops: stops.map((x) => x.stopId),
    // What he still holds: an article handed over or handed back has left his hands.
    custodyInventory: avecLui ? ordres(state).filter((o) => tenu(state, o)).map((o) => `pkg-${o}`) : [],
    status: 'active', stops, currentStop: stops[0],
    custodyReadings: ordres(state).map((orderId) => ({ orderId, reading: avecLui && tenu(state, orderId) ? 'coursier' : 'ailleurs', asOf: '2026-12-01T08:00:00.000Z' })),
  };
}

/** Logistics' `/rider/moi` for a package course (logistics-do `riderView` + `colisVue`). */
function logistics(state: CourseState): Route {
  return (path) => {
    if (path === '/rider/moi') {
      return moi({
        riderId: 'rider-colis-fin',
        manifest: manifeste(state),
        finDeServiceAutorisee: false,
        assignment: state.closed ? null : affectation({
          assignmentId: ASSIGNMENT,
          taskId: tacheDe(state),
          orderId: A,
          status: state.status,
          ackDeadline: ACK_DEADLINE,
          location: { landmark: 'La pharmacie du marché', directions: 'Après le carrefour', zone: 'Gounghin, Ouagadougou', maskedRelay: '' },
          codeRamassage: state.status === 'acknowledged' ? 'ABC-DEF' : null,
          // The supplier confirms the stall code he is given once he accepted (logistics' rule).
          ramassageConfirmeAt: state.status === 'acknowledged' ? '2026-12-01T08:00:00.000Z' : null,
          codeVerification: state.status === 'acknowledged' ? PICKUP : null,
          codeScelle: state.status === 'acknowledged' ? SEAL : null,
          codeScelleRetour: state.status === 'acknowledged' ? RETSEAL : null,
          paymentMode: PORTE,
          codeRetour: state.codeRetour,
          retourConfirmeAt: state.retourConfirmeAt,
          codeRetourFournisseur: state.codeRetourFournisseur,
          passage: state.passage ?? 1,
          window: (state.passage ?? 1) >= 2 ? WIN_2 : WIN,
          chaine: { taskId: TASK, packageId: `pkg-${A}` },
          retourDecideAt: state.retourDecideAt,
          colis: state.seul === true ? null : {
            packageId: 'col-colis-fin-1',
            articles: [
              { orderId: A, libelle: 'Le pagne wax', chaine: { taskId: TASK, packageId: `pkg-${A}` }, etat: state.etats[A] },
              { orderId: B, libelle: 'Les sandales', chaine: { taskId: TASK, packageId: `pkg-${B}` }, etat: state.etats[B] },
            ],
          },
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

interface Ledger {
  pickupUsed: boolean;
  verified: boolean;
  sealed: boolean;
  /** Custody holds the rider's arrival on this order's file. */
  arrivee: boolean;
  evidence: boolean;
  /** The attempt's one inspection. */
  inspection: 'accepted' | 'valid_rejection' | null;
  faute: 'seller' | 'sera' | null;
  /** The provider confirmed THIS order's door leg. */
  doorPaid: boolean;
  /** The ONE §6.4 window on this order, by its reason. */
  ladder: string | null;
  expiredInto: 'return' | 'reschedule' | null;
  /** The window's end custody answered 200 on THIS order — what it answers again while the road stands. */
  fin: { status: number; json: Record<string, unknown> } | null;
  /** The founder's « Renvoyer au vendeur » landed on THIS order's file. */
  returnDecided: boolean;
  returnOpen: boolean;
  /** The two keys logistics armed on THIS order's file. */
  cles: { rider: string; seller: string } | null;
  returned: boolean;
  delivered: boolean;
}

interface World {
  readonly ledgers: Record<string, Ledger>;
  readonly recorded: Map<string, { status: number; json: Record<string, unknown> }>;
  /** Custody's clock says the window has passed. The TEST moves it, as time would. */
  expired: boolean;
}

const freshLedger = (): Ledger => ({
  pickupUsed: false, verified: false, sealed: false, arrivee: false, evidence: false, inspection: null, faute: null, doorPaid: false,
  ladder: null, expiredInto: null, fin: null, returnDecided: false, returnOpen: false, cles: null, returned: false, delivered: false,
});
const freshWorld = (): World => ({ ledgers: { [A]: freshLedger(), [B]: freshLedger() }, recorded: new Map(), expired: false });

/** Custody's rider door, one ledger per order, on the bounds stated at the top. */
function custody(world: World): Route {
  return (path, body) => {
    if (!path.startsWith('/rider/')) return null;
    const orderId = String(body?.['orderId']);
    const l = world.ledgers[orderId];
    if (l === undefined) return { status: 404, json: { ok: false, reason: 'order_not_open' } };
    const key = `${orderId}|${String(body?.['command_id'])}`;
    const prior = world.recorded.get(key);
    if (prior !== undefined) return { status: prior.status, json: { ...prior.json, duplicate: true } };
    const commit = (answer: { status: number; json: Record<string, unknown> }) => {
      world.recorded.set(key, answer);
      return answer;
    };
    if (path === '/rider/verification') {
      if (l.pickupUsed || body?.['presentedPickupCode'] !== PICKUP) return commit({ status: 409, json: { ok: false, reason: 'pickup_code_refused' } });
      l.pickupUsed = true;
      l.verified = true;
      return commit({ status: 200, json: { ok: true, kind: 'accepted', ledgerSeq: 1, chainValid: true } });
    }
    if (path === '/rider/custody/begin') {
      if (!l.verified) return commit({ status: 409, json: { ok: false, reason: 'verification_not_accepted' } });
      if (body?.['custodySealId'] !== SEAL) return commit({ status: 409, json: { ok: false, reason: 'seal_missing_or_mismatched' } });
      l.sealed = true;
      return commit(scelle({ taskId: TASK, packageId: `pkg-${orderId}` }));
    }
    if (path === '/rider/transit/depart') return commit(l.sealed ? trajet('departed') : { status: 409, json: { ok: false, reason: 'custody_not_with_courier' } });
    if (path === '/rider/transit/arrive') {
      l.arrivee = true;
      return commit(trajet('arrived'));
    }
    // custody-do: refused at the route before the act reaches the file — nothing is logged.
    // The window's expiry too; opening a return asks for it only when the
    // return was decided at her door, never on the dispatcher's.
    const porte = path === '/rider/delivery/evidence' || path === '/rider/door/inspection' || path === '/rider/door/refusal' ||
      path === '/rider/door/expire' ||
      (path === '/rider/return/open' && !l.returnOpen && !l.returnDecided && (l.inspection === 'valid_rejection' || l.expiredInto === 'return'));
    if (porte && !l.arrivee) return { status: 409, json: { ok: false, reason: 'not_arrived' } };
    if (path === '/rider/delivery/evidence') {
      if (l.evidence) return commit({ status: 409, json: { ok: false, reason: 'evidence_already_submitted' } });
      // A parcel going home takes no delivery proof; a proof already held answers as held, first.
      if (l.inspection === 'valid_rejection' || l.returnOpen || l.expiredInto === 'return' || l.returnDecided) {
        return commit({ status: 409, json: { ok: false, reason: 'return_in_progress' } });
      }
      const bundle = body?.['bundle'] as Record<string, unknown> | undefined;
      if (bundle?.['taskId'] !== TASK || bundle?.['packageId'] !== `pkg-${orderId}` || bundle?.['custodySealId'] !== SEAL) {
        return commit({ status: 409, json: { ok: false, reason: 'evidence_chain_mismatch' } });
      }
      l.evidence = true;
      return commit({ status: 200, json: { ok: true, status: 'evidence_recorded' } });
    }
    if (path === '/rider/door/inspection') {
      const choix = body?.['buyerAccepts'] === true ? 'accepted' : body?.['refusalColumn'] === 'valid' ? 'valid_rejection' : 'autre';
      if (l.inspection === 'accepted') {
        return commit(choix === 'accepted'
          ? { status: 200, json: { ok: true, kind: 'accepted', duplicate: true } }
          : { status: 409, json: { ok: false, reason: 'inspection_already_accepted' } });
      }
      if (l.inspection === 'valid_rejection') {
        return commit(choix === 'valid_rejection'
          ? { status: 200, json: { ok: true, kind: 'valid_rejection', faultClass: l.faute, duplicate: true } }
          : { status: 409, json: { ok: false, reason: 'inspection_already_refused_valid' } });
      }
      if (l.returnOpen || l.expiredInto === 'return' || l.returnDecided) return commit({ status: 409, json: { ok: false, reason: 'return_in_progress' } });
      if (choix === 'accepted') {
        l.inspection = 'accepted';
        return commit({ status: 200, json: { ok: true, kind: 'accepted' } });
      }
      if (choix !== 'valid_rejection') return commit({ status: 409, json: { ok: false, reason: 'refusal_column_missing' } });
      l.inspection = 'valid_rejection';
      l.faute = body?.['custodySealIntact'] === true ? 'seller' : 'sera';
      return commit({ status: 200, json: { ok: true, kind: 'valid_rejection', faultClass: l.faute } });
    }
    if (path === '/rider/door/refusal') {
      if (l.delivered) return commit({ status: 409, json: { ok: false, reason: 'order_already_delivered' } });
      if (!l.sealed) return commit({ status: 409, json: { ok: false, reason: 'refusal_before_custody' } });
      if (l.inspection === 'valid_rejection' || l.returnOpen) return commit({ status: 409, json: { ok: false, reason: 'return_in_progress' } });
      const reason = String(body?.['reasonCode']);
      if (l.doorPaid && reason !== 'change_of_mind') return commit({ status: 409, json: { ok: false, reason: 'door_already_paid' } });
      if (l.inspection === 'accepted' && ABSENCE.includes(reason)) return commit({ status: 409, json: { ok: false, reason: 'buyer_was_present' } });
      if (l.ladder !== null) return commit({ status: 409, json: { ok: false, reason: 'ladder_already_open' } });
      l.ladder = reason;
      return commit(fenetreOuverte({ taskId: TASK, orderId, family: 'retry', reasonCode: l.ladder, faultClass: reason === 'provider_failure' ? 'payment_provider' : 'buyer', number: 1, windowExpiresAt: WINDOW_END }));
    }
    if (path === '/rider/door/expire') {
      // The end sent again while nothing has closed its road: the end on record, nothing logged.
      if (l.fin !== null && !l.delivered && l.inspection !== 'valid_rejection' && !l.returnOpen && !l.returnDecided) {
        return { status: 200, json: { ...l.fin.json, duplicate: true } };
      }
      // A delivered order's window has nothing left to end: custody says so first.
      if (l.delivered) return commit({ status: 409, json: { ok: false, reason: 'order_already_delivered' } });
      if (l.inspection === 'valid_rejection' || l.returnOpen) return commit({ status: 409, json: { ok: false, reason: 'return_in_progress' } });
      if (l.ladder === null) return commit({ status: 409, json: { ok: false, reason: 'no_buyer_fault_refusal' } });
      if (l.expiredInto !== null || l.returnDecided) return commit({ status: 409, json: { ok: false, reason: 'attempt_out_of_sequence' } });
      if (!world.expired) return commit({ status: 409, json: { ok: false, reason: 'window_not_expired' } });
      const family = ESCALATING.includes(l.ladder) ? 'return' : 'reschedule';
      l.expiredInto = family;
      // custody-spine: a reschedule ends this attempt — the next passage gets its own one inspection.
      if (family === 'reschedule') l.inspection = null;
      l.fin = fenetreExpiree({ taskId: TASK, orderId, family, reasonCode: l.ladder, faultClass: l.ladder === 'provider_failure' ? 'payment_provider' : 'buyer', number: 2 });
      return commit(l.fin);
    }
    if (path === '/rider/delivery/drop') {
      if (l.inspection === 'valid_rejection' || l.returnOpen || l.returnDecided) return commit({ status: 409, json: { ok: false, reason: 'return_in_progress' } });
      if (l.inspection !== 'accepted') return commit({ status: 409, json: { ok: false, reason: 'inspection_not_accepted' } });
      if (!l.doorPaid) return commit({ status: 409, json: { ok: false, reason: 'door_payment_not_confirmed' } });
      if (body?.['dropCode'] !== DROP) return commit({ status: 409, json: { ok: false, reason: 'drop_code_refused' } });
      l.delivered = true;
      return commit({ status: 200, json: { ok: true, status: 'custody_with_customer' } });
    }
    if (path === '/rider/return/open') {
      // A return opens once (only ever with the course's seal): the same seal again is the opening on record; another is refused.
      if (l.returnOpen) {
        return commit(body?.['returnSealId'] === RETSEAL
          ? { status: 200, json: { ok: true, kind: 'return_opened', duplicate: true } }
          : { status: 409, json: { ok: false, reason: 'return_in_progress' } });
      }
      if (l.inspection !== 'valid_rejection' && l.expiredInto !== 'return' && !l.returnDecided) return commit({ status: 409, json: { ok: false, reason: 'no_valid_rejection' } });
      if (body?.['returnSealId'] !== RETSEAL) return commit({ status: 409, json: { ok: false, reason: 'return_seal_refused' } });
      l.returnOpen = true;
      return commit({ status: 200, json: { ok: true, kind: 'return_opened' } });
    }
    if (path === '/rider/return/handover') {
      // The same two keys after the return closed: the handover on record, nothing logged.
      if (l.returned && l.cles !== null && body?.['sellerKey'] === l.cles.seller && body?.['riderKey'] === l.cles.rider) {
        return { status: 200, json: { ok: true, kind: 'returned_to_supplier', duplicate: true } };
      }
      if (!l.returnOpen || l.returned) return commit({ status: 409, json: { ok: false, reason: 'return_not_open' } });
      if (l.cles === null || body?.['sellerKey'] !== l.cles.seller || body?.['riderKey'] !== l.cles.rider) {
        return commit({ status: 409, json: { ok: false, reason: 'return_two_key_refused' } });
      }
      l.returned = true;
      return commit({ status: 200, json: { ok: true, kind: 'returned_to_supplier' } });
    }
    return null;
  };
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

type Calls = ReturnType<typeof wire>['calls'];
const actes = (calls: Calls, path: string) => calls.filter((c) => c.path === path).map((c) => ({ orderId: c.body?.['orderId'], body: c.body }));
/** The command ids of every door inspection sent for one order, in order. */
const inspectionsDe = (calls: Calls, orderId: string): string[] =>
  actes(calls, '/rider/door/inspection').filter((f) => f.orderId === orderId).map((f) => String(f.body?.['command_id']));

/** The app closed and opened again on the same phone: the rider signs in, the worlds are unchanged. */
async function relance(s: Awaited<ReturnType<typeof mountRider>>, routes: readonly Route[]) {
  s.unmount();
  const w = wire(routes);
  const s2 = await mountRider();
  await s2.type(CODE);
  await s2.press('Me connecter');
  return { s: s2, w };
}

/**
 * To the door of a pay-at-door course and her « yes » there — the pagne alone,
 * or the pagne and the sandals both kept — then her payment fails at the
 * provider and the window passes: custody reschedules and its attempt's
 * inspection ends with it (custody-spine.ts:1128).
 */
async function jusquAuReport(seul: boolean) {
  const ordresCourse = seul ? [A] : [A, B];
  const state: CourseState = {
    status: 'active_unacknowledged', etapes: 'ramassage', etats: Object.fromEntries(ordresCourse.map((o) => [o, 'en_cours' as Etat])),
    codeRetour: null, retourConfirmeAt: null, codeRetourFournisseur: null, retourDecideAt: null, closed: false, seul,
  };
  const world = freshWorld();
  const routes = [logistics(state), custody(world)];
  const w = wire(routes);
  const s = await mountRider();
  await s.type(CODE);
  await s.press('Me connecter');
  await s.press('Accepter la course');
  await s.press('Oui', 2);
  await s.press('Oui', 1);
  await s.press('Oui', 0);
  await s.press('Envoyer la vérification');
  state.etapes = 'livraison';
  await s.press('Confirmer le départ');
  await s.press('Je suis arrivé');
  if (seul) {
    // Pack R33, then R36: her accord is the second page of a single order's door.
    await s.press("Continuer l'inspection");
    await s.press('Enregistrer son accord');
  } else {
    if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
    await s.press('La cliente le garde');
    if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
    await s.press('La cliente le garde');
    expect(s.shows('2 articles à remettre.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
  }
  for (const o of ordresCourse) expect(world.ledgers[o]!.inspection, `her accord on ${o}`).toBe('accepted');
  await s.press('Un souci ?');
  await s.press('Panne du paiement');
  await s.press('Enregistrer la situation');
  world.expired = true;
  await s.press('Vérifier la fin du délai');
  for (const o of ordresCourse) {
    expect(world.ledgers[o]!.expiredInto, `on screen: ${JSON.stringify(s.texts())}`).toBe('reschedule');
    expect(world.ledgers[o]!.inspection, 'the window ended the attempt and its inspection').toBeNull();
  }
  expect(s.shows('On repasse un autre jour.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
  return { s, w, state, world, routes, ordresCourse };
}

/** Her accord at the 2nd passage, on every article she keeps: each a NEW act custody records, never the first visit's answer replayed. */
async function accordDuDeuxiemePassage(s: Awaited<ReturnType<typeof mountRider>>, calls: () => Calls, world: World, ordresCourse: readonly string[], seul: boolean, premieres: Record<string, string>, relancee = false) {
  expect(s.shows('2e passage'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
  // Pack R52 « Nouveau passage » — read before her door.
  await s.press('Voir le prochain arrêt');
  // A relaunched phone holds none of the first passage's acts: a single
  // order's door opens on its own first page again (pack R33).
  if (seul && relancee) await s.press("Continuer l'inspection");
  // A package's door opens on its list again: a new visit (pack R40).
  if (!seul) {
    expect(s.shows('Articles du colis'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.press('Vérifier le premier article');
  }
  const accord = seul ? 'Enregistrer son accord' : 'La cliente le garde';
  for (const _ of ordresCourse) {
    expect(s.canPress(accord), `this passage's accord is in reach — on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.press(accord);
  }
  for (const o of ordresCourse) {
    const ids = inspectionsDe(calls(), o);
    const nouvelle = ids.at(-1)!;
    expect(nouvelle, `the 2nd passage never reuses the first passage's command on ${o}`).not.toBe(premieres[o]);
    expect(world.recorded.get(`${o}|${nouvelle}`)?.json, `recorded as new on ${o}, not replayed`).toEqual({ ok: true, kind: 'accepted' });
    expect(world.ledgers[o]!.inspection, `custody holds this passage's accord on ${o}`).toBe('accepted');
  }
  // Pack R45: each article's own outcome before her code.
  if (!seul) {
    expect(s.shows('Bilan des articles'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.press('Continuer la course');
  }
}

/**
 * The road to the wait, on the phone as it really allows it: the pagne into
 * the return bag at her door, the sandals kept, their payment failing at the
 * provider, the window passing. Answers the screen, the wire and the worlds.
 */
async function jusquALAttente(reseau?: () => void) {
  const state: CourseState = {
    status: 'active_unacknowledged', etapes: 'ramassage', etats: { [A]: 'en_cours', [B]: 'en_cours' },
    codeRetour: null, retourConfirmeAt: null, codeRetourFournisseur: null, retourDecideAt: null, closed: false,
  };
  const world = freshWorld();
  const routes = [logistics(state), custody(world)];
  const w = wire(routes);
  // The ports take `fetch` when the app starts: a lost answer is set before it.
  reseau?.();
  const s = await mountRider();
  await s.type(CODE);
  await s.press('Me connecter');
  await s.press('Accepter la course');
  await s.press('Oui', 2);
  await s.press('Oui', 1);
  await s.press('Oui', 0);
  await s.press('Envoyer la vérification');
  state.etapes = 'livraison';
  await s.press('Confirmer le départ');
  await s.press('Je suis arrivé');
  if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
  expect(s.shows('Article 1 sur 2'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);

  // The pagne has a real problem: into the return bag at once.
  expect(s.shows('Le pagne wax')).toBe(true);
  if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
  await s.press('La cliente le refuse');
  await s.press('L’article a un problème');
  await s.press('Continuer');
  await s.press('Oui, intact');
  await s.press('Enregistrer le constat');
  expect(world.ledgers[A]!.inspection).toBe('valid_rejection');
  expect(world.ledgers[A]!.returnOpen, 'the pagne is re-sealed for home').toBe(true);
  // Logistics hears the bag open: the rider's return key arrives with it.
  state.etats = { [A]: 'en_retour', [B]: 'en_cours' };
  state.codeRetour = CLE_COURSIER;
  state.etapes = 'livraison_retour';
  await s.poll();

  // She keeps the sandals; her payment fails at the provider.
  expect(s.shows('Les sandales'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
  if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
  await s.press('La cliente le garde');
  expect(world.ledgers[B]!.inspection).toBe('accepted');
  expect(s.shows('1 article à remettre.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
  // Pack R45, then her code card: the problem is raised from there.
  expect(s.shows('Bilan des articles'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
  await s.press('Continuer la course');
  expect(s.shows('Code de remise'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
  expect(s.canPress('Un souci ?'), 'what she kept and cannot pay for has a way out').toBe(true);
  await s.press('Un souci ?');
  expect(s.canPress('Panne du paiement'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
  await s.press('Panne du paiement');
  await s.press('Enregistrer la situation');
  expect(actes(w.calls, '/rider/door/refusal').map((f) => [f.orderId, f.body?.['reasonCode']])).toEqual([[B, 'provider_failure']]);
  expect(world.ledgers[A]!.ladder, 'the pagne going home is never on the ladder').toBeNull();
  expect(s.shows('On attend un peu'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);

  // The window passes: the sandals are rescheduled, the pagne is still going home.
  world.expired = true;
  await s.press('Vérifier la fin du délai');
  expect(world.ledgers[B]!.expiredInto).toBe('reschedule');
  const attente = s.texts();
  return { s, w, state, world, attente, routes };
}

/** The phone loses the answer to the first act on `path` for `orderId`: custody recorded it, the phone never hears back. */
function perdreReponse(path: string, orderId: string): { perdue: boolean } {
  const reel = globalThis.fetch;
  const etat = { perdue: false };
  (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit) => {
    const res = await reel(input, init);
    if (!etat.perdue && new URL(input, 'http://sera.test').pathname === path && (JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)['orderId'] === orderId) {
      etat.perdue = true;
      throw new TypeError('Network request failed');
    }
    return res;
  };
  return etat;
}

describe('every article of the bag has a road on the rider’s screen', () => {
  it('pay at the door: the pagne into the return bag, the sandals kept but their payment fails and the window passes → while the founder decides the screen stays standing with a way on → he sends them home → « Préparer le retour » re-seals the sandals on their own ledger → the two keys give both back → back in service', async () => {
    const { s, w, state, world, attente } = await jusquALAttente();
    // Part of the package already rides home: no passage will be fixed over it,
    // so the screen says what is true — no « another day », no « the buyer keeps it ».
    expect(s.shows(NON_REPASSE), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows(GARDEZ_TOUT)).toBe(true);
    expect(s.shows('On repasse un autre jour.'), 'no next passage is promised').toBe(false);
    expect(s.shows('La cliente garde sa commande.'), 'no outcome is promised for the sandals').toBe(false);

    // THE WAIT: the founder has not decided yet, and the session does not move
    // (the real Worker answers it unchanged). Minutes pass; the tree stands,
    // and a way on stays in reach the whole time.
    for (let minute = 0; minute < 10; minute += 1) {
      await s.poll(3);
      expect(s.texts().length > 0, `the tree survived minute ${minute}`).toBe(true);
      expect(s.canPress('SOS') || s.canPress('Un souci ?'), `a way on at minute ${minute} — on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    }
    expect(s.texts(), 'the wait says the same thing it said when the window passed').toEqual(attente);
    expect(world.ledgers[B]!.returnOpen, 'nothing re-sealed before the founder decides').toBe(false);
    expect(actes(w.calls, '/rider/delivery/drop'), 'nothing handed over during the wait').toEqual([]);

    // The founder sends the sandals home: custody holds it on their file,
    // logistics carries it to the session.
    world.ledgers[B]!.returnDecided = true;
    state.retourDecideAt = DECIDE_AT;
    state.etapes = 'retour';
    await s.poll();
    expect(s.shows('Séra renvoie le colis au vendeur.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    // Pack R54 for a package: the road home's overline, no strip, and what THIS act puts in the bag.
    expect(s.texts()).toContain('Préparer le retour');
    expect(s.texts()).toContain('Retour chez le vendeur');
    expect(s.texts().slice(s.texts().indexOf('À rendre au vendeur') + 1, s.texts().indexOf(RETSEAL)), 'the sandals, re-sealed on their own').toEqual(['Les sandales']);
    expect(s.canPress('Enregistrer le retour')).toBe(true);
    await s.press('Enregistrer le retour');
    expect(
      actes(w.calls, '/rider/return/open').filter((f) => f.orderId === B).map((f) => f.body?.['returnSealId']),
      `the road home reaches the sandals' own ledger — on screen: ${JSON.stringify(s.texts())}`,
    ).toEqual([RETSEAL]);
    expect(actes(w.calls, '/rider/return/open').filter((f) => f.orderId === A), 'the pagne is never re-sealed twice').toHaveLength(1);
    expect(world.ledgers[B]!.returnOpen).toBe(true);

    // The road home: both articles in the bag; the supplier confirms the
    // rider's code and the seller key reaches the session.
    state.etats = { [A]: 'en_retour', [B]: 'en_retour' };
    await s.poll();
    state.retourConfirmeAt = '2026-12-01T10:30:00.000Z';
    state.codeRetourFournisseur = CLE_VENDEUR;
    world.ledgers[A]!.cles = { rider: CLE_COURSIER, seller: CLE_VENDEUR };
    world.ledgers[B]!.cles = { rider: CLE_COURSIER, seller: CLE_VENDEUR };
    await s.poll();
    expect(s.canPress('Valider la remise au vendeur'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.press('Valider la remise au vendeur');
    expect(actes(w.calls, '/rider/return/handover').map((f) => f.orderId)).toEqual([A, B]);
    expect(world.ledgers[A]!.returned && world.ledgers[B]!.returned).toBe(true);
    // Both handed back: the real Worker closes the course at once.
    state.closed = true;
    expect(s.canPress('Revenir en service'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.press('Revenir en service');
    expect(s.shows('Enregistrer le retour')).toBe(false);
    expect(s.texts().length > 0, 'the tree survived to the waiting state').toBe(true);
  }, 20_000);
  it('the founder sends the sandals home, « Préparer le retour » lands, its answer is lost and the phone is killed: on the relaunched phone the same seal is answered as recorded — never a refusal — and the road home goes on to the two keys and back to service', async () => {
    let perte = { perdue: false };
    const first = await jusquALAttente(() => {
      perte = perdreReponse('/rider/return/open', B);
    });
    const { state, world, routes } = first;
    world.ledgers[B]!.returnDecided = true;
    state.retourDecideAt = DECIDE_AT;
    state.etapes = 'retour';
    await first.s.poll();
    expect(first.s.canPress('Enregistrer le retour'), `on screen: ${JSON.stringify(first.s.texts())}`).toBe(true);
    await first.s.press('Enregistrer le retour');
    expect(perte.perdue, 'the answer was lost').toBe(true);
    expect(world.ledgers[B]!.returnOpen, 'custody re-sealed the sandals for home').toBe(true);
    const premiere = actes(first.w.calls, '/rider/return/open').find((f) => f.orderId === B)?.body?.['command_id'];

    const { s, w } = await relance(first.s, routes);
    expect(s.texts().length > 0, 'the tree survived the relaunch').toBe(true);
    expect(s.canPress('Enregistrer le retour'), `the road home is still in reach — on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.press('Enregistrer le retour');
    expect(s.texts().length > 0, 'the tree survived the tap').toBe(true);
    const ouverture = actes(w.calls, '/rider/return/open').filter((f) => f.orderId === B);
    expect(ouverture.map((f) => f.body?.['returnSealId']), 'the same seal, on the sandals\' own ledger').toEqual([RETSEAL]);
    expect(ouverture[0]?.body?.['command_id'], 'a relaunched phone sends under a fresh id').not.toBe(premiere);
    expect(actes(w.calls, '/rider/return/open').filter((f) => f.orderId === A), 'the pagne is never re-sealed again').toEqual([]);
    expect(s.shows('Séra a refusé.'), `never a refusal for a return custody already opened — on screen: ${JSON.stringify(s.texts())}`).toBe(false);

    // Logistics hears the bag; the supplier confirms and the seller key arrives.
    state.etats = { [A]: 'en_retour', [B]: 'en_retour' };
    await s.poll();
    state.retourConfirmeAt = '2026-12-01T10:30:00.000Z';
    state.codeRetourFournisseur = CLE_VENDEUR;
    world.ledgers[A]!.cles = { rider: CLE_COURSIER, seller: CLE_VENDEUR };
    world.ledgers[B]!.cles = { rider: CLE_COURSIER, seller: CLE_VENDEUR };
    await s.poll();
    expect(s.canPress('Valider la remise au vendeur'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.press('Valider la remise au vendeur');
    expect(world.ledgers[A]!.returned && world.ledgers[B]!.returned, `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    state.closed = true;
    expect(s.canPress('Revenir en service'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
  }, 20_000);
  it('pay at the door: while the pagne rides home and the sandals wait, the buyer comes back → « La cliente est là » → the sandals get this visit\'s own inspection, her payment is confirmed, her code hands them over → the pagne still goes home on the two keys → back in service', async () => {
    const { s, w, state, world } = await jusquALAttente();
    expect(s.canPress('La cliente est là'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.press('La cliente est là');
    // The window ended this attempt: custody asks for this visit's own accord
    // before her payment and her code (custody-spine, rule 2). So the sandals
    // are shown to her again, and her « yes » reaches their ledger.
    expect(s.canPress('La cliente le garde'), `this visit's accord is in reach — on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
    await s.press('La cliente le garde');
    // This visit's accord is its own act: a command id the first visit never
    // used, so custody records it instead of replaying the first visit's answer.
    const visites = inspectionsDe(w.calls, B);
    expect(visites, 'one accord per visit').toHaveLength(2);
    expect(visites[1], 'the revisit never reuses the first visit\'s command').not.toBe(visites[0]);
    expect(world.recorded.get(`${B}|${visites[1]}`)?.json, 'recorded as new, not replayed').toEqual({ ok: true, kind: 'accepted' });
    expect(world.ledgers[B]!.inspection, 'custody holds this visit\'s accord').toBe('accepted');
    // Her payment: the provider confirms the sandals' door leg.
    world.ledgers[B]!.doorPaid = true;
    // Pack R45: this visit's outcomes come before her code again.
    expect(s.shows('Bilan des articles'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.press('Continuer la course');
    await s.type(DROP);
    await s.press('Valider le code');
    expect(world.ledgers[B]!.delivered, `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(actes(w.calls, '/rider/delivery/drop').map((f) => f.orderId), 'her code is never offered for the pagne').toEqual([B]);
    // Logistics hears it: the sandals are hers, the pagne still rides home (colis-fin e2e).
    state.etats = { [A]: 'en_retour', [B]: 'livree' };
    state.etapes = 'retour';
    await s.poll();
    expect(s.canPress('Continuer la course'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.press('Continuer la course');

    // The pagne's road home is unchanged: the supplier confirms, the two keys give it back.
    state.retourConfirmeAt = '2026-12-01T10:30:00.000Z';
    state.codeRetourFournisseur = CLE_VENDEUR;
    world.ledgers[A]!.cles = { rider: CLE_COURSIER, seller: CLE_VENDEUR };
    await s.poll();
    expect(s.canPress('Valider la remise au vendeur'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.press('Valider la remise au vendeur');
    expect(actes(w.calls, '/rider/return/handover').map((f) => f.orderId), 'the keys give back the pagne alone').toEqual([A]);
    expect(world.ledgers[A]!.returned).toBe(true);
    state.closed = true;
    expect(s.canPress('Revenir en service'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.press('Revenir en service');
    expect(s.texts().length > 0, 'the tree survived to the waiting state').toBe(true);
  }, 20_000);
  it('pay at the door: the pagne into the return bag but logistics has not heard it yet, the sandals kept, their payment fails and the window passes → the screen already says part of the package goes home, promises no other day and no outcome → the late word lands and nothing changes → a way on stays in reach', async () => {
    const state: CourseState = {
      status: 'active_unacknowledged', etapes: 'ramassage', etats: { [A]: 'en_cours', [B]: 'en_cours' },
      codeRetour: null, retourConfirmeAt: null, codeRetourFournisseur: null, retourDecideAt: null, closed: false,
    };
    const world = freshWorld();
    const w = wire([logistics(state), custody(world)]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    await s.press('Accepter la course');
    await s.press('Oui', 2);
    await s.press('Oui', 1);
    await s.press('Oui', 0);
    await s.press('Envoyer la vérification');
    state.etapes = 'livraison';
    await s.press('Confirmer le départ');
    await s.press('Je suis arrivé');
    if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
    await s.press('La cliente le refuse');
    await s.press('L’article a un problème');
    await s.press('Continuer');
    await s.press('Oui, intact');
    await s.press('Enregistrer le constat');
    expect(world.ledgers[A]!.returnOpen, 'the pagne is re-sealed for home').toBe(true);
    // Custody's message to logistics is late: the session still says both are on their way.
    await s.poll();
    if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
    await s.press('La cliente le garde');
    expect(world.ledgers[B]!.inspection).toBe('accepted');
    await s.press('Un souci ?');
    await s.press('Panne du paiement');
    await s.press('Enregistrer la situation');
    expect(actes(w.calls, '/rider/door/refusal').map((f) => [f.orderId, f.body?.['reasonCode']])).toEqual([[B, 'provider_failure']]);
    world.expired = true;
    await s.press('Vérifier la fin du délai');
    expect(world.ledgers[B]!.expiredInto).toBe('reschedule');
    expect(state.etats, 'logistics still says both are on their way').toEqual({ [A]: 'en_cours', [B]: 'en_cours' });

    expect(s.shows(NON_REPASSE), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows(GARDEZ_TOUT)).toBe(true);
    expect(s.shows('On repasse un autre jour.'), 'no next passage is promised').toBe(false);
    expect(s.shows('La cliente garde sa commande.'), 'no outcome is promised for the sandals').toBe(false);
    const attente = s.texts();

    // The late word lands: the screen already said it.
    state.etats = { [A]: 'en_retour', [B]: 'en_cours' };
    state.codeRetour = CLE_COURSIER;
    state.etapes = 'livraison_retour';
    await s.poll();
    expect(s.texts(), 'the same lines once logistics has heard').toEqual(attente);
    expect(s.canPress('La cliente est là') || s.canPress('SOS'), `a way on — on screen: ${JSON.stringify(s.texts())}`).toBe(true);
  }, 20_000);
  it('pay at the door, one order: she says yes, her payment fails and the window passes → « La cliente est là » → her accord is asked again and reaches custody as this visit\'s own act → she steps away and comes back once more: that visit gets its own act too → her payment is confirmed, her code hands it over', async () => {
    const state: CourseState = {
      status: 'active_unacknowledged', etapes: 'ramassage', etats: { [A]: 'en_cours' },
      codeRetour: null, retourConfirmeAt: null, codeRetourFournisseur: null, retourDecideAt: null, closed: false, seul: true,
    };
    const world = freshWorld();
    const w = wire([logistics(state), custody(world)]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    await s.press('Accepter la course');
    await s.press('Oui', 2);
    await s.press('Oui', 1);
    await s.press('Oui', 0);
    await s.press('Envoyer la vérification');
    state.etapes = 'livraison';
    await s.press('Confirmer le départ');
    await s.press('Je suis arrivé');
    await s.press("Continuer l'inspection");
    expect(s.canPress('Enregistrer son accord'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.press('Enregistrer son accord');
    expect(world.ledgers[A]!.inspection).toBe('accepted');
    // Her payment fails at the provider; the window passes.
    await s.press('Un souci ?');
    await s.press('Panne du paiement');
    await s.press('Enregistrer la situation');
    world.expired = true;
    await s.press('Vérifier la fin du délai');
    expect(world.ledgers[A]!.expiredInto).toBe('reschedule');
    expect(world.ledgers[A]!.inspection, 'the window ended the attempt and its inspection').toBeNull();
    expect(s.shows('On repasse un autre jour.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);

    await s.press('La cliente est là');
    expect(s.canPress('Enregistrer son accord'), `this visit's accord is in reach — on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.press('Enregistrer son accord');
    let visites = inspectionsDe(w.calls, A);
    expect(visites, 'one accord per visit').toHaveLength(2);
    expect(visites[1], 'the revisit never reuses the first visit\'s command').not.toBe(visites[0]);
    expect(world.recorded.get(`${A}|${visites[1]}`)?.json, 'recorded as new, not replayed').toEqual({ ok: true, kind: 'accepted' });
    expect(world.ledgers[A]!.inspection, 'custody holds this visit\'s accord').toBe('accepted');

    // She steps away and comes back on the same passage. Custody already holds
    // this attempt's accord (its one window is spent, so nothing clears it
    // again): the new visit's act is its own command, answered as recorded.
    expect(s.canPress("La cliente n'est pas là"), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.press("La cliente n'est pas là");
    await s.press('La cliente est là');
    expect(s.canPress('Enregistrer son accord'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.press('Enregistrer son accord');
    visites = inspectionsDe(w.calls, A);
    expect(visites).toHaveLength(3);
    expect(new Set(visites).size, 'every visit its own command').toBe(3);
    expect(world.recorded.get(`${A}|${visites[2]}`)?.json, 'the accord custody holds, answered as recorded').toEqual({ ok: true, kind: 'accepted', duplicate: true });

    // Her payment: the provider confirms the door leg; her code hands it over.
    world.ledgers[A]!.doorPaid = true;
    expect(s.shows('Code de remise'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    if (s.canPress('Continuer la course')) await s.press('Continuer la course');
    await s.type(DROP);
    await s.press('Valider le code');
    expect(world.ledgers[A]!.delivered, `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('Livré. Merci.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
  }, 20_000);
});

describe('the next passage is a new door visit: her accord is asked again, and custody records it', () => {
  for (const seul of [true, false]) {
    const quoi = seul ? 'one order' : 'a package, both kept';
    it(`pay at the door, ${quoi}: she says yes, her payment fails, the window passes → the founder fixes the 2nd passage while the app stays open → her accord is asked again and reaches custody as a new act → her payment is confirmed, her code hands it over`, async () => {
      const { s, w, state, world, ordresCourse } = await jusquAuReport(seul);
      const premieres = Object.fromEntries(ordresCourse.map((o) => [o, inspectionsDe(w.calls, o)[0]!]));
      // The founder fixed the next passage: the poll brings it.
      state.passage = 2;
      await s.poll();
      await accordDuDeuxiemePassage(s, () => w.calls, world, ordresCourse, seul, premieres);
      for (const o of ordresCourse) world.ledgers[o]!.doorPaid = true;
      expect(s.shows('Code de remise'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
      await s.type(DROP);
      await s.press('Valider le code');
      for (const o of ordresCourse) expect(world.ledgers[o]!.delivered, `${o} handed over — on screen: ${JSON.stringify(s.texts())}`).toBe(true);
      if (seul) {
        expect(s.shows('Livré. Merci.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
      } else {
        expect(s.canPress('Revenir en service'), `nothing left to carry — on screen: ${JSON.stringify(s.texts())}`).toBe(true);
        state.closed = true;
        await s.press('Revenir en service');
        expect(s.texts().length > 0, 'the tree survived to the waiting state').toBe(true);
      }
    }, 20_000);

    it(`pay at the door, ${quoi}: the same road with the app closed and opened again between the passages → her accord is asked again at the 2nd passage and reaches custody as a new act → her code hands it over`, async () => {
      const first = await jusquAuReport(seul);
      const { state, world, routes, ordresCourse } = first;
      const premieres = Object.fromEntries(ordresCourse.map((o) => [o, inspectionsDe(first.w.calls, o)[0]!]));
      state.passage = 2;
      const { s, w } = await relance(first.s, routes);
      await accordDuDeuxiemePassage(s, () => w.calls, world, ordresCourse, seul, premieres, true);
      for (const o of ordresCourse) world.ledgers[o]!.doorPaid = true;
      await s.type(DROP);
      await s.press('Valider le code');
      for (const o of ordresCourse) expect(world.ledgers[o]!.delivered, `${o} handed over — on screen: ${JSON.stringify(s.texts())}`).toBe(true);
      if (seul) {
        expect(s.shows('Livré. Merci.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
      } else {
        expect(s.canPress('Revenir en service'), `nothing left to carry — on screen: ${JSON.stringify(s.texts())}`).toBe(true);
        state.closed = true;
        await s.press('Revenir en service');
        expect(s.texts().length > 0, 'the tree survived to the waiting state').toBe(true);
      }
    }, 20_000);
  }
});

/** Pack R47 — an article's refusal page open on the last visit stays behind. */
describe('Séra R4 phase 7 — a new visit forgets the last visit’s open article page', () => {
  it('pay at the door, a package: she comes back, the pagne’s « Refus d’un article » is open, the founder fixes the 2nd passage → R52, then the list again, the refusal page gone, nothing sent', async () => {
    const { s, w, state } = await jusquAuReport(false);
    await s.press('La cliente est là');
    if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
    await s.press('La cliente le refuse');
    expect(s.texts(), `on screen: ${JSON.stringify(s.texts())}`).toContain("Refus d'un article");
    await s.press('L’article a un problème');
    const avant = w.calls.filter((c) => c.path === '/rider/door/inspection').length;

    state.passage = 2;
    await s.poll();
    expect(s.texts(), `on screen: ${JSON.stringify(s.texts())}`).toContain('Nouveau passage');
    await s.press('Voir le prochain arrêt');
    expect(s.texts(), `the last visit's page stays behind: ${JSON.stringify(s.texts())}`).not.toContain("Refus d'un article");
    expect(s.shows('Articles du colis'), `a new visit opens on the list: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.press('Vérifier le premier article');
    expect(s.texts(), `the pagne is asked afresh: ${JSON.stringify(s.texts())}`).not.toContain("Refus d'un article");
    expect(s.canPress('La cliente le garde'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(w.calls.filter((c) => c.path === '/rider/door/inspection').length, 'nothing was recorded on the way').toBe(avant);
  }, 20_000);
});
