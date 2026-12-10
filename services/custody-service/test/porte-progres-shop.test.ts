import { describe, expect, it } from 'vitest';
import { ENREGISTREMENTS, refusDuSubstitut } from '@platform/recorded-answers';
import { CommerceEligibilityConsumerMock } from '../mocks/commerce-eligibility-consumer-mock.js';
import { PICKUP_VERIFICATION_POLICY_V1 } from '../src/pickup-verification-policy.js';
import { CustodySpine } from '../src/custody-spine.js';

/**
 * THE SHOP+ STAND-IN ANSWERS LIKE SHOP+'S DOOR. Séra sends its delivery mark
 * to Shop+'s POST /fulfillment/progress. The stand-in custody's tests send it
 * to must answer what that door answers — the same checks in the same order,
 * the same status and body — or a test can pass on an answer the real door
 * never gives:
 *   · no credential → 401; Boutik+'s credential → 403 wrong_writer;
 *   · the door's own field checks first (order, result, eligibility, a
 *     supplier named) → 400; then the canon shape, one field more → 400
 *     naming the field;
 *   · an order Shop+ does not know → 404; another order's correlation → 409;
 *   · anything that is not the delivery mark (another of Séra's events, the
 *     mark under another name, not an event) → 400, no field named;
 *   · the same mark again, or a new mark for an order already recorded →
 *     200 duplicate (Shop+'s ledger replays); a refunded order → 409, and a
 *     mark recorded before the refund still answers duplicate;
 *   · otherwise 200 recorded, with the two lines Shop+ copies from the quote.
 * Then every answer it gave is checked against the answers Shop+'s own suite
 * recorded for that door: an answer outside them is one nobody proved.
 */

const T = '2026-07-10T12:00:00.000Z';
const SHA = 'a3f5c9d21e8b47061234567890abcdef1234567890abcdef1234567890abcdef';
const CHAIN = { order_id: 'order-e1-0001', task_id: 'task-e1-0001', package_id: 'pkg-e1-0001', correlation_id: 'corr-e1-0001' };
const allPass = Object.fromEntries(PICKUP_VERIFICATION_POLICY_V1.checks.map((c) => [c, true]));

/** Séra's own events through the delivery mark, from the real spine, not written by hand. */
function evenements(): Array<Record<string, unknown>> {
  const spine = new CustodySpine(CHAIN, 'sup-1');
  expect(spine.secrets.register('pickup_verification_code', CHAIN.order_id, 'pvc-4711')).toEqual({ ok: true });
  expect(spine.secrets.register('custody_seal', CHAIN.order_id, 'seal-e1-0001')).toEqual({ ok: true });
  expect(spine.secrets.register('buyer_drop_code', CHAIN.order_id, 'drop-9042')).toEqual({ ok: true });
  spine.establishSellerCustody(T);
  spine.verifyPickup({ orderId: CHAIN.order_id, riderId: 'r-1', checkResults: allPass, dwellSec: 150, evidenceBundleId: 'eb-1', custodySealId: 'seal-e1-0001' }, 'pvc-4711', T);
  spine.beginCustody({ riderId: 'r-1', verificationOrderId: CHAIN.order_id, custodySealId: 'seal-e1-0001', sealPhotoRefs: ['media/seal.jpg'], at: T });
  spine.submitDeliveryEvidence({ taskId: CHAIN.task_id, packageId: CHAIN.package_id, custodySealId: 'seal-e1-0001', artifacts: [{ ref: 'media/drop.jpg', sha256: SHA, mimeType: 'image/jpeg' }], capturedAt: T }, 'server_confirmed', T);
  spine.decideValidation(T);
  spine.confirmDropAndEmitEligibility('drop-9042', T);
  return JSON.parse(JSON.stringify(spine.allEvents())) as Array<Record<string, unknown>>;
}
function evenement(name: string): Record<string, unknown> {
  const e = evenements().find((x) => x['name'] === name);
  expect(e, name).toBeDefined();
  return e!;
}
const marque = () => evenement('delivery.validated.v1');
const avecCharge = (e: Record<string, unknown>, charge: Record<string, unknown>) => ({ ...e, payload: charge });
const charge = (e: Record<string, unknown>) => e['payload'] as Record<string, unknown>;
const enveloppe = (e: Record<string, unknown>) => e['envelope'] as Record<string, unknown>;

/** Every answer the stand-in gave, for the check against the recording. */
const donnees: Array<{ cas: string; status: number; json: unknown }> = [];
function porte(mock: CommerceEligibilityConsumerMock, cas: string, raw: unknown, writer: 'sera' | 'boutik' | null) {
  const r = mock.porte(raw, writer);
  donnees.push({ cas, status: r.status, json: r.json });
  return r;
}
function connu(): CommerceEligibilityConsumerMock {
  const mock = new CommerceEligibilityConsumerMock();
  mock.connaitre(CHAIN.order_id, CHAIN.correlation_id);
  return mock;
}

describe("the Shop+ stand-in answers Séra's delivery mark the way Shop+'s door does", () => {
  it('no credential → 401; Boutik+\'s credential → 403 wrong_writer; nothing recorded', () => {
    const mock = connu();
    const e = marque();
    expect(porte(mock, 'no credential', e, null)).toEqual({ status: 401, json: { error: 'unauthorized' } });
    expect(porte(mock, "Boutik+'s credential", e, 'boutik')).toEqual({ status: 403, json: { ok: false, reason: 'wrong_writer' } });
    expect(mock.eligibleCount(CHAIN.order_id)).toBe(0);
  });

  it("the door's own field checks come first: no supplier, an empty supplier, not validated → 400, no field named", () => {
    const mock = connu();
    const e = marque();
    const { supplier_ref: _sansFournisseur, ...sansFournisseur } = charge(e);
    expect(porte(mock, 'no supplier', avecCharge(e, sansFournisseur), 'sera')).toEqual({ status: 400, json: { ok: false, reason: 'event_not_canonical' } });
    expect(porte(mock, 'an empty supplier', avecCharge(e, { ...charge(e), supplier_ref: '' }), 'sera')).toEqual({ status: 400, json: { ok: false, reason: 'event_not_canonical' } });
    expect(porte(mock, 'not validated', avecCharge(e, { ...charge(e), result: 'review_hold', settlement_eligibility: false }), 'sera')).toEqual({ status: 400, json: { ok: false, reason: 'event_not_canonical' } });
    expect(porte(mock, 'not an event', { garbage: true }, 'sera')).toEqual({ status: 400, json: { ok: false, reason: 'event_not_canonical' } });
    expect(mock.eligibleCount(CHAIN.order_id)).toBe(0);
  });

  it("anything that is not the delivery mark → 400, no field named: another of Séra's events, the mark under another name", () => {
    const mock = connu();
    const scelle = evenement('pickup.custody_seal_registered.v1');
    expect(porte(mock, "another of Séra's events", scelle, 'sera')).toEqual({ status: 400, json: { ok: false, reason: 'event_not_canonical' } });
    expect(porte(mock, 'the mark under another name', { ...marque(), name: 'payout.paid.v1' }, 'sera'))
      .toEqual({ status: 400, json: { ok: false, reason: 'event_not_canonical' } });
    expect(mock.eligibleCount(CHAIN.order_id)).toBe(0);
  });

  it('then the canon shape: one field more → 400 naming that field', () => {
    const mock = connu();
    const e = marque();
    expect(porte(mock, 'one field more', avecCharge(e, { ...charge(e), champ_en_trop: 'x' }), 'sera'))
      .toEqual({ status: 400, json: { ok: false, reason: 'event_not_canonical', field: 'payload.champ_en_trop' } });
    expect(mock.eligibleCount(CHAIN.order_id)).toBe(0);
  });

  it('an order Shop+ does not know → 404 unknown_order; another order\'s correlation → 409 wrong_correlation', () => {
    const e = marque();
    expect(porte(new CommerceEligibilityConsumerMock(), 'unknown order', e, 'sera')).toEqual({ status: 404, json: { ok: false, reason: 'unknown_order' } });
    const mock = new CommerceEligibilityConsumerMock();
    mock.connaitre(CHAIN.order_id, 'corr-another-order');
    expect(porte(mock, 'wrong correlation', e, 'sera')).toEqual({ status: 409, json: { ok: false, reason: 'wrong_correlation' } });
    expect(mock.eligibleCount(CHAIN.order_id)).toBe(0);
  });

  it('a known order → 200 recorded with the two lines; the same mark again → 200 duplicate, still one', () => {
    const mock = connu();
    const e = marque();
    expect(porte(mock, 'recorded', e, 'sera')).toEqual({ status: 200, json: { ok: true, status: 'recorded', obligations: 2 } });
    for (let i = 0; i < 3; i += 1) {
      expect(porte(mock, 'duplicate', e, 'sera')).toEqual({ status: 200, json: { ok: true, status: 'duplicate' } });
    }
    expect(mock.eligibleCount(CHAIN.order_id)).toBe(1);
  });

  it('a refunded order → 409 eligibility_after_refund; a mark recorded before the refund still answers duplicate', () => {
    const e = marque();
    const rembourse = connu();
    rembourse.rembourser(CHAIN.order_id);
    expect(porte(rembourse, 'after a refund', e, 'sera')).toEqual({ status: 409, json: { ok: false, reason: 'eligibility_after_refund' } });
    expect(porte(rembourse, 'after a refund, again', e, 'sera')).toEqual({ status: 409, json: { ok: false, reason: 'eligibility_after_refund' } });
    expect(rembourse.eligibleCount(CHAIN.order_id)).toBe(0);

    const avant = connu();
    expect(porte(avant, 'recorded', e, 'sera').status).toBe(200);
    avant.rembourser(CHAIN.order_id);
    expect(porte(avant, 'duplicate after a refund', e, 'sera')).toEqual({ status: 200, json: { ok: true, status: 'duplicate' } });
    const autre = { ...e, envelope: { ...enveloppe(e), command_id: `${String(enveloppe(e)['command_id'])}-2` } };
    expect(porte(avant, 'a new mark for an order already recorded', autre, 'sera')).toEqual({ status: 200, json: { ok: true, status: 'duplicate' } });
    expect(avant.eligibleCount(CHAIN.order_id)).toBe(1);
  });

  it('the in-process consumer refuses what the door refuses: no supplier, one field more', () => {
    const e = marque();
    const { supplier_ref: _sansFournisseur, ...sansFournisseur } = charge(e);
    expect(new CommerceEligibilityConsumerMock().consumeEligibilitySignal(avecCharge(e, sansFournisseur)))
      .toEqual({ accepted: false, reason: 'event_not_canonical' });
    expect(new CommerceEligibilityConsumerMock().consumeEligibilitySignal(avecCharge(e, { ...charge(e), champ_en_trop: 'x' })))
      .toEqual({ accepted: false, reason: 'event_not_canonical' });
  });

  it('it never gives an answer the real door cannot give: each is one of the door\'s own', () => {
    expect(donnees.length).toBeGreaterThan(10);
    // The door refuses with 400 before its order spine could name these, and it
    // holds no quote bytes a stand-in could find unreadable.
    const jamais = new Set(['supplier_ref_missing', 'not_a_platform_event', 'unexpected_event_name', 'stored_quote_unreadable']);
    const siennes: Record<number, readonly string[]> = {
      200: ['recorded', 'duplicate'],
      400: ['event_not_canonical'],
      403: ['wrong_writer'],
      404: ['unknown_order'],
      409: ['eligibility_after_refund', 'wrong_correlation', 'out_of_order', 'eligibility_before_funded_legs'],
    };
    const horsPorte = donnees.filter((d) => {
      const j = d.json as Record<string, unknown>;
      const mot = String(j['reason'] ?? j['status'] ?? j['error']);
      if (jamais.has(mot)) return true;
      if (d.status === 401) return JSON.stringify(j) !== JSON.stringify({ error: 'unauthorized' });
      return !(siennes[d.status] ?? []).includes(mot);
    }).map((d) => `${d.cas}: ${d.status} ${JSON.stringify(d.json)}`);
    expect(horsPorte).toEqual([]);
  });

  it("every answer it gave is one Shop+'s door was recorded giving", () => {
    expect(donnees.length).toBeGreaterThan(10);
    const refus = donnees
      .map((d) => ({ ...d, pourquoi: refusDuSubstitut(ENREGISTREMENTS, 'POST', '/fulfillment/progress', d.status, d.json) }))
      .filter((d) => d.pourquoi !== null)
      .map((d) => `${d.cas}: ${d.status} ${JSON.stringify(d.json)} — ${d.pourquoi}`);
    expect(refus).toEqual([]);
  });
});
