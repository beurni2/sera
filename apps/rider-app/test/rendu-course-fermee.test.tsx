import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route, type Screen } from './rendu';
import { __resetFiles } from './doubles/expo-file-system';
import { __modeChargement } from './doubles/expo-audio';
import { affectation, moi } from './doubles/reponses-sera';

/**
 * ═══ RENDU — A COURSE THAT LEAVES THE SCREEN SAYS WHY, AND WHAT TO DO ═══
 *
 * A course can leave the rider's session by Séra's hand — taken back at the
 * stall, closed while the package went to another hand — or the book can
 * forget a course whose package custody still places with him. Each time the
 * rider is told the one true thing and the one next step (§5: « What-happens-
 * next always stated »):
 *  · a package still his with no course: « Vous gardez encore un colis. » and
 *    « Gardez-le avec vous et appelez Séra. » — and « Passer hors ligne » only
 *    once the desk authorized it (SE3.2), with the sentence that says so;
 *  · a course closed with the package no longer his: « Séra a fermé cette
 *    course. »; taken back before the seal: « Séra a repris cette course. »;
 *    each followed by « Si vous avez encore le colis, gardez-le et appelez
 *    Séra. » and a « Fermer » that clears it — on the taken-back card (R15)
 *    the way on is « Actualiser », and the read that lands clears it;
 *  · a course this phone saw end (handed to the buyer) keeps its own word,
 *    « Livré. Merci. », when a read takes the course away before he closed the
 *    page; closed by him first, it leaves with no card.
 *
 * These walks mount the REAL app and press the REAL controls; only
 * `globalThis.fetch` and the native doubles are faked.
 *
 * ⚠ THE STAND-INS ARE CERTIFIED, NEVER KINDER:
 *  · `/rider/moi` carries logistics' manifest as `route-manifest.ts`
 *    `deriveManifest` builds it from the book and custody's word: an active
 *    course walks `ramassage` then `livraison` until custody names
 *    `courier:<rider>`, then `livraison` with the package in
 *    `custodyInventory`; a course the book no longer holds keeps a package
 *    custody still places with him in `custodyInventory` with no stop
 *    (`status: 'active'`, `currentStop: null` —
 *    `logistics-service/test/manifeste.e2e.test.ts`, the forgotten course),
 *    and leaves nothing once custody names another hand (`status: 'closed'`).
 *    The course itself is `assignment: null` once the book no longer gives it
 *    to him (`rendu-garde-assignee`, after « Retirer »).
 *  · `finDeServiceAutorisee` and `/rider/shift/end` answer as the registry
 *    does in that e2e: a package carried with no authorization is refused
 *    `409 custody_would_be_orphaned`; once the desk authorized it, `200 { ok,
 *    state: { status: 'off_shift' } }`.
 *  · custody answers the road as `custody-do.ts` does (see
 *    `rendu-reprise-session` for the lines): accepted check, seal, departure,
 *    arrival, door evidence, the buyer's code. The check already accepted,
 *    sent again under a fresh id with the same code and answers, and the seal
 *    that began his custody, sent again while the ledger still names him,
 *    are answered from the record, `duplicate: true`, logging nothing
 *    (`repeatedAcceptedCheck`, `repeatedSeal`); any other second check or
 *    seal is refused.
 *
 * Its bound, like every double here: nothing about appearance.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const ORDER = 'ord-rendu-fermee';
const RIDER = 'rider-fermee';
const PICKUP = 'K7M-9PQ';
const SEAL = 'SC-4K7M-9PQR';
const DROP = 'DROP-RENDU-FERMEE';
const TASK = 'task-fermee-1';
const PKG = 'pkg-fermee-1';

const GARDE = 'Vous gardez encore un colis.';
const GARDE_AIDE = 'Gardez-le avec vous et appelez Séra.';
const FERMEE = 'Séra a fermé cette course.';
const REPRISE = 'Séra a repris cette course.';
const AIDE = 'Si vous avez encore le colis, gardez-le et appelez Séra.';
const FIN_AUTORISEE = 'Séra vous autorise à passer hors ligne avec ce colis.';
const AUCUNE = "En attente d'une course";
const LIVRE = 'Livré. Merci.';
const CONFIRME = 'Séra a confirmé la remise.';

type Answer = { status: number; json: Record<string, unknown> };

const ACCEPTEE = { ok: true, kind: 'accepted', ledgerSeq: 1, chainValid: true };
const SCELLEE = { ok: true, status: 'custody_with_courier', riderId: RIDER, chain: { task_id: TASK, package_id: PKG } };

interface Monde {
  /** The rider logistics names for the code typed (another rider on the same phone, for a control). */
  qui: string;
  /** The code typed on this phone was taken back: his next read is refused. */
  codeRepris?: boolean;
  /** Does the book still give him the course? */
  course: boolean;
  shift: 'on_shift' | 'off_shift';
  finAutorisee: boolean;
  verifiee: boolean;
  /** The accepted check's answers as sent. */
  reponses: string | null;
  /** The seal that began his custody. */
  sceau: string | null;
  /** Custody's custodian fact — `courier:<rider>` once sealed, another hand, or `customer` once handed over. */
  gardien: string | null;
  partie: boolean;
  arrivee: boolean;
  preuve: boolean;
  livree: boolean;
  readonly vus: Map<string, Answer>;
}

const monde = (): Monde => ({
  qui: RIDER, course: true, shift: 'on_shift', finAutorisee: false,
  verifiee: false, reponses: null, sceau: null, gardien: null, partie: false, arrivee: false, preuve: false, livree: false, vus: new Map(),
});

function logistics(m: Monde): Route {
  return (path) => {
    if (path === '/rider/moi' && m.codeRepris === true) return { status: 401, json: { error: 'unauthorized' } };
    if (path === '/rider/moi') {
      const tenu = m.gardien === `courier:${RIDER}`;
      const stops = !m.course
        ? []
        : tenu
          ? [{ stopId: 'livraison-as-fermee', kind: 'livraison', assignmentId: 'as-fermee', taskId: TASK, orderId: ORDER }]
          : [
              { stopId: 'ramassage-as-fermee', kind: 'ramassage', assignmentId: 'as-fermee', taskId: TASK, orderId: ORDER },
              { stopId: 'livraison-as-fermee', kind: 'livraison', assignmentId: 'as-fermee', taskId: TASK, orderId: ORDER },
            ];
      const inventaire = tenu ? [PKG] : [];
      return moi({
        riderId: m.qui,
        shift: m.shift,
        manifest: {
              id: `man-${m.qui}`, riderId: m.qui, version: tenu ? 2 : 1,
              status: stops.length === 0 && inventaire.length === 0 ? 'closed' : 'active',
              orderedStops: stops.map((s) => s.stopId),
              custodyInventory: inventaire,
              stops,
              currentStop: stops[0] ?? null,
              custodyReadings: [{ orderId: ORDER, reading: m.gardien === null ? 'inconnue' : tenu ? 'coursier' : 'ailleurs', asOf: '2026-12-03T09:00:00.000Z' }],
            },
        finDeServiceAutorisee: tenu && m.finAutorisee,
        assignment: !m.course ? null : affectation({
          assignmentId: 'as-fermee',
          taskId: TASK,
          orderId: ORDER,
          status: 'acknowledged',
          codeRamassage: 'ABC-DEF',
          ramassageConfirmeAt: '2026-12-03T08:00:00.000Z',
          codeVerification: PICKUP,
          codeScelle: SEAL,
          paymentMode: 'FULL_PREPAY',
          chaine: { taskId: TASK, packageId: PKG },
        }),
      });
    }
    if (path === '/rider/assignment/ack') return { status: 200, json: { ok: true, status: 'acknowledged', pending: false, anchored: true, duplicate: true } };
    if (path === '/rider/shift/end') {
      if (m.gardien === `courier:${RIDER}` && !m.finAutorisee) return { status: 409, json: { ok: false, reason: 'custody_would_be_orphaned' } };
      m.shift = 'off_shift';
      return { status: 200, json: { ok: true, state: { status: 'off_shift' }, pending: false } };
    }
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
    if (path === '/rider/verification') {
      if (m.verifiee && body?.['presentedPickupCode'] === PICKUP && m.reponses !== null && m.reponses === JSON.stringify(body?.['checkResults'])) {
        return { status: 200, json: { ...ACCEPTEE, duplicate: true } };
      }
      if (m.verifiee || body?.['presentedPickupCode'] !== PICKUP) {
        return commit({ status: 409, json: { ok: false, kind: 'invalid', reason: 'pickup_code_refused', detail: 'secret_already_used' } });
      }
      m.verifiee = true;
      m.reponses = JSON.stringify(body?.['checkResults']);
      return commit({ status: 200, json: ACCEPTEE });
    }
    if (path === '/rider/custody/begin') {
      if (!m.verifiee) return commit({ status: 409, json: { ok: false, reason: 'verification_not_accepted' } });
      if (m.gardien === `courier:${RIDER}` && m.sceau !== null && body?.['custodySealId'] === m.sceau) {
        return { status: 200, json: { ...SCELLEE, duplicate: true } };
      }
      if (m.gardien !== null) return commit({ status: 409, json: { ok: false, reason: 'seal_already_used' } });
      m.gardien = `courier:${RIDER}`;
      m.sceau = String(body?.['custodySealId']);
      return commit({ status: 200, json: SCELLEE });
    }
    if (path === '/rider/transit/depart') {
      if (m.partie) return { status: 200, json: { ok: true, status: 'deja', at: '2026-12-03T09:10:00.000Z' } };
      if (m.gardien !== `courier:${RIDER}`) return { status: 409, json: { ok: false, reason: 'custody_not_with_courier' } };
      m.partie = true;
      return { status: 200, json: { ok: true, status: 'departed', at: '2026-12-03T09:10:00.000Z' } };
    }
    if (path === '/rider/transit/arrive') {
      if (m.arrivee) return { status: 200, json: { ok: true, status: 'deja', at: '2026-12-03T09:30:00.000Z' } };
      if (!m.partie) return { status: 409, json: { ok: false, reason: 'not_departed' } };
      m.arrivee = true;
      return { status: 200, json: { ok: true, status: 'arrived', at: '2026-12-03T09:30:00.000Z' } };
    }
    if (path === '/rider/delivery/evidence') {
      if (!m.arrivee) return { status: 409, json: { ok: false, reason: 'not_arrived' } };
      if (m.preuve) return commit({ status: 409, json: { ok: false, reason: 'evidence_already_submitted' } });
      m.preuve = true;
      return commit({ status: 200, json: { ok: true, status: 'evidence_recorded' } });
    }
    if (path === '/rider/delivery/drop') {
      if (body?.['dropCode'] !== DROP) return commit({ status: 409, json: { ok: false, reason: 'drop_code_refused' } });
      m.livree = true;
      m.gardien = 'customer';
      return commit({ status: 200, json: { ok: true, status: 'custody_with_customer' } });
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

async function ouvrir(m: Monde) {
  const w = wire([logistics(m), custody(m)]);
  const s = await mountRider();
  await s.type(CODE);
  await s.press('Me connecter');
  expect(s.shows('Vérifier le colis'), ecran(s)).toBe(true);
  return { s, w };
}

/** The stall's check and the seal, as a rider does them. */
async function scelle(s: Screen, m: Monde): Promise<void> {
  await s.press('Oui', 2);
  await s.press('Oui', 1);
  await s.press('Oui', 0);
  await s.press('Envoyer la vérification');
  expect(m.gardien, `sealed: ${ecran(s)}`).toBe(`courier:${RIDER}`);
  expect(s.canPress('Confirmer le départ'), ecran(s)).toBe(true);
}

/** From the seal to the buyer's code taken by custody: « Livré. Merci. » is on screen. */
async function remets(s: Screen, m: Monde): Promise<void> {
  await scelle(s, m);
  await s.press('Confirmer le départ');
  await s.press('Je suis arrivé');
  // Pack R33 « Arrivée chez la cliente », then R35 on a prepaid order.
  await s.press("Continuer l'inspection");
  if (s.canPress('Continuer la remise')) await s.press('Continuer la remise');
  await s.type(DROP);
  await s.press('Valider le code');
  expect(m.livree).toBe(true);
  expect(s.shows(LIVRE), ecran(s)).toBe(true);
}

const finDeService = (w: ReturnType<typeof wire>): number => w.calls.filter((c) => c.path === '/rider/shift/end' && c.method === 'POST').length;

describe('a course that leaves the screen says why, and what to do next', () => {
  it('the book forgot a sealed course custody still places with him: « Vous gardez encore un colis. », no end of day until the desk allows it, then « Passer hors ligne » reaches the door', async () => {
    const m = monde();
    const { s, w } = await ouvrir(m);
    await scelle(s, m);

    m.course = false;
    await s.poll();
    expect(s.texts().length, 'the tree survived the poll').toBeGreaterThan(0);
    expect(s.shows(GARDE), `the package in his hands is said: ${ecran(s)}`).toBe(true);
    expect(s.shows(GARDE_AIDE), `the next step is said: ${ecran(s)}`).toBe(true);
    expect(s.shows(FERMEE) || s.shows(REPRISE), 'one card, the one that is true').toBe(false);
    // Pack R58 « Colis sous garde sans course »: the parcel, that no course carries
    // it, and never straight back to the seller on his own.
    expect(s.texts(), ecran(s)).toContain('Colis sous garde sans course');
    expect(s.shows("Aucune course n'est ouverte pour ce colis.")).toBe(true);
    expect(s.shows("Ne le rapportez pas au vendeur sans l'accord de Séra.")).toBe(true);
    expect(s.shows('Votre course suivante va venir ici.'), 'no « next course » promise over a parcel with no road').toBe(false);
    expect(s.canPress('Passer hors ligne'), 'no end of the day over a package with no road').toBe(false);
    expect(s.canPress('Actualiser')).toBe(true);

    // « appelez Séra » is a phone call, outside the app. What stays alive over the card is
    // the app's own controls: SOS (for him, not the parcel) opens and closes, the card stays.
    expect(s.canPress('SOS'), 'SOS stays pressable over the card').toBe(true);
    await s.press('SOS');
    expect(s.shows('Maintenir pour envoyer'), ecran(s)).toBe(true);
    await s.press('Fermer');
    expect(s.shows('Maintenir pour envoyer'), 'the sheet closed').toBe(false);
    expect(s.shows(GARDE)).toBe(true);

    // The desk gives the package a road: the end of the day comes back, and it is real.
    m.finAutorisee = true;
    await s.poll();
    expect(s.shows(FIN_AUTORISEE), ecran(s)).toBe(true);
    expect(s.canPress('Passer hors ligne'), ecran(s)).toBe(true);
    await s.press('Passer hors ligne');
    // Séra R4 (pack R60): the end is asked once, then confirmed.
    expect(s.shows('Passer hors ligne ?'), `the end is asked once: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.press('Passer hors ligne');
    expect(finDeService(w), 'the act reached the door').toBe(1);
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(s.canPress('Passer en ligne'), `off line, with the way back: ${ecran(s)}`).toBe(true);
    s.unmount();
  });

  it('on the road, the package passes to another hand and the course leaves: « Séra a fermé cette course. », the next step, and « Fermer » clears it', async () => {
    const m = monde();
    const { s, w } = await ouvrir(m);
    await scelle(s, m);
    await s.press('Confirmer le départ');
    expect(m.partie).toBe(true);
    expect(s.canPress('Je suis arrivé'), ecran(s)).toBe(true);

    m.gardien = 'courier:rider-autre';
    m.course = false;
    await s.poll();
    expect(s.texts().length, 'the tree survived the poll').toBeGreaterThan(0);
    expect(s.shows(FERMEE), `the rider is told why the course left: ${ecran(s)}`).toBe(true);
    expect(s.shows(AIDE), `and what to do: ${ecran(s)}`).toBe(true);
    expect(s.shows(REPRISE) || s.shows(GARDE), 'one card, the one that is true').toBe(false);
    expect(s.canPress('SOS'), 'SOS stays pressable over the card').toBe(true);

    expect(s.canPress('Fermer'), ecran(s)).toBe(true);
    await s.press('Fermer');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(s.shows(FERMEE), 'the card closed').toBe(false);
    expect(s.shows(AUCUNE), ecran(s)).toBe(true);
    expect(s.canPress('Passer hors ligne'), 'nothing in his hands: the day can end').toBe(true);
    await s.press('Passer hors ligne');
    // Séra R4 (pack R60): the end is asked once, then confirmed.
    expect(s.shows('Passer hors ligne ?'), `the end is asked once: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.press('Passer hors ligne');
    expect(finDeService(w)).toBe(1);
    expect(s.canPress('Passer en ligne'), ecran(s)).toBe(true);
    s.unmount();
  });

  it('taken back at the stall before the seal: « Séra a repris cette course. », the next step, and « Actualiser » clears it once the read lands', async () => {
    const m = monde();
    const { s, w } = await ouvrir(m);
    await s.press('Oui', 2);

    m.course = false;
    await s.poll();
    expect(s.texts().length, 'the tree survived the poll').toBeGreaterThan(0);
    expect(s.shows(REPRISE), `the rider is told why the course left: ${ecran(s)}`).toBe(true);
    expect(s.shows(AIDE), `and what to do: ${ecran(s)}`).toBe(true);
    expect(s.shows(FERMEE) || s.shows(GARDE), 'one card, the one that is true').toBe(false);
    expect(s.canPress('Envoyer la vérification'), 'the stall left with the course').toBe(false);
    expect(s.canPress('SOS'), 'SOS stays pressable over the card').toBe(true);

    // R15: no « Fermer »; the one way on is a fresh read, which closes the card.
    expect(s.shows('Fermer'), ecran(s)).toBe(false);
    await s.press('Actualiser');
    await s.settle();
    expect(s.shows(REPRISE), 'the card closed').toBe(false);
    expect(s.shows(AUCUNE), ecran(s)).toBe(true);
    expect(s.canPress('Passer hors ligne')).toBe(true);
    expect(w.calls.some((c) => c.path === '/rider/verification'), 'nothing was sent for a course he never checked').toBe(false);
    s.unmount();
  });

  it('control — a course this phone handed to the buyer leaves with no card: the waiting screen, and the day can end', async () => {
    const m = monde();
    const { s, w } = await ouvrir(m);
    await scelle(s, m);
    await s.press('Confirmer le départ');
    await s.press('Je suis arrivé');
    // Pack R33 « Arrivée chez la cliente », then R35 on a prepaid order.
    await s.press("Continuer l'inspection");
    if (s.canPress('Continuer la remise')) await s.press('Continuer la remise');
    expect(s.shows('Code de remise'), ecran(s)).toBe(true);
    await s.type(DROP);
    await s.press('Valider le code');
    expect(m.livree).toBe(true);
    expect(s.shows('Livré. Merci.'), ecran(s)).toBe(true);
    await s.press('Revenir en service');

    m.course = false;
    await s.poll();
    expect(s.texts().length, 'the tree survived the poll').toBeGreaterThan(0);
    expect(s.shows(AUCUNE), ecran(s)).toBe(true);
    expect(s.shows(FERMEE) || s.shows(REPRISE) || s.shows(GARDE), `no card after his own delivery: ${ecran(s)}`).toBe(false);
    expect(s.canPress('Passer hors ligne')).toBe(true);
    await s.press('Passer hors ligne');
    // Séra R4 (pack R60): the end is asked once, then confirmed.
    expect(s.shows('Passer hors ligne ?'), `the end is asked once: ${JSON.stringify(s.texts())}`).toBe(true);
    await s.press('Passer hors ligne');
    expect(finDeService(w)).toBe(1);
    s.unmount();
  });
});

describe('the end he has just made stays said until he closes it', () => {
  it('delivered, and the next read takes the course away before he pressed anything: « Livré. Merci. » stays, read after read; « Fermer » clears it and the day can end', async () => {
    const m = monde();
    const { s, w } = await ouvrir(m);
    await remets(s, m);

    m.course = false;
    await s.poll();
    expect(s.texts().length, 'the tree survived the poll').toBeGreaterThan(0);
    expect(s.shows(LIVRE), `his delivery is still said: ${ecran(s)}`).toBe(true);
    expect(s.shows(CONFIRME), `and who confirmed it: ${ecran(s)}`).toBe(true);
    expect(s.shows(AUCUNE), `he is waiting for the next course: ${ecran(s)}`).toBe(true);
    expect(s.shows(FERMEE) || s.shows(REPRISE) || s.shows(GARDE), 'one card, the one that is true').toBe(false);
    expect(s.shows(AIDE), 'nothing asks him to keep a parcel he handed over').toBe(false);
    expect(s.canPress('SOS')).toBe(true);
    await s.poll(3);
    expect(s.shows(LIVRE), `a minute later, still said: ${ecran(s)}`).toBe(true);

    expect(s.canPress('Fermer'), ecran(s)).toBe(true);
    await s.press('Fermer');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(s.shows(LIVRE), 'the card closed').toBe(false);
    expect(s.shows(AUCUNE), ecran(s)).toBe(true);
    await s.poll();
    expect(s.shows(LIVRE), 'closed for good').toBe(false);
    await s.press('Passer hors ligne');
    await s.press('Passer hors ligne');
    expect(finDeService(w)).toBe(1);
    s.unmount();
  });

  it('« Revenir en service » pressed, and that very read takes the course away: he has read it, no card comes back', async () => {
    const m = monde();
    const { s } = await ouvrir(m);
    await remets(s, m);
    m.course = false;
    await s.press('Revenir en service');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(s.shows(AUCUNE), ecran(s)).toBe(true);
    expect(s.shows(LIVRE), `closed by his own tap: ${ecran(s)}`).toBe(false);
    await s.poll();
    expect(s.shows(LIVRE) || s.shows(FERMEE) || s.shows(REPRISE), ecran(s)).toBe(false);
    s.unmount();
  });

  it('control — delivered, then another rider signs in on the same phone: the end of a course that was not his is not said', async () => {
    const m = monde();
    const { s } = await ouvrir(m);
    await remets(s, m);
    m.course = false;
    await s.poll();
    expect(s.shows(LIVRE), ecran(s)).toBe(true);
    m.codeRepris = true;
    await s.poll();
    expect(s.shows('Me reconnecter'), `back to the sign-in: ${ecran(s)}`).toBe(true);
    m.codeRepris = false;
    m.qui = 'rider-autre-telephone';
    await s.type('SR-BBBB-BBBB-BBBB');
    await s.press('Me reconnecter');
    expect(s.shows(LIVRE), `another rider's delivery: ${ecran(s)}`).toBe(false);
    expect(s.shows(AUCUNE), ecran(s)).toBe(true);
    s.unmount();
  });
});

describe('the card outlives a kill: the phone remembers the course it last carried', () => {
  /** Imported after the module reset, so the disk this test reads is the disk the app writes to. */
  let disk: typeof import('./doubles/expo-file-system');
  beforeEach(async () => {
    disk = await import('./doubles/expo-file-system');
  });

  /** The phone is killed and opened again: only what is on its disk and the session survive. */
  async function relancer(s: Screen, m: Monde, code = CODE) {
    s.unmount();
    const w = wire([logistics(m), custody(m)]);
    const s2 = await mountRider();
    await s2.type(code);
    await s2.press('Me connecter');
    return { s: s2, w };
  }

  it('taken back at the stall while the app was killed: the relaunch says « Séra a repris cette course. » and the next step; « Actualiser » clears it, and the launch after says nothing', async () => {
    const m = monde();
    const { s } = await ouvrir(m);
    await s.press('Oui', 2);
    m.course = false;

    const r = await relancer(s, m);
    expect(r.s.texts().length, 'the tree survived the launch').toBeGreaterThan(0);
    expect(r.s.shows(REPRISE), `the rider is told why the course left: ${ecran(r.s)}`).toBe(true);
    expect(r.s.shows(AIDE), ecran(r.s)).toBe(true);
    expect(r.s.shows(FERMEE) || r.s.shows(GARDE), 'one card, the one that is true').toBe(false);
    await r.s.press('Actualiser');
    await r.s.settle();
    expect(r.s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(r.s.shows(REPRISE), 'the card closed').toBe(false);
    expect(r.s.shows(AUCUNE), ecran(r.s)).toBe(true);

    const r2 = await relancer(r.s, m);
    expect(r2.s.shows(AUCUNE), ecran(r2.s)).toBe(true);
    expect(r2.s.shows(REPRISE) || r2.s.shows(FERMEE), 'said once, and closed').toBe(false);
    r2.s.unmount();
  });

  it('on the road, the package passed to another hand while the app was killed: the relaunch says « Séra a fermé cette course. »; the phone keeps no code, seal or pickup code', async () => {
    const m = monde();
    const { s } = await ouvrir(m);
    await scelle(s, m);
    await s.press('Confirmer le départ');
    m.gardien = 'courier:rider-autre';
    m.course = false;

    const r = await relancer(s, m);
    expect(r.s.texts().length, 'the tree survived the launch').toBeGreaterThan(0);
    expect(r.s.shows(FERMEE), `the rider is told why the course left: ${ecran(r.s)}`).toBe(true);
    expect(r.s.shows(AIDE), ecran(r.s)).toBe(true);
    expect(r.s.shows(REPRISE) || r.s.shows(GARDE), 'one card, the one that is true').toBe(false);
    expect(r.s.canPress('Fermer'), ecran(r.s)).toBe(true);

    const fichiers = disk.__files();
    for (const nom of ['sera-act-memory.json', 'sera-derniere-course.json']) {
      for (const secret of [CODE, PICKUP, SEAL, DROP]) expect(fichiers[nom] ?? '', `no secret on the phone: ${nom}`).not.toContain(secret);
    }
    const octets = fichiers['sera-derniere-course.json'] ?? '';
    expect(Object.keys(JSON.parse(octets)['derniere-course.v1']).sort(), 'the course, the rider and two flags, nothing else').toEqual(['finie', 'orderId', 'riderId', 'tenue']);
    r.s.unmount();
  });

  it('control — another rider signs in on the same phone after the kill: no card about a course that was not his', async () => {
    const m = monde();
    const { s } = await ouvrir(m);
    await s.press('Oui', 2);
    m.course = false;
    m.qui = 'rider-autre-telephone';

    const r = await relancer(s, m, 'SR-WXYZ-WXYZ-WXYZ');
    expect(r.s.texts().length, 'the tree survived the launch').toBeGreaterThan(0);
    expect(r.s.shows(AUCUNE), ecran(r.s)).toBe(true);
    expect(r.s.shows(REPRISE) || r.s.shows(FERMEE), `another rider's course is not said: ${ecran(r.s)}`).toBe(false);
    r.s.unmount();
  });

  it('control — a course this phone handed to the buyer, then a kill: the relaunch shows no card', async () => {
    const m = monde();
    const { s } = await ouvrir(m);
    await scelle(s, m);
    await s.press('Confirmer le départ');
    await s.press('Je suis arrivé');
    // Pack R33 « Arrivée chez la cliente », then R35 on a prepaid order.
    await s.press("Continuer l'inspection");
    if (s.canPress('Continuer la remise')) await s.press('Continuer la remise');
    await s.type(DROP);
    await s.press('Valider le code');
    expect(m.livree).toBe(true);
    m.course = false;

    const r = await relancer(s, m);
    expect(r.s.texts().length, 'the tree survived the launch').toBeGreaterThan(0);
    expect(r.s.shows(AUCUNE), ecran(r.s)).toBe(true);
    expect(r.s.shows(FERMEE) || r.s.shows(REPRISE) || r.s.shows(GARDE), `no card after his own delivery: ${ecran(r.s)}`).toBe(false);
    r.s.unmount();
  });
});
