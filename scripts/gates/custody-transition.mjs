#!/usr/bin/env node
// CI gate: custody-after-verification-and-seal (SE-I05: « Custody begins only
// after rider pickup verification (objective conformity) AND custody-seal
// registration »). Drives the REAL CustodySpine (built dist), as
// door-custody-gate.mjs does: the fixture describes a pickup, the gate replays
// it through the spine, then asks the spine and its ledger what happened.
// Exit 0 = a lawful pickup, and custody began: the ledger names the courier.
// Exit 1 = an unlawful pickup REFUSED CLOSED for the rule it breaks: custody
//          still with the seller, no seal entry, no custody event.
// Exit 2 = fail-open (custody began on an unlawful pickup), a lawful pickup
//          refused, a refusal for another reason, a crash (the built spine
//          missing or not loadable, a throw while replaying the pickup, or
//          while reading the spine and its ledger after it), or unusable input.
//
// « Lawful » is read from the fixture's own inputs, never from the spine:
// verifyPickup called with the armed code and every check answered yes, and a
// non-empty seal equal to the armed one when a seal was armed for the order.
//
// The canon PickupVerification parse this gate used to run is gone: the
// fixture no longer carries a verification. The spine builds one from the
// rider's answers and runs PickupVerificationSchema.parse itself
// (pickup-verification-policy.ts), and a check outside the policy (GPS, a
// self-declaration) is refused there as `check_not_in_policy`.
//
// WHAT THIS LINE DOES NOT PROVE. With no seal armed for the order (FIRST-USE
// BINDING), the spine registers whatever id it is handed, an empty one
// included. The rider's route refuses a blank seal before the spine
// (custody-do.ts, `isBoundedStr`); services/custody-service/test/
// sceau-vide.e2e.test.ts pins that refusal on the real Worker. The seal
// negative here is a seal armed for the order and none presented.
import { readFileSync } from 'node:fs';

// Loaded here, not by a static import: a missing build would exit 1, which a
// negative line reads as « refused closed ».
let CustodySpine;
try {
  ({ CustodySpine } = await import('../../services/custody-service/dist/custody-spine.js'));
} catch (e) {
  console.error(`harness crashed: cannot load the built CustodySpine (run pnpm build): ${e.message}`);
  process.exit(2);
}

const path = process.argv[2];
if (!path) { console.error('usage: custody-transition.mjs <pickup.json>'); process.exit(2); }
let fixture;
try { fixture = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { console.error(`unreadable fixture: ${e.message}`); process.exit(2); }

const vp = fixture?.verifyPickup;
const armedSealId = fixture?.armedSealId;
const sealId = fixture?.beginCustody?.custodySealId;
if (
  typeof vp !== 'object' || vp === null || typeof vp.call !== 'boolean' ||
  (vp.call && (typeof vp.presentedCode !== 'string' || typeof vp.policyVersion !== 'string' ||
    typeof vp.checkResults !== 'object' || vp.checkResults === null ||
    !Object.values(vp.checkResults).every((v) => typeof v === 'boolean'))) ||
  !(armedSealId === null || typeof armedSealId === 'string') ||
  typeof sealId !== 'string'
) {
  console.error(`${path} is not a pickup fixture {verifyPickup:{call,presentedCode,policyVersion,checkResults}, armedSealId, beginCustody:{custodySealId}}`);
  process.exit(2);
}

const T = '2026-07-10T12:00:00.000Z';
const CHAIN = { order_id: 'order-1', task_id: 'task-1', package_id: 'pkg-1', correlation_id: 'corr-1' };
const SUPPLIER = 'sup-1';
const RIDER = 'r-1';
const PICKUP_CODE = 'pvc-1';
const CUSTODY_EVENTS = ['pickup.custody_seal_registered.v1', 'custody.transferred_to_courier.v1'];
const REFUSALS_FOR = {
  verification: ['verification_not_accepted'],
  seal: ['seal_missing_or_mismatched', 'seal_already_used'],
};

const broken = [];
if (!vp.call || vp.presentedCode !== PICKUP_CODE || !Object.values(vp.checkResults).every((v) => v === true)) broken.push('verification');
if (sealId === '' || (armedSealId !== null && armedSealId !== sealId)) broken.push('seal');

let spine;
let begun;
try {
  spine = new CustodySpine(CHAIN, SUPPLIER);
  const arm = (kind, secret) => {
    if (!spine.secrets.register(kind, CHAIN.order_id, secret).ok) throw new Error(`arming ${kind} refused`);
  };
  arm('pickup_verification_code', PICKUP_CODE);
  if (armedSealId !== null) arm('custody_seal', armedSealId);
  spine.establishSellerCustody(T);
  if (vp.call) {
    spine.verifyPickup({
      orderId: CHAIN.order_id, riderId: RIDER, checkResults: vp.checkResults, dwellSec: 150,
      evidenceBundleId: 'eb-pickup-1', policyVersion: vp.policyVersion,
    }, vp.presentedCode, T);
  }
  begun = spine.beginCustody({ riderId: RIDER, verificationOrderId: CHAIN.order_id, custodySealId: sealId, sealPhotoRefs: [], at: T });
} catch (e) {
  console.error(`harness crashed: ${e.message}`);
  process.exit(2);
}

let custodian;
let courierHolds;
let sealEntries;
let custodyEvents;
let facts;
try {
  custodian = spine.ledger.currentCustodian(CHAIN.package_id);
  courierHolds = spine.courierHoldsCustody();
  sealEntries = spine.ledger.all().filter((e) => e.kind === 'custody_seal_registered').length;
  custodyEvents = spine.allEvents().map((e) => e.name).filter((n) => CUSTODY_EVENTS.includes(n));
  facts = `begin=${begun.ok ? 'ok' : begun.reason} custodian=${custodian} courierHolds=${courierHolds} sealEntries=${sealEntries} custodyEvents=[${custodyEvents.join(', ')}]`;
} catch (e) {
  console.error(`harness crashed reading the spine after the replay: ${e.message}`);
  process.exit(2);
}

if (broken.length > 0) {
  const moved = begun.ok || custodian !== `seller:${SUPPLIER}` || courierHolds || sealEntries > 0 || custodyEvents.length > 0;
  if (moved) {
    console.error(`FAIL-OPEN: custody moved on a pickup without ${broken.join(' and ')} (SE-I05) — ${facts}`);
    process.exit(2);
  }
  if (!broken.some((rule) => REFUSALS_FOR[rule].includes(begun.reason))) {
    console.error(`custody-transition ERROR — refused for '${begun.reason}', not for the rule this pickup breaks (${broken.join(', ')}); the line proves nothing — ${facts}`);
    process.exit(2);
  }
  console.error(`VIOLATION (caught, refused closed): ${begun.reason} — a pickup without ${broken.join(' and ')}; custody stays with the seller, no seal entry, no custody event (SE-I05)`);
  process.exit(1);
}
if (!begun.ok) {
  console.error(`custody-transition ERROR — a lawful pickup was refused (${begun.reason}); check the fixture's answers against policy ${vp.policyVersion} — ${facts}`);
  process.exit(2);
}
if (custodian !== `courier:${RIDER}` || !courierHolds || sealEntries !== 1 || CUSTODY_EVENTS.some((n) => !custodyEvents.includes(n))) {
  console.error(`custody-transition ERROR — beginCustody said ok but the ledger disagrees — ${facts}`);
  process.exit(2);
}
console.log(`custody-transition OK — verification accepted + seal ${sealId} registered on the REAL CustodySpine; the ledger names ${custodian} (SE-I05)`);
process.exit(0);
