import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route } from './rendu';
import { __resetFiles } from './doubles/expo-file-system';
import { __modeChargement } from './doubles/expo-audio';

/**
 * ═══ RENDU-SAC-RETOUR — THE RETURN BAG GROWS AFTER THE SUPPLIER CONFIRMED ═══
 *
 * Sera-Build-Spec §6.5: « custody stays with courier/hub until a supplier
 * two-key return handoff + inspection ». The supplier's confirmation releases
 * his key for the bag as it stands; an article that joins the bag after it
 * waits for his next confirmation. This walk asks the rider's real screen the
 * four questions on that road: the tree survives every tap · the handover is
 * offered only when it can work · a refused handover leaves a way on · the
 * rider reaches « Revenir en service ».
 *
 * The road, as the app really allows it: she refuses BOTH articles at her
 * door; custody's wire for the second reaches logistics late, so the supplier
 * confirms a bag that holds the first alone; the rider's two codes give back
 * the first, the second is not armed yet and is refused; then its wire lands
 * and it joins the bag.
 *
 * ⚠ WHAT THE STAND-INS ANSWER, AND FROM WHICH RUN. Only `globalThis.fetch` is
 * faked; nothing of the app is stubbed. The answers are the real Workers'
 * as `services/logistics-service/test/sac-retour.e2e.test.ts` (R1) recorded
 * them on 2026-12-01 with this slice's logistics change (SAC-RETOUR-1, on
 * Séra ade3191):
 *   · `/rider/moi` after the late article joins: `codeRetour` unchanged,
 *     `retourConfirmeAt` and `codeRetourFournisseur` null, articles
 *     `retournee` / `en_retour`;
 *   · logistics arms the joiner with the rider's same key and a NEW seller
 *     key (custody accepts both, under `arm-retour-rider-<as>` /
 *     `arm-retour-seller-1-<as>`); the article already home keeps its spent
 *     keys (custody refuses the new one `secret_already_used`);
 *   · the supplier's next « confirmé » puts the new seller key and a new
 *     `retourConfirmeAt` on the session;
 *   · `/rider/return/handover` with the keys armed on a file:
 *     `200 {ok:true, kind:'returned_to_supplier'}`; on a file whose keys are
 *     not armed or do not match: `409 {ok:false, reason:'return_two_key_refused'}`
 *     (custody-spine `completeReturnHandover`, custody-do `/return/handover`);
 *     on a file already handed back, the same two keys answer the handover on
 *     record, `200 {ok:true, kind:'returned_to_supplier', duplicate:true}`,
 *     logging nothing, and other keys `409 {ok:false, reason:'return_not_open'}`.
 * Custody is ONE LEDGER PER ORDER, and a command id is remembered per order
 * with its answer replayed, as custody-do keeps them. Its door rules
 * (porte-verite.e2e drives them on the real Worker): a door act before
 * custody holds the arrival — the opening of a return decided at her door
 * among them — is `not_arrived` and is not logged; her valid
 * refusal sent again is answered as recorded, `duplicate: true`, and a
 * contrary act is refused `inspection_already_refused_valid`; a return opens
 * once — the same seal again answers `return_opened` with `duplicate: true`,
 * another seal `return_in_progress`; a proof sent while the return is decided
 * or open is `return_in_progress`, after the held-proof answer.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const A = 'ord-sac-a';
const B = 'ord-sac-b';
const SEAL = 'SC-4K7M-9PQR';
const RETSEAL = 'RS-7Q2N-4KPM';
const PICKUP = 'K7M-9PQ';
const TASK = 'task-sac-1';
/** The keys and instants as R1's real run minted them (one rider key, one seller key per confirmation). */
const CLE_COURSIER = 'FVB-7PH';
const CLE_VENDEUR_1 = '2ZS-ACS';
const CONFIRME_1 = '2026-12-01T06:58:13.851Z';
const CLE_VENDEUR_2 = '2HC-AZE';
const CONFIRME_2 = '2026-12-01T06:58:14.208Z';

type Etat = 'en_cours' | 'livree' | 'en_retour' | 'retournee';

interface CourseState {
  status: 'active_unacknowledged' | 'acknowledged';
  etats: Record<string, Etat>;
  codeRetour: string | null;
  retourConfirmeAt: string | null;
  codeRetourFournisseur: string | null;
  closed: boolean;
}

/** Logistics' `/rider/moi` for a package course (logistics-do `riderView` + `colisVue`). */
function logistics(state: CourseState): Route {
  return (path) => {
    if (path === '/rider/moi') {
      return {
        status: 200,
        json: {
          ok: true,
          rider: {
            riderId: 'rider-sac', displayName: 'Boss', certified: true, privacyAckOk: true,
            shift: { status: 'on_shift' },
            assignment: state.closed
              ? null
              : {
                  assignmentId: 'as-sac-1', taskId: TASK, orderId: A, status: state.status,
                  ackDeadline: null,
                  location: { landmark: 'La pharmacie du marché', directions: 'Après le carrefour', zone: 'Gounghin, Ouagadougou' },
                  preuvePhotoRefs: [], repereAudioRef: null,
                  codeRamassage: state.status === 'acknowledged' ? 'ABC-DEF' : null,
                  ramassageConfirmeAt: '2026-12-01T06:40:00.000Z',
                  codeVerification: state.status === 'acknowledged' ? PICKUP : null,
                  codeScelle: state.status === 'acknowledged' ? SEAL : null,
                  codeScelleRetour: state.status === 'acknowledged' ? RETSEAL : null,
                  paymentMode: 'FULL_PREPAY',
                  codeRetour: state.codeRetour,
                  retourConfirmeAt: state.retourConfirmeAt,
                  codeRetourFournisseur: state.codeRetourFournisseur,
                  passage: 1,
                  window: null,
                  chaine: { taskId: TASK, packageId: `pkg-${A}` },
                  retourDecideAt: null,
                  colis: {
                    packageId: 'col-sac-1',
                    articles: [
                      { orderId: A, libelle: 'Le pagne wax', chaine: { taskId: TASK, packageId: `pkg-${A}` }, etat: state.etats[A] },
                      { orderId: B, libelle: 'Les sandales', chaine: { taskId: TASK, packageId: `pkg-${B}` }, etat: state.etats[B] },
                    ],
                  },
                },
          },
        },
      };
    }
    if (path === '/rider/assignment/ack') {
      state.status = 'acknowledged';
      return { status: 200, json: { ok: true } };
    }
    return null;
  };
}

interface Ledger {
  pickupUsed: boolean;
  verified: boolean;
  sealed: boolean;
  /** Custody holds the rider's arrival on this order's file. */
  partie: boolean;
  arrivee: boolean;
  evidence: boolean;
  refused: boolean;
  faute: 'seller' | 'sera' | null;
  returnOpen: boolean;
  /** The two keys logistics armed on THIS order's file, as custody holds them. */
  cles: { rider: string; seller: string } | null;
  returned: boolean;
}

interface World {
  readonly ledgers: Record<string, Ledger>;
  readonly recorded: Map<string, { status: number; json: Record<string, unknown> }>;
}

const freshLedger = (): Ledger => ({
  pickupUsed: false, verified: false, sealed: false, partie: false, arrivee: false, evidence: false, refused: false, faute: null, returnOpen: false, cles: null,
  returned: false,
});
const freshWorld = (): World => ({ ledgers: { [A]: freshLedger(), [B]: freshLedger() }, recorded: new Map() });

/** Custody's rider door, one ledger per order, on the bounds stated at the top. */
function custody(world: World): Route {
  return (path, body) => {
    if (!path.startsWith('/rider/')) return null;
    const orderId = String(body?.['orderId']);
    const l = world.ledgers[orderId];
    if (l === undefined) return { status: 404, json: { ok: false, reason: 'order_not_open' } };
    const key = `${orderId}|${String(body?.['command_id'])}`;
    const prior = world.recorded.get(key);
    if (prior !== undefined) return { status: prior.status, json: { ...prior.json, duplicate: true } };
    const commit = (answer: { status: number; json: Record<string, unknown> }) => {
      world.recorded.set(key, answer);
      return answer;
    };
    if (path === '/rider/verification') {
      if (l.pickupUsed || body?.['presentedPickupCode'] !== PICKUP) return commit({ status: 409, json: { ok: false, reason: 'pickup_code_refused' } });
      l.pickupUsed = true;
      l.verified = true;
      return commit({ status: 200, json: { ok: true, kind: 'accepted', ledgerSeq: 1, chainValid: true } });
    }
    if (path === '/rider/custody/begin') {
      if (!l.verified) return commit({ status: 409, json: { ok: false, reason: 'verification_not_accepted' } });
      if (body?.['custodySealId'] !== SEAL) return commit({ status: 409, json: { ok: false, reason: 'seal_refused' } });
      l.sealed = true;
      return commit({ status: 200, json: { ok: true, status: 'custody_with_courier', chain: { task_id: TASK, package_id: `pkg-${orderId}` } } });
    }
    // custody-do `/transit/depart|arrive`: first-wins facts, no command-id replay; a fact
    // already held answers `deja` under any id, before the seal `custody_not_with_courier`,
    // an arrival before the departure `not_departed`.
    if (path === '/rider/transit/depart') {
      if (l.partie) return { status: 200, json: { ok: true, status: 'deja', at: '2026-12-03T09:10:00.000Z' } };
      if (!l.sealed) return { status: 409, json: { ok: false, reason: 'custody_not_with_courier' } };
      l.partie = true;
      return { status: 200, json: { ok: true, status: 'departed', at: '2026-12-03T09:10:00.000Z' } };
    }
    if (path === '/rider/transit/arrive') {
      if (l.arrivee) return { status: 200, json: { ok: true, status: 'deja', at: '2026-12-03T09:30:00.000Z' } };
      if (!l.partie) return { status: 409, json: { ok: false, reason: 'not_departed' } };
      l.arrivee = true;
      return { status: 200, json: { ok: true, status: 'arrived', at: '2026-12-03T09:30:00.000Z' } };
    }
    // custody-do: refused at the route before the act reaches the file — nothing is logged.
    // Opening a return asks for it only when the return was decided at her door.
    const porte = path === '/rider/delivery/evidence' || path === '/rider/door/inspection' || path === '/rider/door/refusal' ||
      (path === '/rider/return/open' && l.refused && !l.returnOpen);
    if (porte && !l.arrivee) return { status: 409, json: { ok: false, reason: 'not_arrived' } };
    if (path === '/rider/delivery/evidence') {
      if (l.evidence) return commit({ status: 409, json: { ok: false, reason: 'evidence_already_submitted' } });
      // A parcel going home takes no delivery proof; a proof already held answers as held, first.
      if (l.refused || l.returnOpen) return commit({ status: 409, json: { ok: false, reason: 'return_in_progress' } });
      const bundle = body?.['bundle'] as Record<string, unknown> | undefined;
      if (bundle?.['taskId'] !== TASK || bundle?.['packageId'] !== `pkg-${orderId}` || bundle?.['custodySealId'] !== SEAL) {
        return commit({ status: 409, json: { ok: false, reason: 'evidence_chain_mismatch' } });
      }
      l.evidence = true;
      return commit({ status: 200, json: { ok: true, status: 'evidence_recorded' } });
    }
    if (path === '/rider/door/inspection') {
      const valide = body?.['buyerAccepts'] === false && body?.['refusalColumn'] === 'valid';
      if (l.refused) {
        return commit(valide
          ? { status: 200, json: { ok: true, kind: 'valid_rejection', faultClass: l.faute, duplicate: true } }
          : { status: 409, json: { ok: false, reason: 'inspection_already_refused_valid' } });
      }
      if (!valide) return commit({ status: 409, json: { ok: false, reason: 'refusal_column_missing' } });
      l.refused = true;
      l.faute = body?.['custodySealIntact'] === true ? 'seller' : 'sera';
      return commit({ status: 200, json: { ok: true, kind: 'valid_rejection', faultClass: l.faute } });
    }
    if (path === '/rider/return/open') {
      // A return opens once (only ever with the course's seal): the same seal again is the opening on record; another is refused.
      if (l.returnOpen) {
        return commit(body?.['returnSealId'] === RETSEAL
          ? { status: 200, json: { ok: true, kind: 'return_opened', duplicate: true } }
          : { status: 409, json: { ok: false, reason: 'return_in_progress' } });
      }
      if (!l.refused) return commit({ status: 409, json: { ok: false, reason: 'no_valid_rejection' } });
      if (body?.['returnSealId'] !== RETSEAL) return commit({ status: 409, json: { ok: false, reason: 'return_seal_refused' } });
      l.returnOpen = true;
      return commit({ status: 200, json: { ok: true, kind: 'return_opened' } });
    }
    if (path === '/rider/return/handover') {
      // The same two keys after the return closed: the handover on record, nothing logged.
      if (l.returned && l.cles !== null && body?.['sellerKey'] === l.cles.seller && body?.['riderKey'] === l.cles.rider) {
        return { status: 200, json: { ok: true, kind: 'returned_to_supplier', duplicate: true } };
      }
      if (!l.returnOpen || l.returned) return commit({ status: 409, json: { ok: false, reason: 'return_not_open' } });
      if (l.cles === null || body?.['sellerKey'] !== l.cles.seller || body?.['riderKey'] !== l.cles.rider) {
        return commit({ status: 409, json: { ok: false, reason: 'return_two_key_refused' } });
      }
      l.returned = true;
      return commit({ status: 200, json: { ok: true, kind: 'returned_to_supplier' } });
    }
    return null;
  };
}

/**
 * Logistics hears the late article's return: what the REAL Worker did with
 * its bag, as R1 recorded it (see the header for which run).
 */
function logistiqueEntendB(state: CourseState, world: World): void {
  state.etats = { [A]: 'retournee', [B]: 'en_retour' };
  // The joiner waits for the supplier's next confirmation: no seller key on the
  // session, and its file holds the rider's key with the new round's seller key.
  state.retourConfirmeAt = null;
  state.codeRetourFournisseur = null;
  world.ledgers[B]!.cles = { rider: CLE_COURSIER, seller: CLE_VENDEUR_2 };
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

type Calls = ReturnType<typeof wire>['calls'];
const remises = (calls: Calls) =>
  calls.filter((c) => c.path === '/rider/return/handover').map((c) => ({ orderId: c.body?.['orderId'], sellerKey: c.body?.['sellerKey'] }));

describe('SAC-RETOUR-1 — the rider’s return screen when the bag grows after the supplier confirmed', () => {
  it('both refused at her door, the second heard late: the first goes back on the first confirmation; when the second joins, the screen says the supplier must confirm again and offers no handover; after his new confirmation the handover gives it back and the rider is back in service', async () => {
    const state: CourseState = {
      status: 'active_unacknowledged', etats: { [A]: 'en_cours', [B]: 'en_cours' },
      codeRetour: null, retourConfirmeAt: null, codeRetourFournisseur: null, closed: false,
    };
    const world = freshWorld();
    const w = wire([logistics(state), custody(world)]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Entrer');
    await s.press('Accepter la course');
    await s.press('Oui', 2);
    await s.press('Oui', 1);
    await s.press('Oui', 0);
    await s.press('Envoyer la vérification');
    await s.press('En route');
    await s.press('Je suis arrivé');

    // She refuses both, one after the other, each re-sealed for home on its own ledger.
    for (const o of [A, B]) {
      await s.press('La cliente le refuse');
      await s.press('L’article a un problème');
      await s.press('Oui, intact');
      expect(world.ledgers[o]!.returnOpen, `${o} re-sealed for home`).toBe(true);
    }
    expect(s.shows('Rendre le colis au vendeur'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);

    // Logistics has heard A's return only (B's wire is late): the rider's key arrives.
    state.etats = { [A]: 'en_retour', [B]: 'en_cours' };
    state.codeRetour = CLE_COURSIER;
    world.ledgers[A]!.cles = { rider: CLE_COURSIER, seller: CLE_VENDEUR_1 };
    await s.poll();
    expect(s.shows(CLE_COURSIER), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.canPress('Échanger les deux codes')).toBe(false);

    // The supplier confirms the bag he was handed (logistics' bag: A).
    state.retourConfirmeAt = CONFIRME_1;
    state.codeRetourFournisseur = CLE_VENDEUR_1;
    await s.poll();
    await s.press('Échanger les deux codes');
    expect(world.ledgers[A]!.returned, 'A is back with its supplier').toBe(true);
    expect(world.ledgers[B]!.returned, 'B is not armed yet').toBe(false);
    expect(s.shows('Les deux codes n\'ont pas ouvert.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);

    // B's wire lands: B joins the bag the supplier already confirmed.
    logistiqueEntendB(state, world);
    await s.poll();
    expect(
      { reconfirmer: s.shows('Un article de plus est dans le sac. Le vendeur doit confirmer votre code une nouvelle fois.'), remise: s.canPress('Échanger les deux codes') },
      `the screen tells the truth and offers nothing that would hand B over on the old confirmation — on screen: ${JSON.stringify(s.texts())}`,
    ).toEqual({ reconfirmer: true, remise: false });
    expect(s.shows(CLE_COURSIER), 'his own code, still to say').toBe(true);
    expect(world.ledgers[B]!.returned).toBe(false);

    // The supplier confirms again: the new key reaches the session, and the handover gives B back.
    state.retourConfirmeAt = CONFIRME_2;
    state.codeRetourFournisseur = CLE_VENDEUR_2;
    await s.poll();
    await s.press('Échanger les deux codes');
    expect(world.ledgers[B]!.returned, 'B is back with its supplier').toBe(true);
    expect(remises(w.calls).filter((r) => r.orderId === B).at(-1)?.sellerKey, 'B crossed on the key his new confirmation released').toBe(CLE_VENDEUR_2);
    expect(s.canPress('Revenir en service'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    state.closed = true;
    await s.press('Revenir en service');
    expect(s.texts().length > 0, 'the tree survived to the waiting state').toBe(true);
  }, 20_000);
});
