import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, type Route, type Screen } from './rendu';
import { __resetFiles } from './doubles/expo-file-system';
import { __modeChargement, __resetSources, __sources } from './doubles/expo-audio';
import { accepte, affectation, alerte, moi } from './doubles/reponses-sera';

/**
 * ═══ RENDU — SÉRA'S ADDRESS WITH A SPACE AT ITS END: EVERY DOOR STILL ANSWERS ═══
 *
 * The build's address for Séra is typed by a person, and a space at its end
 * cannot be seen. The sign-in reads that address trimmed; the alert, the
 * buyer's voice note and the supplier's photos read the very same address,
 * because SOS is the one act that cannot wait.
 *
 * ⚠ THE STAND-INS: `/rider/moi`, the ack door and the named SOS door, in the
 * shapes `reponses-sera` gives (certified by their own e2e suites) and judged
 * against the doors' recordings by the harness. The voice note and the photos
 * are what the phone hands its native player and image: the doubles record
 * the source they are given. Its bound, like every double here: nothing
 * about appearance.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const ORDER = 'ord-adresse-espace';
const VOIX = 'media/11111111-2222-4333-8444-555555555555';
const PHOTO = 'media/22222222-3333-4444-8555-666666666666';
const HOLD = 'Maintenir pour envoyer';
const PORTE = { uri: 'http://logistics.test/rider/repere-audio', headers: { Authorization: `Bearer ${CODE}` } };

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  __resetFiles();
  __modeChargement(null);
  __resetSources();
  // The three addresses as a build may carry them: each with a space at its end.
  process.env['EXPO_PUBLIC_SERA_LOGISTICS_BASE'] = 'http://logistics.test ';
  process.env['EXPO_PUBLIC_SERA_CUSTODY_BASE'] = 'http://custody.test ';
  process.env['EXPO_PUBLIC_SERA_MEDIA_BASE'] = 'http://media.test ';
});
afterEach(() => {
  vi.useRealTimers();
});

interface Monde {
  course: boolean;
  status: 'active_unacknowledged' | 'acknowledged';
  incidents: Set<string>;
}

function logistics(m: Monde): Route {
  return (path, body) => {
    if (path === '/rider/moi') {
      if (!m.course) return moi({ assignment: null });
      return moi({
        assignment: affectation({
          assignmentId: 'as-espace-1',
          taskId: 'task-espace-1',
          orderId: ORDER,
          status: m.status,
          repereAudioRef: VOIX,
          preuvePhotoRefs: [PHOTO],
          // Withheld by `affectation()` until he accepted — the Worker's bound.
          codeRamassage: 'ABC-DEF',
        }),
      });
    }
    if (path === '/rider/assignment/ack') {
      const duplicate = m.status === 'acknowledged';
      m.status = 'acknowledged';
      return accepte({ duplicate });
    }
    if (path === '/rider/sos') {
      const id = String(body?.['command_id'] ?? '');
      const duplicate = m.incidents.has(id);
      m.incidents.add(id);
      return alerte({ commandId: id, duplicate });
    }
    return null;
  };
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

async function connecte(m: Monde): Promise<{ s: Screen; calls: { path: string }[] }> {
  const w = wire([logistics(m)]);
  const s = await mountRider();
  await s.type(CODE);
  await s.press('Me connecter');
  return { s, calls: w.calls };
}
const ecran = (s: Screen): string => JSON.stringify(s.texts());

describe('Séra’s address with a space at its end: the rider’s alert, her voice and the photos use the address the sign-in uses', () => {
  it('SOS: held, the alert reaches Séra, and Séra’s answer is said', async () => {
    const { s, calls } = await connecte({ course: false, status: 'active_unacknowledged', incidents: new Set() });
    expect(s.shows('En ligne'), `signed in, as today: ${ecran(s)}`).toBe(true);
    await s.press('SOS');
    await holdSos(s);
    expect(s.texts().length, 'the tree survived the hold').toBeGreaterThan(0);
    expect(calls.filter((c) => c.path === '/rider/sos').length, `the alert reached Séra: ${ecran(s)}`).toBe(1);
    expect(s.shows("Séra a reçu l'alerte."), ecran(s)).toBe(true);
    s.unmount();
  });

  it('her voice note: once he accepts, the player is given Séra’s own door on that address, his code in a header', async () => {
    const { s } = await connecte({ course: true, status: 'active_unacknowledged', incidents: new Set() });
    await s.press('Accepter la course');
    await s.press('Écouter le repère');
    expect(__sources(), 'the address the player was given').toEqual([PORTE]);
    s.unmount();
  });

  it('the supplier’s photos on the offer: each is asked of Séra’s media address', async () => {
    const { s } = await connecte({ course: true, status: 'active_unacknowledged', incidents: new Set() });
    expect(s.shows('Nouvelle course'), ecran(s)).toBe(true);
    const sources = s.tree.root
      .findAllByType('Image' as never)
      .map((n) => (n.props['source'] as { uri?: string } | undefined)?.uri ?? '')
      .filter((u) => u.includes(PHOTO));
    expect(sources, 'the address each photo is asked of').toEqual([`http://media.test/${PHOTO}`]);
    s.unmount();
  });
});
