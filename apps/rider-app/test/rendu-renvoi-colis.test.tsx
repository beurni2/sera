import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route } from './rendu';
import { __resetFiles } from './doubles/expo-file-system';
import { __modeChargement } from './doubles/expo-audio';

/**
 * ═══ RENDU-RENVOI-COLIS — « Renvoyer au vendeur » reaches the article still with the rider ═══
 *
 * Sera-Build-Spec §6.5: the package goes home in the return bag, custody
 * staying with the courier until the supplier's two-key handoff. The founder's
 * « Renvoyer au vendeur » on a rescheduled package decides EVERY article still
 * with the rider; the rider's « Préparer le retour » must then re-seal what
 * that decision covers, or the course can never end.
 *
 * The road, as the phone really allows it: a prepaid package of two articles;
 * the buyer is absent (« Un souci ? » → « Cliente absente »), the window passes
 * into « On repasse un autre jour »; she comes back (« La cliente est là »),
 * refuses the pagne for a real problem (it goes into the return bag at once)
 * and leaves before saying anything about the sandals. The founder sends the
 * rest home. This walk asks the four questions on that road: the tree survives
 * every tap · « Préparer le retour » is present, pressable and reaches the
 * sandals' own ledger · nothing is left without a way on · the rider reaches
 * the two keys and « Revenir en service ».
 *
 * ⚠ WHAT THE STAND-INS ANSWER. Only `globalThis.fetch` is faked; nothing of the
 * app is stubbed. Custody is ONE LEDGER PER ORDER with each command id
 * remembered per order and its answer replayed, on custody-spine's bounds:
 * `recordDoorRefusal` opens ONE window per order (`ladder_already_open` after);
 * `expireWindow` answers `no_buyer_fault_refusal` with no window and
 * `window_not_expired` before custody's clock passed it, then `reschedule` for
 * a non-escalating reason; `recordDoorInspection` records ONE inspection per
 * order (her valid refusal sent again is answered as recorded, `duplicate:
 * true`; a contrary act `inspection_already_refused_valid`; a return opened
 * or decided `return_in_progress`) and a valid refusal names the fault from
 * the seal; a prepaid file refuses the money reasons (`nothing_due_at_door`);
 * a door act before custody holds the arrival — the window's expiry, and the
 * opening of a return decided at her door (never the founder's) among them —
 * is `not_arrived`, not logged (porte-verite.e2e drives these on the real
 * Worker); a window that already ended answers a second expiry with the end
 * it recorded, `duplicate: true`, logging nothing, while nothing has closed
 * its road since — not going home, no founder's return over it (custody-do
 * `repeatedExpiry`); `openReturn` opens only on a valid refusal, a ladder
 * ended on `return`, or the founder's decision applied to THAT order
 * (`no_valid_rejection` otherwise) and only with the course's return seal, and
 * once — the same seal again answers `return_opened` with `duplicate: true`,
 * another seal `return_in_progress`; `completeReturnHandover` only on an open
 * return and the pair armed on THAT file, and once it closed the same two
 * keys answer it as recorded, `duplicate: true`, logging nothing, other keys
 * `return_not_open`; a proof sent while the return is decided or open is
 * `return_in_progress`, after the held-proof answer. Logistics' `/rider/moi` follows, field for field and step for step,
 * what the real logistics Worker answered in the logistics seam test of this
 * slice (« both rescheduled, she validly refuses A at the door… »), recorded
 * from its green run on both real Workers: the course window and the ack
 * deadline stay on the session; the manifest goes ramassage+livraison →
 * livraison (custody with the rider) → livraison+retour once the pagne's bag
 * is open → retour once the founder decided; the rider's return key arrives
 * WITH the pagne's bag, before any decision; `retourDecideAt` is set while the
 * sandals are still `en_cours`; the supplier's confirmation adds its instant
 * and the seller key in a later step; and the course is gone from the session
 * as soon as both articles are handed back.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const A = 'ord-renvoi-colis-a';
const B = 'ord-renvoi-colis-b';
const SEAL = 'SC-4K7M-9PQR';
const RETSEAL = 'RS-7Q2N-4KPM';
const PICKUP = 'K7M-9PQ';
const TASK = 'task-renvoi-colis-1';
const CLE_COURSIER = 'RTR-K7M';
const CLE_VENDEUR = 'F2N-8QW';
const WINDOW_END = '2026-12-01T09:15:00.000Z';
const DECIDE_AT = '2026-12-01T10:00:00.000Z';
const ACK_DEADLINE = '2026-12-01T08:05:00.000Z';
const WIN = { start: '2026-12-01T09:00:00.000Z', end: '2026-12-01T16:00:00.000Z' };
const ESCALATING = ['insufficient_balance', 'change_of_mind', 'repeated_abuse', 'fraud'];

type Etat = 'en_cours' | 'livree' | 'en_retour' | 'retournee';
/** The manifest's stops, as the real Worker moved them on this road. */
type Etapes = 'ramassage' | 'livraison' | 'livraison_retour' | 'retour';

interface CourseState {
  status: 'active_unacknowledged' | 'acknowledged';
  etapes: Etapes;
  etats: Record<string, Etat>;
  codeRetour: string | null;
  retourConfirmeAt: string | null;
  codeRetourFournisseur: string | null;
  retourDecideAt: string | null;
  closed: boolean;
}

const ASSIGNMENT = 'as-renvoi-colis-1';
const stop = (kind: 'ramassage' | 'livraison' | 'retour') => ({ stopId: `${kind}-${ASSIGNMENT}`, kind, assignmentId: ASSIGNMENT, taskId: TASK, orderId: A });

/** The rider's manifest (logistics-do), as recorded on the real Worker at each step. */
function manifeste(state: CourseState): Record<string, unknown> {
  if (state.closed) {
    return { id: 'man-rider-renvoi-colis', riderId: 'rider-renvoi-colis', version: 1, orderedStops: [], custodyInventory: [], status: 'closed', stops: [], currentStop: null, custodyReadings: [] };
  }
  const stops = {
    ramassage: [stop('ramassage'), stop('livraison')],
    livraison: [stop('livraison')],
    livraison_retour: [stop('livraison'), stop('retour')],
    retour: [stop('retour')],
  }[state.etapes];
  const avecLui = state.etapes !== 'ramassage';
  return {
    id: 'man-rider-renvoi-colis', riderId: 'rider-renvoi-colis', version: 3,
    orderedStops: stops.map((x) => x.stopId),
    custodyInventory: avecLui ? [`pkg-${A}`, `pkg-${B}`] : [],
    status: 'active', stops, currentStop: stops[0],
    custodyReadings: [A, B].map((orderId) => ({ orderId, reading: avecLui ? 'coursier' : 'ailleurs', asOf: '2026-12-01T08:00:00.000Z' })),
  };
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
            riderId: 'rider-renvoi-colis', displayName: 'Boss', certified: true, privacyAckOk: true,
            noticeVersion: 'privacy-notice.v1',
            shift: { status: 'on_shift', startedAt: '2026-12-01T07:30:00.000Z', confirmedBy: 'server' },
            manifest: manifeste(state),
            finDeServiceAutorisee: false,
            assignment: state.closed
              ? null
              : {
                  assignmentId: ASSIGNMENT, taskId: TASK, orderId: A, status: state.status,
                  ackDeadline: ACK_DEADLINE,
                  location: { landmark: 'La pharmacie du marché', directions: 'Après le carrefour', zone: 'Gounghin, Ouagadougou', maskedRelay: '' },
                  preuvePhotoRefs: [], repereAudioRef: null,
                  codeRamassage: state.status === 'acknowledged' ? 'ABC-DEF' : null,
                  ramassageConfirmeAt: '2026-12-01T08:00:00.000Z',
                  codeVerification: state.status === 'acknowledged' ? PICKUP : null,
                  codeScelle: state.status === 'acknowledged' ? SEAL : null,
                  codeScelleRetour: state.status === 'acknowledged' ? RETSEAL : null,
                  paymentMode: 'FULL_PREPAY',
                  codeRetour: state.codeRetour,
                  retourConfirmeAt: state.retourConfirmeAt,
                  codeRetourFournisseur: state.codeRetourFournisseur,
                  passage: 1,
                  window: WIN,
                  chaine: { taskId: TASK, packageId: `pkg-${A}` },
                  retourDecideAt: state.retourDecideAt,
                  colis: {
                    packageId: 'col-renvoi-1',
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
  /** The ONE §6.4 window on this order, by its reason. */
  ladder: string | null;
  expiredInto: 'return' | 'reschedule' | null;
  /** The window's end custody answered 200 on THIS order — what it answers again while the road stands. */
  fin: { status: number; json: Record<string, unknown> } | null;
  validRejection: boolean;
  faute: 'seller' | 'sera' | null;
  /** The founder's « Renvoyer au vendeur » landed on THIS order's file. */
  returnDecided: boolean;
  returnOpen: boolean;
  /** The two keys logistics armed on THIS order's file. */
  cles: { rider: string; seller: string } | null;
  returned: boolean;
}

interface World {
  readonly ledgers: Record<string, Ledger>;
  readonly recorded: Map<string, { status: number; json: Record<string, unknown> }>;
  /** Custody's clock says the window has passed. The TEST moves it, as time would. */
  expired: boolean;
}

const freshLedger = (): Ledger => ({
  pickupUsed: false, verified: false, sealed: false, partie: false, arrivee: false, evidence: false, ladder: null, expiredInto: null, fin: null,
  validRejection: false, faute: null, returnDecided: false, returnOpen: false, cles: null, returned: false,
});
const freshWorld = (): World => ({ ledgers: { [A]: freshLedger(), [B]: freshLedger() }, recorded: new Map(), expired: false });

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
    // The window's expiry too; opening a return asks for it only when the
    // return was decided at her door, never on the dispatcher's.
    const porte = path === '/rider/delivery/evidence' || path === '/rider/door/inspection' || path === '/rider/door/refusal' ||
      path === '/rider/door/expire' ||
      (path === '/rider/return/open' && !l.returnOpen && !l.returnDecided && (l.validRejection || l.expiredInto === 'return'));
    if (porte && !l.arrivee) return { status: 409, json: { ok: false, reason: 'not_arrived' } };
    if (path === '/rider/delivery/evidence') {
      if (l.evidence) return commit({ status: 409, json: { ok: false, reason: 'evidence_already_submitted' } });
      // A parcel going home takes no delivery proof; a proof already held answers as held, first.
      if (l.validRejection || l.returnOpen || l.expiredInto === 'return' || l.returnDecided) {
        return commit({ status: 409, json: { ok: false, reason: 'return_in_progress' } });
      }
      const bundle = body?.['bundle'] as Record<string, unknown> | undefined;
      if (bundle?.['taskId'] !== TASK || bundle?.['packageId'] !== `pkg-${orderId}` || bundle?.['custodySealId'] !== SEAL) {
        return commit({ status: 409, json: { ok: false, reason: 'evidence_chain_mismatch' } });
      }
      l.evidence = true;
      return commit({ status: 200, json: { ok: true, status: 'evidence_recorded' } });
    }
    if (path === '/rider/door/refusal') {
      if (!l.sealed) return commit({ status: 409, json: { ok: false, reason: 'refusal_before_custody' } });
      if (l.validRejection || l.returnOpen) return commit({ status: 409, json: { ok: false, reason: 'return_in_progress' } });
      // This course is prepaid: nothing is owed at her door.
      if (['insufficient_balance', 'provider_failure'].includes(String(body?.['reasonCode']))) {
        return commit({ status: 409, json: { ok: false, reason: 'nothing_due_at_door' } });
      }
      if (l.ladder !== null) return commit({ status: 409, json: { ok: false, reason: 'ladder_already_open' } });
      l.ladder = String(body?.['reasonCode']);
      return commit({
        status: 200,
        json: { ok: true, kind: 'window_opened', outcome: { family: 'retry', reasonCode: l.ladder, faultClass: 'buyer', attempt: { number: 1, windowExpiresAt: WINDOW_END } } },
      });
    }
    if (path === '/rider/door/expire') {
      // The end sent again while nothing has closed its road: the end on record, nothing logged.
      if (l.fin !== null && !l.validRejection && !l.returnOpen && !l.returnDecided) {
        return { status: 200, json: { ...l.fin.json, duplicate: true } };
      }
      if (l.validRejection || l.returnOpen) return commit({ status: 409, json: { ok: false, reason: 'return_in_progress' } });
      if (l.ladder === null) return commit({ status: 409, json: { ok: false, reason: 'no_buyer_fault_refusal' } });
      if (l.expiredInto !== null || l.returnDecided) return commit({ status: 409, json: { ok: false, reason: 'attempt_out_of_sequence' } });
      if (!world.expired) return commit({ status: 409, json: { ok: false, reason: 'window_not_expired' } });
      const family = ESCALATING.includes(l.ladder) ? 'return' : 'reschedule';
      l.expiredInto = family;
      l.fin = {
        status: 200,
        json: { ok: true, kind: 'window_expired', outcome: { family, reasonCode: l.ladder, faultClass: 'buyer', attempt: { number: 2 } } },
      };
      return commit(l.fin);
    }
    if (path === '/rider/door/inspection') {
      const valide = body?.['buyerAccepts'] === false && body?.['refusalColumn'] === 'valid';
      if (l.validRejection) {
        return commit(valide
          ? { status: 200, json: { ok: true, kind: 'valid_rejection', faultClass: l.faute, duplicate: true } }
          : { status: 409, json: { ok: false, reason: 'inspection_already_refused_valid' } });
      }
      if (l.returnOpen || l.expiredInto === 'return' || l.returnDecided) return commit({ status: 409, json: { ok: false, reason: 'return_in_progress' } });
      if (!valide) return commit({ status: 409, json: { ok: false, reason: 'refusal_column_missing' } });
      l.validRejection = true;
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
      if (!l.validRejection && l.expiredInto !== 'return' && !l.returnDecided) return commit({ status: 409, json: { ok: false, reason: 'no_valid_rejection' } });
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
const actes = (calls: Calls, path: string) => calls.filter((c) => c.path === path).map((c) => ({ orderId: c.body?.['orderId'], body: c.body }));

describe('« Renvoyer au vendeur » reaches the article still with the rider', () => {
  it('both rescheduled, she comes back and refuses the pagne, then leaves: the founder sends the rest home → « Préparer le retour » re-seals the sandals on their own ledger → the two keys give both back → back in service', async () => {
    const state: CourseState = {
      status: 'active_unacknowledged', etapes: 'ramassage', etats: { [A]: 'en_cours', [B]: 'en_cours' },
      codeRetour: null, retourConfirmeAt: null, codeRetourFournisseur: null, retourDecideAt: null, closed: false,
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
    // Custody is with the rider: the manifest's next stop is the buyer.
    state.etapes = 'livraison';
    await s.press('En route');
    await s.press('Je suis arrivé');
    expect(s.shows('Article 1 sur 2'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);

    // The buyer is absent: the one window opens on both articles, then passes.
    await s.press('Un souci ?');
    await s.press('Cliente absente');
    expect(actes(w.calls, '/rider/door/refusal').map((f) => f.orderId)).toEqual([A, B]);
    world.expired = true;
    await s.press('Le temps est passé');
    expect(world.ledgers[A]!.expiredInto).toBe('reschedule');
    expect(world.ledgers[B]!.expiredInto).toBe('reschedule');
    expect(s.shows('On repasse un autre jour.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);

    // She is back: the pagne has a real problem — into the return bag at once.
    await s.press('La cliente est là');
    expect(s.shows('Le pagne wax'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.press('La cliente le refuse');
    await s.press('L’article a un problème');
    await s.press('Oui, intact');
    expect(world.ledgers[A]!.validRejection).toBe(true);
    expect(world.ledgers[A]!.returnOpen, 'the pagne is re-sealed for home').toBe(true);
    // Logistics hears the bag open: the pagne goes home, the rider's return
    // key is on the session already, the manifest adds the return stop.
    state.etats = { [A]: 'en_retour', [B]: 'en_cours' };
    state.codeRetour = CLE_COURSIER;
    state.etapes = 'livraison_retour';
    await s.poll();
    // She left without a word on the sandals.
    expect(s.shows('Les sandales'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(world.ledgers[B]!.returnOpen).toBe(false);

    // The founder sends the rest home: custody holds it on the sandals' file,
    // logistics carries it to the session.
    world.ledgers[B]!.returnDecided = true;
    state.retourDecideAt = DECIDE_AT;
    state.etapes = 'retour';
    await s.poll();
    expect(s.shows('Séra renvoie le colis au vendeur.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.canPress('Préparer le retour')).toBe(true);
    await s.press('Préparer le retour');
    expect(
      actes(w.calls, '/rider/return/open').filter((f) => f.orderId === B).map((f) => f.body?.['returnSealId']),
      `the road home reaches the sandals' own ledger — on screen: ${JSON.stringify(s.texts())}`,
    ).toEqual([RETSEAL]);
    expect(actes(w.calls, '/rider/return/open').filter((f) => f.orderId === A), 'the pagne is never re-sealed twice').toHaveLength(1);
    expect(world.ledgers[B]!.returnOpen).toBe(true);

    // The road home: both articles in the bag; then the supplier confirms the
    // rider's code and the seller key reaches the session.
    state.etats = { [A]: 'en_retour', [B]: 'en_retour' };
    await s.poll();
    state.retourConfirmeAt = '2026-12-01T10:30:00.000Z';
    state.codeRetourFournisseur = CLE_VENDEUR;
    world.ledgers[A]!.cles = { rider: CLE_COURSIER, seller: CLE_VENDEUR };
    world.ledgers[B]!.cles = { rider: CLE_COURSIER, seller: CLE_VENDEUR };
    await s.poll();
    expect(s.canPress('Échanger les deux codes'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.press('Échanger les deux codes');
    expect(actes(w.calls, '/rider/return/handover').map((f) => f.orderId)).toEqual([A, B]);
    expect(world.ledgers[A]!.returned && world.ledgers[B]!.returned).toBe(true);
    // Both handed back: the real Worker closes the course at once.
    state.closed = true;
    expect(s.canPress('Revenir en service'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.press('Revenir en service');
    expect(s.shows('Préparer le retour')).toBe(false);
  });
});
