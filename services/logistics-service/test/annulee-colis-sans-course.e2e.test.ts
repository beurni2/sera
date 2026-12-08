import { afterEach, describe, expect, it } from 'vitest';
import { banc, coursier, courseAcceptee, gardien, intake, ops, prisEnCharge, stockes, type Banc, type Json } from './banc-deux';
import { commeUnRetraitAncien } from './retrait-ancien';

/**
 * ═══ A CANCEL THAT MEETS A SEALED PARCEL NO COURSE CARRIES IS TOLD TO THE FOUNDER TOO ═══
 *
 * Founder choice: « Annuler et rembourser » works until a rider has sealed
 * the parcel; once sealed, the cancel moves nothing of its road, and the
 * founder is told — one `order_cancelled_after_seal` line (annule-apres-sceau
 * .e2e). Logistics asked custody only when a live course carried the order.
 * A sealed parcel can be in a rider's hands with no course naming it (an
 * older « Retirer » left such parcels); a cancel for it said nothing.
 *
 * Now, when the order ever had a custody file, the cancel asks custody's own
 * word once, as the course branch does. Sealed → the founder's line. Custody
 * silent → `503 custody_unverifiable`, nothing stored, and Shop+ sends the
 * same fact again — the course branch's own answer.
 *
 * Both real Workers (`banc-deux.ts`); that older « Retirer » is played on the
 * stopped object's stored values (`retrait-ancien.ts`). The outcome is read
 * from the founder's alerts and from the object's stored values; the wire
 * counts the reads of custody.
 */

let b: Banc | undefined;
afterEach(async () => {
  await b?.fermer();
  b = undefined;
});

const T2 = '2026-12-03T09:30:00.000Z';
const annuler = (b: Banc, orderId: string) => intake(b, '/intake/funding', { orderId, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: T2 });
const lignes = async (b: Banc, orderId: string) =>
  ((await ops(b, '/ops/alertes')).json['alertes'] as Json[]).filter((a) => a['orderId'] === orderId && a['scenario'] === 'order_cancelled_after_seal');
const financement = (b: Banc, orderId: string) => (stockes(b.dir, 'snap:projections:v1').get('snap:projections:v1') as { funding: Json }).funding[orderId];

/** A parcel sealed in R's hands, its course swept from the board by an older « Retirer ». */
async function scelleSansCourse(b: Banc, O: string, R: string, tag: string): Promise<void> {
  const code = await coursier(b, R, tag);
  await courseAcceptee(b, [O], R, code, tag);
  await prisEnCharge(b, [O], code);
  expect(await gardien(b, O)).toBe(`courier:${R}`);
  await b.redemarrer((dir) => commeUnRetraitAncien(dir, O, `courier:${R}`, `pkg-${O}`));
  expect((await ops(b, '/ops/board')).json['board']).toMatchObject({ assignments: [] });
}

describe('a cancel for a sealed parcel no course carries — both real Workers', () => {
  it('custody is asked once; the founder gets his one line; the parcel stays the rider\'s', async () => {
    b = banc();
    const O = 'ord-acsc-1';
    const R = 'rider-acsc-1';
    await scelleSansCourse(b, O, R, 'acsc1');
    const avant = b.appels.length;
    const r = await annuler(b, O);
    expect(r.json, JSON.stringify(r.json)).toMatchObject({ ok: true, applied: true });
    expect(b.appels.slice(avant).filter((a) => a.path === '/produce/custodian'), 'one read of custody\'s word').toHaveLength(1);
    expect(await lignes(b, O)).toEqual([{ id: `order_cancelled_after_seal:${O}`, scenario: 'order_cancelled_after_seal', orderId: O, since: expect.any(String) }]);
    expect(await gardien(b, O), 'the parcel does not move').toBe(`courier:${R}`);
    // The same cancel again: still one line.
    await annuler(b, O);
    expect(await lignes(b, O)).toHaveLength(1);
  }, 240_000);

  it('custody silent: 503 custody_unverifiable, nothing stored; heard once custody answers', async () => {
    b = banc();
    const O = 'ord-acsc-2';
    const R = 'rider-acsc-2';
    await scelleSansCourse(b, O, R, 'acsc2');
    b.silencieuse = true;
    expect(await annuler(b, O)).toEqual({ status: 503, json: { ok: false, reason: 'custody_unverifiable' } });
    expect(financement(b, O), 'the cancel is not stored').toBeUndefined();
    expect(await lignes(b, O)).toEqual([]);
    b.silencieuse = false;
    expect((await annuler(b, O)).json).toMatchObject({ ok: true, applied: true });
    expect(await lignes(b, O)).toHaveLength(1);
  }, 240_000);
});
