import { rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { objetCustody } from './objet-custody';
import {
  DOOR, accord, aLaPorte, alertes, delai, evenements, paye, porte, refus, registre, renvoiFondateur, resultats, retourOuvert, sain,
  type Porte,
} from './porte-banc';

/**
 * ═══ THE FOUNDER'S ALERT SAYS WHAT THE DECIDED RETURN SAYS ═══
 *
 * When her door payment arrives after her course was already sent home, the
 * founder is told once (« door_paid_but_course_refused »), and the alert says
 * whether the delivery fee is kept. It must say what the decided return
 * says, whether or not the rider has opened the return yet: a window that
 * ended on her fault keeps the fee; the founder's own return of a
 * rescheduled course keeps none. Driven on the real bundled custody Worker;
 * the alert and the later refused-course fact are read from the events.
 */

let ouverts: Porte[] = [];
afterEach(async () => {
  for (const p of ouverts) {
    await p.fermer();
    rmSync(p.dir, { recursive: true, force: true });
  }
  ouverts = [];
});
function ouvrir(tag: string): Porte {
  const p = porte(tag);
  ouverts.push(p);
  return p;
}

describe('the late-payment alert and the decided return agree on the fee', () => {
  it('her window ended on her fault and the return is already open: the alert says the fee is kept, as the refused course does', async () => {
    const p = ouvrir('frais-garde');
    const O = 'ord-alerte-frais-garde';
    await aLaPorte(p.mf, O, DOOR);
    expect((await accord(p.mf, O)).status).toBe(200);
    expect((await refus(p.mf, O, 'r-1', 'insufficient_balance')).json).toMatchObject({ ok: true, kind: 'window_opened' });
    expect((await delai(p.mf, O, 'x-1')).json).toMatchObject({ outcome: { family: 'return', faultClass: 'buyer' } });
    // Rule 3 judges the provider's own time of her payment against the
    // window's nominal end. Here the end is called early and the payment is
    // heard now, inside that nominal end, so rule 3 would undo a return not
    // yet opened. No door in production can date a window in the past (the
    // rider's door ignores a body `at`; the founder's door has no refusal),
    // so the return is opened first and her payment is heard after it.
    expect((await retourOuvert(p.mf, O, 'ro-1')).status).toBe(200);

    expect((await paye(p.mf, O, 0)).json).toEqual({ ok: false, reason: 'door_signal_course_settled' });
    expect(await alertes(p.mf, O, 'door_paid_but_course_refused')).toEqual([expect.objectContaining({ fault_class: 'buyer', fee_retained: true })]);

    const refuse = (await evenements(p.mf, O)).filter((e) => e.name === 'delivery.refused.v1').map((e) => e.payload);
    expect(refuse).toEqual([expect.objectContaining({ fee_retained: true })]);
    await sain(p.mf, O);
  }, 90_000);

  it('her window ended on her fault, her payment made and heard after that end, the return not yet open: the return stands, and the alert says the fee is kept, as the refused course does', async () => {
    const p = ouvrir('frais-apres-la-fin');
    const O = 'ord-alerte-frais-apres-la-fin';
    await aLaPorte(p.mf, O, DOOR);
    expect((await accord(p.mf, O)).status).toBe(200);
    expect((await refus(p.mf, O, 'r-1', 'insufficient_balance')).json).toMatchObject({ ok: true, kind: 'window_opened' });
    expect((await delai(p.mf, O, 'x-1')).json).toMatchObject({ outcome: { family: 'return', faultClass: 'buyer' } });
    const decide = ['validated', 'door_inspection_recorded', 'door_refusal_recorded', 'ladder_escalation'];
    expect(await resultats(p.mf, O)).toEqual(decide);

    // No deployed door hears a payment after the window's end within a test's
    // seconds: it reaches the object itself as the window's end does, the
    // provider's own time of it and its arrival both 16 minutes ahead.
    const apresLaFin = new Date(Date.now() + 16 * 60_000).toISOString();
    const evt = `evt-${O}`;
    const paiement = await objetCustody(p.mf, 'POST', '/door-signal', {
      orderId: O,
      command_id: `door-signal-${evt}-a1`,
      at: apresLaFin,
      event: {
        name: 'payment.door_leg_confirmed.v1',
        envelope: { command_id: evt, correlation_id: `corr-${O}`, aggregateVersion: 1, actor: 'shop:commerce-core', serverTime: apresLaFin, version: '1' },
        payload: { provider: 'sandbox-provider', payment_attempt_id: `payatt-${evt}`, collectRef: `collect-${O}`, amount: 11_500, fee: 0, status: 'captured', order_id: O, redelivery: 0 },
      },
    });
    expect(paiement.json).toEqual({ ok: false, reason: 'door_signal_course_settled' });
    expect(await alertes(p.mf, O, 'door_paid_but_course_refused'), 'said before the return is opened').toEqual([expect.objectContaining({ fault_class: 'buyer', fee_retained: true })]);
    // The ledger: rule 3 leaves the end decided — nothing undone, her payment not counted, the parcel still with the rider.
    expect(await resultats(p.mf, O)).toEqual(decide);
    expect((await registre(p.mf, O)).custodian).toBe('courier:rider-porte-banc-1');

    expect((await retourOuvert(p.mf, O, 'ro-1')).json).toEqual({ ok: true, kind: 'return_opened' });
    expect(await resultats(p.mf, O)).toEqual(decide);
    const refuse = (await evenements(p.mf, O)).filter((e) => e.name === 'delivery.refused.v1').map((e) => e.payload);
    expect(refuse).toEqual([expect.objectContaining({ fee_retained: true })]);
    await sain(p.mf, O);
  }, 90_000);

  it('control — the founder sent a rescheduled course home: the alert says no fee is kept, as the refused course later does', async () => {
    const p = ouvrir('frais-fondateur');
    const O = 'ord-alerte-frais-fondateur';
    await aLaPorte(p.mf, O, DOOR);
    expect((await refus(p.mf, O, 'r-1', 'honest_absence')).json).toMatchObject({ ok: true, kind: 'window_opened' });
    expect((await delai(p.mf, O, 'x-1')).json).toMatchObject({ outcome: { family: 'reschedule' } });
    expect((await renvoiFondateur(p.mf, O, 'rf-1')).status).toBe(200);

    expect((await paye(p.mf, O, 0)).json).toEqual({ ok: false, reason: 'door_signal_course_settled' });
    expect(await alertes(p.mf, O, 'door_paid_but_course_refused')).toEqual([expect.objectContaining({ fee_retained: false })]);

    expect((await retourOuvert(p.mf, O, 'ro-1')).status).toBe(200);
    const refuse = (await evenements(p.mf, O)).filter((e) => e.name === 'delivery.refused.v1').map((e) => e.payload);
    expect(refuse).toEqual([expect.objectContaining({ fee_retained: false })]);
    await sain(p.mf, O);
  }, 90_000);
});
