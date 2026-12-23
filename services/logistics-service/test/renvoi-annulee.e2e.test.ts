import { ENREGISTREMENTS, formeConnue } from '@platform/recorded-answers';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CUSTODY_OPS, INTAKE, PRODUCE_KEY, SUPPLIER, T, attendre, banc, coursier, courseAcceptee, desk, gardien, intake, moi, ops, prisEnCharge, riderCustody,
  type Banc, type Json,
} from './banc-deux';

/**
 * ═══ « RENVOYER AU VENDEUR » TAKES A CANCELLED ORDER'S SEALED PARCEL HOME ═══
 *
 * Founder choice 4 (card 2026-12-08): an order Shop+ cancelled after the seal
 * is never handed over and no door payment is asked; the founder's « Renvoyer
 * au vendeur » takes its parcel home directly — no refusal, no outcome, no fee
 * (Shop+'s cancel already settled the money). The return opens on custody's
 * file as the founder's act; the parcel stays the rider's until the
 * supplier's two-key handover at the stall (§6.5, SE-I04).
 *
 * A course the founder never rescheduled keeps its answer when the order is
 * NOT cancelled: `409 course_non_reprogrammee`, nothing relayed. A bag goes
 * this road only when every article still undecided is cancelled; one live
 * article keeps that answer for the whole bag. In a bag, an article custody
 * already holds as lost has ended: it is reported lost and the rest go home
 * (a lone order custody holds as lost keeps its `409 custody_refused`).
 *
 * Both real Workers (`banc-deux.ts`); the founder's gesture is the dispatch
 * console's own port. The outcome is asked of custody's ledger and events,
 * of the rider's own session, and of the wire between the two Workers.
 */

let b: Banc | undefined;
afterEach(async () => {
  await b?.fermer();
  b = undefined;
});

const T2 = '2026-12-03T09:30:00.000Z';
const annuler = (b: Banc, orderId: string) => intake(b, '/intake/funding', { orderId, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: T2 });

async function lu(b: Banc, path: string, orderId: string): Promise<Json> {
  const res = await b.custody.dispatchFetch(`http://custody${path}?orderId=${orderId}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
  return (await res.json()) as Json;
}
const registre = async (b: Banc, orderId: string) => (await lu(b, '/ops/ledger', orderId))['entries'] as { kind: string; payload: Json }[];
const evenements = async (b: Banc, orderId: string) => (await lu(b, '/ops/events', orderId))['events'] as { name: string; payload: Json }[];
const assignation = async (b: Banc, code: string) => (await moi(b, code))['assignment'] as Json | null;

async function fournisseurTape(b: Banc, body: Json): Promise<Json> {
  const res = await b.logistics.dispatchFetch('http://logistics/intake/retour/verify', {
    method: 'POST',
    headers: { Authorization: `Bearer ${INTAKE}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return (await res.json()) as Json;
}

/** Custody's produce door, asked directly — the founder's earlier word on this file. */
async function perduChezCustody(b: Banc, orderId: string, commandId: string, amount: number): Promise<{ status: number; json: Json }> {
  const res = await b.custody.dispatchFetch('http://custody/produce/colis/perdu', {
    method: 'POST',
    headers: { Authorization: `Bearer ${PRODUCE_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ orderId, command_id: commandId, amount, at: T }),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

/** A course accepted, its parcel checked and sealed in R's hands. */
async function scelle(b: Banc, O: string, R: string, tag: string): Promise<{ code: string; assignmentId: string }> {
  const code = await coursier(b, R, tag);
  const { assignmentId } = await courseAcceptee(b, [O], R, code, tag);
  await prisEnCharge(b, [O], code);
  expect(await gardien(b, O)).toBe(`courier:${R}`);
  return { code, assignmentId };
}

describe('the founder sends a cancelled order\'s sealed parcel home — both real Workers', () => {
  it('first passage, never rescheduled: accepted; custody opens the return with no refusal and no fee; the rider stays the holder until the two keys at the stall', async () => {
    b = banc();
    const O = 'ord-rva-1';
    const R = 'rider-rva-1';
    const { code, assignmentId } = await scelle(b, O, R, 'rva1');
    expect((await annuler(b, O)).status).toBe(200);
    const avant = await registre(b, O);
    const appelsAvant = b.appels.length;

    const decide = await desk(b).renvoyer(O, 'rva1-renvoi');
    expect(decide.kind, JSON.stringify(decide)).toBe('ok');
    if (decide.kind !== 'ok') return;
    const decideAt = decide.value.decideAt;
    expect(Number.isFinite(Date.parse(decideAt))).toBe(true);

    // The wire: the founder's word reached custody once, on its own door; the rescheduled course's door is not used.
    const relais = b.appels.slice(appelsAvant).filter((a) => a.path.startsWith('/produce/return/'));
    expect(relais.map((a) => a.path)).toEqual(['/produce/return/annulee']);
    expect(JSON.parse(relais[0]!.corps)).toEqual({ orderId: O, command_id: expect.any(String), at: decideAt });

    // Custody's file: one decision, the founder's return of a cancelled order — no family, no reason, no fee.
    const apres = await registre(b, O);
    expect(apres.slice(0, avant.length), 'nothing before it moved').toEqual(avant);
    expect(apres.slice(avant.length)).toEqual([expect.objectContaining({ kind: 'validation_decision', payload: { result: 'cancelled_order_return_opened' } })]);
    const ev = await evenements(b, O);
    expect(ev.map((e) => e.name), 'no refusal is told to Shop+').not.toContain('delivery.refused.v1');
    expect(ev.at(-1)).toMatchObject({ name: 'return.logistics_requested.v1', payload: { order_id: O } });
    // Field names, never the text: the delivery service names a task by a random UUID, whose hex can spell « fee ».
    expect(ev.at(-1)!.payload, 'the decision wrote its ids, nothing else').toEqual({ order_id: O, task_id: expect.any(String), package_id: expect.any(String) });
    const noms = (v: unknown): string[] => (v === null || typeof v !== 'object' ? [] : Array.isArray(v) ? v.flatMap(noms) : Object.entries(v).flatMap(([k, x]) => [k, ...noms(x)]));
    expect(noms(ev.at(-1)).filter((k) => /fee/i.test(k)), 'no fee on what the decision wrote').toEqual([]);
    expect(await lu(b, '/ops/ledger/verify', O)).toMatchObject({ ok: true, valid: true, headMatches: true });
    expect(await gardien(b, O), 'the decision moves nothing: the parcel is still his').toBe(`courier:${R}`);

    // The same word again, and a fresh one: the decision already made, never a second relay.
    expect(await desk(b).renvoyer(O, 'rva1-renvoi')).toEqual({ kind: 'ok', value: { decideAt } });
    expect(await desk(b).renvoyer(O, 'rva1-renvoi-encore')).toEqual({ kind: 'ok', value: { decideAt } });
    expect(b.appels.slice(appelsAvant).filter((a) => a.path.startsWith('/produce/return/'))).toHaveLength(1);

    // The rider's phone: the decision on his session, then his return key, then the supplier's.
    const ouvert = await attendre(() => assignation(b!, code), (a) => typeof a?.['codeRetour'] === 'string', 'the rider\'s return key never reached his session');
    expect(ouvert).toMatchObject({ assignmentId, retourDecideAt: decideAt, codeRetourFournisseur: null });
    const codeRetour = ouvert!['codeRetour'] as string;
    expect(await fournisseurTape(b, { command_id: 'rva1-sv', orderId: O, code: codeRetour })).toEqual({ ok: true, verdict: 'confirme', orderIds: [O] });
    const confirme = await attendre(() => assignation(b!, code), (a) => typeof a?.['codeRetourFournisseur'] === 'string', 'the supplier key never reached the rider');
    const codeFournisseur = confirme!['codeRetourFournisseur'] as string;

    // Never handed to the buyer, and no door payment asked.
    expect((await riderCustody(b, '/rider/delivery/drop', code, { orderId: O, command_id: 'rva1-drop', dropCode: `DROP-${O}` })).json)
      .toMatchObject({ ok: false, reason: 'order_cancelled' });

    // Home on the two keys at the stall.
    let home: { status: number; json: Json } = { status: 0, json: {} };
    for (let i = 0; i < 40; i += 1) {
      home = await riderCustody(b, '/rider/return/handover', code, { orderId: O, command_id: `rva1-ho-${i}`, sellerKey: codeFournisseur, riderKey: codeRetour });
      if (home.status === 200) break;
      expect(home.json).toMatchObject({ ok: false, reason: 'return_two_key_refused' });
      await new Promise((r) => setTimeout(r, 250));
    }
    expect(home.status, JSON.stringify(home.json)).toBe(200);
    expect(await gardien(b, O)).toBe(`seller:${SUPPLIER}`);
    await attendre(() => assignation(b!, code), (a) => a === null, 'the course never closed once the parcel was home');
    const fin = await evenements(b, O);
    expect(fin.map((e) => e.name), 'still no refusal told, and no delivery').not.toContain('delivery.refused.v1');
    expect(fin.map((e) => e.name)).not.toContain('delivery.validated.v1');
  }, 240_000);

  it('the same course, order NOT cancelled: today\'s answer by name, nothing relayed, nothing written', async () => {
    b = banc();
    const O = 'ord-rva-2';
    const R = 'rider-rva-2';
    const { code } = await scelle(b, O, R, 'rva2');
    const avant = await registre(b, O);
    const appelsAvant = b.appels.length;
    expect(await desk(b).renvoyer(O, 'rva2-renvoi')).toEqual({ kind: 'refused', reason: 'course_non_reprogrammee' });
    expect(b.appels.slice(appelsAvant).filter((a) => a.path.startsWith('/produce/return/'))).toEqual([]);
    expect(await registre(b, O)).toEqual(avant);
    expect((await assignation(b, code))?.['retourDecideAt']).toBeNull();
  }, 240_000);

  it('a bag with one article cancelled and one still live: today\'s answer by name, nothing relayed, nothing written', async () => {
    b = banc();
    const [O1, O2] = ['ord-rva-3a', 'ord-rva-3b'];
    const R = 'rider-rva-3';
    const code = await coursier(b, R, 'rva3');
    await courseAcceptee(b, [O1, O2], R, code, 'rva3');
    await prisEnCharge(b, [O1, O2], code);
    expect((await annuler(b, O1)).status).toBe(200);
    const avant = [await registre(b, O1), await registre(b, O2)];
    const appelsAvant = b.appels.length;
    expect(await desk(b).renvoyer(O1, 'rva3-renvoi')).toEqual({ kind: 'refused', reason: 'course_non_reprogrammee' });
    expect(b.appels.slice(appelsAvant).filter((a) => a.path.startsWith('/produce/return/'))).toEqual([]);
    expect([await registre(b, O1), await registre(b, O2)]).toEqual(avant);
    expect((await assignation(b, code))?.['retourDecideAt']).toBeNull();
  }, 240_000);

  it('a bag with every article cancelled: each goes home on its own file, the first order last; nothing moves hands', async () => {
    b = banc();
    const [O1, O2] = ['ord-rva-4a', 'ord-rva-4b'];
    const R = 'rider-rva-4';
    const code = await coursier(b, R, 'rva4');
    await courseAcceptee(b, [O1, O2], R, code, 'rva4');
    await prisEnCharge(b, [O1, O2], code);
    expect((await annuler(b, O1)).status).toBe(200);
    expect((await annuler(b, O2)).status).toBe(200);
    const appelsAvant = b.appels.length;
    const decide = await desk(b).renvoyer(O1, 'rva4-renvoi');
    expect(decide, JSON.stringify(decide)).toEqual({ kind: 'ok', value: { decideAt: expect.any(String), colis: { renvoyes: [O1, O2], termines: [] } } });
    const relais = b.appels.slice(appelsAvant).filter((a) => a.path.startsWith('/produce/return/'));
    expect(relais.map((a) => [a.path, JSON.parse(a.corps)['orderId']])).toEqual([['/produce/return/annulee', O2], ['/produce/return/annulee', O1]]);
    for (const O of [O1, O2]) {
      expect((await registre(b, O)).at(-1), O).toMatchObject({ kind: 'validation_decision', payload: { result: 'cancelled_order_return_opened' } });
      expect((await evenements(b, O)).map((e) => e.name), O).not.toContain('delivery.refused.v1');
      expect(await gardien(b, O), O).toBe(`courier:${R}`);
    }
    if (decide.kind !== 'ok') return;
    expect((await assignation(b, code))?.['retourDecideAt']).toBe(decide.value.decideAt);
  }, 240_000);

  it('a bag with every article cancelled, one already lost at custody: the lost one is reported ended, the other goes home; a second press replays', async () => {
    b = banc();
    const [O1, O2] = ['ord-rva-5a', 'ord-rva-5b'];
    const R = 'rider-rva-5';
    const code = await coursier(b, R, 'rva5');
    await courseAcceptee(b, [O1, O2], R, code, 'rva5');
    await prisEnCharge(b, [O1, O2], code);
    expect((await annuler(b, O1)).status).toBe(200);
    expect((await annuler(b, O2)).status).toBe(200);
    // The founder's earlier word, on O1's file at custody alone: lost on the road.
    expect(await perduChezCustody(b, O1, 'rva5-perdu', 9000)).toEqual({ status: 200, json: { ok: true, status: 'declare' } });
    expect(await gardien(b, O1)).toBe('lost:sera');
    const perduAvant = await registre(b, O1);
    const appelsAvant = b.appels.length;

    const reponse = await ops(b, '/ops/retour/decider', { command_id: 'rva5-renvoi', orderId: O1 });
    expect(reponse, JSON.stringify(reponse)).toEqual({
      status: 200,
      json: { ok: true, status: 'retour_decide', decideAt: expect.any(String), outcome: null, renvoyes: [O2], termines: [{ orderId: O1, fin: 'perdue' }] },
    });
    const porte = ENREGISTREMENTS.find((p) => p.producteur === 'sera' && p.methode === 'POST' && p.chemin === '/ops/retour/decider');
    expect(formeConnue(porte?.formes ?? [], reponse.status, reponse.json), 'a form the canon already records for this door').toBe(true);
    const decideAt = reponse.json['decideAt'] as string;

    // Each article asked once on its own file, the first order last.
    const relais = b.appels.slice(appelsAvant).filter((a) => a.path.startsWith('/produce/return/'));
    expect(relais.map((a) => [a.path, JSON.parse(a.corps)['orderId']])).toEqual([['/produce/return/annulee', O2], ['/produce/return/annulee', O1]]);

    // The book kept the decision: the rider's session carries it.
    expect((await assignation(b, code))?.['retourDecideAt']).toBe(decideAt);

    // The same press again, and a fresh one: the decision already made, never relayed again.
    expect(await desk(b).renvoyer(O1, 'rva5-renvoi')).toEqual({ kind: 'ok', value: { decideAt } });
    expect(await desk(b).renvoyer(O1, 'rva5-renvoi-encore')).toEqual({ kind: 'ok', value: { decideAt } });
    expect(b.appels.slice(appelsAvant).filter((a) => a.path.startsWith('/produce/return/'))).toHaveLength(2);

    // Custody's files: O2's return is open and still in the rider's hands; O1 is still lost, its file unchanged.
    expect((await registre(b, O2)).at(-1)).toMatchObject({ kind: 'validation_decision', payload: { result: 'cancelled_order_return_opened' } });
    expect(await gardien(b, O2)).toBe(`courier:${R}`);
    expect(await gardien(b, O1)).toBe('lost:sera');
    expect(await registre(b, O1)).toEqual(perduAvant);
  }, 240_000);
});
