import { afterEach, describe, expect, it } from 'vitest';
import {
  appPorts, attendre, banc, coursier, courseAcceptee, gardien, intake, livrerArticle, moi, prisEnCharge, riderDoor, tableau,
  type Banc, type Json,
} from './banc-deux';

/**
 * ═══ A PACKAGE IS ONE JOB: THE SHIFT ENDS ONLY WHEN EVERY ARTICLE HAS LEFT THE STALL ═══
 *
 * Sera-Build-Spec §8 SE3: « package accounted at close; end-shift-with-custody
 * exception. One package, several orders … it is still one job — one pickup,
 * one drop, one current stop. » Building-Plan SE3.2 « End-shift-with-custody
 * exception — Mandatory transfer/hub exception. »
 *
 * The end of service refuses `course_en_cours` while an article of his
 * course has neither begun its custody (a courier or the customer holds it)
 * nor ended on the course (delivered, back home, lost, or left at the stall).
 * Two real Workers; the rider's own doors; asked of custody's ledger, the
 * board and the rider's own read.
 *
 * THE EDGE, said here because it is real: an article the rider refused at
 * the stall ends on the course only once Shop+'s cancel lands. Until then
 * its shift end is refused like any article still at the stall.
 */

let ouverts: Banc[] = [];
afterEach(async () => {
  await Promise.all(ouverts.map((b) => b.fermer()));
  ouverts = [];
});

describe('the end of service with a package course', () => {
  it('one article delivered, the other never checked at the stall: the shift end is refused by name, the shift stays on, and the course stays his', async () => {
    const b = banc();
    ouverts.push(b);
    const A = 'ord-fin-colis-a';
    const B = 'ord-fin-colis-b';
    const R = 'rider-fin-colis';
    const code = await coursier(b, R, 'fc');
    const { assignmentId } = await courseAcceptee(b, [A, B], R, code, 'fc');
    const { codeScelle, chains } = await prisEnCharge(b, [A], code);
    await livrerArticle(b, A, code, chains[A]!, codeScelle);
    expect(await gardien(b, A)).toBe('customer');
    expect(['customer', `courier:${R}`], 'B never left the stall').not.toContain(await gardien(b, B));
    // Custody's delivery message for A reached the book: A settled, the course still open for B.
    await attendre(
      async () => (((await tableau(b))['colisEnCourse'] as Record<string, Json>)[assignmentId]?.['reglement'] as Json | undefined)?.[A],
      (r) => r === 'livree',
      'custody\'s delivery message for A never reached the book',
    );

    const fin = await riderDoor(b, '/rider/shift/end', code);
    expect(fin).toEqual({ status: 409, json: { ok: false, reason: 'course_en_cours' } });
    expect(((await moi(b, code))['shift'] as Json)['status']).toBe('on_shift');
    expect((await moi(b, code))['assignment']).toMatchObject({ assignmentId });
    // The rider app's own port reads the same refusal.
    expect(await appPorts(b).acts.endShift(code)).toEqual({ ok: false, reason: 'refused', refus: 'course_en_cours' });
  }, 120_000);

  it('one article left at the stall and ended on the course, the other sealed in his hands: the course does not hold him, the parcel he carries does', async () => {
    const b = banc();
    ouverts.push(b);
    const A = 'ord-fin-colis-reste-a';
    const B = 'ord-fin-colis-reste-b';
    const R = 'rider-fin-colis-reste';
    const code = await coursier(b, R, 'fc2');
    const { assignmentId } = await courseAcceptee(b, [A, B], R, code, 'fc2');
    await prisEnCharge(b, [B], code);
    expect(await gardien(b, B)).toBe(`courier:${R}`);
    // He refused A at the stall; Shop+ cancels it, and custody agrees it never left its seller.
    const annulee = await intake(b, '/intake/funding', {
      orderId: A, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: new Date().toISOString(), package: { packageId: 'col-fc2', orderIds: [A, B] },
    });
    expect(annulee.status, JSON.stringify(annulee.json)).toBe(200);
    expect((((await tableau(b))['colisEnCourse'] as Record<string, Json>)[assignmentId]?.['reglement'] as Json | undefined)?.[A]).toBe('non_enlevee');

    expect(await appPorts(b).acts.endShift(code)).toEqual({ ok: false, reason: 'refused', refus: 'custody_would_be_orphaned' });
    expect(((await moi(b, code))['shift'] as Json)['status']).toBe('on_shift');
  }, 120_000);
});
