import { describe, expect, it } from 'vitest';
import { REMISE_IDLE, cleRemise, codesBloquesRows, commencerRemise, demanderRemise, remiseMots, remiseRelue } from '../src/courses';
import { httpCourses } from '../src/courses-port';
import { t } from '../src/i18n';

/**
 * PORTE-TABLEAU-1 — the « codes bloqués » desk lists the two new locks beside
 * the buyer's code (founder's card 2026-12-02, « Lock it, you unlock »): a
 * pickup check refused five times, a return handover refused five times.
 * Pure: what the desk reads off the board, how it keeps each row's state
 * apart, which words each kind gets, and which lock its lever names on the
 * wire. The board's own list for the buyer's code keeps its form, so a console
 * from before this release reads nothing new and can press nothing wrong.
 */

type Json = Record<string, unknown>;
type Verrou = 'pickup_check' | 'return_handover';

const board = (extra: Json) => ({
  ok: true,
  board: { riders: [{ riderId: 'rider-boss', displayName: 'Boss' }, { riderId: 'rider-awa', displayName: 'Awa' }], assignments: [], ...extra },
});

const ACHAT = { assignmentId: 'as-1', riderId: 'rider-boss', orderIds: ['ord-y'], depuis: '2026-12-02T09:10:00.000Z' };
const RAMASSAGE = { assignmentId: 'as-1', riderId: 'rider-boss', orderIds: ['ord-x'], depuis: '2026-12-02T09:05:00.000Z', verrou: 'pickup_check' };
const RETOUR = { assignmentId: 'as-2', riderId: 'rider-awa', orderIds: ['ord-r'], depuis: '2026-12-02T09:20:00.000Z', verrou: 'return_handover' };

describe('the desk reads both lists off the board', () => {
  it('the buyer\'s code rows first, as today and with no kind; then each new lock with its kind; partial carried', () => {
    const lu = codesBloquesRows(board({ codesBloques: [ACHAT], verrousBloques: [RAMASSAGE, RETOUR], codesBloquesPartiel: true }));
    expect(lu.partiel).toBe(true);
    expect(lu.rows).toEqual([
      { assignmentId: 'as-1', riderId: 'rider-boss', riderName: 'Boss', orderIds: ['ord-y'], depuis: ACHAT.depuis },
      { assignmentId: 'as-1', riderId: 'rider-boss', riderName: 'Boss', orderIds: ['ord-x'], depuis: RAMASSAGE.depuis, verrou: 'pickup_check' },
      { assignmentId: 'as-2', riderId: 'rider-awa', riderName: 'Awa', orderIds: ['ord-r'], depuis: RETOUR.depuis, verrou: 'return_handover' },
    ]);
    expect('verrou' in lu.rows[0]!, 'the buyer\'s row carries no kind').toBe(false);
  });

  it('a new-list row naming any other lock, or none, is skipped — never a lever the board cannot honour; a malformed row is skipped', () => {
    const lu = codesBloquesRows(board({
      verrousBloques: [
        { ...RAMASSAGE, verrou: 'drop_code' },
        { ...RAMASSAGE, verrou: 'PICKUP_CHECK' },
        { assignmentId: 'as-3', riderId: 'rider-boss', orderIds: ['ord-z'], depuis: '' },
        { ...RETOUR, orderIds: [] },
        { ...RETOUR, assignmentId: '' },
        'oui',
        RETOUR,
      ],
    }));
    expect(lu.rows.map((r) => [r.assignmentId, r.orderIds, (r as { verrou?: string }).verrou])).toEqual([['as-2', ['ord-r'], 'return_handover']]);
  });

  it('a board without the new list reads exactly as before', () => {
    expect(codesBloquesRows(board({ codesBloques: [ACHAT] }))).toEqual({
      rows: [{ assignmentId: 'as-1', riderId: 'rider-boss', riderName: 'Boss', orderIds: ['ord-y'], depuis: ACHAT.depuis }],
      partiel: false,
    });
  });
});

describe('each row keeps its own state, even two rows of one course', () => {
  const [achat, ramassage, retour] = codesBloquesRows(board({ codesBloques: [ACHAT], verrousBloques: [RAMASSAGE, RETOUR] })).rows;

  it('the buyer\'s row keeps today\'s key; each new row has its own', () => {
    expect(cleRemise(achat!)).toBe('as-1');
    expect(cleRemise(ramassage!)).toBe('pickup_check:as-1');
    expect(cleRemise(retour!)).toBe('return_handover:as-2');
  });

  it('asking on one row opens no other, and each row\'s attempt rides its own command id', () => {
    let n = 0;
    const mint = () => `cmd-${(n += 1)}`;
    const asked = demanderRemise(REMISE_IDLE, cleRemise(ramassage!));
    expect(asked.demande).toBe('pickup_check:as-1');
    expect(asked.demande).not.toBe(cleRemise(achat!));
    const first = commencerRemise(asked, cleRemise(ramassage!), mint)!;
    expect(commencerRemise(demanderRemise(first.ui, cleRemise(achat!)), cleRemise(achat!), mint), 'one send at a time').toBeNull();
    const done = { ...first.ui, enVol: null };
    const second = commencerRemise(demanderRemise(done, cleRemise(achat!)), cleRemise(achat!), mint)!;
    expect(second.commandId).not.toBe(first.commandId);
  });

  it('a re-read that lists one kind again drops only that row\'s done line, never the other kind\'s on the same course', () => {
    const ui = { ...REMISE_IDLE, faits: { 'as-1': ['ord-y'], 'pickup_check:as-1': ['ord-x'] } };
    expect(remiseRelue(ui, [ramassage!]).faits).toEqual({ 'as-1': ['ord-y'] });
    expect(remiseRelue(ui, [achat!]).faits).toEqual({ 'pickup_check:as-1': ['ord-x'] });
  });
});

describe('each kind has its own words', () => {
  it('the buyer\'s code keeps today\'s lines; the pickup check and the return handover have theirs', () => {
    expect(remiseMots()).toEqual({
      genre: 'remise.genre_cliente', intro: 'remise.intro', avant: 'remise.avant', debloquer: 'remise.debloquer',
      question: 'remise.confirmer_question', fait: 'remise.fait', refus: 'remise.refus',
    });
    expect(remiseMots('pickup_check')).toEqual({
      genre: 'remise.genre_ramassage', intro: 'remise.ramassage_intro', avant: 'remise.avant_vendeur', debloquer: 'remise.debloquer_ramassage',
      question: 'remise.confirmer_ramassage', fait: 'remise.fait_ramassage', refus: 'remise.refus_ramassage',
    });
    expect(remiseMots('return_handover')).toEqual({
      genre: 'remise.genre_retour', intro: 'remise.retour_intro', avant: 'remise.avant_vendeur', debloquer: 'remise.debloquer_retour',
      question: 'remise.confirmer_retour', fait: 'remise.fait_retour', refus: 'remise.refus_retour',
    });
  });

  it('every line the desk can show is in the catalog, and the desk is named for every kind', () => {
    for (const verrou of [undefined, 'pickup_check', 'return_handover'] as const) {
      for (const key of Object.values(remiseMots(verrou))) expect(t(key), key).not.toBe(key);
    }
    expect(t('remise.section')).toBe('Codes bloqués');
    expect(t('remise.genre_ramassage')).toBe('Vérification au ramassage');
    expect(t('remise.genre_retour')).toBe('Retour chez le vendeur');
  });
});

describe('the lever names its own lock on the wire, and only a new kind names one', () => {
  it('a pickup or return row sends its lock; the buyer\'s row sends today\'s body exactly', async () => {
    const sent: Json[] = [];
    const fetchFn = (async (_url: string, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)) as Json);
      return Response.json({ ok: true, status: 'debloque' });
    }) as never;
    const port = httpCourses('http://logistics', 'cle', fetchFn) as unknown as { debloquer(o: string, c: string, lock?: Verrou): Promise<unknown> };
    await port.debloquer('ord-x', 'cmd-1', 'pickup_check');
    await port.debloquer('ord-r', 'cmd-2', 'return_handover');
    await port.debloquer('ord-y', 'cmd-3');
    expect(sent).toEqual([
      { command_id: 'cmd-1', orderId: 'ord-x', lock: 'pickup_check' },
      { command_id: 'cmd-2', orderId: 'ord-r', lock: 'return_handover' },
      { command_id: 'cmd-3', orderId: 'ord-y' },
    ]);
    expect(Object.keys(sent[2]!)).toEqual(['command_id', 'orderId']);
  });
});
