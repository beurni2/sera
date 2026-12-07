import { afterEach, describe, expect, it } from 'vitest';
import {
  CUSTODY_OPS, LOC, WIN, appPorts, attendre, banc, commande, confier, accepter, coursier, gardien, intake, moi, ops, prisEnCharge, riderCustody,
  stockes, tableau,
  type Banc, type Json,
} from './banc-deux';

/**
 * ═══ A CANCEL HEARD BEFORE THE SEAL ENDS THAT ORDER'S ROAD ═══
 *
 * Founder choice: « Annuler et rembourser » keeps working after « prêt »
 * until a rider has sealed the parcel; Séra refuses the rider's pickup check
 * once it hears of the cancel. Séra hears it the way it always has — Shop+'s
 * funding fact, « cancelled », at the intake door — now also for an order
 * carried alone on a live course after readiness. For that order:
 *
 *  · its course ends with no return to the queue, and a rider left with
 *    nothing to carry is free again;
 *  · the supplier's stall check for it answers « non confirmé »;
 *  · a check already accepted but not sealed is cancelled at custody, by
 *    custody's own act for a check cancelled before the seal;
 *  · any later check or seal by the rider is refused: he no longer holds
 *    that course.
 *
 * A parcel already sealed is the rider's: the cancel changes nothing of its
 * road here (that refund is not Séra's to decide). Both real Workers, wired
 * to each other; the rider's gestures through his own app ports and custody
 * doors; the outcome is asked of the logistics book and custody's file.
 */

const T2 = '2026-12-03T09:30:00.000Z';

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

const annuler = async (b: Banc, orderId: string): Promise<Json> => {
  const r = await intake(b, '/intake/funding', { orderId, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: T2 });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return r.json;
};
const etal = async (b: Banc, orderId: string, code: unknown, id: string): Promise<Json> =>
  (await intake(b, '/intake/ramassage/verify', { command_id: id, orderId, code })).json;
const codes = async (b: Banc, code: string): Promise<{ codeRamassage: string; codeVerification: string; codeScelle: string }> => {
  const s = await attendre(async () => {
    const lu = await appPorts(b).session.signIn(code);
    return lu.ok ? lu.session.assignment : null;
  }, (a) => typeof a?.codeVerification === 'string', 'the rider never held his course codes');
  return { codeRamassage: s!.codeRamassage as string, codeVerification: s!.codeVerification as string, codeScelle: s!.codeScelle as string };
};
async function chaineOuverte(b: Banc, o: string): Promise<void> {
  await attendre(async () => {
    const res = await b.custody.dispatchFetch(`http://custody/ops/ledger?orderId=${o}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
    await res.text();
    return res.status;
  }, (s) => s === 200, `custody chain ${o} never opened`);
}
async function actesDePorte(b: Banc, o: string): Promise<Json[]> {
  const res = await b.custody.dispatchFetch(`http://custody/ops/attestations?orderId=${o}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
  return ((await res.json()) as Json)['doorActs'] as Json[];
}
const verifier = (b: Banc, code: string, orderId: string, codeVerification: string, id: string) =>
  riderCustody(b, '/rider/verification', code, {
    orderId, command_id: id, presentedPickupCode: codeVerification, checkResults: { produit_conforme: true, quantite_complete: true, emballage_intact: true }, dwellSec: 150, evidenceBundleId: `ev-${id}`,
  });
const sceller = (b: Banc, code: string, orderId: string, codeScelle: string, id: string) =>
  riderCustody(b, '/rider/custody/begin', code, { orderId, command_id: id, custodySealId: codeScelle, sealPhotoRefs: [] });

/** The rider is free: assignable on the board and no course on his own session. */
async function libre(b: Banc, riderId: string, code: string): Promise<void> {
  const assignable = await attendre(
    async () => ((await tableau(b))['riders'] as Json[]).find((r) => r['riderId'] === riderId)?.['assignable'],
    (v) => v === true, `${riderId} never became free`, 10_000,
  ).catch((e: Error) => e.message);
  expect(assignable, `${riderId} is assignable again`).toBe(true);
  expect((await moi(b, code))['assignment'], 'his session shows no course').toBeNull();
}
/** The order's course ended with no return to the queue: off the board and the queue, its task in the order's record. */
async function finie(b: Banc, orderId: string, taskId: string): Promise<void> {
  expect(JSON.stringify(await tableau(b)).includes(orderId), `${orderId} is off the founder's board`).toBe(false);
  const queue = stockes(b.dir, 'snap:queue:v1').get('snap:queue:v1') as { tasks: [string, { orderId: string }][] };
  expect(queue.tasks.filter(([, q]) => q.orderId === orderId), `${orderId} did not go back to the queue`).toEqual([]);
  const record = stockes(b.dir, `course:v1:${orderId}`).get(`course:v1:${orderId}`) as { tasks?: [string, Json][] } | undefined;
  expect(record?.tasks?.map(([id]) => id), `${orderId}'s record keeps its task`).toContain(taskId);
}

describe('the order alone on a live course, cancelled after « prêt »', () => {
  it('not yet checked: the course ends, the rider is free, the stall says « non confirmé », and his check is refused', async () => {
    const b = ouvrir();
    const O = 'ord-annule-seul';
    const R = 'rider-annule-seul';
    const code = await coursier(b, R, 'as');
    const taskId = await commande(b, [O], 'as');
    await accepter(b, code, await confier(b, taskId, R, 'as'), O, 'as');
    await chaineOuverte(b, O);
    const c = await codes(b, code);

    expect(await annuler(b, O)).toMatchObject({ ok: true, applied: true });
    await libre(b, R, code);
    await finie(b, O, taskId);
    expect(await etal(b, O, c.codeRamassage, 'as-etal')).toEqual({ ok: true, verdict: 'non_confirme' });
    const v = await verifier(b, code, O, c.codeVerification, 'as-v');
    expect({ status: v.status, json: v.json }).toEqual({ status: 403, json: { ok: false, reason: 'rider_not_assigned' } });
    expect((await gardien(b, O)) ?? null, 'no courier ever held it').toBeNull();
  }, 120_000);

  it('checked and not sealed: the check is cancelled at custody, the course ends, and his seal is refused', async () => {
    const b = ouvrir();
    const O = 'ord-annule-controle';
    const R = 'rider-annule-controle';
    const code = await coursier(b, R, 'ac');
    const taskId = await commande(b, [O], 'ac');
    await accepter(b, code, await confier(b, taskId, R, 'ac'), O, 'ac');
    const c = await codes(b, code);
    await prisEnCharge(b, [O], code, { sceller: false });

    expect(await annuler(b, O)).toMatchObject({ ok: true, applied: true });
    expect((await actesDePorte(b, O)).filter((a) => a['kind'] === 'void_pickup_verification' && a['recorded'] === true), 'custody cancelled the check').toHaveLength(1);
    await libre(b, R, code);
    await finie(b, O, taskId);
    const s = await sceller(b, code, O, c.codeScelle, 'ac-b');
    expect({ status: s.status, json: s.json }).toEqual({ status: 403, json: { ok: false, reason: 'rider_not_assigned' } });
    expect((await gardien(b, O)) ?? null, 'no courier ever held it').toBeNull();
  }, 120_000);

  it('custody silent when the cancel of an accepted course arrives: nothing moves and Shop+ is told to send it again; custody back, the same fact ends the course', async () => {
    const b = ouvrir();
    const O = 'ord-annule-muet';
    const R = 'rider-annule-muet';
    const code = await coursier(b, R, 'mu');
    const taskId = await commande(b, [O], 'mu');
    const assignmentId = await confier(b, taskId, R, 'mu');
    await accepter(b, code, assignmentId, O, 'mu');
    await chaineOuverte(b, O);

    b.silencieuse = true;
    const r = await intake(b, '/intake/funding', { orderId: O, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: T2 });
    b.silencieuse = false;
    expect({ status: r.status, json: r.json }).toEqual({ status: 503, json: { ok: false, reason: 'custody_unverifiable' } });
    expect(((await moi(b, code))['assignment'] as Json | null)?.['assignmentId'], 'his course stands').toBe(assignmentId);
    expect(stockes(b.dir, `course:v1:${O}`).size, 'no record written').toBe(0);

    expect(await annuler(b, O)).toMatchObject({ ok: true, applied: true });
    await libre(b, R, code);
    await finie(b, O, taskId);
  }, 120_000);

  it('the same cancel again while the first waits for custody: told to send it again, and the course ends once', async () => {
    const b = ouvrir();
    const O = 'ord-annule-croise';
    const R = 'rider-annule-croise';
    const code = await coursier(b, R, 'cr');
    const taskId = await commande(b, [O], 'cr');
    await accepter(b, code, await confier(b, taskId, R, 'cr'), O, 'cr');
    await chaineOuverte(b, O);

    const tenue = b.retenir((path, corps) => path === '/produce/custodian' && corps.includes(O));
    const premiere = intake(b, '/intake/funding', { orderId: O, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: T2 });
    await tenue.arrivee();
    const seconde = await intake(b, '/intake/funding', { orderId: O, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: T2 });
    expect({ status: seconde.status, json: seconde.json }).toEqual({ status: 503, json: { ok: false, reason: 'custody_unverifiable' } });
    tenue.lacher();
    expect((await premiere).status).toBe(200);
    await libre(b, R, code);
    await finie(b, O, taskId);
  }, 120_000);

  it('the founder composes that order again while its cancel still waits on custody: refused as cancelled, and the book holds no task for it but the first', async () => {
    const b = ouvrir();
    const O = 'ord-annule-recompose';
    const R = 'rider-annule-recompose';
    const code = await coursier(b, R, 'rc');
    const taskId = await commande(b, [O], 'rc');
    await accepter(b, code, await confier(b, taskId, R, 'rc'), O, 'rc');
    await codes(b, code);
    await prisEnCharge(b, [O], code, { sceller: false });

    // Custody's read after it cancelled the check waits: by then the course is taken back.
    const tenue = b.retenir((path, corps) =>
      path === '/produce/custodian' && corps.includes(O) && b.appels.some((a) => a.path === '/produce/pickup/annuler' && a.corps.includes(O)));
    const annulation = intake(b, '/intake/funding', { orderId: O, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: T2 });
    await tenue.arrivee();
    const compose = await ops(b, '/ops/task', { command_id: 'rc-t-encore', orderId: O, location: LOC, window: WIN });
    tenue.lacher();
    expect((await annulation).status).toBe(200);
    await libre(b, R, code);

    // Asked of the book: the queue and the order's record.
    const queue = stockes(b.dir, 'snap:queue:v1').get('snap:queue:v1') as { tasks: [string, { orderId: string }][] };
    const record = stockes(b.dir, `course:v1:${O}`).get(`course:v1:${O}`) as { tasks?: [string, Json][] } | undefined;
    expect({
      compose: { status: compose.status, json: compose.json },
      enFile: queue.tasks.filter(([, q]) => q.orderId === O).map(([id]) => id),
      auDossier: record?.tasks?.map(([id]) => id) ?? [],
    }).toEqual({
      compose: { status: 422, json: { ok: false, admitted: false, reason: 'order_cancelled' } },
      enFile: [],
      auDossier: [taskId],
    });
  }, 120_000);

  it('control — already sealed: the parcel and its course stay the rider\'s', async () => {
    const b = ouvrir();
    const O = 'ord-annule-scelle';
    const R = 'rider-annule-scelle';
    const code = await coursier(b, R, 'sc');
    const taskId = await commande(b, [O], 'sc');
    const assignmentId = await confier(b, taskId, R, 'sc');
    await accepter(b, code, assignmentId, O, 'sc');
    await prisEnCharge(b, [O], code);

    await annuler(b, O);
    expect(await gardien(b, O)).toBe(`courier:${R}`);
    expect(((await moi(b, code))['assignment'] as Json | null)?.['assignmentId']).toBe(assignmentId);
  }, 120_000);
});
