#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { DEFAULT_ROOTS, countScannedFiles, scanForPatterns, unclassifiedTopLevelDirs, walkFiles } from './scan.mjs';

/**
 * CI gate: no-ml-libs stubs (B+I-11, Ten Laws #5).
 * The canonical pipeline is deterministic + on-device: no generative
 * alteration, no model cutout/segmentation/classification, no server-side
 * per-image inference, no AI-derived facts — enforced here as (a) a banned
 * ML/generative/inference dependency list over every workspace package.json
 * (and the package named exactly `ai`, which no substring can name safely),
 * (b) a banned import scan over source, with a read of a Worker's model
 * binding (`env.AI`, `env['AI']`), and (c) every Worker settings file
 * (wrangler.toml, wrangler.json, wrangler.jsonc), where a model binding is
 * declared. In TOML, a key path with a part `ai` (quotes and escapes taken
 * off) is one — the path of a table header (`[…]`, `[[…]]`), of the key that
 * starts a line, and of each key after a `{` or a `,` inside an inline table,
 * at the root or under any table: `[ai]`, `["ai"]`, `[env.<name>.ai]`,
 * `ai = { … }`, `ai.binding = …`, `'ai'.binding = …`, `"\u0061i".binding = …`,
 * `env.<name>.ai.binding = …`, `<name> = { ai = { … } }` under `[env]`. In
 * JSON and JSONC, any object key that reads `"ai"` (comments skipped, each key
 * decoded as JSON, so its escapes are read).
 * Deterministic image libs are not on the list; models are.
 *
 * What it reads: every package.json, source file and Worker settings file
 * under the roots it is given (the product roots by default, with every other
 * top-level directory named and reasoned in scan.mjs). A whole-product run
 * that read no source, or no settings file, could not have checked anything:
 * it stops with exit 2, never a pass.
 */
const BANNED_LIBS = [
  'tensorflow',
  '@tensorflow',
  'onnx',
  'torch',
  'pytorch',
  'mediapipe',
  '@mediapipe',
  'ml5',
  'brain.js',
  '@xenova',
  '@huggingface',
  'openai',
  '@anthropic-ai',
  'replicate',
  'cohere',
  'diffusers',
  'stable-diffusion',
  'face-api',
  'opencv',
  'deepface',
  'clarifai',
  'or-tools',
  'ortools',
  'vroom',
  'routific',
  'graphhopper',
  'route-optimiz',
  'eta-predict',
  // Hosted and local model clients: Google's, Mistral's, the model-provider
  // kits, Cloudflare's Workers AI, chains, local runners, and the clouds' own.
  '@google/generative-ai',
  '@google/genai',
  '@google-cloud/vertexai',
  '@google-cloud/aiplatform',
  '@mistralai',
  '@ai-sdk',
  '@cloudflare/ai',
  'workers-ai-provider',
  'langchain',
  'ollama',
  'groq-sdk',
  'bedrock',
];
/** A package whose name is a common word: banned by its exact name only. */
const BANNED_EXACT = ['ai'];

const args = process.argv.slice(2);
const roots = args.length > 0 ? args : DEFAULT_ROOTS;
/* The ROOT manifest sits under no product root, so a run that covers the
   whole product reads it as well (the same test scan.mjs uses for its layout
   check); a fixture run reads exactly what it names. */
const wholeProduct = args.length === 0 || DEFAULT_ROOTS.every((r) => roots.includes(r));
const manifestRoots = wholeProduct ? ['package.json', ...roots] : roots;
if (wholeProduct) {
  const unclassified = unclassifiedTopLevelDirs(DEFAULT_ROOTS);
  if (unclassified.length > 0) {
    console.error(`no-ml-libs ERROR — top-level directories not classified: ${unclassified.join(', ')}; name each in scan.mjs as product (scanned) or not (with the reason)`);
    process.exit(2);
  }
}
if (countScannedFiles(roots) === 0) {
  console.error(`no-ml-libs ERROR — no scannable files under ${roots.join(', ')}; refusing to pass on an empty scan`);
  process.exit(2);
}
const WRANGLER = /^wrangler(\.[\w-]+)?\.(?:toml|jsonc?)$/;
const wranglers = roots.flatMap((root) => [...walkFiles(root, WRANGLER)]);
if (wholeProduct && wranglers.length === 0) {
  console.error(`no-ml-libs ERROR — no Worker settings file (wrangler.toml/.json/.jsonc) under ${roots.join(', ')}: a Worker's model binding is declared there, and a run that read none checked none`);
  process.exit(2);
}
const problems = [];

// (a) dependency scan over workspace package manifests
for (const root of manifestRoots) {
  for (const file of walkFiles(root)) {
    if (!file.endsWith('package.json')) continue;
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
    const depNames = [
      ...Object.keys(manifest.dependencies ?? {}),
      ...Object.keys(manifest.devDependencies ?? {}),
      ...Object.keys(manifest.peerDependencies ?? {}),
    ];
    for (const dep of depNames) {
      for (const banned of BANNED_LIBS) {
        if (dep.toLowerCase().includes(banned)) {
          problems.push(`${file}: banned ML/inference dependency "${dep}" (matches "${banned}")`);
        }
      }
      if (BANNED_EXACT.includes(dep.toLowerCase())) problems.push(`${file}: banned ML/inference dependency "${dep}" (exact name)`);
    }
  }
}

// (b) import scan over source
const importPatterns = BANNED_LIBS.map((lib) => ({
  name: `import:${lib}`,
  regex: new RegExp(`(from\\s+|require\\(|import\\()\\s*['"\`][^'"\`]*${lib.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i'),
}));
for (const exact of BANNED_EXACT) {
  importPatterns.push({ name: `import:${exact} (exact)`, regex: new RegExp(`(from\\s+|require\\(|import\\()\\s*['"\`]${exact}(/[^'"\`]*)?['"\`]`) });
}
// A Worker reaching its model binding, however it is spelled.
importPatterns.push(
  { name: 'binding:env.AI', regex: /\benv\s*\.\s*AI\b/ },
  { name: "binding:env['AI']", regex: /\benv\s*\[\s*['"`]AI['"`]\s*\]/ },
);
for (const hit of scanForPatterns(roots, importPatterns)) {
  problems.push(`${hit.file}:${hit.lineNo} [${hit.pattern}] ${hit.line}`);
}

// (c) the model binding declared where a Worker is configured
/** A TOML basic string's text, its escapes read (a code point past Unicode stays as written). */
const unescapeBasic = (t) => t.replace(/\\(?:u([0-9A-Fa-f]{4})|U([0-9A-Fa-f]{8})|x([0-9A-Fa-f]{2})|([\s\S]))/g, (all, u, U, x, c) => {
  const hex = u ?? U ?? x;
  if (hex === undefined) return { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', e: '\x1b' }[c] ?? c;
  const cp = parseInt(hex, 16);
  return cp <= 0x10ffff ? String.fromCodePoint(cp) : all;
});
/** The TOML key path at the start of `s` (its parts, quotes taken off) and
 *  where it ends, or null when `s` starts with none. */
function tomlKey(s) {
  const parts = [];
  let i = 0;
  for (;;) {
    while (s[i] === ' ' || s[i] === '\t') i++;
    const m = s.slice(i).match(/^(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([A-Za-z0-9_-]+))/);
    if (m === null) return null;
    parts.push(m[1] !== undefined ? unescapeBasic(m[1]) : m[2] ?? m[3]);
    i += m[0].length;
    while (s[i] === ' ' || s[i] === '\t') i++;
    if (s[i] !== '.') return { parts, end: i };
    i++;
  }
}
/** The lines of a TOML file that declare a model binding. */
function tomlBindings(text) {
  const hits = [];
  text.split('\n').forEach((line, n) => {
    const header = line.match(/^\s*\[\[?/);
    const head = header === null ? null : tomlKey(line.slice(header[0].length));
    if (head !== null && /^\s*\]/.test(line.slice(header[0].length + head.end))) {
      if (head.parts.includes('ai')) hits.push({ n, name: 'table' });
      return;
    }
    const key = tomlKey(line);
    if (key !== null && line.slice(key.end).trimStart().startsWith('=') && key.parts.includes('ai')) hits.push({ n, name: 'key' });
    // Inline tables: every key after a `{` or a `,` inside one.
    const open = [];
    let quote = null;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (quote !== null) { if (c === '\\' && quote === '"') i++; else if (c === quote) quote = null; continue; }
      if (c === '"' || c === "'") { quote = c; continue; }
      if (c === '#') break;
      if (c === '{' || c === '[') open.push(c);
      else if (c === '}' || c === ']') open.pop();
      if (c === '{' || (c === ',' && open.at(-1) === '{')) {
        const k = tomlKey(line.slice(i + 1));
        if (k !== null && k.parts.includes('ai') && line.slice(i + 1 + k.end).trimStart().startsWith('=')) hits.push({ n, name: 'inline key' });
      }
    }
  });
  return hits;
}
/** The lines of a JSON or JSONC file holding an object key that reads "ai". */
function jsonBindings(text) {
  const hits = [];
  let n = 0;
  let i = 0;
  const skip = () => {
    for (;;) {
      if (/\s/.test(text[i] ?? '')) { if (text[i] === '\n') n++; i++; continue; }
      if (text.startsWith('//', i)) { while (i < text.length && text[i] !== '\n') i++; continue; }
      if (text.startsWith('/*', i)) {
        const end = text.indexOf('*/', i + 2);
        const stop = end < 0 ? text.length : end + 2;
        n += text.slice(i, stop).split('\n').length - 1;
        i = stop;
        continue;
      }
      return;
    }
  };
  while (i < text.length) {
    if (text[i] === '/' && (text[i + 1] === '/' || text[i + 1] === '*')) { skip(); continue; }
    if (text[i] === '\n') n++;
    if (text[i] !== '"') { i++; continue; }
    const m = text.slice(i).match(/^"((?:[^"\\]|\\.)*)"/);
    if (m === null) break;
    const at = n;
    i += m[0].length;
    skip();
    if (text[i] !== ':') continue;
    let key;
    try { key = JSON.parse(`"${m[1]}"`); } catch { key = m[1]; }
    if (key === 'ai') hits.push({ n: at, name: 'json key' });
  }
  return hits;
}
for (const file of wranglers) {
  const text = readFileSync(file, 'utf8');
  const lines = text.split('\n');
  for (const { n, name } of file.endsWith('.toml') ? tomlBindings(text) : jsonBindings(text)) {
    problems.push(`${file}:${n + 1} [settings:ai ${name}] ${lines[n].trim()}`);
  }
}

if (problems.length === 0) {
  console.log(`no-ml-libs OK — no ML/generative/inference dependency, import, model binding read or Worker settings model binding in ${roots.join(', ')} (${countScannedFiles(roots)} files, ${wranglers.length} settings file(s)) (SE §5.3 deterministic only — no ML, no route-optimization/ETA model)`);
  process.exit(0);
}
console.error(`no-ml-libs FAILED (SE §5.3 deterministic only — no ML, no route-optimization/ETA model) — ${problems.length} problem(s):`);
for (const p of problems) console.error(`  ${p}`);
process.exit(1);
