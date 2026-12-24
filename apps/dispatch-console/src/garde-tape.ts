/**
 * SECOND-TAP-1 — a tap that was already on its way when the desk changed is
 * not an answer to what now stands under the finger.
 *
 * One second: long enough for the end of a double tap and for an impatient
 * second one, short enough that a person who has read the question never
 * meets it. The same pause, for the same reason, as Boutik+'s console.
 */
export const GARDE_MS = 1_000;

export interface GardeTape {
  /** Call on every drawing, naming what asks for his answer now (`null` when
   *  nothing does): a change starts the pause, the same name goes on. */
  repere(nom: string | null): void;
  /** A button that must not take the end of the last tap: it answers once the
   *  pause is over. */
  retenir(bouton: HTMLButtonElement): void;
}

export function gardeTape(): GardeTape {
  let nom: string | null = null;
  let depuis = -GARDE_MS;
  return {
    repere(n) {
      if (n === nom) return;
      nom = n;
      depuis = performance.now();
    },
    retenir(bouton) {
      const reste = depuis + GARDE_MS - performance.now();
      // Already locked by its own act: that lock is not this one's to lift.
      if (reste <= 0 || bouton.disabled) return;
      bouton.disabled = true;
      setTimeout(() => {
        bouton.disabled = false;
      }, reste);
    },
  };
}
