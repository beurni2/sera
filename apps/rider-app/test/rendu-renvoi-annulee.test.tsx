import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route, type Screen } from './rendu';
import { __resetFiles } from './doubles/expo-file-system';
import { __modeChargement } from './doubles/expo-audio';
import { affectation, moi } from './doubles/reponses-sera';

/**
 * ═══ RENDU — THE FOUNDER SENDS A CANCELLED ORDER'S PARCEL HOME: THE RIDER REACHES THE TWO KEYS ═══
 *
 * Founder choice 4 (card 2026-12-08): an order Shop+ cancelled after the seal
 * is never handed over; « Renvoyer au vendeur » takes its parcel home. The
 * founder's word opens the return on custody's file itself — no seal act of
 * the rider's is needed, and his « Préparer le retour », if he presses it
 * first, meets the opening already on the file. His phone learns it from his session:
 * logistics carries the decision (`retourDecideAt`), then his return key
 * (`codeRetour`, minted on custody's own return-opened message), then the
 * supplier's once the supplier typed his.
 *
 * Two orders of arrival, both walked: the key lands before he looks, and he
 * presses « Préparer le retour » before it lands. Either way he must reach
 * « Échanger les deux codes » and finish at « Colis rendu au vendeur. ».
 *
 * The answers are the real Workers' (logistics-service/test/
 * renvoi-annulee.e2e.test.ts walks the same road on both); only fetch and the
 * native doubles are faked. Its bound, like every double here: nothing about
 * appearance.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const RIDER = 'rider-renvoi-annulee';
const DROP = 'DROP-RENDU-RENVOI';
const ANNULEE = 'Cette commande est annulée. Ne remettez pas le colis. Gardez-le et appelez Séra.';
const DECIDE = 'Séra renvoie le colis au vendeur.';
const DEJA = 'Le retour chez le vendeur est déjà décidé.';
const ECHANGER = 'Valider la remise au vendeur';
const RENDU = 'Colis rendu au vendeur.';
const REFUSE = 'Séra a refusé.';
const TITRE_RETOUR = 'Rendre au vendeur';
const ATTENTE_CLE = 'Séra prépare votre code de retour…';
const O = 'ord-renvoi-annulee-1';
const A = 'as-renvoi-annulee-1';
const TASK = 'task-renvoi-annulee-1';
const PKG = 'pkg-renvoi-annulee-1';
const PICKUP = 'K7M-9P3';
const SEAL = 'SC-4K7M-9PQ3';
const RETSEAL = 'RS-7Q2N-4KPM';
const CLE_LIVREUR = 'H4N-7QX';
const CLE_VENDEUR = 'W9R-3TK';

type Answer = { status: number; json: Record<string, unknown> };

interface Monde {
  verifiee: boolean;
  gardien: string | null;
  partie: boolean;
  arrivee: boolean;
  preuve: boolean;
  annulee: boolean;
  /** The founder's decision, as logistics carries it to the session. */
  retourDecideAt: string | null;
  /** Custody's return-opened message reached logistics: the rider's key. */
  codeRetour: string | null;
  /** The supplier typed the rider's key: his own key reaches the session. */
  codeRetourFournisseur: string | null;
  /** Custody rolled back to release 45: it reads the founder's opening but
   *  does not take the rider's seal act as meeting it. */
  custody45: boolean;
  readonly vus: Map<string, Answer>;
}
const monde = (): Monde => ({
  verifiee: false, gardien: null, partie: false, arrivee: false, preuve: false, annulee: false,
  retourDecideAt: null, codeRetour: null, codeRetourFournisseur: null, custody45: false, vus: new Map(),
});

function logistics(m: Monde): Route {
  return (path) => {
    if (path === '/rider/moi') {
      const ouverte = m.gardien !== `seller:supplier-renvoi`;
      const tenu = m.gardien === `courier:${RIDER}`;
      const stops = !ouverte
        ? []
        : tenu
          ? // logistics' `deriveManifest`: a held parcel whose return is decided rides the road home.
            [m.retourDecideAt === null
              ? { stopId: `livraison-${A}`, kind: 'livraison', assignmentId: A, taskId: TASK, orderId: O }
              : { stopId: `retour-${A}`, kind: 'retour', assignmentId: A, taskId: TASK, orderId: O }]
          : [
              { stopId: `ramassage-${A}`, kind: 'ramassage', assignmentId: A, taskId: TASK, orderId: O },
              { stopId: `livraison-${A}`, kind: 'livraison', assignmentId: A, taskId: TASK, orderId: O },
            ];
      return moi({
        riderId: RIDER,
        manifest: {
              id: `man-${RIDER}`, riderId: RIDER, version: tenu ? 2 : 1,
              status: stops.length === 0 ? 'closed' : 'active',
              orderedStops: stops.map((s) => s.stopId),
              custodyInventory: tenu ? [PKG] : [],
              stops,
              currentStop: stops[0] ?? null,
              custodyReadings: [{ orderId: O, reading: m.gardien === null ? 'inconnue' : tenu ? 'coursier' : 'ailleurs', asOf: '2026-12-03T09:00:00.000Z' }],
            },
        finDeServiceAutorisee: false,
        assignment: !ouverte ? null : affectation({
          assignmentId: A,
          taskId: TASK,
          orderId: O,
          status: 'acknowledged',
          codeRamassage: 'ABC-DEF',
          ramassageConfirmeAt: '2026-12-03T08:00:00.000Z',
          codeVerification: PICKUP,
          codeScelle: SEAL,
          codeScelleRetour: RETSEAL,
          paymentMode: 'FULL_PREPAY',
          codeRetour: m.codeRetour,
          retourConfirmeAt: m.codeRetourFournisseur === null ? null : '2026-12-03T10:05:00.000Z',
          codeRetourFournisseur: m.codeRetourFournisseur,
          chaine: { taskId: TASK, packageId: PKG },
          retourDecideAt: m.retourDecideAt,
        }),
      });
    }
    if (path === '/rider/assignment/ack') return { status: 200, json: { ok: true, status: 'acknowledged', pending: false, anchored: true, duplicate: true } };
    if (path === '/rider/shift/end') return { status: 200, json: { ok: true, state: { status: 'off_shift' }, pending: false } };
    return null;
  };
}

function custody(m: Monde): Route {
  return (path, body) => {
    if (!path.startsWith('/rider/') || path === '/rider/moi' || path.startsWith('/rider/shift') || path === '/rider/assignment/ack') return null;
    const id = String(body?.['command_id']);
    const prior = m.vus.get(id);
    if (prior !== undefined) return { status: prior.status, json: { ...prior.json, duplicate: true } };
    const commit = (a: Answer): Answer => {
      m.vus.set(id, a);
      return a;
    };
    if (String(body?.['orderId']) !== O) return commit({ status: 403, json: { ok: false, reason: 'rider_not_assigned' } });
    if (path === '/rider/verification') {
      if (m.verifiee || body?.['presentedPickupCode'] !== PICKUP) {
        return commit({ status: 409, json: { ok: false, kind: 'invalid', reason: 'pickup_code_refused', detail: 'secret_already_used' } });
      }
      m.verifiee = true;
      return commit({ status: 200, json: { ok: true, kind: 'accepted', ledgerSeq: 1, chainValid: true } });
    }
    if (path === '/rider/custody/begin') {
      if (!m.verifiee) return commit({ status: 409, json: { ok: false, reason: 'verification_not_accepted' } });
      m.gardien = `courier:${RIDER}`;
      return commit({ status: 200, json: { ok: true, status: 'custody_with_courier', riderId: RIDER, chain: { task_id: TASK, package_id: PKG } } });
    }
    if (path === '/rider/transit/depart') {
      m.partie = true;
      return { status: 200, json: { ok: true, status: 'departed', at: '2026-12-03T09:10:00.000Z' } };
    }
    if (path === '/rider/transit/arrive') {
      m.arrivee = true;
      return { status: 200, json: { ok: true, status: 'arrived', at: '2026-12-03T09:30:00.000Z' } };
    }
    if (path === '/rider/delivery/evidence') {
      if (m.preuve) return commit({ status: 409, json: { ok: false, reason: 'evidence_already_submitted' } });
      m.preuve = true;
      return commit({ status: 200, json: { ok: true, status: 'evidence_recorded' } });
    }
    // custody's router, before the object: a cancelled order is never handed over.
    if (m.annulee && (path === '/rider/door/inspection' || path === '/rider/delivery/drop')) {
      return commit({ status: 409, json: { ok: false, reason: 'order_cancelled' } });
    }
    if (path === '/rider/return/open') {
      // The founder's word opened the return on the file with no seal: the rider's seal act meets that opening, answered as opened (custody writes no row).
      // Release 45's spine: a return already on the file and another seal → refused, nothing written.
      if (m.retourDecideAt !== null && m.custody45) return commit({ status: 409, json: { ok: false, reason: 'return_in_progress' } });
      if (m.retourDecideAt !== null) return commit({ status: 200, json: { ok: true, kind: 'return_opened', duplicate: true } });
      return commit({ status: 409, json: { ok: false, reason: 'no_valid_rejection' } });
    }
    if (path === '/rider/return/handover') {
      if (m.retourDecideAt === null) return commit({ status: 409, json: { ok: false, reason: 'return_not_open' } });
      if (body?.['sellerKey'] !== CLE_VENDEUR || body?.['riderKey'] !== CLE_LIVREUR) {
        return commit({ status: 409, json: { ok: false, reason: 'return_two_key_refused' } });
      }
      m.gardien = 'seller:supplier-renvoi';
      return commit({ status: 200, json: { ok: true, kind: 'returned_to_supplier' } });
    }
    return null;
  };
}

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

const ecran = (s: Screen): string => JSON.stringify(s.texts());

/** Checked, sealed, on the road, arrived, evidence held; the cancel refuses the hand-over. */
async function annuleeALaPorte(m: Monde): Promise<{ s: Screen; w: ReturnType<typeof wire> }> {
  const w = wire([logistics(m), custody(m)]);
  const s = await mountRider();
  await s.type(CODE);
  await s.press('Me connecter');
  await s.press('Oui', 2);
  await s.press('Oui', 1);
  await s.press('Oui', 0);
  await s.press('Envoyer la vérification');
  await s.press('Confirmer le départ');
  await s.press('Je suis arrivé');
  // Pack R33 « Arrivée chez la cliente », then R35 on a prepaid order.
  await s.press("Continuer l'inspection");
  if (s.canPress('Continuer la remise')) await s.press('Continuer la remise');
  expect(m.preuve, `at the door: ${ecran(s)}`).toBe(true);
  m.annulee = true;
  await s.type(DROP);
  await s.press('Valider le code');
  expect(s.shows(ANNULEE), `the rider is told: ${ecran(s)}`).toBe(true);
  return { s, w };
}

/** The supplier confirms; the rider exchanges the two keys and is done. */
async function jusquAuVendeur(m: Monde, s: Screen, w: ReturnType<typeof wire>): Promise<void> {
  // Pack R56 — the road home's first page, turned on his word.
  if (s.canPress('Je suis chez le vendeur')) await s.press('Je suis chez le vendeur');
  expect(s.shows(CLE_LIVREUR), `his return key is shown: ${ecran(s)}`).toBe(true);
  expect(s.canPress(ECHANGER), 'no lever before the supplier confirmed').toBe(false);
  m.codeRetourFournisseur = CLE_VENDEUR;
  await s.poll();
  expect(s.canPress(ECHANGER), `the two keys are ready: ${ecran(s)}`).toBe(true);
  await s.press(ECHANGER);
  expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
  expect(w.calls.filter((c) => c.path === '/rider/return/handover').map((c) => c.body), 'both keys, once')
    .toEqual([expect.objectContaining({ orderId: O, sellerKey: CLE_VENDEUR, riderKey: CLE_LIVREUR })]);
  expect(s.shows(RENDU), `home: ${ecran(s)}`).toBe(true);
  expect(m.gardien).toBe('seller:supplier-renvoi');
  expect(s.canPress('Revenir en service'), 'a way back to his shift').toBe(true);
}

describe('the founder sends a cancelled order\'s parcel home — the rider reaches the two keys', () => {
  it('the key lands before he looks: the two-key screen at once, then home', async () => {
    const m = monde();
    const { s, w } = await annuleeALaPorte(m);
    m.retourDecideAt = '2026-12-03T10:00:00.000Z';
    m.codeRetour = CLE_LIVREUR;
    await s.poll();
    expect(s.shows(ANNULEE), 'the cancel notice gives way to the road home').toBe(false);
    await jusquAuVendeur(m, s, w);
    expect(w.calls.filter((c) => c.path === '/rider/return/open'), 'no seal act was needed').toEqual([]);
    s.unmount();
  });

  it('he presses « Préparer le retour » before his key lands: never told « refused »; the road home at once, waiting for his key; then home', async () => {
    const m = monde();
    const { s, w } = await annuleeALaPorte(m);
    m.retourDecideAt = '2026-12-03T10:00:00.000Z';
    await s.poll();
    expect(s.shows(DECIDE), `the decision on his screen: ${ecran(s)}`).toBe(true);
    expect(s.canPress('Enregistrer le retour'), ecran(s)).toBe(true);
    await s.press('Enregistrer le retour');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(w.calls.filter((c) => c.path === '/rider/return/open'), 'the act reached custody once').toHaveLength(1);
    expect(s.shows(REFUSE), `his one act is not refused: ${ecran(s)}`).toBe(false);
    expect(s.shows(DEJA), 'nor sent back to a decision he cannot act on').toBe(false);
    expect(s.shows(TITRE_RETOUR), `the road home: ${ecran(s)}`).toBe(true);
    await s.press('Je suis chez le vendeur');
    expect(s.shows(ATTENTE_CLE), 'waiting for his key, by name').toBe(true);
    m.codeRetour = CLE_LIVREUR;
    await s.poll();
    await jusquAuVendeur(m, s, w);
    s.unmount();
  });

  it('custody back on release 45 after the founder sent it home: « Préparer le retour » is refused, the tree survives, and the way out is said and pressable', async () => {
    const m = monde();
    m.custody45 = true;
    const { s, w } = await annuleeALaPorte(m);
    m.retourDecideAt = '2026-12-03T10:00:00.000Z';
    await s.poll();
    expect(s.canPress('Enregistrer le retour'), ecran(s)).toBe(true);
    await s.press('Enregistrer le retour');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(w.calls.filter((c) => c.path === '/rider/return/open'), 'the act reached custody once').toHaveLength(1);
    expect(s.shows(REFUSE), ecran(s)).toBe(true);
    // Pack R55 « Retour non enregistré » — refused by name, so the same act would
    // only replay it: Séra's read is the way on.
    expect(s.texts(), ecran(s)).toContain('Retour non enregistré');
    expect(s.shows('Appelez Séra pour savoir quoi faire.'), `the way out, said: ${ecran(s)}`).toBe(true);
    expect(s.canPress('Actualiser'), `the way out, pressable: ${ecran(s)}`).toBe(true);
    expect(s.canPress('Enregistrer le retour'), 'never a replay of a refusal').toBe(false);
    s.unmount();
  });
});
