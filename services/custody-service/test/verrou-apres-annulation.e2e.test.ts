import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * ═══ A LOCK THAT HOLDS ONLY ONCE THE FOUNDER CANCELS THE CHECK IS STILL TOLD ═══
 *
 * Four wrong pickup codes, the right one, then one more wrong check: the file
 * holds five refusals, and custody raises its lock event, but the check had
 * passed, so no lock holds and nothing is told. Then the founder cancels that
 * check from his desk (« Le coursier ne revient pas »): the check is to pass
 * again, and the five refusals now lock it, since the stray check's instant.
 * No act raises a new event there, so an alert armed only from the act that
 * raised the event is never armed: a lock the founder is never told of.
 *
 * The alert is armed whenever an act leaves a lock holding with no row yet
 * for that lock's instant — and only once for that instant: a later act while
 * the same lock holds (a fresh pickup code armed) sends nothing again.
 *
 * The custody Worker as shipped; logistics is stood in for the rider-code
 * check and records every alert custody sends it, answering 200 as the real
 * alert door does. Outcomes are read from custody's lock read and from what
 * reached logistics, never from a response alone.
 */

const SCRIPT = 'dist-worker/worker.mjs';
const OPS = 'test-ops-verrou-annulation';
const PRODUCE_KEY = 'test-produce-verrou-annulation';
const VERIFY_KEY = 'test-verify-verrou-annulation';
const LIVREE_KEY = 'test-livree-verrou-annulation';
const RIDER = 'rider-verrou-annulation';
const RIDER_CODE = 'SR-VERROU-ANNULATION-1';
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };

type Json = Record<string, unknown>;

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose().catch(() => undefined)));
  live = [];
});

function custody(): { mf: Miniflare; alertes: Json[] } {
  const alertes: Json[] = [];
  const mf = new Miniflare({
    modules: true,
    scriptPath: SCRIPT,
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'custody-verrou-annulation-')),
    serviceBindings: {
      LOGISTICS: async (request: Request) => {
        const path = new URL(request.url).pathname;
        if (path === '/produce/alerte') {
          if (request.headers.get('Authorization') !== `Bearer ${LIVREE_KEY}`) return Response.json({ error: 'unauthorized' }, { status: 401 });
          alertes.push((await request.json()) as Json);
          return Response.json({ ok: true });
        }
        if (path !== '/verify/rider-code') return Response.json({ ok: true });
        if (request.headers.get('Authorization') !== `Bearer ${VERIFY_KEY}`) return Response.json({ error: 'unauthorized' }, { status: 401 });
        const body = (await request.json().catch(() => null)) as Json | null;
        if (String(body?.['code'] ?? '') !== RIDER_CODE) return Response.json({ error: 'unauthorized' }, { status: 401 });
        return Response.json(body?.['orderId'] === undefined ? { ok: true, riderId: RIDER } : { ok: true, riderId: RIDER, courseAcceptee: true });
      },
    },
    bindings: { SERA_CUSTODY_OPS_SECRET: OPS, SERA_RIDER_VERIFY_SECRET: VERIFY_KEY, SERA_PRODUCE_SECRET: PRODUCE_KEY, SERA_COURSE_LIVREE_SECRET: LIVREE_KEY },
  });
  live.push(mf);
  return { mf, alertes };
}

async function call(mf: Miniflare, method: string, path: string, auth: string, body?: unknown): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://custody${path}`, {
    method,
    headers: { Authorization: `Bearer ${auth}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

const verifier = (mf: Miniflare, O: string, cmd: string, code: string) =>
  call(mf, 'POST', '/rider/verification', RIDER_CODE, { orderId: O, command_id: cmd, presentedPickupCode: code, checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${cmd}` });

/** The pickup-check lock alerts custody sent for this order. */
const verrousEnvoyes = (alertes: Json[], O: string) =>
  alertes.filter((a) => (a['payload'] as Json)['scenario'] === 'pickup_check_locked' && (a['payload'] as Json)['order_id'] === O);

async function attendre(pret: () => boolean, pourquoi: string): Promise<void> {
  for (let i = 0; i < 80; i += 1) {
    if (pret()) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(pourquoi);
}

describe('a lock that holds once the founder cancels the check — the real custody Worker', () => {
  it('four wrong codes, the right one, one stray wrong check, the founder cancels the check: the lock holds since the stray check, its alert is sent once; a fresh code armed later sends nothing again', async () => {
    const { mf, alertes } = custody();
    const O = 'ord-verrou-annulation';
    expect((await call(mf, 'POST', '/produce/order/open', PRODUCE_KEY, {
      orderId: O, taskId: `task-${O}`, packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: 'supplier-verrou-annulation', paymentMode: 'FULL_PREPAY',
    })).status).toBe(200);
    expect((await call(mf, 'POST', '/produce/secrets/arm', PRODUCE_KEY, { orderId: O, command_id: 'arm-p1', kind: 'pickup_verification_code', secret: 'PICKUP-1' })).status).toBe(200);

    for (let i = 1; i <= 4; i += 1) {
      expect(await verifier(mf, O, `w${i}`, `FAUX-${i}`), `wrong code ${i}`).toMatchObject({ status: 409, json: { ok: false, reason: 'pickup_code_refused' } });
    }
    expect(await verifier(mf, O, 'juste', 'PICKUP-1')).toMatchObject({ status: 200, json: { ok: true, kind: 'accepted' } });
    expect((await verifier(mf, O, 'egaree', 'FAUX-5')).status, 'one stray check after the right one').toBe(409);
    expect((await call(mf, 'GET', `/ops/drop-code/lock?orderId=${O}`, OPS)).json['pickupCheck'], 'the check passed: not locked').toEqual({ locked: false, since: null });
    await new Promise((r) => setTimeout(r, 2_000));
    expect(verrousEnvoyes(alertes, O), 'no lock holds: nothing told').toEqual([]);

    expect(await call(mf, 'POST', '/produce/pickup/annuler', PRODUCE_KEY, { orderId: O, command_id: 'annulation-1' }), 'the founder cancels the check').toMatchObject({ status: 200 });
    const lock = (await call(mf, 'GET', `/ops/drop-code/lock?orderId=${O}`, OPS)).json['pickupCheck'] as Json;
    expect(lock['locked'], 'the five refusals now lock the check').toBe(true);
    const depuis = lock['since'] as string;

    await attendre(() => verrousEnvoyes(alertes, O).length > 0, 'the lock that holds was never told');
    const [envoye] = verrousEnvoyes(alertes, O);
    expect((envoye!['envelope'] as Json)['serverTime'], 'told at the lock\'s own instant').toBe(depuis);
    expect(envoye!['payload']).toEqual({ scenario: 'pickup_check_locked', order_id: O, refusals: 5 });

    // A later act while the same lock holds: a fresh pickup code for the next rider.
    expect((await call(mf, 'POST', '/produce/secrets/arm', PRODUCE_KEY, { orderId: O, command_id: 'arm-p2', kind: 'pickup_verification_code', secret: 'PICKUP-2' })).status).toBe(200);
    expect(((await call(mf, 'GET', `/ops/drop-code/lock?orderId=${O}`, OPS)).json['pickupCheck'] as Json)['since'], 'the same lock').toBe(depuis);
    await new Promise((r) => setTimeout(r, 2_000));
    expect(verrousEnvoyes(alertes, O), 'told once for that lock').toHaveLength(1);
  }, 120_000);
});
