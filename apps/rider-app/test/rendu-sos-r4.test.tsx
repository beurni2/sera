import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route, type Screen } from './rendu';
import { __modeChargement } from './doubles/expo-audio';
import { freshCourse, logistiqueCourse } from './doubles/logistique-course';
import { alerte } from './doubles/reponses-sera';

/**
 * ═══ RENDU-RÉEL — the SOS page of the R4 pack (R69–R73) and the shared
 * offline states it leans on (X03, X06), DRIVEN on the wired screens ═══
 *
 * The page says only what is true at each moment: opening it sends nothing;
 * « Alerte enregistrée ici » only once the phone's disk said yes; « Envoi du
 * SOS » while the try is in the air; « Séra a reçu l'alerte » only on Séra's
 * 200, and never as a person on the way; « SOS non enregistré » only when
 * Séra answered and did not take it. « Réessayer l'envoi » sends the SAME
 * alert again — Séra counts one. A poll or a dead code that lands while a try
 * is in the air never turns it into « Pas de réponse ». The walk never asserts
 * how anything looks.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const ORDER = 'ord-rendu-sos-r4';
const HOLD = 'Maintenir pour envoyer';
const LEAD = 'Votre sécurité passe avant la livraison.';
const NO_SEND = "Ouvrir cette fenêtre n'envoie pas d'alerte.";
const AIDE = "Si besoin, cherchez de l'aide tout de suite près de vous.";
const FOOTER = 'La garde ne change pas.';
const T_WAIT = 'SOS en attente du réseau';
const T_SENDING = 'Envoi du SOS';
const T_RECEIVED = "Séra a reçu l'alerte";
const T_REFUSED = 'SOS non enregistré';
const T_UNKNOWN = 'SOS : résultat inconnu';
const HOLDING = 'Maintenez…';
const SAVED_HERE = "Alerte enregistrée ici. Elle n'est pas encore envoyée.";
const NOT_SENT = "L'alerte n'est pas encore envoyée.";
const MEMORY_ONLY = "Le téléphone n'a pas pu l'enregistrer : elle n'est gardée que tant que l'application reste ouverte.";
const SENDING = 'Envoi en cours. Pas encore de réponse de Séra.';
const RECEIVED = "Séra a reçu l'alerte.";
const NOBODY_YET = "Cela ne veut pas dire qu'une personne l'a vue.";
const NOT_RECEIVED = "Séra ne l'a pas encore reçue. Appelez Séra si vous pouvez.";
const FULL = "Séra n'a pas pu noter l'alerte.";
const CALL_NOW = 'Appelez Séra maintenant.';
const NO_ANSWER = "Pas de réponse de Séra : l'alerte n'est pas confirmée.";
const STAYS_HERE = 'Elle reste enregistrée ici et repart avec le réseau.';
const KEPT_ON_PHONE = "L'alerte reste sur ce téléphone.";
const RETRY = "Réessayer l'envoi";
const PRECEDENTE = "Une alerte d'avant n'est pas encore chez Séra.";
const RENVOI = 'Le téléphone la renvoie tout seul.';
const PAS_PRISE = "Séra ne l'a pas prise. Appelez Séra si vous pouvez.";
const OFFLINE_WIRED = "Hors ligne : rien n'est envoyé sans réseau. La garde ne change pas.";
const PERSIST_FAILED = "Un envoi n'est pas enregistré sur le téléphone. Ne supposez pas qu'il partira.";

let disk: typeof import('./doubles/expo-file-system');
let reseau: typeof import('./doubles/expo-network');

/**
 * Séra's two SOS doors, CERTIFIED TO THE REAL WORKER as `rendu-sos.test.tsx`
 * and `rendu-sos-inconnu.test.tsx` certify them (`worker/sos-book.ts`):
 * first-wins on `command_id`, born open; the door with no name answers 429
 * `complet` past twenty open alerts and writes nothing. `refuse` is Séra
 * answering and not taking it, with the worker's own refusal (400
 * `malformed`); `down` is a Worker that failed (a platform 503): nobody can
 * say whether the alert was written, so the phone never calls it refused.
 */
interface Board {
  readonly incidents: Map<string, 'open' | 'acknowledged'>;
  down: boolean;
  refuse: boolean;
  fullUnnamed: boolean;
  /** His code was replaced: the rider door answers its one uniform 401 and writes nothing. */
  codeMort: boolean;
}
function doors(board: Board): Route {
  return (path, body) => {
    if (path !== '/rider/sos' && path !== '/sos/inconnu') return null;
    if (path === '/rider/sos' && board.codeMort) return { status: 401, json: { error: 'unauthorized' } };
    const id = body?.['command_id'];
    if (typeof id !== 'string' || id.trim() === '') return { status: 400, json: { ok: false, reason: 'malformed' } };
    if (board.down) return { status: 503, json: { ok: false } };
    if (board.refuse) return { status: 400, json: { ok: false, reason: 'malformed' } };
    const duplicate = board.incidents.has(id);
    if (path === '/sos/inconnu') {
      if (duplicate) return { status: 200, json: { ok: true, duplicate: true } };
      if (board.fullUnnamed) return { status: 429, json: { ok: false, reason: 'complet' } };
      board.incidents.set(id, 'open');
      return { status: 200, json: { ok: true, duplicate: false } };
    }
    if (!duplicate) board.incidents.set(id, 'open');
    return alerte({ commandId: id, duplicate });
  };
}

const textOf = (n: ReactTestInstance): string =>
  n.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join('');

/** What a screen reader reaches: every text not under a node hidden from it
 *  (with the SOS page open, the page alone). */
const lisible = (s: Screen): string[] =>
  s.tree.root
    .findAll((n) => n.type === ('Text' as never))
    .filter((n) => {
      for (let p: ReactTestInstance | null = n; p !== null; p = (p.parent as ReactTestInstance | null) ?? null) {
        if (p.props['importantForAccessibility'] === 'no-hide-descendants') return false;
      }
      return true;
    })
    .map(textOf);

const holdControls = (s: Screen): ReactTestInstance[] =>
  s.tree.root.findAll((n) => typeof n.type === 'string' && typeof n.props['onPressIn'] === 'function' && textOf(n).includes(HOLD));

/** The one hold control, present, enabled and reachable. */
function holdReady(s: Screen): boolean {
  const c = holdControls(s);
  if (c.length !== 1 || c[0]!.props['disabled'] === true) return false;
  for (let n: ReactTestInstance | null = c[0]!; n !== null; n = (n.parent as ReactTestInstance | null) ?? null) {
    if (n.props['pointerEvents'] === 'none') return false;
  }
  return true;
}

/** Finger down on the hold, `ms` later finger up (or never, for a full hold). */
async function hold(s: Screen, ms = 650, lift = false): Promise<void> {
  const c = holdControls(s);
  expect(c, `exactly one « ${HOLD} » control. On screen: ${JSON.stringify(s.texts())}`).toHaveLength(1);
  await act(async () => {
    (c[0]!.props['onPressIn'] as () => void)();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  if (lift) {
    await act(async () => {
      (c[0]!.props['onPressOut'] as () => void)();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
  }
  for (let i = 0; i < 6; i += 1) await s.settle();
}

const sosCalls = (w: { calls: { path: string; body: Record<string, unknown> | null }[] }) =>
  w.calls.filter((c) => c.path.includes('sos'));
const ids = (w: { calls: { path: string; body: Record<string, unknown> | null }[] }) =>
  new Set(sosCalls(w).map((c) => c.body?.['command_id']));

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  disk = await import('./doubles/expo-file-system');
  disk.__resetFiles();
  reseau = await import('./doubles/expo-network');
  __modeChargement(null);
  wiredEnv();
});
afterEach(() => {
  vi.useRealTimers();
});

/** Signed in, on a course, at the stall (R18). */
async function onCourse(board: Board, around?: (inner: typeof fetch) => typeof fetch) {
  const w = wire([logistiqueCourse(freshCourse(), ORDER), doors(board)]);
  if (around !== undefined) (globalThis as { fetch: unknown }).fetch = around(globalThis.fetch);
  const s = await mountRider();
  await s.type(CODE);
  await s.press('Me connecter');
  await s.press('Accepter la course');
  await s.press('Continuer le ramassage');
  expect(s.shows('Code de ramassage'), JSON.stringify(s.texts())).toBe(true);
  return { s, w };
}

const freshBoard = (): Board => ({ incidents: new Map(), down: false, refuse: false, fullUnnamed: false, codeMort: false });

/** Holds the first POST to `door` until `gate.open()`: a slow answer, inside the bound. */
function holdDoor(door: string, gate: { open?: () => void }) {
  return (inner: typeof fetch): typeof fetch =>
    (async (input: string, init?: RequestInit): Promise<Response> => {
      if (String(input).endsWith(door) && gate.open === undefined) {
        await new Promise<void>((r) => {
          gate.open = r;
        });
      }
      return inner(input, init);
    }) as typeof fetch;
}

describe('R69 — opening the page sends nothing; only a full hold does', () => {
  it('the page says what it is, the hold is there, a short press sends nothing, « Fermer » gives the course back', async () => {
    const board = freshBoard();
    const { s, w } = await onCourse(board);
    const sosWords = () => s.texts().filter((t) => t === 'SOS').length;
    const before = sosWords();
    await s.press('SOS');
    const words = s.texts();
    // The dock's own « SOS » stays under the page: the page's title is one more.
    expect(sosWords(), 'the page has no « SOS » title of its own').toBe(before + 1);
    for (const line of [LEAD, NO_SEND, AIDE, FOOTER]) expect(words, JSON.stringify(words)).toContain(line);
    expect(holdReady(s), 'the hold is there and reachable').toBe(true);
    expect(s.canPress('Fermer')).toBe(true);
    expect(sosCalls(w), 'opening the page sent an alert').toHaveLength(0);

    // Lifted before the threshold: nothing fires, the page stays.
    await hold(s, 400, true);
    expect(sosCalls(w), 'a short press sent an alert').toHaveLength(0);
    expect(board.incidents.size).toBe(0);
    expect(s.shows(NO_SEND), 'the page left on a short press').toBe(true);

    await s.press('Fermer');
    expect(s.shows(NO_SEND), 'the page did not close').toBe(false);
    expect(sosCalls(w)).toHaveLength(0);
    expect(s.shows('Code de ramassage'), 'the course is still his').toBe(true);
    s.unmount();
  }, 20_000);
});

describe('R69 — with reduced motion, the words say the hold is counting', () => {
  it('the bar stays still, so a held finger reads « Maintenez… »; lifted early it reads « Maintenir pour envoyer » again and nothing is sent; a full hold sends', async () => {
    const board = freshBoard();
    const { s, w } = await onCourse(board);
    const rn = await import('./doubles/react-native');
    await act(async () => {
      expect(rn.__mouvementReduit(true), 'the app listens for the setting').toBeGreaterThan(0);
    });
    await s.press('SOS');
    const c = holdControls(s);
    expect(c).toHaveLength(1);
    await act(async () => {
      (c[0]!.props['onPressIn'] as () => void)();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(s.texts(), JSON.stringify(s.texts())).toContain(HOLDING);
    // A screen reader says what the button says: « Maintenez… » while held.
    const nom = () => s.tree.root.findAll((n) => typeof n.type === 'string' && typeof n.props['onPressIn'] === 'function').map((n) => n.props['accessibilityLabel']);
    expect(nom(), 'the held button still says its name at rest').toEqual([HOLDING]);
    expect(sosCalls(w), 'a part hold sent').toHaveLength(0);
    await act(async () => {
      (c[0]!.props['onPressOut'] as () => void)();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(s.texts()).not.toContain(HOLDING);
    expect(s.texts()).toContain(HOLD);
    expect(nom()).toEqual([HOLD]);
    expect(sosCalls(w)).toHaveLength(0);

    await hold(s);
    expect(sosCalls(w), 'a full hold sends under reduced motion too').toHaveLength(1);
    s.unmount();
    rn.__mouvementReduit(false);
  }, 20_000);
});

describe('R70 — « enregistrée ici » only once the phone has really saved it', () => {
  it('pressed offline on a slow disk: « pas encore envoyée » until the save answers, then « enregistrée ici »; « Fermer » keeps it; the network sends it once', async () => {
    const board = freshBoard();
    const { s, w } = await onCourse(board);
    await act(async () => reseau.__couper());
    await s.settle();
    // X03: offline on a live build says nothing waits — every act is refused offline.
    expect(s.shows(OFFLINE_WIRED), JSON.stringify(s.texts())).toBe(true);
    expect(s.shows("Rien n'est perdu"), 'the banner promised what a live build does not keep').toBe(false);

    disk.__ralentir('sera-outbox');
    await s.press('SOS');
    await hold(s);
    expect(s.texts(), JSON.stringify(s.texts())).toContain(T_WAIT);
    expect(s.shows(NOT_SENT)).toBe(true);
    expect(s.shows(SAVED_HERE), 'the page claimed a save the disk has not answered').toBe(false);
    expect(s.shows(RECEIVED)).toBe(false);

    disk.__liberer();
    for (let i = 0; i < 6; i += 1) await s.settle();
    expect(s.shows(SAVED_HERE), JSON.stringify(s.texts())).toBe(true);
    expect(disk.__files()['sera-outbox.json'] ?? '', 'the alert is not on the phone').toContain('sos.raise');
    expect(sosCalls(w), 'an alert left an offline phone').toHaveLength(0);

    await s.press('Fermer');
    expect(s.shows(SAVED_HERE), 'the page did not close').toBe(false);
    expect(disk.__files()['sera-outbox.json'] ?? '', 'closing the page dropped the alert').toContain('sos.raise');
    expect(s.shows('Hors ligne : 1 action en attente'), JSON.stringify(s.texts())).toBe(true);

    await act(async () => reseau.__retablir());
    for (let i = 0; i < 6; i += 1) await s.settle();
    expect(sosCalls(w)).toHaveLength(1);
    expect(board.incidents.size).toBe(1);
    s.unmount();
  }, 20_000);

  it('X06 — pressed offline and the disk refuses: never « enregistrée ici »; the page says only memory holds it; the network still sends it', async () => {
    const board = freshBoard();
    const gate: { open?: () => void } = {};
    const { s, w } = await onCourse(board, holdDoor('/rider/sos', gate));
    await act(async () => reseau.__couper());
    await s.settle();
    disk.__refuseWrites('sera-outbox');
    await s.press('SOS');
    await hold(s);
    expect(s.texts(), JSON.stringify(s.texts())).toContain(T_WAIT);
    expect(s.shows(NOT_SENT)).toBe(true);
    expect(s.shows(MEMORY_ONLY), JSON.stringify(s.texts())).toBe(true);
    expect(s.shows(SAVED_HERE), 'the page claimed a save the disk refused').toBe(false);
    expect(s.shows(PERSIST_FAILED), 'the app hid the failed save').toBe(true);

    // The sheet left open: the network returns, the alert goes from memory.
    // While it is in the air the drain has nothing to clear: the notice stays.
    await act(async () => reseau.__retablir());
    for (let i = 0; i < 6; i += 1) await s.settle();
    expect(gate.open, 'the network did not send it').toBeDefined();
    expect(s.shows(PERSIST_FAILED), 'the notice left before Séra had the alert').toBe(true);
    expect(s.shows(RECEIVED)).toBe(false);
    gate.open!();
    for (let i = 0; i < 6; i += 1) await s.settle();
    expect(sosCalls(w)).toHaveLength(1);
    expect(board.incidents.size).toBe(1);
    expect(s.texts(), JSON.stringify(s.texts())).toContain(T_RECEIVED);
    expect(s.shows(PERSIST_FAILED), 'the failed-save notice outlived the receipt').toBe(false);
    s.unmount();
  }, 20_000);
});

describe('R71 and R72 — in the air, then received: never a person on the way', () => {
  it('« Envoi du SOS » while the try is in the air, no retry; then « Séra a reçu l’alerte » and that it does not mean a person saw it', async () => {
    const board = freshBoard();
    const gate: { open?: () => void } = {};
    const { s, w } = await onCourse(board, holdDoor('/rider/sos', gate));
    await s.press('SOS');
    await hold(s);
    expect(gate.open, 'the alert is on the wire').toBeDefined();
    expect(s.texts(), JSON.stringify(s.texts())).toContain(T_SENDING);
    expect(s.shows(SENDING)).toBe(true);
    expect(s.shows(RECEIVED)).toBe(false);
    expect(s.canPress(RETRY), 'a second send offered while the first is in the air').toBe(false);
    expect(s.canPress('Fermer')).toBe(true);

    gate.open!();
    for (let i = 0; i < 8; i += 1) await s.settle();
    expect(s.texts(), JSON.stringify(s.texts())).toContain(T_RECEIVED);
    expect(s.shows(RECEIVED)).toBe(true);
    expect(s.shows(NOBODY_YET)).toBe(true);
    expect(s.shows(SENDING)).toBe(false);
    expect(s.canPress(RETRY), 'a received alert offered again').toBe(false);
    expect(sosCalls(w)).toHaveLength(1);
    await s.press('Fermer');
    expect(s.shows(RECEIVED), 'the page did not close').toBe(false);
    expect(board.incidents.get([...board.incidents.keys()][0]!), 'closing the page closed the alert').toBe('open');
    s.unmount();
  }, 20_000);

  it('the twenty-second poll lands while the alert is in the air: still « Envoi du SOS », never « Pas de réponse », no retry with nothing to send', async () => {
    const board = freshBoard();
    const gate: { open?: () => void } = {};
    const { s, w } = await onCourse(board, holdDoor('/rider/sos', gate));
    await s.press('SOS');
    await hold(s);
    expect(gate.open, 'the alert is on the wire').toBeDefined();
    const moi = () => w.calls.filter((c) => c.path === '/rider/moi').length;
    const before = moi();
    await s.poll();
    expect(moi(), 'no poll ran, so this walk would prove nothing').toBeGreaterThan(before);
    expect(s.texts(), JSON.stringify(s.texts())).toContain(T_SENDING);
    expect(s.shows(SENDING)).toBe(true);
    expect(s.shows(NO_ANSWER), 'an alert in the air said to have no answer').toBe(false);
    expect(s.shows(T_REFUSED)).toBe(false);
    expect(s.canPress(RETRY), 'a retry offered with nothing to send').toBe(false);

    gate.open!();
    for (let i = 0; i < 8; i += 1) await s.settle();
    expect(s.texts(), JSON.stringify(s.texts())).toContain(T_RECEIVED);
    expect(sosCalls(w)).toHaveLength(1);
    expect(board.incidents.size).toBe(1);
    s.unmount();
  }, 20_000);

  it('his code is dead and the same alert goes the unnamed way: the page waits for that try, never « Pas de réponse », then says received', async () => {
    const board = freshBoard();
    const gate: { open?: () => void } = {};
    const { s, w } = await onCourse(board, holdDoor('/sos/inconnu', gate));
    board.codeMort = true;
    await s.press('SOS');
    await hold(s);
    expect(gate.open, 'the alert did not go the unnamed way').toBeDefined();
    expect(sosCalls(w).map((c) => c.path), 'the rider door was not tried first').toEqual(['/rider/sos']);
    expect(s.texts(), JSON.stringify(s.texts())).toContain(T_SENDING);
    expect(s.shows(NO_ANSWER), 'Séra answered; « no answer » is false').toBe(false);
    expect(s.shows(T_REFUSED)).toBe(false);
    expect(s.canPress(RETRY)).toBe(false);

    gate.open!();
    for (let i = 0; i < 8; i += 1) await s.settle();
    expect(s.texts(), JSON.stringify(s.texts())).toContain(T_RECEIVED);
    expect(ids(w).size, 'the unnamed try made a second alert').toBe(1);
    expect(board.incidents.size).toBe(1);
    s.unmount();
  }, 20_000);
});

describe('R73 — « SOS non enregistré » by name, and « Réessayer l’envoi » sends the SAME alert', () => {
  it('Séra answers without taking it: the page names it; once Séra is back, « Réessayer l’envoi » lands the same alert, once', async () => {
    const board = freshBoard();
    board.refuse = true;
    const { s, w } = await onCourse(board);
    await s.press('SOS');
    await hold(s);
    expect(s.texts(), JSON.stringify(s.texts())).toContain(T_REFUSED);
    expect(s.shows(NOT_RECEIVED)).toBe(true);
    expect(s.shows(NO_ANSWER), 'Séra answered; « no answer » is false').toBe(false);
    expect(s.shows(RECEIVED)).toBe(false);
    expect(s.canPress(RETRY), JSON.stringify(s.texts())).toBe(true);
    expect(s.canPress('Fermer')).toBe(true);

    board.refuse = false;
    await s.press(RETRY);
    for (let i = 0; i < 6; i += 1) await s.settle();
    expect(sosCalls(w), 'the retry sent nothing').toHaveLength(2);
    expect(ids(w).size, 'the retry made a second alert').toBe(1);
    expect(board.incidents.size).toBe(1);
    expect(s.texts(), JSON.stringify(s.texts())).toContain(T_RECEIVED);
    expect(s.canPress(RETRY)).toBe(false);
    s.unmount();
  }, 20_000);

  it('the door for alerts with no name is full: « SOS non enregistré », « Appelez Séra maintenant », and the retry lands it once the door has room', async () => {
    const board = freshBoard();
    board.fullUnnamed = true;
    const w = wire([doors(board)]);
    const s = await mountRider();
    expect(s.shows('Me connecter'), 'he is signed out').toBe(true);
    await s.press('SOS');
    await hold(s);
    expect(s.texts(), JSON.stringify(s.texts())).toContain(T_REFUSED);
    expect(s.shows(FULL)).toBe(true);
    expect(s.shows(CALL_NOW)).toBe(true);
    expect(board.incidents.size, 'a full door wrote it').toBe(0);
    expect(s.canPress(RETRY)).toBe(true);

    board.fullUnnamed = false;
    await s.press(RETRY);
    for (let i = 0; i < 6; i += 1) await s.settle();
    expect(ids(w).size).toBe(1);
    expect(board.incidents.size).toBe(1);
    expect(s.shows(RECEIVED), JSON.stringify(s.texts())).toBe(true);
    await s.press('Fermer');
    expect(s.canPress('Me connecter')).toBe(true);
    s.unmount();
  }, 20_000);

  it('Séra\'s server fails (503): the result is unknown, never « non enregistré »; the retry lands the same alert', async () => {
    const board = freshBoard();
    board.down = true;
    const { s, w } = await onCourse(board);
    await s.press('SOS');
    await hold(s);
    expect(s.texts(), JSON.stringify(s.texts())).toContain(T_UNKNOWN);
    expect(s.shows(T_REFUSED), 'a refusal nobody gave').toBe(false);
    expect(s.shows(NOT_RECEIVED)).toBe(false);
    expect(s.shows(T_WAIT), 'online, the network is there').toBe(false);
    expect(s.shows(NO_ANSWER)).toBe(true);
    expect(s.shows(KEPT_ON_PHONE), JSON.stringify(s.texts())).toBe(true);
    expect(s.canPress(RETRY)).toBe(true);

    board.down = false;
    await s.press(RETRY);
    for (let i = 0; i < 6; i += 1) await s.settle();
    expect(sosCalls(w)).toHaveLength(2);
    expect(ids(w).size, 'the retry made a second alert').toBe(1);
    expect(board.incidents.size).toBe(1);
    expect(s.texts(), JSON.stringify(s.texts())).toContain(T_RECEIVED);
    s.unmount();
  }, 20_000);

  it('no answer at all: never « non enregistré » (nobody refused), it stays saved here, and the retry lands it', async () => {
    const board = freshBoard();
    let cut = true;
    // The tries that never got an answer: the wire below never saw them.
    const lost: unknown[] = [];
    const flaky = (inner: typeof fetch): typeof fetch =>
      (async (input: string, init?: RequestInit): Promise<Response> => {
        if (cut && String(input).endsWith('/rider/sos')) {
          lost.push((JSON.parse(String(init?.body)) as Record<string, unknown>)['command_id']);
          throw new TypeError('Network request failed');
        }
        return inner(input, init);
      }) as typeof fetch;
    const { s, w } = await onCourse(board, flaky);
    await s.press('SOS');
    await hold(s);
    expect(s.texts(), JSON.stringify(s.texts())).toContain(T_UNKNOWN);
    expect(s.shows(T_WAIT), 'online, the network is not what it waits for').toBe(false);
    expect(s.shows(NO_ANSWER)).toBe(true);
    // Online, it says the alert stays; « repart avec le réseau » is for offline.
    expect(s.shows(KEPT_ON_PHONE), JSON.stringify(s.texts())).toBe(true);
    expect(s.shows(STAYS_HERE)).toBe(false);
    expect(s.shows(T_REFUSED), 'a refusal nobody heard').toBe(false);
    expect(s.canPress(RETRY)).toBe(true);

    // Still no answer: the retry tries the same alert and says so again.
    await s.press(RETRY);
    for (let i = 0; i < 6; i += 1) await s.settle();
    expect(s.shows(NO_ANSWER), JSON.stringify(s.texts())).toBe(true);
    expect(lost, 'the retry sent nothing').toHaveLength(2);
    expect(new Set(lost).size, 'the retry made a second alert').toBe(1);

    // Offline: no retry; it leaves with the network, and it does.
    await act(async () => reseau.__couper());
    await s.settle();
    expect(s.texts(), JSON.stringify(s.texts())).toContain(T_WAIT);
    expect(s.shows(T_UNKNOWN)).toBe(false);
    expect(s.shows(STAYS_HERE), JSON.stringify(s.texts())).toBe(true);
    expect(s.shows(KEPT_ON_PHONE)).toBe(false);
    expect(s.canPress(RETRY)).toBe(false);
    cut = false;
    await act(async () => reseau.__retablir());
    for (let i = 0; i < 6; i += 1) await s.settle();
    expect(sosCalls(w)).toHaveLength(1);
    expect(ids(w), 'the network sent another alert').toEqual(new Set(lost));
    expect(board.incidents.size).toBe(1);
    expect(s.shows(RECEIVED), JSON.stringify(s.texts())).toBe(true);
    s.unmount();
  }, 20_000);

  it('an alert the disk never held: the retry sends it from memory, the same alert, and the memory-only line goes with the receipt', async () => {
    const board = freshBoard();
    board.refuse = true;
    const { s, w } = await onCourse(board);
    disk.__refuseWrites('sera-outbox');
    await s.press('SOS');
    await hold(s);
    expect(s.texts(), JSON.stringify(s.texts())).toContain(T_REFUSED);
    expect(s.shows(MEMORY_ONLY)).toBe(true);
    expect(s.shows(PERSIST_FAILED), 'the app hid the failed save').toBe(true);

    board.refuse = false;
    await s.press(RETRY);
    for (let i = 0; i < 6; i += 1) await s.settle();
    expect(sosCalls(w)).toHaveLength(2);
    expect(ids(w).size).toBe(1);
    expect(board.incidents.size).toBe(1);
    expect(s.shows(RECEIVED), JSON.stringify(s.texts())).toBe(true);
    expect(s.shows(MEMORY_ONLY), 'the memory-only line outlived the receipt').toBe(false);
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows(PERSIST_FAILED), 'the failed-save notice outlived the receipt').toBe(false);
    s.unmount();
  }, 20_000);

  it('an alert the disk never held is in the air when the poll lands: the poll leaves it to its try, one send, and the failed-save notice goes with the receipt', async () => {
    const board = freshBoard();
    const gate: { open?: () => void } = {};
    const { s, w } = await onCourse(board, holdDoor('/rider/sos', gate));
    disk.__refuseWrites('sera-outbox');
    await s.press('SOS');
    await hold(s);
    expect(gate.open, 'the alert is on the wire').toBeDefined();
    expect(s.shows(MEMORY_ONLY)).toBe(true);
    expect(s.shows(PERSIST_FAILED)).toBe(true);
    await s.poll();
    expect(sosCalls(w), 'the poll sent the same alert a second time').toHaveLength(0);
    expect(s.texts(), JSON.stringify(s.texts())).toContain(T_SENDING);
    expect(s.shows(NO_ANSWER)).toBe(false);
    expect(s.canPress(RETRY)).toBe(false);

    gate.open!();
    for (let i = 0; i < 8; i += 1) await s.settle();
    expect(sosCalls(w)).toHaveLength(1);
    expect(board.incidents.size).toBe(1);
    expect(s.texts(), JSON.stringify(s.texts())).toContain(T_RECEIVED);
    expect(s.shows(PERSIST_FAILED), 'the failed-save notice outlived the receipt').toBe(false);
    s.unmount();
  }, 20_000);

  it('the poll already sends it again when he presses retry: the page waits for that try, and no third send goes', async () => {
    const board = freshBoard();
    board.refuse = true;
    const gate: { open?: () => void } = {};
    let holding = false;
    const { s, w } = await onCourse(board, (inner) => {
      const held = holdDoor('/rider/sos', gate)(inner);
      return (async (input: string, init?: RequestInit) => (holding ? held(input, init) : inner(input, init))) as typeof fetch;
    });
    disk.__refuseWrites('sera-outbox');
    await s.press('SOS');
    await hold(s);
    expect(s.texts(), JSON.stringify(s.texts())).toContain(T_REFUSED);
    expect(sosCalls(w)).toHaveLength(1);

    board.refuse = false;
    holding = true;
    await s.poll();
    expect(gate.open, 'the poll did not send it again').toBeDefined();
    await s.press(RETRY);
    expect(s.texts(), JSON.stringify(s.texts())).toContain(T_SENDING);
    expect(s.canPress(RETRY)).toBe(false);

    gate.open!();
    for (let i = 0; i < 8; i += 1) await s.settle();
    expect(sosCalls(w), 'the retry sent while a send was in the air').toHaveLength(2);
    expect(ids(w).size).toBe(1);
    expect(board.incidents.size).toBe(1);
    expect(s.texts(), JSON.stringify(s.texts())).toContain(T_RECEIVED);
    s.unmount();
  }, 20_000);

  it('offline, no retry is offered: it would reach nobody; « Fermer » stays', async () => {
    const board = freshBoard();
    board.refuse = true;
    const { s, w } = await onCourse(board);
    await s.press('SOS');
    await hold(s);
    expect(s.canPress(RETRY)).toBe(true);
    await act(async () => reseau.__couper());
    await s.settle();
    expect(s.canPress(RETRY), 'a retry offered with no network').toBe(false);
    expect(s.canPress('Fermer')).toBe(true);
    expect(sosCalls(w)).toHaveLength(1);
    s.unmount();
  }, 20_000);
});

describe('R70/R73 — closing the page keeps the alert, and opening SOS again shows it', () => {
  it('signed in: an alert whose result is unknown, the page closed: the screen still says it, SOS opens fresh with a line about it and sends nothing, and the next read sends the same alert', async () => {
    const board = freshBoard();
    board.down = true;
    const { s, w } = await onCourse(board);
    await s.press('SOS');
    await hold(s);
    expect(s.texts(), JSON.stringify(s.texts())).toContain(T_UNKNOWN);
    await s.press('Fermer');
    expect(s.shows(T_UNKNOWN), 'the page closed').toBe(false);
    expect(s.texts(), `the closed page does not hide it: ${JSON.stringify(s.texts())}`).toContain(PRECEDENTE);
    expect(s.texts()).toContain(RENVOI);
    const envoyes = sosCalls(w).length;

    await s.press('SOS');
    expect(holdReady(s), `a new alert stays possible: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows(NO_SEND)).toBe(true);
    expect(lisible(s), 'the earlier alert is said on the page itself').toContain(PRECEDENTE);
    expect(lisible(s)).toContain(RENVOI);
    expect(sosCalls(w), 'opening sent nothing').toHaveLength(envoyes);
    await s.press('Fermer');

    board.down = false;
    await s.poll();
    for (let i = 0; i < 6; i += 1) await s.settle();
    expect(sosCalls(w).length, 'sent again without a tap').toBeGreaterThan(envoyes);
    expect(ids(w).size, 'the same alert').toBe(1);
    expect(board.incidents.size).toBe(1);
    expect(s.texts(), JSON.stringify(s.texts())).not.toContain(PRECEDENTE);
    await s.press('SOS');
    expect(holdReady(s), `received, SOS opens fresh: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.texts(), 'nothing owed, no line').not.toContain(PRECEDENTE);
    s.unmount();
  }, 20_000);

  it('signed in, Séra refused it: the closed page names the refusal and promises no send by itself', async () => {
    const board = freshBoard();
    board.refuse = true;
    const { s } = await onCourse(board);
    await s.press('SOS');
    await hold(s);
    expect(s.texts(), JSON.stringify(s.texts())).toContain(T_REFUSED);
    await s.press('Fermer');
    expect(s.texts(), JSON.stringify(s.texts())).toContain(PRECEDENTE);
    expect(s.texts()).toContain(PAS_PRISE);
    expect(s.texts(), 'no automatic send promised after a refusal (pack R73)').not.toContain(RENVOI);
    await s.press('SOS');
    expect(holdReady(s), JSON.stringify(s.texts())).toBe(true);
    expect(lisible(s)).toContain(PRECEDENTE);
    expect(lisible(s)).toContain(PAS_PRISE);
    expect(lisible(s)).not.toContain(RENVOI);
    s.unmount();
  }, 20_000);

  it('signed out, Séra refused it: no send by itself after the refusal, and the screen says so; a new alert stays possible', async () => {
    const board = freshBoard();
    board.refuse = true;
    const w = wire([doors(board)]);
    const s = await mountRider();
    expect(s.shows('Me connecter'), 'he is signed out').toBe(true);
    await s.press('SOS');
    await hold(s);
    expect(s.texts(), JSON.stringify(s.texts())).toContain(T_REFUSED);
    await s.press('Fermer');
    expect(s.texts(), JSON.stringify(s.texts())).toContain(PRECEDENTE);
    expect(s.texts()).toContain(PAS_PRISE);
    expect(s.texts()).not.toContain(RENVOI);
    const envoyes = sosCalls(w).length;
    board.refuse = false;
    await s.poll(3);
    for (let i = 0; i < 6; i += 1) await s.settle();
    expect(sosCalls(w), 'pack 07: no automatic future send after a final refusal').toHaveLength(envoyes);
    await s.press('SOS');
    expect(holdReady(s), JSON.stringify(s.texts())).toBe(true);
    s.unmount();
  }, 20_000);

  it('signed out, Séra’s door for alerts with no name is full: the closed page still says « Appelez Séra maintenant. », and nothing goes by itself', async () => {
    const board = freshBoard();
    board.fullUnnamed = true;
    const w = wire([doors(board)]);
    const s = await mountRider();
    await s.press('SOS');
    await hold(s);
    expect(s.texts(), JSON.stringify(s.texts())).toContain(T_REFUSED);
    await s.press('Fermer');
    expect(s.texts(), JSON.stringify(s.texts())).toContain(PRECEDENTE);
    expect(s.texts()).toContain(CALL_NOW);
    expect(s.texts()).not.toContain(RENVOI);
    const envoyes = sosCalls(w).length;
    await s.poll(3);
    for (let i = 0; i < 6; i += 1) await s.settle();
    expect(sosCalls(w)).toHaveLength(envoyes);
    s.unmount();
  }, 20_000);

  it('an alert only memory holds (the disk refused), the page closed: the screen still names it, and the next read sends it', async () => {
    const board = freshBoard();
    board.down = true;
    const { s, w } = await onCourse(board);
    disk.__refuseWrites('sera-outbox');
    await s.press('SOS');
    await hold(s);
    expect(s.shows(MEMORY_ONLY), JSON.stringify(s.texts())).toBe(true);
    await s.press('Fermer');
    expect(s.texts(), `the alert memory holds is named: ${JSON.stringify(s.texts())}`).toContain(PRECEDENTE);
    const envoyes = sosCalls(w).length;
    board.down = false;
    await s.poll();
    for (let i = 0; i < 6; i += 1) await s.settle();
    expect(sosCalls(w).length).toBeGreaterThan(envoyes);
    expect(ids(w).size).toBe(1);
    expect(board.incidents.size).toBe(1);
    expect(s.texts(), JSON.stringify(s.texts())).not.toContain(PRECEDENTE);
    s.unmount();
  }, 20_000);

  it('signed out: an alert whose result is unknown, the page closed, the network fine: the phone sends the same alert again by itself', async () => {
    const board = freshBoard();
    board.down = true;
    const w = wire([doors(board)]);
    const s = await mountRider();
    expect(s.shows('Me connecter'), 'he is signed out').toBe(true);
    await s.press('SOS');
    await hold(s);
    expect(s.texts(), JSON.stringify(s.texts())).toContain(T_UNKNOWN);
    await s.press('Fermer');
    expect(s.texts(), `signed out too, the screen says it: ${JSON.stringify(s.texts())}`).toContain(PRECEDENTE);
    expect(s.texts()).toContain(RENVOI);
    const envoyes = sosCalls(w).length;

    board.down = false;
    await s.poll();
    for (let i = 0; i < 6; i += 1) await s.settle();
    expect(sosCalls(w).length, 'sent again without a tap').toBeGreaterThan(envoyes);
    expect(ids(w).size, 'the same alert').toBe(1);
    expect(board.incidents.size).toBe(1);
    expect(s.texts(), JSON.stringify(s.texts())).not.toContain(PRECEDENTE);
    await s.press('SOS');
    expect(holdReady(s), JSON.stringify(s.texts())).toBe(true);
    expect(s.texts()).not.toContain(PRECEDENTE);
    s.unmount();
  }, 20_000);
});

describe('pack 02 — Android Back on the SOS page closes it, and never sends or takes back an alert', () => {
  it('opened then Back: the page closes, nothing is sent, the course is his; a hold cut by Back sends nothing', async () => {
    const board = freshBoard();
    const { s, w } = await onCourse(board);
    await s.press('SOS');
    expect(s.shows(NO_SEND)).toBe(true);
    let back = await s.back();
    expect(back.reached, 'nobody listens for Back').toBeGreaterThan(0);
    expect(back.handled, 'Back left the app from the SOS page').toBe(true);
    expect(s.shows(NO_SEND), 'Back did not close the page').toBe(false);
    expect(s.shows('Code de ramassage'), 'the course is gone').toBe(true);
    expect(sosCalls(w)).toHaveLength(0);

    // Finger down, Back before the threshold: the hold is cut, nothing fires.
    await s.press('SOS');
    const c = holdControls(s);
    expect(c).toHaveLength(1);
    await act(async () => {
      (c[0]!.props['onPressIn'] as () => void)();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    back = await s.back();
    expect(back.handled).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(sosCalls(w), 'a hold cut by Back still sent an alert').toHaveLength(0);
    expect(board.incidents.size).toBe(0);

    // Nothing on top any more: Back is the phone's own.
    back = await s.back();
    expect(back.handled, 'Back was kept with nothing to close').toBe(false);
    s.unmount();
  }, 20_000);

  it('Back after the alert left: the page closes, the alert stays open at Séra, nothing is sent again', async () => {
    const board = freshBoard();
    const { s, w } = await onCourse(board);
    await s.press('SOS');
    await hold(s);
    expect(s.texts(), JSON.stringify(s.texts())).toContain(T_RECEIVED);
    const back = await s.back();
    expect(back.handled).toBe(true);
    expect(s.shows(RECEIVED), 'Back did not close the page').toBe(false);
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(sosCalls(w)).toHaveLength(1);
    expect([...board.incidents.values()], 'Back closed the alert').toEqual(['open']);
    s.unmount();
  }, 20_000);
});

describe('pack 09 — a screen reader on the SOS page', () => {
  it('the dock names « Ouvrir SOS »; open, the page is all a screen reader reaches, its title is a heading and the hold says how to hold', async () => {
    const board = freshBoard();
    const { s } = await onCourse(board);
    const named = (name: string) =>
      s.tree.root.findAll((n) => typeof n.type === 'string' && n.props['accessibilityLabel'] === name && typeof n.props['onPress'] === 'function');
    expect(named('Ouvrir SOS'), 'the SOS control has no name of its own').toHaveLength(1);
    // The stage strip is always silent (its course title says the stage), so it is not counted.
    const hidden = () =>
      s.tree.root.findAll((n) => typeof n.type === 'string' && n.props['importantForAccessibility'] === 'no-hide-descendants'
        && !String(n.props['accessibilityLabel'] ?? '').startsWith('Étape en cours :'));
    expect(hidden(), 'something is hidden from a screen reader with no page open').toHaveLength(0);

    await s.press('SOS');
    const behind = hidden();
    // The page under it and the dock (its « Ouvrir SOS » too) are out of reach.
    expect(behind.length, 'the course and the dock are still reachable under the page').toBe(2);
    for (const n of behind) expect(textOf(n).includes(NO_SEND), 'the page itself was hidden').toBe(false);
    expect(behind.some((n) => n.findAll((m) => m.props['accessibilityLabel'] === 'Ouvrir SOS').length > 0)).toBe(true);
    const headings = s.tree.root.findAll((n) => typeof n.type === 'string' && n.props['accessibilityRole'] === 'header');
    expect(headings.map(textOf), 'the page title is not a heading').toContain('SOS');
    const c = holdControls(s);
    expect(c[0]!.props['accessibilityHint']).toBe('Touchez deux fois et gardez le doigt posé.');

    await s.press('Fermer');
    expect(hidden(), 'the course stayed hidden after the page closed').toHaveLength(0);
    s.unmount();
  }, 20_000);

  it('a screen reader is taken to the page\'s title once, and given back to « Ouvrir SOS » when Fermer or Back closes it; the keyboard goes down', async () => {
    const board = freshBoard();
    const { s } = await onCourse(board);
    const rn = await import('./doubles/react-native');
    type Cible = { hote: unknown; props: Record<string, unknown> };
    const focus = () => rn.__evenementsAccessibilite().filter((e) => e.type === 'focus').map((e) => e.cible as Cible);
    expect(focus(), 'focus was moved with no page open').toHaveLength(0);
    const claviers = rn.__keyboardDismissals();

    await s.press('SOS');
    expect(rn.__keyboardDismissals(), 'the keyboard stayed over the page').toBe(claviers + 1);
    expect(focus()).toHaveLength(1);
    expect(focus()[0]!.hote).toBe('Text');
    expect(focus()[0]!.props['accessibilityRole'], 'not taken to the title').toBe('header');
    expect(focus()[0]!.props['children']).toBe('SOS');
    await s.settle();
    expect(focus(), 'a re-render moved the reader again').toHaveLength(1);

    await s.press('Fermer');
    expect(focus()).toHaveLength(2);
    expect(focus()[1]!.props['accessibilityLabel'], 'not given back to the control that opened it').toBe('Ouvrir SOS');

    await s.press('SOS');
    expect((await s.back()).handled).toBe(true);
    expect(focus()).toHaveLength(4);
    expect(focus()[3]!.props['accessibilityLabel']).toBe('Ouvrir SOS');
    s.unmount();
  }, 20_000);
});

describe('pack 02 — Back on the demo build\'s stand-in SOS pages', () => {
  it('a page with no « Fermer » keeps Back and closes nothing; the closed alert\'s page closes like its « Fermer »', async () => {
    for (const k of ['EXPO_PUBLIC_SERA_LOGISTICS_BASE', 'EXPO_PUBLIC_SERA_CUSTODY_BASE', 'EXPO_PUBLIC_SERA_MEDIA_BASE']) delete process.env[k];
    const s = await mountRider();
    await s.press('SOS');
    await hold(s);
    expect(s.canPress('(aperçu) réponse de Séra'), JSON.stringify(s.texts())).toBe(true);
    expect(s.canPress('Fermer'), 'this page has a « Fermer » after all').toBe(false);
    expect((await s.back()).handled).toBe(true);
    expect(s.canPress('(aperçu) réponse de Séra'), 'Back closed a page with no way to close it').toBe(true);
    await s.press('(aperçu) réponse de Séra');
    expect(s.canPress('Je suis en sécurité — clore'), JSON.stringify(s.texts())).toBe(true);
    expect((await s.back()).handled).toBe(true);
    expect(s.canPress('Je suis en sécurité — clore'), 'Back closed the answered page').toBe(true);
    await s.press('Je suis en sécurité — clore');
    expect(s.shows('Clos.'), JSON.stringify(s.texts())).toBe(true);
    expect((await s.back()).handled).toBe(true);
    expect(s.shows('Clos.'), 'Back did not close the closed alert\'s page').toBe(false);
    expect(s.canPress('SOS')).toBe(true);
    s.unmount();
  }, 20_000);
});

describe('the Back double states its bound', () => {
  it('newest listener first, the first « true » keeps it, none means the phone leaves; a removed listener is not asked', async () => {
    const { BackHandler, __pressBack } = await import('./doubles/react-native');
    const asked: string[] = [];
    const a = BackHandler.addEventListener('hardwareBackPress', () => {
      asked.push('a');
      return true;
    });
    const b = BackHandler.addEventListener('hardwareBackPress', () => {
      asked.push('b');
      return false;
    });
    expect(__pressBack()).toEqual({ reached: 2, handled: true });
    expect(asked).toEqual(['b', 'a']);
    a.remove();
    asked.length = 0;
    expect(__pressBack()).toEqual({ reached: 1, handled: false });
    expect(asked).toEqual(['b']);
    b.remove();
    expect(__pressBack()).toEqual({ reached: 0, handled: false });
  });
});

describe('X03 — the demo world keeps its own offline line', () => {
  it('the demo banner is unchanged; only a live build says nothing waits', async () => {
    for (const k of ['EXPO_PUBLIC_SERA_LOGISTICS_BASE', 'EXPO_PUBLIC_SERA_CUSTODY_BASE', 'EXPO_PUBLIC_SERA_MEDIA_BASE']) delete process.env[k];
    const s = await mountRider();
    await s.press('Basculer hors ligne (essai)');
    expect(s.shows("Hors ligne : vos actions attendent le réseau. Rien n'est perdu."), JSON.stringify(s.texts())).toBe(true);
    expect(s.shows(OFFLINE_WIRED)).toBe(false);
    s.unmount();
  }, 20_000);
});

describe('the slow-disk control on the file double states its bound', () => {
  it('a slowed move waits for « liberer », then lands the same bytes; a refused write still refuses', async () => {
    const dir = disk.Paths.document;
    const tmp = new disk.File(dir, 'x-slow.json.tmp');
    tmp.write('abc');
    disk.__ralentir('x-slow');
    let done = false;
    const moving = tmp.move(new disk.File(dir, 'x-slow.json'), { overwrite: true }).then(() => {
      done = true;
    });
    await Promise.resolve();
    expect(done, 'the slow move did not wait').toBe(false);
    expect(disk.__files()['x-slow.json']).toBeUndefined();
    disk.__liberer();
    await moving;
    expect(disk.__files()['x-slow.json']).toBe('abc');
    disk.__refuseWrites('x-slow');
    expect(() => new disk.File(dir, 'x-slow.json.tmp').write('d')).toThrow(/ENOSPC/);
  });
});
