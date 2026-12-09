import { afterEach, describe, expect, it } from 'vitest';
import { attendre, banc, commande, confier, coursier, moi, ops, tableau, type Banc } from './banc-deux';

/**
 * ═══ A COURSE OFFERED BUT NOT YET ACCEPTED: « FIXER LE PASSAGE » AND « RENVOYER AU VENDEUR » ARE REFUSED BY NAME ═══
 *
 * Both of the founder's doors act on a course his rider carries. A course
 * given and not yet accepted is not carried: nothing was checked, sealed or
 * missed at a door, so neither a next passage nor a road home exists for it.
 * Each door answers `409 { ok: false, reason: 'course_non_acceptee' }`, and
 * nothing moves — the board, the rider's own session, and custody (nothing
 * is sent to it but reads).
 *
 * Both real Workers (`banc-deux.ts`); the outcome is read from logistics'
 * board and the rider's session, beside the calls custody received.
 */

let b: Banc | undefined;
afterEach(async () => {
  await b?.fermer();
  b = undefined;
});

const NON_ACCEPTEE = { status: 409, json: { ok: false, reason: 'course_non_acceptee' } };
/** Without the instant of each custody reading: every read of the board or of his session asks custody afresh. */
const sansHeureDeLecture = (v: unknown): unknown =>
  JSON.parse(JSON.stringify(v, (_k, x: unknown) => (x !== null && typeof x === 'object' && 'reading' in x ? { ...x, asOf: undefined } : x)));

describe('a course offered but not yet accepted — both real Workers', () => {
  it('« Fixer le passage » and « Renvoyer au vendeur » each answer course_non_acceptee; the board, his session and custody do not move', async () => {
    b = banc();
    const O = 'ord-offerte';
    const R = 'rider-offerte';
    const code = await coursier(b, R, 'off');
    const taskId = await commande(b, [O], 'off');
    const assignmentId = await confier(b, taskId, R, 'off');
    expect((await tableau(b))['assignments'] as unknown[], 'offered, not accepted').toContainEqual(expect.objectContaining({ assignmentId, status: 'active_unacknowledged' }));
    // The board read revives custody's wires once the chain is open there, then
    // not again for a minute: let that happen before the doors are asked.
    const relance = (a: { path: string; corps: string }) => a.path === '/produce/wires/reviver' && a.corps.includes(O);
    await attendre(async () => { await tableau(b); return b.appels.filter(relance).length; }, (n) => n === 1, 'the board read never revived the course');

    const livre = sansHeureDeLecture(await tableau(b));
    const session = sansHeureDeLecture(await moi(b, code));
    const depuis = b.appels.length;
    const debut = new Date(Date.now() + 60 * 60_000).toISOString();
    const fin = new Date(Date.now() + 3 * 60 * 60_000).toISOString();
    expect(await ops(b, '/ops/reprogrammer', { command_id: 'off-rp', orderId: O, fenetre: { start: debut, end: fin } }), '« Fixer le passage »').toEqual(NON_ACCEPTEE);
    expect(await ops(b, '/ops/retour/decider', { command_id: 'off-rd', orderId: O }), '« Renvoyer au vendeur »').toEqual(NON_ACCEPTEE);

    expect(sansHeureDeLecture(await tableau(b)), 'the board is as it was').toEqual(livre);
    expect(sansHeureDeLecture(await moi(b, code)), 'his session is as it was').toEqual(session);
    expect(b.appels.slice(depuis).filter((a) => !a.corps.startsWith('?')), 'nothing was sent to custody').toEqual([]);
  }, 120_000);
});
