import { rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { DOOR, accord, aLaPorte, call, delai, porte, refus, registre, remise, resultats, rider, type Answer, type Porte } from './porte-banc';

/**
 * ═══ RULE 3, WRITTEN: THE PROVIDER'S TIME, AND HER YES INSIDE CARD B ═══
 *
 * Founder choices 6 and 7 (Sera-Build-Spec §6.4, 2026-12-07): « If the
 * provider says she paid before her window ended, she paid in time: if her
 * parcel has not left yet, its return is undone. No extra minutes are
 * added. » and « The window keeps its promise on a pay-at-door order: inside
 * it she may still say yes, pay and take her parcel ». The release before
 * this one taught custody to READ rule 3; this one writes it on every door
 * act, so the real door now keeps both promises.
 *
 * Driven on the real bundled custody Worker through the doors the rider and
 * Shop+ use; the outcome asked of the ledger.
 */

let ouverts: Porte[] = [];
afterEach(async () => {
  for (const p of ouverts) {
    await p.fermer();
    rmSync(p.dir, { recursive: true, force: true });
  }
  ouverts = [];
});
function ouvrir(tag: string): Porte {
  const p = porte(tag);
  ouverts.push(p);
  return p;
}

const SHOP_ARM_KEY = 'test-shop-arm-secret-porte-banc';
/** Shop+ forwards the provider's word on her door payment; `serverTime` is the provider's own instant of it. */
function payeA(p: Porte, O: string, serverTime: string): Promise<Answer> {
  const evt = `evt-${O}`;
  return call(p.mf, 'POST', '/produce-shop/door-signal', SHOP_ARM_KEY, {
    orderId: O,
    command_id: `door-signal-${evt}-a1`,
    event: {
      name: 'payment.door_leg_confirmed.v1',
      envelope: { command_id: evt, correlation_id: `corr-${O}`, aggregateVersion: 1, actor: 'shop:commerce-core', serverTime, version: '1' },
      payload: { provider: 'sandbox-provider', payment_attempt_id: `payatt-${evt}`, collectRef: `collect-${O}`, amount: 11_500, fee: 0, status: 'captured', order_id: O, redelivery: 0 },
    },
  });
}

describe('rule 3 at the real door', () => {
  it('« Argent pas prêt », the window\'s end sends it home, then the provider\'s word that she paid inside the window: the return is undone and her code hands the parcel over', async () => {
    const p = ouvrir('r3-heure');
    const O = 'ord-r3-heure';
    await aLaPorte(p.mf, O, DOOR);
    expect((await accord(p.mf, O)).json).toEqual({ ok: true, kind: 'accepted' });
    expect((await refus(p.mf, O, 'r-1', 'insufficient_balance')).json).toMatchObject({ ok: true, kind: 'window_opened' });
    // The provider's instant of her payment: after her refusal, before her window ends.
    const payeeA = new Date().toISOString();
    expect((await delai(p.mf, O, 'x-1')).status, 'the window\'s end decides the return').toBe(200);

    const signal = await payeA(p, O, payeeA);
    expect(signal.status, JSON.stringify(signal.json)).toBe(200);
    expect(await resultats(p.mf, O), 'the return the window decided is undone').toContain('window_end_undone');
    expect((await remise(p.mf, O, 'd-1')).json).toMatchObject({ ok: true, status: 'custody_with_customer' });
    expect((await registre(p.mf, O)).custodian).toBe('customer');
  }, 60_000);

  it('on a pay-at-door order, her refusal at the door, then her yes inside the window: accepted, her payment counted, her code hands it over', async () => {
    const p = ouvrir('r3-oui');
    const O = 'ord-r3-oui';
    await aLaPorte(p.mf, O, DOOR);
    const sonRefus = await rider(p.mf, '/door/inspection', {
      orderId: O, command_id: `i-refus-${O}`, inspectionCategory: 'uncategorised_conservative', packageOpened: false, manufacturerSealOpened: false,
      custodySealIntact: true, buyerAccepts: false, refusalColumn: 'buyer_risk', startedAt: new Date().toISOString(), completedAt: new Date().toISOString(), evidenceBundleId: `eb-door-${O}`,
    });
    expect(sonRefus.status, JSON.stringify(sonRefus.json)).toBe(200);

    expect((await accord(p.mf, O, `i-oui-${O}`)).json, 'her yes inside the window').toEqual({ ok: true, kind: 'accepted' });
    expect((await payeA(p, O, new Date().toISOString())).status).toBe(200);
    expect((await remise(p.mf, O, 'd-1')).json).toMatchObject({ ok: true, status: 'custody_with_customer' });
    expect((await registre(p.mf, O)).custodian).toBe('customer');
  }, 60_000);
});
