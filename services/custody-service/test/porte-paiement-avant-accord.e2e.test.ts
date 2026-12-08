import { rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DOOR, PREPAID, accord, aLaPorte, alertes, delai, evenements, lignesDuJournal, paye, porte, refus, registre, remise, resultats, retourOuvert, sain,
  type Porte,
} from './porte-banc';

/**
 * ═══ HER DOOR PAYMENT, CONFIRMED BEFORE HER ACCORD WAS NOTED, IS NOT LOST ═══
 *
 * At a pay-at-door order the provider may confirm her payment before the
 * rider has noted « La cliente est d'accord ». Custody answers that payment
 * « not awaited » and Shop+ keeps sending it. Two rules keep it hers:
 *
 *  · when her accord lands, custody judges again the payment it already
 *    received for this order — the provider's word, as Shop+ forwarded it —
 *    and counts it then;
 *  · a window opened because the money was not ready (« Argent pas prêt »,
 *    « Panne du paiement »), which comes after her accord, does not end on
 *    her fault once her payment is counted: its end is refused by name.
 *
 * A window she opened by changing her mind keeps today's road home, and a
 * payment that names another order changes nothing here. Driven on the real
 * bundled custody Worker; the outcome is asked of the ledger, the events and
 * the object's own stored table.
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

const PAS_ATTENDU = { status: 409, json: { ok: false, reason: 'door_signal_not_awaited' } };

describe('her accord counts the payment already received', () => {
  it('her accord, then « Argent pas prêt », then her payment: counted at once, the window end is refused as paid, and her code hands it over', async () => {
    const p = ouvrir('c1-fenetre');
    const O = 'ord-avant-accord-fenetre';
    await aLaPorte(p.mf, O, DOOR);
    expect((await accord(p.mf, O)).json).toEqual({ ok: true, kind: 'accepted' });
    expect((await refus(p.mf, O, 'r-1', 'insufficient_balance')).json).toMatchObject({ ok: true, kind: 'window_opened' });
    expect((await paye(p.mf, O, 0)).status, 'her payment inside the window').toBe(200);

    expect(await resultats(p.mf, O), 'her payment is counted at once').toContain('door_payment_confirmed');
    expect(await paye(p.mf, O, 1), 'Shop+ hears it is already counted, and stops').toEqual({ status: 200, json: { ok: true, duplicate: true } });
    const fin = await delai(p.mf, O, 'x-1');
    expect({ status: fin.status, json: fin.json }).toEqual({ status: 409, json: { ok: false, reason: 'door_already_paid' } });
    expect((await remise(p.mf, O, 'd-1')).json).toMatchObject({ ok: true, status: 'custody_with_customer' });
    expect((await registre(p.mf, O)).custodian).toBe('customer');
    expect((await evenements(p.mf, O)).map((e) => e.name)).not.toContain('delivery.refused.v1');
    await p.redemarrer();
    await sain(p.mf, O);
  }, 90_000);

  it('no window at all: her payment lands first, her accord counts it, her code hands it over', async () => {
    const p = ouvrir('c1-direct');
    const O = 'ord-avant-accord-direct';
    await aLaPorte(p.mf, O, DOOR);
    expect(await paye(p.mf, O, 0)).toEqual(PAS_ATTENDU);
    expect((await accord(p.mf, O)).json).toEqual({ ok: true, kind: 'accepted' });
    expect(await resultats(p.mf, O)).toContain('door_payment_confirmed');
    expect((await remise(p.mf, O, 'd-1')).json).toMatchObject({ ok: true, status: 'custody_with_customer' });
    await p.redemarrer();
    await sain(p.mf, O);
  }, 90_000);

  it('control — a prepaid order owes nothing at her door: a payment forwarded for it stays « not awaited », and her accord writes only itself', async () => {
    const p = ouvrir('c1-prepaye');
    const O = 'ord-avant-accord-prepaye';
    await aLaPorte(p.mf, O, PREPAID);
    expect(await paye(p.mf, O, 0)).toEqual(PAS_ATTENDU);
    const avant = lignesDuJournal(p.dir).rows;
    expect((await accord(p.mf, O)).json).toEqual({ ok: true, kind: 'accepted' });
    expect(lignesDuJournal(p.dir).rows, 'her accord is the one row written: judged again, the payment is still not awaited').toBe(avant + 1);
    expect(await resultats(p.mf, O)).not.toContain('door_payment_confirmed');
    expect((await remise(p.mf, O, 'd-1')).json).toMatchObject({ ok: true, status: 'custody_with_customer' });
    await p.redemarrer();
    await sain(p.mf, O);
  }, 90_000);
});

describe('a money window does not end on her fault once her payment is counted', () => {
  for (const raison of ['insufficient_balance', 'provider_failure']) {
    it(`her accord, then « ${raison} », then her payment: the window end is refused by name and writes only its own refusal; her payment is counted`, async () => {
      const p = ouvrir(`c2-${raison}`);
      const O = `ord-attend-accord-${raison}`;
      await aLaPorte(p.mf, O, DOOR);
      expect((await accord(p.mf, O)).json).toEqual({ ok: true, kind: 'accepted' });
      expect((await refus(p.mf, O, 'r-1', raison)).json).toMatchObject({ ok: true, kind: 'window_opened' });
      expect((await paye(p.mf, O, 0)).status, 'her payment inside the window').toBe(200);
      const avant = { lignes: lignesDuJournal(p.dir), resultats: await resultats(p.mf, O) };

      const fin = await delai(p.mf, O, 'x-1');
      expect({ status: fin.status, json: fin.json }).toEqual({ status: 409, json: { ok: false, reason: 'door_already_paid' } });
      expect(lignesDuJournal(p.dir).rows, 'the refused end writes its own refusal, nothing more').toBe(avant.lignes.rows + 1);
      expect(await resultats(p.mf, O)).toEqual(avant.resultats);

      expect(await resultats(p.mf, O)).toContain('door_payment_confirmed');
      expect((await remise(p.mf, O, 'd-1')).json).toMatchObject({ ok: true, status: 'custody_with_customer' });
      expect((await evenements(p.mf, O)).map((e) => e.name)).not.toContain('delivery.refused.v1');
      await p.redemarrer();
      await sain(p.mf, O);
    }, 90_000);
  }

  it('control — a window she opened by changing her mind keeps today\'s road: home, fee kept, and her payment raises the refund alert', async () => {
    const p = ouvrir('c2-avis');
    const O = 'ord-attend-accord-avis';
    await aLaPorte(p.mf, O, DOOR);
    expect((await refus(p.mf, O, 'r-1', 'change_of_mind')).json).toMatchObject({ ok: true, kind: 'window_opened' });
    expect(await paye(p.mf, O, 0)).toEqual(PAS_ATTENDU);
    expect((await delai(p.mf, O, 'x-1')).json).toMatchObject({ ok: true, kind: 'window_expired', outcome: { family: 'return', reasonCode: 'change_of_mind' } });
    expect((await retourOuvert(p.mf, O, 'ro-1')).status).toBe(200);
    const refuse = (await evenements(p.mf, O)).filter((e) => e.name === 'delivery.refused.v1');
    expect(refuse.map((e) => e.payload)).toEqual([expect.objectContaining({ fault_class: 'buyer', fee_retained: true })]);
    expect((await paye(p.mf, O, 1)).json).toEqual({ ok: false, reason: 'door_signal_course_settled' });
    expect(await alertes(p.mf, O, 'door_paid_but_course_refused')).toHaveLength(1);
    await sain(p.mf, O);
  }, 90_000);

  it('control — a payment that names another order neither holds the window nor is counted', async () => {
    const p = ouvrir('c2-autre');
    const O = 'ord-attend-accord-autre';
    await aLaPorte(p.mf, O, DOOR);
    expect((await accord(p.mf, O)).json).toEqual({ ok: true, kind: 'accepted' });
    expect((await refus(p.mf, O, 'r-1', 'insufficient_balance')).json).toMatchObject({ ok: true, kind: 'window_opened' });
    expect(await paye(p.mf, O, 0, { evt: 'evt-une-autre', payload: { order_id: 'ord-une-autre-commande' } })).toEqual(PAS_ATTENDU);
    expect(await resultats(p.mf, O)).not.toContain('door_payment_confirmed');
    expect((await delai(p.mf, O, 'x-1')).json).toMatchObject({ ok: true, kind: 'window_expired', outcome: { family: 'return', reasonCode: 'insufficient_balance' } });
    await sain(p.mf, O);
  }, 90_000);
});
