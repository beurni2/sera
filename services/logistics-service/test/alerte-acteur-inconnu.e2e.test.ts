import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { stockes } from './banc-deux';

/**
 * ═══ A DOOR PAYMENT FROM A SENDER SÉRA DOES NOT KNOW REACHES THE FOUNDER ═══
 *
 * Her door payment may only come from the payment provider's side. A signal
 * from any other sender is refused by custody (`409
 * producer_actor_mismatch`) and custody records one `reconciliation.alert.v1`
 * (scenario `producer_actor_mismatch`). That alert goes to the founder's read,
 * `GET /ops/alertes` on logistics, as ONE line per order, dated by custody's
 * own instant. The line names the order only: the sender's name is read and
 * never kept, and no amount rides it.
 *
 * Founder choice 11, and the release order (custody first, then logistics):
 * for the minutes between the two deploys, the logistics before this release
 * answers this alert as it answers any alert it cannot read — the one `400
 * malformed` (porte-payee-alerte.e2e.test.ts, « read strictly »). Custody's
 * row stays pending and is sent again on its own backoff; once logistics
 * reads it, the next send lands. The seam case stands in that older
 * logistics for this one alert with exactly that answer, then lets every
 * send through to the real Worker.
 *
 * Both Workers run their shipped bundles; the outcome is asked of the
 * logistics alert book and custody's own recorded events.
 */

const OPS = 'test-ops-acteur-inconnu';
const INTAKE = 'test-intake-acteur-inconnu';
const VERIFY = 'test-verify-acteur-inconnu';
const CUSTODY_OPS = 'test-custody-ops-acteur-inconnu';
const PRODUCE_KEY = 'test-produce-key-acteur-inconnu';
const SHOP_ARM_KEY = 'test-shop-arm-key-acteur-inconnu';
const LIVREE_KEY = 'test-course-livree-key-acteur-inconnu';
const SUPPLIER = 'supplier-acteur-inconnu-1';
const T = '2026-12-08T09:00:00.000Z';
const DOOR = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR';
const SCENARIO = 'producer_actor_mismatch';
/** A sender the provenance registry places in another class than the provider's. */
const ETRANGER = 'logistics-service:intake';

const CUSTODY_SCRIPT = join(import.meta.dirname, '..', '..', 'custody-service', 'dist-worker', 'worker.mjs');

type Json = Record<string, unknown>;

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose()));
  live = [];
});

interface Fil {
  logistics?: Miniflare;
  /** While set, logistics answers this alert as the release before this one does. */
  ancien: boolean;
  envois: { at: number; refuse: boolean; corps: string }[];
}

function spawnLogistics(fil: Fil, dir = mkdtempSync(join(tmpdir(), 'acteur-inconnu-logistics-'))): Miniflare {
  const mf = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: dir,
    bindings: {
      SERA_OPS_SECRET: OPS,
      SERA_INTAKE_SECRET: INTAKE,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
    },
  });
  live.push(mf);
  fil.logistics = mf;
  return mf;
}

function spawnCustody(fil: Fil): Miniflare {
  const mf = new Miniflare({
    modules: [{ type: 'ESModule', path: 'custody-worker.mjs', contents: readFileSync(CUSTODY_SCRIPT, 'utf8') }],
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'acteur-inconnu-custody-')),
    serviceBindings: {
      LOGISTICS: (async (request: Request) => {
        const url = new URL(request.url);
        if (url.pathname === '/produce/alerte') {
          const corps = await request.clone().text();
          const refuse = fil.ancien && corps.includes(`"${SCENARIO}"`);
          fil.envois.push({ at: Date.now(), refuse, corps });
          if (refuse) return Response.json({ ok: false, reason: 'malformed' }, { status: 400 });
        }
        return fil.logistics!.dispatchFetch(request.url, request as never);
      }) as never,
    },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: CUSTODY_OPS,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SHOP_ARM_SECRET: SHOP_ARM_KEY,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
    },
  });
  live.push(mf);
  return mf;
}

async function post(mf: Miniflare, host: string, path: string, key: string, body: unknown): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://${host}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

async function lignes(logistics: Miniflare, orderId: string): Promise<Json[]> {
  const res = await logistics.dispatchFetch('http://logistics/ops/alertes', { headers: { Authorization: `Bearer ${OPS}` } });
  const json = (await res.json()) as Json;
  expect(res.status, JSON.stringify(json)).toBe(200);
  return (json['alertes'] as Json[]).filter((a) => a['orderId'] === orderId);
}

/** Custody's alert as custody writes it (`consumeDoorPaidSignal`). */
const alerte = (orderId: string, over: Json = {}, nom = 'reconciliation.alert.v1'): Json => ({
  name: nom,
  envelope: { command_id: `actor-mismatch-sig-${orderId}`, correlation_id: `corr-${orderId}`, aggregateVersion: 3, actor: 'custody-service:e1', serverTime: T, version: '1' },
  payload: {
    scenario: SCENARIO, event_name: 'payment.door_leg_confirmed.v1', order_id: orderId,
    actor: ETRANGER, expected_class: 'payment_provider', actor_class: 'logistics', ...over,
  },
});

const attendre = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('a door payment from a sender Séra does not know reaches the founder once', () => {
  it('logistics reads custody\'s alert strictly: one line, dated by custody, the sender never kept; a resend is the same line; anything else is the one 400 and stores nothing', async () => {
    const fil: Fil = { ancien: false, envois: [] };
    const dir = mkdtempSync(join(tmpdir(), 'acteur-inconnu-lecture-'));
    const logistics = spawnLogistics(fil, dir);
    const O = 'ord-acteur-inconnu-lu';
    const produce = (body: unknown) => post(logistics, 'logistics', '/produce/alerte', LIVREE_KEY, body);

    expect(await produce(alerte(O))).toEqual({ status: 200, json: { ok: true, duplicate: false } });
    const ligne = { id: `${SCENARIO}:${O}`, scenario: SCENARIO, orderId: O, since: T };
    expect(await lignes(logistics, O)).toEqual([ligne]);
    expect(await produce(alerte(O)), 'the same alert again').toEqual({ status: 200, json: { ok: true, duplicate: true } });
    expect(await lignes(logistics, O), 'one line for one cause').toEqual([ligne]);
    const garde = stockes(dir, `alerte:v1:${SCENARIO}:`).get(`alerte:v1:${SCENARIO}:${O}`);
    expect(garde, 'the stored line').toEqual({ ...ligne, recuAt: expect.any(String) });
    expect(JSON.stringify(garde), 'the sender is never kept').not.toContain(ETRANGER);

    const P = 'ord-acteur-inconnu-illisible';
    const illisibles: [string, Json][] = [
      ['an amount beside it', alerte(P, { amount: 11_500 })],
      ['another payment event', alerte(P, { event_name: 'payment.checkout_leg_confirmed.v1' })],
      ['an expected class other than the provider', alerte(P, { expected_class: 'custody' })],
      ['no sender class', alerte(P, { actor_class: undefined })],
      ['no sender', alerte(P, { actor: undefined })],
    ];
    for (const [nom, body] of illisibles) {
      expect(await produce(JSON.parse(JSON.stringify(body))), nom).toEqual({ status: 400, json: { ok: false, reason: 'malformed' } });
    }
    expect(await lignes(logistics, P), 'an unreadable body stores nothing').toEqual([]);

    // The sender is whatever the refused signal claimed: a long name still reaches him, and is still not kept.
    const L = 'ord-acteur-inconnu-long';
    const long = 'x'.repeat(300);
    expect(await produce(alerte(L, { actor: long })), 'a sender name of 300 characters').toEqual({ status: 200, json: { ok: true, duplicate: false } });
    expect(await lignes(logistics, L)).toEqual([{ id: `${SCENARIO}:${L}`, scenario: SCENARIO, orderId: L, since: T }]);
    expect(JSON.stringify(stockes(dir, `alerte:v1:${SCENARIO}:`).get(`alerte:v1:${SCENARIO}:${L}`)), 'the long name is not kept').not.toContain(long);
  }, 60_000);

  it('seam — custody refuses the signal and records its alert; refused by the older logistics, the alert is sent again on its own and lands once logistics reads it: one line on his read', async () => {
    const fil: Fil = { ancien: true, envois: [] };
    const logistics = spawnLogistics(fil);
    const custody = spawnCustody(fil);
    const O = 'ord-acteur-inconnu-fil';

    expect((await post(custody, 'custody', '/produce/order/open', PRODUCE_KEY, {
      orderId: O, taskId: `task-${O}`, packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: SUPPLIER, paymentMode: DOOR,
    })).status).toBe(200);

    const signal = await post(custody, 'custody', '/produce-shop/door-signal', SHOP_ARM_KEY, {
      orderId: O,
      command_id: 'sig-etranger',
      event: {
        name: 'payment.door_leg_confirmed.v1',
        envelope: { command_id: 'evt-etranger', correlation_id: `corr-${O}`, aggregateVersion: 1, actor: ETRANGER, serverTime: T, version: '1' },
        payload: { provider: 'sandbox-provider', payment_attempt_id: 'payatt-etranger', collectRef: `collect-${O}`, amount: 11_500, fee: 0, status: 'captured', order_id: O, redelivery: 0 },
      },
    });
    expect(signal, 'custody refuses the signal by name').toEqual({ status: 409, json: { ok: false, reason: SCENARIO } });

    const evenements = await custody.dispatchFetch(`http://custody/ops/events?orderId=${O}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
    const enregistrees = (((await evenements.json()) as Json)['events'] as Json[])
      .filter((e) => e['name'] === 'reconciliation.alert.v1' && (e['payload'] as Json)['scenario'] === SCENARIO);
    expect(enregistrees, 'custody recorded one alert').toHaveLength(1);
    const since = (enregistrees[0]!['envelope'] as Json)['serverTime'];

    // The older logistics refuses it; custody keeps the row and does not give up.
    for (let i = 0; i < 60 && !fil.envois.some((e) => e.refuse); i += 1) await attendre(250);
    expect(fil.envois.filter((e) => e.refuse).length, 'custody sent its alert while logistics could not read it').toBeGreaterThanOrEqual(1);
    expect(await lignes(logistics, O), 'nothing on his read yet').toEqual([]);

    // Logistics now reads it: the next send, on custody's own backoff, lands.
    fil.ancien = false;
    let vu: Json[] = [];
    for (let i = 0; i < 600 && vu.length === 0; i += 1) {
      await attendre(250);
      vu = await lignes(logistics, O);
    }
    expect(vu, 'the line reached his read').toEqual([{ id: `${SCENARIO}:${O}`, scenario: SCENARIO, orderId: O, since }]);
    const livres = fil.envois.filter((e) => !e.refuse && e.corps.includes(`"${SCENARIO}"`));
    expect(livres, 'sent once more, and that send landed').toHaveLength(1);
    expect(JSON.stringify(vu)).not.toMatch(/11.?500|amount|montant|logistics-service:intake/);
  }, 240_000);
});
