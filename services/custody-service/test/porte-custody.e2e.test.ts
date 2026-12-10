import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * ═══ PORTE-CUSTODY part A — THE §6.3 DOOR STAGE, OVER THE REAL WORKER ═══
 *
 * The spine has held the door laws since WO-2.4 (`recordDoorInspection`,
 * `consumeDoorPaidSignal` — ~250 tests, all spine-direct) and NO route
 * reached them: a pay-at-door order's drop refused `inspection_not_accepted`
 * forever. « A port that exists is not a port that is called. » These tests
 * drive the REAL bundled Worker (miniflare, real DO storage) through the two
 * new wires and ask the LEDGER for the outcome:
 *
 *   · `/rider/door/inspection` — the rider records the OBSERVABLE session
 *     (SE-I11 bans only PAYMENT assertion; an inspection asserts none).
 *   · `/produce-shop/door-signal` — Shop+ forwards the provider-actored
 *     `payment.door_leg_confirmed.v1`; the SPINE judges the actor class
 *     itself, refuse-closed.
 *
 * The conservative fallback category `uncategorised_conservative` (founder
 * ruling 2026-08-14, decision b) is the category under test: a category-less
 * product inspects outer packaging only.
 */

const SCRIPT = 'dist-worker/worker.mjs';
const OPS = 'test-ops-secret-porte-0001';
const PRODUCE_KEY = 'test-produce-secret-porte-0001';
const SHOP_ARM_KEY = 'test-shop-arm-secret-porte-0001';
const VERIFY_KEY = 'test-rider-verify-secret-porte';

const RIDER = 'rider-porte-0001';
const RIDER_CODE = 'SR-PORTE-PERSONAL-0001';

const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };
const T = '2026-08-14T09:00:00.000Z';

const dirs: string[] = [];
function freshDir(tag: string): string {
  const d = mkdtempSync(join(tmpdir(), `custody-porte-${tag}-`));
  dirs.push(d);
  return d;
}
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

type Json = Record<string, unknown>;

function logisticsStub() {
  return async (request: Request): Promise<Response> => {
    const auth = request.headers.get('Authorization') ?? '';
    if (auth !== `Bearer ${VERIFY_KEY}`) return Response.json({ error: 'unauthorized' }, { status: 401 });
    if (new URL(request.url).pathname !== '/verify/rider-code') {
      return Response.json({ ok: false, reason: 'not_found' }, { status: 404 });
    }
    const body = (await request.json().catch(() => null)) as Json | null;
    // As logistics-do.ts answers: the course question only when an order is named. The one rider here holds the course.
    if (String(body?.['code'] ?? '') === RIDER_CODE) return Response.json(body?.['orderId'] === undefined ? { ok: true, riderId: RIDER } : { ok: true, riderId: RIDER, courseAcceptee: true });
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  };
}

/** The Shop+ wires are deliberately UNWIRED here (no SHOP_PROGRESS binding,
 *  no course-livrée secret): the outbox rows come to their honest
 *  `unsendable_no_config` rest, which the vrai-route suite already pins. This
 *  file is about the DOOR stage, not the wires. */
function boot(dir: string): Miniflare {
  return new Miniflare({
    modules: true,
    scriptPath: SCRIPT,
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: dir,
    serviceBindings: { LOGISTICS: logisticsStub() },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: OPS,
      SERA_RIDER_VERIFY_SECRET: VERIFY_KEY,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SHOP_ARM_SECRET: SHOP_ARM_KEY,
    },
  });
}

async function call(mf: Miniflare, method: string, path: string, auth: string, body?: unknown): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://custody${path}`, {
    method,
    headers: { Authorization: `Bearer ${auth}`, 'Content-Type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: Json = {};
  try { json = JSON.parse(text) as Json; } catch { json = { __raw: text.slice(0, 200) }; }
  return { status: res.status, json };
}

/** A well-formed provider event, the shape Shop+ forwards (door-flow.test.ts
 *  builds the identical one through PlatformEventSchema.parse). */
function doorSignalEvent(orderId: string, commandId: string, actor = 'shop:commerce-core'): Json {
  return {
    name: 'payment.door_leg_confirmed.v1',
    envelope: {
      command_id: commandId, correlation_id: `corr-${orderId}`, aggregateVersion: 1,
      actor, serverTime: T, version: '1',
    },
    payload: {
      provider: 'sandbox-provider', payment_attempt_id: `payatt-${commandId}`, collectRef: `collect-${orderId}`,
      amount: 11_500, fee: 0, status: 'captured', order_id: orderId, redelivery: 0,
    },
  };
}

/** Open the chain in DOOR MODE through the producer doors — the exact roads
 *  logistics and Shop+ drive live — and arm the two machine secrets. */
async function doorModeArmed(mf: Miniflare, orderId: string, pickup: string, drop: string): Promise<void> {
  expect((await call(mf, 'POST', '/produce/order/open', PRODUCE_KEY, {
    orderId,
    taskId: `task-${orderId}`,
    packageId: `pkg-${orderId}`,
    correlationId: `corr-${orderId}`,
    supplierId: 'supplier-porte-1',
    paymentMode: 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR',
  })).status).toBe(200);
  expect((await call(mf, 'POST', '/produce/secrets/arm', PRODUCE_KEY, {
    orderId, command_id: `arm-p-${orderId}`, kind: 'pickup_verification_code', secret: pickup,
  })).status).toBe(200);
  expect((await call(mf, 'POST', '/produce-shop/secrets/arm', SHOP_ARM_KEY, {
    orderId, command_id: `arm-d-${orderId}`, kind: 'buyer_drop_code', secret: drop,
  })).status).toBe(200);
}

/** Verified, custody begun (register-at-begin seal), evidence landed —
 *  the order standing at the buyer's door. */
async function atTheDoor(mf: Miniflare, orderId: string, pickup: string, seal: string): Promise<void> {
  expect((await call(mf, 'POST', '/rider/verification', RIDER_CODE, {
    orderId, command_id: `v-${orderId}`, presentedPickupCode: pickup,
    checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${orderId}`,
  })).status).toBe(200);
  expect((await call(mf, 'POST', '/rider/custody/begin', RIDER_CODE, {
    orderId, command_id: `b-${orderId}`, custodySealId: seal, sealPhotoRefs: [],
  })).status).toBe(200);
  // On the road, then at her door: every door act comes after the arrival.
  expect((await call(mf, 'POST', '/rider/transit/depart', RIDER_CODE, { orderId, command_id: `dep-${orderId}` })).status).toBe(200);
  expect((await call(mf, 'POST', '/rider/transit/arrive', RIDER_CODE, { orderId, command_id: `arr-${orderId}` })).status).toBe(200);
  expect((await call(mf, 'POST', '/rider/delivery/evidence', RIDER_CODE, {
    orderId, command_id: `e-${orderId}`,
    bundle: { taskId: `task-${orderId}`, packageId: `pkg-${orderId}`, custodySealId: seal, artifacts: [], capturedAt: T },
  })).status).toBe(200);
}

const inspection = (orderId: string, commandId: string, over: Json = {}): Json => ({
  orderId,
  command_id: commandId,
  inspectionCategory: 'uncategorised_conservative',
  packageOpened: false,
  manufacturerSealOpened: false,
  custodySealIntact: true,
  buyerAccepts: true,
  startedAt: T,
  completedAt: T,
  evidenceBundleId: `eb-door-${orderId}`,
  ...over,
});

describe('PORTE-CUSTODY — the full door sequence over the WORKER, never spine-direct', () => {
  const O = 'ord-porte-route';
  const PICKUP = 'PICKUP-PORTE-0001';
  const SEAL = 'SEAL-PORTE-0001';
  const DROP = 'DROP-PORTE-7391';
  const dir = freshDir('route');

  it('drop refuses until inspected, refuses until provider-paid, then hands custody to the customer — and the two new commands replay across a rebuild', async () => {
    const mf = boot(dir);
    await doorModeArmed(mf, O, PICKUP, DROP);
    await atTheDoor(mf, O, PICKUP, SEAL);

    // ① The gate the wire was missing: without an inspection, the drop
    // refuses BY NAME — this was the permanent state before part A.
    const early1 = await call(mf, 'POST', '/rider/delivery/drop', RIDER_CODE, {
      orderId: O, command_id: 'drop-early-1', dropCode: DROP,
    });
    expect(early1.status).toBe(409);
    expect(early1.json).toMatchObject({ ok: false, reason: 'inspection_not_accepted' });

    // ② The rider records the observable session — conservative fallback
    // category, buyer accepts.
    const inspected = await call(mf, 'POST', '/rider/door/inspection', RIDER_CODE, inspection(O, 'insp-1'));
    expect(inspected.status).toBe(200);
    expect(inspected.json).toEqual({ ok: true, kind: 'accepted' });

    // ②a A SECOND inspection is not a second act — one inspection per
    // delivery attempt: the same accord is answered by what was recorded.
    const again = await call(mf, 'POST', '/rider/door/inspection', RIDER_CODE, inspection(O, 'insp-2'));
    expect(again.status).toBe(200);
    expect(again.json).toEqual({ ok: true, kind: 'accepted', duplicate: true });

    // ②b A REPLAYED identical inspection command byte-replays its recorded
    // outcome, marked duplicate — never a second act, never a fresh answer.
    const replayed = await call(mf, 'POST', '/rider/door/inspection', RIDER_CODE, inspection(O, 'insp-1'));
    expect(replayed.status).toBe(200);
    expect(replayed.json).toEqual({ ok: true, kind: 'accepted', duplicate: true });

    // ③ Inspected is not paid: the drop still refuses, by its own name.
    const early2 = await call(mf, 'POST', '/rider/delivery/drop', RIDER_CODE, {
      orderId: O, command_id: 'drop-early-2', dropCode: DROP,
    });
    expect(early2.status).toBe(409);
    expect(early2.json).toMatchObject({ ok: false, reason: 'door_payment_not_confirmed' });

    // ④ Shop+ forwards the provider-actored signal through its own door.
    const paid = await call(mf, 'POST', '/produce-shop/door-signal', SHOP_ARM_KEY, {
      orderId: O, command_id: 'sig-1', event: doorSignalEvent(O, 'evt-sig-1'),
    });
    expect(paid.status).toBe(200);
    expect(paid.json).toEqual({ ok: true, duplicate: false });

    // ④a The signal's replay is absorbed — same command, recorded answer.
    const paidAgain = await call(mf, 'POST', '/produce-shop/door-signal', SHOP_ARM_KEY, {
      orderId: O, command_id: 'sig-1', event: doorSignalEvent(O, 'evt-sig-1'),
    });
    expect(paidAgain.status).toBe(200);
    expect(paidAgain.json).toEqual({ ok: true, duplicate: true });

    // ⑤ Inspect → pay → the buyer's code LAST: custody crosses.
    const drop = await call(mf, 'POST', '/rider/delivery/drop', RIDER_CODE, {
      orderId: O, command_id: 'drop-final', dropCode: DROP,
    });
    expect(drop.status).toBe(200);
    expect(drop.json).toMatchObject({ ok: true, status: 'custody_with_customer' });

    // ASK THE LEDGER, not the response: the customer holds it, the door
    // facts are on the chain, and the head vouches for all of it.
    const ledger = await call(mf, 'GET', `/ops/ledger?orderId=${O}`, OPS);
    expect(ledger.json['currentCustodian']).toBe('customer');
    const results = (ledger.json['entries'] as { kind: string; payload: Json }[])
      .filter((e) => e.kind === 'validation_decision').map((e) => e.payload['result']);
    expect(results).toContain('door_inspection_recorded');
    expect(results).toContain('door_payment_confirmed');
    expect((await call(mf, 'GET', `/ops/ledger/verify?orderId=${O}`, OPS)).json)
      .toMatchObject({ ok: true, valid: true, headMatches: true });

    // ⑥ REBUILD: a fresh object over the same storage replays the whole log —
    // both new command kinds included — and the delivered state answers.
    await mf.dispose();
    const mf2 = boot(dir);
    const deja = await call(mf2, 'POST', '/rider/delivery/drop', RIDER_CODE, {
      orderId: O, command_id: 'drop-after-rebuild', dropCode: DROP,
    });
    expect(deja.status).toBe(200);
    expect(deja.json).toMatchObject({ ok: true, status: 'deja_livree' });
    // The exact-command replay answers verbatim too, marked duplicate.
    const exact = await call(mf2, 'POST', '/rider/delivery/drop', RIDER_CODE, {
      orderId: O, command_id: 'drop-final', dropCode: DROP,
    });
    expect(exact.json).toMatchObject({ ok: true, status: 'custody_with_customer', duplicate: true });
    expect((await call(mf2, 'GET', `/ops/ledger/verify?orderId=${O}`, OPS)).json)
      .toMatchObject({ ok: true, valid: true, headMatches: true });
    expect((await call(mf2, 'GET', `/ops/ledger?orderId=${O}`, OPS)).json['currentCustodian']).toBe('customer');
    await mf2.dispose();
  }, 60_000);
});

describe('PORTE-CUSTODY — the refusal roads, each by its own name', () => {
  it('a wrong-actor signal refuses producer_actor_mismatch, and the alert never rides the HTTP answer', async () => {
    const mf = boot(freshDir('actor'));
    const O = 'ord-porte-actor';
    await doorModeArmed(mf, O, 'PICKUP-ACTOR-1', 'DROP-ACTOR-1');
    await atTheDoor(mf, O, 'PICKUP-ACTOR-1', 'SEAL-ACTOR-1');
    expect((await call(mf, 'POST', '/rider/door/inspection', RIDER_CODE, inspection(O, 'insp-1'))).status).toBe(200);

    // Exact-match law: 'shop:commerce-core-evil' is NOT 'shop:commerce-core'.
    const forged = await call(mf, 'POST', '/produce-shop/door-signal', SHOP_ARM_KEY, {
      orderId: O, command_id: 'sig-evil', event: doorSignalEvent(O, 'evt-evil', 'shop:commerce-core-evil'),
    });
    expect(forged.status).toBe(409);
    expect(forged.json).toEqual({ ok: false, reason: 'producer_actor_mismatch' });
    // The spine RECORDED its reconciliation alert — readable at /events,
    // never in the door's answer.
    const events = (await call(mf, 'GET', `/ops/events?orderId=${O}`, OPS)).json['events'] as { name: string; payload: Json }[];
    const alert = events.find((e) => e.name === 'reconciliation.alert.v1');
    expect(alert?.payload).toMatchObject({ scenario: 'producer_actor_mismatch' });

    // …and the door stays unpaid: the drop still refuses.
    const drop = await call(mf, 'POST', '/rider/delivery/drop', RIDER_CODE, {
      orderId: O, command_id: 'drop-1', dropCode: 'DROP-ACTOR-1',
    });
    expect(drop.status).toBe(409);
    expect(drop.json).toMatchObject({ reason: 'door_payment_not_confirmed' });
    await mf.dispose();
  }, 60_000);

  it('a signal BEFORE any accepted inspection refuses door_signal_not_awaited — inspect-before-pay holds at the wire', async () => {
    const mf = boot(freshDir('unawaited'));
    const O = 'ord-porte-unawaited';
    await doorModeArmed(mf, O, 'PICKUP-UNAW-1', 'DROP-UNAW-1');

    const early = await call(mf, 'POST', '/produce-shop/door-signal', SHOP_ARM_KEY, {
      orderId: O, command_id: 'sig-early', event: doorSignalEvent(O, 'evt-early'),
    });
    expect(early.status).toBe(409);
    expect(early.json).toEqual({ ok: false, reason: 'door_signal_not_awaited' });
    await mf.dispose();
  }, 60_000);

  it('a VALIDLY REFUSED course answers the signal door_signal_course_settled — TERMINAL, so the at-least-once sender can stop; ONE refund-feedstock alert on /events', async () => {
    const mf = boot(freshDir('settled'));
    const O = 'ord-porte-settled';
    await doorModeArmed(mf, O, 'PICKUP-SET-1', 'DROP-SET-1');
    await atTheDoor(mf, O, 'PICKUP-SET-1', 'SEAL-SET-1');
    const rejected = await call(mf, 'POST', '/rider/door/inspection', RIDER_CODE,
      inspection(O, 'insp-vr', { buyerAccepts: false, refusalColumn: 'valid', custodySealIntact: true }));
    expect(rejected.status).toBe(200);
    expect(rejected.json).toMatchObject({ ok: true, kind: 'valid_rejection', faultClass: 'seller' });

    // The provider truth arrives for the refused course — paid, but the
    // course went home. The answer is the TERMINAL name, not the carry-on.
    const settled = await call(mf, 'POST', '/produce-shop/door-signal', SHOP_ARM_KEY, {
      orderId: O, command_id: 'sig-settled-a1', event: doorSignalEvent(O, 'evt-settled'),
    });
    expect(settled.status).toBe(409);
    expect(settled.json).toEqual({ ok: false, reason: 'door_signal_course_settled' });

    // The wire's NEXT attempt (fresh outer id, same event) re-hears the
    // terminal; the spine minted ONE feedstock alert, keyed on the event's
    // own envelope id — E3's refund routing reads it, Séra computes nothing.
    const again = await call(mf, 'POST', '/produce-shop/door-signal', SHOP_ARM_KEY, {
      orderId: O, command_id: 'sig-settled-a2', event: doorSignalEvent(O, 'evt-settled'),
    });
    expect(again.status).toBe(409);
    expect(again.json).toEqual({ ok: false, reason: 'door_signal_course_settled' });
    const events = (await call(mf, 'GET', `/ops/events?orderId=${O}`, OPS)).json['events'] as { name: string; payload: Json }[];
    const feedstock = events.filter((e) => e.name === 'reconciliation.alert.v1' &&
      e.payload['scenario'] === 'door_paid_but_course_refused');
    expect(feedstock).toHaveLength(1);
    expect(feedstock[0]?.payload).toMatchObject({ order_id: O, fault_class: 'seller', fee_retained: false });
    await mf.dispose();
  }, 60_000);

  it('the rider door opens /door/inspection and the shop door opens /door-signal — never each other, never for FULL_PREPAY-breaking acts', async () => {
    const mf = boot(freshDir('doors'));
    const O = 'ord-porte-doors';
    await doorModeArmed(mf, O, 'PICKUP-DOORS-1', 'DROP-DOORS-1');

    // The shop key cannot record an inspection (not in PRODUCE_SHOP_ROUTES)…
    expect((await call(mf, 'POST', '/produce-shop/door/inspection', SHOP_ARM_KEY, inspection(O, 'x'))).status).toBe(404);
    // …the produce (logistics) key cannot send the signal…
    expect((await call(mf, 'POST', '/produce/door-signal', PRODUCE_KEY, {
      orderId: O, command_id: 'x', event: doorSignalEvent(O, 'evt-x'),
    })).status).toBe(404);
    // …and the rider cannot assert the payment (SE-I11: no rider assertion).
    expect((await call(mf, 'POST', '/rider/door-signal', RIDER_CODE, {
      orderId: O, command_id: 'x', event: doorSignalEvent(O, 'evt-x'),
    })).status).toBe(404);
    await mf.dispose();
  }, 60_000);
});

/**
 * ═══ STOCK-VENDU-1b — THE REFUSED-COURSE WIRE, DRIVEN (founder order
 * 2026-08-23: « fix all 3 ») ═══
 *
 * The spine has emitted `delivery.refused.v1` since WO-2.4 and the event went
 * NOWHERE. It now rides the eligibility wire's own road — SHOP_PROGRESS +
 * the progress secret — so Shop+ can relay it to Boutik+ and the sealed unit
 * goes home to the supplier's stock. This walk is the wire's first witness:
 * a valid door rejection, then the RETURN-OPEN (the rider re-seals the
 * refused package — the act that actually emits `delivery.refused.v1`; the
 * inspection alone only records the rejection), then the inbox is asked for
 * the VERBATIM canon event (fault_class and all — Boutik+'s restock policy
 * reads exactly that field).
 */
describe('STOCK-VENDU-1b — the refusal reaches Shop+, verbatim, at-least-once', () => {
  const SHOP_WIRE_KEY = 'test-shop-progress-secret-porte';
  function bootAvecShop(dir: string, inbox: Json[]): Miniflare {
    const shopStub = async (request: Request): Promise<Response> => {
      const auth = request.headers.get('Authorization');
      if (auth !== `Bearer ${SHOP_WIRE_KEY}`) return Response.json({ error: 'unauthorized' }, { status: 401 });
      if (new URL(request.url).pathname !== '/fulfillment/progress') {
        return Response.json({ ok: false, reason: 'not_found' }, { status: 404 });
      }
      const body = (await request.json().catch(() => ({}))) as Json;
      inbox.push(body);
      return Response.json({ ok: true, status: 'recorded' });
    };
    return new Miniflare({
      modules: true,
      scriptPath: SCRIPT,
      compatibilityDate: '2025-07-05',
      compatibilityFlags: ['nodejs_compat'],
      durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
      durableObjectsPersist: dir,
      serviceBindings: { LOGISTICS: logisticsStub(), SHOP_PROGRESS: shopStub },
      bindings: {
        SERA_CUSTODY_OPS_SECRET: OPS,
        SERA_RIDER_VERIFY_SECRET: VERIFY_KEY,
        SERA_PRODUCE_SECRET: PRODUCE_KEY,
        SHOP_ARM_SECRET: SHOP_ARM_KEY,
        SHOP_PROGRESS_SECRET: SHOP_WIRE_KEY,
      },
    });
  }

  it('a VALID door rejection puts delivery.refused.v1 on the wire — order id and fault_class intact', async () => {
    const inbox: Json[] = [];
    const mf = bootAvecShop(freshDir('refus-wire'), inbox);
    const O = 'ord-porte-refus-wire';
    await doorModeArmed(mf, O, 'PICKUP-RW-1', 'DROP-RW-1');
    await atTheDoor(mf, O, 'PICKUP-RW-1', 'SEAL-RW-1');

    // Before any rejection is recorded, the return cannot open — refuse-closed.
    const early = await call(mf, 'POST', '/rider/return/open', RIDER_CODE, {
      orderId: O, command_id: 'ret-rw-early', returnSealId: 'RETSEAL-RW-1',
    });
    expect(early.status).toBe(409);
    expect(early.json).toMatchObject({ ok: false, reason: 'no_valid_rejection' });

    const rejected = await call(mf, 'POST', '/rider/door/inspection', RIDER_CODE,
      inspection(O, 'insp-rw', { buyerAccepts: false, refusalColumn: 'valid', custodySealIntact: true }));
    expect(rejected.status).toBe(200);
    expect(rejected.json).toMatchObject({ ok: true, kind: 'valid_rejection' });

    // The RETURN-OPEN is the emitting act: the rider re-seals the refused
    // package and the spine fires delivery.refused.v1 + the return logistics.
    const opened = await call(mf, 'POST', '/rider/return/open', RIDER_CODE, {
      orderId: O, command_id: 'ret-rw-1', returnSealId: 'RETSEAL-RW-1',
    });
    expect(opened.status).toBe(200);
    expect(opened.json).toMatchObject({ ok: true, kind: 'return_opened' });

    // The alarm flushes at-least-once; poll the stub's inbox, never sleep blind.
    for (let i = 0; i < 80 && inbox.length < 1; i += 1) {
      await new Promise((r) => setTimeout(r, 250));
    }
    const refus = inbox.find((b) => b['name'] === 'delivery.refused.v1');
    expect(refus, `the refusal never reached the wire — inbox: ${JSON.stringify(inbox)}`).toBeDefined();
    const payload = (refus as Json)['payload'] as Json;
    expect(payload['order_id']).toBe(O);
    expect(payload['rejection']).toBe('valid_rejection');
    // The field Boutik+'s restock policy reads — travelling VERBATIM. This
    // fixture (custodySealIntact: true) deterministically derives 'seller',
    // pinned by value here per the verifier's note (a typeof would pass any
    // wrong class).
    expect(payload['fault_class']).toBe('seller');
    await mf.dispose();
  }, 60_000);

  /**
   * PICKUP-REFUS (founder, 2026-09-23: « when the rider refuses a parcel at
   * pickup (wrong item, damage), nobody tells Shop+, so the buyer isn't
   * refunded ») — the rider's own door, a « Non » on the check-up, and the
   * inbox asked for the refused-course fact Shop+ refunds on.
   */
  it('PICKUP-REFUS: a REFUSED pickup puts delivery.refused.v1 on the wire — pickup refusal, seller fault, the failed checks — and custody can never begin after it', async () => {
    const inbox: Json[] = [];
    const mf = bootAvecShop(freshDir('refus-enlevement'), inbox);
    const O = 'ord-porte-refus-enlevement';
    await doorModeArmed(mf, O, 'PICKUP-RE-1', 'DROP-RE-1');
    const refused = await call(mf, 'POST', '/rider/verification', RIDER_CODE, {
      orderId: O, command_id: `v-${O}`, presentedPickupCode: 'PICKUP-RE-1',
      checkResults: { ...ALL_PASS, emballage_intact: false }, dwellSec: 150, evidenceBundleId: `ev-${O}`,
    });
    expect(refused.status).toBe(200);
    expect(refused.json).toMatchObject({ ok: true, kind: 'refused' });

    for (let i = 0; i < 80 && inbox.length < 1; i += 1) {
      await new Promise((r) => setTimeout(r, 250));
    }
    const refus = inbox.filter((b) => b['name'] === 'delivery.refused.v1');
    expect(refus, `the pickup refusal never reached the wire — inbox: ${JSON.stringify(inbox)}`).toHaveLength(1);
    expect((refus[0]!['envelope'] as Json)['command_id']).toBe(`pickup-refusal-${O}`);
    expect((refus[0]!['envelope'] as Json)['correlation_id']).toBe(`corr-${O}`);
    expect(refus[0]!['payload']).toEqual({
      order_id: O,
      task_id: `task-${O}`,
      rejection: 'pickup_refusal',
      fault_class: 'seller',
      failed_checks: ['emballage_intact'],
    });

    // Final (verifier MAJOR 1): a later check under a NEW id, with a wrong
    // code and all-pass answers, answers the recorded refusal — nothing new
    // goes on the wire.
    const encore = await call(mf, 'POST', '/rider/verification', RIDER_CODE, {
      orderId: O, command_id: `v2-${O}`, presentedPickupCode: 'PAS-LE-CODE',
      checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev2-${O}`,
    });
    expect(encore).toMatchObject({ status: 200, json: { ok: true, kind: 'refused' } });
    await new Promise((r) => setTimeout(r, 1_000));
    expect(inbox.filter((b) => b['name'] === 'delivery.refused.v1')).toHaveLength(1);

    // Final: the seal cannot begin custody on a refused pickup.
    const begin = await call(mf, 'POST', '/rider/custody/begin', RIDER_CODE, {
      orderId: O, command_id: `b-${O}`, custodySealId: 'SEAL-RE-1', sealPhotoRefs: [],
    });
    expect(begin.json).toMatchObject({ ok: false, reason: 'verification_not_accepted' });
    const custodian = await call(mf, 'GET', `/produce/custodian?orderId=${O}`, PRODUCE_KEY);
    expect(custodian.json).toMatchObject({ ok: true, open: true, currentCustodian: null });
    await mf.dispose();
  }, 60_000);

  it('PICKUP-REFUS: the refused check sent again under its own id answers the recorded refusal as a replay, and nothing new goes on the wire', async () => {
    const inbox: Json[] = [];
    const mf = bootAvecShop(freshDir('refus-rejoue'), inbox);
    const O = 'ord-porte-refus-rejoue';
    await doorModeArmed(mf, O, 'PICKUP-RJ-1', 'DROP-RJ-1');
    const corps = {
      orderId: O, command_id: `v-${O}`, presentedPickupCode: 'PICKUP-RJ-1',
      checkResults: { ...ALL_PASS, emballage_intact: false }, dwellSec: 150, evidenceBundleId: `ev-${O}`,
    };
    const refused = await call(mf, 'POST', '/rider/verification', RIDER_CODE, corps);
    expect(refused).toMatchObject({ status: 200, json: { ok: true, kind: 'refused' } });
    expect(refused.json['duplicate'], 'the first answer is not a replay').toBeUndefined();
    for (let i = 0; i < 80 && inbox.length < 1; i += 1) {
      await new Promise((r) => setTimeout(r, 250));
    }
    expect(inbox.filter((b) => b['name'] === 'delivery.refused.v1')).toHaveLength(1);

    // The answer was lost on the way to the phone: the same check, the same id.
    const rejoue = await call(mf, 'POST', '/rider/verification', RIDER_CODE, corps);
    expect(rejoue).toMatchObject({ status: 200, json: { ok: true, kind: 'refused', duplicate: true } });
    await new Promise((r) => setTimeout(r, 1_000));
    expect(inbox.filter((b) => b['name'] === 'delivery.refused.v1')).toHaveLength(1);
    const custodian = await call(mf, 'GET', `/produce/custodian?orderId=${O}`, PRODUCE_KEY);
    expect(custodian.json).toMatchObject({ ok: true, open: true, currentCustodian: null });
    await mf.dispose();
  }, 60_000);

  /**
   * Verifier MAJOR 2 — a pickup refusal has no later act on its file, so a
   * refusal that could not be sent (here: the Shop+ key was not set yet) used
   * to rest for ever. The file now repairs the wire whenever anything touches
   * it: the Worker restarts WITH the key, logistics reads the custodian (what
   * the founder's « Retirer » does), and the refusal reaches Shop+.
   */
  it('PICKUP-REFUS: a refusal that could not be sent reaches Shop+ the next time anything touches the file', async () => {
    const dir = freshDir('refus-repare');
    const O = 'ord-porte-refus-repare';
    const sansShop = boot(dir);
    await doorModeArmed(sansShop, O, 'PICKUP-RR-1', 'DROP-RR-1');
    expect(await call(sansShop, 'POST', '/rider/verification', RIDER_CODE, {
      orderId: O, command_id: `v-${O}`, presentedPickupCode: 'PICKUP-RR-1',
      checkResults: { ...ALL_PASS, produit_conforme: false }, dwellSec: 150, evidenceBundleId: `ev-${O}`,
    })).toMatchObject({ status: 200, json: { ok: true, kind: 'refused' } });
    await new Promise((r) => setTimeout(r, 500));
    await sansShop.dispose();

    const inbox: Json[] = [];
    const mf = bootAvecShop(dir, inbox);
    await new Promise((r) => setTimeout(r, 1_000));
    expect(inbox, 'nothing moves until the file is touched').toEqual([]);
    expect((await call(mf, 'GET', `/produce/custodian?orderId=${O}`, PRODUCE_KEY)).status).toBe(200);
    for (let i = 0; i < 80 && inbox.length < 1; i += 1) {
      await new Promise((r) => setTimeout(r, 250));
    }
    const refus = inbox.filter((b) => b['name'] === 'delivery.refused.v1');
    expect(refus, `inbox: ${JSON.stringify(inbox)}`).toHaveLength(1);
    expect(refus[0]!['payload']).toMatchObject({ order_id: O, rejection: 'pickup_refusal', fault_class: 'seller', failed_checks: ['produit_conforme'] });
    // Touched again: delivered once, never twice.
    await call(mf, 'GET', `/produce/custodian?orderId=${O}`, PRODUCE_KEY);
    await new Promise((r) => setTimeout(r, 1_000));
    expect(inbox.filter((b) => b['name'] === 'delivery.refused.v1')).toHaveLength(1);
    await mf.dispose();
  }, 60_000);

  it('PICKUP-REFUS: an ACCEPTED pickup puts no refusal on the wire', async () => {
    const inbox: Json[] = [];
    const mf = bootAvecShop(freshDir('enlevement-ok'), inbox);
    const O = 'ord-porte-enlevement-ok';
    await doorModeArmed(mf, O, 'PICKUP-OK-1', 'DROP-OK-1');
    await atTheDoor(mf, O, 'PICKUP-OK-1', 'SEAL-OK-1');
    // The transit/eligibility wires may speak; the refusal wire must not.
    await new Promise((r) => setTimeout(r, 1_500));
    expect(inbox.filter((b) => b['name'] === 'delivery.refused.v1')).toHaveLength(0);
    await mf.dispose();
  }, 60_000);
});
