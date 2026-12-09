import { afterEach, describe, expect, it } from 'vitest';
import { LIVREE_KEY, SUPPLIER, T, banc, intake, ops, tableau, type Banc, type Json } from './banc-deux';
import { ecrireStocke, lu } from './retrait-ancien';

/**
 * ═══ EVERY ORDER RETIRED WHOLE SAYS SO IN ITS OWN COLD RECORD ═══
 *
 * The mark « this whole order was retired » is kept twice this release: hot,
 * in the values every request loads, and cold, in the order's own record
 * `retrait:v1:<orderId>` (retrait-froid.e2e). The hot copy can only stop once
 * the cold one says the same for EVERY order — so this proves, by reading the
 * stored values themselves:
 *
 *   · an article first retired alone, then its whole package: the article
 *     had nothing left to sweep, and its cold record still said « one article
 *     alone » while the hot mark said « whole »;
 *   · an order an older release retired, hot mark only: when the object
 *     wakes, its cold record is written from the hot mark.
 *
 * Each case then takes the hot mark off by hand, on the stopped object, and
 * asks the door that reads it: custody's « return opened » must still hear
 * « no course will carry it » from the cold record alone.
 */

let b: Banc | undefined;
afterEach(async () => {
  await b?.fermer();
  b = undefined;
});

const plusTard = new Date(Date.parse(T) + 60_000).toISOString();

const retourOuvert = async (b: Banc, O: string, id: string) => {
  const res = await b.logistics.dispatchFetch('http://logistics/produce/retour-ouvert', {
    method: 'POST',
    headers: { Authorization: `Bearer ${LIVREE_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ command_id: id, orderId: O, at: plusTard }),
  });
  return { status: res.status, json: (await res.json()) as Json };
};

type Projections = { readiness: Json; retires: Json; retiresEntiers: Json } & Json;

/** The hot marks of these orders taken off, on the stopped object. */
const sansMarqueChaude = (orderIds: readonly string[]) => (dir: string) => {
  const proj = lu<Projections>(dir, 'snap:projections:v1')!;
  for (const o of orderIds) {
    expect(proj.retiresEntiers[o], `${o}'s hot mark was there to take off`).toBe(true);
    delete proj.retiresEntiers[o];
  }
  expect(ecrireStocke(dir, 'snap:projections:v1', proj)).toBe(1);
};

describe('every order retired whole is marked whole in its cold record — the real Worker', () => {
  it('an article retired alone, then its whole package: both cold records say « whole »', async () => {
    b = banc();
    const [A, B] = ['ord-rfe-a', 'ord-rfe-b'];
    const colis = { packageId: 'col-rfe', orderIds: [A, B] };
    const annuler = (o: string) => intake(b!, '/intake/funding', { orderId: o, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: plusTard, package: colis });
    for (const o of [A, B]) {
      expect((await intake(b, '/intake/funding', { orderId: o, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T, package: colis })).status).toBe(200);
      expect((await intake(b, '/intake/readiness', { orderId: o, ready: true, asOf: T, supplierRef: SUPPLIER })).status).toBe(200);
    }
    // Shop+ cancels one article; the desk retires it alone (its mate is still paid).
    expect((await annuler(A)).status).toBe(200);
    expect((await ops(b, '/ops/order/retirer', { command_id: 'rfe-a', orderId: A })).json).toMatchObject({ ok: true, status: 'retire' });
    expect(lu<Json>(b.dir, `retrait:v1:${A}`), 'one article alone: its record, not « whole »').toMatchObject({ orderId: A });
    expect(lu<Json>(b.dir, `retrait:v1:${A}`)!['entier']).toBeUndefined();

    // Then the other is cancelled, and the desk retires the whole package.
    expect((await annuler(B)).status).toBe(200);
    expect((await ops(b, '/ops/order/retirer', { command_id: 'rfe-b', orderId: B, colisEntier: true })).json).toMatchObject({ ok: true, status: 'retire' });
    const proj = lu<Projections>(b.dir, 'snap:projections:v1')!;
    expect([proj.retiresEntiers[A], proj.retiresEntiers[B]], 'the hot marks').toEqual([true, true]);
    for (const o of [A, B]) {
      expect(lu<Json>(b.dir, `retrait:v1:${o}`), `${o}'s cold record says « whole »`).toMatchObject({ orderId: o, entier: true });
    }

    await b.redemarrer(sansMarqueChaude([A, B]));
    for (const [o, id] of [[A, 'rfe-ro-a'], [B, 'rfe-ro-b']] as const) {
      expect(await retourOuvert(b, o, id), `${o}, read from its cold record alone`).toEqual({ status: 200, json: { ok: true, status: 'aucune_course' } });
    }
  }, 120_000);

  it('an order an older release retired with the hot mark only: once the object wakes, its cold record says « whole »', async () => {
    b = banc();
    const O = 'ord-rfc';
    expect((await intake(b, '/intake/readiness', { orderId: O, ready: true, asOf: T, supplierRef: SUPPLIER })).status).toBe(200);
    // That release's « Retirer », on the stopped object: the order's facts gone, the hot mark written, nothing cold.
    await b.redemarrer((dir) => {
      const proj = lu<Projections>(dir, 'snap:projections:v1')!;
      delete proj.readiness[O];
      proj.retiresEntiers[O] = true;
      expect(ecrireStocke(dir, 'snap:projections:v1', proj)).toBe(1);
    });
    expect(lu<Json>(b.dir, `retrait:v1:${O}`), 'nothing cold before it wakes').toBeUndefined();

    await tableau(b);
    expect(lu<Json>(b.dir, `retrait:v1:${O}`), 'written from the hot mark').toMatchObject({ orderId: O, entier: true });
    expect(lu<Projections>(b.dir, 'snap:projections:v1')!.retiresEntiers[O], 'the hot mark stays this release').toBe(true);

    await b.redemarrer(sansMarqueChaude([O]));
    expect(await retourOuvert(b, O, 'rfc-ro1'), 'read from its cold record alone').toEqual({ status: 200, json: { ok: true, status: 'aucune_course' } });
    // An order nobody retired is still not settled: custody sends again.
    expect(await retourOuvert(b, 'ord-rfc-jamais', 'rfc-ro2')).toEqual({ status: 409, json: { ok: false, reason: 'aucune_course' } });
  }, 120_000);
});
