import { afterEach, describe, expect, it } from 'vitest';
import {
  CUSTODY_OPS, appPorts, attendre, banc, commande, confier, accepter, coursier, gardien, intake, livrerArticle, moi, prisEnCharge, riderCustody,
  stockes,
  type Banc, type Json,
} from './banc-deux';

/**
 * ═══ ONE ARTICLE OF A BAG CANCELLED AFTER « PRÊT », BEFORE THE SEAL ═══
 *
 * Founder choice 3: « Annuler et rembourser » after « prêt » reaches a bag of
 * several articles. Séra hears it the way it always has — Shop+'s funding
 * fact, « cancelled », at the intake door — for one order of a bag on a live
 * course. For that article:
 *
 *  · it ends `non_enlevee` (the existing ending: it never left its supplier);
 *  · a check custody already accepted, not sealed, is cancelled by custody's
 *    own act for a check cancelled before the seal;
 *  · any later check or seal of it by the rider is refused, also while
 *    custody is still cancelling the check: he no longer carries it;
 *  · the rest of the bag goes on, to her door, and the course ends.
 *
 * An article already sealed is the rider's: nothing of its road moves here.
 * Both real Workers, wired to each other; the rider's gestures on his own
 * doors; the outcome asked of the logistics book and custody's file.
 */

const T2 = '2026-12-03T09:30:00.000Z';

let ouverts: Banc[] = [];
afterEach(async () => {
  await Promise.all(ouverts.map((b) => b.fermer()));
  ouverts = [];
});
function ouvrir(): Banc {
  const b = banc();
  ouverts.push(b);
  return b;
}

const annuler = (b: Banc, orderId: string) => intake(b, '/intake/funding', { orderId, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: T2 });
const codes = async (b: Banc, code: string): Promise<{ codeVerification: string; codeScelle: string }> => {
  const s = await attendre(async () => {
    const lu = await appPorts(b).session.signIn(code);
    return lu.ok ? lu.session.assignment : null;
  }, (a) => typeof a?.codeVerification === 'string', 'the rider never held his course codes');
  return { codeVerification: s!.codeVerification as string, codeScelle: s!.codeScelle as string };
};
async function chaineOuverte(b: Banc, o: string): Promise<void> {
  await attendre(async () => {
    const res = await b.custody.dispatchFetch(`http://custody/ops/ledger?orderId=${o}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
    await res.text();
    return res.status;
  }, (s) => s === 200, `custody chain ${o} never opened`);
}
async function actesDePorte(b: Banc, o: string): Promise<Json[]> {
  const res = await b.custody.dispatchFetch(`http://custody/ops/attestations?orderId=${o}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
  return ((await res.json()) as Json)['doorActs'] as Json[];
}
/** Every pickup check custody's file logged for the order (its command log, read by the founder's door). */
async function verificationsDe(b: Banc, o: string): Promise<Json[]> {
  const res = await b.custody.dispatchFetch(`http://custody/ops/attestations?orderId=${o}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
  return ((await res.json()) as Json)['attestations'] as Json[];
}
const verifier = (b: Banc, code: string, orderId: string, codeVerification: string, id: string) =>
  riderCustody(b, '/rider/verification', code, {
    orderId, command_id: id, presentedPickupCode: codeVerification, checkResults: { produit_conforme: true, quantite_complete: true, emballage_intact: true }, dwellSec: 150, evidenceBundleId: `ev-${id}`,
  });
const sceller = (b: Banc, code: string, orderId: string, codeScelle: string, id: string) =>
  riderCustody(b, '/rider/custody/begin', code, { orderId, command_id: id, custodySealId: codeScelle, sealPhotoRefs: [] });
const refus = (r: { status: number; json: Json }) => ({ status: r.status, json: r.json });
const REFUS = { status: 403, json: { ok: false, reason: 'rider_not_assigned' } };

/** What the book wrote for each article of the course: the stored ending, or none. */
function reglementStocke(b: Banc, assignmentId: string): Record<string, string> {
  const colis = stockes(b.dir, 'snap:colis-courses:v1').get('snap:colis-courses:v1') as Record<string, { reglement: Record<string, string> }> | undefined;
  return colis?.[assignmentId]?.reglement ?? {};
}
/** What his own session says of each article. */
async function etats(b: Banc, code: string): Promise<Record<string, unknown>> {
  const a = (await moi(b, code))['assignment'] as Json | null;
  const articles = ((a?.['colis'] as Json | undefined)?.['articles'] ?? []) as Json[];
  return Object.fromEntries(articles.map((x) => [x['orderId'], x['etat']]));
}
async function sacOuvert(b: Banc, tag: string, A: string, B: string, R: string): Promise<{ code: string; assignmentId: string }> {
  const code = await coursier(b, R, tag);
  const taskId = await commande(b, [A, B], tag);
  const assignmentId = await confier(b, taskId, R, tag);
  await accepter(b, code, assignmentId, A, tag);
  await chaineOuverte(b, A);
  await chaineOuverte(b, B);
  return { code, assignmentId };
}
/** The rest of the bag goes on: sealed, carried, handed over, and the course ends. */
async function leResteVaJusquauBout(b: Banc, code: string, A: string, R: string, c: { codeScelle: string }): Promise<void> {
  const s = await sceller(b, code, A, c.codeScelle, `b-${A}`);
  expect(s.status, JSON.stringify(s.json)).toBe(200);
  const chain = s.json['chain'] as Json;
  expect(await gardien(b, A), 'the kept article is his').toBe(`courier:${R}`);
  await livrerArticle(b, A, code, chain, c.codeScelle);
  await attendre(async () => (await moi(b, code))['assignment'], (a) => a === null, 'the course never ended once the kept article was handed over');
}

describe('one article of a bag cancelled after « prêt »', () => {
  it('checked and not sealed: custody cancels its check, the book ends it « non_enlevee », his seal of it is refused, and the rest of the bag goes to her door', async () => {
    const b = ouvrir();
    const A = 'ord-sac-annule-a';
    const B = 'ord-sac-annule-b';
    const R = 'rider-sac-annule';
    const { code, assignmentId } = await sacOuvert(b, 'sa', A, B, R);
    const c = await codes(b, code);
    await prisEnCharge(b, [A, B], code, { sceller: false });

    const r = await annuler(b, B);
    expect(refus(r)).toMatchObject({ status: 200, json: { ok: true, applied: true } });
    expect((await actesDePorte(b, B)).filter((a) => a['kind'] === 'void_pickup_verification' && a['recorded'] === true), 'custody cancelled the check of the cancelled article').toHaveLength(1);
    expect(reglementStocke(b, assignmentId), 'the book wrote the ending').toEqual({ [B]: 'non_enlevee' });
    expect(await etats(b, code), 'his session says it stays at the stall').toEqual({ [A]: 'en_cours', [B]: 'non_enlevee' });
    expect(refus(await sceller(b, code, B, c.codeScelle, 'sa-b-encore')), 'his seal of it').toEqual(REFUS);
    expect(refus(await verifier(b, code, B, c.codeVerification, 'sa-v-encore')), 'a new check of it').toEqual(REFUS);
    expect((await gardien(b, B)) ?? null, 'no courier ever held it').toBeNull();
    await leResteVaJusquauBout(b, code, A, R, c);
    expect((await gardien(b, B)) ?? null, 'still no courier for it at the end').toBeNull();
  }, 180_000);

  it('not yet checked: the book ends it « non_enlevee », his check of it is refused, and the rest of the bag goes to her door', async () => {
    const b = ouvrir();
    const A = 'ord-sac-avant-a';
    const B = 'ord-sac-avant-b';
    const R = 'rider-sac-avant';
    const { code, assignmentId } = await sacOuvert(b, 'sv', A, B, R);
    const c = await codes(b, code);

    expect(refus(await annuler(b, B))).toMatchObject({ status: 200, json: { ok: true, applied: true } });
    expect(reglementStocke(b, assignmentId)).toEqual({ [B]: 'non_enlevee' });
    expect(refus(await verifier(b, code, B, c.codeVerification, 'sv-v-b')), 'his check of it').toEqual(REFUS);
    const v = await verifier(b, code, A, c.codeVerification, 'sv-v-a');
    expect(v.json['kind'], JSON.stringify(v.json)).toBe('accepted');
    expect(await verificationsDe(b, B), 'no check of it reached its file').toEqual([]);
    await leResteVaJusquauBout(b, code, A, R, c);
    expect((await gardien(b, B)) ?? null).toBeNull();
  }, 180_000);

  it('while custody is still cancelling its check, his seal of it is already refused', async () => {
    const b = ouvrir();
    const A = 'ord-sac-pendant-a';
    const B = 'ord-sac-pendant-b';
    const R = 'rider-sac-pendant';
    const { code } = await sacOuvert(b, 'sp', A, B, R);
    const c = await codes(b, code);
    await prisEnCharge(b, [A, B], code, { sceller: false });

    const tenue = b.retenir((path, corps) => path === '/produce/pickup/annuler' && corps.includes(B));
    const annulation = annuler(b, B);
    await tenue.arrivee();
    const pendant = await sceller(b, code, B, c.codeScelle, 'sp-b-pendant');
    tenue.lacher();
    expect((await annulation).status).toBe(200);
    expect(refus(pendant), 'sealed while custody cancelled its check').toEqual(REFUS);
    expect((await gardien(b, B)) ?? null, 'no courier ever held it').toBeNull();
  }, 180_000);

  it('control — the article already sealed: it stays the rider\'s, and the book writes no ending for it', async () => {
    const b = ouvrir();
    const A = 'ord-sac-scelle-a';
    const B = 'ord-sac-scelle-b';
    const R = 'rider-sac-scelle';
    const { code, assignmentId } = await sacOuvert(b, 'ss', A, B, R);
    await prisEnCharge(b, [A, B], code);

    expect((await annuler(b, B)).status).toBe(200);
    expect(await gardien(b, B)).toBe(`courier:${R}`);
    expect(reglementStocke(b, assignmentId)).toEqual({});
    expect(await etats(b, code)).toEqual({ [A]: 'en_cours', [B]: 'en_cours' });
  }, 180_000);
});
