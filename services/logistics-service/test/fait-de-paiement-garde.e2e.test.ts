import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { banc, commande, coursier, CUSTODY_OPS, intake, LOC, ops, stockes, SUPPLIER, T, tableau, WIN, type Banc, type Json } from './banc-deux';
import { ecrireStocke, lu } from './retrait-ancien';

/**
 * ═══ A TASK IS COMPOSED AND GIVEN ONLY ON SHOP+'S OWN WORD THAT IT IS PAID ═══
 *
 * SE-I02: « Only funded (per payment mode …), supplier-ready, non-cancelled
 * tasks may enter the dispatch queue. » §12: « only certified/on-shift
 * couriers + funded + readiness-confirmed tasks assigned. »
 *
 * The intake door refuses any funding message that is not « funded » or
 * « cancelled », so the gate's « not paid » rule can only meet a fact kept
 * from before. These cases reach it the one way the real Worker can: the
 * stored fact is edited while the object is stopped (reprendre.e2e's
 * pattern), the same object started again, and the founder's own doors
 * asked. The payment mode a course opens custody under is Shop+'s fact —
 * never one the dispatch object fills in.
 */

let ouverts: Banc[] = [];
afterEach(async () => {
  await Promise.all(ouverts.map((b) => b.fermer()));
  ouverts = [];
});

type Projections = { funding: Record<string, Json> } & Json;

/** Rewrites the order's kept funding fact while the object is stopped (`null`: the fact is gone). */
function faitGarde(orderId: string, fait: ((f: Json) => Json) | null): (dir: string) => void {
  return (dir) => {
    const p = lu<Projections>(dir, 'snap:projections:v1')!;
    const funding = { ...p.funding };
    if (fait === null) delete funding[orderId];
    else funding[orderId] = fait(funding[orderId]!);
    expect(ecrireStocke(dir, 'snap:projections:v1', { ...p, funding })).toBe(1);
  };
}

describe('the funding gate on the real Worker', () => {
  it('a kept fact that says « not paid »: composing is refused by name and nothing is queued', async () => {
    const b = banc();
    ouverts.push(b);
    const O = 'ord-garde-non-payee';
    await intake(b, '/intake/funding', { orderId: O, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T });
    await intake(b, '/intake/readiness', { orderId: O, ready: true, asOf: T, supplierRef: SUPPLIER });
    await b.redemarrer(faitGarde(O, (f) => ({ ...f, status: 'unfunded' })));
    expect(await ops(b, '/ops/task', { command_id: 'garde-t1', orderId: O, location: LOC, window: WIN }))
      .toEqual({ status: 422, json: { ok: false, admitted: false, reason: 'not_funded_for_mode' } });
    expect(((await tableau(b))['queued'] as Json[]).map((q) => q['orderId'])).not.toContain(O);
  }, 60_000);

  it('an admitted task whose kept fact turns « not paid »: the assign is refused by name and the book grants nothing', async () => {
    const b = banc();
    ouverts.push(b);
    const O = 'ord-garde-devenue-non-payee';
    const taskId = await commande(b, [O], 'garde-2');
    await coursier(b, 'rider-garde-2', 'garde-2');
    await b.redemarrer(faitGarde(O, (f) => ({ ...f, status: 'unfunded' })));
    const refus = await ops(b, '/ops/assign', { command_id: 'garde-2-a', taskId, riderId: 'rider-garde-2' });
    // The grant-time check answers through the lease: the task is not attested assignable.
    expect(refus).toEqual({ status: 409, json: { ok: false, stage: 'lease', reason: 'eligibility_not_attested' } });
    expect((await tableau(b))['assignments']).toEqual([]);
  }, 60_000);

  it('an admitted task whose order lost its funding fact: the assign is refused by name, no course is opened and no road into custody is armed', async () => {
    const b = banc();
    ouverts.push(b);
    const O = 'ord-garde-sans-fait';
    const taskId = await commande(b, [O], 'garde-3');
    await coursier(b, 'rider-garde-3', 'garde-3');
    await b.redemarrer(faitGarde(O, null));
    const refus = await ops(b, '/ops/assign', { command_id: 'garde-3-a', taskId, riderId: 'rider-garde-3' });
    // The grant-time check answers through the lease: the task is not attested assignable.
    expect(refus).toEqual({ status: 409, json: { ok: false, stage: 'lease', reason: 'eligibility_not_attested' } });
    expect((await tableau(b))['assignments']).toEqual([]);
    const outbox = stockes(b.dir, 'snap:custody-outbox:v1').get('snap:custody-outbox:v1') as Record<string, unknown>;
    expect(outbox[O], 'no custody file armed for it').toBeUndefined();
  }, 60_000);

  it('an admitted task whose kept funding fact names no payment mode, as an older build could leave it, fails closed: the assign is refused by name and nothing is stored', async () => {
    const b = banc();
    ouverts.push(b);
    const O = 'ord-garde-sans-mode';
    const taskId = await commande(b, [O], 'garde-5');
    await coursier(b, 'rider-garde-5', 'garde-5');
    await b.redemarrer(faitGarde(O, ({ paymentMode: _mode, ...reste }) => reste));
    // The grant-time check answers through the lease: a mode Shop+ never sent is not attested assignable.
    expect(await ops(b, '/ops/assign', { command_id: 'garde-5-a', taskId, riderId: 'rider-garde-5' }))
      .toEqual({ status: 409, json: { ok: false, stage: 'lease', reason: 'eligibility_not_attested' } });
    const board = await tableau(b);
    expect(board['assignments'], 'no course').toEqual([]);
    expect((board['queued'] as Json[]).map((q) => q['taskId']), 'the task still waits').toEqual([taskId]);
    const outbox = stockes(b.dir, 'snap:custody-outbox:v1').get('snap:custody-outbox:v1') as Record<string, unknown> | undefined;
    expect(outbox?.[O], 'no road into custody stored').toBeUndefined();
    const ledger = await b.custody.dispatchFetch(`http://custody/ops/ledger?orderId=${O}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
    expect({ status: ledger.status, json: await ledger.json() }, 'custody opened no file').toEqual({ status: 409, json: { ok: false, reason: 'order_not_open' } });
  }, 60_000);

  it('the assign door takes a payment mode only from Shop+\'s fact: no mode is written in its place', () => {
    // The code lines only: a comment may name the default this rule removed.
    const code = readFileSync(join(import.meta.dirname, '..', 'worker', 'logistics-do.ts'), 'utf8')
      .split('\n')
      .filter((ligne) => !/^\s*(\*|\/\/|\/\*)/.test(ligne))
      .join('\n');
    expect(code).not.toMatch(/(\?\?|\|\|)\s*'(FULL_PREPAY|DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR)'/);
  });
});
