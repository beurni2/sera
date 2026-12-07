import { describe, expect, it } from 'vitest';
import { PlatformEventSchema } from '@platform/contracts';
import { PICKUP_VERIFICATION_POLICY_V1 } from '../src/pickup-verification-policy.js';
import { CustodySpine } from '../src/custody-spine.js';

/**
 * ═══ RULE 3 — THE PAYMENT'S OWN TIME, AND HER YES INSIDE CARD B ═══
 *
 * Two founder choices change how a door act is judged, so they are judged by
 * a new door rule, 3, that the spine reads before the object ever writes it
 * (a reader ships before its writer: an older custody release would replay a
 * rule-3 act as rule 1 and refuse the file). Rule 3 is rule 2 plus:
 *
 *  · the provider says she paid before the window ended: she paid in time.
 *    Her door payment, arriving after the window's end sent the parcel home
 *    but before the rider opened that return, undoes the return and counts
 *    the payment. The time is the provider's own instant of the confirmed
 *    payment (the event's `serverTime`), used only if it is an ISO instant
 *    no later than custody's own arrival of it — otherwise its arrival, as
 *    today. No grace, no number.
 *  · on a pay-at-door order, inside the window her refusal opened at the
 *    door (card B), she may still say yes: her accord replaces her refusal,
 *    and her payment then hands the parcel over, as on a prepaid order.
 *
 * Rule 2 and rule 1 are judged exactly as before. Spine-level: the object
 * still writes rule 2 on every door act in this release.
 */

const T0 = '2026-12-01T09:00:00.000Z';
const plus = (min: number): string => new Date(Date.parse(T0) + min * 60_000).toISOString();
const SHA = 'a3f5c9d21e8b47061234567890abcdef1234567890abcdef1234567890abcdef';
const CHAIN = { order_id: 'order-r3-0001', task_id: 'task-r3-0001', package_id: 'pkg-r3-0001', correlation_id: 'corr-r3-0001' };
const allPass = Object.fromEntries(PICKUP_VERIFICATION_POLICY_V1.checks.map((c) => [c, true]));
const R3 = 3 as const;

/** Checked, sealed, evidence validated: the rider at her door. */
function aSaPorte(mode: 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR' | 'FULL_PREPAY' = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR'): CustodySpine {
  const spine = new CustodySpine(CHAIN, 'sup-1', mode);
  expect(spine.secrets.register('pickup_verification_code', CHAIN.order_id, 'pvc-1')).toEqual({ ok: true });
  expect(spine.secrets.register('custody_seal', CHAIN.order_id, 'seal-r3-1')).toEqual({ ok: true });
  expect(spine.secrets.register('buyer_drop_code', CHAIN.order_id, 'drop-1')).toEqual({ ok: true });
  spine.establishSellerCustody(T0);
  const v = spine.verifyPickup({ orderId: CHAIN.order_id, riderId: 'r-1', checkResults: allPass, dwellSec: 150, evidenceBundleId: 'eb-1', custodySealId: 'seal-r3-1' }, 'pvc-1', T0);
  if (v.kind !== 'accepted') throw new Error('setup verify');
  if (!spine.beginCustody({ riderId: 'r-1', verificationOrderId: CHAIN.order_id, custodySealId: 'seal-r3-1', sealPhotoRefs: [], at: T0 }).ok) throw new Error('setup custody');
  if (!spine.submitDeliveryEvidence({ taskId: CHAIN.task_id, packageId: CHAIN.package_id, custodySealId: 'seal-r3-1', artifacts: [{ ref: 'media/drop.jpg', sha256: SHA, mimeType: 'image/jpeg' }], capturedAt: T0 }, 'server_confirmed', T0).ok) throw new Error('setup evidence');
  const d = spine.decideValidation(T0);
  if (!d.ok || d.decision.result !== 'validated') throw new Error('setup decision');
  return spine;
}

const inspection = (over: Record<string, unknown> = {}) => ({
  orderId: CHAIN.order_id, inspectionCategory: 'uncategorised_conservative', packageOpened: false, manufacturerSealOpened: false,
  custodySealIntact: true, buyerAccepts: true, startedAt: T0, completedAt: T0, evidenceBundleId: 'eb-door-1', ...over,
});
const sonRefus = inspection({ buyerAccepts: false, refusalColumn: 'buyer_risk' });

/** The provider's word on her door payment; `serverTime` is its own instant of the payment. */
function paiement(serverTime: string, commandId = 'evt-door-1') {
  return PlatformEventSchema.parse({
    name: 'payment.door_leg_confirmed.v1',
    envelope: { command_id: commandId, correlation_id: 'corr-shop', aggregateVersion: 1, actor: 'shop:commerce-core', serverTime, version: '1' },
    payload: { provider: 'sandbox-provider', payment_attempt_id: 'payatt-1', collectRef: 'collect-1', amount: 11_500, fee: 0, status: 'captured', order_id: CHAIN.order_id, redelivery: 0 },
  });
}

const scenarios = (spine: CustodySpine): unknown[] =>
  spine.allEvents().filter((e) => e.name === 'reconciliation.alert.v1').map((e) => (e.payload as Record<string, unknown>)['scenario']);
const noms = (spine: CustodySpine): string[] => spine.allEvents().map((e) => e.name);

/** Her accord, « Argent pas prêt » at T0+1 (window ends T0+16), and the window's end at T0+17: the return is decided, not opened. */
function retourDecide(rule: 2 | 3): CustodySpine {
  const spine = aSaPorte();
  expect(spine.recordDoorInspection(inspection(), T0, rule)).toMatchObject({ ok: true, kind: 'accepted' });
  expect(spine.recordDoorRefusal('insufficient_balance', plus(1), rule)).toMatchObject({ ok: true, outcome: { family: 'retry', attempt: { windowExpiresAt: plus(16) } } });
  expect(spine.escalateExpiredWindow(plus(17), rule)).toMatchObject({ ok: true, outcome: { family: 'return', faultClass: 'buyer' } });
  return spine;
}

describe('rule 3 — the provider says she paid before the window ended: she paid in time', () => {
  it('paid inside the window, heard after the return was decided and before it opened: the return is undone, the payment counted, her code hands it over', () => {
    const spine = retourDecide(R3);
    expect(spine.consumeDoorPaidSignal(paiement(plus(10)), plus(18), R3)).toEqual({ ok: true, duplicate: false });
    expect(spine.isDoorPaymentConfirmed()).toBe(true);
    expect(spine.currentLadderOutcome()).toMatchObject({ family: 'retry', reasonCode: 'insufficient_balance' });
    expect(spine.openReturn({ returnSealId: 'rs-1', at: plus(19) }, R3), 'the rider cannot send it home any more').toEqual({ ok: false, reason: 'door_already_paid' });
    expect(spine.escalateExpiredWindow(plus(20), R3)).toEqual({ ok: false, reason: 'door_already_paid' });
    expect(spine.confirmDropAndEmitEligibility('drop-1', plus(20), R3)).toMatchObject({ ok: true, duplicate: false });
    expect(spine.ledger.currentCustodian(CHAIN.package_id)).toBe('customer');
    expect(noms(spine)).not.toContain('delivery.refused.v1');
    expect(scenarios(spine)).not.toContain('door_paid_but_course_refused');
    expect(spine.ledger.verifyChain()).toEqual({ valid: true });
  });

  it('custody heard it before the window ended by its own clock, whatever later instant the provider names: in time', () => {
    const spine = retourDecide(R3);
    expect(spine.consumeDoorPaidSignal(paiement(plus(40)), plus(12), R3)).toEqual({ ok: true, duplicate: false });
    expect(spine.currentLadderOutcome()).toMatchObject({ family: 'retry' });
  });

  it('an instant that is not ISO is not read: custody\'s arrival decides', () => {
    const avant = retourDecide(R3);
    expect(avant.consumeDoorPaidSignal(paiement('hier soir'), plus(12), R3)).toEqual({ ok: true, duplicate: false });
    // A date a parser reads, inside the window, that is not an ISO instant: not read either.
    for (const pasIso of ['hier soir', 'Tue, 01 Dec 2026 09:10:00 GMT', '2026-12-01T10:10:00+01:00']) {
      const apres = retourDecide(R3);
      expect(apres.consumeDoorPaidSignal(paiement(pasIso), plus(18), R3), pasIso).toMatchObject({ ok: false, reason: 'door_signal_course_settled' });
      expect(apres.currentLadderOutcome(), pasIso).toMatchObject({ family: 'return' });
    }
  });

  for (const [quand, label] of [[plus(16), 'at the very end of the window'], [plus(16.5), 'after the window ended']] as const) {
    it(`paid ${label}: not in time — the return stands and the founder is told once`, () => {
      const spine = retourDecide(R3);
      expect(spine.consumeDoorPaidSignal(paiement(quand), plus(18), R3)).toMatchObject({ ok: false, reason: 'door_signal_course_settled' });
      expect(spine.isDoorPaymentConfirmed()).toBe(false);
      expect(spine.currentLadderOutcome()).toMatchObject({ family: 'return' });
      expect(scenarios(spine).filter((s) => s === 'door_paid_but_course_refused')).toHaveLength(1);
    });
  }

  it('the return already opened (the parcel has left): the return stands', () => {
    const spine = retourDecide(R3);
    expect(spine.openReturn({ returnSealId: 'rs-1', at: plus(17.5) }, R3)).toMatchObject({ ok: true });
    expect(spine.consumeDoorPaidSignal(paiement(plus(10)), plus(18), R3)).toMatchObject({ ok: false, reason: 'door_signal_course_settled' });
    expect(spine.returnFlowState()).toBe('opened');
  });

  it('no accord was noted: the return stands', () => {
    const spine = aSaPorte();
    expect(spine.recordDoorRefusal('insufficient_balance', plus(1), R3)).toMatchObject({ ok: true });
    expect(spine.escalateExpiredWindow(plus(17), R3)).toMatchObject({ ok: true, outcome: { family: 'return' } });
    expect(spine.consumeDoorPaidSignal(paiement(plus(10)), plus(18), R3)).toMatchObject({ ok: false, reason: 'door_signal_course_settled' });
    expect(spine.currentLadderOutcome()).toMatchObject({ family: 'return' });
  });

  it('the founder sent the course home after a reschedule: his return stands', () => {
    const spine = aSaPorte();
    expect(spine.recordDoorInspection(inspection(), T0, R3)).toMatchObject({ ok: true, kind: 'accepted' });
    expect(spine.recordDoorRefusal('provider_failure', plus(1), R3)).toMatchObject({ ok: true });
    expect(spine.escalateExpiredWindow(plus(17), R3)).toMatchObject({ ok: true, outcome: { family: 'reschedule' } });
    expect(spine.applyDispatcherReturn(plus(17.5))).toMatchObject({ ok: true, outcome: { family: 'return' } });
    expect(spine.consumeDoorPaidSignal(paiement(plus(10)), plus(18), R3)).toMatchObject({ ok: false, reason: 'door_signal_course_settled' });
    expect(spine.currentLadderOutcome()).toMatchObject({ family: 'return' });
  });

  it('her valid refusal sent it home: the return stands', () => {
    const spine = aSaPorte();
    expect(spine.recordDoorInspection(inspection({ buyerAccepts: false, refusalColumn: 'valid' }), T0, R3)).toMatchObject({ ok: true, kind: 'valid_rejection' });
    expect(spine.consumeDoorPaidSignal(paiement(T0), plus(1), R3)).toMatchObject({ ok: false, reason: 'door_signal_course_settled' });
  });

  it('control — rule 2 is judged as before: the same late payment leaves the return standing', () => {
    const spine = retourDecide(2);
    expect(spine.consumeDoorPaidSignal(paiement(plus(10)), plus(18), 2)).toMatchObject({ ok: false, reason: 'door_signal_course_settled' });
    expect(spine.currentLadderOutcome()).toMatchObject({ family: 'return' });
    expect(spine.openReturn({ returnSealId: 'rs-1', at: plus(19) }, 2)).toMatchObject({ ok: true });
  });
});

describe('rule 3 — card B on a pay-at-door order: inside the window she may still say yes', () => {
  it('her refusal at the door, then her accord inside the window: the accord replaces it, her payment is counted, and her code hands it over', () => {
    const spine = aSaPorte();
    expect(spine.recordDoorInspection(sonRefus, T0, R3)).toMatchObject({ ok: true, kind: 'invalid_rejection', ladder: { ok: true, outcome: { family: 'retry', reasonCode: 'change_of_mind' } } });
    expect(spine.recordDoorInspection(inspection(), plus(2), R3)).toEqual({ ok: true, kind: 'accepted' });
    expect(spine.consumeDoorPaidSignal(paiement(plus(3)), plus(3), R3)).toEqual({ ok: true, duplicate: false });
    expect(spine.escalateExpiredWindow(plus(16), R3)).toEqual({ ok: false, reason: 'door_already_paid' });
    expect(spine.confirmDropAndEmitEligibility('drop-1', plus(4), R3)).toMatchObject({ ok: true, duplicate: false });
    expect(spine.ledger.currentCustodian(CHAIN.package_id)).toBe('customer');
    expect(spine.ledger.verifyChain()).toEqual({ valid: true });
  });

  it('the same accord again is answered by what was recorded, writing nothing', () => {
    const spine = aSaPorte();
    expect(spine.recordDoorInspection(sonRefus, T0, R3)).toMatchObject({ ok: true });
    expect(spine.recordDoorInspection(inspection(), plus(2), R3)).toEqual({ ok: true, kind: 'accepted' });
    const lignes = spine.ledger.all().length;
    expect(spine.recordDoorInspection(inspection(), plus(3), R3)).toEqual({ ok: true, kind: 'accepted', duplicate: true });
    expect(spine.ledger.all().length).toBe(lignes);
  });

  it('the window already ended in her refusal: no accord reopens it', () => {
    const spine = aSaPorte();
    expect(spine.recordDoorInspection(sonRefus, T0, R3)).toMatchObject({ ok: true });
    expect(spine.escalateExpiredWindow(plus(16), R3)).toMatchObject({ ok: true, outcome: { family: 'return' } });
    expect(spine.recordDoorInspection(inspection(), plus(17), R3)).toEqual({ ok: false, reason: 'return_in_progress' });
  });

  it('control — rule 2 is judged as before: her accord after her refusal is refused by what was recorded', () => {
    const spine = aSaPorte();
    expect(spine.recordDoorInspection(sonRefus, T0, 2)).toMatchObject({ ok: true });
    expect(spine.recordDoorInspection(inspection(), plus(2), 2)).toEqual({ ok: false, reason: 'inspection_already_refused_buyer_risk' });
  });

  it('control — on a prepaid order, inside the same window, her code already hands it over', () => {
    const spine = aSaPorte('FULL_PREPAY');
    expect(spine.recordDoorInspection(sonRefus, T0, 2)).toMatchObject({ ok: true });
    expect(spine.confirmDropAndEmitEligibility('drop-1', plus(4), 2)).toMatchObject({ ok: true, duplicate: false });
  });
});
