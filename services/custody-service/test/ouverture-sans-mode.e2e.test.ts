import { rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { DOOR, call, porte, type Answer, type Porte } from './porte-banc';

/**
 * ═══ AN ORDER'S CUSTODY FILE OPENS UNDER THE PAYMENT MODE IT NAMES ═══
 *
 * The payment mode says what her door owes (§5 `paymentMode` ∈ FULL_PREPAY,
 * DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR); on the second, custody passes to her
 * only after the provider confirms her door payment (SE-I11). Logistics, the
 * one caller of this door, names it on every open. An open that does not —
 * the field missing, or null — is refused at the door:
 * `400 { ok: false, reason: 'payment_mode_required' }`, and no file is opened,
 * so the order still opens later under the mode it names.
 *
 * Driven on the real bundled custody Worker (`porte-banc.ts`); whether a file
 * was opened is asked of custody's own read, never believed from the answer.
 */

// porte-banc.ts's test value: its Worker is bound to it.
const PRODUCE_KEY = 'test-produce-secret-porte-banc';
const REQUIS: Answer = { status: 400, json: { ok: false, reason: 'payment_mode_required' } };

let ouverts: Porte[] = [];
afterEach(async () => {
  for (const p of ouverts) {
    await p.fermer();
    rmSync(p.dir, { recursive: true, force: true });
  }
  ouverts = [];
});

describe('an open that names no payment mode is refused at the door', () => {
  it('missing or null: refused by name, no file opened; then the order opens under the mode it names', async () => {
    const p = porte('sans-mode');
    ouverts.push(p);
    const O = 'ord-ouverture-sans-mode';
    const ouverture = { orderId: O, taskId: `task-${O}`, packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: 'supplier-porte-banc' };
    const fichier = async () => (await call(p.mf, 'GET', `/produce/custodian?orderId=${O}`, PRODUCE_KEY)).json;

    expect(await call(p.mf, 'POST', '/produce/order/open', PRODUCE_KEY, ouverture), 'no mode at all').toEqual(REQUIS);
    expect(await call(p.mf, 'POST', '/produce/order/open', PRODUCE_KEY, { ...ouverture, paymentMode: null }), 'a null mode').toEqual(REQUIS);
    expect(await fichier(), 'no file opened').toEqual({ ok: true, open: false, packageId: null, currentCustodian: null });

    expect(await call(p.mf, 'POST', '/produce/order/open', PRODUCE_KEY, { ...ouverture, paymentMode: DOOR }))
      .toMatchObject({ status: 200, json: { ok: true, status: 'open', chain: { order_id: O, paymentMode: DOOR } } });
    expect(await fichier()).toMatchObject({ ok: true, open: true, packageId: `pkg-${O}` });
  }, 60_000);
});
