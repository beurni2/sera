import { afterEach, describe, expect, it } from 'vitest';
import { appPorts, banc, commande, confier, coursier, ops, riderDoor, tableau, type Banc, type Json } from './banc-deux';

/**
 * ═══ ONLY A CERTIFIED RIDER ACCEPTS A COURSE ═══
 *
 * §8 SE1: « certified + on-shift + server-confirmed before assignable. »
 * Building-Plan SE0.2: « uncertified/off-shift not assignable. » A course
 * offered to a rider the founder then un-certifies is not his to accept: the
 * accept is refused by the assign door's own name, the offer is not his, and
 * it goes back to the queue by the offer's own five minutes — the lease
 * every unanswered offer already has. Asked of the board, never of the
 * answer alone.
 */

let ouverts: Banc[] = [];
afterEach(async () => {
  await Promise.all(ouverts.map((b) => b.fermer()));
  ouverts = [];
});

describe('accepting a course', () => {
  it('a rider un-certified after the offer: his accept is refused by name, the offer stays unaccepted, and it goes back to the queue when its five minutes pass', async () => {
    const b = banc();
    ouverts.push(b);
    const O = 'ord-certifie-1';
    const R = 'rider-certifie-1';
    const code = await coursier(b, R, 'cert');
    const taskId = await commande(b, [O], 'cert');
    const assignmentId = await confier(b, taskId, R, 'cert');
    expect((await ops(b, '/ops/riders/certify', { riderId: R, certified: false })).status).toBe(200);

    const refus = await riderDoor(b, '/rider/assignment/ack', code, { assignmentId });
    expect(refus).toEqual({ status: 409, json: { ok: false, reason: 'rider_not_assignable' } });
    // The rider app's own port reads a refusal (its screen says the course went back to the queue).
    expect(await appPorts(b).acts.accepterCourse(code, assignmentId)).toEqual({ ok: false, reason: 'refused', refus: 'autre' });
    const offre = ((await tableau(b))['assignments'] as Json[]).find((a) => a['assignmentId'] === assignmentId);
    expect(offre?.['status'], 'the offer was never accepted').toBe('active_unacknowledged');

    const balai = await ops(b, '/ops/expire-due', { nowIso: new Date(Date.now() + 6 * 60_000).toISOString() });
    expect((balai.json['requeued'] as Json[]).map((r) => r['taskId'])).toEqual([taskId]);
    const apres = await tableau(b);
    expect(apres['assignments']).toEqual([]);
    expect((apres['queued'] as Json[]).map((q) => q['taskId'])).toEqual([taskId]);
  }, 60_000);

  it('control: a certified rider accepts the same way as before', async () => {
    const b = banc();
    ouverts.push(b);
    const R = 'rider-certifie-2';
    const code = await coursier(b, R, 'cert2');
    const assignmentId = await confier(b, await commande(b, ['ord-certifie-2'], 'cert2'), R, 'cert2');
    expect(await appPorts(b).acts.accepterCourse(code, assignmentId)).toEqual({ ok: true });
  }, 60_000);
});
