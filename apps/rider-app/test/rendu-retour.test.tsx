import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Linking } from './doubles/react-native';
import { mountRider, wire, wiredEnv, type Route } from './rendu';
import { __resetFiles } from './doubles/expo-file-system';
import { __modeChargement } from './doubles/expo-audio';
import { accepte, affectation, fenetreExpiree, fenetreOuverte, moi, scelle, trajet, type Lieu } from './doubles/reponses-sera';

/**
 * ═══ RENDU-RETOUR — the §6.4 ladder and the §6.5 road home on the WIRED
 * road, DRIVEN ═══
 *
 * RETOUR-VIVANT-1. Until this slice a wired rider at a door where the buyer
 * could not pay had ONE control: the buyer's code. No refusal, no window, no
 * return — the demo shell's R12/R13 screens existed and the wired arm never
 * rendered them. These walks answer the four questions over the REAL screens
 * and the REAL ports (nothing of the app stubbed; only `globalThis.fetch`
 * faked): is « Un souci ? » present and pressable at the door · does a reason
 * actually CALL the refusal act with the fixed contract · is the window an
 * honest, usable state the rider can leave both ways · does the road home
 * reach « Colis rendu au vendeur » on the ledger's word, with both keys the
 * SESSION carried and none the rider typed.
 *
 * ⚠ THE FAKE IS CONTRACT-CERTIFIED TO custody-do.ts, never kinder:
 * refusals commit and replay VERBATIM for the same command_id (so an app that
 * held its id through `window_not_expired` or `return_two_key_refused` could
 * never get past them, here or live); the ladder's answers are the spine's
 * own (`window_opened` with the outcome's `windowExpiresAt` · `ladder_already_
 * open` · `window_not_expired` · `window_expired` into `return` or
 * `reschedule` by the canon escalation split · `no_valid_rejection` ·
 * `return_not_open` · `return_two_key_refused` burning nothing); the handover
 * opens ONLY on the exact pair the test armed as logistics would, and once it
 * closed the same two keys answer it as recorded, `duplicate: true`, logging
 * nothing, other keys `return_not_open`; a return opens once — the same seal
 * again answers `return_opened` with `duplicate: true`, another seal
 * `return_in_progress`. The door
 * rules custody keeps (porte-verite.e2e drives them on the real Worker): a
 * door act before custody holds the arrival — evidence, inspection, refusal,
 * the window's expiry, the opening of a return decided at her door (never the
 * dispatcher's) — is `not_arrived` and is not logged; a window that already
 * ended answers a second expiry with the end it recorded, `duplicate: true`,
 * logging nothing, while nothing has closed its road since — no valid refusal,
 * no return opened, no dispatcher's return over it (custody-do
 * `repeatedExpiry`); a proof sent while the return is decided or open is
 * `return_in_progress`, after the held-proof answer; the attempt's one
 * inspection answers a repeat with what was
 * recorded and refuses a contrary one by name (`inspection_already_accepted`,
 * `inspection_already_refused_valid`); a prepaid file refuses the money
 * reasons (`nothing_due_at_door`); after her inspection the absence reasons
 * are `buyer_was_present`; a return decided or opened refuses the inspection
 * — also after one was recorded — and the drop (`return_in_progress`); a
 * reschedule ends the attempt and clears its inspection, where custody-spine.ts:1128
 * does (her accord is asked again on the next visit); once the drop handed
 * it to her, a door refusal or a window's end is `order_already_delivered`,
 * before any other refusal and with no end on record answered again
 * (custody-spine `recordDoorRefusal`, `escalateExpiredWindow`). What it does
 * NOT model (the standing rendu-course bound): the wires between the two
 * Workers — the cross-Worker seam test in logistics-service/test owns those.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const ORDER = 'ord-rendu-retour-1';
const SEAL = 'SC-4K7M-9PQR';
/** The NEW return seal (§6.4), minted by logistics beside the outbound one. */
const RETSEAL = 'RS-7Q2N-4KPM';
const PICKUP = 'K7M-9PQ';
const DROP = 'DROP-RENDU-RETOUR';
/** The two return keys, in the minted `XXX-XXX` shape the session parser admits. */
const CLE_COURSIER = 'RTR-K7M';
const CLE_VENDEUR = 'F2N-8QW';
const WINDOW_END = '2026-09-17T09:15:00.000Z';
const ESCALATING = ['insufficient_balance', 'change_of_mind', 'repeated_abuse', 'fraud'];
const TAXONOMY = [...ESCALATING, 'honest_absence', 'unusable_location', 'provider_failure'];

interface CourseState {
  status: 'active_unacknowledged' | 'acknowledged';
  paymentMode: string;
  /** Logistics' half of the return handshake, exactly as `/rider/moi` carries it. */
  codeRetour: string | null;
  retourConfirmeAt: string | null;
  codeRetourFournisseur: string | null;
  /** The course-retournée wire closed the course: `/rider/moi` answers no assignment. */
  closed: boolean;
  /** REPROGRAMMATION-1 — logistics' word on the attempt, the window it names,
   *  and the chain ids custody was opened with. */
  passage: number;
  window: { start: string; end: string } | null;
  chaine: { taskId: string; packageId: string };
  /** REPROGRAMMATION-2 — the dispatcher decided the package goes home
   *  (custody accepted first); logistics carries the instant on `/rider/moi`. */
  retourDecideAt: string | null;
  /** The supplier's shop, when Boutik+ sent it with the course. */
  boutique?: { location: Lieu; telephone: string };
}

function logistics(state: CourseState): Route {
  return (path) => {
    if (path === '/rider/moi') {
      return moi({
        riderId: 'rider-retour',
        // logistics' `deriveManifest`: a held parcel whose return is decided or open rides the road home.
        ...(state.retourDecideAt !== null || state.codeRetour !== null ? { manifeste: { etape: 'retour' as const } } : {}),
        assignment: state.closed
          ? null
          : affectation({
              assignmentId: 'as-retour-1', taskId: 'task-retour-1', orderId: ORDER, status: state.status,
              // The Worker's rule (certified in logistics' prise-en-charge test): nothing
              // to say or present at the stall before he accepts the course.
              codeRamassage: state.status === 'acknowledged' ? 'ABC-DEF' : null,
              ramassageConfirmeAt: state.status === 'acknowledged' ? '2026-09-17T08:00:00.000Z' : null,
              codeVerification: state.status === 'acknowledged' ? PICKUP : null,
              codeScelle: state.status === 'acknowledged' ? SEAL : null,
              codeScelleRetour: state.status === 'acknowledged' ? RETSEAL : null,
              paymentMode: state.paymentMode,
              codeRetour: state.codeRetour,
              retourConfirmeAt: state.retourConfirmeAt,
              codeRetourFournisseur: state.codeRetourFournisseur,
              passage: state.passage,
              ...(state.window === null ? {} : { window: state.window }),
              chaine: state.chaine,
              retourDecideAt: state.retourDecideAt,
              ramassage: state.boutique ?? null,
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

interface RetourWorld {
  /** Custody holds the rider's arrival (the « Je suis arrivé » act landed). */
  arrivee: boolean;
  /** The attempt's one inspection: her accord, or her valid refusal (and whose fault). */
  inspectionRecorded: boolean;
  validRejection: boolean;
  faute: 'seller' | 'sera' | null;
  /** The ONE window, by its reason — null until a refusal was recorded. */
  ladder: { reason: string } | null;
  /** Custody's clock says the window has passed. The TEST moves it, as time would. */
  expired: boolean;
  expiredInto: 'return' | 'reschedule' | null;
  /** The window's end custody answered 200 — what it answers again while the road stands. */
  finEnregistree: { status: number; json: Record<string, unknown> } | null;
  /** REPROGRAMMATION-2 — the dispatcher's `/produce/return/apply` landed on
   *  custody: the ladder now reads `return`, so the rider's return-open door
   *  opens exactly as it does after an escalating expiry (spine `openReturn`). */
  returnDecided: boolean;
  returnOpen: boolean;
  /** The seal the return was opened with. */
  sceauRetour: string | null;
  /** The delivery evidence is ON the ledger (one bundle, held once — the
   *  spine refuses a second by name, BEFORE it even reads the ids). */
  preuveTenue: boolean;
  /** Logistics' arm landed on custody: the exact pair the handover must present. */
  armed: { seller: string; rider: string } | null;
  returned: boolean;
  /** Handed to her: custody's « delivered » refuses the door's acts by name, first (custody-spine `recordDoorRefusal`, `escalateExpiredWindow`). */
  livree: boolean;
  recorded: Map<string, { status: number; json: Record<string, unknown> }>;
}

function custody(world: RetourWorld, course: CourseState): Route {
  const commit = (id: string, answer: { status: number; json: Record<string, unknown> }) => {
    world.recorded.set(id, answer);
    return answer;
  };
  const replay = (id: string): { status: number; json: Record<string, unknown> } | null => {
    const prior = world.recorded.get(id);
    return prior === null || prior === undefined ? null : { status: prior.status, json: { ...prior.json, duplicate: true } };
  };
  return (path, body) => {
    if (path === '/rider/verification') return { status: 200, json: { ok: true, kind: 'accepted', ledgerSeq: 1, chainValid: true } };
    if (path === '/rider/custody/begin') {
      return scelle({ taskId: 'task-retour-1', packageId: 'pkg-retour-1' });
    }
    if (path === '/rider/transit/depart') return trajet('departed');
    if (path === '/rider/transit/arrive') {
      world.arrivee = true;
      return trajet('arrived');
    }
    // custody-do: a door act through the rider's door before custody holds
    // his arrival is refused at the route, and nothing is logged.
    const pasArrive = { status: 409, json: { ok: false, reason: 'not_arrived' } };
    if (path === '/rider/delivery/evidence') {
      if (!world.arrivee) return pasArrive;
      // custody-spine.ts: `evidence_already_submitted` is judged FIRST — a
      // held bundle answers so whatever ids the second submission names.
      if (world.preuveTenue) return { status: 409, json: { ok: false, reason: 'evidence_already_submitted' } };
      // A parcel going home takes no delivery proof; a proof already held answers as held, first.
      if (world.validRejection || world.returnOpen || world.expiredInto === 'return' || world.returnDecided) {
        return { status: 409, json: { ok: false, reason: 'return_in_progress' } };
      }
      world.preuveTenue = true;
      return { status: 200, json: { ok: true, status: 'evidence_recorded' } };
    }
    const id = String(body?.['command_id']);
    const prior = replay(id);
    if (path === '/rider/door/inspection') {
      if (prior !== null) return prior;
      if (!world.arrivee) return pasArrive;
      const accepte = body?.['buyerAccepts'] === true;
      // The attempt's ONE inspection: the same choice again answers what was
      // recorded; a contrary one is refused by the name of what was recorded.
      if (world.validRejection) {
        return commit(id, !accepte && body?.['refusalColumn'] === 'valid'
          ? { status: 200, json: { ok: true, kind: 'valid_rejection', faultClass: world.faute, duplicate: true } }
          : { status: 409, json: { ok: false, reason: 'inspection_already_refused_valid' } });
      }
      // A return the window or the dispatcher decided after her accord stays decided.
      if (world.inspectionRecorded && (world.expiredInto === 'return' || world.returnDecided)) {
        return commit(id, { status: 409, json: { ok: false, reason: 'return_in_progress' } });
      }
      if (world.inspectionRecorded) {
        return commit(id, accepte
          ? { status: 200, json: { ok: true, kind: 'accepted', duplicate: true } }
          : { status: 409, json: { ok: false, reason: 'inspection_already_accepted' } });
      }
      // A return opened, or decided (the window's or the dispatcher's), stays decided.
      if (world.returnOpen || world.expiredInto === 'return' || world.returnDecided) {
        return commit(id, { status: 409, json: { ok: false, reason: 'return_in_progress' } });
      }
      if (accepte) {
        world.inspectionRecorded = true;
        return commit(id, { status: 200, json: { ok: true, kind: 'accepted' } });
      }
      if (body?.['refusalColumn'] !== 'valid') return commit(id, { status: 409, json: { ok: false, reason: 'refusal_column_missing' } });
      world.validRejection = true;
      // door-flow.ts: seal broken → Séra's fault, intact → the seller's.
      world.faute = body?.['custodySealIntact'] === true ? 'seller' : 'sera';
      return commit(id, { status: 200, json: { ok: true, kind: 'valid_rejection', faultClass: world.faute } });
    }
    if (path === '/rider/door/refusal') {
      if (prior !== null) return prior;
      if (!world.arrivee) return pasArrive;
      // A delivered order takes no refusal: custody says so before it judges the reason.
      if (world.livree) return commit(id, { status: 409, json: { ok: false, reason: 'order_already_delivered' } });
      const reason = String(body?.['reasonCode']);
      if (!TAXONOMY.includes(reason)) return commit(id, { status: 409, json: { ok: false, reason: 'reason_not_in_taxonomy' } });
      if (world.validRejection || world.returnOpen) return commit(id, { status: 409, json: { ok: false, reason: 'return_in_progress' } });
      // Nothing is owed at a prepaid door; and after her inspection she was there.
      if (course.paymentMode === 'FULL_PREPAY' && ['insufficient_balance', 'provider_failure'].includes(reason)) {
        return commit(id, { status: 409, json: { ok: false, reason: 'nothing_due_at_door' } });
      }
      if (world.inspectionRecorded && ['honest_absence', 'unusable_location'].includes(reason)) {
        return commit(id, { status: 409, json: { ok: false, reason: 'buyer_was_present' } });
      }
      if (world.ladder !== null) return commit(id, { status: 409, json: { ok: false, reason: 'ladder_already_open' } });
      world.ladder = { reason };
      return commit(id, fenetreOuverte({ taskId: 'task-retour-1', orderId: ORDER, family: 'retry', reasonCode: reason, faultClass: 'buyer', number: 1, windowExpiresAt: WINDOW_END }));
    }
    if (path === '/rider/door/expire') {
      if (prior !== null) return prior;
      if (!world.arrivee) return pasArrive;
      // The end sent again while nothing has closed its road: the end on record, nothing logged.
      if (world.finEnregistree !== null && !world.livree && !world.validRejection && !world.returnOpen && !world.returnDecided) {
        return { status: 200, json: { ...world.finEnregistree.json, duplicate: true } };
      }
      // A delivered order's window has nothing left to end: custody says so first.
      if (world.livree) return commit(id, { status: 409, json: { ok: false, reason: 'order_already_delivered' } });
      if (world.validRejection || world.returnOpen) return commit(id, { status: 409, json: { ok: false, reason: 'return_in_progress' } });
      if (world.ladder === null) return commit(id, { status: 409, json: { ok: false, reason: 'no_buyer_fault_refusal' } });
      if (world.expiredInto !== null || world.returnDecided) return commit(id, { status: 409, json: { ok: false, reason: 'attempt_out_of_sequence' } });
      if (!world.expired) return commit(id, { status: 409, json: { ok: false, reason: 'window_not_expired' } });
      const family = ESCALATING.includes(world.ladder.reason) ? 'return' : 'reschedule';
      world.expiredInto = family;
      // A reschedule ends the attempt: the next passage gets its own one inspection.
      if (family === 'reschedule') world.inspectionRecorded = false;
      world.finEnregistree = fenetreExpiree({ taskId: 'task-retour-1', orderId: ORDER, family, reasonCode: world.ladder.reason, faultClass: 'buyer', number: 2 });
      return commit(id, world.finEnregistree);
    }
    if (path === '/rider/return/open') {
      if (prior !== null) return prior;
      // A return opens once: the same seal again is the opening on record; another seal is refused.
      if (world.returnOpen) {
        return commit(id, body?.['returnSealId'] === world.sceauRetour
          ? { status: 200, json: { ok: true, kind: 'return_opened', duplicate: true } }
          : { status: 409, json: { ok: false, reason: 'return_in_progress' } });
      }
      const retourDePorte = !world.returnOpen && !world.returnDecided && (world.validRejection || world.expiredInto === 'return');
      if (retourDePorte && !world.arrivee) return pasArrive;
      if (!world.validRejection && world.expiredInto !== 'return' && !world.returnDecided) return commit(id, { status: 409, json: { ok: false, reason: 'no_valid_rejection' } });
      world.returnOpen = true;
      world.sceauRetour = String(body?.['returnSealId']);
      return commit(id, { status: 200, json: { ok: true, kind: 'return_opened' } });
    }
    if (path === '/rider/return/handover') {
      if (prior !== null) return prior;
      // The same two keys after the return closed: the handover on record, nothing logged.
      if (world.returned && world.armed !== null && body?.['sellerKey'] === world.armed.seller && body?.['riderKey'] === world.armed.rider) {
        return { status: 200, json: { ok: true, kind: 'returned_to_supplier', duplicate: true } };
      }
      if (!world.returnOpen || world.returned) return commit(id, { status: 409, json: { ok: false, reason: 'return_not_open' } });
      // Both-or-neither, and a refused pair burns nothing: the fake keeps the
      // armed pair intact, exactly as the registry checks before consuming.
      if (world.armed === null || body?.['sellerKey'] !== world.armed.seller || body?.['riderKey'] !== world.armed.rider) {
        return commit(id, { status: 409, json: { ok: false, reason: 'return_two_key_refused' } });
      }
      world.returned = true;
      return commit(id, { status: 200, json: { ok: true, kind: 'returned_to_supplier' } });
    }
    if (path === '/rider/delivery/drop') {
      if (prior !== null) return prior;
      if (world.returned) return commit(id, { status: 409, json: { ok: false, reason: 'custody_not_with_courier' } });
      if (world.validRejection || world.returnOpen || world.expiredInto === 'return' || world.returnDecided) {
        return commit(id, { status: 409, json: { ok: false, reason: 'return_in_progress' } });
      }
      world.livree = true;
      return commit(id, { status: 200, json: { ok: true, status: 'custody_with_customer' } });
    }
    return null;
  };
}

const freshWorld = (): RetourWorld => ({
  arrivee: false, inspectionRecorded: false, validRejection: false, faute: null, ladder: null, expired: false, expiredInto: null,
  finEnregistree: null, returnDecided: false, returnOpen: false, sceauRetour: null, preuveTenue: false, armed: null, returned: false,
  livree: false, recorded: new Map(),
});
const courseInMode = (paymentMode: string): CourseState => ({
  status: 'active_unacknowledged', paymentMode, codeRetour: null, retourConfirmeAt: null, codeRetourFournisseur: null, closed: false,
  passage: 1, window: null, chaine: { taskId: 'task-retour-1', packageId: `pkg-${ORDER}` }, retourDecideAt: null,
});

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

/** The whole road to the door: sign in → accept → checks → verification (the
 *  seal fires itself) → « En route » → « Je suis arrivé ». */
async function toTheDoor(routes: readonly Route[]) {
  const w = wire(routes);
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

/** How long the buyer looked, as the LAST door inspection sent tells custody. */
function secondesALaPorte(w: ReturnType<typeof wire>): number {
  const sent = w.calls.filter((c) => c.path === '/rider/door/inspection');
  const last = sent.at(-1)?.body;
  expect(last, 'no door inspection was sent').toBeDefined();
  return (Date.parse(String(last?.['completedAt'])) - Date.parse(String(last?.['startedAt']))) / 1000;
}

describe('⚠ RETOUR-VIVANT — the buyer-fault ladder, whole, then the road home on two machine-carried keys', () => {
  it('« Un souci ? » → a reason → the live window → retry at the door → expiry refused by the clock, then landed → « Préparer le retour » → the keys arrive on the session → both open the handover → « Colis rendu » → back in service', async () => {
    // A pay-at-door course: « Argent pas prêt » is a reason only where money is owed at her door.
    const state = courseInMode('DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR');
    const world = freshWorld();
    const { s, w } = await toTheDoor([logistics(state), custody(world, state)]);
    await s.press('Enregistrer son accord');

    // The code card is on screen, and the ladder's door WHISPERS beside it.
    expect(s.shows('Code de remise'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.canPress('Un souci ?'), 'the ladder must be reachable from the code card').toBe(true);

    await s.press('Un souci ?');
    expect(s.shows('Quel est le blocage ?'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    for (const label of ['Cliente absente', 'Lieu introuvable', 'Argent pas prêt', 'La cliente ne veut plus', 'Refus répétés', 'Tromperie', 'Panne du paiement']) {
      expect(s.canPress(label), `reason « ${label} » must be present and pressable`).toBe(true);
    }

    await s.press('Argent pas prêt');
    await s.press('Enregistrer la situation');
    // The port was CALLED with the fixed contract — the canon id, no clock, no identity.
    const refusal = w.calls.find((c) => c.path === '/rider/door/refusal');
    expect(refusal, 'the refusal act was never called — a dead reason button').toBeDefined();
    expect(refusal?.body).toEqual({ orderId: ORDER, command_id: refusal?.body?.['command_id'], reasonCode: 'insufficient_balance' });

    // The window is an honest, usable state: the ledger's hour, two ways out.
    expect(s.shows('On attend un peu'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    // 09:15 in Ouagadougou (UTC+0), in French, whatever the phone is set to.
    expect(s.shows('Nouvel essai avant : 09:15'), 'the hour must be the LEDGER’s windowExpiresAt').toBe(true);
    expect(s.canPress('Réessayer')).toBe(true);
    expect(s.canPress('Vérifier la fin du délai')).toBe(true);

    // « Réessayer » puts the rider back at the door, INSIDE the window: the
    // same code card, the hour still shown, expiry still reachable — and the
    // reason list is no longer offered (one window, ever).
    await s.press('Réessayer');
    expect(s.shows('Code de remise'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    // The code card is the SAME card (its send wakes when a code is typed, as
    // rendu-porte walks it) — the retry inside the window is a real drop.
    await s.type(DROP);
    expect(s.canPress('Valider le code')).toBe(true);
    expect(s.shows('Nouvel essai avant : 09:15')).toBe(true);
    expect(s.canPress('Vérifier la fin du délai')).toBe(true);
    expect(s.shows('Un souci ?')).toBe(false);

    // The rider's tap cannot shorten the window: custody's clock refuses by
    // name, the sentence is the waiting one, and the same control stays usable.
    await s.press('Vérifier la fin du délai');
    expect(s.shows('Le délai court encore.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows("Attendez l'heure écrite")).toBe(true);
    expect(s.canPress('Vérifier la fin du délai'), 'the expiry must stay pressable through the wait').toBe(true);

    // Time passes on custody's clock (never the phone's) — the retry lands.
    world.expired = true;
    await s.press('Vérifier la fin du délai');
    expect(s.shows("La livraison s'arrête ici."), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('Les frais de course restent pris.'), 'the money register: the fee’s fate, stated').toBe(true);
    expect(s.shows('Le colis retourne au vendeur.')).toBe(true);
    expect(s.canPress('Enregistrer le retour')).toBe(true);
    // ⚠ The retry after `window_not_expired` was a FRESH command — custody
    // replays refusals verbatim for a reused id, so a held id could never land.
    const expiries = w.calls.filter((c) => c.path === '/rider/door/expire');
    expect(expiries).toHaveLength(2);
    expect(expiries[0]?.body?.['command_id']).not.toBe(expiries[1]?.body?.['command_id']);
    expect(Object.keys(expiries[1]?.body ?? {})).toEqual(['orderId', 'command_id']);

    // The NEW return seal is on screen for the rider to write on the bag —
    // and « Préparer le retour » presents THAT seal, never the outbound one.
    expect(s.shows(RETSEAL), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('Mettez le colis dans un sac de retour')).toBe(true);
    await s.press('Enregistrer le retour');
    const opened = w.calls.find((c) => c.path === '/rider/return/open');
    expect(opened, 'the return-open act was never called').toBeDefined();
    expect(opened?.body).toEqual({ orderId: ORDER, command_id: opened?.body?.['command_id'], returnSealId: RETSEAL });
    expect(opened?.body?.['returnSealId']).not.toBe(SEAL);
    // Pack R56 « Rendre au vendeur » — the road home's first page; turning it sends nothing.
    expect(s.texts(), `on screen: ${JSON.stringify(s.texts())}`).toContain('Rendre au vendeur');
    expect(s.shows("Rapportez le sac de retour au vendeur qui vous l'a remis.")).toBe(true);
    const avantVendeur = w.calls.length;
    await s.press('Je suis chez le vendeur');
    expect(w.calls.length, '« Je suis chez le vendeur » sends nothing').toBe(avantVendeur);
    expect(s.texts(), `on screen: ${JSON.stringify(s.texts())}`).toContain('Retour au vendeur');
    // Logistics has not minted the keys yet: an honest wait, no key invented.
    expect(s.shows('Séra prépare votre code de retour')).toBe(true);
    expect(s.shows('Valider la remise au vendeur')).toBe(false);

    // The fifth wire crossed: logistics minted the rider's key — the poll
    // brings it. The seller's is NOT there yet, and the button does not exist.
    state.codeRetour = CLE_COURSIER;
    await s.poll();
    expect(s.shows(CLE_COURSIER), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('Dites ce code au vendeur.')).toBe(true);
    expect(s.shows('On attend que le vendeur confirme votre code.')).toBe(true);
    expect(s.shows('Valider la remise au vendeur'), 'no handover button before the supplier’s word').toBe(false);
    expect(s.shows(CLE_VENDEUR)).toBe(false);

    // The supplier typed the rider's code on his console: logistics releases
    // his key onto the session, and the ONE primary act appears.
    state.retourConfirmeAt = '2026-09-17T09:30:00.000Z';
    state.codeRetourFournisseur = CLE_VENDEUR;
    await s.poll();
    expect(s.shows('Le vendeur a confirmé.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.canPress('Valider la remise au vendeur')).toBe(true);

    // Logistics' arm has not landed on custody yet: the pair refuses BY NAME,
    // burns nothing, and the handover is one read away (pack R58A).
    await s.press('Valider la remise au vendeur');
    expect(s.shows("Les deux codes n'ont pas ouvert."), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.texts()).toContain('Retour bloqué');
    expect(s.shows('Le colis reste avec vous.')).toBe(true);
    expect(s.shows('Colis rendu au vendeur.')).toBe(false);
    await s.press('Actualiser');
    expect(s.canPress('Valider la remise au vendeur'), 'the handover must stay usable through the wait').toBe(true);

    // The arm lands — the SAME button finishes the road home.
    world.armed = { seller: CLE_VENDEUR, rider: CLE_COURSIER };
    await s.press('Valider la remise au vendeur');
    expect(s.shows('Colis rendu au vendeur.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.canPress('Revenir en service')).toBe(true);
    // BOTH keys, from the SESSION, in one act — and the retry was a fresh command.
    const handovers = w.calls.filter((c) => c.path === '/rider/return/handover');
    expect(handovers).toHaveLength(2);
    expect(handovers[1]?.body).toEqual({
      orderId: ORDER, command_id: handovers[1]?.body?.['command_id'], sellerKey: CLE_VENDEUR, riderKey: CLE_COURSIER,
    });
    expect(handovers[0]?.body?.['command_id']).not.toBe(handovers[1]?.body?.['command_id']);
    // The buyer's code was never presented on this road.
    expect(w.calls.some((c) => c.path === '/rider/delivery/drop')).toBe(false);

    // Logistics closed the course off the sixth wire; « Revenir en service »
    // re-asks the session and the rider is back where a new course can land.
    state.closed = true;
    await s.press('Revenir en service');
    expect(s.shows('Colis rendu au vendeur.')).toBe(false);
    expect((s.shows('Rendre au vendeur') || s.shows('Retour au vendeur') || s.shows('Retour prêt à valider'))).toBe(false);
    expect(w.calls.filter((c) => c.path === '/rider/moi').length).toBeGreaterThan(1);
  }, 20_000); // the whole ladder in one walk — 1.3 s here, over 5 s on the shared CI runner (ci #196/#197 timed out)

  it('a second reason inside the window is refused as the window it already has — never a second window', async () => {
    const state = courseInMode('FULL_PREPAY');
    const world = freshWorld();
    const { s, w } = await toTheDoor([logistics(state), custody(world, state)]);
    await s.press('Un souci ?');
    await s.press('Cliente absente');
    await s.press('Enregistrer la situation');
    expect(s.shows('On attend un peu')).toBe(true);
    // The reason list is gone from the door; the window is the door's state.
    await s.press('Réessayer');
    expect(s.shows('Un souci ?')).toBe(false);
    expect(w.calls.filter((c) => c.path === '/rider/door/refusal')).toHaveLength(1);
  });
});

/**
 * ═══ THE OS KILLS THE APP MID-RETURN (verifier BLOCKER, 2026-09-16) ═══
 *
 * Routine on a 1 GB Android: the rider rides twenty minutes back to the
 * supplier with the app backgrounded, and Android kills it. On relaunch the
 * act memory on disk (the file-system double, which survives the remount
 * exactly as the file survives a kill) and the session re-read from logistics
 * are all the phone has. Before the fix every one of these relaunched onto
 * the BUYER'S CODE CARD: the return key shown nowhere, the supplier unable to
 * confirm it, the package the rider's for ever.
 */
async function relaunch(s: Awaited<ReturnType<typeof mountRider>>, routes: readonly Route[]) {
  s.unmount();
  const w = wire(routes);
  const s2 = await mountRider();
  await s2.type(CODE);
  await s2.press('Me connecter');
  return { s: s2, w };
}

/** SECOND-TAP-1 — `tapeAveugle` is the second tap of one gesture: it comes at once and does not look. */
describe('a double tap does one thing, on the refusal and the wait', () => {
  it('« Enregistrer le constat » twice: her refusal is recorded, and the parcel does not start its way back by itself', async () => {
    const state = courseInMode('DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR');
    const world = freshWorld();
    const { s, w } = await toTheDoor([logistics(state), custody(world, state)]);
    await s.press('La cliente refuse le colis');
    await s.press('Oui, intact');
    await s.press('Enregistrer le constat');
    expect(s.canPress('Enregistrer le retour'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(await s.tapeAveugle('Enregistrer le retour')).toBe(false);
    expect(w.calls.filter((c) => c.path === '/rider/return/open')).toHaveLength(0);
    await s.press('Enregistrer le retour');
    expect(w.calls.filter((c) => c.path === '/rider/return/open')).toHaveLength(1);
  });

  it('« Enregistrer la situation » twice: the waiting page stays, with its hour', async () => {
    const state = courseInMode('DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR');
    const world = freshWorld();
    const { s } = await toTheDoor([logistics(state), custody(world, state)]);
    await s.press('Un souci ?');
    await s.press('Cliente absente');
    await s.press('Enregistrer la situation');
    expect(s.shows('On attend un peu'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(await s.tapeAveugle('Réessayer')).toBe(false);
    expect(s.shows('On attend un peu'), 'the wait is still said').toBe(true);
    await s.press('Réessayer');
    expect(s.shows('On attend un peu')).toBe(false);
  });
});

describe("the parcel given back stays said until he closes it", () => {
  /** From her door to the two keys taken by custody: « Colis rendu au vendeur. » is on screen. */
  async function rendu() {
    const state = courseInMode('DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR');
    const world = freshWorld();
    const { s } = await toTheDoor([logistics(state), custody(world, state)]);
    await s.press('La cliente refuse le colis');
    await s.press('Non, abîmé');
    await s.press('Enregistrer le constat');
    await s.press('Enregistrer le retour');
    state.codeRetour = CLE_COURSIER;
    state.retourConfirmeAt = '2026-09-17T09:30:00.000Z';
    state.codeRetourFournisseur = CLE_VENDEUR;
    world.armed = { seller: CLE_VENDEUR, rider: CLE_COURSIER };
    await s.poll();
    await s.press('Valider la remise au vendeur');
    expect(world.returned).toBe(true);
    expect(s.shows('Colis rendu au vendeur.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    return { s, state };
  }

  it('the next read takes the course away before he pressed anything: « Colis rendu au vendeur. » stays, « Fermer » clears it, never « Livré »', async () => {
    const { s, state } = await rendu();
    state.closed = true;
    await s.poll(2);
    expect(s.texts().length, 'the tree survived the poll').toBeGreaterThan(0);
    expect(s.shows('Colis rendu au vendeur.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('Livré. Merci.'), 'a return is never called a delivery').toBe(false);
    expect(s.shows("En attente d'une course"), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.press('Fermer');
    expect(s.shows('Colis rendu au vendeur.')).toBe(false);
    expect(s.shows("En attente d'une course")).toBe(true);
  });

  it('« Revenir en service » pressed, and that very read takes the course away: no card comes back', async () => {
    const { s, state } = await rendu();
    state.closed = true;
    await s.press('Revenir en service');
    expect(s.shows("En attente d'une course"), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('Colis rendu au vendeur.'), 'closed by his own tap').toBe(false);
  });
});

describe('⚠ RETOUR-VIVANT — the road home survives a kill (verifier BLOCKER, closed)', () => {
  it('killed AFTER the return opened: relaunch lands on the return screen with the rider’s key — never the code card — and the handover still finishes', async () => {
    // A pay-at-door course: « Argent pas prêt » is a reason only where money is owed at her door.
    const state = courseInMode('DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR');
    const world = freshWorld();
    const first = await toTheDoor([logistics(state), custody(world, state)]);
    await first.s.press('Enregistrer son accord');
    await first.s.press('Un souci ?');
    await first.s.press('Argent pas prêt');
    await first.s.press('Enregistrer la situation');
    world.expired = true;
    await first.s.press('Vérifier la fin du délai');
    await first.s.press('Enregistrer le retour');
    expect(first.s.texts().includes('Rendre au vendeur')).toBe(true);
    // The fifth wire landed while the phone was in his pocket.
    state.codeRetour = CLE_COURSIER;

    const { s, w } = await relaunch(first.s, [logistics(state), custody(world, state)]);
    expect(s.texts().includes('Rendre au vendeur'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    // A relaunched phone opens the road home on its first page (pack R56).
    await s.press('Je suis chez le vendeur');
    expect(s.shows(CLE_COURSIER), 'his return key must be back on screen').toBe(true);
    expect(s.shows('Code de remise'), 'the buyer’s code card must NOT come back over an open return').toBe(false);
    expect(s.shows('Un souci ?')).toBe(false);
    // Nothing was re-opened: the return is already the ledger's.
    expect(w.calls.some((c) => c.path === '/rider/return/open')).toBe(false);

    state.retourConfirmeAt = '2026-09-17T09:30:00.000Z';
    state.codeRetourFournisseur = CLE_VENDEUR;
    world.armed = { seller: CLE_VENDEUR, rider: CLE_COURSIER };
    await s.poll();
    await s.press('Valider la remise au vendeur');
    expect(s.shows('Colis rendu au vendeur.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
  });

  it('killed BETWEEN the expiry and « Préparer le retour »: relaunch lands on « La livraison s’arrête ici » and the return can still be opened', async () => {
    const state = courseInMode('FULL_PREPAY');
    const world = freshWorld();
    const first = await toTheDoor([logistics(state), custody(world, state)]);
    await first.s.press('Un souci ?');
    await first.s.press('La cliente ne veut plus');
    await first.s.press('Enregistrer la situation');
    world.expired = true;
    await first.s.press('Vérifier la fin du délai');
    expect(first.s.shows("La livraison s'arrête ici.")).toBe(true);

    const { s, w } = await relaunch(first.s, [logistics(state), custody(world, state)]);
    expect(s.shows("La livraison s'arrête ici."), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.canPress('Enregistrer le retour'), 'the way home must survive the kill').toBe(true);
    expect(s.shows('Code de remise')).toBe(false);
    await s.press('Enregistrer le retour');
    expect(w.calls.find((c) => c.path === '/rider/return/open')?.body).toMatchObject({ orderId: ORDER, returnSealId: RETSEAL });
    expect(s.texts().includes('Rendre au vendeur')).toBe(true);
  });

  it('killed after a VALID refusal at the door: relaunch lands on her refusal, not on « La cliente est d’accord »', async () => {
    const state = courseInMode('DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR');
    const world = freshWorld();
    const first = await toTheDoor([logistics(state), custody(world, state)]);
    await first.s.press('La cliente refuse le colis');
    await first.s.press('Non, abîmé');
    await first.s.press('Enregistrer le constat');
    expect(first.s.shows("La cliente refuse le colis. C'est son droit.")).toBe(true);

    const { s, w } = await relaunch(first.s, [logistics(state), custody(world, state)]);
    expect(s.shows("La cliente refuse le colis. C'est son droit."), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('Aucun frais pour la cliente.')).toBe(true);
    expect(s.shows('Enregistrer son accord'), 'the accept must not be re-offered over a recorded refusal').toBe(false);
    expect(s.shows('Code de remise')).toBe(false);
    expect(s.canPress('Enregistrer le retour')).toBe(true);
    await s.press('Enregistrer le retour');
    expect(w.calls.some((c) => c.path === '/rider/return/open')).toBe(true);
  });

  it('killed after the window expired into RESCHEDULE: relaunch says « On repasse un autre jour », not the code card', async () => {
    const state = courseInMode('FULL_PREPAY');
    const world = freshWorld();
    const first = await toTheDoor([logistics(state), custody(world, state)]);
    await first.s.press('Un souci ?');
    await first.s.press('Cliente absente');
    await first.s.press('Enregistrer la situation');
    world.expired = true;
    await first.s.press('Vérifier la fin du délai');
    const { s } = await relaunch(first.s, [logistics(state), custody(world, state)]);
    expect(s.shows('On repasse un autre jour.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('Code de remise')).toBe(false);
  });
});

describe('⚠ RETOUR-VIVANT — the non-escalating arm: honest absence reschedules, nothing is lost, no return opens', () => {
  it('« Cliente absente » → the window expires into « On repasse un autre jour » — the rider keeps the package, and no return act exists', async () => {
    const state = courseInMode('FULL_PREPAY');
    const world = freshWorld();
    const { s, w } = await toTheDoor([logistics(state), custody(world, state)]);
    await s.press('Un souci ?');
    await s.press('Cliente absente');
    await s.press('Enregistrer la situation');
    world.expired = true;
    await s.press('Vérifier la fin du délai');
    expect(s.shows('On repasse un autre jour.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('La cliente garde sa commande.')).toBe(true);
    expect(s.shows('Gardez le colis avec vous.')).toBe(true);
    expect(s.shows('Enregistrer le retour'), 'no return on the reschedule arm').toBe(false);
    expect(s.shows('Les frais de course restent pris.'), 'no fee sentence on the reschedule arm').toBe(false);
    expect(w.calls.some((c) => c.path === '/rider/return/open')).toBe(false);
  });
});

describe('⚠ RETOUR-VIVANT — the buyer’s VALID refusal at a pay-at-door inspection', () => {
  it('« La cliente refuse le colis » → the one seal question → the inspection act carries the valid column → her right, the fault named, no fee → « Préparer le retour » opens the return', async () => {
    const state = courseInMode('DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR');
    const world = freshWorld();
    const { s, w } = await toTheDoor([logistics(state), custody(world, state)]);
    expect(s.shows('La cliente regarde le colis.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.canPress('Enregistrer son accord')).toBe(true);
    expect(s.canPress('La cliente refuse le colis'), 'her refusal must be as reachable as her accord').toBe(true);
    expect(s.canPress('Un souci ?')).toBe(true);

    await s.poll(6); // two minutes while she looks
    await s.press('La cliente refuse le colis');
    expect(s.shows('Le scellé Séra est-il intact ?'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.canPress('Oui, intact')).toBe(true);
    expect(s.canPress('Non, abîmé')).toBe(true);

    await s.press('Non, abîmé');
    await s.press('Enregistrer le constat');
    const act = w.calls.find((c) => c.path === '/rider/door/inspection');
    expect(act, 'the inspection act was never called on the refusal road').toBeDefined();
    expect(secondesALaPorte(w), 'her refusal carries the two minutes she looked').toBeGreaterThanOrEqual(115);
    expect(secondesALaPorte(w)).toBeLessThanOrEqual(125);
    expect(act?.body).toMatchObject({
      orderId: ORDER,
      inspectionCategory: 'uncategorised_conservative',
      packageOpened: false,
      manufacturerSealOpened: false,
      custodySealIntact: false,
      buyerAccepts: false,
      refusalColumn: 'valid',
      evidenceBundleId: `sans-photo-porte-${ORDER}`,
    });
    expect(Object.keys(act?.body ?? {})).not.toContain('at');

    // Her right, the fault the SERVICE derived (seal broken → Séra), no fee.
    expect(s.shows("La cliente refuse le colis. C'est son droit."), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('La faute est notée pour Séra')).toBe(true);
    expect(s.shows('Aucun frais pour la cliente.')).toBe(true);
    expect(s.shows('Les frais de course restent pris.'), 'the buyer-fault fee sentence must not appear on a valid refusal').toBe(false);
    expect(s.canPress('Enregistrer le retour')).toBe(true);

    await s.press('Enregistrer le retour');
    expect(w.calls.find((c) => c.path === '/rider/return/open')?.body).toMatchObject({ orderId: ORDER, returnSealId: RETSEAL });
    expect(s.texts().includes('Rendre au vendeur'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    // The buyer's code never entered this road.
    expect(w.calls.some((c) => c.path === '/rider/delivery/drop')).toBe(false);
  });

  it('with the seal intact, the fault is the seller’s — and the accept road still sends no refusal column', async () => {
    const state = courseInMode('DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR');
    const world = freshWorld();
    const { s, w } = await toTheDoor([logistics(state), custody(world, state)]);
    await s.press('La cliente refuse le colis');
    await s.press('Oui, intact');
    await s.press('Enregistrer le constat');
    expect(w.calls.find((c) => c.path === '/rider/door/inspection')?.body).toMatchObject({ custodySealIntact: true, buyerAccepts: false, refusalColumn: 'valid' });
    expect(s.shows('La faute est notée pour le vendeur'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('La faute est notée pour Séra')).toBe(false);
  });
});

/** REPROGRAMMATION-1 — the founder fixed the next passage: what `/rider/moi`
 *  then carries, exactly as logistics-do's riderView says it. */
const PASSAGE_2 = { start: '2026-09-18T10:00:00.000Z', end: '2026-09-18T12:00:00.000Z' };
const CHAINE = { taskId: 'task-retour-1', packageId: `pkg-${ORDER}` };
/** In French and Ouagadougou time (UTC+0), whatever the phone is set to. */
const fenetreAttendue = (): string => 'Prochain passage : vendredi 18 septembre, 10:00–12:00';
const passageFixe = (state: CourseState): void => {
  state.passage = 2;
  state.window = PASSAGE_2;
  state.chaine = CHAINE;
};

describe('⚠ REPROGRAMMATION-1 — the 2e passage reaches the rider’s phone, and the door road opens again', () => {
  it('« Cliente absente » → expiry → the poster says the next passage will show HERE → the founder fixes it (the poll brings it) → « 2e passage » with the window → no second ladder, the phone line instead → the code card is back → the buyer’s code lands the delivery', async () => {
    const state = courseInMode('FULL_PREPAY');
    const world = freshWorld();
    const { s, w } = await toTheDoor([logistics(state), custody(world, state)]);
    await s.press('Un souci ?');
    await s.press('Cliente absente');
    await s.press('Enregistrer la situation');
    world.expired = true;
    await s.press('Vérifier la fin du délai');
    expect(s.shows('On repasse un autre jour.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    // Honest about what happens next: the passage arrives on this screen —
    // no longer « Séra vous appelle ».
    expect(s.shows('Vous verrez ici le prochain passage.')).toBe(true);
    expect(s.shows('Code de remise')).toBe(false);

    // THE FOUNDER FIXED THE NEXT PASSAGE — logistics says passage 2 and the
    // window; the poll is how it reaches the phone.
    passageFixe(state);
    await s.poll();
    expect(s.shows('2e passage'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    // Pack R52 « Nouveau passage » — read before her door.
    await s.press('Voir le prochain arrêt');
    expect(s.shows(fenetreAttendue()), 'the window, in the rider’s own words').toBe(true);
    expect(s.shows('On repasse un autre jour.'), 'the poster yields to the door road').toBe(false);
    expect(s.shows('On attend un peu'), 'the spent window is not re-offered').toBe(false);
    // The door road is back — and the ladder is NOT: one window per order.
    expect(s.shows('Code de remise')).toBe(true);
    expect(s.canPress('Un souci ?')).toBe(false);
    expect(s.shows('Encore un souci ? Appelez Séra.')).toBe(true);
    // The buyer’s code, this time: the ordinary drop.
    await s.type(DROP);
    expect(s.canPress('Valider le code')).toBe(true);
    await s.press('Valider le code');
    const drop = w.calls.find((c) => c.path === '/rider/delivery/drop');
    expect(drop?.body).toMatchObject({ orderId: ORDER, dropCode: DROP });
    expect(s.shows('Livré. Merci.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
  });

  it('killed between the expiry and the 2e passage (another day, a relaunched app): relaunch lands on the door with « 2e passage » — the evidence composes from the SESSION’s chain ids, is told it is held, and the delivery finishes', async () => {
    const state = courseInMode('FULL_PREPAY');
    const world = freshWorld();
    const first = await toTheDoor([logistics(state), custody(world, state)]);
    await first.s.press('Un souci ?');
    await first.s.press('Cliente absente');
    await first.s.press('Enregistrer la situation');
    world.expired = true;
    await first.s.press('Vérifier la fin du délai');
    expect(first.s.shows('On repasse un autre jour.')).toBe(true);
    expect(world.preuveTenue, 'the first passage held the evidence').toBe(true);

    passageFixe(state);
    const { s, w } = await relaunch(first.s, [logistics(state), custody(world, state)]);
    expect(s.shows('2e passage'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    // Pack R52 « Nouveau passage » — read before her door.
    await s.press('Voir le prochain arrêt');
    expect(s.shows(fenetreAttendue())).toBe(true);
    expect(s.shows('On repasse un autre jour.')).toBe(false);
    // The remise composed WITHOUT this session’s seal answer: the ids are the
    // session’s `chaine` (what logistics opened custody with), the seal the
    // session’s — and custody’s « already submitted » reads as held.
    const evidence = w.calls.find((c) => c.path === '/rider/delivery/evidence');
    expect(evidence, 'the evidence never re-composed after the relaunch — « il manque des repères » for good').toBeDefined();
    expect(evidence?.body?.['bundle']).toMatchObject({ taskId: CHAINE.taskId, packageId: CHAINE.packageId, custodySealId: SEAL });
    expect(s.shows('il manque des repères'), 'never the honest-but-dead card when the session carries the ids').toBe(false);
    // A relaunched phone turns the door's own pages again (R33, then R35).
    await s.press("Continuer l'inspection");
    await s.press('Continuer la remise');
    expect(s.shows('Code de remise'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.canPress('Un souci ?')).toBe(false);
    await s.type(DROP);
    await s.press('Valider le code');
    expect(s.shows('Livré. Merci.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
  });

  it('door mode: the buyer was absent, so no accord was recorded at passage 1 — at the 2e passage her accord is asked again, her VALID refusal stays reachable, the ladder is not, and the accord opens the code card', async () => {
    const state = courseInMode('DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR');
    const world = freshWorld();
    const { s, w } = await toTheDoor([logistics(state), custody(world, state)]);
    expect(s.shows('La cliente regarde le colis.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.poll(30); // ten minutes waiting for a buyer who never comes
    await s.press('Un souci ?');
    await s.press('Cliente absente');
    await s.press('Enregistrer la situation');
    world.expired = true;
    await s.press('Vérifier la fin du délai');
    expect(s.shows('On repasse un autre jour.')).toBe(true);
    passageFixe(state);
    await s.poll();
    expect(s.shows('2e passage'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    // Pack R52 « Nouveau passage » — read before her door.
    await s.press('Voir le prochain arrêt');
    await s.poll(3); // one minute with her, at the 2e passage
    // The §6.3 stage, again: her accord is the one primary action; her valid
    // refusal is the inspection's road and stays; the ladder does not.
    expect(s.canPress('Enregistrer son accord')).toBe(true);
    expect(s.canPress('La cliente refuse le colis')).toBe(true);
    expect(s.canPress('Un souci ?')).toBe(false);
    expect(s.shows('Encore un souci ? Appelez Séra.')).toBe(true);
    await s.press('Enregistrer son accord');
    expect(s.shows('Code de remise'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(secondesALaPorte(w), 'the 2e passage’s minute with her, not the first day’s wait').toBeGreaterThanOrEqual(55);
    expect(secondesALaPorte(w)).toBeLessThanOrEqual(65);
  });
});

/**
 * ═══ REPROGRAMMATION-2 — the two roads out of « On repasse un autre jour »
 * that did not exist: the buyer comes back before a passage is fixed, and
 * the dispatcher sends the package home ═══
 */
const DECIDE_AT = '2026-09-17T10:00:00.000Z';
/** Custody accepted the dispatcher's decision, then logistics carried it. */
const retourDecide = (state: CourseState, world: RetourWorld): void => {
  world.returnDecided = true;
  state.retourDecideAt = DECIDE_AT;
};
/** The rider's whole road home from the decision poster, on the session's two keys. */
async function routeDuRetour(s: Awaited<ReturnType<typeof mountRider>>, w: ReturnType<typeof wire>, state: CourseState, world: RetourWorld) {
  await s.press('Enregistrer le retour');
  expect(w.calls.find((c) => c.path === '/rider/return/open')?.body).toMatchObject({ orderId: ORDER, returnSealId: RETSEAL });
  expect(s.texts().includes('Rendre au vendeur'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
  state.codeRetour = CLE_COURSIER;
  state.retourConfirmeAt = '2026-09-17T10:30:00.000Z';
  state.codeRetourFournisseur = CLE_VENDEUR;
  world.armed = { seller: CLE_VENDEUR, rider: CLE_COURSIER };
  await s.poll();
  expect(s.canPress('Valider la remise au vendeur')).toBe(true);
  await s.press('Valider la remise au vendeur');
  expect(s.shows('Colis rendu au vendeur.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
  expect(w.calls.find((c) => c.path === '/rider/return/handover')?.body).toMatchObject({ sellerKey: CLE_VENDEUR, riderKey: CLE_COURSIER });
}

describe('⚠ REPROGRAMMATION-2 — « La cliente est là »: the buyer comes back before any passage is fixed', () => {
  it('« Cliente absente » → expiry → the poster offers « La cliente est là » → the door road NOW, no second ladder → the buyer’s code lands the delivery on the SAME course', async () => {
    const state = courseInMode('FULL_PREPAY');
    const world = freshWorld();
    const { s, w } = await toTheDoor([logistics(state), custody(world, state)]);
    await s.press('Un souci ?');
    await s.press('Cliente absente');
    await s.press('Enregistrer la situation');
    world.expired = true;
    await s.press('Vérifier la fin du délai');
    expect(s.shows('On repasse un autre jour.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.canPress('La cliente est là'), 'the way back to the door must be on the poster').toBe(true);
    expect(s.shows('Code de remise')).toBe(false);

    await s.press('La cliente est là');
    // The tree survived; the door road is back, still passage 1, no new window
    // offered (the one window is spent), the phone line instead.
    expect(s.shows('Code de remise'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('On repasse un autre jour.')).toBe(false);
    expect(s.shows('On attend un peu'), 'the spent window is not re-offered').toBe(false);
    expect(s.canPress('Un souci ?')).toBe(false);
    expect(s.shows('Encore un souci ? Appelez Séra.')).toBe(true);
    // No act fired by itself: nothing was sent to custody on the tap.
    expect(w.calls.filter((c) => c.path.startsWith('/rider/door/'))).toHaveLength(2);
    await s.type(DROP);
    expect(s.canPress('Valider le code')).toBe(true);
    await s.press('Valider le code');
    expect(w.calls.find((c) => c.path === '/rider/delivery/drop')?.body).toMatchObject({ orderId: ORDER, dropCode: DROP });
    expect(s.shows('Livré. Merci.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
  });

  it('a mis-tap has a way back (verifier MINOR, closed): « Le client n’est pas là » returns to the poster without a kill, and the poster offers the door again', async () => {
    const state = courseInMode('FULL_PREPAY');
    const world = freshWorld();
    const { s, w } = await toTheDoor([logistics(state), custody(world, state)]);
    await s.press('Un souci ?');
    await s.press('Cliente absente');
    await s.press('Enregistrer la situation');
    world.expired = true;
    await s.press('Vérifier la fin du délai');
    await s.press('La cliente est là');
    expect(s.shows('Code de remise'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.canPress("La cliente n'est pas là"), 'the way back must be on the door').toBe(true);
    await s.press("La cliente n'est pas là");
    expect(s.shows('On repasse un autre jour.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('Code de remise')).toBe(false);
    expect(s.canPress('La cliente est là')).toBe(true);
    // Neither tap sent anything: the ledger saw the two ladder acts and no more.
    expect(w.calls.filter((c) => c.path.startsWith('/rider/door/'))).toHaveLength(2);
  });

  it('killed after the expiry, then « La cliente est là » on the relaunched poster (verifier MINOR, closed): the ledger’s one window is remembered as spent — no « Un souci ? » is offered over it, the phone line is', async () => {
    const state = courseInMode('FULL_PREPAY');
    const world = freshWorld();
    const first = await toTheDoor([logistics(state), custody(world, state)]);
    await first.s.press('Un souci ?');
    await first.s.press('Cliente absente');
    await first.s.press('Enregistrer la situation');
    world.expired = true;
    await first.s.press('Vérifier la fin du délai');
    // Logistics carries the chain ids for a live course (what the remise
    // composes from after a relaunch — REPROGRAMMATION-1's D3).
    state.chaine = CHAINE;
    const { s, w } = await relaunch(first.s, [logistics(state), custody(world, state)]);
    expect(s.shows('On repasse un autre jour.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.press('La cliente est là');
    expect(s.shows('Code de remise'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.canPress('Un souci ?'), 'no second ladder over a window the ledger already closed').toBe(false);
    expect(s.shows('Encore un souci ? Appelez Séra.')).toBe(true);
    expect(w.calls.some((c) => c.path === '/rider/door/refusal')).toBe(false);
    await s.type(DROP);
    await s.press('Valider le code');
    expect(s.shows('Livré. Merci.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
  });

  it('door mode: the buyer came back — her accord is asked again before the code card, her valid refusal stays reachable', async () => {
    const state = courseInMode('DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR');
    const world = freshWorld();
    const { s, w } = await toTheDoor([logistics(state), custody(world, state)]);
    await s.poll(30); // ten minutes waiting for her
    await s.press('Un souci ?');
    await s.press('Cliente absente');
    await s.press('Enregistrer la situation');
    world.expired = true;
    await s.press('Vérifier la fin du délai');
    await s.press('La cliente est là');
    expect(s.canPress('Enregistrer son accord'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.canPress('La cliente refuse le colis')).toBe(true);
    expect(s.canPress('Un souci ?')).toBe(false);
    await s.poll(3); // one minute with her once she is back
    await s.press('Enregistrer son accord');
    expect(s.shows('Code de remise'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(secondesALaPorte(w), 'her minute at the door, not the wait for her').toBeGreaterThanOrEqual(55);
    expect(secondesALaPorte(w)).toBeLessThanOrEqual(65);
  });

  it('door mode: « Réessayer » inside the window, and she opens: the inspection counts from the new try, not from the first knock', async () => {
    const state = courseInMode('DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR');
    const world = freshWorld();
    const { s, w } = await toTheDoor([logistics(state), custody(world, state)]);
    await s.poll(30); // ten minutes knocking
    await s.press('Un souci ?');
    await s.press('Cliente absente');
    await s.press('Enregistrer la situation');
    await s.poll(6); // two minutes of the window
    await s.press('Réessayer');
    expect(s.canPress('Enregistrer son accord'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.poll(3); // one minute with her
    await s.press('Enregistrer son accord');
    expect(s.shows('Code de remise'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(secondesALaPorte(w), 'the new try’s minute with her').toBeGreaterThanOrEqual(55);
    expect(secondesALaPorte(w)).toBeLessThanOrEqual(65);
  });
});

describe('⚠ REPROGRAMMATION-2 — the dispatcher sends a rescheduled package home: no fee, the same road home', () => {
  it('before any passage is fixed: the poll brings the decision → « Séra renvoie le colis au vendeur » with NO fee sentence → « Préparer le retour » opens the return on custody → the keys → « Colis rendu »', async () => {
    const state = courseInMode('FULL_PREPAY');
    const world = freshWorld();
    const { s, w } = await toTheDoor([logistics(state), custody(world, state)]);
    await s.press('Un souci ?');
    await s.press('Cliente absente');
    await s.press('Enregistrer la situation');
    world.expired = true;
    await s.press('Vérifier la fin du délai');
    expect(s.shows('On repasse un autre jour.')).toBe(true);
    expect(s.shows('Enregistrer le retour'), 'no return before the decision').toBe(false);

    retourDecide(state, world);
    await s.poll();
    expect(s.shows('Séra renvoie le colis au vendeur.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('Aucun frais pour la cliente.'), 'the money register: an absence is not a refusal').toBe(true);
    expect(s.shows('Les frais de course restent pris.'), 'the buyer-fault fee sentence must NOT appear on a dispatcher return').toBe(false);
    expect(s.shows('On repasse un autre jour.')).toBe(false);
    expect(s.shows('La cliente est là'), 'no door road once the package is going home').toBe(false);
    expect(s.shows(RETSEAL)).toBe(true);
    expect(s.canPress('Enregistrer le retour')).toBe(true);
    await routeDuRetour(s, w, state, world);
    expect(w.calls.some((c) => c.path === '/rider/delivery/drop')).toBe(false);
  });

  it('at the 2e passage (code card on screen): the decision replaces the door road — the code card leaves, the return road opens', async () => {
    const state = courseInMode('FULL_PREPAY');
    const world = freshWorld();
    const { s, w } = await toTheDoor([logistics(state), custody(world, state)]);
    await s.press('Un souci ?');
    await s.press('Cliente absente');
    await s.press('Enregistrer la situation');
    world.expired = true;
    await s.press('Vérifier la fin du délai');
    passageFixe(state);
    await s.poll();
    await s.press('Voir le prochain arrêt');
    expect(s.shows('Code de remise'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);

    retourDecide(state, world);
    await s.poll();
    expect(s.shows('Séra renvoie le colis au vendeur.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('Code de remise'), 'the buyer’s code must not be asked over a decided return').toBe(false);
    expect(s.canPress('Enregistrer le retour')).toBe(true);
    await routeDuRetour(s, w, state, world);
  });

  /** The visit fixed for the buyer will not happen: no page of the road home
   *  may name it. The four pages are read, up to « Retour prêt à valider ». */
  const sansVisite = (s: Awaited<ReturnType<typeof mountRider>>, page: string): void => {
    expect(s.shows(page), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('2e passage'), `« ${page} »: ${JSON.stringify(s.texts())}`).toBe(false);
    expect(s.shows('Prochain passage'), `« ${page} »: ${JSON.stringify(s.texts())}`).toBe(false);
  };
  async function retourSansVisite(s: Awaited<ReturnType<typeof mountRider>>, state: CourseState, world: RetourWorld) {
    sansVisite(s, 'Enregistrer le retour');
    await s.press('Enregistrer le retour');
    sansVisite(s, 'Rendre au vendeur');
    await s.press('Je suis chez le vendeur');
    sansVisite(s, 'Retour au vendeur');
    state.codeRetour = CLE_COURSIER;
    state.retourConfirmeAt = '2026-09-17T10:30:00.000Z';
    state.codeRetourFournisseur = CLE_VENDEUR;
    world.armed = { seller: CLE_VENDEUR, rider: CLE_COURSIER };
    await s.poll();
    sansVisite(s, 'Retour prêt à valider');
    await s.press('Valider la remise au vendeur');
    expect(s.shows('Colis rendu au vendeur.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
  }
  async function auDeuxiemePassage(mode: string) {
    const state = courseInMode(mode);
    const world = freshWorld();
    const { s } = await toTheDoor([logistics(state), custody(world, state)]);
    await s.press('Un souci ?');
    await s.press('Cliente absente');
    await s.press('Enregistrer la situation');
    world.expired = true;
    await s.press('Vérifier la fin du délai');
    passageFixe(state);
    await s.poll();
    expect(s.shows('2e passage'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows(fenetreAttendue())).toBe(true);
    return { s, state, world };
  }

  it('a 2e passage fixed, then the founder sends the parcel home: no page of the road home names the visit that will not happen', async () => {
    const { s, state, world } = await auDeuxiemePassage('FULL_PREPAY');
    retourDecide(state, world);
    await s.poll();
    expect(s.shows('Séra renvoie le colis au vendeur.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    await retourSansVisite(s, state, world);
  });

  it('…and on a phone that kept nothing of the course: Séra says « retour chez le vendeur », without the old visit, and the next act is there', async () => {
    const { s: premier, state, world } = await auDeuxiemePassage('FULL_PREPAY');
    retourDecide(state, world);
    // The app under test holds its own copy of the double (vi.resetModules).
    (await import('./doubles/expo-file-system')).__resetFiles();
    const { s } = await relaunch(premier, [logistics(state), custody(world, state)]);
    sansVisite(s, 'Étape en cours : retour chez le vendeur');
    expect(s.canPress('Confirmer le départ'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
  });

  it('she refuses at the 2e passage, as is her right: the road home does not name the visit that is over', async () => {
    const { s, state, world } = await auDeuxiemePassage('DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR');
    await s.press('Voir le prochain arrêt');
    await s.press('La cliente refuse le colis');
    await s.press('Oui, intact');
    await s.press('Enregistrer le constat');
    await retourSansVisite(s, state, world);
  });

  it('killed after the decision: relaunch lands on « Séra renvoie le colis au vendeur » off the SESSION — never the code card, nothing re-opened', async () => {
    const state = courseInMode('FULL_PREPAY');
    const world = freshWorld();
    const first = await toTheDoor([logistics(state), custody(world, state)]);
    await first.s.press('Un souci ?');
    await first.s.press('Cliente absente');
    await first.s.press('Enregistrer la situation');
    world.expired = true;
    await first.s.press('Vérifier la fin du délai');
    retourDecide(state, world);

    const { s, w } = await relaunch(first.s, [logistics(state), custody(world, state)]);
    expect(s.shows('Séra renvoie le colis au vendeur.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('Aucun frais pour la cliente.')).toBe(true);
    expect(s.shows('Code de remise')).toBe(false);
    expect(s.shows('On repasse un autre jour.')).toBe(false);
    expect(w.calls.some((c) => c.path === '/rider/return/open')).toBe(false);
    expect(s.canPress('Enregistrer le retour')).toBe(true);
    await routeDuRetour(s, w, state, world);
  });
});

/**
 * ═══ SÉRA R4 PHASE 7b — the road home, one page at a time (pack R54–R59) ═══
 *
 * Each page from its own facts: R54 why it goes home and the one act; R55
 * when that act did not land (a retry only where it can help, the SAME
 * command); R56 what goes back, turned by his word (nothing sent); R57 his
 * key and the wait, « Actualiser » re-reads and says when nothing changed;
 * R57A the supplier's word and the one act; R59 the end, strip « Terminée ».
 * The road home carries its own overline and no stage strip.
 */
type Ecran = Awaited<ReturnType<typeof mountRider>>;
/** What the four-stage strip announces (its accessibility label — no appearance). */
const etape = (s: Ecran): string | null => {
  const n = s.tree.root.findAll((x) => typeof x.props['accessibilityLabel'] === 'string' && String(x.props['accessibilityLabel']).startsWith('Étape en cours :'));
  return n.length === 0 ? null : String(n[0]!.props['accessibilityLabel']);
};
const vu = (s: Ecran): string => `on screen: ${JSON.stringify(s.texts())}`;

describe('Séra R4 · the road home, page by page (pack R54–R59)', () => {
  it('R54 → R55 (Séra silent) → « Réessayer » sends the SAME act → R56 sends nothing → R57 « Actualiser » says nothing changed (a failed read says nothing) → R57A → R59 « Terminée »', async () => {
    const state = courseInMode('DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR');
    const world = freshWorld();
    // The phone's network for one path: Séra does not answer (503), the door never heard it.
    const panne = new Set<string>();
    const reseau: Route = (path) => (panne.delete(path) ? { status: 503, json: { ok: false } } : null);
    const { s, w } = await toTheDoor([reseau, logistics(state), custody(world, state)]);
    await s.press('Enregistrer son accord');
    await s.press('Un souci ?');
    await s.press('Argent pas prêt');
    await s.press('Enregistrer la situation');
    world.expired = true;
    await s.press('Vérifier la fin du délai');

    // R54 « Préparer le retour »: the road home's overline, no stage strip,
    // why it goes home (a buyer fault: the fee stays), the bag's seal, one act.
    expect(s.texts(), vu(s)).toContain('Préparer le retour');
    expect(s.texts()).toContain('Retour chez le vendeur');
    expect(etape(s), 'the road home has no stage strip').toBeNull();
    expect(s.shows("La livraison s'arrête ici.")).toBe(true);
    expect(s.shows('Les frais de course restent pris.')).toBe(true);
    expect(s.shows('Le colis retourne au vendeur.')).toBe(true);
    expect(s.shows(RETSEAL)).toBe(true);
    expect(s.shows('Garde confirmée : vous'), 'the holder card leads the page').toBe(true);
    expect(s.shows('Code de remise'), 'never her code on the road home').toBe(false);
    expect(s.canPress('Enregistrer le retour')).toBe(true);

    // R55 « Retour non enregistré »: Séra did not answer. What failed, what
    // stays recorded, the parcel his, and « Réessayer » — the same act again.
    panne.add('/rider/return/open');
    await s.press('Enregistrer le retour');
    expect(s.texts(), vu(s)).toContain('Retour non enregistré');
    expect(s.shows('Séra ne répond pas.')).toBe(true);
    expect(s.shows("La livraison s'arrête ici."), 'what is recorded does not change').toBe(true);
    expect(s.shows('Ce qui est déjà noté ne change pas. Le colis reste avec vous.')).toBe(true);
    expect(s.shows(RETSEAL)).toBe(true);
    expect(world.returnOpen, 'the door never heard it').toBe(false);
    await s.press('Réessayer');
    const ouvertures = w.calls.filter((c) => c.path === '/rider/return/open');
    expect(ouvertures).toHaveLength(2);
    expect(ouvertures[1]?.body?.['command_id'], 'the retry is the SAME act').toBe(ouvertures[0]?.body?.['command_id']);
    expect(world.returnOpen).toBe(true);

    // R56 « Rendre au vendeur »: the bag, its seal, where it goes; his word turns the page.
    expect(s.texts(), vu(s)).toContain('Rendre au vendeur');
    expect(s.texts()).toContain('Retour chez le vendeur');
    expect(etape(s)).toBeNull();
    expect(s.shows(RETSEAL)).toBe(true);
    const avant = w.calls.length;
    await s.press('Je suis chez le vendeur');
    expect(w.calls.length, 'turning the page is not an act').toBe(avant);

    // R57 « Retour au vendeur »: his key, said to the supplier; « Actualiser »
    // re-reads the session and says when nothing changed — never on a failed read.
    state.codeRetour = CLE_COURSIER;
    await s.poll();
    expect(s.texts(), vu(s)).toContain('Retour au vendeur');
    expect(s.shows(CLE_COURSIER)).toBe(true);
    expect(s.shows('On attend que le vendeur confirme votre code.')).toBe(true);
    const lectures = w.calls.filter((c) => c.path === '/rider/moi').length;
    panne.add('/rider/moi');
    await s.press('Actualiser');
    expect(s.shows("Le vendeur n'a pas encore confirmé."), 'a read that failed never says « nothing changed »').toBe(false);
    await s.press('Actualiser');
    expect(w.calls.filter((c) => c.path === '/rider/moi').length, 'each « Actualiser » re-reads the session').toBe(lectures + 2);
    expect(s.shows("Le vendeur n'a pas encore confirmé. Gardez le colis avec vous."), vu(s)).toBe(true);
    // The line is about THAT read: a later one that fails takes it back.
    panne.add('/rider/moi');
    await s.press('Actualiser');
    expect(s.shows("Le vendeur n'a pas encore confirmé."), 'an old « nothing new » never outlives a failed read').toBe(false);
    expect(w.calls.some((c) => c.path === '/rider/return/handover'), 'reading is not handing over').toBe(false);

    // R57A « Retour prêt à valider »: the supplier's word, the parcel his until Séra answers.
    state.retourConfirmeAt = '2026-09-17T09:30:00.000Z';
    state.codeRetourFournisseur = CLE_VENDEUR;
    await s.poll();
    expect(s.texts(), vu(s)).toContain('Retour prêt à valider');
    expect(s.shows("Le colis reste avec vous jusqu'à la réponse de Séra.")).toBe(true);
    expect(s.shows("Le vendeur n'a pas encore confirmé."), 'the old no-news line is gone').toBe(false);
    expect(etape(s)).toBeNull();
    world.armed = { seller: CLE_VENDEUR, rider: CLE_COURSIER };
    await s.press('Valider la remise au vendeur');

    // R59 « Course terminée »: the strip says « Terminée », the overline and the holder card leave.
    expect(s.texts(), vu(s)).toContain('Course terminée');
    expect(etape(s)).toBe('Étape en cours : Terminée');
    expect(s.shows('Colis rendu au vendeur.')).toBe(true);
    expect(s.shows('Le retour est noté. Vous revenez en service.')).toBe(true);
    expect(s.texts()).not.toContain('Retour chez le vendeur');
    expect(s.shows('Garde confirmée : vous'), 'nothing of this course is his now').toBe(false);
    expect(s.canPress('Revenir en service')).toBe(true);
    // The way out reads Séra and says how the read went: an answer clears
    // what the earlier failed read said; silence is said, never nothing.
    const SILENCE = 'Pas de réponse de Séra. Réessayez dans un moment.';
    await s.press('Revenir en service');
    expect(s.shows(SILENCE), `Séra answered: ${vu(s)}`).toBe(false);
    expect(s.canPress('Revenir en service'), vu(s)).toBe(true);
    panne.add('/rider/moi');
    await s.press('Revenir en service');
    expect(s.shows(SILENCE), vu(s)).toBe(true);
  }, 20_000);

  it.each([
    ['with the supplier’s shop on the course: where to bring it back, its map and the call; at the shop the call stays, the place leaves', true],
    ['with no shop sent: neither page speaks of a place or a call, and both go on', false],
  ])('R56 → R57 %s', async (_quoi, la) => {
    const state = courseInMode('DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR');
    if (la) {
      state.boutique = {
        location: { landmark: 'Kiosque orange', directions: '', zone: 'Zogona, Ouagadougou', pin: { lat: 12.3801, lng: -1.4902 } },
        telephone: '70 00 11 22',
      };
    }
    const world = freshWorld();
    const { s, w } = await toTheDoor([logistics(state), custody(world, state)]);
    await s.press('La cliente refuse le colis');
    await s.press('Non, abîmé');
    await s.press('Enregistrer le constat');
    expect(s.shows('Kiosque orange'), 'before the return is opened, nothing yet of the shop').toBe(false);
    await s.press('Enregistrer le retour');

    expect(s.texts(), vu(s)).toContain('Rendre au vendeur');
    expect(s.shows("Rapportez le sac de retour au vendeur qui vous l'a remis."), vu(s)).toBe(true);
    expect(s.shows('La pharmacie du marché'), 'her place is not on the road home').toBe(false);
    expect(s.shows('Repère de la boutique'), vu(s)).toBe(la);
    expect(s.shows('Kiosque orange'), vu(s)).toBe(la);
    expect(s.shows('Téléphone de la boutique : 70\u00a000\u00a011\u00a022'), vu(s)).toBe(la);
    expect(s.canPress('Itinéraire vers la boutique')).toBe(la);
    expect(s.canPress('Appeler la boutique')).toBe(la);
    const envois = w.calls.length;
    const avant = Linking.opened.length;
    if (la) {
      await s.press('Itinéraire vers la boutique');
      await s.press('Appeler la boutique');
    }
    await s.press('Je suis chez le vendeur');
    expect(w.calls.length, 'a map, a call, turning the page: none is an act').toBe(envois);
    state.codeRetour = CLE_COURSIER;
    await s.poll();
    expect(s.shows(CLE_COURSIER), vu(s)).toBe(true);
    expect(s.shows('Kiosque orange'), 'he is there: the place leaves').toBe(false);
    expect(s.canPress('Appeler la boutique'), 'the call stays while he waits for the supplier').toBe(la);
    if (la) await s.press('Appeler la boutique');
    expect(Linking.opened.slice(avant)).toEqual(
      la ? ['https://www.google.com/maps/dir/?api=1&destination=12.3801,-1.4902', 'tel:70001122', 'tel:70001122'] : [],
    );
    expect(s.canPress('Actualiser'), 'the page’s own act stays').toBe(true);
    s.unmount();
  });

  it('R55 refused by name: no « Réessayer » (it would replay the refusal) — « Actualiser » reads Séra, and nothing is sent again', async () => {
    const state = courseInMode('DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR');
    const world = freshWorld();
    const { s, w } = await toTheDoor([logistics(state), custody(world, state)]);
    await s.press('Enregistrer son accord');
    await s.press('Un souci ?');
    await s.press('Argent pas prêt');
    await s.press('Enregistrer la situation');
    world.expired = true;
    await s.press('Vérifier la fin du délai');
    // Custody forgets the decided return (the canon's refusal by name for an order with none).
    world.expiredInto = null;
    await s.press('Enregistrer le retour');
    expect(s.texts(), vu(s)).toContain('Retour non enregistré');
    expect(s.canPress('Réessayer'), 'the same act would only replay the refusal').toBe(false);
    expect(s.canPress('Actualiser')).toBe(true);
    const ouvertures = w.calls.filter((c) => c.path === '/rider/return/open').length;
    await s.press('Actualiser');
    expect(w.calls.filter((c) => c.path === '/rider/return/open').length, 'reading sends no act').toBe(ouvertures);
  });

  it('R58A « Retour bloqué »: the refusal by name, the parcel his; « Actualiser » re-reads and sends no hand-over; then R57A again', async () => {
    const state = courseInMode('DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR');
    const world = freshWorld();
    const { s, w } = await toTheDoor([logistics(state), custody(world, state)]);
    await s.press('La cliente refuse le colis');
    await s.press('Oui, intact');
    await s.press('Enregistrer le constat');
    await s.press('Enregistrer le retour');
    await s.press('Je suis chez le vendeur');
    state.codeRetour = CLE_COURSIER;
    state.retourConfirmeAt = '2026-09-17T09:30:00.000Z';
    state.codeRetourFournisseur = CLE_VENDEUR;
    await s.poll();
    await s.press('Valider la remise au vendeur');
    expect(s.texts(), vu(s)).toContain('Retour bloqué');
    expect(s.texts()).toContain('Retour chez le vendeur');
    expect(etape(s)).toBeNull();
    expect(s.shows("Les deux codes n'ont pas ouvert.")).toBe(true);
    expect(s.shows("Vous restez le gardien jusqu'au bout du retour.")).toBe(true);
    expect(s.canPress('Valider la remise au vendeur'), 'no second hand-over from the blocked page').toBe(false);
    const remises = w.calls.filter((c) => c.path === '/rider/return/handover').length;
    const lectures = w.calls.filter((c) => c.path === '/rider/moi').length;
    await s.press('Actualiser');
    expect(w.calls.filter((c) => c.path === '/rider/moi').length, '« Actualiser » reads the session').toBe(lectures + 1);
    expect(w.calls.filter((c) => c.path === '/rider/return/handover').length, 'reading is not handing over').toBe(remises);
    expect(s.texts(), vu(s)).toContain('Retour prêt à valider');
    expect(s.canPress('Valider la remise au vendeur')).toBe(true);
  });
});
