import { afterEach, describe, expect, it } from 'vitest';
import {
  CUSTODY_OPS, appPorts, banc, coursier, commande, courseAcceptee, gardien, intake, moi, ops, prisEnCharge, stockes, tableau, T,
  type Banc, type Json,
} from './banc-deux';
import { commeUnRetraitAncien } from './retrait-ancien';

/**
 * ═══ A PARCEL CUSTODY STILL PLACES WITH A RIDER — on the two real Workers ═══
 *
 * SE-I03 « A courier has at most one active RouteManifest and one current
 * stop » · SE-I04 « task status alone MUST NOT be custody truth » · SE3
 * « single-job in pilot » · SE3.1 « cancelled task can't leave custody
 * inventory » · §6.5 « only while a courier is the current custodian ».
 *
 * The state: a sealed parcel whose course an earlier « Retirer » made the
 * book forget (retrait-ancien.ts, the stored book as that build left it).
 * Custody's ledger still names the rider; the book names nothing. Every
 * answer here is asked of custody's ledger, the board, the roster, the
 * rider's own read and the stored facts — never of one response alone.
 *
 * THE BOUND: a restore of the dispatch object to a moment before it heard
 * custody's word takes that word with it. If the restored book names the
 * order on no course of his, nothing here asks custody about that parcel:
 * the board, the roster and the assign door cannot see it. Custody's own
 * ledger still names him.
 */

let ouverts: Banc[] = [];
afterEach(async () => {
  await Promise.all(ouverts.map((b) => b.fermer()));
  ouverts = [];
});

/** A sealed parcel on the rider, its order cancelled, its course forgotten by the book. */
async function colisOublie(tag: string): Promise<{ b: Banc; O: string; R: string; code: string }> {
  const b = banc();
  ouverts.push(b);
  const O = `ord-${tag}`;
  const R = `rider-${tag}`;
  const code = await coursier(b, R, tag);
  await courseAcceptee(b, [O], R, code, tag);
  await prisEnCharge(b, [O], code);
  expect(await gardien(b, O)).toBe(`courier:${R}`);
  expect((await intake(b, '/intake/funding', { orderId: O, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: T })).status).toBe(200);
  await b.redemarrer((dir) => commeUnRetraitAncien(dir, O, `courier:${R}`, `pkg-${O}`));
  expect((await moi(b, code))['assignment'], 'the book forgot the course').toBeNull();
  expect(((await moi(b, code))['manifest'] as Json)['custodyInventory'], 'the ledger still places the parcel with him').toEqual([`pkg-${O}`]);
  return { b, O, R, code };
}

const ligne = (riders: unknown, riderId: string): Json | undefined => (riders as Json[]).find((r) => r['riderId'] === riderId);

describe('a rider custody still places a parcel with is not given a second course', () => {
  it('the board and the roster say he cannot take one, the assign door refuses by its own name, and the task stays waiting', async () => {
    const { b, R, code } = await colisOublie('porte-1');
    const board = await tableau(b);
    expect(ligne(board['riders'], R)?.['assignable'], 'the founder\'s board').toBe(false);
    expect(ligne((await ops(b, '/ops/riders')).json['riders'], R)?.['assignable'], 'the roster').toBe(false);

    const O2 = 'ord-porte-1-suivante';
    const taskId = await commande(b, [O2], 'porte-1b');
    const refus = await ops(b, '/ops/assign', { command_id: 'porte-1b-a', taskId, riderId: R });
    expect(refus.status).toBe(409);
    expect(refus.json).toMatchObject({ ok: false, reason: 'rider_already_has_active_assignment' });
    // Asked of the book: nothing on his name, the task still waits.
    const apres = await tableau(b);
    expect((apres['assignments'] as Json[]).map((a) => a['orderId'])).not.toContain(O2);
    expect((apres['queued'] as Json[]).map((q) => q['orderId'])).toContain(O2);
    expect((await moi(b, code))['assignment']).toBeNull();
  }, 120_000);

  it('with custody silent, the last word custody gave still stands: refused the same, nothing granted', async () => {
    const { b, R } = await colisOublie('porte-2');
    const taskId = await commande(b, ['ord-porte-2-suivante'], 'porte-2b');
    b.silencieuse = true;
    const refus = await ops(b, '/ops/assign', { command_id: 'porte-2b-a', taskId, riderId: R });
    b.silencieuse = false;
    expect(refus.status).toBe(409);
    expect(refus.json).toMatchObject({ ok: false, reason: 'rider_already_has_active_assignment' });
    expect(((await tableau(b))['assignments'] as Json[])).toEqual([]);
  }, 120_000);

  it('custody moved the parcel on its own since the word this book kept: the assign door asks custody again and gives him the course', async () => {
    const { b, O, R } = await colisOublie('porte-4');
    // Custody's own founder door declares it lost; nothing tells this book, whose stored word still names him.
    const perdu = await b.custody.dispatchFetch('http://custody/ops/colis/perdu', {
      method: 'POST',
      headers: { Authorization: `Bearer ${CUSTODY_OPS}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId: O, command_id: 'porte-4-perdu', amount: 9_000, at: T }),
    });
    expect(perdu.status, await perdu.text()).toBe(200);
    expect(await gardien(b, O)).toBe('lost:sera');
    const taskId = await commande(b, ['ord-porte-4-suivante'], 'porte-4b');
    const faits = stockes(b.dir, 'snap:custody-facts:v1').get('snap:custody-facts:v1') as Record<string, Json>;
    expect(faits[O]?.['custodian'], 'the word this book kept').toBe(`courier:${R}`);
    const granted = await ops(b, '/ops/assign', { command_id: 'porte-4b-a', taskId, riderId: R });
    expect(granted.status, JSON.stringify(granted.json)).toBe(200);
  }, 120_000);

  it('control: another rider, carrying nothing, is given the same task', async () => {
    const { b } = await colisOublie('porte-3');
    const taskId = await commande(b, ['ord-porte-3-suivante'], 'porte-3b');
    await coursier(b, 'rider-porte-3-libre', 'porte-3l');
    const granted = await ops(b, '/ops/assign', { command_id: 'porte-3b-a', taskId, riderId: 'rider-porte-3-libre' });
    expect(granted.status, JSON.stringify(granted.json)).toBe(200);
  }, 120_000);
});

describe('a parcel custody still places with a rider can be declared lost from the founder\'s desk, its course forgotten', () => {
  it('declared for that one order: custody\'s ledger names Séra\'s loss, the claim is filed at the typed amount, the stored word follows, his inventory empties and his shift ends', async () => {
    const { b, O, code } = await colisOublie('perdu-1');
    const declare = await ops(b, '/ops/colis/perdu', { command_id: 'perdu-1-d', orderId: O, montants: [{ orderId: O, amount: 9_000 }] });
    expect(declare).toEqual({ status: 200, json: { ok: true, status: 'declare' } });
    expect(await gardien(b, O)).toBe('lost:sera');
    const claims = await b.custody.dispatchFetch(`http://custody/ops/liability-claims?orderId=${O}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
    expect(((await claims.json()) as Json)['claims']).toEqual([{ orderId: O, cause: 'sera_loss', amount: 9_000, evidenceBundleId: `ev-${O}`, state: 'opened' }]);
    const faits = stockes(b.dir, 'snap:custody-facts:v1').get('snap:custody-facts:v1') as Record<string, Json>;
    expect(faits[O]?.['custodian'], 'the stored word').toBe('lost:sera');
    expect(((await moi(b, code))['manifest'] as Json)['custodyInventory']).toEqual([]);
    expect((await appPorts(b).acts.endShift(code)).ok).toBe(true);
    // The same declaration again changes nothing.
    expect(await ops(b, '/ops/colis/perdu', { command_id: 'perdu-1-d', orderId: O, montants: [{ orderId: O, amount: 9_000 }] }))
      .toEqual({ status: 200, json: { ok: true, status: 'deja_declare' } });
  }, 120_000);

  it('with custody silent: refused by name, and nothing moves', async () => {
    const { b, O, R } = await colisOublie('perdu-2');
    b.silencieuse = true;
    const refus = await ops(b, '/ops/colis/perdu', { command_id: 'perdu-2-d', orderId: O, montants: [{ orderId: O, amount: 9_000 }] });
    b.silencieuse = false;
    expect(refus).toEqual({ status: 503, json: { ok: false, reason: 'custody_unverifiable' } });
    expect(await gardien(b, O)).toBe(`courier:${R}`);
  }, 120_000);
});
