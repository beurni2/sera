import { afterEach, describe, expect, it } from 'vitest';
import { CUSTODY_OPS, controleAnnule, controleApresScelle, monde, ops, troisVerrous, verrouLu, type Monde } from './verrous-reels';

/**
 * ═══ A LOCK REACHES THE FOUNDER'S ALERTS — ONE ROW PER LOCK, AND AGAIN AFTER HIS UNLOCK ═══
 *
 * Founder's card (2026-12-02, « Lock it, you unlock »): five wrong pickup
 * checks, five wrong codes from the buyer, or five wrong key pairs at a
 * return lock that step, and he unlocks it from his console. Custody already
 * records each lock as a `reconciliation.alert.v1`; the founder must be told
 * on his alerts as he is told of a door payment refused, not only see a row
 * when he opens the board.
 *
 *   · each lock gives ONE row on `GET /ops/alertes`, named
 *     `<scenario>:<orderId>:<since>`, at custody's own instant of the lock;
 *   · the row carries the order and the instant — no code, no person;
 *   · once he has closed it and unlocked, the wrong tries that do not lock
 *     raise nothing; the fifth locks again and raises a NEW row, the first
 *     staying as he left it.
 *
 * Both real Workers (`verrous-reels.ts`); every lock is made on custody's own
 * rider door. The outcome is read from logistics' alert book, beside
 * custody's own lock read.
 */

type Json = Record<string, unknown>;
const TIMEOUT = 300_000;

let w: Monde | undefined;
afterEach(async () => {
  await w?.fermer();
  w = undefined;
});

async function custodyLit(m: Monde, orderId: string): Promise<Json> {
  const res = await m.custody.dispatchFetch(`http://custody/ops/drop-code/lock?orderId=${encodeURIComponent(orderId)}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
  return (await res.json()) as Json;
}

/** The order's open alert rows, as the founder's alerts read them. */
async function lignesDe(m: Monde, orderId: string): Promise<Json[]> {
  return ((await ops(m, '/ops/alertes')).json['alertes'] as Json[]).filter((a) => a['orderId'] === orderId);
}

async function attendreLignes(m: Monde, orderId: string, n: number): Promise<Json[]> {
  let vu: Json[] = [];
  for (let i = 0; i < 120; i += 1) {
    vu = await lignesDe(m, orderId);
    if (vu.length >= n) return vu;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`${orderId}: ${n} alert rows never came — saw ${JSON.stringify(vu)}`);
}


describe('each lock reaches the founder\'s alerts — both real Workers', () => {
  it('a locked pickup check, a locked buyer\'s code and a locked return each give ONE row, at custody\'s instant, naming only the order', async () => {
    w = await monde();
    const v = await troisVerrous(w, 'av1');
    const { X, Y } = v.colis;
    const { R } = v.retour;
    const depuisX = ((await custodyLit(w, X))['pickupCheck'] as Json)['since'] as string;
    const depuisY = (await custodyLit(w, Y))['since'] as string;
    const depuisR = ((await custodyLit(w, R))['returnHandover'] as Json)['since'] as string;
    for (const d of [depuisX, depuisY, depuisR]) expect(Number.isFinite(Date.parse(d))).toBe(true);

    expect(await attendreLignes(w, X, 1)).toEqual([
      { id: `pickup_check_locked:${X}:${depuisX}`, scenario: 'pickup_check_locked', orderId: X, since: depuisX },
    ]);
    expect(await attendreLignes(w, Y, 1)).toEqual([
      { id: `drop_code_locked:${Y}:${depuisY}`, scenario: 'drop_code_locked', orderId: Y, since: depuisY },
    ]);
    expect(await attendreLignes(w, R, 1)).toEqual([
      { id: `return_handover_locked:${R}:${depuisR}`, scenario: 'return_handover_locked', orderId: R, since: depuisR },
    ]);
    // Sent again by custody's wire (at least once), it is the same row.
    await new Promise((r) => setTimeout(r, 2_000));
    for (const o of [X, Y, R]) expect(await lignesDe(w, o)).toHaveLength(1);
  }, TIMEOUT);

  it('closed and unlocked: four wrong checks raise nothing, the fifth locks again and raises a NEW row; the first stays closed', async () => {
    w = await monde();
    const v = await troisVerrous(w, 'av2');
    const { X, riderId } = v.colis;
    const [premiere] = await attendreLignes(w, X, 1);
    expect((await ops(w, '/ops/alertes/ack', { id: premiere!['id'], by: 'fondateur' })).status).toBe(200);
    expect(await ops(w, '/ops/remise/debloquer', { command_id: 'av2-deb', orderId: X, lock: 'pickup_check' })).toEqual({ status: 200, json: { ok: true, status: 'debloque' } });

    const code = (await ops(w, '/ops/rider-code/reveal', { riderId })).json['code'] as string;
    const verifier = async (i: number) => {
      const res = await w!.custody.dispatchFetch('http://custody/rider/verification', {
        method: 'POST',
        headers: { Authorization: `Bearer ${code}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderId: X, command_id: `av2-again-${i}`, presentedPickupCode: `ENCORE-${i}`, evidenceBundleId: `ev-av2-again-${i}`, dwellSec: 150,
          checkResults: { produit_conforme: true, quantite_complete: true, emballage_intact: true },
        }),
      });
      return { status: res.status, json: (await res.json()) as Json };
    };
    for (let i = 1; i <= 4; i += 1) expect((await verifier(i)).json).toMatchObject({ reason: 'pickup_code_refused' });
    await new Promise((r) => setTimeout(r, 3_000));
    expect(await lignesDe(w, X), 'closed, and nothing new before the fifth').toEqual([]);

    expect((await verifier(5)).json).toMatchObject({ reason: 'pickup_check_locked' });
    const depuis = ((await custodyLit(w, X))['pickupCheck'] as Json)['since'] as string;
    expect(depuis).not.toBe(premiere!['since']);
    expect(await attendreLignes(w, X, 1), 'the new lock, open').toEqual([
      { id: `pickup_check_locked:${X}:${depuis}`, scenario: 'pickup_check_locked', orderId: X, since: depuis },
    ]);
    expect((await ops(w, '/ops/alertes/ack', { id: premiere!['id'], by: 'fondateur' })).json, 'the first stays as he left it')
      .toMatchObject({ ok: true, duplicate: true, alerte: { id: premiere!['id'], acknowledgedBy: 'fondateur' } });
  }, TIMEOUT);

  it('a stray check after the seal is a fifth refusal over a step already done: no lock holds, no row is raised', async () => {
    w = await monde();
    const { X } = await controleApresScelle(w, 'av3');
    expect((await verrouLu(w, X)).pickupCheck, 'the check passed: not locked').toBe(false);
    // Custody's wires run at once on an act that arms one: give them the time a real alert takes above.
    await new Promise((r) => setTimeout(r, 3_000));
    expect(await lignesDe(w, X), 'nothing to tell the founder').toEqual([]);
  }, TIMEOUT);

  it('a stray check after the right one, then the founder cancels the check: the lock holds since the stray check, and its ONE row reaches his alerts', async () => {
    w = await monde();
    const { X } = await controleAnnule(w, 'av4');
    expect((await verrouLu(w, X)).pickupCheck, 'the check is to pass again: locked').toBe(true);
    const depuis = ((await custodyLit(w, X))['pickupCheck'] as Json)['since'] as string;
    expect(Number.isFinite(Date.parse(depuis))).toBe(true);
    expect(await attendreLignes(w, X, 1)).toEqual([
      { id: `pickup_check_locked:${X}:${depuis}`, scenario: 'pickup_check_locked', orderId: X, since: depuis },
    ]);
    await new Promise((r) => setTimeout(r, 2_000));
    expect(await lignesDe(w, X), 'one row').toHaveLength(1);
  }, TIMEOUT);
});
