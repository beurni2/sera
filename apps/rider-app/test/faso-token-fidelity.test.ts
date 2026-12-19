import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * WO-FP-SERA · TOKEN-FIDELITY — zero hand-copied hex on the Faso component surface.
 * Every colour a Faso component draws must resolve through the `faso.ts` bridge
 * (C / alpha / DARK), never a literal `#hex` in a component. The bridge is the ONE
 * sanctioned seam: v2 tokens for everything the canon names, plus the documented
 * app-local pixel-source `DARK` block (the dark surfaces the v2 palette does not
 * name — HANDOFF §1, hierarchy law "prototype-only detail derives locally").
 *
 * Extends the token gate to the new groups with a PLANTED-HEX NEGATIVE: a hex
 * literal planted in a component surface is caught.
 */

const appDir = join(new URL('.', import.meta.url).pathname, '..');
const stripComments = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
const HEX = /#[0-9a-fA-F]{3,8}\b/g;
const hexesIn = (rel: string): string[] => stripComments(readFileSync(join(appDir, rel), 'utf8')).match(HEX) ?? [];

/** The Faso component surface built so far — style/render code that must be hex-free. */
const COMPONENT_SURFACE = ['src/ui/signature.tsx', 'src/ui/faso-sos.tsx', 'src/ui/faso-kit.tsx'];

describe('WO-FP-SERA — token fidelity: zero hand-copied hex on the Faso component surface', () => {
  it('every Faso component resolves colour through the bridge — no #hex literal in component code', () => {
    for (const rel of COMPONENT_SURFACE) {
      const hex = hexesIn(rel);
      expect(hex, `${rel} hand-copies hex ${hex.join(', ')} — resolve it through faso.ts (C / alpha / DARK)`).toEqual([]);
    }
  });

  it('the bridge holds app-local pixel-source hex ONLY inside the documented DARK block', () => {
    const src = stripComments(readFileSync(join(appDir, 'src/ui/faso.ts'), 'utf8'));
    const darkBlock = /export const DARK = \{([\s\S]*?)\} as const;/.exec(src)?.[1] ?? '';
    const outsideDark = (src.replace(darkBlock, '').match(HEX) ?? []);
    // faso.ts imports token VALUES by name (seraColour.primary …) — the only raw
    // hex it may carry is the pixel-source DARK block; nothing else.
    expect(outsideDark, `faso.ts carries hex outside DARK: ${outsideDark.join(', ')}`).toEqual([]);
  });

  it('PLANTED-HEX NEGATIVE: a hex literal planted in a component surface is caught', () => {
    const planted = stripComments("const bg = '#D9A441'; // planted accent, not a token");
    expect(planted.match(HEX)).not.toEqual([]); // the detector fires — the gate would fail
    expect(planted.match(HEX)).toContain('#D9A441');
  });
});


describe('GARDE-LISIBLE — the proof line never draws dark-band text on a light card (founder, 2026-08-14)', () => {
  /**
   * His iPhone showed « Colis sous votre garde. » as a white card with a green
   * check beside INVISIBLE text: `proofText` coloured `C.onInk` — the token for
   * text ON the dark ink band (#FFF8F1) — over `sharedColour.card` (#FFFFFF).
   * Contrast 1.05:1. A valid token on the wrong ground, so token-fidelity's
   * hex scan could not see it and the contrast gate's hand-curated pairings
   * did not carry it. The pin is a source law: App.tsx composes NO style with
   * `onInk` — the dark band lives in the kit components, which own that
   * pairing; the app's own stylesheet has no dark ground to put it on. (If a
   * future App.tsx dark band legitimately needs it, this pin is updated
   * DELIBERATELY, with the ground named beside it.)
   *
   * This pin lives HERE and not in a walk on purpose: the standing order bans
   * walks from claiming anything about appearance, and a colour is appearance.
   */
  const appSrc = () => stripComments(readFileSync(join(appDir, 'App.tsx'), 'utf8'));

  it('App.tsx references no onInk — dark-band text belongs to the kit, never the app stylesheet', () => {
    const hits = appSrc().match(/\bonInk\b/g) ?? [];
    expect(hits, `App.tsx composes onInk ${hits.length}× — cream text with no dark band under it`).toEqual([]);
  });

  it('proofText reads in card ink, and the pairing clears AA in the contrast gate beside this one', () => {
    const style = /proofText:\s*\{([^}]*)\}/.exec(appSrc())?.[1] ?? 'STYLE NOT FOUND';
    expect(style).not.toBe('STYLE NOT FOUND');
    // Since the R4 phase 1 the app stylesheet draws through the bridge (FASO = faso.ts C).
    expect(style.includes('FASO.ink'), 'proofText must read in FASO.ink — the card body ink').toBe(true);
  });
});

describe('FIN-DE-COURSE — the delivered supporting line owns NO type of its own', () => {
  /**
   * The verifier caught `deliveredRetour` shipping with colour and spacing
   * tokens but NO type token — so the sentence fell to RN's 14 dp default while
   * `proofText` beside it read at 16, under a comment claiming the opposite.
   * The fix was not to hand-roll fontSize (the snowflake rule 5 forbids) but to
   * render the line through `FasoBody`, the kit component that owns the scale.
   *
   * This pin lives HERE and not in a walk on purpose: the standing order bans
   * walks from claiming anything about appearance, and type size is appearance.
   * Token-fidelity is the named home for that class of check.
   */
  const app = () => stripComments(readFileSync(join(appDir, 'App.tsx'), 'utf8'));

  it('the retour_service line renders through FasoBody — the scale comes from the kit, never the style', () => {
    const demoLine = /<FasoBody style=\{styles\.deliveredRetour\}>\{t\('delivered\.retour_service'\)\}<\/FasoBody>/.test(app());
    expect(demoLine, 'the demo delivered line left FasoBody — RN default type is back').toBe(true);
    // and no bare-Text rendering of that string survives anywhere
    expect(/<Text[^>]*>\{t\('delivered\.retour_service'\)\}/.test(app())).toBe(false);
  });

  it('deliveredRetour carries only its deltas — no hand-rolled type, which would be the snowflake', () => {
    const style = /deliveredRetour:\s*\{([^}]*)\}/.exec(app())?.[1] ?? 'STYLE NOT FOUND';
    expect(style).not.toBe('STYLE NOT FOUND');
    for (const interdit of ['fontSize', 'lineHeight', 'fontFamily', 'fontWeight']) {
      expect(style.includes(interdit), `deliveredRetour hand-rolls ${interdit} — FasoBody owns the type`).toBe(false);
    }
  });

  it('the WIRED ending (pack R43, no scrim) says its sentence in FasoBody; the demo celebration note still takes the body scale in the kit', () => {
    // Since Séra R4 the wired arm is a plain panel: its sentence is a FasoBody,
    // so the type comes from the kit, never hand-rolled here. The kit's celNote
    // (the demo shell's celebration) must still resolve type through ty('body', ...).
    expect(/<FasoBody>\{t\('delivered\.retour_service'\)\}<\/FasoBody>/.test(app())).toBe(true);
    expect(/actionNote=\{t\('delivered\.retour_service'\)\}/.test(app()), 'no celebration scrim on the wired ending').toBe(false);
    const kit = stripComments(readFileSync(join(appDir, 'src/ui/faso-kit.tsx'), 'utf8'));
    const celNote = /celNote:\s*\{([^}]*)\}/.exec(kit)?.[1] ?? 'STYLE NOT FOUND';
    expect(celNote.includes("ty('body'"), 'celNote no longer takes the body scale from the bridge').toBe(true);
  });
});

describe('pack layout — one column of the pack width, one screen-edge inset', () => {
  /**
   * Appearance, so pinned here and never in a walk. The pack draws one column
   * at most `contentMaxDp` (480) wide with the page's own edge inset; the code
   * pages added a second inset of their own and sat further in than the rest.
   */
  const lire = (rel: string) => stripComments(readFileSync(join(appDir, rel), 'utf8'));

  it('the page column is capped at the pack width and centred', () => {
    const style = /\n  content: \{([^}]*)\}/.exec(lire('App.tsx'))?.[1] ?? 'STYLE NOT FOUND';
    expect(style).toContain('maxWidth: LAYOUT.contentMaxDp');
    expect(style).toContain("alignSelf: 'center'");
  });

  it('the bars on the bottom edge stand clear of the phone\'s own buttons: the OS inset, never only a fixed pad', () => {
    const kit = lire('src/ui/faso-kit.tsx');
    expect(kit).toMatch(/Math\.max\(BAS_MIN, useSafeAreaInsets\(\)\.bottom\)/);
    const dock = /\n  dock: \{([^}]*)\}/.exec(kit)?.[1] ?? 'STYLE NOT FOUND';
    expect(dock).not.toBe('STYLE NOT FOUND');
    expect(dock.includes('paddingBottom'), 'the dock keeps a fixed bottom pad').toBe(false);
    expect(kit).toMatch(/style=\{\[styles\.dock, \{ paddingBottom: bas \}\]\}/);
    const sos = lire('src/ui/faso-sos.tsx');
    const footer = /\n  footer: \{([^}]*)\}/.exec(sos)?.[1] ?? 'STYLE NOT FOUND';
    expect(footer.includes('paddingBottom'), 'the SOS footer keeps a fixed bottom pad').toBe(false);
    expect(sos).toMatch(/style=\{\[styles\.footer, \{ paddingBottom: bas \}\]\}/);
  });

  it('the code pages keep no inset of their own', () => {
    for (const rel of ['src/ui/faso-act-code.tsx', 'src/ui/faso-signin.tsx']) {
      const wrap = /\n  wrap: \{([^}]*)\}/.exec(lire(rel))?.[1] ?? 'STYLE NOT FOUND';
      expect(wrap, rel).not.toBe('STYLE NOT FOUND');
      expect(/\bpadding(Horizontal|Left|Right|Start|End)?\s*:/.test(wrap), `${rel} adds a second inset`).toBe(false);
    }
  });
});

describe('pack 08 — the sizes, shapes and motion of the R4 pack', () => {
  /**
   * Appearance, so pinned here and never in a walk. Pack 08 § Type and
   * geometry: « Titles 24–28 sp, body 16 sp, supporting content 14 sp minimum;
   * avoid all-caps operational instructions. Buttons 14–16 sp bold » and
   * « Button radius 8 dp, cards 12 dp »; § State styling and motion:
   * « Proposed UI transitions are 120–180 ms opacity/position at most ».
   */
  const lire = (rel: string) => stripComments(readFileSync(join(appDir, rel), 'utf8'));
  const SURFACE = ['src/ui/faso-kit.tsx', 'src/ui/faso-sos.tsx', 'src/ui/faso-signin.tsx', 'src/ui/faso-act-code.tsx', 'src/ui/signature.tsx'];

  it('the bridge gives body 16, support 14 and no capitals to the operational roles', async () => {
    const { ty, TAILLE } = await import('../src/ui/faso');
    const { seraR4Typography: T4 } = await import('@platform/ui-tokens/sera-r4');
    expect(TAILLE).toEqual({ titre: T4.titleSp[0], titreMax: T4.titleSp[1], corps: T4.bodySp, appui: T4.supportMinSp, bouton: T4.buttonSp[1], boutonCalme: T4.buttonSp[0] });
    expect(ty('body', 'max').fontSize).toBe(16);
    expect(ty('body').fontSize).toBe(16);
    expect(ty('body', 'min').fontSize).toBe(14);
    expect(ty('row').fontSize).toBe(16);
    for (const role of ['caps', 'pill'] as const) {
      const s = ty(role);
      expect(s.fontSize, role).toBe(14);
      expect(s.textTransform, `${role} still writes in capitals`).toBeUndefined();
      expect(s.letterSpacing, `${role} still tracks like a capital`).toBeUndefined();
    }
  });

  it('buttons take radius 8 and cards 12; the pill keeps its round end', async () => {
    const { rad } = await import('../src/ui/faso');
    for (const k of ['button', 'buttonSecondary'] as const) expect(rad(k), k).toBe(8);
    expect(rad('button', 'min')).toBe(8);
    for (const k of ['card', 'tile', 'art', 'sheet'] as const) expect(rad(k), k).toBe(12);
    expect(rad('pill')).toBeGreaterThan(40);
  });

  it('a page or a sheet moves in 120–180 ms; the waiting bar is not a transition', async () => {
    const { motionOf } = await import('../src/ui/faso');
    for (const m of ['fpIn', 'fpUp', 'fpPop', 'fpShake'] as const) {
      expect(motionOf(m).durationMs, m).toBeLessThanOrEqual(180);
      expect(motionOf(m).durationMs, m).toBeGreaterThanOrEqual(120);
      expect(motionOf(m, 'min').durationMs, m).toBeLessThanOrEqual(180);
    }
    expect(motionOf('fpBar').durationMs).toBe(1300);
  });

  it('no text on the rider surface is smaller than 14 sp or written in capitals', () => {
    for (const rel of SURFACE) {
      const src = lire(rel);
      const petites = [...src.matchAll(/fontSize:\s*([0-9.]+)/g)].map((m) => Number(m[1])).filter((n) => n < 14);
      expect(petites, `${rel} draws text under 14 sp`).toEqual([]);
      expect(/textTransform:\s*'uppercase'/.test(src), `${rel} still writes in capitals`).toBe(false);
    }
  });

  it('the main and refusal buttons are 56 tall, the quiet ones 48, all with the pack radius', () => {
    const kit = lire('src/ui/faso-kit.tsx');
    const style = (nom: string) => new RegExp(`\\n  ${nom}: \\{([^}]*)\\}`).exec(kit)?.[1] ?? 'STYLE NOT FOUND';
    for (const nom of ['primary', 'danger']) expect(style(nom), nom).toContain('minHeight: L.primaryMinDp');
    for (const nom of ['secondary', 'ghost']) expect(style(nom), nom).toContain('minHeight: L.interactiveMinDp');
    for (const nom of ['primaryText', 'dangerText']) expect(style(nom), nom).toContain('fontSize: TAILLE.bouton');
    expect(style('secondaryText')).toContain('fontSize: TAILLE.boutonCalme');
    // no hand-written radius on a control: every corner from the bridge or a circle
    const rayons = [...kit.matchAll(/borderRadius:\s*([0-9.]+)/g)].map((m) => Number(m[1]));
    expect(rayons.filter((n) => n > 4), 'a control keeps a radius of its own').toEqual([]);
  });

  it('the route and voice buttons read as buttons: button size, sentence case, room for two lines', () => {
    const kit = lire('src/ui/faso-kit.tsx');
    const voix = /\n  voiceLabel: \{([^}]*)\}/.exec(kit)?.[1] ?? 'STYLE NOT FOUND';
    expect(voix).toContain('fontSize: TAILLE.bouton');
    expect(voix.includes('letterSpacing'), 'the label still tracks like a capital').toBe(false);
    expect(kit).not.toMatch(/style=\{styles\.voiceLabel\} numberOfLines=\{1\}/);
    expect(/\n  voiceRow: \{[^}]*minHeight: L\.interactiveMinDp/.test(kit)).toBe(true);
  });

  it('the stage strip lights the current step only', () => {
    const kit = lire('src/ui/faso-kit.tsx');
    expect(kit).toContain('i === ici && styles.stageBarOn');
    expect(kit).not.toContain('i <= ici');
  });

  it('the stage strip still draws above the course title (the title says the stage)', () => {
    const app = lire('App.tsx');
    const strip = app.indexOf('<FasoStageStrip current={etapeStrip} />');
    const titre = app.indexOf('<FasoScreenTitle etape={etapeStrip ?? undefined}>{titreCourse}</FasoScreenTitle>');
    expect(strip).toBeGreaterThan(-1);
    expect(titre).toBeGreaterThan(strip);
    expect(app).not.toContain('column-reverse');
  });

  it('the sandbox banner of a preview build is 14 sp at least, without capitals', () => {
    const banniere = /\n  previewBannerText: \{([^}]*)\}/.exec(lire('App.tsx'))?.[1] ?? 'STYLE NOT FOUND';
    expect(banniere).toContain('fontSize: TAILLE.appui');
    expect(banniere.includes('uppercase')).toBe(false);
  });
});

describe('pack 08 — green only for what Séra recorded', () => {
  /** « cobalt only for actions and selection, green only for a recorded success ». */
  const lire = (rel: string) => stripComments(readFileSync(join(appDir, rel), 'utf8'));

  it('an answer he chose but has not sent is a cobalt selection, « Oui » and « Non » alike', () => {
    const src = lire('src/ui/faso-act-code.tsx');
    const reponse = src.slice(src.indexOf('export function FasoCheckAnswer('));
    expect(reponse).toMatch(/choisi && styles\.choixOn\]/);
    expect(reponse).toContain('choisi && styles.choixOnText');
    expect(reponse, 'a green that only Séra may give').not.toMatch(/\bok(Bg|Fg)\b/);
    expect(src).not.toMatch(/checkYes|checkNo\b/);
  });

  it('the typed access code is shown back in plain ink, never as « confirmed » green', () => {
    const confirmed = /\n  confirmed: \{([^}]*)\}/.exec(lire('src/ui/faso-signin.tsx'))?.[1] ?? 'STYLE NOT FOUND';
    expect(confirmed).toContain('color: C.ink');
    expect(confirmed.includes('okFg')).toBe(false);
  });

  it('a ticked demo check is a selection too', () => {
    const kit = lire('src/ui/faso-kit.tsx');
    for (const nom of ['checkLabelOn', 'checkBtnOn']) {
      const s = new RegExp(`\\n  ${nom}: \\{([^}]*)\\}`).exec(kit)?.[1] ?? 'STYLE NOT FOUND';
      expect(s.includes('ok'), `${nom} is still green`).toBe(false);
    }
  });

  it('the pickup and return codes are plain cards; only a seal is drawn as the seal mark', () => {
    const app = lire('App.tsx');
    for (const code of ['codeRamassage', 'codeRetour']) {
      expect(app).not.toMatch(new RegExp(`<FasoSealMark code=\\{liveAssignment\\.${code}\\}`));
      expect(app).toMatch(new RegExp(`<FasoCodeCarte code=\\{liveAssignment\\.${code}\\}`));
    }
    const kit = lire('src/ui/faso-kit.tsx');
    const carte = kit.slice(kit.indexOf('export function CodeCarte('), kit.indexOf('export function InspectionChrono('));
    expect(carte).not.toContain('IconScelle');
    expect(/\n  codeCarteCode: \{[^}]*color: C\.accent/.test(kit)).toBe(true);
  });
});
