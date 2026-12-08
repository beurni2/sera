#!/usr/bin/env node
// ROLLBACK DECISION — the same file, byte for byte, in Séra, Boutik+ and Shop+.
//
// A rollback points a live service back at a version Cloudflare still holds.
// Before anything changes, this decides whether that version may be used:
// it must belong to a release of main, sit at or above the service's written
// floor (docs/runbooks/rollback-floors.json: the oldest release that never
// misreads what the service stored), not be the release already live, and be
// the LAST version of its release (a release is its code upload plus the key
// puts that follow it, so the last one carries the keys the release left).
// An empty version is refused: « the one before » was usually the same release.
//
// It decides only. Reading Cloudflare, git and the switch itself stay in the
// workflow, which feeds this a JSON input and acts only on `ok: true`.
//
// How a version finds its release, in order:
//   1. its message, written by the deploy: "<40-hex sha>" or "<sha> <workflow> <run>";
//   2. the floors file's `known` list (releases deployed before the stamp existed);
//   3. the same script etag as an older version that already has a release
//      (a key put copies the code it was made on).
// A version none of these place is not a release, and is refused.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MESSAGE = /^([0-9a-f]{40})(?: (\S+) (\d+))?$/;

const WORDS = {
  version_required: 'Give the version to go back to: copy it from the list. An empty version is never used.',
  version_unknown: 'That version is not in the list Cloudflare gave. Copy one from the list.',
  not_a_release: 'That version is not a release (a hand upload or a restore run). Pick a release from the list.',
  not_on_main: 'That version was built from code that is not on main. Pick a release from the list.',
  below_floor: 'That release is below this service\'s floor: it would misread what the service stored. Pick a release at or above the floor.',
  same_release_as_live: 'That version is the release already live: nothing would change. Pick an older release.',
  not_last_of_release: 'Use the last version of that release, so its keys come back as the release left them:',
};

function placeByMessage(message) {
  const m = typeof message === 'string' ? MESSAGE.exec(message.trim()) : null;
  if (m === null) return null;
  return { sha: m[1], label: m[2] !== undefined ? `${m[2]} ${m[3]}` : m[1].slice(0, 7) };
}

/** Every version's release (or null), oldest first so a key put finds its upload. */
export function placeVersions(versions, known) {
  const byId = new Map((known ?? []).map((k) => [k.id, { sha: k.sha, label: k.label }]));
  const oldestFirst = [...versions].sort((a, b) => String(a.createdOn).localeCompare(String(b.createdOn)));
  const placed = new Map();
  const byEtag = new Map();
  for (const v of oldestFirst) {
    let release = placeByMessage(v.message) ?? byId.get(v.id) ?? null;
    if (release === null && typeof v.etag === 'string' && v.etag !== '') release = byEtag.get(v.etag) ?? null;
    placed.set(v.id, release);
    if (release !== null && typeof v.etag === 'string' && v.etag !== '') byEtag.set(v.etag, release);
  }
  return placed;
}

/** Releases newest first, each with its last version. */
export function listReleases(versions, known) {
  const placed = placeVersions(versions, known);
  const groups = new Map();
  for (const v of versions) {
    const r = placed.get(v.id);
    if (r === null || r === undefined) continue;
    const g = groups.get(r.sha);
    if (g === undefined || String(v.createdOn) > String(g.last.createdOn)) {
      groups.set(r.sha, { sha: r.sha, label: g?.label ?? r.label, last: v });
    }
  }
  return [...groups.values()].sort((a, b) => String(b.last.createdOn).localeCompare(String(a.last.createdOn)));
}

/**
 * input: { version, floor: {sha,label}, known: [{id,sha,label}], versions: [{id,createdOn,message,triggeredBy,etag}],
 *          liveId, mainSha }
 * isAncestor(a, b): true when commit a is b or an ancestor of b.
 */
export function decide(input, isAncestor) {
  const refuse = (code, extra) => ({ ok: false, code, words: extra === undefined ? WORDS[code] : `${WORDS[code]} ${extra}` });
  const version = typeof input.version === 'string' ? input.version.trim() : '';
  if (version === '') return refuse('version_required');
  const versions = Array.isArray(input.versions) ? input.versions : [];
  const target = versions.find((v) => v.id === version);
  if (target === undefined) return refuse('version_unknown');
  const placed = placeVersions(versions, input.known);
  const release = placed.get(target.id);
  if (release === null || release === undefined) return refuse('not_a_release');
  if (!isAncestor(release.sha, input.mainSha)) return refuse('not_on_main');
  if (!isAncestor(input.floor.sha, release.sha)) return refuse('below_floor', `(floor: ${input.floor.label})`);
  const live = placed.get(input.liveId);
  if (live !== null && live !== undefined && live.sha === release.sha) return refuse('same_release_as_live');
  const group = listReleases(versions, input.known).find((g) => g.sha === release.sha);
  if (group !== undefined && group.last.id !== target.id) return refuse('not_last_of_release', group.last.id);
  return { ok: true, versionId: target.id, release: { sha: release.sha, label: release.label } };
}

function gitIsAncestor(a, b) {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', a, b], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const mode = process.argv[2] ?? 'decide';
  if (mode === 'list') {
    process.stdout.write(`${JSON.stringify(listReleases(input.versions ?? [], input.known).map((g) => ({
      label: g.label,
      sha: g.sha,
      lastVersionId: g.last.id,
      createdOn: g.last.createdOn,
      live: (placeVersions(input.versions ?? [], input.known).get(input.liveId) ?? {}).sha === g.sha,
      belowFloor: !gitIsAncestor(input.floor.sha, g.sha),
    })))}\n`);
  } else {
    process.stdout.write(`${JSON.stringify(decide(input, gitIsAncestor))}\n`);
  }
}
