import { afterEach, describe, expect, it } from 'vitest';
import {
  accepter, attendre, banc, commande, confier, coursier, gardien, intake, moi, ops, prisEnCharge, stockes,
  type Banc, type Json,
} from './banc-deux';

/**
 * ═══ A CANCEL THAT MEETS A SEALED PARCEL IS TOLD TO THE FOUNDER ═══
 *
 * Founder choice: « Annuler et rembourser » keeps working after « prêt »
 * until a rider has sealed the parcel. Once sealed, the parcel is the
 * rider's: the cancel moves nothing of its road, its custody or its money
 * (SE-I04, one current custodian; evidence and alerts never release
 * anything). What changes is that the founder is told: ONE line on his
 * alerts read, `order_cancelled_after_seal`, per order, dated when Séra
 * received the cancel. The same cancel sent again is the same line.
 *
 * For an order carried alone, and for one article of a bag. A cancel that
 * lands before the seal raises no such line.
 *
 * Both real Workers, wired to each other (banc-deux); the outcome asked of
 * the founder's read, the stored alert, custody's ledger and the rider's own
 * session.
 */

const T2 = '2026-12-03T09:30:00.000Z';
const SCENARIO = 'order_cancelled_after_seal';

let ouverts: Banc[] = [];
afterEach(async () => {
  await Promise.all(ouverts.map((b) => b.fermer()));
  ouverts = [];
});
function ouvrir(): Banc {
  const b = banc();
  ouverts.push(b);
  return b;
}

const annuler = (b: Banc, orderId: string) => intake(b, '/intake/funding', { orderId, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: T2 });

async function lignes(b: Banc, orderId: string): Promise<Json[]> {
  const lu = await ops(b, '/ops/alertes');
  expect(lu.status, JSON.stringify(lu.json)).toBe(200);
  return (lu.json['alertes'] as Json[]).filter((a) => a['orderId'] === orderId && a['scenario'] === SCENARIO);
}
const stockee = (b: Banc, orderId: string): unknown => stockes(b.dir, `alerte:v1:${SCENARIO}:`).get(`alerte:v1:${SCENARIO}:${orderId}`);

async function courseScellee(b: Banc, orderIds: string[], R: string, tag: string): Promise<{ code: string; assignmentId: string }> {
  const code = await coursier(b, R, tag);
  const taskId = await commande(b, orderIds, tag);
  const assignmentId = await confier(b, taskId, R, tag);
  await accepter(b, code, assignmentId, orderIds[0]!, tag);
  return { code, assignmentId };
}

describe('a cancel that meets a sealed parcel raises one line for the founder', () => {
  it('an order carried alone, sealed, then cancelled: one line on his read, stored once; the same cancel again stays one line; the parcel, his course and custody do not move', async () => {
    const b = ouvrir();
    const O = 'ord-annule-scelle-seul';
    const R = 'rider-annule-scelle-seul';
    const { code, assignmentId } = await courseScellee(b, [O], R, 'as');
    await prisEnCharge(b, [O], code);

    const avant = Date.now();
    expect((await annuler(b, O)).status).toBe(200);
    const [ligne, ...autres] = await lignes(b, O);
    expect(autres, 'one line for one order').toEqual([]);
    expect(ligne, 'the founder is told').toEqual({ id: `${SCENARIO}:${O}`, scenario: SCENARIO, orderId: O, since: expect.any(String) });
    const since = Date.parse(String(ligne!['since']));
    expect(since >= avant - 1_000 && since <= Date.now() + 1_000, 'dated when Séra received the cancel').toBe(true);
    expect(stockee(b, O), 'stored once, with no amount and no person').toEqual({ ...ligne, recuAt: expect.any(String) });

    expect((await annuler(b, O)).status, 'the same cancel again').toBe(200);
    expect(await lignes(b, O), 'still the one line, its date unchanged').toEqual([ligne]);

    expect(await gardien(b, O), 'the parcel stays his').toBe(`courier:${R}`);
    expect(((await moi(b, code))['assignment'] as Json | null)?.['assignmentId'], 'his course stays').toBe(assignmentId);
    expect(JSON.stringify(ligne)).not.toMatch(/rider-|supplier-|amount|montant/);
  }, 120_000);

  it('one article of a bag, sealed, then cancelled: one line for that article only; the book writes no ending for it and the bag stays his', async () => {
    const b = ouvrir();
    const A = 'ord-annule-scelle-sac-a';
    const B = 'ord-annule-scelle-sac-b';
    const R = 'rider-annule-scelle-sac';
    const { code, assignmentId } = await courseScellee(b, [A, B], R, 'ab');
    await prisEnCharge(b, [A, B], code);

    expect((await annuler(b, B)).status).toBe(200);
    expect(await lignes(b, B), 'the founder is told about B').toEqual([{ id: `${SCENARIO}:${B}`, scenario: SCENARIO, orderId: B, since: expect.any(String) }]);
    expect(await lignes(b, A), 'nothing about A').toEqual([]);

    const colis = stockes(b.dir, 'snap:colis-courses:v1').get('snap:colis-courses:v1') as Record<string, { reglement: Record<string, string> }> | undefined;
    expect(colis?.[assignmentId]?.reglement ?? {}, 'no ending written for the sealed article').toEqual({});
    expect(await gardien(b, B)).toBe(`courier:${R}`);
    expect(await gardien(b, A)).toBe(`courier:${R}`);
  }, 120_000);

  it('control — cancelled before the seal (checked, not sealed): no such line', async () => {
    const b = ouvrir();
    const O = 'ord-annule-avant-sceau';
    const R = 'rider-annule-avant-sceau';
    const { code } = await courseScellee(b, [O], R, 'av');
    await prisEnCharge(b, [O], code, { sceller: false });

    expect((await annuler(b, O)).status).toBe(200);
    await attendre(async () => (await moi(b, code))['assignment'], (a) => a === null, 'the course was not taken back');
    expect(await lignes(b, O)).toEqual([]);
    expect(stockee(b, O)).toBeUndefined();
  }, 120_000);
});
