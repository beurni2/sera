import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * ═══ LAW 6 — WHAT THE RIDER READS LIVES IN THE CATALOG, IN EVERY FILE THAT SHIPS ═══
 *
 * « Strings live in the i18n catalog with `register` tags — never inline »
 * (Contract §10.5: « all user-facing strings live in contracts/i18n, never
 * inline »). The copy-lint reads `i18n/catalog.json` and nothing else, so a
 * sentence typed into a component is linted by nothing: not for reading
 * level, not for register, not for banned words.
 *
 * The file list is the TREE, not a list of names: `App.tsx`, `index.ts` and
 * every `.ts`/`.tsx` under `src/`. A new folder is read the day it appears.
 * The shapes are Boutik+'s (`apps/supplier-app/test/i18n-no-inline-strings
 * .test.ts`): a rendered JSX literal, a quoted value on a prop a person reads
 * or hears, bare JSX text, and any literal that reads as French prose. Its
 * fifth shape (its machine's `toast(ns, '…')`) has no counterpart here; this
 * app's own fifth is a quoted word inside a braced expression on such a prop
 * (`{isBack ? '…' : k}`), which a screen reader speaks and all four miss.
 * Every exception is NAMED below with the reason it is not copy.
 */

const racine = join(import.meta.dirname, '..');
const sous = (rel: string): string[] =>
  readdirSync(join(racine, rel), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sous(`${rel}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${rel}/${e.name}`] : [],
  );
const lire = (rel: string): string => readFileSync(join(racine, rel), 'utf8');

const FICHIERS = ['App.tsx', 'index.ts', ...sous('src')];

/**
 * EXCEPTION — the practice world's data, not copy. The demo arm's courses and
 * the sandbox assignment are made-up names and places that feed the cards as
 * VALUES, the way a live course's landmark does. A literal there passes only
 * when it carries the « (démo) » mark, or is one of the place lines named
 * here; any other sentence in these files fails like anywhere else.
 */
const DONNEES: Record<string, ReadonlySet<string>> = {
  'src/demo/store.ts': new Set([
    'Derrière la grande mosquée',
    'Portail vert, à côté du tailleur',
    'Face au château d’eau',
    'Cour commune, deuxième porte',
    'À côté de la station',
    'Kiosque jaune devant la cour',
    'En face du maquis',
    'Cour au portail rouge',
  ]),
  'src/sandbox-assignment.ts': new Set([
    'Face à la pharmacie du marché',
    'Deuxième porte bleue après le kiosque',
  ]),
};
const MARQUE_DEMO = /\(démo\)$/;

/** Comments are prose about the code, not prose on the screen. */
const sansCommentaires = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/gm, (m, p: string) => p + ' '.repeat(m.length - p.length));

/** SHAPE 1 — a rendered JSX literal `{'…'}` / `{"…"}`, 15 characters or more. */
const LITTERAL_JSX = /\{'((?:[^'\\\n]|\\.){15,})'\}|\{"((?:[^"\\\n]|\\.){15,})"\}/g;

/** SHAPE 2 — a quoted value on a prop a person reads or hears (the kit's own `*Label` and `aide` among them). */
const PROP =
  /\b(?:\w*[Ll]abel|title|placeholder|accessibilityHint|hint|legend|sub|overline|caption|message|aide)=(?:"([^"\n]*)"|'([^'\n]*)'|\{'((?:[^'\\\n]|\\.)*)'\}|\{"((?:[^"\\\n]|\\.)*)"\}|\{`([^`]*)`\})/g;

/** SHAPE 3 — bare JSX text between a tag and its closing tag. */
const ENFANT = />([^<>{}\n]*[A-Za-zÀ-ÿ]{3,}[^<>{}\n]*)<\//g;

/** SHAPE 4 — any literal that reads as French prose: two words side by side, an accented letter, or a guillemet. */
const LITTERAL = /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g;
const PROSE = (s: string): boolean =>
  /(?<![0-9A-Za-z])[A-Za-zÀ-ÿ]{2,}[  ]+[A-Za-zÀ-ÿ'’]{2,}(?![0-9A-Za-z(])/.test(s) || /[À-ÿ«»]/.test(s);
const MOT_APRES = /\}[  ]+[A-Za-zÀ-ÿ]{2,}/;
const estProse = (m: RegExpMatchArray): boolean =>
  m[3] === undefined
    ? PROSE(m[1] ?? m[2] ?? '')
    : PROSE(m[3].replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, ' ')) || MOT_APRES.test(m[3]);

/**
 * Where a prose literal is NOT copy, by what stands right before it: a
 * catalog call `t(`, a developer's `console.…(` or `new …Error(`, and a
 * `reason:` diagnostic (the ports' refusal names, never shown alone).
 */
const PAS_COPIE = /(?:\bconsole\.\w+|\bnew \w*Error|\bt)\(\s*$|\breason:\s*$/;

/**
 * SHAPE 5 — a quoted word inside a braced expression on a prop a person reads
 * or hears: a ternary's branch is spoken as surely as a plain value. Not copy:
 * the catalog keys inside `t(…)`, and a state's name a condition compares
 * against (`state === 'raised'`), which is never shown.
 */
const PROP_EXPRESSION =
  /\b(?:\w*[Ll]abel|title|placeholder|accessibilityHint|hint|legend|sub|overline|caption|message|aide)=\{((?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\}/g;
const APPEL_CATALOGUE = /\bt\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/g;
const MOT_CITE = /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"/g;
const COMPARAISON = /[!=]==?\s*(?:'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*")|(?:'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*")\s*[!=]==?/g;

function trouveDans(code: string, rel = 'plante'): string[] {
  const ligne = (i: number) => code.slice(0, i).split('\n').length;
  const donnees = DONNEES[rel];
  const hits: string[] = [];
  for (const m of code.matchAll(LITTERAL_JSX)) hits.push(`${rel}:${ligne(m.index)} [jsx] ${m[0]}`);
  for (const m of code.matchAll(PROP)) {
    const v = m[1] ?? m[2] ?? m[3] ?? m[4] ?? (m[5] ?? '').replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, '');
    if (/[A-Za-zÀ-ÿ]{3,}/.test(v)) hits.push(`${rel}:${ligne(m.index)} [prop] ${m[0]}`);
  }
  for (const m of code.matchAll(PROP_EXPRESSION)) {
    for (const q of m[1]!.replace(APPEL_CATALOGUE, ' ').replace(COMPARAISON, ' ').matchAll(MOT_CITE)) {
      if (/[A-Za-zÀ-ÿ]{3,}/.test(q[1] ?? q[2] ?? '')) hits.push(`${rel}:${ligne(m.index)} [prop] ${m[0]}`);
    }
  }
  for (const m of code.matchAll(ENFANT)) hits.push(`${rel}:${ligne(m.index)} [texte] ${m[1]!.trim()}`);
  for (const m of code.matchAll(LITTERAL)) {
    const brut = m[1] ?? m[2] ?? m[3] ?? '';
    if (!estProse(m)) continue;
    if (PAS_COPIE.test(code.slice(Math.max(0, m.index - 60), m.index))) continue;
    if (donnees !== undefined && (MARQUE_DEMO.test(brut) || donnees.has(brut))) continue;
    hits.push(`${rel}:${ligne(m.index)} [prose] ${brut.slice(0, 80)}`);
  }
  return [...new Set(hits)];
}

describe('Law 6 — the rider app carries no inline French', () => {
  it.each(FICHIERS)('%s carries no inline French', (rel) => {
    const trouves = trouveDans(sansCommentaires(lire(rel)), rel);
    expect(
      trouves,
      `inline French found — move it to i18n/catalog.json with a register tag, or the copy-lint never sees it:\n${trouves.join('\n')}`,
    ).toEqual([]);
  });

  it('the scan reads what ships: the shell, its entry, the kit, the ports and the models', () => {
    for (const f of [
      'App.tsx', 'index.ts', 'src/ui/faso-kit.tsx', 'src/ui/faso-sos.tsx', 'src/ui/faso-signin.tsx', 'src/ui/faso-act-code.tsx',
      'src/net/act-model.ts', 'src/net/custody-acts.ts', 'src/net/rider-session.ts', 'src/i18n.ts', 'src/demo/store.ts',
    ]) expect(FICHIERS, `${f} is outside the scan`).toContain(f);
  });

  it('CONTROL: every named place line is still in its file — the exception never outlives its data', () => {
    for (const [rel, lignes] of Object.entries(DONNEES)) {
      expect(FICHIERS, `${rel} is outside the scan`).toContain(rel);
      const code = lire(rel);
      for (const l of lignes) expect(code.includes(`'${l}'`), `${rel} no longer holds « ${l} » — drop it from the exception`).toBe(true);
    }
  });

  it('CONTROL: a sentence in a data file that is neither marked nor named still fails', () => {
    expect(trouveDans(`const L = ['Face au château d’eau', 'Colis pour Awa (démo)'];`, 'src/demo/store.ts')).toEqual([]);
    expect(trouveDans(`const L = ['Le colis est livré'];`, 'src/demo/store.ts').length).toBeGreaterThan(0);
    expect(trouveDans(`const L = ['Face au château d’eau'];`, 'src/ui/faso-kit.tsx').length, 'the exception is per file').toBeGreaterThan(0);
  });

  /** Without these every result above passes as happily against a broken regex or a scan pointed at nothing. */
  it('CONTROL: each shape catches its plant', () => {
    expect(trouveDans(`<Text style={x}>{'Votre colis arrive dans la journée.'}</Text>`).length).toBeGreaterThan(0);
    expect(trouveDans(`<FasoPrimaryButton label="Envoyer" onPress={go} />`).length).toBeGreaterThan(0);
    expect(trouveDans(`<FasoLandmark repereLabel={'Repère'} />`).length).toBeGreaterThan(0);
    expect(trouveDans(`<Text style={s.t}>SPECIMEN</Text>`)).toContain('plante:1 [texte] SPECIMEN');
    expect(trouveDans(`const ROWS = [['Code de ramassage', c]] as const;`).length).toBeGreaterThan(0);
    expect(trouveDans('return `il y a ${n} min`;').length).toBeGreaterThan(0);
    expect(trouveDans(`const L = ['Scellé'];`).length, 'an accent alone makes it copy').toBeGreaterThan(0);
    expect(trouveDans(`<Pressable accessibilityLabel={isBack ? 'Effacer' : k} />`), 'a word in a ternary on a heard prop')
      .toContain("plante:1 [prop] accessibilityLabel={isBack ? 'Effacer' : k}");
    expect(trouveDans(`<FasoNotice title={pret ? k : "Patientez"} />`).length, 'either quote, either branch').toBeGreaterThan(0);
  });

  it('CONTROL: catalog calls, styles, refusal names and developer errors are not copy', () => {
    expect(trouveDans(`<FasoBody>{t('verify.code_manquant')}</FasoBody>`)).toEqual([]);
    expect(trouveDans("<FasoStatusChip label={`${t('manifeste.etape_prefixe')} ${t(etapeKey(k))}`} />")).toEqual([]);
    expect(trouveDans(`const styles = { t: { fontFamily: 'Instrument-400', color: C.ink } };`)).toEqual([]);
    expect(trouveDans(`return { kind: 'refused', reason: 'verification_code_missing' };`)).toEqual([]);
    expect(trouveDans("throw new Error(`missing catalog string: ${key}`);")).toEqual([]);
    expect(trouveDans(sansCommentaires(`// Le colis est livré\n/* « Voir » la course */\nconst x = 1;`))).toEqual([]);
    expect(trouveDans(`<FasoPrimaryButton label={t(busy ? 'acts.sending' : 'course.accepter')} onPress={go} />`)).toEqual([]);
    expect(trouveDans(`<Pressable accessibilityLabel={isBack ? t('drop.effacer') : k} />`)).toEqual([]);
    expect(trouveDans(`<FasoPrimaryButton label={state === 'raised' ? strings.ack : strings.escalated} />`)).toEqual([]);
  });

  /**
   * The two permission prompts Android shows are written in `app.json` (the
   * image picker's build settings), outside any catalog. They must be the
   * catalog's own sentences, word for word, so the copy-lint reads their words
   * and any drift between the two turns this red.
   */
  it('the two permission prompts in app.json are the catalog’s own sentences', () => {
    const catalog = JSON.parse(lire('i18n/catalog.json')) as { key: string; fr: string }[];
    const fr = (key: string): string | undefined => catalog.find((e) => e.key === key)?.fr;
    const plugins = (JSON.parse(lire('app.json')) as { expo: { plugins: unknown[] } }).expo.plugins;
    const picker = plugins.find((p) => Array.isArray(p) && p[0] === 'expo-image-picker') as [string, Record<string, string>] | undefined;
    expect(picker, 'the image picker plugin left app.json — re-check this mirror').toBeDefined();
    expect(fr('permission.camera'), 'permission.camera is missing from the catalog').toBeDefined();
    expect(fr('permission.photos'), 'permission.photos is missing from the catalog').toBeDefined();
    expect(picker![1]['cameraPermission']).toBe(fr('permission.camera'));
    expect(picker![1]['photosPermission']).toBe(fr('permission.photos'));
  });
});
