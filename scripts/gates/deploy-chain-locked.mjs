#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

/**
 * CI gate: deploy-chain-locked — THE RELEASE CHAIN STAYS LOCKED.
 *
 * Ported from Boutik+'s gate of the same name. The custody and logistics
 * Workers could go live from any branch before ci had run, with actions on
 * moving tags and the read token pasted into scripts; the rider app published
 * on every push while ci was still running, and from any branch; every
 * custody release rewrote the delivery key on the live Worker; nothing could
 * roll a service back; the board only ran when someone pushed. Each was fixed
 * by hand; this gate is what stops them coming back one edit at a time.
 *
 * Over every workflow file it refuses:
 *   1. a `uses:` that is not pinned to a full 40-hex commit SHA;
 *   2. any `npx` call — every tool the workflows run comes from the lockfile;
 *   3. a workflow with no top-level `permissions:` block;
 *   4. a `${{ secrets.… }}` written inside a `run:` script — a secret reaches
 *      a shell only through that step's `env:`, never pasted into its text;
 *   5. a workflow that holds CLOUDFLARE_API_TOKEN with a job whose first `run:`
 *      step is not `bash scripts/release-guard.sh` — except an app publish (rule 7, which starts with
 *      its own decision), the one rollback workflow (rule 8) and the data
 *      rewinds (rule 14), by name; and an unnamed workflow that publishes an
 *      app (EXPO_TOKEN, a Pages upload): every publish is one of the files rule 7 names.
 *      Every such job (and every service release and rewind) OPENS with its
 *      guard: at most one pinned actions/checkout first, holding only name,
 *      uses and with (with: only fetch-depth and persist-credentials — a ref,
 *      a repository, a path or an env: would check out other code than the
 *      commit released), then the guard step itself, holding only name, env
 *      (GH_TOKEN: ${{ github.token }} alone) and run, never an `if:` or a
 *      `continue-on-error:` that would let the job go on past a refusal; its
 *      run: one inline line that no more-indented line continues (the runner
 *      would run « guard || true »), so it is read whole; neither its
 *      workflow nor its job sets `defaults:`, whose shell or folder would run
 *      the guard otherwise than as written; the `env:` of its workflow and of
 *      its job holds only GH_TOKEN and keys named EXPO_PUBLIC_[A-Z0-9_]+, each
 *      on its own line (a flow map `{…}` or an expression is refused), since
 *      every other key — BASH_ENV, ENV, PATH, DEPLOY_REMOTE, GITHUB_*,
 *      RUNNER_*, any — is in the guard's shell before it runs; and the job
 *      runs in no `container:`, whose image's shell and env would reach the guard;
 * And the release rules on the files this repository names:
 *   6. SERVICE RELEASES (custody-deploy, logistics-deploy): the guard opening every job,
 *      `environment: production` on every job, `actions: read` in the
 *      permissions (and `pull-requests: read`), never `cancel-in-progress: true`;
 *   7. APP PUBLISHES (expo-preview): started by a finished `ci` run on
 *      main (`workflow_run`, types completed, branches main) or a dispatch,
 *      never by a push; the job runs only when that run concluded success
 *      and was a push run, or when dispatched on main — all three read in
 *      that job's own `if:`; its first `run:` step `bash scripts/publish-decision.sh`;
 *      everything that publishes obeys it (Expo: the step holding EXPO_TOKEN
 *      and every later one run only on the decision's yes, directly or through
 *      a token check that requires it; a site: every job but `decide` needs it
 *      and runs only on its yes); concurrency only on the publishing jobs,
 *      one group each, never cancelling — never for the whole workflow;
 *   8. ROLLBACK (rollback.yml): dispatch only, on main only,
 *      `environment: production` on every job, and it never builds,
 *      bundles or uploads code — it only points the service back at a
 *      version Cloudflare already holds. For each tool this gate names, what
 *      the rollback may run is NAMED and the rest refused (CONFIG.rollback):
 *      only the actions checkout, pnpm/action-setup and setup-node; wrangler
 *      only as `pnpm exec wrangler` versions list, versions view, deployments
 *      list or versions secret list; pnpm only `install --frozen-lockfile` or
 *      `exec wrangler`; node only `-e` or the decide script; curl only a read,
 *      or a POST (`-X POST` or `--data-binary`) to "$URL" or "$URL?force=true",
 *      with only the options it names, each its own word (no -T, -F, -d,
 *      --json, no other method, and a glued -XDELETE is an option it does not
 *      name), on one line; gh only `gh api` reads (GET, with only -H, -q/--jq
 *      and --paginate: no -f, -F, --field, --raw-field, --input, no other
 *      method), on one line; URL only the deployments address and API only
 *      Cloudflare's. ITS LIMIT: a command this gate does not name (wget,
 *      python, a script the step runs) is not read in the rollback at all;
 *      review holds it;
 *   9. the custody release writes the delivery key (SHOP_PROGRESS_SECRET) onto
 *      the live Worker only when the person dispatching asks for it — a
 *      boolean input, default false — never on every run;
 *  10. ci.yml re-runs the board on a `schedule:` three times a day (05:00,
 *      11:00 and 17:00 UTC), not only on a push; and the live watch
 *      (CONFIG.watch) runs half an hour after each of those runs, its first
 *      step printing how long ago the board and the watch last passed
 *      (scripts/watch-age.sh) — GitHub runs schedules late or not at all —
 *      and a step that asks, for each app publish, whether the commit its
 *      newest publish named is still main's (WATCH_PUBLISH: <publish>,
 *      `bash scripts/live-watch.sh`): an app has no /health to ask.
 * And over every workflow file again:
 *  11. KEYS STAY IN THEIR BOX: a job reads a secret only inside an
 *      environment that holds it. With no `environment:` (and anywhere outside
 *      a job) only the names in CONFIG.keyBoxes.none; in an environment, those
 *      plus that environment's own list (`*` holds any). Every `${{ }}` and
 *      every bare `if:` is read, in any letter case, over several lines, and
 *      inside a block's own comments. An environment this gate does not name
 *      is refused, and so are `toJSON(secrets)`, `secrets[…]` and
 *      `secrets: inherit`, which hand keys over unnamed, a YAML anchor or
 *      alias, and a jobs block in any form but each job id bare at two spaces;
 *  12. `pages: write`, `id-token: write` and `write-all` never in the
 *      top-level `permissions:` — only in the one job that uploads;
 *  13. a dispatch input named in CONFIG.hiddenInputs is never written inside
 *      `${{ }}`, by name or by index, nor — where the file declares it —
 *      inside the whole `inputs`, `github.event` or `github`: the runner
 *      prints a step's env in its log, so the step reads it from the event
 *      file and masks it first.
 *  14. DATA REWINDS (CONFIG.rewinds): every job opens with
 *      `bash scripts/release-guard.sh rewind` (main's newest commit, with a
 *      green ci push run on it); no other workflow runs the rewind guard;
 *  15. ONE QUEUE PER SERVICE (CONFIG.queues): a service's release, the
 *      rollback and the data rewind wait in the same top-level concurrency
 *      group, `release-<service>`, never cancelling; where the group names a
 *      dispatch input, that input is a choice of exactly the services.
 *  16. PAST A REFUSAL, ONLY READS AND TAKING A KEY OFF: in a job that opens
 *      with its guard, a step whose text names a status function — always(),
 *      failure(), cancelled() or success(), any letter case, anywhere in the
 *      step — can run even when the guard refused (`!success()`,
 *      `success() || true`), unless its if: is exactly success(), or
 *      success() && X with X naming none and holding no ||; an if: naming
 *      none is left as it is (GitHub adds success()). Such a step uses no action;
 *      wrangler only as `pnpm exec wrangler` secret list, versions secret
 *      list or secret delete; pnpm only to run that wrangler; none of the
 *      words in PAST_REFUSAL.words (a shell, node, a package runner, cf,
 *      curl, wget, gh, source, eval), no `./…` and no script file. Its limit
 *      is rule 8's: a command it does not name is not read there.
 * And the deploy tool: the custody and logistics manifests pin wrangler to
 * one exact version, the same in both (the workflows call it from the lock file).
 * Scanning `.github/workflows` (the default), every file rules 6–10 name must
 * exist. A fixture folder or file is scanned for what it holds.
 *
 * WHAT IT DOES NOT READ, stated so green is never read as more: inside a
 * `run:` script it reads only the words it names (wrangler, pnpm, node,
 * curl, gh, npx, the guards, URL and API, and past a refusal the words of
 * rule 16). It does not follow `git config`, `trap`, npm, a shell script a
 * step runs, the code inside `node -e`, a curl or gh setting file a step
 * writes, the value of a key rule 5 allows in an env: above a guard, the env:
 * of a job or workflow that opens with no guard (an app publish, the
 * rollback, ci), or the runner a job runs on. Those stay with review.
 *
 * Usage: deploy-chain-locked.mjs [workflowsDirOrFile]   (default .github/workflows)
 */
const CONFIG = {
  "guard": "bash scripts/release-guard.sh",
  "services": [
    "custody-deploy.yml",
    "logistics-deploy.yml"
  ],
  "rewinds": [
    "restauration.yml",
    "remise-a-zero.yml"
  ],
  "rewindGuard": "bash scripts/release-guard.sh rewind",
  "queues": {
    "custody-deploy.yml": "release-custody-service",
    "logistics-deploy.yml": "release-logistics-service",
    "rollback.yml": "release-${{ inputs.service }}",
    "restauration.yml": "release-${{ inputs.worker }}"
  },
  "rollback": {
    "uses": [
      "actions/checkout",
      "pnpm/action-setup",
      "actions/setup-node"
    ],
    "wrangler": [
      "versions list",
      "versions view",
      "deployments list",
      "versions secret list"
    ],
    "pnpm": [
      "install --frozen-lockfile",
      "exec wrangler"
    ],
    "node": [
      "-e",
      "\"$ROOT/scripts/rollback/decide.mjs\""
    ],
    "api": "https://api.cloudflare.com/client/v4",
    "switchUrl": "\"$API/accounts/$ACCOUNT/workers/scripts/$SERVICE/deployments\"",
    "switchTargets": [
      "\"$URL\"",
      "\"$URL?force=true\""
    ]
  },
  "publishes": [
    "expo-preview.yml"
  ],
  "servicePermissions": [
    "contents",
    "actions",
    "pull-requests"
  ],
  "requireEnvironment": true,
  "npxAllowed": {},
  "keyWrite": {
    "file": "custody-deploy.yml",
    "secret": "SHOP_PROGRESS_SECRET",
    "input": "write_shop_progress_secret"
  },
  "ciSchedule": true,
  "watch": "live-watch.yml",
  "pins": [
    [
      "services/custody-service/package.json",
      "wrangler"
    ],
    [
      "services/logistics-service/package.json",
      "wrangler"
    ],
    [
      "apps/rider-app/package.json",
      "eas-cli"
    ]
  ],
  "keyBoxes": {
    "none": [
      "PLATFORM_CONTRACTS_READ_TOKEN",
      "GITHUB_TOKEN",
      "EXPO_PUBLIC_*"
    ],
    "publication": [
      "EXPO_TOKEN",
      "MEDIA_WRITE_KEY"
    ],
    "production": [
      "*"
    ]
  },
  "hiddenInputs": []
};

const arg = process.argv[2];
const dir = arg ?? '.github/workflows';
const repoMode = arg === undefined;
let files;
try {
  files = statSync(dir).isDirectory()
    ? readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).map((f) => join(dir, f))
    : [dir];
} catch (err) {
  console.error(`deploy-chain-locked ERROR — cannot read ${dir}: ${String(err)}`);
  process.exit(2);
}
if (files.length === 0) {
  console.error(`deploy-chain-locked ERROR — no workflow file under ${dir}; refusing to pass on silence`);
  process.exit(2);
}

const refused = [];
const strip = (line) => line.replace(/(^|\s)#.*$/, '');
const indentOf = (line) => line.search(/\S/);

/**
 * What GitHub reads on each line. A full-line comment outside a block is
 * nothing; a value loses its trailing comment only where the `#` stands
 * outside quotes; a block's lines (`run: |`, `script: |`) are kept whole,
 * because GitHub fills every `${{ }}` in them, shell comments included.
 */
function evaluated(raw) {
  const out = [];
  let block = -1;
  for (const line of raw) {
    const ind = indentOf(line);
    if (block >= 0 && (line.trim() === '' || ind > block)) { out.push({ text: line, inBlock: true }); continue; }
    block = -1;
    if (line.trim().startsWith('#')) { out.push({ text: '', inBlock: false }); continue; }
    let quote = null;
    let cut = line.length;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (quote === '"') { if (c === '\\') i++; else if (c === '"') quote = null; continue; }
      if (quote === "'") { if (c === "'") quote = null; continue; }
      if ((c === '"' || c === "'") && (i === 0 || /[\s:[{,-]/.test(line[i - 1]))) { quote = c; continue; }
      if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) { cut = i; break; }
    }
    const text = line.slice(0, cut);
    out.push({ text, inBlock: false });
    if (/^\s*(?:-\s+)?(?:[^\s#'"][^#]*?:\s+)?[|>][-+]?[1-9]?[-+]?\s*$/.test(text)) block = ind;
  }
  return out;
}

/** Every `${{ }}` in a span of evaluated lines, with the line it starts on;
 *  and every bare `if:`, which GitHub reads as an expression too. */
function expressionsOf(ev, from, to) {
  const out = [];
  const text = ev.slice(from, to).map((l) => l.text).join('\n');
  for (const m of text.matchAll(/\$\{\{([\s\S]*?)\}\}/g)) {
    out.push({ body: m[1], line: from + text.slice(0, m.index).split('\n').length });
  }
  for (let i = from; i < to; i++) {
    const m = ev[i].text.match(/^\s*(?:-\s+)?if:\s*(.+)$/);
    if (m && !m[1].includes('${{')) out.push({ body: m[1], line: i + 1 });
  }
  return out;
}

/** The keys an expression names (names are not case-sensitive), and whether
 *  it reaches `secrets` any other way (`secrets.*`, `secrets[…]`, whole). */
function keysIn(body) {
  const names = [];
  let unnamed = false;
  for (const m of body.matchAll(/\bsecrets\b(\s*\.\s*([A-Za-z_][A-Za-z0-9_]*))?/gi)) {
    if (m[2] === undefined) unnamed = true;
    else names.push(m[2].toUpperCase());
  }
  return { names, unnamed };
}

/** Lines of a top-level key's block (e.g. `on:`), comments stripped. */
function topBlock(lines, key) {
  const start = lines.findIndex((l) => new RegExp(`^${key}:`).test(l));
  if (start < 0) return null;
  const out = [strip(lines[start])];
  for (const l of lines.slice(start + 1)) {
    if (l.trim() !== '' && indentOf(l) === 0 && !l.startsWith('#')) break;
    out.push(strip(l));
  }
  return out;
}

/** The jobs: name and lines (comments stripped) of each. */
function jobsOf(lines) {
  const block = topBlock(lines, 'jobs') ?? [];
  const jobs = [];
  for (const l of block.slice(1)) {
    const m = l.match(/^ {2}([\w-]+):\s*$/);
    if (m) jobs.push({ name: m[1], lines: [] });
    else if (jobs.length > 0) jobs[jobs.length - 1].lines.push(l);
  }
  return jobs;
}

/** The steps of a job: each the lines of one `- ` item under `steps:`. */
function stepsOf(job) {
  const at = job.lines.findIndex((l) => /^\s+steps:\s*$/.test(l));
  if (at < 0) return [];
  const steps = [];
  let item = -1;
  for (const l of job.lines.slice(at + 1)) {
    if (l.trim() === '') { if (steps.length) steps[steps.length - 1].push(l); continue; }
    const ind = indentOf(l);
    if (item < 0 && /^\s*- /.test(l)) item = ind;
    if (ind < item) break;
    if (ind === item && /^\s*- /.test(l)) steps.push([l]);
    else if (steps.length) steps[steps.length - 1].push(l);
  }
  return steps;
}

/** The first `run:` command of a job (the first line of a block). */
function firstRunOf(job) {
  for (const [i, l] of job.lines.entries()) {
    const m = l.match(/^\s*(?:-\s+)?run:\s*(.*)$/);
    if (!m) continue;
    const v = m[1].trim();
    if (/^[|>][-+]?$/.test(v)) return job.lines.slice(i + 1).find((x) => x.trim() !== '')?.trim() ?? '';
    return v;
  }
  return null;
}

/** A job's own key (`    if:`, `    needs:`), value and block. */
function jobBlock(job, key) {
  const at = job.lines.findIndex((l) => new RegExp(`^ {4}${key}:`).test(l));
  if (at < 0) return null;
  const out = [job.lines[at]];
  for (const l of job.lines.slice(at + 1)) {
    if (l.trim() !== '' && indentOf(l) <= 4) break;
    out.push(l);
  }
  return out;
}
const jobKey = (job, key) => jobBlock(job, key)?.[0].replace(new RegExp(`^ {4}${key}:`), '').trim() ?? null;
function needsOf(job) {
  const block = jobBlock(job, 'needs');
  if (block === null) return [];
  const v = block[0].replace(/^ {4}needs:/, '').trim();
  if (v !== '') return v.replace(/^\[|\]$/g, '').split(',').map((s) => s.trim()).filter(Boolean);
  return block.slice(1).map((l) => l.match(/^\s+-\s+(\S+)/)?.[1]).filter(Boolean);
}

/** A step's own key (`if`, `id`, `name`), never one nested under env:/with:. */
function stepKey(step, key) {
  const item = indentOf(step[0]);
  const first = step[0].match(new RegExp(`^\\s*-\\s+${key}:\\s*(.*)$`));
  if (first) return first[1].trim();
  for (const l of step.slice(1)) {
    if (indentOf(l) !== item + 2) continue;
    const m = l.match(new RegExp(`^\\s*${key}:\\s*(.*)$`));
    if (m) return m[1].trim();
  }
  return null;
}
/** An `if:` expression without its optional `${{ }}`. */
const bare = (expr) => (expr ?? '').trim().replace(/^\$\{\{\s*([\s\S]*?)\s*\}\}$/, '$1').trim();

const hasLine = (block, re) => (block ?? []).some((l) => re.test(l));
const has = (lines, re) => lines.some((l) => re.test(strip(l)));
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** A step's own keys in order, each with its inline value and the lines under it. */
function fieldsOf(step) {
  const keyAt = step[0].match(/^(\s*-\s+)/)?.[1].length ?? -1;
  const out = [];
  step.forEach((l, n) => {
    if (l.trim() === '') return;
    const text = n === 0 ? ' '.repeat(keyAt) + l.slice(keyAt) : l;
    if (indentOf(text) === keyAt) {
      const m = text.match(/^\s*([^\s:]+):(?:\s+(.*))?$/);
      out.push({ key: m ? m[1] : text.trim(), value: (m?.[2] ?? '').trim(), under: [] });
    } else if (out.length > 0) out[out.length - 1].under.push(text.trim());
  });
  return out;
}

/**
 * Why a keyed job does not open with its guard, or null when it does. At most
 * one pinned actions/checkout comes first, holding only name, uses and with
 * (with: only fetch-depth and persist-credentials — any other input checks out
 * other code than the commit released); then the guard step itself: its run:
 * exactly the guard, only name, env and run, env only the job's own token, and
 * never an if: or continue-on-error:, which would let the job go on past a refusal.
 */
const CHECKOUT_WITH = ['fetch-depth', 'persist-credentials'];
function notGuardFirst(job, guard) {
  const steps = stepsOf(job);
  let n = 0;
  const first = steps[0] === undefined ? [] : fieldsOf(steps[0]);
  if (/^actions\/checkout@/.test(first.find((f) => f.key === 'uses')?.value ?? '')) {
    const other = first.filter((f) => !['name', 'uses', 'with'].includes(f.key)).map((f) => f.key);
    if (other.length > 0) return `its checkout carries ${other.join(', ')} (only name, uses and with)`;
    const w = first.find((f) => f.key === 'with');
    const bad = w === undefined ? [] : w.value !== '' ? [w.value] : w.under.filter((l) => !CHECKOUT_WITH.includes(l.split(':')[0].trim()));
    if (bad.length > 0) return `its checkout's with: holds ${bad.join(', ')} (only ${CHECKOUT_WITH.join(' and ')}: anything else checks out other code than the commit released)`;
    n = 1;
  }
  if (steps[n] === undefined) return 'it has no guard step';
  const f = fieldsOf(steps[n]);
  if (f.find((x) => x.key === 'run')?.value !== guard) return `step ${n + 1} is not the guard (\`run: ${guard}\`, first or right after one checkout)`;
  const more = f.find((x) => x.key === 'run').under;
  if (more.length > 0) return `its guard step's run: goes on past its line (the runner would run « ${[guard, ...more].join(' ')} »; the guard's run: is one line, read whole)`;
  if (f.some((x) => x.key === 'if')) return 'its guard step has an if: (the guard always runs)';
  if (f.some((x) => x.key === 'continue-on-error')) return 'its guard step has continue-on-error: (a refusal must stop the job)';
  const other = f.filter((x) => !['name', 'env', 'run'].includes(x.key)).map((x) => x.key);
  if (other.length > 0) return `its guard step carries ${other.join(', ')} (only name, env and run)`;
  const env = f.find((x) => x.key === 'env');
  if (env !== undefined && (env.value !== '' || env.under.length !== 1 || !/^GH_TOKEN:\s*\$\{\{\s*github\.token\s*\}\}$/.test(env.under[0]))) return 'its guard step\'s env: holds more than GH_TOKEN: ${{ github.token }}';
  return null;
}

/**
 * 16. Why a step that runs even when the guard refused does more than read or
 * take a key off, or null. The condition is looked for anywhere in the step,
 * so a quoted key, a block scalar or a one-line step is read the same.
 */
const PAST_REFUSAL = {
  wrangler: ['secret list', 'versions secret list', 'secret delete'],
  words: ['bash', 'sh', 'zsh', 'node', 'npm', 'npx', 'yarn', 'cf', 'curl', 'wget', 'gh', 'python', 'python3', 'source', 'eval'],
};
const STATUS = /(?<![\w-])(?:always|failure|cancelled|success)\s*\(\s*\)/i;
/** A step can run past a refused guard when its text names a status function,
 *  unless its if: is exactly success(), or success() && X with X naming none
 *  and holding no || (`!success()` and `success() || true` both run past it). */
function runsPastRefusal(step) {
  if (!STATUS.test(step.join('\n'))) return false;
  const cond = fieldsOf(step).find((f) => f.key.replace(/^['"]|['"]$/g, '') === 'if');
  if (cond === undefined) return true;
  const raw = /^[|>][-+]?[1-9]?[-+]?$/.test(cond.value) ? cond.under.join(' ') : cond.value;
  const m = bare(raw.trim().replace(/^(['"])([\s\S]*)\1$/, '$2')).match(/^success\s*\(\s*\)(?:\s*&&\s*([\s\S]+))?$/i);
  return m === null || (m[1] !== undefined && (STATUS.test(m[1]) || m[1].includes('||')));
}
function pastRefusalWhy(step) {
  const text = step.join('\n');
  if (!runsPastRefusal(step)) return null;
  if (/(?:^|[\s{,])['"]?uses['"]?\s*:/.test(text)) return 'uses an action, whose work this gate does not read';
  const after = (list, rest) => list.some((c) => new RegExp(`^\\s+${c.split(' ').map(esc).join('\\s+')}(?=$|[\\s;|&)>])`).test(rest));
  for (const line of step) {
    for (const m of line.matchAll(/(?<![\w-])wrangler(?![\w-])/g)) {
      if (!/pnpm\s+exec\s+$/.test(line.slice(0, m.index)) || !after(PAST_REFUSAL.wrangler, line.slice(m.index + m[0].length))) return `runs wrangler other than to list keys or take one off (only pnpm exec wrangler ${PAST_REFUSAL.wrangler.join(', ')})`;
    }
    for (const m of line.matchAll(/(?<![\w-])pnpm(?![\w-])/g)) {
      if (!/^\s+exec\s+wrangler(?![\w-])/.test(line.slice(m.index + m[0].length))) return 'runs pnpm other than to run that wrangler (only pnpm exec wrangler)';
    }
    const w = PAST_REFUSAL.words.find((x) => new RegExp(`(?<![\\w.-])${esc(x)}(?![\\w-])`).test(line));
    if (w !== undefined) return `runs ${w}, which this gate does not read past a refusal`;
    const file = line.match(/(?<![\w.])\.{1,2}\/\S*|[\w./$-]+\.(?:sh|bash|mjs|cjs|js|ts|py)(?![\w-])/);
    if (file !== null) return `runs a script file (${file[0]}), which this gate does not read`;
  }
  return null;
}

/**
 * 5. Why an env: above a guard (the whole workflow's, or its job's) holds more
 * than the job's token and the app's public addresses, or null. Every key set
 * there is in the guard's shell before its first line runs — BASH_ENV and ENV
 * run a file, PATH chooses its commands, DEPLOY_REMOTE names the remote main
 * is read from — so the keys allowed are named and every other one refused,
 * as is a block this gate cannot read key by key (a flow map, an expression).
 * `lines` are comment-stripped; `at` is the env: line.
 */
const ENV_KEYS = /^(?:GH_TOKEN|EXPO_PUBLIC_[A-Z0-9_]+)$/;
function envWhy(lines, at, where) {
  const ind = indentOf(lines[at]);
  const value = lines[at].slice(ind).replace(/^['"]?env['"]?\s*:/, '').trim();
  if (value !== '') return `writes ${where} as « ${value} » (each key on its own line under it, so each is read)`;
  let keyAt = -1;
  const other = [];
  for (const l of lines.slice(at + 1)) {
    if (l.trim() === '') continue;
    const i = indentOf(l);
    if (i <= ind) break;
    if (keyAt < 0) keyAt = i;
    if (i > keyAt) continue;
    const m = i < keyAt ? null : l.trim().match(/^(["']?)([^"':\s]+)\1\s*:(?:\s|$)/);
    if (m === null) return `writes ${where} in a form this gate cannot read (« ${l.trim()} »: each key on its own line)`;
    if (!ENV_KEYS.test(m[2])) other.push(m[2]);
  }
  if (other.length > 0) return `sets ${other.join(', ')} in ${where} (only GH_TOKEN and EXPO_PUBLIC_* there: any other key reaches the guard before its first line runs)`;
  return null;
}
/** The env: lines of a block whose own keys sit at its shallowest indent. */
function envLinesOf(lines) {
  const own = Math.min(...lines.filter((l) => l.trim() !== '').map(indentOf));
  return lines.flatMap((l, i) => (indentOf(l) === own && /^\s*['"]?env['"]?\s*:/.test(l) ? [i] : []));
}

/** Rules 5 and 16 for one job that opens with its guard: no defaults:, no
 *  env: but its token and public addresses, and past a refusal only reads
 *  and taking a key off. */
function guardedJobWhy(job) {
  const out = [];
  if (jobBlock(job, 'defaults') !== null) out.push('sets defaults: for its steps (a default shell or folder would run the guard otherwise than as written)');
  if (jobBlock(job, 'container') !== null) out.push('runs in a container: (its image\'s shell and its env, a BASH_ENV among them, would reach the guard)');
  for (const at of envLinesOf(job.lines)) {
    const why = envWhy(job.lines, at, 'its env:');
    if (why !== null) out.push(why);
  }
  for (const step of stepsOf(job)) {
    const why = pastRefusalWhy(step);
    if (why !== null) out.push(`step « ${stepKey(step, 'name') ?? step[0].trim()} » can run even when the guard refused (a status function in it, its if: not success() or success() && a condition naming none, with no ||) and ${why}`);
  }
  return out;
}

/** The options of a dispatch input of type choice, or null when it is not one. */
function choiceOf(on, input) {
  const lines = on ?? [];
  const at = lines.findIndex((l) => new RegExp(`^\\s+${esc(input)}:\\s*$`).test(l));
  if (at < 0) return null;
  const body = [];
  for (const l of lines.slice(at + 1)) {
    if (l.trim() !== '' && indentOf(l) <= indentOf(lines[at])) break;
    body.push(l);
  }
  const o = body.findIndex((l) => /^\s+options:\s*$/.test(l));
  if (!body.some((l) => /^\s+type:\s*choice\s*$/.test(l)) || o < 0) return null;
  const opts = [];
  for (const l of body.slice(o + 1)) {
    if (l.trim() === '') continue;
    const m = l.match(/^\s*-\s+(\S+)\s*$/);
    if (m === null) break;
    opts.push(m[1].replace(/^['"]|['"]$/g, ''));
  }
  return opts;
}

/** Every line a run: script holds (inline or block), with its line number. */
function runLinesOf(raw) {
  const out = [];
  let ind = -1;
  raw.forEach((line, i) => {
    if (ind >= 0) {
      if (line.trim() === '' || indentOf(line) > ind) { out.push({ at: i + 1, text: line }); return; }
      ind = -1;
    }
    const m = strip(line).match(/^(\s*)(?:-\s+)?run:\s*(.*)$/);
    if (m === null) return;
    if (/^[|>][-+]?$/.test(m[2].trim())) ind = m[1].length;
    else out.push({ at: i + 1, text: m[2] });
  });
  return out;
}

/** A command's words up to the end of the command, quotes kept; a redirect's
 *  number (`2>`) is not a word. */
function shellWords(s) {
  const words = [];
  let cur = '';
  let started = false;
  let q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q !== null) {
      cur += c;
      if (c === q) q = null;
      else if (c === '\\' && q === '"') cur += s[++i] ?? '';
      continue;
    }
    if (c === '"' || c === "'") { q = c; cur += c; started = true; continue; }
    if (/\s/.test(c)) { if (started) words.push(cur); cur = ''; started = false; continue; }
    if (/[)|;&<>]/.test(c)) {
      if (started && !((c === '>' || c === '<') && /^\d+$/.test(cur))) words.push(cur);
      return words;
    }
    cur += c;
    started = true;
  }
  if (started) words.push(cur);
  return words;
}

/** Why one curl in the rollback is not a read or the switch, or null. */
const CURL_ARGS = ['-m', '--max-time', '-o', '--output', '-w', '--write-out', '-H', '--header', '-X', '--request', '--data-binary'];
function curlWhy(rest, targets) {
  if (/\\\s*$/.test(rest)) return 'continues on the next line (one curl, one line, so all of it is read)';
  let method = null;
  let data = false;
  const named = [];
  const words = shellWords(rest);
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!w.startsWith('-')) { named.push(w); continue; }
    if (/^-[sSf]+$/.test(w) || ['--silent', '--show-error', '--fail'].includes(w)) continue;
    if (!CURL_ARGS.includes(w)) return `uses an option this gate does not allow (${w}: only ${['-s', '-S', '-f', ...CURL_ARGS].join(' ')})`;
    const v = words[++i];
    if (v === undefined) return `ends without the value of ${w}`;
    if (w === '-X' || w === '--request') method = v.replace(/^['"]|['"]$/g, '');
    if (w === '--data-binary') data = true;
  }
  if (method !== null && method !== 'POST') return `uses the method ${method} (only a read, or the switch's POST)`;
  if ((method === 'POST' || data) && (named.length !== 1 || !targets.includes(named[0]))) return `sends to ${named.join(' ') || 'nothing named'} (it sends only to ${targets.join(' or ')})`;
  return null;
}

/** Why one gh in the rollback is not a `gh api` read, or null. Each option is
 *  its own word, so a glued -XDELETE or -fname=x is an option it does not name. */
const GH_ARGS = ['-H', '--header', '-q', '--jq'];
function ghWhy(rest) {
  if (/\\\s*$/.test(rest)) return 'continues on the next line (one gh, one line, so all of it is read)';
  const words = shellWords(rest);
  if (words[0] !== 'api') return `runs gh ${words[0] ?? ''} (only a gh api read)`;
  for (let i = 1; i < words.length; i++) {
    const w = words[i];
    if (!w.startsWith('-') || w === '--paginate') continue;
    const v = words[++i];
    if (w === '-X' || w === '--method') {
      const method = (v ?? '').replace(/^['"]|['"]$/g, '');
      if (method !== 'GET') return `uses the method ${method || 'none'} (only GET)`;
      continue;
    }
    if (!GH_ARGS.includes(w)) return `uses an option this gate does not allow (${w}: only -X GET, --method GET, --paginate, ${GH_ARGS.join(' ')})`;
    if (v === undefined) return `ends without the value of ${w}`;
  }
  return null;
}

for (const file of files) {
  const name = basename(file);
  const raw = readFileSync(file, 'utf8').split('\n');
  const allowedNpx = CONFIG.npxAllowed[name] ?? [];
  let hasPermissions = false;
  let runIndent = -1; // >= 0 while inside a `run: |` block
  let holdsDeployToken = false;
  const actions = [];
  const npxOk = (text) => {
    const calls = text.match(/(^|[\s;|&(])npx\s+\S+/g) ?? [];
    return calls.every((c) => allowedNpx.includes(c.trim().replace(/^[;|&(]/, '').trim()));
  };
  raw.forEach((line, i) => {
    const at = `${file}:${i + 1}`;
    const code = strip(line);
    if (runIndent >= 0) {
      const indent = indentOf(line);
      if (line.trim() === '' || indent > runIndent) {
        if (/\$\{\{\s*secrets\s*[.[]/i.test(line)) refused.push(`${at} a secret is pasted into a run: script (pass it through env:)`);
        if (!npxOk(code)) refused.push(`${at} npx in a run: script (use the lockfile's tool)`);
        return;
      }
      runIndent = -1;
    }
    if (/^permissions:/.test(line)) hasPermissions = true;
    if (/CLOUDFLARE_API_TOKEN/.test(code)) holdsDeployToken = true;
    const uses = code.match(/^\s*(?:-\s+)?uses:\s*(\S+)/);
    if (uses) actions.push({ at, action: uses[1].split('@')[0] });
    if (uses && !/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/.test(uses[1])) {
      refused.push(`${at} action not pinned to a commit SHA: ${uses[1]}`);
    }
    const run = code.match(/^(\s*)(?:-\s+)?run:\s*(.*)$/);
    if (run) {
      const value = run[2].trim();
      if (/^[|>][-+]?$/.test(value)) {
        runIndent = run[1].length;
      } else {
        if (/\$\{\{\s*secrets\s*[.[]/i.test(value)) refused.push(`${at} a secret is pasted into a run: script (pass it through env:)`);
        if (!npxOk(value)) refused.push(`${at} npx in a run: script (use the lockfile's tool)`);
      }
    }
  });
  if (!hasPermissions) refused.push(`${file} has no top-level permissions: block`);

  const isService = CONFIG.services.includes(name);
  const isPublish = CONFIG.publishes.includes(name);
  const isRollback = name === 'rollback.yml';
  const isRewind = (CONFIG.rewinds ?? []).includes(name);
  const publishesApp = has(raw, /EXPO_TOKEN|actions\/deploy-pages@|pages deploy/);
  const on = topBlock(raw, 'on');
  const perms = topBlock(raw, 'permissions');
  const conc = topBlock(raw, 'concurrency');
  const jobs = jobsOf(raw);

  // A default shell or folder, or an env:, for the whole file reaches its guard too.
  if ((holdsDeployToken && !isPublish && !isRollback) || isService || isRewind) {
    if (topBlock(raw, 'defaults') !== null) refused.push(`${file} sets defaults: for its steps (a default shell or folder would run the guard otherwise than as written)`);
    const top = raw.map(strip);
    for (const at of top.flatMap((l, i) => (/^['"]?env['"]?\s*:/.test(l) ? [i] : []))) {
      const why = envWhy(top, at, 'its workflow-level env:');
      if (why !== null) refused.push(`${file} ${why}`);
    }
  }
  if (holdsDeployToken && !isPublish && !isRollback && !isService && !isRewind) {
    for (const job of jobs) {
      const first = firstRunOf(job);
      if (first !== CONFIG.guard) refused.push(`${file} job ${job.name} deploys but its first run: step is not \`${CONFIG.guard}\` (found: ${first ?? 'none'})`);
      const why = notGuardFirst(job, CONFIG.guard);
      if (why !== null) refused.push(`${file} job ${job.name} does not open with its guard: ${why}`);
      for (const w of guardedJobWhy(job)) refused.push(`${file} job ${job.name} ${w}`);
    }
  }
  // 14. A data rewind opens with the rewind guard, and only a rewind may run it.
  if (isRewind) {
    for (const job of jobs) {
      const first = firstRunOf(job);
      if (first !== CONFIG.rewindGuard) refused.push(`${file} job ${job.name} is a data rewind whose first run: step is not \`${CONFIG.rewindGuard}\` (found: ${first ?? 'none'})`);
      const why = notGuardFirst(job, CONFIG.rewindGuard);
      if (why !== null) refused.push(`${file} job ${job.name} does not open with its guard: ${why}`);
      for (const w of guardedJobWhy(job)) refused.push(`${file} job ${job.name} ${w}`);
    }
  } else if (CONFIG.rewindGuard && has(raw, new RegExp(`${esc(CONFIG.rewindGuard)}\\b`))) {
    refused.push(`${file} runs the rewind guard, which only the data rewinds (${CONFIG.rewinds.join(', ')}) may run`);
  }
  // 15. One queue per service: its release, its rollback and its rewind wait
  // in the same top-level group, one run at a time, never cancelling.
  const queue = CONFIG.queues?.[name];
  if (queue !== undefined) {
    const group = (conc ?? []).map((l) => l.match(/^\s+group:\s*(.*?)\s*$/)?.[1]).find((g) => g !== undefined);
    if (group !== queue || !hasLine(conc, /^\s+cancel-in-progress:\s*false\s*$/)) refused.push(`${file} does not wait in its service's one queue (top-level concurrency: group: ${queue}, cancel-in-progress: false; found: ${group ?? 'none'})`);
    const input = queue.match(/\$\{\{\s*inputs\.([\w-]+)\s*\}\}/)?.[1];
    if (input !== undefined) {
      const names = Object.values(CONFIG.queues).filter((g) => !g.includes('${{')).map((g) => g.replace(/^release-/, ''));
      const opts = choiceOf(on, input);
      if (opts === null || opts.length !== names.length || !names.every((x) => opts.includes(x))) refused.push(`${file} input ${input} is not a choice of exactly ${names.join(', ')} (its queue must be the one that service's release waits in)`);
    }
  }
  if (publishesApp && !isPublish && !isRollback && !isService) {
    refused.push(`${file} publishes an app but is not one of the app publishes this gate knows (${CONFIG.publishes.join(', ') || 'none'})`);
  }
  if (has(raw, /cancel-in-progress:\s*true/) && (isService || isPublish || isRollback || isRewind)) {
    refused.push(`${file} may cancel a release or publish in flight (cancel-in-progress: true)`);
  }

  if (isService) {
    for (const job of jobs) {
      const first = firstRunOf(job);
      if (first !== CONFIG.guard) refused.push(`${file} job ${job.name} is a service release whose first run: step is not \`${CONFIG.guard}\` (found: ${first ?? 'none'})`);
      const why = notGuardFirst(job, CONFIG.guard);
      if (why !== null) refused.push(`${file} job ${job.name} does not open with its guard: ${why}`);
      for (const w of guardedJobWhy(job)) refused.push(`${file} job ${job.name} ${w}`);
    }
    for (const need of CONFIG.servicePermissions) {
      if (!hasLine(perms, new RegExp(`^\\s+${need}:\\s*read\\s*$`))) refused.push(`${file} is a service release without \`${need}: read\` (its guard reads ci through the job's own token)`);
    }
    if (CONFIG.requireEnvironment) {
      for (const job of jobs) {
        if (!hasLine(job.lines, /^ {4}environment:\s*production\s*$/)) refused.push(`${file} job ${job.name} releases a service without \`environment: production\``);
      }
    }
  }

  if (isPublish) {
    if (!hasLine(on, /^ {2}workflow_run:\s*$/) || !hasLine(on, /^\s+workflows:\s*\[\s*ci\s*\]\s*$/) || !hasLine(on, /^\s+types:\s*\[\s*completed\s*\]\s*$/) || !hasLine(on, /^\s+branches:\s*\[\s*main\s*\]\s*$/)) {
      refused.push(`${file} is an app publish not started by a finished ci run on main (on: workflow_run: workflows: [ci], types: [completed], branches: [main])`);
    }
    if (hasLine(on, /^ {2}push:/)) refused.push(`${file} is an app publish started by a push, before ci has finished`);
    if (!hasLine(perms, /^\s+actions:\s*read\s*$/)) refused.push(`${file} is an app publish without \`actions: read\` (its decision reads ci through the job's own token)`);
    // A workflow-level group is joined when the run is created, before any
    // job's if: is read: a run whose jobs all skip would still take the one
    // waiting place and cancel the waiting good publish. Job-level groups are
    // joined only by a job that runs.
    if (conc !== null) refused.push(`${file} is an app publish with a workflow-level concurrency: group (a run that skips would still take the one waiting place); put it on the publishing jobs`);
    const decideJob = jobs.find((j) => j.name === 'decide');
    const entry = decideJob ?? jobs[0];
    if (entry === undefined) refused.push(`${file} is an app publish with no job`);
    else {
      const gate = bare(jobKey(entry, 'if'));
      if (!/github\.event\.workflow_run\.conclusion\s*==\s*'success'/.test(gate)) refused.push(`${file} is an app publish whose job ${entry.name} if: does not require the ci run to have succeeded (github.event.workflow_run.conclusion == 'success')`);
      if (!/github\.event\.workflow_run\.event\s*==\s*'push'/.test(gate)) refused.push(`${file} is an app publish whose job ${entry.name} if: does not require main's own push run (github.event.workflow_run.event == 'push')`);
      if (!/github\.ref\s*==\s*'refs\/heads\/main'/.test(gate)) refused.push(`${file} is an app publish whose job ${entry.name} if: does not hold a dispatch to main (github.ref == 'refs/heads/main')`);
      const first = firstRunOf(entry);
      if (first !== 'bash scripts/publish-decision.sh') refused.push(`${file} is an app publish whose job ${entry.name} first run: step is not \`bash scripts/publish-decision.sh\` (found: ${first ?? 'none'})`);
    }
    const publishing = decideJob ? jobs.filter((j) => j !== decideJob) : jobs;
    if (decideJob && jobBlock(decideJob, 'concurrency') !== null) refused.push(`${file} job decide sits in a concurrency group (only the publishing jobs queue)`);
    const groups = new Map();
    for (const job of publishing) {
      const c = jobBlock(job, 'concurrency');
      if (c === null || !hasLine(c, /^\s+cancel-in-progress:\s*false\s*$/)) refused.push(`${file} job ${job.name} publishes without its own concurrency group that never cancels (job-level concurrency:, cancel-in-progress: false)`);
      const g = c?.map((l) => l.match(/^\s+group:\s*(\S.*)$/)?.[1].trim()).find(Boolean);
      if (g !== undefined) {
        if (groups.has(g)) refused.push(`${file} jobs ${groups.get(g)} and ${job.name} share the concurrency group ${g} (a later run's waiting job would cancel this run's waiting one)`);
        else groups.set(g, job.name);
      }
    }
    if (decideJob) {
      // Every job but decide needs decide and runs only on its yes: directly,
      // or with no if: of its own behind jobs that do (a skipped need skips it).
      const D = "needs.decide.outputs.publish == 'true'";
      const obeys = (job, seen) => {
        if (seen.includes(job.name)) return false;
        const needs = needsOf(job);
        const own = jobKey(job, 'if');
        if (own !== null) return bare(own) === D && needs.includes('decide');
        return needs.length > 0 && needs.every((n) => {
          const dep = jobs.find((j) => j.name === n);
          return dep !== undefined && dep !== decideJob && obeys(dep, [...seen, job.name]);
        });
      };
      for (const job of publishing) {
        if (!obeys(job, [])) refused.push(`${file} job ${job.name} does not sit behind the decision (needs: decide and if: ${D}, directly or through the jobs it needs)`);
      }
    } else {
      // From the first step that holds EXPO_TOKEN on, every step runs only on
      // the decision's yes: directly, or through the token check that itself
      // requires it.
      const D = "steps.decide.outputs.publish == 'true'";
      const T = "steps.token.outputs.present == 'true'";
      for (const job of publishing) {
        const steps = stepsOf(job);
        const tokenStep = steps.find((s) => stepKey(s, 'id') === 'token');
        const tokenObeys = tokenStep !== undefined && bare(stepKey(tokenStep, 'if')) === D;
        const from = steps.findIndex((s) => has(s, /secrets\.EXPO_TOKEN\b/));
        if (from < 0) { refused.push(`${file} job ${job.name} is an app publish with no step holding secrets.EXPO_TOKEN`); continue; }
        for (const s of steps.slice(from)) {
          const c = bare(stepKey(s, 'if'));
          if (c !== D && !(c === T && tokenObeys)) {
            const label = stepKey(s, 'name') ?? stepKey(s, 'uses') ?? s[0].trim();
            refused.push(`${file} job ${job.name} step « ${label} » runs without the decision (if: ${D}, or ${T} on a token check that itself requires it)`);
          }
        }
      }
    }
  }

  if (isRollback) {
    if (!hasLine(on, /^ {2}workflow_dispatch:/) || hasLine(on, /^ {2}(push|pull_request|schedule|workflow_run):/)) refused.push(`${file} is the rollback and must start only by a dispatch`);
    for (const job of jobs) {
      if (!hasLine(job.lines, /^ {4}if:\s*github\.ref\s*==\s*'refs\/heads\/main'\s*$/)) refused.push(`${file} job ${job.name} can roll back from a branch (if: github.ref == 'refs/heads/main')`);
      if (CONFIG.requireEnvironment && !hasLine(job.lines, /^ {4}environment:\s*production\s*$/)) refused.push(`${file} job ${job.name} rolls back without \`environment: production\``);
    }
    if (has(raw, /pnpm build|bundle:worker|wrangler(\s+\S+)*\s+deploy\b|pages deploy|eas update|esbuild/)) refused.push(`${file} is the rollback but builds or uploads code (it may only point a service back at a version Cloudflare holds)`);
    // What it may run, named: anything else is refused, not listed as banned.
    const R = CONFIG.rollback;
    for (const { at, action } of actions) {
      if (!R.uses.includes(action)) refused.push(`${at} the rollback uses ${action} (only ${R.uses.join(', ')})`);
    }
    const word = (w) => new RegExp(`(?<![\\w-])${w}(?![\\w-])`, 'g');
    const then = (list, text) => list.some((c) => new RegExp(`^\\s+${c.split(' ').map(esc).join('\\s+')}(?=$|[\\s;|&)>])`).test(text));
    for (const { at, text } of runLinesOf(raw)) {
      if (text.trim().startsWith('#')) continue;
      const where = `${file}:${at}`;
      const rest = (m) => text.slice(m.index + m[0].length);
      for (const m of text.matchAll(word('wrangler'))) {
        if (!/pnpm\s+exec\s+$/.test(text.slice(0, m.index)) || !then(R.wrangler, rest(m))) refused.push(`${where} the rollback runs a wrangler command it does not allow (only pnpm exec wrangler ${R.wrangler.join(', ')})`);
      }
      for (const m of text.matchAll(word('pnpm'))) {
        if (!then(R.pnpm, rest(m))) refused.push(`${where} the rollback runs a pnpm command it does not allow (only pnpm ${R.pnpm.join(', pnpm ')})`);
      }
      for (const m of text.matchAll(word('node'))) {
        if (!then(R.node, rest(m))) refused.push(`${where} the rollback runs node on something it does not allow (only node ${R.node.join(', node ')})`);
      }
      for (const m of text.matchAll(word('curl'))) {
        const why = curlWhy(rest(m), R.switchTargets);
        if (why !== null) refused.push(`${where} the rollback's curl ${why}`);
      }
      for (const m of text.matchAll(word('gh'))) {
        const why = ghWhy(rest(m));
        if (why !== null) refused.push(`${where} the rollback's gh ${why}`);
      }
      // The switch's address, and the API it stands on, are the ones named.
      let left = text.replace(new RegExp(`(^|\\s)URL=${esc(R.switchUrl)}(?=$|[\\s;])`, 'g'), ' ');
      for (const t of R.switchTargets) left = left.split(t).join(' ');
      if (/\bURL\b/.test(left)) refused.push(`${where} the rollback sets or sends to an address other than the switch (URL=${R.switchUrl}, sent to ${R.switchTargets.join(' or ')})`);
      left = text.replace(new RegExp(`(^|\\s)API=${esc(R.api)}(?=$|[\\s;])`, 'g'), ' ').split('$API/accounts').join(' ');
      if (/\bAPI\b/.test(left)) refused.push(`${where} the rollback sets or reads the API other than as API=${R.api}, read as $API/accounts`);
    }
  }

  if (CONFIG.keyWrite && name === CONFIG.keyWrite.file) {
    const { secret, input } = CONFIG.keyWrite;
    const onText = (on ?? []).join('\n');
    if (!new RegExp(`\\n\\s+${input}:\\s*\\n(\\s+[^\\n]*\\n){0,6}?\\s+type:\\s*boolean`).test(`${onText}\n`) || !new RegExp(`\\n\\s+${input}:\\s*\\n(\\s+[^\\n]*\\n){0,6}?\\s+default:\\s*false`).test(`${onText}\n`)) {
      refused.push(`${file} has no dispatch input ${input} (boolean, default false) for the step that writes ${secret}`);
    }
    const guardIf = new RegExp(`^\\s+if:\\s*(\\$\\{\\{\\s*)?inputs\\.${input}(\\s*==\\s*true)?(\\s*\\}\\})?\\s*$`);
    for (const job of jobs) {
      for (const step of stepsOf(job)) {
        if (has(step, new RegExp(`secret put ${secret}\\b`)) && !step.some((l) => guardIf.test(strip(l)))) {
          refused.push(`${file} writes ${secret} onto the live Worker without the dispatcher asking for it (if: inputs.${input})`);
        }
      }
    }
  }

  if (name === 'ci.yml' && CONFIG.ciSchedule) {
    if (!hasLine(on, /^ {2}schedule:\s*$/) || !hasLine(on, /^\s+- cron:\s*'[^']+'/)) refused.push(`${file} runs the board only when someone pushes (no daily schedule:)`);
    else if (!hasLine(on, /^\s+- cron:\s*'0 5,11,17 \* \* \*'\s*$/)) refused.push(`${file} does not run the board at 05:00, 11:00 and 17:00 UTC (want cron '0 5,11,17 * * *')`);
  }
  if (CONFIG.watch && name === CONFIG.watch) {
    if (!hasLine(on, /^\s+- cron:\s*'30 5,11,17 \* \* \*'\s*$/)) refused.push(`${file} does not watch half an hour after each board run (want cron '30 5,11,17 * * *')`);
    const ages = jobs.flatMap((job) => stepsOf(job)).filter((step) => has(step, /^\s*(?:-\s+)?run:\s*bash scripts\/watch-age\.sh /));
    if (ages.length === 0) refused.push(`${file} never prints how long ago the board and this watch last passed (bash scripts/watch-age.sh)`);
    // An app has no /health: the watch reads the commit its newest publish names.
    for (const p of CONFIG.publishes) {
      const watched = jobs.flatMap((job) => stepsOf(job)).some((s) => has(s, new RegExp(`^\\s+WATCH_PUBLISH:\\s*${esc(p)}\\s*$`)) && has(s, /^\s*(?:-\s+)?run:\s*bash scripts\/live-watch\.sh /) && ['', '!cancelled()'].includes(bare(stepKey(s, 'if'))));
      if (!watched) refused.push(`${file} never checks that the app ${p} publishes runs main (a step with WATCH_PUBLISH: ${p} running bash scripts/live-watch.sh, no if: but !cancelled())`);
    }
  }

  // 11. KEYS STAY IN THEIR BOX.
  const ev = evaluated(raw);
  if (CONFIG.keyBoxes) {
    const boxes = CONFIG.keyBoxes;
    const allows = (list, s) => list.some((n) => n === '*' || n === s || (n.endsWith('*') && s.startsWith(n.slice(0, -1))));
    const handedOver = new Set();
    const handOver = (line) => {
      if (handedOver.has(line)) return;
      handedOver.add(line);
      refused.push(`${file}:${line} hands keys over without naming them (toJSON(secrets), secrets[…] or secrets: inherit)`);
    };
    /** The keys a span names; a span that hands keys over unnamed is refused. */
    const namedIn = (from, to) => {
      const names = new Set();
      for (const { body, line } of expressionsOf(ev, from, to)) {
        const k = keysIn(body);
        if (k.unnamed) handOver(line);
        k.names.forEach((n) => names.add(n));
      }
      for (let i = from; i < to; i++) {
        if (/^\s*secrets:\s*["']?inherit["']?\s*$/i.test(ev[i].text)) handOver(i + 1);
      }
      return [...names];
    };
    // An anchor or alias copies a block this gate would then read in one place only.
    const anchorAt = ev.findIndex((l) => !l.inBlock && (/^\s*(?:-\s+)?(?:[^\s#'"][^#]*?:\s+)?[&*][A-Za-z0-9_-]+/.test(l.text) || /^\s*(?:-\s+)?<<\s*:/.test(l.text)));
    if (anchorAt >= 0) refused.push(`${file}:${anchorAt + 1} uses a YAML anchor or alias (write the block out where it is used)`);
    const jobsAt = raw.findIndex((l) => /^jobs:/.test(l));
    let jobsEnd = raw.length;
    if (jobsAt >= 0) {
      for (let i = jobsAt + 1; i < raw.length; i++) {
        if (raw[i].trim() !== '' && indentOf(raw[i]) === 0 && !raw[i].startsWith('#')) { jobsEnd = i; break; }
      }
    }
    // The jobs block, read the one way this gate reads it: each job id bare, at two spaces.
    const starts = [];
    if (jobsAt >= 0) {
      if (ev[jobsAt].text.trim() !== 'jobs:') refused.push(`${file}:${jobsAt + 1} writes jobs: in a form this gate cannot read (each job on its own line under it)`);
      for (let i = jobsAt + 1; i < jobsEnd; i++) {
        if (ev[i].inBlock || ev[i].text.trim() === '') continue;
        const ind = indentOf(ev[i].text);
        const id = ev[i].text.match(/^ {2}([\w-]+):\s*$/);
        if (id) { starts.push({ name: id[1], at: i }); continue; }
        if (ind <= 2 || starts.length === 0) {
          refused.push(`${file}:${i + 1} writes a job this gate cannot read (a job id bare and at two spaces, its keys deeper)`);
          break;
        }
      }
    }
    const outside = jobsAt < 0 ? namedIn(0, raw.length) : [...namedIn(0, jobsAt), ...namedIn(jobsEnd, raw.length)];
    for (const s of new Set(outside)) {
      if (!allows(boxes.none, s)) refused.push(`${file} reads ${s} outside any job's environment (there only ${boxes.none.join(', ')})`);
    }
    starts.forEach(({ name: jobName, at }, n) => {
      const job = jobs.find((j) => j.name === jobName);
      let env = job === undefined ? null : jobKey(job, 'environment');
      if (env === '') env = jobBlock(job, 'environment')?.slice(1).map((l) => l.match(/^\s+name:\s*(\S+)\s*$/)?.[1]).find(Boolean) ?? '';
      if (env !== null) env = env.replace(/^['"]|['"]$/g, '');
      const own = env === null ? [] : Object.hasOwn(boxes, env) && env !== 'none' ? boxes[env] : null;
      if (own === null) { refused.push(`${file} job ${jobName} runs in an environment this gate does not name (${env}); name it in keyBoxes with the keys it holds`); return; }
      const box = [...boxes.none, ...own];
      for (const s of namedIn(at + 1, starts[n + 1]?.at ?? jobsEnd)) {
        if (!allows(box, s)) refused.push(`${file} job ${jobName} reads ${s} ${env === null ? 'with no environment' : `in the « ${env} » environment`}, which does not hold it`);
      }
    });
  }

  // 12. Page and identity rights belong to the one job that uploads.
  if (hasLine(perms, /^\s+(pages|id-token):\s*write\s*$/) || /\b(pages|id-token)\s*:\s*write\b/.test(perms?.[0] ?? '')) refused.push(`${file} grants pages: write or id-token: write in its top-level permissions (give them to the one job that uploads)`);
  if (/^permissions:\s*write-all\s*$/.test(perms?.[0] ?? '')) refused.push(`${file} grants write-all in its top-level permissions (name each right, in the job that needs it)`);

  // 13. A hidden dispatch input never passes through ${{ }}: not by name,
  // not by index, and — where the file declares it — not inside the whole
  // `inputs`, `github.event` or `github` handed to a function.
  for (const input of CONFIG.hiddenInputs ?? []) {
    const declares = hasLine(on, new RegExp(`^\\s+${input}:\\s*$`));
    const byName = new RegExp(`\\b(?:inputs|github\\s*\\.\\s*event\\s*\\.\\s*inputs)\\s*(?:\\.\\s*${input}\\b|\\[\\s*['"]${input}['"]\\s*\\])`, 'i');
    const whole = [/\binputs\s*\[/i, /\binputs\b(?!\s*\.)/i, /\bgithub\s*\.\s*event\s*\.\s*inputs\b(?!\s*\.)/i, /\bgithub\s*\.\s*event\b(?!\s*\.)/i, /\bgithub\b(?!\s*\.)/i];
    const seen = new Set();
    for (const { body, line } of expressionsOf(ev, 0, raw.length)) {
      if (seen.has(line)) continue;
      if (byName.test(body) || (declares && whole.some((re) => re.test(body)))) {
        seen.add(line);
        refused.push(`${file}:${line} writes the dispatch input ${input} inside \${{ }} (the runner prints it in the log); read it from the event file and mask it`);
      }
    }
  }
}

if (repoMode) {
  const named = [...CONFIG.services, ...CONFIG.publishes, 'rollback.yml', ...(CONFIG.rewinds ?? []), ...(CONFIG.ciSchedule ? ['ci.yml'] : []), ...(CONFIG.watch ? [CONFIG.watch] : []), ...(CONFIG.keyWrite ? [CONFIG.keyWrite.file] : [])];
  for (const n of new Set(named)) {
    if (!existsSync(join(dir, n))) refused.push(`${join(dir, n)} is missing (this gate names it)`);
  }
}

const exact = /^\d+\.\d+\.\d+$/;
const wranglers = new Set();
{
  for (const [manifest, pkgName] of CONFIG.pins) {
    let spec;
    try {
      const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
      spec = pkg.devDependencies?.[pkgName] ?? pkg.dependencies?.[pkgName];
    } catch (err) {
      console.error(`deploy-chain-locked ERROR — cannot read ${manifest}: ${String(err)}`);
      process.exit(2);
    }
    if (spec === undefined) refused.push(`${manifest} does not pin ${pkgName} (the workflows call it from the lockfile)`);
    else if (!exact.test(spec)) refused.push(`${manifest} pins ${pkgName} to a range (${spec}), not one exact version`);
    if (pkgName === 'wrangler' && spec !== undefined) wranglers.add(spec);
  }
  if (wranglers.size > 1) refused.push(`wrangler is pinned to ${wranglers.size} different versions: ${[...wranglers].join(', ')}`);
}

if (refused.length > 0) {
  console.error(`deploy-chain-locked FAILED — ${refused.length} violation(s):`);
  for (const r of refused) console.error(`  - ${r}`);
  process.exit(1);
}
console.log(`deploy-chain-locked OK — ${files.length} workflow(s): actions SHA-pinned, no npx beyond the named exact one, permissions declared, no secret in a script, every keyed job opens with its guard (the rewind guard only in a data rewind) under no env: but its token and public addresses and past a refusal only reads or takes a key off, one queue per service, every app publish follows a green ci on main, obeys its decision and never cancels, the rollback only rolls back and, of the tools this gate names, runs only what it names, every key read inside its environment${CONFIG.keyWrite ? ', the delivery key is written only when asked' : ''}${CONFIG.ciSchedule ? ', the board runs three times a day' : ''}${CONFIG.watch ? ', the live watch follows each board, prints the age of the last passes and checks each app publish' : ''}${wranglers.size ? `; wrangler ${[...wranglers][0]} pinned exactly` : ''}`);
