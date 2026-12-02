import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bytesFromBase64 } from '../src/net/evidence-capture';
import { createManualConnectivity } from '../src/offline/connectivity';
import {
  custodyBegan,
  httpCustodyActs,
  inspectionHeld,
  mintActId,
  returnOpened,
  returnedToSupplier,
  transitArrived,
  transitDeparted,
  validRejectionFault,
  validRejectionRecorded,
  verificationAccepted,
  windowExpiredInto,
  windowExpiresAtOf,
  windowOpened,
  type CustodyAnswer,
} from '../src/net/custody-acts';

/**
 * SE-LIVE-4c-iii · the rider's two custody acts.
 *
 * These are the acts SE-I05 gates custody on, so the tests are written against
 * the LAWS, not the happy path:
 *   · custody begins ONLY on a recorded server answer (Law 7 / SE-I06);
 *   · a custody SECRET never rests on the phone (the offline door is closed);
 *   · the identity comes from the door, so no `riderId` is ever sent;
 *   · the phone's clock never dates a custody transition.
 */

const online = () => createManualConnectivity('online');
const offline = () => createManualConnectivity('offline');
const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const VERIFY = {
  commandId: mintActId(),
  orderId: 'ord-1',
  presentedPickupCode: 'PICKUP-SECRET-1',
  evidenceBundleId: 'ev-1',
  dwellSec: 150,
  checkResults: { produit_conforme: true, quantite_complete: true } as const,
};
const SEAL = {
  commandId: mintActId(),
  orderId: 'ord-1',
  custodySealId: 'SEAL-SECRET-1',
  sealPhotoRefs: ['photo-1.jpg'],
};

describe('custody begins only when the ledger says so', () => {
  it('a recorded seal is the only thing that begins custody', async () => {
    const port = httpCustodyActs('https://custody.dev', online(), async () =>
      json({ ok: true, status: 'custody_with_courier', riderId: 'rider-1' }),
    );
    const answer = await port.beginCustody(SEAL, 'SR-ABCD-EFGH-JKMN');
    expect(answer.kind).toBe('recorded');
    expect(custodyBegan(answer)).toBe(true);
  });

  it('NOTHING else begins custody — not offline, not a refusal, not a dead server', async () => {
    // Law 7: queued = pending, never done; never final custody offline.
    const answers: CustodyAnswer[] = [
      { kind: 'offline' },
      { kind: 'unauthorized' },
      { kind: 'unreachable' },
      { kind: 'unreachable', reason: 'custody_object_unavailable' },
      { kind: 'refused', reason: 'seal_already_used' },
      { kind: 'refused', reason: 'rider_did_not_verify_this_pickup' },
      { kind: 'refused', reason: 'package_claim_not_held' },
    ];
    for (const a of answers) {
      expect(`${a.kind}/${'reason' in a ? a.reason : ''} -> ${custodyBegan(a)}`).toBe(
        `${a.kind}/${'reason' in a ? a.reason : ''} -> false`,
      );
    }
  });

  it('a duplicate is recorded but flagged — a replay is not a second custody', async () => {
    const port = httpCustodyActs('https://custody.dev', online(), async () =>
      json({ ok: true, status: 'custody_with_courier', duplicate: true }),
    );
    const answer = await port.beginCustody(SEAL, 'CODE');
    expect(answer).toMatchObject({ kind: 'recorded', duplicate: true });
    // It still means custody is held — custody replayed its own recorded fact.
    expect(custodyBegan(answer)).toBe(true);
  });
});

describe('⚠ a RECORDED refusal is not a pass (verifier blocker A4)', () => {
  /**
   * Custody records a refused pickup as a first-class custody fact — « no
   * generic failed terminal » — so `custody-do.ts:1219` answers a REFUSED
   * verification with **200 {ok:true, kind:'refused'}**: the same status and
   * the same `ok:true` as an accepted one. Reading only `ok` began custody
   * over goods the rider had just refused.
   */
  const answerFor = async (body: unknown) =>
    httpCustodyActs('https://c.dev', online(), async () => json(body, 200)).verifyPickup(VERIFY, 'CODE');

  it('an accepted verification is accepted', async () => {
    const a = await answerFor({ ok: true, kind: 'accepted', ledgerSeq: 2, chainValid: true });
    expect(a.kind).toBe('recorded');
    expect(verificationAccepted(a)).toBe(true);
  });

  it('⚠ a REFUSED verification is recorded but NOT accepted, and NEVER custody', async () => {
    const a = await answerFor({ ok: true, kind: 'refused', ledgerSeq: 3, chainValid: true });
    // It IS a recorded custody fact — the refusal ladder is first-class.
    expect(a.kind).toBe('recorded');
    // …but the goods were refused: conformity failed, the fault signal is
    // emitted, and custody must not begin (SE-I05; Law 3).
    expect(verificationAccepted(a)).toBe(false);
    expect(custodyBegan(a)).toBe(false);
  });

  it('only a sealed custody transition begins custody, and it says so by name', async () => {
    const sealed = httpCustodyActs('https://c.dev', online(), async () =>
      json({ ok: true, status: 'custody_with_courier', riderId: 'r1' }),
    );
    expect(custodyBegan(await sealed.beginCustody(SEAL, 'CODE'))).toBe(true);
    // A 200 that records something else — anything at all — is not custody.
    for (const body of [{ ok: true }, { ok: true, kind: 'accepted' }, { ok: true, status: 'armed' }]) {
      const other = httpCustodyActs('https://c.dev', online(), async () => json(body, 200));
      expect(`${JSON.stringify(body)} -> ${custodyBegan(await other.beginCustody(SEAL, 'CODE'))}`)
        .toBe(`${JSON.stringify(body)} -> false`);
    }
  });
});

describe('a stalled socket cannot hang the door (verifier blocker A5)', () => {
  it('a request that never resolves is abandoned as unreachable', async () => {
    // React Native fetch has no default timeout; the screen locks the field
    // AND the button while working, so without a deadline the rider's only
    // exit was force-quitting. 50 ms deadline here — the real one is 15 s.
    const port = httpCustodyActs('https://c.dev', online(), (_u, init) =>
      new Promise<Response>((_resolve, reject) => {
        // Never resolves on its own — only the abort signal ends it.
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      }),
      50,
    );
    const answer = await port.beginCustody(SEAL, 'CODE');
    expect(answer).toEqual({ kind: 'unreachable', reason: 'transport' });
  });

  it('passes an abort signal on every request', async () => {
    let sawSignal = false;
    const port = httpCustodyActs('https://c.dev', online(), async (_u, init) => {
      sawSignal = init?.signal !== undefined;
      return json({ ok: true, status: 'custody_with_courier' });
    });
    await port.beginCustody(SEAL, 'CODE');
    expect(sawSignal).toBe(true);
  });
});

describe('a custody secret never rests on this phone', () => {
  it('offline: the act is refused, and NOTHING is sent', async () => {
    let called = 0;
    const port = httpCustodyActs('https://custody.dev', offline(), async () => {
      called += 1;
      return json({ ok: true });
    });
    expect(await port.verifyPickup(VERIFY, 'CODE')).toEqual({ kind: 'offline' });
    expect(await port.beginCustody(SEAL, 'CODE')).toEqual({ kind: 'offline' });
    expect(called).toBe(0);
  });

  it('no module on this path can persist anything', () => {
    // The outbox writes its payload to the document store — right for a photo,
    // wrong for a live pickup code and seal id. This is the standing guard.
    const src = readFileSync(join(import.meta.dirname, '..', 'src/net/custody-acts.ts'), 'utf8');
    expect(src, 'imports the outbox').not.toMatch(/from\s+'.*\/outbox'/);
    expect(src, 'imports the document store').not.toMatch(/from\s+'.*documentStore'/);
    expect(src, 'imports the evidence queue').not.toMatch(/from\s+'.*\/evidence'/);
    expect(src, 'writes a file').not.toMatch(/writeAsStringAsync|FileSystem\./);
    expect(src, 'touches device storage').not.toMatch(/AsyncStorage|SecureStore/);
    expect(src, 'logs').not.toMatch(/\bconsole\.\w+\s*\(/);
  });
});

describe('the act says exactly what custody expects, and nothing more', () => {
  async function capture(run: (p: ReturnType<typeof httpCustodyActs>) => Promise<unknown>) {
    const seen: { url?: string | undefined; auth?: string | undefined; body?: Record<string, unknown> | undefined } = {};
    const port = httpCustodyActs('https://custody.dev/', online(), async (url, init) => {
      seen.url = url;
      seen.auth = new Headers(init?.headers).get('Authorization') ?? undefined;
      seen.body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return json({ ok: true });
    });
    await run(port);
    return seen;
  }

  it('posts the verification to the rider door with the rider code as Bearer', async () => {
    const seen = await capture((p) => p.verifyPickup(VERIFY, 'SR-ABCD-EFGH-JKMN'));
    expect(seen.url).toBe('https://custody.dev/rider/verification');
    expect(seen.auth).toBe('Bearer SR-ABCD-EFGH-JKMN');
    expect(seen.body).toMatchObject({
      orderId: 'ord-1',
      command_id: VERIFY.commandId,
      presentedPickupCode: 'PICKUP-SECRET-1',
      evidenceBundleId: 'ev-1',
      dwellSec: 150,
    });
  });

  it('posts the seal to the rider door, never the ops door', async () => {
    const seen = await capture((p) => p.beginCustody(SEAL, 'CODE'));
    expect(seen.url).toBe('https://custody.dev/rider/custody/begin');
    expect(String(seen.url)).not.toContain('/ops/');
    expect(seen.body).toMatchObject({ custodySealId: 'SEAL-SECRET-1', sealPhotoRefs: ['photo-1.jpg'] });
  });

  it('⚠ never sends a riderId — the door supplies the identity', async () => {
    // On /rider/* custody resolves the rider from logistics and IGNORES the
    // body. A riderId here would be meaningless at best, and an attempt to
    // record someone else's hand at worst (the 4b blocker A2).
    for (const seen of [
      await capture((p) => p.verifyPickup(VERIFY, 'CODE')),
      await capture((p) => p.beginCustody(SEAL, 'CODE')),
    ]) {
      expect(Object.keys(seen.body ?? {})).not.toContain('riderId');
    }
  });

  it("⚠ never sends `at` — the phone's clock cannot date a custody transition", async () => {
    // Custody stamps its own clock when the field is absent. A cheap handset's
    // clock is wrong by hours and the rider can set it. (JOURNAL « B6 ».)
    for (const seen of [
      await capture((p) => p.verifyPickup(VERIFY, 'CODE')),
      await capture((p) => p.beginCustody(SEAL, 'CODE')),
    ]) {
      expect(Object.keys(seen.body ?? {})).not.toContain('at');
    }
  });

  it('the secrets travel in the body over TLS, never in the URL', async () => {
    for (const seen of [
      await capture((p) => p.verifyPickup(VERIFY, 'CODE')),
      await capture((p) => p.beginCustody(SEAL, 'CODE')),
    ]) {
      expect(seen.url).not.toContain('PICKUP-SECRET-1');
      expect(seen.url).not.toContain('SEAL-SECRET-1');
      expect(seen.url).not.toContain('CODE');
    }
  });
});

describe('a refusal, a dead server and a dead code are three different answers', () => {
  const answerFor = async (body: unknown, status: number): Promise<CustodyAnswer> =>
    httpCustodyActs('https://c.dev', online(), async () => json(body, status)).beginCustody(SEAL, 'CODE');

  it("custody's own refusals come back by name, so the screen can speak plainly", async () => {
    for (const reason of [
      'seal_already_used',
      'rider_did_not_verify_this_pickup',
      'package_claim_not_held',
      'pickup_code_refused',
    ]) {
      expect(await answerFor({ ok: false, reason }, 409)).toEqual({ kind: 'refused', reason });
    }
  });

  it('a 401 is the code, not the package', async () => {
    expect(await answerFor({ error: 'unauthorized' }, 401)).toEqual({ kind: 'unauthorized' });
  });

  it('the door being unable to reach the object is NOT a custody refusal', async () => {
    // 503 custody_object_unavailable / rider_directory_unavailable. Retrying
    // the SAME command_id is safe and correct; calling it a refusal would send
    // a rider away from a package they should be sealing.
    expect(await answerFor({ ok: false, reason: 'custody_object_unavailable' }, 503)).toEqual({
      kind: 'unreachable',
      reason: 'custody_object_unavailable',
    });
    expect(await answerFor({ ok: false, reason: 'rider_directory_unavailable' }, 503)).toEqual({
      kind: 'unreachable',
      reason: 'rider_directory_unavailable',
    });
  });

  it('a transport failure is unreachable, never a refusal', async () => {
    const port = httpCustodyActs('https://c.dev', online(), async () => {
      throw new Error('socket died');
    });
    expect(await port.beginCustody(SEAL, 'CODE')).toEqual({ kind: 'unreachable', reason: 'transport' });
  });

  it('a 200 we cannot read is not a recorded act', async () => {
    const port = httpCustodyActs('https://c.dev', online(), async () => new Response('<html>', { status: 200 }));
    const answer = await port.beginCustody(SEAL, 'CODE');
    expect(answer).toEqual({ kind: 'unreachable', reason: 'unreadable_answer' });
    expect(custodyBegan(answer)).toBe(false);
  });

  it('a 200 whose body is not ok:true is a refusal, not a success', async () => {
    const answer = await answerFor({ ok: false, reason: 'no_evidence_refs' }, 200);
    expect(answer).toEqual({ kind: 'refused', reason: 'no_evidence_refs' });
    expect(custodyBegan(answer)).toBe(false);
  });
});

describe('RETOUR-VIVANT-1 — the ladder and the road home, on the same door with the same discipline', () => {
  async function capture(run: (p: ReturnType<typeof httpCustodyActs>) => Promise<CustodyAnswer>, answer: unknown = { ok: true }) {
    const seen: { url?: string | undefined; auth?: string | undefined; body?: Record<string, unknown> | undefined; answer?: CustodyAnswer } = {};
    const port = httpCustodyActs('https://custody.dev/', online(), async (url, init) => {
      seen.url = url;
      seen.auth = new Headers(init?.headers).get('Authorization') ?? undefined;
      seen.body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return json(answer);
    });
    seen.answer = await run(port);
    return seen;
  }

  it('the refusal posts to /rider/door/refusal — Bearer, and EXACTLY orderId + command_id + reasonCode (no clock, no identity)', async () => {
    const seen = await capture((p) => p.refuseAtDoor({ commandId: 'cmd-r1' as never, orderId: 'ord-9', reasonCode: 'insufficient_balance' }, 'SR-ABCD-EFGH-JKMN'));
    expect(seen.url).toBe('https://custody.dev/rider/door/refusal');
    expect(seen.auth).toBe('Bearer SR-ABCD-EFGH-JKMN');
    expect(seen.body).toEqual({ orderId: 'ord-9', command_id: 'cmd-r1', reasonCode: 'insufficient_balance' });
  });

  it('the expiry posts to /rider/door/expire with orderId + command_id and NOTHING else — custody’s clock decides', async () => {
    const seen = await capture((p) => p.expireWindow('SR-ABCD-EFGH-JKMN', 'ord-9', 'cmd-x1' as never));
    expect(seen.url).toBe('https://custody.dev/rider/door/expire');
    expect(seen.body).toEqual({ orderId: 'ord-9', command_id: 'cmd-x1' });
  });

  it('the return-open posts the seal in the BODY to /rider/return/open', async () => {
    const seen = await capture((p) => p.openReturn({ commandId: 'cmd-o1' as never, orderId: 'ord-9', returnSealId: 'SC-4K7M-9PQR' }, 'C'));
    expect(seen.url).toBe('https://custody.dev/rider/return/open');
    expect(seen.body).toEqual({ orderId: 'ord-9', command_id: 'cmd-o1', returnSealId: 'SC-4K7M-9PQR' });
  });

  it('the handover posts BOTH keys in one act to /rider/return/handover', async () => {
    const seen = await capture((p) => p.completeReturn({ commandId: 'cmd-h1' as never, orderId: 'ord-9', sellerKey: 'F2N-8QW', riderKey: 'RTR-K7M' }, 'C'));
    expect(seen.url).toBe('https://custody.dev/rider/return/handover');
    expect(seen.body).toEqual({ orderId: 'ord-9', command_id: 'cmd-h1', sellerKey: 'F2N-8QW', riderKey: 'RTR-K7M' });
  });

  it('the valid refusal carries `refusalColumn: valid` on the inspection act — and the accept road still omits it', async () => {
    const base = {
      commandId: 'cmd-i1' as never, orderId: 'ord-9', inspectionCategory: 'uncategorised_conservative',
      packageOpened: false, manufacturerSealOpened: false, custodySealIntact: false,
      startedAt: '2026-09-17T09:00:00.000Z', completedAt: '2026-09-17T09:00:00.000Z', evidenceBundleId: 'sans-photo-porte-ord-9',
    };
    const refusal = await capture((p) => p.recordDoorInspection({ ...base, buyerAccepts: false, refusalColumn: 'valid' }, 'C'));
    expect(refusal.body).toMatchObject({ buyerAccepts: false, refusalColumn: 'valid', custodySealIntact: false });
    const accord = await capture((p) => p.recordDoorInspection({ ...base, custodySealIntact: true, buyerAccepts: true }, 'C'));
    expect(Object.keys(accord.body ?? {})).not.toContain('refusalColumn');
  });

  it('NEVER queued offline: all four acts refuse honestly and nothing is sent', async () => {
    let called = 0;
    const port = httpCustodyActs('https://custody.dev', offline(), async () => {
      called += 1;
      return json({ ok: true });
    });
    expect(await port.refuseAtDoor({ commandId: 'c1' as never, orderId: 'o', reasonCode: 'fraud' }, 'C')).toEqual({ kind: 'offline' });
    expect(await port.expireWindow('C', 'o', 'c2' as never)).toEqual({ kind: 'offline' });
    expect(await port.openReturn({ commandId: 'c3' as never, orderId: 'o', returnSealId: 's' }, 'C')).toEqual({ kind: 'offline' });
    expect(await port.completeReturn({ commandId: 'c4' as never, orderId: 'o', sellerKey: 'a', riderKey: 'b' }, 'C')).toEqual({ kind: 'offline' });
    expect(called).toBe(0);
  });

  it('the ledger’s words are read by NAME — and a refused pair, a closed window, an unopened return never read as done', async () => {
    const answerFor = async (body: unknown, status: number): Promise<CustodyAnswer> => {
      const port = httpCustodyActs('https://c.dev', online(), async () => json(body, status));
      return port.completeReturn({ commandId: 'c' as never, orderId: 'o', sellerKey: 'a', riderKey: 'b' }, 'C');
    };
    const opened = await answerFor({ ok: true, kind: 'window_opened', outcome: { family: 'retry', attempt: { number: 1, windowExpiresAt: '2026-09-17T09:15:00.000Z' } } }, 200);
    expect(windowOpened(opened)).toBe(true);
    expect(windowExpiresAtOf(opened)).toBe('2026-09-17T09:15:00.000Z');
    expect(windowExpiredInto(opened)).toBeNull();
    const expired = await answerFor({ ok: true, kind: 'window_expired', outcome: { family: 'return', attempt: { number: 2 } } }, 200);
    expect(windowExpiredInto(expired)).toBe('return');
    expect(windowExpiresAtOf(expired)).toBeNull();
    expect(windowExpiredInto(await answerFor({ ok: true, kind: 'window_expired', outcome: { family: 'reschedule' } }, 200))).toBe('reschedule');
    // A family this app does not know is NOT an arm — null, never a guess.
    expect(windowExpiredInto(await answerFor({ ok: true, kind: 'window_expired', outcome: { family: 'elsewhere' } }, 200))).toBeNull();
    expect(returnOpened(await answerFor({ ok: true, kind: 'return_opened' }, 200))).toBe(true);
    const home = await answerFor({ ok: true, kind: 'returned_to_supplier' }, 200);
    expect(returnedToSupplier(home)).toBe(true);
    const valid = await answerFor({ ok: true, kind: 'valid_rejection', faultClass: 'sera' }, 200);
    expect(validRejectionRecorded(valid)).toBe(true);
    expect(validRejectionFault(valid)).toBe('sera');
    expect(validRejectionFault(await answerFor({ ok: true, kind: 'accepted' }, 200))).toBeNull();
    // Refusals by name, and none of them is a terminal.
    for (const reason of ['return_two_key_refused', 'window_not_expired', 'return_not_open', 'no_valid_rejection', 'ladder_already_open']) {
      const refused = await answerFor({ ok: false, reason }, 409);
      expect(refused).toEqual({ kind: 'refused', reason });
      expect(returnedToSupplier(refused)).toBe(false);
      expect(windowOpened(refused)).toBe(false);
      expect(returnOpened(refused)).toBe(false);
    }
  });
});

describe('VRAI-ROUTE — the two transit facts, on the same door with the same discipline', () => {
  async function captureTransit(run: (p: ReturnType<typeof httpCustodyActs>) => Promise<CustodyAnswer>) {
    const seen: { url?: string | undefined; auth?: string | undefined; body?: Record<string, unknown> | undefined; answer?: CustodyAnswer } = {};
    const port = httpCustodyActs('https://custody.dev/', online(), async (url, init) => {
      seen.url = url;
      seen.auth = new Headers(init?.headers).get('Authorization') ?? undefined;
      seen.body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return json({ ok: true, status: 'departed' });
    });
    seen.answer = await run(port);
    return seen;
  }

  it('posts the departure to /rider/transit/depart — Bearer, and EXACTLY orderId + command_id', async () => {
    const seen = await captureTransit((p) => p.depart('SR-ABCD-EFGH-JKMN', 'ord-9', 'cmd-t1' as never));
    expect(seen.url).toBe('https://custody.dev/rider/transit/depart');
    expect(seen.auth).toBe('Bearer SR-ABCD-EFGH-JKMN');
    // toEqual pins the WHOLE body: no riderId, no `at`, no secret — a transit
    // fact carries only which order and which command.
    expect(seen.body).toEqual({ orderId: 'ord-9', command_id: 'cmd-t1' });
  });

  it('posts the arrival to /rider/transit/arrive with the same shape', async () => {
    const seen = await captureTransit((p) => p.arrive('SR-ABCD-EFGH-JKMN', 'ord-9', 'cmd-t2' as never));
    expect(seen.url).toBe('https://custody.dev/rider/transit/arrive');
    expect(seen.auth).toBe('Bearer SR-ABCD-EFGH-JKMN');
    expect(seen.body).toEqual({ orderId: 'ord-9', command_id: 'cmd-t2' });
  });

  it('NEVER queued offline: both acts refuse honestly and nothing is sent', async () => {
    let called = 0;
    const port = httpCustodyActs('https://custody.dev', offline(), async () => {
      called += 1;
      return json({ ok: true, status: 'departed' });
    });
    expect(await port.depart('CODE', 'ord-1', 'cmd-1' as never)).toEqual({ kind: 'offline' });
    expect(await port.arrive('CODE', 'ord-1', 'cmd-2' as never)).toEqual({ kind: 'offline' });
    expect(called).toBe(0);
  });

  it("custody's refusals come back by name, and neither ever reads as departed/arrived", async () => {
    const answerFor = async (body: unknown, status: number, act: 'depart' | 'arrive'): Promise<CustodyAnswer> => {
      const port = httpCustodyActs('https://c.dev', online(), async () => json(body, status));
      return act === 'depart' ? port.depart('C', 'ord-1', 'cmd-1' as never) : port.arrive('C', 'ord-1', 'cmd-1' as never);
    };
    // depart before the seal: the ledger says the package is not this rider's.
    const notHeld = await answerFor({ ok: false, reason: 'custody_not_with_courier' }, 409, 'depart');
    expect(notHeld).toEqual({ kind: 'refused', reason: 'custody_not_with_courier' });
    expect(transitDeparted(notHeld)).toBe(false);
    // arrive before depart: the departure must be recorded first.
    const notDeparted = await answerFor({ ok: false, reason: 'not_departed' }, 409, 'arrive');
    expect(notDeparted).toEqual({ kind: 'refused', reason: 'not_departed' });
    expect(transitArrived(notDeparted)).toBe(false);
    // the standard transport outcomes hold for both acts.
    expect(await answerFor({ error: 'unauthorized' }, 401, 'depart')).toEqual({ kind: 'unauthorized' });
    expect(await answerFor({ ok: false, reason: 'custody_object_unavailable' }, 503, 'arrive')).toEqual({
      kind: 'unreachable',
      reason: 'custody_object_unavailable',
    });
  });

  it('a replay answers deja — the same recorded fact, never a second transition', async () => {
    const port = httpCustodyActs('https://c.dev', online(), async () =>
      json({ ok: true, status: 'deja', duplicate: true }),
    );
    const replayed = await port.depart('C', 'ord-1', 'cmd-1' as never);
    expect(replayed).toMatchObject({ kind: 'recorded', duplicate: true });
    expect(transitDeparted(replayed)).toBe(true);
    expect(transitArrived(await port.arrive('C', 'ord-1', 'cmd-1' as never))).toBe(true);
  });

  it('only the named status (or its replay) counts — nothing else is a road fact', () => {
    const recorded = (body: Record<string, unknown>): CustodyAnswer => ({ kind: 'recorded', duplicate: false, body });
    expect(transitDeparted(recorded({ ok: true, status: 'departed' }))).toBe(true);
    expect(transitArrived(recorded({ ok: true, status: 'arrived' }))).toBe(true);
    const neither: CustodyAnswer[] = [
      recorded({ ok: true }),
      recorded({ ok: true, status: 'custody_with_courier' }),
      { kind: 'offline' },
      { kind: 'unauthorized' },
      { kind: 'unreachable' },
      { kind: 'refused', reason: 'custody_not_with_courier' },
      { kind: 'refused', reason: 'not_departed' },
    ];
    for (const answer of neither) {
      const label = `${answer.kind}/${'reason' in answer ? answer.reason : JSON.stringify('body' in answer ? answer.body : '')}`;
      expect(`${label} departed=${transitDeparted(answer)} arrived=${transitArrived(answer)}`).toBe(`${label} departed=false arrived=false`);
    }
    // and each fact is ITS OWN: an arrival is not a departure, nor the reverse.
    expect(transitDeparted(recorded({ ok: true, status: 'arrived' }))).toBe(false);
    expect(transitArrived(recorded({ ok: true, status: 'departed' }))).toBe(false);
  });
});

describe('VRAI-ROUTE — the machine-carried verification code (founder ruling 2026-08-10)', () => {
  it('a session with no code refuses LOCALLY by name, and nothing leaves the phone', async () => {
    let called = 0;
    const port = httpCustodyActs('https://c.dev', online(), async () => {
      called += 1;
      return json({ ok: true });
    });
    for (const missing of [null, '']) {
      const answer = await port.verifyPickup({ ...VERIFY, presentedPickupCode: missing }, 'CODE');
      expect(answer).toEqual({ kind: 'refused', reason: 'verification_code_missing' });
    }
    // Not a byte on the wire: an empty string is never sent to be refused.
    expect(called).toBe(0);
  });

  it('a carried code still travels exactly as before', async () => {
    let body: Record<string, unknown> | undefined;
    const port = httpCustodyActs('https://c.dev', online(), async (_u, init) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return json({ ok: true, kind: 'accepted' });
    });
    await port.verifyPickup({ ...VERIFY, presentedPickupCode: 'KDF-347' }, 'CODE');
    expect(body?.['presentedPickupCode']).toBe('KDF-347');
  });
});

describe('one act, one identity', () => {
  it('mints distinct ids, and the SAME id is reused across a retry', async () => {
    expect(mintActId()).not.toBe(mintActId());
    const act = { ...SEAL, commandId: mintActId() };
    const sent: string[] = [];
    const port = httpCustodyActs('https://c.dev', online(), async (_u, init) => {
      sent.push(String((JSON.parse(String(init?.body)) as Record<string, unknown>)['command_id']));
      return json({ ok: false, reason: 'x' }, 503);
    });
    await port.beginCustody(act, 'CODE');
    await port.beginCustody(act, 'CODE'); // the retry after a 503
    // Custody dedupes on command_id and replays its recorded answer, so a
    // retry can never produce a second custody transition.
    expect(sent).toEqual([act.commandId, act.commandId]);
  });
});

describe('⚠ base64 → bytes, because the bucket sniffs MAGIC BYTES (A1)', () => {
  // The camera hands back base64 and the media-service identifies the format
  // from the first bytes. A decoder that is wrong at the head turns every
  // upload into `unsupported_type` on the device only — invisible in CI, fatal
  // at the stall. So it is decoded here, in the file with no native import,
  // and checked against real magic numbers.
  const b64 = (bytes: number[]): string => Buffer.from(Uint8Array.from(bytes)).toString('base64');

  it('reproduces the bytes exactly, at every padding length', () => {
    for (const bytes of [[1], [1, 2], [1, 2, 3], [1, 2, 3, 4], [0, 255, 128, 64, 32]]) {
      expect([...(bytesFromBase64(b64(bytes)) ?? [])], `${bytes.length} bytes`).toEqual(bytes);
    }
  });

  it('gets a JPEG and a PNG header byte-exact', () => {
    const jpeg = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10];
    const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    expect([...(bytesFromBase64(b64(jpeg)) ?? [])]).toEqual(jpeg);
    expect([...(bytesFromBase64(b64(png)) ?? [])]).toEqual(png);
  });

  it('refuses anything malformed rather than uploading rubbish as proof', () => {
    // A photo we cannot decode is no photo — which stops the act, exactly as
    // « no photo, no seal » requires. It must never return partial bytes.
    for (const bad of ['', 'a', 'ab@=', '====', 'AAAA!', 'A']) {
      expect(bytesFromBase64(bad), bad).toBeNull();
    }
  });

  it('tolerates the line breaks some encoders insert', () => {
    const bytes = [1, 2, 3, 4, 5, 6];
    expect([...(bytesFromBase64(b64(bytes).replace(/(.{4})/g, '$1\n')) ?? [])]).toEqual(bytes);
  });
});

/**
 * ═══ PORTE-CUSTODY part C — the §6.3 door inspection, accept road ═══
 *
 * The FIXED contract (founder-approved 2026-08-14): `POST
 * /rider/door/inspection`, rider's own code as Bearer, the accept road's
 * facts verbatim, `refusalColumn` OMITTED. Same laws as every sibling:
 * offline is an honest refusal (no queue), no `riderId`, no `at`.
 */
describe('PORTE-CUSTODY — the door inspection says exactly what the contract fixed', () => {
  const DOOR = {
    commandId: mintActId(),
    orderId: 'ord-porte-1',
    inspectionCategory: 'uncategorised_conservative',
    packageOpened: false,
    manufacturerSealOpened: false,
    custodySealIntact: true,
    buyerAccepts: true,
    startedAt: '2026-08-14T10:00:00.000Z',
    completedAt: '2026-08-14T10:00:00.000Z',
    evidenceBundleId: 'sans-photo-porte-ord-porte-1',
  };

  async function capture() {
    const seen: { url?: string; auth?: string | null; body?: Record<string, unknown> } = {};
    const port = httpCustodyActs('https://custody.dev', online(), async (url, init) => {
      seen.url = url;
      seen.auth = new Headers(init?.headers).get('Authorization');
      seen.body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return json({ ok: true, kind: 'accepted' });
    });
    await port.recordDoorInspection(DOOR, 'SR-ABCD-EFGH-JKMN');
    return seen;
  }

  it('posts to the rider door with the rider code as Bearer, body per the fixed contract', async () => {
    const seen = await capture();
    expect(seen.url).toBe('https://custody.dev/rider/door/inspection');
    expect(seen.auth).toBe('Bearer SR-ABCD-EFGH-JKMN');
    expect(seen.body).toEqual({
      orderId: 'ord-porte-1',
      command_id: DOOR.commandId,
      inspectionCategory: 'uncategorised_conservative',
      packageOpened: false,
      manufacturerSealOpened: false,
      custodySealIntact: true,
      buyerAccepts: true,
      startedAt: '2026-08-14T10:00:00.000Z',
      completedAt: '2026-08-14T10:00:00.000Z',
      evidenceBundleId: 'sans-photo-porte-ord-porte-1',
    });
  });

  it('⚠ refusalColumn, riderId and `at` are ABSENT on the accept road — byte-exact, not by luck', async () => {
    const seen = await capture();
    for (const banned of ['refusalColumn', 'riderId', 'at']) {
      expect(Object.keys(seen.body ?? {}), banned).not.toContain(banned);
    }
  });

  it('offline: the act refuses honestly and NOTHING is sent — the drop’s own law, kept', async () => {
    let called = 0;
    const port = httpCustodyActs('https://custody.dev', offline(), async () => {
      called += 1;
      return json({ ok: true, kind: 'accepted' });
    });
    expect(await port.recordDoorInspection(DOOR, 'CODE')).toEqual({ kind: 'offline' });
    expect(called).toBe(0);
  });

  it('inspectionHeld: the ledger’s accepted, its repeat, and custody naming her recorded accord are the SAME held truth — a bare refusal is not', () => {
    const rec = (body: Record<string, unknown>, duplicate = false): CustodyAnswer =>
      ({ kind: 'recorded', duplicate, body });
    expect(inspectionHeld(rec({ ok: true, kind: 'accepted' }))).toBe(true);
    expect(inspectionHeld(rec({ ok: true, kind: 'accepted', duplicate: true }, true))).toBe(true);
    expect(inspectionHeld({ kind: 'refused', reason: 'inspection_already_accepted' })).toBe(true);
    // A refusal that names no recorded accord is never read as her accord.
    expect(inspectionHeld({ kind: 'refused', reason: 'inspection_already_recorded' })).toBe(false);
    expect(inspectionHeld({ kind: 'refused', reason: 'inspection_already_refused_valid' })).toBe(false);
    expect(inspectionHeld({ kind: 'refused', reason: 'inspection_already_refused_buyer_risk' })).toBe(false);
  });

  it('⚠ NOTHING else is held — not a rejection arm, not a refusal, not a dead wire', () => {
    const answers: CustodyAnswer[] = [
      { kind: 'recorded', duplicate: false, body: { ok: true, kind: 'valid_rejection', faultClass: 'seller' } },
      { kind: 'recorded', duplicate: false, body: { ok: true, kind: 'invalid_rejection' } },
      { kind: 'recorded', duplicate: false, body: { ok: true } },
      { kind: 'refused', reason: 'inspection_not_awaited' },
      { kind: 'offline' },
      { kind: 'unauthorized' },
      { kind: 'unreachable' },
    ];
    for (const a of answers) {
      expect(inspectionHeld(a), `${a.kind}/${'reason' in a ? a.reason : JSON.stringify('body' in a ? a.body : '')}`).toBe(false);
    }
  });
});
