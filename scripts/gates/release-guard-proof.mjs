#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * PROOF of scripts/release-guard.sh — the first step of every service release.
 *
 * The step itself only ever runs on GitHub. This drives the REAL script against
 * a local git repository standing in for the remote, with a `gh` stand-in on
 * PATH. Bounds of the stand-in, stated so nothing more is claimed: it does not
 * model GitHub's API; it answers the three questions the script asks (how many
 * green ci runs on this commit, the newest finished run's conclusion, the open
 * pull requests' « repository sha » lines) from fixed values per case, fails
 * like an unreachable API when a value is unset, and records what it was asked.
 *
 * allowed — main's newest commit, green; an open pull request's head from this
 *           repository that contains main's newest commit, green (main's
 *           newest commit fetched first when the checkout lacks it);
 * refused — no green run; the newest finished run red (an older one green);
 *           a commit that is neither main's newest nor an open PR's head; a
 *           fork's PR head; a PR head that does not contain main's newest
 *           commit; a shallow checkout; ci, the newest run, the PR list or
 *           main unreadable.
 *
 * The REWIND (`release-guard.sh rewind`, the data rewinds' first step) opens
 * on main's newest commit when ci has a green PUSH run on it — a red scheduled
 * or dispatched run on that same commit does not lock it; no green push run,
 * any other commit, or an unreadable answer refuses.
 *
 * Every case runs inside a clone of the stand-in remote, as the release job
 * runs inside its checkout.
 * Exit 0 when every case answers as it must, 1 otherwise, 2 when the proof
 * could not set itself up.
 */
const REPO = process.env.PROOF_REPOSITORY ?? 'beurni2/sera';
const script = resolve('scripts/release-guard.sh');
if (!existsSync(script)) {
  console.error(`release-guard-proof FAILED — ${script} does not exist: nothing stops a release from any commit`);
  process.exit(1);
}
const work = mkdtempSync(join(tmpdir(), 'release-guard-'));
const git = (args, cwd) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) {
    console.error(`release-guard-proof ERROR — git ${args.join(' ')}: ${r.stderr}`);
    rmSync(work, { recursive: true, force: true });
    process.exit(2);
  }
  return r.stdout.trim();
};

const remote = join(work, 'remote');
git(['init', '-q', '-b', 'main', remote]);
const ident = ['-c', 'user.name=proof', '-c', 'user.email=proof@example.invalid'];
git([...ident, 'commit', '-q', '--allow-empty', '-m', 'tip'], remote);
const tip = git(['rev-parse', 'HEAD'], remote);
git(['checkout', '-q', '-b', 'feature'], remote);
git([...ident, 'commit', '-q', '--allow-empty', '-m', 'pull request head'], remote);
const prHead = git(['rev-parse', 'HEAD'], remote);
git([...ident, 'commit', '-q', '--allow-empty', '-m', 'unshared'], remote);
const stray = git(['rev-parse', 'HEAD'], remote);
git(['checkout', '-q', 'main'], remote);

/** The same history, where main has moved on past the pull request's branch point. */
const avance = join(work, 'avance');
git(['clone', '-q', remote, avance]);
git(['checkout', '-q', '-B', 'main', 'origin/main'], avance);
git(['branch', '-q', '-f', 'feature', 'origin/feature'], avance);
git([...ident, 'commit', '-q', '--allow-empty', '-m', 'main moved on'], avance);
const tip2 = git(['rev-parse', 'HEAD'], avance);

/** A checkout of `from` like the release job's: whole history unless told otherwise. */
const checkout = (from, opts = []) => {
  const d = mkdtempSync(join(work, 'checkout-'));
  git(['clone', '-q', ...opts, from, d]);
  return d;
};
const plein = checkout(remote);
const pleinAvance = checkout(avance);

const bin = join(work, 'bin');
mkdirSync(bin);
const argsLog = join(work, 'gh-args');
writeFileSync(
  join(bin, 'gh'),
  `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "${argsLog}"
case "$*" in
  *event=push*status=success*) v="\${GH_STUB_PUSH_GREEN-__unset__}" ;;
  *status=success*)   v="\${GH_STUB_GREEN-__unset__}" ;;
  *status=completed*) v="\${GH_STUB_NEWEST-__unset__}" ;;
  *pulls*)            v="\${GH_STUB_PRS-__unset__}" ;;
  *)                  v="__unset__" ;;
esac
if [ "$v" = "__unset__" ]; then echo "gh stand-in: no answer" >&2; exit 1; fi
printf '%s\\n' "$v"
`,
);
chmodSync(join(bin, 'gh'), 0o755);

const run = (sha, answers, remoteUrl = remote, cwd = plein, args = []) => {
  rmSync(argsLog, { force: true });
  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: process.env.HOME ?? work,
    GITHUB_SHA: sha,
    GITHUB_REPOSITORY: REPO,
    GH_TOKEN: 'test-token-not-real',
    DEPLOY_REMOTE: remoteUrl,
  };
  for (const [k, v] of Object.entries(answers)) env[`GH_STUB_${k}`] = v;
  return spawnSync('bash', [script, ...args], { encoding: 'utf8', env, cwd });
};

const failures = [];
const expect = (name, r, code, needle) => {
  const out = `${r.stdout}${r.stderr}`;
  if (r.status !== code || !out.includes(needle)) {
    failures.push(`${name}: wanted exit ${code} with « ${needle} », got exit ${r.status}: ${out.trim()}`);
  } else {
    console.log(`  ok — ${name} (exit ${code})`);
  }
};

const green = { GREEN: '1', NEWEST: 'success' };
const prs = (...lines) => lines.join('\n');

const allowed = run(tip, green);
expect("main's newest commit, ci green → allowed", allowed, 0, "main's newest commit");
const asked = existsSync(argsLog) ? readFileSync(argsLog, 'utf8') : '';
const base = `repos/${REPO}/actions/workflows/ci.yml/runs?head_sha=${tip}`;
if (!asked.includes(`${base}&status=success`) || !asked.includes(`${base}&status=completed`)) {
  failures.push(`the ci questions were not about this commit's ci runs — gh was asked: ${asked.trim() || '(nothing)'}`);
} else {
  console.log('  ok — both ci questions name this commit and the ci workflow (successful runs; newest finished run)');
}

expect("an open PR's head from this repository, ci green → allowed",
  run(prHead, { ...green, PRS: prs(`someone/fork ${stray}`, `${REPO} ${prHead}`) }), 0, 'head of an open pull request');
expect('no green ci run on the commit → refused', run(tip, { GREEN: '0', NEWEST: 'failure' }), 1, 'ci has not passed');
expect('newest finished ci run red, an older one green → refused', run(tip, { GREEN: '1', NEWEST: 'failure' }), 1, "newest finished run on");
expect('newest finished ci run cancelled → refused', run(prHead, { GREEN: '1', NEWEST: 'cancelled', PRS: prs(`${REPO} ${prHead}`) }), 1, "newest finished run on");
expect("a commit that is neither main's newest nor an open PR's head → refused",
  run(stray, { ...green, PRS: prs(`${REPO} ${prHead}`) }), 1, 'neither main');
expect("a fork's PR head → refused", run(stray, { ...green, PRS: prs(`someone/fork ${stray}`) }), 1, 'neither main');
expect("ci's answer unreadable → refused", run(tip, { GREEN: 'not-a-number', NEWEST: 'success' }), 1, "could not read ci's result");
expect("the newest run unreadable → refused", run(tip, { GREEN: '1' }), 1, "could not read ci's newest");
expect('the open pull requests unreadable → refused', run(prHead, green), 1, 'could not read the open pull requests');
expect('main unreadable → refused', run(tip, green, join(work, 'no-such-remote')), 1, "could not read main's newest commit");

// A pull request's head is released only when it CONTAINS main's newest commit.
expect("an open PR's head that does not contain main's newest commit → refused",
  run(prHead, { ...green, PRS: prs(`${REPO} ${prHead}`) }, avance, pleinAvance), 1, "does not contain main's newest commit");
expect('a shallow checkout → refused (the check needs the history)',
  run(prHead, { ...green, PRS: prs(`${REPO} ${prHead}`) }, remote, checkout(`file://${remote}`, ['--depth', '1', '--branch', 'feature'])), 1, 'shallow');
expect("main's newest commit missing from the checkout → fetched, then the PR head that contains it is allowed",
  run(prHead, { ...green, PRS: prs(`${REPO} ${prHead}`) }, remote, checkout(remote, ['--single-branch', '--branch', 'feature'])), 0, 'head of an open pull request');
expect("main's newest commit itself, after main moved on → allowed",
  run(tip2, green, avance, pleinAvance), 0, "main's newest commit");

// The rewind: a green PUSH run on main's newest commit, whatever ran after it.
const rewind = (sha, answers, remoteUrl = remote, cwd = plein) => run(sha, answers, remoteUrl, cwd, ['rewind']);
const rouvert = rewind(tip, { PUSH_GREEN: '1', GREEN: '1', NEWEST: 'failure' });
expect("rewind: main's newest commit with a green push run, a red scheduled run newest → allowed", rouvert, 0, 'green push run');
const demande = existsSync(argsLog) ? readFileSync(argsLog, 'utf8') : '';
if (!demande.includes(`${base}&event=push&status=success`) || demande.includes('status=completed')) {
  failures.push(`the rewind's question was not « a green push run of ci on this commit », or it still asked for the newest run of any kind — gh was asked: ${demande.trim() || '(nothing)'}`);
} else {
  console.log("  ok — the rewind asks only for green push runs of ci on this commit, never the newest run of any kind");
}
expect('rewind: green only on a scheduled or dispatched run, no green push run → refused',
  rewind(tip, { PUSH_GREEN: '0', GREEN: '1', NEWEST: 'success' }), 1, 'no green push run');
expect("rewind: an open PR's head, green → refused (main's newest commit only)",
  rewind(prHead, { PUSH_GREEN: '1', ...green, PRS: prs(`${REPO} ${prHead}`) }), 1, "only main's newest commit");
expect("rewind: main's older commit after main moved on → refused",
  rewind(tip, { PUSH_GREEN: '1', ...green }, avance, pleinAvance), 1, "only main's newest commit");
expect("rewind: the push answer unreadable → refused", rewind(tip, { GREEN: '1', NEWEST: 'success' }), 1, 'could not read');
expect('the ordinary release keeps its rule: a red newest run on main\'s newest commit still refuses it',
  run(tip, { PUSH_GREEN: '1', GREEN: '1', NEWEST: 'failure' }), 1, 'newest finished run on');

rmSync(work, { recursive: true, force: true });
if (failures.length > 0) {
  console.error(`release-guard-proof FAILED — ${failures.length} case(s):`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
console.log("release-guard-proof OK — only a green commit that is main's newest, or an open pull request's head containing it, is allowed; the rewind opens only on main's newest commit with a green push run; every other case is refused");
