import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route } from './rendu';
import { __resetFiles } from './doubles/expo-file-system';
import { __modeChargement } from './doubles/expo-audio';
import { freshCourse, logistiqueCourse } from './doubles/logistique-course';
import { accepte, affectation, moi, scelle, trajet } from './doubles/reponses-sera';

/**
 * ═══ RENDU-PORTE-FICHIER — the rider meets the two new locks and the door's
 * ceiling, DRIVEN ═══
 *
 * Five wrong pickup checks lock the check; five wrong return pairs lock the
 * handover; and the rider door answers « too many requests » past its
 * per-address ceiling. Each walk asks the four questions on the real screen
 * and the real ports (only `globalThis.fetch` is faked, nothing of the app is
 * stubbed): the tree survives the answer · the sentence is the true one, never
 * « Séra a refusé » or a wrong-code sentence · the primary action stays
 * present and pressable · and the same press reaches the next step once the
 * founder unlocks, or once the ceiling's minute has passed.
 *
 * ⚠ THE STAND-INS ARE NO KINDER THAN THE WORKER. Their answers are the ones
 * `services/custody-service/test/porte-fichier.e2e.test.ts` requires of the
 * real custody Worker on miniflare:
 *   · a wrong pickup check `409 {ok:false, kind:'invalid', reason:'pickup_code_refused'}`,
 *     committed under its command id; the FIFTH strike on the file answers
 *     `pickup_check_locked` and is committed too; while locked, every fresh
 *     check — the right one too — answers `409 {ok:false, reason:'pickup_check_locked'}`
 *     and writes nothing; only the founder's unlock lifts it;
 *   · the return pair the same way: a key that is armed but does not match
 *     strikes (`return_two_key_refused`), a key not armed yet does not; the
 *     fifth strike answers `return_handover_locked`; locked refuses
 *     everything and writes nothing;
 *   · once the return closed, the same two keys answer the handover on record,
 *     `200 {ok:true, kind:'returned_to_supplier', duplicate:true}`, writing
 *     nothing; other keys `409 {ok:false, reason:'return_not_open'}`; a return
 *     opens once — the same seal again answers `return_opened` with
 *     `duplicate: true`, another seal `return_in_progress` (custody-do);
 *   · past the ceiling: `429 {ok:false, reason:'too_many_requests'}`, asked
 *     before anything else, so nothing is written and the same command id
 *     is judged fresh afterwards.
 * An exact replay of a committed command id answers what was committed, with
 * `duplicate: true` — so an app that held its id through a lock would replay
 * the lock for ever, here as on the Worker.
 *
 * Its bound, like every walk here: it says nothing about appearance.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const ORDER = 'ord-porte-fichier-1';
const SEAL = 'SC-4K7M-9PQR';
const RETSEAL = 'RS-7Q2N-4KPM';
const PICKUP = 'K7M-9PQ';
const DROP = 'DROP-FICHIER-1';
const CLE_COURSIER = 'RTR-K7M';
const CLE_VENDEUR = 'F2N-8QW';
/** The seller key custody still held when the phone already showed the new one. */
const CLE_VENDEUR_ANCIENNE = 'Q4M-7XT';

type Answer = { status: number; json: Record<string, unknown> };

/** Custody's command log for one file: a committed id replays verbatim. */
function journal() {
  const recorded = new Map<string, Answer>();
  return {
    prior(body: Record<string, unknown> | null): Answer | null {
      const p = recorded.get(String(body?.['command_id'] ?? ''));
      return p === undefined ? null : { status: p.status, json: { ...p.json, duplicate: true } };
    },
    commit(body: Record<string, unknown> | null, a: Answer): Answer {
      recorded.set(String(body?.['command_id'] ?? ''), a);
      return a;
    },
  };
}

/** The road from the seal to the door, as custody-do answers it. */
function route(acc: { verified: boolean; arrived: boolean }): Route {
  return (path) => {
    if (path === '/rider/custody/begin') {
      return acc.verified
        ? scelle({ taskId: 'task-1', packageId: 'pkg-1' })
        : { status: 409, json: { ok: false, reason: 'verification_not_accepted' } };
    }
    if (path === '/rider/transit/depart') return trajet('departed');
    if (path === '/rider/transit/arrive') {
      acc.arrived = true;
      return trajet('arrived');
    }
    if (path === '/rider/delivery/evidence') {
      return acc.arrived ? { status: 200, json: { ok: true, status: 'evidence_recorded' } } : { status: 409, json: { ok: false, reason: 'not_arrived' } };
    }
    return null;
  };
}

/** The pickup check with its lock. `strikes` are the wrong checks already
 *  on this parcel's file — the count is the FILE's, not one phone's. */
function lockingPickup(opts: { armed: string; strikes: number }) {
  const log = journal();
  const acc = { verified: false, arrived: false };
  let { armed, strikes } = opts;
  const verification: Route = (path, body) => {
    if (path !== '/rider/verification') return null;
    const prior = log.prior(body);
    if (prior !== null) return prior;
    if (strikes >= 5) return { status: 409, json: { ok: false, reason: 'pickup_check_locked' } };
    if (body?.['presentedPickupCode'] === armed) {
      acc.verified = true;
      return log.commit(body, { status: 200, json: { ok: true, kind: 'accepted', ledgerSeq: 1, chainValid: true } });
    }
    strikes += 1;
    return log.commit(body, {
      status: 409,
      json: { ok: false, kind: 'invalid', reason: strikes === 5 ? 'pickup_check_locked' : 'pickup_code_refused' },
    });
  };
  return {
    routes: [verification, route(acc)],
    /** Logistics' newer arm lands on custody. */
    rearm: (code: string) => { armed = code; },
    founderUnlocks: () => { strikes = 0; },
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

describe('the pickup check locks after five wrong checks — the stall, driven', () => {
  it('the fifth wrong check says the check is locked; the screen survives and the send stays pressable; after the founder unlocks, the SAME press passes under a fresh command id and the road opens', async () => {
    const state = freshCourse();
    state.ramassageConfirmeAt = '2026-12-02T10:00:00.000Z';
    state.codeVerification = PICKUP;
    state.codeScelle = SEAL;
    // Custody still holds an older code; four wrong checks are already on the file.
    const lock = lockingPickup({ armed: 'ZZZ-OLD', strikes: 4 });
    const w = wire([logistiqueCourse(state, ORDER), ...lock.routes]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    await s.press('Accepter la course');
    await s.press('Oui', 2);
    await s.press('Oui', 1);
    await s.press('Oui', 0);

    await s.press('Envoyer la vérification');
    expect(s.texts().length, 'the tree unmounted on the lock').toBeGreaterThan(0);
    expect(s.shows('La vérification est bloquée.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('Cinq essais ont été refusés. Ne prenez pas le colis et appelez Séra. Quand Séra débloque, réessayez.')).toBe(true);
    expect(s.shows('Séra a refusé.'), 'the lock is not told as a bare refusal').toBe(false);
    expect(s.canPress('Réessayer'), 'the send stays reachable').toBe(true);
    expect(s.canPress('Confirmer le départ')).toBe(false);

    // Still locked: the same sentence, the same control.
    await s.press('Réessayer');
    expect(s.shows('La vérification est bloquée.')).toBe(true);
    expect(s.canPress('Réessayer')).toBe(true);

    lock.rearm(PICKUP);
    lock.founderUnlocks();
    await s.press('Réessayer');
    expect(s.canPress('Confirmer le départ'), `the unlock must open the road — on screen: ${JSON.stringify(s.texts())}`).toBe(true);

    // The press after the lock was a FRESH command: the held id would have
    // replayed the committed lock for ever.
    const checks = w.calls.filter((c) => c.path === '/rider/verification').map((c) => String(c.body?.['command_id']));
    expect(checks).toHaveLength(3);
    expect(new Set(checks).size, `command ids: ${JSON.stringify(checks)}`).toBe(3);
    expect(w.calls.filter((c) => c.path === '/rider/custody/begin')).toHaveLength(1);
  });
});

/**
 * The door-mode course for the return walk: the logistics session as
 * `rendu-retour.test.tsx` certifies it (keys machine-carried, the seller's
 * only after the supplier confirmed).
 */
interface RetourCourse {
  status: 'active_unacknowledged' | 'acknowledged';
  codeRetour: string | null;
  retourConfirmeAt: string | null;
  codeRetourFournisseur: string | null;
  closed: boolean;
}

function logistiqueRetour(state: RetourCourse): Route {
  return (path) => {
    if (path === '/rider/moi') {
      const acceptee = state.status === 'acknowledged';
      return moi({
        riderId: 'rider-fichier',
        assignment: state.closed ? null : affectation({
          assignmentId: 'as-fichier-1',
          taskId: 'task-1',
          orderId: ORDER,
          status: state.status,
          codeRamassage: acceptee ? 'ABC-DEF' : null,
          ramassageConfirmeAt: '2026-12-02T08:00:00.000Z',
          codeVerification: acceptee ? PICKUP : null,
          codeScelle: acceptee ? SEAL : null,
          codeScelleRetour: acceptee ? RETSEAL : null,
          paymentMode: 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR',
          codeRetour: state.codeRetour,
          retourConfirmeAt: state.retourConfirmeAt,
          codeRetourFournisseur: state.codeRetourFournisseur,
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

/** Her valid refusal at the door, the return opened, and the two-key
 *  handover with its lock. */
function lockingReturn() {
  const log = journal();
  const acc = { verified: true, arrived: false };
  const file = {
    validRejection: false,
    returnOpen: false,
    /** The seal the return was opened with. */
    returnSeal: null as string | null,
    returned: false,
    armed: null as { seller: string; rider: string } | null,
    strikes: 0,
  };
  const door: Route = (path, body) => {
    if (path === '/rider/verification') return { status: 200, json: { ok: true, kind: 'accepted', ledgerSeq: 1, chainValid: true } };
    if (path === '/rider/door/inspection') {
      const prior = log.prior(body);
      if (prior !== null) return prior;
      if (!acc.arrived) return { status: 409, json: { ok: false, reason: 'not_arrived' } };
      if (body?.['buyerAccepts'] === false && body['refusalColumn'] === 'valid') {
        file.validRejection = true;
        return log.commit(body, { status: 200, json: { ok: true, kind: 'valid_rejection', faultClass: body['custodySealIntact'] === true ? 'seller' : 'sera' } });
      }
      return log.commit(body, { status: 200, json: { ok: true, kind: 'accepted' } });
    }
    if (path === '/rider/return/open') {
      const prior = log.prior(body);
      if (prior !== null) return prior;
      // A return opens once: the same seal again is the opening on record; another seal is refused.
      if (file.returnOpen) {
        return log.commit(body, body?.['returnSealId'] === file.returnSeal
          ? { status: 200, json: { ok: true, kind: 'return_opened', duplicate: true } }
          : { status: 409, json: { ok: false, reason: 'return_in_progress' } });
      }
      if (!file.validRejection) return log.commit(body, { status: 409, json: { ok: false, reason: 'no_valid_rejection' } });
      file.returnOpen = true;
      file.returnSeal = String(body?.['returnSealId']);
      return log.commit(body, { status: 200, json: { ok: true, kind: 'return_opened' } });
    }
    if (path === '/rider/return/handover') {
      const prior = log.prior(body);
      if (prior !== null) return prior;
      // The same two keys after the return closed: the handover on record, nothing logged.
      if (file.returned && file.armed !== null && body?.['sellerKey'] === file.armed.seller && body?.['riderKey'] === file.armed.rider) {
        return { status: 200, json: { ok: true, kind: 'returned_to_supplier', duplicate: true } };
      }
      if (!file.returnOpen || file.returned) return log.commit(body, { status: 409, json: { ok: false, reason: 'return_not_open' } });
      if (file.strikes >= 5) return { status: 409, json: { ok: false, reason: 'return_handover_locked' } };
      // Not armed yet: refused, burns nothing, strikes nothing.
      if (file.armed === null) return log.commit(body, { status: 409, json: { ok: false, reason: 'return_two_key_refused' } });
      if (body?.['sellerKey'] !== file.armed.seller || body['riderKey'] !== file.armed.rider) {
        file.strikes += 1;
        return log.commit(body, { status: 409, json: { ok: false, reason: file.strikes === 5 ? 'return_handover_locked' : 'return_two_key_refused' } });
      }
      file.returned = true;
      return log.commit(body, { status: 200, json: { ok: true, kind: 'returned_to_supplier' } });
    }
    return null;
  };
  return { routes: [door, route(acc)], file, founderUnlocks: () => { file.strikes = 0; } };
}

describe('the return handover locks after five wrong pairs — the supplier\'s stall, driven', () => {
  it('four wrong pairs say the codes did not open; the fifth says the handover is locked; the screen survives and the handover stays pressable; after the founder unlocks, the same press hands the parcel back under a fresh command id', async () => {
    const state: RetourCourse = { status: 'active_unacknowledged', codeRetour: null, retourConfirmeAt: null, codeRetourFournisseur: null, closed: false };
    const lock = lockingReturn();
    const w = wire([logistiqueRetour(state), ...lock.routes]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    await s.press('Accepter la course');
    await s.press('Oui', 2);
    await s.press('Oui', 1);
    await s.press('Oui', 0);
    await s.press('Envoyer la vérification');
    await s.press('Confirmer le départ');
    await s.press('Je suis arrivé');
    // Pack R33 « Arrivée chez la cliente », then R35 on a prepaid order.
    await s.press("Continuer l'inspection");
    if (s.canPress('Continuer la remise')) await s.press('Continuer la remise');
    await s.press('La cliente refuse le colis');
    await s.press('Non, abîmé');
    await s.press('Enregistrer le constat');
    await s.press('Enregistrer le retour');
    expect(s.texts().includes('Rendre au vendeur'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);

    // Both keys on the session; custody still holds the seller's older key.
    state.codeRetour = CLE_COURSIER;
    state.retourConfirmeAt = '2026-12-02T09:30:00.000Z';
    state.codeRetourFournisseur = CLE_VENDEUR;
    lock.file.armed = { seller: CLE_VENDEUR_ANCIENNE, rider: CLE_COURSIER };
    await s.poll();
    expect(s.canPress('Valider la remise au vendeur'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);

    for (let i = 1; i <= 4; i += 1) {
      await s.press('Valider la remise au vendeur');
      expect(s.shows("Les deux codes n'ont pas ouvert."), `wrong pair ${i}: ${JSON.stringify(s.texts())}`).toBe(true);
      // Pack R58A « Retour bloqué »: the refusal by name; his read leads back.
      expect(s.texts()).toContain('Retour bloqué');
      expect(s.canPress('Valider la remise au vendeur'), 'no handover from the blocked page').toBe(false);
      await s.press('Actualiser');
    }
    await s.press('Valider la remise au vendeur');
    expect(s.texts().length, 'the tree unmounted on the lock').toBeGreaterThan(0);
    expect(s.shows('La remise est bloquée.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('Cinq essais ont été refusés. Gardez le colis et appelez Séra. Quand Séra débloque, appuyez sur « Actualiser ».')).toBe(true);
    expect(s.shows("Les deux codes n'ont pas ouvert."), 'the lock is not told as a pair that may open soon').toBe(false);
    expect(s.shows('Séra a refusé.'), 'the lock is not told as a bare refusal').toBe(false);
    await s.press('Actualiser');
    expect(s.canPress('Valider la remise au vendeur'), 'the handover stays reachable').toBe(true);

    // Still locked: the same sentence, the same way back.
    await s.press('Valider la remise au vendeur');
    expect(s.shows('La remise est bloquée.')).toBe(true);
    await s.press('Actualiser');
    expect(s.canPress('Valider la remise au vendeur')).toBe(true);

    lock.file.armed = { seller: CLE_VENDEUR, rider: CLE_COURSIER };
    lock.founderUnlocks();
    await s.press('Valider la remise au vendeur');
    expect(s.shows('Colis rendu au vendeur.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.canPress('Revenir en service')).toBe(true);

    const ids = w.calls.filter((c) => c.path === '/rider/return/handover').map((c) => String(c.body?.['command_id']));
    expect(ids).toHaveLength(7);
    expect(new Set(ids).size, `command ids: ${JSON.stringify(ids)}`).toBe(7);
  }, 20_000);

  it('the handover landed, its answer was lost and the phone was killed: on the relaunched phone the same two codes are answered as recorded — « Colis rendu au vendeur. », and the way back to service', async () => {
    const state: RetourCourse = { status: 'active_unacknowledged', codeRetour: null, retourConfirmeAt: null, codeRetourFournisseur: null, closed: false };
    const lock = lockingReturn();
    const premier = wire([logistiqueRetour(state), ...lock.routes]);
    // The ports take `fetch` when the app starts: the lost answer is set before it.
    const reel = globalThis.fetch;
    let perdue = false;
    (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit) => {
      const res = await reel(input, init);
      if (!perdue && new URL(input, 'http://sera.test').pathname === '/rider/return/handover') {
        perdue = true;
        throw new TypeError('Network request failed');
      }
      return res;
    };
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    await s.press('Accepter la course');
    await s.press('Oui', 2);
    await s.press('Oui', 1);
    await s.press('Oui', 0);
    await s.press('Envoyer la vérification');
    await s.press('Confirmer le départ');
    await s.press('Je suis arrivé');
    // Pack R33 « Arrivée chez la cliente », then R35 on a prepaid order.
    await s.press("Continuer l'inspection");
    if (s.canPress('Continuer la remise')) await s.press('Continuer la remise');
    await s.press('La cliente refuse le colis');
    await s.press('Non, abîmé');
    await s.press('Enregistrer le constat');
    await s.press('Enregistrer le retour');
    state.codeRetour = CLE_COURSIER;
    state.retourConfirmeAt = '2026-12-02T09:30:00.000Z';
    state.codeRetourFournisseur = CLE_VENDEUR;
    lock.file.armed = { seller: CLE_VENDEUR, rider: CLE_COURSIER };
    await s.poll();

    // Custody records the handover; the phone never hears back.
    await s.press('Valider la remise au vendeur');
    expect(perdue, 'the answer was lost').toBe(true);
    expect(lock.file.returned, 'custody recorded the handover').toBe(true);
    expect(s.shows('Colis rendu au vendeur.'), 'the phone never heard it').toBe(false);
    const premiereRemise = premier.calls.find((c) => c.path === '/rider/return/handover')?.body?.['command_id'];
    s.unmount();

    const w = wire([logistiqueRetour(state), ...lock.routes]);
    const s2 = await mountRider();
    await s2.type(CODE);
    await s2.press('Me connecter');
    expect(s2.texts().length, 'the tree survived the relaunch').toBeGreaterThan(0);
    expect(s2.canPress('Valider la remise au vendeur'), `on screen: ${JSON.stringify(s2.texts())}`).toBe(true);
    await s2.press('Valider la remise au vendeur');
    expect(s2.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    const remise = w.calls.find((c) => c.path === '/rider/return/handover');
    expect(remise?.body?.['command_id'], 'a relaunched phone sends under a fresh id').not.toBe(premiereRemise);
    expect(remise?.body).toMatchObject({ sellerKey: CLE_VENDEUR, riderKey: CLE_COURSIER });
    expect(s2.shows('Colis rendu au vendeur.'), `custody's recorded handover is the screen: ${JSON.stringify(s2.texts())}`).toBe(true);
    expect(s2.shows("Le retour n'est pas encore ouvert."), 'never « not open » over a return custody closed').toBe(false);
    expect(s2.canPress('Revenir en service'), 'the way back to service').toBe(true);
  });
});

describe('the rider door\'s ceiling — the buyer\'s door, driven', () => {
  it('a 429 at the drop says Séra is not answering and nothing is lost — never a refusal or a wrong code; the same press, under the SAME command id, then delivers', async () => {
    const state = freshCourse();
    state.ramassageConfirmeAt = '2026-12-02T10:00:00.000Z';
    state.codeVerification = PICKUP;
    state.codeScelle = SEAL;
    const log = journal();
    const acc = { verified: true, arrived: false };
    let plafond = true;
    const drop: Route = (path, body) => {
      if (path === '/rider/verification') return { status: 200, json: { ok: true, kind: 'accepted', ledgerSeq: 1, chainValid: true } };
      if (path !== '/rider/delivery/drop') return null;
      // The ceiling is asked first: nothing is read, nothing is written.
      if (plafond) return { status: 429, json: { ok: false, reason: 'too_many_requests' } };
      const prior = log.prior(body);
      if (prior !== null) return prior;
      return log.commit(body, { status: 200, json: { ok: true, status: 'custody_with_customer' } });
    };
    const w = wire([logistiqueCourse(state, ORDER), drop, route(acc)]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    await s.press('Accepter la course');
    await s.press('Oui', 2);
    await s.press('Oui', 1);
    await s.press('Oui', 0);
    await s.press('Envoyer la vérification');
    await s.press('Confirmer le départ');
    await s.press('Je suis arrivé');
    // Pack R33 « Arrivée chez la cliente », then R35 on a prepaid order.
    await s.press("Continuer l'inspection");
    if (s.canPress('Continuer la remise')) await s.press('Continuer la remise');
    expect(s.shows('Code de remise'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);

    await s.type(DROP);
    await s.press('Valider le code');
    expect(s.texts().length, 'the tree unmounted on the 429').toBeGreaterThan(0);
    expect(s.shows('Séra ne répond pas.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows("Réessayez dans un moment. Rien n'est perdu.")).toBe(true);
    expect(s.shows('Séra a refusé.'), 'a ceiling is not a refusal').toBe(false);
    expect(s.shows("Ce n'est pas le bon code."), 'a ceiling is not a wrong code').toBe(false);
    expect(s.shows('Le code est bloqué.')).toBe(false);
    expect(s.canPress('Valider le code'), 'the send stays reachable').toBe(true);

    // The minute passes; the same press, nothing retyped.
    plafond = false;
    await s.press('Valider le code');
    expect(s.shows('Livré. Merci.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);

    const drops = w.calls.filter((c) => c.path === '/rider/delivery/drop');
    expect(drops).toHaveLength(2);
    expect(drops[1]?.body?.['command_id'], 'the 429 wrote nothing, so the held id is the right one to send again').toBe(drops[0]?.body?.['command_id']);
    expect(drops[1]?.body?.['dropCode']).toBe(DROP);
  });
});
