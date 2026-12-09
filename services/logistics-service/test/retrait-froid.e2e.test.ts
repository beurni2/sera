import { afterEach, describe, expect, it } from 'vitest';
import { LIVREE_KEY, LOC, OPS, SUPPLIER, T, WIN, banc, intake, ops, stockes, type Banc, type Json } from './banc-deux';
import { annulationAncienne, empreinte, ouvrirSousLesMemesNoms, remettre } from './annulation-ancienne';
import { ecrireStocke, lu } from './retrait-ancien';

/**
 * ═══ AN ORDER THE DESK RETIRED IS REMEMBERED IN ITS OWN COLD RECORD ═══
 *
 * « Retirer » leaves behind, in the hot values every request loads and saves,
 * what it needs to answer for the order later: the mark that it was retired,
 * and the history of its task, course and lease. That weight grows with every
 * order ever retired. The memory moves to one cold record per order,
 * `retrait:v1:<orderId>`, in two releases so that a rollback to the release
 * before still reads every order right (§7.1, a reader ships first):
 *
 *   · the dedupe memory (book, queue and lease entries naming the order's
 *     forgotten task and course) MOVES to the cold record now: nothing reads
 *     it once the task and course are gone, so a re-sent command answers the
 *     same without it — in this release and in the one the floor names;
 *   · the mark that the whole order was retired is written BOTH hot and
 *     cold, and every door that asks « was this order retired? » reads either
 *     — so it answers right from the cold record alone; the next release
 *     stops the hot mark.
 *
 * The hot mark is removed here by the test's own hand, on the stopped object
 * (reprendre.e2e edits a kept fact the same way), to prove the cold record
 * alone carries the answer; and the moved memory is put back by hand, to
 * prove the answers do not change with it. The second test's order is one
 * the release before this one left on the board (a cancel stored on a course
 * still offered): rows recorded by that release's own bundles
 * (annulation-ancienne.ts, scenario « retirer-rien-d-autre »), woken here.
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

describe('a retired order, read from its cold record — the real Worker', () => {
  it('« Retirer » writes the cold record beside the hot mark; with the hot mark gone, custody\'s « return opened » still hears « no course will carry it »', async () => {
    b = banc();
    const O = 'ord-rf1';
    // A test order the supplier marked ready and nobody paid: the desk clears it.
    expect((await intake(b, '/intake/readiness', { orderId: O, ready: true, asOf: T, supplierRef: SUPPLIER })).status).toBe(200);
    expect((await ops(b, '/ops/order/retirer', { command_id: 'rf1-ret', orderId: O })).json).toMatchObject({ ok: true, status: 'retire' });

    expect([...stockes(b.dir, 'retrait:v1:').keys()], 'its cold record').toEqual([`retrait:v1:${O}`]);
    expect(lu<{ retiresEntiers: Json }>(b.dir, 'snap:projections:v1')!.retiresEntiers[O], 'the hot mark stays this release').toBe(true);
    expect(await retourOuvert(b, O, 'rf1-ro1')).toEqual({ status: 200, json: { ok: true, status: 'aucune_course' } });

    await b.redemarrer((dir) => {
      const proj = lu<{ retiresEntiers: Json } & Json>(dir, 'snap:projections:v1')!;
      delete proj.retiresEntiers[O];
      expect(ecrireStocke(dir, 'snap:projections:v1', proj)).toBe(1);
    });
    expect(await retourOuvert(b, O, 'rf1-ro2'), 'read from the cold record alone').toEqual({ status: 200, json: { ok: true, status: 'aucune_course' } });
    // An order nobody retired is still not settled: custody sends again.
    expect(await retourOuvert(b, 'ord-rf1-jamais', 'rf1-ro3')).toEqual({ status: 409, json: { ok: false, reason: 'aucune_course' } });
  }, 120_000);

  it('a retired order\'s dedupe memory moves to its cold record; its re-sent compose and assign answer the same with it put back', async () => {
    b = banc();
    const f = annulationAncienne('retirer-rien-d-autre');
    expect(empreinte(f), 'the rows as the base release wrote them').toBe('d94590e35e444379d7564c00d1196afe873f09dd22773d96ee26a11350b0698e');
    // Only the dispatch object's rows: this order's course was never accepted, so no custody file is read for it.
    const seul = { ...f, custody: [] };
    const ouverts = await ouvrirSousLesMemesNoms(seul, b.logistics, b.dir, OPS, b.custody, b.dir);
    await b.redemarrer(() => remettre(seul, ouverts));
    const A = 'ord-essai-a';
    const { taskA } = f.answers as { taskA: string };
    expect((await ops(b, '/ops/order/retirer', { command_id: 'rf2-ret', orderId: A })).json).toMatchObject({ ok: true, status: 'retire' });

    const queue = lu<{ processedCommandIds: string[] } & Json>(b.dir, 'snap:queue:v1')!;
    const book = lu<{ appliedCommandIds: [string, unknown][] } & Json>(b.dir, 'snap:book:v1')!;
    const lease = lu<{ appliedCommands: Record<string, unknown>; leases: Json[] } & Json>(b.dir, 'snap:lease:v1')!;
    expect(queue.processedCommandIds, 'gone from the hot queue').not.toContain('a-t');
    expect(book.appliedCommandIds.map(([id]) => id), 'gone from the hot book').not.toContain('a-assign');
    expect(JSON.stringify([lease.appliedCommands, lease.leases]), 'gone from the hot lease').not.toContain(taskA);
    const froid = lu<{ queueCommandIds: string[]; bookCommands: [string, unknown][]; leases: Json[]; leaseCommands: [string, unknown][]; leaseVersions: Json }>(b.dir, `retrait:v1:${A}`)!;
    expect(froid.queueCommandIds, 'in its cold record').toContain('a-t');
    expect(froid.bookCommands.map(([id]) => id)).toContain('a-assign');
    expect(froid.leaseCommands.length, 'the lease memory of the course').toBeGreaterThan(0);
    expect(JSON.stringify(froid.leases)).toContain(taskA);

    const renvoyer = async () => ({
      compose: await ops(b!, '/ops/task', { command_id: 'a-t', orderId: A, location: LOC, window: WIN }),
      assign: await ops(b!, '/ops/assign', { command_id: 'a-assign', taskId: taskA, riderId: 'rider-boss' }),
    });
    const sansMemoire = await renvoyer();
    expect(sansMemoire.compose.status, 'the compose is not replayed: the order left').not.toBe(200);
    expect(sansMemoire.assign.status, 'the assign is not replayed: the task is gone').not.toBe(200);

    // The memory put back hot by hand, as the release before kept it.
    await b.redemarrer((dir) => {
      const q = lu<{ processedCommandIds: string[] } & Json>(dir, 'snap:queue:v1')!;
      const k = lu<{ appliedCommandIds: [string, unknown][] } & Json>(dir, 'snap:book:v1')!;
      const l = lu<{ appliedCommands: Record<string, unknown>; leases: Json[]; versions: Json } & Json>(dir, 'snap:lease:v1')!;
      expect([
        ecrireStocke(dir, 'snap:queue:v1', { ...q, processedCommandIds: [...q.processedCommandIds, ...froid.queueCommandIds] }),
        ecrireStocke(dir, 'snap:book:v1', { ...k, appliedCommandIds: [...k.appliedCommandIds, ...froid.bookCommands] }),
        ecrireStocke(dir, 'snap:lease:v1', {
          ...l,
          leases: [...l.leases, ...froid.leases],
          versions: { ...l.versions, ...froid.leaseVersions },
          appliedCommands: { ...l.appliedCommands, ...Object.fromEntries(froid.leaseCommands) },
        }),
      ]).toEqual([1, 1, 1]);
    });
    expect(await renvoyer(), 'the same answers with the memory put back').toEqual(sansMemoire);
  }, 120_000);
});
