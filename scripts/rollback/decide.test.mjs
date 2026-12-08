// The rollback decision's own table. Runs with `node --test` (no dependency).
// History is a straight line here: c1 → c2 → c3 → c4 (main), plus a branch
// commit f9 that never reached main. isAncestor(a, b) reads that line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, listReleases, placeVersions } from './decide.mjs';

const sha = (c) => c.padEnd(40, '0');
const C1 = sha('c1'), C2 = sha('c2'), C3 = sha('c3'), C4 = sha('c4'), X9 = sha('f9');
const LINE = [C1, C2, C3, C4];
const isAncestor = (a, b) => {
  if (a === b) return true;
  const i = LINE.indexOf(a), j = LINE.indexOf(b);
  return i !== -1 && j !== -1 && i <= j;
};

// Release c2 was deployed before the stamp: known by id. Its key put shares its etag.
// Release c3 and c4 carry the stamp; each is followed by one key put.
const VERSIONS = [
  { id: 'v-c4-key', createdOn: '2026-12-10T10:05:00Z', triggeredBy: 'secret', etag: 'e4' },
  { id: 'v-c4', createdOn: '2026-12-10T10:00:00Z', message: `${C4} storefront-deploy 150`, triggeredBy: 'upload', etag: 'e4' },
  { id: 'v-hand', createdOn: '2026-12-09T12:00:00Z', triggeredBy: 'upload', etag: 'eh' },
  { id: 'v-x9', createdOn: '2026-12-09T11:00:00Z', message: `${X9} storefront-deploy 149`, etag: 'ex' },
  { id: 'v-c3-key', createdOn: '2026-12-09T10:05:00Z', triggeredBy: 'secret', etag: 'e3' },
  { id: 'v-c3', createdOn: '2026-12-09T10:00:00Z', message: `${C3} storefront-deploy 148`, triggeredBy: 'upload', etag: 'e3' },
  { id: 'v-c2-key', createdOn: '2026-12-08T10:05:00Z', triggeredBy: 'secret', etag: 'e2' },
  { id: 'v-c2', createdOn: '2026-12-08T10:00:00Z', triggeredBy: 'upload', etag: 'e2' },
  { id: 'v-c1', createdOn: '2026-12-07T10:00:00Z', message: C1, triggeredBy: 'upload', etag: 'e1' },
];
const KNOWN = [{ id: 'v-c2', sha: C2, label: 'storefront-deploy 147' }];
const base = (version, extra = {}) => ({
  version,
  floor: { sha: C2, label: 'storefront-deploy 147' },
  known: KNOWN,
  versions: VERSIONS,
  liveId: 'v-c4-key',
  mainSha: C4,
  ...extra,
});
const code = (r) => (r.ok ? 'ok' : r.code);

test('an empty or blank version is refused, never « the one before »', () => {
  assert.equal(code(decide(base(''), isAncestor)), 'version_required');
  assert.equal(code(decide(base('   '), isAncestor)), 'version_required');
  assert.equal(code(decide(base(undefined), isAncestor)), 'version_required');
});

test('a version Cloudflare did not list is refused', () => {
  assert.equal(code(decide(base('v-nowhere'), isAncestor)), 'version_unknown');
});

test('a hand upload is not a release', () => {
  assert.equal(code(decide(base('v-hand'), isAncestor)), 'not_a_release');
});

test('a release built from a commit that never reached main is refused', () => {
  assert.equal(code(decide(base('v-x9'), isAncestor)), 'not_on_main');
});

test('a release below the floor is refused, and the floor is named', () => {
  const r = decide(base('v-c1'), isAncestor);
  assert.equal(code(r), 'below_floor');
  assert.match(r.words, /storefront-deploy 147/);
});

test('the release already live is refused, whichever of its versions is asked for', () => {
  assert.equal(code(decide(base('v-c4-key'), isAncestor)), 'same_release_as_live');
  assert.equal(code(decide(base('v-c4'), isAncestor)), 'same_release_as_live');
});

test('the code upload of a release is refused for its last version, which is named', () => {
  const r = decide(base('v-c3'), isAncestor);
  assert.equal(code(r), 'not_last_of_release');
  assert.match(r.words, /v-c3-key$/);
});

test('the last version of an older release at or above the floor is accepted', () => {
  assert.deepEqual(decide(base('v-c3-key'), isAncestor), {
    ok: true,
    versionId: 'v-c3-key',
    release: { sha: C3, label: 'storefront-deploy 148' },
  });
});

test('the floor release itself, known by id before the stamp, is accepted through its key put', () => {
  const r = decide(base('v-c2-key'), isAncestor);
  assert.equal(code(r), 'ok');
  assert.equal(r.release.label, 'storefront-deploy 147');
});

test('a key put made after a rollback finds the old code it copied, not the newest release', () => {
  // Live was rolled back to c2, then a key was put: a new date, c2's code.
  const versions = [{ id: 'v-after', createdOn: '2026-12-11T09:00:00Z', triggeredBy: 'secret', etag: 'e2' }, ...VERSIONS];
  const placed = placeVersions(versions, KNOWN);
  assert.equal(placed.get('v-after').sha, C2);
  // …so it is c2's last version now, and c2 is not the live release any more once c4 is live again.
  assert.equal(code(decide(base('v-c2-key', { versions }), isAncestor)), 'not_last_of_release');
  assert.equal(code(decide(base('v-after', { versions }), isAncestor)), 'ok');
});

test('a message alone (a Pages commit hash) places the release under its short sha', () => {
  const versions = [
    { id: 'p2', createdOn: '2026-12-10T00:00:00Z', message: C3 },
    { id: 'p1', createdOn: '2026-12-09T00:00:00Z', message: C2 },
  ];
  const r = decide({ version: 'p1', floor: { sha: C2, label: 'web-deploy 106' }, known: [], versions, liveId: 'p2', mainSha: C4 }, isAncestor);
  assert.deepEqual(r, { ok: true, versionId: 'p1', release: { sha: C2, label: C2.slice(0, 7) } });
});

test('the list shows one line per release, newest first, each with its last version', () => {
  const list = listReleases(VERSIONS, KNOWN).map((g) => [g.label, g.last.id]);
  assert.deepEqual(list, [
    ['storefront-deploy 150', 'v-c4-key'],
    ['storefront-deploy 149', 'v-x9'],
    ['storefront-deploy 148', 'v-c3-key'],
    ['storefront-deploy 147', 'v-c2-key'],
    [C1.slice(0, 7), 'v-c1'],
  ]);
});
