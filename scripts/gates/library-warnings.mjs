#!/usr/bin/env node
/**
 * LIBRARY WARNINGS — the libraries that run on the servers carry no published
 * security warning (founder's card 2026-12-03, « What runs on the servers »).
 *
 * It reads `pnpm audit --prod --json` for a workspace (live, or a saved report)
 * and fails on every advisory found on a path that STARTS at an importer in
 * scope. pnpm names an importer by its folder with `/` written `__`, and the
 * workspace root `.`. So `--scope services/` counts `services__custody-service>…`
 * and `--scope .` counts the root's own dependencies.
 *
 * Out of scope: the build and test tools — they turn code into an app and
 * never run on a server; their upgrade is its own work. The test tools are
 * devDependencies, so a --prod report never lists them. An app's build tools
 * listed as dependencies (the rider app's Expo) do appear: this gate does not
 * pretend they are clean, it prints their count on every run.
 *
 * Fails closed: a registry that does not answer, or answers something that is
 * not an audit report, is a red, never « nothing found ». A warning that names
 * no path cannot be placed outside scope, so it is counted.
 *
 * It asks for every level of warning (--audit-level low), so a setting on the
 * machine (npm_config_audit_level) can never quietly narrow the check.
 *
 * Exit 0: no warning in scope. Exit 1: a warning in scope. Exit 2: the check
 * could not run (a bad argument, a saved report that cannot be read, no report,
 * or an answer that is not a report) — so the board can tell a fixture that
 * found a warning from a fixture that broke.
 *
 * Usage: node library-warnings.mjs [--dir <workspace>] [--report <saved.json>] --scope <prefix> [--scope …]
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const scopes = [];
let dir = process.cwd();
let report = null;
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--scope') scopes.push(args[++i]);
  else if (args[i] === '--dir') dir = args[++i];
  else if (args[i] === '--report') report = args[++i];
  else {
    console.error(`library-warnings: unknown argument ${args[i]}`);
    process.exit(2);
  }
}
if (scopes.length === 0) {
  console.error('library-warnings: at least one --scope is required');
  process.exit(2);
}

let raw;
if (report !== null) {
  try {
    raw = readFileSync(report, 'utf8');
  } catch {
    console.error(`library-warnings ERROR: cannot read the saved report ${report} — the check cannot say the libraries are clean`);
    process.exit(2);
  }
} else {
  try {
    raw = execFileSync('pnpm', ['audit', '--prod', '--json', '--audit-level', 'low'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  } catch (err) {
    // pnpm audit exits non-zero when it finds anything; its report is still on stdout.
    raw = typeof err.stdout === 'string' ? err.stdout : '';
  }
}

let audit;
try {
  audit = JSON.parse(raw);
} catch {
  console.error('library-warnings ERROR: no audit report came back (registry unreachable?) — the check cannot say the libraries are clean');
  process.exit(2);
}
if (audit === null || typeof audit !== 'object' || typeof audit.advisories !== 'object' || audit.advisories === null || Array.isArray(audit.advisories)) {
  console.error('library-warnings ERROR: the answer is not an audit report — the check cannot say the libraries are clean');
  process.exit(2);
}

const prefixes = scopes.map((s) => (s === '.' ? '.' : s.replace(/\/+$/, '').replaceAll('/', '__')));
const inScope = (path) => {
  const importer = path.split('>')[0];
  return prefixes.some((p) => (p === '.' ? importer === '.' : importer === p || importer.startsWith(`${p}__`)));
};

const counted = [];
let outside = 0;
for (const advisory of Object.values(audit.advisories)) {
  const paths = (advisory.findings ?? []).flatMap((f) => (f.paths ?? []).map((p) => ({ version: f.version, path: p })));
  // No path to place it by: it could sit under a server, so it is counted.
  const hits = paths.length === 0 ? [{ version: '?', path: '(no path given)' }] : paths.filter((p) => inScope(p.path));
  if (hits.length > 0) counted.push({ advisory, hits });
  else outside += 1;
}

for (const { advisory, hits } of counted) {
  console.error(`  ${advisory.severity} · ${advisory.module_name} ${advisory.vulnerable_versions} (fixed in ${advisory.patched_versions}) · ${advisory.url ?? ''}`);
  for (const h of hits) console.error(`      ${h.version}  ${h.path}`);
}
const note = `${outside} warning(s) outside scope (build and test tools), not counted here`;
if (counted.length > 0) {
  console.error(`library-warnings FAIL: ${counted.length} published warning(s) on libraries in scope [${scopes.join(' ')}]; ${note}`);
  process.exit(1);
}
console.log(`library-warnings OK: no published warning on libraries in scope [${scopes.join(' ')}]; ${note}`);
