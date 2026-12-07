import { rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { DOOR, accord, aLaPorte, lignesDuJournal, paye, porte, registre, remise, resultats, sain, type Porte } from './porte-banc';

/**
 * ═══ ONLY A FUNDED DOOR PAYMENT OPENS HER DOOR ═══
 *
 * Shop+ forwards the provider's confirmation of the door leg. Custody judges
 * the event's name, its sender class, its order — and that the provider says
 * the money is there: held or captured. Any other status (a payment still
 * pending, one refunded) is refused by name before anything is written, so
 * her code never hands the parcel over on it and the at-least-once sender
 * stops. The amount is Shop+'s to judge against its quote before it
 * forwards: Séra restates none (SE-I09). Driven on the real bundled custody
 * Worker; the outcome is asked of the object's stored file and its ledger.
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

describe('the provider must say the money is there', () => {
  for (const status of ['pending', 'refunded']) {
    it(`a « ${status} » confirmation is refused by name, nothing is written, and her code still waits`, async () => {
      const p = ouvrir(`statut-${status}`);
      const O = `ord-statut-${status}`;
      await aLaPorte(p.mf, O, DOOR);
      expect((await accord(p.mf, O)).json).toEqual({ ok: true, kind: 'accepted' });
      const avant = lignesDuJournal(p.dir);

      const signal = await paye(p.mf, O, 0, { payload: { status, amount: 1 } });
      expect(signal).toEqual({ status: 409, json: { ok: false, reason: 'door_signal_invalid' } });
      expect(lignesDuJournal(p.dir), 'nothing is written for a refused confirmation').toEqual(avant);
      expect(await resultats(p.mf, O)).not.toContain('door_payment_confirmed');

      const drop = await remise(p.mf, O, 'd-1');
      expect(drop.json).toMatchObject({ ok: false, reason: 'door_payment_not_confirmed' });
      expect((await registre(p.mf, O)).custodian).toBe('courier:rider-porte-banc-1');
      await p.redemarrer();
      await sain(p.mf, O);
    }, 90_000);
  }

  for (const status of ['captured', 'held']) {
    it(`control — a « ${status} » confirmation pays the door leg, and her code then hands it over`, async () => {
      const p = ouvrir(`statut-ok-${status}`);
      const O = `ord-statut-ok-${status}`;
      await aLaPorte(p.mf, O, DOOR);
      expect((await accord(p.mf, O)).json).toEqual({ ok: true, kind: 'accepted' });
      expect(await paye(p.mf, O, 0, { payload: { status } })).toEqual({ status: 200, json: { ok: true, duplicate: false } });
      expect(await resultats(p.mf, O)).toContain('door_payment_confirmed');
      expect((await remise(p.mf, O, 'd-1')).json).toMatchObject({ ok: true, status: 'custody_with_customer' });
      expect((await registre(p.mf, O)).custodian).toBe('customer');
      await sain(p.mf, O);
    }, 90_000);
  }
});
