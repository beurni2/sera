import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PlatformEventSchema } from '@platform/contracts';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * ═══ A MESSAGE THAT DID NOT REACH ITS PERSON SHOWS ON THE FOUNDER'S ALERTS ═══
 *
 * Custody tells logistics, on its own key, that one of its messages about an
 * order (the delivery, the refusal, the road, the loss) could not be
 * delivered. It arrives as the canonical `reconciliation.alert.v1` event,
 * scenario `message_not_delivered`, its payload exactly `scenario`,
 * `order_id` and `message`, the message one of four words. Logistics stores
 * it once and lists it at `GET /ops/alertes`, one line per order and message,
 * since custody's own instant; only the founder's ack closes it. The door
 * reads it strictly: any other word, a missing or extra key, is the one 400
 * and stores nothing. The alert repairs, retries, releases and decides
 * nothing: it is a line on his list.
 *
 * Logistics is deployed before custody, so this door stands on its own: the
 * real logistics Worker alone, the bodies certified against the canon's own
 * event schema before they are sent.
 */

const OPS = 'test-ops-message';
const INTAKE = 'test-intake-message';
const VERIFY = 'test-verify-message';
const LIVREE = 'test-livree-message';

type Json = Record<string, unknown>;

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose()));
  live = [];
});

function spawnLogistics(): Miniflare {
  const mf = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'message-logistics-')),
    bindings: {
      SERA_OPS_SECRET: OPS,
      SERA_INTAKE_SECRET: INTAKE,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_COURSE_LIVREE_SECRET: LIVREE,
    },
  });
  live.push(mf);
  return mf;
}

async function call(mf: Miniflare, key: string, method: string, path: string, body?: unknown): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let json: Json = {};
  try { json = JSON.parse(text) as Json; } catch { json = {}; }
  return { status: res.status, json };
}

async function alertes(mf: Miniflare): Promise<Json[]> {
  const res = await call(mf, OPS, 'GET', '/ops/alertes');
  expect(res.status).toBe(200);
  expect(res.json['ok']).toBe(true);
  return res.json['alertes'] as Json[];
}

const MINUTE = 60_000;
const iso = (offsetMs: number): string => new Date(Date.now() + offsetMs).toISOString();
const MESSAGES = ['livraison', 'refus', 'transit', 'perdu'] as const;

/** Custody's alert as the canon writes it. */
function evenement(orderId: string, scenario: string, serverTime: string, payload: Json): Json {
  return {
    name: 'reconciliation.alert.v1',
    envelope: { command_id: `alerte-${scenario}-${orderId}-${String(payload['message'] ?? '')}`, correlation_id: `corr-${orderId}`, aggregateVersion: 0, actor: 'custody-service:ops-monitor', serverTime, version: '1' },
    payload: { scenario, order_id: orderId, ...payload },
  };
}
const nonLivre = (orderId: string, message: unknown, serverTime: string, extra: Json = {}): Json =>
  evenement(orderId, 'message_not_delivered', serverTime, { message, ...extra });

describe('custody\'s « message not delivered » alert, on the founder\'s list', () => {
  it('each of the four messages is one line since custody\'s instant; a resend moves nothing; the founder\'s ack closes it for good', async () => {
    const mf = spawnLogistics();
    const O = 'ord-message-1';
    const produce = (body: Json) => {
      expect(PlatformEventSchema.safeParse(body).success, 'a canonical event').toBe(true);
      return call(mf, LIVREE, 'POST', '/produce/alerte', body);
    };
    const premier = iso(-5 * MINUTE);

    expect((await call(mf, OPS, 'POST', '/produce/alerte', nonLivre(O, 'livraison', premier))).status, "the founder's key is not custody's").toBe(401);
    for (const message of MESSAGES) {
      expect(await produce(nonLivre(O, message, premier)), message).toEqual({ status: 200, json: { ok: true, duplicate: false } });
    }
    const ligne = (message: string) => ({ id: `message_not_delivered:${O}:${message}`, scenario: 'message_not_delivered', orderId: O, message, since: premier });
    expect(await alertes(mf), 'one line per message, since custody\'s instant').toEqual(['livraison', 'perdu', 'refus', 'transit'].map(ligne));

    expect(await produce(nonLivre(O, 'livraison', premier)), 'a resend').toEqual({ status: 200, json: { ok: true, duplicate: true } });
    expect(await produce(nonLivre(O, 'livraison', iso(0))), 'a later copy').toEqual({ status: 200, json: { ok: true, duplicate: true } });
    expect(await alertes(mf), 'the first copy stands').toEqual(['livraison', 'perdu', 'refus', 'transit'].map(ligne));

    const fermee = await call(mf, OPS, 'POST', '/ops/alertes/ack', { id: `message_not_delivered:${O}:livraison`, by: 'founder' });
    expect(fermee.status).toBe(200);
    expect(fermee.json).toMatchObject({ ok: true, duplicate: false });
    expect(await produce(nonLivre(O, 'livraison', iso(0))), 'a resend after the ack').toEqual({ status: 200, json: { ok: true, duplicate: true } });
    expect(await alertes(mf), 'a closed alert stays closed').toEqual(['perdu', 'refus', 'transit'].map(ligne));
  }, 60_000);

  it('read strictly: another word, a missing or extra key, is the one 400 and stores nothing', async () => {
    const mf = spawnLogistics();
    const O = 'ord-message-refus';
    const T = iso(0);
    const sansMessage = evenement(O, 'message_not_delivered', T, {});
    const sansCommande = nonLivre(O, 'livraison', T);
    delete (sansCommande['payload'] as Json)['order_id'];
    const illisibles: [string, Json][] = [
      ['« retour » is not one of the four', nonLivre(O, 'retour', T)],
      ['« reprogrammation » is not one of the four', nonLivre(O, 'reprogrammation', T)],
      ['another word', nonLivre(O, 'autre', T)],
      ['an empty word', nonLivre(O, '', T)],
      ['the word in capitals', nonLivre(O, 'LIVRAISON', T)],
      ['a number', nonLivre(O, 42, T)],
      ['no message', sansMessage],
      ['an amount beside it', nonLivre(O, 'livraison', T, { montant: 1000 })],
      ['a detail beside it', nonLivre(O, 'livraison', T, { detail: 'command_log_tampered' })],
      ['no order', sansCommande],
    ];
    for (const [nom, body] of illisibles) {
      expect(await call(mf, LIVREE, 'POST', '/produce/alerte', body), nom).toEqual({ status: 400, json: { ok: false, reason: 'malformed' } });
    }
    expect(await alertes(mf), 'an unreadable body stores nothing').toEqual([]);
  }, 60_000);

  it('control: the four alerts custody already sends keep their lines; an unknown scenario is still the one 400', async () => {
    const mf = spawnLogistics();
    const O = 'ord-message-temoin';
    const T = iso(-10 * MINUTE);
    const soumis = iso(-31 * MINUTE);
    const produce = (body: Json) => call(mf, LIVREE, 'POST', '/produce/alerte', body);
    const recus: Json[] = [
      evenement(O, 'impossible_custody', T, { package_id: `pkg-${O}`, task_id: `task-${O}`, detail: 'command_log_tampered' }),
      evenement(O, 'evidence_not_validated_aging', T, { task_id: `task-${O}`, submitted_at: soumis, age_min: 31 }),
      evenement(O, 'door_paid_then_refused', T, { reason_code: 'change_of_mind' }),
      evenement(O, 'door_paid_but_course_refused', T, { fault_class: 'unknown', fee_retained: false }),
    ];
    for (const body of recus) expect(await produce(body)).toEqual({ status: 200, json: { ok: true, duplicate: false } });
    expect(await produce(evenement(O, 'ready_package_no_task', T, {}))).toEqual({ status: 400, json: { ok: false, reason: 'malformed' } });
    expect(await alertes(mf)).toEqual([
      { id: `evidence_not_validated_aging:${O}`, scenario: 'evidence_not_validated_aging', orderId: O, taskId: `task-${O}`, since: soumis },
      { id: `door_paid_but_course_refused:${O}`, scenario: 'door_paid_but_course_refused', orderId: O, since: T },
      { id: `door_paid_then_refused:${O}`, scenario: 'door_paid_then_refused', orderId: O, since: T },
      { id: `impossible_custody:${O}`, scenario: 'impossible_custody', orderId: O, packageId: `pkg-${O}`, taskId: `task-${O}`, since: T, detail: 'command_log_tampered' },
    ]);
  }, 60_000);
});
