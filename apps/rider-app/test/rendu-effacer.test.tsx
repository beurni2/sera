import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, type Screen } from './rendu';
import { __resetFiles } from './doubles/expo-file-system';

/**
 * ═══ RENDU — THE PRACTICE KEYPAD'S BACK KEY: THE CATALOG'S WORD, AND IT ERASES ═══
 *
 * The back key draws « ⌫ »; a screen reader says the word the key carries
 * for it. That word is copy like any other (Contract §10.5: « all
 * user-facing strings live in contracts/i18n, never inline »), so the key
 * must carry the catalog's own `drop.effacer` — and pressing it must still
 * take the last digit away, so the cliente's code can be typed again.
 *
 * The practice world (no Séra address in the build) is walked with the REAL
 * app and the REAL keys; nothing is faked but the native doubles. Its bound,
 * like every double here: nothing about appearance.
 */

const BASES = ['EXPO_PUBLIC_SERA_LOGISTICS_BASE', 'EXPO_PUBLIC_SERA_CUSTODY_BASE', 'EXPO_PUBLIC_SERA_MEDIA_BASE'];
const CATALOGUE = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'i18n', 'catalog.json'), 'utf8')) as { key: string; fr: string }[];
const EFFACER = CATALOGUE.find((e) => e.key === 'drop.effacer')?.fr;

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  __resetFiles();
  for (const k of BASES) delete process.env[k];
});
afterEach(() => {
  vi.useRealTimers();
});

const ecran = (s: Screen): string => JSON.stringify(s.texts());
/** The keys a screen reader names with this word. */
const touches = (s: Screen, mot: string | undefined) =>
  s.tree.root.findAllByType('Pressable' as never).filter((n) => n.props['accessibilityLabel'] === mot);

describe('the practice keypad — the back key carries the catalog’s word, and erases', () => {
  it('at the cliente’s code: one key is named « Effacer » from the catalog; it takes the last digit away and the code can be finished again', async () => {
    expect(EFFACER, 'drop.effacer is missing from the catalog').toBeDefined();
    const s = await mountRider();
    await s.press('Courses');
    await s.press('Derrière la grande mosquée');
    await s.press("La cliente est d'accord");
    await s.press('Continuer');
    expect(s.shows('Code de la cliente'), ecran(s)).toBe(true);

    const retour = touches(s, EFFACER);
    expect(retour, `one key a screen reader names « ${String(EFFACER)} »`).toHaveLength(1);

    for (const d of ['4', '7', '2', '9', '1', '5']) await s.press(d);
    expect(s.canPress('Valider le code'), `six digits typed: ${ecran(s)}`).toBe(true);
    await act(async () => (touches(s, EFFACER)[0]!.props['onPress'] as () => void)());
    expect(s.texts().length, 'the tree survived the key').toBeGreaterThan(0);
    expect(s.canPress('Valider le code'), `a digit taken away: ${ecran(s)}`).toBe(false);
    await s.press('3');
    expect(s.canPress('Valider le code'), `the code finished again: ${ecran(s)}`).toBe(true);
    s.unmount();
  });
});
