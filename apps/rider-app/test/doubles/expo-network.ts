/**
 * RENDU-RÉEL — expo-network. The harness drives connectivity through the app's
 * OWN `ConnectivityPort` (the manual one), which is the seam the screens
 * actually read; this double only has to exist so the module resolves.
 * It reports ONLINE and never changes: a test that wants offline sets it on
 * the port, where the app reads it.
 *
 * ⚠ ADDED FOR SOS-VRAI-1 — A PHONE THAT LOSES THE NETWORK AND GETS IT BACK.
 * The port lives inside the mounted app, so a walk could not reach it. The
 * two controls below stand for what the phone's OS does on its own, and they
 * are bound like the native module (expo-network 57, `NetworkModule`):
 *   · a change reaches every listener given to `addNetworkStateListener`,
 *     with the state the OS reports — connected and reachable move together
 *     here, since a walk has no captive portal to stand for;
 *   · `getNetworkStateAsync` answers the state as it is now;
 *   · `remove()` stops that listener hearing anything more.
 * Untouched, nothing changes: online, and no listener is ever called. It says
 * nothing about appearance, like every double here.
 */
type NetworkState = { isConnected: boolean; isInternetReachable: boolean };

let connected = true;
const listeners = new Set<(state: NetworkState) => void>();
const now = (): NetworkState => ({ isConnected: connected, isInternetReachable: connected });

export async function getNetworkStateAsync(): Promise<{ isConnected: boolean; isInternetReachable: boolean }> {
  return now();
}
export function addNetworkStateListener(listener?: (state: NetworkState) => void): { remove: () => void } {
  if (listener !== undefined) listeners.add(listener);
  return {
    remove: () => {
      if (listener !== undefined) listeners.delete(listener);
    },
  };
}

/** The phone loses the network (a dead zone). */
export function __couper(): void {
  connected = false;
  for (const listener of [...listeners]) listener(now());
}

/** The network comes back. */
export function __retablir(): void {
  connected = true;
  for (const listener of [...listeners]) listener(now());
}
