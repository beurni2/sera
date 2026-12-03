import { afterEach, describe, expect, it } from 'vitest';
import { banc, coursier, courseAcceptee, moi, prisEnCharge, stockes, tableau, type Banc, type Json } from './banc-deux';

/**
 * ═══ THE PICKUP CHECK-UP TIME ON THE FOUNDER'S BOARD — two real Workers ═══
 *
 * Founder ruling D20: « dwell is RECORDED and console-surfaced only. »
 * Sera-Build-Spec §6.1: « Target dwell ≈ 2–4 min; over-target is an ops
 * signal. » The board's custody reading for each article already comes from
 * custody's own custodian read; it now carries that read's
 * `controleRamassage` — the recorded seconds and custody's « within the
 * target » — as custody said it, or `null` while none was said. No custody
 * call is added: the board makes the reads it made before, within its bound.
 * The rider's own read carries the same reading without it: it is the
 * founder's alone. Asked of the board, the rider's read and the stored
 * custody facts.
 */

let ouverts: Banc[] = [];
afterEach(async () => {
  await Promise.all(ouverts.map((b) => b.fermer()));
  ouverts = [];
});

const lecture = (board: Json, riderId: string, orderId: string): Json | undefined =>
  (((board['manifestes'] as Record<string, Json>)[riderId]?.['custodyReadings'] ?? []) as Json[]).find((r) => r['orderId'] === orderId);

describe('the founder\'s board carries the pickup check-up time', () => {
  it('nothing checked yet: no time; checked in 5 minutes: out of the target; checked in 90 seconds: within it — on the board and in the stored word', async () => {
    const b = banc();
    ouverts.push(b);
    const O = 'ord-tableau-controle-lent';
    const R = 'rider-tableau-controle-1';
    const code = await coursier(b, R, 'tc1');
    await courseAcceptee(b, [O], R, code, 'tc1');
    const avant = lecture(await tableau(b), R, O);
    expect(avant).toMatchObject({ orderId: O });
    expect(avant, 'no check-up time: the field is left out, as every empty field on the board').not.toHaveProperty('controleRamassage');

    await prisEnCharge(b, [O], code, { dwellSec: 300 });
    expect(lecture(await tableau(b), R, O)).toMatchObject({ orderId: O, reading: 'coursier', controleRamassage: { dwellSec: 300, withinTarget: false } });
    const faits = stockes(b.dir, 'snap:custody-facts:v1').get('snap:custody-facts:v1') as Record<string, Json>;
    expect(faits[O]?.['controleRamassage']).toEqual({ dwellSec: 300, withinTarget: false });
    const sienne = (((await moi(b, code))['manifest'] as Json)['custodyReadings'] as Json[]).find((r) => r['orderId'] === O);
    expect(sienne, 'the rider\'s own read: the same reading, without the check-up time').toEqual({ orderId: O, reading: 'coursier', asOf: expect.any(String) });

    const O2 = 'ord-tableau-controle-vif';
    const R2 = 'rider-tableau-controle-2';
    const code2 = await coursier(b, R2, 'tc2');
    await courseAcceptee(b, [O2], R2, code2, 'tc2');
    await prisEnCharge(b, [O2], code2, { dwellSec: 90 });
    expect(lecture(await tableau(b), R2, O2)).toMatchObject({ orderId: O2, controleRamassage: { dwellSec: 90, withinTarget: true } });
  }, 120_000);
});
