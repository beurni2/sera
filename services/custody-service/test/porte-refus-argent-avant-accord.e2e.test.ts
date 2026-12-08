import { rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { DOOR, accord, aLaPorte, attestations, call, delai, paye, porte, refus, remise, retourOuvert, rider, type Json, type Porte } from './porte-banc';

/**
 * ═══ A MONEY REASON AT THE DOOR COMES AFTER HER ACCORD, AT THE SERVER TOO ═══
 *
 * On a pay-at-door order, « Argent pas prêt » and « Panne du paiement » are
 * about paying for a parcel she has said she keeps. The rider's phone offers
 * them only after « La cliente est d'accord »; the custody door now keeps the
 * same order: a money reason sent before her accord is refused by name
 * (`409 inspection_not_accepted`, the existing refusal) and nothing is
 * written to her file. Her accord first, the same reason opens the window as
 * before. Driven on the real bundled custody Worker; the outcome asked of
 * the file's own log of door acts.
 *
 * The door refuses only where the spine would open a window. In each state
 * the spine already answers — delivered, custody not with the courier, a
 * return under way, her payment confirmed, a window already open — a money
 * reason gets the spine's own answer and its own logged row, as before.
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
const refusLogges = async (p: Porte, O: string): Promise<Json[]> =>
  ((await attestations(p.mf, O))['doorActs'] as Json[]).filter((a) => a['kind'] === 'door_refusal');

describe('a money reason before her accord', () => {
  it.each(['insufficient_balance', 'provider_failure'])('« %s » before her accord: refused by name, nothing written; after her accord it opens the window', async (raison) => {
    const p = ouvrir(`e3-${raison}`);
    const O = `ord-e3-${raison}`;
    await aLaPorte(p.mf, O, DOOR);

    const avant = await refus(p.mf, O, 'r-avant', raison);
    expect({ status: avant.status, json: avant.json }).toEqual({ status: 409, json: { ok: false, reason: 'inspection_not_accepted' } });
    expect(await refusLogges(p, O), 'nothing written to her file').toEqual([]);

    expect((await accord(p.mf, O)).json).toEqual({ ok: true, kind: 'accepted' });
    expect((await refus(p.mf, O, 'r-apres', raison)).json).toMatchObject({ ok: true, kind: 'window_opened' });
  }, 60_000);

  it('control — her absence needs no accord: « Personne » before any accord opens the window as before', async () => {
    const p = ouvrir('e3-absence');
    const O = 'ord-e3-absence';
    await aLaPorte(p.mf, O, DOOR);
    expect((await refus(p.mf, O, 'r-absence', 'honest_absence')).json).toMatchObject({ ok: true, kind: 'window_opened' });
  }, 60_000);
});

// porte-banc.ts's test value: the order is opened and armed under it.
const PRODUCE_KEY = 'test-produce-secret-porte-banc';
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };
const refusDe = async (p: Porte, O: string): Promise<unknown[][]> => (await refusLogges(p, O)).map((a) => [a['command_id'], a['recorded']]);
const reponse = (r: { status: number; json: Json }) => ({ status: r.status, json: r.json });

describe('a money reason where the spine already answers: its own answer and its own row, as before', () => {
  it('delivered (on this order her accord came first): « order_already_delivered », the refusal logged', async () => {
    const p = ouvrir('e3-livre');
    const O = 'ord-e3-livre';
    await aLaPorte(p.mf, O, DOOR);
    expect((await accord(p.mf, O)).json).toEqual({ ok: true, kind: 'accepted' });
    expect((await paye(p.mf, O, 0)).status).toBe(200);
    expect((await remise(p.mf, O, 'd-1')).json).toMatchObject({ ok: true, status: 'custody_with_customer' });
    expect(reponse(await refus(p.mf, O, 'r-argent', 'insufficient_balance'))).toEqual({ status: 409, json: { ok: false, reason: 'order_already_delivered' } });
    expect(await refusDe(p, O)).toEqual([['r-argent', false]]);
  }, 60_000);

  it('checked at the stall, not sealed, before her accord: « refusal_before_custody », the refusal logged', async () => {
    const p = ouvrir('e3-avant-garde');
    const O = 'ord-e3-avant-garde';
    expect((await call(p.mf, 'POST', '/produce/order/open', PRODUCE_KEY, {
      orderId: O, taskId: `task-${O}`, packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: 'supplier-porte-banc', paymentMode: DOOR,
    })).status).toBe(200);
    expect((await call(p.mf, 'POST', '/produce/secrets/arm', PRODUCE_KEY, { orderId: O, command_id: `arm-p-${O}`, kind: 'pickup_verification_code', secret: `PICKUP-${O}` })).status).toBe(200);
    expect((await rider(p.mf, '/verification', { orderId: O, command_id: `v-${O}`, presentedPickupCode: `PICKUP-${O}`, checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${O}` })).status).toBe(200);
    expect(reponse(await refus(p.mf, O, 'r-argent', 'insufficient_balance'))).toEqual({ status: 409, json: { ok: false, reason: 'refusal_before_custody' } });
    expect(await refusDe(p, O)).toEqual([['r-argent', false]]);
  }, 60_000);

  it('a return under way, before her accord: « return_in_progress », the refusal logged', async () => {
    const p = ouvrir('e3-retour');
    const O = 'ord-e3-retour';
    await aLaPorte(p.mf, O, DOOR);
    expect((await refus(p.mf, O, 'r-avis', 'change_of_mind')).json).toMatchObject({ ok: true, kind: 'window_opened' });
    expect((await delai(p.mf, O, 'x-1')).json).toMatchObject({ outcome: { family: 'return' } });
    expect((await retourOuvert(p.mf, O, 'o-1')).json).toMatchObject({ ok: true, kind: 'return_opened' });
    expect(reponse(await refus(p.mf, O, 'r-argent', 'provider_failure'))).toEqual({ status: 409, json: { ok: false, reason: 'return_in_progress' } });
    expect(await refusDe(p, O)).toEqual([['r-avis', true], ['r-argent', false]]);
  }, 60_000);

  it('her payment confirmed (on this order her accord came first): « door_already_paid », the refusal logged', async () => {
    const p = ouvrir('e3-paye');
    const O = 'ord-e3-paye';
    await aLaPorte(p.mf, O, DOOR);
    expect((await accord(p.mf, O)).json).toEqual({ ok: true, kind: 'accepted' });
    expect((await paye(p.mf, O, 0)).status).toBe(200);
    expect(reponse(await refus(p.mf, O, 'r-argent', 'insufficient_balance'))).toEqual({ status: 409, json: { ok: false, reason: 'door_already_paid' } });
    expect(await refusDe(p, O)).toEqual([['r-argent', false]]);
  }, 60_000);

  it('a window already open, before her accord: « ladder_already_open », the refusal logged', async () => {
    const p = ouvrir('e3-fenetre');
    const O = 'ord-e3-fenetre';
    await aLaPorte(p.mf, O, DOOR);
    expect((await refus(p.mf, O, 'r-absence', 'honest_absence')).json).toMatchObject({ ok: true, kind: 'window_opened' });
    expect(reponse(await refus(p.mf, O, 'r-argent', 'insufficient_balance'))).toEqual({ status: 409, json: { ok: false, reason: 'ladder_already_open' } });
    expect(await refusDe(p, O)).toEqual([['r-absence', true], ['r-argent', false]]);
  }, 60_000);
});
