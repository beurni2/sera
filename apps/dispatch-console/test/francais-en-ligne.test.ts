import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * ═══ LAW 6 — WHAT THE FOUNDER READS AT HIS DESK LIVES IN THE CATALOG, IN EVERY FILE ═══
 *
 * « Strings live in the i18n catalog with `register` tags — never inline »
 * (Contract §10.5). The copy-lint reads `i18n/catalog.json` and nothing else,
 * so a sentence typed into the console's code is linted by nothing.
 *
 * The file list is the TREE: every `.ts` under `src/`, so a new module is read
 * the day it appears. The console writes the page through the DOM, not JSX,
 * so its shapes are the DOM's: any literal that reads as French prose, a
 * literal given to a text sink (`textContent`, `innerText`, `innerHTML`,
 * `placeholder`, `title`, `alt`, an `aria-label`/`title`/`alt`/`placeholder`
 * attribute, `createTextNode`, `append`/`prepend`), and a literal given as the
 * words of the console's own text helpers (`line`, `field`, `champ`,
 * `bouton`). Every exception is NAMED below with the reason it is not copy.
 */

const racine = join(import.meta.dirname, '..');
const sous = (rel: string): string[] =>
  readdirSync(join(racine, rel), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sous(`${rel}/${e.name}`) : /\.ts$/.test(e.name) ? [`${rel}/${e.name}`] : [],
  );
const lire = (rel: string): string => readFileSync(join(racine, rel), 'utf8');

/**
 * EXCEPTION 1 — the inline SVG glyphs (`icons.ts`, generated): markup, not
 * words. Pinned by the control below: every literal there is an `<svg>` with
 * no `<title>`, no `<text>` and no accented letter.
 */
const GLYPHES = 'src/icons.ts';

const FICHIERS = sous('src').filter((f) => f !== GLYPHES);

/**
 * EXCEPTION 2 — the practice world's data, not copy (`sandbox-*.ts`): made-up
 * names and places that feed the practice desks as VALUES. A literal there
 * passes only when it carries the « (démo) » mark, or is one of the place
 * lines named here; any other sentence in these files fails like anywhere else.
 */
const DONNEES: Record<string, ReadonlySet<string>> = {
  'src/sandbox-board.ts': new Set([
    'Face à la pharmacie du marché — Gounghin',
    'Derrière la grande mosquée — Dapoya',
    'Face au château d’eau — Tanghin',
  ]),
  'src/sandbox-world.ts': new Set([
    // the article's variant, carried on the readiness fact as a value
    'taille unique',
    'Deuxième porte bleue après le kiosque',
  ]),
};
const MARQUE_DEMO = /\(démo\)$/;
const estDonnee = (rel: string): boolean => /^src\/sandbox-[\w-]+\.ts$/.test(rel);

/** EXCEPTION 3 — the console's one stylesheet (`style.textContent = \`…\``): CSS, not words. */
const FEUILLE = /\bstyle\.textContent\s*=\s*$/;

/** Comments are prose about the code, not prose on the page. */
const sansCommentaires = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/gm, (m, p: string) => p + ' '.repeat(m.length - p.length));

const LIT = String.raw`'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|` + '`(?:[^`\\\\]|\\\\.)*`';
/** Interpolations are code, not words; a template cut at a nested template's backtick leaves an open `${…` that is code too. */
const sansInterpolation = (s: string): string => s.replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, ' ').replace(/\$\{[\s\S]*$/, ' ');
const porteDesMots = (lit: string): boolean => /[A-Za-zÀ-ÿ]{3,}/.test(sansInterpolation(lit.slice(1, -1)));

/** SHAPE 1 — any literal that reads as French prose: two words side by side, an accented letter, or a guillemet. */
const LITTERAL = new RegExp(LIT, 'g');
const PROSE = (s: string): boolean =>
  /(?<![0-9A-Za-z])[A-Za-zÀ-ÿ]{2,}[  ]+[A-Za-zÀ-ÿ'’]{2,}(?![0-9A-Za-z(])/.test(s) || /[À-ÿ«»]/.test(s);
/** A class list (`'reprog-row manifeste-row'`) is a selector, not words: plain lowercase tokens, at least one hyphenated. */
const CLASSES = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:\s+[a-z][a-z0-9]*(?:-[a-z0-9]+)*)+$/;
const estClasses = (s: string): boolean => CLASSES.test(s.trim()) && /-/.test(s);

/** SHAPE 2 — a literal given to a DOM text sink. */
const SINK = new RegExp(
  String.raw`\.(?:textContent|innerText|innerHTML|placeholder|title|alt)\s*=\s*(${LIT})` +
    String.raw`|\bsetAttribute\(\s*['"](?:aria-label|title|alt|placeholder)['"]\s*,\s*(${LIT})` +
    String.raw`|\bcreateTextNode\(\s*(${LIT})` +
    String.raw`|\.(?:append|prepend)\(\s*(${LIT})`,
  'g',
);

/**
 * SHAPE 3 — a literal given as the words of the console's own text helpers.
 * The reprogramming form's local `champ(cle, type)` takes an input TYPE there
 * (`'date'`, `'time'`) and its words from the catalog by key: a type is not copy.
 */
const AIDE = new RegExp(String.raw`\b(?:line|field|champ|bouton)\(\s*[^,()]+,\s*(${LIT})`, 'g');
const TYPE_CHAMP = /^['"](?:date|time|text|number|tel|email|password|search)['"]$/;

/** A catalog call `t(`, a developer's `console.…(` or `new …Error(`, a `reason:` diagnostic. */
const PAS_COPIE = /(?:\bconsole\.\w+|\bnew \w*Error|\bt)\(\s*$|\breason:\s*$/;

function trouveDans(code: string, rel = 'plante'): string[] {
  const ligne = (i: number) => code.slice(0, i).split('\n').length;
  const donnees = estDonnee(rel) ? (DONNEES[rel] ?? new Set<string>()) : undefined;
  const hits: string[] = [];
  for (const m of code.matchAll(SINK)) {
    const lit = m[1] ?? m[2] ?? m[3] ?? m[4] ?? '';
    if (FEUILLE.test(code.slice(Math.max(0, m.index - 40), m.index + m[0].length - lit.length))) continue;
    if (porteDesMots(lit)) hits.push(`${rel}:${ligne(m.index)} [sink] ${m[0].slice(0, 80)}`);
  }
  for (const m of code.matchAll(AIDE)) {
    const lit = m[1] ?? '';
    if (porteDesMots(lit) && !TYPE_CHAMP.test(lit)) hits.push(`${rel}:${ligne(m.index)} [aide] ${m[0].slice(0, 80)}`);
  }
  for (const m of code.matchAll(LITTERAL)) {
    const brut = m[0].slice(1, -1);
    const texte = m[0].startsWith('`') ? sansInterpolation(brut) : brut;
    if (!PROSE(texte) || estClasses(texte)) continue;
    const avant = code.slice(Math.max(0, m.index - 60), m.index);
    if (PAS_COPIE.test(avant) || FEUILLE.test(avant)) continue;
    if (donnees !== undefined && (MARQUE_DEMO.test(brut) || donnees.has(brut))) continue;
    hits.push(`${rel}:${ligne(m.index)} [prose] ${brut.slice(0, 80)}`);
  }
  return [...new Set(hits)];
}

describe('Law 6 — the dispatch console carries no inline French', () => {
  it.each(FICHIERS)('%s carries no inline French', (rel) => {
    const trouves = trouveDans(sansCommentaires(lire(rel)), rel);
    expect(
      trouves,
      `inline French found — move it to i18n/catalog.json with a register tag, or the copy-lint never sees it:\n${trouves.join('\n')}`,
    ).toEqual([]);
  });

  it('the scan reads what ships: the shell, its models and the practice data', () => {
    for (const f of ['src/main.ts', 'src/i18n.ts', 'src/courses.ts', 'src/flotte.ts', 'src/manifeste.ts', 'src/rider-codes.ts', 'src/sandbox-world.ts']) {
      expect(FICHIERS, `${f} is outside the scan`).toContain(f);
    }
  });

  it('CONTROL: the glyph file is markup only — no title, no text element, no accented letter', () => {
    const code = sansCommentaires(lire(GLYPHES));
    const lits = [...code.matchAll(LITTERAL)].map((m) => m[0].slice(1, -1));
    expect(lits.length, 'the glyphs vanished — re-check this exception').toBeGreaterThan(0);
    for (const l of lits) expect(l.startsWith('<svg'), `icons.ts holds a non-SVG literal: ${l.slice(0, 60)}`).toBe(true);
    expect(code).not.toMatch(/<title|<text|[À-ÿ«»]/);
  });

  it('CONTROL: every named place line is still in its file — the exception never outlives its data', () => {
    for (const [rel, lignes] of Object.entries(DONNEES)) {
      expect(FICHIERS, `${rel} is outside the scan`).toContain(rel);
      const code = lire(rel);
      for (const l of lignes) expect(code.includes(`'${l}'`), `${rel} no longer holds « ${l} » — drop it from the exception`).toBe(true);
    }
  });

  it('CONTROL: the one stylesheet is the only literal the sink shape lets through', () => {
    const code = sansCommentaires(lire('src/main.ts'));
    expect(code.match(/\bstyle\.textContent\s*=\s*`/g), 'one stylesheet').toHaveLength(1);
    expect(code).not.toMatch(/\bcontent:\s*['"][^'"]*[A-Za-zÀ-ÿ]/);
  });

  it('CONTROL: a sentence in a data file that is neither marked nor named still fails', () => {
    expect(trouveDans(`const L = ['Face au château d’eau — Tanghin', 'Issa O. (démo)'];`, 'src/sandbox-board.ts')).toEqual([]);
    expect(trouveDans(`const L = ['Le colis est livré'];`, 'src/sandbox-board.ts').length).toBeGreaterThan(0);
    expect(trouveDans(`const L = ['Face au château d’eau — Tanghin'];`, 'src/courses.ts').length, 'the exception is per file').toBeGreaterThan(0);
  });

  /** Without these every result above passes as happily against a broken regex or a scan pointed at nothing. */
  it('CONTROL: each shape catches its plant', () => {
    expect(trouveDans(`const m = 'Le coursier est en route';`).length).toBeGreaterThan(0);
    expect(trouveDans(`const m = 'Scellé';`).length, 'an accent alone makes it copy').toBeGreaterThan(0);
    expect(trouveDans(`b.textContent = 'Relire';`).length).toBeGreaterThan(0);
    expect(trouveDans(`p.textContent = \`Relire \${n}\`;`).length).toBeGreaterThan(0);
    expect(trouveDans(`input.setAttribute('aria-label', 'Code');`).length).toBeGreaterThan(0);
    expect(trouveDans(`input.placeholder = "Clé";`).length).toBeGreaterThan(0);
    expect(trouveDans(`row.append('Fermer');`).length).toBeGreaterThan(0);
    expect(trouveDans(`document.createTextNode('Retour');`).length).toBeGreaterThan(0);
    expect(trouveDans(`section.appendChild(line('codes-state', 'Relire'));`).length).toBeGreaterThan(0);
    expect(trouveDans(`const b = bouton('reprog-relire', 'Relire', go);`).length).toBeGreaterThan(0);
  });

  it('CONTROL: catalog calls, class lists, the stylesheet and developer errors are not copy', () => {
    expect(trouveDans(`b.textContent = t('reprog.relire');`)).toEqual([]);
    expect(trouveDans("who.textContent = `${t('console.sos_rider')} : ${inc.riderName}`;")).toEqual([]);
    expect(trouveDans(`row.className = 'reprog-row manifeste-row';`)).toEqual([]);
    expect(trouveDans(`const b = bouton('reprog-fixer flotte-confier-btn', t('flotte.confier'), go);`)).toEqual([]);
    expect(trouveDans(`form.append(champ('jour', 'date'), champ('debut', 'time'));`)).toEqual([]);
    expect(trouveDans("row.appendChild(line('flotte-moto-docs', `${t('flotte.papiers')} : ${m.docs.map((d) => `${d.kind} — ${d.at}`).join(' · ')}`));")).toEqual([]);
    expect(trouveDans("style.textContent = `\n  body { margin: 0; font-family: system-ui; }\n`;")).toEqual([]);
    expect(trouveDans("throw new Error(`cannot acknowledge an SOS at '${s}'`);")).toEqual([]);
    expect(trouveDans(sansCommentaires(`// Le colis est livré\n/* « Voir » la course */\nconst x = 1;`))).toEqual([]);
  });
});
