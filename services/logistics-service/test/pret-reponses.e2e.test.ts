import { afterEach, describe, expect, it } from 'vitest';
import { SUPPLIER, T, banc, intake, type Banc, type Json } from './banc-deux';

/**
 * ═══ EVERY ANSWER BOUTIK+ CAN HEAR ON « PRÊT », FROM THE REAL WORKER ═══
 *
 * Boutik+ tells Séra a supplier's order is ready on POST /intake/readiness,
 * and its tests stand in for this door. A stand-in may only say what the real
 * door says, so each answer it can give is driven here once, on the real
 * Worker, where the recording of this door is taken from:
 *
 *   200 applied · 200 not applied (an older fact) · 400 malformed, with and
 *   without the field named · 422 a date in the future · 401 a wrong key.
 *
 * Each refusal is then asked of the stored fact: nothing it carried landed.
 */

let b: Banc | undefined;
afterEach(async () => {
  await b?.fermer();
  b = undefined;
});

const plusTot = new Date(Date.parse(T) - 60_000).toISOString();
const plusTard = new Date(Date.parse(T) + 60_000).toISOString();
const demain = new Date(Date.now() + 2 * 86_400_000).toISOString();

describe('« prêt » on the real Worker — every answer Boutik+ can hear', () => {
  it('applied, an older fact not applied, malformed with and without a field, a future date, a wrong key', async () => {
    b = banc();
    const O = 'ord-pr';
    const fait = (corps: Json) => intake(b!, '/intake/readiness', corps);

    expect(await fait({ orderId: O, ready: true, asOf: T, supplierRef: SUPPLIER })).toEqual({ status: 200, json: { ok: true, orderId: O, applied: true } });
    expect(await fait({ orderId: O, ready: true, asOf: plusTot, supplierRef: SUPPLIER })).toEqual({
      status: 200, json: { ok: true, orderId: O, applied: false, reason: 'older_fact_ignored' },
    });
    expect(await fait({ orderId: O, ready: 'oui', asOf: T, supplierRef: SUPPLIER })).toEqual({ status: 400, json: { ok: false, reason: 'malformed' } });
    expect(await fait({ orderId: O, ready: true, asOf: T, supplierRef: SUPPLIER, couleur: 'rouge' })).toEqual({
      status: 400, json: { ok: false, reason: 'malformed', field: 'couleur' },
    });
    expect(await fait({ orderId: O, ready: true, asOf: demain, supplierRef: SUPPLIER })).toEqual({ status: 422, json: { ok: false, reason: 'as_of_in_future' } });
    const res = await b.logistics.dispatchFetch('http://logistics/intake/readiness', {
      method: 'POST',
      headers: { Authorization: 'Bearer pas-la-cle', 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId: O, ready: true, asOf: plusTard, supplierRef: SUPPLIER }),
    });
    expect({ status: res.status, json: await res.json() }).toEqual({ status: 401, json: { error: 'unauthorized' } });

    // None of the refused facts landed: a fact newer than the first, older than the refused ones, still applies.
    expect(await fait({ orderId: O, ready: true, asOf: plusTard, supplierRef: SUPPLIER })).toEqual({ status: 200, json: { ok: true, orderId: O, applied: true } });
  }, 120_000);
});
