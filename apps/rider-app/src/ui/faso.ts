import { type as ftype, radius as fradius, geometry, motion as fmotion } from '@platform/ui-tokens';
import { seraR4Colour as R4, seraR4CourierLayout, seraR4Radius, seraR4Typography as T4 } from '@platform/ui-tokens/sera-r4';
import { displayFace, textFace } from './faso-fonts';

/**
 * WO-FP-SERA · the FASO PREMIUM token bridge (v2 → RN). The single seam that
 * turns the canon v2 tokens (`@platform/ui-tokens` root: seraColour, sharedColour,
 * type, radius, geometry, motion) into RN-ready values. The token file's zero-
 * hardcode law binds here: every colour/size/radius/duration a Faso surface uses
 * resolves to a token in THIS bridge — never a literal in a component (the
 * token-fidelity gate scans for planted hex). Pure (no react-native import) so it
 * stays testable; the Easing conversion of a motion's timingFunction lives in the
 * component layer.
 *
 * RANGES: the README encodes some values as { min, max } VERBATIM (view 19–20,
 * art radius 13–14, fpPop .3–.45s). A use PICKS an edge (both are real token
 * values) — this bridge never collapses a range to an invented middle.
 */

type Edge = 'min' | 'max';
const val = (v: number | { min: number; max: number }, edge: Edge = 'max'): number =>
  typeof v === 'number' ? v : v[edge];

/** Compose an rgba from a TOKEN hex + an alpha — so a translucent line on an accent
 * ground still resolves to a token colour, never a hand-copied rgb (token-fidelity).
 * The alpha itself is a compositing value the pixel-source states. */
export const alpha = (hex: string, a: number): string => {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${a})`;
};

/** The Séra colour set — the R4 « Slate & Cobalt » pack (canon
 * `@platform/ui-tokens/sera-r4`, 2026-12-17). The ROLE names stay those every
 * component already draws with, so the whole app moves through this one seam;
 * each role resolves to the pack token with the same job (pack 08 § Identity):
 * cobalt only for actions and selection, green only for a recorded success,
 * amber for something awaited, red for danger or an actual refusal. */
export const C = {
  paper: R4.canvas,
  card: R4.surface,
  tintCard: R4.soft,
  ink: R4.ink,
  body: R4.ink,
  sub: R4.secondary,
  hairline: R4.border,
  // Essential boundaries (inputs, radios, outlined buttons) use the control
  // border: the pale decorative border may never be a field's only edge.
  hairlineStrong: R4.controlBorder,
  hairlineInput: R4.controlBorder,
  // a pale neutral FILL (pressed key, muted card), never a text colour
  dim: R4.border,
  disabledCta: R4.disabledBg,
  disabledCtaFg: R4.disabledFg,
  // the cobalt action colour + its tones (actions and selection only)
  accent: R4.primary,
  accentDeep: R4.pressed,
  accentDeepAlt: R4.pressed,
  accentSoft: R4.soft,
  onAccent: R4.surface,
  // status pairs
  okFg: R4.success,
  okBg: R4.successSoft,
  warnFg: R4.warning,
  warnFgAlt: R4.warning,
  warnBg: R4.warningSoft,
  dangerFg: R4.danger,
  dangerBg: R4.dangerSoft,
  dangerBorder: R4.danger,
  mutedFg: R4.secondary,
  mutedBg: R4.canvas,
} as const;

/** The courier layout floors of the R4 pack (inset, header, 56 dp primary, 48 dp
 * targets, the 64 dp SOS region) — numbers, straight from the canon. */
export const L = seraR4CourierLayout;

/** The dark surfaces still drawn (relay/ladder band, celebration scrim) — now
 * the pack's slate ink, not the old warm brown, so no surface keeps the retired
 * palette. Each screen that the pack redraws light leaves this block in its own
 * phase (the SOS sheet left it in phase 8). */
export const DARK = {
  band: R4.ink,
  bandText: R4.surface,
  celebrationScrim: alpha(R4.ink, 0.95),
} as const;

type Role = keyof typeof ftype.scale;
/** RN accepts these weight strings; kept as a literal union so `ty()` styles drop
 * straight into a TextStyle without a react-native import in this pure bridge. */
type RnWeight = '400' | '500' | '600' | '700' | '800' | '900';
export interface TextStyleToken {
  fontFamily: string;
  fontSize: number;
  fontWeight: RnWeight;
  letterSpacing?: number;
  textTransform?: 'uppercase';
}

/** The R4 pack's type sizes (pack 08 § Type: « Titles 24–28 sp, body 16 sp,
 * supporting content 14 sp minimum; avoid all-caps operational instructions.
 * Buttons 14–16 sp bold »), for the few sizes a component names itself. */
export const TAILLE = {
  titre: T4.titleSp[0],
  titreMax: T4.titleSp[1],
  corps: T4.bodySp,
  appui: T4.supportMinSp,
  bouton: T4.buttonSp[1],
  boutonCalme: T4.buttonSp[0],
} as const;

/** The operational roles take the R4 sizes: body reads at 16 (its quieter edge
 * is supporting text, 14), a row's bold line at 16, and the small labels that
 * were tiny tracked capitals (caps, pill) at 14 in sentence case. The display
 * roles (money, the view heading) keep theirs: the pack names no other size. */
const R4_ROLE: Partial<Record<Role, { min: number; max: number }>> = {
  body: { min: TAILLE.appui, max: TAILLE.corps },
  row: { min: TAILLE.corps, max: TAILLE.corps },
  caps: { min: TAILLE.appui, max: TAILLE.appui },
  pill: { min: TAILLE.appui, max: TAILLE.appui },
};
const SANS_CAPITALES = new Set<Role>(['caps', 'pill']);

/** Display roles use Bricolage; text roles use Instrument (README § Type). */
const DISPLAY_ROLES = new Set<Role>(['screen', 'view', 'heroMoney', 'cardMoney']);
export function ty(role: Role, edge: Edge = 'max'): TextStyleToken {
  const t = ftype.scale[role] as { size: number | { min: number; max: number }; wght?: number; letterSpacing?: string; upper?: boolean };
  const r4 = R4_ROLE[role];
  const size = r4 !== undefined ? r4[edge] : val(t.size, edge);
  const wght = t.wght ?? 400;
  const face = DISPLAY_ROLES.has(role) ? displayFace(wght) : textFace(wght);
  const style: TextStyleToken = { fontFamily: face, fontSize: size, fontWeight: String(wght) as RnWeight };
  if (SANS_CAPITALES.has(role)) return style;
  if (t.letterSpacing === '.1em') style.letterSpacing = size * 0.1;
  else if (role === 'screen' || role === 'view' || role === 'heroMoney' || role === 'cardMoney') {
    style.letterSpacing = size * -0.02; // titleLetterSpacing -.02em (README § Type)
  }
  if (t.upper === true) style.textTransform = 'uppercase';
  return style;
}

/** Radii. Pack 08: « Button radius 8 dp, cards 12 dp » — every control takes
 * the button radius and every surface the card radius; only the pill keeps its
 * round end. */
const R4_RAYON: Partial<Record<keyof typeof fradius, number>> = {
  button: seraR4Radius.button,
  buttonSecondary: seraR4Radius.button,
  card: seraR4Radius.card,
  tile: seraR4Radius.card,
  art: seraR4Radius.card,
  sheet: seraR4Radius.card,
};
export const rad = (key: keyof typeof fradius, edge: Edge = 'max'): number => R4_RAYON[key] ?? val(fradius[key], edge);

/** The four named geometry constants (README § Geometry). */
export const GEO = geometry;

/** Pack 08 § State styling and motion: « Proposed UI transitions are
 * 120–180 ms opacity/position at most ». The pack names no motion token, so
 * its own ceiling is written here: a page, a sheet or a mark that moves in
 * once stays under it. The loops (the waiting bar) are not transitions. */
const TRANSITION_MAX_MS = 180;
const TRANSITIONS = new Set<keyof typeof fmotion>(['fpIn', 'fpUp', 'fpPop', 'fpShake']);

/** A motion token resolved to { durationMs, timingFunction } — fpPop's duration
 * range picks an edge. The component turns timingFunction into an RN Easing. */
export type MotionName = keyof typeof fmotion;
export function motionOf(name: MotionName, edge: Edge = 'max'): { durationMs: number; timingFunction: string } {
  const m = fmotion[name];
  const d = val(m.durationMs, edge);
  return { durationMs: TRANSITIONS.has(name) ? Math.min(d, TRANSITION_MAX_MS) : d, timingFunction: m.timingFunction };
}

/** Money render tokens carried from Grand Teint this wave (the v2 file defers the
 * money group to /legacy): re-exported through the bridge so money-drawing views
 * consume ONE seam. tnum + the U+202F narrow-space separator (STEP 0 cmap guard). */
export { money } from '@platform/ui-tokens/legacy';
