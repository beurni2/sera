import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterAll, describe, expect, it } from 'vitest';
import { objetCustody } from './objet-custody';

/**
 * ═══ THE PICKUP CHECK-UP TIME, SAID TO LOGISTICS WITH WHO HOLDS THE PACKAGE ═══
 *
 * Sera-Build-Spec §6.1: « Target dwell ≈ 2–4 min; over-target is an ops
 * signal. » Founder ruling D20: « dwell is RECORDED and console-surfaced
 * only. » Founder's card (2026-12-03): under 2 minutes is within the
 * target; only over 4 minutes is out of it.
 *
 * `GET /produce/custodian` — the read logistics already makes for the
 * founder's board — names the accepted check's recorded seconds and whether
 * they are within the target: `controleRamassage: { dwellSec, withinTarget }`,
 * or `null` while no check was accepted. The judgment is made at the read,
 * from the seconds the check recorded and the policy it was taken under;
 * nothing judged earlier is stored, so the answer is the same after the
 * object wakes from its log.
 */

const OPS = 'test-custody-ops-controle';
const PRODUCE = 'test-produce-key-controle';
const T = '2026-12-03T09:00:00.000Z';
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };

const dir = mkdtempSync(join(tmpdir(), 'custody-controle-'));
// Each test boots its own workerd. On a busy runner that boot alone can take
// seconds, so every test here carries the 60 s limit most custody end-to-end
// files use; the limit only catches a hang, it checks no rule.
const demarrer = () => new Miniflare({
  modules: true,
  scriptPath: 'dist-worker/worker.mjs',
  compatibilityDate: '2025-07-05',
  compatibilityFlags: ['nodejs_compat'],
  durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
  durableObjectsPersist: dir,
  bindings: { SERA_CUSTODY_OPS_SECRET: OPS, SERA_PRODUCE_SECRET: PRODUCE },
});
let mf = demarrer();
afterAll(async () => {
  await mf.dispose();
  rmSync(dir, { recursive: true, force: true });
});

type Json = Record<string, unknown>;

async function gardien(orderId: string): Promise<Json> {
  const res = await mf.dispatchFetch(`http://custody/produce/custodian?orderId=${orderId}`, { headers: { Authorization: `Bearer ${PRODUCE}` } });
  expect(res.status).toBe(200);
  return (await res.json()) as Json;
}

/** Opened, its pickup code armed: answers the code. */
async function ouvert(orderId: string): Promise<string> {
  expect((await objetCustody(mf, 'POST', '/order/open', { orderId, taskId: `task-${orderId}`, packageId: `pkg-${orderId}`, correlationId: `corr-${orderId}`, supplierId: 'sup-controle' })).status).toBe(200);
  const code = `PICKUP-${orderId}`;
  expect((await objetCustody(mf, 'POST', '/secrets/arm', { orderId, command_id: `arm-${orderId}`, kind: 'pickup_verification_code', secret: code })).status).toBe(200);
  return code;
}

async function controle(orderId: string, code: string, dwellSec: number, checkResults: Json = ALL_PASS): Promise<Json> {
  const res = await objetCustody(mf, 'POST', '/verification', {
    orderId, command_id: `v-${orderId}`, riderId: 'rider-controle', presentedPickupCode: code, evidenceBundleId: `ev-${orderId}`, dwellSec, checkResults, at: T,
  });
  expect(res.status, res.text).toBe(200);
  return res.json;
}

describe('the custodian read names the pickup check-up time', () => {
  it('opened and not checked: null; a check refused at the stall: still null', async () => {
    const O = 'ord-controle-rien';
    await ouvert(O);
    expect(await gardien(O)).toMatchObject({ open: true, controleRamassage: null });
    const R = 'ord-controle-refuse';
    const codeR = await ouvert(R);
    expect(await controle(R, codeR, 150, { ...ALL_PASS, emballage_intact: false })).toMatchObject({ kind: 'refused' });
    expect(await gardien(R)).toMatchObject({ open: true, controleRamassage: null });
  }, 60_000);

  it('accepted: the recorded seconds, within the target up to 4 minutes, out of it past them — a fast check is within it', async () => {
    const cas: [string, number, boolean][] = [
      ['ord-controle-30', 30, true],
      ['ord-controle-90', 90, true],
      ['ord-controle-240', 240, true],
      ['ord-controle-241', 241, false],
      ['ord-controle-300', 300, false],
    ];
    for (const [O, dwellSec] of cas) expect(await controle(O, await ouvert(O), dwellSec)).toMatchObject({ kind: 'accepted' });
    for (const [O, dwellSec, withinTarget] of cas) {
      expect((await gardien(O))['controleRamassage'], O).toEqual({ dwellSec, withinTarget });
    }
    // Woken from its log, the object says the same.
    await mf.dispose();
    mf = demarrer();
    for (const [O, dwellSec, withinTarget] of cas) {
      expect((await gardien(O))['controleRamassage'], `${O} after the wake`).toEqual({ dwellSec, withinTarget });
    }
  }, 60_000);
});
