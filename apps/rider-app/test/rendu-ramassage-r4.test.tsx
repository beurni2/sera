import { act } from 'react-test-renderer';
import type { ReactTestInstance } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route, type Screen, type Wire } from './rendu';
import { __modeChargement } from './doubles/expo-audio';
import { accepte, affectation, moi, scelle } from './doubles/reponses-sera';

/**
 * ═══ RENDU — THE STALL, FROM THE CODE TO « PRÊT À PARTIR » (R18–R30) ═══
 *
 * The rider app's pickup screens, walked on the REAL app with the REAL
 * controls: the code he says (R18), the wait for the supplier (R19), the
 * three questions (R20), the supplier's photos (R21), the optional photo
 * after a « Non » (R22/R23), the check on its way (R24), not recorded (R25),
 * refused (R26), the seal registering by itself (R27), the seal not
 * confirmed (R29), and « Prêt à partir » (R30). R28 is said below.
 *
 * The four questions of the screen law, on every one: the tree survives the
 * tap, the one primary action is there, pressable and wired, an act that
 * fails or fires by itself leaves a way on, and he reaches the next screen.
 * The photo itself — the camera, the bytes, the upload — is walked in
 * `rendu-photo-preuve`; here only what the screen says around it.
 *
 * ⚠ THE STAND-INS. `/rider/moi` and the ack door answer from the walk's world
 * in the shapes `affectation()` and `moi()` give — the real Worker's
 * `riderView` bounds: the stall code once he accepted, the check code and the
 * seal once he accepted AND the supplier confirmed. Custody is ONE ledger,
 * as custody-spine answers it (the house fake of `rendu-colis`, for one
 * order): a command id replays its recorded answer verbatim; the pickup code
 * is single-use; a check with any « Non » is the RECORDED refusal (`200
 * kind:'refused'`), answered again to every later check; the seal needs an
 * accepted check, and a seal custody already spent is refused by name
 * (`seal_already_used`); a 503 is the door's
 * `rider_directory_unavailable`. Every answer is judged against the doors'
 * recordings by the harness. Their bound, like every double here: nothing
 * about appearance.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const ORDER = 'ord-r4-p4';
const TASK = 'task-r4-p4';
const PICKUP = 'K7M-9PQ';
const SEAL = 'SC-4K7M-9PQR';
const VOIX = 'media/11111111-2222-4333-8444-555555555555';
const PHOTO = 'media/22222222-3333-4444-8555-666666666666';
const CONFIRME = '2026-12-17T10:00:00.000Z';
const ETAPES = ['Ramassage', 'En route', 'Remise', 'Terminée'];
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
  status: 'active_unacknowledged' | 'acknowledged';
  /** When the supplier confirmed the handover in her console. */
  confirme: string | null;
  /** The check code the Worker carries once the supplier confirmed (`null`: a course composed before it). */
  codeVerification: string | null;
  /** The course's seal (`null`: a course composed before ROUTE-DIRECTE). */
  codeScelle: string | null;
  /** The supplier's readiness photos. */
  photos: string[];
  /** Séra still has the course for him. */
  course: boolean;
  /** Custody's one ledger for the order. */
  verifiee: boolean;
  refusee: boolean;
  codeUse: boolean;
  scellee: boolean;
  /** Custody already spent this seal (`seal_already_used`, a recorded refusal). */
  scelleUtilise: boolean;
  partie: boolean;
  /** The session already says the parcel is with him (logistics' manifest names the delivery stop). */
  gardeLue: boolean;
  recorded: Map<string, { status: number; json: Record<string, unknown> }>;
  /** The next act on these doors meets the door's 503. */
  panne: Set<string>;
}
const monde = (o: Partial<Monde> = {}): Monde => ({
  status: 'active_unacknowledged',
  confirme: null,
  codeVerification: PICKUP,
  codeScelle: SEAL,
  photos: [],
  course: true,
  verifiee: false,
  refusee: false,
  codeUse: false,
  scellee: false,
  scelleUtilise: false,
  partie: false,
  gardeLue: false,
  recorded: new Map(),
  panne: new Set(),
  ...o,
});

function logistics(m: Monde): Route {
  return (path) => {
    if (path === '/rider/moi') {
      if (!m.course) return moi({ assignment: null });
      const acceptee = m.status === 'acknowledged';
      return moi({
        assignment: affectation({
          assignmentId: 'as-r4-p4',
          taskId: TASK,
          orderId: ORDER,
          status: m.status,
          repereAudioRef: acceptee ? VOIX : null,
          preuvePhotoRefs: m.photos,
          codeRamassage: acceptee ? 'ABC-DEF' : null,
          ramassageConfirmeAt: m.confirme,
          // Withheld by `affectation()` until he accepted AND the supplier confirmed — the Worker's bound.
          codeVerification: m.codeVerification,
          codeScelle: m.codeScelle,
        }),
        ...(m.gardeLue ? { manifeste: { etape: 'livraison' as const } } : {}),
      });
    }
    if (path === '/rider/assignment/ack') {
      const duplicate = m.status === 'acknowledged';
      m.status = 'acknowledged';
      return accepte({ duplicate });
    }
    return null;
  };
}

function custody(m: Monde): Route {
  return (path, body) => {
    if (path !== '/rider/verification' && path !== '/rider/custody/begin' && path !== '/rider/transit/depart') return null;
    if (m.panne.delete(path)) return PANNE;
    if (path === '/rider/transit/depart') {
      if (m.partie) return { status: 200, json: { ok: true, status: 'deja', at: '2026-12-17T10:10:00.000Z' } };
      if (!m.scellee) return { status: 409, json: { ok: false, reason: 'custody_not_with_courier' } };
      m.partie = true;
      return { status: 200, json: { ok: true, status: 'departed', at: '2026-12-17T10:10:00.000Z' } };
    }
    const key = `${path}|${String(body?.['command_id'])}`;
    const prior = m.recorded.get(key);
    if (prior !== undefined) return { status: prior.status, json: { ...prior.json, duplicate: true } };
    const commit = (answer: { status: number; json: Record<string, unknown> }) => {
      m.recorded.set(key, answer);
      return answer;
    };
    if (path === '/rider/verification') {
      if (m.refusee) return commit({ status: 200, json: { ok: true, kind: 'refused', ledgerSeq: 1, chainValid: true } });
      if (m.codeUse || body?.['presentedPickupCode'] !== PICKUP) return commit({ status: 409, json: { ok: false, reason: 'pickup_code_refused' } });
      m.codeUse = true;
      const checks = body?.['checkResults'] as Record<string, unknown> | undefined;
      if (checks === undefined || Object.values(checks).some((v) => v !== true)) {
        m.refusee = true;
        return commit({ status: 200, json: { ok: true, kind: 'refused', ledgerSeq: 1, chainValid: true } });
      }
      m.verifiee = true;
      return commit({ status: 200, json: { ok: true, kind: 'accepted', ledgerSeq: 1, chainValid: true } });
    }
    if (!m.verifiee) return commit({ status: 409, json: { ok: false, reason: 'verification_not_accepted' } });
    if (m.scelleUtilise) return commit({ status: 409, json: { ok: false, reason: 'seal_already_used' } });
    // Which seal the act carried is asserted by the walks, on the calls.
    m.scellee = true;
    return commit(scelle({ taskId: TASK, packageId: `pkg-${ORDER}` }));
  };
}

/** Holds every answer at `path` — an act in flight on a slow road — until
 *  the walk lets it go. Installed before the app mounts (its ports keep the
 *  fetch they were given). */
function retenir(path: string): { lacher: () => void } {
  const dessous = globalThis.fetch;
  let lacher!: () => void;
  const porte = new Promise<void>((r) => {
    lacher = r;
  });
  (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    if (new URL(input, 'http://sera.test').pathname === path) await porte;
    return dessous(input, init);
  };
  return { lacher };
}

async function ouvrir(m: Monde, retenue?: string): Promise<{ s: Screen; w: Wire; lacher: () => void }> {
  const w = wire([logistics(m), custody(m)]);
  const { lacher } = retenue === undefined ? { lacher: () => undefined } : retenir(retenue);
  const s = await mountRider();
  await s.type(CODE);
  await s.press('Me connecter');
  return { s, w, lacher };
}

/** A course he accepted, the supplier already confirmed: the stall's checklist. */
async function auControle(o: Partial<Monde> = {}, retenue?: string): Promise<{ s: Screen; w: Wire; m: Monde; lacher: () => void }> {
  const m = monde({ status: 'acknowledged', confirme: CONFIRME, ...o });
  const { s, w, lacher } = await ouvrir(m, retenue);
  return { s, w, m, lacher };
}

async function repondre(s: Screen, reponses: readonly ('Oui' | 'Non')[] = ['Oui', 'Oui', 'Oui']): Promise<void> {
  for (let i = 0; i < reponses.length; i += 1) {
    const r = reponses[i]!;
    await s.press(r, i);
  }
}

const ecran = (s: Screen): string => JSON.stringify(s.texts());
const appels = (w: Wire, path: string) => w.calls.filter((c) => c.path === path);
const idsDe = (w: Wire, path: string): string[] => appels(w, path).map((c) => String(c.body?.['command_id']));

/** The three answers as the radios say them: which one is chosen, per question. */
function choix(s: Screen): string[] {
  const radios = s.tree.root.findAll((n: ReactTestInstance) => n.type === ('Pressable' as never) && n.props['accessibilityRole'] === 'radio');
  return radios.map((r) => {
    const mot = r.findAll((n: ReactTestInstance) => n.type === ('Text' as never)).map((n) => String(n.props['children'])).join('');
    return `${mot}:${String((r.props['accessibilityState'] as { checked?: boolean } | undefined)?.checked === true)}`;
  });
}

/** Whether he can still change his answers: every radio pressable, or none. */
function reponsesModifiables(s: Screen): boolean[] {
  return s.tree.root
    .findAll((n: ReactTestInstance) => n.type === ('Pressable' as never) && n.props['accessibilityRole'] === 'radio')
    .map((r) => r.props['disabled'] !== true && typeof r.props['onPress'] === 'function');
}

/** What every stall screen keeps: the four stages (facts, never buttons), the supplier as holder, SOS. */
function ramassageVisible(s: Screen): void {
  for (const e of ETAPES) {
    expect(s.texts().includes(e), `the stage « ${e} » is drawn: ${ecran(s)}`).toBe(true);
    expect(s.canPress(e), `the stage « ${e} » is a fact, never a button`).toBe(false);
  }
  expect(s.shows('Garde confirmée : fournisseur'), ecran(s)).toBe(true);
  expect(s.shows('Le colis reste chez le fournisseur.'), ecran(s)).toBe(true);
  expect(s.canPress('SOS'), ecran(s)).toBe(true);
  expect(s.canPress('Confirmer le départ'), 'no road before Séra places the parcel with him').toBe(false);
  // His August rule (ROUTE-DIRECTE): the seal registers by itself — no seal tap, ever.
  expect(s.canPress('Scellé posé'), ecran(s)).toBe(false);
  expect(s.canPress('Poser le scellé'), ecran(s)).toBe(false);
}

describe('R18 — « Code de ramassage »: the code he says, and the supplier who confirms', () => {
  it('after « Continuer le ramassage »: the stall code, what to do with it, who confirms, « Actualiser » wired, and the way back to the course', async () => {
    const m = monde();
    const { s, w } = await ouvrir(m);
    await s.press('Accepter la course');
    await s.press('Continuer le ramassage');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    ramassageVisible(s);
    expect(s.shows('Code de ramassage'), ecran(s)).toBe(true);
    expect(s.shows('ABC-DEF'), ecran(s)).toBe(true);
    expect(s.shows('Dites ce code au fournisseur en arrivant.'), ecran(s)).toBe(true);
    expect(s.shows('Le fournisseur confirme dans son espace. Ce code ne remet pas le colis à la cliente.'), ecran(s)).toBe(true);
    expect(s.shows(PICKUP), 'the machine-carried check code is never shown').toBe(false);
    expect(s.shows('Le bon produit ?'), 'no checklist before the supplier confirms').toBe(false);
    expect(s.canPress('Envoyer la vérification'), 'nothing to send yet').toBe(false);

    await s.press('Retour à la course');
    expect(s.shows('Aller au ramassage'), ecran(s)).toBe(true);
    await s.press('Continuer le ramassage');
    expect(s.shows('ABC-DEF'), ecran(s)).toBe(true);

    const lectures = appels(w, '/rider/moi').length;
    await s.press('Actualiser');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(appels(w, '/rider/moi').length, '« Actualiser » reads his session').toBeGreaterThan(lectures);
    expect(s.shows('Ramassage en attente'), 'the read said the supplier has not confirmed: R19').toBe(true);
    expect(appels(w, '/rider/verification'), 'no custody act at the stall before the confirmation').toEqual([]);
    s.unmount();
  });
});

describe('the buyer’s voice on the way to the stall', () => {
  it('her note playing on « Aller au ramassage » stops when he steps onto the stall, where no voice row is drawn', async () => {
    const { s } = await ouvrir(monde());
    await s.press('Accepter la course');
    await s.press('Écouter le repère');
    expect(s.shows('Pause'), 'the note plays').toBe(true);
    await s.press('Continuer le ramassage');
    expect(s.shows('Code de ramassage'), ecran(s)).toBe(true);
    expect(s.shows('Pause'), 'no control for it on the stall').toBe(false);
    await s.press('Retour à la course');
    expect(s.canPress('Écouter le repère'), `the note stopped when its control left the screen: ${ecran(s)}`).toBe(true);
    expect(s.shows('Pause'), ecran(s)).toBe(false);
    s.unmount();
  });
});

describe('R19 — « Ramassage en attente »: the supplier has not confirmed, nothing to check yet', () => {
  it('« Actualiser » with no confirmation: the wait is said, the code stays, and the next read that carries the confirmation opens the checklist', async () => {
    const m = monde();
    const { s, w } = await ouvrir(m);
    await s.press('Accepter la course');
    await s.press('Continuer le ramassage');
    await s.press('Actualiser');
    for (let i = 0; i < 4; i += 1) await s.settle();
    ramassageVisible(s);
    expect(s.shows('Ramassage en attente'), ecran(s)).toBe(true);
    expect(s.shows("Le fournisseur n'a pas encore confirmé. Vous ne pouvez pas encore vérifier le colis."), ecran(s)).toBe(true);
    expect(s.shows('ABC-DEF'), 'the code stays said while he waits').toBe(true);
    expect(s.canPress('Actualiser'), ecran(s)).toBe(true);
    expect(s.canPress('Retour à la course'), 'the wait is the stall, not the way there').toBe(false);

    m.confirme = CONFIRME;
    await s.press('Actualiser');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows('Vérifier le colis'), ecran(s)).toBe(true);
    expect(s.shows('Le bon produit ?'), ecran(s)).toBe(true);
    expect(s.shows('ABC-DEF'), 'the stall code has done its work once the supplier confirmed').toBe(false);
    expect(appels(w, '/rider/verification')).toEqual([]);
    s.unmount();
  });
  // A confirmed course whose check code never reached his phone (one composed
  // before the code existed) is not walked: no recording of the real door
  // gives that answer, so no stand-in may (the harness refuses it). The
  // screen says « Séra n'a pas encore reçu le code de cette course. ».
});

describe('R20 — « Vérifier le colis »: three questions, each answered, none answered for him', () => {
  it('none chosen at first; « Envoyer » waits for the three; an answer can be changed; « Oui » ×3 sends once and the seal follows by itself', async () => {
    const { s, w } = await auControle();
    ramassageVisible(s);
    expect(s.shows('Vérifier le colis'), ecran(s)).toBe(true);
    expect(s.shows('Vérifiez ce qui se voit. Pas la qualité, pas le vrai ou le faux.'), ecran(s)).toBe(true);
    for (const q of ['Le bon produit ?', 'La bonne quantité ?', "L'emballage est intact ?"]) {
      expect(s.shows(q), ecran(s)).toBe(true);
    }
    expect(choix(s), 'no answer is chosen for him').toEqual(['Oui:false', 'Non:false', 'Oui:false', 'Non:false', 'Oui:false', 'Non:false']);
    expect(s.shows('Répondez aux trois questions.'), ecran(s)).toBe(true);
    expect(s.canPress('Envoyer la vérification'), 'two answers are not three').toBe(false);
    expect(s.shows('Rien à taper ici. Séra envoie le code pour vous.'), ecran(s)).toBe(true);
    expect(s.shows('Comparez avec les photos du fournisseur.'), 'no photos, no line about them').toBe(false);
    expect(s.canPress('Voir les photos'), 'no photos, no way to them').toBe(false);

    await s.press('Non', 1);
    expect(choix(s)[3], 'his « Non » is chosen').toBe('Non:true');
    await s.press('Oui', 1);
    expect(choix(s).slice(2, 4), 'and he can change it').toEqual(['Oui:true', 'Non:false']);
    await s.press('Oui', 0);
    expect(s.canPress('Envoyer la vérification')).toBe(false);
    await s.press('Oui', 2);
    expect(s.shows('Répondez aux trois questions.'), ecran(s)).toBe(false);
    expect(s.canPress('Envoyer la vérification'), ecran(s)).toBe(true);

    await s.press('Envoyer la vérification');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(appels(w, '/rider/verification')).toHaveLength(1);
    expect(appels(w, '/rider/verification')[0]?.body?.['presentedPickupCode'], 'the code the act carries is the Worker’s').toBe(PICKUP);
    expect(appels(w, '/rider/custody/begin'), 'the seal went by itself, once').toHaveLength(1);
    expect(appels(w, '/rider/custody/begin')[0]?.body?.['custodySealId'], 'the course’s own seal, machine-carried').toBe(SEAL);
    expect(s.shows('Prêt à partir'), ecran(s)).toBe(true);
    s.unmount();
  });
});

describe('R21 — the supplier’s photos, on their own screen, with what they cannot show', () => {
  it('« Voir les photos » opens them; « Retour à la vérification » brings him back with his answers kept; « Actualiser les photos » reads his session', async () => {
    const { s, w } = await auControle({ photos: [PHOTO] });
    expect(s.shows('Comparez avec les photos du fournisseur.'), ecran(s)).toBe(true);
    await s.press('Oui', 0);
    await s.press('Voir les photos');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    ramassageVisible(s);
    expect(s.shows('Photos de préparation'), ecran(s)).toBe(true);
    expect(s.shows('Photos du fournisseur'), 'the photos are drawn').toBe(true);
    expect(
      s.shows('Ces photos montrent le colis préparé. Elles ne prouvent pas la qualité, ni le vrai ou le faux. Elles ne disent pas la couleur exacte, ni si le produit marche.'),
      ecran(s),
    ).toBe(true);
    expect(s.shows('Le bon produit ?'), 'the questions wait behind').toBe(false);

    const lectures = appels(w, '/rider/moi').length;
    await s.press('Actualiser les photos');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(appels(w, '/rider/moi').length, 'his tap read the session').toBeGreaterThan(lectures);
    expect(s.shows('Photos de préparation'), 'and he stays on the photos').toBe(true);

    await s.press('Retour à la vérification');
    expect(s.shows('Vérifier le colis'), ecran(s)).toBe(true);
    expect(choix(s).slice(0, 2), 'his first answer is kept').toEqual(['Oui:true', 'Non:false']);
    expect(appels(w, '/rider/verification')).toEqual([]);
    s.unmount();
  });

  it('pack 02 — Android Back closes the photos like « Retour à la vérification »: his answers kept, nothing sent; on the questions Back is the phone\'s own', async () => {
    const { s, w } = await auControle({ photos: [PHOTO] });
    await s.press('Oui', 0);
    await s.press('Voir les photos');
    expect(s.shows('Photos de préparation'), ecran(s)).toBe(true);
    let back = await s.back();
    expect(back.reached, 'nobody listens for Back').toBeGreaterThan(0);
    expect(back.handled).toBe(true);
    expect(s.shows('Photos de préparation'), 'Back did not close the photos').toBe(false);
    expect(s.shows('Vérifier le colis'), ecran(s)).toBe(true);
    expect(choix(s).slice(0, 2), 'Back lost his first answer').toEqual(['Oui:true', 'Non:false']);
    back = await s.back();
    expect(back.handled, 'Back was kept on the questions').toBe(false);
    expect(choix(s).slice(0, 2)).toEqual(['Oui:true', 'Non:false']);
    expect(appels(w, '/rider/verification'), 'Back sent his answers').toEqual([]);
    s.unmount();
  });
});

describe('R22/R23 — a « Non »: the photo offered, never demanded', () => {
  it('a « Non » shows what the photo is for and what to frame; the camera is a button; the send does not wait for it', async () => {
    const { s } = await auControle();
    expect(s.canPress('Prendre la photo'), 'no camera while nothing is wrong').toBe(false);
    await repondre(s, ['Oui', 'Non', 'Oui']);
    expect(s.shows('Photographiez la différence. Cela aide à régler la suite.'), ecran(s)).toBe(true);
    expect(s.shows('Prenez seulement le colis, pas une personne.'), ecran(s)).toBe(true);
    expect(s.shows('Photo facultative'), ecran(s)).toBe(true);
    expect(s.canPress('Prendre la photo'), ecran(s)).toBe(true);
    expect(s.canPress('Envoyer la vérification'), 'a « Non » is an answer he can send, photo or not').toBe(true);
    s.unmount();
  });
});

describe('R24 — « Vérification en cours »: one send, said while it travels', () => {
  it('while custody has not answered: the wait is said, nothing can be sent twice, SOS stays; the answer leads on', async () => {
    const { s, w, lacher } = await auControle({}, '/rider/verification');
    await repondre(s);
    await s.press('Envoyer la vérification');
    await s.settle();
    ramassageVisible(s);
    expect(s.shows('Vérification en cours'), ecran(s)).toBe(true);
    expect(s.shows('Séra reçoit vos réponses. Le colis reste chez le fournisseur.'), ecran(s)).toBe(true);
    expect(s.canPress('Envoyer la vérification'), 'one send at a time').toBe(false);
    expect(s.canPress('Réessayer'), ecran(s)).toBe(false);
    await act(async () => lacher());
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(appels(w, '/rider/verification')).toHaveLength(1);
    expect(s.shows('Prêt à partir'), ecran(s)).toBe(true);
    s.unmount();
  });
});

describe('R25 — « Vérification non enregistrée »: the check did not land, his answers wait', () => {
  it('Séra does not answer: said by name, « Réessayer » sends the same act under the same id, and the road opens', async () => {
    const { s, w, m } = await auControle();
    await repondre(s);
    m.panne.add('/rider/verification');
    await s.press('Envoyer la vérification');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    ramassageVisible(s);
    expect(s.shows('Vérification non enregistrée'), ecran(s)).toBe(true);
    expect(s.shows('Séra ne répond pas.'), ecran(s)).toBe(true);
    expect(s.shows('Vos réponses sont gardées.'), ecran(s)).toBe(true);
    expect(appels(w, '/rider/custody/begin'), 'no seal over a check Séra never recorded').toEqual([]);
    expect(s.canPress('Réessayer'), ecran(s)).toBe(true);
    await s.press('Réessayer');
    const ids = idsDe(w, '/rider/verification');
    expect(ids, 'two sends').toHaveLength(2);
    expect(new Set(ids).size, `the same act, the same id: ${JSON.stringify(ids)}`).toBe(1);
    expect(s.shows('Prêt à partir'), ecran(s)).toBe(true);
    s.unmount();
  });

  it('Séra’s answer unknown: « Retour à la course » shows his answers as sent and locked, no camera, and the send there is the same act under the same id', async () => {
    const { s, w, m } = await auControle();
    await repondre(s, ['Oui', 'Non', 'Oui']);
    m.panne.add('/rider/verification');
    await s.press('Envoyer la vérification');
    expect(s.shows('Vérification non enregistrée'), ecran(s)).toBe(true);
    await s.press('Retour à la course');
    expect(s.shows('Vérifier le colis'), ecran(s)).toBe(true);
    expect(choix(s), 'his answers as sent').toEqual(['Oui:true', 'Non:false', 'Oui:false', 'Non:true', 'Oui:true', 'Non:false']);
    expect(reponsesModifiables(s), 'a check that may have landed is never changed under a new id').toEqual([false, false, false, false, false, false]);
    expect(s.shows('Vos réponses sont gardées.'), ecran(s)).toBe(true);
    expect(s.canPress('Prendre la photo'), 'no new photo over a check that may have landed').toBe(false);
    await s.press('Envoyer la vérification');
    const ids = idsDe(w, '/rider/verification');
    expect(ids, 'two sends').toHaveLength(2);
    expect(new Set(ids).size, `the same act, the same id: ${JSON.stringify(ids)}`).toBe(1);
    expect(s.shows('Colis non conforme'), `custody’s recorded answer, replayed: ${ecran(s)}`).toBe(true);
    s.unmount();
  });

  it('no network: nothing leaves the phone; « Retour à la course » shows his three answers still chosen, and the send works once the network is back', async () => {
    const { s, w } = await auControle();
    await repondre(s);
    await act(async () => reseau.__couper());
    await s.settle();
    await s.press('Envoyer la vérification');
    expect(s.shows('Vérification non enregistrée'), ecran(s)).toBe(true);
    expect(s.shows('Pas de réseau.'), ecran(s)).toBe(true);
    expect(appels(w, '/rider/verification'), 'nothing left the phone').toEqual([]);

    await s.press('Retour à la course');
    expect(s.shows('Vérifier le colis'), ecran(s)).toBe(true);
    expect(choix(s), 'his answers are kept').toEqual(['Oui:true', 'Non:false', 'Oui:true', 'Non:false', 'Oui:true', 'Non:false']);
    expect(reponsesModifiables(s), 'nothing left the phone: he may still change them').toEqual([true, true, true, true, true, true]);
    expect(s.shows('Pas de réseau.'), 'the last answer is still said under the send').toBe(true);

    await act(async () => reseau.__retablir());
    await s.settle();
    await s.press('Envoyer la vérification');
    expect(appels(w, '/rider/verification')).toHaveLength(1);
    expect(s.shows('Prêt à partir'), ecran(s)).toBe(true);
    s.unmount();
  });
});

describe('R25 after a kill — the check left, its answer never came back, the app was killed', () => {
  /** Custody records the check; its answer never reaches the phone (killed with it in the air). */
  async function tueEnVol(m: Monde): Promise<{ s: Screen; w: Wire }> {
    const w = wire([logistics(m), custody(m)]);
    const dessous = globalThis.fetch;
    (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit): Promise<Response> => {
      const r = await dessous(input, init);
      if (new URL(input, 'http://sera.test').pathname === '/rider/verification') return new Promise<Response>(() => undefined);
      return r;
    };
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    return { s, w };
  }
  async function relancer(s: Screen, m: Monde): Promise<{ s: Screen; w: Wire }> {
    s.unmount();
    const w = wire([logistics(m), custody(m)]);
    const s2 = await mountRider();
    await s2.type(CODE);
    await s2.press('Me connecter');
    return { s: s2, w };
  }

  it('the relaunch keeps his three answers, locked, and the send is the SAME act: custody replays it and the seal follows; no secret on the phone', async () => {
    const m = monde({ status: 'acknowledged', confirme: CONFIRME });
    const avant = await tueEnVol(m);
    await repondre(avant.s);
    await avant.s.press('Envoyer la vérification');
    const premier = idsDe(avant.w, '/rider/verification');
    expect(premier, 'the check left').toHaveLength(1);
    expect(m.verifiee, 'custody recorded it').toBe(true);

    const { s, w } = await relancer(avant.s, m);
    for (let i = 0; i < 3; i += 1) await s.settle();
    expect(s.shows('Vérifier le colis'), ecran(s)).toBe(true);
    expect(choix(s), `his answers are back: ${ecran(s)}`).toEqual(['Oui:true', 'Non:false', 'Oui:true', 'Non:false', 'Oui:true', 'Non:false']);
    expect(reponsesModifiables(s), 'a check that may have landed is never changed under a new number').toEqual([false, false, false, false, false, false]);
    expect(s.shows('Vos réponses sont gardées.'), ecran(s)).toBe(true);

    const disk = await import('./doubles/expo-file-system');
    for (const [nom, contenu] of Object.entries(disk.__files())) {
      for (const secret of [CODE, PICKUP, SEAL]) expect(contenu, `no secret on the phone: ${nom}`).not.toContain(secret);
    }

    await s.press('Envoyer la vérification');
    for (let i = 0; i < 3; i += 1) await s.settle();
    expect(idsDe(w, '/rider/verification'), 'the same act, the same number').toEqual(premier);
    expect(s.shows('Prêt à partir'), `custody replayed its yes and the seal followed: ${ecran(s)}`).toBe(true);
    expect(appels(w, '/rider/custody/begin')).toHaveLength(1);
    s.unmount();
  });

  it('control — a check that never left the phone (no network): after a relaunch nothing is kept, the answers are his to give', async () => {
    const m = monde({ status: 'acknowledged', confirme: CONFIRME });
    const avant = await ouvrir(m);
    await repondre(avant.s);
    await act(async () => reseau.__couper());
    await avant.s.settle();
    await avant.s.press('Envoyer la vérification');
    expect(appels(avant.w, '/rider/verification'), 'nothing left the phone').toEqual([]);
    await act(async () => reseau.__retablir());
    const { s } = await relancer(avant.s, m);
    for (let i = 0; i < 3; i += 1) await s.settle();
    expect(s.shows('Vérifier le colis'), ecran(s)).toBe(true);
    expect(choix(s), 'none chosen').toEqual(['Oui:false', 'Non:false', 'Oui:false', 'Non:false', 'Oui:false', 'Non:false']);
    expect(s.shows('Vos réponses sont gardées.')).toBe(false);
    s.unmount();
  });

  it('the answer was lost, then « Réessayer » found no network: his answers stay locked, and after a kill the send is still the SAME act', async () => {
    const m = monde({ status: 'acknowledged', confirme: CONFIRME });
    const w0 = wire([logistics(m), custody(m)]);
    const dessous = globalThis.fetch;
    (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit): Promise<Response> => {
      const r = await dessous(input, init);
      if (new URL(input, 'http://sera.test').pathname !== '/rider/verification') return r;
      // Custody recorded it; its answer never comes back before the phone gives up.
      return new Promise<Response>((_, rejeter) => {
        init?.signal?.addEventListener('abort', () => rejeter(new Error('aborted')));
      });
    };
    const s0 = await mountRider();
    await s0.type(CODE);
    await s0.press('Me connecter');
    await repondre(s0);
    await s0.press('Envoyer la vérification');
    await s0.poll();
    for (let i = 0; i < 3; i += 1) await s0.settle();
    const premier = idsDe(w0, '/rider/verification');
    expect(premier, 'the check left').toHaveLength(1);
    expect(m.verifiee, 'custody recorded it').toBe(true);
    expect(s0.canPress('Réessayer'), ecran(s0)).toBe(true);

    await act(async () => reseau.__couper());
    await s0.settle();
    if (s0.canPress('Réessayer')) await s0.press('Réessayer');
    for (let i = 0; i < 3; i += 1) await s0.settle();
    expect(idsDe(w0, '/rider/verification'), 'nothing left the phone offline').toEqual(premier);
    await s0.press('Retour à la course');
    expect(reponsesModifiables(s0), `still a check that may have landed: ${ecran(s0)}`).toEqual([false, false, false, false, false, false]);
    expect(s0.shows('Vos réponses sont gardées.'), ecran(s0)).toBe(true);
    await act(async () => reseau.__retablir());

    const { s, w } = await relancer(s0, m);
    for (let i = 0; i < 3; i += 1) await s.settle();
    expect(choix(s), `his answers are back: ${ecran(s)}`).toEqual(['Oui:true', 'Non:false', 'Oui:true', 'Non:false', 'Oui:true', 'Non:false']);
    expect(reponsesModifiables(s)).toEqual([false, false, false, false, false, false]);
    await s.press('Envoyer la vérification');
    for (let i = 0; i < 3; i += 1) await s.settle();
    expect(idsDe(w, '/rider/verification'), 'the same act, the same number').toEqual(premier);
    expect(s.shows('Prêt à partir'), ecran(s)).toBe(true);
    s.unmount();
  });
});

describe('R26 — « Colis non conforme »: the refusal Séra recorded', () => {
  it('a « Non » sent: the supplier keeps the parcel, no seal, no road, no new check; « Retour au service » reads Séra and says the course is still open; once Séra closes it, he is back in service', async () => {
    const { s, w, m } = await auControle();
    await repondre(s, ['Oui', 'Oui', 'Non']);
    await s.press('Envoyer la vérification');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    ramassageVisible(s);
    expect(s.shows('Colis non conforme'), ecran(s)).toBe(true);
    expect(s.shows('Colis refusé. Le fournisseur garde le colis.'), ecran(s)).toBe(true);
    expect(s.shows('Attendez la réponse de Séra.'), ecran(s)).toBe(true);
    expect(appels(w, '/rider/custody/begin'), 'nothing is sealed over refused goods').toEqual([]);
    expect(s.canPress('Réessayer'), 'a recorded refusal is not retried').toBe(false);

    const lectures = appels(w, '/rider/moi').length;
    await s.press('Retour au service');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(appels(w, '/rider/moi').length, 'his tap read the session').toBeGreaterThan(lectures);
    expect(s.shows("Séra n'a pas encore fermé cette course."), ecran(s)).toBe(true);
    expect(s.shows('Colis non conforme'), 'still the refusal while Séra keeps the course').toBe(true);
    // Pack R26: « Retour au service », then SOS — no way back to questions Séra already answered.
    expect(s.canPress('Retour à la course'), ecran(s)).toBe(false);
    expect(s.canPress('Envoyer la vérification'), ecran(s)).toBe(false);

    m.course = false;
    await s.poll();
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows('Colis non conforme'), ecran(s)).toBe(false);
    expect(s.shows('Vérifier le colis'), ecran(s)).toBe(false);
    expect(s.canPress('Actualiser'), `a way on in service: ${ecran(s)}`).toBe(true);
    s.unmount();
  });
});

describe('R27 — the seal registers by itself (his August rule): no tap, the wait said', () => {
  it('while custody records the seal: « Séra enregistre le scellé », the guard waits for Séra, no button but SOS; the answer opens « Prêt à partir »', async () => {
    const { s, w, lacher } = await auControle({}, '/rider/custody/begin');
    await repondre(s);
    await s.press('Envoyer la vérification');
    for (let i = 0; i < 3; i += 1) await s.settle();
    ramassageVisible(s);
    expect(s.shows('Séra enregistre le scellé'), ecran(s)).toBe(true);
    expect(s.shows('La garde commence après confirmation de Séra.'), ecran(s)).toBe(true);
    expect(s.shows('Un instant. La route s’ouvre juste après.'), ecran(s)).toBe(true);
    expect(s.canPress('Réessayer'), ecran(s)).toBe(false);
    await act(async () => lacher());
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(appels(w, '/rider/custody/begin'), 'the seal went by itself, once').toHaveLength(1);
    expect(appels(w, '/rider/custody/begin')[0]?.body?.['custodySealId'], 'the course’s own seal, machine-carried').toBe(SEAL);
    expect(s.shows('Prêt à partir'), ecran(s)).toBe(true);
    s.unmount();
  });
});

// R28 « Scellé indisponible » (a course composed before seals existed: the
// read carries none) is not walked for the same reason: no recording of the
// real door gives a confirmed course without its seal. The screen says « Ne
// partez pas avec le colis. », never invents a seal, and offers « Actualiser ».

describe('R29 — « Scellé non confirmé »: the seal did not land, the last guard is said', () => {
  it('Séra does not answer the seal: said by name, the supplier still holds it, « Réessayer » under the same id opens « Prêt à partir »', async () => {
    const { s, w, m } = await auControle();
    await repondre(s);
    m.panne.add('/rider/custody/begin');
    await s.press('Envoyer la vérification');
    for (let i = 0; i < 3; i += 1) await s.settle();
    expect(s.texts().length, 'the tree survived the failed seal').toBeGreaterThan(0);
    ramassageVisible(s);
    expect(s.shows('Scellé non confirmé'), ecran(s)).toBe(true);
    expect(s.shows('Séra ne répond pas.'), ecran(s)).toBe(true);
    expect(s.shows("C'est la dernière garde confirmée par Séra."), ecran(s)).toBe(true);
    expect(s.canPress('Réessayer'), 'the act that fired by itself leaves a way on').toBe(true);
    await s.press('Réessayer');
    const ids = idsDe(w, '/rider/custody/begin');
    expect(ids, 'two seals sent').toHaveLength(2);
    expect(new Set(ids).size, `the same act, the same id: ${JSON.stringify(ids)}`).toBe(1);
    expect(s.shows('Prêt à partir'), ecran(s)).toBe(true);
    s.unmount();
  });

  it('a seal Séra refuses by name: the refusal is said, no lever that cannot work, SOS stays', async () => {
    const { s, w } = await auControle({ scelleUtilise: true });
    await repondre(s);
    await s.press('Envoyer la vérification');
    for (let i = 0; i < 3; i += 1) await s.settle();
    ramassageVisible(s);
    expect(s.shows('Scellé non confirmé'), ecran(s)).toBe(true);
    expect(s.shows('Séra a refusé.'), ecran(s)).toBe(true);
    expect(s.canPress('Réessayer'), ecran(s)).toBe(false);
    expect(appels(w, '/rider/custody/begin')).toHaveLength(1);
    // Pack R29: reconcile before anything else. A read sends no act.
    expect(s.canPress('Actualiser'), `a read is offered over a named refusal: ${ecran(s)}`).toBe(true);
    const avant = w.calls.length;
    await s.press('Actualiser');
    expect(w.calls.slice(avant).map((c) => c.path), 'only his session is read').toEqual(['/rider/moi']);
    expect(appels(w, '/rider/custody/begin')).toHaveLength(1);
    s.unmount();
  });

  it('the seal landed but its answer was lost: « Actualiser » reads Séra, who now places the parcel with him, and « Prêt à partir » follows with no second seal', async () => {
    const { s, w, m } = await auControle();
    await repondre(s);
    m.panne.add('/rider/custody/begin');
    await s.press('Envoyer la vérification');
    for (let i = 0; i < 3; i += 1) await s.settle();
    expect(s.shows('Scellé non confirmé'), ecran(s)).toBe(true);
    // Custody recorded the seal; only its answer never reached the phone.
    m.scellee = true;
    m.gardeLue = true;
    expect(s.canPress('Actualiser'), `the read is offered: ${ecran(s)}`).toBe(true);
    await s.press('Actualiser');
    for (let i = 0; i < 3; i += 1) await s.settle();
    expect(s.shows('Prêt à partir'), ecran(s)).toBe(true);
    expect(s.shows('Scellé non confirmé'), 'the lost answer no longer speaks over Séra').toBe(false);
    expect(s.shows('Garde confirmée : fournisseur'), 'the supplier is no longer named as holder').toBe(false);
    expect(appels(w, '/rider/custody/begin'), 'no second seal').toHaveLength(1);
    s.unmount();
  });
});

describe('R30 — « Prêt à partir »: Séra placed the parcel with him, one act left', () => {
  it('the guard is his, said as Séra’s word; « Confirmer le départ » records the departure and the road follows', async () => {
    const { s, w } = await auControle();
    await repondre(s);
    await s.press('Envoyer la vérification');
    expect(s.shows('Prêt à partir'), ecran(s)).toBe(true);
    for (const e of ETAPES) {
      expect(s.texts().includes(e), `the stage « ${e} » is drawn: ${ecran(s)}`).toBe(true);
      expect(s.canPress(e)).toBe(false);
    }
    expect(s.shows('Garde confirmée : vous'), ecran(s)).toBe(true);
    expect(s.shows('Séra a confirmé la prise en charge.'), ecran(s)).toBe(true);
    expect(s.shows('Garde confirmée : fournisseur'), ecran(s)).toBe(false);
    expect(s.shows('Appuyez quand vous partez. Séra note votre départ.'), ecran(s)).toBe(true);
    expect(s.canPress('Confirmer le départ'), ecran(s)).toBe(true);
    await s.press('Confirmer le départ');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(appels(w, '/rider/transit/depart'), 'the departure reached custody').toHaveLength(1);
    expect(s.shows('Prêt à partir'), ecran(s)).toBe(false);
    expect(s.canPress('Je suis arrivé'), ecran(s)).toBe(true);
    s.unmount();
  });
});
