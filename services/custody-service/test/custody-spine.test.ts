import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PICKUP_VERIFICATION_POLICY_V1 } from '../src/pickup-verification-policy.js';
import { CustodySpine } from '../src/custody-spine.js';

const T = '2026-07-10T12:00:00.000Z';
const SHA = 'a3f5c9d21e8b47061234567890abcdef1234567890abcdef1234567890abcdef';
const CHAIN = { order_id: 'order-e1-0001', task_id: 'task-e1-0001', package_id: 'pkg-e1-0001', correlation_id: 'corr-e1-0001' };
const allPass = Object.fromEntries(PICKUP_VERIFICATION_POLICY_V1.checks.map((c) => [c, true]));

const evidenceBundle = (over: Record<string, unknown> = {}) => ({
  taskId: CHAIN.task_id,
  packageId: CHAIN.package_id,
  custodySealId: 'seal-e1-0001',
  artifacts: [{ ref: 'media/drop-photo.jpg', sha256: SHA, mimeType: 'image/jpeg' }],
  capturedAt: T,
  ...over,
});

function freshSpine(): CustodySpine {
  const spine = new CustodySpine(CHAIN, 'sup-1');
  expect(spine.secrets.register('pickup_verification_code', CHAIN.order_id, 'pvc-4711')).toEqual({ ok: true });
  expect(spine.secrets.register('custody_seal', CHAIN.order_id, 'seal-e1-0001')).toEqual({ ok: true });
  expect(spine.secrets.register('buyer_drop_code', CHAIN.order_id, 'drop-9042')).toEqual({ ok: true });
  spine.establishSellerCustody(T);
  return spine;
}

function spineWithCourierCustody(): CustodySpine {
  const spine = freshSpine();
  const v = spine.verifyPickup({ orderId: CHAIN.order_id, riderId: 'r-1', checkResults: allPass, dwellSec: 150, evidenceBundleId: 'eb-1', custodySealId: 'seal-e1-0001' }, 'pvc-4711', T);
  if (v.kind !== 'accepted') throw new Error('setup verify');
  const c = spine.beginCustody({ riderId: 'r-1', verificationOrderId: CHAIN.order_id, custodySealId: 'seal-e1-0001', sealPhotoRefs: ['media/seal.jpg'], at: T });
  if (!c.ok) throw new Error('setup custody');
  return spine;
}

describe('custody spine — SE4.3 seal-after-verification, refuse closed everywhere', () => {
  it('happy pickup: verify (code consumed) → seal → custody begins; ledger chain verifies; one custodian', () => {
    const spine = spineWithCourierCustody();
    expect(spine.ledger.currentCustodian(CHAIN.package_id)).toBe('courier:r-1');
    expect(spine.ledger.verifyChain()).toEqual({ valid: true });
    const names = spine.allEvents().map((e) => e.name);
    expect(names).toContain('pickup.verification_recorded.v1');
    expect(names).toContain('pickup.custody_seal_registered.v1');
    expect(names).toContain('custody.transferred_to_courier.v1');
  });

  it('CUSTODY WITHOUT VERIFICATION refuses closed — the transition is not even reachable', () => {
    const spine = freshSpine();
    expect(spine.beginCustody({ riderId: 'r-1', verificationOrderId: CHAIN.order_id, custodySealId: 'seal-e1-0001', sealPhotoRefs: ['media/seal.jpg'], at: T }))
      .toEqual({ ok: false, reason: 'verification_not_accepted' });
    expect(spine.ledger.currentCustodian(CHAIN.package_id)).toBe('seller:sup-1');
  });

  it('a REFUSED verification emits faultClass=seller and custody NEVER begins', () => {
    const spine = freshSpine();
    const v = spine.verifyPickup({ orderId: CHAIN.order_id, riderId: 'r-1', checkResults: { ...allPass, damage: false }, dwellSec: 150, evidenceBundleId: 'eb-1' }, 'pvc-4711', T);
    expect(v.kind).toBe('refused');
    const fault = spine.allEvents().find((e) => e.name === 'protection.claim_opened.v1');
    expect(fault?.payload).toMatchObject({ faultClass: 'seller', failed_checks: ['damage'] });
    expect(spine.beginCustody({ riderId: 'r-1', verificationOrderId: CHAIN.order_id, custodySealId: 'seal-e1-0001', sealPhotoRefs: ['media/seal.jpg'], at: T }))
      .toEqual({ ok: false, reason: 'verification_not_accepted' });
  });

  /**
   * PICKUP-REFUS (founder, 2026-09-23) — Séra §6.1: « rider refuses custody,
   * buyer refunded (never fund-gated), order fails pre-round-trip ». The
   * refusal is the canon refused-course fact Shop+ refunds on — exactly once,
   * with the seller at fault and the failed checks named.
   */
  it('PICKUP-REFUS: a REFUSED pickup states the refused-course fact once — pickup refusal, seller fault, the failed checks', () => {
    const spine = freshSpine();
    spine.verifyPickup({ orderId: CHAIN.order_id, riderId: 'r-1', checkResults: { ...allPass, damage: false, qty: false }, dwellSec: 150, evidenceBundleId: 'eb-1' }, 'pvc-4711', T);
    const refused = spine.allEvents().filter((e) => e.name === 'delivery.refused.v1');
    expect(refused).toHaveLength(1);
    expect(refused[0]!.envelope.command_id).toBe(`pickup-refusal-${CHAIN.order_id}`);
    expect(refused[0]!.envelope.correlation_id).toBe(CHAIN.correlation_id);
    expect(refused[0]!.payload).toEqual({
      order_id: CHAIN.order_id,
      task_id: CHAIN.task_id,
      rejection: 'pickup_refusal',
      fault_class: 'seller',
      failed_checks: ['qty', 'damage'],
    });
    // FINAL (verifier MAJOR 1): every later check — any code, any answers,
    // even all-pass — answers the recorded refusal, and changes nothing.
    const eventsBefore = spine.allEvents().length;
    const ledgerBefore = spine.ledger.all().length;
    for (const [checks, code] of [[allPass, 'pvc-4711'], [{ ...allPass, qty: false }, 'not-the-code']] as const) {
      expect(spine.verifyPickup({ orderId: CHAIN.order_id, riderId: 'r-1', checkResults: checks, dwellSec: 150, evidenceBundleId: 'eb-2' }, code, T))
        .toMatchObject({ kind: 'refused', failedChecks: ['qty', 'damage'], faultSignal: { faultClass: 'seller' } });
    }
    expect(spine.allEvents()).toHaveLength(eventsBefore);
    expect(spine.ledger.all()).toHaveLength(ledgerBefore);
    expect(spine.allEvents().filter((e) => e.name === 'delivery.refused.v1')).toHaveLength(1);
  });

  it('PICKUP-REFUS: an ACCEPTED pickup states no refusal', () => {
    const spine = spineWithCourierCustody();
    expect(spine.allEvents().filter((e) => e.name === 'delivery.refused.v1')).toHaveLength(0);
  });

  it('SINGLE-USE SECRETS, all three: pickup-code replay, seal replay, and drop-code replay each REFUSED', () => {
    const spine = spineWithCourierCustody();
    // pickup code was consumed at verification — replay refused:
    expect(spine.verifyPickup({ orderId: CHAIN.order_id, riderId: 'r-1', checkResults: allPass, dwellSec: 150, evidenceBundleId: 'eb-1' }, 'pvc-4711', T))
      .toMatchObject({ kind: 'invalid', reason: 'pickup_code_refused', detail: 'secret_already_used' });
    // seal replay refused:
    expect(spine.secrets.consume('custody_seal', CHAIN.order_id, 'seal-e1-0001', T)).toEqual({ ok: false, reason: 'secret_already_used' });
    // drop code: consume via the happy path, then replay refused at the registry:
    spine.submitDeliveryEvidence(evidenceBundle(), 'server_confirmed', T);
    spine.decideValidation(T);
    expect(spine.confirmDropAndEmitEligibility('drop-9042', T)).toMatchObject({ ok: true, duplicate: false });
    expect(spine.secrets.consume('buyer_drop_code', CHAIN.order_id, 'drop-9042', T)).toEqual({ ok: false, reason: 'secret_already_used' });
  });

  it('WRONG PACKAGE (order-ref mismatch) and ACTOR SEPARATION (supplier as rider) each fail closed', () => {
    const spine = freshSpine();
    spine.verifyPickup({ orderId: CHAIN.order_id, riderId: 'r-1', checkResults: allPass, dwellSec: 150, evidenceBundleId: 'eb-1' }, 'pvc-4711', T);
    expect(spine.beginCustody({ riderId: 'r-1', verificationOrderId: 'order-OTHER', custodySealId: 'seal-e1-0001', sealPhotoRefs: ['x'], at: T }))
      .toEqual({ ok: false, reason: 'order_ref_mismatch' });
    expect(spine.beginCustody({ riderId: 'sup-1', verificationOrderId: CHAIN.order_id, custodySealId: 'seal-e1-0001', sealPhotoRefs: ['x'], at: T }))
      .toEqual({ ok: false, reason: 'actor_separation_supplier_is_rider' });
    expect(spine.ledger.currentCustodian(CHAIN.package_id)).toBe('seller:sup-1'); // nothing moved
  });

  it('⚠ FOUNDER OVERRIDE 2026-08-10 — a seal with NO PHOTO now begins custody', () => {
    /**
     * « terminate that sealing code and the sealing photo proof requirement …
     * photo capture is optional and only required when one the 3 answers is
     * non. » The `no_evidence_refs` guard that stood here is lifted for the
     * SEAL, and only for the seal.
     *
     * SE-I05 is untouched, and this test proves it in the same breath: the
     * verification must still be ACCEPTED first, and the seal must still be
     * registered — custody moves only when both are true.
     */
    const spine = freshSpine();
    // No verification yet ⇒ still refused closed, photo or no photo.
    expect(spine.beginCustody({ riderId: 'r-1', verificationOrderId: CHAIN.order_id, custodySealId: 'seal-e1-0001', sealPhotoRefs: [], at: T }))
      .toEqual({ ok: false, reason: 'verification_not_accepted' });
    expect(spine.ledger.currentCustodian(CHAIN.package_id)).toBe('seller:sup-1');

    spine.verifyPickup({ orderId: CHAIN.order_id, riderId: 'r-1', checkResults: allPass, dwellSec: 150, evidenceBundleId: 'eb-1' }, 'pvc-4711', T);
    const began = spine.beginCustody({ riderId: 'r-1', verificationOrderId: CHAIN.order_id, custodySealId: 'seal-e1-0001', sealPhotoRefs: [], at: T });
    expect(began.ok, JSON.stringify(began)).toBe(true);
    // …and the LEDGER, not the answer, says the rider holds it.
    expect(spine.ledger.currentCustodian(CHAIN.package_id)).toBe('courier:r-1');
  });

  it('⚠ …and the seal is still SINGLE-USE and still equality-bound', () => {
    // What the photo never protected, and what still does: the seal cannot be
    // spent twice, so a second course cannot ride the first one's seal.
    const spine = freshSpine();
    spine.verifyPickup({ orderId: CHAIN.order_id, riderId: 'r-1', checkResults: allPass, dwellSec: 150, evidenceBundleId: 'eb-1' }, 'pvc-4711', T);
    expect(spine.beginCustody({ riderId: 'r-1', verificationOrderId: CHAIN.order_id, custodySealId: 'seal-e1-0001', sealPhotoRefs: [], at: T }).ok).toBe(true);
    expect(spine.beginCustody({ riderId: 'r-1', verificationOrderId: CHAIN.order_id, custodySealId: 'seal-e1-0001', sealPhotoRefs: [], at: T }))
      .toEqual({ ok: false, reason: 'seal_already_used' });
  });
});

describe('delivery + SE5.3 — validation gates the drop code; eligibility exactly once', () => {
  it('OFFLINE evidence is queued = PENDING: no validation possible, custody untouched (never final offline)', () => {
    const spine = spineWithCourierCustody();
    const submitted = spine.submitDeliveryEvidence(evidenceBundle(), 'queued_offline', T);
    expect(submitted).toEqual({ ok: true, pending: true });
    expect(spine.hasPendingOfflineEvidence()).toBe(true);
    expect(spine.decideValidation(T)).toEqual({ ok: false, reason: 'validation_before_evidence' });
    expect(spine.confirmDropAndEmitEligibility('drop-9042', T)).toEqual({ ok: false, reason: 'not_validated' });
    expect(spine.ledger.currentCustodian(CHAIN.package_id)).toBe('courier:r-1');
  });

  it('⚠ PORTE-SANS-PHOTO — a photo-less bundle VALIDATES, and the verdict rests on the buyer’s code, never on GPS', () => {
    /**
     * FOUNDER RULING (2026-08-10): « for the door photo I want it gone ».
     *
     * SE-I07 (Spec l.39) is what governs, and it is UNCHANGED: « Location is
     * supporting evidence, not proof. No verdict rests solely on GPS. » The
     * retired code read `gpsOnly = artifacts.length === 0` — it EQUATED « no
     * photo » with « GPS only », which is an interpretation the spec text
     * never made.
     *
     * So this test now pins the invariant properly, in two halves: the photo
     * is not what validates, and THE BUYER'S CODE IS STILL WHAT RELEASES.
     */
    const spine = spineWithCourierCustody();
    spine.submitDeliveryEvidence(evidenceBundle({ artifacts: [], coarseLocation: 'zone:Gounghin' }), 'server_confirmed', T);
    const decided = spine.decideValidation(T);
    expect(decided.ok && decided.decision.result).toBe('validated');
    if (!decided.ok) return;
    expect(decided.decision.reasons).toEqual([]);
    // Still no public event at the decision — the ONE delivery.validated.v1
    // is the eligibility signal AFTER the drop code, never here.
    expect(decided.event).toBeNull();
    expect(spine.allEvents().filter((e) => e.name === 'delivery.validated.v1')).toHaveLength(0);

    // ⚠ THE HALF THAT CARRIES SE-I07 NOW. A validated decision releases
    // NOTHING on its own: a wrong code is refused, the package stays with the
    // courier, and no eligibility signal exists.
    expect(spine.confirmDropAndEmitEligibility('pas-le-bon-code', T)).toEqual({ ok: false, reason: 'drop_code_refused' });
    expect(spine.ledger.currentCustodian(CHAIN.package_id)).toBe('courier:r-1');
    expect(spine.allEvents().filter((e) => e.name === 'delivery.validated.v1')).toHaveLength(0);

    // …and the BUYER's own code is what moves it, photo or no photo.
    const done = spine.confirmDropAndEmitEligibility('drop-9042', T);
    expect(done.ok, JSON.stringify(done)).toBe(true);
    expect(spine.ledger.currentCustodian(CHAIN.package_id)).toBe('customer');
    expect(spine.allEvents().filter((e) => e.name === 'delivery.validated.v1')).toHaveLength(1);
  });

  it('⚠ the REJECTION path is now DORMANT, and its guard is what still holds', () => {
    /**
     * ⚠ THIS TEST LOST ITS SUBJECT, AND IS NOT DELETED FOR IT.
     *
     * `resolveHoldAsRejected` requires `decision.result === 'review_hold'`, and
     * after PORTE-SANS-PHOTO the artifact count was the ONLY producer of
     * `review_hold` in the whole service. So the rejection path — and
     * `delivery.refused.v1` with it — is unreachable from any live flow today.
     *
     * That is a REAL loss of coverage and it is named here rather than left to
     * be discovered: E2's failure-complete work (the refusal ladder, ops
     * rejection) is what re-opens it, and when a second `review_hold` producer
     * lands, THIS test must be re-seeded from it and its original assertions
     * restored — `delivery.refused.v1` emitted, the drop refused, zero
     * `delivery.validated.v1`.
     *
     * What is still live and still asserted: the GUARD. A validated decision
     * can never be flipped into a rejection, which is the property that stops
     * a released delivery being retro-actively refused.
     */
    const spine = spineWithCourierCustody();
    spine.submitDeliveryEvidence(evidenceBundle({ artifacts: [], coarseLocation: 'zone:Gounghin' }), 'server_confirmed', T);
    expect(spine.decideValidation(T).ok).toBe(true);
    expect(spine.resolveHoldAsRejected(['damaged_on_arrival_claim'], T))
      .toEqual({ ok: false, reason: 'unknown_transition' });
    // …and with no decision at all, likewise closed.
    const spine2 = spineWithCourierCustody();
    expect(spine2.resolveHoldAsRejected(['x'], T)).toEqual({ ok: false, reason: 'unknown_transition' });
    /**
     * ⚠ THE DORMANCY IS ASSERTED BY BEHAVIOUR, NOT BY GREPPING FOR A QUOTE.
     *
     * The first cut of this counted `/'review_hold'/g` in the source and
     * expected 1. A verifier broke it in one line: a live producer written
     * `const HOLD = "review_hold" as const` — double quotes — put the
     * rejection path back in service with all 218 tests green. A test that a
     * change of quote style defeats is not protecting anything, and its
     * natural repair (bump the number) disarms it permanently.
     *
     * So the question is asked of the SPINE, not of its text: across every
     * bundle shape a real delivery can present — no artifacts, one, several —
     * does any of them still produce a hold? The day one does, this fails and
     * the test above must be restored to its original assertions.
     */
    const shapes: readonly { readonly name: string; readonly artifacts: readonly unknown[] }[] = [
      { name: 'no artifact (the door, since PORTE-SANS-PHOTO)', artifacts: [] },
      { name: 'one artifact', artifacts: [{ ref: 'media/a.jpg', sha256: SHA, mimeType: 'image/jpeg' }] },
      { name: 'several artifacts', artifacts: [
        { ref: 'media/a.jpg', sha256: SHA, mimeType: 'image/jpeg' },
        { ref: 'media/b.jpg', sha256: SHA, mimeType: 'image/jpeg' },
      ] },
    ];
    for (const shape of shapes) {
      const s = spineWithCourierCustody();
      s.submitDeliveryEvidence(evidenceBundle({ artifacts: shape.artifacts }), 'server_confirmed', T);
      const d = s.decideValidation(T);
      expect(d.ok && d.decision.result, `${shape.name} must not produce a hold while the path is dormant`).toBe('validated');
      expect(s.resolveHoldAsRejected(['x'], T), shape.name).toEqual({ ok: false, reason: 'unknown_transition' });
    }
  });

  it('happy validation: exactly ONE delivery.validated.v1 exists per order — the eligibility signal, after the drop code', () => {
    const spine = spineWithCourierCustody();
    spine.submitDeliveryEvidence(evidenceBundle(), 'server_confirmed', T);
    const decided = spine.decideValidation(T);
    expect(decided.ok && decided.decision.result).toBe('validated');
    if (!decided.ok) return;
    expect(decided.event).toBeNull(); // no public event at decision time
    // Wrong drop code → refused, custody stays with the courier:
    expect(spine.confirmDropAndEmitEligibility('drop-WRONG', T)).toEqual({ ok: false, reason: 'drop_code_refused' });
    expect(spine.ledger.currentCustodian(CHAIN.package_id)).toBe('courier:r-1');
    // Right code → custody→customer + the ONE eligibility signal:
    const confirmed = spine.confirmDropAndEmitEligibility('drop-9042', T);
    expect(confirmed).toMatchObject({ ok: true, duplicate: false });
    expect(spine.ledger.currentCustodian(CHAIN.package_id)).toBe('customer');
    const validatedEvents = spine.allEvents().filter((e) => e.name === 'delivery.validated.v1');
    expect(validatedEvents).toHaveLength(1);
    expect(validatedEvents[0]!.payload).toMatchObject({
      order_id: CHAIN.order_id, task_id: CHAIN.task_id, validation_id: `val-${CHAIN.order_id}`, settlement_eligibility: true,
    });
    // No amount-like field rides the signal (SE-I09):
    expect(Object.keys(validatedEvents[0]!.payload).join(',')).not.toMatch(/amount|fcfa|net|fee/i);
  });

  it('ELIGIBILITY EXACTLY ONCE: duplicate and replayed confirmations absorb — no second signal, ledger chain intact', () => {
    const spine = spineWithCourierCustody();
    spine.submitDeliveryEvidence(evidenceBundle(), 'server_confirmed', T);
    spine.decideValidation(T);
    spine.confirmDropAndEmitEligibility('drop-9042', T);
    for (let i = 0; i < 3; i += 1) {
      expect(spine.confirmDropAndEmitEligibility('drop-9042', T)).toEqual({ ok: true, duplicate: true, events: [] });
    }
    expect(spine.allEvents().filter((e) => e.name === 'delivery.validated.v1')).toHaveLength(1);
    expect(spine.ledger.verifyChain()).toEqual({ valid: true });
  });
});

describe('WO-2.1 finding ① — evidence-to-chain binding (SE-I11: evidence supports THIS delivery only)', () => {
  it('a FOREIGN packageId is refused closed: no ledger entry, no event, no decision', () => {
    const spine = spineWithCourierCustody();
    const eventsBefore = spine.allEvents().length;
    const ledgerBefore = spine.ledger.all().length;
    expect(spine.submitDeliveryEvidence(evidenceBundle({ packageId: 'pkg-FOREIGN' }), 'server_confirmed', T))
      .toEqual({ ok: false, reason: 'evidence_chain_mismatch' });
    expect(spine.allEvents().length).toBe(eventsBefore);
    expect(spine.ledger.all().length).toBe(ledgerBefore);
    expect(spine.decideValidation(T)).toEqual({ ok: false, reason: 'validation_before_evidence' });
  });

  it('a FOREIGN taskId is refused closed with the same chain-mismatch reason', () => {
    const spine = spineWithCourierCustody();
    expect(spine.submitDeliveryEvidence(evidenceBundle({ taskId: 'task-FOREIGN' }), 'server_confirmed', T))
      .toEqual({ ok: false, reason: 'evidence_chain_mismatch' });
    expect(spine.decideValidation(T)).toEqual({ ok: false, reason: 'validation_before_evidence' });
  });

  it('a FOREIGN seal — valid shape, wrong seal — is refused: only the seal REGISTERED at beginCustody binds', () => {
    const spine = spineWithCourierCustody();
    expect(spine.submitDeliveryEvidence(evidenceBundle({ custodySealId: 'seal-FOREIGN' }), 'server_confirmed', T))
      .toEqual({ ok: false, reason: 'evidence_seal_mismatch' });
    expect(spine.confirmDropAndEmitEligibility('drop-9042', T)).toEqual({ ok: false, reason: 'not_validated' });
    expect(spine.allEvents().filter((e) => e.name === 'delivery.validated.v1')).toHaveLength(0);
  });

  it('a bundle MISSING its binding field never reaches the binder — the strict schema refuses it first', () => {
    const spine = spineWithCourierCustody();
    const { custodySealId: _dropped, ...unbound } = evidenceBundle();
    expect(spine.submitDeliveryEvidence(unbound, 'server_confirmed', T))
      .toEqual({ ok: false, reason: 'evidence_not_canonical' });
    expect(spine.decideValidation(T)).toEqual({ ok: false, reason: 'validation_before_evidence' });
  });

  it('the BOUND bundle still validates and completes — binding refuses foreigners, not the delivery', () => {
    const spine = spineWithCourierCustody();
    expect(spine.submitDeliveryEvidence(evidenceBundle(), 'server_confirmed', T)).toMatchObject({ ok: true, pending: false });
    const decided = spine.decideValidation(T);
    expect(decided.ok && decided.decision.result).toBe('validated');
    expect(spine.confirmDropAndEmitEligibility('drop-9042', T)).toMatchObject({ ok: true, duplicate: false });
  });
});

describe('WO-2.1 finding ③ — the registry door refuses re-arming (the WO-1.3 re-arm attack, replayed)', () => {
  it('register → consume → RE-REGISTER is refused at the door with secret_already_used — one layer earlier than WO-1.3', () => {
    const spine = spineWithCourierCustody();
    // At WO-1.3 this register() silently re-armed the consumed seal and the
    // attack died only at the spine (custody already with courier). Now it
    // dies HERE, at the registry door:
    expect(spine.secrets.register('custody_seal', CHAIN.order_id, 'seal-REARMED'))
      .toEqual({ ok: false, reason: 'secret_already_used' });
    // And the presented re-armed value still cannot consume:
    expect(spine.secrets.consume('custody_seal', CHAIN.order_id, 'seal-REARMED', T))
      .toEqual({ ok: false, reason: 'secret_already_used' });
    // Same for the drop code after the happy path spends it:
    spine.submitDeliveryEvidence(evidenceBundle(), 'server_confirmed', T);
    spine.decideValidation(T);
    spine.confirmDropAndEmitEligibility('drop-9042', T);
    expect(spine.secrets.register('buyer_drop_code', CHAIN.order_id, 'drop-REARMED'))
      .toEqual({ ok: false, reason: 'secret_already_used' });
  });

  it('an UNCONSUMED secret may still be (re)registered — the door blocks spent secrets, not arming', () => {
    const spine = freshSpine();
    expect(spine.secrets.register('custody_seal', CHAIN.order_id, 'seal-rotated')).toEqual({ ok: true });
  });
});

describe('the buyer\'s code locks after five wrong tries — the count lives in the replayed spine', () => {
  function atTheDoor(): CustodySpine {
    const spine = spineWithCourierCustody();
    spine.submitDeliveryEvidence(evidenceBundle(), 'server_confirmed', T);
    const decided = spine.decideValidation(T);
    if (!decided.ok) throw new Error('setup decide');
    return spine;
  }
  const lockAlerts = (spine: CustodySpine) =>
    spine.allEvents().filter((e) => e.name === 'reconciliation.alert.v1' && (e.payload as Record<string, unknown>)['scenario'] === 'drop_code_locked');

  it('only a real mismatch counts; the fifth answers drop_code_locked with ONE alert carrying no code', () => {
    const spine = atTheDoor();
    for (let i = 1; i <= 4; i += 1) {
      expect(spine.confirmDropAndEmitEligibility(`faux-${i}`, T)).toEqual({ ok: false, reason: 'drop_code_refused' });
      expect(spine.dropCodeLock().locked).toBe(false);
    }
    expect(spine.confirmDropAndEmitEligibility('faux-5', T)).toEqual({ ok: false, reason: 'drop_code_locked' });
    expect(spine.dropCodeLock()).toEqual({ locked: true, since: T });
    const alerts = lockAlerts(spine);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.payload).toEqual({ scenario: 'drop_code_locked', order_id: CHAIN.order_id, refusals: 5 });
    expect(JSON.stringify(alerts)).not.toContain('drop-9042');
    expect(spine.ledger.currentCustodian(CHAIN.package_id)).toBe('courier:r-1');
  });

  it('a code that has not arrived never counts', () => {
    const spine = new CustodySpine(CHAIN, 'sup-1');
    expect(spine.secrets.register('pickup_verification_code', CHAIN.order_id, 'pvc-4711')).toEqual({ ok: true });
    expect(spine.secrets.register('custody_seal', CHAIN.order_id, 'seal-e1-0001')).toEqual({ ok: true });
    spine.establishSellerCustody(T);
    const v = spine.verifyPickup({ orderId: CHAIN.order_id, riderId: 'r-1', checkResults: allPass, dwellSec: 150, evidenceBundleId: 'eb-1', custodySealId: 'seal-e1-0001' }, 'pvc-4711', T);
    if (v.kind !== 'accepted') throw new Error('setup verify');
    spine.beginCustody({ riderId: 'r-1', verificationOrderId: CHAIN.order_id, custodySealId: 'seal-e1-0001', sealPhotoRefs: [], at: T });
    spine.submitDeliveryEvidence(evidenceBundle(), 'server_confirmed', T);
    spine.decideValidation(T);
    for (let i = 1; i <= 6; i += 1) expect(spine.confirmDropAndEmitEligibility('drop-9042', T)).toEqual({ ok: false, reason: 'drop_code_not_yet' });
    expect(spine.dropCodeLock().locked).toBe(false);
    expect(lockAlerts(spine)).toHaveLength(0);
  });

  it('the unlock resets the count, a re-arm does not; each lock cycle its own alert', () => {
    const spine = atTheDoor();
    for (let i = 1; i <= 4; i += 1) spine.confirmDropAndEmitEligibility(`faux-${i}`, T);
    expect(spine.secrets.register('buyer_drop_code', CHAIN.order_id, 'drop-9042')).toEqual({ ok: true });
    expect(spine.confirmDropAndEmitEligibility('faux-5', T)).toEqual({ ok: false, reason: 'drop_code_locked' });
    expect(spine.unlockDropCode()).toBe(true);
    expect(spine.dropCodeLock()).toEqual({ locked: false, since: null });
    expect(spine.unlockDropCode()).toBe(false);
    for (let i = 1; i <= 4; i += 1) expect(spine.confirmDropAndEmitEligibility(`autre-${i}`, T)).toEqual({ ok: false, reason: 'drop_code_refused' });
    expect(spine.confirmDropAndEmitEligibility('autre-5', T)).toEqual({ ok: false, reason: 'drop_code_locked' });
    const alerts = lockAlerts(spine);
    expect(alerts).toHaveLength(2);
    expect(new Set(alerts.map((a) => a.envelope.command_id)).size).toBe(2);
  });

  it('REPLAY SAFETY: an old file with seven mismatches then the right code still delivers in the spine (the lock refusal lives at the door, not here), and a delivered file is never locked', () => {
    const spine = atTheDoor();
    for (let i = 1; i <= 7; i += 1) spine.confirmDropAndEmitEligibility(`ancien-${i}`, T);
    expect(spine.confirmDropAndEmitEligibility('drop-9042', T)).toMatchObject({ ok: true, duplicate: false });
    expect(spine.ledger.currentCustodian(CHAIN.package_id)).toBe('customer');
    expect(spine.ledger.verifyChain()).toEqual({ valid: true });
    expect(spine.dropCodeLock().locked).toBe(false);
    expect(lockAlerts(spine)).toHaveLength(1);
  });
});

describe('« Le coursier ne revient pas » — the founder cancels an accepted pickup check that no courier sealed', () => {
  const check = (spine: CustodySpine, riderId: string, code: string) =>
    spine.verifyPickup({ orderId: CHAIN.order_id, riderId, checkResults: allPass, dwellSec: 150, evidenceBundleId: `eb-${riderId}` }, code, T);
  const seal = (spine: CustodySpine, riderId: string) =>
    spine.beginCustody({ riderId, verificationOrderId: CHAIN.order_id, custodySealId: 'seal-e1-0001', sealPhotoRefs: [], at: T });

  it('cancelled: the ledger keeps the cancel as its own entry, the spent code never matches again, a new code is armed, and the next check is attempt 2 with its own event', () => {
    const spine = freshSpine();
    expect(check(spine, 'r-1', 'pvc-4711').kind).toBe('accepted');
    expect(spine.secrets.register('pickup_verification_code', CHAIN.order_id, 'pvc-new')).toEqual({ ok: false, reason: 'secret_already_used' });
    expect(spine.voidPickupVerification(T)).toEqual({ ok: true });
    expect(spine.ledger.all().map((e) => [e.kind, e.payload['result'], e.payload['attempt']])).toEqual([
      ['custody_transition', undefined, undefined],
      ['pickup_verification', 'accepted', 1],
      ['pickup_verification', 'voided', 1],
    ]);
    expect(spine.ledger.verifyChain()).toEqual({ valid: true });
    // Nothing changed hands, and the cancel emits nothing.
    expect(spine.ledger.currentCustodian(CHAIN.package_id)).toBe('seller:sup-1');
    expect(spine.allEvents().filter((e) => e.name === 'pickup.verification_recorded.v1')).toHaveLength(1);
    // The cancelled check no longer opens the seal, for anyone.
    expect(seal(spine, 'r-1')).toEqual({ ok: false, reason: 'verification_not_accepted' });
    // The spent code finds nothing; a new code is armed and checked by another rider.
    expect(check(spine, 'r-1', 'pvc-4711')).toMatchObject({ kind: 'invalid', reason: 'pickup_code_not_yet' });
    expect(spine.secrets.register('pickup_verification_code', CHAIN.order_id, 'pvc-new')).toEqual({ ok: true });
    expect(check(spine, 'r-1', 'pvc-4711')).toMatchObject({ kind: 'invalid', reason: 'pickup_code_refused' });
    expect(check(spine, 'r-2', 'pvc-new').kind).toBe('accepted');
    expect(spine.allEvents().filter((e) => e.name === 'pickup.verification_recorded.v1').map((e) => [e.envelope.command_id, e.payload['attempt']])).toEqual([
      [`verify-${CHAIN.order_id}-a1`, 1],
      [`verify-${CHAIN.order_id}-a2`, 2],
    ]);
    expect(seal(spine, 'r-2')).toMatchObject({ ok: true });
    expect(spine.ledger.currentCustodian(CHAIN.package_id)).toBe('courier:r-2');
  });

  it('refused with its reason and nothing written: no accepted check, or custody already begun', () => {
    const avant = freshSpine();
    expect(avant.pickupVoidRefusal()).toBe('verification_not_accepted');
    expect(avant.voidPickupVerification(T)).toEqual({ ok: false, reason: 'verification_not_accepted' });
    expect(avant.ledger.all()).toHaveLength(1);

    const scellee = spineWithCourierCustody();
    const n = scellee.ledger.all().length;
    expect(scellee.pickupVoidRefusal()).toBe('custody_begun');
    expect(scellee.voidPickupVerification(T)).toEqual({ ok: false, reason: 'custody_begun' });
    expect(scellee.ledger.all()).toHaveLength(n);
    expect(scellee.ledger.currentCustodian(CHAIN.package_id)).toBe('courier:r-1');
  });
});
