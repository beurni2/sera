import { describe, expect, it } from 'vitest';
import { PICKUP_VERIFICATION_POLICY_V1 } from '../src/pickup-verification-policy.js';
import { CustodySpine } from '../src/custody-spine.js';

/**
 * ═══ A LOCK OVER A STEP ALREADY DONE READS « NOT LOCKED » — the replayed spine ═══
 *
 * A custody file is replayed through this spine on every wake. A file written
 * before the doors refused a check (or a return key) while locked can hold
 * five refusals AND then the right code, the seal — or the completed
 * handover. The spine itself never refused while locked (the refusal lives at
 * the routes), so replaying such a file lands exactly here. The lock read
 * must then say « not locked »: the step it guarded is done, and a lock on it
 * would only tell the founder something false.
 */

const T = '2026-12-02T09:00:00.000Z';
const T2 = '2026-12-02T09:20:00.000Z';
const CHAIN = { order_id: 'order-vap-0001', task_id: 'task-vap-0001', package_id: 'pkg-vap-0001', correlation_id: 'corr-vap-0001' };
const allPass = Object.fromEntries(PICKUP_VERIFICATION_POLICY_V1.checks.map((c) => [c, true]));
const at = (min: number): string => new Date(Date.parse(T) + min * 60_000).toISOString();
const check = { orderId: CHAIN.order_id, riderId: 'r-1', checkResults: allPass, dwellSec: 150, evidenceBundleId: 'eb-1' };

function armedSpine(): CustodySpine {
  const spine = new CustodySpine(CHAIN, 'sup-1');
  expect(spine.secrets.register('pickup_verification_code', CHAIN.order_id, 'pvc-1')).toEqual({ ok: true });
  expect(spine.secrets.register('custody_seal', CHAIN.order_id, 'seal-1')).toEqual({ ok: true });
  expect(spine.secrets.register('buyer_drop_code', CHAIN.order_id, 'drop-1')).toEqual({ ok: true });
  spine.establishSellerCustody(T);
  return spine;
}

function fiveWrongCodes(spine: CustodySpine): void {
  for (let i = 1; i <= 4; i += 1) expect(spine.verifyPickup(check, `faux-${i}`, at(i))).toMatchObject({ kind: 'invalid', reason: 'pickup_code_refused' });
  expect(spine.verifyPickup(check, 'faux-5', at(5))).toEqual({ kind: 'invalid', reason: 'pickup_check_locked' });
}

function sealed(spine: CustodySpine): void {
  expect(spine.verifyPickup(check, 'pvc-1', at(6)).kind).toBe('accepted');
  expect(spine.beginCustody({ riderId: 'r-1', verificationOrderId: CHAIN.order_id, custodySealId: 'seal-1', sealPhotoRefs: [], at: at(7) }).ok).toBe(true);
}

function openReturn(spine: CustodySpine): void {
  const finFenetre = new Date(Date.parse(T2) + 16 * 60_000).toISOString();
  spine.recordDoorRefusal('fraud', T2);
  spine.escalateExpiredWindow(finFenetre);
  expect(spine.applyBuyerFaultRefusal({ returnSealId: 'return-seal-1', at: finFenetre }).ok).toBe(true);
  expect(spine.armReturnKeys('seller-key', 'rider-key').ok).toBe(true);
}

function fiveWrongKeys(spine: CustodySpine): void {
  for (let i = 1; i <= 4; i += 1) expect(spine.completeReturnHandover('seller-key', `faux-${i}`, T2)).toMatchObject({ ok: false, reason: 'return_two_key_refused' });
  expect(spine.completeReturnHandover('seller-key', 'faux-5', T2)).toEqual({ ok: false, reason: 'return_handover_locked' });
}

describe('the pickup check — five refusals, then the right code and the seal', () => {
  it('reads « not locked » once the check was accepted and custody began', () => {
    const spine = armedSpine();
    fiveWrongCodes(spine);
    sealed(spine);
    expect(spine.ledger.currentCustodian(CHAIN.package_id)).toBe('courier:r-1');
    expect(spine.pickupCheckLock()).toEqual({ locked: false, since: null });
  });

  it('control — five refusals and nothing after: « locked », since the fifth', () => {
    const spine = armedSpine();
    fiveWrongCodes(spine);
    expect(spine.pickupCheckLock()).toEqual({ locked: true, since: at(5) });
  });
});

describe('the return handover — five wrong keys, then both right keys', () => {
  it('reads « not locked » once the parcel was handed back', () => {
    const spine = armedSpine();
    sealed(spine);
    openReturn(spine);
    fiveWrongKeys(spine);
    expect(spine.completeReturnHandover('seller-key', 'rider-key', T2)).toMatchObject({ ok: true });
    expect(spine.ledger.currentCustodian(CHAIN.package_id)).toBe('seller:sup-1');
    expect(spine.returnHandoverLock()).toEqual({ locked: false, since: null });
  });

  it('control — five wrong keys and no handover: « locked », since the fifth', () => {
    const spine = armedSpine();
    sealed(spine);
    openReturn(spine);
    fiveWrongKeys(spine);
    expect(spine.returnHandoverLock()).toEqual({ locked: true, since: T2 });
  });
});
