import { afterEach, describe, expect, it } from 'vitest';
import {
  CUSTODY_OPS, T, VERIFY, banc, coursier, courseAcceptee, gardien, intake, prisEnCharge, riderCustody, type Banc, type Json,
} from './banc-deux';

/**
 * ═══ A SEALED PARCEL WHOSE ORDER WAS CANCELLED IS NEVER HANDED OVER ═══
 *
 * Founder's card (2026-12-08): Shop+ cancels an order after its parcel was
 * sealed; the parcel is the rider's and the founder is told
 * (`order_cancelled_after_seal`). It must not then be handed to the buyer:
 * it goes back to the seller. So:
 *
 *   · logistics' answer to custody's « is this rider's course accepted? »
 *     says `commandeAnnulee: true` for that order — said only when true, as
 *     `fournisseurExclu` is, so an older logistics and every other order
 *     read as today;
 *   · custody refuses the door inspection and the drop for it, `409
 *     order_cancelled`, before its file is touched: nothing is written, no
 *     door payment can be asked, the parcel stays with the rider;
 *   · his road and transit acts stay open (the parcel still travels).
 *
 * Both real Workers (`banc-deux.ts`); the rider's acts go to custody's own
 * rider door; the outcome is read from custody's ledger.
 */

let b: Banc | undefined;
afterEach(async () => {
  await b?.fermer();
  b = undefined;
});

const T2 = '2026-12-03T09:30:00.000Z';
const ledger = async (b: Banc, orderId: string) => {
  const res = await b.custody.dispatchFetch(`http://custody/ops/ledger?orderId=${orderId}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
  return JSON.stringify(await res.json());
};
const verifie = async (b: Banc, code: string, orderId: string): Promise<Json> => {
  const res = await b.logistics.dispatchFetch('http://logistics/verify/rider-code', {
    method: 'POST', headers: { Authorization: `Bearer ${VERIFY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ code, orderId }),
  });
  return (await res.json()) as Json;
};
const ANNULEE = { status: 409, json: { ok: false, reason: 'order_cancelled' } };

describe('a cancelled order\'s sealed parcel at the door — both real Workers', () => {
  it('logistics says the order is cancelled; custody refuses the inspection and the drop with nothing written; the road stays open', async () => {
    b = banc();
    const O = 'ord-cap';
    const R = 'rider-cap';
    const code = await coursier(b, R, 'cap');
    await courseAcceptee(b, [O], R, code, 'cap');
    const { codeScelle, chains } = await prisEnCharge(b, [O], code);
    expect(Object.keys(await verifie(b, code, O)), 'not cancelled: nothing said').not.toContain('commandeAnnulee');

    expect((await intake(b, '/intake/funding', { orderId: O, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: T2 })).json).toMatchObject({ ok: true, applied: true });
    expect(await verifie(b, code, O)).toMatchObject({ ok: true, riderId: R, courseAcceptee: true, commandeAnnulee: true });

    const drop = 'DROP-cap';
    const armed = await b.custody.dispatchFetch('http://custody/produce-shop/secrets/arm', {
      method: 'POST', headers: { Authorization: 'Bearer test-shop-arm-key-banc', 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId: O, command_id: 'arm-cap', kind: 'buyer_drop_code', secret: drop }),
    });
    expect(armed.status).toBe(200);
    await armed.text();
    for (const etape of ['depart', 'arrive'] as const) {
      expect((await riderCustody(b, `/rider/transit/${etape}`, code, { orderId: O, command_id: `${etape}-cap` })).status, `the road: ${etape}`).toBe(200);
    }
    const chain = chains[O]!;
    expect((await riderCustody(b, '/rider/delivery/evidence', code, {
      orderId: O, command_id: 'e-cap', bundle: { taskId: chain['task_id'], packageId: chain['package_id'], custodySealId: codeScelle, artifacts: [], capturedAt: T },
    })).status).toBe(200);

    const avant = await ledger(b, O);
    expect(await riderCustody(b, '/rider/door/inspection', code, {
      orderId: O, command_id: 'i-cap', inspectionCategory: 'uncategorised_conservative', packageOpened: false, manufacturerSealOpened: false,
      custodySealIntact: true, buyerAccepts: true, startedAt: T, completedAt: T, evidenceBundleId: 'sans-photo-porte-cap',
    }), 'no inspection, so no door payment').toEqual(ANNULEE);
    expect(await riderCustody(b, '/rider/delivery/drop', code, { orderId: O, command_id: 'd-cap', dropCode: drop }), 'no hand-over').toEqual(ANNULEE);
    expect(await ledger(b, O), 'nothing written').toBe(avant);
    expect(await gardien(b, O), 'the parcel stays with the rider').toBe(`courier:${R}`);
  }, 240_000);
});
