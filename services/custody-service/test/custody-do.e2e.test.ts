import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterAll, describe, expect, it } from 'vitest';
import { objetCustody } from './objet-custody';

/**
 * ═══ SE-LIVE-3 (M4) — CUSTODY ON THE REAL RUNTIME ═══
 *
 * The custody core is library-complete and heavily tested in `src`. What was
 * NEVER true until this slice is that any of it SURVIVES — a Worker restarts,
 * an object evicts, and until now every ledger entry and every spent code
 * lived in memory that vanishes. This suite exists for that one word:
 * **durable**.
 *
 * EVERY DURABILITY CLAIM CROSSES A REAL PROCESS DEATH: the Miniflare instance
 * is disposed and re-created on the SAME persist dir, so « it survived » means
 * the runtime died and the state came back — not that a second request found
 * a warm object.
 *
 * IT ALSO PROVES THE ARCHITECTURE. The spine is rebuilt by REPLAYING its
 * command log, so these tests are the evidence that replay is faithful: the
 * hash chain still verifies after a restart (a replayed ledger that differed
 * by one byte would fail `verifyChain`), and a consumed pickup code is still
 * consumed (a replayed registry that forgot would let a spent secret work
 * twice — the exact failure the four-secrets law exists to prevent).
 */

const SCRIPT = 'dist-worker/worker.mjs';
const OPS = 'test-custody-ops-secret-0001';
const opsAuth = { Authorization: `Bearer ${OPS}`, 'Content-Type': 'application/json' };

const ORDER = 'ord-custody-0001';
const CHAIN = {
  orderId: ORDER,
  taskId: 'task-custody-0001',
  packageId: 'pkg-custody-0001',
  correlationId: 'corr-custody-0001',
  supplierId: 'supplier-custody-0001',
};
const PICKUP_CODE = 'PICKUP-CODE-0001';
const T = '2026-08-07T09:00:00.000Z';

/** The policy's nine checks, all passing — the accepted path. */
const ALL_PASS = {
  // pickup-verification-policy.v2 (founder ruling 2026-08-09): three
  // photo-referenced questions replace v1's nine fields.
  produit_conforme: true, quantite_complete: true, emballage_intact: true,
};

const persist = mkdtempSync(join(tmpdir(), 'custody-do-'));
const persistB = mkdtempSync(join(tmpdir(), 'custody-do-b-'));

function boot(
  dir: string,
  extra: Record<string, string> = {},
  services?: Record<string, (request: Request) => Promise<Response>>,
): Miniflare {
  return new Miniflare({
    modules: true,
    scriptPath: SCRIPT,
    // ⚠ THE FLAG THE CUSTODY CORE CANNOT RUN WITHOUT — the ledger and the
    // secret registry hash with node's synchronous createHash. Without this
    // the module does not even resolve (measured); with it they run unchanged.
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: dir,
    bindings: { SERA_CUSTODY_OPS_SECRET: OPS, ...extra },
    ...(services !== undefined ? { serviceBindings: services } : {}),
  });
}

let mf = boot(persist);

afterAll(async () => {
  await mf.dispose();
  rmSync(persist, { recursive: true, force: true });
  rmSync(persistB, { recursive: true, force: true });
});

// A restart boots a new workerd. On a busy runner that boot alone can take
// seconds, so every test here that restarts carries the 60 s limit most
// custody end-to-end files use; the limit only catches a hang, it checks no rule.
/** A real process death on the same storage. */
async function restart(): Promise<void> {
  await mf.dispose();
  mf = boot(persist);
}

type Json = Record<string, unknown>;

async function call(method: string, path: string, headers: Record<string, string>, body?: unknown): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://custody${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: Json = {};
  try { json = JSON.parse(text) as Json; } catch { /* non-JSON */ }
  return { status: res.status, json };
}

describe('the custody door — fail-closed, and it opens for exactly one key', () => {
  it('GET /health is unauthenticated and carries only the provenance stamp', async () => {
    const res = await call('GET', '/health', {});
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ok: true, service: 'custody-service', release: 'dev', canon: 'dev' });
  });

  it('no bearer and a wrong bearer are the SAME uniform 401 — on a route that would otherwise read a ledger', async () => {
    const naked = await call('GET', `/ops/ledger?orderId=${ORDER}`, {});
    const wrong = await call('GET', `/ops/ledger?orderId=${ORDER}`, { Authorization: 'Bearer wrong' });
    expect([naked.status, wrong.status]).toEqual([401, 401]);
    expect(wrong.json).toEqual(naked.json);
    expect(naked.json).toEqual({ error: 'unauthorized' });
  });

  it('a route outside /ops is 404 and never reaches an object', async () => {
    expect((await call('GET', '/ledger', opsAuth)).status).toBe(404);
    expect((await call('POST', '/anything', opsAuth, {})).status).toBe(404);
  });

  it('every custody route needs the order that names its object', async () => {
    const res = await call('GET', '/ops/ledger', opsAuth);
    expect(res.status).toBe(400);
    expect(res.json).toMatchObject({ reason: 'order_id_required' });
  });

  it('acts before the order is open refuse closed — no custody file, no custody', async () => {
    const res = await objetCustody(mf, 'POST', '/secrets/arm', {
      orderId: 'ord-never-opened', command_id: 'c1', kind: 'pickup_verification_code', secret: 'X',
    });
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ reason: 'order_not_open' });
  });
});

/**
 * ⚠ SE-LIVE-3 VERIFIER, ROUND 5 (MINOR) — the OUTER door bounds the order id
 * too. It is placed into a request header on the way to the object, and header
 * grammar rejects CR/LF/NUL — so `new Request(...)` threw before any of the
 * object's own bounds could run, and the door answered a raw uncaught
 * TypeError 500 instead of the structured refusal it gives everywhere else.
 */
describe('the outer door refuses an order id it cannot carry', () => {
  for (const [label, bad] of [
    ['newline', 'ORD-a\nb'],
    ['carriage return', 'ORD-a\rb'],
    ['null byte', 'ORD-a\u0000b'],
  ] as const) {
    it(`a ${label} in the order id is a structured 400, never a crash`, async () => {
      // A body the door must resolve, on a route the founder's door still opens.
      const res = await call('POST', '/ops/drop-code/unlock', opsAuth, {
        orderId: bad, command_id: 'c-bad',
      });
      expect(res.status).toBe(400);
      expect(res.json).toMatchObject({ ok: false, reason: 'order_id_not_usable' });
    });
  }

  it('an over-long order id is refused by the outer door as well', async () => {
    const res = await call('GET', `/ops/ledger?orderId=${'z'.repeat(300)}`, opsAuth);
    expect(res.status).toBe(400);
    expect(res.json).toMatchObject({ reason: 'order_id_not_usable' });
  });
});

describe('the custody file — opened once, and its chain ids are not rewritable', () => {
  it('opens with its chain ids', async () => {
    const res = await objetCustody(mf, 'POST', '/order/open', CHAIN);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ ok: true, status: 'open' });
  });

  it('an IDENTICAL re-open is absorbed; a DIFFERENT one refuses — re-basing a custody file is not a thing', async () => {
    const same = await objetCustody(mf, 'POST', '/order/open', CHAIN);
    expect(same.status).toBe(200);
    expect(same.json).toMatchObject({ status: 'already_open' });

    const other = await objetCustody(mf, 'POST', '/order/open', { ...CHAIN, packageId: 'pkg-SOMEONE-ELSE' });
    expect(other.status).toBe(409);
    expect(other.json).toMatchObject({ reason: 'chain_already_open_with_other_ids' });
  });
});

describe('pickup verification — the code is consumed, the ledger records, the chain holds', () => {
  it('arms the rider pickup code (and the plaintext is never returned)', async () => {
    const res = await objetCustody(mf, 'POST', '/secrets/arm', {
      orderId: ORDER, command_id: 'cmd-arm-pickup', kind: 'pickup_verification_code', secret: PICKUP_CODE,
    });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ ok: true, status: 'armed', kind: 'pickup_verification_code' });
    expect(JSON.stringify(res.json)).not.toContain(PICKUP_CODE);
  });

  it('A WRONG CODE IS REFUSED and records NOTHING — the ledger stays empty', async () => {
    const res = await objetCustody(mf, 'POST', '/verification', {
      orderId: ORDER, command_id: 'cmd-verify-wrong', riderId: 'rider-1',
      presentedPickupCode: 'NOT-THE-CODE', checkResults: ALL_PASS, dwellSec: 150,
      evidenceBundleId: 'ev-1', at: T,
    });
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ kind: 'invalid', reason: 'pickup_code_refused' });
    const ledger = await call('GET', `/ops/ledger?orderId=${ORDER}`, opsAuth);
    expect(ledger.json['entries']).toEqual([]);
  });

  /**
   * ⚠ AND IT BURNS THE CODE — pre-existing core behaviour, documented here
   * because a test written on the assumption it did NOT is how a wrong belief
   * gets frozen. `CustodySpine.verifyPickup` consumes the single-use pickup
   * code BEFORE running the policy, so an out-of-policy check list spends the
   * presentation. This runs on its OWN order so it cannot poison the accepted
   * path below, and asserts the burn explicitly.
   *
   * The operational consequence is REAL and is flagged in JOURNAL.md rather
   * than patched here: a spent code is never re-armed (and since PICKUP-REFUS
   * there is no second verification cycle at all), so a rider whose app sends
   * a malformed check list burns the code with no re-arm path.
   * Changing that is a custody-core change and belongs to its own slice with
   * the founder's ruling — not to a test fixing itself.
   *
   * ⚠ AND THE BURN MUST OUTLIVE THE PROCESS — this is the SE-LIVE-3 verifier's
   * own reproduction, kept as the pin for its BLOCKER. The first cut did not
   * log a command whose outcome was `invalid`, reasoning that nothing had been
   * recorded. But the consumption above happened BEFORE that outcome, so the
   * restart below rebuilt a registry that had forgotten it: a code the whole
   * system had written off as burned worked again, and anyone still holding
   * the string could put an `accepted` pickup verification on the chain.
   * Remove the `commit` before the `invalid` return in custody-do.ts and the
   * retry after this restart answers 200 instead of 409.
   */
  it('⚠ A CHECK OUTSIDE POLICY is refused (SE-I12) and DOES NOT SPEND THE CODE — the corrected retry still takes custody, ACROSS A RESTART', async () => {
    const order = 'ord-custody-outside';
    const code = 'PICKUP-OUTSIDE-0003';
    expect((await objetCustody(mf, 'POST', '/order/open', {
      orderId: order, taskId: 'task-o', packageId: 'pkg-o', correlationId: 'corr-o', supplierId: 'sup-o',
    })).status).toBe(200);
    expect((await objetCustody(mf, 'POST', '/secrets/arm', {
      orderId: order, command_id: 'cmd-arm-o', kind: 'pickup_verification_code', secret: code,
    })).status).toBe(200);

    const res = await objetCustody(mf, 'POST', '/verification', {
      orderId: order, command_id: 'cmd-verify-outside', riderId: 'rider-1',
      presentedPickupCode: code,
      checkResults: { ...ALL_PASS, authenticity: true }, // not a check a rider can run
      dwellSec: 150, evidenceBundleId: 'ev-o', at: T,
    });
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ kind: 'invalid', reason: 'check_not_in_policy', detail: 'authenticity' });
    // Nothing was RECORDED…
    expect((await call('GET', `/ops/ledger?orderId=${order}`, opsAuth)).json['entries']).toEqual([]);

    await restart(); // the runtime dies; the registry can only come back by replay

    /**
     * ⚠ RULING REVERSED, DELIBERATELY (2026-08-09). This pin used to assert
     * that an out-of-policy attempt SPENT the code and stayed spent — « the
     * trap named above ». Policy v2 turned that trap into a live production
     * hazard: the service stamps the ACTIVE policy while the rider's app owns
     * the question list, and a rider on a build that still asks v1's nine
     * questions would have burned a code and stranded the order for ever
     * (`register` refuses to re-arm a spent code).
     *
     * The shape is now judged BEFORE the code is consumed, so a mismatched
     * build costs a refusal the rider can retry — not a package nobody can
     * take. THAT is what this asserts now.
     */
    const retry = await objetCustody(mf, 'POST', '/verification', {
      orderId: order, command_id: 'cmd-verify-outside-retry', riderId: 'rider-1',
      presentedPickupCode: code, checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: 'ev-o', at: T,
    });
    expect(retry.status, 'the corrected retry must succeed — the code was never spent').toBe(200);
    expect(retry.json).toMatchObject({ kind: 'accepted' });
    // …and NOW it is recorded: one verification, from the attempt that was
    // actually judgeable.
    const entries = (await call('GET', `/ops/ledger?orderId=${order}`, opsAuth)).json['entries'] as unknown[];
    expect(entries).toHaveLength(1);

    // The code IS single-use once genuinely spent: presenting it again dies.
    const third = await objetCustody(mf, 'POST', '/verification', {
      orderId: order, command_id: 'cmd-verify-outside-third', riderId: 'rider-1',
      presentedPickupCode: code, checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: 'ev-o2', at: T,
    });
    expect(third.status).toBe(409);
    expect(third.json).toMatchObject({ reason: 'pickup_code_refused', detail: 'secret_already_used' });
  }, 60_000);

  it('THE ACCEPTED VERIFICATION: recorded on the hash chain, and the chain verifies', async () => {
    const res = await objetCustody(mf, 'POST', '/verification', {
      orderId: ORDER, command_id: 'cmd-verify-ok', riderId: 'rider-1',
      presentedPickupCode: PICKUP_CODE, checkResults: ALL_PASS, dwellSec: 150,
      evidenceBundleId: 'ev-1', at: T,
    });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ ok: true, kind: 'accepted', chainValid: true });

    const ledger = await call('GET', `/ops/ledger?orderId=${ORDER}`, opsAuth);
    const entries = ledger.json['entries'] as Json[];
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ kind: 'pickup_verification', packageId: CHAIN.packageId, seq: 0 });
    expect((entries[0]?.['payload'] as Json)['result']).toBe('accepted');
    // The genesis link and a real hash — not a placeholder.
    expect(entries[0]?.['prevHash']).toBe('0'.repeat(64));
    expect(String(entries[0]?.['hash'])).toMatch(/^[0-9a-f]{64}$/);
  });

  it('THE CODE IS SPENT: presenting it a second time is refused (four-secrets, single-use)', async () => {
    const res = await objetCustody(mf, 'POST', '/verification', {
      orderId: ORDER, command_id: 'cmd-verify-replay-different-command', riderId: 'rider-1',
      presentedPickupCode: PICKUP_CODE, checkResults: ALL_PASS, dwellSec: 150,
      evidenceBundleId: 'ev-1', at: T,
    });
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ kind: 'invalid', reason: 'pickup_code_refused', detail: 'secret_already_used' });
  });

  it('and a spent code CANNOT BE RE-ARMED — a used secret stays used', async () => {
    const res = await objetCustody(mf, 'POST', '/secrets/arm', {
      orderId: ORDER, command_id: 'cmd-rearm', kind: 'pickup_verification_code', secret: PICKUP_CODE,
    });
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ reason: 'secret_already_used' });
  });

  it('the SAME command replays as a duplicate — one act, one ledger entry', async () => {
    const again = await objetCustody(mf, 'POST', '/verification', {
      orderId: ORDER, command_id: 'cmd-verify-ok', riderId: 'rider-1',
      presentedPickupCode: PICKUP_CODE, checkResults: ALL_PASS, dwellSec: 150,
      evidenceBundleId: 'ev-1', at: T,
    });
    expect(again.status).toBe(200);
    // The redelivery is the ORIGINAL answer verbatim, plus the duplicate mark —
    // same kind, same ledgerSeq, same chainValid, so one reader handles both.
    expect(again.json).toMatchObject({ ok: true, kind: 'accepted', ledgerSeq: 0, chainValid: true, duplicate: true });
    const ledger = await call('GET', `/ops/ledger?orderId=${ORDER}`, opsAuth);
    expect(ledger.json['entries']).toHaveLength(1);
  });
});

/**
 * ⚠ SE-LIVE-3 VERIFIER, ROUND 1 (MAJOR) — AN ID IS NOT A COMMAND.
 * Idempotency first matched on `command_id` alone, so ANY command reusing an
 * id was answered « duplicate ». Two lies came out of that: arming a second
 * secret under a used id replied 200 while the first secret stayed armed
 * (the caller believes their new code works; it does not), and a
 * VERIFICATION reusing an arm's id replied « already on record » with an
 * EMPTY ledger (the caller believes custody was verified; nothing happened).
 * Custody is where a false belief costs someone their goods.
 */
describe('a reused command id is a CONFLICT, never a silent duplicate', () => {
  const order = 'ord-custody-idem';
  const code = 'PICKUP-IDEM-0004';

  it('opens and arms', async () => {
    expect((await objetCustody(mf, 'POST', '/order/open', {
      orderId: order, taskId: 'task-i', packageId: 'pkg-i', correlationId: 'corr-i', supplierId: 'sup-i',
    })).status).toBe(200);
    expect((await objetCustody(mf, 'POST', '/secrets/arm', {
      orderId: order, command_id: 'cmd-arm-i', kind: 'pickup_verification_code', secret: code,
    })).status).toBe(200);
  });

  it('the SAME arm replayed is a duplicate — content matches', async () => {
    const again = await objetCustody(mf, 'POST', '/secrets/arm', {
      orderId: order, command_id: 'cmd-arm-i', kind: 'pickup_verification_code', secret: code,
    });
    expect(again.status).toBe(200);
    expect(again.json).toMatchObject({ ok: true, status: 'armed', duplicate: true });
  });

  it('a DIFFERENT secret under that id REFUSES — the caller is never told a code is armed when it is not', async () => {
    const collide = await objetCustody(mf, 'POST', '/secrets/arm', {
      orderId: order, command_id: 'cmd-arm-i', kind: 'pickup_verification_code', secret: 'A-DIFFERENT-CODE',
    });
    expect(collide.status).toBe(409);
    expect(collide.json).toMatchObject({ reason: 'command_id_reused_with_other_content' });
  });

  it('a VERIFICATION under an ARM\'s id REFUSES — it can never answer « already on record » for an act that never happened', async () => {
    const crossKind = await objetCustody(mf, 'POST', '/verification', {
      orderId: order, command_id: 'cmd-arm-i', riderId: 'rider-i',
      presentedPickupCode: code, checkResults: ALL_PASS, dwellSec: 150,
      evidenceBundleId: 'ev-i', at: T,
    });
    expect(crossKind.status).toBe(409);
    expect(crossKind.json).toMatchObject({ reason: 'command_id_reused_with_other_content' });
    // …and the refusal is honest: no ledger entry was created by it.
    expect((await call('GET', `/ops/ledger?orderId=${order}`, opsAuth)).json['entries']).toEqual([]);
  });

  it('the ORIGINAL arm survived both collisions — the first code, and only the first code, verifies', async () => {
    const wrong = await objetCustody(mf, 'POST', '/verification', {
      orderId: order, command_id: 'cmd-verify-i-wrong', riderId: 'rider-i',
      presentedPickupCode: 'A-DIFFERENT-CODE', checkResults: ALL_PASS, dwellSec: 150,
      evidenceBundleId: 'ev-i', at: T,
    });
    expect(wrong.status).toBe(409);
    expect(wrong.json).toMatchObject({ reason: 'pickup_code_refused' });

    const ok = await objetCustody(mf, 'POST', '/verification', {
      orderId: order, command_id: 'cmd-verify-i', riderId: 'rider-i',
      presentedPickupCode: code, checkResults: ALL_PASS, dwellSec: 150,
      evidenceBundleId: 'ev-i', at: T,
    });
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ kind: 'accepted' });
  });

  it('and the duplicate rule holds ACROSS A RESTART — replayed from the log, not from a warm map — even when the retry carries a LATER instant', async () => {
    const before = await call('GET', `/ops/ledger?orderId=${order}`, opsAuth);
    await restart();
    const again = await objetCustody(mf, 'POST', '/verification', {
      orderId: order, command_id: 'cmd-verify-i', riderId: 'rider-i',
      presentedPickupCode: code, checkResults: ALL_PASS, dwellSec: 150,
      evidenceBundleId: 'ev-i',
      // A redelivery arrives LATER than the act it repeats. The instant is
      // not part of what the caller asked for, so this is still one act.
      at: '2026-08-07T11:30:00.000Z',
    });
    expect(again.status).toBe(200);
    expect(again.json).toMatchObject({ ok: true, kind: 'accepted', duplicate: true });
    // One act, one entry, and the recorded instant is the FIRST one — a
    // redelivery does not re-date a custody fact.
    const after = await call('GET', `/ops/ledger?orderId=${order}`, opsAuth);
    expect(after.json['entries']).toHaveLength(1);
    expect(after.json['entries']).toEqual(before.json['entries']);
  }, 60_000);
});

/**
 * ⚠ SE-LIVE-3 VERIFIER, ROUND 1 (MAJOR) — THE OBJECT IS TOLD ITS OWN NAME.
 * The router picks the order from the query OR the body, so a request whose
 * query said one order and whose body said another opened a custody file
 * under the QUERY's name carrying the BODY's chain: a real ledger, correctly
 * hash-chained, filed at an address nobody would ever look up again.
 */
describe('a custody file cannot be opened under a name that is not its chain', () => {
  it('refuses when the routed name and the chain disagree — and creates nothing', async () => {
    const res = await objetCustody(mf, 'POST', '/order/open?orderId=ord-routed-here', {
      orderId: 'ord-chain-says-there', taskId: 'task-x', packageId: 'pkg-x',
      correlationId: 'corr-x', supplierId: 'sup-x',
    });
    expect(res.status).toBe(400);
    expect(res.json).toMatchObject({ reason: 'order_id_does_not_name_this_object' });

    // Neither name holds a custody file: the routed object never opened…
    const routed = await call('GET', '/ops/ledger?orderId=ord-routed-here', opsAuth);
    expect(routed.status).toBe(409);
    expect(routed.json).toMatchObject({ reason: 'order_not_open' });
    // …and the chain's own object was never touched either.
    const named = await call('GET', '/ops/ledger?orderId=ord-chain-says-there', opsAuth);
    expect(named.status).toBe(409);
    expect(named.json).toMatchObject({ reason: 'order_not_open' });
  });

  it('the same open through the name it claims is accepted', async () => {
    const res = await objetCustody(mf, 'POST', '/order/open?orderId=ord-chain-says-there', {
      orderId: 'ord-chain-says-there', taskId: 'task-x', packageId: 'pkg-x',
      correlationId: 'corr-x', supplierId: 'sup-x',
    });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ ok: true, status: 'open' });
  });
});

/**
 * ⚠ SE-LIVE-3 VERIFIER, ROUND 2 (MAJOR) — A REDELIVERY MUST REPEAT THE ANSWER
 * IT GOT, NOT INVENT A CHEERFUL ONE.
 *
 * Round 1 made every spine-reaching command durable (right) and made
 * idempotency content-based (right). Together they produced a lie: a command
 * that FAILED was now in the log, so its honest redelivery was answered
 * `200 {ok:true}`. The verifier drove three shapes of it, and all three are
 * pinned below. `command_id` exists precisely FOR at-least-once producers, so
 * the retry path is the one that must never mislead.
 */
describe('a redelivered command repeats its real answer — refusals included', () => {
  const order = 'ord-custody-honest';
  const code = 'PICKUP-HONEST-0005';

  it('opens and arms', async () => {
    expect((await objetCustody(mf, 'POST', '/order/open', {
      orderId: order, taskId: 'task-h', packageId: 'pkg-h', correlationId: 'corr-h', supplierId: 'sup-h',
    })).status).toBe(200);
    expect((await objetCustody(mf, 'POST', '/secrets/arm', {
      orderId: order, command_id: 'arm-h', kind: 'pickup_verification_code', secret: code,
    })).status).toBe(200);
  });

  it('A WRONG CODE stays refused on redelivery — a timed-out producer never concludes the pickup verified', async () => {
    const body = {
      orderId: order, command_id: 'v-wrong-h', riderId: 'rider-h',
      presentedPickupCode: 'NOT-THE-CODE', checkResults: ALL_PASS, dwellSec: 150,
      evidenceBundleId: 'ev-h', at: T,
    };
    const first = await objetCustody(mf, 'POST', '/verification', body);
    expect(first.status).toBe(409);
    expect(first.json).toMatchObject({ kind: 'invalid', reason: 'pickup_code_refused' });

    // THE PIN: the same command again — same status, same reason, and it says
    // plainly that it is a repeat. Before the fix this was 200 {ok:true}.
    const again = await objetCustody(mf, 'POST', '/verification', body);
    expect(again.status).toBe(409);
    expect(again.json).toMatchObject({ kind: 'invalid', reason: 'pickup_code_refused', duplicate: true });
    expect((await call('GET', `/ops/ledger?orderId=${order}`, opsAuth)).json['entries']).toEqual([]);
  });

  it('A REFUSED RE-ARM stays refused — the caller is never told a spent code is armed', async () => {
    // Spend the code first.
    expect((await objetCustody(mf, 'POST', '/verification', {
      orderId: order, command_id: 'v-ok-h', riderId: 'rider-h', presentedPickupCode: code,
      checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: 'ev-h', at: T,
    })).status).toBe(200);

    const rearm = {
      orderId: order, command_id: 'rearm-h', kind: 'pickup_verification_code', secret: 'A-BRAND-NEW-CODE',
    };
    const first = await objetCustody(mf, 'POST', '/secrets/arm', rearm);
    expect(first.status).toBe(409);
    expect(first.json).toMatchObject({ reason: 'secret_already_used' });

    const again = await objetCustody(mf, 'POST', '/secrets/arm', rearm);
    expect(again.status).toBe(409);
    expect(again.json).toMatchObject({ reason: 'secret_already_used', duplicate: true });

    // …and the code that 200 would have implied was armed still does not work.
    const use = await objetCustody(mf, 'POST', '/verification', {
      orderId: order, command_id: 'v-newcode-h', riderId: 'rider-h', presentedPickupCode: 'A-BRAND-NEW-CODE',
      checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: 'ev-h', at: T,
    });
    expect(use.status).toBe(409);
  });

  it('ACCEPTED and REFUSED are still TELLABLE APART on redelivery — a refusal a retry cannot read back is not first-class', async () => {
    const accepted = await objetCustody(mf, 'POST', '/verification', {
      orderId: order, command_id: 'v-ok-h', riderId: 'rider-h', presentedPickupCode: code,
      checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: 'ev-h', at: T,
    });
    expect(accepted.status).toBe(200);
    expect(accepted.json).toMatchObject({ duplicate: true, kind: 'accepted', ledgerSeq: 0, chainValid: true });

    // A refusal on its own order, then its redelivery.
    const other = 'ord-custody-honest-refused';
    const otherCode = 'PICKUP-HONEST-0006';
    expect((await objetCustody(mf, 'POST', '/order/open', {
      orderId: other, taskId: 'task-h2', packageId: 'pkg-h2', correlationId: 'corr-h2', supplierId: 'sup-h2',
    })).status).toBe(200);
    expect((await objetCustody(mf, 'POST', '/secrets/arm', {
      orderId: other, command_id: 'arm-h2', kind: 'pickup_verification_code', secret: otherCode,
    })).status).toBe(200);
    const refusedBody = {
      orderId: other, command_id: 'v-refused-h2', riderId: 'rider-h2', presentedPickupCode: otherCode,
      checkResults: { ...ALL_PASS, emballage_intact: false }, dwellSec: 200, evidenceBundleId: 'ev-h2', at: T,
    };
    expect((await objetCustody(mf, 'POST', '/verification', refusedBody)).json).toMatchObject({ kind: 'refused' });
    const refusedAgain = await objetCustody(mf, 'POST', '/verification', refusedBody);
    expect(refusedAgain.status).toBe(200);
    // ⚠ ROUND 3: this used to replay `repeated: "verified"` for a REFUSED
    // pickup — a load-bearing word under SE-I05. The answer is now the
    // original one, verbatim.
    expect(refusedAgain.json).toMatchObject({ duplicate: true, kind: 'refused' });
    expect(JSON.stringify(refusedAgain.json)).not.toContain('verified');
    // The two 200s do NOT say the same thing — which is the whole point.
    expect(refusedAgain.json['kind']).not.toBe(accepted.json['kind']);
  });
});

/**
 * ⚠ SE-LIVE-3 VERIFIER, ROUND 2 (MAJOR) — the name guard was scoped to the one
 * route round 1's reproduction happened to use. `/secrets/arm` and
 * `/verification` ignore `body.orderId` and act on this object's own chain, so
 * a query/body disagreement armed a live secret on the WRONG order and
 * answered `200 armed`.
 */
/**
 * ⚠ SE-LIVE-3 VERIFIER, ROUND 3 (MINOR) — the replay used to SUMMARISE the
 * answer instead of repeating it, and the summary was wrong in three ways: a
 * REFUSED pickup replayed as `repeated: "verified"` (a load-bearing word under
 * SE-I05), the accepted path silently dropped `chainValid`, and only the
 * refusal path carried a `duplicate` marker — so a consumer written as
 * `if (res.duplicate)` read an accepted duplicate as a first-time answer.
 */
describe('a duplicate is the ORIGINAL answer, verbatim, plus one honest marker', () => {
  const order = 'ord-verbatim';
  const code = 'PICKUP-VERBATIM-0009';

  it('an accepted verification replays byte-for-byte, with duplicate: true added and nothing removed', async () => {
    expect((await objetCustody(mf, 'POST', '/order/open', {
      orderId: order, taskId: 'task-v', packageId: 'pkg-v', correlationId: 'corr-v', supplierId: 'sup-v',
    })).status).toBe(200);
    expect((await objetCustody(mf, 'POST', '/secrets/arm', {
      orderId: order, command_id: 'arm-v', kind: 'pickup_verification_code', secret: code,
    })).status).toBe(200);

    const body = {
      orderId: order, command_id: 'v-v', riderId: 'rider-v', presentedPickupCode: code,
      checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: 'ev-v', at: T,
    };
    const first = await objetCustody(mf, 'POST', '/verification', body);
    const again = await objetCustody(mf, 'POST', '/verification', body);

    expect(again.status).toBe(first.status);
    // Identical, field for field — the ONLY difference is the marker.
    expect(again.json).toEqual({ ...first.json, duplicate: true });
    // And the marker is on the SUCCESS path too, so one reader handles both.
    expect(again.json['duplicate']).toBe(true);
    expect(again.json['chainValid']).toBe(true);
  });

  it('a duplicate ARM says so when a later arm has since replaced the code', async () => {
    // First arm, then a second arm of the same kind replaces it (pre-existing
    // registry behaviour, disclosed in JOURNAL.md).
    expect((await objetCustody(mf, 'POST', '/secrets/arm', {
      orderId: order, command_id: 'arm-first', kind: 'buyer_drop_code', secret: 'DROP-AAA',
    })).status).toBe(200);
    expect((await objetCustody(mf, 'POST', '/secrets/arm', {
      orderId: order, command_id: 'arm-second', kind: 'buyer_drop_code', secret: 'DROP-BBB',
    })).status).toBe(200);

    // Redelivering the FIRST arm is still answered faithfully — it did happen —
    // but the caller is told it no longer describes a working code, instead of
    // finding out from a rider standing at a door.
    const replayFirst = await objetCustody(mf, 'POST', '/secrets/arm', {
      orderId: order, command_id: 'arm-first', kind: 'buyer_drop_code', secret: 'DROP-AAA',
    });
    expect(replayFirst.status).toBe(200);
    expect(replayFirst.json).toMatchObject({ ok: true, status: 'armed', duplicate: true, superseded: true });

    // Re-arming the SAME value replaces nothing, so it raises no false alarm.
    expect((await objetCustody(mf, 'POST', '/secrets/arm', {
      orderId: order, command_id: 'arm-same-value', kind: 'buyer_drop_code', secret: 'DROP-BBB',
    })).status).toBe(200);
    const replaySecondAgain = await objetCustody(mf, 'POST', '/secrets/arm', {
      orderId: order, command_id: 'arm-second', kind: 'buyer_drop_code', secret: 'DROP-BBB',
    });
    expect(replaySecondAgain.json['superseded']).toBeUndefined();

    // The LATEST arm replays without the flag — it is still the live one.
    const replaySecond = await objetCustody(mf, 'POST', '/secrets/arm', {
      orderId: order, command_id: 'arm-second', kind: 'buyer_drop_code', secret: 'DROP-BBB',
    });
    expect(replaySecond.json).toMatchObject({ ok: true, status: 'armed', duplicate: true });
    expect(replaySecond.json['superseded']).toBeUndefined();
  });
});

describe('every route refuses a body that names another order', () => {
  it('an arm routed to A with a body naming B is refused, and neither order is touched', async () => {
    const a = 'ord-name-a';
    const b = 'ord-name-b';
    for (const id of [a, b]) {
      expect((await objetCustody(mf, 'POST', '/order/open', {
        orderId: id, taskId: `task-${id}`, packageId: `pkg-${id}`, correlationId: `corr-${id}`, supplierId: 'sup-n',
      })).status).toBe(200);
    }

    const crossed = await objetCustody(mf, 'POST', `/secrets/arm?orderId=${a}`, {
      orderId: b, command_id: 'arm-crossed', kind: 'pickup_verification_code', secret: 'CROSSED-CODE',
    });
    expect(crossed.status).toBe(400);
    expect(crossed.json).toMatchObject({ reason: 'order_id_does_not_name_this_object' });

    // The secret landed on NEITHER order — it is unknown to both.
    for (const id of [a, b]) {
      const use = await objetCustody(mf, 'POST', '/verification', {
        orderId: id, command_id: `v-${id}`, riderId: 'rider-n', presentedPickupCode: 'CROSSED-CODE',
        checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: 'ev-n', at: T,
      });
      expect(use.status).toBe(409);
      expect(use.json).toMatchObject({ reason: 'pickup_code_not_yet', detail: 'secret_unknown' });
    }
  });

  it('a verification routed to A with a body naming B is refused too', async () => {
    const crossed = await objetCustody(mf, 'POST', '/verification?orderId=ord-name-a', {
      orderId: 'ord-name-b', command_id: 'v-crossed', riderId: 'rider-n',
      presentedPickupCode: 'X', checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: 'ev-n', at: T,
    });
    expect(crossed.status).toBe(400);
    expect(crossed.json).toMatchObject({ reason: 'order_id_does_not_name_this_object' });
  });
});

describe('the instant and the check list are validated, not merely parsed', () => {
  it('an instant that is not strict ISO-8601 UTC is refused — a custody fact is no place for a loose parse', async () => {
    const res = await objetCustody(mf, 'POST', '/verification', {
      orderId: ORDER, command_id: 'v-badtime', riderId: 'rider-1',
      presentedPickupCode: PICKUP_CODE, checkResults: ALL_PASS, dwellSec: 150,
      evidenceBundleId: 'ev-1', at: 'Aug 7 2026',
    });
    expect(res.status).toBe(400);
  });

  it('a date the calendar does not have is refused — Date.parse rolls Feb 30 to Mar 2, and that must not reach the chain', async () => {
    const res = await objetCustody(mf, 'POST', '/verification', {
      orderId: ORDER, command_id: 'v-feb30', riderId: 'rider-1',
      presentedPickupCode: PICKUP_CODE, checkResults: ALL_PASS, dwellSec: 150,
      evidenceBundleId: 'ev-1', at: '2026-02-30T09:00:00.000Z',
    });
    expect(res.status).toBe(400);
  });

  it('a well-formed instant WITHOUT milliseconds is still accepted — the check is strict, not brittle', async () => {
    const order = 'ord-noms';
    const code = 'PICKUP-NOMS-0010';
    expect((await objetCustody(mf, 'POST', '/order/open', {
      orderId: order, taskId: 'task-n', packageId: 'pkg-n', correlationId: 'corr-n', supplierId: 'sup-n2',
    })).status).toBe(200);
    expect((await objetCustody(mf, 'POST', '/secrets/arm', {
      orderId: order, command_id: 'arm-n', kind: 'pickup_verification_code', secret: code,
    })).status).toBe(200);
    const res = await objetCustody(mf, 'POST', '/verification', {
      orderId: order, command_id: 'v-n', riderId: 'rider-n', presentedPickupCode: code,
      checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: 'ev-n', at: '2026-08-07T09:00:00Z',
    });
    expect(res.status).toBe(200);
  });

  it('a check named __proto__ is REFUSED as out-of-policy, not silently swallowed (SE-I12)', async () => {
    const order = 'ord-proto';
    const code = 'PICKUP-PROTO-0007';
    expect((await objetCustody(mf, 'POST', '/order/open', {
      orderId: order, taskId: 'task-p', packageId: 'pkg-p', correlationId: 'corr-p', supplierId: 'sup-p',
    })).status).toBe(200);
    expect((await objetCustody(mf, 'POST', '/secrets/arm', {
      orderId: order, command_id: 'arm-p', kind: 'pickup_verification_code', secret: code,
    })).status).toBe(200);

    // NB: `{ __proto__: true }` in a literal sets the PROTOTYPE and creates no
    // own key, so it would never reach the wire. Define it as a real own
    // enumerable property, which is what `JSON.parse` produces on the server.
    const checks: Record<string, boolean> = { ...ALL_PASS };
    Object.defineProperty(checks, '__proto__', { value: true, enumerable: true, configurable: true, writable: true });
    expect(JSON.stringify(checks)).toContain('__proto__');

    const res = await objetCustody(mf, 'POST', '/verification', {
      orderId: order, command_id: 'v-proto', riderId: 'rider-p', presentedPickupCode: code,
      checkResults: checks, dwellSec: 150, evidenceBundleId: 'ev-p', at: T,
    });
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({ kind: 'invalid', reason: 'check_not_in_policy', detail: '__proto__' });
  });
});

/**
 * ⚠ SE-LIVE-3 VERIFIER, ROUND 4 (BLOCKER) — A COMMAND REACHED THE SPINE AND WAS
 * NEVER LOGGED. Fields were checked for « non-empty string » and nothing else,
 * so a 3 MiB `riderId` built a command row past the Durable Object's 2 MiB
 * PER-VALUE limit. `verifyPickup` consumes the single-use code BEFORE judging
 * anything, so by the time `commit`'s put threw, the code was spent — and the
 * 500 discarded that with the in-memory state. The verifier then presented the
 * SAME code again and it was ACCEPTED: DoD 6 (« the four-secrets law holds
 * across restarts ») was false, and an accepted verification the spine had
 * actually performed evaporated.
 */
describe('an identifier has a length, and nothing reaches the spine that cannot be committed', () => {
  const order = 'ord-bounded';
  const code = 'PICKUP-BOUNDED-0011';

  it('opens and arms', async () => {
    expect((await objetCustody(mf, 'POST', '/order/open', {
      orderId: order, taskId: 'task-b', packageId: 'pkg-b', correlationId: 'corr-b', supplierId: 'sup-b',
    })).status).toBe(200);
    expect((await objetCustody(mf, 'POST', '/secrets/arm', {
      orderId: order, command_id: 'arm-b', kind: 'pickup_verification_code', secret: code,
    })).status).toBe(200);
  });

  it('an oversized riderId is REFUSED at the door — 400, not a 500 that silently un-burns the code', async () => {
    const huge = 'r'.repeat(3 * 1024 * 1024);
    const res = await objetCustody(mf, 'POST', '/verification', {
      orderId: order, command_id: 'v-huge', riderId: huge, presentedPickupCode: code,
      checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: 'ev-b', at: T,
    });
    expect(res.status).toBe(400);

    // THE PIN: the code was never presented to the spine, so it is untouched —
    // and it still works exactly once, the way the four-secrets law requires.
    const ok = await objetCustody(mf, 'POST', '/verification', {
      orderId: order, command_id: 'v-after-huge', riderId: 'rider-b', presentedPickupCode: code,
      checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: 'ev-b', at: T,
    });
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ kind: 'accepted' });
  });

  it('every identifier is bounded, and an over-long one is refused before any state moves', async () => {
    const long = 'x'.repeat(300);
    const huge = 'y'.repeat(5000);
    // command_id, evidenceBundleId, and the ids on /order/open
    expect((await objetCustody(mf, 'POST', '/secrets/arm', {
      orderId: order, command_id: long, kind: 'custody_seal', secret: 'S',
    })).status).toBe(400);
    expect((await objetCustody(mf, 'POST', '/secrets/arm', {
      orderId: order, command_id: 'arm-huge-secret', kind: 'custody_seal', secret: huge,
    })).status).toBe(400);
    expect((await objetCustody(mf, 'POST', '/order/open', {
      orderId: 'ord-long-ids', taskId: long, packageId: 'p', correlationId: 'c', supplierId: 's',
    })).status).toBe(400);
    // a check NAME is an identifier too, and the list is bounded
    const many: Record<string, boolean> = {};
    for (let i = 0; i < 100; i += 1) many[`check_${i}`] = true;
    expect((await objetCustody(mf, 'POST', '/verification', {
      orderId: order, command_id: 'v-many', riderId: 'r', presentedPickupCode: code,
      checkResults: many, dwellSec: 1, evidenceBundleId: 'e', at: T,
    })).status).toBe(400);
  });
});

/**
 * ⚠ SE-LIVE-3 VERIFIER, ROUND 4 (MINOR) — « SPENT » IS DEADER THAN
 * « SUPERSEDED ». The staleness marker only noticed a LATER ARM, so a
 * redelivered arm of a code that had already been USED still replayed a bare
 * « armed » — the exact false comfort the marker exists to prevent, in the
 * commoner case.
 */
describe('a duplicate arm says when the code has been spent, not only when it was replaced', () => {
  const order = 'ord-spent';
  const code = 'PICKUP-SPENT-0012';

  it('marks a consumed pickup code as spent on redelivery', async () => {
    expect((await objetCustody(mf, 'POST', '/order/open', {
      orderId: order, taskId: 'task-s', packageId: 'pkg-s', correlationId: 'corr-s', supplierId: 'sup-s2',
    })).status).toBe(200);
    const arm = { orderId: order, command_id: 'arm-s', kind: 'pickup_verification_code', secret: code };
    expect((await objetCustody(mf, 'POST', '/secrets/arm', arm)).status).toBe(200);

    // Before it is used, a redelivery is simply a faithful duplicate.
    const beforeUse = await objetCustody(mf, 'POST', '/secrets/arm', arm);
    expect(beforeUse.json).toMatchObject({ ok: true, status: 'armed', duplicate: true });
    expect(beforeUse.json['spent']).toBeUndefined();

    expect((await objetCustody(mf, 'POST', '/verification', {
      orderId: order, command_id: 'v-s', riderId: 'rider-s', presentedPickupCode: code,
      checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: 'ev-s', at: T,
    })).status).toBe(200);

    // After it is used, the same redelivery says so.
    const afterUse = await objetCustody(mf, 'POST', '/secrets/arm', arm);
    expect(afterUse.status).toBe(200);
    expect(afterUse.json).toMatchObject({ ok: true, status: 'armed', duplicate: true, spent: true });
  });
});

/**
 * ⚠ SE-LIVE-3 VERIFIER, ROUND 5 (MINOR) — the attestation this slice ships must
 * be READABLE. Round 3 chained the command log specifically to protect WHO
 * verified, and under the founder's ruling `riderId` is the only attestation
 * this slice ships — but no route returned it. Protected and unreadable is not
 * shipped.
 */
describe('the founder-attested rider identity can be read back', () => {
  const order = 'ord-attest';
  const code = 'PICKUP-ATTEST-0013';

  it('records and returns the rider, the evidence bundle and the dwell — labelled for what it is', async () => {
    expect((await objetCustody(mf, 'POST', '/order/open', {
      orderId: order, taskId: 'task-at', packageId: 'pkg-at', correlationId: 'corr-at', supplierId: 'sup-at',
    })).status).toBe(200);
    expect((await objetCustody(mf, 'POST', '/secrets/arm', {
      orderId: order, command_id: 'arm-at', kind: 'pickup_verification_code', secret: code,
    })).status).toBe(200);
    expect((await objetCustody(mf, 'POST', '/verification', {
      orderId: order, command_id: 'v-at', riderId: 'RIDER-XYZ-ATTESTED', presentedPickupCode: code,
      checkResults: ALL_PASS, dwellSec: 137, evidenceBundleId: 'ev-REAL-PHOTOS-01', at: T,
    })).status).toBe(200);

    await restart(); // it comes back from the log like everything else

    const res = await call('GET', `/ops/attestations?orderId=${order}`, opsAuth);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ ok: true });
    /**
     * ⚠ THE LABEL MOVED FROM THE RESPONSE TO THE ACT (4b round-1 blocker A2).
     * This used to assert a blanket `attribution: 'founder_attested'` on the
     * response, which was true only while the ops key was the only door. The
     * rider door made it a lie for rider-authenticated rows while the field
     * kept claiming otherwise, so the blanket is gone and each act carries
     * its own. Asserted per-row here — a strictly stronger claim, since it
     * now says WHICH act was the founder's word.
     */
    expect(res.json['attribution']).toBeUndefined();
    const rows = res.json['attestations'] as Json[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      command_id: 'v-at',
      riderId: 'RIDER-XYZ-ATTESTED',
      attribution: 'founder_attested',
      evidenceBundleId: 'ev-REAL-PHOTOS-01',
      dwellSec: 137,
      outcome: 'accepted',
      recorded: true,
    });
    // And it still leaks no secret.
    expect(JSON.stringify(res.json)).not.toContain(code);
  }, 60_000);

  /**
   * ⚠ ROUND 6 (MAJOR) — WHICH ATTEMPT BURNED THE CODE. Refusals that differ in
   * the only way that matters were rendered identically, and an `invalid`
   * verification never reaches the ledger, so this route is the only place
   * that fact can be read at all.
   *
   * ⚠ UPDATED 2026-08-09: out-of-policy no longer burns anything. The spine
   * judges the check list BEFORE consuming the code, because policy v2 made
   * the old ordering a live hazard — a rider on a build still asking v1's
   * nine questions would have burned a code and stranded the order for ever.
   * So now exactly ONE thing spends the code: a verification that was
   * actually judgeable. That is what this walks.
   */
  it('⚠ only a JUDGEABLE verification spends the code — the other refusals leave it usable, and each is named', async () => {
    const order = 'ord-attest-burn';
    const code = 'PICKUP-BURN-0014';
    expect((await objetCustody(mf, 'POST', '/order/open', {
      orderId: order, taskId: 'task-ab', packageId: 'pkg-ab', correlationId: 'corr-ab', supplierId: 'sup-ab',
    })).status).toBe(200);
    expect((await objetCustody(mf, 'POST', '/secrets/arm', {
      orderId: order, command_id: 'arm-ab', kind: 'pickup_verification_code', secret: code,
    })).status).toBe(200);

    // 1. wrong code — burns nothing
    await objetCustody(mf, 'POST', '/verification', {
      orderId: order, command_id: 'v-wrong', riderId: 'R-WRONG', presentedPickupCode: 'NOPE',
      checkResults: ALL_PASS, dwellSec: 100, evidenceBundleId: 'ev', at: T,
    });
    // 2. out-of-policy — named, and burns NOTHING (the 2026-08-09 reversal)
    const oop: Record<string, boolean> = { ...ALL_PASS, authenticity: true };
    await objetCustody(mf, 'POST', '/verification', {
      orderId: order, command_id: 'v-oop', riderId: 'R-OOP', presentedPickupCode: code,
      checkResults: oop, dwellSec: 100, evidenceBundleId: 'ev', at: T,
    });
    // 3. the JUDGEABLE one — this is what spends the code, and it succeeds
    const good = await objetCustody(mf, 'POST', '/verification', {
      orderId: order, command_id: 'v-good', riderId: 'R-GOOD', presentedPickupCode: code,
      checkResults: ALL_PASS, dwellSec: 100, evidenceBundleId: 'ev', at: T,
    });
    expect(good.status, 'the code survived both refusals').toBe(200);
    // 4. after the spend — burns nothing, and says which one it is
    await objetCustody(mf, 'POST', '/verification', {
      orderId: order, command_id: 'v-late', riderId: 'R-LATE', presentedPickupCode: code,
      checkResults: ALL_PASS, dwellSec: 100, evidenceBundleId: 'ev', at: T,
    });

    const rows = (await call('GET', `/ops/attestations?orderId=${order}`, opsAuth)).json['attestations'] as Json[];
    const byRider = (id: string): Json | undefined => rows.find((r) => r['riderId'] === id);
    expect(byRider('R-WRONG')).toMatchObject({ reason: 'pickup_code_refused', detail: 'secret_mismatch' });
    expect(byRider('R-OOP')).toMatchObject({ reason: 'check_not_in_policy', detail: 'authenticity' });
    expect(byRider('R-LATE')).toMatchObject({ reason: 'pickup_code_refused', detail: 'secret_already_used' });
    // The three refusals stay distinguishable — that was this pin's point.
    expect(byRider('R-OOP')?.['reason']).not.toBe(byRider('R-WRONG')?.['reason']);
    expect(byRider('R-LATE')?.['detail']).not.toBe(byRider('R-WRONG')?.['detail']);

    // Corroborated independently: the code really is spent.
    const rearm = await objetCustody(mf, 'POST', '/secrets/arm', {
      orderId: order, command_id: 'arm-ab', kind: 'pickup_verification_code', secret: code,
    });
    expect(rearm.json).toMatchObject({ duplicate: true, spent: true });
  });
});

describe('two orders that share a secret STRING are still two separate custody files', () => {
  it('spending it on one leaves the other fully usable — across a restart', async () => {
    const shared = 'SHARED-SECRET-STRING-0008';
    for (const id of ['ord-share-a', 'ord-share-b']) {
      expect((await objetCustody(mf, 'POST', '/order/open', {
        orderId: id, taskId: `task-${id}`, packageId: `pkg-${id}`, correlationId: `corr-${id}`, supplierId: 'sup-s',
      })).status).toBe(200);
      expect((await objetCustody(mf, 'POST', '/secrets/arm', {
        orderId: id, command_id: `arm-${id}`, kind: 'pickup_verification_code', secret: shared,
      })).status).toBe(200);
    }

    // Spend it on A only.
    expect((await objetCustody(mf, 'POST', '/verification', {
      orderId: 'ord-share-a', command_id: 'v-share-a', riderId: 'rider-s', presentedPickupCode: shared,
      checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: 'ev-s', at: T,
    })).status).toBe(200);

    await restart();

    // A is spent…
    const reuseA = await objetCustody(mf, 'POST', '/verification', {
      orderId: 'ord-share-a', command_id: 'v-share-a2', riderId: 'rider-s', presentedPickupCode: shared,
      checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: 'ev-s', at: T,
    });
    expect(reuseA.status).toBe(409);
    expect(reuseA.json).toMatchObject({ detail: 'secret_already_used' });

    // …and B is untouched. A shared registry would have burned this too.
    const useB = await objetCustody(mf, 'POST', '/verification', {
      orderId: 'ord-share-b', command_id: 'v-share-b', riderId: 'rider-s', presentedPickupCode: shared,
      checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: 'ev-s', at: T,
    });
    expect(useB.status).toBe(200);
    expect(useB.json).toMatchObject({ kind: 'accepted' });
  }, 60_000);
});

describe('DURABILITY — the whole point of this slice, across a real process death', () => {
  it('the ledger, its hash chain, the emitted events AND the spent code all survive a restart', async () => {
    const beforeLedger = await call('GET', `/ops/ledger?orderId=${ORDER}`, opsAuth);
    const beforeEvents = await call('GET', `/ops/events?orderId=${ORDER}`, opsAuth);

    await restart(); // the runtime dies here

    const after = await call('GET', `/ops/ledger?orderId=${ORDER}`, opsAuth);
    // BYTE-FOR-BYTE the same ledger — a replay that differed anywhere would
    // change a hash, and the chain check below would fail.
    expect(after.json['entries']).toEqual(beforeLedger.json['entries']);

    const verify = await call('GET', `/ops/ledger/verify?orderId=${ORDER}`, opsAuth);
    expect(verify.json).toMatchObject({ ok: true, valid: true });

    // The spine's emitted events came back too (they are replayed, not stored).
    const afterEvents = await call('GET', `/ops/events?orderId=${ORDER}`, opsAuth);
    expect(afterEvents.json['events']).toEqual(beforeEvents.json['events']);
    expect((afterEvents.json['events'] as Json[]).length).toBeGreaterThan(0);

    // AND THE SPENT CODE IS STILL SPENT. This is the assertion that matters
    // most: if replay rebuilt the registry without its consumption, a used
    // pickup code would work again after any restart.
    const reuse = await objetCustody(mf, 'POST', '/verification', {
      orderId: ORDER, command_id: 'cmd-verify-after-restart', riderId: 'rider-1',
      presentedPickupCode: PICKUP_CODE, checkResults: ALL_PASS, dwellSec: 150,
      evidenceBundleId: 'ev-1', at: T,
    });
    expect(reuse.status).toBe(409);
    expect(reuse.json).toMatchObject({ reason: 'pickup_code_refused', detail: 'secret_already_used' });
  }, 60_000);

  it('a REFUSED verification is recorded as a custody fact and survives too — the refusal path is first-class', async () => {
    const order = 'ord-custody-refused';
    const code = 'PICKUP-REFUSED-0002';
    expect((await objetCustody(mf, 'POST', '/order/open', {
      orderId: order, taskId: 'task-r', packageId: 'pkg-r', correlationId: 'corr-r', supplierId: 'sup-r',
    })).status).toBe(200);
    expect((await objetCustody(mf, 'POST', '/secrets/arm', {
      orderId: order, command_id: 'cmd-arm-r', kind: 'pickup_verification_code', secret: code,
    })).status).toBe(200);

    const refused = await objetCustody(mf, 'POST', '/verification', {
      orderId: order, command_id: 'cmd-verify-r', riderId: 'rider-2',
      presentedPickupCode: code,
      checkResults: { ...ALL_PASS, emballage_intact: false }, // the package arrived damaged
      dwellSec: 200, evidenceBundleId: 'ev-r', at: T,
    });
    expect(refused.status).toBe(200);
    expect(refused.json).toMatchObject({ ok: true, kind: 'refused' });

    await restart();

    const ledger = await call('GET', `/ops/ledger?orderId=${order}`, opsAuth);
    const entries = ledger.json['entries'] as Json[];
    expect(entries).toHaveLength(1);
    expect((entries[0]?.['payload'] as Json)['result']).toBe('refused');
    // Custody NEVER began: no custodian was established by a refused pickup.
    expect(ledger.json['currentCustodian']).toBeNull();
    expect((await call('GET', `/ops/ledger/verify?orderId=${order}`, opsAuth)).json).toMatchObject({ valid: true });
  }, 60_000);

  it('two orders are two separate custody files — one object per order, no bleed', async () => {
    const a = await call('GET', `/ops/ledger?orderId=${ORDER}`, opsAuth);
    const b = await call('GET', `/ops/ledger?orderId=ord-custody-refused`, opsAuth);
    expect(a.json['packageId']).toBe(CHAIN.packageId);
    expect(b.json['packageId']).toBe('pkg-r');
    expect(a.json['entries']).not.toEqual(b.json['entries']);
  });
});

/**
 * ═══ SE-LIVE-5a — THE DELIVERY ACTS, AND THE SIGNAL CROSSES TO SHOP+ ═══
 *
 * SE-I05: « Delivery requires assigned session + `buyerDropCode` + same
 * custody seal + evidence » · §63: « buyer enters `buyerDropCode` LAST »,
 * « evidence supports, never releases » · SE-I09: the signal carries an
 * IDENTITY (supplier_ref), never an amount.
 *
 * Walked on the live roads (CLE-GARDE-1): logistics' key opens the file and
 * arms the pickup code, Shop+'s key arms the buyer's code, and the rider acts
 * on his own code — his seal binds at the begin. The decision is the
 * object's own policy, run when the evidence lands; asked again here on the
 * test harness's road, since no door carries it. The founder's door refuses
 * the drop by name.
 *
 * The receiver below is a CONTRACT-CERTIFIED stand-in for Shop+'s
 * `/fulfillment/progress` door, certified against the REAL door's proven
 * behavior (shop-plus `sandbox-payment-confirm.e2e.test.ts`, SE-LIVE-5b
 * describe): Bearer PROGRESS_WRITE_SECRET or a uniform 401; a canonical
 * `delivery.validated.v1` answers `200 {ok, status:'recorded'}`. Any drift
 * in the real door must be mirrored here BY HAND, eyes open. The logistics
 * stand-in answers the rider-code check as `porte-holder.e2e.test.ts`
 * certifies it: `{ok:true, riderId}` for the one code behind the verify key,
 * with the course question answered when an order is named; 401 otherwise.
 */
describe('SE-LIVE-5a — evidence → decision → drop code LAST → the signal is DELIVERED', () => {
  const D_ORDER = 'ord-custody-livraison';
  const D_CHAIN = {
    orderId: D_ORDER, taskId: 'task-liv', packageId: 'pkg-liv',
    correlationId: `corr-${D_ORDER}`, supplierId: 'supplier-liv-1', paymentMode: 'FULL_PREPAY',
  };
  const PICKUP2 = 'PICKUP-LIV-0001';
  const SEAL = 'SEAL-LIV-0001';
  const DROP = 'DROP-LIV-9042';
  const SHOP_SECRET = 'test-progress-write-secret-sp001';
  const PRODUCE_KEY = 'test-produce-secret-liv-0001';
  const SHOP_ARM_KEY = 'test-shop-arm-secret-liv-0001';
  const VERIFY_KEY = 'test-rider-verify-secret-liv-01';
  const RIDER = 'rider-liv';
  const RIDER_CODE = 'SR-LIV-PERSONAL-0001';
  const auth = (key: string) => ({ Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' });
  const bundle = {
    taskId: 'task-liv', packageId: 'pkg-liv', custodySealId: SEAL,
    artifacts: [{ ref: 'photo-liv-1', sha256: 'a'.repeat(64), mimeType: 'image/jpeg' }],
    capturedAt: T,
  };
  const received: { auth: string | null; path: string; body: Json }[] = [];

  it('walks the whole road on the REAL Worker\'s own doors; every refusal is BY NAME; the founder\'s door cannot drop; the eligibility event reaches the certified door with the supplier on it', async () => {
    // The receiver is a SERVICE BINDING now, exactly as the deployed wrangler
    // binds Shop+'s Worker (the SUPPLY_BASE / error-1042 lesson: never a
    // public-URL Worker-to-Worker fetch). Same certified clauses as before —
    // gate first, uniform 401, canonical 200 {ok, status:'recorded'}.
    await mf.dispose();
    mf = boot(persist, {
      SHOP_PROGRESS_SECRET: SHOP_SECRET,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SHOP_ARM_SECRET: SHOP_ARM_KEY,
      SERA_RIDER_VERIFY_SECRET: VERIFY_KEY,
    }, {
      // Shop+'s transit door answers as its storefront Worker does (shop-plus
      // services/storefront-service/worker/index.ts, `/fulfillment/transit`
      // from l.1439): exactly {orderId, stage: en_route|arrivee, asOf (a
      // date)} — another key is 400 `unknown_field`, any other shape 400
      // `malformed` — and a known order is recorded (200).
      SHOP_PROGRESS: async (request: Request) => {
        const auth = request.headers.get('Authorization');
        if (auth !== `Bearer ${SHOP_SECRET}`) {
          return Response.json({ error: 'unauthorized' }, { status: 401 });
        }
        const path = new URL(request.url).pathname;
        const body = (await request.json().catch(() => ({}))) as Json;
        if (path === '/fulfillment/transit') {
          const extra = Object.keys(body).find((k) => k !== 'orderId' && k !== 'stage' && k !== 'asOf');
          if (extra !== undefined) return Response.json({ ok: false, reason: 'unknown_field', field: extra }, { status: 400 });
          if (typeof body['orderId'] !== 'string' || body['orderId'] === '' || (body['stage'] !== 'en_route' && body['stage'] !== 'arrivee')
            || typeof body['asOf'] !== 'string' || Number.isNaN(Date.parse(body['asOf']))) {
            return Response.json({ ok: false, reason: 'malformed' }, { status: 400 });
          }
        }
        received.push({ auth, path, body });
        return Response.json({ ok: true, status: 'recorded' });
      },
      LOGISTICS: async (request: Request) => {
        if (new URL(request.url).pathname !== '/verify/rider-code') {
          return Response.json({ ok: false, reason: 'not_found' }, { status: 404 });
        }
        if (request.headers.get('Authorization') !== `Bearer ${VERIFY_KEY}`) {
          return Response.json({ error: 'unauthorized' }, { status: 401 });
        }
        const body = (await request.json().catch(() => null)) as Json | null;
        if (body?.['code'] !== RIDER_CODE) return Response.json({ error: 'unauthorized' }, { status: 401 });
        return Response.json(body['orderId'] === undefined ? { ok: true, riderId: RIDER } : { ok: true, riderId: RIDER, courseAcceptee: true });
      },
    });

    // ── the custody file, armed by its producers and in courier custody ────
    expect((await call('POST', '/produce/order/open', auth(PRODUCE_KEY), D_CHAIN)).status).toBe(200);
    const pickupArmed = await call('POST', '/produce/secrets/arm', auth(PRODUCE_KEY), {
      orderId: D_ORDER, command_id: 'cmd-liv-arm-p', kind: 'pickup_verification_code', secret: PICKUP2,
    });
    expect(pickupArmed.status, JSON.stringify(pickupArmed.json)).toBe(200);
    const dropArmed = await call('POST', '/produce-shop/secrets/arm', auth(SHOP_ARM_KEY), {
      orderId: D_ORDER, command_id: 'cmd-liv-arm-d', kind: 'buyer_drop_code', secret: DROP,
    });
    expect(dropArmed.status, JSON.stringify(dropArmed.json)).toBe(200);
    const verified = await call('POST', '/rider/verification', auth(RIDER_CODE), {
      orderId: D_ORDER, command_id: 'cmd-liv-verify',
      presentedPickupCode: PICKUP2, checkResults: ALL_PASS, dwellSec: 150,
      evidenceBundleId: 'ev-liv',
    });
    expect(verified.status, JSON.stringify(verified.json)).toBe(200);
    const begun = await call('POST', '/rider/custody/begin', auth(RIDER_CODE), {
      orderId: D_ORDER, command_id: 'cmd-liv-begin',
      custodySealId: SEAL, sealPhotoRefs: ['seal-photo-liv-1'],
    });
    expect(begun.status, JSON.stringify(begun.json)).toBe(200);
    expect((await call('GET', `/ops/ledger?orderId=${D_ORDER}`, opsAuth)).json['currentCustodian']).toBe(`courier:${RIDER}`);
    // On the road, then at her door: every door act comes after the arrival.
    expect((await call('POST', '/rider/transit/depart', auth(RIDER_CODE), { orderId: D_ORDER, command_id: 'cmd-liv-depart' })).status).toBe(200);
    expect((await call('POST', '/rider/transit/arrive', auth(RIDER_CODE), { orderId: D_ORDER, command_id: 'cmd-liv-arrive' })).status).toBe(200);

    // ── ORDER OF OPERATIONS, refused by name at every early door ───────────
    const earlyDrop = await call('POST', '/rider/delivery/drop', auth(RIDER_CODE), {
      orderId: D_ORDER, command_id: 'cmd-liv-drop-early', dropCode: DROP,
    });
    expect(earlyDrop.status).toBe(409);
    expect(earlyDrop.json).toMatchObject({ reason: 'not_validated' });
    const earlyDecide = await objetCustody(mf, 'POST', '/delivery/decide', {
      orderId: D_ORDER, command_id: 'cmd-liv-decide-early', at: T,
    });
    expect(earlyDecide.status).toBe(409);
    expect(earlyDecide.json).toMatchObject({ reason: 'validation_before_evidence' });

    // ── evidence (bound to chain + seal), once ─────────────────────────────
    const ev = await call('POST', '/rider/delivery/evidence', auth(RIDER_CODE), {
      orderId: D_ORDER, command_id: 'cmd-liv-evidence', bundle,
    });
    expect(ev.status).toBe(200);
    expect(ev.json).toMatchObject({ ok: true, status: 'evidence_recorded' });
    const evAgain = await call('POST', '/rider/delivery/evidence', auth(RIDER_CODE), {
      orderId: D_ORDER, command_id: 'cmd-liv-evidence-2', bundle,
    });
    expect(evAgain.status).toBe(409);
    expect(evAgain.json).toMatchObject({ reason: 'evidence_already_submitted' });

    // ── the decision is POLICY FROM EVIDENCE ───────────────────────────────
    const decide = await objetCustody(mf, 'POST', '/delivery/decide', {
      orderId: D_ORDER, command_id: 'cmd-liv-decide', at: T,
    });
    expect(decide.status).toBe(200);
    expect(decide.json).toMatchObject({ ok: true, result: 'validated' });

    // ── the founder's door: no decision, no drop — refused by name, nothing written
    const avant = JSON.stringify((await call('GET', `/ops/ledger?orderId=${D_ORDER}`, opsAuth)).json);
    const opsDecide = await call('POST', '/ops/delivery/decide', opsAuth, { orderId: D_ORDER, command_id: 'cmd-liv-decide-ops', at: T });
    const opsDrop = await call('POST', '/ops/delivery/drop', opsAuth, { orderId: D_ORDER, command_id: 'cmd-liv-drop-ops', dropCode: DROP, at: T });
    expect({ opsDecide, opsDrop }).toEqual({
      opsDecide: { status: 404, json: { ok: false, reason: 'not_found' } },
      opsDrop: { status: 404, json: { ok: false, reason: 'not_found' } },
    });
    // The decision is the object's own, after a proof: no door carries it, so
    // the producer's key and the rider's own code are refused it the same way.
    const produceDecide = await call('POST', '/produce/delivery/decide', auth(PRODUCE_KEY), { orderId: D_ORDER, command_id: 'cmd-liv-decide-prod', at: T });
    const riderDecide = await call('POST', '/rider/delivery/decide', auth(RIDER_CODE), { orderId: D_ORDER, command_id: 'cmd-liv-decide-rider' });
    expect({ produceDecide, riderDecide }).toEqual({
      produceDecide: { status: 404, json: { ok: false, reason: 'not_found' } },
      riderDecide: { status: 404, json: { ok: false, reason: 'not_found' } },
    });
    expect(JSON.stringify((await call('GET', `/ops/ledger?orderId=${D_ORDER}`, opsAuth)).json)).toBe(avant);

    // ── the drop code, LAST, on the rider's road — wrong refused (and not burned), right transfers
    const wrongDrop = await call('POST', '/rider/delivery/drop', auth(RIDER_CODE), {
      orderId: D_ORDER, command_id: 'cmd-liv-drop-wrong', dropCode: 'NOT-THE-CODE',
    });
    expect(wrongDrop.status).toBe(409);
    expect(wrongDrop.json).toMatchObject({ reason: 'drop_code_refused' });
    const drop = await call('POST', '/rider/delivery/drop', auth(RIDER_CODE), {
      orderId: D_ORDER, command_id: 'cmd-liv-drop', dropCode: DROP,
    });
    expect(drop.status).toBe(200);
    expect(drop.json).toMatchObject({ ok: true, status: 'custody_with_customer' });

    // ── exactly once: the same command replays; a NEW drop says déjà ───────
    const replay = await call('POST', '/rider/delivery/drop', auth(RIDER_CODE), {
      orderId: D_ORDER, command_id: 'cmd-liv-drop', dropCode: DROP,
    });
    expect(replay.status).toBe(200);
    expect(replay.json).toMatchObject({ status: 'custody_with_customer' });
    const second = await call('POST', '/rider/delivery/drop', auth(RIDER_CODE), {
      orderId: D_ORDER, command_id: 'cmd-liv-drop-again', dropCode: DROP,
    });
    expect(second.status).toBe(200);
    expect(second.json).toMatchObject({ status: 'deja_livree' });

    // ── ASK THE LEDGER, not the response: custody is the customer's ────────
    const ledger = await call('GET', `/ops/ledger?orderId=${D_ORDER}`, opsAuth);
    const entries = ledger.json['entries'] as { kind: string; payload: Json }[];
    const transfer = entries.filter((e) => e.kind === 'custody_transition').at(-1)!;
    expect(transfer.payload['to']).toBe('customer');
    const verify = await call('GET', `/ops/ledger/verify?orderId=${D_ORDER}`, opsAuth);
    expect(verify.json).toMatchObject({ headMatches: true });

    // ── THE WIRE: the alarm delivers the ONE eligibility event ─────────────
    // Only THIS order's messages are counted. The receiver hears the whole
    // storage, and an earlier test's order can still have a message waiting
    // there: its wake did not run before that Worker was stopped, so it runs
    // on this boot, with Shop+ now configured, and is rightly delivered here.
    const deCetteCommande = (r: { body: Json }) =>
      ((r.body['payload'] as Json | undefined)?.['order_id'] ?? r.body['orderId']) === D_ORDER;
    const progres = () => received.filter((r) => r.path === '/fulfillment/progress' && deCetteCommande(r));
    const transit = () => received.filter((r) => r.path === '/fulfillment/transit' && deCetteCommande(r));
    for (let i = 0; i < 80 && (progres().length === 0 || transit().length < 2); i += 1) {
      await new Promise((r) => setTimeout(r, 250));
    }
    await new Promise((r) => setTimeout(r, 500));
    expect(progres().length, 'the eligibility signal reaches the Shop+ door, once').toBe(1);
    const wire = progres()[0]!;
    // The rider's road reached Shop+'s transit door too, each stage once, in
    // road order. Its outbox is its own: one alarm pass sends the eligibility
    // row before the transit rows, so nothing here orders the two wires.
    expect(transit().map((r) => r.body['stage'])).toEqual(['en_route', 'arrivee']);
    expect(wire.auth).toBe(`Bearer ${SHOP_SECRET}`);
    expect(wire.body['name']).toBe('delivery.validated.v1');
    const payload = wire.body['payload'] as Json;
    expect(payload['order_id']).toBe(D_ORDER);
    expect(payload['result']).toBe('validated');
    expect(payload['settlement_eligibility']).toBe(true);
    // SE-I09 held: an IDENTITY rides the signal, never an amount…
    expect(payload['supplier_ref']).toBe('supplier-liv-1');
    expect(JSON.stringify(wire.body)).not.toMatch(/amount|fcfa|net|fee/i);
    // …and the correlation is the ORDER'S OWN, which Shop+'s vault checks.
    const envelope = wire.body['envelope'] as Json;
    expect(envelope['correlation_id']).toBe(`corr-${D_ORDER}`);
  }, 60_000);
});
