import { describe, expect, it } from 'vitest';
import { FAILURE_REASON_IDS, reasonIdsFor } from '../src/custody-flow';

/**
 * The reasons offered at the door. Nothing is owed at a prepaid door, so
 * the two money reasons are never offered there. At a pay-at-door, her
 * payment counts only once her accord is on file, so they are offered once
 * her accord is held and not before. An unknown mode keeps all seven: custody,
 * the authority, still answers by name.
 */
const ARGENT: readonly string[] = ['insufficient_balance', 'provider_failure'];
const PORTE = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR';

describe('reasonIdsFor', () => {
  it('pay-at-door before her accord: every reason but the two about money', () => {
    expect(reasonIdsFor(PORTE, false)).toEqual(FAILURE_REASON_IDS.filter((id) => !ARGENT.includes(id)));
  });
  it('pay-at-door once her accord is held: all seven', () => {
    expect(reasonIdsFor(PORTE, true)).toEqual(FAILURE_REASON_IDS);
  });
  it('prepaid: never the two about money, accord or not', () => {
    for (const accord of [false, true]) expect(reasonIdsFor('FULL_PREPAY', accord)).toEqual(FAILURE_REASON_IDS.filter((id) => !ARGENT.includes(id)));
  });
  it('an unknown mode keeps all seven', () => {
    for (const accord of [false, true]) expect(reasonIdsFor(null, accord)).toEqual(FAILURE_REASON_IDS);
  });
});
