import { rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DOOR, PREPAID, accord, aLaPorte, alertes, attestations, lignesDuJournal, paye, porte, preuve, registre, remise, rider, sain,
  type Porte,
} from './porte-banc';

/**
 * ═══ A REPEAT THAT CHANGES NOTHING IS ANSWERED, COUNTED, AND NOT KEPT ═══
 *
 * Founder choice: a refusal that changes nothing on the parcel is answered
 * exactly as before but is not saved as a new entry of the file; only a count
 * per kind is kept, beside the file, readable on the founder's attestations.
 * Three repeats are of that kind: a proof sent again once one is recorded, her
 * code typed again once the parcel is hers, and Shop+ sending again a door
 * payment already logged « not awaited ». Every other refusal is kept as
 * before — a wrong code counts toward its lock and must survive a restart.
 * Driven on the real bundled custody Worker; the outcome is read off the
 * object's own stored table, and the file must still verify after a restart.
 */

const N = 5;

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
const repetitions = async (p: Porte, O: string): Promise<unknown> => (await attestations(p.mf, O))['repetitions'];

describe('repeats that change nothing on the parcel', () => {
  it('a proof sent again: the same answer each time, no new entry, one count', async () => {
    const p = ouvrir('preuve');
    const O = 'ord-repete-preuve';
    await aLaPorte(p.mf, O, PREPAID);
    const avant = lignesDuJournal(p.dir);
    for (let i = 0; i < N; i += 1) {
      const r = await preuve(p.mf, O, `e-encore-${i}`);
      expect({ status: r.status, reason: r.json['reason'] }).toEqual({ status: 409, reason: 'evidence_already_submitted' });
    }
    expect(lignesDuJournal(p.dir)).toEqual(avant);
    expect(await repetitions(p, O)).toMatchObject({ evidence_already_submitted: N });
    await p.redemarrer();
    await sain(p.mf, O);
    expect(await repetitions(p, O)).toMatchObject({ evidence_already_submitted: N });
  }, 90_000);

  it('her code typed again once the parcel is hers: « déjà livrée » each time, no new entry, one count', async () => {
    const p = ouvrir('remise');
    const O = 'ord-repete-remise';
    await aLaPorte(p.mf, O, PREPAID);
    expect((await accord(p.mf, O)).status).toBe(200);
    expect((await remise(p.mf, O, 'd-1')).json).toMatchObject({ ok: true, status: 'custody_with_customer' });
    const avant = lignesDuJournal(p.dir);
    for (let i = 0; i < N; i += 1) {
      const r = await remise(p.mf, O, `d-encore-${i}`);
      expect({ status: r.status, ok: r.json['ok'], statut: r.json['status'] }).toEqual({ status: 200, ok: true, statut: 'deja_livree' });
    }
    expect(lignesDuJournal(p.dir)).toEqual(avant);
    expect(await repetitions(p, O)).toMatchObject({ deja_livree: N });
    await p.redemarrer();
    await sain(p.mf, O);
    expect((await registre(p.mf, O)).custodian).toBe('customer');
    expect(await repetitions(p, O)).toMatchObject({ deja_livree: N });
  }, 90_000);

  it('a door payment Shop+ sends again after « not awaited »: the same answer, the first kept with its one alert, the rest only counted', async () => {
    const p = ouvrir('signal');
    const O = 'ord-repete-signal';
    await aLaPorte(p.mf, O, DOOR);
    expect(await paye(p.mf, O, 0)).toEqual({ status: 409, json: { ok: false, reason: 'door_signal_not_awaited' } });
    const avant = lignesDuJournal(p.dir);
    for (let i = 1; i <= N; i += 1) {
      expect(await paye(p.mf, O, i)).toEqual({ status: 409, json: { ok: false, reason: 'door_signal_not_awaited' } });
    }
    expect(lignesDuJournal(p.dir)).toEqual(avant);
    expect(await alertes(p.mf, O, 'door_signal_mismatch')).toHaveLength(1);
    expect(await repetitions(p, O)).toMatchObject({ door_signal_not_awaited: N });
    await p.redemarrer();
    await sain(p.mf, O);
    expect(await repetitions(p, O)).toMatchObject({ door_signal_not_awaited: N });
  }, 90_000);

  it('control — a wrong code is a refusal that counts toward its lock: each one is still kept', async () => {
    const p = ouvrir('faux-code');
    const O = 'ord-repete-faux';
    await aLaPorte(p.mf, O, PREPAID);
    expect((await accord(p.mf, O)).status).toBe(200);
    const avant = lignesDuJournal(p.dir);
    for (let i = 0; i < 2; i += 1) {
      const r = await rider(p.mf, '/delivery/drop', { orderId: O, command_id: `faux-${i}`, dropCode: `PAS-LE-BON-${i}` });
      expect(r.json['ok']).toBe(false);
    }
    expect(lignesDuJournal(p.dir).rows).toBe(avant.rows + 2);
    await p.redemarrer();
    await sain(p.mf, O);
  }, 90_000);
});
