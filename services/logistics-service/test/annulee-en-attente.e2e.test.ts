import { afterEach, describe, expect, it } from 'vitest';
import {
  ALL_PASS, LOC, SUPPLIER, T, WIN, accepter, attendre, banc, commande, confier, coursier, courseAcceptee, gardien, intake, livrerArticle, moi, ops,
  prisEnCharge, riderDoor, stockes, tableau,
  type Banc, type Json,
} from './banc-deux';
import { objetCustody } from './objet-custody';

/**
 * ═══ A CANCELLED ORDER'S WAITING TASK ENDS ON ITS OWN ═══
 *
 * SE-I02: « Only funded …, supplier-ready, non-cancelled tasks may enter the
 * dispatch queue. » Founder ruling (2026-12-03): « … erased everywhere 30
 * days after delivery or a closed refund. »
 *
 * A task waiting for a rider — composed and never offered, offered (the
 * cancel takes the offer back), accepted and taken back — whose order Shop+
 * cancels leaves the founder's desk as soon as no live course carries it:
 * it moves to the order's own record, with her place and her voice
 * reference, the way a closed course does, and the 30-day rule then takes
 * those out of the record 30 days after that end. A package ends whole,
 * once every one of its orders is cancelled.
 *
 * Asked of the board and of the stored state: the hot queue, the order's
 * record, and the finder the 30-day rule reads.
 */

let ouverts: Banc[] = [];
afterEach(async () => {
  await Promise.all(ouverts.map((b) => b.fermer()));
  ouverts = [];
});

async function annuler(b: Banc, orderId: string): Promise<void> {
  expect((await intake(b, '/intake/funding', { orderId, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: T })).status).toBe(200);
}

/** The order's waiting task has ended: off the desk, out of the hot queue, kept in its own record, on the 30-day clock. */
async function finie(b: Banc, orderId: string, taskId: string): Promise<void> {
  const board = await tableau(b);
  expect(JSON.stringify(board).includes(orderId), `${orderId} is off the founder's board`).toBe(false);
  const queue = stockes(b.dir, 'snap:queue:v1').get('snap:queue:v1') as { tasks: [string, { orderId: string }][] };
  expect(queue.tasks.filter(([, q]) => q.orderId === orderId), `${orderId} is out of the hot queue`).toEqual([]);
  const record = stockes(b.dir, `course:v1:${orderId}`).get(`course:v1:${orderId}`) as { tasks?: [string, Json][] } | undefined;
  expect(record?.tasks?.map(([id]) => id), `${orderId}'s record keeps its task`).toContain(taskId);
  expect([...stockes(b.dir, 'course-efface:v1:').keys()].filter((k) => k.endsWith(`:${orderId}`)), `${orderId} is on the 30-day clock`).toHaveLength(1);
}

describe('a cancelled order whose task still waits', () => {
  it('composed, never offered: it ends when the cancel arrives', async () => {
    const b = banc();
    ouverts.push(b);
    const O = 'ord-attente-composee';
    const taskId = await commande(b, [O], 'att1');
    await annuler(b, O);
    await finie(b, O, taskId);
  }, 60_000);

  it('offered when the cancel arrives: it ends at the cancel — his screen shows no course, and his accept or decline afterwards answers as a closed course does', async () => {
    const b = banc();
    ouverts.push(b);
    const O = 'ord-attente-declinee';
    const R = 'rider-attente-declinee';
    const code = await coursier(b, R, 'att2');
    const taskId = await commande(b, [O], 'att2');
    const assignmentId = await confier(b, taskId, R, 'att2');
    await annuler(b, O);
    await finie(b, O, taskId);
    // What the rider app's walk over this road stands in for (rendu-annulation-course).
    expect((await moi(b, code))['assignment'], 'his session shows no course').toBeNull();
    expect(await riderDoor(b, '/rider/assignment/ack', code, { assignmentId })).toEqual({ status: 409, json: { ok: false, reason: 'not_active', anchored: false } });
    expect(await riderDoor(b, '/rider/assignment/decline', code, { assignmentId })).toEqual({ status: 409, json: { ok: false, reason: 'not_active', leaseReleased: false } });
    await finie(b, O, taskId);
  }, 60_000);

  it('admitted by the producer\'s wire, offered when the cancel arrives: it ends at the cancel, a decline afterwards answers as a closed course does, and the same wire answers « cancelled »', async () => {
    const b = banc();
    ouverts.push(b);
    const O = 'ord-attente-fil';
    const R = 'rider-attente-fil';
    const taskId = 'task-attente-fil';
    const code = await coursier(b, R, 'att10');
    expect((await intake(b, '/intake/funding', { orderId: O, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T })).status).toBe(200);
    expect((await intake(b, '/intake/readiness', { orderId: O, ready: true, asOf: T, supplierRef: SUPPLIER })).status).toBe(200);
    const fil = {
      name: 'logistics.task_ready.v1',
      envelope: { command_id: 'att10-fil', correlation_id: `corr-${O}`, aggregateVersion: 1, actor: 'boutik-plus:offer-service', serverTime: T, version: '1' },
      payload: { task: { type: 'delivery', id: taskId, orderId: O, location: LOC, window: { start: new Date().toISOString(), end: new Date(Date.now() + 8 * 3_600_000).toISOString() }, status: 'ready' } },
    };
    expect((await intake(b, '/intake/task-ready', fil)).json).toMatchObject({ ok: true, admitted: true });
    const assignmentId = await confier(b, taskId, R, 'att10');
    await annuler(b, O);
    await finie(b, O, taskId);
    expect(await riderDoor(b, '/rider/assignment/decline', code, { assignmentId })).toEqual({ status: 409, json: { ok: false, reason: 'not_active', leaseReleased: false } });
    await finie(b, O, taskId);
    expect(await intake(b, '/intake/task-ready', fil), 'the same wire again').toEqual({ status: 422, json: { ok: false, admitted: false, reason: 'order_cancelled' } });
  }, 60_000);

  it('offered when the cancel arrives, the offer left to lapse: it ends at the cancel, and the sweep past its time gives nothing back', async () => {
    const b = banc();
    ouverts.push(b);
    const O = 'ord-attente-expiree';
    const R = 'rider-attente-expiree';
    await coursier(b, R, 'att3');
    const taskId = await commande(b, [O], 'att3');
    await confier(b, taskId, R, 'att3');
    await annuler(b, O);
    await finie(b, O, taskId);
    const balai = await ops(b, '/ops/expire-due', { nowIso: new Date(Date.now() + 6 * 60_000).toISOString() });
    expect((balai.json['requeued'] as Json[]).map((r) => r['taskId'])).toEqual([]);
    await finie(b, O, taskId);
  }, 60_000);

  it('accepted, then cancelled, then taken back from the rider before the stall: it ends at the take-back', async () => {
    const b = banc();
    ouverts.push(b);
    const O = 'ord-attente-reprise';
    const R = 'rider-attente-reprise';
    const code = await coursier(b, R, 'att4');
    const taskId = await commande(b, [O], 'att4');
    const assignmentId = await confier(b, taskId, R, 'att4');
    await accepter(b, code, assignmentId, O, 'att4');
    await annuler(b, O);
    const reprise = await ops(b, '/ops/assignment/take-back', { command_id: 'att4-rep', assignmentId, custodyNotBegun: true });
    expect(reprise.status, JSON.stringify(reprise.json)).toBe(200);
    await finie(b, O, taskId);
  }, 60_000);

  it('taken back from the rider first, cancelled after: it ends when the cancel arrives', async () => {
    const b = banc();
    ouverts.push(b);
    const O = 'ord-attente-reprise-puis-annulee';
    const R = 'rider-attente-reprise-2';
    const code = await coursier(b, R, 'att5');
    const taskId = await commande(b, [O], 'att5');
    const assignmentId = await confier(b, taskId, R, 'att5');
    await accepter(b, code, assignmentId, O, 'att5');
    const reprise = await ops(b, '/ops/assignment/take-back', { command_id: 'att5-rep', assignmentId, custodyNotBegun: true });
    expect(reprise.status, JSON.stringify(reprise.json)).toBe(200);
    await annuler(b, O);
    await finie(b, O, taskId);
  }, 60_000);

  it('ended at the cancel, then composed again by a new command or by the first one: both are refused « cancelled », and the board does not change', async () => {
    const b = banc();
    ouverts.push(b);
    const O = 'ord-attente-recomposee';
    const taskId = await commande(b, [O], 'att11');
    await annuler(b, O);
    await finie(b, O, taskId);
    const avant = await tableau(b);
    for (const command_id of ['att11-t2', 'att11-t']) {
      expect(await ops(b, '/ops/task', { command_id, orderId: O, location: LOC, window: WIN }), command_id)
        .toEqual({ status: 422, json: { ok: false, admitted: false, reason: 'order_cancelled' } });
    }
    const apres = await tableau(b);
    expect(apres['queued']).toEqual(avant['queued']);
    expect(apres['assignments']).toEqual(avant['assignments']);
  }, 60_000);

  it('control: a delivered order\'s record still ends the compose door as before — its first command a duplicate, a new one refused by its task', async () => {
    const b = banc();
    ouverts.push(b);
    const O = 'ord-attente-livree';
    const R = 'rider-attente-livree';
    const code = await coursier(b, R, 'att12');
    const { taskId } = await courseAcceptee(b, [O], R, code, 'att12');
    const { codeScelle, chains } = await prisEnCharge(b, [O], code);
    await livrerArticle(b, O, code, chains[O]!, codeScelle);
    await attendre(async () => stockes(b.dir, `course:v1:${O}`).size, (n) => n === 1, 'the delivered course never reached its record');
    expect(await ops(b, '/ops/task', { command_id: 'att12-t', orderId: O, location: LOC, window: WIN }))
      .toEqual({ status: 200, json: { ok: true, admitted: true, duplicate: true, taskId } });
    expect(await ops(b, '/ops/task', { command_id: 'att12-t2', orderId: O, location: LOC, window: WIN }))
      .toMatchObject({ status: 409, json: { ok: false, reason: 'order_already_has_task', taskId } });
  }, 120_000);

  it('a package waits while one of its orders is still paid, and ends whole once every one is cancelled', async () => {
    const b = banc();
    ouverts.push(b);
    const P1 = 'ord-attente-colis-1';
    const P2 = 'ord-attente-colis-2';
    const taskId = await commande(b, [P1, P2], 'att6');
    await annuler(b, P1);
    // The cancelled first article's task can never be given: it no longer waits, and the paid article waits on « à préparer » as its own line.
    expect(((await tableau(b))['queued'] as Json[]).map((q) => q['taskId']), 'the cancelled first article\'s task no longer waits').not.toContain(taskId);
    expect(((await ops(b, '/ops/a-preparer')).json['attente'] as Json[]).map((l) => l['orderId']), 'still waiting for its paid order').toEqual([P2]);
    await annuler(b, P2);
    await finie(b, P1, taskId);
    expect(JSON.stringify(await tableau(b)).includes(P2)).toBe(false);
    expect(stockes(b.dir, `course:v1:${P2}`).size, 'the other article has its record too').toBe(1);
  }, 60_000);
});

describe('a cancelled order\'s waiting task asks custody before it ends', () => {
  const faitsStockes = (b: Banc): Record<string, Json> | undefined =>
    stockes(b.dir, 'snap:custody-facts:v1').get('snap:custody-facts:v1') as Record<string, Json> | undefined;
  const enAttente = async (b: Banc): Promise<unknown[]> => ((await tableau(b))['queued'] as Json[]).map((q) => q['taskId']);

  it('custody\'s own record places the parcel with a courier while this book names nobody: the cancel leaves the task waiting, « Retirer » takes it, and the parcel stays on his manifest and keeps him off the board', async () => {
    const b = banc();
    ouverts.push(b);
    const O = 'ord-attente-chez-coursier';
    const R = 'rider-attente-chez-coursier';
    const code = await coursier(b, R, 'att7');
    const taskId = await commande(b, [O], 'att7');
    // Custody's file reaches a sealed parcel on the rider through the test harness's road to the object: this book never hears of it.
    const objet = async (path: string, body: Json): Promise<void> => {
      const r = await objetCustody(b.custody, 'POST', path, body);
      expect(r.status, `${path} ${r.text}`).toBe(200);
    };
    await objet('/order/open', { orderId: O, taskId, packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: SUPPLIER, paymentMode: 'FULL_PREPAY' });
    await objet('/secrets/arm', { orderId: O, command_id: 'att7-arm', kind: 'pickup_verification_code', secret: 'PICKUP-ATT7' });
    await objet('/verification', { orderId: O, command_id: 'att7-v', riderId: R, presentedPickupCode: 'PICKUP-ATT7', checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: 'ev-att7', at: T });
    await objet('/custody/begin', { orderId: O, command_id: 'att7-b', riderId: R, custodySealId: 'SEAL-ATT7', sealPhotoRefs: [], at: T });
    expect(await gardien(b, O), 'custody\'s ledger').toBe(`courier:${R}`);
    expect(faitsStockes(b)?.[O], 'this book has no word on it').toBeUndefined();

    await annuler(b, O);
    expect(await enAttente(b), 'the task still waits on the desk').toEqual([taskId]);
    expect(stockes(b.dir, `course:v1:${O}`).size, 'no record written').toBe(0);
    expect(faitsStockes(b)?.[O]?.['custodian'], 'custody\'s word, read at the cancel and stored').toBe(`courier:${R}`);

    expect((await ops(b, '/ops/order/retirer', { command_id: 'att7-ret', orderId: O })).json).toMatchObject({ ok: true, status: 'retire' });
    expect(((await moi(b, code))['manifest'] as Json)['custodyInventory'], 'the parcel stays on his manifest').toEqual([`pkg-${O}`]);
    const ligne = ((await tableau(b))['riders'] as Json[]).find((r) => r['riderId'] === R);
    expect(ligne?.['assignable'], 'and keeps him off the founder\'s board').toBe(false);
  }, 120_000);

  it('custody silent at the cancel: nothing ends, and the task waits on the desk for « Retirer »', async () => {
    const b = banc();
    ouverts.push(b);
    const O = 'ord-attente-silence';
    const taskId = await commande(b, [O], 'att8');
    b.silencieuse = true;
    await annuler(b, O);
    b.silencieuse = false;
    expect(await enAttente(b), 'the task still waits on the desk').toEqual([taskId]);
    expect(stockes(b.dir, `course:v1:${O}`).size, 'no record written').toBe(0);
    expect((await ops(b, '/ops/order/retirer', { command_id: 'att8-ret', orderId: O })).json).toMatchObject({ ok: true, status: 'retire' });
  }, 60_000);

  it('« Retirer » pressed while the cancel waits for custody\'s answer: the task leaves once, and the cancel writes no record after it', async () => {
    const b = banc();
    ouverts.push(b);
    const O = 'ord-attente-croisee';
    await commande(b, [O], 'att9');
    const tenue = b.retenir((path, corps) => path === '/produce/custodian' && corps.includes(O));
    const annulation = intake(b, '/intake/funding', { orderId: O, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: T });
    await tenue.arrivee();
    expect((await ops(b, '/ops/order/retirer', { command_id: 'att9-ret', orderId: O })).json).toMatchObject({ ok: true, status: 'retire' });
    tenue.lacher();
    expect((await annulation).status).toBe(200);
    expect(await enAttente(b)).toEqual([]);
    expect(stockes(b.dir, `course:v1:${O}`).size, 'no record written after « Retirer »').toBe(0);
    expect([...stockes(b.dir, 'course-efface:v1:').keys()].filter((k) => k.endsWith(`:${O}`)), 'nothing on the 30-day clock').toEqual([]);
  }, 60_000);
});
