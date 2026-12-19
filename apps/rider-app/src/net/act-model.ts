import {
  custodyBegan,
  custodyWithCustomer,
  evidenceHeld,
  inspectionHeld,
  returnOpened,
  returnedToSupplier,
  transitArrived,
  transitDeparted,
  validRejectionRecorded,
  verificationAccepted,
  windowExpiredInto,
  windowOpened,
  type CustodyAnswer,
} from './custody-acts';
import type { ActStage } from './act-memory';
import type { EtapeKind } from './rider-session';

/**
 * ═══ SE-LIVE-4c-vi · WHAT THE RIDER IS TOLD AFTER A CUSTODY ACT ═══
 *
 * Pure, so the screen stays thin and every outcome is testable without
 * rendering. It decides only WHICH sentence; the catalog holds the words.
 *
 * ⚠ THE ONE RULE THIS FILE EXISTS FOR: **a refused package is not an error.**
 * When a rider opens a parcel and the goods do not match, they refuse — and
 * that refusal is a first-class custody fact the ledger records (« no generic
 * failed terminal »). The server answers it with `200 {ok:true,
 * kind:'refused'}`, the same shape as an acceptance, which is precisely how
 * verifier blocker A4 got in. So this model reads `verificationAccepted` and
 * `custodyBegan` — never « did the request succeed » — and it says the true
 * thing in each case:
 *
 *   accepted  → the rider may go on and seal.
 *   refused   → « Colis refusé. Le fournisseur garde le colis. » The package stays
 *               with the seller, custody never begins, and the rider has done
 *               their job correctly. Nothing here treats that as a failure.
 *   offline   → nothing was sent and nothing was stored (the custody acts are
 *               deliberately not queued — they carry two of the four secrets).
 *   unreachable → « rien n'est perdu » — the same act may be retried with the
 *               same command_id, so the rider is not made to fear a duplicate.
 */

export type ActPhase =
  | { readonly kind: 'idle' }
  | { readonly kind: 'working' }
  | { readonly kind: 'answered'; readonly answer: CustodyAnswer };

export const ACT_IDLE: ActPhase = { kind: 'idle' };

/** Headline + optional hint + tone, as CATALOG KEYS. The screen resolves them;
 *  this file never spells a word. */
export interface ActOutcomeKeys {
  readonly title: string;
  readonly hint?: string | undefined;
  readonly tone: 'ok' | 'refused' | 'waiting';
}

/** A refusal custody named that no sentence of this screen says more about:
 *  the rider is told it plainly, and told the one next step. */
const REFUSED: ActOutcomeKeys = { title: 'acts.refused', hint: 'acts.refused_hint', tone: 'refused' };

/** What to show after a PICKUP VERIFICATION. */
export function verifyOutcome(answer: CustodyAnswer): ActOutcomeKeys {
  // MACHINE-CARRIED (founder ruling 2026-08-10): the session has not yet
  // delivered the verification code — the act refused LOCALLY, before any
  // byte left the phone. A waiting truth, not a fault: the code arrives once
  // the supplier confirms the ramassage, and the same send then goes through.
  if (answer.kind === 'refused' && answer.reason === 'verification_code_missing') {
    return { title: 'verify.code_manquant', hint: 'verify.code_manquant_hint', tone: 'waiting' };
  }
  // Custody does not hold the course's code yet (logistics' arm has not
  // landed): a waiting truth, so the next tap is a fresh check.
  if (answer.kind === 'refused' && answer.reason === 'pickup_code_not_yet') {
    return { title: 'verify.code_pas_encore', hint: 'verify.code_pas_encore_hint', tone: 'waiting' };
  }
  // Five refused checks locked it (PORTE-FICHIER-1): a WAITING truth — once
  // Séra unlocks, the same send works — so the next tap is a fresh check,
  // never a replay of this answer.
  if (answer.kind === 'refused' && answer.reason === 'pickup_check_locked') {
    return { title: 'verify.bloque', hint: 'verify.bloque_hint', tone: 'waiting' };
  }
  if (answer.kind === 'recorded') {
    return verificationAccepted(answer)
      ? { title: 'acts.verify_accepted', tone: 'ok' }
      // A refusal recorded by the ledger. The rider did their job; the seller
      // keeps the package. This is NOT an error state and must not read as one.
      : { title: 'acts.verify_refused', tone: 'refused' };
  }
  return sharedOutcome(answer);
}

/** What to show after a SEAL / begin-custody. */
export function sealOutcome(answer: CustodyAnswer): ActOutcomeKeys {
  if (answer.kind === 'recorded') {
    return custodyBegan(answer)
      ? { title: 'acts.custody_taken', tone: 'ok' }
      // Recorded, but custody did NOT begin — e.g. the seal was registered
      // against a verification that was refused. Never claim the package.
      : REFUSED;
  }
  return sharedOutcome(answer);
}

/**
 * VRAI-ROUTE — what to show after « En route » was tapped. A recorded
 * departure advances the screen, so the sentences that matter here are the
 * refusals: `custody_not_with_courier` is the ledger saying the seal is not
 * (or no longer) this rider's — said plainly, never as a generic failure.
 */
export function departOutcome(answer: CustodyAnswer): ActOutcomeKeys {
  if (transitDeparted(answer)) return { title: 'route.depart_note', tone: 'ok' };
  if (answer.kind === 'refused' && answer.reason === 'custody_not_with_courier') {
    return { title: 'route.pas_en_garde', hint: 'route.pas_en_garde_hint', tone: 'refused' };
  }
  if (answer.kind === 'recorded') return REFUSED;
  return sharedOutcome(answer);
}

/** VRAI-ROUTE — what to show after « Je suis arrivé » was tapped. Same law:
 *  `not_departed` gets its own true sentence (the departure must be recorded
 *  first), everything else reads as the acts around it do. */
export function arriveOutcome(answer: CustodyAnswer): ActOutcomeKeys {
  if (transitArrived(answer)) return { title: 'route.arrivee_notee', tone: 'ok' };
  if (answer.kind === 'refused' && answer.reason === 'not_departed') {
    return { title: 'route.pas_parti', hint: 'route.pas_parti_hint', tone: 'refused' };
  }
  if (answer.kind === 'recorded') return REFUSED;
  return sharedOutcome(answer);
}

/** RIDER-DELIVERY-SCREEN — what to show after the HANDOFF-PROOF submit. */
export function evidenceOutcome(answer: CustodyAnswer): ActOutcomeKeys {
  // « already submitted » is the same held truth as a fresh acceptance — one
  // bundle, held once; a rider who resends after a doubt is told it is held.
  if (evidenceHeld(answer)) return { title: 'delivery.evidence_held', tone: 'ok' };
  // Custody holds no arrival for this attempt and logged nothing: a WAITING
  // truth — once « Je suis arrivé » lands, « Réessayer » here will work.
  if (notArrived(answer)) return { title: 'route.pas_arrive', hint: 'route.pas_arrive_hint', tone: 'waiting' };
  // The door's card says its own way out under this refusal
  // (`delivery.preuve_bloquee`): one call-Séra line, never two.
  if (answer.kind === 'recorded' || answer.kind === 'refused') {
    return { title: 'acts.refused', tone: 'refused' };
  }
  return sharedOutcome(answer);
}

/**
 * PORTE-CUSTODY part C — what to show after a door-inspection act. Held (the
 * ledger's `accepted`, its repeat, or `inspection_already_accepted`)
 * advances the screen to the buyer's code, so the ok sentence is the
 * half-second confirmation. A contrary act is refused by the name of what
 * custody recorded, and each says so calmly, with the road it leaves open;
 * any other refusal custody named is shown plainly (retrying replays the
 * same answer); the three transport answers keep their standing sentences.
 */
export function inspectionOutcome(answer: CustodyAnswer): ActOutcomeKeys {
  if (inspectionHeld(answer)) {
    return answer.kind === 'refused'
      ? { title: 'delivery.inspection_notee', hint: 'inspect.deja_accord_hint', tone: 'ok' }
      : { title: 'delivery.inspection_notee', tone: 'ok' };
  }
  if (notArrived(answer)) return { title: 'route.pas_arrive', hint: 'route.pas_arrive_hint', tone: 'waiting' };
  if (answer.kind === 'refused') {
    if (answer.reason === 'inspection_already_refused_valid') return { title: 'reject.deja_note', tone: 'waiting' };
    if (answer.reason === 'inspection_already_refused_buyer_risk') return { title: 'inspect.deja_refus', tone: 'waiting' };
    // A package's article: her final change of mind is already its one inspection.
    if (answer.reason === 'change_of_mind_recorded') return { title: 'inspect.deja_refus', tone: 'waiting' };
    if (answer.reason === 'return_in_progress') return { title: 'retour.deja_decide', tone: 'waiting' };
    // Shop+ cancelled the order after the seal: no accord, no door payment, the parcel stays his.
    if (answer.reason === 'order_cancelled') return { title: 'delivery.commande_annulee', tone: 'refused' };
    return REFUSED;
  }
  // Her own refusal (card B), recorded on her window: the window says what is next.
  if (answer.kind === 'recorded' && answer.body['kind'] === 'invalid_rejection') return { title: 'inspect.deja_refus', tone: 'waiting' };
  if (answer.kind === 'recorded') return REFUSED;
  return sharedOutcome(answer);
}

/** RIDER-DELIVERY-SCREEN — what to show after the buyer's code was presented. */
export function dropOutcome(answer: CustodyAnswer): ActOutcomeKeys {
  if (custodyWithCustomer(answer)) return { title: 'delivery.done', tone: 'ok' };
  if (answer.kind === 'refused') {
    // The two refusals a rider can ACT on get their own true sentences; a
    // wrong code is NOT burned (the spine refuses without consuming), so
    // « redemandez-le » is honest advice, not a consolation.
    if (answer.reason === 'drop_code_refused') {
      return { title: 'delivery.wrong_code', hint: 'delivery.wrong_code_hint', tone: 'refused' };
    }
    // Her code has not reached custody yet — never « not the right code »:
    // the same code works once Shop+'s arm lands, under a fresh command.
    if (answer.reason === 'drop_code_not_yet') {
      return { title: 'delivery.code_pas_encore', hint: 'delivery.code_pas_encore_hint', tone: 'waiting' };
    }
    // Five wrong codes locked it (founder ruling 2026-11-26): a WAITING truth
    // — once Séra unlocks, retyping the buyer's code works — so the next tap
    // is a fresh command, never a replay of this answer.
    if (answer.reason === 'drop_code_locked') {
      return { title: 'delivery.code_bloque', hint: 'delivery.code_bloque_hint', tone: 'waiting' };
    }
    if (answer.reason === 'not_validated' || answer.reason === 'validation_before_evidence') {
      return { title: 'delivery.not_validated', hint: 'delivery.not_validated_hint', tone: 'waiting' };
    }
    // PORTE-CUSTODY part C — the §6.3 door stage's two ordered facts, each a
    // WAITING truth (retrying WILL work once the fact lands): the buyer's
    // accord must be recorded first, and the door leg must be
    // provider-confirmed. The rider can never assert the payment (SE-I11) —
    // the sentence says who does, and that the code will then work.
    if (answer.reason === 'inspection_not_accepted') {
      return { title: 'delivery.inspection_not_accepted', hint: 'delivery.inspection_not_accepted_hint', tone: 'waiting' };
    }
    if (answer.reason === 'door_payment_not_confirmed') {
      return { title: 'delivery.door_payment_not_confirmed', hint: 'delivery.door_payment_not_confirmed_hint', tone: 'waiting' };
    }
    // A return home is already decided: the road home takes the screen.
    if (answer.reason === 'return_in_progress') return { title: 'retour.deja_decide', tone: 'refused' };
    // Shop+ cancelled the order after the seal: custody refuses the hand-over and nothing is written.
    if (answer.reason === 'order_cancelled') return { title: 'delivery.commande_annulee', tone: 'refused' };
    return REFUSED;
  }
  if (answer.kind === 'recorded') return REFUSED;
  return sharedOutcome(answer);
}

/** Delivered, from the phase — the delivery screen's one terminal question. */
export function dropDone(phase: ActPhase): boolean {
  return phase.kind === 'answered' && custodyWithCustomer(phase.answer);
}

/**
 * ═══ RETOUR-VIVANT-1 — WHAT THE RIDER IS TOLD ON THE LADDER AND THE ROAD
 * HOME ═══
 *
 * The same one rule: a refusal at the door is NOT an error. It is the §6.4
 * ladder's first rung, a custody fact the ledger records, and the sentences
 * below say the true thing in each case — the window is open, the window is
 * not over yet, the fee stays, the package goes home, the keys did not open.
 */

/** After « Un souci ? » named its reason (`POST /rider/door/refusal`). */
export function refusalOutcome(answer: CustodyAnswer): ActOutcomeKeys {
  if (windowOpened(answer)) return { title: 'retry.status', tone: 'ok' };
  if (answer.kind === 'refused') {
    // The window already exists — a second reason cannot mint another one.
    // Held truth, not a fault: the screen shows the window it already has.
    if (answer.reason === 'ladder_already_open') return { title: 'retry.status', tone: 'ok' };
    if (answer.reason === 'order_already_delivered') return { title: 'delivery.done', tone: 'ok' };
    // Her door payment is confirmed (Card A): her code is the road — the
    // card above stays usable, and a change of mind is still hers to say.
    if (answer.reason === 'door_already_paid') return { title: 'retry.deja_paye', hint: 'retry.deja_paye_hint', tone: 'ok' };
    // Each names what custody knows and leaves the other reasons, or a call.
    if (answer.reason === 'nothing_due_at_door') return { title: 'reason.rien_a_payer', hint: 'reason.autre_hint', tone: 'refused' };
    if (answer.reason === 'buyer_was_present') return { title: 'reason.cliente_la', hint: 'reason.autre_hint', tone: 'refused' };
    if (answer.reason === 'return_in_progress') return { title: 'retour.deja_decide', tone: 'refused' };
    if (notArrived(answer)) return { title: 'route.pas_arrive', hint: 'route.pas_arrive_hint', tone: 'waiting' };
    return REFUSED;
  }
  if (answer.kind === 'recorded') return REFUSED;
  return sharedOutcome(answer);
}

/** After « Le temps est passé » (`POST /rider/door/expire`). `window_not_expired`
 *  is a WAITING truth — custody's clock, not the phone's, and the same tap
 *  will land once the hour on screen has passed. */
export function expireOutcome(answer: CustodyAnswer): ActOutcomeKeys {
  if (windowExpiredInto(answer) !== null) return { title: 'retry.expired_note', tone: 'ok' };
  if (answer.kind === 'refused') {
    if (answer.reason === 'window_not_expired') {
      return { title: 'retry.not_expired', hint: 'retry.not_expired_hint', tone: 'waiting' };
    }
    // She paid inside the window: no expiry to decide, her code is the road.
    if (answer.reason === 'door_already_paid') return { title: 'retry.deja_paye', hint: 'retry.deja_paye_hint', tone: 'ok' };
    // A payment waits for her accord: the window cannot end on her fault until
    // the accord is noted — the accord screen is the way on.
    if (answer.reason === 'door_payment_awaits_accord') return { title: 'delivery.inspection_not_accepted', tone: 'waiting' };
    if (answer.reason === 'return_in_progress') return { title: 'retour.deja_decide', tone: 'refused' };
    if (notArrived(answer)) return { title: 'route.pas_arrive', hint: 'route.pas_arrive_hint', tone: 'waiting' };
    return REFUSED;
  }
  if (answer.kind === 'recorded') return REFUSED;
  return sharedOutcome(answer);
}

/** After « Préparer le retour » (`POST /rider/return/open`). */
export function returnOpenOutcome(answer: CustodyAnswer): ActOutcomeKeys {
  if (returnOpened(answer)) return { title: 'retour.ouvert', tone: 'ok' };
  if (answer.kind === 'refused') {
    // Custody has no refusal on record that sends this package home — the
    // ladder was not walked to its end. Said plainly; retrying replays it.
    if (answer.reason === 'no_valid_rejection' || answer.reason === 'no_buyer_fault_refusal') {
      return { title: 'retour.pas_de_refus', hint: 'retour.pas_de_refus_hint', tone: 'refused' };
    }
    if (notArrived(answer)) return { title: 'route.pas_arrive', hint: 'route.pas_arrive_hint', tone: 'waiting' };
    return REFUSED;
  }
  if (answer.kind === 'recorded') return REFUSED;
  return sharedOutcome(answer);
}

/** After « Échanger les deux codes » (`POST /rider/return/handover`). A refused
 *  pair spends neither key (the registry checks both before consuming either),
 *  so « réessayez » is honest. A refusal while the keys are armed counts toward
 *  the five-try lock; one before they are armed does not. */
export function handoverOutcome(answer: CustodyAnswer): ActOutcomeKeys {
  if (returnedToSupplier(answer)) return { title: 'retour.done', tone: 'ok' };
  if (answer.kind === 'refused') {
    if (answer.reason === 'return_two_key_refused') {
      return { title: 'retour.refuse_deux_cles', hint: 'retour.refuse_deux_cles_hint', tone: 'waiting' };
    }
    // Five wrong keys locked it (PORTE-FICHIER-1): the parcel stays with him
    // until Séra unlocks; then the same exchange works, as a fresh act.
    if (answer.reason === 'return_handover_locked') {
      return { title: 'retour.bloque', hint: 'retour.bloque_hint', tone: 'waiting' };
    }
    if (answer.reason === 'return_not_open') return { title: 'retour.not_open', tone: 'refused' };
    return REFUSED;
  }
  if (answer.kind === 'recorded') return REFUSED;
  return sharedOutcome(answer);
}

/** The ONE retry window is open on the ledger — this session's answer, or the
 *  `ladder_already_open` twin (a relaunch that re-refused is told the window
 *  it already has). */
export function windowIsOpen(phase: ActPhase): boolean {
  if (phase.kind !== 'answered') return false;
  if (windowOpened(phase.answer)) return true;
  return phase.answer.kind === 'refused' && phase.answer.reason === 'ladder_already_open';
}

/** Into which arm the window expired — the ledger's word, from the phase. */
export function windowExpiredTo(phase: ActPhase): 'return' | 'reschedule' | null {
  return phase.kind === 'answered' ? windowExpiredInto(phase.answer) : null;
}

/** The buyer's VALID refusal is on the ledger — the inspection's third
 *  answer, or custody refusing a contrary act because her valid refusal is
 *  what it recorded (`inspection_already_refused_valid`): the road home. */
export function validRejectionHeld(phase: ActPhase): boolean {
  if (phase.kind !== 'answered') return false;
  if (validRejectionRecorded(phase.answer)) return true;
  return phase.answer.kind === 'refused' && phase.answer.reason === 'inspection_already_refused_valid';
}

/** Custody refused a door act because it holds no arrival for this attempt
 *  (`not_arrived`, nothing logged): the arrival is the way out. */
export function notArrived(answer: CustodyAnswer): boolean {
  return answer.kind === 'refused' && answer.reason === 'not_arrived';
}

/** Her door payment landed inside the window: custody refused its expiry
 *  (`door_already_paid`), so the window no longer holds the screen. */
export function paidInsideWindow(phase: ActPhase): boolean {
  return phase.kind === 'answered' && phase.answer.kind === 'refused' && phase.answer.reason === 'door_already_paid';
}

/** The open window was opened for her absence (card B): if she comes back
 *  and no longer wants it, her refusal is her inspection, never a second
 *  window. Read from custody's answer; a window this phone cannot name is
 *  not one. */
export function absenceWindow(phase: ActPhase): boolean {
  if (phase.kind !== 'answered' || phase.answer.kind !== 'recorded' || !windowOpened(phase.answer)) return false;
  const outcome = phase.answer.body['outcome'];
  const reason = outcome !== null && typeof outcome === 'object' ? (outcome as Record<string, unknown>)['reasonCode'] : undefined;
  return reason === 'honest_absence' || reason === 'unusable_location';
}

/** Her own refusal at the door is recorded (`invalid_rejection`). */
export function buyerRefusalRecorded(phase: ActPhase): boolean {
  return phase.kind === 'answered' && phase.answer.kind === 'recorded' && phase.answer.body['kind'] === 'invalid_rejection';
}

/** A door act was refused because a return home is already decided
 *  (`return_in_progress`) — an answer this phone lost decided it. */
export function returnAlreadyDecided(phase: ActPhase): boolean {
  return phase.kind === 'answered' && phase.answer.kind === 'refused' && phase.answer.reason === 'return_in_progress';
}

/** The return is open — gates the two-key screen on the ledger's word. */
export function returnIsOpen(phase: ActPhase): boolean {
  return phase.kind === 'answered' && returnOpened(phase.answer);
}

/** The package is home — the return road's terminal, from the phase. */
export function returnDone(phase: ActPhase): boolean {
  return phase.kind === 'answered' && returnedToSupplier(phase.answer);
}

/** Evidence held, from the phase — gates the code entry the way `maySeal`
 *  gates the seal: on the LEDGER's word, never on « the request worked ». */
export function evidenceIsHeld(phase: ActPhase): boolean {
  return phase.kind === 'answered' && evidenceHeld(phase.answer);
}

/** PORTE-CUSTODY part C — the buyer's accord held, from the phase. Gates the
 *  code entry on a pay-at-door course exactly as `evidenceIsHeld` gates it:
 *  on the LEDGER's word, never on the tap. */
export function inspectionIsHeld(phase: ActPhase): boolean {
  return phase.kind === 'answered' && inspectionHeld(phase.answer);
}

/** The three non-ledger answers read the same for both acts. */
function sharedOutcome(answer: CustodyAnswer): ActOutcomeKeys {
  switch (answer.kind) {
    case 'offline':
      return { title: 'acts.offline', hint: 'acts.offline_hint', tone: 'waiting' };
    case 'unauthorized':
      // The rider's code stopped working mid-shift (revoked, or the wire is
      // unarmed). It is not a statement about the package.
      return { title: 'signin.bad_code', hint: 'signin.bad_code_hint', tone: 'refused' };
    case 'unreachable':
      return { title: 'acts.unreachable', hint: 'acts.unreachable_hint', tone: 'waiting' };
    case 'refused':
      // A refusal custody named (`seal_already_used`, `package_claim_not_held`,
      // `rider_did_not_verify_this_pickup`…). Shown as a refusal, not retried:
      // retrying changes nothing.
      return REFUSED;
    default:
      return REFUSED;
  }
}

/**
 * May the rider move on to the seal? Only after the ledger ACCEPTED the
 * verification — SE-I05's « custody begins only after rider pickup
 * verification AND custody-seal registration », in that order. A refused or
 * unsent verification leaves the rider exactly where they were.
 */
export function maySeal(phase: ActPhase): boolean {
  return phase.kind === 'answered' && verificationAccepted(phase.answer);
}

/** Has the package actually moved into this rider's custody? The one question
 *  the screen may ask, and only the ledger answers it. */
export function holdsPackage(phase: ActPhase): boolean {
  return phase.kind === 'answered' && custodyBegan(phase.answer);
}

/**
 * ═══ WHAT THE SCREEN SHOWS AFTER THE OS KILLED THE APP (blocker A2) ═══
 *
 * FOUNDER RULING (2026-08-07): « persisting act on the phone ».
 *
 * The two above read a LIVE ledger answer, which is the only real authority —
 * and after an OS kill there isn't one, because the app performs no custody
 * read (the rider door deliberately opens none). So a rider whose phone was
 * killed between an accepted verification and the seal was dropped back onto
 * the checklist, against a pickup code the spine had already consumed:
 * `secret_already_used` for ever, and no route to recover the package.
 *
 * ⚠ MEMORY NEVER OUTRANKS AN ANSWER. When this session has heard from the
 * ledger, that answer decides — the remembered stage only fills the gap where
 * there is nothing, which is exactly the relaunch case. Nothing here fabricates
 * a `CustodyAnswer`; the phone is allowed to remember what it was told, not to
 * invent what it was not.
 */
/**
 * The remembered ladder, in the order the road runs: each rung implies every
 * rung below it, so a phone that remembers 'departed' still knows the package
 * is held and the verification was accepted. VRAI-ROUTE added the two road
 * rungs — without this ordering, an app killed mid-road would read
 * `remembered === 'custody_taken'` as false and drop the rider back onto a
 * checklist whose pickup code the ledger already consumed.
 */
const STAGE_RUNG: Record<ActStage, number> = {
  none: 0,
  verification_accepted: 1,
  custody_taken: 2,
  departed: 3,
  arrived: 4,
  // RETOUR-VIVANT-1 — the return road sits ABOVE the door: each of these
  // implies « arrived », so the road's own gates still hold underneath.
  valid_rejection: 5,
  refused_final: 5,
  reschedule: 5,
  return_open: 6,
};

/**
 * ═══ RETOUR-VIVANT-1 (verifier BLOCKER, closed) — THE RETURN ROAD SURVIVES
 * A KILL ═══
 *
 * The return screens were gated on this session's phases ONLY, so an OS kill
 * anywhere between the ladder's end and the handover relaunched the rider onto
 * the buyer's code card: his return key shown nowhere, the supplier unable to
 * confirm it, the package his for ever. Each gate below reads the LEDGER's
 * word carried three ways — this session's answer, the SESSION (logistics
 * mints the rider's key only on custody's own retour-ouvert wire), or the
 * remembered rung — and memory never outranks a live answer.
 */
export function returnRoadOpen(returnOpenPhase: ActPhase, codeRetour: string | null, remembered: ActStage): boolean {
  if (returnIsOpen(returnOpenPhase)) return true;
  if (codeRetour !== null) return true;
  return remembered === 'return_open';
}

export function refusedFinalDue(expirePhase: ActPhase, remembered: ActStage): boolean {
  return windowExpiredTo(expirePhase) === 'return' || remembered === 'refused_final';
}

export function validRejectionDue(inspectionPhase: ActPhase, remembered: ActStage): boolean {
  return validRejectionHeld(inspectionPhase) || remembered === 'valid_rejection';
}

/** REPROGRAMMATION-1 — the poster « On repasse un autre jour » is due only
 *  while the founder has NOT yet fixed the next passage: once the session
 *  says `passage ≥ 2` the door road is the rider's screen again, whatever
 *  this session's phase or the remembered rung still say about the first. */
export function rescheduleDue(expirePhase: ActPhase, remembered: ActStage, passage: number = 1): boolean {
  if (passage >= 2) return false;
  return windowExpiredTo(expirePhase) === 'reschedule' || remembered === 'reschedule';
}

const rememberedAtLeast = (remembered: ActStage, rung: ActStage): boolean =>
  STAGE_RUNG[remembered] >= STAGE_RUNG[rung];

/**
 * The SESSION's word on custody, as a floor under the phone's memory. Logistics
 * names this order's current stop « livraison » or « retour » only when
 * custody's own answer places the package with this rider (SE-I03, SE-I04),
 * so a phone with no usable memory — a new phone, a disk that refused the
 * write — still knows the package is in his hands. The floor is that and no
 * more: the session carries custody, not the road, so it never rises above
 * 'custody_taken' (the road's `deja` answers move him on), and it is never
 * written to the phone — only the ledger's answers are.
 */
export function rememberedWithSession(
  remembered: ActStage,
  currentStop: { readonly kind: EtapeKind; readonly orderId: string } | null,
  orderId: string | null,
): ActStage {
  const held = currentStop !== null && currentStop.orderId === orderId && (currentStop.kind === 'livraison' || currentStop.kind === 'retour');
  return held && !rememberedAtLeast(remembered, 'custody_taken') ? 'custody_taken' : remembered;
}

export function sealScreenIsDue(phase: ActPhase, remembered: ActStage): boolean {
  if (phase.kind === 'answered') return maySeal(phase);
  return rememberedAtLeast(remembered, 'verification_accepted');
}

export function packageIsHeld(phase: ActPhase, remembered: ActStage): boolean {
  if (phase.kind === 'answered') return holdsPackage(phase);
  return rememberedAtLeast(remembered, 'custody_taken');
}

/** VRAI-ROUTE — has the departure been recorded (this session's answer first,
 *  the remembered rung only where there is none — memory never outranks a
 *  live answer)? Gates the arrival screen the way `packageIsHeld` gates the
 *  road: on the LEDGER's word, never on a tap. */
export function roadDeparted(phase: ActPhase, remembered: ActStage): boolean {
  if (phase.kind === 'answered') return transitDeparted(phase.answer);
  return rememberedAtLeast(remembered, 'departed');
}

/** VRAI-ROUTE — has the arrival been recorded? Only then does the buyer's code
 *  render (Spec l.63: arrival precedes it). The delivery photo that used to
 *  sit between them is gone — PORTE-SANS-PHOTO, founder ruling 2026-08-10. */
export function roadArrived(phase: ActPhase, remembered: ActStage): boolean {
  if (phase.kind === 'answered') return transitArrived(phase.answer);
  return rememberedAtLeast(remembered, 'arrived');
}

/** The two answered-only questions the remember effect asks — a stage is
 *  written from the LEDGER's answer, never from a send or a memory. */
export function departDone(phase: ActPhase): boolean {
  return phase.kind === 'answered' && transitDeparted(phase.answer);
}

export function arriveDone(phase: ActPhase): boolean {
  return phase.kind === 'answered' && transitArrived(phase.answer);
}
