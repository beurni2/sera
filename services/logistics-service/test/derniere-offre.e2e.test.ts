import { afterEach, describe, expect, it } from 'vitest';
import { appPorts, banc, commande, confier, coursier, desk, ops, stockes, tableau, type Banc, type Json } from './banc-deux';
import { ecrireStocke } from './retrait-ancien';

/**
 * ═══ A COURSE BACK IN THE QUEUE SAYS HOW ITS LAST OFFER ENDED ═══
 *
 * SE2.3 « unacknowledged → requeue », and a rider may answer « Je ne peux
 * pas ». The founder gives the course again by hand (no auto-assigner, no
 * ranking), so the board says on the waiting course who had it last, whether
 * he said no or never took it, and when. One fact, the last one; nothing is
 * counted or ranked, and nothing keeps the founder from giving it to the same
 * rider again.
 *
 * Both real Workers (`banc-deux.ts`). The riders answer through the rider
 * app's OWN port; the board is read raw and through the dispatch console's OWN
 * port. A lapse is dated from the offer's own limit, never from the sweep
 * that noticed it.
 */

let b: Banc | undefined;
afterEach(async () => {
  await b?.fermer();
  b = undefined;
});

const ligne = async (banque: Banc, taskId: string): Promise<Json | undefined> =>
  ((await tableau(banque))['queued'] as Json[]).find((q) => q['taskId'] === taskId);
const surLaConsole = async (banque: Banc, orderId: string) => {
  const lu = await desk(banque).board();
  if (lu.kind !== 'ok') throw new Error(`the console could not read the board: ${lu.kind}`);
  return lu.value.find((c) => c.orderId === orderId);
};

describe('the last offer of a waiting course — both real Workers', () => {
  it('never offered: nothing is said. Awa says « Je ne peux pas »: her name and the instant. Then Boss lets it run out: his name and the end of his five minutes. Accepted, the course leaves the queue', async () => {
    b = banc();
    const O = 'ord-derniere-offre';
    const codeAwa = await coursier(b, 'rider-do-awa', 'awa');
    const codeBoss = await coursier(b, 'rider-do-boss', 'boss');
    const taskId = await commande(b, [O], 'do');
    expect(await ligne(b, taskId), 'never offered').not.toHaveProperty('derniereOffre');
    expect(await surLaConsole(b, O)).toEqual({ orderId: O, etat: 'attente' });

    // « Je ne peux pas », on the rider app's own port.
    const premiere = await confier(b, taskId, 'rider-do-awa', 'do1');
    const avant = Date.now();
    expect(await appPorts(b).acts.refuserCourse(codeAwa, premiere)).toMatchObject({ ok: true });
    const refus = (await ligne(b, taskId))?.['derniereOffre'] as Json;
    expect(refus).toEqual({ riderId: 'rider-do-awa', issue: 'refusee', at: expect.any(String) });
    expect(Date.parse(refus['at'] as string)).toBeGreaterThanOrEqual(avant - 1);
    expect(Date.parse(refus['at'] as string)).toBeLessThanOrEqual(Date.now() + 1);
    expect(await surLaConsole(b, O)).toEqual({
      orderId: O, etat: 'attente', derniereOffre: { riderName: 'Boss awa', issue: 'refusee', at: refus['at'] },
    });

    // Offered again: with a rider, it is no longer a waiting course.
    const seconde = await ops(b, '/ops/assign', { command_id: 'do2-a', taskId, riderId: 'rider-do-boss' });
    expect(seconde.status).toBe(200);
    expect(await ligne(b, taskId)).toBeUndefined();
    const limite = (seconde.json['assignment'] as Json)['ackDeadline'] as string;
    // Nobody answers; the sweep comes an hour after the limit.
    expect((await ops(b, '/ops/expire-due', { nowIso: new Date(Date.parse(limite) + 60 * 60_000).toISOString() })).status).toBe(200);
    expect((await ligne(b, taskId))?.['derniereOffre'], 'the last one only, dated from his limit').toEqual({ riderId: 'rider-do-boss', issue: 'expiree', at: limite });
    expect(await surLaConsole(b, O)).toMatchObject({ derniereOffre: { riderName: 'Boss boss', issue: 'expiree', at: limite } });

    // The same rider may be given it again, and accept.
    const troisieme = await confier(b, taskId, 'rider-do-boss', 'do3');
    expect((await appPorts(b).acts.accepterCourse(codeBoss, troisieme)).ok).toBe(true);
    expect(await surLaConsole(b, O)).toMatchObject({ etat: 'confiee', riderName: 'Boss boss' });
    expect(await surLaConsole(b, O)).not.toHaveProperty('derniereOffre');
  }, 120_000);

  it('« Accepter » pressed in time but refused by Séra: the board says the offer ran out, never that she did not answer. Kept through a restart; an older record that kept no word says nothing', async () => {
    b = banc();
    const code = await coursier(b, 'rider-do-retiree', 'retiree');
    const taskId = await commande(b, ['ord-do-retiree'], 'dor');
    const assignmentId = await confier(b, taskId, 'rider-do-retiree', 'dor');
    // The founder takes her certification back while the offer is on her phone.
    expect((await ops(b, '/ops/riders/certify', { riderId: 'rider-do-retiree', certified: false })).status).toBe(200);
    expect((await appPorts(b).acts.accepterCourse(code, assignmentId)).ok).toBe(false);
    expect((await ops(b, '/ops/expire-due', { nowIso: new Date(Date.now() + 60 * 60_000).toISOString() })).status).toBe(200);
    const dite = (await ligne(b, taskId))?.['derniereOffre'];
    expect(dite).toEqual({ riderId: 'rider-do-retiree', issue: 'expiree', at: expect.any(String) });

    await b.redemarrer();
    expect((await ligne(b, taskId))?.['derniereOffre'], 'the same after a restart').toEqual(dite);

    // The same record as a release before this one left it: ended, no word of how.
    await b.redemarrer((dir) => {
      const livre = stockes(dir, 'snap:book:v1').get('snap:book:v1') as { assignments: [string, Json][] };
      const fiche = livre.assignments.find(([id]) => id === assignmentId)![1];
      expect(fiche['status']).toBe('returned_to_queue');
      expect(delete fiche['lapsedAt']).toBe(true);
      expect(ecrireStocke(dir, 'snap:book:v1', livre)).toBe(1);
    });
    expect(await ligne(b, taskId)).toMatchObject({ taskId });
    expect(await ligne(b, taskId)).not.toHaveProperty('derniereOffre');
  }, 120_000);

  it('taken back by the founder and composed again: a new course, it says nothing of the offers before', async () => {
    b = banc();
    const O = 'ord-do-reprise';
    const codeA = await coursier(b, 'rider-do-a', 'a');
    await coursier(b, 'rider-do-b', 'b');
    const taskId = await commande(b, [O], 'dot1');
    expect(await appPorts(b).acts.refuserCourse(codeA, await confier(b, taskId, 'rider-do-a', 'dot1'))).toMatchObject({ ok: true });
    const seconde = await confier(b, taskId, 'rider-do-b', 'dot2');
    expect((await ops(b, '/ops/assignment/take-back', { command_id: 'dot-rep', assignmentId: seconde, custodyNotBegun: true })).status).toBe(200);
    expect(await surLaConsole(b, O), 'taken back: off the queue').toBeUndefined();
    const neuve = await commande(b, [O], 'dot3');
    expect(neuve).not.toBe(taskId);
    expect(await surLaConsole(b, O)).toEqual({ orderId: O, etat: 'attente' });
  }, 120_000);

  it('a package back in the queue says it on each of its articles', async () => {
    b = banc();
    const [P1, P2] = ['ord-do-p1', 'ord-do-p2'];
    const code = await coursier(b, 'rider-do-colis', 'colis');
    const taskId = await commande(b, [P1, P2], 'dop');
    const assignmentId = await confier(b, taskId, 'rider-do-colis', 'dop');
    expect(await appPorts(b).acts.refuserCourse(code, assignmentId)).toMatchObject({ ok: true });
    for (const id of [P1, P2]) {
      expect(await surLaConsole(b, id), id).toMatchObject({ etat: 'attente', colis: [P1, P2], derniereOffre: { riderName: 'Boss colis', issue: 'refusee' } });
    }
  }, 120_000);
});
