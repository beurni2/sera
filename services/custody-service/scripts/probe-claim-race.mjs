/**
 * ═══ THE CLAIM-RACE PROBE — the evidence the test suite cannot produce ═══
 *
 * Run:  node scripts/probe-claim-race.mjs      (from services/custody-service,
 *                                               after `pnpm bundle:worker`)
 *
 * WHY THIS EXISTS. SE-LIVE-4a's first cut let EIGHT different orders open
 * custody files over ONE package: `PackageClaimDO` read its stored row,
 * awaited, and decided on the pre-await value. This probe is what found it.
 * The same race is pinned as a test in `test/package-claim-race.e2e.test.ts`;
 * this script is kept alongside it because it goes further — it shows each
 * winner's own custody file over the shared package, which is the part that
 * makes the defect matter rather than merely exist.
 *
 * The opens go through logistics' producer door (`/produce/order/open`, its
 * own key), the road that opens custody files live; the founder's door opens
 * none (CLE-GARDE-1). The probe fails unless the opens actually succeed, so a
 * door that refuses every open can never read as « no race ».
 *
 * ⚠ WHAT THE RACE ACTUALLY NEEDS — corrected after round 4 measured it.
 * An earlier version of this header said THREE things were needed « all
 * measured »: a warm runtime, a sweep of trials, and the response bodies read.
 * That was wrong, and it is the belief that let a defective gate ship. Measured
 * across four arms x 3 runs x 100 eight-way trials against the round-1 worker,
 * EVERY arm reproduces: reading the bodies raises the rate roughly 2.4x
 * (26/600 trials vs 11/600), and neither the bodies nor the warm-up is
 * necessary. **Only the sweep of trials is load-bearing** — the event is rare
 * (~1-4 % of trials), so one round of eight proves nothing either way.
 *
 * The warm-up and the body reads are kept because they raise the hit rate, not
 * because they are required.
 *
 * RECORDED RESULTS (JOURNAL.md carries the same numbers):
 *   before the fix: 8 of 8 orders opened a custody file over one package,
 *                   every one able to arm a custody seal
 *   after the fix:  4 runs x 40 trials x 8-way — zero multi-winners
 *
 * To re-check the "before", bundle an older worker and run this again:
 *   git checkout <sha> -- worker/ && pnpm bundle:worker && node scripts/probe-claim-race.mjs
 * (a worker older than the producer door needs this script from its own commit).
 */

import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';

const OPS = 'probe-custody-ops-secret';
const PRODUCE = 'probe-custody-produce-secret';
const auth = { Authorization: `Bearer ${OPS}`, 'Content-Type': 'application/json' };
const produce = { Authorization: `Bearer ${PRODUCE}`, 'Content-Type': 'application/json' };
const TRIALS = Number(process.env.TRIALS ?? 40);
const WIDTH = Number(process.env.WIDTH ?? 8);

const dir = mkdtempSync(join(tmpdir(), 'claim-race-probe-'));
const mf = new Miniflare({
  modules: true,
  script: readFileSync('dist-worker/worker.mjs', 'utf8'),
  compatibilityDate: '2025-07-05',
  compatibilityFlags: ['nodejs_compat'],
  durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
  durableObjectsPersist: dir,
  bindings: { SERA_CUSTODY_OPS_SECRET: OPS, SERA_PRODUCE_SECRET: PRODUCE },
});

// NB: the body is read, not just the status. Measured at ~2.4x the hit rate —
// an amplifier, not a precondition. An earlier comment here claimed skipping
// the read « stopped reproducing » the defect; round 4 disproved that.
const open = async (orderId, packageId) => {
  const res = await mf.dispatchFetch('http://custody/produce/order/open', {
    method: 'POST',
    headers: produce,
    body: JSON.stringify({ orderId, taskId: `task-${orderId}`, packageId, correlationId: `corr-${orderId}`, supplierId: 'sup-probe' }),
  });
  return { status: res.status, text: await res.text() };
};

// Warms the isolate. This RAISES the hit rate; it is not required — the defect
// reproduces without it in about half of runs (see the header).
const warm = await Promise.all(Array.from({ length: 20 }, (_, i) => open(`ord-warm-${i}`, `pkg-warm-${i}`)));
// Twenty distinct orders over twenty distinct packages must each open: if they
// do not, the door refuses opens and a « no multi-winner » would prove nothing.
const refused = warm.filter((r) => r.status < 200 || r.status >= 300);
if (refused.length > 0) {
  console.log(`NOT RUN — ${refused.length} of ${warm.length} warm-up opens did not answer 2xx (first: ${refused[0].status} ${refused[0].text.slice(0, 120)}).`);
  await mf.dispose();
  rmSync(dir, { recursive: true, force: true });
  process.exit(2);
}

let hit = null;
let sansGagnant = 0;
for (let t = 0; t < TRIALS && hit === null; t += 1) {
  const pkg = `pkg-probe-${t}`;
  const orders = Array.from({ length: WIDTH }, (_, i) => `ord-probe-${t}-${i}`);
  const res = await Promise.all(orders.map((o) => open(o, pkg)));
  const winners = orders.filter((_, i) => res[i].status >= 200 && res[i].status < 300);
  if (winners.length === 0) sansGagnant += 1;
  if (winners.length > 1) hit = { t, pkg, orders, winners };
}

if (hit === null && sansGagnant > 0) {
  console.log(`NOT RUN — in ${sansGagnant} of ${TRIALS} trials no open answered 2xx, so the race was never raced.`);
} else if (hit === null) {
  console.log(`OK — no multi-winner in ${TRIALS} trials of ${WIDTH}-way races.`);
} else {
  console.log(`\n*** TRIAL ${hit.t}: ${hit.winners.length} of ${WIDTH} DIFFERENT orders opened a custody file over ${hit.pkg} ***`);
  for (const o of hit.winners) console.log('    winner:', o);
  console.log('\n--- each winner\'s own custody file over the shared package ---');
  for (const o of hit.orders) {
    const led = await mf.dispatchFetch(`http://custody/ops/ledger?orderId=${o}`, { headers: auth });
    if (led.status !== 200) continue;
    const ledger = await led.json();
    console.log(`  ${o}: ledger packageId=${ledger.packageId} custodian=${ledger.currentCustodian}`);
  }
  const ns = await mf.getDurableObjectNamespace('PACKAGE_CLAIM');
  const held = await ns.get(ns.idFromName(hit.pkg)).fetch('https://package/claim', {
    method: 'GET',
    headers: { 'X-Package-Object': hit.pkg },
  });
  console.log('  claim row says:', (await held.text()).slice(0, 200));
}

await mf.dispose();
rmSync(dir, { recursive: true, force: true });
process.exit(hit === null ? (sansGagnant > 0 ? 2 : 0) : 1);
