import { afterEach, describe, expect, it } from 'vitest';
import {
  ALL_PASS, CUSTODY_OPS, LOC, SUPPLIER, T, VERIFY, WIN, accepter, appPorts, attendre, banc, commande, confier, coursier, gardien, intake, livrerArticle, moi, ops,
  prisEnCharge, riderCustody, stockes, tableau,
  type Banc, type Json,
} from './banc-deux';

/**
 * ═══ « CE COURSIER NE PORTE JAMAIS POUR CE FOURNISSEUR » ═══
 *
 * Founder choice 10: on his riders desk, a short list « this rider never
 * carries for this supplier ». Séra keeps it in the rider book, keyed by the
 * rider and the supplier's bare reference (the readiness message's
 * `supplierRef`; never a phone, never a name), behind the founder's key:
 *
 *   GET  /ops/riders/exclusions → { ok, exclusions: [{ riderId, supplierId, at }] }
 *   POST /ops/riders/exclusions { riderId, supplierId, exclu }
 *        → 200 { ok, status: 'exclu',  riderId, supplierId, at, duplicate }
 *        → 200 { ok, status: 'retire', riderId, supplierId, duplicate }
 *        → 400 { ok: false, reason: 'malformed' } · 404 { ok: false, reason: 'unknown_rider' } (adding)
 *
 * Séra then refuses such a course where a rider takes or checks the parcel:
 *
 *  · the founder's « Confier » (`/ops/assign`) — 409 `rider_excluded_for_supplier`,
 *    naming the orders, and nothing is given;
 *  · the pickup check and the seal at custody — 403 `rider_excluded_for_supplier`,
 *    and nothing reaches the file.
 *
 * Never on the road or at her door: a parcel he already sealed is his until
 * it is handed over (SE-I04, one current custodian). Accepting the course is
 * not refused either — it moves no parcel.
 *
 * Both real Workers, wired to each other (banc-deux); the outcome asked of
 * the logistics book, the rider's own session and custody's ledger.
 */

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

const exclure = (b: Banc, riderId: string, supplierId: string, exclu = true) => ops(b, '/ops/riders/exclusions', { riderId, supplierId, exclu });
const REFUS_GARDE = { status: 403, json: { ok: false, reason: 'rider_excluded_for_supplier' } };

async function codes(b: Banc, code: string): Promise<{ codeVerification: string; codeScelle: string }> {
  const s = await attendre(async () => {
    const lu = await appPorts(b).session.signIn(code);
    return lu.ok ? lu.session.assignment : null;
  }, (a) => typeof a?.codeVerification === 'string', 'the rider never held his course codes');
  return { codeVerification: s!.codeVerification as string, codeScelle: s!.codeScelle as string };
}
async function chaineOuverte(b: Banc, o: string): Promise<void> {
  await attendre(async () => {
    const res = await b.custody.dispatchFetch(`http://custody/ops/ledger?orderId=${o}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
    await res.text();
    return res.status;
  }, (s) => s === 200, `custody chain ${o} never opened`);
}
async function controlesDe(b: Banc, o: string): Promise<Json[]> {
  const res = await b.custody.dispatchFetch(`http://custody/ops/attestations?orderId=${o}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
  return ((await res.json()) as Json)['attestations'] as Json[];
}
const verifier = (b: Banc, code: string, orderId: string, codeVerification: string, id: string) =>
  riderCustody(b, '/rider/verification', code, {
    orderId, command_id: id, presentedPickupCode: codeVerification, checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${id}`,
  });
const sceller = (b: Banc, code: string, orderId: string, codeScelle: string, id: string) =>
  riderCustody(b, '/rider/custody/begin', code, { orderId, command_id: id, custodySealId: codeScelle, sealPhotoRefs: [] });
const net = (r: { status: number; json: Json }) => ({ status: r.status, json: r.json });
/** Custody's course question, asked of the book on custody's own key. */
async function question(b: Banc, code: string, orderId: string): Promise<{ status: number; json: Json }> {
  const res = await b.logistics.dispatchFetch('http://logistics/verify/rider-code', {
    method: 'POST', headers: { Authorization: `Bearer ${VERIFY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ code, orderId }),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

describe('the founder\'s list « this rider never carries for this supplier »', () => {
  it('the door: added once, read back, kept across a restart, taken off; an unknown rider, a bad body and a missing key are refused', async () => {
    const b = ouvrir();
    const R = 'rider-exclu-porte';
    await coursier(b, R, 'xp');

    expect(net(await exclure(b, 'rider-inconnu', SUPPLIER)), 'an unknown rider').toEqual({ status: 404, json: { ok: false, reason: 'unknown_rider' } });
    for (const [nom, body] of [
      ['no exclu', { riderId: R, supplierId: SUPPLIER }],
      ['a supplier reference with a space', { riderId: R, supplierId: 'F 0012', exclu: true }],
      ['an empty supplier reference', { riderId: R, supplierId: '', exclu: true }],
      ['no rider', { supplierId: SUPPLIER, exclu: true }],
      ['a name and a phone beside it', { riderId: R, supplierId: SUPPLIER, exclu: true, name: 'Awa', phone: '70123456' }],
    ] as const) {
      expect(net(await ops(b, '/ops/riders/exclusions', body)), nom).toEqual({ status: 400, json: { ok: false, reason: 'malformed' } });
    }
    const sansCle = await b.logistics.dispatchFetch('http://logistics/ops/riders/exclusions', { headers: { Authorization: 'Bearer pas-la-cle' } });
    expect({ status: sansCle.status, json: await sansCle.json() }, 'without the founder\'s key').toEqual({ status: 401, json: { error: 'unauthorized' } });

    const ajout = await exclure(b, R, SUPPLIER);
    expect(ajout.status, JSON.stringify(ajout.json)).toBe(200);
    expect(ajout.json).toEqual({ ok: true, status: 'exclu', riderId: R, supplierId: SUPPLIER, at: expect.any(String), duplicate: false });
    const at = ajout.json['at'];
    expect(net(await exclure(b, R, SUPPLIER)), 'the same line again').toEqual({ status: 200, json: { ok: true, status: 'exclu', riderId: R, supplierId: SUPPLIER, at, duplicate: true } });
    expect(stockes(b.dir, 'coursier-exclusions:v1:').get(`coursier-exclusions:v1:${R}`), 'one record per rider in the book').toEqual({ riderId: R, fournisseurs: { [SUPPLIER]: at } });

    await b.redemarrer();
    expect(net(await ops(b, '/ops/riders/exclusions')), 'read back after a restart').toEqual({ status: 200, json: { ok: true, exclusions: [{ riderId: R, supplierId: SUPPLIER, at }] } });

    expect(net(await exclure(b, R, SUPPLIER, false))).toEqual({ status: 200, json: { ok: true, status: 'retire', riderId: R, supplierId: SUPPLIER, duplicate: false } });
    expect(net(await exclure(b, R, SUPPLIER, false)), 'taken off again').toEqual({ status: 200, json: { ok: true, status: 'retire', riderId: R, supplierId: SUPPLIER, duplicate: true } });
    expect(net(await ops(b, '/ops/riders/exclusions'))).toEqual({ status: 200, json: { ok: true, exclusions: [] } });
  }, 120_000);

  it('« Confier » to a rider on the list for that supplier is refused by name and nothing is given; another rider, or the same rider for another supplier, is given the course', async () => {
    const b = ouvrir();
    const R = 'rider-exclu-confier';
    const R2 = 'rider-exclu-autre';
    const O = 'ord-exclu-confier';
    await coursier(b, R, 'xc');
    await coursier(b, R2, 'xc2');
    expect((await exclure(b, R, SUPPLIER)).status).toBe(200);
    expect((await exclure(b, R2, 'F-0099')).status, 'R2 is on the list for another supplier only').toBe(200);
    const taskId = await commande(b, [O], 'xc');

    const refus = await ops(b, '/ops/assign', { command_id: 'xc-a', taskId, riderId: R });
    expect(net(refus)).toEqual({ status: 409, json: { ok: false, reason: 'rider_excluded_for_supplier', orderIds: [O] } });
    const board = await tableau(b);
    expect((board['assignments'] as Json[]).filter((a) => a['riderId'] === R), 'nothing given to him').toEqual([]);
    expect((board['queued'] as Json[]).map((q) => q['taskId']), 'the task still waits').toEqual([taskId]);

    const donne = await ops(b, '/ops/assign', { command_id: 'xc-a2', taskId, riderId: R2 });
    expect(donne.status, JSON.stringify(donne.json)).toBe(200);
  }, 120_000);

  it('a supplier whose reference is a word every object knows (« constructor »): with an empty list nobody is refused, and the founder can put it on the list and take it off', async () => {
    const b = ouvrir();
    const R = 'rider-exclu-mot';
    const O = 'ord-exclu-mot';
    const MOT = 'constructor';
    const code = await coursier(b, R, 'xm');
    expect((await intake(b, '/intake/funding', { orderId: O, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T })).status).toBe(200);
    expect((await intake(b, '/intake/readiness', { orderId: O, ready: true, asOf: T, supplierRef: MOT })).status).toBe(200);
    const tache = await ops(b, '/ops/task', { command_id: 'xm-t', orderId: O, location: LOC, window: WIN });
    expect(tache.status, JSON.stringify(tache.json)).toBe(200);
    expect(net(await ops(b, '/ops/riders/exclusions')), 'the list is empty').toEqual({ status: 200, json: { ok: true, exclusions: [] } });

    const donne = await ops(b, '/ops/assign', { command_id: 'xm-a', taskId: tache.json['taskId'], riderId: R });
    expect(donne.status, `nobody is on the list, « Confier » gives the course: ${JSON.stringify(donne.json)}`).toBe(200);
    await accepter(b, code, (donne.json['assignment'] as Json)['assignmentId'] as string, O, 'xm');
    expect(await question(b, code, O), 'custody is told he is not on the list').toEqual({ status: 200, json: { ok: true, riderId: R, courseAcceptee: true } });

    expect(net(await exclure(b, R, MOT, false)), 'taken off while never on it: nothing to take off').toEqual({ status: 200, json: { ok: true, status: 'retire', riderId: R, supplierId: MOT, duplicate: true } });
    const ajout = await exclure(b, R, MOT);
    expect(ajout.json, 'put on the list, and kept').toEqual({ ok: true, status: 'exclu', riderId: R, supplierId: MOT, at: expect.any(String), duplicate: false });
    expect(net(await ops(b, '/ops/riders/exclusions'))).toEqual({ status: 200, json: { ok: true, exclusions: [{ riderId: R, supplierId: MOT, at: ajout.json['at'] }] } });
    expect(await question(b, code, O), 'now on the list').toEqual({ status: 200, json: { ok: true, riderId: R, courseAcceptee: true, fournisseurExclu: true } });
    expect(net(await exclure(b, R, MOT, false))).toEqual({ status: 200, json: { ok: true, status: 'retire', riderId: R, supplierId: MOT, duplicate: false } });
    expect(net(await ops(b, '/ops/riders/exclusions'))).toEqual({ status: 200, json: { ok: true, exclusions: [] } });
  }, 120_000);

  it('put on the list after the course was given: accepting still works, his check is refused by name and nothing reaches the file; the founder takes him off and the same check goes', async () => {
    const b = ouvrir();
    const R = 'rider-exclu-controle';
    const O = 'ord-exclu-controle';
    const code = await coursier(b, R, 'xk');
    const assignmentId = await confier(b, await commande(b, [O], 'xk'), R, 'xk');
    expect((await exclure(b, R, SUPPLIER)).status).toBe(200);
    await accepter(b, code, assignmentId, O, 'xk');
    await chaineOuverte(b, O);
    const c = await codes(b, code);

    expect(await question(b, code, O), 'the book\'s answer to custody\'s course question').toEqual({ status: 200, json: { ok: true, riderId: R, courseAcceptee: true, fournisseurExclu: true } });

    expect(net(await verifier(b, code, O, c.codeVerification, 'xk-v')), 'his check').toEqual(REFUS_GARDE);
    expect(await controlesDe(b, O), 'no check reached the file').toEqual([]);
    expect((await gardien(b, O)) ?? null).toBeNull();

    expect((await exclure(b, R, SUPPLIER, false)).status).toBe(200);
    // Off the list, the same course's answer carries no such key: exactly what
    // an older logistics, and custody's stand-ins, answer.
    expect(await question(b, code, O), 'off the list').toEqual({ status: 200, json: { ok: true, riderId: R, courseAcceptee: true } });
    expect((await verifier(b, code, O, c.codeVerification, 'xk-v2')).json['kind'], 'off the list, the check goes').toBe('accepted');
  }, 180_000);

  it('checked, then put on the list: his seal is refused by name and nobody holds the parcel', async () => {
    const b = ouvrir();
    const R = 'rider-exclu-sceau';
    const O = 'ord-exclu-sceau';
    const code = await coursier(b, R, 'xs');
    const assignmentId = await confier(b, await commande(b, [O], 'xs'), R, 'xs');
    await accepter(b, code, assignmentId, O, 'xs');
    await chaineOuverte(b, O);
    const c = await codes(b, code);
    expect((await verifier(b, code, O, c.codeVerification, 'xs-v')).json['kind']).toBe('accepted');

    expect((await exclure(b, R, SUPPLIER)).status).toBe(200);
    expect(net(await sceller(b, code, O, c.codeScelle, 'xs-b')), 'his seal').toEqual(REFUS_GARDE);
    expect(String((await gardien(b, O)) ?? ''), 'no courier holds it').not.toMatch(/^courier:/);
  }, 180_000);

  it('control — sealed, then put on the list: never refused on the road or at her door; he hands it over and the course ends', async () => {
    const b = ouvrir();
    const R = 'rider-exclu-route';
    const O = 'ord-exclu-route';
    const code = await coursier(b, R, 'xr');
    const assignmentId = await confier(b, await commande(b, [O], 'xr'), R, 'xr');
    await accepter(b, code, assignmentId, O, 'xr');
    const { codeScelle, chains } = await prisEnCharge(b, [O], code);

    expect((await exclure(b, R, SUPPLIER)).status).toBe(200);
    expect(await gardien(b, O)).toBe(`courier:${R}`);
    await livrerArticle(b, O, code, chains[O]!, codeScelle);
    await attendre(async () => (await moi(b, code))['assignment'], (a) => a === null, 'the course never ended once the parcel was handed over');
    expect(await gardien(b, O)).toBe('customer');
  }, 180_000);
});
