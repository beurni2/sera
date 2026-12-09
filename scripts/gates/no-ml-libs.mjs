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
 * binding (`env.AI`, `env['AI']`), and (c) every wrangler.toml, where a model
 * binding is declared (`[ai]`, `[env.<name>.ai]`, `ai = { … }`). Deterministic
 * image libs are not on the list; models are.
 *
 * What it reads: every package.json, source file and wrangler.toml under the
 * roots it is given (the product roots by default, with every other top-level
 * directory named and reasoned in scan.mjs). A whole-product run that read no
 * source, or no wrangler.toml, could not have checked anything: it stops with
 * exit 2, never a pass.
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
const WRANGLER = /^wrangler(\.[\w-]+)?\.toml$/;
const wranglers = roots.flatMap((root) => [...walkFiles(root, WRANGLER)]);
if (wholeProduct && wranglers.length === 0) {
  console.error(`no-ml-libs ERROR — no wrangler.toml under ${roots.join(', ')}: a Worker's model binding is declared there, and a run that read none checked none`);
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
const TOML_AI = [
  { name: 'wrangler:[ai]', regex: /^\s*\[\[?\s*(env\.[^\]]+\.)?ai\s*\]\]?\s*(#.*)?$/ },
  { name: 'wrangler:ai =', regex: /^\s*ai\s*=/ },
];
for (const file of wranglers) {
  readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    for (const { name, regex } of TOML_AI) {
      if (regex.test(line)) problems.push(`${file}:${i + 1} [${name}] ${line.trim()}`);
    }
  });
}

if (problems.length === 0) {
  console.log(`no-ml-libs OK — no ML/generative/inference dependency, import, model binding read or wrangler.toml model binding in ${roots.join(', ')} (${countScannedFiles(roots)} files, ${wranglers.length} wrangler.toml) (SE §5.3 deterministic only — no ML, no route-optimization/ETA model)`);
  process.exit(0);
}
console.error(`no-ml-libs FAILED (SE §5.3 deterministic only — no ML, no route-optimization/ETA model) — ${problems.length} problem(s):`);
for (const p of problems) console.error(`  ${p}`);
process.exit(1);
