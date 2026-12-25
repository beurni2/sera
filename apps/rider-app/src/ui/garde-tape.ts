import { createContext, useContext, useEffect, useState } from 'react';

/**
 * SECOND-TAP-1 — a tap that was already on its way when the screen moved is
 * not a choice about what now stands under the finger.
 *
 * One second: long enough for the end of a double tap and for an impatient
 * second one, short enough that a rider who has read the new screen never
 * meets it. The same pause, for the same reason, as Boutik+'s pages.
 */
export const GARDE_MS = 1_000;

/**
 * What lies over the page: a page laid on top leaves the buttons under it in
 * place, so taking it off must make them new again. `null` = these buttons
 * never wait — the SOS page's own.
 */
export const DessusTape = createContext<string | null>('');

/**
 * True while a button — named by its `label` — has not stood still for
 * GARDE_MS. True from the very render that shows it, never one render later.
 */
export function useGardeTape(label: string): boolean {
  const dessus = useContext(DessusTape);
  const repere = dessus === null ? null : `${dessus}|${label}`;
  const [pose, setPose] = useState<string | null>(null);
  useEffect(() => {
    if (repere === null) return undefined;
    const minuteur = setTimeout(() => setPose(repere), GARDE_MS);
    // Forgotten as soon as it changes: a button that comes back to what it said is new again.
    return () => {
      clearTimeout(minuteur);
      setPose(null);
    };
  }, [repere]);
  return repere !== null && repere !== pose;
}
