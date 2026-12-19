import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Android draws the app under its status bar, and React Native's SafeAreaView
 * pads on iOS only. The shell keeps the bar's room itself, from the height
 * Android reports. This checks the number the shell takes, never where
 * anything is drawn: that is his phone's answer.
 */
beforeEach(() => {
  vi.resetModules();
});

describe('the status bar room on Android', () => {
  it('is the height Android reports for its status bar', async () => {
    const rn = await import('react-native');
    (rn.StatusBar as { currentHeight: number | undefined }).currentHeight = 31;
    const kit = await import('../src/ui/faso-kit');
    expect(kit.HAUT_SYSTEME).toBe(31);
  });

  it('is nothing when Android reports no height', async () => {
    const rn = await import('react-native');
    (rn.StatusBar as { currentHeight: number | undefined }).currentHeight = undefined;
    const kit = await import('../src/ui/faso-kit');
    expect(kit.HAUT_SYSTEME).toBe(0);
    expect(kit.BandeSysteme()).toBeNull();
  });
});
