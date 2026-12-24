import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { mountRider, wire, wiredEnv, type Route, type Screen } from './rendu';
// The SAME instance the app's `require('expo-audio')` shim holds (setup.ts
// captures it before any `vi.resetModules()`); a dynamic import here would be a fresh copy.
import { __enLecture, __modeChargement } from './doubles/expo-audio';
import { accepte, affectation, moi, scelle, trajet } from './doubles/reponses-sera';

/** Pack R37's way on. It presents her code again, so it says so: a read it is not. */
const RENVOYER = 'Renvoyer son code';

/**
 * ═══ SÉRA R4, PHASE 5 — THE ROAD AND THE DOOR (pack R31–R43), DRIVEN ═══
 *
 * The rider's road from « Confirmer le départ » to the hand-over, on the
 * WIRED build: the real App mounted, only `globalThis.fetch` faked and the
 * native modules doubled. Each walk answers the four questions on its screen:
 * the tree survives the tap, the primary act is present, pressable and CALLED,
 * an act that fires by itself leaves a way on when it fails, and the next
 * screen is reached.
 *
 * ⚠ THE FAKE IS CONTRACT-CERTIFIED, never kinder. custody-do commits every
 * answer it gives to a command id and replays it for that id (refusals too),
 * so a retry under the same id is answered as recorded; a door act before
 * custody holds the arrival is `not_arrived`; the drop's door gates run only
 * for the pay-at-door mode, as custody-spine guards them; a wrong code is
 * `drop_code_refused`, the fifth one `drop_code_locked`; a 503 is the door's
 * `rider_directory_unavailable`; a delivered course leaves the rider's read
 * (logistics' COURSE-LIVRÉE). Every answer is judged against the doors'
 * recordings by the harness. A lost answer is the request reaching the fake
 * and the phone hearing a network error; « offline » is the phone's own
 * network switched off, where nothing is sent. Their bound, like every double
 * here: nothing about appearance.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const ORDER = 'ord-r4-p5';
const TASK = 'task-r4-p5';
const PICKUP = 'K7M-9PQ';
const SEAL = 'SC-4K7M-9PQR';
const DROP = 'DROP-R4-P5';
const VOIX = 'media/11111111-2222-4333-8444-555555555555';
const PORTE = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR';
const PREPAYE = 'FULL_PREPAY';
const PANNE = { status: 503, json: { ok: false, reason: 'rider_directory_unavailable' } };

let reseau: typeof import('./doubles/expo-network');
beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  const disk = await import('./doubles/expo-file-system');
  disk.__resetFiles();
  reseau = await import('./doubles/expo-network');
  __modeChargement(null);
  wiredEnv();
});
afterEach(() => {
  vi.useRealTimers();
});

interface Monde {
  paymentMode: string | null;
  status: 'active_unacknowledged' | 'acknowledged';
  parti: boolean;
  arrivee: boolean;
  preuve: boolean;
  inspection: boolean;
  paye: boolean;
  livree: boolean;
  /** Wrong codes custody counted (the fifth locks the code). */
  mauvais: number;
  /** The code Shop+ armed on custody for her. */
  code: string;
  /** The next act on these paths is refused by custody with this reason. */
  refus: Map<string, string>;
  /** The next act on these paths meets the door's 503. */
  panne: Set<string>;
  recorded: Map<string, { status: number; json: Record<string, unknown> }>;
  /** Her place reached Séra with no usable landmark (only the area). */
  sansRepere: boolean;
  /** Which door visit this is (the founder fixes a 2nd passage). */
  passage: number;
}
const monde = (o: Partial<Monde> = {}): Monde => ({
  paymentMode: PREPAYE,
  status: 'active_unacknowledged',
  parti: false,
  arrivee: false,
  preuve: false,
  inspection: false,
  paye: false,
  livree: false,
  mauvais: 0,
  code: DROP,
  refus: new Map(),
  panne: new Set(),
  recorded: new Map(),
  sansRepere: false,
  passage: 1,
  ...o,
});

function logistics(m: Monde): Route {
  return (path) => {
    if (path === '/rider/moi') {
      // COURSE-LIVRÉE: custody's drop closes the course in the book.
      if (m.livree) return moi({ assignment: null });
      const acceptee = m.status === 'acknowledged';
      return moi({
        assignment: affectation({
          assignmentId: 'as-r4-p5',
          taskId: TASK,
          orderId: ORDER,
          status: m.status,
          repereAudioRef: acceptee ? VOIX : null,
          preuvePhotoRefs: [],
          codeRamassage: acceptee ? 'ABC-DEF' : null,
          ramassageConfirmeAt: '2026-12-18T09:00:00.000Z',
          codeVerification: PICKUP,
          codeScelle: SEAL,
          paymentMode: m.paymentMode,
          passage: m.passage,
          ...(m.sansRepere ? { location: { zone: 'Gounghin, Ouagadougou' } } : {}),
        }),
      });
    }
    if (path === '/rider/assignment/ack') {
      m.status = 'acknowledged';
      return accepte();
    }
    return null;
  };
}

function custody(m: Monde): Route {
  const commit = (id: string, answer: { status: number; json: Record<string, unknown> }) => {
    m.recorded.set(id, answer);
    return answer;
  };
  return (path, body) => {
    const id = String(body?.['command_id']);
    const prior = m.recorded.get(id);
    if (prior !== undefined) return { status: prior.status, json: { ...prior.json, duplicate: true } };
    if (path === '/rider/verification') return { status: 200, json: { ok: true, kind: 'accepted', ledgerSeq: 1, chainValid: true } };
    if (path === '/rider/custody/begin') return scelle({ taskId: TASK, packageId: 'pkg-r4-p5' });
    if (m.panne.has(path)) {
      m.panne.delete(path);
      return PANNE;
    }
    const raison = m.refus.get(path);
    if (raison !== undefined) {
      m.refus.delete(path);
      return { status: 409, json: { ok: false, reason: raison } };
    }
    // The road acts are answered by what custody holds: a second departure
    // or arrival, whatever its id, is « deja » (the recorded form).
    if (path === '/rider/transit/depart') {
      const deja = m.parti;
      m.parti = true;
      return trajet(deja ? 'deja' : 'departed');
    }
    if (path === '/rider/transit/arrive') {
      if (!m.parti) return { status: 409, json: { ok: false, reason: 'not_departed' } };
      const deja = m.arrivee;
      m.arrivee = true;
      return trajet(deja ? 'deja' : 'arrived');
    }
    const pasArrive = { status: 409, json: { ok: false, reason: 'not_arrived' } };
    if (path === '/rider/delivery/evidence') {
      if (!m.arrivee) return pasArrive;
      m.preuve = true;
      return commit(id, { status: 200, json: { ok: true, status: 'evidence_recorded' } });
    }
    if (path === '/rider/door/inspection') {
      if (!m.arrivee) return pasArrive;
      if (body?.['buyerAccepts'] === false && body?.['refusalColumn'] === 'valid') {
        // Her valid refusal: the seal answer names who is at fault.
        return commit(id, { status: 200, json: { ok: true, kind: 'valid_rejection', faultClass: body?.['custodySealIntact'] === true ? 'seller' : 'sera' } });
      }
      m.inspection = true;
      return commit(id, { status: 200, json: { ok: true, kind: 'accepted' } });
    }
    if (path === '/rider/delivery/drop') {
      // custody-spine's order: the pay-at-door gates first (her accord, then
      // the provider's payment), then the code — a wrong code on an unpaid
      // door is answered « payment not confirmed », never « wrong code ».
      if (m.paymentMode === PORTE) {
        if (!m.inspection) return commit(id, { status: 409, json: { ok: false, reason: 'inspection_not_accepted' } });
        if (!m.paye) return commit(id, { status: 409, json: { ok: false, reason: 'door_payment_not_confirmed' } });
      }
      if (m.mauvais >= 5) return commit(id, { status: 409, json: { ok: false, reason: 'drop_code_locked' } });
      if (body?.['dropCode'] !== m.code) {
        m.mauvais += 1;
        return commit(id, { status: 409, json: { ok: false, reason: m.mauvais >= 5 ? 'drop_code_locked' : 'drop_code_refused' } });
      }
      m.livree = true;
      return commit(id, { status: 200, json: { ok: true, status: 'custody_with_customer' } });
    }
    return null;
  };
}

/**
 * The phone's network between it and Séra, set before the mount (the ports
 * take `fetch` when the app starts): `perdre` lets the next request on a path
 * reach the door, then loses its answer; `retenir` holds the next one until
 * the walk opens it.
 */
interface Filet {
  perdre: Set<string>;
  retenir(path: string): () => void;
}
function filet(): Filet {
  const tenus = new Map<string, Promise<void>>();
  const f: Filet = {
    perdre: new Set(),
    retenir(path) {
      let ouvrir = (): void => undefined;
      tenus.set(path, new Promise<void>((r) => { ouvrir = r; }));
      return () => ouvrir();
    },
  };
  const reel = globalThis.fetch;
  (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit) => {
    const chemin = new URL(input, 'http://sera.test').pathname;
    const tenu = tenus.get(chemin);
    if (tenu !== undefined) {
      tenus.delete(chemin);
      await tenu;
    }
    const res = await reel(input, init);
    if (f.perdre.has(chemin)) {
      f.perdre.delete(chemin);
      throw new TypeError('Network request failed');
    }
    return res;
  };
  return f;
}

const ecran = (s: Screen): string => JSON.stringify(s.texts());
/** What the four-stage strip announces (its accessibility label — no appearance). */
const etape = (s: Screen): string | null => {
  const n = s.tree.root.findAll((x) => typeof x.props['accessibilityLabel'] === 'string' && String(x.props['accessibilityLabel']).startsWith('Étape en cours :'));
  return n.length === 0 ? null : String(n[0]!.props['accessibilityLabel']);
};
const appels = (w: { calls: { path: string; body: Record<string, unknown> | null }[] }, path: string) =>
  w.calls.filter((c) => c.path === path);

/** Sign in → accept → the three checks → the verification (the seal fires itself) → R30. */
async function pretAPartir(m: Monde, avant?: (f: Filet) => void) {
  const w = wire([logistics(m), custody(m)]);
  const f = filet();
  avant?.(f);
  const s = await mountRider();
  await s.type(CODE);
  await s.press('Me connecter');
  await s.press('Accepter la course');
  await s.press('Oui', 2);
  await s.press('Oui', 1);
  await s.press('Oui', 0);
  await s.press('Envoyer la vérification');
  expect(s.shows('Prêt à partir'), ecran(s)).toBe(true);
  return { s, w, f };
}

/** R30 → R31 → the arrival, its proof held: R33. */
async function aLaPorte(m: Monde) {
  const r = await pretAPartir(m);
  await r.s.press('Confirmer le départ');
  await r.s.press('Je suis arrivé');
  expect(r.s.shows('Arrivée chez la cliente'), ecran(r.s)).toBe(true);
  return r;
}

describe('R31 « En route vers la cliente » — the road after a departure Séra recorded', () => {
  it('the departure reaches custody; the road screen holds the parcel, says to read the way when stopped, keeps the place and its voice, and the arrival is the one act', async () => {
    const m = monde();
    const { s, w } = await pretAPartir(m);
    expect(etape(s), 'before leaving, the stage is still the pickup').toBe('Étape en cours : Ramassage');

    await s.press('Confirmer le départ');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(appels(w, '/rider/transit/depart'), 'the departure act was CALLED').toHaveLength(1);
    expect(m.parti).toBe(true);
    expect(s.shows('En route vers la cliente'), ecran(s)).toBe(true);
    expect(etape(s)).toBe('Étape en cours : En route');
    expect(s.shows('Garde confirmée : vous')).toBe(true);
    expect(s.shows('Séra a noté votre départ.')).toBe(true);
    expect(s.shows("Lisez le repère et le GPS à l'arrêt, pas en roulant.")).toBe(true);
    expect(s.shows('La pharmacie du marché'), 'the place stays on the road').toBe(true);
    expect(s.canPress('Écouter le repère'), 'her voice stays on the road').toBe(true);
    expect(s.shows('Étape en cours :'), 'no second stage line under the strip').toBe(false);
    expect(s.canPress('Je suis arrivé'), 'the arrival is the next act').toBe(true);
    expect(s.canPress('Confirmer le départ'), 'the departure is behind him').toBe(false);
  });

  it('pack R4-08: her landmark never came: the road says it has not arrived (no « soon »), draws no route to a point it does not have, and the arrival stays the act', async () => {
    const m = monde({ sansRepere: true });
    const { s, w } = await pretAPartir(m);
    await s.press('Confirmer le départ');
    expect(appels(w, '/rider/transit/depart')).toHaveLength(1);
    expect(s.shows('En route vers la cliente'), ecran(s)).toBe(true);
    expect(s.shows("Le repère n'est pas encore arrivé."), ecran(s)).toBe(true);
    expect(s.shows('bientôt'), 'no arrival the source did not promise').toBe(false);
    expect(s.shows('Itinéraire'), 'no landmark card, so no route row either').toBe(false);
    expect(s.canPress('Je suis arrivé'), 'the arrival is still the next act').toBe(true);
  });
});

describe('R32 « Départ non confirmé » — a departure Séra did not record leaves a way on', () => {
  it('offline: nothing is sent, the screen says so and that nothing changes; « Réessayer » sends once the network is back', async () => {
    const m = monde();
    const { s, w } = await pretAPartir(m);
    await act(async () => reseau.__couper());
    await s.press('Confirmer le départ');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(appels(w, '/rider/transit/depart'), 'nothing leaves a phone with no network').toHaveLength(0);
    expect(s.shows('Départ non confirmé'), ecran(s)).toBe(true);
    expect(s.shows('Pas de réseau.')).toBe(true);
    expect(s.shows('Rien ne change tant que Séra ne répond pas.')).toBe(true);
    expect(s.canPress('Réessayer')).toBe(true);
    expect(s.canPress('Actualiser')).toBe(true);
    expect(s.canPress('Je suis arrivé'), 'never the road before Séra records the departure').toBe(false);
    expect(etape(s), 'the stage stays where Séra last confirmed it').toBe('Étape en cours : Ramassage');

    await act(async () => reseau.__retablir());
    await s.press('Réessayer');
    expect(appels(w, '/rider/transit/depart')).toHaveLength(1);
    expect(s.shows('En route vers la cliente'), ecran(s)).toBe(true);
    expect(s.canPress('Je suis arrivé')).toBe(true);
  });

  it('the answer was lost: « Réessayer » sends the SAME act again, Séra answers it as recorded, and the road opens', async () => {
    const m = monde();
    const { s, w, f } = await pretAPartir(m);
    f.perdre.add('/rider/transit/depart');
    await s.press('Confirmer le départ');
    expect(m.parti, 'custody recorded the departure').toBe(true);
    expect(s.shows('Départ non confirmé'), ecran(s)).toBe(true);
    expect(s.shows('Séra ne répond pas.')).toBe(true);
    await s.press('Réessayer');
    const ids = appels(w, '/rider/transit/depart').map((c) => c.body?.['command_id']);
    expect(ids, 'one act, sent twice').toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
    expect(s.shows('En route vers la cliente'), ecran(s)).toBe(true);
  });

  it('a refusal Séra names is said; « Actualiser » reads the course again and the way on stays', async () => {
    const m = monde();
    const { s, w } = await pretAPartir(m);
    m.refus.set('/rider/transit/depart', 'custody_not_with_courier');
    await s.press('Confirmer le départ');
    expect(s.shows('Départ non confirmé'), ecran(s)).toBe(true);
    expect(s.shows("Séra dit que le colis n'est pas sous votre garde.")).toBe(true);
    expect(s.shows('Rien ne change tant que Séra ne répond pas.'), 'a named refusal IS an answer').toBe(false);
    const lectures = appels(w, '/rider/moi').length;
    await s.press('Actualiser');
    expect(appels(w, '/rider/moi').length, '« Actualiser » reads the course').toBeGreaterThan(lectures);
    expect(s.texts().length, 'the tree survived the read').toBeGreaterThan(0);
    expect(s.canPress('Réessayer'), ecran(s)).toBe(true);
  });
});

describe('R32 « Arrivée non confirmée » — the arrival Séra did not record', () => {
  it('lost answer: the confirmed departure stays above, « Réessayer » sends the same act, and the door follows', async () => {
    const m = monde();
    const { s, w, f } = await pretAPartir(m);
    await s.press('Confirmer le départ');
    f.perdre.add('/rider/transit/arrive');
    await s.press('Je suis arrivé');
    expect(s.shows('Arrivée non confirmée'), ecran(s)).toBe(true);
    expect(s.shows('Séra a noté votre départ.'), 'the departure Séra did record stays said').toBe(true);
    expect(s.shows('Séra ne répond pas.')).toBe(true);
    expect(s.shows('Rien ne change tant que Séra ne répond pas.')).toBe(true);
    expect(etape(s)).toBe('Étape en cours : En route');
    await s.press('Réessayer');
    const ids = appels(w, '/rider/transit/arrive').map((c) => c.body?.['command_id']);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
    expect(s.shows('Arrivée chez la cliente'), ecran(s)).toBe(true);
  });
});

describe('R34 « Preuve de remise en attente » — the proof that goes by itself', () => {
  it('while Séra records it: the wait is said, the parcel stays with him, no door act and no code yet; then R33', async () => {
    const m = monde();
    const { s, w, f } = await pretAPartir(m);
    await s.press('Confirmer le départ');
    const ouvrir = f.retenir('/rider/delivery/evidence');
    await s.press('Je suis arrivé');
    expect(s.shows('Preuve de remise en attente'), ecran(s)).toBe(true);
    expect(s.shows('Séra enregistre la preuve de remise.')).toBe(true);
    expect(s.shows('Gardez le colis avec vous.')).toBe(true);
    expect(s.canPress("Continuer l'inspection"), 'nothing past the proof before Séra holds it').toBe(false);
    expect(s.shows('Code de remise')).toBe(false);
    expect(etape(s)).toBe('Étape en cours : Remise');
    await act(async () => ouvrir());
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(appels(w, '/rider/delivery/evidence'), 'the proof fired by itself on the arrival, once').toHaveLength(1);
    expect(m.preuve).toBe(true);
    expect(s.shows('Arrivée chez la cliente'), ecran(s)).toBe(true);
  });

  it('Séra did not answer: the screen says so with the parcel kept; « Réessayer l\'envoi » sends the same proof again, then R33', async () => {
    const m = monde();
    m.panne.add('/rider/delivery/evidence');
    const { s, w } = await pretAPartir(m);
    await s.press('Confirmer le départ');
    await s.press('Je suis arrivé');
    expect(s.shows('Preuve de remise en attente'), ecran(s)).toBe(true);
    expect(s.shows('Gardez le colis avec vous.')).toBe(true);
    expect(s.canPress("Réessayer l'envoi"), `a fired-by-itself act leaves a way on: ${ecran(s)}`).toBe(true);
    await s.press("Réessayer l'envoi");
    const ids = appels(w, '/rider/delivery/evidence').map((c) => c.body?.['command_id']);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
    expect(s.shows('Arrivée chez la cliente'), ecran(s)).toBe(true);
  });
});

describe('R33 « Arrivée chez la cliente », then R35 or R36 by the course\'s own payment mode', () => {
  it('prepaid: R33 says the code comes last and sends nothing; R35 says nothing is owed; her refusal and « Un souci ? » stay; then her code', async () => {
    const m = monde({ paymentMode: PREPAYE });
    const { s, w } = await aLaPorte(m);
    expect(s.shows('Séra a confirmé votre arrivée.')).toBe(true);
    expect(s.shows('Le code de la cliente vient à la fin.')).toBe(true);
    expect(s.shows('Inspection du colis')).toBe(true);
    expect(s.canPress('La cliente refuse le colis'), 'her refusal, while she looks').toBe(true);
    expect(s.canPress('Un souci ?')).toBe(true);
    expect(s.shows('Code de remise'), 'the code waits').toBe(false);
    const avant = w.calls.length;
    await s.press("Continuer l'inspection");
    expect(w.calls.length, 'turning the page is not an act').toBe(avant);

    expect(s.shows('Inspection · prépayé'), ecran(s)).toBe(true);
    expect(s.shows('Rien à payer à la porte.')).toBe(true);
    expect(s.canPress('La cliente refuse le colis')).toBe(true);
    expect(s.canPress('Un souci ?')).toBe(true);
    await s.press('Continuer la remise');
    expect(w.calls.length, 'nor is this one').toBe(avant);
    expect(s.shows('Code de remise'), ecran(s)).toBe(true);
  });

  it('her refusal sent from R33 keeps R33 until Séra answers, never the code card in between; then her refusal is said', async () => {
    const m = monde({ paymentMode: PREPAYE });
    const { s, w, f } = await aLaPorte(m);
    await s.press('La cliente refuse le colis');
    expect(s.shows('Le scellé Séra est-il intact ?'), ecran(s)).toBe(true);
    const ouvrir = f.retenir('/rider/door/inspection');
    await s.press('Oui, intact');
    await s.press('Enregistrer le constat');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(s.shows('Inspection du colis'), `the page stays while Séra answers: ${ecran(s)}`).toBe(true);
    expect(s.shows('Code de remise'), 'never the code card while her refusal is on its way').toBe(false);
    expect(s.shows('Rien à payer'), 'and never R35 either').toBe(false);
    await act(async () => ouvrir());
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(appels(w, '/rider/door/inspection'), 'her refusal reached custody once').toHaveLength(1);
    expect(s.shows("La cliente refuse le colis. C'est son droit."), ecran(s)).toBe(true);
    expect(s.shows('Code de remise')).toBe(false);
  });

  it('a payment mode this phone does not know never says « Rien à payer »: R33, then straight to her code', async () => {
    // The Worker sends the mode as a string; one this build does not know reads as none.
    const m = monde({ paymentMode: 'MODE_A_VENIR' });
    const { s } = await aLaPorte(m);
    await s.press("Continuer l'inspection");
    expect(s.shows('Rien à payer à la porte.'), ecran(s)).toBe(false);
    expect(s.shows('Code de remise'), ecran(s)).toBe(true);
  });

  it('pay at the door: R36 records her accord (one act, called), and her code follows', async () => {
    const m = monde({ paymentMode: PORTE });
    const { s, w } = await aLaPorte(m);
    await s.press("Continuer l'inspection");
    expect(s.shows('Inspection · paiement à la livraison'), ecran(s)).toBe(true);
    expect(s.shows("Enregistrez l'accord de la cliente avant le paiement.")).toBe(true);
    expect(s.shows('Rien à payer'), 'never on a pay-at-door course').toBe(false);
    await s.press('Enregistrer son accord');
    expect(appels(w, '/rider/door/inspection'), 'her accord was CALLED').toHaveLength(1);
    expect(s.shows('Code de remise'), ecran(s)).toBe(true);
    // Pack 09: her accord is said as recorded, and the payment as still open.
    expect(s.shows('Accord enregistré. Le paiement reste à confirmer.'), ecran(s)).toBe(true);
  });

  it('the door pages are this screen\'s own: a relaunched phone turns R33 again, and nothing was sent for it', async () => {
    const m = monde();
    const { s } = await aLaPorte(m);
    await s.press("Continuer l'inspection");
    s.unmount();
    const w2 = wire([logistics(m), custody(m)]);
    const s2 = await mountRider();
    await s2.type(CODE);
    await s2.press('Me connecter');
    for (let i = 0; i < 4; i += 1) await s2.settle();
    expect(s2.shows('Arrivée chez la cliente'), ecran(s2)).toBe(true);
    expect(appels(w2, '/rider/door/inspection')).toHaveLength(0);
    await s2.press("Continuer l'inspection");
    await s2.press('Continuer la remise');
    expect(s2.shows('Code de remise'), ecran(s2)).toBe(true);
  });
});

describe('R37 « Remise en attente » — Séra checks the door payment', () => {
  it('neutral words, no field; « Renvoyer son code » sends her code again as a fresh act; a send with no network stays on the wait and sends nothing; a lost answer stays and goes again under the same act; once the provider confirms, the hand-over lands', async () => {
    const m = monde({ paymentMode: PORTE });
    const { s, w, f } = await aLaPorte(m);
    await s.press("Continuer l'inspection");
    await s.press('Enregistrer son accord');
    await s.type(DROP);
    await s.press('Valider le code');
    expect(s.shows('Remise en attente'), ecran(s)).toBe(true);
    expect(s.shows("Séra n'a pas encore autorisé la remise.")).toBe(true);
    expect(s.shows('Aucune remise confirmée')).toBe(true);
    expect(s.shows("Une capture d'écran ou un SMS ne prouve pas le paiement.")).toBe(true);
    expect(s.shows('FCFA'), 'no amount: the rider\'s read carries none').toBe(false);
    expect(s.texts(), 'pack 05: the amount is said to be unknown, never guessed').toContain('Montant indisponible');
    expect(s.shows('Remise autorisée'), 'never an authorization Séra did not give').toBe(false);
    expect(s.tree.root.findAllByType('TextInput' as never)).toHaveLength(0);
    expect(s.canPress('Un souci ?')).toBe(true);
    expect(s.shows("Actualiser l'autorisation"), 'no read is promised: the button hands the parcel over').toBe(false);
    expect(s.shows('La cliente paie sur sa page de commande. Ensuite, renvoyez son code.'), ecran(s)).toBe(true);
    expect(s.shows('Si Séra a confirmé le paiement, la remise sera enregistrée quand vous renvoyez son code.'), ecran(s)).toBe(true);

    await act(async () => reseau.__couper());
    await s.press(RENVOYER);
    expect(appels(w, '/rider/delivery/drop'), 'nothing leaves a phone with no network').toHaveLength(1);
    expect(s.shows('Remise en attente'), `the wait holds: ${ecran(s)}`).toBe(true);
    expect(s.shows('Pas de réseau.')).toBe(true);
    expect(s.canPress(RENVOYER)).toBe(true);

    await act(async () => reseau.__retablir());
    m.paye = true;
    f.perdre.add('/rider/delivery/drop');
    await s.press(RENVOYER);
    expect(m.livree, 'custody handed it over; the phone never heard').toBe(true);
    expect(s.shows('Remise en attente'), `the wait holds through a lost answer: ${ecran(s)}`).toBe(true);
    expect(s.shows('Séra ne répond pas.')).toBe(true);
    await s.press(RENVOYER);
    const drops = appels(w, '/rider/delivery/drop');
    expect(drops).toHaveLength(3);
    expect(drops[1]?.body?.['dropCode'], 'her code, from memory').toBe(DROP);
    expect(drops[0]?.body?.['command_id'], 'a fresh act after the waiting refusal').not.toBe(drops[1]?.body?.['command_id']);
    expect(drops[2]?.body?.['command_id'], 'the lost answer goes again under the same act').toBe(drops[1]?.body?.['command_id']);
    expect(s.shows('Remise confirmée'), ecran(s)).toBe(true);
  });
});

describe('R37 on a new door visit — each visit starts fresh', () => {
  it('her code met the payment wait on the 1st visit; the founder fixes a 2nd passage: the wait and its « Renvoyer son code » are gone, her accord is asked again, and her code goes as a new act', async () => {
    const m = monde({ paymentMode: PORTE });
    const { s, w } = await aLaPorte(m);
    await s.press("Continuer l'inspection");
    await s.press('Enregistrer son accord');
    await s.type(DROP);
    await s.press('Valider le code');
    expect(s.shows('Remise en attente'), ecran(s)).toBe(true);

    m.passage = 2;
    await s.poll();
    for (let i = 0; i < 3; i += 1) await s.settle();
    if (s.canPress('Voir le prochain arrêt')) await s.press('Voir le prochain arrêt');
    expect(s.shows('Remise en attente'), `the last visit's wait does not ride into this one: ${ecran(s)}`).toBe(false);
    expect(s.canPress(RENVOYER), 'no code from the last visit to send again').toBe(false);
    if (s.canPress("Continuer l'inspection")) await s.press("Continuer l'inspection");
    expect(s.canPress('Enregistrer son accord'), `her accord is asked again: ${ecran(s)}`).toBe(true);
    await s.press('Enregistrer son accord');
    m.paye = true;
    await s.type(DROP);
    await s.press('Valider le code');
    const drops = appels(w, '/rider/delivery/drop');
    expect(drops).toHaveLength(2);
    expect(drops[1]?.body?.['command_id'], 'this visit\'s own act').not.toBe(drops[0]?.body?.['command_id']);
    expect(s.shows('Remise confirmée'), ecran(s)).toBe(true);
  });

  it('her code is still on its way when the founder fixes a 2nd passage: its late answer stays with the 1st visit — never a « Renvoyer son code » with no code to send', async () => {
    const m = monde({ paymentMode: PORTE });
    const { s, f } = await aLaPorte(m);
    await s.press("Continuer l'inspection");
    await s.press('Enregistrer son accord');
    const lacher = f.retenir('/rider/delivery/drop');
    await s.type(DROP);
    await s.press('Valider le code');

    m.passage = 2;
    await s.poll();
    for (let i = 0; i < 3; i += 1) await s.settle();
    if (s.canPress('Voir le prochain arrêt')) await s.press('Voir le prochain arrêt');
    await act(async () => lacher());
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows('Remise en attente'), `the 1st visit's answer landed on the 2nd: ${ecran(s)}`).toBe(false);
    expect(s.canPress(RENVOYER), 'a button with no code behind it').toBe(false);
    if (s.canPress("Continuer l'inspection")) await s.press("Continuer l'inspection");
    expect(s.canPress('Enregistrer son accord'), `this visit asks her accord: ${ecran(s)}`).toBe(true);
    await s.press('Enregistrer son accord');
    expect(s.shows('Remise en attente'), `the 1st visit's wait, under this visit's accord: ${ecran(s)}`).toBe(false);
    expect(s.canPress(RENVOYER)).toBe(false);
    expect(s.tree.root.findAllByType('TextInput' as never), 'her code is asked again').toHaveLength(1);
    m.paye = true;
    await s.type(DROP);
    expect(s.canPress('Valider le code'), `this visit's send is free, not held by the last one: ${ecran(s)}`).toBe(true);
    await s.press('Valider le code');
    expect(s.shows('Remise confirmée'), ecran(s)).toBe(true);
  });
});

describe('R37 then R41 — a mistyped code on a door not paid yet', () => {
  it('Séra answers the payment first (R37, no field); once paid, the same code from memory is refused by name (R41) and the field comes back for the right one', async () => {
    const m = monde({ paymentMode: PORTE });
    const { s, w } = await aLaPorte(m);
    await s.press("Continuer l'inspection");
    await s.press('Enregistrer son accord');
    await s.type('FAUX-1');
    await s.press('Valider le code');
    expect(s.shows('Remise en attente'), ecran(s)).toBe(true);
    expect(s.tree.root.findAllByType('TextInput' as never)).toHaveLength(0);
    m.paye = true;
    await s.press(RENVOYER);
    expect(s.shows('Code refusé'), ecran(s)).toBe(true);
    expect(s.shows("Ce n'est pas le bon code.")).toBe(true);
    expect(s.tree.root.findAllByType('TextInput' as never), 'the field is back').toHaveLength(1);
    expect(s.canPress(RENVOYER), 'the wait has ended').toBe(false);
    await s.type(DROP);
    await s.press('Valider le code');
    expect(m.livree).toBe(true);
    expect(appels(w, '/rider/delivery/drop').map((c) => c.body?.['dropCode'])).toEqual(['FAUX-1', 'FAUX-1', DROP]);
    expect(s.shows('Remise confirmée'), ecran(s)).toBe(true);
  });
});

describe('R39 « Code de la cliente », R41 « Code refusé », R42 « Code bloqué »', () => {
  it('R39: the field is named, the send waits for a code, the note says Séra confirms; a wrong code is R41 with the field kept; the right one hands over', async () => {
    const m = monde();
    const { s, w } = await aLaPorte(m);
    await s.press("Continuer l'inspection");
    await s.press('Continuer la remise');
    expect(s.shows('Code de la cliente'), ecran(s)).toBe(true);
    expect(s.shows('Code de remise')).toBe(true);
    expect(s.shows('Demandez seulement le code de remise à la cliente.')).toBe(true);
    expect(s.shows('Le colis est remis seulement quand Séra confirme.')).toBe(true);
    expect(s.shows('Le paiement reste à confirmer'), 'a prepaid door owes nothing').toBe(false);
    expect(s.canPress('Valider le code'), 'no send without a code').toBe(false);
    expect(s.canPress('Un souci ?')).toBe(true);

    const rn = await import('./doubles/react-native');
    type Cible = { hote: unknown; props: Record<string, unknown> };
    const debut = rn.__evenementsAccessibilite().length;
    const focus = () => rn.__evenementsAccessibilite().slice(debut).filter((e) => e.type === 'focus').map((e) => e.cible as Cible);
    const mots = (x: unknown): string =>
      typeof x === 'string' ? x
        : Array.isArray(x) ? x.map(mots).join(' ')
        : x !== null && typeof x === 'object' && 'props' in x ? mots((x as { props: { children?: unknown } }).props.children)
        : '';
    await s.type('FAUX-1', 'Saisir le code');
    await s.press('Valider le code');
    expect(s.shows('Code refusé'), ecran(s)).toBe(true);
    expect(s.shows("Ce n'est pas le bon code.")).toBe(true);
    expect(s.shows('Redemandez le code à la cliente.')).toBe(true);
    expect(s.tree.root.findAllByType('TextInput' as never), 'the field stays').toHaveLength(1);
    // Pack 08/09: the reader goes to Séra's answer under the field, once.
    expect(focus(), 'the reader was not taken to the refusal').toHaveLength(1);
    expect(focus()[0]!.props['accessible']).toBe(true);
    expect(mots(focus()[0]!.props['children'])).toContain("Ce n'est pas le bon code.");
    expect(focus()[0]!.props['accessibilityLiveRegion'], 'said twice: by the move and by a live region').toBe('none');
    await s.settle();
    expect(focus(), 'a re-render moved the reader again').toHaveLength(1);
    // The page comes back after « Mon compte » with the same answer: not news.
    await s.press('Moi');
    await s.press('Fermer');
    expect(s.shows("Ce n'est pas le bon code."), ecran(s)).toBe(true);
    expect(focus().map((c) => mots(c.props['children'])).filter((x) => x.includes("Ce n'est pas le bon code.")), 'the old refusal took the reader again').toHaveLength(1);
    expect(focus().at(-1)!.props['accessibilityLabel'], 'closing did not give the reader back to « Moi »').toBe('Ouvrir mon compte');
    await s.type(DROP);
    await s.press('Valider le code');
    expect(appels(w, '/rider/delivery/drop')).toHaveLength(2);
    expect(s.shows('Remise confirmée'), ecran(s)).toBe(true);
  });

  it("the code as the buyer's page writes it, in two groups: the field opens the number pad, shows what he typed, and custody gets the six digits; no try is lost", async () => {
    const m = monde({ code: '799818' });
    const { s, w } = await aLaPorte(m);
    await s.press("Continuer l'inspection");
    await s.press('Continuer la remise');
    const champ = () => s.tree.root.findByType('TextInput' as never);
    expect(champ().props['keyboardType'], 'the number pad').toBe('number-pad');
    await s.type('   ');
    expect(s.canPress('Valider le code'), 'spaces alone are no code').toBe(false);
    // The space of the page, then the narrow and the non-breaking ones a copied text can carry.
    await s.type(' 799 8\u202f1\u00a08 ');
    expect(champ().props['value'], 'the field shows exactly what was typed').toBe(' 799 8\u202f1\u00a08 ');
    await s.press('Valider le code');
    expect(appels(w, '/rider/delivery/drop').map((c) => c.body?.['dropCode'])).toEqual(['799818']);
    expect(m.mauvais, 'no try was lost').toBe(0);
    expect(s.shows('Remise confirmée'), ecran(s)).toBe(true);
  });

  it("the keyboard's own send key carries the same six digits", async () => {
    const m = monde({ code: '799818' });
    const { s, w } = await aLaPorte(m);
    await s.press("Continuer l'inspection");
    await s.press('Continuer la remise');
    await s.type('799 818');
    const { act } = await import('react-test-renderer');
    await act(async () => {
      (s.tree.root.findByType('TextInput' as never).props['onSubmitEditing'] as () => void)();
      await Promise.resolve();
    });
    await s.settle();
    expect(appels(w, '/rider/delivery/drop').map((c) => c.body?.['dropCode'])).toEqual(['799818']);
    expect(s.shows('Remise confirmée'), ecran(s)).toBe(true);
  });

  it('R42: the fifth wrong code locks it; the screen says so, not « wrong code », and keeps the field and the way out', async () => {
    const m = monde({ mauvais: 4 });
    const { s } = await aLaPorte(m);
    await s.press("Continuer l'inspection");
    await s.press('Continuer la remise');
    await s.type('FAUX-5');
    await s.press('Valider le code');
    expect(s.shows('Code bloqué'), ecran(s)).toBe(true);
    expect(s.shows('Le code est bloqué.')).toBe(true);
    expect(s.shows("Ce n'est pas le bon code."), 'the lock is not told as a wrong code').toBe(false);
    expect(s.tree.root.findAllByType('TextInput' as never)).toHaveLength(1);
    expect(s.canPress('Un souci ?')).toBe(true);
    expect(s.canPress('SOS')).toBe(true);
  });
});

describe('R43 « Remise confirmée » — only Séra\'s recorded hand-over', () => {
  it('the panel says Séra confirmed it, the strip reads « Terminée », the place and the voice leave (the note stops), and « Revenir en service » goes back on duty', async () => {
    const m = monde();
    const { s, w } = await aLaPorte(m);
    await s.press("Continuer l'inspection");
    await s.press('Continuer la remise');
    await s.press('Écouter le repère');
    expect(s.shows('Pause'), 'the note plays at her door').toBe(true);
    expect(__enLecture(), 'sound is coming out of the phone').toBe(1);
    await s.type(DROP);
    await s.press('Valider le code');
    expect(m.livree).toBe(true);
    expect(s.shows('Remise confirmée'), ecran(s)).toBe(true);
    expect(s.shows('Livré. Merci.')).toBe(true);
    expect(s.shows('Séra a confirmé la remise.')).toBe(true);
    expect(etape(s)).toBe('Étape en cours : Terminée');
    expect(s.shows('La pharmacie du marché'), 'the place has done its work').toBe(false);
    expect(__enLecture(), 'the note stopped with the hand-over').toBe(0);
    expect(s.shows('Garde confirmée : vous'), 'the parcel is hers now').toBe(false);
    const { Celebration } = await import('../src/ui/faso-kit');
    expect(s.tree.root.findAllByType(Celebration), 'no full-screen scrim').toHaveLength(0);
    expect(s.canPress('Revenir en service'), ecran(s)).toBe(true);
    const lectures = appels(w, '/rider/moi').length;
    await s.press('Revenir en service');
    expect(appels(w, '/rider/moi').length, 'the way out reads the session first').toBeGreaterThan(lectures);
    expect(s.shows('Remise confirmée'), 'the panel was left').toBe(false);
    expect(s.tree.root.findAllByType('TextInput' as never), 'never her code field again').toHaveLength(0);
    expect(s.shows('Garde confirmée : vous'), 'never the parcel his again').toBe(false);
    expect(s.shows('En ligne'), `back on duty: ${ecran(s)}`).toBe(true);
  });
});

describe('R54 — the road home is not hers: her place and her voice leave', () => {
  it('her note plays at the door; her valid refusal opens « Préparer le retour »: the note stops, the place and the voice row leave, the road home has its overline and no strip; the bag’s seal and one act, nothing sent by itself', async () => {
    const m = monde({ paymentMode: PREPAYE });
    const { s, w } = await aLaPorte(m);
    await s.press('Écouter le repère');
    expect(__enLecture(), 'sound is coming out of the phone').toBe(1);
    await s.press('La cliente refuse le colis');
    await s.press('Oui, intact');
    await s.press('Enregistrer le constat');
    expect(s.texts(), ecran(s)).toContain('Préparer le retour');
    expect(s.texts()).toContain('Retour chez le vendeur');
    expect(etape(s), 'the road home has no stage strip').toBeNull();
    expect(__enLecture(), 'the note stopped').toBe(0);
    expect(s.canPress('Écouter le repère'), 'her voice row left').toBe(false);
    expect(s.shows('La pharmacie du marché'), 'her place left').toBe(false);
    expect(s.shows("La cliente refuse le colis. C'est son droit.")).toBe(true);
    // The return seal the session carries, and the one act — nothing sent until he presses it.
    expect(s.shows('Scellé de retour')).toBe(true);
    expect(s.canPress('Enregistrer le retour')).toBe(true);
    expect(appels(w, '/rider/return/open')).toHaveLength(0);
    expect(s.canPress('SOS')).toBe(true);
  });
});

/**
 * SECOND-TAP-1 — the second tap of one gesture never answers what the next
 * screen asks. `tapeAveugle` is that tap: it comes at once and does not look.
 */
describe('a double tap does one thing', () => {
  it("« Continuer l'inspection » twice: her accord is hers to give, never the end of a double tap; a person who has read the page gives it", async () => {
    const { s, w } = await aLaPorte(monde({ paymentMode: PORTE }));
    await s.press("Continuer l'inspection");
    expect(await s.tapeAveugle('Enregistrer son accord'), 'the second tap fell on nothing').toBe(false);
    expect(appels(w, '/rider/door/inspection'), 'nothing recorded in her name').toHaveLength(0);
    expect(s.canPress('La cliente refuse le colis'), `her refusal is still open: ${ecran(s)}`).toBe(true);
    await s.press('Enregistrer son accord');
    expect(appels(w, '/rider/door/inspection')).toHaveLength(1);
    expect(s.shows('Code de remise'), ecran(s)).toBe(true);
  });

  it('« Envoyer la vérification » twice, then « Confirmer le départ » twice: he has neither left nor arrived before he says so', async () => {
    const m = monde();
    const w = wire([logistics(m), custody(m)]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    await s.press('Accepter la course');
    for (const i of [2, 1, 0]) await s.press('Oui', i);
    await s.press('Envoyer la vérification');
    expect(s.shows('Prêt à partir'), ecran(s)).toBe(true);
    expect(await s.tapeAveugle('Confirmer le départ')).toBe(false);
    expect(m.parti).toBe(false);

    await s.press('Confirmer le départ');
    expect(m.parti).toBe(true);
    expect(await s.tapeAveugle('Je suis arrivé')).toBe(false);
    expect(appels(w, '/rider/transit/arrive'), 'never arrived from the stall').toHaveLength(0);
    await s.press('Je suis arrivé');
    expect(m.arrivee).toBe(true);
    expect(s.shows('Arrivée chez la cliente'), ecran(s)).toBe(true);
  });

  it('« Fermer » twice on his account, on the road: the page closes and he has not arrived', async () => {
    const m = monde();
    const { s, w } = await pretAPartir(m);
    await s.press('Confirmer le départ');
    await s.press('Moi');
    await s.press('Fermer');
    expect(s.shows('En route vers la cliente'), ecran(s)).toBe(true);
    expect(await s.tapeAveugle('Je suis arrivé')).toBe(false);
    expect(appels(w, '/rider/transit/arrive')).toHaveLength(0);
    await s.press('Je suis arrivé');
    expect(m.arrivee).toBe(true);
  });

  it('« Fermer » twice on the SOS page, on the road: what it uncovers waits too, though it never left; the SOS page itself never waits', async () => {
    const m = monde();
    const { s, w } = await pretAPartir(m);
    await s.press('Confirmer le départ');
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
    await s.press('SOS');
    expect(await s.tapeAveugle('Fermer'), 'on the SOS page a tap answers at once').toBe(true);
    expect(s.shows('Votre sécurité passe avant la livraison.'), ecran(s)).toBe(false);
    expect(await s.tapeAveugle('Je suis arrivé')).toBe(false);
    expect(appels(w, '/rider/transit/arrive')).toHaveLength(0);
    await s.press('Je suis arrivé');
    expect(m.arrivee).toBe(true);
  });

  it('the answers of a page he has not read are not chosen for him: the three questions of the pickup, the state of the seal', async () => {
    const m = monde();
    wire([logistics(m), custody(m)]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    await s.press('Accepter la course');
    expect(await s.tapeAveugle('Oui')).toBe(false);
    for (const i of [2, 1, 0]) await s.press('Oui', i);
    await s.press('Envoyer la vérification');
    await s.press('Confirmer le départ');
    await s.press('Je suis arrivé');
    await s.press("Continuer l'inspection");
    await s.press('La cliente refuse le colis');
    expect(await s.tapeAveugle('Oui, intact')).toBe(false);
    await s.press('Oui, intact');
    expect(s.canPress('Enregistrer le constat'), ecran(s)).toBe(true);
  });

  it('a departure that did not go: a quick second tap on the « Réessayer » it brings sends nothing', async () => {
    const m = monde();
    const { s, w } = await pretAPartir(m);
    await act(async () => reseau.__couper());
    await s.press('Confirmer le départ');
    expect(s.canPress('Réessayer'), ecran(s)).toBe(true);
    await act(async () => reseau.__retablir());
    expect(await s.tapeAveugle('Réessayer')).toBe(false);
    expect(appels(w, '/rider/transit/depart')).toHaveLength(0);
    await s.press('Réessayer');
    expect(m.parti).toBe(true);
  });
});
