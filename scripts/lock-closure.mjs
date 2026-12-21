#!/usr/bin/env node
// WHAT A BUILD READS IN THE LOCK FILE.  lock-closure.mjs <pnpm-lock.yaml|-> <importer>...
//
// pnpm-lock.yaml is shared by every app of this repository, so comparing the
// whole file turns a service's live check red for another app's change. This
// prints one canonical text of the part a build of the named importers (their
// workspace folders, « . » for the root) reads:
//   · the lock's top-level settings — every section but importers, packages
//     and snapshots (settings, overrides, patchedDependencies, catalogs…);
//   · those importers' entries, and the entry of any workspace folder they
//     link to;
//   · every package and snapshot entry they reach: an importer through its
//     dependencies, devDependencies and optionalDependencies, a snapshot
//     through its dependencies and optionalDependencies. Peers come with
//     them: a snapshot's key carries the peers it was resolved against, and
//     its dependencies name them.
// Two locks print the same text exactly when that part is the same.
//
// It reads pnpm's lockfile v9 only, a line at a time, and exits non-zero with
// the reason on stderr on anything it does not understand — another lockfile
// version, a tab, an indent that is not the next step under its key, a value
// written in a form pnpm does not write (block, anchor, alias, tag, or a
// dependency list written inline), a key twice, an importer or an entry it is
// sent to that is not there — anywhere in the file, not only in the part it
// prints: a lock it cannot read is never called the same as another.
// Node's own modules only: nothing to install.

import { readFileSync } from 'node:fs';
import { posix } from 'node:path';

const fail = (why) => {
  process.stderr.write(`lock-closure: ${why}\n`);
  process.exit(1);
};
const [file, ...asked] = process.argv.slice(2);
if (file === undefined || asked.length === 0) {
  process.stderr.write('usage: lock-closure.mjs <pnpm-lock.yaml|-> <importer>...\n');
  process.exit(2);
}
let text;
try {
  text = readFileSync(file === '-' ? 0 : file, 'utf8');
} catch {
  fail(`${file} cannot be read`);
}

/** A key or a scalar as written: bare, 'single-quoted' ('' is one quote), or "double-quoted" without escapes. */
function unquote(s, at) {
  if (s.startsWith("'")) {
    if (!/^'(?:[^']|'')*'$/.test(s)) fail(`${at}: a quoted text that does not close`);
    return s.slice(1, -1).replaceAll("''", "'");
  }
  if (s.startsWith('"')) {
    if (!/^"[^"\\]*"$/.test(s)) fail(`${at}: a double-quoted text this reader does not read`);
    return s.slice(1, -1);
  }
  return s;
}

// ── Each line: `key:` (opens what follows, one step deeper), `key: value`, or
// `- value`; indents in steps of two spaces. Blank lines separate entries.
const lines = text.split('\n');
const parsed = [];
lines.forEach((raw, i) => {
  if (/^ *$/.test(raw)) return;
  const at = `line ${i + 1}`;
  if (raw.includes('\t')) fail(`${at}: a tab`);
  const indent = raw.search(/\S/);
  if (indent % 2 !== 0) fail(`${at}: an indent of ${indent} spaces`);
  const body = raw.slice(indent);
  let key = null;
  let value = null;
  if (body.startsWith('- ')) {
    value = body.slice(2);
  } else {
    let end;
    if (/^['"]/.test(body)) {
      const q = body[0] === "'" ? /^'(?:[^']|'')*'/.exec(body) : /^"[^"\\]*"/.exec(body);
      if (q === null) fail(`${at}: a quoted key that does not close`);
      end = q[0].length;
    } else {
      // A key cannot itself hold ': ' unquoted, so the first one ends it.
      const j = body.indexOf(': ');
      end = j >= 0 ? j : body.endsWith(':') ? body.length - 1 : -1;
      if (end <= 0) fail(`${at}: not a key, a key and its value, or a list item`);
      if (/^[#&*!|>%@`{}[\],?]/.test(body) || body.startsWith('<<')) fail(`${at}: a key in a form pnpm does not write`);
    }
    if (body[end] !== ':' || (end + 1 < body.length && body[end + 1] !== ' ')) fail(`${at}: not a key, a key and its value, or a list item`);
    key = unquote(body.slice(0, end), at);
    value = end + 1 < body.length ? body.slice(end + 2) : null;
  }
  if (value !== null && (value === '' || /^[|>&*!]/.test(value))) fail(`${at}: a value in a form pnpm does not write`);
  parsed.push({ at, indent, raw, key, value, item: key === null, children: [] });
});

// ── The tree: a key with no value opens the next line one step deeper; any
// other line has nothing under it. Under one key, all keys or all items, and
// never the same key twice.
const root = { indent: -2, children: [], item: false, value: null, at: 'the top' };
const stack = [root];
parsed.forEach((p, k) => {
  const prev = k === 0 ? root : parsed[k - 1];
  const opens = !prev.item && prev.value === null;
  if (opens ? p.indent !== prev.indent + 2 : p.indent > prev.indent) {
    fail(`${p.at}: ${opens ? 'not one step under the key before it' : 'deeper than the line before it, which opens nothing'}`);
  }
  while (stack.at(-1).indent >= p.indent) stack.pop();
  const parent = stack.at(-1);
  const first = parent.children[0];
  if (first !== undefined && first.item !== p.item) fail(`${p.at}: keys and list items under the same key`);
  if (!p.item && parent.children.some((c) => c.key === p.key)) fail(`${p.at}: ${p.key} twice under the same key`);
  parent.children.push(p);
  stack.push(p);
});
if (parsed.length === 0) fail('an empty file');
const last = parsed.at(-1);
if (!last.item && last.value === null) fail(`${last.at}: a key with nothing under it`);
if (root.children.some((c) => c.item)) fail('a list item at the top');

const top = new Map(root.children.map((c) => [c.key, c]));
const version = top.get('lockfileVersion');
if (version === undefined || version.value !== "'9.0'") fail(`lockfileVersion is ${version?.value ?? 'missing'}; this reader reads 9.0 only`);
if (!top.has('importers')) fail('no importers');

/** A section's entries by key: opened, or written `{}` when empty. */
function section(name) {
  const s = top.get(name);
  if (s === undefined) return new Map();
  if (s.value !== null && s.value !== '{}') fail(`${s.at}: ${name} written inline`);
  if (s.children[0]?.item) fail(`${s.at}: ${name} is a list, not entries`);
  return new Map(s.children.map((c) => [c.key, c]));
}
const importers = section('importers');
const packages = section('packages');
const snapshots = section('snapshots');

/** The lists of an entry the walk follows. Each must be opened, with keys under it. */
function lists(entry, names) {
  if (entry.value !== null && entry.value !== '{}') fail(`${entry.at}: ${entry.key} written inline`);
  return entry.children.filter((c) => names.includes(c.key)).map((g) => {
    if (g.value !== null) fail(`${g.at}: ${g.key} written inline`);
    if (g.children[0].item) fail(`${g.at}: ${g.key} is a list, not names`);
    return g.children;
  }).flat();
}

/** The snapshot key a dependency names: an alias names its own (`string-width@4.2.3`), any other is `<name>@<version>`. */
function snapshotKey(name, version) {
  const base = version.split('(')[0];
  return base.indexOf('@', 1) > 0 && !base.includes(':') ? version : `${name}@${version}`;
}

// ── The walk: from the importers asked, through their links to other
// importers, into the snapshots they reach and the packages behind them.
const seenImporters = new Set();
const seenSnapshots = new Set();
const seenPackages = new Set();
const toImporters = [...asked];
const toSnapshots = [];
while (toImporters.length > 0) {
  const name = toImporters.pop();
  if (seenImporters.has(name)) continue;
  const entry = importers.get(name);
  if (entry === undefined) fail(`importer ${name} is not in the lock`);
  seenImporters.add(name);
  for (const dep of lists(entry, ['dependencies', 'devDependencies', 'optionalDependencies'])) {
    if (dep.value !== null) fail(`${dep.at}: ${dep.key} written inline`);
    const v = dep.children.find((c) => c.key === 'version');
    if (v === undefined || v.value === null) fail(`${dep.at}: ${dep.key} has no version`);
    const resolved = unquote(v.value, v.at);
    if (resolved.startsWith('link:')) {
      const to = posix.normalize(posix.join(name, resolved.slice('link:'.length)));
      if (!importers.has(to)) fail(`${v.at}: a link to ${to}, which is no importer`);
      toImporters.push(to);
    } else {
      toSnapshots.push(snapshotKey(dep.key, resolved));
    }
  }
}
while (toSnapshots.length > 0) {
  const key = toSnapshots.pop();
  if (seenSnapshots.has(key)) continue;
  const entry = snapshots.get(key);
  if (entry === undefined) fail(`snapshot ${key} is not in the lock`);
  seenSnapshots.add(key);
  const pkg = key.split('(')[0];
  if (!packages.has(pkg)) fail(`package ${pkg} is not in the lock`);
  seenPackages.add(pkg);
  for (const dep of lists(entry, ['dependencies', 'optionalDependencies'])) {
    if (dep.value === null || /^[{[]/.test(dep.value)) fail(`${dep.at}: ${dep.key} is not one version`);
    const resolved = unquote(dep.value, dep.at);
    if (resolved.startsWith('link:')) fail(`${dep.at}: a package that links to a workspace folder`);
    toSnapshots.push(snapshotKey(dep.key, resolved));
  }
}

// ── The text: settings in the file's order, then each part's entries sorted
// by key, every line as written, blank lines left out.
const written = (node) => [node.raw, ...node.children.flatMap(written)];
const sorted = (set) => [...set].sort();
const out = [];
for (const c of root.children) if (!['importers', 'packages', 'snapshots'].includes(c.key)) out.push(...written(c));
out.push('importers:', ...sorted(seenImporters).flatMap((k) => written(importers.get(k))));
out.push('packages:', ...sorted(seenPackages).flatMap((k) => written(packages.get(k))));
out.push('snapshots:', ...sorted(seenSnapshots).flatMap((k) => written(snapshots.get(k))));
process.stdout.write(`${out.join('\n')}\n`);
