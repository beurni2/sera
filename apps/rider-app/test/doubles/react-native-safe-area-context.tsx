import React, { createContext, useContext } from 'react';

/**
 * RENDU-RÉEL — the screen edges (`react-native-safe-area-context`).
 *
 * The real provider measures the phone's system bars; here every inset is 0,
 * so a walk may never claim where anything sits on a screen, nor how far the
 * bottom bar stands off the phone's buttons. Those are his phone's to show.
 *
 * What it KEEPS from the real module is the one failure that blanks a phone:
 * `useSafeAreaInsets()` throws, with the real message, when no
 * `<SafeAreaProvider>` is above it. A double that answered anyway would let a
 * walk go green over an app that cannot start.
 */
export interface EdgeInsets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}
const ZERO: EdgeInsets = { top: 0, right: 0, bottom: 0, left: 0 };
const Bords = createContext<EdgeInsets | null>(null);

/** The real one is read from the phone at start, or null; here a bare screen. */
export const initialWindowMetrics = { frame: { x: 0, y: 0, width: 360, height: 800 }, insets: ZERO };

export function SafeAreaProvider({ children }: { children?: React.ReactNode; initialMetrics?: unknown }): React.ReactElement {
  return React.createElement(Bords.Provider, { value: ZERO }, children);
}

export function useSafeAreaInsets(): EdgeInsets {
  const bords = useContext(Bords);
  if (bords === null) {
    throw new Error('No safe area value available. Make sure you are rendering `<SafeAreaProvider>` at the top of your app.');
  }
  return bords;
}
