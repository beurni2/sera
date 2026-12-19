import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv } from './rendu';

/**
 * ═══ RENDU-RÉEL — the R4 courier dock (Séra redesign, phase 1) ═══
 *
 * The pack (02 § Application shell) puts the two destinations in the dock's
 * left region and SOS in its own right region, on every screen. This walk
 * proves the dock is USABLE, not how it looks: the tabs reach their screens,
 * and SOS opens the sheet from both and from a signed-out live build, sending
 * nothing. SOS on a live course is walked in rendu-sos.test.tsx (it opens and
 * holds the sheet from « Vérifier le colis »).
 */

const HOLD = 'Maintenir pour envoyer';
const BASES = ['EXPO_PUBLIC_SERA_LOGISTICS_BASE', 'EXPO_PUBLIC_SERA_CUSTODY_BASE', 'EXPO_PUBLIC_SERA_MEDIA_BASE'];

beforeEach(() => {
  vi.resetModules();
});
afterEach(() => {
  for (const k of BASES) delete process.env[k];
});

describe('the courier dock — tabs reach their screens, SOS stays reachable', () => {
  it('demo world: « Courses » and « Service » switch screens, SOS opens the sheet from each', async () => {
    for (const k of BASES) delete process.env[k];
    const s = await mountRider();
    // The demo opens on Service: its own control is there, the Courses list is not.
    expect(s.canPress('Basculer hors ligne (essai)'), JSON.stringify(s.texts())).toBe(true);
    expect(s.shows('Mes courses')).toBe(false);

    // SOS from Service: opens the page, Fermer closes it without sending.
    await s.press('SOS');
    expect(s.shows(HOLD), 'the sheet opened from Service').toBe(true);
    await s.press('Fermer');
    expect(s.shows(HOLD), 'the sheet closed without sending').toBe(false);

    await s.press('Courses');
    expect(s.shows('Mes courses'), JSON.stringify(s.texts())).toBe(true);
    expect(s.canPress('Basculer hors ligne (essai)')).toBe(false);

    // SOS from Courses.
    await s.press('SOS');
    expect(s.shows(HOLD), 'the sheet opened from Courses').toBe(true);
    await s.press('Fermer');
    expect(s.shows(HOLD)).toBe(false);

    // Back to Service: its own control returns, the list is gone.
    await s.press('Service');
    expect(s.canPress('Basculer hors ligne (essai)'), JSON.stringify(s.texts())).toBe(true);
    expect(s.shows('Mes courses')).toBe(false);
    expect(s.canPress('SOS')).toBe(true);
    s.unmount();
  });

  it('live build, signed out: no tabs to show, SOS still opens the sheet', async () => {
    wiredEnv();
    const w = wire([]);
    const s = await mountRider();
    expect(s.canPress('Courses')).toBe(false);
    expect(s.canPress('SOS'), JSON.stringify(s.texts())).toBe(true);
    await s.press('SOS');
    expect(s.shows(HOLD)).toBe(true);
    expect(w.calls.filter((c) => c.path.includes('sos')), 'opening the sheet sends nothing').toEqual([]);
    s.unmount();
  });

  /**
   * The keyboard is up whenever he types a code: his own at the door of the
   * app, the cliente's at hers. Android draws the app under the keyboard and
   * only the keyboard-aware view gives it room, so a dock left outside that
   * view sat under the keyboard, SOS with it. The double has no keyboard and
   * no layout: this asks only the TREE question its note allows — is the SOS
   * button inside that view — never whether it is seen above a keyboard.
   */
  it('live build, signed out at the code field: SOS is inside the view that makes room for the keyboard', async () => {
    wiredEnv();
    wire([]);
    const s = await mountRider();
    expect(s.tree.root.findAllByType('TextInput' as never).length, 'the code field is on screen').toBeGreaterThan(0);
    const sos = s.tree.root
      .findAllByType('Pressable' as never)
      .filter((n) => n.props['accessibilityLabel'] === 'Ouvrir SOS');
    expect(sos, 'one SOS button').toHaveLength(1);
    let node = sos[0]!.parent;
    let abrite = false;
    while (node !== null && node !== undefined) {
      if (String(node.type) === 'KeyboardAvoidingView') {
        abrite = true;
        break;
      }
      node = node.parent;
    }
    expect(abrite, 'the SOS button renders outside the keyboard-aware view').toBe(true);
    s.unmount();
  });
});
