import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterAll, describe, expect, it } from 'vitest';
import { objetCustody } from './objet-custody';

/**
 * ═══ A BLANK SEAL NEVER BEGINS CUSTODY ═══
 *
 * SE-I05 (Sera-Build-Spec.md): « Custody begins only after rider pickup
 * verification (objective conformity) AND custody-seal registration. »
 *
 * At first use (no seal armed for the order) the spine registers whatever id
 * it is handed, an empty one included (custody-spine.ts, FIRST-USE BINDING).
 * What stops a blank one is the route, before the spine: `/custody/begin`
 * answers `malformed` when `custodySealId` is empty or only spaces
 * (custody-do.ts, `isBoundedStr`). This file pins that refusal on the real
 * Worker, and asks custody's own ledger that nothing moved.
 *
 * It drives custody's begin route founder-attested, on the test harness's
 * road to the object: the same object route the rider's door reaches, the
 * same `isBoundedStr` line.
 */

const OPS = 'test-custody-ops-secret-sceau-vide';
const opsAuth = { Authorization: `Bearer ${OPS}`, 'Content-Type': 'application/json' };
const SCRIPT = 'dist-worker/worker.mjs';

const SUPPLIER = 'sup-sv-0001';
const RIDER = 'rider-sv-0001';
const PICKUP_CODE = 'PICKUP-SV-0001';
const T = '2026-08-07T09:00:00.000Z';
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

// Each test boots its own workerd. On a busy runner that boot alone can take
// seconds, so every test here carries the 60 s limit most custody end-to-end
// files use; the limit only catches a hang, it checks no rule.
function boot(): Miniflare {
  const dir = mkdtempSync(join(tmpdir(), 'custody-sceau-vide-'));
  dirs.push(dir);
  return new Miniflare({
    modules: true,
    scriptPath: SCRIPT,
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: dir,
    bindings: { SERA_CUSTODY_OPS_SECRET: OPS },
  });
}

type Json = Record<string, unknown>;

async function hit(mf: Miniflare, method: string, path: string, body?: unknown): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://custody${path}`, {
    method, headers: opsAuth,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: Json = {};
  try { json = JSON.parse(text) as Json; } catch { json = { __raw: text.slice(0, 200) }; }
  return { status: res.status, json };
}

/** Opened, pickup code armed, pickup verified by RIDER — and NO seal armed,
 *  so a begin here is a first use: one call away from custody. */
async function readyWithNoSealArmed(mf: Miniflare, orderId: string): Promise<void> {
  expect((await objetCustody(mf, 'POST', '/order/open', {
    orderId, taskId: `task-${orderId}`, packageId: `pkg-${orderId}`,
    correlationId: `corr-${orderId}`, supplierId: SUPPLIER,
  })).status).toBe(200);
  expect((await objetCustody(mf, 'POST', '/secrets/arm', {
    orderId, command_id: `arm-pvc-${orderId}`, kind: 'pickup_verification_code', secret: PICKUP_CODE,
  })).status).toBe(200);
  expect((await objetCustody(mf, 'POST', '/verification', {
    orderId, command_id: `verify-${orderId}`, riderId: RIDER,
    presentedPickupCode: PICKUP_CODE, evidenceBundleId: `ev-${orderId}`,
    dwellSec: 150, checkResults: ALL_PASS, at: T,
  })).status).toBe(200);
}

const begin = (mf: Miniflare, orderId: string, custodySealId: string, commandId: string) =>
  objetCustody(mf, 'POST', '/custody/begin', {
    orderId, command_id: commandId, riderId: RIDER,
    custodySealId, sealPhotoRefs: [`seal-photo-${orderId}.jpg`], at: T,
  });

describe('a blank seal is refused at the route, and custody does not move (SE-I05)', () => {
  for (const [name, blank] of [['empty', ''], ['spaces only', '   ']] as const) {
    it(`custodySealId ${name}: answered malformed, the ledger unchanged, then a real seal begins custody`, async () => {
      const mf = boot();
      const orderId = `ord-sv-${blank.length}`;
      await readyWithNoSealArmed(mf, orderId);

      // No begin has reached the spine yet, so the ledger names no custodian:
      // the seller's entry is written only by a begin the spine receives
      // (custody-do.ts, `begin_custody`).
      const before = await hit(mf, 'GET', `/ops/ledger?orderId=${orderId}`);
      expect(before.status).toBe(200);
      expect(before.json['currentCustodian']).toBeNull();

      const refused = await begin(mf, orderId, blank, `begin-blank-${orderId}`);

      // THE BOOK FIRST: custody's own ledger, not the POST's answer.
      const after = await hit(mf, 'GET', `/ops/ledger?orderId=${orderId}`);
      expect(after.status).toBe(200);
      expect(after.json['currentCustodian']).toBeNull();
      expect(after.json['entries']).toEqual(before.json['entries']);

      // …then the answer: exactly the route's existing `malformed`.
      expect(refused.status).toBe(400);
      expect(refused.json).toEqual({ ok: false, reason: 'malformed' });

      // The order really was one call away: a real seal, first use, begins custody.
      const began = await begin(mf, orderId, `SEAL-SV-${blank.length}`, `begin-real-${orderId}`);
      expect(began.status, JSON.stringify(began.json)).toBe(200);
      const led = await hit(mf, 'GET', `/ops/ledger?orderId=${orderId}`);
      expect(led.json['currentCustodian']).toBe(`courier:${RIDER}`);
      await mf.dispose();
    }, 60_000);
  }
});
