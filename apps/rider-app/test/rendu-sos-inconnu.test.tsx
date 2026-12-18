import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route, type Screen } from './rendu';
import { alerte } from './doubles/reponses-sera';
import { __modeChargement } from './doubles/expo-audio';
import { freshCourse, logistiqueCourse } from './doubles/logistique-course';

/**
 * ═══ RENDU-RÉEL — the SOS sheet says only what is true, signed in or not ═══
 *
 * Founder ruling (2026-11-30): « It leaves the phone with no name. One open
 * alert per phone, at most 20 unnamed open at once; past that the sheet says
 * to call Séra. »
 *
 * A rider with no code in memory — a fresh phone, an app restart, a code just
 * replaced — holds the same SOS disc as everyone else. His alert goes to
 * Séra's door for alerts with no name, under the phone's own id, and the
 * page tells him only what Séra actually has. Before the hold, the page
 * promises nothing the app does not do: no position, no one on the way, and
 * it says that opening it sends nothing (pack R69).
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const ORDER = 'ord-rendu-sos-inconnu';
const HOLD = 'Maintenir pour envoyer';
const RECEIVED = "Séra a reçu l'alerte.";
const HUMAN = "Cela ne veut pas dire qu'une personne l'a vue.";
/** Pack R73: Séra answered and did not take it, or its door is full. */
const REFUSED = 'SOS non enregistré';
/** No answer at all: the result is not known, so nothing is claimed either way. */
const NO_ANSWER = "Pas de réponse de Séra : l'alerte n'est pas confirmée.";
const NETWORK_WAIT = 'Elle reste enregistrée ici et repart avec le réseau.';
const KEPT_ON_PHONE = "L'alerte reste sur ce téléphone.";
const NOT_RECEIVED = "Séra ne l'a pas encore reçue. Appelez Séra si vous pouvez.";
const FULL = "Séra n'a pas pu noter l'alerte.";
const CALL_NOW = 'Appelez Séra maintenant.';
const QUEUED = 'SOS en attente du réseau';
const QUEUED_HINT = "Alerte enregistrée ici. Elle n'est pas encore envoyée.";
const PHONE_FILE = 'sera-telephone.txt';
/** Pack R69: opening the page sends nothing, and the page says so. */
const CONFIRM = "Ouvrir cette fenêtre n'envoie pas d'alerte.";
const RETRY = "Réessayer l'envoi";

/** The file-system double the mounted app imports — fetched AFTER the module
 *  reset, so the disk this test reads is the disk the app writes to. */
let disk: typeof import('./doubles/expo-file-system');
/** The network double the mounted app listens to — same reason. */
let reseau: typeof import('./doubles/expo-network');

/**
 * Séra's door for alerts with no name, CERTIFIED TO THE REAL WORKER (Execution
 * Contract §3) — `worker/sos-book.ts` and
 * `services/logistics-service/test/sos-inconnu.e2e.test.ts` drive the same
 * rules on the real logistics Worker, and this stand-in is never kinder:
 *
 *   · `command_id` and `phoneId` are required strings of at most 256
 *     characters once trimmed, or the answer is 400 `malformed`;
 *   · a `command_id` already recorded replays `{ ok, duplicate: true }`;
 *   · a phone that already has an OPEN alert is answered the same replay, and
 *     nothing is written;
 *   · twenty OPEN alerts with no name: 429 `{ ok: false, reason: 'complet' }`,
 *     and nothing is written;
 *   · otherwise the alert is written OPEN and the answer is
 *     `{ ok: true, duplicate: false }` — nothing about any other alert.
 *
 * Only a human at the ops door acknowledges; `acknowledge` stands for that.
 */
interface UnnamedBoard {
  readonly incidents: Map<string, { phoneId: string; state: 'open' | 'acknowledged' }>;
}
const MAX_ID = 256;
const isId = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '' && v.trim().length <= MAX_ID;
function porteSansNom(board: UnnamedBoard): Route {
  return (path, body) => {
    if (path !== '/sos/inconnu') return null;
    const id = body?.['command_id'];
    const phone = body?.['phoneId'];
    if (!isId(id) || !isId(phone)) return { status: 400, json: { ok: false, reason: 'malformed' } };
    if (board.incidents.has(id.trim())) return { status: 200, json: { ok: true, duplicate: true } };
    const open = [...board.incidents.values()].filter((i) => i.state === 'open');
    if (open.some((i) => i.phoneId === phone.trim())) return { status: 200, json: { ok: true, duplicate: true } };
    if (open.length >= 20) return { status: 429, json: { ok: false, reason: 'complet' } };
    board.incidents.set(id.trim(), { phoneId: phone.trim(), state: 'open' });
    return { status: 200, json: { ok: true, duplicate: false } };
  };
}

/**
 * The rider door's SOS, CERTIFIED TO THE REAL WORKER as `rendu-sos.test.tsx`'s
 * board is (`worker/sos-book.ts` `raise`, first-wins on `command_id`, born
 * open). `codeMort` stands for a code the founder replaced: the real door
 * answers its one uniform 401 and writes nothing.
 */
function porteCoursier(incidents: Set<string>, codeMort = false): Route {
  return (path, body) => {
    if (path !== '/rider/sos') return null;
    if (codeMort) return { status: 401, json: { error: 'unauthorized' } };
    const id = body?.['command_id'];
    if (!isId(id)) return { status: 400, json: { ok: false, reason: 'malformed' } };
    const duplicate = incidents.has(id);
    incidents.add(id);
    return alerte({ commandId: id, duplicate });
  };
}

/** Twenty alerts with no name already open, from twenty other phones. */
function full(): UnnamedBoard {
  const incidents = new Map<string, { phoneId: string; state: 'open' | 'acknowledged' }>();
  for (let i = 0; i < 20; i += 1) incidents.set(`cmd-other-${i}`, { phoneId: `phone-other-${i}`, state: 'open' });
  return { incidents };
}

const textOf = (n: ReactTestInstance): string =>
  n.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join('');

/** The SOS fires on a deliberate HOLD (`onPressIn`, then 650 ms), never on a
 *  tap — so this presses and holds the one control that says so. */
async function holdSos(s: Screen): Promise<void> {
  const controls = s.tree.root.findAll(
    (n) => typeof n.type === 'string' && typeof n.props['onPressIn'] === 'function' && textOf(n).includes(HOLD),
  );
  expect(controls, `exactly one « ${HOLD} » control. On screen: ${JSON.stringify(s.texts())}`).toHaveLength(1);
  await act(async () => {
    (controls[0]!.props['onPressIn'] as () => void)();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(650);
  });
  for (let i = 0; i < 6; i += 1) await s.settle();
}

/** The one hold control, present, enabled and reachable — it answers a HOLD
 *  (`onPressIn`), so the harness's tap check cannot see it. */
function holdReady(s: Screen): boolean {
  const controls = s.tree.root.findAll(
    (n) => typeof n.type === 'string' && typeof n.props['onPressIn'] === 'function' && textOf(n).includes(HOLD),
  );
  if (controls.length !== 1 || controls[0]!.props['disabled'] === true) return false;
  for (let n: ReactTestInstance | null = controls[0]!; n !== null; n = (n.parent as ReactTestInstance | null) ?? null) {
    if (n.props['pointerEvents'] === 'none') return false;
  }
  return true;
}

/** What the sheet added to the screen: every string on screen once it is
 *  open that was not there before — the sheet's own words, nothing behind it. */
async function sheetWords(s: Screen): Promise<string[]> {
  const before = new Set(s.texts());
  await s.press('SOS');
  return s.texts().filter((t) => !before.has(t));
}

const sosCalls = (w: { calls: { path: string; body: Record<string, unknown> | null }[] }) =>
  w.calls.filter((c) => c.path.includes('sos'));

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

describe('before the hold, the sheet promises only what the app does', () => {
  it('signed out: the page says opening it sends nothing — never a position, never someone coming', async () => {
    wire([porteSansNom({ incidents: new Map() })]);
    const s = await mountRider();
    const words = await sheetWords(s);
    expect(words, JSON.stringify(s.texts())).toContain(CONFIRM);
    expect(words).toEqual(expect.arrayContaining(['Votre sécurité passe avant la livraison.', "Si besoin, cherchez de l'aide tout de suite près de vous.", 'La garde ne change pas.']));
    expect(words.filter((t) => /position|arriv/i.test(t)), 'the sheet claims a position or an arrival').toEqual([]);
    expect(holdReady(s), 'the primary action is there and pressable').toBe(true);
  }, 20_000);

  it('signed in, on a course: the same true sentence before the hold', async () => {
    wire([logistiqueCourse(freshCourse(), ORDER)]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    await s.press('Accepter la course');
    await s.press('Continuer le ramassage');
    expect(s.shows('Code de ramassage'), JSON.stringify(s.texts())).toBe(true);
    const words = await sheetWords(s);
    expect(words, JSON.stringify(s.texts())).toContain(CONFIRM);
    expect(words.filter((t) => /position|arriv/i.test(t)), 'the sheet claims a position or an arrival').toEqual([]);
    expect(holdReady(s)).toBe(true);
  }, 20_000);
});

describe('signed out, network up: the alert reaches Séra with no name', () => {
  it('one hold sends ONE alert to the door for alerts with no name, and the sheet says Séra has it', async () => {
    const board: UnnamedBoard = { incidents: new Map() };
    const w = wire([porteSansNom(board)]);
    const s = await mountRider();
    expect(s.shows('Me connecter'), 'he is on the sign-in screen, with no code').toBe(true);

    await s.press('SOS');
    await holdSos(s);

    const sent = sosCalls(w);
    expect(sent.map((c) => c.path), `the alert never left the phone. On screen: ${JSON.stringify(s.texts())}`).toEqual(['/sos/inconnu']);
    expect(board.incidents.size).toBe(1);
    expect(s.shows(RECEIVED), JSON.stringify(s.texts())).toBe(true);
    expect(s.shows(REFUSED), 'the sheet says it was not taken while Séra has it').toBe(false);
    expect(s.shows(NETWORK_WAIT), 'the sheet blames the network while the network works').toBe(false);
  }, 20_000);
});

describe('the network double can take the phone offline and back (its bounds, checked)', () => {
  it('untouched it is online and silent; a cut and a return reach each listener with the state, and getNetworkStateAsync agrees; remove() stops it', async () => {
    const heard: boolean[] = [];
    expect(await reseau.getNetworkStateAsync()).toEqual({ isConnected: true, isInternetReachable: true });
    const sub = reseau.addNetworkStateListener((e) => heard.push(e.isInternetReachable));
    expect(heard, 'a listener was called with nothing happening').toEqual([]);
    reseau.__couper();
    expect(await reseau.getNetworkStateAsync()).toEqual({ isConnected: false, isInternetReachable: false });
    reseau.__retablir();
    expect(heard).toEqual([false, true]);
    sub.remove();
    reseau.__couper();
    expect(heard, 'a removed listener still hears').toEqual([false, true]);
    reseau.__retablir();
  });
});

describe('signed in, the SOS is as before', () => {
  it('one hold goes to the rider door only, the sheet says Séra has it, and Fermer gives him his course back', async () => {
    const named = new Set<string>();
    const w = wire([logistiqueCourse(freshCourse(), ORDER), porteCoursier(named), porteSansNom({ incidents: new Map() })]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    await s.press('Accepter la course');
    await s.press('Continuer le ramassage');
    await s.press('SOS');
    expect(holdReady(s)).toBe(true);
    await holdSos(s);
    expect(sosCalls(w).map((c) => c.path)).toEqual(['/rider/sos']);
    expect(named.size).toBe(1);
    expect(s.shows(RECEIVED), JSON.stringify(s.texts())).toBe(true);
    expect(s.shows(HUMAN)).toBe(true);
    await s.press('Fermer');
    expect(s.shows(RECEIVED), 'the sheet did not close').toBe(false);
    expect(s.shows('Code de ramassage'), 'he did not get his course back').toBe(true);
  }, 20_000);

  it('a code the rider door refuses: he is signed out, the SAME alert goes with no name at once, and the sheet says Séra has it', async () => {
    const board: UnnamedBoard = { incidents: new Map() };
    const w = wire([logistiqueCourse(freshCourse(), ORDER), porteCoursier(new Set(), true), porteSansNom(board)]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    await s.press('Accepter la course');
    await s.press('SOS');
    await holdSos(s);

    const sent = sosCalls(w);
    expect(sent.map((c) => c.path), JSON.stringify(s.texts())).toEqual(['/rider/sos', '/sos/inconnu']);
    expect(sent[1]!.body?.['command_id'], 'one press, one alert').toBe(sent[0]!.body?.['command_id']);
    expect(board.incidents.size).toBe(1);
    expect(s.shows(RECEIVED), JSON.stringify(s.texts())).toBe(true);
    await s.press('Fermer');
    expect(s.canPress('Me reconnecter'), 'he is back on the code field, and it answers').toBe(true);
  }, 20_000);
});

describe('signed out: the alert leaves under the phone’s own id', () => {
  it('the id the alert carries is the one kept on the phone; Fermer closes the sheet and the sign-in still answers', async () => {
    const board: UnnamedBoard = { incidents: new Map() };
    const w = wire([porteSansNom(board)]);
    const s = await mountRider();
    await s.press('SOS');
    await holdSos(s);
    const kept = disk.__files()[PHONE_FILE];
    expect(kept, 'the phone id was not kept on the phone').toMatch(/^[0-9a-f-]{36}$/);
    expect(sosCalls(w)[0]!.body?.['phoneId']).toBe(kept);
    expect(Object.keys(sosCalls(w)[0]!.body ?? {}).sort(), 'the alert claims a rider, a shift or a course').toEqual(['command_id', 'hours', 'phoneId', 'raisedAt']);
    expect(s.shows(RECEIVED)).toBe(true);
    await s.press('Fermer');
    expect(s.shows(RECEIVED)).toBe(false);
    expect(s.canPress('Me connecter')).toBe(true);
    expect(s.texts().length, 'the tree survived').toBeGreaterThan(0);
  }, 20_000);

  it('after a restart the phone keeps the same id, so its open alert is not opened twice', async () => {
    const board: UnnamedBoard = { incidents: new Map() };
    const w = wire([porteSansNom(board)]);
    const first = await mountRider();
    await first.press('SOS');
    await holdSos(first);
    const kept = disk.__files()[PHONE_FILE]!;
    first.unmount();

    // The app is killed and opened again: fresh modules, the same disk.
    vi.resetModules();
    disk = await import('./doubles/expo-file-system');
    disk.__seed(PHONE_FILE, kept);
    const again = await mountRider();
    await again.press('SOS');
    await holdSos(again);
    const ids = sosCalls(w).map((c) => c.body?.['phoneId']);
    expect(ids).toEqual([kept, kept]);
    expect(board.incidents.size, 'one phone, one open alert').toBe(1);
    expect(again.shows(RECEIVED)).toBe(true);
  }, 20_000);

  it('twenty alerts with no name are open: the sheet says to call Séra now, Fermer is the way out, and the alert stays on the phone until Séra can take it', async () => {
    const board = full();
    const w = wire([porteSansNom(board)]);
    const s = await mountRider();
    await s.press('SOS');
    await holdSos(s);
    expect(sosCalls(w)).toHaveLength(1);
    expect(s.shows(FULL), JSON.stringify(s.texts())).toBe(true);
    expect(s.shows(CALL_NOW)).toBe(true);
    expect(s.shows(RECEIVED)).toBe(false);
    expect(s.shows(NETWORK_WAIT), 'the sheet blames the network').toBe(false);
    const id = sosCalls(w)[0]!.body?.['command_id'] as string;
    expect(disk.__files()['sera-outbox.json'], 'the refused alert left the phone').toContain(id);

    await s.press('Fermer');
    expect(s.shows(FULL), 'the sheet did not close').toBe(false);
    expect(s.canPress('Me connecter')).toBe(true);

    // The founder answers one; the next time the phone reaches Séra, the alert goes.
    board.incidents.get('cmd-other-0')!.state = 'acknowledged';
    await act(async () => reseau.__couper());
    await act(async () => reseau.__retablir());
    for (let i = 0; i < 6; i += 1) await s.settle();
    expect(sosCalls(w).map((c) => c.body?.['command_id'])).toEqual([id, id]);
    expect(board.incidents.get(id)?.state).toBe('open');
    expect(disk.__files()['sera-outbox.json']).not.toContain(id);
  }, 20_000);

  it('Séra answers but does not take it: « not yet received, call Séra » — never the network sentence', async () => {
    // The door's own failure is a 500 it was never recorded giving; what reaches
    // the phone here is a 5xx with no reason of the door's, the platform's.
    const w = wire([(path) => (path === '/sos/inconnu' ? { status: 503, json: { ok: false } } : null)]);
    const s = await mountRider();
    await s.press('SOS');
    await holdSos(s);
    expect(sosCalls(w)).toHaveLength(1);
    expect(s.shows(REFUSED), JSON.stringify(s.texts())).toBe(true);
    expect(s.shows(NOT_RECEIVED)).toBe(true);
    expect(s.shows(NETWORK_WAIT), 'the network works; it is not the cause').toBe(false);
    expect(s.shows(NO_ANSWER), 'Séra answered; « no answer » is false').toBe(false);
    await s.press('Fermer');
    expect(s.canPress('Me connecter')).toBe(true);
  }, 20_000);

  it('no answer comes back: the sheet says no answer and that the alert stays on the phone, never that it leaves by itself', async () => {
    wire([]);
    const inner = globalThis.fetch;
    (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit) => {
      if (String(input).endsWith('/sos/inconnu')) throw new TypeError('Network request failed');
      return inner(input, init);
    };
    const s = await mountRider();
    await s.press('SOS');
    await holdSos(s);
    expect(s.shows(NO_ANSWER), JSON.stringify(s.texts())).toBe(true);
    // Online and signed out, nothing sends it again by itself: « repart avec
    // le réseau » would promise a send that only the retry makes.
    expect(s.shows(KEPT_ON_PHONE)).toBe(true);
    expect(s.shows(NETWORK_WAIT), 'a send by itself the app will not make').toBe(false);
    expect(s.shows(NOT_RECEIVED)).toBe(false);
    expect(s.shows(REFUSED), 'nobody answered; « non enregistré » is a refusal nobody heard').toBe(false);
    await s.press('Fermer');
    expect(s.canPress('Me connecter')).toBe(true);
  }, 20_000);

  it('offline: nothing leaves and the sheet says it waits for the network; when the network returns the SAME alert goes, once', async () => {
    const board: UnnamedBoard = { incidents: new Map() };
    const w = wire([porteSansNom(board)]);
    const s = await mountRider();
    await act(async () => reseau.__couper());
    await s.settle();
    await s.press('SOS');
    expect(holdReady(s)).toBe(true);
    await holdSos(s);
    expect(sosCalls(w), 'an alert left an offline phone').toHaveLength(0);
    expect(s.shows(QUEUED), JSON.stringify(s.texts())).toBe(true);
    expect(s.shows(QUEUED_HINT)).toBe(true);
    expect(s.shows(RECEIVED)).toBe(false);
    await s.press('Fermer');
    expect(s.shows(QUEUED), 'the sheet did not close').toBe(false);

    await act(async () => reseau.__retablir());
    for (let i = 0; i < 6; i += 1) await s.settle();
    expect(sosCalls(w).map((c) => c.path)).toEqual(['/sos/inconnu']);
    expect(board.incidents.size).toBe(1);
  }, 20_000);

  it('pressed offline, the sheet left open: when the network returns and Séra takes it, the sheet says Séra has it — no longer that it waits', async () => {
    const board: UnnamedBoard = { incidents: new Map() };
    const w = wire([porteSansNom(board)]);
    const s = await mountRider();
    await act(async () => reseau.__couper());
    await s.settle();
    await s.press('SOS');
    await holdSos(s);
    expect(s.shows(QUEUED), JSON.stringify(s.texts())).toBe(true);

    await act(async () => reseau.__retablir());
    for (let i = 0; i < 6; i += 1) await s.settle();
    expect(sosCalls(w)).toHaveLength(1);
    expect(board.incidents.size).toBe(1);
    expect(s.shows(RECEIVED), JSON.stringify(s.texts())).toBe(true);
    expect(s.shows(QUEUED), 'the sheet still says it waits for the network').toBe(false);
    expect(s.shows(QUEUED_HINT)).toBe(false);
    await s.press('Fermer');
    expect(s.shows(RECEIVED), 'the sheet did not close').toBe(false);
    expect(s.canPress('Me connecter')).toBe(true);
  }, 20_000);

  it('pressed offline, the sheet left open: when the network returns to a full door, the sheet says to call Séra now — never that it waits for the network', async () => {
    const board = full();
    const w = wire([porteSansNom(board)]);
    const s = await mountRider();
    await act(async () => reseau.__couper());
    await s.settle();
    await s.press('SOS');
    await holdSos(s);
    expect(s.shows(QUEUED), JSON.stringify(s.texts())).toBe(true);

    await act(async () => reseau.__retablir());
    for (let i = 0; i < 6; i += 1) await s.settle();
    expect(sosCalls(w)).toHaveLength(1);
    expect(board.incidents.size, 'a full door wrote it').toBe(20);
    expect(s.shows(FULL), JSON.stringify(s.texts())).toBe(true);
    expect(s.shows(CALL_NOW)).toBe(true);
    expect(s.shows(QUEUED), 'the sheet still says it waits for the network').toBe(false);
    expect(s.shows(NETWORK_WAIT), 'the network works; it is not the cause').toBe(false);
    const id = sosCalls(w)[0]!.body?.['command_id'] as string;
    expect(disk.__files()['sera-outbox.json'], 'the refused alert left the phone').toContain(id);
    await s.press('Fermer');
    expect(s.shows(FULL), 'the sheet did not close').toBe(false);
    expect(s.canPress('Me connecter')).toBe(true);
  }, 20_000);
});
