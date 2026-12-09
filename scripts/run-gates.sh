#!/usr/bin/env bash
# WO-SE0.1 CI gates, run end-to-end with evidence. Every gate has a negative
# fixture and this script SHOWS each one failing once per run — if a negative
# fixture stops failing (exit != 1 exactly), the run itself fails. Output is
# captured under EVIDENCE_DIR when set.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EVIDENCE_DIR="${EVIDENCE_DIR:-}"
FAILED=0

log() { printf '\n=== %s ===\n' "$1"; }
capture() {
  # capture <name> <expected: pass|fail> <command...>
  # expected=fail requires exit code EXACTLY 1: a crashed or misinvoked gate
  # (exit 2+) must never pass for a working negative fixture.
  local name="$1" expected="$2"; shift 2
  local out rc
  out="$("$@" 2>&1)"; rc=$?
  if [ -n "$EVIDENCE_DIR" ]; then
    mkdir -p "$EVIDENCE_DIR"
    printf '$ %s\n%s\n(exit code: %d)\n' "$*" "$out" "$rc" > "$EVIDENCE_DIR/$name.txt"
  fi
  printf '%s\n(exit code: %d)\n' "$out" "$rc"
  if [ "$expected" = pass ] && [ $rc -ne 0 ]; then echo "GATE FAILED (expected pass): $name"; FAILED=1; fi
  if [ "$expected" = fail ] && [ $rc -ne 1 ]; then echo "GATE FAILED (expected the negative fixture to fail with exit 1, got $rc): $name"; FAILED=1; fi
  # An explicit NUMBER pins a specific non-zero code — used for the exit-2
  # "gate could not run" contract (empty scan, unclassified directory), which is
  # a different outcome from "gate ran and found a violation" and must not be
  # provable by the same expectation (AUDIT-B+1 F2).
  case "$expected" in
    ''|*[!0-9]*) ;;
    *) if [ $rc -ne "$expected" ]; then echo "GATE FAILED (expected exit $expected, got $rc): $name"; FAILED=1; fi ;;
  esac
}

cd "$ROOT"

# Preinstalled-browser fallback for the Playwright harness (sandbox only;
# GitHub CI installs its own browser instead).
if [ -z "${PW_EXECUTABLE:-}" ] && [ -e /opt/pw-browsers/chromium ] && [ -z "${CI:-}" ]; then
  export PW_EXECUTABLE=/opt/pw-browsers/chromium
fi

log "typecheck (all workspace packages, incl. both app shells)"
capture typecheck pass pnpm typecheck

log "tests (custody/assignment/evidence seeds, delivery view, correlation hello-world, flags, health, catalogs)"
capture tests pass pnpm test

# REPONSES-ENREGISTREES-1 (Boutik+ AUDIT-B+2 F-82) — Boutik+'s screen walks may
# copy only the answers @platform/recorded-answers records for this Worker; the
# real-service suites prove each recorded answer is one it really gives.
log "gate: recorded answers — every form Boutik+'s walks may copy is one this Séra Worker gives"
RELEVE_REPONSES="$(mktemp)"
capture reponses-enregistrees pass node scripts/certifier-reponses.mjs --garder "$RELEVE_REPONSES"
log "gate: recorded answers — NEGATIVE FIXTURE (a board missing five of its eight keys, must fail)"
capture reponses-enregistrees-negative fail node scripts/certifier-reponses.mjs --releve "$RELEVE_REPONSES" --portes gates/fixtures/negative/reponses.forme-jamais-donnee.json

log "consumption baseline — pinned computeWaterfall reproduces the §5.4 worked baseline"
capture baseline-check pass node scripts/baseline-check.mjs

log "pinned-Quote shape check — no supplyMode/handlingClass/kittingSealId (§5.6 L69)"
capture quote-shape-check pass node scripts/quote-shape-check.mjs

log "gate: money-reconciliation (standing guardrail) — §5.4 baseline fixture (must pass)"
capture money-reconciliation-positive pass node scripts/gates/money-reconciliation.mjs gates/fixtures/quote.baseline.json

log "gate: money-reconciliation — NEGATIVE FIXTURE (independent-multiplication drift, must fail)"
capture money-reconciliation-negative fail node scripts/gates/money-reconciliation.mjs gates/fixtures/negative/quote.independent-multiplication.json

log "E1 dispatch happy path — manual assignment through the SERVICE path, chain + offline-pending proofs (must pass)"
capture e1-dispatch-happy-path pass node scripts/e1-dispatch-happy-path.mjs

log "gate: rider-assignability — certified, privacy-acked, server-confirmed on-shift rider (must pass)"
capture rider-assignability-positive pass node scripts/gates/rider-assignability.mjs gates/fixtures/assignment.eligible-rider.json

log "gate: rider-assignability — NEGATIVE FIXTURE (uncertified rider, must REFUSE CLOSED)"
capture rider-assignability-uncertified-negative fail node scripts/gates/rider-assignability.mjs gates/fixtures/negative/assignment.uncertified-rider.json

log "gate: rider-assignability — NEGATIVE FIXTURE (offline-pending shift start, must REFUSE CLOSED)"
capture rider-assignability-offshift-negative fail node scripts/gates/rider-assignability.mjs gates/fixtures/negative/assignment.offline-pending-shift.json

log "gate: no-street-address-location — canonical kernel Location (must pass)"
capture no-street-address-positive pass node scripts/gates/no-street-address-location.mjs gates/fixtures/location.kernel-canonical.json

log "gate: no-street-address-location — NEGATIVE FIXTURE (streetAddress-bearing location, must fail)"
capture no-street-address-negative fail node scripts/gates/no-street-address-location.mjs gates/fixtures/negative/location.with-street-address.json

log "E1 custody happy path — §2.3 steps 11–13 through the SERVICE path, ledger + chain ids (must pass)"
capture e1-custody-happy-path pass node scripts/e1-custody-happy-path.mjs

log "gate: custody-ledger — honest hash-chained ledger (must pass)"
capture custody-ledger-positive pass node scripts/gates/custody-ledger.mjs gates/fixtures/ledger.honest.json

log "gate: custody-ledger — NEGATIVE FIXTURE (tampered committed entry, chain must FAIL)"
capture custody-ledger-tamper-negative fail node scripts/gates/custody-ledger.mjs gates/fixtures/negative/ledger.tampered-entry.json

log "gate: custody-ledger — NEGATIVE FIXTURE (second concurrent custodian, must REFUSE CLOSED)"
capture custody-ledger-double-custodian-negative fail node scripts/gates/custody-ledger.mjs gates/fixtures/negative/ledger.double-custodian.json

log "gate: custody-actor-separation — distinct supplier and rider (must pass)"
capture actor-separation-positive pass node scripts/gates/custody-actor-separation.mjs gates/fixtures/custody.distinct-actors.json

log "gate: custody-actor-separation — NEGATIVE FIXTURE (supplier as its own rider, must REFUSE CLOSED)"
capture actor-separation-negative fail node scripts/gates/custody-actor-separation.mjs gates/fixtures/negative/custody.supplier-as-rider.json

log "gate: evidence-chain-binding — bundle bound by equality to chain ids + registered seal (must pass)"
capture evidence-binding-positive pass node scripts/gates/evidence-chain-binding.mjs gates/fixtures/evidence.bound.json

log "gate: evidence-chain-binding — NEGATIVE FIXTURE (foreign packageId, must REFUSE CLOSED)"
capture evidence-binding-foreign-package-negative fail node scripts/gates/evidence-chain-binding.mjs gates/fixtures/negative/evidence.foreign-package.json

log "gate: evidence-chain-binding — NEGATIVE FIXTURE (foreign seal, must REFUSE CLOSED)"
capture evidence-binding-foreign-seal-negative fail node scripts/gates/evidence-chain-binding.mjs gates/fixtures/negative/evidence.foreign-seal.json

log "gate: evidence-chain-binding — NEGATIVE FIXTURE (binding field absent, must REFUSE CLOSED)"
capture evidence-binding-missing-negative fail node scripts/gates/evidence-chain-binding.mjs gates/fixtures/negative/evidence.missing-binding.json

log "gate: offline-never-final — server-confirmed evidence validates (must pass)"
capture offline-never-final-positive pass node scripts/gates/offline-never-final.mjs gates/fixtures/evidence.server-confirmed.json

log "gate: offline-never-final — NEGATIVE FIXTURE (queued-offline evidence seeking finality, must REFUSE CLOSED)"
capture offline-never-final-negative fail node scripts/gates/offline-never-final.mjs gates/fixtures/negative/evidence.queued-offline-finality.json

log "gate: outcome-family — door refusal yields a canonical DeliveryOutcome (must pass)"
capture outcome-family-positive pass node scripts/gates/outcome-family.mjs gates/fixtures/outcome.retry-canonical.json

log "gate: outcome-family — NEGATIVE FIXTURE (reason outside the taxonomy, must REFUSE CLOSED)"
capture outcome-family-taxonomy-negative fail node scripts/gates/outcome-family.mjs gates/fixtures/negative/outcome.reason-outside-taxonomy.json

log "gate: outcome-family — NEGATIVE FIXTURE (generic 'failed' family, must refuse at parse)"
capture outcome-family-failed-negative fail node scripts/gates/outcome-family.mjs gates/fixtures/negative/outcome.generic-failed.json

log "gate: two-key-return — seller + rider keys, both-or-neither (must pass)"
capture two-key-return-positive pass node scripts/gates/two-key-return.mjs gates/fixtures/return.two-keys.json

log "gate: two-key-return — NEGATIVE FIXTURE (single/wrong key, must REFUSE and burn nothing)"
capture two-key-return-negative fail node scripts/gates/two-key-return.mjs gates/fixtures/negative/return.single-key.json

log "gate: package-never-unowned — end-shift-with-custody exception flow (must pass)"
capture package-never-unowned-positive pass node scripts/gates/package-never-unowned.mjs gates/fixtures/shift.end-with-exception.json

log "gate: package-never-unowned — NEGATIVE FIXTURE (orphaned custody end-shift, must REFUSE CLOSED)"
capture package-never-unowned-negative fail node scripts/gates/package-never-unowned.mjs gates/fixtures/negative/shift.orphaned-custody.json

log "gate: offline-flush-binding — queue drains ONLY through the server_confirmed binding path (must pass)"
capture offline-flush-binding-positive pass node scripts/gates/offline-flush-binding.mjs

log "gate: offline-flush-binding — NEGATIVE FIXTURE (planted direct-drain bypass, must be caught)"
capture offline-flush-binding-negative fail node scripts/gates/offline-flush-binding.mjs gates/fixtures/negative/offline-flush-bypass

log "gate: door-custody-gate — Option-B custody requires the provider-confirmed door payment (must pass)"
capture door-custody-positive pass node scripts/gates/door-custody-gate.mjs gates/fixtures/door.lawful-path.json

log "gate: door-custody-gate — NEGATIVE FIXTURE (custody without door payment, must REFUSE CLOSED)"
capture door-custody-negative fail node scripts/gates/door-custody-gate.mjs gates/fixtures/negative/door.custody-without-payment.json

log "gate: actor-provenance — door-paid signal from the payment-provider class (must pass)"
capture actor-provenance-positive pass node scripts/gates/actor-provenance.mjs gates/fixtures/signal.provider-actor.json

log "gate: actor-provenance — NEGATIVE FIXTURE (rider-actor door signal, must REFUSE CLOSED + alert)"
capture actor-provenance-negative fail node scripts/gates/actor-provenance.mjs gates/fixtures/negative/signal.wrong-actor.json

log "gate: actor-provenance — NEGATIVE FIXTURE (prefix-trick actor shop:commerce-core-evil, must REFUSE CLOSED + alert)"
capture actor-provenance-prefix-trick-negative fail node scripts/gates/actor-provenance.mjs gates/fixtures/negative/signal.prefix-trick-actor.json

log "gate: no-rider-asserted-payment — TRIPWIRE, repo source: no known spelling of a hand-written door state (must pass)"
capture no-rider-asserted-positive pass node scripts/gates/no-rider-asserted-payment.mjs

log "gate: no-rider-asserted-payment — NEGATIVE FIXTURE (planted rider-marks-paid module, must be caught)"
capture no-rider-asserted-negative fail node scripts/gates/no-rider-asserted-payment.mjs gates/fixtures/negative/rider-asserted-payment

log "gate: no-rider-asserted-payment — NEGATIVE FIXTURE v1 (door state written through an object spread, must be caught)"
capture no-rider-asserted-negative-v1 fail node scripts/gates/no-rider-asserted-payment.mjs gates/fixtures/negative/rider-asserted-payment-v1

log "gate: no-rider-asserted-payment — NEGATIVE FIXTURE v2 (door state written through Object.assign, must be caught)"
capture no-rider-asserted-negative-v2 fail node scripts/gates/no-rider-asserted-payment.mjs gates/fixtures/negative/rider-asserted-payment-v2

log "gate: no-rider-asserted-payment — NEGATIVE FIXTURE v4 (door state written through a double-quoted bracket, must be caught)"
capture no-rider-asserted-negative-v4 fail node scripts/gates/no-rider-asserted-payment.mjs gates/fixtures/negative/rider-asserted-payment-v4

log "gate: no-rider-asserted-payment — NEGATIVE FIXTURE v5 (door state write split over two lines, must be caught)"
capture no-rider-asserted-negative-v5 fail node scripts/gates/no-rider-asserted-payment.mjs gates/fixtures/negative/rider-asserted-payment-v5

log "gate: no-rider-asserted-payment — NEGATIVE FIXTURE v6 (door state written as a bracketed key inside an object, must be caught)"
capture no-rider-asserted-negative-v6 fail node scripts/gates/no-rider-asserted-payment.mjs gates/fixtures/negative/rider-asserted-payment-v6

log "gate: no-rider-asserted-payment — NEGATIVE FIXTURE v7 (door state written as a bare name typed boolean, must be caught)"
capture no-rider-asserted-negative-v7 fail node scripts/gates/no-rider-asserted-payment.mjs gates/fixtures/negative/rider-asserted-payment-v7

log "mock certification — commerce-core eligibility consumer 8/8 via the pinned suite (must pass)"
capture certify-mocks pass node scripts/certify-mocks.mjs

log "gate: one-assignment-authority — at most one active lease per task and per rider, on the REAL decideLease (must pass; self-assignment is held by the single LogisticsDO grant path, not by this line)"
capture one-assignment-authority-positive pass node scripts/gates/one-assignment-authority.mjs gates/fixtures/leases.commands-single-authority.json

log "gate: one-assignment-authority — NEGATIVE FIXTURE (a second rider on a leased task, on the REAL decideLease, must be refused task_already_leased)"
capture one-assignment-authority-negative fail node scripts/gates/one-assignment-authority.mjs gates/fixtures/negative/leases.commands-double-assignment.json

log "gate: one-assignment-authority — NEGATIVE FIXTURE (a leased rider on a second task, on the REAL decideLease, must be refused rider_already_leased)"
capture one-assignment-authority-rider-negative fail node scripts/gates/one-assignment-authority.mjs gates/fixtures/negative/leases.rider-double-assignment.json

log "gate: custody-after-verification-and-seal — accepted verification + seal, on the REAL built CustodySpine (must pass)"
capture custody-transition-positive pass node scripts/gates/custody-transition.mjs gates/fixtures/custody.pickup-verified-and-sealed.json

log "gate: custody-after-verification-and-seal — NEGATIVE FIXTURE (no accepted verification, on the REAL built CustodySpine, must REFUSE CLOSED)"
capture custody-transition-negative fail node scripts/gates/custody-transition.mjs gates/fixtures/negative/custody.pickup-without-verification.json

log "gate: custody-after-verification-and-seal — NEGATIVE FIXTURE (a seal armed for the order, none presented, on the REAL built CustodySpine, must REFUSE CLOSED; at first use the spine registers whatever id it is handed, and the route's refusal of a blank one is pinned by services/custody-service/test/sceau-vide.e2e.test.ts)"
capture custody-transition-no-seal-negative fail node scripts/gates/custody-transition.mjs gates/fixtures/negative/custody.without-seal.json

log "gate: evidence-never-releases — repo source (must pass)"
capture no-evidence-release-positive pass node scripts/gates/no-evidence-release.mjs

log "gate: evidence-never-releases — NEGATIVE FIXTURE (EvidenceBundle→settlement path, must fail)"
capture no-evidence-release-negative fail node scripts/gates/no-evidence-release.mjs gates/fixtures/negative/evidence-release

log "gate: no-route-ML — repo deps + imports (must pass)"
capture no-route-ml-positive pass node scripts/gates/no-ml-libs.mjs

log "gate: no-route-ML — NEGATIVE FIXTURE (ML dep + inference import, must fail)"
capture no-route-ml-negative fail node scripts/gates/no-ml-libs.mjs gates/fixtures/negative/no-ml-libs

# One must-fail example per model client, exact name, binding read and
# wrangler.toml binding form the gate reads.
for fx in gates/fixtures/negative/no-ml-wide/*/; do
  fx="${fx%/}"
  log "gate: no-route-ML — NEGATIVE FIXTURE ($(basename "$fx"), must fail)"
  capture "no-route-ml-negative-$(basename "$fx")" fail node scripts/gates/no-ml-libs.mjs "$fx"
done

# A run over the whole product reads the ROOT manifest too, and no fixture run
# does. This builds a throwaway layout with stub product roots and a root
# manifest carrying one banned dev dependency, and requires a refusal.
log "gate: no-route-ML — a banned dependency in the ROOT manifest only (must fail)"
NOML_TMP="$(mktemp -d)"
cleanup_noml() { rm -rf "$NOML_TMP"; }
trap cleanup_noml EXIT
for dir in apps services packages; do
  mkdir -p "$NOML_TMP/$dir"
  printf 'export const stub = 0;\n' > "$NOML_TMP/$dir/stub.ts"
done
# A clean Worker manifest, so the refusal is the root manifest's alone.
printf 'name = "probe"\nmain = "stub.ts"\n' > "$NOML_TMP/services/wrangler.toml"
printf '{\n  "name": "root-manifest-probe",\n  "private": true,\n  "devDependencies": { "@tensorflow/tfjs": "4.22.0" }\n}\n' > "$NOML_TMP/package.json"
capture no-route-ml-negative-root-manifest fail bash -c 'cd "$1" && node "$2/scripts/gates/no-ml-libs.mjs"' _ "$NOML_TMP" "$ROOT"
# The same layout with no wrangler.toml and a clean root manifest: a run that
# read none could not have checked a model binding, so it must say so (exit 2).
rm "$NOML_TMP/services/wrangler.toml"
printf '{\n  "name": "no-wrangler-probe",\n  "private": true\n}\n' > "$NOML_TMP/package.json"
log "gate: no-route-ML — NOTHING READ (no wrangler.toml in the product: must stop with exit 2, never pass)"
capture no-route-ml-no-wrangler 2 bash -c 'cd "$1" && node "$2/scripts/gates/no-ml-libs.mjs"' _ "$NOML_TMP" "$ROOT"
cleanup_noml
trap - EXIT

log "gate: off-shift-location — repo source, shift-scoped module only (must pass)"
capture off-shift-location-positive pass node scripts/gates/off-shift-location.mjs

log "gate: off-shift-location — NEGATIVE FIXTURE (ambient tracker outside shift scope, must fail)"
capture off-shift-location-negative fail node scripts/gates/off-shift-location.mjs gates/fixtures/negative/off-shift-location

log "gate: no-funds — repo source (must pass)"
capture no-funds-positive pass node scripts/gates/no-wallet-no-funds.mjs

log "gate: no-funds — NEGATIVE FIXTURE (wallet/balance module, must fail)"
capture no-funds-negative fail node scripts/gates/no-wallet-no-funds.mjs gates/fixtures/negative/no-wallet-no-funds

log "gate: no-wallet-no-funds — an earner's balance named with its currency, ALONE (must fail)"
capture no-wallet-no-funds-negative-balance-with-unit fail node scripts/gates/no-wallet-no-funds.mjs gates/fixtures/negative/no-wallet-no-funds/earner-balance-with-unit.ts

log "gate: no-wallet-no-funds — an earner's balance as a whole word, or with « In » before its unit, ALONE (must fail)"
capture no-wallet-no-funds-negative-earner-balance-forms fail node scripts/gates/no-wallet-no-funds.mjs gates/fixtures/negative/no-wallet-no-funds/earner-balance-forms.ts

# AUDIT-B+1 F2 / M-GATE-03 — THE SCAN-COVERAGE PROOF.
# Every law gate scans an ALLOWLIST of roots, so a top-level directory nobody
# added was scanned by nothing and reported by nothing. This plants a directory
# with a live violation in it and requires exit 2 ("gate could not run") — not
# exit 0. Without this, the coverage fix would be a claim, not a fact.
log "gate: scan coverage — an UNCLASSIFIED top-level directory must break the build (exit 2)"
UNCLASSIFIED_DIR="$ROOT/zz-unclassified-coverage-probe"
cleanup_probe() { rm -rf "$UNCLASSIFIED_DIR"; }
trap cleanup_probe EXIT
rm -rf "$UNCLASSIFIED_DIR"; mkdir -p "$UNCLASSIFIED_DIR"
printf 'export const soldeVendeur = 0;\n' > "$UNCLASSIFIED_DIR/probe.ts"
capture scan-coverage-unclassified-dir 2 node scripts/gates/no-wallet-no-funds.mjs
cleanup_probe
trap - EXIT

log "gate: four-secrets separation — readiness evidence payload (must pass)"
capture four-secrets-positive pass node scripts/gates/no-drop-code-in-seller-evidence.mjs gates/fixtures/readiness-evidence.json

log "gate: four-secrets separation — NEGATIVE FIXTURE (buyerDropCode in readiness evidence, must fail)"
capture four-secrets-negative fail node scripts/gates/no-drop-code-in-seller-evidence.mjs gates/fixtures/negative/readiness-evidence.with-drop-code.json

log "gate: no-expo-token-leak — repo source + workflows + lockfile (must pass)"
capture no-expo-token-leak-positive pass node scripts/gates/no-expo-token-leak.mjs

log "gate: no-expo-token-leak — NEGATIVE FIXTURE (committed token literal, must fail)"
capture no-expo-token-leak-negative fail node scripts/gates/no-expo-token-leak.mjs gates/fixtures/negative/no-expo-token-leak

# ═══ SECRET SCAN — every tracked text file and zip member, the rewind key's name included ═══
log "gate: secret-scan — every tracked text file and zip member (must pass)"
capture secret-scan-positive pass node scripts/gates/secret-scan.mjs

log "gate: secret-scan — POSITIVE FIXTURE (names, references and placeholders only, must pass)"
capture secret-scan-legal pass node scripts/gates/secret-scan.mjs gates/fixtures/secret-scan-legal

for fx in gates/fixtures/negative/secret-scan/*; do
  n="$(basename "$fx")"
  log "gate: secret-scan — NEGATIVE FIXTURE ALONE ($n, must fail)"
  capture "secret-scan-negative-$n" fail node scripts/gates/secret-scan.mjs "$fx"
done

# A GitHub token and a private-key block are never committed, not even as
# fixtures (GitHub's own push protection reads them): they are written at run
# time from split literals, scanned alone, and deleted.
SECRET_TMP="$(mktemp -d)"
node -e 'const fs=require("fs");const d=process.argv[1];fs.writeFileSync(d+"/notes.md","token: gh"+"p_"+"A1b2C3d4E5".repeat(4)+"\n");fs.writeFileSync(d+"/deploy.pem","-----BEGIN "+"RSA PRIVATE KEY-----\nMIIB\n-----END "+"RSA PRIVATE KEY-----\n");' "$SECRET_TMP"
log "gate: secret-scan — NEGATIVE (a GitHub token, written at run time, must fail)"
capture secret-scan-negative-github-token fail node scripts/gates/secret-scan.mjs "$SECRET_TMP/notes.md"
log "gate: secret-scan — NEGATIVE (a private-key block, written at run time, must fail)"
capture secret-scan-negative-private-key fail node scripts/gates/secret-scan.mjs "$SECRET_TMP/deploy.pem"
rm -rf "$SECRET_TMP"

log "gate: no-ssh-lockfile-urls — the root lockfile carries only https git URLs (must pass)"
capture no-ssh-lockfile-urls-positive pass node scripts/gates/no-ssh-lockfile-urls.mjs

log "gate: no-ssh-lockfile-urls — NEGATIVE FIXTURE (ssh/scp git URL in a lockfile, must fail)"
capture no-ssh-lockfile-urls-negative fail node scripts/gates/no-ssh-lockfile-urls.mjs gates/fixtures/negative/lockfile-ssh-url

log "gate: deploy-tool-pinned — every workflow runs the lock file's wrangler, one exact version (must pass)"
capture deploy-tool-pinned-positive pass node scripts/gates/deploy-tool-pinned.mjs
for fx in npx-wrangler npx-quoted hash-in-string dlx-flag-first dlx-continued install-wrangler bare-wrangler bare-flag-first bare-continued bare-unlisted wrangler-action; do
  log "gate: deploy-tool-pinned — NEGATIVE FIXTURE ($fx, must fail)"
  capture "deploy-tool-pinned-negative-$fx" fail node scripts/gates/deploy-tool-pinned.mjs "gates/fixtures/negative/deploy-tool/$fx.yml"
done
log "gate: deploy-tool-pinned — NEGATIVE FIXTURE (a range instead of one exact version, must fail)"
capture deploy-tool-pinned-negative-range-pin fail node scripts/gates/deploy-tool-pinned.mjs gates/fixtures/negative/deploy-tool/range-pin/workflows gates/fixtures/negative/deploy-tool/range-pin
for fx in pinned-differently no-manifest; do
  log "gate: deploy-tool-pinned — NEGATIVE FIXTURE ($fx: two packages pin it differently / no package declares it, must fail)"
  capture "deploy-tool-pinned-negative-$fx" fail node scripts/gates/deploy-tool-pinned.mjs "gates/fixtures/negative/deploy-tool/$fx/workflows" "gates/fixtures/negative/deploy-tool/$fx"
done
log "gate: deploy-tool-pinned — NOTHING SEEN (no wrangler command: the gate must say so with exit 2, never pass)"
capture deploy-tool-pinned-nothing-seen 2 node scripts/gates/deploy-tool-pinned.mjs gates/fixtures/negative/deploy-tool/no-wrangler.yml

log "gate: mint-path-entropy — INHERITED (WO-5.9): no command_id mint path draws from Math.random (must pass)"
capture mint-path-entropy-positive pass node scripts/check-mint-path-entropy.mjs

log "gate: mint-path-entropy — NEGATIVE FIXTURE (planted Math.random mint path, must fail)"
capture mint-path-entropy-negative fail node scripts/check-mint-path-entropy.mjs gates/fixtures/negative/mint-path

# Every product file is read, not only the files named for minting: an id
# minted from Math.random in a console port or a Worker must fail too.
for fx in console-port worker-ids; do
  log "gate: mint-path-entropy — NEGATIVE FIXTURE (Math.random in a $fx file, must fail)"
  capture "mint-path-entropy-negative-$fx" fail node scripts/check-mint-path-entropy.mjs "gates/fixtures/negative/mint-path-wide/$fx"
done
log "gate: mint-path-entropy — NOTHING FOUND (no mint site read: must stop with exit 2, never pass)"
capture mint-path-entropy-nothing-found 2 node scripts/check-mint-path-entropy.mjs gates/fixtures/negative/mint-path-wide/nothing-found

log "gate: single-level — repo source (must pass)"
capture single-level-positive pass node scripts/gates/single-level.mjs

log "gate: single-level — NEGATIVE FIXTURE (downline/recruit, must fail)"
capture single-level-negative fail node scripts/gates/single-level.mjs gates/fixtures/negative/single-level

# AUDIT-B+1 F2: the gate learned French, and the FIRST risk of teaching a gate
# French is that it starts failing an approved capability. Single-level
# parrainage is shipped and founder-designed; this asserts the gate still lets
# it through. A pattern that makes this fixture fail is a WRONG pattern.
log "gate: single-level — POSITIVE FIXTURE (single-level parrainage is legal, must pass)"
capture single-level-legal-parrainage pass node scripts/gates/single-level.mjs gates/fixtures/single-level-legal

# ── THE RETIRED NAMES (Ten Laws #10) ────────────────────────────────────────
# The same gate file, byte for byte, in every repository: the first step pins
# this copy to that file's sha256. The log lines here never spell the names:
# this script is one of the files the gate reads.
log "gate: retired-names — this copy is the shared file, byte for byte (sha256 pinned, must pass)"
RETIRED_NAMES_SHA256=c9c69f7a12d5596e56372dda80a2916f88da612b509a765192b2561cda74e97f
capture retired-names-sha256 pass bash -c 'printf "%s  scripts/gates/retired-names.mjs\n" "$1" | sha256sum -c -' _ "$RETIRED_NAMES_SHA256"

log "gate: retired-names — every tracked file, the left-out paths printed (must pass)"
capture retired-names-positive pass node scripts/gates/retired-names.mjs

log "gate: retired-names — NEGATIVE FIXTURE (the retired names as words, a catalog line, identifiers, must fail)"
capture retired-names-negative fail node scripts/gates/retired-names.mjs gates/fixtures/negative/retired-names

# Each file alone. The escaped spaces, the escape before the first word, an
# escaped line break between the words (\n, and \r\n), the HTML entity, the
# lowercase form, and a label or a template wrapped over two lines each have a
# file of their own, so each one is refused on its own merits.
for fx in retired-words.ts catalog.retired-line.json catalog.escaped-spaces.json catalog.escaped-lead.json catalog.escaped-linebreak.json catalog.escaped-crlf.json retired-markup.html retired-lowercase.ts retired-identifier.ts retired-wrapped-label.tsx retired-template.ts catalog.escaped-tab.json catalog.escaped-unicode-linebreak.json retired-concat.ts retired-jsx-space.tsx retired-tag.html retired-entity-decimal.html retired-entity-hex.html; do
  log "gate: retired-names — NEGATIVE FIXTURE ALONE ($fx, must fail)"
  capture "retired-names-negative-$fx" fail node scripts/gates/retired-names.mjs "gates/fixtures/negative/retired-names/$fx"
done

log "gate: retired-names — POSITIVE FIXTURE (ordinary French, the canon name with a possessive, must pass)"
capture retired-names-legal pass node scripts/gates/retired-names.mjs gates/fixtures/retired-names-legal

# The no-argument run reads every tracked file except the left-out paths, and
# no fixture run reads that list. This builds a throwaway git repository with
# the gate and one clean tracked file, plants the retired name in ONE tracked
# file at a time, and requires a refusal outside the list and a pass inside
# it, so both edges of the list are pinned.
SCOPE_TMP="$(mktemp -d)"
cleanup_scope() { rm -rf "$SCOPE_TMP"; }
trap cleanup_scope EXIT
SCOPE_LINE="$(printf 'Ouvrir Mo%s Shop' n)"
probe_scope() {
  # probe_scope <pass|fail> <the one tracked path that carries the name>
  local expected="$1" rel="$2" repo="$SCOPE_TMP/repo"
  rm -rf "$repo"; mkdir -p "$repo/scripts/gates" "$repo/$(dirname "$rel")"
  cp scripts/gates/retired-names.mjs "$repo/scripts/gates/retired-names.mjs"
  printf 'clean\n' > "$repo/clean.txt"
  printf '%s\n' "$SCOPE_LINE" > "$repo/$rel"
  git -C "$repo" init -q && git -C "$repo" add -A
  log "gate: retired-names — the name planted in $rel only, in a throwaway repository (must $expected)"
  capture "retired-names-scope-$(printf '%s' "$rel" | tr '/.' '__')" "$expected" bash -c 'cd "$1" && node scripts/gates/retired-names.mjs' _ "$repo"
}
for rel in apps/x.ts services/x.ts packages/x.ts scripts/x.sh README.md docs/runbooks/x.md; do probe_scope fail "$rel"; done
for rel in design-reference/x.jsx docs/Sera-Build-Spec.md; do probe_scope pass "$rel"; done
cleanup_scope
trap - EXIT

# AUDIT-B+1 F2 (verifier MAJOR 1) — EVERY PATTERN INDIVIDUALLY LOAD-BEARING.
# The fixtures fail on the SET of patterns. Measured: deleting the `solde…`
# pattern — the exact identifier this whole slice exists for — left every
# fixture red anyway, because siblings still fired. CI would not have noticed
# the law being un-enforced. This gate fails if ANY pattern stops being
# exercised by a fixture line.
log "gate: fr-pattern-coverage — every banned pattern is exercised by a fixture (must pass)"
capture fr-pattern-coverage pass node scripts/gates/fr-pattern-coverage.mjs

# Law 4 in Shop+ / Séra (founder ruling 2026-08-06). Both specs carry « zero
# seller deposit » as a CI-enforced cross-cutting invariant, and neither repo had
# any gate for it — a verifier planted sellerDeposit/cautionVendeurFcfa and NO
# gate changed verdict. These are NOT copies of the boutik-plus files: run those
# here and they fail on 87 lines of correct shipped code (requiredDeposit is the
# canonical BUYER pay-at-door field; « Au dépôt » is a warehouse; « rien n'a été
# débité » is buyer reassurance). Bound to the earner instead.
log "gate: no-seller-deposit — repo source (must pass)"
capture no-seller-deposit-positive pass node scripts/gates/no-seller-deposit.mjs

log "gate: no-seller-deposit — NEGATIVE FIXTURE (deposit demanded of an earner, must fail)"
capture no-seller-deposit-negative fail node scripts/gates/no-seller-deposit.mjs gates/fixtures/negative/no-seller-deposit

log "gate: no-seller-deposit — FRENCH FIXTURE ALONE (must fail)"
capture no-seller-deposit-negative-fr fail node scripts/gates/no-seller-deposit.mjs gates/fixtures/negative/no-seller-deposit/caution-vendeur.fr.ts

log "gate: no-seller-debit — repo source (must pass)"
capture no-seller-debit-positive pass node scripts/gates/no-seller-debit.mjs

log "gate: no-seller-debit — NEGATIVE FIXTURE (money taken back from an earner, must fail)"
capture no-seller-debit-negative fail node scripts/gates/no-seller-debit.mjs gates/fixtures/negative/no-seller-debit

log "gate: no-seller-debit — FRENCH FIXTURE ALONE (must fail)"
capture no-seller-debit-negative-fr fail node scripts/gates/no-seller-debit.mjs gates/fixtures/negative/no-seller-debit/retenue-vendeur.fr.ts

# The coverage gate had NO negative demonstration — the board proved it could
# pass, never that it could fail, which is how a hole in IT would ship. This
# corrupts the roster in a temp copy and requires a refusal.
log "gate: fr-pattern-coverage — NEGATIVE (a gutted roster must be refused)"
ROSTER_BAK="$(mktemp)"
cp gates/pattern-roster.json "$ROSTER_BAK"
restore_roster() { cp "$ROSTER_BAK" gates/pattern-roster.json; rm -f "$ROSTER_BAK"; }
trap restore_roster EXIT
node -e 'const f="gates/pattern-roster.json";const fs=require("fs");const r=JSON.parse(fs.readFileSync(f,"utf8"));const k=Object.keys(r)[0];r[k][0].regex="/zzgutted/";fs.writeFileSync(f,JSON.stringify(r,null,2));'
capture fr-pattern-coverage-negative fail node scripts/gates/fr-pattern-coverage.mjs
restore_roster
trap - EXIT

# AUDIT-B+1 F2 — THE FRENCH FIXTURES, SCANNED ONE FILE AT A TIME.
# Scanning the whole negative DIRECTORY cannot prove the French half works: the
# English fixture beside it fails too, so the directory stays red even if every
# French pattern is deleted. Measured — that mutation passed the directory scan.
# Each French fixture is therefore scanned ALONE, and its prose is written in
# French precisely so no English pattern can be what makes it fail.
log "gate: no-wallet-no-funds — FRENCH FIXTURE ALONE (soldeVendeur/crediter, must fail)"
capture no-wallet-no-funds-negative-fr fail node scripts/gates/no-wallet-no-funds.mjs gates/fixtures/negative/no-wallet-no-funds/solde-vendeur.fr.ts

log "gate: single-level — FRENCH FIXTURE ALONE (second level in French, must fail)"
capture single-level-negative-fr fail node scripts/gates/single-level.mjs gates/fixtures/negative/single-level/reseau-multi-niveau.fr.ts

log "gate: French Voice copy-lint — rider-app catalog (must pass)"
capture copy-lint-rider-positive pass pnpm exec copy-lint apps/rider-app/i18n/catalog.json

log "gate: French Voice copy-lint — dispatch-console catalog (must pass)"
capture copy-lint-console-positive pass pnpm exec copy-lint apps/dispatch-console/i18n/catalog.json

# AUDIT-B+1 F12, verifier round 3 — THE GATE THAT MAKES THE PIN LIVE.
# Without a fixture whose ONLY violation is a stem F12 added, reverting the
# @platform/i18n pin to the pre-F12 package leaves this board GREEN while the
# audit's bureaucratic escape passes again — proven by execution. Enforced by
# construction, not by discipline (§4).
log "gate: French Voice copy-lint — NEGATIVE FIXTURE (administrative register, F12 — must fail)"
capture copy-lint-administrative fail pnpm exec copy-lint gates/fixtures/negative/catalog.administrative-register.json

# AUDIT-B+2 F-90 (LISTER-VRAI-1, 2026-09-30) — the banned words in every form.
# §10.5 bans « séquestre » / "escrow", but the lint matched one spelling:
# « séquestrées », « escrowed » and « conformément aux » passed. The canon list
# gained their inflections (platform-contracts cfff2c5). This fixture's ONLY
# violations are those inflections — it PASSES under every earlier i18n pin
# (measured against 199bc2a and a418ca4) — so a pin regression turns the board
# red, the way the F12 fixture above guards F12.
log "gate: French Voice copy-lint — NEGATIVE FIXTURE (banned words in every form, F-90 — must fail)"
capture copy-lint-inflections fail pnpm exec copy-lint gates/fixtures/negative/catalog.inflections.json

# ACCENTS-INVISIBLES-1 (2026-11-27) — the banned words without their accent or
# with a hidden character. The canon lint now compares both sides folded
# (accents and invisible format characters removed; platform-contracts
# 34c1569). This fixture's ONLY violations are spellings the earlier pin lets
# through (measured against cfff2c5: 0 violations) — so a pin regression turns
# the board red, the way the F-90 fixture above guards F-90.
log "gate: French Voice copy-lint — NEGATIVE FIXTURE (no accent, hidden characters — must fail)"
capture copy-lint-accents fail pnpm exec copy-lint gates/fixtures/negative/catalog.accents.json

log "gate: French Voice copy-lint — NEGATIVE FIXTURE (veuillez/séquestre + marketing-in-money + Mooré-in-instruction, must fail)"
capture copy-lint-negative fail pnpm exec copy-lint gates/fixtures/negative/catalog.negative.json

# THE VERSION IS READ, NOT TYPED (the canon repo's own law): it was hardcoded here
# as 3.13.0 and the 3.15.0 repin (DECOUVERTE-RETIREE-1) tripped over it — the
# INSTALLED package is the one truth, and the drift-check compares against it.
CANON_VERSION="$(node -p "require('@platform/contracts/package.json').version")"
log "canon version installed: $CANON_VERSION"
log "gate: contracts drift-check — honest /docs copy vs pinned canon manifest (must pass)"
capture drift-check-positive pass pnpm exec drift-check docs --pinned-version "$CANON_VERSION"

log "gate: contracts drift-check — TAMPERED doc (must fail)"
DRIFT_TMP="$(mktemp -d)"
cp -r docs "$DRIFT_TMP/docs"
printf '\nrogue edit — this consumer copy drifted from canon\n' >> "$DRIFT_TMP/docs/Sera-Build-Spec.md"
capture drift-check-negative fail pnpm exec drift-check "$DRIFT_TMP/docs" --pinned-version "$CANON_VERSION"
rm -rf "$DRIFT_TMP"

log "dispatch console — Playwright harness (shell boots on the sera theme)"
capture playwright-e2e pass pnpm --filter @sera/dispatch-console test:e2e

# ═══ RELEASES STAY SAFE — the release chain, its guard, the publish rule, the daily watch ═══
# Ported from Boutik+: actions pinned, no npx beyond the named exact one,
# permissions declared, no secret pasted into a script, every service release
# starts with its guard. Each negative fixture breaks ONE rule and is scanned
# alone, so every rule is shown failing by itself.
log "gate: deploy-chain-locked — the repo's workflows (must pass)"
capture deploy-chain-locked-positive pass node scripts/gates/deploy-chain-locked.mjs

log "gate: deploy-chain-locked — POSITIVE FIXTURE (a legal deploy workflow, must pass)"
capture deploy-chain-locked-legal pass node scripts/gates/deploy-chain-locked.mjs gates/fixtures/deploy-chain-legal.yml

for fx in gates/fixtures/negative/deploy-chain/*.yml; do
  n="$(basename "$fx" .yml)"
  log "gate: deploy-chain-locked — NEGATIVE FIXTURE ALONE ($n, must fail)"
  capture "deploy-chain-locked-negative-$n" fail node scripts/gates/deploy-chain-locked.mjs "$fx"
done

# The release rules: a service release starts with its guard and waits in
# `production`; an app publish follows a green ci on main and never cancels;
# the rollback only rolls back; the board runs daily. One legal folder, and
# one negative folder per rule, each breaking that rule alone.
log "gate: deploy-chain-locked — POSITIVE FIXTURE (a legal set of release workflows, must pass)"
capture release-chain-legal pass node scripts/gates/deploy-chain-locked.mjs gates/fixtures/release-chain-legal

for fx in gates/fixtures/negative/release-chain/*/; do
  n="$(basename "$fx")"
  log "gate: deploy-chain-locked — NEGATIVE RELEASE FIXTURE ALONE ($n, must fail)"
  capture "release-chain-negative-$n" fail node scripts/gates/deploy-chain-locked.mjs "$fx"
done

# The guard, the publish decision and the watch run only on GitHub; each proof
# drives the REAL script against a local repository and local stand-ins.
log "gate: release-guard — proof of the first step of every service release (must pass)"
capture release-guard-proof pass node scripts/gates/release-guard-proof.mjs

log "gate: publish-decision — proof of the first step of every app publish (must pass)"
capture publish-decision-proof pass node scripts/gates/publish-decision-proof.mjs

log "gate: live-watch — proof of the « live runs main » watch, three times a day (must pass)"
capture live-watch-proof pass node scripts/gates/live-watch-proof.mjs

log "gate: watch-age — proof of the « last passed » line each watch prints first (must pass)"
capture watch-age-proof pass node scripts/gates/watch-age-proof.mjs
log "gate: rollback — decide, the floors, the deploy stamp, and the rollback's own script driven on stand-ins (must pass)"; capture rollback-proof pass node --test 'scripts/rollback/*.test.mjs'

# LIBRARY WARNINGS (founder's card 2026-12-03, « What runs on the servers ») —
# the libraries the services and the shared packages run carry no published
# security warning. The same file as canon's. It asks the registry live, and
# fails closed when no report comes back. The rider app's build tools and the
# test tools are out of this scope; their count is printed on every run.
LW=gates/fixtures/library-warnings
log "gate: library warnings — the services' and shared packages' libraries, asked live (must pass)"
capture library-warnings-positive pass node scripts/gates/library-warnings.mjs --scope . --scope services/ --scope packages/
log "gate: library warnings — NEGATIVE, live: a workspace holding a release with published warnings (must fail)"
capture library-warnings-negative-live fail node scripts/gates/library-warnings.mjs --dir "$LW/atelier" --scope .
log "gate: library warnings — NEGATIVE, live: only a lowest-level warning, with the machine set to ask for serious ones only (must fail)"
capture library-warnings-negative-live-low fail env npm_config_audit_level=critical node scripts/gates/library-warnings.mjs --dir "$LW/atelier-faible" --scope .
log "gate: library warnings — NEGATIVE, saved reports: a warning under a package, under the root (must fail)"
capture library-warnings-negative-package fail node scripts/gates/library-warnings.mjs --report "$LW/dans-le-perimetre.json" --scope . --scope services/ --scope packages/
capture library-warnings-negative-root fail node scripts/gates/library-warnings.mjs --report "$LW/racine.json" --scope . --scope services/ --scope packages/
log "gate: library warnings — NEGATIVE: a warning that names no path is counted, never set aside (must fail)"
capture library-warnings-negative-no-path fail node scripts/gates/library-warnings.mjs --report "$LW/sans-chemin.json" --scope . --scope services/ --scope packages/
log "gate: library warnings — NEGATIVE: no report, or an answer that is not a report, is a red, never « nothing found » (must exit 2: the check could not run)"
capture library-warnings-negative-no-report 2 node scripts/gates/library-warnings.mjs --report "$LW/pas-un-rapport.json" --scope . --scope services/ --scope packages/
capture library-warnings-negative-list-report 2 node scripts/gates/library-warnings.mjs --report "$LW/rapport-liste.json" --scope . --scope services/ --scope packages/
capture library-warnings-negative-missing-report 2 node scripts/gates/library-warnings.mjs --report "$LW/absent.json" --scope . --scope services/ --scope packages/
log "gate: library warnings — CONTROL: a warning only under an app's build tools is out of scope (must pass)"
capture library-warnings-out-of-scope pass node scripts/gates/library-warnings.mjs --report "$LW/hors-perimetre.json" --scope . --scope services/ --scope packages/

if [ $FAILED -ne 0 ]; then
  echo ""
  echo "ONE OR MORE GATES FAILED"
  exit 1
fi
echo ""
echo "ALL GATES GREEN (positives passed; every negative fixture failed as required)"
