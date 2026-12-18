import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { C, DARK } from '../src/ui/faso';

/**
 * The CONTRAST GATE (CTO ruling: a failing pair is a STOP, never a silent local
 * darkening). Every text/ground pairing the rider draws is computed from the
 * tokens (never a hand-typed hex) and must clear WCAG AA (4.5:1 for normal
 * text). If a token change ever drops a pairing below AA, this gate fails.
 */

const lum = (hex: string): number => {
  const h = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const lin = (c: number): number => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r!) + 0.7152 * lin(g!) + 0.0722 * lin(b!);
};
const ratio = (a: string, b: string): number => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

/** [foreground, background, what it is] — every text/ground pairing the rider
 * draws, read through the app's ONE colour seam (src/ui/faso.ts `C`), which
 * resolves the canon R4 « Slate & Cobalt » tokens since the Séra redesign's
 * phase 1. Reading the bridge (not the canon) means a wrong role mapping goes
 * red here too. */
const PAIRINGS: ReadonlyArray<readonly [string, string, string]> = [
  [C.onAccent, C.accent, 'primary button text on cobalt'],
  [C.onAccent, C.accentDeep, 'pressed primary text'],
  [C.accent, C.card, 'cobalt link / selected label on a white card'],
  [C.accentDeepAlt, C.accentSoft, 'info chip text on the soft blue ground'],
  [C.sub, C.tintCard, 'info notice text on the soft blue ground (« Vous êtes hors ligne. »)'],
  [C.ink, C.paper, 'body ink on the canvas'],
  // GARDE-LISIBLE (founder, 2026-08-14): the proof line must stay ink on the
  // card; the source law in faso-token-fidelity keeps App.tsx off onInk.
  [C.ink, C.card, 'proof line text on the white card'],
  [C.sub, C.card, 'supporting text on a white card'],
  [C.sub, C.paper, 'supporting text on the canvas'],
  [C.okFg, C.okBg, 'recorded-success chip'],
  [C.warnFg, C.warnBg, 'awaited / caution chip'],
  [C.dangerFg, C.dangerBg, 'danger chip and the SOS dock target'],
  [C.card, C.dangerFg, 'the SOS page hold label on its red ground'],
  [C.mutedFg, C.mutedBg, 'muted chip'],
  [C.disabledCtaFg, C.disabledCta, 'disabled button label'],
  // The dark grounds that remain until their phases redraw them light: every
  // pair drawn ON them is listed, so a light-ground role moved onto slate goes red.
  [DARK.bandText, DARK.band, 'text on the dark band (relay bar, ink card)'],
  [C.okBg, DARK.band, 'celebration sub line, rules and seal on the slate scrim'],
  [C.okFg, C.okBg, 'celebration check on the pale-green seal'],
  [C.ink, C.dim, 'pressed keypad key (ink on the pale fill)'],
];

describe('Séra R4 — the contrast gate: every text/ground pairing clears WCAG AA', () => {
  it('the cobalt primary carries the pack value and its white label clears AA', () => {
    expect(C.accent).toBe('#1D4ED8');
    expect(ratio(C.onAccent, C.accent)).toBeGreaterThanOrEqual(4.5);
  });

  it('every text/ground pairing clears AA (4.5:1) — a failing pair is a STOP', () => {
    for (const [fg, bg, what] of PAIRINGS) {
      const r = ratio(fg, bg);
      expect(r, `${what}: ${fg} on ${bg} is ${r.toFixed(2)}:1 — below AA 4.5`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('Séra R4 — what is drawn ON a dark ground reads only light roles (revert-sensitive)', () => {
  /**
   * The pairs above are token against token, so they stay green if a style
   * drawn on the slate sheet or scrim is switched back to a light-ground role
   * (the phase-1 verifier's catch: cobalt on slate at 2.66:1). This reads the
   * styles themselves: every colour they name must be one of the light roles
   * the pairs above prove on the dark grounds.
   */
  const read = (rel: string): string =>
    readFileSync(join(new URL('.', import.meta.url).pathname, '..', rel), 'utf8');
  const ON_DARK = new Set(['DARK.bandText', 'C.warnBg', 'C.okBg', 'C.okFg', 'C.accentSoft', 'C.card', 'C.ink']);
  const CASES: ReadonlyArray<readonly [string, readonly string[]]> = [
    ['src/ui/faso-kit.tsx', ['proofSeal', 'celRule', 'celNote', 'celTitle', 'celSub', 'relaisDot', 'relaisPrivacy']],
  ];
  it('every colour in those styles is a light role the gate has proven on slate', () => {
    for (const [file, names] of CASES) {
      const src = read(file);
      for (const name of names) {
        const body = new RegExp(`\\n  ${name}: \\{([^}]*)\\}`).exec(src)?.[1];
        expect(body, `${file}: style ${name} not found`).toBeDefined();
        const roles = [...(body ?? '').matchAll(/(?:color|borderColor|backgroundColor):\s*([A-Za-z.]+)/g)].map((m) => m[1]);
        expect(roles.length, `${file}: ${name} names no colour`).toBeGreaterThan(0);
        for (const r of roles) expect(ON_DARK.has(r ?? ''), `${file}: ${name} draws ${r} on a dark ground`).toBe(true);
      }
    }
  });
});

describe('Séra R4 phase 8 — the SOS page is drawn light, and its hold label stays readable (revert-sensitive)', () => {
  /**
   * The SOS sheet left the dark slate in phase 8 (pack R69–R74). The pairs
   * above prove white on the danger red; this reads the page's own styles, so
   * a hold label moved back to a role never proven on red, or a page that
   * slides back onto slate, goes red here.
   */
  const sos = readFileSync(join(new URL('.', import.meta.url).pathname, '..', 'src/ui/faso-sos.tsx'), 'utf8');
  const style = (name: string): string => new RegExp(`\\n  ${name}: \\{([^}]*)\\}`).exec(sos)?.[1] ?? '';
  it('the page is the canvas, the hold is red with a white label', () => {
    expect(style('page')).toMatch(/backgroundColor: C\.paper/);
    expect(style('hold')).toMatch(/backgroundColor: C\.dangerFg/);
    expect(style('holdText')).toMatch(/color: C\.card\b/);
    expect(sos, 'the slate sheet is back').not.toMatch(/DARK\./);
  });
});
