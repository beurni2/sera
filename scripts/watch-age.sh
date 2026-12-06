#!/usr/bin/env bash
# WHEN DID THE BOARD AND THIS WATCH LAST PASS?  watch-age.sh <watch-workflow-file>
#
# GitHub starts scheduled workflows on a best-effort basis: a run can start
# hours late, or not at all. It happened here: the « every morning » boards and
# watches of 2026-11-28 ran once, about nine hours late, and not at all the next
# morning. So they run three times a day (05:00, 11:00 and 17:00 UTC; each
# watch half an hour after its board), and every watch prints how long ago the
# board's scheduled run and the watch itself last passed on main. A missed run
# then shows on the next one instead of passing unseen.
#
# It reports and never fails: there is no limit here to judge an age against.
# Prints only workflow names, times and hours (the log is public).
# Needs GH_TOKEN with `actions: read`, and GITHUB_REPOSITORY.
set -uo pipefail

WATCH="${1:?watch workflow file}"
REPO="${GITHUB_REPOSITORY:?}"
NOW="$(date -u +%s)"

last_pass() {
  local workflow="$1" event="$2" label="$3" at t
  # The newest 30 runs, filtered here: GitHub's own success filter was seen
  # answering a day behind the run list (2026-12-06).
  at="$(gh api "repos/$REPO/actions/workflows/$workflow/runs?branch=main&per_page=30${event:+&event=$event}" \
    --jq '[.workflow_runs[] | select(.conclusion == "success")][0].updated_at // ""' 2>/dev/null)" || at=""
  if [[ ! "$at" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]]; then
    echo "$label: no pass on record (or GitHub did not answer)"
    return
  fi
  t="$(date -u -d "$at" +%s)"
  echo "$label: last passed ${at/T/ } ($(( (NOW - t) / 3600 )) h ago)"
}

last_pass ci.yml schedule "board (ci, on its schedule)"
last_pass "$WATCH" "" "this watch"
exit 0
