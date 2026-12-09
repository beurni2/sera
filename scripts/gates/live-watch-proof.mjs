#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * PROOF of scripts/live-watch.sh — « does live still run main? », three times a day.
 *
 * Drives the REAL script against a local git repository (its `main` stands in
 * for origin/main) and a local HTTP server standing in for a live Worker's
 * /health. Bounds of the stand-in: it answers /health with the body each case
 * sets and nothing else; it does not model Cloudflare's edge or propagation.
 *
 * green — the live release is main's newest; an older release whose inputs
 *         are identical to main's (only an unrelated file changed since);
 * red   — an older release with a difference in the inputs; « dev »; no
 *         release; a release that is no commit here; /health not 200;
 *         no address configured; an input that is not in main (a typo, a
 *         renamed folder), even when live is main's newest.
 * Web pages (WATCH_PATH=/release.json, the file each page deploy writes):
 *         green when the stamped release is main's newest; red when it lags
 *         in its inputs, and red when the page has no release.json (deployed
 *         before the stamp), so an unstamped page never reads « OK ».
 * The app publish (WATCH_PUBLISH=<publish workflow>, no address): an app has
 *         no /health, so its release is the commit its newest SUCCEEDED publish
 *         step names (« … (main@<sha>) ») among that workflow's green runs on
 *         main, read from GitHub (a local `gh` stand-in that answers what each
 *         case sets and records what it was asked). Green when that commit and
 *         main have no difference in the app's inputs; red when it lags (a
 *         publish is owed), when a newer run skipped its publish and the one
 *         before lags, when no run published at all, when a step names no
 *         commit of this repository, and when GitHub cannot be read.
 * And on every case: the output never carries the /health body (a marker
 * field in the fake body must never be printed). Exit 0 when every case
 * answers as it must, 1 otherwise, 2 when the proof could not set itself up.
 */
const script = resolve('scripts/live-watch.sh');
if (!existsSync(script)) {
  console.error(`live-watch-proof FAILED — ${script} does not exist: nothing compares the live release with main`);
  process.exit(1);
}
const work = mkdtempSync(join(tmpdir(), 'live-watch-'));
const repo = join(work, 'repo');
const git = (args) => {
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  if (r.status !== 0) {
    console.error(`live-watch-proof ERROR — git ${args.join(' ')}: ${r.stderr}`);
    rmSync(work, { recursive: true, force: true });
    process.exit(2);
  }
  return r.stdout.trim();
};
mkdirSync(join(repo, 'services', 'svc'), { recursive: true });
spawnSync('git', ['init', '-q', '-b', 'main', repo]);
const ident = ['-c', 'user.name=proof', '-c', 'user.email=proof@example.invalid'];
const commit = (file, text, msg) => {
  writeFileSync(join(repo, file), text);
  git(['add', '-A']);
  git([...ident, 'commit', '-q', '-m', msg]);
  return git(['rev-parse', 'HEAD']);
};
// Every input the cases pass exists in this repository's main.
commit('pnpm-lock.yaml', "lockfileVersion: '9.0'\n", 'lock file');
const before = commit('services/svc/index.ts', 'export const v = 1;\n', 'service v1');
const changed = commit('services/svc/index.ts', 'export const v = 2;\n', 'service v2');
const tip = commit('README.md', 'unrelated\n', 'docs only');

let body = '{}';
let status = 200;
// The page's file is served only when a case writes it: an unstamped page is a 404.
let page = null;
const server = createServer((req, res) => {
  if (req.url === '/release.json' && page !== null) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(page);
    return;
  }
  if (req.url !== '/health') { res.writeHead(404); res.end(); return; }
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(body);
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${server.address().port}`;

const MARKER = 'BODY-MARKER-never-printed';
const INPUTS = ['services/svc', 'pnpm-lock.yaml'];
const run = (release, { code = 200, address = base, extra = {}, inputs = INPUTS, path, stamped = true } = {}) => {
  status = code;
  const fields = { ok: true, canon: '3.28.0', marker: MARKER, ...extra };
  if (release !== undefined) fields.release = release;
  body = JSON.stringify(fields);
  // A page case serves the release from release.json and nothing from /health.
  page = path === '/release.json' && stamped ? body : null;
  if (path === '/release.json') body = JSON.stringify({ ok: true, release: tip, canon: '3.28.0' });
  return new Promise((done) => {
    const child = spawn('bash', [script, 'svc', address, ...inputs], {
      cwd: repo,
      env: { PATH: process.env.PATH, HOME: process.env.HOME ?? work, WATCH_MAIN: 'main', ...(path ? { WATCH_PATH: path } : {}) },
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (exit) => done({ exit, out }));
  });
};

const failures = [];
const expect = async (name, p, exit, needle) => {
  const r = await p;
  if (r.exit !== exit || !r.out.includes(needle)) {
    failures.push(`${name}: wanted exit ${exit} with « ${needle} », got exit ${r.exit}: ${r.out.trim()}`);
  } else if (r.out.includes(MARKER) || r.out.includes('"ok"')) {
    failures.push(`${name}: the output carries the /health body: ${r.out.trim()}`);
  } else {
    console.log(`  ok — ${name} (exit ${exit})`);
  }
};

await expect("live = main's newest → green", run(tip), 0, 'OK: live runs main');
await expect('an older release, its inputs identical to main → green', run(changed), 0, 'OK: live runs main');
await expect('an older release with a difference in its inputs → red', run(before), 1, 'a deploy is owed');
await expect('a short release of an older commit with a difference → red', run(before.slice(0, 7)), 1, 'a deploy is owed');
await expect('release « dev » → red', run('dev'), 1, 'names no release');
await expect('no release at all → red', run(undefined), 1, 'names no release');
await expect('a release that is no commit here → red', run('0123456789abcdef0123456789abcdef01234567'), 1, 'not a commit of this repository');
await expect('a release that is not a commit name → red', run('not a sha; echo hi'), 1, 'not a commit');
await expect('/health not 200 → red', run(tip, { code: 503 }), 1, '/health answered 503');
await expect('no address configured → red', run(tip, { address: '' }), 1, 'not configured');
await expect('a misspelled input, live = main → red', run(tip, { inputs: ['services/svc-typo', 'pnpm-lock.yaml'] }), 1, 'input services/svc-typo is not in main');
await expect('a misspelled input beside real ones, a release that differs → red for the input', run(before, { inputs: [...INPUTS, 'tsconfig.base.jsn'] }), 1, 'input tsconfig.base.jsn is not in main');
await expect('free text in the canon is never printed', run(tip, { extra: { canon: `${MARKER} x` } }), 0, 'canon=?');
// /health answers main's newest in every page case, so only release.json can make them pass or fail.
await expect("a page stamped with main's newest → green", run(tip, { path: '/release.json' }), 0, 'OK: live runs main');
await expect('a page stamped with an older release that differs in its inputs → red', run(before, { path: '/release.json' }), 1, 'a deploy is owed');
await expect('a page with no release.json (deployed before the stamp) → red', run(tip, { path: '/release.json', stamped: false }), 1, '/release.json answered 404');
await expect('a page whose release.json names no release → red', run(undefined, { path: '/release.json' }), 1, 'names no release');

// ── The app publish. The stand-in `gh` answers the run list and each run's jobs
// with the JSON a case sets; anything else, or an unset answer, fails like an
// unreachable API.
const bin = join(work, 'bin');
mkdirSync(bin);
const ghLog = join(work, 'gh-args');
writeFileSync(
  join(bin, 'gh'),
  `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "${ghLog}"
case "$*" in
  *"/actions/workflows/expo-preview.yml/runs?"*) v="\${GH_STUB_RUNS-__unset__}" ;;
  *"/actions/runs/"*"/jobs"*) [[ "$*" =~ /actions/runs/([0-9]+)/jobs ]] && n="GH_STUB_STEPS_\${BASH_REMATCH[1]}" && v="\${!n-__unset__}" ;;
  *) v=__unset__ ;;
esac
[ "$v" = "__unset__" ] && { echo "gh: no answer" >&2; exit 1; }
printf '%s\\n' "$v"
`,
);
chmodSync(join(bin, 'gh'), 0o755);
const REPO = 'owner/sera';
const STEP = (sha) => `Publish rider-app preview update (main@${sha})`;
const runsOf = (...ids) => JSON.stringify({ total_count: ids.length, workflow_runs: ids.map((id) => ({ id, head_branch: 'main', display_title: MARKER })) });
const stepsOf = (...steps) => JSON.stringify({ jobs: [{ name: 'publish-preview', steps: steps.map(([name, conclusion]) => ({ name, conclusion })) }] });
const published = (sha) => stepsOf(['Decide what may ship (main\'s newest commit, green in ci)', 'success'], [STEP(sha), 'success']);
const publish = (answers, inputs = INPUTS) => {
  rmSync(ghLog, { force: true });
  const env = { PATH: `${bin}:${process.env.PATH}`, HOME: process.env.HOME ?? work, WATCH_MAIN: 'main', WATCH_PUBLISH: 'expo-preview.yml', GITHUB_REPOSITORY: REPO };
  for (const [k, v] of Object.entries(answers)) env[`GH_STUB_${k}`] = v;
  return new Promise((done) => {
    const child = spawn('bash', [script, 'rider-app', '', ...inputs], { cwd: repo, env });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('close', (exit) => done({ exit, out }));
  });
};

await expect("the app's newest publish is main's newest → green", publish({ RUNS: runsOf(901, 900), STEPS_901: published(tip) }), 0, 'OK: live runs main');
const asked = existsSync(ghLog) ? readFileSync(ghLog, 'utf8') : '';
if (!asked.includes(`repos/${REPO}/actions/workflows/expo-preview.yml/runs?branch=main&status=success`) || !asked.includes(`repos/${REPO}/actions/runs/901/jobs`)) {
  failures.push(`the app watch did not ask for the green runs of the publish on main, then the newest run's jobs — gh was asked: ${asked.trim() || '(nothing)'}`);
} else {
  console.log('  ok — the app watch asks for the green publish runs on main, then their jobs');
}
await expect('the newest publish is older, its inputs identical to main → green', publish({ RUNS: runsOf(901), STEPS_901: published(changed) }), 0, 'OK: live runs main');
await expect('the newest publish lags in its inputs → red', publish({ RUNS: runsOf(901), STEPS_901: published(before) }), 1, 'a publish is owed');
await expect('a newer run skipped its publish (no token), the publish before it lags → red',
  publish({ RUNS: runsOf(902, 901), STEPS_902: stepsOf([STEP(tip), 'skipped']), STEPS_901: published(before) }), 1, 'a publish is owed');
await expect('no run on main published the app → red',
  publish({ RUNS: runsOf(902), STEPS_902: stepsOf([STEP(tip), 'skipped']) }), 1, 'no publish of the app');
await expect('no green publish run on main at all → red', publish({ RUNS: runsOf() }), 1, 'no publish of the app');
await expect('a publish step that names no commit → red',
  publish({ RUNS: runsOf(901), STEPS_901: stepsOf([STEP('not a sha; echo hi'), 'success']) }), 1, 'no publish of the app');
await expect('a publish step naming a commit that is not here → red',
  publish({ RUNS: runsOf(901), STEPS_901: published('0123456789abcdef0123456789abcdef01234567') }), 1, 'not a commit of this repository');
await expect('the run list unreadable → red', publish({}), 1, 'could not read');
await expect("a run's jobs unreadable → red", publish({ RUNS: runsOf(901) }), 1, 'could not read');

server.close();
rmSync(work, { recursive: true, force: true });
if (failures.length > 0) {
  console.error(`live-watch-proof FAILED — ${failures.length} case(s):`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log('live-watch-proof OK — green only when live and main have no difference in what the service is built from; every other case red; no live body printed');
