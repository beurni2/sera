import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PICKUP_VERIFICATION_POLICY_V1 } from '../src/pickup-verification-policy.js';
import { CustodySpine } from '../src/custody-spine.js';
import { CustodyDO } from '../worker/custody-do.js';
import { PackageClaimDO } from '../worker/package-claim-do.js';

/**
 * ═══ THE FOUNDER'S RETURN OPENS ON THE RIDER'S SEAL, WHATEVER FAULT THE LADDER RECORDED ═══
 *
 * Sera-Build-Spec §6.5: « dispatcher applies retry/reschedule/return ». A
 * course whose window passed on a provider failure (the fault is the payment
 * provider's, not the buyer's) and that the founder sent home must open on
 * the rider's seal act, with that fault on the record and no fee
 * (REPROGRAMMATION-2: the dispatcher's return retains nothing).
 *
 * The rider's act opens it only on a mark THIS object sets on the command
 * when it builds it — while the decision waits on the file — never on a
 * caller's field. A command logged before the mark existed carries none, so
 * it replays exactly as it was answered: the custody file's head still
 * matches and nothing diverges.
 *
 * The spine is driven directly; the object runs in Node on a STORAGE DOUBLE
 * (storage is a platform boundary; no app code is stubbed). The namespace in
 * front of the claim object only routes by name to a real `PackageClaimDO`.
 *
 * ═══ THE DOUBLE'S BOUNDS (it may never exceed them) ═══
 * · get / put / delete / list / getAlarm / setAlarm with the platform's
 *   shapes: one key or many, a Map back from a many-key get and from list,
 *   list in key order, values cloned on the way in and out.
 * · It says nothing about time, limits or durability, and refuses nothing.
 * · The one row this file writes by hand is a command exactly as the object
 *   logged it before the mark existed, with the head the object computes
 *   (its own fold, re-done here): a wrong fold is caught by the object as
 *   `command_log_tampered`, never passed.
 */

const T = '2026-12-01T08:00:00.000Z';
const T16 = '2026-12-01T08:16:00.000Z';
const CHAIN = { order_id: 'order-decide-1', task_id: 'task-decide-1', package_id: 'pkg-decide-1', correlation_id: 'corr-decide-1' };
const allPass = Object.fromEntries(PICKUP_VERIFICATION_POLICY_V1.checks.map((c) => [c, true]));
const ALL_PASS_V2 = { produit_conforme: true, quantite_complete: true, emballage_intact: true };
const LOG_PREFIX = 'custody:cmd:';
/** A payment-provider failure happens only where money is owed at the door. */
const DOOR = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR' as const;
const HEAD_KEY = 'custody:ledger-head:v1';

function spineAvecLeCoursier(): CustodySpine {
  const spine = new CustodySpine(CHAIN, 'sup-1', DOOR);
  expect(spine.secrets.register('pickup_verification_code', CHAIN.order_id, 'pvc-1')).toEqual({ ok: true });
  expect(spine.secrets.register('custody_seal', CHAIN.order_id, 'seal-1')).toEqual({ ok: true });
  spine.establishSellerCustody(T);
  const v = spine.verifyPickup({ orderId: CHAIN.order_id, riderId: 'r-1', checkResults: allPass, dwellSec: 150, evidenceBundleId: 'eb-1', custodySealId: 'seal-1' }, 'pvc-1', T);
  if (v.kind !== 'accepted') throw new Error('setup verify');
  const c = spine.beginCustody({ riderId: 'r-1', verificationOrderId: CHAIN.order_id, custodySealId: 'seal-1', sealPhotoRefs: [], at: T });
  if (!c.ok) throw new Error('setup custody');
  return spine;
}

/** The window passed on this reason into `reschedule`, then the founder sent it home. */
function renvoyeParLeFondateur(raison: string): CustodySpine {
  const spine = spineAvecLeCoursier();
  expect(spine.recordDoorRefusal(raison, T).ok).toBe(true);
  expect(spine.escalateExpiredWindow(T16)).toMatchObject({ ok: true, outcome: { family: 'reschedule' } });
  expect(spine.applyDispatcherReturn(T16)).toMatchObject({ ok: true, outcome: { family: 'return' } });
  return spine;
}

describe('the spine: the founder’s return opens on the marked seal act, and only then', () => {
  it('provider failure: unmarked, the act is refused as before; marked, the return opens with the provider’s fault and no fee', () => {
    const spine = renvoyeParLeFondateur('provider_failure');
    expect(spine.dispatcherReturnAwaitsOpen()).toBe(true);
    expect(spine.openReturn({ returnSealId: 'rs-1', at: T16 })).toEqual({ ok: false, reason: 'no_valid_rejection' });
    expect(spine.returnFlowState()).toBeNull();

    const opened = spine.openReturn({ returnSealId: 'rs-1', at: T16, dispatcherDecided: true });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(opened.events[0]!.payload).toEqual({
      order_id: CHAIN.order_id, task_id: CHAIN.task_id, family: 'return', reason_code: 'provider_failure', fault_class: 'payment_provider', fee_retained: false,
    });
    expect(spine.isFeeRetainedRecorded(CHAIN.order_id)).toBe(false);
    expect(spine.returnFlowState()).toBe('opened');
    expect(spine.dispatcherReturnAwaitsOpen()).toBe(false);
  });

  it('the mark alone opens nothing: before the founder decided, a marked act is refused and the ladder stays at reschedule', () => {
    const spine = spineAvecLeCoursier();
    spine.recordDoorRefusal('provider_failure', T);
    spine.escalateExpiredWindow(T16);
    expect(spine.dispatcherReturnAwaitsOpen()).toBe(false);
    expect(spine.openReturn({ returnSealId: 'rs-1', at: T16, dispatcherDecided: true })).toEqual({ ok: false, reason: 'no_valid_rejection' });
    expect(spine.currentLadderOutcome()?.family).toBe('reschedule');
    expect(spine.returnFlowState()).toBeNull();
  });

  it('the buyer-fault road is today’s: honest absence sent home opens unmarked, the buyer’s fault, no fee', () => {
    const spine = renvoyeParLeFondateur('honest_absence');
    const opened = spine.openReturn({ returnSealId: 'rs-1', at: T16 });
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(opened.events[0]!.payload).toMatchObject({ reason_code: 'honest_absence', fault_class: 'buyer', fee_retained: false });
  });
});

class Stockage {
  readonly map = new Map<string, unknown>();
  alarm: number | null = null;

  async get(key: string | string[]): Promise<unknown> {
    if (Array.isArray(key)) {
      const out = new Map<string, unknown>();
      for (const k of key) if (this.map.has(k)) out.set(k, structuredClone(this.map.get(k)));
      return out;
    }
    return this.map.has(key) ? structuredClone(this.map.get(key)) : undefined;
  }

  async put(key: string | Record<string, unknown>, value?: unknown): Promise<void> {
    const entries = typeof key === 'string' ? [[key, value] as const] : Object.entries(key);
    for (const [k, v] of entries) this.map.set(k, structuredClone(v));
  }

  async delete(key: string | string[]): Promise<boolean | number> {
    if (Array.isArray(key)) return key.filter((k) => this.map.delete(k)).length;
    return this.map.delete(key);
  }

  async list(options: { prefix?: string } = {}): Promise<Map<string, unknown>> {
    const prefix = options.prefix ?? '';
    const keys = [...this.map.keys()].filter((k) => k.startsWith(prefix)).sort();
    return new Map(keys.map((k) => [k, structuredClone(this.map.get(k))]));
  }

  async getAlarm(): Promise<number | null> {
    return this.alarm;
  }

  async setAlarm(at: number | Date): Promise<void> {
    this.alarm = typeof at === 'number' ? at : at.getTime();
  }

  async deleteAlarm(): Promise<void> {
    this.alarm = null;
  }
}

const etat = (storage: Stockage): DurableObjectState =>
  ({ storage, blockConcurrencyWhile: <U>(fn: () => Promise<U>) => fn() }) as unknown as DurableObjectState;

function espaceDesColis(): DurableObjectNamespace {
  const objets = new Map<string, PackageClaimDO>();
  return {
    idFromName: (name: string) => ({ name }),
    get: (id: { name: string }) => ({
      fetch: (request: Request) => {
        if (!objets.has(id.name)) objets.set(id.name, new PackageClaimDO(etat(new Stockage())));
        return objets.get(id.name)!.fetch(request);
      },
    }),
  } as unknown as DurableObjectNamespace;
}

const claims = espaceDesColis();
/** A fresh object on this storage: it rebuilds everything from the log, as a wake does. */
const reveil = (storage: Stockage): CustodyDO => new CustodyDO(etat(storage), { PACKAGE_CLAIM: claims });

async function act(objet: CustodyDO, O: string, method: string, path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await objet.fetch(new Request(`https://custody${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Custody-Object': O },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }));
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

/** On the founder's attestation: opened, checked, sealed, refused at the door on a provider failure, the window passed. */
async function reprogramme(objet: CustodyDO, O: string): Promise<void> {
  const pas: [string, unknown][] = [
    ['/order/open', { orderId: O, taskId: `task-${O}`, packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: 'supplier-decide-1', paymentMode: DOOR }],
    ['/secrets/arm', { orderId: O, command_id: 'arm-p', kind: 'pickup_verification_code', secret: 'PICK-DECIDE-1' }],
    ['/verification', { orderId: O, command_id: 'v', riderId: 'rider-decide-1', presentedPickupCode: 'PICK-DECIDE-1', checkResults: ALL_PASS_V2, dwellSec: 150, evidenceBundleId: 'ev-decide-1' }],
    ['/custody/begin', { orderId: O, command_id: 'b', riderId: 'rider-decide-1', custodySealId: 'SEAL-DECIDE-1', sealPhotoRefs: [] }],
    // A money reason comes after her accord at the door.
    ['/door/inspection', { orderId: O, command_id: 'insp', inspectionCategory: 'uncategorised_conservative', packageOpened: false, manufacturerSealOpened: false, custodySealIntact: true, buyerAccepts: true, startedAt: T, completedAt: T, evidenceBundleId: 'eb-door-decide-1' }],
    ['/door/refusal', { orderId: O, command_id: 'ref', reasonCode: 'provider_failure', at: T }],
  ];
  for (const [path, body] of pas) {
    const r = await act(objet, O, 'POST', path, body);
    expect(r.status, `${path} ${JSON.stringify(r.json)}`).toBe(200);
  }
  expect((await act(objet, O, 'POST', '/door/expire', { orderId: O, command_id: 'exp', at: T16 })).json['outcome']).toMatchObject({ family: 'reschedule' });
}

const decide = async (objet: CustodyDO, O: string): Promise<void> => {
  const r = await act(objet, O, 'POST', '/return/apply', { orderId: O, command_id: 'ra-1', at: T16 });
  expect(r.json).toMatchObject({ ok: true, kind: 'return_applied', outcome: { family: 'return', faultClass: 'payment_provider' } });
};

/** The logged command rows, in arrival order. */
const commandes = (storage: Stockage): { cmd: Record<string, unknown>; outcome: Record<string, unknown> }[] =>
  [...storage.map.entries()].filter(([k]) => k.startsWith(LOG_PREFIX)).sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, v]) => v as { cmd: Record<string, unknown>; outcome: Record<string, unknown> });

/** The object's key-sorted JSON (worker/custody-do.ts `canonicalJson`). */
function canonicalJson(value: unknown): string {
  const stable = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(stable);
    if (v !== null && typeof v === 'object') {
      return Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, stable(x)]));
    }
    return v;
  };
  return JSON.stringify(stable(value));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(T16) });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the object: the mark is its own, and an old log replays as it was answered', () => {
  it('a caller’s field of the mark’s name opens nothing before the decision and is never logged; after it, the object marks the act whatever the caller sent', async () => {
    const O = 'ord-decide-champ';
    const storage = new Stockage();
    const objet = reveil(storage);
    await reprogramme(objet, O);

    const avant = await act(objet, O, 'POST', '/return/open', { orderId: O, command_id: 'ro-avant', returnSealId: 'RETSEAL-1', dispatcherDecided: true });
    expect(avant).toEqual({ status: 409, json: { ok: false, reason: 'no_valid_rejection' } });
    expect(commandes(storage).find((r) => r.cmd['command_id'] === 'ro-avant')?.cmd).not.toHaveProperty('dispatcherDecided');

    await decide(objet, O);
    const apres = await act(objet, O, 'POST', '/return/open', { orderId: O, command_id: 'ro-apres', returnSealId: 'RETSEAL-1', dispatcherDecided: false });
    expect(apres).toEqual({ status: 200, json: { ok: true, kind: 'return_opened' } });
    expect(commandes(storage).find((r) => r.cmd['command_id'] === 'ro-apres')?.cmd).toMatchObject({ kind: 'open_return', dispatcherDecided: true });
    const refus = (await act(objet, O, 'GET', `/events?orderId=${O}`)).json['events'] as { name: string; payload: Record<string, unknown> }[];
    expect(refus.find((e) => e.name === 'delivery.refused.v1')?.payload).toMatchObject({ reason_code: 'provider_failure', fault_class: 'payment_provider', fee_retained: false });
    // The same act again is the same act: replayed, never a conflict.
    expect(await act(objet, O, 'POST', '/return/open', { orderId: O, command_id: 'ro-apres', returnSealId: 'RETSEAL-1' })).toEqual({ status: 200, json: { ok: true, kind: 'return_opened', duplicate: true } });
  });

  it('a return-open refused and logged before the mark existed replays exactly: the file still matches its head, the same id answers its refusal, a fresh attempt opens the return', async () => {
    const O = 'ord-decide-ancien';
    const storage = new Stockage();
    await reprogramme(reveil(storage), O);
    await decide(reveil(storage), O);
    const ledgerAvant = (await act(reveil(storage), O, 'GET', `/ledger?orderId=${O}`)).json['entries'] as unknown[];

    // The rider's act as the object logged it before the mark: no mark, refused.
    const lignes = commandes(storage);
    const head = storage.map.get(HEAD_KEY) as { chainHash: string; logLength: number; logHash: string; ledgerLength: number; ledgerHash: string };
    expect(head.logLength).toBe(lignes.length);
    const ancien = {
      cmd: {
        kind: 'open_return', command_id: 'ro-ancien',
        returnSealDigest: createHash('sha256').update('RETSEAL-1', 'utf8').digest('hex'),
        attribution: 'founder_attested', at: T16,
      },
      outcome: { httpStatus: 409, body: { ok: false, reason: 'no_valid_rejection' } },
    };
    storage.map.set(`${LOG_PREFIX}${String(lignes.length).padStart(12, '0')}`, ancien);
    storage.map.set(HEAD_KEY, {
      ...head,
      logLength: head.logLength + 1,
      logHash: createHash('sha256').update(head.logHash, 'utf8').update(canonicalJson(ancien), 'utf8').digest('hex'),
    });

    const reveille = reveil(storage);
    const lu = await act(reveille, O, 'GET', `/ledger?orderId=${O}`);
    expect(lu.status, JSON.stringify(lu.json)).toBe(200);
    expect(lu.json['entries']).toEqual(ledgerAvant);
    expect((await act(reveille, O, 'GET', `/ledger/verify?orderId=${O}`)).json).toMatchObject({ headMatches: true });

    const meme = await act(reveille, O, 'POST', '/return/open', { orderId: O, command_id: 'ro-ancien', returnSealId: 'RETSEAL-1' });
    expect(meme).toEqual({ status: 409, json: { ok: false, reason: 'no_valid_rejection', duplicate: true } });
    const frais = await act(reveille, O, 'POST', '/return/open', { orderId: O, command_id: 'ro-frais', returnSealId: 'RETSEAL-1' });
    expect(frais).toEqual({ status: 200, json: { ok: true, kind: 'return_opened' } });
    expect((await act(reveil(storage), O, 'GET', `/ledger?orderId=${O}`)).status).toBe(200);
  });
});
