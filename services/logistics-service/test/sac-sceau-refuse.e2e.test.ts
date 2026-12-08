import { afterEach, describe, expect, it } from 'vitest';
import {
  ALL_PASS, CUSTODY_OPS, accepter, appPorts, attendre, banc, commande, confier, coursier, gardien, intake, livrerArticle, moi, riderCustody,
  stockes,
  type Banc, type Json,
} from './banc-deux';

/**
 * ═══ A REFUSED SEAL LEAVES THE ARTICLE AT ITS SELLER ═══
 *
 * SE-I05 (Sera-Build-Spec.md:37): « Custody begins only after rider pickup
 * verification (objective conformity) AND custody-seal registration. »
 * Founder choice 3: an article of a bag cancelled after « prêt » and before
 * its seal ends « never picked up » (`non_enlevee`), and the rest of the bag
 * goes on.
 *
 * A seal custody refused moves nothing: sealed before any check, it is
 * refused by name and writes nothing, so no one holds the article. Once
 * Shop+ cancels it, it ends `non_enlevee` like any article still at its
 * stall, and the course ends once the rest of the bag is handed over.
 *
 * Both real Workers, wired to each other (banc-deux); the rider's gestures on
 * his own doors; the outcome asked of the logistics book, his session and
 * custody's ledger.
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
async function codes(b: Banc, code: string): Promise<{ codeVerification: string; codeScelle: string }> {
  const s = await attendre(async () => {
    const lu = await appPorts(b).session.signIn(code);
    return lu.ok ? lu.session.assignment : null;
  }, (a) => typeof a?.codeVerification === 'string', 'the rider never held his course codes');
  return { codeVerification: s!.codeVerification as string, codeScelle: s!.codeScelle as string };
}
async function chaineOuverte(b: Banc, o: string): Promise<void> {
  await attendre(async () => {
    const res = await b.custody.dispatchFetch(`http://custody/ops/ledger?orderId=${o}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
    await res.text();
    return res.status;
  }, (s) => s === 200, `custody chain ${o} never opened`);
}
const verifier = (b: Banc, code: string, orderId: string, codeVerification: string, id: string) =>
  riderCustody(b, '/rider/verification', code, {
    orderId, command_id: id, presentedPickupCode: codeVerification, checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${id}`,
  });
const sceller = (b: Banc, code: string, orderId: string, codeScelle: string, id: string) =>
  riderCustody(b, '/rider/custody/begin', code, { orderId, command_id: id, custodySealId: codeScelle, sealPhotoRefs: [] });

function reglementStocke(b: Banc, assignmentId: string): Record<string, string> {
  const colis = stockes(b.dir, 'snap:colis-courses:v1').get('snap:colis-courses:v1') as Record<string, { reglement: Record<string, string> }> | undefined;
  return colis?.[assignmentId]?.reglement ?? {};
}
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
/** A checked and sealed, carried to her door and handed over: the course ends. */
async function leResteVaJusquauBout(b: Banc, code: string, A: string, R: string, c: { codeVerification: string; codeScelle: string }, tag: string): Promise<void> {
  const v = await verifier(b, code, A, c.codeVerification, `${tag}-v-a`);
  expect(v.json['kind'], JSON.stringify(v.json)).toBe('accepted');
  const s = await sceller(b, code, A, c.codeScelle, `${tag}-b-a`);
  expect(s.status, JSON.stringify(s.json)).toBe(200);
  expect(await gardien(b, A)).toBe(`courier:${R}`);
  await livrerArticle(b, A, code, s.json['chain'] as Json, c.codeScelle);
  await attendre(async () => (await moi(b, code))['assignment'], (a) => a === null, 'the course never ended once the kept article was handed over');
}

describe('an article whose seal custody refused, then cancelled, ends at its seller', () => {
  it('sealed before any check: refused by name, nobody holds it, and once cancelled it ends « non_enlevee » and the rest of the bag goes to her door', async () => {
    const b = ouvrir();
    const A = 'ord-sceau-refuse-tot-a';
    const B = 'ord-sceau-refuse-tot-b';
    const R = 'rider-sceau-refuse-tot';
    const { code, assignmentId } = await sacOuvert(b, 'st', A, B, R);
    const c = await codes(b, code);

    const refus = await sceller(b, code, B, c.codeScelle, 'st-b-b');
    expect({ status: refus.status, json: refus.json }).toEqual({ status: 409, json: { ok: false, reason: 'verification_not_accepted' } });
    expect((await gardien(b, B)) ?? null, 'nobody holds it after the refused seal').toBeNull();

    expect((await annuler(b, B)).status).toBe(200);
    expect(reglementStocke(b, assignmentId), 'the book wrote the ending').toEqual({ [B]: 'non_enlevee' });
    expect(await etats(b, code), 'his session says it stays at the stall').toEqual({ [A]: 'en_cours', [B]: 'non_enlevee' });
    await leResteVaJusquauBout(b, code, A, R, c, 'st');
  }, 180_000);
});
