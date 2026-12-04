import { afterEach, describe, expect, it } from 'vitest';
import {
  attendre, banc, commande, confier, coursier, courseAcceptee, gardien, livrerArticle, moi, ops, prisEnCharge, tableau,
  type Banc, type Json,
} from './banc-deux';

/**
 * ═══ A PACKAGE DECLARED LOST WHILE ONE OF ITS ARTICLES IS BEING DELIVERED ═══
 *
 * §6.5 (founder rulings 2026-11-27 and 2026-12-01): the declaration covers
 * the articles the rider still holds; « The course closes, and the rider is
 * freed, once every article it carries is delivered, back home or declared
 * lost. »
 *
 * The race, on the two real Workers: the founder declares a two-article
 * package lost; logistics reads both articles with the rider; while its word
 * to custody for article A is still on the wire, the rider drops article B
 * at the buyer's door and custody tells logistics so. Then A is declared
 * lost, and B's own word comes back « no longer with the rider ». Every
 * article is now settled — one delivered, one lost — so the course closes
 * and the rider is free, whatever the founder's answer says about B.
 * Asked of custody's ledger, the board and the rider's own read.
 */

let ouverts: Banc[] = [];
afterEach(async () => {
  await Promise.all(ouverts.map((b) => b.fermer()));
  ouverts = [];
});

describe('the lost declaration and a delivery that cross', () => {
  it('B delivered while A\'s declaration is on the wire: B is answered as no longer with the rider, A is lost, the course closes and the rider takes his next course', async () => {
    const b = banc();
    ouverts.push(b);
    const A = 'ord-croise-a';
    const B = 'ord-croise-b';
    const R = 'rider-croise';
    const code = await coursier(b, R, 'cr');
    const { assignmentId } = await courseAcceptee(b, [A, B], R, code, 'cr');
    const { codeScelle, chains } = await prisEnCharge(b, [A, B], code);
    for (const o of [A, B]) expect(await gardien(b, o)).toBe(`courier:${R}`);

    const tenu = b.retenir((path, corps) => path === '/produce/colis/perdu' && (JSON.parse(corps) as Json)['orderId'] === A);
    const declaration = ops(b, '/ops/colis/perdu', { command_id: 'cr-perdu', orderId: A, montants: [{ orderId: A, amount: 5_000 }, { orderId: B, amount: 7_000 }] });
    await tenu.arrivee();
    // While A's word waits on the wire, B reaches the buyer and custody tells the book.
    await livrerArticle(b, B, code, chains[B]!, codeScelle);
    expect(await gardien(b, B)).toBe('customer');
    await attendre(
      async () => (((await tableau(b))['colisEnCourse'] as Record<string, Json>)[assignmentId]?.['reglement'] as Json | undefined)?.[B],
      (r) => r === 'livree',
      'custody\'s delivery message for B never reached the book',
    );
    tenu.lacher();
    expect(await declaration).toEqual({ status: 409, json: { ok: false, reason: 'pas_chez_le_livreur', orderIds: [B] } });

    expect(await gardien(b, A)).toBe('lost:sera');
    expect(await gardien(b, B)).toBe('customer');
    // Every article settled: the course is closed and the rider is free.
    expect((await moi(b, code))['assignment'], 'the course is off his phone').toBeNull();
    expect(JSON.stringify(await tableau(b)).includes(assignmentId), 'the course is off the founder\'s board').toBe(false);
    const suivante = await commande(b, ['ord-croise-suivante'], 'cr2');
    expect(typeof (await confier(b, suivante, R, 'cr2'))).toBe('string');
  }, 120_000);

  it('B delivered while A\'s declaration is on the wire, then custody silent on B\'s word: A is lost, the course closes before that answer goes out, and the rider takes his next course', async () => {
    const b = banc();
    ouverts.push(b);
    const k = 'cs';
    const A = `ord-croise-${k}-a`;
    const B = `ord-croise-${k}-b`;
    const R = `rider-croise-${k}`;
    const code = await coursier(b, R, k);
    const { assignmentId } = await courseAcceptee(b, [A, B], R, code, k);
    const { codeScelle, chains } = await prisEnCharge(b, [A, B], code);

    const tenu = b.retenir((path, corps) => path === '/produce/colis/perdu' && (JSON.parse(corps) as Json)['orderId'] === A);
    const declaration = ops(b, '/ops/colis/perdu', { command_id: `${k}-perdu`, orderId: A, montants: [{ orderId: A, amount: 5_000 }, { orderId: B, amount: 7_000 }] });
    await tenu.arrivee();
    await livrerArticle(b, B, code, chains[B]!, codeScelle);
    await attendre(
      async () => (((await tableau(b))['colisEnCourse'] as Record<string, Json>)[assignmentId]?.['reglement'] as Json | undefined)?.[B],
      (r) => r === 'livree',
      'custody\'s delivery message for B never reached the book',
    );
    // A's word is already past the door; B's gets no answer (this bench's silence reaches the door as a 5xx).
    b.silencieuse = true;
    tenu.lacher();
    expect(await declaration).toEqual({ status: 503, json: { ok: false, reason: 'custody_unreachable' } });
    b.silencieuse = false;

    expect(await gardien(b, A)).toBe('lost:sera');
    expect((await moi(b, code))['assignment'], 'the course is off his phone').toBeNull();
    expect(JSON.stringify(await tableau(b)).includes(assignmentId), 'the course is off the founder\'s board').toBe(false);
    const suivante = await commande(b, [`ord-croise-${k}-suivante`], `${k}2`);
    expect(typeof (await confier(b, suivante, R, `${k}2`))).toBe('string');
  }, 120_000);
});
