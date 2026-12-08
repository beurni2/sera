import { afterEach, describe, expect, it } from 'vitest';
import { OPS, call, porte, rider, type Porte } from './porte-banc';

/**
 * ═══ A RE-SENT PICKUP-CODE ARM SAYS « SPENT » ONLY WHEN A CHECK SPENT IT — the real custody Worker ═══
 *
 * Logistics re-sends its arm of the pickup code; custody's answer says
 * « spent » when the code was already used, so nobody keeps trusting a dead
 * code. A check spends the code only once its shape and its answers were
 * judged and the code matched: a wrong code, the lock that answers the fifth
 * wrong code, and a check list outside the policy spend nothing — the right
 * code still works after them. « Spent » after any of those is a false alarm
 * on a code that still works.
 *
 * The custody Worker as shipped (`porte-banc.ts`).
 */

const PRODUCE_KEY = 'test-produce-secret-porte-banc';
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };

let p: Porte | undefined;
afterEach(async () => {
  await p?.fermer();
  p = undefined;
});

async function ouvrir(O: string): Promise<void> {
  expect((await call(p!.mf, 'POST', '/produce/order/open', PRODUCE_KEY, {
    orderId: O, taskId: `task-${O}`, packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: 'supplier-porte-banc', paymentMode: 'FULL_PREPAY',
  })).status).toBe(200);
  expect((await armer(O)).status).toBe(200);
}
const armer = (O: string) => call(p!.mf, 'POST', '/produce/secrets/arm', PRODUCE_KEY, { orderId: O, command_id: `arm-p-${O}`, kind: 'pickup_verification_code', secret: `PICKUP-${O}` });
const verifier = (O: string, cmd: string, code: string, checkResults: Record<string, boolean> = ALL_PASS) =>
  rider(p!.mf, '/verification', { orderId: O, command_id: cmd, presentedPickupCode: code, checkResults, dwellSec: 150, evidenceBundleId: `ev-${cmd}` });

describe('the pickup-code arm, re-sent — the real custody Worker', () => {
  it('after five wrong codes (the fifth answers the lock): not « spent »; unlocked, the right code works; then « spent »', async () => {
    p = porte('anr');
    const O = 'ord-anr-1';
    await ouvrir(O);
    for (let i = 1; i <= 4; i += 1) expect((await verifier(O, `w${i}`, `FAUX-${i}`)).json).toMatchObject({ reason: 'pickup_code_refused' });
    expect((await verifier(O, 'w5', 'FAUX-5')).json).toMatchObject({ reason: 'pickup_check_locked' });

    const renvoi = await armer(O);
    expect(renvoi.status).toBe(200);
    expect(renvoi.json['spent'], 'five wrong codes spent nothing').toBeUndefined();

    expect(await call(p.mf, 'POST', '/ops/drop-code/unlock', OPS, { orderId: O, command_id: 'debloque', lock: 'pickup_check' })).toMatchObject({ status: 200, json: { ok: true } });
    expect(await verifier(O, 'juste', `PICKUP-${O}`)).toMatchObject({ status: 200, json: { ok: true, kind: 'accepted' } });
    expect((await armer(O)).json['spent'], 'the right code spent it').toBe(true);
  }, 120_000);

  it('after a check list outside the policy: not « spent »; the right code works', async () => {
    p = porte('anr-pol');
    const O = 'ord-anr-2';
    await ouvrir(O);
    expect((await verifier(O, 'hors', `PICKUP-${O}`, { ...ALL_PASS, authenticity: true })).json).toMatchObject({ kind: 'invalid', reason: 'check_not_in_policy' });

    expect((await armer(O)).json['spent'], 'a check judged before the code spent nothing').toBeUndefined();
    expect(await verifier(O, 'juste', `PICKUP-${O}`)).toMatchObject({ status: 200, json: { ok: true, kind: 'accepted' } });
  }, 120_000);
});
