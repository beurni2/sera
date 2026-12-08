import { afterEach, describe, expect, it } from 'vitest';
import { banc, coursier, courseAcceptee, gardien, intake, ops, prisEnCharge, T, tableau, type Banc, type Json } from './banc-deux';
import { commeUnRetraitAncien } from './retrait-ancien';

/**
 * ═══ A PARCEL A RIDER HOLDS WITH NO COURSE, NAMED ON THE FOUNDER'S BOARD ═══
 *
 * SE-I04 « Every package has exactly one current custodian; task status alone
 * MUST NOT be custody truth. » A « Retirer » made before custody's word kept
 * a carried parcel's course (that door then answered `retire`) left parcels
 * in a rider's hands that no course names. The board already reads custody's
 * word for them on the rider's manifest; the founder's desks list courses, so
 * he never saw them. The board now names them in one list of their own:
 *
 *   `colisSansCourse: [{ orderId, riderId, packageId, asOf }]`
 *
 * derived from the same rows the manifest shows, nothing stored, and left out
 * when empty (the board's convention). The founder's « Colis perdu » door
 * already declares such a parcel; once declared, it leaves the list.
 *
 * Both real Workers (`banc-deux.ts`); that older « Retirer » is played on the
 * stopped object's stored values (`retrait-ancien.ts`).
 */

let b: Banc | undefined;
afterEach(async () => {
  await b?.fermer();
  b = undefined;
});

describe('the board names a parcel a rider holds with no course — both real Workers', () => {
  it('listed with its rider and package, left out when there is none, and gone once declared lost', async () => {
    b = banc();
    const O = 'ord-csc';
    const R = 'rider-csc';
    const code = await coursier(b, R, 'csc');
    expect(Object.keys(await tableau(b)), 'nothing to name: the list is left out').not.toContain('colisSansCourse');

    await courseAcceptee(b, [O], R, code, 'csc');
    await prisEnCharge(b, [O], code);
    expect(await gardien(b, O)).toBe(`courier:${R}`);
    expect((await intake(b, '/intake/funding', { orderId: O, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: T })).status).toBe(200);
    expect(Object.keys(await tableau(b)), 'a parcel on its course is not on that list').not.toContain('colisSansCourse');
    await b.redemarrer((dir) => commeUnRetraitAncien(dir, O, `courier:${R}`, `pkg-${O}`));

    const board = await tableau(b);
    expect(board['assignments'], 'no course names it').toEqual([]);
    expect(board['colisSansCourse']).toEqual([{ orderId: O, riderId: R, packageId: `pkg-${O}`, asOf: expect.any(String) }]);
    expect(Number.isFinite(Date.parse(String((board['colisSansCourse'] as Json[])[0]!['asOf'])))).toBe(true);

    // The founder's « Colis perdu » door declares it today, as it is.
    expect((await ops(b, '/ops/colis/perdu', { command_id: 'csc-perdu', orderId: O, montants: [{ orderId: O, amount: 9000 }] })).json).toEqual({ ok: true, status: 'declare' });
    expect(await gardien(b, O)).toBe('lost:sera');
    expect(Object.keys(await tableau(b)), 'declared: it leaves the list').not.toContain('colisSansCourse');
  }, 240_000);
});
