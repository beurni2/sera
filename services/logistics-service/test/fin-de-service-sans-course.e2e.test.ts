import { afterEach, describe, expect, it } from 'vitest';
import { appPorts, banc, coursier, courseAcceptee, gardien, intake, moi, ops, prisEnCharge, T, tableau, type Banc } from './banc-deux';
import { commeUnRetraitAncien } from './retrait-ancien';

/**
 * ═══ A CANCELLED PARCEL HELD WITH NO COURSE, « GIVEN » TO ANOTHER RIDER AT THE END OF SERVICE ═══
 *
 * What the founder's end-of-service permission does to such a parcel, asked
 * of both real Workers: it names the next owner in WORDS only (`nextOwner`,
 * kept on the registry's log when the shift ends). No course is made for the
 * rider it names and custody does not move: the parcel stays in the first
 * rider's hands, still on the board's list of parcels held with no course —
 * so « Renvoyer au vendeur », which works on a course, still answers
 * `no_active_course` for it. Its road stays « Colis perdu » or a decision
 * the founder has not taken yet.
 *
 * The parcel is made course-less the way colis-sans-course.e2e makes it (an
 * older « Retirer », played on the stopped object's stored values).
 */

let b: Banc | undefined;
afterEach(async () => {
  await b?.fermer();
  b = undefined;
});

describe('the end-of-service « reassignment » of a parcel held with no course — both real Workers', () => {
  it('names the next rider in words only: no course for him, custody stays with the first rider, the send-home answers no_active_course', async () => {
    b = banc();
    const O = 'ord-fdsc';
    const R = 'rider-fdsc';
    const R2 = 'rider-fdsc-2';
    const code = await coursier(b, R, 'fdsc');
    const code2 = await coursier(b, R2, 'fdsc2');

    await courseAcceptee(b, [O], R, code, 'fdsc');
    await prisEnCharge(b, [O], code);
    expect((await intake(b, '/intake/funding', { orderId: O, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: T })).status).toBe(200);
    await b.redemarrer((dir) => commeUnRetraitAncien(dir, O, `courier:${R}`, `pkg-${O}`));
    expect((await tableau(b))['colisSansCourse']).toEqual([{ orderId: O, riderId: R, packageId: `pkg-${O}`, asOf: expect.any(String) }]);

    // The founder lets R end his service, naming R2 as the next owner.
    expect((await ops(b, '/ops/shift/exception', { command_id: 'fdsc-fin', riderId: R, nextOwner: { kind: 'reassignment', ref: R2 } })).json).toMatchObject({
      ok: true, status: 'autorisee', packageIds: [`pkg-${O}`], nextOwner: { kind: 'reassignment', ref: R2 },
    });
    expect((await appPorts(b).acts.endShift(code)).ok).toBe(true);
    expect((await ops(b, '/ops/shift/exceptions')).json['exceptions']).toMatchObject([{ riderId: R, packageIds: [`pkg-${O}`], nextOwner: { kind: 'reassignment', ref: R2 } }]);

    // Nothing moved: custody's ledger keeps R, the board still lists the parcel
    // with R and names no course, and R2 has no course to carry it on.
    expect(await gardien(b, O)).toBe(`courier:${R}`);
    const board = await tableau(b);
    expect(board['assignments']).toEqual([]);
    expect(board['colisSansCourse']).toEqual([{ orderId: O, riderId: R, packageId: `pkg-${O}`, asOf: expect.any(String) }]);
    expect((await moi(b, code2))['assignment']).toBeNull();

    // « Renvoyer au vendeur » works on a course: there is none, and nothing is relayed.
    const avant = b.appels.length;
    expect(await ops(b, '/ops/retour/decider', { command_id: 'fdsc-retour', orderId: O })).toEqual({ status: 409, json: { ok: false, reason: 'no_active_course' } });
    expect(b.appels.slice(avant).filter((a) => a.path.startsWith('/produce/return/'))).toEqual([]);
    expect(await gardien(b, O)).toBe(`courier:${R}`);
  }, 240_000);
});
