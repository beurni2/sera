import { afterEach, describe, expect, it } from 'vitest';
import { FundingMessageV1Schema, ReadinessMessageV1Schema } from '@platform/contracts';
import { MockShopPlusFunding } from '../src/mocks/shopplus-funding-mock';
import { MockBoutikReadiness } from '../src/mocks/boutik-readiness-mock';
import { banc, intake, ops, stockes, LOC, SUPPLIER, T, WIN, type Banc, type Json } from './banc-deux';

/**
 * ═══ THE TWO PRODUCER STAND-INS SPEAK EVERY FORM THE CANON ALLOWS ═══
 *
 * Execution Contract §3: « A mock is not trustworthy until it misbehaves like
 * the real service … both the live producer and the mock MUST pass the same
 * conformance suite. » The canon messages (`FundingMessageV1`,
 * `ReadinessMessageV1`) allow: funded or cancelled, each alone or naming its
 * package; ready with or without the supplier's reference. A stand-in that
 * can only say « funded, alone » lets every test that uses it skip the
 * cancel, the package and the stall's reference.
 *
 * The yardstick: every form a stand-in emits is posted, in its plan's order,
 * to the REAL Worker's intake doors, each is accepted, and its effect is
 * asked of the stored facts — never of the answer alone.
 */

let ouverts: Banc[] = [];
afterEach(async () => {
  await Promise.all(ouverts.map((b) => b.fermer()));
  ouverts = [];
});

const SHA = 'a3f5c9d21e8b47061234567890abcdef1234567890abcdef1234567890abcdef';
const T2 = '2026-12-03T10:00:00.000Z';
const confirmation = (orderId: string) => ({
  orderId, photoRef: { ref: `media/${orderId}.jpg`, sha256: SHA, mimeType: 'image/jpeg' }, readinessChallenge: `ch-${orderId}`,
  qty: 1, variant: 'taille unique', availableConfirmed: true, at: T,
});

describe('the producer stand-ins against the canon and the real intake doors', () => {
  it('Shop+\'s stand-in says funded and cancelled, alone and in a package; Boutik+\'s says ready with and without the stall\'s reference — each accepted by the real Worker with its real effect', async () => {
    const SEUL = 'ord-doublure-seule';
    const COLIS = { packageId: 'col-doublure', orderIds: ['ord-doublure-colis-a', 'ord-doublure-colis-b'] };
    const ANNULEE = 'ord-doublure-annulee';

    const funding = new MockShopPlusFunding();
    funding.initiateCheckout(SEUL, 'FULL_PREPAY', 'corr-seule');
    for (const o of COLIS.orderIds) funding.initiateCheckout(o, 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR', `corr-${o}`, COLIS);
    funding.initiateCheckout(ANNULEE, 'FULL_PREPAY', 'corr-annulee');
    for (const o of [SEUL, ...COLIS.orderIds, ANNULEE]) expect(funding.confirmFunding(o, `collect-${o}`, T).outcome).toBe('accepted');
    // Shop+ cancels after the charge: one order alone, one article of the package.
    funding.cancelOrder(ANNULEE, T2);
    funding.cancelOrder(COLIS.orderIds[1]!, T2);

    const readiness = new MockBoutikReadiness();
    readiness.recordOrderKnown(SEUL, 'corr-seule', SUPPLIER);
    readiness.recordOrderKnown(ANNULEE, 'corr-annulee');
    for (const o of [SEUL, ANNULEE]) expect(readiness.confirmReadiness(confirmation(o), T).outcome).toBe('accepted');

    const fundingPlan = funding.fundingEventPlan().map((p) => p.message);
    const readinessPlan = readiness.readinessEventPlan().map((p) => p.message);
    for (const m of fundingPlan) expect(FundingMessageV1Schema.safeParse(m).success, JSON.stringify(m)).toBe(true);
    for (const m of readinessPlan) expect(ReadinessMessageV1Schema.safeParse(m).success, JSON.stringify(m)).toBe(true);
    const formesFinancement = new Set(fundingPlan.map((m) => `${m.status}|${m.package === undefined ? 'seule' : 'colis'}`));
    expect([...formesFinancement].sort(), 'every funding form').toEqual(['cancelled|colis', 'cancelled|seule', 'funded|colis', 'funded|seule']);
    const formesPret = new Set(readinessPlan.map((m) => (m.supplierRef === undefined ? 'sans-reference' : 'avec-reference')));
    expect([...formesPret].sort(), 'every readiness form').toEqual(['avec-reference', 'sans-reference']);
    // A cancel always follows its order's funded message in the plan.
    for (const o of [ANNULEE, COLIS.orderIds[1]!]) {
      const rangs = fundingPlan.map((m, i) => [m, i] as const).filter(([m]) => m.orderId === o);
      expect(rangs.map(([m]) => m.status), o).toEqual(['funded', 'cancelled']);
    }

    // Every form, posted to the real Worker in the plans' order.
    const b = banc();
    ouverts.push(b);
    for (const m of fundingPlan) expect((await intake(b, '/intake/funding', m)).status, JSON.stringify(m)).toBe(200);
    for (const m of readinessPlan) expect((await intake(b, '/intake/readiness', m)).status, JSON.stringify(m)).toBe(200);

    const faits = stockes(b.dir, 'snap:projections:v1').get('snap:projections:v1') as { funding: Record<string, Json>; readiness: Record<string, Json>; colis: Record<string, Json> };
    expect(faits.funding[SEUL]).toMatchObject({ status: 'funded', paymentMode: 'FULL_PREPAY' });
    expect(faits.funding[COLIS.orderIds[0]!]).toMatchObject({ status: 'funded', paymentMode: 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR' });
    expect(faits.funding[COLIS.orderIds[1]!]).toMatchObject({ status: 'cancelled' });
    expect(faits.colis[COLIS.orderIds[0]!], 'the package as Shop+ named it').toMatchObject({ packageId: COLIS.packageId, orderIds: COLIS.orderIds });
    expect(faits.readiness[SEUL]).toMatchObject({ ready: true, supplierRef: SUPPLIER });
    // An order cancelled with no task leaves the hot facts for its own record, and its readiness lands there after it.
    expect(faits.funding[ANNULEE]).toBeUndefined();
    const dossier = stockes(b.dir, `course:v1:${ANNULEE}`).get(`course:v1:${ANNULEE}`) as Json;
    expect(dossier['funding']).toMatchObject({ status: 'cancelled' });
    expect(dossier['readiness']).toMatchObject({ ready: true });
    expect((dossier['readiness'] as Json)['supplierRef']).toBeUndefined();
    // And the effect a founder sees: the funded order is composed, the cancelled one refused by name.
    expect((await ops(b, '/ops/task', { command_id: 'doublure-t1', orderId: SEUL, location: LOC, window: WIN })).status).toBe(200);
    expect(await ops(b, '/ops/task', { command_id: 'doublure-t2', orderId: ANNULEE, location: LOC, window: WIN }))
      .toEqual({ status: 422, json: { ok: false, admitted: false, reason: 'order_cancelled' } });
  }, 60_000);
});
