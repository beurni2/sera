/**
 * ═══ THE LIVE DESKS READ AGAIN WHEN THE WINDOW COMES BACK ═══
 *
 * The founder leaves the console open behind other windows. When he comes
 * back, a desk that follows the board must not show him an old list as if it
 * were now. But a return often fires two events, and he may have left a field
 * half typed. Pure, so the rule is proven without a browser
 * (`test/relecture.test.ts`); the screen walk is `e2e/relecture.wired.spec.ts`.
 */

const MINUTE = 60_000;

/**
 * At most once a minute, counted from the desk's last read whatever that read
 * answered — so one return is one read, however many events the browser fires.
 * And never while he is typing in one of its fields: a fresh list would redraw
 * the desk from under his fingers.
 */
export function relireAuRetour(derniereLecture: number, maintenant: number, saisieEnCours: boolean): boolean {
  return !saisieEnCours && maintenant - derniereLecture >= MINUTE;
}
