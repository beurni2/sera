import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route, type Screen, type Wire } from './rendu';
import { __resetFiles } from './doubles/expo-file-system';
import { __modeChargement } from './doubles/expo-audio';
import { affectation, moi, scelle, trajet } from './doubles/reponses-sera';

/**
 * ═══ RENDU — ONE ARTICLE OF THE BAG CANCELLED AT THE STALL ═══
 *
 * Founder choice 3: Séra founder's « Annuler et rembourser » after « prêt »
 * reaches a bag of several articles. The cancelled article never leaves its
 * supplier (`non_enlevee`, the existing ending) and the rest of the bag goes
 * on. On the rider's phone, while he is still at the stall, one plain line
 * says to leave it there; he checks, seals, carries and hands over only what
 * he carries, and reaches « Livré ».
 *
 * Three moments for the cancel:
 *   · before he is offered the course — the offer and the stall count the
 *     one article he carries, « Un colis de 1 article » (the noun agrees
 *     with its count);
 *   · before his check — the session already names it when he reads the stall;
 *   · after his check, before his next read — his seal goes out for the whole
 *     bag, custody refuses the cancelled article (`403 rider_not_assigned`,
 *     the existing refusal: logistics no longer counts that article in his
 *     course), and the next read must leave him a way on with the rest.
 *
 * The four questions: the tree survives every tap; each primary action is
 * present and wired; the seal that fires by itself does not leave him on a
 * refusal with no way out; he reaches « Livré ».
 *
 * ⚠ THE STAND-INS: `/rider/moi` serves the bag in logistics' `colisVue` shape,
 * the cancelled article `non_enlevee` once the cancel has landed. Custody
 * answers as `custody-do.ts` does on a pay-at-door order whose payment the
 * provider confirmed, and refuses every act for the cancelled article with
 * the route-level `403 rider_not_assigned` (`worker/index.ts` courseRefusee)
 * — not logged, so a replay of the kept article's own command id is the same
 * recorded answer.
 *
 * Its bound, like every double here: nothing about appearance.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const A = 'ord-annule-a';
const B = 'ord-annule-b';
const TASK = 'task-annule-1';
const PICKUP = 'K7M-9PQ';
const SEAL = 'SC-4K7M-9PQR';
const DROP = '771204';
const MOT_I = 'Un article de ce sac est annulé. Laissez-le chez le fournisseur.';

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  __resetFiles();
  __modeChargement(null);
  wiredEnv();
});
afterEach(() => {
  vi.useRealTimers();
});

interface Monde {
  acceptee: boolean;
  livree: boolean;
  /** The founder's cancel of B has landed in Séra. */
  annulee: boolean;
  /** When it lands: at « Accepter », or right after custody accepted B's check. */
  quand: 'acceptation' | 'apres_verification';
  accords: Set<string>;
}

function logistics(m: Monde): Route {
  return (path) => {
    if (path === '/rider/moi') {
      const acc = m.acceptee;
      return moi({
        riderId: 'rider-annule',
        assignment: m.livree ? null : affectation({
          assignmentId: 'as-annule-1',
          taskId: TASK,
          orderId: A,
          status: acc ? 'acknowledged' : 'active_unacknowledged',
          location: acc ? { landmark: 'La pharmacie du marché', directions: 'Après le carrefour', zone: 'Gounghin, Ouagadougou' } : { zone: 'Gounghin, Ouagadougou' },
          codeRamassage: acc ? 'ABC-DEF' : null,
          // The supplier confirms the stall code he is given once he accepted (logistics' rule).
          ramassageConfirmeAt: acc ? '2026-12-06T08:00:00.000Z' : null,
          codeVerification: acc ? PICKUP : null,
          codeScelle: acc ? SEAL : null,
          paymentMode: 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR',
          chaine: { taskId: TASK, packageId: `pkg-${A}` },
          colis: {
            packageId: 'col-annule-1',
            articles: [
              { orderId: A, libelle: 'Le pagne wax', chaine: { taskId: TASK, packageId: `pkg-${A}` }, etat: 'en_cours' },
              { orderId: B, libelle: 'Les sandales', chaine: { taskId: TASK, packageId: `pkg-${B}` }, etat: m.annulee ? 'non_enlevee' : 'en_cours' },
            ],
          },
        }),
      });
    }
    if (path === '/rider/assignment/ack') {
      m.acceptee = true;
      if (m.quand === 'acceptation') m.annulee = true;
      return { status: 200, json: { ok: true, status: 'acknowledged', pending: false, anchored: true } };
    }
    return null;
  };
}

function custody(m: Monde): Route {
  const r = (status: number, json: Record<string, unknown>) => ({ status, json });
  return (path, body) => {
    const o = String(body?.['orderId'] ?? (body?.['bundle'] as Record<string, unknown> | undefined)?.['orderId'] ?? '');
    if (!path.startsWith('/rider/')) return null;
    if (o === B && m.annulee) return r(403, { ok: false, reason: 'rider_not_assigned' });
    if (path === '/rider/verification') {
      if (o === B && m.quand === 'apres_verification') m.annulee = true;
      return r(200, { ok: true, kind: 'accepted', ledgerSeq: 1, chainValid: true });
    }
    if (path === '/rider/custody/begin') return scelle({ taskId: TASK, packageId: `pkg-${o}` });
    if (path === '/rider/transit/depart') return trajet('departed');
    if (path === '/rider/transit/arrive') return trajet('arrived');
    if (path === '/rider/delivery/evidence') return r(200, { ok: true, status: 'evidence_recorded' });
    if (path === '/rider/door/inspection') {
      m.accords.add(o);
      return r(200, { ok: true, kind: 'accepted' });
    }
    if (path === '/rider/delivery/drop') {
      if (!m.accords.has(o)) return r(409, { ok: false, reason: 'inspection_not_accepted' });
      if (body?.['dropCode'] !== DROP) return r(409, { ok: false, reason: 'secret_mismatch' });
      m.livree = true;
      return r(200, { ok: true, status: 'custody_with_customer' });
    }
    return null;
  };
}

const RIDER_ACTS = ['/rider/verification', '/rider/custody/begin', '/rider/transit/depart', '/rider/transit/arrive', '/rider/delivery/evidence', '/rider/door/inspection', '/rider/delivery/drop'];
const ordreDe = (c: Wire['calls'][number]): unknown => c.body?.['orderId'] ?? (c.body?.['bundle'] as Record<string, unknown> | undefined)?.['orderId'];
const actesPour = (w: Wire, o: string) => w.calls.filter((c) => RIDER_ACTS.includes(c.path) && ordreDe(c) === o);
const ecran = (s: Screen): string => JSON.stringify(s.texts());

/** From the road to « Livré », for the one article he carries. */
async function jusquALaRemise(s: Screen): Promise<void> {
  expect(s.shows(MOT_I), `at the stall until he sets off: ${ecran(s)}`).toBe(true);
  await s.press('Confirmer le départ');
  for (let i = 0; i < 2; i += 1) await s.settle();
  expect(s.shows(MOT_I), `gone once he is on the road: ${ecran(s)}`).toBe(false);
  await s.press('Je suis arrivé');
  for (let i = 0; i < 4; i += 1) await s.settle();
  if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
  expect(s.shows('Article 1 sur 1'), ecran(s)).toBe(true);
  expect(s.shows('Le pagne wax'), ecran(s)).toBe(true);
  expect(s.shows('Les sandales'), ecran(s)).toBe(false);
  expect(s.shows(MOT_I), `the stall line stays at the stall, not at her door: ${ecran(s)}`).toBe(false);
  if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
  await s.press('La cliente le garde');
  if (s.canPress('Continuer la course')) await s.press('Continuer la course');
  await s.type(DROP);
  expect(s.canPress('Valider le code'), ecran(s)).toBe(true);
  await s.press('Valider le code');
  expect(s.shows('Livré. Merci.'), ecran(s)).toBe(true);
}

describe('one article of the bag cancelled at the stall', () => {
  it('cancelled before his check: the stall tells him to leave it, he checks and seals only what he carries, and reaches « Livré »', async () => {
    const m: Monde = { acceptee: false, livree: false, annulee: false, quand: 'acceptation', accords: new Set() };
    const w = wire([logistics(m), custody(m)]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    await s.press('Accepter la course');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows(MOT_I), `the stall says to leave the cancelled article: ${ecran(s)}`).toBe(true);
    for (let i = 2; i >= 0; i -= 1) await s.press('Oui', i);
    await s.press('Envoyer la vérification');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.canPress('Confirmer le départ'), ecran(s)).toBe(true);
    await jusquALaRemise(s);

    expect(actesPour(w, B), 'nothing is ever sent for the cancelled article').toEqual([]);
    for (const p of ['/rider/verification', '/rider/custody/begin', '/rider/door/inspection', '/rider/delivery/drop']) {
      expect(w.calls.filter((c) => c.path === p).map(ordreDe), p).toEqual([A]);
    }
    s.unmount();
  }, 30_000);

  it('cancelled after his check, before his next read: the refused seal leaves him a way on, the rest of the bag seals under its own id, and he reaches « Livré »', async () => {
    const m: Monde = { acceptee: false, livree: false, annulee: false, quand: 'apres_verification', accords: new Set() };
    const w = wire([logistics(m), custody(m)]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    await s.press('Accepter la course');
    for (let i = 2; i >= 0; i -= 1) await s.press('Oui', i);
    await s.press('Envoyer la vérification');
    for (let i = 0; i < 4; i += 1) await s.settle();
    // His seal went out for the whole bag before any read named the cancel.
    expect(actesPour(w, B).map((c) => c.path), 'the seal reached the cancelled article once, before the read').toEqual(['/rider/verification', '/rider/custody/begin']);

    const avantLecture = w.calls.length;
    await s.poll();
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(
      w.calls.slice(avantLecture).filter((c) => c.path === '/rider/custody/begin').map(ordreDe),
      'after the read the seal fires once more, for exactly what he carries',
    ).toEqual([A]);
    expect(s.canPress('Confirmer le départ'), `a way on with the rest of the bag: ${ecran(s)}`).toBe(true);
    expect(s.shows(MOT_I), `still at the stall, the line says to leave it: ${ecran(s)}`).toBe(true);

    const scellesA = w.calls.filter((c) => c.path === '/rider/custody/begin' && ordreDe(c) === A);
    expect(new Set(scellesA.map((c) => c.body?.['commandId'])).size, 'the kept article\'s seal is one command, replayed, never a second act').toBe(1);

    await jusquALaRemise(s);
    expect(actesPour(w, B).map((c) => c.path), 'nothing more is sent for the cancelled article after the read').toEqual(['/rider/verification', '/rider/custody/begin']);
    for (const p of ['/rider/door/inspection', '/rider/delivery/drop']) {
      expect(w.calls.filter((c) => c.path === p).map(ordreDe), p).toEqual([A]);
    }
    s.unmount();
  }, 30_000);

  it('cancelled before he is offered the course: the offer and the stall count the one article he carries in the singular, and he reaches « Livré »', async () => {
    const m: Monde = { acceptee: false, livree: false, annulee: true, quand: 'acceptation', accords: new Set() };
    const w = wire([logistics(m), custody(m)]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    for (let i = 0; i < 2; i += 1) await s.settle();
    const compte = (): { juste: boolean; pluriel: boolean } => ({
      juste: s.texts().includes('Un colis de 1 article'),
      pluriel: s.texts().some((t) => t.includes('1 articles')),
    });
    expect(compte(), `the offer: ${ecran(s)}`).toEqual({ juste: true, pluriel: false });

    await s.press('Accepter la course');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows(MOT_I), ecran(s)).toBe(true);
    expect(compte(), `the stall: ${ecran(s)}`).toEqual({ juste: true, pluriel: false });
    for (let i = 2; i >= 0; i -= 1) await s.press('Oui', i);
    await s.press('Envoyer la vérification');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.canPress('Confirmer le départ'), ecran(s)).toBe(true);
    await jusquALaRemise(s);
    expect(actesPour(w, B), 'nothing is ever sent for the cancelled article').toEqual([]);
    s.unmount();
  }, 30_000);
});
