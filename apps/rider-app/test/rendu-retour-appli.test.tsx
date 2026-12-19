import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv } from './rendu';
import { moi } from './doubles/reponses-sera';

/**
 * He leaves Séra for the map app and comes back: what is on screen may be up
 * to one poll old (20 s). Coming back to the front reads his session once,
 * at once. The double knows the EVENT only; what the phone shows is not here.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const BASES = ['EXPO_PUBLIC_SERA_LOGISTICS_BASE', 'EXPO_PUBLIC_SERA_CUSTODY_BASE', 'EXPO_PUBLIC_SERA_MEDIA_BASE'];

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  wiredEnv();
});
afterEach(() => {
  vi.useRealTimers();
  for (const k of BASES) delete process.env[k];
});

describe('back from the map app', () => {
  it('coming back to the front reads his session once, with no wait for the clock; going away reads nothing', async () => {
    const w = wire([(path) => (path === '/rider/moi' ? moi({ assignment: null }) : null)]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    const lectures = (): number => w.calls.filter((c) => c.path === '/rider/moi').length;
    const avant = lectures();
    expect(avant, 'signed in by a read').toBeGreaterThan(0);

    const { __appState } = await import('./doubles/react-native');
    let atteints = 0;
    await act(async () => {
      atteints = __appState('background');
    });
    expect(atteints, 'the app listens for coming back').toBeGreaterThan(0);
    expect(lectures(), 'going away reads nothing').toBe(avant);
    await act(async () => {
      __appState('active');
    });
    await s.settle();
    expect(lectures(), 'back at the front: one read').toBe(avant + 1);
    s.unmount();
  });

  it('signed out, coming back reads nothing: there is no session to read', async () => {
    const w = wire([(path) => (path === '/rider/moi' ? moi({ assignment: null }) : null)]);
    const s = await mountRider();
    const { __appState } = await import('./doubles/react-native');
    await act(async () => {
      __appState('background');
      __appState('active');
    });
    await s.settle();
    expect(w.calls.filter((c) => c.path === '/rider/moi')).toHaveLength(0);
    s.unmount();
  });
});
