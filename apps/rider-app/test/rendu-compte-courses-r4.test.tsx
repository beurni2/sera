import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, type Route, type Screen, type Wire, wiredEnv } from './rendu';
import { __enLecture, __modeChargement } from './doubles/expo-audio';
import { accepte, affectation, LIEU, moi } from './doubles/reponses-sera';

/**
 * ═══ SÉRA R4 · PHASE 8a — « MES COURSES », « MON COMPTE », « CONFIDENTIALITÉ » ═══
 *
 * The pack's history and account pages (R63, R65, R66) on the WIRED build,
 * walked on the real app with the real controls. Only the wire is faked, and
 * every answer is one the logistics door really gives (the harness judges
 * each). What each walk asks is the four questions of the screen law: the
 * tree survives the tap, the one action is there and pressable, an act that
 * fails leaves a way on, and he reaches the next page.
 *
 * What these pages may say is bounded by what the phone can read: his own
 * session (name, access, certification, the notice) and his one current
 * course. Logistics serves no finished courses, so « Mes courses » shows the
 * current course and says plainly that nothing older reaches the phone.
 *
 * ⚠ BOUND: nothing here claims anything about appearance.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const NEW_CODE = 'SR-PQRS-TVWX-YZ23';
const VOIX = 'media/11111111-2222-4333-8444-555555555555';

interface Monde {
  /** The code logistics knows today; any other code hears 401. */
  live: string;
  certifie: boolean;
  notice: boolean;
  shift: 'on_shift' | 'off_shift';
  course: boolean;
  status: 'active_unacknowledged' | 'acknowledged';
  /** Which course Séra offers: a new number is a new course. */
  numero: number;
  /** The packages the ledger places with him. */
  inventaire: string[];
  /** The next reads of his session meet the platform's 503. */
  lecturesEnPanne: number;
  /** The ack door answers nothing readable and does not record the accord. */
  accordMuet: boolean;
  /** Custody could not be read for a package the manifest reads. */
  gardeInconnue: boolean;
}
const monde = (o: Partial<Monde> = {}): Monde => ({
  live: CODE,
  certifie: true,
  notice: true,
  shift: 'on_shift',
  course: false,
  status: 'acknowledged',
  numero: 1,
  inventaire: [],
  lecturesEnPanne: 0,
  accordMuet: false,
  gardeInconnue: false,
  ...o,
});

function logistics(m: Monde, auth: () => string): Route {
  return (path) => {
    if (!path.startsWith('/rider/')) return null;
    if (auth() !== m.live) return { status: 401, json: { error: 'unauthorized' } };
    if (path === '/rider/moi') {
      if (m.lecturesEnPanne > 0) {
        m.lecturesEnPanne -= 1;
        return { status: 503, json: { ok: false } };
      }
      const acceptee = m.status === 'acknowledged';
      return moi({
        certified: m.certifie,
        privacyAckOk: m.notice,
        shift: m.shift,
        assignment: m.course
          ? affectation({
              assignmentId: `as-p8-${String(m.numero)}`,
              taskId: `task-p8-${String(m.numero)}`,
              orderId: `ord-p8-${String(m.numero)}`,
              status: m.status,
              location: LIEU,
              repereAudioRef: acceptee ? VOIX : null,
              codeRamassage: acceptee ? 'ABC-DEF' : null,
            })
          : null,
        manifeste: m.inventaire.length > 0 ? { inventaire: m.inventaire } : {},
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
    if (path === '/rider/assignment/ack' && m.course) {
      if (m.accordMuet) return { status: 503, json: { ok: false } };
      const duplicate = m.status === 'acknowledged';
      m.status = 'acknowledged';
      return accepte({ duplicate });
    }
    return null;
  };
}

let reseau: typeof import('./doubles/expo-network');
let auth = '';

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  const disk = await import('./doubles/expo-file-system');
  disk.__resetFiles();
  reseau = await import('./doubles/expo-network');
  reseau.__retablir();
  __modeChargement(null);
  wiredEnv();
});
afterEach(() => {
  vi.useRealTimers();
});

function brancher(m: Monde): Wire {
  const w = wire([logistics(m, () => auth)]);
  const inner = globalThis.fetch;
  (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit) => {
    const h = (init?.headers ?? {}) as Record<string, string>;
    auth = (h['Authorization'] ?? '').replace(/^Bearer /, '');
    return inner(input, init);
  };
  return w;
}

async function connecte(m: Monde): Promise<{ s: Screen; w: Wire }> {
  const w = brancher(m);
  const s = await mountRider();
  await s.type(CODE);
  await s.press('Me connecter');
  return { s, w };
}

const ecran = (s: Screen): string => JSON.stringify(s.texts());
const lectures = (w: Wire): number => w.calls.filter((c) => c.path === '/rider/moi').length;
const actes = (w: Wire): string[] => w.calls.map((c) => c.path).filter((p) => p !== '/rider/moi');
/** The selected tab, as the dock tells a screen reader. */
const onglet = (s: Screen): string | null => {
  const tabs = s.tree.root.findAll((n) => typeof n.type !== 'string' && n.props['accessibilityRole'] === 'tab');
  const actif = tabs.find((n) => (n.props['accessibilityState'] as { selected?: boolean } | undefined)?.selected === true);
  if (actif === undefined) return null;
  return actif.findAll((n) => typeof n.type === 'string' && typeof n.props['children'] === 'string').map((n) => String(n.props['children'])).join('');
};
const etape = (s: Screen): string | null => {
  const n = s.tree.root.findAll((x) => typeof x.props['accessibilityLabel'] === 'string' && String(x.props['accessibilityLabel']).startsWith('Étape en cours :'));
  return n.length === 0 ? null : String(n[0]!.props['accessibilityLabel']);
};
const HISTORIQUE = "Seule la course en cours s'affiche ici. Vos courses terminées ne sont pas sur ce téléphone.";
/** How many times a text is drawn exactly — a title beside its tab or its dock caption. */
const fois = (s: Screen, texte: string): number => s.texts().filter((x) => x === texte).length;

describe('R63 « Mes courses » — his current course, and nothing invented', () => {
  it('no course: the tab says so with what Séra places with him, says that finished courses do not reach the phone, sends nothing, and goes back to Service', async () => {
    const m = monde();
    const { s, w } = await connecte(m);
    expect(s.texts(), ecran(s)).toContain("En attente d'une course");
    expect(onglet(s)).toBe('Service');
    const avant = lectures(w);

    await s.press('Mes courses');
    expect(fois(s, 'Mes courses'), `the page title beside its tab: ${ecran(s)}`).toBe(2);
    expect(onglet(s)).toBe('Mes courses');
    expect(s.texts()).toContain('Course actuelle');
    expect(s.texts()).toContain('Aucune course en cours.');
    expect(s.texts(), 'the custody read, never a silent nothing').toContain('Aucun colis sous votre garde.');
    expect(s.texts()).toContain(HISTORIQUE);
    expect(s.canPress('Ouvrir la course actuelle'), 'no course to open').toBe(false);
    expect(s.shows("En attente d'une course"), 'Service is left').toBe(false);
    expect(s.canPress('SOS')).toBe(true);
    expect(lectures(w), 'a tab is not a read').toBe(avant);
    expect(actes(w), 'a tab sends nothing').toEqual([]);

    await s.press('Retour au service');
    expect(s.texts(), ecran(s)).toContain("En attente d'une course");
    expect(onglet(s)).toBe('Service');
    await s.press('Mes courses');
    await s.press('Service');
    expect(s.texts(), 'the Service tab goes back too').toContain("En attente d'une course");
  });

  it('a parcel still his with no course: « Aucune course en cours. » never stands alone — the parcel is said, and a read Séra could not make is never « aucun colis »', async () => {
    const m = monde({ inventaire: ['ord-ancien'] });
    const { s } = await connecte(m);
    await s.press('Mes courses');
    expect(s.texts(), ecran(s)).toContain('Aucune course en cours.');
    expect(s.texts()).toContain('Vous gardez encore un colis.');
    expect(s.texts()).toContain('Gardez-le avec vous et appelez Séra.');
    expect(s.shows('Aucun colis sous votre garde.')).toBe(false);
    expect(s.canPress('Retour au service')).toBe(true);
  });

  it('a custody read Séra could not make is said as such, never « aucun colis »', async () => {
    const m = monde({ gardeInconnue: true });
    const { s } = await connecte(m);
    await s.press('Mes courses');
    expect(s.texts(), ecran(s)).toContain('Aucune course en cours.');
    expect(s.texts()).toContain("Séra n'a pas pu vérifier vos colis pour l'instant.");
    expect(s.shows('Aucun colis sous votre garde.')).toBe(false);
  });

  it('a course on its way to the pickup: the card says its page, her note stops when he leaves Service, nothing is sent, and « Ouvrir la course actuelle » brings the same course back', async () => {
    const m = monde({ course: true });
    const { s, w } = await connecte(m);
    expect(s.texts(), ecran(s)).toContain('Aller au ramassage');
    expect(etape(s)).toBe('Étape en cours : Ramassage');
    await s.press('Écouter le repère');
    expect(__enLecture(), 'sound is coming out of the phone').toBe(1);

    await s.press('Mes courses');
    expect(s.texts(), ecran(s)).toContain('Course actuelle');
    expect(s.texts(), 'the card names the page Service shows').toContain('Aller au ramassage');
    expect(s.texts()).toContain(HISTORIQUE);
    expect(__enLecture(), 'the note stopped with its control off screen').toBe(0);
    expect(s.canPress('Écouter le repère'), 'her voice row is Service’s').toBe(false);
    expect(etape(s), 'no stage strip on the record').toBeNull();
    expect(s.canPress('Continuer le ramassage'), 'no course act from this page').toBe(false);
    expect(s.canPress('Retour au service'), 'one way on: the course').toBe(false);
    expect(actes(w), 'nothing sent').toEqual([]);

    await s.press('Ouvrir la course actuelle');
    expect(onglet(s)).toBe('Service');
    expect(etape(s), ecran(s)).toBe('Étape en cours : Ramassage');
    expect(s.canPress('Continuer le ramassage')).toBe(true);
    expect(s.canPress('Écouter le repère')).toBe(true);
    expect(actes(w)).toEqual([]);

    // The account sheet hides her voice row too: the note stops there as well.
    await s.press('Écouter le repère');
    expect(__enLecture(), 'sound is coming out of the phone').toBe(1);
    await s.press('Moi');
    expect(s.texts(), ecran(s)).toContain('Identité');
    expect(__enLecture(), 'the note stopped behind the sheet').toBe(0);
    await s.press('Fermer');
    expect(s.canPress('Écouter le repère'), ecran(s)).toBe(true);
  });

  it('a course offered while he reads « Mes courses » is shown on Service at once — its answer window runs', async () => {
    const m = monde();
    const { s } = await connecte(m);
    await s.press('Mes courses');
    expect(s.texts(), ecran(s)).toContain('Aucune course en cours.');

    m.course = true;
    m.status = 'active_unacknowledged';
    await s.poll();
    for (let i = 0; i < 2; i += 1) await s.settle();
    expect(onglet(s), ecran(s)).toBe('Service');
    expect(s.texts()).toContain('Nouvelle course');
    expect(s.canPress('Accepter la course')).toBe(true);

    // Chosen again after it came, the tab stays chosen: the pull happens once.
    await s.press('Mes courses');
    await s.poll();
    for (let i = 0; i < 2; i += 1) await s.settle();
    expect(onglet(s), ecran(s)).toBe('Mes courses');
    expect(s.texts()).toContain('Nouvelle course');
    expect(s.canPress('Ouvrir la course actuelle')).toBe(true);
  });

  it('a course offered while his account is open closes it and shows the offer', async () => {
    const m = monde();
    const { s } = await connecte(m);
    await s.press('Moi');
    expect(s.texts(), ecran(s)).toContain('Identité');
    m.course = true;
    m.status = 'active_unacknowledged';
    await s.poll();
    for (let i = 0; i < 2; i += 1) await s.settle();
    expect(s.shows('Identité'), ecran(s)).toBe(false);
    expect(s.texts()).toContain('Nouvelle course');
    expect(s.canPress('Accepter la course')).toBe(true);
  });

  it('an « Accepter » with no answer keeps its guard: a failed read from the account never frees it, and is said on the account only', async () => {
    const m = monde({ course: true, status: 'active_unacknowledged', accordMuet: true });
    const { s, w } = await connecte(m);
    m.lecturesEnPanne = 1;
    await s.press('Accepter la course');
    for (let i = 0; i < 2; i += 1) await s.settle();
    expect(s.texts(), ecran(s)).toContain("Votre accord n'est pas confirmé. Séra relit la course.");
    expect(s.canPress('Accepter la course'), 'no second accord before Séra is read').toBe(false);

    await s.press('Moi');
    m.lecturesEnPanne = 1;
    await s.press('Actualiser mon accès');
    for (let i = 0; i < 2; i += 1) await s.settle();
    expect(s.texts(), ecran(s)).toContain('Pas de réponse de Séra. Réessayez dans un moment.');
    await s.press('Fermer');
    expect(s.texts(), ecran(s)).toContain("Votre accord n'est pas confirmé. Séra relit la course.");
    expect(s.shows('Pas de réponse de Séra.'), 'the account’s read is said on the account').toBe(false);
    expect(s.canPress('Accepter la course'), 'still guarded').toBe(false);
    const accords = w.calls.filter((c) => c.path === '/rider/assignment/ack').length;
    expect(accords).toBe(1);

    // A read that lands from the account settles it as Séra says: not received.
    await s.press('Moi');
    expect(s.shows('Pas de réponse de Séra.'), 'a reopened account starts clean').toBe(false);
    await s.press('Actualiser mon accès');
    for (let i = 0; i < 2; i += 1) await s.settle();
    await s.press('Fermer');
    expect(s.texts(), ecran(s)).toContain("Séra n'a pas encore votre accord. Vous pouvez accepter encore.");
    expect(s.canPress('Accepter la course')).toBe(true);
  });
});

describe('R65 « Mon compte » and R66 « Confidentialité » — his own session, nothing more', () => {
  it('« Moi » opens his account: name, access, certification; no tab, the dock names the sheet, SOS stays; « Actualiser mon accès » reads once; « Fermer » goes back where he was', async () => {
    const m = monde();
    const { s, w } = await connecte(m);
    await s.press('Mes courses');
    const avant = lectures(w);

    await s.press('Moi');
    expect(fois(s, 'Mon compte'), `the title, and the dock naming the sheet: ${ecran(s)}`).toBe(2);
    expect(s.texts()).toContain('Identité');
    expect(s.texts()).toContain('Boss');
    expect(s.texts()).toContain('Accès');
    expect(s.texts()).toContain('Séra a reconnu votre code.');
    expect(s.texts()).toContain('Certification');
    expect(s.texts()).toContain('Certifié par Séra');
    expect(onglet(s), 'no tab over the sheet').toBeNull();
    expect(s.canPress('Mes courses')).toBe(false);
    expect(s.canPress('Moi'), 'the sheet does not open itself').toBe(false);
    expect(s.canPress('SOS')).toBe(true);
    expect(lectures(w), 'opening reads nothing').toBe(avant);
    expect(actes(w)).toEqual([]);

    await s.press('Actualiser mon accès');
    for (let i = 0; i < 2; i += 1) await s.settle();
    expect(lectures(w), 'his tap read the session').toBe(avant + 1);
    expect(s.texts(), ecran(s)).toContain('Mon compte');
    expect(actes(w), 'never an act').toEqual([]);

    await s.press('Fermer');
    expect(onglet(s), ecran(s)).toBe('Mes courses');
    expect(s.texts()).toContain('Aucune course en cours.');
  });

  it('« Actualiser mon accès » with no answer or no network names it and keeps the sheet; a read that lands clears it', async () => {
    const m = monde({ lecturesEnPanne: 0 });
    const { s, w } = await connecte(m);
    await s.press('Moi');

    m.lecturesEnPanne = 1;
    await s.press('Actualiser mon accès');
    for (let i = 0; i < 2; i += 1) await s.settle();
    expect(s.texts(), ecran(s)).toContain('Pas de réponse de Séra. Réessayez dans un moment.');
    expect(s.texts()).toContain('Mon compte');
    expect(s.texts(), 'the last confirmed access stays said').toContain('Séra a reconnu votre code.');

    reseau.__couper();
    await s.settle();
    const avant = lectures(w);
    await s.press('Actualiser mon accès');
    for (let i = 0; i < 2; i += 1) await s.settle();
    expect(s.texts(), ecran(s)).toContain('Pas de réseau. Actualisez quand le réseau revient.');
    expect(lectures(w), 'nothing left the phone').toBe(avant);

    reseau.__retablir();
    await s.settle();
    await s.press('Actualiser mon accès');
    for (let i = 0; i < 2; i += 1) await s.settle();
    expect(s.shows('Pas de réseau.'), ecran(s)).toBe(false);
    expect(s.shows('Pas de réponse de Séra.')).toBe(false);
    expect(s.texts()).toContain('Mon compte');
  });

  it('R66: the notice he accepted, in full with its version, nothing to accept again; « Retour au profil » goes back to the account', async () => {
    const m = monde();
    const { s, w } = await connecte(m);
    await s.press('Moi');
    await s.press('Confidentialité');
    expect(s.texts(), ecran(s)).toContain('Confidentialité');
    expect(s.texts()).toContain('Version de la notice : 2');
    expect(s.texts()).toContain('Séra ne voit pas où vous êtes : l\'appli ne lit pas votre position. Si vous avez un souci, dites à Séra où vous êtes. Vos livraisons sont enregistrées pour vous protéger.');
    expect(s.shows("D'accord ?"), 'the question was his, and he answered it').toBe(false);
    expect(s.canPress('Accepter les conditions')).toBe(false);
    expect(s.canPress('SOS')).toBe(true);
    expect(onglet(s)).toBeNull();

    await s.press('Retour au profil');
    expect(s.texts(), ecran(s)).toContain('Mon compte');
    expect(s.canPress('Actualiser mon accès')).toBe(true);
    expect(actes(w)).toEqual([]);
  });

  it('a read that takes the certification back closes the account: the access page is the only page, with no tab and no « Moi »', async () => {
    const m = monde();
    const { s } = await connecte(m);
    await s.press('Moi');
    m.certifie = false;
    await s.press('Actualiser mon accès');
    for (let i = 0; i < 2; i += 1) await s.settle();
    expect(s.texts(), ecran(s)).toContain('Certification requise');
    expect(s.shows('Mon compte')).toBe(false);
    expect(s.canPress('Moi')).toBe(false);
    expect(onglet(s)).toBeNull();
    expect(s.texts()).toContain('Accès coursier');

    m.certifie = true;
    await s.press('Actualiser');
    for (let i = 0; i < 2; i += 1) await s.settle();
    expect(s.texts(), `back on Service, not on the sheet he had open: ${ecran(s)}`).toContain("En attente d'une course");
    expect(s.shows('Identité')).toBe(false);
    expect(onglet(s)).toBe('Service');
  });

  it('a revoked code closes his pages (R67), and the new code opens on Service, not on the page the old one left', async () => {
    const m = monde();
    const { s } = await connecte(m);
    await s.press('Mes courses');
    await s.press('Moi');
    m.live = NEW_CODE;
    await s.press('Actualiser mon accès');
    for (let i = 0; i < 2; i += 1) await s.settle();
    expect(s.texts(), ecran(s)).toContain('Accès expiré ou révoqué.');
    expect(s.shows('Mon compte')).toBe(false);
    expect(s.shows('Boss'), 'no name left on screen').toBe(false);
    expect(s.canPress('Moi')).toBe(false);
    expect(s.canPress('SOS')).toBe(true);

    await s.type(NEW_CODE);
    await s.press('Me reconnecter');
    expect(s.texts(), ecran(s)).toContain("En attente d'une course");
    expect(onglet(s)).toBe('Service');
    expect(s.canPress('Moi')).toBe(true);
  });
});

describe('pack 02 — Android Back closes the account sheet a page at a time, and is the phone\'s own elsewhere', () => {
  it('R66 then Back: his account; Back again: where he was; nothing is read or sent; on Mes courses and on Service Back leaves the app', async () => {
    const m = monde();
    const { s, w } = await connecte(m);
    const avant = lectures(w);
    await s.press('Mes courses');
    await s.press('Moi');
    await s.press('Confidentialité');
    expect(s.texts(), ecran(s)).toContain('Version de la notice : 2');

    let back = await s.back();
    expect(back.reached, 'nobody listens for Back').toBeGreaterThan(0);
    expect(back.handled).toBe(true);
    expect(s.texts(), 'the privacy page stayed on top').not.toContain('Version de la notice : 2');
    expect(s.canPress('Actualiser mon accès'), 'Back went past his account').toBe(true);

    back = await s.back();
    expect(back.handled).toBe(true);
    expect(s.canPress('Actualiser mon accès'), 'Back did not close the account').toBe(false);
    expect(onglet(s), 'Back did not bring him back where he was').toBe('Mes courses');

    // No sheet on top: a tab is not a sheet, and Back is the phone's own.
    back = await s.back();
    expect(back.handled, 'Back was kept on Mes courses').toBe(false);
    expect(onglet(s)).toBe('Mes courses');
    await s.press('Service');
    back = await s.back();
    expect(back.handled, 'Back was kept on Service').toBe(false);
    expect(s.texts(), ecran(s)).toContain("En attente d'une course");
    expect(actes(w), 'Back sent an act').toEqual([]);
    expect(lectures(w), 'Back read the session').toBe(avant);
  });
});

describe('pack 09 — the screen reader on these pages', () => {
  type Cible = { hote: unknown; props: Record<string, unknown> };
  const mots = (x: unknown): string =>
    typeof x === 'string' ? x
      : Array.isArray(x) ? x.map(mots).join(' ')
      : x !== null && typeof x === 'object' && 'props' in x ? mots((x as { props: { children?: unknown } }).props.children)
      : '';
  const focusDepuis = async () => {
    const rn = await import('./doubles/react-native');
    const tous = () => rn.__evenementsAccessibilite().filter((e) => e.type === 'focus').map((e) => e.cible as Cible);
    const debut = tous().length;
    return () => tous().slice(debut);
  };

  it('« Moi » takes the reader to « Mon compte »; « Confidentialité » to its title; back to the button that opened it; closing gives it back to « Moi », Back the same — once each', async () => {
    const m = monde();
    const { s } = await connecte(m);
    const focus = await focusDepuis();
    expect(focus(), 'the reader was moved with no page open').toHaveLength(0);

    await s.press('Moi');
    expect(focus()).toHaveLength(1);
    expect(focus()[0]!.props['accessibilityRole'], 'not taken to a title').toBe('header');
    expect(mots(focus()[0]!.props['children'])).toBe('Mon compte');
    await s.settle();
    expect(focus(), 'a re-render moved the reader again').toHaveLength(1);

    await s.press('Confidentialité');
    expect(focus()).toHaveLength(2);
    expect(focus()[1]!.props['accessibilityRole']).toBe('header');
    expect(mots(focus()[1]!.props['children'])).toBe('Confidentialité');

    await s.press('Retour au profil');
    expect(focus()).toHaveLength(3);
    expect(focus()[2]!.props['accessibilityRole'], 'not given back to the button that opened it').toBe('button');
    expect(mots(focus()[2]!.props['children'])).toBe('Confidentialité');

    await s.press('Fermer');
    expect(focus()).toHaveLength(4);
    expect(focus()[3]!.props['accessibilityLabel'], 'not given back to « Moi »').toBe('Ouvrir mon compte');

    await s.press('Moi');
    expect((await s.back()).handled).toBe(true);
    expect(focus()).toHaveLength(6);
    expect(focus()[5]!.props['accessibilityLabel']).toBe('Ouvrir mon compte');
  });

  it('the course page says its title, then its stage, in the title itself; the strip drawn above it stays silent', async () => {
    // Android reads siblings top to bottom, and the strip is drawn first: a
    // reading order that depends on the tree order would be the stage first.
    const m = monde({ course: true });
    const { s } = await connecte(m);
    expect(etape(s), ecran(s)).toBe('Étape en cours : Ramassage');
    const titres = s.tree.root.findAll((n) => typeof n.type === 'string' && n.props['accessibilityRole'] === 'header' && n.props['children'] === 'Aller au ramassage');
    expect(titres).toHaveLength(1);
    expect(titres[0]!.props['accessibilityLabel'], 'the title does not say the stage after it').toBe('Aller au ramassage. Étape en cours : Ramassage');
    const bandes = s.tree.root.findAll((n) => typeof n.type === 'string' && String(n.props['accessibilityLabel'] ?? '').startsWith('Étape en cours :'));
    expect(bandes).toHaveLength(1);
    expect(bandes[0]!.props['accessibilityElementsHidden'], 'the strip is read on its own, before the title').toBe(true);
    expect(bandes[0]!.props['importantForAccessibility']).toBe('no-hide-descendants');
  });

  it('the line that shows his access code back is for his eyes only; a refusal takes the reader to it, once per answer', async () => {
    const m = monde();
    brancher(m);
    const s = await mountRider();
    await s.type(NEW_CODE);
    const echo = s.tree.root.findAll((n) => typeof n.type === 'string' && n.props['children'] === NEW_CODE);
    expect(echo, 'the code is not shown back for him to compare').toHaveLength(1);
    expect(echo[0]!.props['accessibilityElementsHidden']).toBe(true);
    expect(echo[0]!.props['importantForAccessibility']).toBe('no-hide-descendants');
    const nomme = s.tree.root.findAll((n) => typeof n.props['accessibilityLabel'] === 'string' && String(n.props['accessibilityLabel']).replace(/[^A-Z0-9]/g, '').includes('PQRSTVWXYZ23'));
    expect(nomme, 'something speaks the code').toHaveLength(0);

    const focus = await focusDepuis();
    await s.press('Me connecter');
    expect(s.shows('Ce code ne marche pas'), ecran(s)).toBe(true);
    expect(focus()).toHaveLength(1);
    expect(focus()[0]!.props['accessible'], 'the refusal is not one stop').toBe(true);
    expect(focus()[0]!.props['accessibilityLiveRegion'], 'said twice: by the move and by a live region').toBe('none');
    expect(mots(focus()[0]!.props['children'])).toContain('Ce code ne marche pas');
    await s.settle();
    expect(focus(), 'a re-render moved the reader again').toHaveLength(1);
    await s.type('SR-');
    await s.type(NEW_CODE);
    expect(s.shows('Ce code ne marche pas'), ecran(s)).toBe(true);
    expect(focus(), 'typing moved the reader back to the refusal').toHaveLength(1);

    await s.press('Réessayer');
    expect(s.shows('Ce code ne marche pas'), ecran(s)).toBe(true);
    expect(focus(), 'the same refusal, answered again, was not said').toHaveLength(2);
  });
});

describe('Before access is complete — no destination, no account', () => {
  it('R06 and R07: no « Moi », no tab, the dock says « Accès coursier »; the notice still asks « D’accord ? » before « Accepter les conditions »', async () => {
    const m = monde({ certifie: false, notice: false });
    const { s } = await connecte(m);
    expect(s.texts(), ecran(s)).toContain('Certification requise');
    expect(s.canPress('Moi')).toBe(false);
    expect(onglet(s)).toBeNull();
    expect(s.canPress('Mes courses')).toBe(false);
    expect(s.texts()).toContain('Accès coursier');

    m.certifie = true;
    await s.press('Actualiser');
    for (let i = 0; i < 2; i += 1) await s.settle();
    expect(s.texts(), ecran(s)).toContain('Vos données pendant le service');
    expect(s.texts()).toContain('Séra ne voit pas où vous êtes : l\'appli ne lit pas votre position. Si vous avez un souci, dites à Séra où vous êtes. Vos livraisons sont enregistrées pour vous protéger.');
    expect(s.texts()).toContain("D'accord ?");
    expect(s.canPress('Accepter les conditions')).toBe(true);
    expect(s.canPress('Moi')).toBe(false);
    expect(onglet(s)).toBeNull();
  });
});
