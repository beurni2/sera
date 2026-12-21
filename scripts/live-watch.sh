#!/usr/bin/env bash
# DOES THE LIVE SERVICE STILL RUN MAIN?  live-watch.sh <service> <base-url> <input>...
#
# Each deploy proves the live Worker is the bundle THAT job built; nothing
# proved it built main. A stale or unmerged build with the same contracts
# version kept every check green. This asks the live Worker which commit it
# was built from (`release` on /health, stamped at bundle time) and goes red
# unless that commit and main have NO difference in what the service is built
# from (the inputs passed here: its folder, the packages it builds from, the
# lock file, the workspace manifests, the shared TypeScript base, the build
# plan) — each must exist in main, or the watch is red. Each input is compared
# whole, as git sees it, except the lock file (pnpm-lock.yaml), which every
# app shares: of it, only the part the service is built from is compared —
# the lock's top-level settings, the entries of the root « . » and of each
# input that is a workspace folder (it holds a package.json in main), and
# every package they reach (scripts/lock-closure.mjs) — so a package another
# app gains leaves this check green. A lock that reader cannot read, at the
# live release or in main, is red: never OK on doubt. A release that is not a
# known commit, or « dev » (built outside the pipeline), is red too.
#
# A web page has no /health: its deploy writes `release.json` ({release,
# canon}) beside the page, and WATCH_PATH=/release.json asks that file instead.
# A page deployed before the stamp existed answers 404 there, which is red: it
# cannot say what it was built from.
#
# An app has no /health either: WATCH_PUBLISH=<publish workflow> (no address)
# reads its release from GitHub — the commit named « (main@<sha>) » by the
# newest publish step that SUCCEEDED, among that workflow's green runs on main
# (a run whose decision skipped the publish is passed over). No publish found,
# or GitHub unreadable, is red. Needs GH_TOKEN with actions: read, and
# GITHUB_REPOSITORY (set on every runner).
#
# Prints only the service name, the canon, the two short commits and the
# verdict — never the /health body (the repository is public).
# Needs a checkout with main's history (fetch-depth: 0). WATCH_MAIN overrides
# the ref compared against (default origin/main; the proof uses a local one).
set -uo pipefail

SERVICE="${1:?service name}"
BASE="${2:-}"
shift 2 || true
[ "$#" -ge 1 ] || { echo "$SERVICE: RED — no inputs named for the comparison"; exit 1; }
MAIN_REF="${WATCH_MAIN:-origin/main}"
WATCH_PATH="${WATCH_PATH:-/health}"
MAIN="$(git rev-parse --verify --quiet "${MAIN_REF}^{commit}")" || { echo "$SERVICE: RED — cannot read $MAIN_REF here"; exit 1; }
red() { echo "$SERVICE: canon=${CANON:-?} live=${LIVE_SHORT:-?} main=${MAIN:0:7} — RED: $1"; exit 1; }
# A path in neither commit has no difference, so a misspelled or renamed input
# would read « OK » forever: every input must exist in main.
for p in "$@"; do
  git cat-file -e "$MAIN:$p" 2>/dev/null || red "input $p is not in main"
done

OWED="a deploy is owed"
if [ -n "${WATCH_PUBLISH:-}" ]; then
  OWED="a publish is owed"
  : "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is unset}"
  D="$(mktemp -d)"
  # GitHub's answers go to files only node reads; the log never echoes them.
  gh api "repos/${GITHUB_REPOSITORY}/actions/workflows/${WATCH_PUBLISH}/runs?branch=main&status=success&per_page=20" > "$D/runs" 2>/dev/null \
    || { rm -rf "$D"; red "could not read the green runs of $WATCH_PUBLISH on main"; }
  IDS="$(node -e 'const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).workflow_runs; if (!Array.isArray(r)) process.exit(1); for (const x of r) if (Number.isSafeInteger(x?.id)) console.log(x.id);' "$D/runs" 2>/dev/null)" \
    || { rm -rf "$D"; red "could not read the green runs of $WATCH_PUBLISH on main"; }
  RELEASE=""
  for ID in $IDS; do
    gh api "repos/${GITHUB_REPOSITORY}/actions/runs/${ID}/jobs" > "$D/jobs" 2>/dev/null \
      || { rm -rf "$D"; red "could not read the jobs of run $ID of $WATCH_PUBLISH"; }
    RELEASE="$(node -e '
      const j = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).jobs;
      if (!Array.isArray(j)) process.exit(1);
      for (const job of j) for (const s of job?.steps ?? []) {
        const m = /^Publish .* \(main@([0-9a-f]{7,40})\)$/.exec(String(s?.name ?? ""));
        if (m && s.conclusion === "success") { process.stdout.write(m[1]); process.exit(0); }
      }' "$D/jobs" 2>/dev/null)" || { rm -rf "$D"; red "could not read the jobs of run $ID of $WATCH_PUBLISH"; }
    [ -n "$RELEASE" ] && break
  done
  rm -rf "$D"
  [ -n "$RELEASE" ] || red "no publish of the app among the newest green runs of $WATCH_PUBLISH on main (none ran, or none named its commit)"
else
  [ -n "$BASE" ] || red "its address is not configured, so nobody can say what runs live"
  BODY="$(mktemp)"
  CODE="$(curl -sS -m 20 -o "$BODY" -w '%{http_code}' "${BASE%/}${WATCH_PATH}" 2>/dev/null)" || CODE="000"
  [ "$CODE" = "200" ] || red "$WATCH_PATH answered $CODE"
  read_field() { node -e 'try { const v = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))[process.argv[2]]; process.stdout.write(typeof v === "string" ? v : ""); } catch { }' "$BODY" "$1"; }
  CANON="$(read_field canon)"
  # A version, or nothing: the watch never echoes free text from a live answer.
  [[ "$CANON" =~ ^[0-9A-Za-z.+-]{1,32}$ ]] || CANON="?"
  RELEASE="$(read_field release)"
  rm -f "$BODY"
  case "$RELEASE" in
    ''|dev) red "the live service names no release (built outside the pipeline)" ;;
  esac
  [[ "$RELEASE" =~ ^[0-9a-f]{7,40}$ ]] || red "the live release is not a commit"
fi
LIVE_SHORT="${RELEASE:0:7}"
git cat-file -e "${RELEASE}^{commit}" 2>/dev/null || red "the live release is not a commit of this repository"

# The lock is read at both ends even when another input already differs, so a
# lock the reader cannot read always says so.
FILES=()
IMPORTERS=(.)
LOCK=no
for p in "$@"; do
  if [ "$p" = "pnpm-lock.yaml" ]; then LOCK=yes; continue; fi
  FILES+=("$p")
  if git cat-file -e "$MAIN:$p/package.json" 2>/dev/null; then IMPORTERS+=("$p"); fi
done
SAME=yes
if [ "$LOCK" = yes ]; then
  CLOSURE="$(dirname "${BASH_SOURCE[0]}")/lock-closure.mjs"
  AT_LIVE="$(git show "$RELEASE:pnpm-lock.yaml" 2>/dev/null | node "$CLOSURE" - "${IMPORTERS[@]}" 2>/dev/null)" \
    || red "pnpm-lock.yaml at the live release could not be read, so what the service is built from cannot be compared"
  IN_MAIN="$(git show "$MAIN:pnpm-lock.yaml" 2>/dev/null | node "$CLOSURE" - "${IMPORTERS[@]}" 2>/dev/null)" \
    || red "pnpm-lock.yaml in main could not be read, so what the service is built from cannot be compared"
  [ "$AT_LIVE" = "$IN_MAIN" ] || SAME=no
fi
if [ "${#FILES[@]}" -gt 0 ] && ! git diff --quiet "$RELEASE" "$MAIN" -- "${FILES[@]}"; then SAME=no; fi
if [ "$SAME" = yes ]; then
  echo "$SERVICE: canon=${CANON:-?} live=$LIVE_SHORT main=${MAIN:0:7} — OK: live runs main (no difference in what it is built from)"
  exit 0
fi
red "main has changed what this service is built from since the live release — $OWED"
