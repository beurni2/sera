import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route, type Screen } from './rendu';
import { __modeChargement } from './doubles/expo-audio';
import { affectation, alerte, moi } from './doubles/reponses-sera';
import { GARDE_MS } from '../src/ui/garde-tape';

/**
 * ═══ RENDU — A READ OF HIS SESSION THAT BRINGS NOTHING NEW CHANGES NOTHING ═══
 *
 * Signed in, the phone reads his session from Séra every twenty seconds, all
 * day. Most reads bring exactly what the screen already shows. On a phone
 * with little memory, such a read must not draw the whole screen again, and
 * must not go to the disk for an alert outbox that holds nothing. What a read
 * must keep doing is send again an alert Séra has not taken yet: that beat
 * is the SOS's, and it stays.
 *
 * ⚠ THE PROBE: the props object React hands each element the app draws.
 * React keeps the SAME object for an element it did not draw again, and any
 * new drawing makes a new one — so comparing them asks only « did React draw
 * this again ». The CONTROLS below certify it both ways. A pass-through spy
 * counts the reads of the outbox file on the file-system double; it changes
 * no answer. THE BOUND: nothing about appearance, and nothing about speed —
 * how the screen feels on the 2 GB phone is measured on the phone itself.
 *
 * ⚠ THE STAND-INS: `/rider/moi` and the named SOS door in the shapes
 * `reponses-sera` gives, judged against the doors' recordings by the harness;
 * a 503 with no reason is the platform's, not the door's.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const HOLD = 'Maintenir pour envoyer';
const OUTBOX = 'sera-outbox';

let disk: typeof import('./doubles/expo-file-system');
beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  disk = await import('./doubles/expo-file-system');
  disk.__resetFiles();
  __modeChargement(null);
  wiredEnv();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

interface Monde {
  /** Séra offers him a course in his next read. */
  course: boolean;
  /** The SOS door answers with the platform's 503. */
  sosEnPanne: boolean;
  incidents: Set<string>;
}
const monde = (o: Partial<Monde> = {}): Monde => ({ course: false, sosEnPanne: false, incidents: new Set(), ...o });

function logistics(m: Monde): Route {
  return (path, body) => {
    if (path === '/rider/moi') {
      return moi({
        assignment: m.course
          ? affectation({ assignmentId: 'as-egale-1', taskId: 'task-egale-1', orderId: 'ord-egale-1', status: 'active_unacknowledged' })
          : null,
      });
    }
    if (path === '/rider/sos') {
      if (m.sosEnPanne) return { status: 503, json: { ok: false } };
      const id = String(body?.['command_id'] ?? '');
      const duplicate = m.incidents.has(id);
      m.incidents.add(id);
      return alerte({ commandId: id, duplicate });
    }
    return null;
  };
}

async function connecte(m: Monde): Promise<{ s: Screen; calls: { path: string }[] }> {
  const w = wire([logistics(m)]);
  const s = await mountRider();
  await s.type(CODE);
  await s.press('Me connecter');
  for (let i = 0; i < 3; i += 1) await s.settle();
  // The buttons of the page he lands on have stood their second (SECOND-TAP-1):
  // it is drawn once more when it ends, and that is not a read's doing.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(GARDE_MS);
  });
  return { s, calls: w.calls };
}

/** The props object React handed each element the app draws, in tree order. */
const empreinte = (s: Screen): unknown[] => s.tree.root.findAll((n) => typeof n.type === 'string').map((n) => n.props);
/** How many elements React drew again between two prints. */
const redessines = (avant: unknown[], apres: unknown[]): number =>
  Math.max(avant.length, apres.length) - apres.filter((p, i) => p === avant[i]).length;

/** Every read of the outbox file from here on, through a pass-through spy. */
function lecturesOutbox(): () => number {
  const lus: string[] = [];
  const texte = disk.File.prototype.text;
  vi.spyOn(disk.File.prototype, 'text').mockImplementation(async function (this: InstanceType<typeof disk.File>) {
    lus.push(this.uri.slice(this.uri.lastIndexOf('/') + 1));
    return texte.call(this);
  });
  return () => lus.filter((n) => n.startsWith(OUTBOX)).length;
}

const textOf = (n: ReactTestInstance): string => n.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join('');
/** The SOS fires on a deliberate HOLD (`onPressIn`, then 650 ms), never on a tap. */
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
const ecran = (s: Screen): string => JSON.stringify(s.texts());

describe('a read of his session that brings nothing new changes nothing', () => {
  it('CONTROL: with no read, nothing is drawn again; a read that brings a course draws the screen again', async () => {
    const m = monde();
    const { s, calls } = await connecte(m);
    const lectures = calls.filter((c) => c.path === '/rider/moi').length;
    const avant = empreinte(s);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(18_000);
    });
    expect(calls.filter((c) => c.path === '/rider/moi').length, 'no read in that time').toBe(lectures);
    expect(redessines(avant, empreinte(s)), 'nothing happened, nothing was drawn again').toBe(0);

    m.course = true;
    await s.poll();
    for (let i = 0; i < 3; i += 1) await s.settle();
    expect(s.shows('Nouvelle course'), ecran(s)).toBe(true);
    expect(redessines(avant, empreinte(s)), 'a new course is drawn').toBeGreaterThan(0);
    s.unmount();
  });

  it('a read that equals what the screen shows draws nothing again', async () => {
    const { s, calls } = await connecte(monde());
    expect(s.shows('En ligne'), ecran(s)).toBe(true);
    const lectures = calls.filter((c) => c.path === '/rider/moi').length;
    const avant = empreinte(s);
    await s.poll();
    for (let i = 0; i < 3; i += 1) await s.settle();
    expect(calls.filter((c) => c.path === '/rider/moi').length, 'his session was read').toBe(lectures + 1);
    const n = redessines(avant, empreinte(s));
    expect(n, `${String(n)} of ${String(avant.length)} elements drawn again for a read that changed nothing`).toBe(0);
    s.unmount();
  });

  it('with nothing in the alert outbox, a read that changes nothing does not read the outbox file', async () => {
    disk.__seed(`${OUTBOX}.json`, '[]');
    const { s, calls } = await connecte(monde());
    expect(s.shows('En ligne'), ecran(s)).toBe(true);
    const lectures = calls.filter((c) => c.path === '/rider/moi').length;
    const lus = lecturesOutbox();
    await s.poll();
    for (let i = 0; i < 3; i += 1) await s.settle();
    expect(calls.filter((c) => c.path === '/rider/moi').length, 'his session was read').toBe(lectures + 1);
    expect(lus(), 'reads of the empty outbox file during that read').toBe(0);
    s.unmount();
  });

  it('an alert Séra has not taken yet is still sent again on the next read of his session, even one that changes nothing', async () => {
    const m = monde({ sosEnPanne: true });
    const { s, calls } = await connecte(m);
    await s.press('SOS');
    await holdSos(s);
    const envois = () => calls.filter((c) => c.path === '/rider/sos').length;
    expect(envois(), 'the alert left once').toBe(1);
    expect(disk.__files()[`${OUTBOX}.json`] ?? '[]', 'the alert waits on the phone').not.toBe('[]');

    m.sosEnPanne = false;
    await s.poll();
    for (let i = 0; i < 6; i += 1) await s.settle();
    expect(envois(), `the next read sent it again: ${ecran(s)}`).toBe(2);
    expect(s.shows("Séra a reçu l'alerte."), ecran(s)).toBe(true);
    expect(disk.__files()[`${OUTBOX}.json`], 'nothing left waiting').toBe('[]');
    s.unmount();
  });
});
