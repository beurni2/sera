import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PRODUCE_KEY, SUPPLIER, T, appPorts, attendre, banc, commande, confier, coursier, courseAcceptee, gardien, intake, livrerArticle, ops,
  prisEnCharge, stockes, type Banc, type Json,
} from './banc-deux';
import { commeUnRetraitAncien } from './retrait-ancien';

/**
 * ═══ « WAS THE RIDER'S PICKUP CODE FOR THIS ORDER ACCEPTED? » — BOUTIK+ ASKS, SÉRA ANSWERS FROM ITS BOOK, THEN FROM CUSTODY ═══
 *
 * Canon 3.43.0, message 11 (founder, 2026-12-21, « Yes, add it »): « was the
 * rider's pickup code for this order accepted? » Boutik+ asks it when its own
 * record of the pickup check cannot tell. « The ask names the order only — no
 * code, no rider, no command: it reads, it changes nothing. » Séra answers
 * with `CodeCheckAnswerV1`: « `confirme` when a pickup code was accepted for
 * this order, `non_confirme` when Séra knows the order and none was. An order
 * Séra holds nothing for is the door's own refusal, not a verdict. »
 *
 * The rule, in order:
 *   1. a course of the order — live or filed in its record — had its stall
 *      code confirmed → confirme, from the book alone;
 *   2. the custody word the book holds names a holder other than the
 *      supplier → confirme (custody begins only after the stall);
 *   3. the book holds nothing for the order → 404 `inconnue`, custody not asked;
 *   4. otherwise custody's own file is read, fresh, before any « no »: a seal,
 *      an accepted check, or a holder other than the supplier → confirme; no
 *      file, or none of those → non_confirme; custody silent (no binding, no
 *      key, a throw, its time bound, an answer it does not give) → 503
 *      `custody_unverifiable`. Séra cannot say, so it does not say « no ».
 *
 * Both shipped Workers, each behind the other's binding (banc-deux.ts); the
 * rider and the supplier act through their own doors and ports. Each answer
 * is read with the custody reads logistics made for that order, counted by
 * order, and the book's stored values are read off its own storage.
 */

let ouverts: Banc[] = [];
afterEach(async () => {
  await Promise.all(ouverts.map((b) => b.fermer().catch(() => undefined)));
  ouverts = [];
});
const ouvrir = (): Banc => {
  const b = banc();
  ouverts.push(b);
  return b;
};

const T2 = '2026-12-03T09:30:00.000Z';
const CONFIRME = { status: 200, json: { ok: true, verdict: 'confirme' } };
const NON_CONFIRME = { status: 200, json: { ok: true, verdict: 'non_confirme' } };
const INCONNUE = { status: 404, json: { ok: false, reason: 'inconnue' } };
const MUETTE = { status: 503, json: { ok: false, reason: 'custody_unverifiable' } };

/** Boutik+'s ask, message 11: the order alone. */
const etat = (b: Banc, orderId: string) => intake(b, '/intake/ramassage/etat', { orderId });

/** The custody reads logistics made about this one order. */
const lectures = (b: Banc, orderId: string): number =>
  b.appels.filter((a) => a.path === '/produce/custodian' && new URLSearchParams(a.corps).get('orderId') === orderId).length;

/** The door's answer, with the custody reads it took for that order. */
async function demander(b: Banc, orderId: string): Promise<{ reponse: { status: number; json: Json }; lectures: number }> {
  const avant = lectures(b, orderId);
  const reponse = await etat(b, orderId);
  return { reponse, lectures: lectures(b, orderId) - avant };
}

/** Custody's own file for the order, read on its produce door. */
async function fichier(b: Banc, orderId: string): Promise<Json> {
  const res = await b.custody.dispatchFetch(`http://custody/produce/custodian?orderId=${encodeURIComponent(orderId)}`, {
    headers: { Authorization: `Bearer ${PRODUCE_KEY}` },
  });
  return (await res.json()) as Json;
}

/** Every wire the book sends custody for these orders has landed: the chain opened, the machine code armed. */
async function auRepos(b: Banc, orderIds: readonly string[]): Promise<void> {
  await attendre(
    async () => stockes(b.dir, 'snap:custody-outbox:v1').get('snap:custody-outbox:v1') as Record<string, { phase: string }> | undefined,
    (lignes) => orderIds.every((id) => (lignes?.[id]?.phase ?? 'done') === 'done'),
    'the wires to custody never came to rest',
  );
}

/** Accepted on the rider's own port; answers the stall code his screen shows. */
async function accepteeSansCode(b: Banc, O: string, R: string, code: string, tag: string): Promise<string> {
  const assignmentId = await confier(b, await commande(b, [O], tag), R, tag);
  expect((await appPorts(b).acts.accepterCourse(code, assignmentId)).ok).toBe(true);
  const lu = await appPorts(b).session.signIn(code);
  if (!lu.ok) throw new Error('sign-in refused');
  return lu.session.assignment?.codeRamassage as string;
}

describe('the stall code confirmed in the book answers confirme, from the book alone — both real Workers', () => {
  it('a course whose stall code the supplier confirmed → confirme; once the parcel is delivered and the course filed, still confirme', async () => {
    const b = ouvrir();
    const A = 'ord-etat-livree';
    const R = 'rider-etat-livree';
    const code = await coursier(b, R, 'elv');
    const codeRamassage = await accepteeSansCode(b, A, R, code, 'elv');
    expect(await demander(b, A), 'accepted, the stall code not yet typed').toEqual({ reponse: NON_CONFIRME, lectures: 1 });
    expect((await intake(b, '/intake/ramassage/verify', { command_id: 'elv-ram', orderId: A, code: codeRamassage })).json).toEqual({ ok: true, verdict: 'confirme' });
    expect(await demander(b, A), 'the supplier confirmed it').toEqual({ reponse: CONFIRME, lectures: 0 });

    const { codeScelle, chains } = await prisEnCharge(b, [A], code);
    await livrerArticle(b, A, code, chains[A]!, codeScelle);
    await attendre(async () => stockes(b.dir, `course:v1:${A}`).size, (n) => n === 1, 'the delivered course never reached its record');
    expect(await demander(b, A), 'delivered, its course filed').toEqual({ reponse: CONFIRME, lectures: 0 });
  }, 120_000);

  it('a package whose bag the supplier confirmed under its first article → confirme for every article', async () => {
    const b = ouvrir();
    const [P1, P2] = ['ord-etat-colis-1', 'ord-etat-colis-2'];
    const R = 'rider-etat-colis';
    const code = await coursier(b, R, 'eco');
    await courseAcceptee(b, [P1, P2], R, code, 'eco');
    expect(await demander(b, P2), 'the other article of the bag').toEqual({ reponse: CONFIRME, lectures: 0 });
    expect(await demander(b, P1), 'the article the supplier typed it under').toEqual({ reponse: CONFIRME, lectures: 0 });
  }, 120_000);

  it('Shop+ cancelled after the stall code was confirmed, nothing checked: the course is taken back and filed, and its record still answers confirme', async () => {
    const b = ouvrir();
    const O = 'ord-etat-annulee-apres-code';
    const R = 'rider-etat-annulee-apres-code';
    const code = await coursier(b, R, 'eaa');
    await courseAcceptee(b, [O], R, code, 'eaa');
    const annule = await intake(b, '/intake/funding', { orderId: O, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: T2 });
    expect(annule.json, JSON.stringify(annule.json)).toMatchObject({ ok: true, applied: true });
    await attendre(async () => stockes(b.dir, `course:v1:${O}`).size, (n) => n === 1, 'the taken-back course never reached its record');
    // Custody's file says nothing was checked: only the record can say yes.
    expect(await fichier(b, O)).toMatchObject({ ok: true, open: true, pickupVerifiedBy: null, custodyBegun: false });
    expect(await demander(b, O)).toEqual({ reponse: CONFIRME, lectures: 0 });
  }, 120_000);
});

describe('custody\'s word the book holds places the parcel away from the stall: confirme', () => {
  it('a parcel sealed in a courier\'s hands whose course an older « Retirer » swept, its pickup records gone: confirme from the word kept, custody not asked', async () => {
    const b = ouvrir();
    const O = 'ord-etat-ancien-retrait';
    const R = 'rider-etat-ancien-retrait';
    const code = await coursier(b, R, 'ear');
    await courseAcceptee(b, [O], R, code, 'ear');
    await prisEnCharge(b, [O], code);
    expect(await gardien(b, O)).toBe(`courier:${R}`);
    await b.redemarrer((dir) => commeUnRetraitAncien(dir, O, `courier:${R}`, `pkg-${O}`));
    expect(await demander(b, O)).toEqual({ reponse: CONFIRME, lectures: 0 });
  }, 120_000);
});

describe('when the book cannot say yes, custody\'s own file is read before any « non confirmé »', () => {
  it('the book put back to a moment before the stall code while custody went on — one parcel sealed, one only checked: confirme from custody\'s file, read once each, and nothing of it kept', async () => {
    const b = ouvrir();
    const [X, Y] = ['ord-etat-rendu-scelle', 'ord-etat-rendu-controle'];
    const [RX, RY] = ['rider-etat-rendu-x', 'rider-etat-rendu-y'];
    const codeX = await coursier(b, RX, 'erx');
    const codeY = await coursier(b, RY, 'ery');
    const ramassageX = await accepteeSansCode(b, X, RX, codeX, 'erx');
    const ramassageY = await accepteeSansCode(b, Y, RY, codeY, 'ery');
    await auRepos(b, [X, Y]);
    // The moment the book is later put back to: both accepted, neither stall code typed.
    const copie = mkdtempSync(join(tmpdir(), 'etat-livre-avant-'));
    await b.redemarrer((dir) => cpSync(dir, copie, { recursive: true }));

    expect((await intake(b, '/intake/ramassage/verify', { command_id: 'erx-ram', orderId: X, code: ramassageX })).json).toEqual({ ok: true, verdict: 'confirme' });
    expect((await intake(b, '/intake/ramassage/verify', { command_id: 'ery-ram', orderId: Y, code: ramassageY })).json).toEqual({ ok: true, verdict: 'confirme' });
    await prisEnCharge(b, [X], codeX);
    await prisEnCharge(b, [Y], codeY, { sceller: false });
    expect(await gardien(b, X)).toBe(`courier:${RX}`);
    expect(await fichier(b, Y)).toMatchObject({ ok: true, open: true, pickupVerifiedBy: RY, custodyBegun: false });

    // Miniflare cannot run the platform's point-in-time restore: the book's own
    // stored files from that moment are put back whole, which is what a restore
    // leaves. Custody is another service and keeps its own.
    await b.redemarrer((dir) => {
      rmSync(dir, { recursive: true, force: true });
      cpSync(copie, dir, { recursive: true });
    });
    const lignes = stockes(b.dir, 'snap:ramassage:v1').get('snap:ramassage:v1') as Record<string, Json>;
    expect(Object.values(lignes).filter((l) => l['confirmeAt'] !== undefined), 'the book put back holds no confirmed stall code').toEqual([]);
    const faitsAvant = stockes(b.dir, 'snap:custody-facts:v1');
    const faits = (faitsAvant.get('snap:custody-facts:v1') ?? {}) as Record<string, { custodian: string | null } | undefined>;
    for (const O of [X, Y]) {
      const ou = faits[O]?.custodian ?? 'personne';
      expect(ou === 'personne' || ou.startsWith('seller:'), `the book put back places ${O} with no one but the supplier: ${ou}`).toBe(true);
    }

    expect(await demander(b, X), 'sealed in custody').toEqual({ reponse: CONFIRME, lectures: 1 });
    expect(await demander(b, Y), 'checked in custody, not sealed').toEqual({ reponse: CONFIRME, lectures: 1 });
    expect(stockes(b.dir, 'snap:custody-facts:v1'), 'custody\'s word was read, not kept').toEqual(faitsAvant);
  }, 120_000);

  // Custody names the supplier as holder only at the seal, in the act that hands
  // the parcel to the courier: before it, an open file names no holder at all.
  it('a course offered, a course accepted, a wrong code typed at the stall: custody\'s file open, no holder named yet, nothing checked — non_confirme, custody asked once each', async () => {
    const b = ouvrir();
    const [O1, O2, O3] = ['ord-etat-offerte', 'ord-etat-acceptee', 'ord-etat-faux-code'];
    const [R1, R2, R3] = ['rider-etat-offerte', 'rider-etat-acceptee', 'rider-etat-faux-code'];
    await coursier(b, R1, 'eo1');
    const c2 = await coursier(b, R2, 'eo2');
    const c3 = await coursier(b, R3, 'eo3');
    await confier(b, await commande(b, [O1], 'eo1'), R1, 'eo1');
    await accepteeSansCode(b, O2, R2, c2, 'eo2');
    await accepteeSansCode(b, O3, R3, c3, 'eo3');
    expect((await intake(b, '/intake/ramassage/verify', { command_id: 'eo3-faux', orderId: O3, code: 'ZZZ-ZZZ' })).json).toEqual({ ok: true, verdict: 'non_confirme' });
    for (const O of [O1, O2, O3]) {
      const lu = await attendre(() => fichier(b, O), (f) => f['open'] === true, `custody's file for ${O} never opened`);
      expect(lu, O).toMatchObject({ ok: true, open: true, currentCustodian: null, pickupVerifiedBy: null, custodyBegun: false });
      expect(await demander(b, O), O).toEqual({ reponse: NON_CONFIRME, lectures: 1 });
    }
  }, 120_000);

  it('an order known only by Shop+\'s payment, only by Boutik+\'s readiness, or cancelled before any course: no custody file — non_confirme, custody asked once each', async () => {
    const b = ouvrir();
    const [F, P, C] = ['ord-etat-payee-seule', 'ord-etat-prete-seule', 'ord-etat-annulee-tot'];
    expect((await intake(b, '/intake/funding', { orderId: F, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T })).status).toBe(200);
    expect((await intake(b, '/intake/readiness', { orderId: P, ready: true, asOf: T, supplierRef: SUPPLIER })).status).toBe(200);
    expect((await intake(b, '/intake/funding', { orderId: C, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T })).status).toBe(200);
    expect((await intake(b, '/intake/funding', { orderId: C, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: T2 })).status).toBe(200);
    expect(stockes(b.dir, `course:v1:${C}`).size, 'the cancelled order\'s facts moved to its record').toBe(1);
    for (const O of [F, P, C]) {
      expect(await fichier(b, O), O).toMatchObject({ ok: true, open: false });
      expect(await demander(b, O), O).toEqual({ reponse: NON_CONFIRME, lectures: 1 });
    }
  }, 60_000);
});

describe('an order the book holds nothing for: 404 inconnue, custody not asked', () => {
  it('an order never heard of, and a ready order the founder withdrew with « Retirer » before any courier', async () => {
    const b = ouvrir();
    expect(await demander(b, 'ord-etat-jamais-vue')).toEqual({ reponse: INCONNUE, lectures: 0 });
    const W = 'ord-etat-retiree';
    expect((await intake(b, '/intake/readiness', { orderId: W, ready: true, asOf: T, supplierRef: SUPPLIER })).status).toBe(200);
    expect(await demander(b, W), 'held by its readiness').toEqual({ reponse: NON_CONFIRME, lectures: 1 });
    expect((await ops(b, '/ops/order/retirer', { command_id: 'etat-retirer', orderId: W })).json).toMatchObject({ ok: true, status: 'retire' });
    expect(await demander(b, W), 'withdrawn').toEqual({ reponse: INCONNUE, lectures: 0 });
  }, 60_000);
});

describe('custody cannot answer: 503 custody_unverifiable, never « non_confirme »', () => {
  it('custody silent past its 4 s read bound, throwing, unbound, or without its key; the book\'s own yes and « inconnue » still answer; custody back, its word answers again', async () => {
    const b = ouvrir();
    const [A, O, U] = ['ord-etat-muet-oui', 'ord-etat-muet', 'ord-etat-muet-jamais-vue'];
    const RA = 'rider-etat-muet-a';
    const RO = 'rider-etat-muet-o';
    const cA = await coursier(b, RA, 'ema');
    await courseAcceptee(b, [A], RA, cA, 'ema');
    const cO = await coursier(b, RO, 'emo');
    await accepteeSansCode(b, O, RO, cO, 'emo');
    await auRepos(b, [A, O]);

    const tenue = b.retenir((path, corps) => path === '/produce/custodian' && new URLSearchParams(corps).get('orderId') === O);
    const t0 = Date.now();
    const lente = await demander(b, O);
    const ms = Date.now() - t0;
    tenue.lacher();
    expect(lente, 'custody held past its bound').toEqual({ reponse: MUETTE, lectures: 1 });
    expect(ms, 'answered at custody\'s read bound').toBeGreaterThanOrEqual(3_500);
    expect(ms).toBeLessThan(15_000);

    b.silencieuse = true;
    try {
      expect(await etat(b, O), 'custody throws').toEqual(MUETTE);
      expect(await etat(b, A), 'the book says yes alone').toEqual(CONFIRME);
      expect(await etat(b, U), 'the book holds nothing').toEqual(INCONNUE);
    } finally {
      b.silencieuse = false;
    }

    await b.redemarrer(undefined, { custody: true });
    expect(await etat(b, O), 'no custody binding').toEqual(MUETTE);
    expect(await etat(b, A)).toEqual(CONFIRME);
    expect(await etat(b, U)).toEqual(INCONNUE);
    await b.redemarrer(undefined, { cleProduce: true });
    expect(await etat(b, O), 'no key to custody\'s door').toEqual(MUETTE);
    await b.redemarrer();
    expect(await demander(b, O), 'custody answers again').toEqual({ reponse: NON_CONFIRME, lectures: 1 });
  }, 120_000);
});

describe('the door reads, and changes nothing', () => {
  /** One stored value is past the 1 MiB watch, so every save re-dates the founder's storage alert (ecritures-sans-objet.e2e). */
  async function dateAlerte(b: Banc): Promise<unknown> {
    const alertes = (await ops(b, '/ops/stockage')).json['alertes'] as Json[];
    return alertes.find((a) => a['key'] === 'snap:registry:v1')?.['at'];
  }

  it('a burst of asks over a quiet book: every stored value as it was, no save, custody only read — and a later save keeps nothing the asks read', async () => {
    const b = ouvrir();
    expect((await ops(b, '/ops/riders', { riderId: 'rider-etat-lourd', displayName: 'y'.repeat(1_200_000), phoneAlias: 'lourd' })).status).toBe(200);
    const [A, O, F, U] = ['ord-etat-lu-oui', 'ord-etat-lu-non', 'ord-etat-lu-payee', 'ord-etat-lu-jamais-vue'];
    const RA = 'rider-etat-lu-a';
    const RO = 'rider-etat-lu-o';
    const cA = await coursier(b, RA, 'ela');
    await courseAcceptee(b, [A], RA, cA, 'ela');
    const cO = await coursier(b, RO, 'elo');
    await accepteeSansCode(b, O, RO, cO, 'elo');
    expect((await intake(b, '/intake/funding', { orderId: F, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T })).status).toBe(200);
    await auRepos(b, [A, O]);
    // A save of its own first, so memory and storage agree before the asks.
    expect((await ops(b, '/ops/riders', { riderId: 'rider-etat-temoin-1', displayName: 'Témoin', phoneAlias: 'temoin-1' })).status).toBe(200);
    const avant = stockes(b.dir, '');
    const alerte = await dateAlerte(b);
    expect(alerte, 'one value is past the watch').toEqual(expect.any(String));
    const depuis = b.appels.length;

    const attendu: Record<string, { status: number; json: Json }> = { [A]: CONFIRME, [O]: NON_CONFIRME, [F]: NON_CONFIRME, [U]: INCONNUE };
    const ordres = [A, O, F, U, A, O, F, U, A, O, F, U];
    expect(await Promise.all(ordres.map((id) => etat(b, id)))).toEqual(ordres.map((id) => attendu[id]));

    expect(stockes(b.dir, ''), 'every stored value as it was').toEqual(avant);
    expect(await dateAlerte(b), 'no save ran').toBe(alerte);
    const appels = b.appels.slice(depuis);
    expect(appels.filter((a) => a.path !== '/produce/custodian'), 'custody was only read').toEqual([]);
    const parOrdre = (id: string): number => appels.filter((a) => new URLSearchParams(a.corps).get('orderId') === id).length;
    expect({ A: parOrdre(A), O: parOrdre(O), F: parOrdre(F), U: parOrdre(U) }, 'custody read once per ask the book could not answer').toEqual({ A: 0, O: 3, F: 3, U: 0 });

    // A later save stores what memory holds: nothing the asks read is in it.
    expect((await ops(b, '/ops/riders', { riderId: 'rider-etat-temoin-2', displayName: 'Témoin', phoneAlias: 'temoin-2' })).status).toBe(200);
    const sauf = (m: Map<string, unknown>): Map<string, unknown> => new Map([...m].filter(([k]) => k !== 'snap:registry:v1' && k !== 'alerte-stockage:v1'));
    expect(sauf(stockes(b.dir, '')), 'a later save keeps no custody word, no row the asks read').toEqual(sauf(avant));
  }, 120_000);
});
