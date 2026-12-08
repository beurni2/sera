import { afterEach, describe, expect, it } from 'vitest';
import { OPS, call, porte, registre, rider, type Porte } from './porte-banc';

/**
 * ═══ A PICKUP CHECK ALREADY PASSED IS NEVER READ « LOCKED » — the real custody Worker ═══
 *
 * The pickup check locks after five refused checks, so a wrong code cannot be
 * guessed at the stall. Once the right code was accepted and the parcel
 * sealed, there is nothing left to guess: the lock read must say so. Today's
 * door reaches the other answer by itself — a check sent after the accepted
 * one meets a code already spent, which counts as a refusal — so four wrong
 * codes, the right one, the seal and one more check read « locked » on a
 * parcel already on the road.
 *
 * The custody Worker as shipped (`porte-banc.ts`); outcomes are read from its
 * lock read and its ledger, never from a response alone.
 */

const PRODUCE_KEY = 'test-produce-secret-porte-banc';
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };

let p: Porte | undefined;
afterEach(async () => {
  await p?.fermer();
  p = undefined;
});

const verifier = (O: string, cmd: string, code: string) =>
  rider(p!.mf, '/verification', { orderId: O, command_id: cmd, presentedPickupCode: code, checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${cmd}` });

describe('the pickup check after the right code and the seal — the real custody Worker', () => {
  it('four wrong codes, the right one, the seal, one more check: the lock read says « not locked », the ledger does not move', async () => {
    p = porte('vap');
    const O = 'ord-vap-1';
    expect((await call(p.mf, 'POST', '/produce/order/open', PRODUCE_KEY, {
      orderId: O, taskId: `task-${O}`, packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: 'supplier-porte-banc', paymentMode: 'FULL_PREPAY',
    })).status).toBe(200);
    expect((await call(p.mf, 'POST', '/produce/secrets/arm', PRODUCE_KEY, { orderId: O, command_id: `arm-p-${O}`, kind: 'pickup_verification_code', secret: `PICKUP-${O}` })).status).toBe(200);

    for (let i = 1; i <= 4; i += 1) {
      expect(await verifier(O, `w${i}`, `FAUX-${i}`), `wrong code ${i}`).toMatchObject({ status: 409, json: { ok: false, reason: 'pickup_code_refused' } });
    }
    expect(await verifier(O, 'juste', `PICKUP-${O}`)).toMatchObject({ status: 200, json: { ok: true, kind: 'accepted' } });
    expect((await rider(p.mf, '/custody/begin', { orderId: O, command_id: `b-${O}`, custodySealId: `SEAL-${O}`, sealPhotoRefs: [] })).status).toBe(200);
    const scelle = await registre(p.mf, O);
    expect(scelle.custodian).toBe('courier:rider-porte-banc-1');

    expect((await verifier(O, 'apres', 'FAUX-5')).status, 'a check after the seal is still refused').toBe(409);
    expect(await registre(p.mf, O), 'the ledger does not move').toEqual(scelle);

    const lock = await call(p.mf, 'GET', `/ops/drop-code/lock?orderId=${O}`, OPS);
    expect(lock.json['pickupCheck'], 'a check already passed is not locked').toEqual({ locked: false, since: null });
  }, 120_000);

  it('control — five wrong codes and no right one: the lock read says « locked »', async () => {
    p = porte('vap-ctl');
    const O = 'ord-vap-2';
    expect((await call(p.mf, 'POST', '/produce/order/open', PRODUCE_KEY, {
      orderId: O, taskId: `task-${O}`, packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: 'supplier-porte-banc', paymentMode: 'FULL_PREPAY',
    })).status).toBe(200);
    expect((await call(p.mf, 'POST', '/produce/secrets/arm', PRODUCE_KEY, { orderId: O, command_id: `arm-p-${O}`, kind: 'pickup_verification_code', secret: `PICKUP-${O}` })).status).toBe(200);
    for (let i = 1; i <= 4; i += 1) expect((await verifier(O, `w${i}`, `FAUX-${i}`)).status).toBe(409);
    expect(await verifier(O, 'w5', 'FAUX-5')).toMatchObject({ status: 409, json: { ok: false, reason: 'pickup_check_locked' } });
    const lock = await call(p.mf, 'GET', `/ops/drop-code/lock?orderId=${O}`, OPS);
    expect(lock.json['pickupCheck']).toMatchObject({ locked: true });
    expect(await verifier(O, 'juste', `PICKUP-${O}`), 'the right code too is refused while locked').toMatchObject({ status: 409, json: { ok: false, reason: 'pickup_check_locked' } });
  }, 120_000);
});
