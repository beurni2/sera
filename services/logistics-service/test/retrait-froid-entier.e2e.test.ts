import { afterEach, describe, expect, it } from 'vitest';
import { LIVREE_KEY, SUPPLIER, T, banc, intake, ops, tableau, type Banc, type Json } from './banc-deux';
import { ecrireStocke, lu } from './retrait-ancien';

/**
 * ═══ EVERY ORDER RETIRED WHOLE SAYS SO IN ITS OWN COLD RECORD ═══
 *
 * The mark « this whole order was retired » lives in the order's own cold
 * record `retrait:v1:<orderId>` (retrait-froid.e2e); the release before kept
 * it hot too, in the values every request loads. This proves, by reading the
 * stored values themselves, that the cold record says « whole » for EVERY
 * order and that no hot mark is written:
 *
 *   · an article first retired alone, then its whole package: the article
 *     had nothing left to sweep, and its cold record still said « one article
 *     alone »;
 *   · an order an older release retired, hot mark only: when the object
 *     wakes, its cold record is written from the hot mark, and the hot mark
 *     is gone at the next save.
 *
 * Each case then wakes the object again and asks the door that reads the
 * mark: custody's « return opened » must hear « no course will carry it ».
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

type Projections = { readiness: Json; retires: Json; retiresEntiers?: Json } & Json;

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
    expect(lu<Projections>(b.dir, 'snap:projections:v1'), 'no hot marks').not.toHaveProperty('retiresEntiers');
    for (const o of [A, B]) {
      expect(lu<Json>(b.dir, `retrait:v1:${o}`), `${o}'s cold record says « whole »`).toMatchObject({ orderId: o, entier: true });
    }

    await b.redemarrer();
    for (const [o, id] of [[A, 'rfe-ro-a'], [B, 'rfe-ro-b']] as const) {
      expect(await retourOuvert(b, o, id), `${o}, read from its cold record`).toEqual({ status: 200, json: { ok: true, status: 'aucune_course' } });
    }
  }, 120_000);

  it('an order an older release retired with the hot mark only: once the object wakes, its cold record says « whole », and the hot mark is gone at the next save', async () => {
    b = banc();
    const O = 'ord-rfc';
    expect((await intake(b, '/intake/readiness', { orderId: O, ready: true, asOf: T, supplierRef: SUPPLIER })).status).toBe(200);
    // That release's « Retirer », on the stopped object: the order's facts gone, the hot mark written, nothing cold.
    await b.redemarrer((dir) => {
      const proj = lu<Projections>(dir, 'snap:projections:v1')!;
      delete proj.readiness[O];
      (proj.retiresEntiers ??= {})[O] = true;
      expect(ecrireStocke(dir, 'snap:projections:v1', proj)).toBe(1);
    });
    expect(lu<Json>(b.dir, `retrait:v1:${O}`), 'nothing cold before it wakes').toBeUndefined();

    await tableau(b);
    expect(lu<Json>(b.dir, `retrait:v1:${O}`), 'written from the hot mark').toMatchObject({ orderId: O, entier: true });
    // The next save leaves the hot mark out, and nothing writes it back.
    expect((await intake(b, '/intake/readiness', { orderId: 'ord-rfc-autre', ready: true, asOf: T, supplierRef: SUPPLIER })).status).toBe(200);
    expect(lu<Projections>(b.dir, 'snap:projections:v1'), 'the hot mark gone').not.toHaveProperty('retiresEntiers');

    await b.redemarrer();
    expect(await retourOuvert(b, O, 'rfc-ro1'), 'read from its cold record').toEqual({ status: 200, json: { ok: true, status: 'aucune_course' } });
    // An order nobody retired is still not settled: custody sends again.
    expect(await retourOuvert(b, 'ord-rfc-jamais', 'rfc-ro2')).toEqual({ status: 409, json: { ok: false, reason: 'aucune_course' } });
  }, 120_000);
});
