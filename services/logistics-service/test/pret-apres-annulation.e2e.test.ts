import { afterEach, describe, expect, it } from 'vitest';
import { LOC, SUPPLIER, T, WIN, banc, intake, ops, tableau, type Banc, type Json } from './banc-deux';

/**
 * ═══ A « PRÊT » THAT LANDS AFTER THE CANCEL OPENS NO COURSE FOR IT ═══
 *
 * SE-I02: « Only funded …, supplier-ready, non-cancelled tasks may enter the
 * dispatch queue. » Boutik+'s « prêt » and Shop+'s cancel travel on two
 * wires; the « prêt » may land after the cancel it was sent before. It then
 * opens nothing for the cancelled order:
 *
 *  · an order alone: it is not on the founder's « à préparer » list, and
 *    composing it is refused by name (`422 order_cancelled`);
 *  · one article of a bag: the founder's list and the composed task carry
 *    the live article only — the task is filed under it, alone.
 *
 * On the real logistics Worker; asked of the founder's list and the board.
 */

const T_ANNULE = '2026-12-03T09:10:00.000Z';
const T_PRET = '2026-12-03T09:20:00.000Z';

let ouverts: Banc[] = [];
afterEach(async () => {
  await Promise.all(ouverts.map((b) => b.fermer()));
  ouverts = [];
});
function ouvrir(): Banc {
  const b = banc();
  ouverts.push(b);
  return b;
}

const aPreparer = async (b: Banc): Promise<unknown[]> => ((await ops(b, '/ops/a-preparer')).json['attente'] as Json[]).map((l) => l['orderId']);

describe('a « prêt » that lands after the cancel', () => {
  it('an order alone: not listed, and composing it is refused by name', async () => {
    const b = ouvrir();
    const O = 'ord-pret-tard-seule';
    expect((await intake(b, '/intake/funding', { orderId: O, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T })).status).toBe(200);
    expect((await intake(b, '/intake/funding', { orderId: O, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: T_ANNULE })).status).toBe(200);
    expect((await intake(b, '/intake/readiness', { orderId: O, ready: true, asOf: T_PRET, supplierRef: SUPPLIER })).status, 'the late « prêt » is taken').toBe(200);

    expect(await aPreparer(b)).not.toContain(O);
    expect(await ops(b, '/ops/task', { command_id: 'pt-seule', orderId: O, location: LOC, window: WIN }))
      .toEqual({ status: 422, json: { ok: false, admitted: false, reason: 'order_cancelled' } });
    expect(JSON.stringify(await tableau(b)).includes(O), 'nothing of it on the board').toBe(false);
  }, 60_000);

  it('one article of a bag: the list and the composed task carry the live article only, filed under it', async () => {
    const b = ouvrir();
    const A = 'ord-pret-tard-sac-a';
    const B = 'ord-pret-tard-sac-b';
    const COLIS = { packageId: 'col-pret-tard', orderIds: [A, B] };
    for (const o of [A, B]) {
      expect((await intake(b, '/intake/funding', { orderId: o, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T, package: COLIS })).status).toBe(200);
    }
    expect((await intake(b, '/intake/readiness', { orderId: B, ready: true, asOf: T, supplierRef: SUPPLIER })).status).toBe(200);
    expect((await intake(b, '/intake/funding', { orderId: A, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: T_ANNULE, package: COLIS })).status).toBe(200);
    expect((await intake(b, '/intake/readiness', { orderId: A, ready: true, asOf: T_PRET, supplierRef: SUPPLIER })).status, 'the late « prêt » is taken').toBe(200);

    const liste = await aPreparer(b);
    expect(liste, 'the live article waits').toContain(B);
    expect(liste, 'the cancelled one does not').not.toContain(A);

    const compose = await ops(b, '/ops/task', { command_id: 'pt-sac', orderId: A, location: LOC, window: WIN });
    expect(compose.status, JSON.stringify(compose.json)).toBe(200);
    expect(compose.json['colis'], 'one order left travels alone').toBeUndefined();
    expect(((await tableau(b))['queued'] as Json[]).map((q) => q['orderId']), 'filed under the live article only').toEqual([B]);
  }, 60_000);
});
