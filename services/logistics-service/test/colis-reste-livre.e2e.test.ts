import { afterEach, describe, expect, it } from 'vitest';
import {
  ALL_PASS, CUSTODY_OPS, LIVREE_KEY, LOC, T, WIN,
  appPorts, attendre, banc, commande, confier, coursier, gardien, intake, livrerArticle, moi, ops, riderCustody, stockes, tableau,
  type Banc, type Json,
} from './banc-deux';

/**
 * ═══ A COURSE GIVEN AGAIN TO ONE ARTICLE OF A BAG CLOSES WHEN IT ENDS ═══
 *
 * The rider refuses one article of a two-article bag at the stall; Shop+
 * cancels that article; the founder takes the course back (« Reprendre »);
 * the other article is composed alone and a second rider carries it. When
 * custody says that article was delivered — or handed back to its supplier —
 * it is the second rider's LIVE course that closes, on the normal road: he
 * is free and assignable again, the course leaves the board, and the
 * buyer's place moves to the order's record with its thirty-day erase. The
 * bag's earlier course, already ended, never answers for it.
 *
 * Both real Workers, wired to each other; the rider's gestures through the
 * rider app's own ports and the custody doors he uses; the outcome is asked
 * of the logistics book — its board, the rider's own session and the stored
 * record — never of the closing wire's answer alone.
 */

const T2 = '2026-12-03T09:30:00.000Z';

let ouverts: Banc[] = [];
afterEach(async () => {
  await Promise.all(ouverts.map((b) => b.fermer()));
  ouverts = [];
});

async function attendreChaine(b: Banc, o: string): Promise<void> {
  await attendre(async () => {
    const res = await b.custody.dispatchFetch(`http://custody/ops/ledger?orderId=${o}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
    await res.text();
    return res.status;
  }, (s) => s === 200, `custody chain ${o} never opened`);
}

/** The pickup check at the stall on the rider's own custody door, retried until custody holds the course's pickup code. */
async function controle(b: Banc, code: string, orderId: string, checkResults: Json, tag: string): Promise<Json> {
  const lu = await attendre(async () => {
    const s = await appPorts(b).session.signIn(code);
    return s.ok ? s.session.assignment : null;
  }, (a) => typeof a?.codeVerification === 'string', `no pickup code for ${tag}`);
  let n = 0;
  const r = await attendre(
    () => riderCustody(b, '/rider/verification', code, {
      orderId, command_id: `${tag}-${(n += 1)}`, presentedPickupCode: lu!.codeVerification, checkResults, dwellSec: 150, evidenceBundleId: `ev-${tag}`,
    }),
    (x) => x.json['kind'] === 'accepted' || x.json['kind'] === 'refused',
    `the check ${tag} was never judged`,
  );
  return r.json;
}

/**
 * Bag [A, B] to rider 1, B refused at the stall and cancelled, the course
 * taken back, A composed alone, given to rider 2, checked and sealed.
 */
async function aLaSecondeCourse(b: Banc, tag: string) {
  const A = `ord-${tag}-a`;
  const B = `ord-${tag}-b`;
  const R1 = `rider-${tag}-1`;
  const R2 = `rider-${tag}-2`;
  const code1 = await coursier(b, R1, `${tag}1`);
  const code2 = await coursier(b, R2, `${tag}2`);

  const t1 = await commande(b, [A, B], `${tag}-sac`);
  const as1 = await confier(b, t1, R1, `${tag}-sac`);
  expect((await appPorts(b).acts.accepterCourse(code1, as1)).ok).toBe(true);
  const s1 = await appPorts(b).session.signIn(code1);
  if (!s1.ok) throw new Error('sign-in refused');
  expect((await intake(b, '/intake/ramassage/verify', { command_id: `${tag}-ram1`, orderId: A, code: s1.session.assignment!.codeRamassage })).json).toEqual({ ok: true, verdict: 'confirme' });
  for (const o of [A, B]) await attendreChaine(b, o);
  expect(await controle(b, code1, B, { ...ALL_PASS, produit_conforme: false }, `${tag}-vb`)).toMatchObject({ ok: true, kind: 'refused' });

  const colis = { packageId: `col-${tag}-sac`, orderIds: [A, B] };
  expect((await intake(b, '/intake/funding', { orderId: B, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: T2, package: colis })).status).toBe(200);
  expect((await ops(b, '/ops/assignment/take-back', { command_id: `${tag}-tb`, assignmentId: as1, custodyNotBegun: true })).json['ok']).toBe(true);

  const t2 = await ops(b, '/ops/task', { command_id: `${tag}-t2`, orderId: A, location: LOC, window: WIN });
  expect(t2.json, JSON.stringify(t2.json)).toMatchObject({ ok: true, admitted: true });
  const as2 = await confier(b, t2.json['taskId'] as string, R2, `${tag}-seul`);
  expect((await appPorts(b).acts.accepterCourse(code2, as2)).ok).toBe(true);
  const s2 = await appPorts(b).session.signIn(code2);
  if (!s2.ok) throw new Error('sign-in refused');
  expect((await intake(b, '/intake/ramassage/verify', { command_id: `${tag}-ram2`, orderId: A, code: s2.session.assignment!.codeRamassage })).json).toEqual({ ok: true, verdict: 'confirme' });
  expect(await controle(b, code2, A, ALL_PASS, `${tag}-va`)).toMatchObject({ ok: true, kind: 'accepted' });
  const lu = await appPorts(b).session.signIn(code2);
  if (!lu.ok || lu.session.assignment?.assignmentId !== as2) throw new Error('rider 2 does not hold the new course');
  const codeScelle = lu.session.assignment.codeScelle as string;
  const scelle = await riderCustody(b, '/rider/custody/begin', code2, { orderId: A, command_id: `${tag}-b`, custodySealId: codeScelle, sealPhotoRefs: [] });
  expect(scelle.json).toMatchObject({ ok: true, status: 'custody_with_courier' });
  return { A, R2, code2, as2, codeScelle, chain: scelle.json['chain'] as Json };
}

/** The logistics book, asked: the rider free and assignable, the course off the board, the place in the order's record with its erase. */
async function fermeeSurLaRouteNormale(b: Banc, A: string, R2: string, code2: string, as2: string, statut: 'delivered' | 'returned'): Promise<void> {
  const libre = await attendre(
    async () => ((await tableau(b))['riders'] as Json[]).find((r) => r['riderId'] === R2)?.['assignable'],
    (v) => v === true, 'the second rider never became assignable again', 15_000,
  ).catch((e: Error) => e.message);
  expect(libre, 'the second rider is assignable again').toBe(true);
  expect(((await tableau(b))['assignments'] as Json[]).some((a) => a['assignmentId'] === as2), 'his course left the board').toBe(false);
  expect((await moi(b, code2))['assignment'], 'his own session shows no course').toBeNull();
  const dossier = stockes(b.dir, `course:v1:${A}`).get(`course:v1:${A}`) as { assignments?: { assignmentId: string; status: string }[] } | undefined;
  expect(dossier?.assignments?.find((a) => a.assignmentId === as2)?.status, 'the course is in the order\'s record').toBe(statut);
  expect([...stockes(b.dir, 'course-efface:v1:').keys()].filter((k) => k.endsWith(`:${A}`)), 'the buyer\'s place has its erase').toHaveLength(1);
}

describe('the course given again to one article of a bag', () => {
  it('delivered: custody\'s word closes the second rider\'s live course on the normal road', async () => {
    const b = banc();
    ouverts.push(b);
    const { A, R2, code2, as2, codeScelle, chain } = await aLaSecondeCourse(b, 'livre');
    await livrerArticle(b, A, code2, chain, codeScelle);
    expect(await gardien(b, A)).toBe('customer');
    await fermeeSurLaRouteNormale(b, A, R2, code2, as2, 'delivered');
    const rejeu = await b.logistics.dispatchFetch('http://logistics/produce/course-livree', {
      method: 'POST', headers: { Authorization: `Bearer ${LIVREE_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ command_id: 'livre-rejeu', orderId: A, at: T }),
    });
    expect(((await rejeu.json()) as Json)['status'], 'a redelivered wire is answered from the record').toBe('deja_livree');
  }, 180_000);

  it('handed back to its supplier: custody\'s word closes the second rider\'s live course on the normal road', async () => {
    const b = banc();
    ouverts.push(b);
    const { A, R2, code2, as2, codeScelle, chain } = await aLaSecondeCourse(b, 'rendu');
    for (const etape of ['depart', 'arrive'] as const) {
      expect((await riderCustody(b, `/rider/transit/${etape}`, code2, { orderId: A, command_id: `${etape}-${A}` })).status).toBe(200);
    }
    expect((await riderCustody(b, '/rider/delivery/evidence', code2, {
      orderId: A, command_id: `e-${A}`, bundle: { taskId: chain['task_id'], packageId: chain['package_id'], custodySealId: codeScelle, artifacts: [], capturedAt: T },
    })).status).toBe(200);
    expect((await riderCustody(b, '/rider/door/inspection', code2, {
      orderId: A, command_id: `i-${A}`, inspectionCategory: 'uncategorised_conservative', packageOpened: false, manufacturerSealOpened: false,
      custodySealIntact: false, buyerAccepts: false, refusalColumn: 'valid', startedAt: T, completedAt: T, evidenceBundleId: `eb-${A}`,
    })).json).toMatchObject({ ok: true, kind: 'valid_rejection' });
    const s = await appPorts(b).session.signIn(code2);
    if (!s.ok) throw new Error('sign-in refused');
    expect((await riderCustody(b, '/rider/return/open', code2, { orderId: A, command_id: `ro-${A}`, returnSealId: (s.session.assignment as unknown as Json)['codeScelleRetour'] })).status).toBe(200);
    const retour = await attendre(async () => (await moi(b, code2))['assignment'] as Json, (x) => typeof x?.['codeRetour'] === 'string', 'the return never reached the rider');
    expect((await intake(b, '/intake/retour/verify', { command_id: `rv-${A}`, orderId: A, code: retour['codeRetour'] })).json).toMatchObject({ ok: true, verdict: 'confirme' });
    const cles = await attendre(async () => (await moi(b, code2))['assignment'] as Json, (x) => typeof x?.['codeRetourFournisseur'] === 'string', 'the supplier key never reached the rider');
    const rendu = await attendre(
      () => riderCustody(b, '/rider/return/handover', code2, { orderId: A, command_id: `ho-${A}-${Date.now()}`, sellerKey: cles['codeRetourFournisseur'], riderKey: cles['codeRetour'] }),
      (r) => r.status === 200, 'the two-key handover never landed',
    );
    expect(rendu.json).toMatchObject({ ok: true, kind: 'returned_to_supplier' });
    await fermeeSurLaRouteNormale(b, A, R2, code2, as2, 'returned');
  }, 180_000);
});
