import { afterEach, describe, expect, it } from 'vitest';
import {
  LOC, SUPPLIER, T, WIN, accepter, attendre, banc, confier, coursier, intake, livrerArticle, ops, prisEnCharge, stockes, tableau, type Banc, type Json,
} from './banc-deux';

/**
 * ═══ A PACKAGE WHOSE FIRST ARTICLE IS CANCELLED WHILE ITS TASK WAITS ═══
 *
 * A package's task waits under its first article. Shop+ cancels that article
 * (the supplier refused it) while the rest is still paid and ready:
 *
 *   · the waiting task can never be given, so it ends — taken back, as
 *     « Reprendre » leaves a task — and the rest of the bag comes back to
 *     « à préparer » under its new first article, composable and givable;
 *   · when that second course is delivered, the package's record takes
 *     every task its articles ever had, the ended one and its brief (the
 *     voice note, the photos) included, so the 30-day rule erases them with
 *     the rest (founder: place and voice kept 30 days, then erased);
 *   · when every article ends up cancelled with two tasks waiting, the bag
 *     is recorded once, and neither task is lost.
 *
 * Both real Workers (`banc-deux.ts`). The outcome is read from the founder's
 * own doors and from the object's stored values.
 */

let b: Banc | undefined;
afterEach(async () => {
  await b?.fermer();
  b = undefined;
});

const AUDIO = 'media/11111111-2222-4333-8444-555555555555';
const PHOTO = 'media/9f1c2d3e-4b5a-4c6d-8e9f-0a1b2c3d4e5f';
const plusTard = new Date(Date.parse(T) + 60_000).toISOString();

/** Paid and ready, all in one package, composed under the first with a brief. */
async function colisCompose(b: Banc, ids: string[], tag: string): Promise<{ colis: Json; taskId: string }> {
  const colis = { packageId: `col-${tag}`, orderIds: ids };
  for (const o of ids) {
    expect((await intake(b, '/intake/funding', { orderId: o, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T, package: colis })).status).toBe(200);
    expect((await intake(b, '/intake/readiness', { orderId: o, ready: true, asOf: T, supplierRef: SUPPLIER })).status).toBe(200);
  }
  const composed = await ops(b, '/ops/task', { command_id: `${tag}-t1`, orderId: ids[0], location: LOC, window: WIN, repereAudioRef: AUDIO, preuvePhotoRefs: [PHOTO] });
  expect(composed.status, JSON.stringify(composed.json)).toBe(200);
  return { colis, taskId: composed.json['taskId'] as string };
}

const annuler = async (b: Banc, o: string, colis: Json) =>
  expect((await intake(b, '/intake/funding', { orderId: o, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: plusTard, package: colis })).json).toMatchObject({ ok: true, applied: true });

const aPreparer = async (b: Banc) => (await ops(b, '/ops/a-preparer')).json['attente'] as Json[];
const enFile = async (b: Banc) => ((await tableau(b))['queued'] as Json[]).map((q) => q['taskId']);

/** Every task the stored course records hold, by the record's order. */
function tachesArchivees(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const [cle, fiche] of stockes(dir, 'course:v1:')) {
    for (const [taskId] of ((fiche as { tasks?: [string, Json][] }).tasks ?? [])) out.set(taskId, cle.slice('course:v1:'.length));
  }
  return out;
}

describe('the first article of a waiting package is cancelled — both real Workers', () => {
  it('its task ends; the rest of the bag comes back to « à préparer » under its new first article, is composed and given', async () => {
    b = banc();
    const [X, Y, Z] = ['ord-cta-x', 'ord-cta-y', 'ord-cta-z'];
    const { colis, taskId } = await colisCompose(b, [X, Y, Z], 'cta');
    await annuler(b, X, colis);

    expect(await enFile(b), 'the task under the cancelled article no longer waits').not.toContain(taskId);
    const lignes = await aPreparer(b);
    expect(lignes.map((l) => l['orderId']), 'one line, under the new first article').toEqual([Y]);

    const R = 'rider-cta';
    await coursier(b, R, 'cta');
    const nouvelle = await ops(b, '/ops/task', { command_id: 'cta-t2', orderId: Y, location: LOC, window: WIN });
    expect(nouvelle.status, JSON.stringify(nouvelle.json)).toBe(200);
    expect(await aPreparer(b)).toEqual([]);
    expect((await ops(b, '/ops/assign', { command_id: 'cta-a2', taskId: nouvelle.json['taskId'], riderId: R })).json).toMatchObject({ ok: true });
  }, 240_000);

  it('the second course delivered: the ended task and its brief leave the hot book for the package\'s record, under the 30-day rule', async () => {
    b = banc();
    const [A, B] = ['ord-ctb-a', 'ord-ctb-b'];
    const { colis, taskId: T1 } = await colisCompose(b, [A, B], 'ctb');
    await annuler(b, A, colis);
    const R = 'rider-ctb';
    const code = await coursier(b, R, 'ctb');
    const t2 = await ops(b, '/ops/task', { command_id: 'ctb-t2', orderId: B, location: LOC, window: WIN });
    expect(t2.status, JSON.stringify(t2.json)).toBe(200);
    const assignmentId = await confier(b, t2.json['taskId'] as string, R, 'ctb');
    await accepter(b, code, assignmentId, B, 'ctb');
    const { codeScelle, chains } = await prisEnCharge(b, [B], code);
    await livrerArticle(b, B, code, chains[B]!, codeScelle);
    await attendre(() => tableau(b!), (t) => (t['assignments'] as Json[]).length === 0, 'the course never closed');

    const queue = stockes(b.dir, 'snap:queue:v1').get('snap:queue:v1') as { tasks: [string, Json][] };
    const briefs = stockes(b.dir, 'snap:briefs:v1').get('snap:briefs:v1') as Json;
    expect(queue.tasks.map(([id]) => id), 'the ended task is not kept hot').not.toContain(T1);
    expect(Object.keys(briefs), 'nor its brief').not.toContain(T1);
    const ou = tachesArchivees(b.dir).get(T1);
    expect(ou, 'the ended task is in the package\'s record').toBeDefined();
    expect([...stockes(b.dir, 'course-efface:v1:').keys()].some((k) => k.endsWith(`:${ou}`)), 'and that record has its 30-day finder').toBe(true);
  }, 240_000);

  it('every article cancelled with two tasks waiting: the bag is recorded once and neither task is lost', async () => {
    b = banc();
    const [A, B] = ['ord-ctc-a', 'ord-ctc-b'];
    const { colis, taskId: T1 } = await colisCompose(b, [A, B], 'ctc');
    await annuler(b, A, colis);
    const t2 = await ops(b, '/ops/task', { command_id: 'ctc-t2', orderId: B, location: LOC, window: WIN });
    expect(t2.status, JSON.stringify(t2.json)).toBe(200);
    const T2 = t2.json['taskId'] as string;
    await annuler(b, B, colis);

    await attendre(async () => tachesArchivees(b!.dir), (m) => m.has(T2), 'the bag was never recorded');
    const archivees = tachesArchivees(b.dir);
    expect(archivees.has(T1), 'the first task is not lost').toBe(true);
    expect(archivees.has(T2), 'the second task is not lost').toBe(true);
    const fiches = stockes(b.dir, 'course:v1:');
    const [dossier] = [...new Set(archivees.values())];
    expect(new Set(archivees.values()).size, 'both tasks in one record').toBe(1);
    const autre = [A, B].find((o) => o !== dossier)!;
    expect(fiches.get(`course:v1:${autre}`), 'the other article points at that record and keeps its own cancel').toMatchObject({ tete: dossier, funding: { status: 'cancelled' } });
    const queue = stockes(b.dir, 'snap:queue:v1').get('snap:queue:v1') as { tasks: [string, Json][] };
    expect(queue.tasks.map(([id]) => id).filter((id) => id === T1 || id === T2), 'neither is kept hot').toEqual([]);
  }, 240_000);
});
