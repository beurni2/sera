import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route, type Screen, type Wire } from './rendu';
import { __resetFiles } from './doubles/expo-file-system';
import { accepte, affectation, moi } from './doubles/reponses-sera';

/**
 * ═══ SÉRA R4 · PHASE 2 — SIGN-IN AND START OF SERVICE, DRIVEN ═══
 *
 * The pack's access and service states (R01–R12, R60–R62, R67) on the WIRED
 * build, the one the founder's preview runs: the real screen mounted, the real
 * controls pressed, the real ports called. Only the wire is faked, and every
 * answer is one the logistics door really gives (judged by the harness); no
 * app code is stubbed. What each test asks is the four questions of the law:
 * the tree survives the tap, the one action is there and pressable, an act
 * with no answer leaves a way on, and the rider reaches the next state.
 *
 * Words follow the founder's card of 2026-12-17: « Passer en ligne » /
 * « Passer hors ligne », not the pack's « Commencer / Terminer mon service ».
 *
 * ⚠ BOUND: nothing here claims anything about appearance.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const NEW_CODE = 'SR-PQRS-TVWX-YZ23';
const BAD = 'SR-ZZZZ-ZZZZ-ZZZZ';

interface Monde {
  certified: boolean;
  privacyAckOk: boolean;
  shift: 'on_shift' | 'off_shift';
  /** The code logistics knows today; any other code hears 401. */
  live: string;
  /** What the end door answers instead of ending: a refusal by name. */
  finRefus: 'custody_would_be_orphaned' | 'custody_unverifiable' | null;
  /** Custody could not be read for a package the manifest reads. */
  gardeInconnue: boolean;
  /** A course logistics offers him (the proposal), or none. */
  proposee: boolean;
  /** He accepted that course: logistics now reads it acknowledged. */
  acceptee: boolean;
}

const monde = (o: Partial<Monde> = {}): Monde => ({
  certified: true,
  privacyAckOk: true,
  shift: 'off_shift',
  live: CODE,
  finRefus: null,
  gardeInconnue: false,
  proposee: false,
  acceptee: false,
  ...o,
});

function logistics(m: Monde, auth: () => string): Route {
  const unauthorized = { status: 401, json: { error: 'unauthorized' } };
  return (path) => {
    if (!path.startsWith('/rider/')) return null;
    if (auth() !== m.live) return unauthorized;
    if (path === '/rider/moi') {
      return moi({
        certified: m.certified,
        privacyAckOk: m.privacyAckOk,
        shift: m.shift,
        assignment: m.proposee
          ? affectation({
              assignmentId: 'as-r4', taskId: 'task-r4', orderId: 'ord-r4',
              status: m.acceptee ? 'acknowledged' : 'active_unacknowledged',
              // Her voice and the stall code only once accepted (the Worker's bound).
              repereAudioRef: m.acceptee ? 'media/11111111-2222-4333-8444-555555555555' : null,
              codeRamassage: m.acceptee ? 'ABC-DEF' : null,
            })
          : null,
        ...(m.gardeInconnue
          ? {
              manifest: {
                id: 'man-rider-rendu', riderId: 'rider-rendu', version: 1, status: 'active',
                orderedStops: [], custodyInventory: [], stops: [], currentStop: null,
                custodyReadings: [{ orderId: 'ord-lu-nulle-part', reading: 'inconnue', asOf: null }],
              },
            }
          : {}),
      });
    }
    if (path === '/rider/assignment/ack' && m.proposee) {
      const duplicate = m.acceptee;
      m.acceptee = true;
      return accepte({ duplicate });
    }
    if (path === '/rider/ack-privacy') {
      m.privacyAckOk = true;
      return { status: 200, json: { ok: true, noticeVersion: 'privacy-notice.v1' } };
    }
    if (path === '/rider/shift/start') {
      m.shift = 'on_shift';
      return { status: 200, json: { ok: true, state: { status: 'on_shift', startedAt: '2026-12-17T09:00:00.000Z', confirmedBy: 'server' }, pending: false } };
    }
    if (path === '/rider/shift/end') {
      if (m.finRefus === 'custody_unverifiable') return { status: 503, json: { ok: false, reason: m.finRefus } };
      if (m.finRefus !== null) return { status: 409, json: { ok: false, reason: m.finRefus } };
      m.shift = 'off_shift';
      return { status: 200, json: { ok: true, state: { status: 'off_shift' }, pending: false } };
    }
    return null;
  };
}

/** The phone's network, held or cut for one path — the wire as the phone
 *  meets it: a reply that is late, or a reply that never comes back after the
 *  door already acted on the request. */
interface Tenue {
  path: string;
  mode: 'retard' | 'perdue';
  release?: Promise<void>;
}

let reseau: typeof import('./doubles/expo-network');
let tenue: Tenue | null = null;
let auth = '';

function brancher(m: Monde): Wire {
  const w = wire([logistics(m, () => auth)]);
  const inner = globalThis.fetch;
  (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit) => {
    const path = new URL(input, 'http://sera.test').pathname;
    const h = (init?.headers ?? {}) as Record<string, string>;
    auth = (h['Authorization'] ?? '').replace(/^Bearer /, '');
    const t = tenue !== null && tenue.path === path ? tenue : null;
    if (t === null) return inner(input, init);
    tenue = null;
    if (t.mode === 'perdue') {
      // The door hears it and acts; the answer is lost on the way back.
      await inner(input, init);
      throw new TypeError('Network request failed');
    }
    await t.release;
    return inner(input, init);
  };
  return w;
}

function verrou(): { release: Promise<void>; open: () => void } {
  let open = (): void => undefined;
  const release = new Promise<void>((r) => {
    open = r;
  });
  return { release, open };
}

const ecran = (s: Screen): string => JSON.stringify(s.texts());
const appels = (w: Wire, path: string): number => w.calls.filter((c) => c.path === path).length;
const champ = (s: Screen): { props: Record<string, unknown> }[] =>
  s.tree.root.findAllByType('TextInput' as never) as unknown as { props: Record<string, unknown> }[];

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  __resetFiles();
  wiredEnv();
  tenue = null;
  reseau = await import('./doubles/expo-network');
  reseau.__retablir();
});
afterEach(() => {
  vi.useRealTimers();
});

async function connecte(m: Monde): Promise<{ s: Screen; w: Wire }> {
  const w = brancher(m);
  const s = await mountRider();
  await s.type(CODE);
  await s.press('Me connecter');
  return { s, w };
}

describe('R01–R05 · the sign-in', () => {
  it('R01: one labelled field, the confidentiality line, « Me connecter », SOS in its own region, no tab and no shift claimed', async () => {
    brancher(monde());
    const s = await mountRider();
    expect(s.shows('Connexion'), ecran(s)).toBe(true);
    expect(s.shows("Code d'accès coursier")).toBe(true);
    expect(s.shows('Gardez ce code pour vous.')).toBe(true);
    expect(s.shows('Accès coursier'), 'the dock names where he is').toBe(true);
    expect(s.canPress('Me connecter')).toBe(true);
    expect(s.canPress('SOS'), 'SOS is reachable before any sign-in').toBe(true);
    expect(s.canPress('Courses'), 'no destination before authorization').toBe(false);
    expect(s.shows('Nouvelle course'), 'no course claimed above the field').toBe(false);
    expect(s.shows('En ligne')).toBe(false);
    expect(s.shows('Hors ligne')).toBe(false);
    expect(champ(s)).toHaveLength(1);
  });

  it('R02 then R03: a refused code is named under the field, which keeps what he typed; a dead network is never called a bad code and sends nothing', async () => {
    const w = brancher(monde());
    const s = await mountRider();
    await s.type(BAD);
    await s.press('Me connecter');
    expect(s.shows('Ce code ne marche pas.'), ecran(s)).toBe(true);
    expect(s.shows('Demandez un nouveau code à Séra.')).toBe(true);
    expect(champ(s)[0]!.props['value'], 'the field stays editable with what he typed').toBe(BAD);
    expect(s.canPress('Réessayer')).toBe(true);

    reseau.__couper();
    await s.settle();
    const avant = appels(w, '/rider/moi');
    await s.type(CODE);
    await s.press('Réessayer');
    expect(s.shows('Pas de réseau.'), ecran(s)).toBe(true);
    expect(s.shows('Ce code ne marche pas.'), 'offline is not a dead code').toBe(false);
    expect(appels(w, '/rider/moi'), 'nothing left the phone').toBe(avant);

    reseau.__retablir();
    await s.settle();
    await s.press('Réessayer');
    expect(s.canPress('Passer en ligne'), ecran(s)).toBe(true);
  });

  it('R03: Séra does not answer the sign-in — said as « not your code », the field keeps the code, and « Réessayer » goes again', async () => {
    const w = brancher(monde());
    const s = await mountRider();
    tenue = { path: '/rider/moi', mode: 'perdue' };
    await s.type(CODE);
    await s.press('Me connecter');
    for (let i = 0; i < 2; i += 1) await s.settle();
    expect(s.shows('Séra ne répond pas.'), ecran(s)).toBe(true);
    expect(s.shows("Ce n'est pas votre code.")).toBe(true);
    expect(s.shows('Ce code ne marche pas.')).toBe(false);
    expect(champ(s)[0]!.props['value']).toBe(CODE);
    await s.press('Réessayer');
    expect(s.canPress('Passer en ligne'), ecran(s)).toBe(true);
    expect(appels(w, '/rider/moi')).toBe(2);
  });

  it('R04 then R05: while Séra checks, the wait is said and no second tap goes; the answer leads straight to the next real step, no « Continuer » in between', async () => {
    const w = brancher(monde());
    const s = await mountRider();
    const lent = verrou();
    tenue = { path: '/rider/moi', mode: 'retard', release: lent.release };
    await s.type(CODE);
    await s.press('Me connecter');
    expect(s.shows('Séra vérifie votre code…'), ecran(s)).toBe(true);
    // The button is there, carries the wait, and refuses a second tap.
    await expect(s.press('Séra vérifie votre code…'), 'a second tap is refused').rejects.toThrow(/disabled/);
    expect(champ(s)[0]!.props['editable'], 'the field is locked too').toBe(false);

    lent.open();
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.texts().length, 'the tree survived').toBeGreaterThan(0);
    expect(s.canPress('Passer en ligne'), ecran(s)).toBe(true);
    expect(s.canPress('Continuer')).toBe(false);
    expect(appels(w, '/rider/moi')).toBe(1);
  });
});

describe('R06–R08 · what must be true before going on line', () => {
  it('R06: not certified — the prerequisite is named, no way on line, « Actualiser » reads the session and moves on once Séra certifies', async () => {
    const m = monde({ certified: false });
    const { s, w } = await connecte(m);
    expect(s.shows('Certification requise'), ecran(s)).toBe(true);
    expect(s.shows('Votre certification est requise pour passer en ligne.')).toBe(true);
    expect(s.shows('Service indisponible')).toBe(true);
    expect(s.shows('Accès coursier')).toBe(true);
    expect(s.canPress('Passer en ligne'), 'an uncertified rider is never offered the start').toBe(false);

    // No network: the read is not made, and the sentence says so — never
    // « rien n'a changé » about a state nobody could read.
    reseau.__couper();
    await s.press('Actualiser');
    for (let i = 0; i < 2; i += 1) await s.settle();
    expect(s.shows('Pas de réseau. Actualisez quand le réseau revient.'), ecran(s)).toBe(true);
    expect(s.shows("Rien n'a changé")).toBe(false);
    reseau.__retablir();

    m.certified = true;
    const avant = appels(w, '/rider/moi');
    await s.press('Actualiser');
    expect(appels(w, '/rider/moi')).toBe(avant + 1);
    expect(s.canPress('Passer en ligne'), ecran(s)).toBe(true);
    expect(appels(w, '/rider/shift/start'), 'reading the session never starts a shift').toBe(0);
  });

  it('R07 then R08: the notice in full with its version; an acceptance that did not reach Séra keeps service shut; « Réessayer » records it', async () => {
    const m = monde({ privacyAckOk: false });
    const { s, w } = await connecte(m);
    expect(s.shows('Vos données pendant le service'), ecran(s)).toBe(true);
    expect(s.shows('Séra suit votre position en service seulement')).toBe(true);
    expect(s.shows('Version de la notice : 1')).toBe(true);
    expect(s.canPress('Passer en ligne')).toBe(false);

    reseau.__couper();
    await s.settle();
    await s.press('Accepter les conditions');
    expect(s.shows('Conditions non enregistrées'), ecran(s)).toBe(true);
    expect(s.shows("Votre accord n'est pas encore enregistré.")).toBe(true);
    expect(s.shows('Version de la notice : 1'), 'the version stays said').toBe(true);
    expect(s.canPress('Passer en ligne')).toBe(false);
    expect(appels(w, '/rider/ack-privacy')).toBe(0);

    reseau.__retablir();
    await s.settle();
    await s.press('Réessayer');
    expect(appels(w, '/rider/ack-privacy')).toBe(1);
    expect(s.canPress('Passer en ligne'), ecran(s)).toBe(true);
  });
});

describe('R07 · a 401 on the acceptance', () => {
  it('is the revoked code (R67), and the new code starts clean — no « Conditions non enregistrées » left over', async () => {
    const m = monde({ privacyAckOk: false });
    const { s } = await connecte(m);
    reseau.__couper();
    await s.settle();
    await s.press('Accepter les conditions');
    expect(s.shows('Conditions non enregistrées'), ecran(s)).toBe(true);
    reseau.__retablir();
    await s.settle();
    m.live = NEW_CODE;
    await s.press('Réessayer');
    expect(s.shows('Accès expiré ou révoqué.'), ecran(s)).toBe(true);
    await s.type(NEW_CODE);
    await s.press('Me reconnecter');
    expect(s.shows('Vos données pendant le service'), ecran(s)).toBe(true);
    expect(s.shows('Conditions non enregistrées'), 'nothing from the old code greets the new one').toBe(false);
    expect(s.canPress('Accepter les conditions')).toBe(true);
  });
});

describe('R09–R12 · going on line', () => {
  it('R09, R10, R12: the off-line facts, the wait while Séra answers (still off line), then « En attente d’une course » with the custody read', async () => {
    const m = monde();
    const { s, w } = await connecte(m);
    expect(s.shows('Passer en ligne'), ecran(s)).toBe(true);
    expect(s.shows('Vous êtes hors ligne.')).toBe(true);
    expect(s.shows('Accès confirmé')).toBe(true);
    expect(s.shows('Boss')).toBe(true);
    expect(s.shows('Certifié par Séra')).toBe(true);

    const lent = verrou();
    tenue = { path: '/rider/shift/start', mode: 'retard', release: lent.release };
    await s.press('Passer en ligne');
    expect(s.shows("En attente de Séra. Vous restez hors ligne jusqu'à sa réponse."), ecran(s)).toBe(true);
    expect(s.shows('En ligne · confirmé par Séra'), 'pending is not on line').toBe(false);
    expect(s.canPress('Un instant…')).toBe(false);

    lent.open();
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows("En attente d'une course"), ecran(s)).toBe(true);
    expect(s.shows('En ligne · confirmé par Séra')).toBe(true);
    expect(s.shows('Votre course suivante va venir ici.')).toBe(true);
    expect(s.shows('Aucun colis sous votre garde.')).toBe(true);
    expect(s.canPress('Actualiser')).toBe(true);
    expect(s.canPress('Passer hors ligne')).toBe(true);
    expect(appels(w, '/rider/shift/start')).toBe(1);
  });

  it('R11: the start reached Séra but the answer was lost — nothing is claimed, the start is not offered again, « Actualiser » shows the truth; the start went ONCE', async () => {
    const m = monde();
    const { s, w } = await connecte(m);
    tenue = { path: '/rider/shift/start', mode: 'perdue' };
    await s.press('Passer en ligne');
    for (let i = 0; i < 2; i += 1) await s.settle();
    expect(s.shows('Réponse non confirmée'), ecran(s)).toBe(true);
    expect(s.shows("Séra n'a pas confirmé. Actualisez avant de réessayer.")).toBe(true);
    expect(s.shows('État à vérifier')).toBe(true);
    expect(s.canPress('Passer en ligne'), 'no second start before the session is read').toBe(false);
    expect(s.shows('En ligne · confirmé par Séra')).toBe(false);

    // Séra still silent: the read says so, and the screen stays.
    tenue = { path: '/rider/moi', mode: 'perdue' };
    await s.press('Actualiser');
    for (let i = 0; i < 2; i += 1) await s.settle();
    expect(s.shows('Pas de réponse de Séra.'), ecran(s)).toBe(true);
    expect(s.shows('Réponse non confirmée')).toBe(true);

    await s.press('Actualiser');
    expect(s.shows("En attente d'une course"), ecran(s)).toBe(true);
    expect(s.shows('En ligne · confirmé par Séra')).toBe(true);
    expect(appels(w, '/rider/shift/start'), 'never resent').toBe(1);
  });

  it('offline: the start is not sent, the screen says nothing changed, and the same button works once the network is back', async () => {
    const { s, w } = await connecte(monde());
    reseau.__couper();
    await s.settle();
    await s.press('Passer en ligne');
    expect(s.shows("Pas de réseau. Rien n'a changé."), ecran(s)).toBe(true);
    expect(s.shows('Vous êtes hors ligne.')).toBe(true);
    expect(appels(w, '/rider/shift/start')).toBe(0);

    reseau.__retablir();
    await s.settle();
    await s.press('Passer en ligne');
    expect(s.shows('En ligne · confirmé par Séra'), ecran(s)).toBe(true);
    expect(appels(w, '/rider/shift/start')).toBe(1);
  });

  it('R12: a custody read Séra could not make is never « aucun colis »', async () => {
    const { s } = await connecte(monde({ shift: 'on_shift', gardeInconnue: true }));
    expect(s.shows("Séra n'a pas pu vérifier vos colis pour l'instant."), ecran(s)).toBe(true);
    expect(s.shows('Aucun colis sous votre garde.')).toBe(false);
    await s.press('Passer hors ligne');
    expect(s.shows("Séra n'a pas pu vérifier vos colis pour l'instant."), 'the confirmation says it too').toBe(true);
    expect(s.shows('Aucun colis sous votre garde.')).toBe(false);
  });
});

describe('pack 02 — Android Back on « Passer hors ligne ? »', () => {
  it('Back dismisses the question like « Rester en ligne » and sends nothing; once the end is on its way, Back no longer takes it back', async () => {
    const m = monde({ shift: 'on_shift' });
    const { s, w } = await connecte(m);
    let back = await s.back();
    expect(back.reached, 'nobody listens for Back').toBeGreaterThan(0);
    expect(back.handled, 'Back was kept with nothing on top').toBe(false);

    await s.press('Passer hors ligne');
    expect(s.shows('Passer hors ligne ?'), ecran(s)).toBe(true);
    back = await s.back();
    expect(back.handled).toBe(true);
    expect(s.shows('Passer hors ligne ?'), 'Back did not dismiss the question').toBe(false);
    expect(s.shows("En attente d'une course"), ecran(s)).toBe(true);
    expect(appels(w, '/rider/shift/end'), 'Back ended his day').toBe(0);

    const v = verrou();
    tenue = { path: '/rider/shift/end', mode: 'retard', release: v.release };
    await s.press('Passer hors ligne');
    await s.press('Passer hors ligne');
    expect(tenue, 'the end did not leave').toBeNull();
    back = await s.back();
    // Kept, and nothing done: the question is no longer his to dismiss, and
    // the phone does not leave in the middle of the write either.
    expect(back.handled, 'Back let the phone leave in the middle of the end').toBe(true);
    expect(s.shows('Passer hors ligne ?'), 'Back hid an end on its way').toBe(true);
    v.open();
    for (let i = 0; i < 6; i += 1) await s.settle();
    expect(appels(w, '/rider/shift/end')).toBe(1);
  });

  it('on « Mes courses » Back is the phone\'s, even with the question left open under Service; back on Service, Back dismisses it', async () => {
    const m = monde({ shift: 'on_shift' });
    const { s, w } = await connecte(m);
    await s.press('Passer hors ligne');
    expect(s.shows('Passer hors ligne ?'), ecran(s)).toBe(true);
    await s.press('Mes courses');
    expect(s.shows('Passer hors ligne ?'), ecran(s)).toBe(false);
    const back = await s.back();
    expect(back.handled, 'Back reached a question that is not on screen').toBe(false);
    await s.press('Service');
    expect(s.shows('Passer hors ligne ?'), 'the question was closed behind his back').toBe(true);
    expect((await s.back()).handled).toBe(true);
    expect(s.shows('Passer hors ligne ?'), ecran(s)).toBe(false);
    expect(appels(w, '/rider/shift/end')).toBe(0);
  });
});

describe('pack 09 — « Passer hors ligne ? » starts on the safe answer', () => {
  it('opening the question takes a screen reader to « Rester en ligne », once; staying gives it back to « Passer hors ligne »; while the end is sent, the pending line says it and the button stays quiet', async () => {
    const m = monde({ shift: 'on_shift' });
    const { s, w } = await connecte(m);
    const rn = await import('./doubles/react-native');
    type Cible = { hote: unknown; props: Record<string, unknown> };
    const focus = () => rn.__evenementsAccessibilite().filter((e) => e.type === 'focus').map((e) => e.cible as Cible);
    // The words inside the element the reader was sent to.
    const mots = (x: unknown): string =>
      typeof x === 'string' ? x
        : Array.isArray(x) ? x.map(mots).join('')
        : x !== null && typeof x === 'object' && 'props' in x ? mots((x as { props: { children?: unknown } }).props.children)
        : '';
    const nomDe = (c: Cible): string => mots(c.props['children']);
    const annonces = () => rn.__evenementsAccessibilite().filter((e) => e.type === 'annonce').map((e) => e.cible);
    expect(s.texts(), ecran(s)).toContain('En ligne · confirmé par Séra');
    const avant = focus().length;

    await s.press('Passer hors ligne');
    expect(s.shows('Passer hors ligne ?'), ecran(s)).toBe(true);
    expect(focus().length - avant, 'the reader was not moved, or moved twice').toBe(1);
    const premier = focus()[avant]!;
    expect(premier.props['accessibilityRole']).toBe('button');
    expect(nomDe(premier), 'not taken to the safe answer').toContain('Rester en ligne');
    await s.settle();
    expect(focus().length - avant, 'a re-render moved the reader again').toBe(1);

    await s.press('Rester en ligne');
    expect(focus().length - avant).toBe(2);
    expect(nomDe(focus()[avant + 1]!), 'not given back to the control that asked').toContain('Passer hors ligne');
    expect(appels(w, '/rider/shift/end')).toBe(0);
    expect(annonces(), 'staying is not a new answer from Séra').not.toContain('En ligne · confirmé par Séra');

    const v = verrou();
    tenue = { path: '/rider/shift/end', mode: 'retard', release: v.release };
    await s.press('Passer hors ligne');
    await s.press('Passer hors ligne');
    const ATTENTE = "En attente de Séra. Vous restez en ligne jusqu'à sa réponse.";
    expect(s.texts(), ecran(s)).toContain(ATTENTE);
    const annonce = s.tree.root.findAll((n) => typeof n.type === 'string' && n.props['accessibilityLiveRegion'] === 'polite'
      && n.findAll((x) => x.props['children'] === ATTENTE).length > 0);
    expect(annonce.length, 'the pending line is not announced').toBeGreaterThan(0);
    expect(annonces(), 'the button said the wait too: twice').not.toContain('Un instant…');
    v.open();
    for (let i = 0; i < 6; i += 1) await s.settle();
    expect(appels(w, '/rider/shift/end')).toBe(1);
  });
});

describe('pack 09 — waits and Séra\'s answers are said once', () => {
  const lu = async () => {
    const rn = await import('./doubles/react-native');
    const debut = rn.__evenementsAccessibilite().length;
    return () => rn.__evenementsAccessibilite().slice(debut).filter((e) => e.type === 'annonce').map((e) => e.cible);
  };
  const enDirect = (s: Screen, texte: string): string | undefined =>
    s.tree.root.findAll((n) => typeof n.type === 'string' && n.findAll((x) => x.props['children'] === texte).length > 0)
      .map((n) => n.props['accessibilityLiveRegion'] as string | undefined)
      .find((r) => r === 'polite');

  it('« Passer en ligne »: the pending line says the wait (the button stays quiet); Séra\'s yes is said once when it lands, and not again when his account page closes; the « en ligne » line itself is a standing state', async () => {
    const m = monde();
    const { s } = await connecte(m);
    const annonces = await lu();
    const lent = verrou();
    tenue = { path: '/rider/shift/start', mode: 'retard', release: lent.release };
    await s.press('Passer en ligne');
    const ATTENTE = "En attente de Séra. Vous restez hors ligne jusqu'à sa réponse.";
    expect(s.texts(), ecran(s)).toContain(ATTENTE);
    expect(enDirect(s, ATTENTE), 'the pending line is not announced').toBe('polite');
    expect(annonces(), 'the wait was said twice').toEqual([]);

    lent.open();
    for (let i = 0; i < 4; i += 1) await s.settle();
    const OK = 'En ligne · confirmé par Séra';
    expect(s.texts(), ecran(s)).toContain(OK);
    expect(annonces(), 'Séra\'s yes was not said, or said more than once').toEqual([OK]);
    expect(enDirect(s, OK), 'a standing state is a live region: said again each time its page comes back').toBeUndefined();

    await s.press('Moi');
    await s.press('Fermer');
    for (let i = 0; i < 2; i += 1) await s.settle();
    expect(s.texts(), ecran(s)).toContain(OK);
    expect(annonces(), 'said again when the page came back').toEqual([OK]);
  });

  it('a wait shown only on the button he pressed (« Actualiser » → « Un instant… ») is said once', async () => {
    const m = monde({ shift: 'on_shift' });
    const { s } = await connecte(m);
    const annonces = await lu();
    const lent = verrou();
    tenue = { path: '/rider/moi', mode: 'retard', release: lent.release };
    await s.press('Actualiser');
    expect(s.texts(), ecran(s)).toContain('Un instant…');
    expect(annonces(), 'the wait on the button is silent').toEqual(['Un instant…']);
    await s.settle();
    expect(annonces(), 'said again on a re-render').toEqual(['Un instant…']);
    // His account page opens on the same wait (its own « Un instant… »): not news.
    await s.press('Moi');
    expect(s.texts(), ecran(s)).toContain('Un instant…');
    expect(annonces(), 'a page that opens already waiting said it again').toEqual(['Un instant…']);
    await s.press('Fermer');
    lent.open();
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.texts()).not.toContain('Un instant…');
    expect(annonces()).toEqual(['Un instant…']);
  });
});

describe('R60–R62 · ending the day', () => {
  it('R60: the end is asked once with the custody read and its effect; « Rester en ligne » sends nothing; confirmed, Séra ends it and R62 says so', async () => {
    const m = monde({ shift: 'on_shift' });
    const { s, w } = await connecte(m);
    await s.press('Passer hors ligne');
    expect(s.shows('Passer hors ligne ?'), ecran(s)).toBe(true);
    expect(s.shows('Vous êtes en ligne.')).toBe(true);
    expect(s.shows('Aucun colis sous votre garde.')).toBe(true);
    expect(s.shows('Vous ne recevrez plus de course.')).toBe(true);
    expect(appels(w, '/rider/shift/end'), 'the first tap only asks').toBe(0);

    await s.press('Rester en ligne');
    expect(s.shows("En attente d'une course"), ecran(s)).toBe(true);
    expect(appels(w, '/rider/shift/end')).toBe(0);

    await s.press('Passer hors ligne');
    await s.press('Passer hors ligne');
    expect(appels(w, '/rider/shift/end')).toBe(1);
    expect(s.shows("Vous êtes hors ligne. Votre position n'est plus suivie."), ecran(s)).toBe(true);
    expect(s.canPress('Passer en ligne'), 'the way back').toBe(true);
    expect(m.shift).toBe('off_shift');
  });

  it('R61: Séra refuses the end by name — he stays on line, the sentence says why, « Actualiser » is the way on; the 503 custody read is named too', async () => {
    const m = monde({ shift: 'on_shift', finRefus: 'custody_would_be_orphaned' });
    const { s, w } = await connecte(m);
    await s.press('Passer hors ligne');
    await s.press('Passer hors ligne');
    expect(s.shows('Vous restez en ligne'), ecran(s)).toBe(true);
    expect(s.shows("Vous portez encore un colis. Gardez le colis et appelez Séra.")).toBe(true);
    expect(s.shows('Vous gardez encore un colis.'), 'Séra says he holds one: said under « Vos colis »').toBe(true);
    expect(s.shows('Aucun colis sous votre garde.'), 'never « none » under that refusal').toBe(false);
    expect(s.canPress('Actualiser')).toBe(true);
    expect(s.shows('Vous êtes hors ligne.'), 'never claims the end').toBe(false);
    // The clock's own read does not drop the refusal: only his « Actualiser ».
    await s.poll();
    expect(s.shows('Vous restez en ligne'), ecran(s)).toBe(true);

    await s.press('Actualiser');
    expect(s.shows("En attente d'une course"), ecran(s)).toBe(true);

    m.finRefus = 'custody_unverifiable';
    await s.press('Passer hors ligne');
    await s.press('Passer hors ligne');
    expect(s.shows("Séra n'a pas pu vérifier votre colis. Vous restez en ligne."), ecran(s)).toBe(true);
    expect(s.shows('Vous restez en ligne')).toBe(true);
    expect(s.shows("Séra n'a pas pu vérifier vos colis pour l'instant."), 'an unread custody is said as unread').toBe(true);
    expect(s.shows('Aucun colis sous votre garde.')).toBe(false);
    expect(appels(w, '/rider/shift/end')).toBe(2);
    expect(m.shift).toBe('on_shift');
  });
});

describe('R60 · the end that does not go through', () => {
  it('offline on the confirmation: nothing is sent, nothing changed, the question stays; the same tap works once the network is back', async () => {
    const m = monde({ shift: 'on_shift' });
    const { s, w } = await connecte(m);
    await s.press('Passer hors ligne');
    reseau.__couper();
    await s.settle();
    await s.press('Passer hors ligne');
    expect(s.shows("Pas de réseau. Rien n'a changé."), ecran(s)).toBe(true);
    expect(s.shows('Passer hors ligne ?')).toBe(true);
    expect(appels(w, '/rider/shift/end')).toBe(0);
    reseau.__retablir();
    await s.settle();
    await s.press('Passer hors ligne');
    expect(s.shows("Vous êtes hors ligne. Votre position n'est plus suivie."), ecran(s)).toBe(true);
    expect(appels(w, '/rider/shift/end')).toBe(1);
  });

  it('no answer to the end: R11 names the end as unconfirmed; an older read landing late does not settle it; « Actualiser » does', async () => {
    const m = monde({ shift: 'on_shift' });
    const { s, w } = await connecte(m);
    await s.press('Passer hors ligne');
    // A clock read leaves first and is slow; then the end goes and its answer is lost.
    const lent = verrou();
    tenue = { path: '/rider/moi', mode: 'retard', release: lent.release };
    await s.poll();
    tenue = { path: '/rider/shift/end', mode: 'perdue' };
    await s.press('Passer hors ligne');
    for (let i = 0; i < 2; i += 1) await s.settle();
    expect(s.shows('Réponse non confirmée'), ecran(s)).toBe(true);
    expect(s.shows("Votre passage hors ligne n'est pas confirmé.")).toBe(true);
    lent.open();
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows('Réponse non confirmée'), `a read sent before the end cannot settle it: ${ecran(s)}`).toBe(true);
    await s.press('Actualiser');
    expect(s.shows('Passer en ligne'), ecran(s)).toBe(true);
    expect(appels(w, '/rider/shift/end'), 'never resent').toBe(1);
  });

  it('a course offered while he is asked « Passer hors ligne ? » is shown first, with its acceptance', async () => {
    const m = monde({ shift: 'on_shift' });
    const { s, w } = await connecte(m);
    await s.press('Passer hors ligne');
    expect(s.shows('Passer hors ligne ?')).toBe(true);
    m.proposee = true;
    await s.poll();
    expect(s.canPress('Accepter la course'), ecran(s)).toBe(true);
    expect(s.shows('Passer hors ligne ?')).toBe(false);

    // Accepted, the course is his: the end question is not asked again by
    // itself over it — he asks again, if ever, from his tap.
    await s.press('Accepter la course');
    await s.poll();
    expect(m.acceptee, ecran(s)).toBe(true);
    expect(s.shows('Passer hors ligne ?'), ecran(s)).toBe(false);
    expect(appels(w, '/rider/shift/end')).toBe(0);
  });

  it('a 401 on the end, then a new code: he is not dropped back on the end question', async () => {
    const m = monde({ shift: 'on_shift' });
    const { s } = await connecte(m);
    await s.press('Passer hors ligne');
    m.live = NEW_CODE;
    await s.press('Passer hors ligne');
    expect(s.shows('Accès expiré ou révoqué.'), ecran(s)).toBe(true);
    await s.type(NEW_CODE);
    await s.press('Me reconnecter');
    expect(s.shows("En attente d'une course"), ecran(s)).toBe(true);
    expect(s.shows('Passer hors ligne ?')).toBe(false);
  });
});

describe('R67 · a code Séra revoked', () => {
  it('the next session read hears 401: the code is dropped, the screen says nothing changed for his packages, SOS stays, and a new code carries on', async () => {
    const m = monde({ shift: 'on_shift' });
    const { s } = await connecte(m);
    expect(s.shows("En attente d'une course"), ecran(s)).toBe(true);

    m.live = NEW_CODE;
    await s.poll();
    for (let i = 0; i < 2; i += 1) await s.settle();
    expect(s.shows('Accès expiré ou révoqué.'), ecran(s)).toBe(true);
    expect(s.shows('Rien ne change pour les colis que vous portez.')).toBe(true);
    expect(s.shows('Ce code ne marche pas.'), 'not the sentence for a code he just typed wrong').toBe(false);
    expect(champ(s)[0]!.props['value'], 'the revoked code is not kept on screen').toBe('');
    expect(s.canPress('SOS')).toBe(true);
    expect(s.shows('Accès coursier')).toBe(true);

    await s.type(NEW_CODE);
    await s.press('Me reconnecter');
    expect(s.shows("En attente d'une course"), ecran(s)).toBe(true);
  });

  it('a 401 on the start itself is the same revoked code — never « pas de réponse »', async () => {
    const m = monde();
    const { s, w } = await connecte(m);
    m.live = NEW_CODE;
    await s.press('Passer en ligne');
    expect(appels(w, '/rider/shift/start')).toBe(1);
    expect(s.shows('Accès expiré ou révoqué.'), ecran(s)).toBe(true);
    expect(s.shows('Pas de réponse.')).toBe(false);
    expect(s.shows('Réponse non confirmée')).toBe(false);
  });
});
