import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { mountRider, wire, wiredEnv, type Route } from './rendu';
import { __resetFiles } from './doubles/expo-file-system';
import { __modeChargement } from './doubles/expo-audio';
import { accepte, affectation, etapeDuSac, fenetreOuverte, issue, moi, scelle } from './doubles/reponses-sera';

/**
 * ═══ RENDU-COLIS — ONE COURSE, ONE BAG, SEVERAL ARTICLES, DRIVEN ═══
 *
 * COLIS-FOURNISSEUR-1 (founder ruling 2026-09-23, canon 3.20.0): « a package
 * may hold the orders of ONE supplier, for ONE buyer, to ONE address, paid
 * together; it is still one job — one pickup, one drop, one current stop —
 * and each order keeps its own custody file, its own inspection at the door
 * and its own drop. » Decision (c): she may refuse one article at the door
 * and keep the rest; the refused one goes back sealed on its own.
 *
 * These walks answer the four questions over the REAL screens and the REAL
 * ports (nothing of the app stubbed; only `globalThis.fetch` faked): did the
 * tree survive every tap · is each primary action present, pressable and
 * wired — and wired to EVERY article's own ledger, each under its own command
 * id · does an act that fires by itself (the seal, the door evidence) leave a
 * way out when one article's ledger does not answer · can the rider reach the
 * next screen, all the way back into service.
 *
 * ⚠ THE CUSTODY FAKE IS ONE LEDGER PER ORDER, contract-certified to
 * custody-do.ts: a command id is remembered per ORDER (each order is its own
 * Durable Object — the same id on two orders is two commands), a recorded
 * answer replays VERBATIM for its id, the pickup code is the one armed on
 * THAT order and single-use there, the evidence must name THAT order's chain
 * (`evidence_chain_mismatch` otherwise), a pay-at-door drop needs THAT
 * order's accepted inspection and provider-confirmed door leg, a refused
 * article's drop answers `return_in_progress`, and the handover opens only on
 * the pair logistics armed — once it closed, the same two keys answer it as
 * recorded, `duplicate: true`, logging nothing, other keys `return_not_open`;
 * a return opens once — the same seal again answers `return_opened` with
 * `duplicate: true`, another seal `return_in_progress`; a proof sent while the
 * return is decided or open is `return_in_progress`, after the held-proof
 * answer — and « Un souci ? » opens THAT order's one window
 * on the bounds custody-spine `recordDoorRefusal` states (not delivered, with
 * the courier, no refusal or return under way, no window already open —
 * an accepted inspection does not close it). RETOUR-CHANGEMENT-AVIS (canon
 * 3.21.0): « Elle a changé d'avis » on one article is custody-spine
 * `recordDoorInspection` with `buyer_risk` + `definitive` — final at once
 * (the buyer-fault `return`, attempt 1) only on an article custody was told
 * travels in a package (`change_of_mind_not_in_package` otherwise), never over
 * an open window (`ladder_already_open`); once it is, it is the article's one
 * inspection — the same choice again `inspection_already_recorded`, any other
 * `change_of_mind_recorded`, a drop `return_in_progress`, « Un souci ? »
 * `ladder_already_open` — and the return opens as the buyer-fault one. A
 * buyer-risk refusal WITHOUT `definitive` opens that order's one window, or
 * inside a window opened for her absence replaces its reason, and is refused
 * `ladder_already_open` inside any other (the app never sends it at a
 * package's door). The attempt's one inspection, once accepted or validly
 * refused, answers the same choice again as recorded (`duplicate: true`) and
 * refuses a contrary one by name (`inspection_already_accepted`,
 * `inspection_already_refused_valid`); a door act before custody holds that
 * order's arrival — the opening of a return decided at her door among them —
 * is `not_arrived`, not logged; on « Un souci ? » a prepaid
 * order refuses the money reasons (`nothing_due_at_door`), a confirmed door
 * payment every reason but her change of mind (`door_already_paid`), and an
 * inspected order the absence reasons (`buyer_was_present`) —
 * porte-verite.e2e drives these on the real Worker (a payment landing inside
 * a window is not modelled here). PICKUP-REFUS (founder « 1 »,
 * 2026-09-23): a check answered « Non » is custody-spine `verifyPickup`'s
 * RECORDED refusal — `200 {ok:true, kind:'refused'}`, the code spent, custody
 * never begins on it (`verification_not_accepted`), and the refused-course
 * fact armed for Shop+ (`refusEnlevement`) on THAT order's ledger; every
 * later check on that order, any code, any answers, answers the same recorded
 * refusal and changes nothing. What it
 * does NOT model: the wires between the two Workers — the logistics seam test
 * owns those, and custody's Worker test owns the refusal wire to Shop+.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const A = 'ord-colis-a';
const B = 'ord-colis-b';
const SEAL = 'SC-4K7M-9PQR';
const RETSEAL = 'RS-7Q2N-4KPM';
const PICKUP = 'K7M-9PQ';
const DROP = 'DROP-RENDU-COLIS';
const CLE_COURSIER = 'RTR-K7M';
const CLE_VENDEUR = 'F2N-8QW';
const TASK = 'task-colis-1';
const PORTE = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR';

type Etat = 'en_cours' | 'livree' | 'en_retour' | 'retournee';

interface CourseState {
  status: 'active_unacknowledged' | 'acknowledged';
  paymentMode: string;
  etats: Record<string, Etat>;
  codeRetour: string | null;
  codeRetourFournisseur: string | null;
  closed: boolean;
  /** The stop logistics names, when a walk derives it from its world (logistics'
   *  `deriveManifest` names the door once ANY article of the bag is held). */
  etape?: () => 'ramassage' | 'livraison';
}

/** Logistics, as `/rider/moi` carries a package course (logistics-do `colisVue`). */
function logistics(state: CourseState): Route {
  return (path) => {
    if (path === '/rider/moi') {
      return moi({
        riderId: 'rider-colis',
        ...(state.codeRetour !== null
          ? { manifeste: etapeDuSac(Object.values(state.etats)) }
          : state.etape !== undefined
            ? { manifeste: { etape: state.etape() } }
            : {}),
        assignment: state.closed ? null : affectation({
          assignmentId: 'as-colis-1',
          taskId: TASK,
          orderId: A,
          status: state.status,
          // The Worker's rule (certified in logistics' prise-en-charge test): nothing
          // to say or present at the stall before he accepts the course.
          codeRamassage: state.status === 'acknowledged' ? 'ABC-DEF' : null,
          // The supplier confirms the stall code he is given once he accepted (logistics' rule).
          ramassageConfirmeAt: state.status === 'acknowledged' ? '2026-09-23T08:00:00.000Z' : null,
          codeVerification: state.status === 'acknowledged' ? PICKUP : null,
          codeScelle: state.status === 'acknowledged' ? SEAL : null,
          codeScelleRetour: state.status === 'acknowledged' ? RETSEAL : null,
          paymentMode: state.paymentMode,
          codeRetour: state.codeRetour,
          retourConfirmeAt: state.codeRetourFournisseur === null ? null : '2026-09-23T10:00:00.000Z',
          codeRetourFournisseur: state.codeRetourFournisseur,
          chaine: { taskId: TASK, packageId: `pkg-${A}` },
          colis: {
            packageId: 'col-rendu-1',
            articles: [
              { orderId: A, libelle: 'Le pagne wax', chaine: { taskId: TASK, packageId: `pkg-${A}` }, etat: state.etats[A] },
              { orderId: B, libelle: 'Les sandales', chaine: { taskId: TASK, packageId: `pkg-${B}` }, etat: state.etats[B] },
            ],
          },
        }),
      });
    }
    if (path === '/rider/assignment/ack') {
      state.status = 'acknowledged';
      return accepte();
    }
    return null;
  };
}

interface Ledger {
  pickupUsed: boolean;
  /** The check was ACCEPTED — the only verification custody can begin on. */
  verified: boolean;
  /** PICKUP-REFUS — the check was refused; the refused-course fact is armed for Shop+. */
  refusEnlevement: boolean;
  sealed: boolean;
  evidence: boolean;
  inspection: 'accepted' | 'valid_rejection' | 'changement_avis' | 'buyer_risk' | null;
  faute: 'seller' | 'sera' | null;
  /** The order was cancelled after the seal: the custody router refuses her
   *  door acts on it by name (`order_cancelled`), before the file. */
  annulee?: boolean;
  /** Custody holds the rider's arrival on this order's file. */
  partie: boolean;
  arrivee: boolean;
  /** RETOUR-CHANGEMENT-AVIS — custody was told at open that this article travels in a package. */
  colis: boolean;
  doorPaid: boolean;
  returnOpen: boolean;
  returned: boolean;
  delivered: boolean;
  /** The §6.4 ladder's one window on THIS order (custody-spine recordDoorRefusal). */
  ladder: string | null;
  /** An answer the TEST forces on this order's next act (a dead network). */
  panne: string | null;
  /** Wrong buyer codes since the founder's last unlock — counted per article,
   *  as custody counts them in each order's own file. */
  strikes: number;
}

/** One ledger per order, and the commands each one remembers. */
interface World {
  readonly ledgers: Record<string, Ledger>;
  readonly recorded: Map<string, { status: number; json: Record<string, unknown> }>;
}

const ledger = (): Ledger => ({
  pickupUsed: false, verified: false, refusEnlevement: false, sealed: false, partie: false, arrivee: false, evidence: false, inspection: null, faute: null,
  colis: true, doorPaid: false,
  returnOpen: false, returned: false, delivered: false, ladder: null, panne: null, strikes: 0,
});
const freshWorld = (): World => ({ ledgers: { [A]: ledger(), [B]: ledger() }, recorded: new Map() });

function custody(world: World, paymentMode: string): Route {
  return (path, body) => {
    if (!path.startsWith('/rider/')) return null;
    const orderId = String(body?.['orderId']);
    const l = world.ledgers[orderId];
    if (l === undefined) return { status: 404, json: { ok: false, reason: 'order_not_open' } };
    // A dead link on THIS order's next act — nothing reached its ledger.
    if (l.panne === path) {
      l.panne = null;
      return { status: 503, json: { ok: false, reason: 'rider_directory_unavailable' } };
    }
    // custody-service worker: a cancelled order's drop and door inspection are refused before the object.
    if (l.annulee === true && (path === '/rider/delivery/drop' || path === '/rider/door/inspection')) {
      return { status: 409, json: { ok: false, reason: 'order_cancelled' } };
    }
    // Each order is its own object: the same id on two orders is two commands.
    const key = `${orderId}|${String(body?.['command_id'])}`;
    const prior = world.recorded.get(key);
    if (prior !== undefined) return { status: prior.status, json: { ...prior.json, duplicate: true } };
    const commit = (answer: { status: number; json: Record<string, unknown> }) => {
      world.recorded.set(key, answer);
      return answer;
    };
    if (path === '/rider/verification') {
      // custody-spine `verifyPickup`: a refused order answers every later check with its recorded refusal.
      if (l.refusEnlevement) return commit({ status: 200, json: { ok: true, kind: 'refused', ledgerSeq: 1, chainValid: true } });
      if (l.pickupUsed || body?.['presentedPickupCode'] !== PICKUP) return commit({ status: 409, json: { ok: false, reason: 'pickup_code_refused' } });
      l.pickupUsed = true;
      const checks = body?.['checkResults'] as Record<string, unknown> | undefined;
      if (checks === undefined || Object.values(checks).some((v) => v !== true)) {
        l.refusEnlevement = true;
        return commit({ status: 200, json: { ok: true, kind: 'refused', ledgerSeq: 1, chainValid: true } });
      }
      l.verified = true;
      return commit({ status: 200, json: { ok: true, kind: 'accepted', ledgerSeq: 1, chainValid: true } });
    }
    if (path === '/rider/custody/begin') {
      if (!l.verified) return commit({ status: 409, json: { ok: false, reason: 'verification_not_accepted' } });
      if (body?.['custodySealId'] !== SEAL) return commit({ status: 409, json: { ok: false, reason: 'seal_missing_or_mismatched' } });
      l.sealed = true;
      return commit(scelle({ taskId: TASK, packageId: `pkg-${orderId}` }));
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
      (path === '/rider/return/open' && !l.returnOpen && (l.inspection === 'valid_rejection' || l.inspection === 'changement_avis'));
    if (porte && !l.arrivee) return { status: 409, json: { ok: false, reason: 'not_arrived' } };
    if (path === '/rider/delivery/evidence') {
      if (l.evidence) return commit({ status: 409, json: { ok: false, reason: 'evidence_already_submitted' } });
      // A parcel going home takes no delivery proof; a proof already held answers as held, first.
      if (l.inspection === 'valid_rejection' || l.inspection === 'changement_avis' || l.returnOpen) {
        return commit({ status: 409, json: { ok: false, reason: 'return_in_progress' } });
      }
      const bundle = body?.['bundle'] as Record<string, unknown> | undefined;
      if (bundle?.['taskId'] !== TASK || bundle?.['packageId'] !== `pkg-${orderId}` || bundle?.['custodySealId'] !== SEAL) {
        return commit({ status: 409, json: { ok: false, reason: 'evidence_chain_mismatch' } });
      }
      l.evidence = true;
      return commit({ status: 200, json: { ok: true, status: 'evidence_recorded' } });
    }
    if (path === '/rider/door/inspection') {
      const definitif = body?.['definitive'] === true && body?.['buyerAccepts'] === false && body?.['refusalColumn'] === 'buyer_risk';
      const choix = body?.['buyerAccepts'] === true ? 'accepted' : body?.['refusalColumn'] === 'valid' ? 'valid_rejection' : 'buyer_risk';
      // The attempt's one inspection: the same choice again answers what was
      // recorded, a contrary one is refused by the name of what was recorded.
      if (l.inspection === 'accepted') {
        return commit(choix === 'accepted'
          ? { status: 200, json: { ok: true, kind: 'accepted', duplicate: true } }
          : { status: 409, json: { ok: false, reason: 'inspection_already_accepted' } });
      }
      if (l.inspection === 'valid_rejection') {
        return commit(choix === 'valid_rejection'
          ? { status: 200, json: { ok: true, kind: 'valid_rejection', faultClass: l.faute, duplicate: true } }
          : { status: 409, json: { ok: false, reason: 'inspection_already_refused_valid' } });
      }
      if (l.inspection === 'buyer_risk') {
        return commit(choix === 'buyer_risk'
          ? { status: 200, json: { ok: true, kind: 'invalid_rejection', ladder: { ok: true, outcome: issue({ taskId: TASK, orderId, family: 'retry', reasonCode: 'change_of_mind', faultClass: 'buyer', number: 1, windowExpiresAt: '2026-09-23T12:00:00.000Z' }) }, duplicate: true } }
          : { status: 409, json: { ok: false, reason: 'inspection_already_refused_buyer_risk' } });
      }
      if (l.returnOpen) return commit({ status: 409, json: { ok: false, reason: 'return_in_progress' } });
      if (l.inspection === 'changement_avis') {
        return commit({ status: 409, json: { ok: false, reason: definitif ? 'inspection_already_recorded' : 'change_of_mind_recorded' } });
      }
      if (body?.['buyerAccepts'] === true) {
        l.inspection = 'accepted';
        return commit({ status: 200, json: { ok: true, kind: 'accepted' } });
      }
      if (body?.['refusalColumn'] === 'buyer_risk' && body?.['definitive'] === true) {
        if (!l.colis) return commit({ status: 409, json: { ok: false, reason: 'change_of_mind_not_in_package' } });
        if (l.ladder !== null) return commit({ status: 409, json: { ok: false, reason: 'ladder_already_open' } });
        l.inspection = 'changement_avis';
        l.ladder = 'change_of_mind';
        return commit({
          status: 200,
          json: { ok: true, kind: 'invalid_rejection', ladder: { ok: true, outcome: issue({ taskId: TASK, orderId, family: 'return', reasonCode: 'change_of_mind', faultClass: 'buyer', number: 1, at: '2026-09-23T11:00:00.000Z' }) } },
        });
      }
      if (body?.['refusalColumn'] === 'buyer_risk') {
        // Inside a window opened for her absence her refusal replaces its
        // reason; inside any other there is no second window.
        if (l.ladder !== null && l.ladder !== 'honest_absence' && l.ladder !== 'unusable_location') {
          return commit({ status: 409, json: { ok: false, reason: 'ladder_already_open' } });
        }
        l.ladder = 'change_of_mind';
        l.inspection = 'buyer_risk';
        return commit({
          status: 200,
          json: { ok: true, kind: 'invalid_rejection', ladder: { ok: true, outcome: issue({ taskId: TASK, orderId, family: 'retry', reasonCode: 'change_of_mind', faultClass: 'buyer', number: 1, windowExpiresAt: '2026-09-23T12:00:00.000Z' }) } },
        });
      }
      if (body?.['refusalColumn'] !== 'valid') return commit({ status: 409, json: { ok: false, reason: 'refusal_column_missing' } });
      l.inspection = 'valid_rejection';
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
      if (l.inspection !== 'valid_rejection' && l.inspection !== 'changement_avis') return commit({ status: 409, json: { ok: false, reason: 'no_valid_rejection' } });
      if (body?.['returnSealId'] !== RETSEAL) return commit({ status: 409, json: { ok: false, reason: 'return_seal_refused' } });
      l.returnOpen = true;
      return commit({ status: 200, json: { ok: true, kind: 'return_opened' } });
    }
    if (path === '/rider/delivery/drop') {
      // The custody route: a locked, undelivered file refuses every fresh try
      // before the spine sees it, and writes nothing (no commit).
      if (!l.delivered && l.strikes >= 5) return { status: 409, json: { ok: false, reason: 'drop_code_locked' } };
      if (l.inspection === 'valid_rejection' || l.inspection === 'changement_avis' || l.returnOpen) return commit({ status: 409, json: { ok: false, reason: 'return_in_progress' } });
      if (paymentMode === PORTE && l.inspection !== 'accepted') return commit({ status: 409, json: { ok: false, reason: 'inspection_not_accepted' } });
      if (paymentMode === PORTE && !l.doorPaid) return commit({ status: 409, json: { ok: false, reason: 'door_payment_not_confirmed' } });
      if (body?.['dropCode'] !== DROP) {
        l.strikes += 1;
        return commit({ status: 409, json: { ok: false, reason: l.strikes === 5 ? 'drop_code_locked' : 'drop_code_refused' } });
      }
      l.delivered = true;
      return commit({ status: 200, json: { ok: true, status: 'custody_with_customer' } });
    }
    if (path === '/rider/door/refusal') {
      if (l.delivered) return commit({ status: 409, json: { ok: false, reason: 'order_already_delivered' } });
      if (!l.sealed) return commit({ status: 409, json: { ok: false, reason: 'refusal_before_custody' } });
      if (l.inspection === 'valid_rejection' || l.returnOpen) return commit({ status: 409, json: { ok: false, reason: 'return_in_progress' } });
      const reason = String(body?.['reasonCode']);
      if (paymentMode !== PORTE && ['insufficient_balance', 'provider_failure'].includes(reason)) {
        return commit({ status: 409, json: { ok: false, reason: 'nothing_due_at_door' } });
      }
      if (l.doorPaid && reason !== 'change_of_mind') return commit({ status: 409, json: { ok: false, reason: 'door_already_paid' } });
      if ((l.inspection === 'accepted' || l.inspection === 'buyer_risk') && ['honest_absence', 'unusable_location'].includes(reason)) {
        return commit({ status: 409, json: { ok: false, reason: 'buyer_was_present' } });
      }
      if (l.ladder !== null) return commit({ status: 409, json: { ok: false, reason: 'ladder_already_open' } });
      l.ladder = reason;
      return commit(fenetreOuverte({ taskId: TASK, orderId, family: 'retry', reasonCode: l.ladder, faultClass: 'buyer', number: 1, windowExpiresAt: '2026-09-23T12:00:00.000Z' }));
    }
    if (path === '/rider/return/handover') {
      // The same two keys after the return closed: the handover on record, nothing logged.
      if (l.returned && body?.['sellerKey'] === CLE_VENDEUR && body?.['riderKey'] === CLE_COURSIER) {
        return { status: 200, json: { ok: true, kind: 'returned_to_supplier', duplicate: true } };
      }
      if (!l.returnOpen || l.returned) return commit({ status: 409, json: { ok: false, reason: 'return_not_open' } });
      if (body?.['sellerKey'] !== CLE_VENDEUR || body?.['riderKey'] !== CLE_COURSIER) {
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

const course = (paymentMode: string): CourseState => ({
  status: 'active_unacknowledged', paymentMode, etats: { [A]: 'en_cours', [B]: 'en_cours' },
  codeRetour: null, codeRetourFournisseur: null, closed: false,
});

type Calls = ReturnType<typeof wire>['calls'];
/** The requests one custody act made, and which order each named. */
const actes = (calls: Calls, path: string) => calls.filter((c) => c.path === path).map((c) => ({ orderId: c.body?.['orderId'], id: c.body?.['command_id'], body: c.body }));

/** How long she looked at one article, as its door inspection tells custody. */
function secondesALaPorte(w: ReturnType<typeof wire>, orderId: string): number {
  const sent = actes(w.calls, '/rider/door/inspection').filter((f) => f.orderId === orderId).at(-1)?.body;
  expect(sent, `no door inspection for ${orderId}`).toBeDefined();
  return (Date.parse(String(sent?.['completedAt'])) - Date.parse(String(sent?.['startedAt']))) / 1000;
}

async function toTheDoor(state: CourseState, world: World) {
  const w = wire([logistics(state), custody(world, state.paymentMode)]);
  const s = await mountRider();
  await s.type(CODE);
  await s.press('Me connecter');
  // One course, one bag, said on the proposal itself.
  expect(s.shows('Un colis de 2 articles'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
  await s.press('Accepter la course');
  await s.press('Oui', 2);
  await s.press('Oui', 1);
  await s.press('Oui', 0);
  await s.press('Envoyer la vérification');
  await s.press('Confirmer le départ');
  await s.press('Je suis arrivé');
  return { s, w };
}

describe('COLIS-FOURNISSEUR-1 — the rider carries one package of several orders', () => {
  it('pay at the door: every whole-bag act reaches EACH article’s ledger under its own id → she keeps the pagne and refuses the sandals → ONE code for what she kept, after its door payment → the refused one goes home on the two keys → back in service', async () => {
    const state = course(PORTE);
    const world = freshWorld();
    const { s, w } = await toTheDoor(state, world);

    // THE PICKUP, THE SEAL, THE ROAD, THE DOOR EVIDENCE — each once per
    // article, the same code and seal, each on its own ledger and its own id.
    for (const path of ['/rider/verification', '/rider/custody/begin', '/rider/transit/depart', '/rider/transit/arrive', '/rider/delivery/evidence']) {
      const faits = actes(w.calls, path);
      expect(faits.map((f) => f.orderId), path).toEqual([A, B]);
      expect(new Set(faits.map((f) => f.id)).size, `${path}: one id per article`).toBe(2);
    }
    expect(actes(w.calls, '/rider/verification').map((f) => f.body?.['presentedPickupCode'])).toEqual([PICKUP, PICKUP]);
    expect(actes(w.calls, '/rider/custody/begin').map((f) => f.body?.['custodySealId'])).toEqual([SEAL, SEAL]);
    expect(actes(w.calls, '/rider/delivery/evidence').map((f) => (f.body?.['bundle'] as Record<string, unknown>)['packageId'])).toEqual([`pkg-${A}`, `pkg-${B}`]);
    expect(world.ledgers[A]!.evidence && world.ledgers[B]!.evidence, 'both ledgers hold their door evidence').toBe(true);

    // THE DOOR, ONE ARTICLE AT A TIME — named in the rider's words.
    expect(s.shows('Montrez-lui un article à la fois.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
    expect(s.shows('Article 1 sur 2')).toBe(true);
    expect(s.shows('Le pagne wax')).toBe(true);
    expect(s.canPress('Un souci ?'), 'before any choice, the whole-bag ladder is still reachable').toBe(true);
    await s.poll(6); // two minutes on the pagne
    if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
    await s.press('La cliente le garde');
    expect(world.ledgers[A]!.inspection).toBe('accepted');
    expect(secondesALaPorte(w, A), 'the pagne: the two minutes she looked').toBeGreaterThanOrEqual(115);
    expect(secondesALaPorte(w, A)).toBeLessThanOrEqual(125);

    if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
    expect(s.shows('Article 2 sur 2'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('Les sandales')).toBe(true);
    expect(s.shows('Un souci ?'), 'one article chosen — the ladder is no longer the whole bag’s').toBe(false);
    if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
    await s.press('La cliente le refuse');
    // Why she gives it back comes first — with the return seal to write on the bag.
    expect(s.shows('Pourquoi elle le rend ?'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows(RETSEAL)).toBe(true);
    expect(actes(w.calls, '/rider/door/inspection').filter((f) => f.orderId === B), 'nothing sent before a reason').toEqual([]);
    await s.press('L’article a un problème');
    await s.press('Continuer');
    // Then the seal question.
    expect(s.shows('Le scellé Séra est-il intact ?')).toBe(true);
    await s.poll(3); // one more minute on the sandals
    await s.press('Oui, intact');
    await s.press('Enregistrer le constat');
    expect(world.ledgers[B]!.inspection, 'her refusal is on the SANDALS’ ledger').toBe('valid_rejection');
    expect(secondesALaPorte(w, B), 'the sandals: the whole time since the bag was opened').toBeGreaterThanOrEqual(175);
    expect(secondesALaPorte(w, B)).toBeLessThanOrEqual(185);
    expect(world.ledgers[B]!.returnOpen, 'and they are re-sealed for home at once').toBe(true);
    expect(world.ledgers[A]!.returnOpen, 'the pagne never went into the return bag').toBe(false);

    // ONE CODE, for what she kept — and nothing is handed over before its
    // door payment is confirmed by the provider (SE-I11), said as a wait.
    expect(s.shows('1 article à remettre.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('Les articles refusés repartent chez le vendeur, dans le sac de retour.')).toBe(true);
    if (s.canPress('Continuer la course')) await s.press('Continuer la course');
    // Pack 09: her accord is recorded; the payment is the provider's to confirm.
    expect(s.shows('Accord enregistré. Le paiement reste à confirmer.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.type(DROP);
    await s.press('Valider le code');
    expect(world.ledgers[A]!.delivered).toBe(false);
    expect(s.canPress('Valider le code'), 'the wait keeps its lever').toBe(true);
    world.ledgers[A]!.doorPaid = true; // the provider confirmed the pagne's door leg
    if (s.canPress('Continuer la course')) await s.press('Continuer la course');
    await s.type(DROP);
    await s.press('Valider le code');
    expect(world.ledgers[A]!.delivered).toBe(true);
    expect(actes(w.calls, '/rider/delivery/drop').every((f) => f.orderId === A), 'the refused sandals are never offered to her code').toBe(true);

    // The pagne is hers; the bag is not over — the way out says where next.
    // Pack R45 after her code: each article's own outcome, then the way on.
    expect(s.shows('Bilan des articles'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.texts().filter((x) => x === 'Remis' || x === 'En retour'), 'the pagne remis, the sandals going home, each its own row').toEqual(['Remis', 'En retour']);
    expect(s.shows('Livré. Merci.'), 'never « delivered » for a package that is not over').toBe(false);
    expect(s.shows('Les articles gardés sont remis. Il reste le retour chez le vendeur.')).toBe(true);
    await s.press('Continuer la course');

    // THE ROAD HOME: the rider's key arrives with logistics' word, the
    // supplier's only after he confirmed it; both hand back the sandals ONLY.
    state.etats = { [A]: 'livree', [B]: 'en_retour' };
    state.codeRetour = CLE_COURSIER;
    await s.poll();
    // Pack R56: the road home lists only what goes back, then he says he is there.
    expect(s.shows('Rendre au vendeur'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('Les sandales') && !s.shows('Le pagne'), 'only the sandals ride home').toBe(true);
    await s.press('Je suis chez le vendeur');
    expect(s.shows(CLE_COURSIER), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('Valider la remise au vendeur')).toBe(false);
    state.codeRetourFournisseur = CLE_VENDEUR;
    await s.poll();
    await s.press('Valider la remise au vendeur');
    expect(world.ledgers[B]!.returned).toBe(true);
    expect(actes(w.calls, '/rider/return/handover').map((f) => f.orderId)).toEqual([B]);
    expect(s.canPress('Revenir en service'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    // Pack R59 for a package: each article's own end, and only then « Terminée ».
    expect(s.texts()).toContain('Course terminée');
    expect(etape(s)).toBe('Étape en cours : Terminée');
    expect(s.shows("Plus aucun article de cette course n'est avec vous.")).toBe(true);
    expect(s.texts().filter((x) => x === 'Remis' || x === 'Rendu au vendeur' || x === 'En retour'), 'the pagne hers, the sandals back home').toEqual(['Remis', 'Rendu au vendeur']);
    expect(s.shows('Livré. Merci.'), 'a return is never called a delivery').toBe(false);
    expect(s.shows('Garde confirmée : vous'), 'nothing of this course is his now').toBe(false);

    // Logistics closed the course once both articles ended, and a read says so
    // before he pressed anything: the end he made stays said until he closes it.
    state.closed = true;
    await s.poll();
    expect(s.shows("En attente d'une course"), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows("Plus aucun article de cette course n'est avec vous."), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('Livré. Merci.') || s.shows('Colis rendu au vendeur.'), 'neither word is the whole package\u2019s').toBe(false);
    await s.press('Fermer');
    expect(s.shows("Plus aucun article de cette course n'est avec vous.")).toBe(false);
    expect(s.shows("En attente d'une course"), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
  }, 20_000); // the whole course in one walk — 2.4 s here, over 5 s on the shared CI runner (ci #206, attempt 2 timed out)

  it('RETOUR-CHANGEMENT-AVIS — pay at the door: she keeps the pagne and CHANGES HER MIND on the sandals: final at once, no seal question, no window — into the return bag, and ONE code for the pagne', async () => {
    const state = course(PORTE);
    const world = freshWorld();
    const { s, w } = await toTheDoor(state, world);
    if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
    await s.press('La cliente le garde');
    if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
    await s.press('La cliente le refuse');
    expect(s.shows('Pourquoi elle le rend ?'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.press('Elle a changé d’avis');
    await s.press('Enregistrer le refus');
    // HER choice on the sandals' own ledger: a buyer-risk refusal, final — the seal is not asked about.
    const avis = actes(w.calls, '/rider/door/inspection').filter((f) => f.orderId === B);
    expect(avis).toHaveLength(1);
    expect(avis[0]!.body).toMatchObject({ buyerAccepts: false, refusalColumn: 'buyer_risk', definitive: true });
    expect(s.shows('Le scellé Séra est-il intact ?')).toBe(false);
    expect(world.ledgers[B]!.inspection).toBe('changement_avis');
    // Home at once, under the return seal; no window was opened anywhere.
    expect(world.ledgers[B]!.returnOpen, 're-sealed for home at once').toBe(true);
    expect(actes(w.calls, '/rider/return/open').map((f) => [f.orderId, f.body?.['returnSealId']])).toEqual([[B, RETSEAL]]);
    expect(actes(w.calls, '/rider/door/refusal'), 'no window: her decision is final').toEqual([]);
    expect(world.ledgers[A]!.returnOpen).toBe(false);
    // She pays for the pagne alone, and her code hands it over.
    expect(s.shows('1 article à remettre.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    world.ledgers[A]!.doorPaid = true;
    if (s.canPress('Continuer la course')) await s.press('Continuer la course');
    await s.type(DROP);
    await s.press('Valider le code');
    expect(world.ledgers[A]!.delivered).toBe(true);
    expect(actes(w.calls, '/rider/delivery/drop').map((f) => f.orderId)).toEqual([A]);
    expect(s.shows('Les articles gardés sont remis. Il reste le retour chez le vendeur.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);

    // The course leaves while the sandals still ride home: it did not end on this phone.
    state.closed = true;
    await s.poll();
    expect(s.texts().length, 'the tree survived the poll').toBeGreaterThan(0);
    expect(s.shows('Il reste le retour chez le vendeur.'), `the page went: ${JSON.stringify(s.texts())}`).toBe(false);
    expect(s.shows('Livré. Merci.') || s.shows("Plus aucun article de cette course n'est avec vous."), `on screen: ${JSON.stringify(s.texts())}`).toBe(false);
    expect(s.shows('Séra a fermé cette course.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('Si vous avez encore le colis, gardez-le et appelez Séra.')).toBe(true);
  });

  it('RETOUR-CHANGEMENT-AVIS — custody cannot take it as final (a file opened before the rule): the refusal is shown, nothing moved, and the rider is not stranded', async () => {
    const state = course(PORTE);
    const world = freshWorld();
    world.ledgers[B]!.colis = false;
    const { s, w } = await toTheDoor(state, world);
    if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
    await s.press('La cliente le garde');
    if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
    await s.press('La cliente le refuse');
    await s.press('Elle a changé d’avis');
    await s.press('Enregistrer le refus');
    expect(world.ledgers[B]!.inspection).toBeNull();
    expect(world.ledgers[B]!.returnOpen).toBe(false);
    expect(actes(w.calls, '/rider/return/open')).toEqual([]);
    // Still the sandals' turn, the refusal said, both roads open.
    if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
    expect(s.shows('Article 2 sur 2'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.canPress('La cliente le garde')).toBe(true);
    expect(s.canPress('La cliente le refuse')).toBe(true);
    // Nothing reached the sandals' ledger but the refused act.
    expect(world.ledgers[B]!.ladder).toBeNull();
  });

  it('verifier BLOCKER — the phone was relaunched after her change of mind landed: the same choice again is « already recorded », and the sandals go into the return bag', async () => {
    const state = course(PORTE);
    const world = freshWorld();
    // Recorded in the phone's previous life, under a command id this one never saw.
    world.ledgers[B]!.inspection = 'changement_avis';
    world.ledgers[B]!.ladder = 'change_of_mind';
    // That life held the sandals' proof: the door's acts are offered only once every article's proof is held.
    world.ledgers[B]!.evidence = true;
    const { s, w } = await toTheDoor(state, world);
    if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
    await s.press('La cliente le garde');
    if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
    await s.press('La cliente le refuse');
    await s.press('Elle a changé d’avis');
    await s.press('Enregistrer le refus');
    expect(world.ledgers[B]!.returnOpen, 're-sealed for home on the ledger’s own word').toBe(true);
    expect(actes(w.calls, '/rider/return/open').map((f) => f.orderId)).toEqual([B]);
    expect(s.shows('1 article à remettre.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
  });

  it('« she keeps it » after her final change of mind: her refusal is said as recorded, nothing is handed over, and the one tap left puts the article in the return bag', async () => {
    const state = course(PORTE);
    const world = freshWorld();
    world.ledgers[B]!.inspection = 'changement_avis';
    world.ledgers[B]!.ladder = 'change_of_mind';
    // That life held the sandals' proof: the door's acts are offered only once every article's proof is held.
    world.ledgers[B]!.evidence = true;
    const { s, w } = await toTheDoor(state, world);
    if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
    await s.press('La cliente le garde');
    if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
    await s.press('La cliente le garde');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(world.ledgers[B]!.inspection, 'her final choice stands').toBe('changement_avis');
    if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
    expect(s.shows('Article 2 sur 2'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('Son refus est déjà noté.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('À vérifier · article actuel'), 'her refusal is on record: the sandals are not « to check »').toBe(false);
    expect(s.shows('article actuel')).toBe(true);
    expect(s.shows('Séra a refusé.'), 'a recorded choice is never told as a refusal').toBe(false);
    expect(s.canPress('La cliente le garde'), 'her choice is not asked again').toBe(false);
    await s.press('Remettre dans le sac de retour');
    expect(world.ledgers[B]!.returnOpen, `re-sealed on the ledger: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(actes(w.calls, '/rider/return/open').map((f) => [f.orderId, f.body?.['returnSealId']])).toEqual([[B, RETSEAL]]);
    expect(actes(w.calls, '/rider/delivery/drop'), 'nothing handed over yet').toEqual([]);
    expect(s.shows('1 article à remettre.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
  });

  it('⚠ verifier M4 — pay at the door, she keeps both but only the sandals are paid: her code hands over the sandals, the pagne waits, and « Un souci ? » is the way out for it alone', async () => {
    const state = course(PORTE);
    const world = freshWorld();
    const { s, w } = await toTheDoor(state, world);
    if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
    await s.press('La cliente le garde');
    if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
    await s.press('La cliente le garde');
    expect(s.shows('2 articles à remettre.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    // The ladder's door under the code card, as on the single road.
    expect(s.canPress('Un souci ?'), 'what she kept and cannot pay for must have a way out').toBe(true);
    world.ledgers[B]!.doorPaid = true; // the provider confirmed the sandals only
    if (s.canPress('Continuer la course')) await s.press('Continuer la course');
    await s.type(DROP);
    await s.press('Valider le code');
    // The pagne's wait did not keep the sandals in the bag.
    expect(actes(w.calls, '/rider/delivery/drop').map((f) => f.orderId)).toEqual([A, B]);
    expect(world.ledgers[B]!.delivered, 'the paid article crossed on its own drop').toBe(true);
    expect(world.ledgers[A]!.delivered).toBe(false);
    expect(s.shows('1 article à remettre.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.canPress('Valider le code') || s.shows('Code de remise'), 'the code card stays for the pagne').toBe(true);
    // Pack R45/R37: the sandals' hand-over stays said; the wait never says none happened.
    expect(s.shows('Remise en attente'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.texts().filter((x) => x === 'Remis' || x === 'Accord enregistré'), 'the pagne kept, the sandals remis, each its own row').toEqual(['Accord enregistré', 'Remis']);
    expect(s.shows('Aucune remise confirmée'), 'the sandals were handed over').toBe(false);
    expect(s.shows('1 article encore avec vous.'), 'the holder card counts what is still his').toBe(true);
    // « Un souci ? » → a reason: the pagne's ledger opens its window, and ONLY the pagne's.
    await s.press('Un souci ?');
    expect(s.canPress('Argent pas prêt'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.press('Argent pas prêt');
    await s.press('Enregistrer la situation');
    expect(actes(w.calls, '/rider/door/refusal').map((f) => f.orderId)).toEqual([A]);
    expect(world.ledgers[A]!.ladder).toBe('insufficient_balance');
    expect(world.ledgers[B]!.ladder, 'the delivered sandals are never on the ladder').toBeNull();
    expect(s.shows('On attend un peu'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
  });

  it('prepaid, she keeps both: one code hands over BOTH articles, each on its own ledger, and the rider is back in service', async () => {
    const state = course('FULL_PREPAY');
    const world = freshWorld();
    const { s, w } = await toTheDoor(state, world);
    if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
    await s.press('La cliente le garde');
    if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
    await s.press('La cliente le garde');
    expect(s.shows('2 articles à remettre.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    if (s.canPress('Continuer la course')) await s.press('Continuer la course');
    // Typed with a space inside, as her page writes it in two groups.
    expect(s.tree.root.findByType('TextInput' as never).props['keyboardType'], 'the number pad').toBe('number-pad');
    await s.type(`${DROP.slice(0, 4)} ${DROP.slice(4)}`);
    await s.press('Valider le code');
    expect(world.ledgers[A]!.delivered && world.ledgers[B]!.delivered).toBe(true);
    expect(actes(w.calls, '/rider/delivery/drop').map((f) => f.orderId)).toEqual([A, B]);
    expect(s.canPress('Revenir en service'), 'nothing left to carry: the ordinary way out').toBe(true);
  });

  it('prepaid, she keeps both: five wrong codes lock BOTH articles together; the screen survives with both ways out; after the founder unlocks, the right code hands over both under fresh ids', async () => {
    const state = course('FULL_PREPAY');
    const world = freshWorld();
    const { s, w } = await toTheDoor(state, world);
    if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
    await s.press('La cliente le garde');
    if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
    await s.press('La cliente le garde');
    expect(s.shows('2 articles à remettre.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    for (let i = 1; i <= 4; i += 1) {
      if (s.canPress('Continuer la course')) await s.press('Continuer la course');
      await s.type(`FAUX-${i}`);
      await s.press('Valider le code');
      expect(s.shows('Ce n\'est pas le bon code.'), `wrong try ${i}: ${JSON.stringify(s.texts())}`).toBe(true);
    }
    if (s.canPress('Continuer la course')) await s.press('Continuer la course');
    await s.type('FAUX-5');
    await s.press('Valider le code');
    expect(world.ledgers[A]!.strikes, 'one wrong gesture strikes each article once').toBe(5);
    expect(world.ledgers[B]!.strikes).toBe(5);
    expect(s.shows('Le code est bloqué.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.canPress('Valider le code'), 'the send stays reachable').toBe(true);
    expect(s.canPress('Un souci ?'), 'the way out stays reachable').toBe(true);

    if (s.canPress('Continuer la course')) await s.press('Continuer la course');
    await s.type(DROP);
    await s.press('Valider le code');
    // While locked even the right code does not reach the next step: no
    // « Livré », no way back to service, and the tree is still standing.
    expect(s.shows('Livré. Merci.'), `nothing is handed over while locked: ${JSON.stringify(s.texts())}`).toBe(false);
    expect(s.canPress('Revenir en service'), 'still at the door').toBe(false);
    expect(s.canPress('Valider le code'), 'the tree survived the tap').toBe(true);
    expect(s.shows('Le code est bloqué.')).toBe(true);

    const before = actes(w.calls, '/rider/delivery/drop').length;
    world.ledgers[A]!.strikes = 0; // the founder's console unlock reaches every article
    world.ledgers[B]!.strikes = 0;
    if (s.canPress('Continuer la course')) await s.press('Continuer la course');
    await s.type(DROP);
    await s.press('Valider le code');
    expect(world.ledgers[A]!.delivered && world.ledgers[B]!.delivered, `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    const ids = actes(w.calls, '/rider/delivery/drop').map((f) => `${String(f.orderId)}|${String(f.id)}`);
    expect(new Set(ids.slice(before)).size, 'the send after the unlock is fresh on every article').toBe(ids.slice(before).length);
    const seen = new Set(ids.slice(0, before));
    expect(ids.slice(before).some((k) => seen.has(k)), 'no locked id was reused').toBe(false);
    expect(s.shows('Livré. Merci.')).toBe(true);
  });

  it('⚠ an automatic act whose SECOND article’s ledger does not answer leaves a way out, and the retry moves nothing twice', async () => {
    const state = course('FULL_PREPAY');
    const world = freshWorld();
    // The sandals' door evidence meets a dead link the first time.
    world.ledgers[B]!.panne = '/rider/delivery/evidence';
    const { s, w } = await toTheDoor(state, world);
    expect(world.ledgers[A]!.evidence, 'the pagne’s ledger took its evidence').toBe(true);
    expect(world.ledgers[B]!.evidence, 'the sandals’ did not').toBe(false);
    // Never the door yet — the evidence arm says so, with its lever.
    expect(s.shows('Montrez-lui un article à la fois.')).toBe(false);
    expect(s.canPress('Réessayer'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    const avant = actes(w.calls, '/rider/delivery/evidence');
    await s.press('Réessayer');
    const apres = actes(w.calls, '/rider/delivery/evidence').slice(avant.length);
    // The same ids again: the pagne REPLAYS its recorded answer, the sandals land.
    expect(apres.map((f) => f.id)).toEqual(avant.map((f) => f.id));
    expect(world.ledgers[B]!.evidence).toBe(true);
    if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
    expect(s.shows('Article 1 sur 2'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
  });
});

/**
 * PICKUP-REFUS (founder « 1 », 2026-09-23: « when the rider refuses a parcel
 * at pickup (wrong item, damage), nobody tells Shop+, so the buyer isn't
 * refunded ») — one check at the stall covers the whole bag, so a « Non » is
 * every article's refusal: each order's own ledger must record it, or only
 * the first buyer is ever refunded. Written FIRST, red, before the fix: the
 * package loop used to stop at the first article that was not ACCEPTED, and a
 * recorded refusal is not an acceptance.
 */
describe('R29 on a package — Séra’s read never covers an article whose seal did not land', () => {
  it('the seal lands on the pagne, the sandals’ ledger does not answer: the read that names her door keeps « Scellé non confirmé », and « Réessayer » seals the sandals under the same ids', async () => {
    const state = course('FULL_PREPAY');
    const world = freshWorld();
    world.ledgers[B]!.panne = '/rider/custody/begin';
    state.etape = () => (world.ledgers[A]!.sealed || world.ledgers[B]!.sealed ? 'livraison' : 'ramassage');
    const w = wire([logistics(state), custody(world, state.paymentMode)]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    await s.press('Accepter la course');
    await s.press('Oui', 2);
    await s.press('Oui', 1);
    await s.press('Oui', 0);
    await s.press('Envoyer la vérification');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(world.ledgers[A]!.sealed, 'the pagne is sealed').toBe(true);
    expect(world.ledgers[B]!.sealed, 'the sandals are not').toBe(false);
    expect(s.shows('Scellé non confirmé'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);

    await s.poll();
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows('Scellé non confirmé'), `the read names the door for the pagne alone: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.canPress('Confirmer le départ'), 'the sandals would leave with no custody begun').toBe(false);
    expect(s.canPress('Réessayer'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);

    const avant = actes(w.calls, '/rider/custody/begin');
    await s.press('Réessayer');
    for (let i = 0; i < 4; i += 1) await s.settle();
    const apres = actes(w.calls, '/rider/custody/begin').slice(avant.length);
    expect(apres.map((f) => f.id), 'the same ids: the pagne replays, the sandals land').toEqual(avant.map((f) => f.id));
    expect(world.ledgers[B]!.sealed).toBe(true);
    expect(s.canPress('Confirmer le départ'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    s.unmount();
  });
});

describe('PICKUP-REFUS — the rider refuses the bag at the stall', () => {
  it('a « Non » is recorded on EVERY article’s own ledger, nothing is sealed, the screen says the seller keeps it, a second tap moves nothing, and once the course is cleared the rider is free', async () => {
    const state = course(PORTE);
    const world = freshWorld();
    const w = wire([logistics(state), custody(world, state.paymentMode)]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    await s.press('Accepter la course');
    await s.press('Oui', 2);
    await s.press('Oui', 1);
    await s.press('Non', 0);
    await s.press('Envoyer la vérification');

    const verifs = actes(w.calls, '/rider/verification');
    expect(verifs.map((f) => f.orderId), 'the refusal reaches every article, each on its own ledger').toEqual([A, B]);
    expect(new Set(verifs.map((f) => f.id)).size, 'one id per article').toBe(2);
    expect(world.ledgers[A]!.refusEnlevement && world.ledgers[B]!.refusEnlevement, 'both buyers’ orders hold the refusal').toBe(true);
    expect(actes(w.calls, '/rider/custody/begin'), 'nothing is sealed over refused goods').toEqual([]);
    expect(world.ledgers[A]!.sealed || world.ledgers[B]!.sealed).toBe(false);
    expect(s.shows('Colis refusé. Le fournisseur garde le colis.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.canPress('Confirmer le départ'), 'no road over a refused bag').toBe(false);

    // R26 « Colis non conforme » (pack: « Retour au service », then SOS): no
    // way back to questions every ledger already answered — nothing moves.
    expect(s.shows('Colis non conforme'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.canPress('Retour à la course'), 'no second check over a recorded refusal').toBe(false);
    expect(s.canPress('Envoyer la vérification')).toBe(false);
    expect(actes(w.calls, '/rider/verification')).toHaveLength(2);

    // The founder clears the course from his console: the rider is free.
    state.closed = true;
    await s.poll();
    expect(s.shows("En attente d'une course"), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
  });

  /** Verifier MAJOR 1 — the dead link on the second article, then a retry that is NOT the same attempt. */
  async function refusedWithBDown() {
    const state = course(PORTE);
    const world = freshWorld();
    const w = wire([logistics(state), custody(world, state.paymentMode)]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    await s.press('Accepter la course');
    await s.press('Oui', 2);
    await s.press('Oui', 1);
    await s.press('Non', 0);
    world.ledgers[B]!.panne = '/rider/verification';
    await s.press('Envoyer la vérification');
    expect(world.ledgers[A]!.refusEnlevement, 'the pagne holds the refusal').toBe(true);
    expect(world.ledgers[B]!.pickupUsed, 'the sandals were never reached').toBe(false);
    // R25: not recorded; his answers wait behind « Retour à la course ».
    expect(s.shows('Vérification non enregistrée'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.press('Retour à la course');
    return { s, w, world };
  }

  it('verifier MAJOR 1 — the second article’s link drops: his answers stay as sent, and the same send reaches it and records the refusal too', async () => {
    const { s, w, world } = await refusedWithBDown();
    await s.press('Envoyer la vérification');
    expect(world.ledgers[B]!.refusEnlevement, 'the sandals now hold the refusal: her refund can open').toBe(true);
    const ids = actes(w.calls, '/rider/verification').map((f) => f.id);
    // Séra R4 (pack R25: reconcile before retrying an unknown answer): the
    // same attempt, one id per article — the pagne replays its refusal.
    expect(ids, 'three sends: two, then the sandals again').toHaveLength(4);
    expect(new Set(ids).size, `the same attempt, one id per article: ${JSON.stringify(ids)}`).toBe(2);
    expect(actes(w.calls, '/rider/custody/begin')).toEqual([]);
    expect(s.shows('Colis refusé. Le fournisseur garde le colis.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
  });

  it('verifier MAJOR 1 — answers can never be flipped to « all good » over a bag whose refusal may have landed: the sandals only ever hear the refusal', async () => {
    const { s, w, world } = await refusedWithBDown();
    expect(s.canPress('Oui'), 'his answers are kept as sent while Séra’s answer is unknown').toBe(false);
    expect(s.canPress('Non')).toBe(false);
    expect(s.shows('Vos réponses sont gardées.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.press('Envoyer la vérification');
    const versB = w.calls.filter((c) => c.path === '/rider/verification' && c.body?.['orderId'] === B);
    expect(versB, 'the dropped send, then the same one again').toHaveLength(2);
    expect(versB.every((c) => Object.values((c.body?.['checkResults'] ?? {}) as Record<string, unknown>).includes(false)), 'never an « all good » check').toBe(true);
    expect(world.ledgers[B]!.refusEnlevement).toBe(true);
    expect(world.ledgers[A]!.sealed || world.ledgers[B]!.sealed).toBe(false);
  });
});

/**
 * ═══ Séra R4 phase 6 — the package's door, pack R40 / R44 / R45 ═══
 *
 * One physical package, each article its own outcome: the list before the
 * first article is shown, one article at a time with the ones before it
 * read only, and the outcomes before her code — and again after it while
 * part of the package still rides home. Turning these pages sends nothing;
 * « Accord enregistré » is never « Remis ».
 */
const etape = (s: Awaited<ReturnType<typeof mountRider>>): string | null => {
  const n = s.tree.root.findAll((x) => typeof x.props['accessibilityLabel'] === 'string' && String(x.props['accessibilityLabel']).startsWith('Étape en cours :'));
  return n.length === 0 ? null : String(n[0]!.props['accessibilityLabel']);
};
const champs = (s: Awaited<ReturnType<typeof mountRider>>): number => s.tree.root.findAllByType('TextInput' as never).length;
const ecran = (s: Awaited<ReturnType<typeof mountRider>>): string => JSON.stringify(s.texts());
/** The phone's network, switched off and on (the same double the app reads). */
let reseau: typeof import('./doubles/expo-network');
/** The app closed and opened again on the same phone: the rider signs in, the worlds are unchanged. */
async function relance(s: Awaited<ReturnType<typeof mountRider>>, state: CourseState, world: World) {
  s.unmount();
  const w = wire([logistics(state), custody(world, state.paymentMode)]);
  const s2 = await mountRider();
  await s2.type(CODE);
  await s2.press('Me connecter');
  return { s: s2, w };
}

describe('Séra R4 phase 6 — « Articles du colis », « Article n sur m », « Bilan des articles »', () => {
  beforeEach(async () => {
    reseau = await import('./doubles/expo-network');
  });

  it('R44 on a relaunched phone after a refusal: straight to the article still to show, the refused one read only — the list is for a door where nothing is decided yet', async () => {
    const state = course('FULL_PREPAY');
    const world = freshWorld();
    const first = await toTheDoor(state, world);
    await first.s.press('Vérifier le premier article');
    await first.s.press('La cliente le refuse');
    await first.s.press('Elle a changé d’avis');
    await first.s.press('Enregistrer le refus');
    expect(world.ledgers[A]!.returnOpen, ecran(first.s)).toBe(true);
    state.etats = { [A]: 'en_retour', [B]: 'en_cours' }; // logistics heard custody's return
    const { s } = await relance(first.s, state, world);
    if (s.canPress('Je suis arrivé')) await s.press('Je suis arrivé');
    expect(s.shows('Article 2 sur 2'), ecran(s)).toBe(true);
    expect(s.shows('Articles du colis'), 'no list once an article is decided').toBe(false);
    expect(s.shows('Le pagne wax : En retour'), ecran(s)).toBe(true);
    expect(s.canPress('La cliente le garde') && s.canPress('La cliente le refuse')).toBe(true);
  });

  it('R40 then R44: the list of what the package holds, nothing sent to turn it, then the first article alone with the parcel still his', async () => {
    const state = course('FULL_PREPAY');
    const world = freshWorld();
    const { s, w } = await toTheDoor(state, world);
    expect(s.shows('Articles du colis'), ecran(s)).toBe(true);
    expect(etape(s)).toBe('Étape en cours : Remise');
    expect(s.shows('Garde confirmée : vous')).toBe(true);
    expect(s.shows('Un colis de 2 articles')).toBe(true);
    expect(s.shows('Le pagne wax') && s.shows('Les sandales')).toBe(true);
    expect(s.texts().filter((x) => x === 'À vérifier'), 'each article its own row').toHaveLength(2);
    expect(s.shows('2 articles à vérifier.')).toBe(true);
    expect(s.canPress('Un souci ?'), 'the whole bag’s ladder, before anything is chosen').toBe(true);
    expect(s.canPress('La cliente le garde'), 'no article is decided from the list').toBe(false);
    const avant = w.calls.length;
    await s.press('Vérifier le premier article');
    expect(w.calls.length, 'turning the page sends nothing').toBe(avant);

    expect(s.shows('Article 1 sur 2'), ecran(s)).toBe(true);
    expect(s.shows('Le pagne wax')).toBe(true);
    expect(s.shows('À vérifier · article actuel')).toBe(true);
    expect(s.shows('Les sandales'), 'one article at a time').toBe(false);
    expect(s.canPress('La cliente le garde') && s.canPress('La cliente le refuse')).toBe(true);
    expect(s.canPress('Un souci ?')).toBe(true);
    expect(etape(s)).toBe('Étape en cours : Remise');
    expect(s.shows('Garde confirmée : vous') && s.shows('Un colis de 2 articles'), 'the parcel is still his').toBe(true);
  });

  it('R44: the second article says the first one’s outcome read only, and an accord is never « remis »', async () => {
    const state = course('FULL_PREPAY');
    const world = freshWorld();
    const { s } = await toTheDoor(state, world);
    await s.press('Vérifier le premier article');
    await s.press('La cliente le garde');
    expect(world.ledgers[A]!.inspection).toBe('accepted');
    expect(s.shows('Article 2 sur 2'), ecran(s)).toBe(true);
    expect(s.shows('Les sandales')).toBe(true);
    expect(s.shows('Le pagne wax : Accord enregistré'), ecran(s)).toBe(true);
    expect(s.shows('Un accord enregistré ne veut pas dire remis.')).toBe(true);
    expect(s.texts().some((x) => x === 'Remis' || x.endsWith(' : Remis')), 'nothing is handed over yet').toBe(false);
    expect(s.canPress('La cliente le garde')).toBe(true);
  });

  it('one article cancelled after the seal: it is set aside (« Commande annulée »), the other article is still shown to her, and her code hands over only what she kept', async () => {
    const state = course('FULL_PREPAY');
    const world = freshWorld();
    world.ledgers[A]!.annulee = true;
    const { s, w } = await toTheDoor(state, world);
    await s.press('Vérifier le premier article');
    expect(s.shows('Article 1 sur 2'), ecran(s)).toBe(true);
    await s.press('La cliente le garde');
    expect(s.texts().length, 'the tree survived the refusal').toBeGreaterThan(0);
    expect(world.ledgers[A]!.inspection, 'nothing was written on the cancelled order').toBeNull();
    expect(s.shows('Article 2 sur 2'), `the next article is reached: ${ecran(s)}`).toBe(true);
    expect(s.shows('Les sandales'), ecran(s)).toBe(true);
    expect(s.shows('Le pagne wax : Commande annulée, gardez-le'), ecran(s)).toBe(true);
    expect(s.canPress('La cliente le garde'), ecran(s)).toBe(true);
    await s.press('La cliente le garde');
    expect(s.shows('Bilan des articles'), ecran(s)).toBe(true);
    expect(s.texts().includes('Commande annulée, gardez-le'), ecran(s)).toBe(true);
    expect(s.shows('1 article à remettre.'), ecran(s)).toBe(true);
    await s.press('Continuer la course');
    await s.type(DROP);
    await s.press('Valider le code');
    const remises = w.calls.filter((c) => c.path === '/rider/delivery/drop').map((c) => c.body?.['orderId']);
    expect(remises, 'her code goes to the kept article only').toEqual([B]);
    expect(world.ledgers[B]!.delivered, ecran(s)).toBe(true);
    expect(world.ledgers[A]!.delivered).toBe(false);
    expect(s.texts().includes('Commande annulée, gardez-le'), `the cancelled one is still his: ${ecran(s)}`).toBe(true);
    expect(etape(s), 'the cancelled article is not finished').not.toBe('Étape en cours : Terminée');
    expect(s.shows('Il reste le retour chez le vendeur'), `no return was decided: ${ecran(s)}`).toBe(false);
    await s.press('Continuer la course');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(s.shows('Tout est remis.'), `the cancelled article is not handed over: ${ecran(s)}`).toBe(false);
    expect(s.texts().includes('Commande annulée, gardez-le'), ecran(s)).toBe(true);
    expect(s.shows('Séra vous dira où le porter.'), ecran(s)).toBe(true);
    const avant = w.calls.length;
    expect(s.canPress('Actualiser'), ecran(s)).toBe(true);
    await s.press('Actualiser');
    expect(w.calls.slice(avant).map((c) => c.path), 'the one way on reads Séra again and sends no act').toEqual(['/rider/moi']);
  });

  it('one article cancelled after the seal, the other handed over, and the course leaves: never told as delivered; he keeps what he holds and calls Séra', async () => {
    const state = course('FULL_PREPAY');
    const world = freshWorld();
    world.ledgers[A]!.annulee = true;
    const { s } = await toTheDoor(state, world);
    await s.press('Vérifier le premier article');
    await s.press('La cliente le garde');
    await s.press('La cliente le garde');
    await s.press('Continuer la course');
    await s.type(DROP);
    await s.press('Valider le code');
    expect(world.ledgers[B]!.delivered, ecran(s)).toBe(true);
    expect(s.texts().includes('Commande annulée, gardez-le'), ecran(s)).toBe(true);

    state.closed = true;
    await s.poll();
    expect(s.texts().length, 'the tree survived the poll').toBeGreaterThan(0);
    expect(s.shows("En attente d'une course"), ecran(s)).toBe(true);
    expect(s.shows('Livré. Merci.') || s.shows("Plus aucun article de cette course n'est avec vous."), `the pagne is still his: ${ecran(s)}`).toBe(false);
    expect(s.shows('Séra a fermé cette course.'), ecran(s)).toBe(true);
    expect(s.shows('Si vous avez encore le colis, gardez-le et appelez Séra.'), ecran(s)).toBe(true);
    await s.press('Fermer');
    expect(s.shows('Séra a fermé cette course.'), 'the card closed').toBe(false);
  });

  it('R45 before her code: each article’s outcome, what is left to hand over, no field until « Continuer la course », which sends nothing; then her code hands both over', async () => {
    const state = course('FULL_PREPAY');
    const world = freshWorld();
    const { s, w } = await toTheDoor(state, world);
    await s.press('Vérifier le premier article');
    await s.press('La cliente le garde');
    await s.press('La cliente le garde');
    expect(s.shows('Bilan des articles'), ecran(s)).toBe(true);
    expect(s.texts().filter((x) => x === 'Accord enregistré'), 'each article its own outcome').toHaveLength(2);
    expect(s.shows('2 articles à remettre.')).toBe(true);
    expect(champs(s), 'her code comes after the outcomes').toBe(0);
    expect(s.canPress('Un souci ?'), 'what she kept keeps its way out').toBe(true);
    const avant = w.calls.length;
    await s.press('Continuer la course');
    expect(w.calls.length, 'turning the page sends nothing').toBe(avant);
    expect(s.shows('Code de la cliente'), ecran(s)).toBe(true);
    expect(s.shows('Code de remise')).toBe(true);
    expect(s.shows('Le colis est remis seulement quand Séra confirme.')).toBe(true);
    expect(champs(s)).toBe(1);
    await s.type(DROP);
    await s.press('Valider le code');
    expect(world.ledgers[A]!.delivered && world.ledgers[B]!.delivered, 'each on its own ledger').toBe(true);
    expect(s.shows('Remise confirmée'), ecran(s)).toBe(true);
    expect(etape(s), 'every article handed over: the course is finished').toBe('Étape en cours : Terminée');
    expect(s.texts().filter((x) => x === 'Remis'), 'R43: each article handed over, on its own row').toHaveLength(2);
    expect(s.shows('La course se ferme dans un instant.'), 'no timing Séra never gave').toBe(false);
    // The way out reads Séra: with no network it says so, never nothing.
    await act(async () => reseau.__couper());
    await s.press('Revenir en service');
    expect(s.shows('Pas de réseau. Actualisez quand le réseau revient.'), ecran(s)).toBe(true);
    await act(async () => reseau.__retablir());
  });

  it('R45 after her code while one article rides home: « Remis » and « En retour », never « Terminée », and « Continuer la course » leads to the road home', async () => {
    const state = course(PORTE);
    const world = freshWorld();
    const { s } = await toTheDoor(state, world);
    await s.press('Vérifier le premier article');
    await s.press('La cliente le garde');
    await s.press('La cliente le refuse');
    await s.press('Elle a changé d’avis');
    await s.press('Enregistrer le refus');
    expect(world.ledgers[B]!.returnOpen, ecran(s)).toBe(true);
    expect(s.shows('Bilan des articles'), ecran(s)).toBe(true);
    expect(s.texts().filter((x) => x === 'Accord enregistré' || x === 'En retour')).toEqual(['Accord enregistré', 'En retour']);
    await s.press('Continuer la course');
    world.ledgers[A]!.doorPaid = true;
    await s.type(DROP);
    await s.press('Valider le code');
    expect(world.ledgers[A]!.delivered).toBe(true);
    expect(s.shows('Bilan des articles'), ecran(s)).toBe(true);
    expect(s.shows('Séra a confirmé la remise.')).toBe(true);
    // Séra's answer says remis before the session's next read does.
    expect(state.etats[A], 'the session has not caught up yet').toBe('en_cours');
    expect(s.texts().filter((x) => x === 'Remis' || x === 'En retour' || x === 'Accord enregistré'), 'each article its own row').toEqual(['Remis', 'En retour']);
    expect(etape(s), 'part of the package still rides home').toBe('Étape en cours : Remise');
    expect(s.shows('Garde confirmée : vous'), 'the sandals are still his').toBe(true);
    expect(champs(s)).toBe(0);
    expect(s.shows('1 article encore avec vous.'), 'the holder card counts the sandals only').toBe(true);
    await s.press('Continuer la course');
    expect(s.shows('Bilan des articles')).toBe(false);
    // The road home: the rider's return key arrives with logistics' word.
    state.etats = { [A]: 'livree', [B]: 'en_retour' };
    state.codeRetour = CLE_COURSIER;
    await s.poll();
    await s.press('Je suis chez le vendeur');
    expect(s.shows(CLE_COURSIER), ecran(s)).toBe(true);
  });

  it('a package whose door payment is not cleared: « Remise en attente » with the field kept; once she has paid, her code typed again hands it over', async () => {
    const state = course(PORTE);
    const world = freshWorld();
    const { s, w } = await toTheDoor(state, world);
    await s.press('Vérifier le premier article');
    await s.press('La cliente le garde');
    await s.press('La cliente le garde');
    await s.press('Continuer la course');
    await s.type(DROP);
    await s.press('Valider le code');
    expect(s.shows('Remise en attente'), ecran(s)).toBe(true);
    expect(s.shows("Séra n'a pas encore autorisé la remise. Gardez le colis avec vous.")).toBe(true);
    expect(s.shows('La cliente paie sur sa page de commande. Ensuite, entrez de nouveau son code.')).toBe(true);
    expect(champs(s), 'the field stays for her code').toBe(1);
    expect(s.texts(), 'pack 05: the amount is said to be unknown, never guessed').toContain('Montant indisponible');
    expect(s.shows("Le paiement n'est pas encore confirmé"), 'the notice says Séra\'s refusal, once').toBe(false);
    expect(world.ledgers[A]!.delivered || world.ledgers[B]!.delivered).toBe(false);
    const envoyes = actes(w.calls, '/rider/delivery/drop').length;
    await act(async () => reseau.__couper());
    await s.type(DROP);
    await s.press('Valider le code');
    expect(actes(w.calls, '/rider/delivery/drop'), 'nothing leaves a phone with no network').toHaveLength(envoyes);
    expect(s.shows('Remise en attente'), `the wait holds: ${ecran(s)}`).toBe(true);
    expect(s.shows('Pas de réseau.'), 'no network is said on the wait').toBe(true);
    expect(champs(s)).toBe(1);
    await act(async () => reseau.__retablir());
    world.ledgers[A]!.doorPaid = true;
    world.ledgers[B]!.doorPaid = true;
    await s.type(DROP);
    await s.press('Valider le code');
    expect(world.ledgers[A]!.delivered && world.ledgers[B]!.delivered, ecran(s)).toBe(true);
    const ids = actes(w.calls, '/rider/delivery/drop').map((f) => f.id);
    expect(new Set(ids).size, 'the retry after the wait is a new act').toBe(ids.length);
  });
});

/**
 * ═══ Séra R4 phase 7 — an article she gives back, pack R47 / R48 ═══
 *
 * Why she gives it back is picked, then recorded: her change of mind at once
 * (final on a package's article, no window), a problem only once the Séra
 * seal is described on its own page. « Retour » on each page sends nothing.
 */
describe('Séra R4 phase 7 — « Refus d\'un article », « Problème avec le produit »', () => {
  it('R47 then R48: the article named, the reason picked then recorded; a problem asks the seal first; « Retour » sends nothing; a change of mind is recorded on « Enregistrer le refus »', async () => {
    const state = course(PORTE);
    const world = freshWorld();
    const { s, w } = await toTheDoor(state, world);
    if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
    await s.press('La cliente le refuse');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(s.texts(), ecran(s)).toContain("Refus d'un article");
    expect(etape(s)).toBe('Étape en cours : Remise');
    expect(s.texts(), 'the parcel is still his').toContain('Garde confirmée : vous');
    expect(s.texts()).toContain('Le pagne wax');
    expect(s.shows(RETSEAL), 'the return seal to write on the bag').toBe(true);
    expect(s.shows('Un souci ?'), 'one problem at a time').toBe(false);
    expect(s.canPress('Enregistrer le refus'), 'nothing picked yet').toBe(false);

    await s.press('L’article a un problème');
    expect(s.canPress('Continuer'), `a problem is not recorded here: ${ecran(s)}`).toBe(true);
    expect(s.shows('Enregistrer le refus')).toBe(false);
    expect(actes(w.calls, '/rider/door/inspection'), 'picking is not recording').toEqual([]);
    await s.press('Continuer');
    expect(s.texts(), ecran(s)).toContain('Problème avec le produit');
    expect(s.texts()).toContain('Le pagne wax');
    expect(s.shows('Le scellé Séra est-il intact ?')).toBe(true);
    expect(s.canPress('Enregistrer le constat'), 'nothing picked yet').toBe(false);
    await s.press('Non, abîmé');
    // Pack 02: Android Back is the page's own « Retour », one page at a time.
    expect((await s.back()).handled).toBe(true);
    expect(s.texts(), `back to why she gives it back: ${ecran(s)}`).toContain("Refus d'un article");
    expect((await s.back()).handled).toBe(true);
    expect(s.canPress('La cliente le garde'), ecran(s)).toBe(true);
    expect(actes(w.calls, '/rider/door/inspection'), '« Retour » sends nothing').toEqual([]);

    await s.press('La cliente le refuse');
    // A stale « problème » would show « Continuer » instead: both are asked.
    expect(s.shows('Enregistrer le refus'), `a reopened page starts with nothing picked: ${ecran(s)}`).toBe(true);
    expect(s.canPress('Enregistrer le refus') || s.canPress('Continuer'), 'a reopened page starts with nothing picked').toBe(false);
    await s.press('L’article a un problème');
    await s.press('Continuer');
    expect(s.canPress('Enregistrer le constat'), 'the seal page starts with nothing picked').toBe(false);
    await s.press('Non, abîmé');
    await s.press('Enregistrer le constat');
    expect(actes(w.calls, '/rider/door/inspection').map((f) => [f.orderId, f.body?.['refusalColumn'], f.body?.['custodySealIntact']])).toEqual([
      [A, 'valid', false],
    ]);
    expect(world.ledgers[A]!.returnOpen, 're-sealed for home at once').toBe(true);

    // The sandals: her change of mind, recorded on the primary.
    if (s.canPress('Vérifier le premier article')) await s.press('Vérifier le premier article');
    expect(s.shows('Article 2 sur 2'), ecran(s)).toBe(true);
    await s.press('La cliente le refuse');
    expect(s.texts()).toContain('Les sandales');
    await s.press('Elle a changé d’avis');
    expect(actes(w.calls, '/rider/door/inspection').filter((f) => f.orderId === B)).toEqual([]);
    await s.press('Enregistrer le refus');
    const avis = actes(w.calls, '/rider/door/inspection').filter((f) => f.orderId === B);
    expect(avis.map((f) => [f.body?.['refusalColumn'], f.body?.['definitive']])).toEqual([['buyer_risk', true]]);
    expect(s.shows('Le scellé Séra est-il intact ?'), 'a change of mind asks nothing about the seal').toBe(false);
    expect(actes(w.calls, '/rider/door/refusal'), 'no window: her decision is final').toEqual([]);
  });
});
