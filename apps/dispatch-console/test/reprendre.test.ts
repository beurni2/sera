import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  REPRISE_IDLE,
  RETRAIT_IDLE,
  avancer,
  bilanKey,
  boardCourses,
  commencer,
  commencerReprise,
  demander,
  demanderReprise,
  demandeLigne,
  demandeToutes,
  garderCourse,
  refusLigne,
  repriseAideKey,
  repriseEchouee,
  repriseFaite,
  terminer,
  type Appel,
  type CourseRow,
} from '../src/courses';
import { httpCourses } from '../src/courses-port';
import { t } from '../src/i18n';

/**
 * REPRENDRE-1 — a paid order stays on the board until its road ends, and
 * « Reprendre » moves a course to another rider. The desk's decisions, pure:
 * which rows may be taken back (the board's own manifests), what a refused
 * row says and what it tells him to do, the sweep's true count, and that
 * nothing is sent before he answers the custody question.
 */

const stop = (kind: string, assignmentId: string, orderId: string) => ({ stopId: `${kind}-${assignmentId}`, kind, assignmentId, taskId: 't', orderId });

const BOARD = {
  board: {
    queued: [{ taskId: 'task-w', orderId: 'ord-w' }],
    riders: [
      { riderId: 'rider-boss', displayName: 'Boss' },
      { riderId: 'rider-awa', displayName: 'Awa' },
      { riderId: 'rider-ali', displayName: 'Ali' },
    ],
    assignments: [
      { assignmentId: 'as-boss', taskId: 't1', orderId: 'ord-p1', riderId: 'rider-boss' },
      { assignmentId: 'as-awa', taskId: 't2', orderId: 'ord-tenu', riderId: 'rider-awa' },
      { assignmentId: 'as-ali', taskId: 't3', orderId: 'ord-ali', riderId: 'rider-ali' },
    ],
    colisEnCourse: { 'as-boss': { packageId: 'col-p', orderIds: ['ord-p1', 'ord-p2'], reglement: {} } },
    manifestes: {
      // Boss has not picked up yet: his manifest still has the stop at the stall.
      'rider-boss': { riderId: 'rider-boss', stops: [stop('ramassage', 'as-boss', 'ord-p1'), stop('livraison', 'as-boss', 'ord-p1')] },
      // Awa carries the parcel: custody holds it with her, so only the buyer's door is left.
      'rider-awa': { riderId: 'rider-awa', stops: [stop('livraison', 'as-awa', 'ord-tenu')] },
      // Ali has no manifest on this board.
    },
  },
};

const seul = (orderId: string): Appel => ({ orderId, colisEntier: false, articles: [orderId] });

describe('which rows may be taken back', () => {
  it('only a live course whose rider still has the stop at the stall, every article of its package with it', () => {
    const rows = boardCourses(BOARD);
    expect(rows.find((r) => r.orderId === 'ord-p1')?.reprise).toEqual({ assignmentId: 'as-boss' });
    expect(rows.find((r) => r.orderId === 'ord-p2')?.reprise).toEqual({ assignmentId: 'as-boss' });
    expect(rows.find((r) => r.orderId === 'ord-tenu')?.reprise, 'the parcel is already with the rider').toBeUndefined();
    expect(rows.find((r) => r.orderId === 'ord-ali')?.reprise, 'no manifest, no offer').toBeUndefined();
    expect(rows.find((r) => r.orderId === 'ord-w')?.reprise, 'nobody carries it').toBeUndefined();
  });

  it('a stop at the stall for ANOTHER course of the same rider offers nothing, and garbage manifests never throw', () => {
    const autre = { board: { ...BOARD.board, manifestes: { 'rider-boss': { stops: [stop('ramassage', 'as-autre', 'ord-x')] } } } };
    expect(boardCourses(autre).find((r) => r.orderId === 'ord-p1')?.reprise).toBeUndefined();
    for (const manifestes of [null, 7, 'nope', { 'rider-boss': null }, { 'rider-boss': { stops: 'x' } }, { 'rider-boss': { stops: [null, 3, {}] } }]) {
      const rows = boardCourses({ board: { ...BOARD.board, manifestes } });
      expect(rows.find((r) => r.orderId === 'ord-p1')?.reprise, JSON.stringify(manifestes)).toBeUndefined();
    }
  });
});

describe('a paid order that stays says why, and what to do instead', () => {
  const PAYEE = 'commande_payee_en_cours';
  const rows = boardCourses(BOARD);
  const row = (orderId: string): CourseRow => rows.find((r) => r.orderId === orderId)!;
  const refused = (appel: Appel, reason: string) => terminer(avancer(commencer(demander(RETRAIT_IDLE, demandeLigne(row(appel.orderId))))!.ui, appel, false, reason));

  it('the instruction follows where the course stands: « Reprendre » where it is offered, the rider has it, it waits for one', () => {
    expect(refusLigne(refused(seul('ord-ali'), PAYEE), { ...row('ord-p1'), orderId: 'ord-ali' })).toEqual({ notice: 'courses.refus_payee', aide: 'courses.refus_payee_reprendre' });
    expect(refusLigne(refused(seul('ord-tenu'), PAYEE), row('ord-tenu'))).toEqual({ notice: 'courses.refus_payee', aide: 'courses.refus_payee_en_route' });
    expect(refusLigne(refused(seul('ord-w'), PAYEE), row('ord-w'))).toEqual({ notice: 'courses.refus_payee', aide: 'courses.refus_payee_attente' });
    for (const key of ['courses.refus_payee', 'courses.refus_payee_reprendre', 'courses.refus_payee_en_route', 'courses.refus_payee_attente']) {
      expect(t(key), key).not.toBe(key);
    }
    // The sentence speaks of payment: it is said in the money register; what to do next stays neutral.
    const catalogue = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'i18n', 'catalog.json'), 'utf8')) as { key: string; register: string }[];
    const registre = (key: string) => catalogue.find((e) => e.key === key)?.register;
    expect(registre('courses.refus_payee')).toBe('money');
    for (const key of ['courses.refus_payee_reprendre', 'courses.refus_payee_en_route', 'courses.refus_payee_attente', 'courses.reprise_deja']) {
      expect(registre(key), key).toBe('neutral');
    }
  });

  it('any other refusal keeps today\'s one sentence, and a row that left says nothing', () => {
    expect(refusLigne(refused(seul('ord-w'), 'colis_en_course'), row('ord-w'))).toEqual({ notice: 'courses.ligne_echec', aide: null });
    expect(refusLigne(refused(seul('ord-w'), ''), row('ord-w'))).toEqual({ notice: 'courses.ligne_echec', aide: null });
    const left = terminer(avancer(commencer(demander(RETRAIT_IDLE, demandeLigne(row('ord-w'))))!.ui, seul('ord-w'), true, 'retire'));
    expect(refusLigne(left, row('ord-w'))).toBeNull();
  });
});

describe('« Tout retirer » ends with its true count and the orders that stayed', () => {
  it('counts only what the door removed, names only what it refused, in the order of the sweep', () => {
    const asked = demander(RETRAIT_IDLE, demandeToutes(['ord-a', 'ord-b', 'ord-c', 'ord-d'].map((orderId) => ({ orderId, etat: 'attente' as const }))));
    let ui = commencer(asked)!.ui;
    ui = avancer(ui, seul('ord-a'), true, 'retire');
    ui = avancer(ui, seul('ord-b'), false, 'commande_payee_en_cours');
    ui = avancer(ui, seul('ord-c'), true, 'inconnu');
    ui = avancer(ui, seul('ord-d'), false, 'commande_payee_en_cours');
    expect(ui.bilan, 'no summary while the sweep runs').toBeNull();
    ui = terminer(ui);
    expect(ui.bilan).toEqual({ retirees: 1, restent: ['ord-b', 'ord-d'] });
    expect(t(bilanKey(1))).toBe('retirée');
    expect(t(bilanKey(0))).toBe('retirée');
    expect(t(bilanKey(2))).toBe('retirées');
    expect(t('courses.bilan_restent')).toBe('Toujours sur le tableau :');
    // A fresh ask clears the last summary.
    expect(demander(ui, demandeLigne({ orderId: 'ord-b', etat: 'attente' })).bilan).toBeNull();
  });

  it('one row\'s retire gives no summary', () => {
    const one = commencer(demander(RETRAIT_IDLE, demandeLigne({ orderId: 'ord-a', etat: 'attente' })))!;
    expect(terminer(avancer(one.ui, seul('ord-a'), true, 'retire')).bilan).toBeNull();
  });
});

describe('« Reprendre » asks before it sends', () => {
  const rows = boardCourses(BOARD);
  const p2 = rows.find((r) => r.orderId === 'ord-p2')!;

  it('the question names the whole course; only « Non » hands over a send, and « Oui » sends nothing', () => {
    const asked = demanderReprise(REPRISE_IDLE, p2);
    expect(asked.demande).toEqual({ assignmentId: 'as-boss', orderIds: ['ord-p1', 'ord-p2'] });
    expect(asked.enVol).toBeNull();
    const kept = garderCourse(asked);
    expect(kept).toMatchObject({ demande: null, enVol: null, gardees: ['as-boss'] });
    expect(commencerReprise(kept), 'nothing to send once he said the rider has it').toBeNull();
    const started = commencerReprise(asked)!;
    expect(started).toMatchObject({ assignmentId: 'as-boss', orderIds: ['ord-p1', 'ord-p2'], ui: { demande: null, enVol: 'as-boss' } });
    expect(commencerReprise(started.ui), 'one send at a time').toBeNull();
    expect(repriseFaite(started.ui, started.orderIds)).toMatchObject({ enVol: null, faite: ['ord-p1', 'ord-p2'] });
  });

  it('a row the board does not offer back cannot be asked, and a refusal is kept per course with its instruction', () => {
    const tenu = rows.find((r) => r.orderId === 'ord-tenu')!;
    expect(demanderReprise(REPRISE_IDLE, tenu)).toBe(REPRISE_IDLE);
    const started = commencerReprise(demanderReprise(REPRISE_IDLE, p2))!;
    const refused = repriseEchouee(started.ui, 'as-boss', 'pickup_verified_not_sealed');
    expect(refused).toMatchObject({ enVol: null, echecs: { 'as-boss': 'pickup_verified_not_sealed' } });
    expect(repriseAideKey('pickup_verified_not_sealed')).toBe('courses.reprise_verifiee');
    expect(repriseAideKey('')).toBe('courses.echec_aide');
    expect(repriseAideKey('not_active')).toBeNull();
    // Asking again clears that course's last refusal.
    expect(demanderReprise(refused, p2).echecs).toEqual({});
  });

  it('custody could not be read (503): the row says it could not, then to check the connection and try again, and « Reprendre » can be asked again', () => {
    const started = commencerReprise(demanderReprise(REPRISE_IDLE, p2))!;
    const muet = repriseEchouee(started.ui, 'as-boss', 'custody_unverifiable');
    expect(muet).toMatchObject({ enVol: null, deja: false, echecs: { 'as-boss': 'custody_unverifiable' } });
    expect(repriseAideKey('custody_unverifiable')).toBe('courses.echec_aide');
    expect(t('courses.reprise_echec')).toBe("La course n'a pas pu être reprise.");
    expect(t('courses.echec_aide')).toBe('Vérifiez la connexion, puis réessayez.');
    expect(demanderReprise(muet, p2).demande).toEqual({ assignmentId: 'as-boss', orderIds: ['ord-p1', 'ord-p2'] });
  });

  it('the rider already took the parcel at the stall (409 `custody_begun`): the row keeps the refusal, says the course stays his and where each ending goes', () => {
    const started = commencerReprise(demanderReprise(REPRISE_IDLE, p2))!;
    const commencee = repriseEchouee(started.ui, 'as-boss', 'custody_begun');
    expect(commencee).toMatchObject({ enVol: null, deja: false, echecs: { 'as-boss': 'custody_begun' } });
    expect(repriseAideKey('custody_begun')).toBe('courses.reprise_commencee');
    expect(t('courses.reprise_commencee')).toBe(
      'Le coursier a déjà pris le colis chez le vendeur, la course reste donc avec lui. Si la cliente refuse le colis, il le ramène au vendeur. ' +
        'Si la livraison est manquée, elle revient ici, dans « Prochain passage à fixer ». Si le colis est perdu, déclarez-le dans Boutik+, Opérations, « Colis perdu en route ».',
    );
  });

  it('a course that had already changed (409 `not_active`, 404 `unknown_assignment`): no row refusal, the desk says it once, and the next ask clears it', () => {
    expect(REPRISE_IDLE.deja).toBe(false);
    for (const raison of ['not_active', 'unknown_assignment']) {
      const started = commencerReprise(demanderReprise(REPRISE_IDLE, p2))!;
      const deja = repriseEchouee(started.ui, 'as-boss', raison);
      expect(deja, raison).toMatchObject({ enVol: null, deja: true, echecs: {} });
      expect(demanderReprise(deja, p2).deja, raison).toBe(false);
    }
    expect(t('courses.reprise_deja')).toBe('Cette course avait déjà changé. Voici le tableau à jour.');
  });
});

describe('the take-back port', () => {
  function wire(status: number, body: unknown) {
    const sent: { url: string; body: Record<string, unknown> }[] = [];
    const fetchFn = async (url: string, init?: RequestInit): Promise<Response> => {
      sent.push({ url, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
      return Response.json(body, { status });
    };
    return { sent, port: httpCourses('http://logistique', 'cle', fetchFn) };
  }

  it('sends the founder\'s answer exactly as given — never a default — on the take-back door, by assignment', async () => {
    for (const answer of [true, false]) {
      const { sent, port } = wire(428, { ok: false, reason: 'custody_bound_not_asserted' });
      await port.reprendre('as-boss', answer);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.url).toBe('http://logistique/ops/assignment/take-back');
      expect(sent[0]!.body).toMatchObject({ assignmentId: 'as-boss', custodyNotBegun: answer });
      expect(typeof sent[0]!.body['command_id']).toBe('string');
    }
  });

  it('a 200 that does not name the taken-back status is a refusal, by name', async () => {
    const ok = wire(200, { ok: true, duplicate: false, assignment: { assignmentId: 'as-boss', status: 'taken_back_by_dispatch' } });
    expect(await ok.port.reprendre('as-boss', true)).toEqual({ kind: 'ok', value: { status: 'taken_back_by_dispatch' } });
    const vide = wire(200, { ok: true });
    expect(await vide.port.reprendre('as-boss', true)).toEqual({ kind: 'refused', reason: 'reponse_sans_statut' });
    const autre = wire(200, { ok: true, assignment: { status: 'acknowledged' } });
    expect(await autre.port.reprendre('as-boss', true)).toEqual({ kind: 'refused', reason: 'reponse_sans_statut' });
    const refus = wire(409, { ok: false, reason: 'pickup_verified_not_sealed', orderIds: ['ord-p1'] });
    expect(await refus.port.reprendre('as-boss', true)).toEqual({ kind: 'refused', reason: 'pickup_verified_not_sealed' });
  });

  it('custody unreadable (503), a course already changed (409, 404) and a parcel already with the rider (409) come back as refusals by name', async () => {
    expect(await wire(503, { ok: false, reason: 'custody_unverifiable' }).port.reprendre('as-boss', true)).toEqual({ kind: 'refused', reason: 'custody_unverifiable' });
    expect(await wire(409, { ok: false, reason: 'not_active' }).port.reprendre('as-boss', true)).toEqual({ kind: 'refused', reason: 'not_active' });
    expect(await wire(404, { ok: false, reason: 'unknown_assignment' }).port.reprendre('as-boss', true)).toEqual({ kind: 'refused', reason: 'unknown_assignment' });
    expect(await wire(409, { ok: false, reason: 'custody_begun', orderIds: ['ord-p1'] }).port.reprendre('as-boss', true)).toEqual({ kind: 'refused', reason: 'custody_begun' });
  });
});
