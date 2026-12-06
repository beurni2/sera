#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * PROOF of scripts/watch-age.sh — « when did the board and this watch last pass? »
 *
 * Drives the REAL script with a stand-in `gh` first on PATH. Bounds of the
 * stand-in: it answers `gh api …/actions/workflows/<file>/runs…` with the run
 * list each case sets, applies the `--jq` filter with the real jq, and fails
 * when a case says GitHub did not answer. It does not model paging, rate
 * limits or GitHub's own filters (the script asks for none).
 *
 * green — the newest SUCCESSFUL run is the one named, even when newer runs
 *         failed or are still running; its age is printed in whole hours;
 * none  — no successful run, or GitHub not answering, prints « no pass on
 *         record » and still exits 0 (the step reports, it never fails);
 * never — anything but the label, the instant and the hours: a marker field
 *         in the run list must never be printed.
 * Exit 0 when every case answers as it must, 1 otherwise, 2 when the proof
 * could not set itself up.
 */
const script = resolve('scripts/watch-age.sh');
if (!existsSync(script)) {
  console.error(`watch-age-proof FAILED — ${script} does not exist`);
  process.exit(1);
}
if (spawnSync('jq', ['--version']).status !== 0) {
  console.error('watch-age-proof ERROR — jq is not installed (the stand-in applies the real filter)');
  process.exit(2);
}
const work = mkdtempSync(join(tmpdir(), 'watch-age-'));
const bin = join(work, 'bin');
mkdirSync(bin);
const MARKER = 'RUNS-MARKER-never-printed';
// The stand-in: the run list for the workflow named in the path, from a file per workflow.
writeFileSync(
  join(bin, 'gh'),
  `#!/usr/bin/env bash
set -u
path="$2"; jq_filter=""
shift 2
while [ $# -gt 0 ]; do case "$1" in --jq) jq_filter="$2"; shift 2;; *) shift;; esac; done
wf="\${path#*/actions/workflows/}"; wf="\${wf%%/*}"
f="${work}/runs-\${wf}.json"
[ -f "$f" ] || exit 1
jq -r "$jq_filter" "$f"
`,
);
chmodSync(join(bin, 'gh'), 0o755);

const NOW = Date.now();
const iso = (hoursAgo) => new Date(NOW - hoursAgo * 3_600_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
const runs = (file, list) => {
  const p = join(work, `runs-${file}.json`);
  if (list === null) { rmSync(p, { force: true }); return; }
  writeFileSync(p, JSON.stringify({ total_count: list.length, workflow_runs: list.map((r) => ({ ...r, marker: MARKER })) }));
};
const run = () => {
  const r = spawnSync('bash', [script, 'live-watch.yml'], {
    encoding: 'utf8',
    env: { PATH: `${bin}:${process.env.PATH}`, GITHUB_REPOSITORY: 'owner/repo', GH_TOKEN: 'test-stand-in' },
  });
  return { exit: r.status, out: `${r.stdout}${r.stderr}` };
};

const failures = [];
const expect = (name, exit, needles) => {
  const r = run();
  const missing = needles.filter((n) => !r.out.includes(n));
  if (r.exit !== exit || missing.length > 0) failures.push(`${name}: wanted exit ${exit} with ${needles.map((n) => `« ${n} »`).join(' ')}, got exit ${r.exit}: ${r.out.trim()}`);
  else if (r.out.includes(MARKER)) failures.push(`${name}: the output carries the run list: ${r.out.trim()}`);
  else console.log(`  ok — ${name} (exit ${exit})`);
};

runs('ci.yml', [
  { conclusion: null, updated_at: iso(0.2) },
  { conclusion: 'failure', updated_at: iso(6) },
  { conclusion: 'success', updated_at: iso(27.5) },
  { conclusion: 'success', updated_at: iso(33) },
]);
runs('live-watch.yml', [{ conclusion: 'success', updated_at: iso(3.2) }]);
expect('the newest pass behind a failure and a run still going', 0, [
  `board (ci, on its schedule): last passed ${iso(27.5).replace('T', ' ')} (27 h ago)`,
  `this watch: last passed ${iso(3.2).replace('T', ' ')} (3 h ago)`,
]);

runs('ci.yml', [{ conclusion: 'failure', updated_at: iso(1) }, { conclusion: 'cancelled', updated_at: iso(7) }]);
expect('no pass among the runs → said plainly, never fails', 0, ['board (ci, on its schedule): no pass on record', 'this watch: last passed']);

runs('ci.yml', null);
runs('live-watch.yml', null);
expect('GitHub does not answer → said plainly, never fails', 0, ['board (ci, on its schedule): no pass on record', 'this watch: no pass on record']);

runs('ci.yml', [{ conclusion: 'success', updated_at: `${MARKER}` }]);
runs('live-watch.yml', [{ conclusion: 'success', updated_at: '2026-12-06T05:30:00Z; echo hi' }]);
expect('an instant that is not one is never printed', 0, ['board (ci, on its schedule): no pass on record', 'this watch: no pass on record']);

rmSync(work, { recursive: true, force: true });
if (failures.length > 0) {
  console.error(`watch-age-proof FAILED — ${failures.length} case(s):`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log('watch-age-proof OK — the newest pass is named with its age, a missing one is said plainly, the step never fails, nothing but names and times is printed');
