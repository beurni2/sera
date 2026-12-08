import {
  CustodyLiabilityClaimSchema,
  type PaymentMode,
  DeliveryOutcomeSchema,
  EvidenceBundleSchema,
  PlatformEventSchema,
  ValidationDecisionSchema,
  type CustodyLiabilityClaim,
  type DeliveryOutcome,
  type EvidenceBundle,
  type PlatformEvent,
  type ValidationDecision,
} from '@platform/contracts';
import { CustodyLedger } from './custody-ledger.js';
import { SecretRegistry } from './secret-registry.js';
import { runPickupVerification, type VerificationInput } from './pickup-verification-policy.js';
import { changeOfMindAtPackageDoor, openRetryWindow, replaceWindowReason, resolveExpiredWindow, type LadderRefusal } from './refusal-ladder.js';
import { runDoorInspection, type DoorInspectionInput } from './door-flow.js';
import { checkProducerActor } from './actor-provenance.js';

/**
 * E1 CUSTODY SPINE (Contract §2.3 steps 11–13; SE4.3 + SE5.3) — single
 * rider, single package. Custody begins ONLY after {verification accepted +
 * custody seal registered (single-use, hashed) + evidence refs}; the buyer
 * drop code comes LAST and only after a `validated` ValidationDecision;
 * ONLY `validated` emits the settlement-eligibility SIGNAL — exactly once
 * per order, idempotent under replays. hold/rejected emit their events and
 * release NOTHING. There are NO failure terminals here (retry/reschedule/
 * return are E2): everything not explicitly allowed REFUSES CLOSED with a
 * structured reason. Séra never computes proceeds and never mutates
 * settlement — the signal is the entire output.
 */

/** Founder ruling 2026-11-26: « drop code locks after 5 tries ». */
export const DROP_CODE_STRIKES_TO_LOCK = 5;
/** PORTE-FICHIER-1 — the pickup check and the return handover lock like the
 *  buyer's code: the same five, each under its own name. */
export const PICKUP_CHECK_STRIKES_TO_LOCK = DROP_CODE_STRIKES_TO_LOCK;
export const RETURN_KEY_STRIKES_TO_LOCK = DROP_CODE_STRIKES_TO_LOCK;

export type SpineRefusal =
  | 'verification_not_accepted'
  | 'seal_missing_or_mismatched'
  | 'seal_already_used'
  | 'order_ref_mismatch'
  | 'actor_separation_supplier_is_rider'
  | 'no_evidence_refs'
  | 'custodian_conflict'
  | 'custody_not_with_courier'
  | 'evidence_not_canonical'
  | 'evidence_chain_mismatch'
  | 'evidence_seal_mismatch'
  | 'offline_never_final'
  | 'not_validated'
  | 'drop_code_refused'
  /** Her code has not reached custody yet: a waiting truth, never a strike. */
  | 'drop_code_not_yet'
  /** The fifth wrong buyer's code since the last unlock (founder, 2026-11-26). */
  | 'drop_code_locked'
  | 'validation_before_evidence'
  | 'unknown_transition'
  | 'evidence_already_submitted'
  | 'refusal_before_custody'
  | 'order_already_delivered'
  | 'ladder_already_open'
  | 'no_buyer_fault_refusal'
  | 'return_seal_refused'
  | 'return_not_open'
  | 'return_two_key_refused'
  /** The fifth wrong key at the two-key handover since the last unlock. */
  | 'return_handover_locked'
  | 'door_payment_not_confirmed'
  | 'inspection_not_accepted'
  | 'door_signal_not_awaited'
  | 'door_signal_course_settled'
  | 'door_signal_invalid'
  | 'no_valid_rejection'
  | 'inspection_already_recorded'
  | 'return_in_progress'
  | 'no_reschedule_to_return'
  | 'producer_actor_mismatch'
  | 'door_leg_not_expected'
  | 'door_references_full'
  | 'change_of_mind_not_in_package'
  | 'change_of_mind_recorded'
  /** Founder ruling 2026-11-27: a parcel declared lost on the road is final. */
  | 'colis_declare_perdu'
  /** Her door payment is confirmed: only a change of mind may still be recorded. */
  | 'door_already_paid'
  /** A prepaid order owes nothing at the door, so no money reason applies. */
  | 'nothing_due_at_door'
  /** She was inspected at the door this attempt: she was not absent. */
  | 'buyer_was_present'
  /** The attempt's one inspection, named by what it recorded. */
  | 'inspection_already_accepted'
  | 'inspection_already_refused_valid'
  | 'inspection_already_refused_buyer_risk';

/**
 * The rule a door act is judged by. The object names it on every door
 * command it builds (never the caller), and an unmarked command — one logged
 * before the door followed what custody already knows — is judged by rule 1,
 * so an old file replays to the ledger it wrote. Rule 2 is the spine's
 * default. Rule 3 is today's: rule 2 plus two founder choices: a door payment
 * is judged by the provider's own instant of it, and on a pay-at-door order
 * her yes may replace her refusal inside the window it opened. It was read one
 * release before any release wrote it, so a file carrying it is never replayed
 * by a release that would judge it as rule 1.
 */
export type DoorRule = 1 | 2 | 3;

/**
 * The one retry window's length, in minutes, by the rule its refusal was
 * judged by. The rule is stamped on the file, so a later change to the
 * policy's `retryWindowMin` never moves a window an old file already opened
 * (a replay would land on another ledger). Rules 1–3 all opened 15 minutes.
 */
const FENETRE_MIN_PAR_REGLE: Readonly<Record<DoorRule, number>> = { 1: 15, 2: 15, 3: 15 };

/** Reasons that say she was not there; they open the window that her own refusal may replace. */
const ABSENCE_REASONS: readonly string[] = ['honest_absence', 'unusable_location'];
/** Reasons about the door payment itself — nothing of the kind is owed on a prepaid order. */
const MONEY_REASONS: readonly string[] = ['insufficient_balance', 'provider_failure'];

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

/**
 * Rule 3 — when she paid: the provider's own instant of the confirmed
 * payment, read only if it is an ISO instant no later than custody's own
 * arrival of it (a later one is not a time she paid); otherwise the arrival.
 */
function momentDuPaiement(serverTime: unknown, arrivee: string): string {
  if (typeof serverTime !== 'string' || !ISO_INSTANT.test(serverTime)) return arrivee;
  const t = Date.parse(serverTime);
  return Number.isFinite(t) && t <= Date.parse(arrivee) ? serverTime : arrivee;
}

/** A package's door is retried under its collection's one reference; a new
 *  collection is rare (a changed set). 25 is the door's attempt ceiling. */
const MAX_DOOR_REFERENCES = 25;

/**
 * The named terminal a parcel declared lost on the road moves to (founder
 * ruling 2026-11-27, Sera-Build-Spec §6.5): its one current custodian from
 * then on — never a generic failed state, never none, never the rider. Séra
 * carries the liability, so it is named for Séra.
 */
export const LOST_CUSTODIAN = 'lost:sera';

export interface ChainIds {
  order_id: string;
  task_id: string;
  package_id: string;
  correlation_id: string;
}

export class CustodySpine {
  readonly ledger = new CustodyLedger();
  readonly secrets = new SecretRegistry();
  private readonly events: PlatformEvent[] = [];
  private aggregateVersion = 0;
  private verificationAccepted = false;
  /**
   * PICKUP-REFUS (founder « 1 », 2026-09-23) — a refused pickup is FINAL. Its
   * recorded refusal is the answer to every later check on this order, with
   * any code and any answers: nothing can overturn it, and a package's retry
   * under new command ids still walks on to its other articles. Nothing is
   * consumed or emitted a second time.
   */
  private pickupRefusal: Extract<ReturnType<typeof runPickupVerification>, { kind: 'refused' }> | null = null;
  private custodyWithCourier = false;
  /** The ONE seal consumed at beginCustody — evidence must bind to it by
   * equality (WO-2.1 finding ①). */
  private registeredSealId: string | null = null;
  private evidenceSubmitted: EvidenceBundle | null = null;
  private decision: ValidationDecision | null = null;
  private eligibilityEmittedForOrder = new Set<string>();
  private pendingOfflineEvidence: unknown[] = [];
  /** WO-2.2: the current ladder outcome (always a canonical DeliveryOutcome). */
  private ladderOutcome: DeliveryOutcome | null = null;
  /** WO-2.2: fee-retained is a RECORD, never a movement (SE §6.4). */
  private feeRetainedForOrder = new Set<string>();
  /**
   * REPROGRAMMATION-2 — the DISPATCHER applied the return on a rescheduled
   * course (§6.5: « dispatcher applies retry/reschedule/return »): the buyer
   * was absent, not refusing, so the buyer-fault return arm below retains NO
   * fee when it runs on this decision (founder's call, 2026-09-17).
   */
  private dispatcherReturnFeeWaived = false;
  private returnFlow: { state: 'opened' | 'closed'; returnSealId: string } | null = null;
  private readonly liabilityClaims: CustodyLiabilityClaim[] = [];
  /** WO-2.4 door state. Option-B (SE-I11): inspect BEFORE pay, pay BEFORE
   * custody — enforced in code, not documented. */
  private doorInspection: import('@platform/contracts').InspectionSession | null = null;
  private doorPaymentConfirmed = false;
  /** Her payment was confirmed while a window was open: while this holds,
   *  that window's end cannot turn her into a refusal (rule 2). */
  private paidInsideWindow = false;
  /** The window whose end, unpaid, sent the parcel home — kept so rule 3 can
   *  read when it ended. Never reset: a window ends once. */
  private windowEndedHome: DeliveryOutcome | null = null;
  /** The founder hears once per file that she paid and then changed her mind. */
  private paidThenRefusedAlerted = false;
  /** COLIS-FOURNISSEUR-1 — the collection references Shop+ declared as paying this order's door leg. */
  private readonly doorReferences = new Set<string>();
  private readonly doorSignalCommandIds = new Set<string>();
  private readonly alertedSignalCommandIds = new Set<string>();
  /** E2 gap: settled-course answers get their OWN once-per-signal alert —
   * a signal that first raced (mismatch alerted) and then met the settled
   * course reports a DIFFERENT fact the second time, once. */
  private readonly settledAlertedSignalCommandIds = new Set<string>();
  private validRejection: { faultClass: string } | null = null;
  /**
   * RETOUR-CHANGEMENT-AVIS (verifier BLOCKER) — her change of mind on this
   * package article is FINAL: no later choice (kept, or a problem) may
   * overwrite it and nothing is handed over, even before the return opens.
   */
  private changementAvisFinal = false;
  /**
   * The buyer's code locks after five wrong tries; only the founder unlocks
   * it (founder ruling 2026-11-26). Counted HERE, in the replayed spine, so
   * every wake rebuilds the same count from the log. The REFUSAL while locked
   * lives at the drop route, never here: an old file holding five or more
   * mismatches and then the right code must replay to the same ledger.
   */
  private dropCodeStrikes = 0;
  /**
   * The evidence bundle the ACCEPTED pickup verification recorded — the one
   * bundle custody holds for a parcel on the road, and the one a lost
   * declaration's claim names. Kept from the logged command, so replay
   * rebuilds the same value. Today it is often the rider app's honest
   * « sans-photo »: recorded, never invented.
   */
  private pickupEvidenceBundleId: string | null = null;
  /** Founder ruling 2026-11-27 — the declaration is final; one per file. */
  private lostDeclared = false;
  private dropLockCycle = 0;
  private dropLockedAt: string | null = null;
  /**
   * PORTE-FICHIER-1 — the pickup check and the two-key handover count their
   * refusals like the buyer's code, here in the replayed spine; the refusal
   * WHILE locked lives at their routes, never here, for the drop's reason.
   */
  private pickupCheckStrikes = 0;
  /** The pickup check's attempt: 2 after the founder cancelled the first. */
  private pickupAttempt = 1;
  private pickupLockCycle = 0;
  private pickupLockedAt: string | null = null;
  private returnKeyStrikes = 0;
  private returnLockCycle = 0;
  private returnLockedAt: string | null = null;

  constructor(
    private readonly chain: ChainIds,
    private readonly supplierId: string,
    /** FULL_PREPAY by default — the E1 paths are untouched; the Option-B
     * door gate binds only when the task's mode says so. */
    private readonly paymentMode: PaymentMode = 'FULL_PREPAY',
    /**
     * RETOUR-CHANGEMENT-AVIS — this article travels in a package of several
     * (logistics said so when it opened the file). Only then may a change of
     * mind at the door be final at once.
     */
    private readonly enColis = false,
  ) {}

  private emit(name: PlatformEvent['name'], command_id: string, payload: Record<string, unknown>, at: string): PlatformEvent {
    this.aggregateVersion += 1;
    const event = PlatformEventSchema.parse({
      name,
      envelope: {
        command_id,
        correlation_id: this.chain.correlation_id,
        aggregateVersion: this.aggregateVersion,
        actor: 'custody-service:e1',
        serverTime: at,
        version: '1',
      },
      payload,
    });
    this.events.push(event);
    return event;
  }

  allEvents(): readonly PlatformEvent[] {
    return this.events;
  }

  /** Step 11a — bounded verification (SE4.2). The rider's pickup code is a
   * single-use hashed secret consumed HERE — replay refused. A refusal emits
   * the fault signal and the refused-course fact; custody never begins.
   * WO-2.7 item 3 keyed the emissions per ATTEMPT; since PICKUP-REFUS closed
   * the corrective round-trip there is one attempt, so the ids are the `-a1`
   * ones already emitted live and a replay carries the same command_id. */
  verifyPickup(input: VerificationInput, presentedPickupCode: string, at: string) {
    /**
     * ⚠ THE SHAPE IS JUDGED BEFORE THE CODE IS SPENT (2026-08-09).
     *
     * The single-use `pickupVerificationCode` used to be consumed FIRST, and
     * an unjudgeable check list then returned `invalid` — after the code was
     * already burned. `SecretRegistry.register` refuses to re-arm a spent
     * secret, so the order became permanently unverifiable, with no route to
     * recover it.
     *
     * That was survivable while one build talked to one policy. Policy v2
     * (founder ruling, three photo-referenced questions) makes it REACHABLE
     * IN PRODUCTION: this service stamps the ACTIVE policy while the rider's
     * app owns the question list, and the founder must install a NEW native
     * build for the audio — so a phone still asking v1's nine questions will
     * exist. Every one of its pickups would have burned a code and stranded
     * an order.
     *
     * `runPickupVerification` is PURE and reads only the submitted list, so
     * running it first leaks nothing an attacker could not already read: the
     * app ships the same list. What it buys is that a mismatched build costs
     * a refusal the rider can retry, not a package nobody can ever take.
     */
    // PORTE-FICHIER-1 — a check sent again after the recorded refusal, and an
    // out-of-policy check, are refusals the file keeps: each one strikes.
    if (this.pickupRefusal !== null) return this.strikePickupCheck(at) ?? this.pickupRefusal;
    const outcome = runPickupVerification(input);
    if (outcome.kind === 'invalid') return this.strikePickupCheck(at) ?? outcome;
    const code = this.secrets.consume('pickup_verification_code', input.orderId, presentedPickupCode, at);
    if (!code.ok) {
      // Not armed yet: logistics' arm has not landed, and the same check
      // works once it does. Nothing was consumed either way.
      // Never a strike: the code has not reached custody yet.
      if (code.reason === 'secret_unknown') {
        return { kind: 'invalid' as const, reason: 'pickup_code_not_yet' as const, detail: code.reason };
      }
      return this.strikePickupCheck(at) ?? { kind: 'invalid' as const, reason: 'pickup_code_refused' as const, detail: code.reason };
    }
    const attempt = this.pickupAttempt;
    this.ledger.append({
      packageId: this.chain.package_id,
      kind: 'pickup_verification',
      payload: { result: outcome.verification.result, orderId: input.orderId, attempt },
      at,
    });
    this.emit('pickup.verification_recorded.v1', `verify-${input.orderId}-a${attempt}`, {
      order_id: input.orderId,
      task_id: this.chain.task_id,
      result: outcome.verification.result,
      attempt,
    }, at);
    if (outcome.kind === 'refused') {
      this.emit('protection.claim_opened.v1', `fault-${input.orderId}-a${attempt}`, {
        order_id: input.orderId,
        faultClass: outcome.faultSignal.faultClass,
        failed_checks: [...outcome.failedChecks],
        attempt,
      }, at);
      /**
       * PICKUP-REFUS (founder, 2026-09-23: « when the rider refuses a parcel
       * at pickup … nobody tells Shop+, so the buyer isn't refunded ») — Séra
       * §6.1: « rider refuses custody, buyer refunded (never fund-gated),
       * order fails pre-round-trip ». The refusal is FINAL, so it is the
       * canon refused-course fact the refusal wire already carries to Shop+,
       * which refunds her in full (seller fault). Custody never began; this
       * spine still moves no money — it states the fact.
       */
      this.emit('delivery.refused.v1', `pickup-refusal-${input.orderId}`, {
        order_id: input.orderId,
        task_id: this.chain.task_id,
        rejection: 'pickup_refusal',
        fault_class: outcome.faultSignal.faultClass,
        failed_checks: [...outcome.failedChecks],
      }, at);
      this.pickupRefusal = outcome;
      return outcome; // custody never begins
    }
    this.verificationAccepted = true;
    this.pickupEvidenceBundleId = input.evidenceBundleId;
    return outcome;
  }

  /** One refused pickup check. The fifth since the last unlock locks the
   *  check and raises ONE founder alert, the drop code's way; any other
   *  strike answers nothing of its own. */
  private strikePickupCheck(at: string) {
    this.pickupCheckStrikes += 1;
    if (this.pickupCheckStrikes !== PICKUP_CHECK_STRIKES_TO_LOCK) return null;
    this.pickupLockCycle += 1;
    this.pickupLockedAt = at;
    this.emit('reconciliation.alert.v1', `pickup-check-locked-${this.chain.order_id}-${this.pickupLockCycle}`, {
      scenario: 'pickup_check_locked',
      order_id: this.chain.order_id,
      refusals: PICKUP_CHECK_STRIKES_TO_LOCK,
    }, at);
    return { kind: 'invalid' as const, reason: 'pickup_check_locked' as const };
  }

  /** Locked = five refused checks since the last unlock, while the check is
   *  still to pass. A file can hold five refusals and then the right code and
   *  the seal (written before the doors refused while locked, or a stray check
   *  after the seal): the step is done, and a lock on it would be false. */
  pickupCheckLock(): { locked: boolean; since: string | null } {
    const locked = this.pickupCheckStrikes >= PICKUP_CHECK_STRIKES_TO_LOCK && !this.verificationAccepted && this.registeredSealId === null;
    return { locked, since: locked ? this.pickupLockedAt : null };
  }

  /** The founder's unlock of the pickup check: five fresh checks; nothing
   *  burned, re-minted or released. Answers whether there was a lock. */
  unlockPickupCheck(): boolean {
    if (!this.pickupCheckLock().locked) return false;
    this.pickupCheckStrikes = 0;
    this.pickupLockedAt = null;
    return true;
  }

  /**
   * On a pay-at-door order, a money reason (« Argent pas prêt », « Panne du
   * paiement ») is about paying for a parcel she said she keeps: it comes
   * after her accord at the door, as the rider's phone asks it. The door asks
   * this before the act is logged, so no file holds one recorded before it.
   *
   * It answers only where `recordDoorRefusal` would open a window: the state
   * reads below mirror that method's own refusals, in its order (delivered,
   * custody not with the courier, a return under way, her payment confirmed,
   * a window already open), so each of those keeps its own answer and its
   * own logged row. It lives here and not in `recordDoorRefusal`, because a
   * refusal the spine logs is replayed by every release that reads the file,
   * and release 42, which already reads rule 3, would open the window instead.
   */
  argentAvantAccord(reasonCode: string): boolean {
    return (
      this.paymentMode === 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR' &&
      MONEY_REASONS.includes(reasonCode) &&
      this.doorInspection?.inspectionResult !== 'accepted' &&
      !this.eligibilityEmittedForOrder.has(this.chain.order_id) &&
      this.custodyWithCourier &&
      this.validRejection === null &&
      this.returnFlow === null &&
      !this.doorPaymentConfirmed &&
      this.ladderOutcome === null
    );
  }

  /**
   * May the founder cancel the accepted pickup check? Only while custody has
   * not begun (no seal was ever registered) and a check was accepted.
   */
  pickupVoidRefusal(): 'custody_begun' | 'verification_not_accepted' | null {
    if (this.registeredSealId !== null) return 'custody_begun';
    if (!this.verificationAccepted) return 'verification_not_accepted';
    return null;
  }

  /**
   * The founder's cancel of the accepted pickup check (canon 3.35.0: « If the
   * rider who checked the goods at the supplier leaves before sealing them,
   * the founder may cancel that check from his desk. Custody never began, so
   * nothing changes hands; a new pickup code is made and another rider does
   * the pickup. »). The ledger keeps the cancel as its own pickup entry; the
   * spent code can never match again, a new one may be armed, and the next
   * check is the next attempt. Nothing changes hands and nothing is emitted.
   */
  voidPickupVerification(at: string): { ok: true } | { ok: false; reason: 'custody_begun' | 'verification_not_accepted' } {
    const refus = this.pickupVoidRefusal();
    if (refus !== null) return { ok: false, reason: refus };
    this.ledger.append({
      packageId: this.chain.package_id,
      kind: 'pickup_verification',
      payload: { result: 'voided', orderId: this.chain.order_id, attempt: this.pickupAttempt },
      at,
    });
    this.verificationAccepted = false;
    this.pickupEvidenceBundleId = null;
    this.pickupAttempt += 1;
    this.secrets.release('pickup_verification_code', this.chain.order_id);
    return { ok: true };
  }

  /** VRAI-ROUTE (founder, 2026-08-10) — does the courier hold custody RIGHT
   *  NOW, as this spine's own replayed state says? The transit routes gate on
   *  it: « en route » before the seal would be a journey claim about a package
   *  Séra does not hold. Read-only; no route may write through this. */
  courierHoldsCustody(): boolean {
    return this.custodyWithCourier;
  }

  /** Step 11b — seal-after-verification custody transition (SE4.3). */
  beginCustody(args: {
    riderId: string;
    verificationOrderId: string;
    custodySealId: string;
    sealPhotoRefs: readonly string[];
    at: string;
  }): { ok: true; events: readonly PlatformEvent[] } | { ok: false; reason: SpineRefusal } {
    if (!this.verificationAccepted) return { ok: false, reason: 'verification_not_accepted' };
    if (args.verificationOrderId !== this.chain.order_id) return { ok: false, reason: 'order_ref_mismatch' };
    if (args.riderId === this.supplierId) return { ok: false, reason: 'actor_separation_supplier_is_rider' };
    /**
     * ═══ ⚠ FOUNDER OVERRIDE (2026-08-10) — THE SEAL PHOTO IS NO LONGER
     * REQUIRED, AND THE SEAL IS NO LONGER A SCREEN ═══
     *
     * « I told you terminate that sealing code and the sealing photo proof
     * requirement. I told you after the code is confirmed from supplier the
     * next screen is prendre la route then the je suis arrivé screen then the
     * asking code from buyer screen. » Reaffirmed after I quoted the governing
     * text back to him; recorded in JOURNAL.md as HIS decision, not mine.
     *
     * WHAT THIS DEPARTS FROM, NAMED EXACTLY. Sera Build Spec §6.2 step 6
     * (« `custodySealId` + package photos recorded ») and the guard that stood
     * here, whose reason was « a seal with no photo proves nothing ». SE-I05
     * itself is UNTOUCHED — « Custody begins only after rider pickup
     * verification AND custody-seal registration » still holds in full: the
     * verification must still be `accepted` (line above), the seal id is still
     * registered, still single-use, still equality-checked against the
     * delivery evidence at the door. What is gone is the PHOTO half of §6.2
     * step 6, and only that.
     *
     * WHAT STILL PROVES THE PICKUP. The rider's checklist (§6.1 objective
     * conformity) is unchanged and still gated on `accepted`; the supplier's
     * readiness photos ride the course; the optional difference-photo on the
     * verification screen is still offered; and the buyer's own drop code is
     * still what releases the package at the door.
     *
     * ⚠ THAT LAST CLAUSE USED TO READ « and the DELIVERY photo at the door is
     * untouched and still mandatory ». True when written, false the same day:
     * PORTE-SANS-PHOTO removed the door camera too. Corrected here rather than
     * left standing, because this paragraph is the justification a future
     * reader will weigh. The custody record keeps its
     * `photoRefs` field — now often empty, never fabricated. A7's real lesson
     * survives intact: an EMPTY list is honest, a made-up `ev-<uuid>` is not,
     * and nothing anywhere invents a ref.
     *
     * WHAT FAILS TODAY if custody begins without a verification or a seal
     * (measured 2026-11-28 by disabling each refusal here). The CI gate
     * `custody-after-verification-and-seal` (`scripts/gates/custody-transition.mjs`)
     * drives THIS spine with no seal photo and exits 2 on either fail-open.
     * Without an accepted verification, these tests go red too:
     * custody-spine.test.ts, custody-begin.e2e.test.ts,
     * porte-custody.e2e.test.ts, wo27-hardening.test.ts, and logistics'
     * prise-en-charge.e2e.test.ts. Without the seal armed for this order, or
     * with a spent one: custody-spine.test.ts, custody-begin.e2e.test.ts, and
     * logistics' prise-qui-tourne-mal.e2e.test.ts. What this spine does NOT
     * refuse: at first use (no seal armed) it registers whatever id it is
     * handed, an empty one included. The rider's route refuses a blank seal
     * before the spine (custody-do.ts, `isBoundedStr`); sceau-vide.e2e.test.ts
     * pins that refusal on the real Worker.
     */

    let seal = this.secrets.consume('custody_seal', this.chain.order_id, args.custodySealId, args.at);
    if (!seal.ok && seal.reason === 'secret_unknown') {
      /**
       * FIRST-USE BINDING (founder program 2026-08-10 — the real end-to-end
       * loop). The seal is a PHYSICAL sticker: nobody can pre-arm the number
       * of the one this rider will peel off the roll, so a per-order pre-arm
       * made every real delivery wait on a founder curl. SE-I05 demands seal
       * REGISTRATION — and the seal is not one of §5.6's four secrets — so
       * registration IS this: the digest the rider's authenticated hand
       * presented is bound here, photographed beside it, logged below, and
       * equality-checked AGAIN at delivery evidence. A pre-armed seal (the
       * founder's hand) still wins when present: this branch runs only when
       * nothing was armed, and a mismatch against an armed seal refuses
       * exactly as before.
       */
      const bound = this.secrets.register('custody_seal', this.chain.order_id, args.custodySealId);
      if (!bound.ok) return { ok: false, reason: 'seal_already_used' };
      seal = this.secrets.consume('custody_seal', this.chain.order_id, args.custodySealId, args.at);
    }
    if (!seal.ok) {
      return { ok: false, reason: seal.reason === 'secret_already_used' ? 'seal_already_used' : 'seal_missing_or_mismatched' };
    }
    const sealEntry = this.ledger.append({
      packageId: this.chain.package_id,
      kind: 'custody_seal_registered',
      payload: { photoRefs: [...args.sealPhotoRefs] },
      at: args.at,
    });
    if (!sealEntry.ok) return { ok: false, reason: 'custodian_conflict' };
    const transition = this.ledger.append({
      packageId: this.chain.package_id,
      kind: 'custody_transition',
      payload: { from: `seller:${this.supplierId}`, to: `courier:${args.riderId}` },
      at: args.at,
    });
    if (!transition.ok) return { ok: false, reason: 'custodian_conflict' };
    const e1 = this.emit('pickup.custody_seal_registered.v1', `seal-${this.chain.order_id}`, {
      order_id: this.chain.order_id, package_id: this.chain.package_id,
    }, args.at);
    const e2 = this.emit('custody.transferred_to_courier.v1', `custody-courier-${this.chain.order_id}`, {
      order_id: this.chain.order_id, package_id: this.chain.package_id, rider_id: args.riderId,
    }, args.at);
    this.custodyWithCourier = true;
    this.registeredSealId = args.custodySealId;
    return { ok: true, events: [e1, e2] };
  }

  /**
   * The ledger must exist for custody to have begun — the seller must
   * establish first custody before pickup can transfer it.
   */
  establishSellerCustody(at: string): void {
    this.ledger.append({
      packageId: this.chain.package_id,
      kind: 'custody_transition',
      payload: { to: `seller:${this.supplierId}` },
      at,
    });
  }

  /** Step 12a — delivery evidence. OFFLINE evidence is queued = PENDING: no validation, no custody effect. */
  submitDeliveryEvidence(raw: unknown, confirmation: 'server_confirmed' | 'queued_offline', at: string, rule: DoorRule = 2):
    | { ok: true; pending: false; bundle: EvidenceBundle }
    | { ok: true; pending: true }
    | { ok: false; reason: SpineRefusal } {
    if (!this.custodyWithCourier) return { ok: false, reason: 'custody_not_with_courier' };
    // WO-2.1 NB② closed: a second submission after a SUCCESSFUL one refuses
    // — no double-append, no re-emitted event with the same command_id.
    if (this.evidenceSubmitted !== null) return { ok: false, reason: 'evidence_already_submitted' };
    // Rule 2: a parcel going home takes no delivery proof — the drop's own set
    // (see `confirmDropAndEmitEligibility`). After the held-proof answer, so a
    // proof already on record keeps answering as held.
    if (
      rule >= 2 &&
      (this.validRejection !== null || this.returnFlow !== null || this.changementAvisFinal || this.ladderOutcome?.family === 'return')
    ) {
      return { ok: false, reason: 'return_in_progress' };
    }
    if (confirmation === 'queued_offline') {
      // Kernel offline law: queued = pending, never done — NEVER final
      // custody/delivery offline. Nothing downstream can see this bundle.
      this.pendingOfflineEvidence.push(raw);
      return { ok: true, pending: true };
    }
    const parsed = EvidenceBundleSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, reason: 'evidence_not_canonical' };
    // WO-2.1 finding ① — evidence-to-chain binding (SE-I11: evidence only
    // ever SUPPORTS a decision, and it supports THIS delivery alone).
    // Before any ValidationDecision can exist, the bundle must bind BY
    // EQUALITY to the task's chain ids and to the seal registered at
    // beginCustody. A foreign bundle is REFUSED CLOSED: no ledger entry, no
    // event, nothing downstream. (The canonical EvidenceBundle carries
    // task/package/seal ids; order binding is transitive — the ChainIds
    // record is one immutable unit. A bundle MISSING a binding field never
    // reaches here: the strict schema already refused it.)
    if (parsed.data.taskId !== this.chain.task_id || parsed.data.packageId !== this.chain.package_id) {
      return { ok: false, reason: 'evidence_chain_mismatch' };
    }
    if (this.registeredSealId === null || parsed.data.custodySealId !== this.registeredSealId) {
      return { ok: false, reason: 'evidence_seal_mismatch' };
    }
    this.evidenceSubmitted = parsed.data;
    this.ledger.append({
      packageId: this.chain.package_id,
      kind: 'delivery_evidence',
      payload: { taskId: parsed.data.taskId, artifactCount: parsed.data.artifacts.length },
      at,
    });
    this.emit('delivery.evidence_submitted.v1', `evidence-${this.chain.order_id}`, {
      order_id: this.chain.order_id, task_id: this.chain.task_id,
    }, at);
    return { ok: true, pending: false, bundle: parsed.data };
  }

  hasPendingOfflineEvidence(): boolean {
    return this.pendingOfflineEvidence.length > 0;
  }

  /**
   * Step 12b — ValidationDecision (SE5.3).
   *
   * ═══ ⚠ PORTE-SANS-PHOTO (founder ruling 2026-08-10) — « for the door photo I
   * want it gone » ═══
   *
   * WHAT THIS USED TO DO, AND WHY IT WAS AN INTERPRETATION, NOT THE SPEC.
   * It read `const gpsOnly = bundle.artifacts.length === 0` and held any
   * photo-less bundle for review with the reason `gps_never_sole_proof`. But
   * the governing text is SE-I07 (Spec l.39): « **Location is supporting
   * evidence, not proof. No verdict rests solely on GPS.** » It forbids a
   * verdict resting SOLELY ON GPS. It nowhere requires an artifact — the
   * equation « no photo ⇒ GPS only » was this line's own reading.
   *
   * WHAT CARRIES THE VERDICT NOW, and why SE-I07 is intact rather than waived:
   * the `buyerDropCode`, consumed at `confirmDropAndEmitEligibility` below. It
   * is a secret only the BUYER holds, presented by the buyer at the door, and
   * a carrier can never present it for them (the rider door has no
   * `/delivery/decide`, and the code is single-use at the registry). A verdict
   * standing on that does not rest on GPS at all — it rests on the one party
   * whose word the whole delivery is for. That is a STRONGER non-GPS leg than
   * a photograph, which proves only that a camera was pointed at something.
   *
   * SO THE SPEC TEXT IS UNCHANGED and needs no amendment: no canon document is
   * edited by this ruling, and the four byte-identical copies of
   * `Sera-Build-Spec.md` do not move.
   *
   * WHAT IS GENUINELY LOST, named rather than buried: the door no longer
   * produces an IMAGE of the handover. Nothing here fabricates one to fill the
   * gap — `artifactCount` simply records 0.
   *
   * ⚠ AND WHAT MUST NOT BE READ INTO THIS: the bundle is still REQUIRED
   * (`validation_before_evidence`, one line down), still chain-bound and
   * seal-bound at `submitDeliveryEvidence`, and the drop still refuses without
   * the buyer's code. « No photo » never becomes « no evidence ».
   */
  decideValidation(at: string):
    | { ok: true; decision: ValidationDecision; event: PlatformEvent | null }
    | { ok: false; reason: SpineRefusal } {
    if (this.evidenceSubmitted === null) return { ok: false, reason: 'validation_before_evidence' };
    const bundle = this.evidenceSubmitted;
    const result = 'validated';
    const reasons: readonly string[] = [];
    const decision = ValidationDecisionSchema.parse({ taskId: bundle.taskId, result, reasons });
    this.decision = decision;
    this.ledger.append({
      packageId: this.chain.package_id,
      kind: 'validation_decision',
      payload: { result, reasons },
      at,
    });
    // `validated` emits NO public event here: the ONE delivery.validated.v1
    // for an order is the settlement-eligibility signal at step 13 (after
    // drop code) — two same-name events with different command_ids would
    // double-apply at any correct consumer. A hold emits its event now and
    // RELEASES NOTHING.
    if (result === 'validated') {
      return { ok: true, decision, event: null };
    }
    const event = this.emit('delivery.held_for_review.v1', `decision-${this.chain.order_id}`, {
      order_id: this.chain.order_id,
      task_id: this.chain.task_id,
      validation_id: `val-${this.chain.order_id}`,
      result,
      reasons,
    }, at);
    return { ok: true, decision, event };
  }

  /**
   * A held bundle resolved by operations to `rejected` (canon enum) — emits
   * its event, releases NOTHING, and is NOT a terminal order state (what
   * follows a rejection is E2's failure-complete work). Resolution to
   * validated-after-review is likewise E2 — unrepresentable here.
   */
  resolveHoldAsRejected(reasons: string[], at: string):
    | { ok: true; decision: ValidationDecision; event: PlatformEvent }
    | { ok: false; reason: SpineRefusal } {
    if (this.decision?.result !== 'review_hold') return { ok: false, reason: 'unknown_transition' };
    const decision = ValidationDecisionSchema.parse({
      taskId: this.evidenceSubmitted?.taskId ?? this.chain.task_id,
      result: 'rejected',
      reasons,
    });
    this.decision = decision;
    this.ledger.append({ packageId: this.chain.package_id, kind: 'validation_decision', payload: { result: 'rejected', reasons }, at });
    const event = this.emit('delivery.refused.v1', `rejected-${this.chain.order_id}`, {
      order_id: this.chain.order_id, task_id: this.chain.task_id, result: 'rejected', reasons,
    }, at);
    return { ok: true, decision, event };
  }

  /**
   * Step 13 — drop code LAST, only after `validated`; custody→customer; the
   * settlement-eligibility SIGNAL emits exactly once per order.
   */
  confirmDropAndEmitEligibility(presentedDropCode: string, at: string, rule: DoorRule = 2):
    | { ok: true; duplicate: false; events: readonly PlatformEvent[] }
    | { ok: true; duplicate: true; events: readonly [] }
    | { ok: false; reason: SpineRefusal } {
    if (this.eligibilityEmittedForOrder.has(this.chain.order_id)) {
      return { ok: true, duplicate: true, events: [] }; // exactly once — replay absorbs
    }
    if (this.decision?.result !== 'validated') return { ok: false, reason: 'not_validated' };
    if (!this.custodyWithCourier) return { ok: false, reason: 'custody_not_with_courier' };
    // Verifier blocking finding + NB⑥ (both WOs' analog closed with one
    // guard): a recorded rejection or an in-flight return means the package
    // goes HOME — the drop can never complete against it, any payment mode.
    // Rule 2: so does a return already decided (the ladder's or the
    // founder's) that the rider has not opened yet.
    if (
      this.validRejection !== null || this.returnFlow !== null || this.changementAvisFinal ||
      (rule >= 2 && this.ladderOutcome?.family === 'return')
    ) {
      return { ok: false, reason: 'return_in_progress' };
    }
    // SE-I11 (payment-before-handoff), enforced: on Option-B, custody MUST
    // NOT transfer before the provider-confirmed door payment — and the
    // payment stage itself required an accepted inspection first.
    if (this.paymentMode === 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR') {
      if (this.doorInspection?.inspectionResult !== 'accepted') {
        return { ok: false, reason: 'inspection_not_accepted' };
      }
      if (!this.doorPaymentConfirmed) return { ok: false, reason: 'door_payment_not_confirmed' };
    }
    const code = this.secrets.consume('buyer_drop_code', this.chain.order_id, presentedDropCode, at);
    if (!code.ok) {
      // Only a real mismatch strikes: a code that has not arrived yet must
      // never lock an honest buyer out.
      if (code.reason === 'secret_mismatch') {
        this.dropCodeStrikes += 1;
        if (this.dropCodeStrikes === DROP_CODE_STRIKES_TO_LOCK) {
          this.dropLockCycle += 1;
          this.dropLockedAt = at;
          this.emit('reconciliation.alert.v1', `drop-code-locked-${this.chain.order_id}-${this.dropLockCycle}`, {
            scenario: 'drop_code_locked',
            order_id: this.chain.order_id,
            refusals: DROP_CODE_STRIKES_TO_LOCK,
          }, at);
          return { ok: false, reason: 'drop_code_locked' };
        }
      }
      // Not armed yet: the same code works the moment Shop+'s arm lands.
      if (code.reason === 'secret_unknown') return { ok: false, reason: 'drop_code_not_yet' };
      return { ok: false, reason: 'drop_code_refused' };
    }
    const transition = this.ledger.append({
      packageId: this.chain.package_id,
      kind: 'custody_transition',
      payload: { from: this.ledger.currentCustodian(this.chain.package_id), to: 'customer' },
      at,
    });
    if (!transition.ok) return { ok: false, reason: 'custodian_conflict' };
    const e1 = this.emit('custody.transferred_to_customer.v1', `custody-customer-${this.chain.order_id}`, {
      order_id: this.chain.order_id, package_id: this.chain.package_id,
    }, at);
    // THE settlement-eligibility signal — chain ids intact, NO amounts
    // (SE-I09: Séra never computes proceeds; commerce-core copies from the
    // Quote on its side).
    const e2 = this.emit('delivery.validated.v1', `eligibility-${this.chain.order_id}`, {
      order_id: this.chain.order_id,
      task_id: this.chain.task_id,
      validation_id: `val-${this.chain.order_id}`,
      result: 'validated',
      settlement_eligibility: true,
      // SE-LIVE-5 — THE SIGNAL CARRIES THE SUPPLIER (SE-I09 kept intact: an
      // IDENTITY, never an amount — Séra still computes no proceeds). Shop+'s
      // OrderOrigin left its supplierRef deliberately empty with the words
      // « it must carry the supplier with it rather than find a guess here »;
      // this chain is the one place that provably knows who held the goods.
      supplier_ref: this.supplierId,
    }, at);
    this.eligibilityEmittedForOrder.add(this.chain.order_id);
    // Verifier blocking finding (WO-2.2): delivery CLOSES courier custody —
    // the stale flag once let the refusal ladder and the two-key return run
    // on a DELIVERED order, yanking custody off the customer and recording
    // fee-retained against a settlement-eligible order.
    this.custodyWithCourier = false;
    return { ok: true, duplicate: false, events: [e1, e2] };
  }

  /** Locked = five mismatches since the last unlock, and not delivered. */
  dropCodeLock(): { locked: boolean; since: string | null } {
    const locked = this.dropCodeStrikes >= DROP_CODE_STRIKES_TO_LOCK && !this.eligibilityEmittedForOrder.has(this.chain.order_id);
    return { locked, since: locked ? this.dropLockedAt : null };
  }

  /** The founder's unlock: five fresh tries. Burns, re-mints and releases
   *  nothing. Answers whether there was a lock to lift. */
  unlockDropCode(): boolean {
    if (!this.dropCodeLock().locked) return false;
    this.dropCodeStrikes = 0;
    this.dropLockedAt = null;
    return true;
  }

  // ── WO-2.4 — Option-B door flow (SE5.1/§6.3; SE-I11) ─────────────────────

  /**
   * Doorstep inspection against versioned policy data (Shop+ §6.2 matrix).
   * accepted → (Option-B) unlocks the payment stage; invalid rejection →
   * the WO-2.2 ladder (change_of_mind, derived); valid rejection → fault
   * DERIVED from the custody seal (seller if intact, sera if broken),
   * protection claim emitted — NEVER the buyer ladder, NEVER a fee.
   */
  recordDoorInspection(input: DoorInspectionInput, at: string, rule: DoorRule = 2):
    | { ok: true; kind: 'accepted'; duplicate?: true }
    | { ok: true; kind: 'invalid_rejection'; ladder: ReturnType<CustodySpine['recordDoorRefusal']>; duplicate?: true }
    | { ok: true; kind: 'valid_rejection'; faultClass: string; duplicate?: true }
    | { ok: false; reason: SpineRefusal | 'category_not_in_policy' | 'refusal_column_missing' } {
    if (this.eligibilityEmittedForOrder.has(this.chain.order_id)) {
      return { ok: false, reason: 'order_already_delivered' };
    }
    if (!this.custodyWithCourier) return { ok: false, reason: 'custody_not_with_courier' };
    // Verifier blocking finding (WO-2.4): ONE inspection per delivery
    // attempt — a recorded outcome (accepted OR rejected) can never be
    // overwritten, and an open return closes the door for good. Rule 2: the
    // same choice again is answered by what was recorded (a relaunched phone
    // re-sends it), and a different one is refused by a name that says what
    // was recorded — never read as her accord.
    if (this.doorInspection !== null || this.validRejection !== null) {
      if (rule >= 2) {
        // A return the window or the founder decided after her inspection
        // stays decided, whatever was inspected before it.
        if (this.validRejection === null && this.ladderOutcome?.family === 'return') return { ok: false, reason: 'return_in_progress' };
        if (rule >= 3 && this.sonOuiRemplaceSonRefus(input)) {
          const accord = runDoorInspection(input);
          if (accord.kind === 'invalid') return { ok: false, reason: accord.reason };
          if (accord.kind !== 'accepted') return this.repeatedInspection(input);
          this.ledger.append({
            packageId: this.chain.package_id,
            kind: 'validation_decision',
            payload: { result: 'door_inspection_recorded', inspectionResult: accord.session.inspectionResult, category: accord.session.inspectionCategory, replaces: 'buyer_risk_refusal' },
            at,
          });
          this.doorInspection = accord.session;
          return { ok: true, kind: 'accepted' };
        }
        return this.repeatedInspection(input);
      }
      return { ok: false, reason: 'inspection_already_recorded' };
    }
    if (this.returnFlow !== null) return { ok: false, reason: 'return_in_progress' };
    // Verifier NB②: the inspection binds to THIS order, like every other
    // piece of evidence in the spine.
    if (input.orderId !== this.chain.order_id) return { ok: false, reason: 'evidence_chain_mismatch' };
    // RETOUR-CHANGEMENT-AVIS — final at once only for an article of a package,
    // and never over a window already open (the ladder's own rule).
    const definitif = input.definitive === true && !input.buyerAccepts && input.refusalColumn === 'buyer_risk';
    // Her final change of mind is the one inspection of this article: the same
    // choice again is already recorded (a relaunched phone re-seals), any other
    // is refused by name — never « kept » after all, never a seller's fault.
    if (this.changementAvisFinal) {
      return { ok: false, reason: definitif ? 'inspection_already_recorded' : 'change_of_mind_recorded' };
    }
    // Rule 2: a return already decided — the window ended in her refusal, or
    // the founder sent it home — stays decided; no inspection reopens it.
    if (rule >= 2 && this.ladderOutcome?.family === 'return') return { ok: false, reason: 'return_in_progress' };
    if (definitif && !this.enColis) return { ok: false, reason: 'change_of_mind_not_in_package' };
    if (definitif && this.ladderOutcome !== null) return { ok: false, reason: 'ladder_already_open' };
    const outcome = runDoorInspection(input);
    if (outcome.kind === 'invalid') return { ok: false, reason: outcome.reason };
    // Rule 2: her refusal inside a window opened for her absence replaces the
    // absence (founder, card B); inside any other window there is no second
    // window, and it is refused before anything is written.
    const replacesAbsence =
      rule >= 2 && outcome.kind === 'invalid_rejection' && !definitif && this.ladderOutcome !== null;
    if (replacesAbsence) {
      const open = this.ladderOutcome as DeliveryOutcome;
      if (open.family !== 'retry' || !ABSENCE_REASONS.includes(open.reasonCode)) {
        return { ok: false, reason: 'ladder_already_open' };
      }
    }
    this.ledger.append({
      packageId: this.chain.package_id,
      kind: 'validation_decision',
      payload: { result: 'door_inspection_recorded', inspectionResult: outcome.session.inspectionResult, category: outcome.session.inspectionCategory },
      at,
    });
    if (outcome.kind === 'accepted') {
      this.doorInspection = outcome.session;
      return { ok: true, kind: 'accepted' };
    }
    if (outcome.kind === 'invalid_rejection') {
      if (definitif) {
        // Her change of mind on this article is final: the buyer-fault return
        // now, fee retained when the return opens (`applyBuyerFaultRefusal`).
        const ladder = changeOfMindAtPackageDoor({ taskId: this.chain.task_id, orderId: this.chain.order_id, at });
        this.ladderOutcome = ladder.outcome;
        this.changementAvisFinal = true;
        this.ledger.append({
          packageId: this.chain.package_id,
          kind: 'validation_decision',
          payload: { result: 'door_refusal_recorded', family: ladder.outcome.family, reasonCode: ladder.outcome.reasonCode },
          at,
        });
        return { ok: true, kind: 'invalid_rejection', ladder };
      }
      if (replacesAbsence) {
        const ladder = this.replaceOpenWindowReason(outcome.ladderReasonCode, at);
        this.doorInspection = outcome.session;
        return { ok: true, kind: 'invalid_rejection', ladder };
      }
      // Buyer-risk refusal → the ordinary-buyer-fault ladder class (derived).
      const ladder = this.recordDoorRefusal(outcome.ladderReasonCode, at, rule);
      // Rule 2: her refusal is this attempt's one inspection.
      if (rule >= 2 && ladder.ok) this.doorInspection = outcome.session;
      return { ok: true, kind: 'invalid_rejection', ladder };
    }
    // Valid rejection: fault-attributed protection claim (§6.5), no ladder,
    // no fee. The canonical reasonCode for this arm does NOT exist at canon
    // v0.5.0 — gap flagged in derivations/door-inspection-fault-mapping.md.
    this.validRejection = { faultClass: outcome.faultClass };
    this.emit('protection.claim_opened.v1', `door-claim-${this.chain.order_id}`, {
      order_id: this.chain.order_id,
      faultClass: outcome.faultClass,
      source: 'door_inspection',
      rejection_reason: outcome.session.rejectionReason ?? 'refused_valid',
    }, at);
    return { ok: true, kind: 'valid_rejection', faultClass: outcome.faultClass };
  }

  /**
   * The attempt's one inspection is already recorded. The same choice again
   * gets what custody recorded, writing nothing; any other choice is refused
   * by what was recorded. Pure: the classification reads the request through
   * the same policy, and nothing is appended or emitted.
   */
  /**
   * Rule 3 (founder, card B on a pay-at-door order): inside the window her
   * refusal at the door opened, still unpaid and not going home, her yes
   * for this order replaces her refusal — the window stays, and her payment
   * then counts as on any accord.
   */
  private sonOuiRemplaceSonRefus(input: DoorInspectionInput): boolean {
    return (
      this.paymentMode === 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR' &&
      input.orderId === this.chain.order_id &&
      input.buyerAccepts === true &&
      this.validRejection === null &&
      this.returnFlow === null &&
      !this.doorPaymentConfirmed &&
      this.doorInspection !== null &&
      this.doorInspection.inspectionResult !== 'accepted' &&
      this.ladderOutcome?.family === 'retry' &&
      this.ladderOutcome.reasonCode === 'change_of_mind'
    );
  }

  private repeatedInspection(input: DoorInspectionInput):
    | { ok: true; kind: 'accepted'; duplicate: true }
    | { ok: true; kind: 'invalid_rejection'; ladder: { ok: true; outcome: DeliveryOutcome }; duplicate: true }
    | { ok: true; kind: 'valid_rejection'; faultClass: string; duplicate: true }
    | { ok: false; reason: SpineRefusal } {
    const asked = runDoorInspection(input).kind;
    if (this.validRejection !== null) {
      return asked === 'valid_rejection'
        ? { ok: true, kind: 'valid_rejection', faultClass: this.validRejection.faultClass, duplicate: true }
        : { ok: false, reason: 'inspection_already_refused_valid' };
    }
    if (this.doorInspection?.inspectionResult === 'accepted') {
      return asked === 'accepted' ? { ok: true, kind: 'accepted', duplicate: true } : { ok: false, reason: 'inspection_already_accepted' };
    }
    return asked === 'invalid_rejection'
      ? { ok: true, kind: 'invalid_rejection', ladder: { ok: true, outcome: this.ladderOutcome as DeliveryOutcome }, duplicate: true }
      : { ok: false, reason: 'inspection_already_refused_buyer_risk' };
  }

  /**
   * Her own reason replaces the open window's reason: same attempt, same
   * window end, her fault. The ledger names what it replaced — and names
   * nothing when the window was already hers, because nothing was.
   */
  private replaceOpenWindowReason(reasonCode: 'change_of_mind', at: string): { ok: true; outcome: DeliveryOutcome } {
    const replaced = (this.ladderOutcome as DeliveryOutcome).reasonCode;
    const step = replaceWindowReason({ retryOutcome: this.ladderOutcome as DeliveryOutcome, reasonCode });
    this.ladderOutcome = step.outcome;
    this.ledger.append({
      packageId: this.chain.package_id,
      kind: 'validation_decision',
      payload: {
        result: 'door_refusal_recorded', family: step.outcome.family, reasonCode: step.outcome.reasonCode,
        ...(replaced === reasonCode ? {} : { replaces: replaced }),
      },
      at,
    });
    return step;
  }

  /** She paid at the door and then changed her mind: the founder is told,
   *  once per file. No amount — Séra carries none. */
  private alertPaidThenRefused(reasonCode: string, at: string): void {
    if (this.paidThenRefusedAlerted) return;
    this.paidThenRefusedAlerted = true;
    this.emit('reconciliation.alert.v1', `door-paid-then-refused-${this.chain.order_id}`, {
      scenario: 'door_paid_then_refused',
      order_id: this.chain.order_id,
      reason_code: reasonCode,
    }, at);
  }

  /** A valid rejection sends the package home: re-seal + return flow, NO
   * fee retention (the fault is the seller's or Séra's, never the buyer's). */
  openValidRejectionReturn(args: { returnSealId: string; at: string }):
    | { ok: true; events: readonly PlatformEvent[] }
    | { ok: false; reason: SpineRefusal } {
    if (this.validRejection === null) return { ok: false, reason: 'no_valid_rejection' };
    if (!this.custodyWithCourier) return { ok: false, reason: 'custody_not_with_courier' };
    const sealArmed = this.secrets.register('return_seal', this.chain.order_id, args.returnSealId);
    if (!sealArmed.ok) return { ok: false, reason: 'return_seal_refused' };
    this.ledger.append({
      packageId: this.chain.package_id,
      kind: 'custody_seal_registered',
      payload: { sealKind: 'return_seal' },
      at: args.at,
    });
    const refused = this.emit('delivery.refused.v1', `door-valid-rejection-${this.chain.order_id}`, {
      order_id: this.chain.order_id,
      task_id: this.chain.task_id,
      rejection: 'valid_rejection',
      fault_class: this.validRejection.faultClass,
    }, args.at);
    this.returnFlow = { state: 'opened', returnSealId: args.returnSealId };
    const returnRequested = this.emit('return.logistics_requested.v1', `return-open-${this.chain.order_id}`, {
      order_id: this.chain.order_id, task_id: this.chain.task_id, package_id: this.chain.package_id,
    }, args.at);
    return { ok: true, events: [refused, returnRequested] };
  }

  /**
   * THE door-payment signal (SE-I11): only the provider-confirmed
   * `payment.door_leg_confirmed.v1` advances the door state — no rider
   * assertion exists anywhere. Duplicates absorb on command_id (no
   * double-advance). A signal for a task NOT awaiting door payment →
   * reconciliation.alert.v1 (provider truth vs local state) and a closed
   * refusal — `door_signal_course_settled` when the course was refused
   * home (terminal: the sender may stop), `door_signal_not_awaited` for
   * the transient race (retryable: the sender must carry on). Séra stores
   * NO amount from the payload (SE-I09).
   */
  consumeDoorPaidSignal(raw: unknown, at: string, rule: DoorRule = 2):
    | { ok: true; duplicate: boolean }
    | { ok: false; reason: SpineRefusal; alert?: PlatformEvent } {
    const parsed = PlatformEventSchema.safeParse(raw);
    if (!parsed.success || parsed.data.name !== 'payment.door_leg_confirmed.v1') {
      return { ok: false, reason: 'door_signal_invalid' };
    }
    const event = parsed.data;
    // WO-2.7 item 1 (WO-2.4 NB③): actor provenance — the door-paid signal
    // may only arrive from the payment-provider class. Wrong actor →
    // REFUSED CLOSED + reconciliation.alert.v1 (idempotent per command_id).
    // In-process layer; E3 adds transport-level webhook authenticity on top.
    const provenance = checkProducerActor(event.name, event.envelope.actor);
    if (!provenance.ok) {
      if (this.alertedSignalCommandIds.has(event.envelope.command_id)) {
        return { ok: false, reason: 'producer_actor_mismatch' };
      }
      this.alertedSignalCommandIds.add(event.envelope.command_id);
      const alert = this.emit('reconciliation.alert.v1', `actor-mismatch-${event.envelope.command_id}`, {
        scenario: 'producer_actor_mismatch',
        event_name: event.name,
        order_id: this.chain.order_id,
        actor: event.envelope.actor,
        expected_class: provenance.expectedClass,
        actor_class: provenance.actorClass ?? 'unclassified',
      }, at);
      return { ok: false, reason: 'producer_actor_mismatch', alert };
    }
    if (this.doorSignalCommandIds.has(event.envelope.command_id)) {
      return { ok: true, duplicate: true }; // absorbed — nothing advances twice
    }
    const payloadOrder = (event.payload as Record<string, unknown>)['order_id'];
    // COLIS-FOURNISSEUR-1 (decision d) — a package's ONE door payment is
    // charged under its collection's reference, which Shop+ declared to this
    // order's file BEFORE the charge (`armDoorReference`). The provider's
    // confirmation names this order, or a reference declared for it — the
    // money is still only the provider's word.
    const pourCetteCommande =
      payloadOrder === this.chain.order_id || (typeof payloadOrder === 'string' && this.doorReferences.has(payloadOrder));
    // Rule 3 (founder choice): the provider says she paid before her window
    // ended, so she paid in time. A return that window's end decided, not yet
    // opened by the rider, is undone, and her payment counts below.
    if (rule >= 3 && pourCetteCommande && this.payeAvantLaFin(momentDuPaiement(event.envelope.serverTime, at))) {
      const fenetre = this.windowEndedHome as DeliveryOutcome;
      this.ladderOutcome = fenetre;
      this.ledger.append({
        packageId: this.chain.package_id,
        kind: 'validation_decision',
        payload: { result: 'window_end_undone', family: fenetre.family, reasonCode: fenetre.reasonCode, command_id: event.envelope.command_id },
        at,
      });
    }
    // E2 gap (COURSE-LIVRÉE precedent): a course REFUSED HOME — valid
    // rejection, or a return flow opened by either §6.4 arm — will never
    // await this signal again, yet `door_signal_not_awaited` told the
    // at-least-once sender to carry forever. A settled course answers BY
    // NAME so the sender can stop, and raises the E3 refund feedstock
    // once per signal: provider says the door leg was paid, custody says
    // the course was refused — the refund routing is E3's, never Séra's.
    // The transient race (paid before the accord is noted) keeps the
    // retryable answer below, as it must. Rule 2: a return already decided
    // (the ladder's or the founder's), a parcel declared lost and a parcel
    // refused at pickup will never be handed to her either. A reschedule is
    // NOT settled — her payment may still be waited for on the next passage.
    const settled =
      this.paymentMode === 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR' &&
      pourCetteCommande &&
      (this.validRejection !== null || this.returnFlow !== null ||
        (rule >= 2 && (this.ladderOutcome?.family === 'return' || this.lostDeclared || this.pickupRefusal !== null)));
    const awaiting =
      this.paymentMode === 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR' &&
      pourCetteCommande &&
      this.doorInspection?.inspectionResult === 'accepted' &&
      this.validRejection === null &&
      this.returnFlow === null &&
      !this.doorPaymentConfirmed &&
      !this.eligibilityEmittedForOrder.has(this.chain.order_id) &&
      (rule < 2 || (this.custodyWithCourier && !settled));
    if (!awaiting) {
      if (settled) {
        if (this.settledAlertedSignalCommandIds.has(event.envelope.command_id)) {
          return { ok: false, reason: 'door_signal_course_settled' };
        }
        this.settledAlertedSignalCommandIds.add(event.envelope.command_id);
        const alert = this.emit('reconciliation.alert.v1', `door-settled-${event.envelope.command_id}`, {
          scenario: 'door_paid_but_course_refused',
          order_id: this.chain.order_id,
          fault_class: this.validRejection?.faultClass ?? this.ladderOutcome?.faultClass ?? 'unknown',
          fee_retained: this.fraisRetenusDecides(),
        }, at);
        return { ok: false, reason: 'door_signal_course_settled', alert };
      }
      // Verifier NB④: the alert path is idempotent per signal — a replayed
      // not-awaited signal does not mint a second identical alert.
      if (this.alertedSignalCommandIds.has(event.envelope.command_id)) {
        return { ok: false, reason: 'door_signal_not_awaited' };
      }
      this.alertedSignalCommandIds.add(event.envelope.command_id);
      const alert = this.emit('reconciliation.alert.v1', `door-mismatch-${event.envelope.command_id}`, {
        scenario: 'door_signal_mismatch',
        order_id: this.chain.order_id,
        signal_order_id: typeof payloadOrder === 'string' ? payloadOrder : 'unknown',
        payment_mode: this.paymentMode,
        inspection_accepted: this.doorInspection?.inspectionResult === 'accepted',
      }, at);
      return { ok: false, reason: 'door_signal_not_awaited', alert };
    }
    this.doorSignalCommandIds.add(event.envelope.command_id);
    this.doorPaymentConfirmed = true;
    // Read only by rule-2 acts: the open window can no longer end in a refusal.
    if (this.ladderOutcome?.family === 'retry') this.paidInsideWindow = true;
    this.ledger.append({
      packageId: this.chain.package_id,
      kind: 'validation_decision',
      payload: { result: 'door_payment_confirmed', command_id: event.envelope.command_id },
      at,
    });
    return { ok: true, duplicate: false };
  }

  isDoorPaymentConfirmed(): boolean {
    return this.doorPaymentConfirmed;
  }

  /** A provider's door confirmation that names this order, or a collection
   *  reference declared for it (`consumeDoorPaidSignal`'s own test). Pure. */
  signalNommeCetteCommande(raw: unknown): boolean {
    const parsed = PlatformEventSchema.safeParse(raw);
    if (!parsed.success || parsed.data.name !== 'payment.door_leg_confirmed.v1') return false;
    const payloadOrder = (parsed.data.payload as Record<string, unknown>)['order_id'];
    return payloadOrder === this.chain.order_id || (typeof payloadOrder === 'string' && this.doorReferences.has(payloadOrder));
  }

  /** A pay-at-door window open because the money was not ready, still unpaid. Pure. */
  fenetreArgentOuverte(): boolean {
    return (
      this.paymentMode === 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR' &&
      this.ladderOutcome?.family === 'retry' &&
      MONEY_REASONS.includes(this.ladderOutcome.reasonCode) &&
      !this.doorPaymentConfirmed
    );
  }

  /**
   * Rule 3 — her window ended unpaid and sent the parcel home, the rider has
   * not opened that return, and she paid before the window's end: after her
   * accord, still unpaid, with the parcel still with its courier.
   */
  private payeAvantLaFin(paidAt: string): boolean {
    const fenetre = this.windowEndedHome;
    return (
      this.paymentMode === 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR' &&
      fenetre !== null &&
      fenetre.attempt.windowExpiresAt !== undefined &&
      this.ladderOutcome?.family === 'return' &&
      this.returnFlow === null &&
      this.validRejection === null &&
      !this.lostDeclared &&
      this.custodyWithCourier &&
      !this.doorPaymentConfirmed &&
      !this.eligibilityEmittedForOrder.has(this.chain.order_id) &&
      this.doorInspection?.inspectionResult === 'accepted' &&
      Date.parse(paidAt) < Date.parse(fenetre.attempt.windowExpiresAt)
    );
  }

  /**
   * COLIS-FOURNISSEUR-1 (decision d) — a package's articles are paid at the
   * door in ONE provider collection, charged under the collection's own
   * reference. Shop+ declares that reference to each article's file before
   * the charge, so the provider's confirmation — which names the reference,
   * as every provider does — can be recognised as this order's. It carries
   * no money and moves no state: only a provider-actored confirmation naming
   * a declared reference pays the door leg. Door-mode files only; bounded.
   */
  armDoorReference(reference: string):
    | { ok: true; duplicate: boolean }
    | { ok: false; reason: SpineRefusal } {
    if (this.paymentMode !== 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR') return { ok: false, reason: 'door_leg_not_expected' };
    if (this.doorReferences.has(reference)) return { ok: true, duplicate: true };
    if (this.doorReferences.size >= MAX_DOOR_REFERENCES) return { ok: false, reason: 'door_references_full' };
    this.doorReferences.add(reference);
    return { ok: true, duplicate: false };
  }

  // ── WO-2.2 — E2 failure flows (SE6.1/§6.4/§6.5) ──────────────────────────

  /**
   * §6.4 refusal at the door — the FIRST refusal opens the ONE retry window
   * (canonical DeliveryOutcome, family `retry`, windowExpiresAt honest).
   * Only a courier-held package can be refused at a door.
   */
  recordDoorRefusal(reasonCode: string, at: string, rule: DoorRule = 2):
    | { ok: true; outcome: DeliveryOutcome }
    | { ok: false; reason: SpineRefusal }
    | LadderRefusal {
    // A delivered order is TERMINAL for the ladder — refuse by name, not by
    // side effect (verifier blocking finding).
    if (this.eligibilityEmittedForOrder.has(this.chain.order_id)) {
      return { ok: false, reason: 'order_already_delivered' };
    }
    if (!this.custodyWithCourier) return { ok: false, reason: 'refusal_before_custody' };
    // RETOUR-VIVANT-1 (verifier MINOR, closed): a package already going home
    // — a valid rejection recorded, or a return flow open — cannot open a
    // retry window; refused by the same name the drop and the inspection use.
    if (this.validRejection !== null || this.returnFlow !== null) return { ok: false, reason: 'return_in_progress' };
    if (rule >= 2) {
      // Nothing is owed at the door of a prepaid order, so no money reason.
      if (this.paymentMode === 'FULL_PREPAY' && MONEY_REASONS.includes(reasonCode)) {
        return { ok: false, reason: 'nothing_due_at_door' };
      }
      // Founder, card A: once the provider confirmed her door payment, only
      // her change of mind may still be recorded.
      if (this.doorPaymentConfirmed && reasonCode !== 'change_of_mind') return { ok: false, reason: 'door_already_paid' };
      // Inspected at her door this attempt: she was there.
      if (this.doorInspection !== null && ABSENCE_REASONS.includes(reasonCode)) return { ok: false, reason: 'buyer_was_present' };
      // She paid while a window was open and then changed her mind: her
      // reason is recorded on that window, same end, and the founder is told
      // — also when the window was already hers, or her payment would hold
      // it shut with no road home.
      const open = this.ladderOutcome;
      if (
        open !== null && this.paidInsideWindow && open.family === 'retry' &&
        reasonCode === 'change_of_mind'
      ) {
        const step = this.replaceOpenWindowReason(reasonCode, at);
        this.paidInsideWindow = false;
        this.alertPaidThenRefused(reasonCode, at);
        return step;
      }
    }
    // ONE retry window, ever (Sera §6.4; verifier NB①/②): re-recording a
    // refusal — to mint a fresh window, slide expiry, or swap the reason
    // before fault applies — refuses closed.
    if (this.ladderOutcome !== null) return { ok: false, reason: 'ladder_already_open' };
    const step = openRetryWindow({ taskId: this.chain.task_id, orderId: this.chain.order_id, reasonCode, at, windowMin: FENETRE_MIN_PAR_REGLE[rule] });
    if (!step.ok) return step;
    this.ladderOutcome = step.outcome;
    this.ledger.append({
      packageId: this.chain.package_id,
      kind: 'validation_decision',
      payload: { result: 'door_refusal_recorded', family: step.outcome.family, reasonCode: step.outcome.reasonCode },
      at,
    });
    if (rule >= 2 && this.doorPaymentConfirmed) this.alertPaidThenRefused(reasonCode, at);
    return { ok: true, outcome: step.outcome };
  }

  /**
   * The window expired unresolved → the ladder proceeds (§6.4): escalating
   * codes → family `return` (buyer-fault); honest absence / provider
   * failure / unusable location → family `reschedule`. Both arms are
   * canonical DeliveryOutcomes; neither is a terminal.
   */
  escalateExpiredWindow(now: string, rule: DoorRule = 2):
    | { ok: true; outcome: DeliveryOutcome }
    | { ok: false; reason: SpineRefusal }
    | LadderRefusal {
    // The door's window has no say over a parcel the founder declared lost:
    // the only act left to it is none.
    if (this.lostDeclared) return { ok: false, reason: 'colis_declare_perdu' };
    // The buyer settled inside the window and the drop completed → the
    // order is terminal; the expired window escalates NOTHING.
    if (this.eligibilityEmittedForOrder.has(this.chain.order_id)) {
      return { ok: false, reason: 'order_already_delivered' };
    }
    // Rule 2: a package already going home has no window left to expire.
    if (rule >= 2 && (this.validRejection !== null || this.returnFlow !== null)) {
      return { ok: false, reason: 'return_in_progress' };
    }
    if (this.ladderOutcome === null) return { ok: false, reason: 'no_buyer_fault_refusal' };
    // Rule 2: she paid inside the window — it ends in her hands, never in a refusal.
    if (rule >= 2 && this.paidInsideWindow && this.ladderOutcome.family === 'retry') {
      return { ok: false, reason: 'door_already_paid' };
    }
    const step = resolveExpiredWindow({ retryOutcome: this.ladderOutcome, now });
    if (!step.ok) return step;
    if (step.outcome.family === 'return') this.windowEndedHome = this.ladderOutcome;
    this.ladderOutcome = step.outcome;
    // Rule 2: a reschedule ends this attempt — the next passage gets its own
    // one inspection; her confirmed payment stays hers.
    if (rule >= 2 && step.outcome.family === 'reschedule') this.doorInspection = null;
    this.ledger.append({
      packageId: this.chain.package_id,
      kind: 'validation_decision',
      payload: { result: 'ladder_escalation', family: step.outcome.family, reasonCode: step.outcome.reasonCode },
      at: now,
    });
    return { ok: true, outcome: step.outcome };
  }

  /**
   * §6.4 buyer-fault refusal, applied: delivery fee RETAINED (a record —
   * Séra emits signals, never amounts), item RE-SEALED in the return bag
   * with a NEW return-seal (old seal was consumed at pickup; ledger
   * continuity, custodian unchanged), structured reason + faultClass=buyer
   * emitted, return flow opened.
   */
  applyBuyerFaultRefusal(args: { returnSealId: string; at: string }, retourDecide = false):
    | { ok: true; outcome: DeliveryOutcome; events: readonly PlatformEvent[] }
    | { ok: false; reason: SpineRefusal } {
    const outcome = this.ladderOutcome;
    // The founder's decided return keeps the fault the ladder recorded (a
    // provider failure stays the provider's); only `openReturn` may say so.
    if (outcome === null || outcome.family !== 'return' || (outcome.faultClass !== 'buyer' && !retourDecide)) {
      return { ok: false, reason: 'no_buyer_fault_refusal' };
    }
    if (!this.custodyWithCourier) return { ok: false, reason: 'custody_not_with_courier' };
    const sealArmed = this.secrets.register('return_seal', this.chain.order_id, args.returnSealId);
    if (!sealArmed.ok) return { ok: false, reason: 'return_seal_refused' };
    this.ledger.append({
      packageId: this.chain.package_id,
      kind: 'custody_seal_registered',
      payload: { sealKind: 'return_seal' },
      at: args.at,
    });
    const feeRetained = this.fraisRetenusDecides();
    if (feeRetained) this.feeRetainedForOrder.add(this.chain.order_id);
    const refused = this.emit('delivery.refused.v1', `door-refusal-${this.chain.order_id}`, {
      order_id: this.chain.order_id,
      task_id: this.chain.task_id,
      family: outcome.family,
      reason_code: outcome.reasonCode,
      fault_class: outcome.faultClass,
      fee_retained: feeRetained,
    }, args.at);
    this.returnFlow = { state: 'opened', returnSealId: args.returnSealId };
    const returnRequested = this.emit('return.logistics_requested.v1', `return-open-${this.chain.order_id}`, {
      order_id: this.chain.order_id,
      task_id: this.chain.task_id,
      package_id: this.chain.package_id,
    }, args.at);
    return { ok: true, outcome, events: [refused, returnRequested] };
  }

  /**
   * Whether the delivery fee stays on this return, decided with the return —
   * read by its opening and by the founder's alert alike, so the alert says
   * what the opening records before as after it. REPROGRAMMATION-2: the fee
   * stays ONLY on a refusal at the door; a return the dispatcher applied
   * after an absence retains nothing, nor does a valid refusal (a record
   * either way — Séra emits signals, never amounts).
   */
  private fraisRetenusDecides(): boolean {
    return this.validRejection === null && this.ladderOutcome?.family === 'return' && !this.dispatcherReturnFeeWaived;
  }

  /**
   * RETOUR-VIVANT-1 (SE6.1/SE6.2 live) — the ONE return-open act on the rider
   * road, dispatched by the spine's OWN state, never by a caller's claim: a
   * recorded VALID rejection sends the package home on the seller's or
   * Séra's fault (no fee); an escalated §6.4 buyer-fault outcome sends it
   * home with the fee retained. Neither ⇒ refuse-closed under the name the
   * road has carried since STOCK-VENDU-1b. A valid rejection and a ladder
   * outcome cannot coexist (`recordDoorInspection` refuses once either is
   * recorded), so the order of the two tests is documentary, not load-bearing.
   */
  openReturn(args: { returnSealId: string; at: string; dispatcherDecided?: boolean }, rule: DoorRule = 2):
    | { ok: true; events: readonly PlatformEvent[]; outcome?: DeliveryOutcome; duplicate?: true }
    | { ok: false; reason: SpineRefusal } {
    // Rule 2: a return opens once. The same seal again is the opening already
    // recorded (nothing appended, nothing emitted); any other seal is refused.
    if (rule >= 2 && this.returnFlow !== null) {
      return this.returnFlow.returnSealId === args.returnSealId
        ? { ok: true, events: [], duplicate: true }
        : { ok: false, reason: 'return_in_progress' };
    }
    // Rule 3: her payment counted inside her window — also one heard after its
    // end that undid the return — so the parcel is hers, never sent home.
    if (rule >= 3 && this.paidInsideWindow && this.ladderOutcome?.family === 'retry') {
      return { ok: false, reason: 'door_already_paid' };
    }
    if (this.validRejection !== null) return this.openValidRejectionReturn(args);
    if (this.ladderOutcome?.family === 'return' && this.ladderOutcome.faultClass === 'buyer') {
      return this.applyBuyerFaultRefusal(args);
    }
    /**
     * The founder sent home a course whose fault was not the buyer's (a
     * provider failure): the rider's seal act opens it. Only on the mark the
     * object sets on the command when it built it (never a caller's field),
     * AND only while that decision still waits — so a command logged before
     * this arm existed, which carries no mark, replays as it was answered.
     */
    if (args.dispatcherDecided === true && this.dispatcherReturnAwaitsOpen()) {
      return this.applyBuyerFaultRefusal(args, true);
    }
    return { ok: false, reason: 'no_valid_rejection' };
  }

  /**
   * The dispatcher's return (§6.5) is on this file and nothing has opened it
   * yet: the parcel still with the courier, not delivered, not declared lost.
   * Pure — read by the object to mark the rider's seal act, and to answer a
   * repeated decision by state.
   */
  dispatcherReturnAwaitsOpen(): boolean {
    return (
      this.dispatcherReturnFeeWaived &&
      this.ladderOutcome?.family === 'return' &&
      this.validRejection === null &&
      this.returnFlow === null &&
      this.custodyWithCourier &&
      !this.eligibilityEmittedForOrder.has(this.chain.order_id) &&
      !this.lostDeclared
    );
  }

  /**
   * A return decided AT HER DOOR — her valid refusal, or the buyer-fault end
   * of her window or of her final change of mind — waits for the rider's
   * seal act. Never the dispatcher's return, never a pickup's. Pure — read by
   * the object, which asks for the rider's arrival only for this one.
   */
  doorReturnAwaitsOpen(): boolean {
    return (
      this.returnFlow === null &&
      !this.dispatcherReturnFeeWaived &&
      (this.validRejection !== null || (this.ladderOutcome?.family === 'return' && this.ladderOutcome.faultClass === 'buyer'))
    );
  }

  /**
   * REPROGRAMMATION-2 (§6.5: « dispatcher applies retry/reschedule/return ») —
   * the DISPATCHER turns a `reschedule` into a `return`: the buyer was absent
   * again at the 2e passage, or the founder decided not to plan another
   * trip. The ladder's canonical outcome advances one attempt with family
   * `return` (same reason, same fault attribution); the return itself still
   * opens ONLY by the rider's own act with the return seal (`openReturn`),
   * and custody still moves ONLY on the two-key handover — this records a
   * decision, it moves nothing. Refuse-closed under the road's standing
   * names; a course custody never rescheduled has no return to apply.
   */
  applyDispatcherReturn(at: string):
    | { ok: true; outcome: DeliveryOutcome }
    | { ok: false; reason: SpineRefusal } {
    if (this.eligibilityEmittedForOrder.has(this.chain.order_id)) return { ok: false, reason: 'order_already_delivered' };
    if (!this.custodyWithCourier) return { ok: false, reason: 'custody_not_with_courier' };
    if (this.validRejection !== null || this.returnFlow !== null) return { ok: false, reason: 'return_in_progress' };
    const current = this.ladderOutcome;
    if (current === null || current.family !== 'reschedule') return { ok: false, reason: 'no_reschedule_to_return' };
    const outcome = DeliveryOutcomeSchema.parse({
      ...current,
      family: 'return',
      attempt: { number: current.attempt.number + 1, at },
    });
    this.ladderOutcome = outcome;
    this.dispatcherReturnFeeWaived = true;
    this.ledger.append({
      packageId: this.chain.package_id,
      kind: 'validation_decision',
      payload: { result: 'dispatcher_return_applied', family: outcome.family, reasonCode: outcome.reasonCode, feeRetained: false },
      at,
    });
    return { ok: true, outcome };
  }

  /** The ladder's current rung — read by the door routes' answers, never a
   *  second source of truth (the outcome is the canon record itself). */
  currentLadderOutcome(): DeliveryOutcome | null {
    return this.ladderOutcome;
  }

  isFeeRetainedRecorded(orderId: string): boolean {
    return this.feeRetainedForOrder.has(orderId);
  }

  returnFlowState(): 'opened' | 'closed' | null {
    return this.returnFlow?.state ?? null;
  }

  /** Nothing has closed the window's road since its end: not lost, not
   *  delivered, not going home (`escalateExpiredWindow`'s own refusals, in its
   *  order). Pure — read by the object to answer a repeated end from its record. */
  windowEndStands(): boolean {
    return (
      !this.lostDeclared &&
      !this.eligibilityEmittedForOrder.has(this.chain.order_id) &&
      this.validRejection === null &&
      this.returnFlow === null
    );
  }

  /**
   * Founder choice 4 — the parcel of an order Shop+ cancelled after the seal
   * goes home on the founder's word. The return opens here, as a door return
   * opens, but with no refusal: no ladder outcome, no `delivery.refused.v1`,
   * no fee — the cancel already settled the money on Shop+'s side. Custody
   * still moves only on the two-key handover at the stall. Refused by the
   * road's standing names when the parcel is not the rider's to send home.
   */
  openCancelledOrderReturn(at: string):
    | { ok: true; events: readonly PlatformEvent[] }
    | { ok: false; reason: SpineRefusal } {
    if (this.lostDeclared) return { ok: false, reason: 'colis_declare_perdu' };
    if (this.eligibilityEmittedForOrder.has(this.chain.order_id)) return { ok: false, reason: 'order_already_delivered' };
    if (!this.custodyWithCourier) return { ok: false, reason: 'custody_not_with_courier' };
    if (this.validRejection !== null || this.returnFlow !== null) return { ok: false, reason: 'return_in_progress' };
    this.ledger.append({
      packageId: this.chain.package_id,
      kind: 'validation_decision',
      payload: { result: 'cancelled_order_return_opened' },
      at,
    });
    // No return seal: the parcel was never opened at her door, its custody seal stands.
    this.returnFlow = { state: 'opened', returnSealId: '' };
    const returnRequested = this.emit('return.logistics_requested.v1', `return-open-${this.chain.order_id}`, {
      order_id: this.chain.order_id,
      task_id: this.chain.task_id,
      package_id: this.chain.package_id,
    }, at);
    return { ok: true, events: [returnRequested] };
  }

  /** Arm the SE6.2 two-key handover secrets (single-use, hashed at rest). */
  armReturnKeys(sellerAcceptanceSecret: string, riderConfirmationSecret: string):
    | { ok: true }
    | { ok: false; reason: 'secret_already_used' } {
    const seller = this.secrets.register('seller_return_acceptance', this.chain.order_id, sellerAcceptanceSecret);
    if (!seller.ok) return seller;
    const rider = this.secrets.register('rider_return_confirmation', this.chain.order_id, riderConfirmationSecret);
    if (!rider.ok) return rider;
    return { ok: true };
  }

  /**
   * SE6.2 two-key return handover — custody preserved the whole way home:
   * the rider stays custodian until BOTH keys (seller return-acceptance +
   * rider confirmation) consume, both-or-neither. Only then does custody
   * transition courier→seller and the return flow close. A single-key
   * attempt refuses and burns nothing.
   */
  completeReturnHandover(presentedSellerKey: string, presentedRiderKey: string, at: string):
    | { ok: true; event: PlatformEvent }
    | { ok: false; reason: SpineRefusal; detail?: string } {
    if (this.returnFlow?.state !== 'opened') return { ok: false, reason: 'return_not_open' };
    if (!this.custodyWithCourier) return { ok: false, reason: 'custody_not_with_courier' };
    const keys = this.secrets.consumeTwoKeys(
      { kind: 'seller_return_acceptance', orderId: this.chain.order_id, presented: presentedSellerKey },
      { kind: 'rider_return_confirmation', orderId: this.chain.order_id, presented: presentedRiderKey },
      at,
    );
    if (!keys.ok) {
      // PORTE-FICHIER-1 — a wrong key strikes, whichever of the two; a key
      // logistics has not armed yet never does (it opens once the arm lands).
      if (keys.reason === 'secret_mismatch') {
        this.returnKeyStrikes += 1;
        if (this.returnKeyStrikes === RETURN_KEY_STRIKES_TO_LOCK) {
          this.returnLockCycle += 1;
          this.returnLockedAt = at;
          this.emit('reconciliation.alert.v1', `return-handover-locked-${this.chain.order_id}-${this.returnLockCycle}`, {
            scenario: 'return_handover_locked',
            order_id: this.chain.order_id,
            refusals: RETURN_KEY_STRIKES_TO_LOCK,
          }, at);
          return { ok: false, reason: 'return_handover_locked' };
        }
      }
      return { ok: false, reason: 'return_two_key_refused', detail: `${keys.failedKey}:${keys.reason}` };
    }
    const transition = this.ledger.append({
      packageId: this.chain.package_id,
      kind: 'custody_transition',
      payload: { from: this.ledger.currentCustodian(this.chain.package_id), to: `seller:${this.supplierId}` },
      at,
    });
    if (!transition.ok) return { ok: false, reason: 'custodian_conflict' };
    this.custodyWithCourier = false;
    this.returnFlow = { ...this.returnFlow, state: 'closed' };
    const event = this.emit('custody.returned_to_supplier.v1', `return-close-${this.chain.order_id}`, {
      order_id: this.chain.order_id, package_id: this.chain.package_id,
    }, at);
    return { ok: true, event };
  }

  /** Locked = five wrong keys at the handover since the last unlock, while
   *  the parcel is still to be handed back: once handed back, there is
   *  nothing left to lock. */
  returnHandoverLock(): { locked: boolean; since: string | null } {
    const locked = this.returnKeyStrikes >= RETURN_KEY_STRIKES_TO_LOCK && this.returnFlow?.state !== 'closed';
    return { locked, since: locked ? this.returnLockedAt : null };
  }

  /** The founder's unlock of the handover: five fresh tries; no key burned,
   *  re-minted or released. Answers whether there was a lock. */
  unlockReturnHandover(): boolean {
    if (!this.returnHandoverLock().locked) return false;
    this.returnKeyStrikes = 0;
    this.returnLockedAt = null;
    return true;
  }

  /**
   * §6.5: Séra-caused product loss/damage on return → a canonical
   * CustodyLiabilityClaim RECORD (strict-parsed; the amount is
   * dispatcher-DECLARED input — Séra computes nothing) — never any form of
   * fund movement. Claims exist only while a return flow exists.
   */
  fileCustodyLiabilityClaim(raw: unknown, at: string):
    | { ok: true; claim: CustodyLiabilityClaim; event: PlatformEvent }
    | { ok: false; reason: SpineRefusal | 'claim_not_canonical' } {
    // A parcel declared lost already carries its one claim.
    if (this.lostDeclared) return { ok: false, reason: 'colis_declare_perdu' };
    if (this.returnFlow === null) return { ok: false, reason: 'return_not_open' };
    const parsed = CustodyLiabilityClaimSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, reason: 'claim_not_canonical' };
    this.liabilityClaims.push(parsed.data);
    const event = this.emit('custody_liability.claim_opened.v1', `liability-${this.chain.order_id}-${this.liabilityClaims.length}`, {
      order_id: parsed.data.orderId,
      cause: parsed.data.cause,
      evidence_bundle_id: parsed.data.evidenceBundleId,
    }, at);
    return { ok: true, claim: parsed.data, event };
  }

  /**
   * A parcel lost on the road (founder ruling 2026-11-27, §6.5): only while a
   * courier is the current custodian, the ledger moves to the named lost
   * terminal, a `sera_loss` claim is recorded at the amount the founder typed
   * for THIS order (Séra computes nothing), and `package.lost.v1` states the
   * fact — the order id and the instant. Final: a second declaration answers
   * `already` and files nothing. No money moves here.
   */
  declareLost(amount: number, at: string):
    | { ok: true; already: boolean }
    | { ok: false; reason: SpineRefusal | 'claim_not_canonical' } {
    if (this.lostDeclared) return { ok: true, already: true };
    if (!this.custodyWithCourier) return { ok: false, reason: 'custody_not_with_courier' };
    if (this.pickupEvidenceBundleId === null) return { ok: false, reason: 'verification_not_accepted' };
    const claim = CustodyLiabilityClaimSchema.safeParse({
      orderId: this.chain.order_id,
      cause: 'sera_loss',
      amount,
      evidenceBundleId: this.pickupEvidenceBundleId,
      state: 'opened',
    });
    if (!claim.success) return { ok: false, reason: 'claim_not_canonical' };
    const transition = this.ledger.append({
      packageId: this.chain.package_id,
      kind: 'custody_transition',
      payload: { from: this.ledger.currentCustodian(this.chain.package_id), to: LOST_CUSTODIAN },
      at,
    });
    if (!transition.ok) return { ok: false, reason: 'custodian_conflict' };
    this.custodyWithCourier = false;
    this.lostDeclared = true;
    this.liabilityClaims.push(claim.data);
    this.emit('custody_liability.claim_opened.v1', `liability-${this.chain.order_id}-${this.liabilityClaims.length}`, {
      order_id: claim.data.orderId,
      cause: claim.data.cause,
      evidence_bundle_id: claim.data.evidenceBundleId,
    }, at);
    this.emit('package.lost.v1', `lost-${this.chain.order_id}`, { orderId: this.chain.order_id, at }, at);
    return { ok: true, already: false };
  }

  isLostDeclared(): boolean {
    return this.lostDeclared;
  }

  allLiabilityClaims(): readonly CustodyLiabilityClaim[] {
    return [...this.liabilityClaims];
  }

  /**
   * WO-2.1 NB④ closed under the founder's HARD REQUIREMENT: the offline
   * queue drains EXCLUSIVELY through submitDeliveryEvidence's
   * server_confirmed path — every queued bundle faces the same strict parse
   * and chain/seal binding as a live submission. There is no other exit
   * from the queue.
   */
  flushOfflineEvidence(at: string): {
    drained: number;
    accepted: number;
    refusals: { reason: SpineRefusal }[];
  } {
    const queued = this.pendingOfflineEvidence.splice(0, this.pendingOfflineEvidence.length);
    let accepted = 0;
    const refusals: { reason: SpineRefusal }[] = [];
    for (const raw of queued) {
      const outcome = this.submitDeliveryEvidence(raw, 'server_confirmed', at);
      if (outcome.ok && !outcome.pending) accepted += 1;
      else if (!outcome.ok) refusals.push({ reason: outcome.reason });
    }
    return { drained: queued.length, accepted, refusals };
  }
}
