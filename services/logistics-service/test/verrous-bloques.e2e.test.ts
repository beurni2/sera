import { afterEach, describe, expect, it } from 'vitest';
import { httpCourses } from '../../../apps/dispatch-console/src/courses-port';
import { deuxVerrousUneCourse, monde, ops, OPS, troisVerrous, verrouLu, type Monde } from './verrous-reels';

/**
 * ═══ THE FOUNDER'S BOARD SHOWS EVERY LOCKED CHECK, AND FREES ONLY THE ONE HE PRESSES ═══
 *
 * Founder's card (2026-12-02, « Lock it, you unlock »): after five wrong
 * pickup checks, or five wrong key pairs at a return, the check is locked and
 * he unlocks it from his console — beside the buyer's code lock (2026-11-26,
 * « drop code locks after 5 tries (console unlock) »). Sera-Build-Spec SE-I05
 * (pickup needs the assigned session and the code), §6.5 (custody stays with
 * the courier until the two-key return handover), SE-I04 (one current
 * custodian: an unlock moves nothing).
 *
 * Both real Workers (`verrous-reels.ts`); the dispatch console's OWN port reads
 * the board and sends the unlock. Every outcome is asked of custody's own lock
 * read and of the wire between the two Workers, never of an answer alone.
 *
 *   · the buyer's code keeps its list, its row form unchanged; the two new
 *     kinds have their own list, each row naming its lock;
 *   · a custody that does not yet say the two new locks gives no new row;
 *   · each unlock frees its own lock and no other; an unknown lock is refused
 *     before custody is asked anything;
 *   · one course holding both new locks gives two rows on that course, one
 *     per kind, and each is freed alone.
 */

type Json = Record<string, unknown>;
const TIMEOUT = 240_000;

let w: Monde | undefined;
afterEach(async () => {
  await w?.fermer();
  w = undefined;
});

const bureau = (m: Monde) => httpCourses('http://logistics', OPS, ((url: string, init?: RequestInit) => m.logistics.dispatchFetch(url, init as never)) as never);
/** The relay's calls to custody's unlock since a mark. */
const deblocages = (m: Monde, depuis: number) => m.fil.slice(depuis).filter((a) => a.path === '/produce/drop-code/unlock');

describe('the board lists each locked kind, and an older custody shows nothing new — both real Workers', () => {
  it('a locked pickup check and a locked return handover each give one row naming its lock; the buyer\'s code keeps its own row, form unchanged', async () => {
    w = await monde();
    const v = await troisVerrous(w, 'vb1');
    const { X, Y } = v.colis;
    const { R } = v.retour;
    expect(await verrouLu(w, X)).toEqual({ locked: false, pickupCheck: true, returnHandover: false });
    expect(await verrouLu(w, Y)).toEqual({ locked: true, pickupCheck: false, returnHandover: false });
    expect(await verrouLu(w, R)).toEqual({ locked: false, pickupCheck: false, returnHandover: true });

    const board = (await ops(w, '/ops/board')).json['board'] as Json;
    expect(board['codesBloques'], 'the buyer\'s code: today\'s four keys, nothing more').toEqual([
      { assignmentId: v.colis.assignmentId, riderId: v.colis.riderId, orderIds: [Y], depuis: expect.any(String) },
    ]);
    expect(board['verrousBloques'], 'the two new kinds, one row per course and kind, in board order').toEqual([
      { assignmentId: v.colis.assignmentId, riderId: v.colis.riderId, orderIds: [X], depuis: expect.any(String), verrou: 'pickup_check' },
      { assignmentId: v.retour.assignmentId, riderId: v.retour.riderId, orderIds: [R], depuis: expect.any(String), verrou: 'return_handover' },
    ]);
    for (const row of board['verrousBloques'] as Json[]) expect(Number.isFinite(Date.parse(String(row['depuis'])))).toBe(true);
    expect(board['codesBloquesPartiel'], 'every read answered: nothing partial').toBeUndefined();

    // Through the console's own port: three rows, each with its kind.
    const lu = await bureau(w).codesBloques();
    expect(lu.kind).toBe('ok');
    if (lu.kind !== 'ok') return;
    expect(lu.value.partiel).toBe(false);
    expect(lu.value.rows.map((r) => [r.assignmentId, r.orderIds, (r as { verrou?: string }).verrou])).toEqual([
      [v.colis.assignmentId, [Y], undefined],
      [v.colis.assignmentId, [X], 'pickup_check'],
      [v.retour.assignmentId, [R], 'return_handover'],
    ]);

    // A custody that does not yet say the two new locks: the buyer's code as
    // today, no new row, and the list is not partial.
    w.ancienneCustody = true;
    const ancien = (await ops(w, '/ops/board')).json['board'] as Json;
    expect(ancien['codesBloques']).toEqual([{ assignmentId: v.colis.assignmentId, riderId: v.colis.riderId, orderIds: [Y], depuis: expect.any(String) }]);
    expect(Object.keys(ancien)).not.toContain('verrousBloques');
    expect(ancien['codesBloquesPartiel']).toBeUndefined();
  }, TIMEOUT);
});

describe('each unlock frees the lock it names and no other — both real Workers', () => {
  it('pickup check, then the return handover, then the buyer\'s code: each freed alone, asked of custody; already free answers « pas_bloque »; custody silent once leaves the lock and the same command frees it', async () => {
    w = await monde();
    const v = await troisVerrous(w, 'vb2');
    const { X, Y } = v.colis;
    const { R } = v.retour;
    const port = bureau(w) as unknown as { debloquer(orderId: string, commandId: string, lock?: string): Promise<unknown> };

    // ── The pickup check, on the package course: X freed, Y's buyer's code untouched ──
    let mark = w.fil.length;
    expect(await port.debloquer(X, 'cmd-console-debloque-vb2-p', 'pickup_check')).toEqual({ kind: 'ok', value: { status: 'debloque' } });
    expect(deblocages(w, mark).map((a) => [a.orderId, a.body?.['lock'], a.body?.['command_id']]), 'every article, the lock named, the command id as today').toEqual([
      [X, 'pickup_check', 'debloque-cmd-console-debloque-vb2-p'],
      [Y, 'pickup_check', 'debloque-cmd-console-debloque-vb2-p'],
    ]);
    expect(await verrouLu(w, X)).toEqual({ locked: false, pickupCheck: false, returnHandover: false });
    expect(await verrouLu(w, Y), 'the buyer\'s code is not the pickup check').toEqual({ locked: true, pickupCheck: false, returnHandover: false });
    expect(await verrouLu(w, R)).toEqual({ locked: false, pickupCheck: false, returnHandover: true });
    // Already free: said so, by name.
    expect(await port.debloquer(X, 'cmd-console-debloque-vb2-p2', 'pickup_check')).toEqual({ kind: 'ok', value: { status: 'pas_bloque' } });
    expect(await port.debloquer(R, 'cmd-console-debloque-vb2-rp', 'pickup_check'), 'R\'s pickup check was never locked').toEqual({ kind: 'ok', value: { status: 'pas_bloque' } });
    expect(await verrouLu(w, R)).toEqual({ locked: false, pickupCheck: false, returnHandover: true });

    // ── The return handover: custody silent once → refused by name, nothing freed; the same command frees it ──
    w.muetUneFois.add(R);
    expect(await port.debloquer(R, 'cmd-console-debloque-vb2-r', 'return_handover')).toEqual({ kind: 'refused', reason: 'custody_unreachable' });
    expect(await verrouLu(w, R)).toEqual({ locked: false, pickupCheck: false, returnHandover: true });
    mark = w.fil.length;
    expect(await port.debloquer(R, 'cmd-console-debloque-vb2-r', 'return_handover')).toEqual({ kind: 'ok', value: { status: 'debloque' } });
    expect(deblocages(w, mark).map((a) => [a.orderId, a.body?.['lock']])).toEqual([[R, 'return_handover']]);
    expect(await verrouLu(w, R)).toEqual({ locked: false, pickupCheck: false, returnHandover: false });
    expect(await verrouLu(w, Y), 'still the buyer\'s code alone').toEqual({ locked: true, pickupCheck: false, returnHandover: false });

    // ── The buyer's code, as today: no lock named, none sent ──
    mark = w.fil.length;
    expect(await port.debloquer(Y, 'cmd-console-debloque-vb2-y')).toEqual({ kind: 'ok', value: { status: 'debloque' } });
    for (const a of deblocages(w, mark)) expect(Object.keys(a.body ?? {}).sort(), 'today\'s body exactly').toEqual(['at', 'command_id', 'orderId']);
    expect(await verrouLu(w, Y)).toEqual({ locked: false, pickupCheck: false, returnHandover: false });

    // The board is empty of every kind.
    const board = (await ops(w, '/ops/board')).json['board'] as Json;
    expect(board['codesBloques']).toBeUndefined();
    expect(board['verrousBloques']).toBeUndefined();
  }, TIMEOUT);

  it('a lock that is not one of the two is refused 400 before the course is looked up and before custody is asked; the locks stay', async () => {
    w = await monde();
    const v = await troisVerrous(w, 'vb3');
    const { X, Y } = v.colis;
    const mark = w.fil.length;
    for (const lock of ['autre', 'drop_code', '', ' pickup_check', 'PICKUP_CHECK', null, 5, true, ['pickup_check']]) {
      const r = await ops(w, '/ops/remise/debloquer', { command_id: `cmd-vb3-${JSON.stringify(lock)}`, orderId: X, lock });
      expect(r, `lock ${JSON.stringify(lock)}`).toEqual({ status: 400, json: { ok: false, reason: 'malformed' } });
    }
    // Before the course is looked up: an order with no live course is still 400, not « no_active_course ».
    expect(await ops(w, '/ops/remise/debloquer', { command_id: 'cmd-vb3-inconnue', orderId: 'ord-sans-course', lock: 'autre' }))
      .toEqual({ status: 400, json: { ok: false, reason: 'malformed' } });
    expect(deblocages(w, mark), 'custody was asked nothing').toEqual([]);
    expect(await verrouLu(w, X)).toEqual({ locked: false, pickupCheck: true, returnHandover: false });
    expect(await verrouLu(w, Y)).toEqual({ locked: true, pickupCheck: false, returnHandover: false });
  }, TIMEOUT);
});

describe('one course holding both new locks — both real Workers', () => {
  it('X\'s pickup check and Y\'s return handover on ONE course give two rows on that course, one per kind; each « Débloquer » frees its own lock alone, asked of custody', async () => {
    w = await monde();
    const { assignmentId, riderId, X, Y } = await deuxVerrousUneCourse(w, 'vb4');
    expect(await verrouLu(w, X)).toEqual({ locked: false, pickupCheck: true, returnHandover: false });
    expect(await verrouLu(w, Y)).toEqual({ locked: false, pickupCheck: false, returnHandover: true });

    const board = (await ops(w, '/ops/board')).json['board'] as Json;
    expect(board['codesBloques']).toBeUndefined();
    expect(board['verrousBloques'], 'one course, two kinds: two rows').toEqual([
      { assignmentId, riderId, orderIds: [X], depuis: expect.any(String), verrou: 'pickup_check' },
      { assignmentId, riderId, orderIds: [Y], depuis: expect.any(String), verrou: 'return_handover' },
    ]);

    // Through the console's own port: two rows on the one course, each with its kind.
    const lu = await bureau(w).codesBloques();
    expect(lu.kind).toBe('ok');
    if (lu.kind !== 'ok') return;
    expect(lu.value.rows.map((r) => [r.assignmentId, r.orderIds, (r as { verrou?: string }).verrou])).toEqual([
      [assignmentId, [X], 'pickup_check'],
      [assignmentId, [Y], 'return_handover'],
    ]);

    const port = bureau(w) as unknown as { debloquer(orderId: string, commandId: string, lock?: string): Promise<unknown> };
    let mark = w.fil.length;
    expect(await port.debloquer(X, 'cmd-console-debloque-vb4-p', 'pickup_check')).toEqual({ kind: 'ok', value: { status: 'debloque' } });
    expect(deblocages(w, mark).map((a) => [a.orderId, a.body?.['lock']])).toEqual([[X, 'pickup_check'], [Y, 'pickup_check']]);
    expect(await verrouLu(w, X)).toEqual({ locked: false, pickupCheck: false, returnHandover: false });
    expect(await verrouLu(w, Y), 'the return handover is not the pickup check').toEqual({ locked: false, pickupCheck: false, returnHandover: true });
    expect(((await ops(w, '/ops/board')).json['board'] as Json)['verrousBloques']).toEqual([
      { assignmentId, riderId, orderIds: [Y], depuis: expect.any(String), verrou: 'return_handover' },
    ]);

    mark = w.fil.length;
    expect(await port.debloquer(Y, 'cmd-console-debloque-vb4-r', 'return_handover')).toEqual({ kind: 'ok', value: { status: 'debloque' } });
    expect(deblocages(w, mark).map((a) => [a.orderId, a.body?.['lock']])).toEqual([[X, 'return_handover'], [Y, 'return_handover']]);
    expect(await verrouLu(w, Y)).toEqual({ locked: false, pickupCheck: false, returnHandover: false });
    expect(await verrouLu(w, X)).toEqual({ locked: false, pickupCheck: false, returnHandover: false });
    expect(((await ops(w, '/ops/board')).json['board'] as Json)['verrousBloques']).toBeUndefined();
  }, TIMEOUT);
});
