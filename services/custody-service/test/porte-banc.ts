import { mkdtempSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Miniflare } from 'miniflare';
import { expect } from 'vitest';
import { objetCustody } from './objet-custody';

/**
 * ═══ THE REAL CUSTODY WORKER AT HER DOOR — a set-up, not a test ═══
 *
 * The bundled custody Worker on Miniflare, its object keeping its file in a
 * directory of its own so a test can read what the object STORED (its own
 * SQLite table) and start the same object again on it. Logistics is stubbed
 * only for the rider-code check, as every custody e2e stubs it; nothing here
 * answers in custody's place. The doors are the ones the rider, Shop+ and the
 * founder really use; the window's end is reached through the object itself
 * (`objetCustody`), as no deployed door can wait fifteen minutes in a test.
 * It throws or expects only on the set-up's own steps.
 */

const SCRIPT = 'dist-worker/worker.mjs';
export const OPS = 'test-ops-secret-porte-banc';
const PRODUCE_KEY = 'test-produce-secret-porte-banc';
const SHOP_ARM_KEY = 'test-shop-arm-secret-porte-banc';
const VERIFY_KEY = 'test-rider-verify-secret-porte-banc';
const RIDER = 'rider-porte-banc-1';
const RIDER_CODE = 'SR-PORTE-BANC-PERSONAL-1';

export const T = '2026-12-01T09:00:00.000Z';
export const DOOR = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR';
export const PREPAID = 'FULL_PREPAY';
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };

export type Json = Record<string, unknown>;
export type Answer = { status: number; json: Json };
type Mode = typeof DOOR | typeof PREPAID;

/** One custody Worker, the directory its object writes in, and a restart on the same file. */
export interface Porte {
  mf: Miniflare;
  readonly dir: string;
  redemarrer(): Promise<void>;
  fermer(): Promise<void>;
}

export function porte(tag: string): Porte {
  const dir = mkdtempSync(join(tmpdir(), `custody-porte-${tag}-`));
  const demarrer = (): Miniflare =>
    new Miniflare({
      modules: true,
      scriptPath: SCRIPT,
      compatibilityDate: '2025-07-05',
      compatibilityFlags: ['nodejs_compat'],
      durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
      durableObjectsPersist: dir,
      serviceBindings: {
        LOGISTICS: async (request: Request) => {
          if (new URL(request.url).pathname !== '/verify/rider-code') return Response.json({ ok: true });
          if (request.headers.get('Authorization') !== `Bearer ${VERIFY_KEY}`) return Response.json({ error: 'unauthorized' }, { status: 401 });
          const body = (await request.json().catch(() => null)) as Json | null;
          if (String(body?.['code'] ?? '') !== RIDER_CODE) return Response.json({ error: 'unauthorized' }, { status: 401 });
          return Response.json(body?.['orderId'] === undefined ? { ok: true, riderId: RIDER } : { ok: true, riderId: RIDER, courseAcceptee: true });
        },
      },
      bindings: {
        SERA_CUSTODY_OPS_SECRET: OPS,
        SERA_RIDER_VERIFY_SECRET: VERIFY_KEY,
        SERA_PRODUCE_SECRET: PRODUCE_KEY,
        SHOP_ARM_SECRET: SHOP_ARM_KEY,
        SERA_COURSE_LIVREE_SECRET: 'test-livree-porte-banc',
      },
    });
  const p = { dir } as Porte;
  Object.assign(p, {
    mf: demarrer(),
    redemarrer: async () => {
      await p.mf.dispose();
      p.mf = demarrer();
    },
    fermer: async () => {
      await p.mf.dispose();
    },
  });
  return p;
}

export async function call(mf: Miniflare, method: string, path: string, auth: string, body?: unknown): Promise<Answer> {
  const res = await mf.dispatchFetch(`http://custody${path}`, {
    method,
    headers: { Authorization: `Bearer ${auth}`, 'Content-Type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: Json = {};
  try { json = JSON.parse(text) as Json; } catch { json = { __raw: text.slice(0, 200) }; }
  return { status: res.status, json };
}

export const rider = (mf: Miniflare, path: string, body: Json): Promise<Answer> => call(mf, 'POST', `/rider${path}`, RIDER_CODE, body);
const plus16 = (): string => new Date(Date.now() + 16 * 60_000).toISOString();

/** Opened, both machine codes armed, checked and sealed, on the road, arrived, evidence landed. */
export async function aLaPorte(mf: Miniflare, O: string, mode: Mode): Promise<void> {
  const ok = async (p: Promise<Answer>, what: string): Promise<void> => {
    const r = await p;
    expect(r.status, `${what}: ${JSON.stringify(r.json)}`).toBe(200);
  };
  await ok(call(mf, 'POST', '/produce/order/open', PRODUCE_KEY, {
    orderId: O, taskId: `task-${O}`, packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: 'supplier-porte-banc', paymentMode: mode,
  }), 'open');
  await ok(call(mf, 'POST', '/produce/secrets/arm', PRODUCE_KEY, { orderId: O, command_id: `arm-p-${O}`, kind: 'pickup_verification_code', secret: `PICKUP-${O}` }), 'arm pickup');
  await ok(call(mf, 'POST', '/produce-shop/secrets/arm', SHOP_ARM_KEY, { orderId: O, command_id: `arm-d-${O}`, kind: 'buyer_drop_code', secret: `DROP-${O}` }), 'arm drop');
  await ok(rider(mf, '/verification', { orderId: O, command_id: `v-${O}`, presentedPickupCode: `PICKUP-${O}`, checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${O}` }), 'check');
  await ok(rider(mf, '/custody/begin', { orderId: O, command_id: `b-${O}`, custodySealId: `SEAL-${O}`, sealPhotoRefs: [] }), 'seal');
  await ok(rider(mf, '/transit/depart', { orderId: O, command_id: `dep-${O}` }), 'depart');
  await ok(rider(mf, '/transit/arrive', { orderId: O, command_id: `arr-${O}` }), 'arrive');
  await ok(preuve(mf, O), 'evidence');
}

export const preuve = (mf: Miniflare, O: string, cmd = `e-${O}`): Promise<Answer> =>
  rider(mf, '/delivery/evidence', { orderId: O, command_id: cmd, bundle: { taskId: `task-${O}`, packageId: `pkg-${O}`, custodySealId: `SEAL-${O}`, artifacts: [], capturedAt: T } });

const inspection = (O: string, cmd: string, over: Json = {}): Json => ({
  orderId: O, command_id: cmd, inspectionCategory: 'uncategorised_conservative',
  packageOpened: false, manufacturerSealOpened: false, custodySealIntact: true, buyerAccepts: true,
  startedAt: T, completedAt: T, evidenceBundleId: `eb-door-${O}`, ...over,
});
/** « La cliente est d'accord ». */
export const accord = (mf: Miniflare, O: string, cmd = `i-${O}`): Promise<Answer> => rider(mf, '/door/inspection', inspection(O, cmd));
export const refus = (mf: Miniflare, O: string, cmd: string, reasonCode: string): Promise<Answer> =>
  rider(mf, '/door/refusal', { orderId: O, command_id: cmd, reasonCode });
/** The window's end, reached through the object itself. */
export const delai = (mf: Miniflare, O: string, cmd: string): ReturnType<typeof objetCustody> =>
  objetCustody(mf, 'POST', '/door/expire', { orderId: O, command_id: cmd, at: plus16() });
export const retourOuvert = (mf: Miniflare, O: string, cmd: string): Promise<Answer> =>
  rider(mf, '/return/open', { orderId: O, command_id: cmd, returnSealId: `RETSEAL-${O}` });
export const remise = (mf: Miniflare, O: string, cmd: string): Promise<Answer> =>
  rider(mf, '/delivery/drop', { orderId: O, command_id: cmd, dropCode: `DROP-${O}` });
/** The founder's return of a rescheduled course. */
export const renvoiFondateur = (mf: Miniflare, O: string, cmd: string): Promise<Answer> =>
  call(mf, 'POST', '/produce/return/apply', PRODUCE_KEY, { orderId: O, command_id: cmd });

/**
 * Shop+ forwards the provider's confirmation of her door payment, as its
 * sender does: one envelope (the provider's event) per payment, a fresh outer
 * command id per attempt. `payload` replaces fields of the provider's word.
 */
export function paye(mf: Miniflare, O: string, attempt: number, opts: { evt?: string; payload?: Json } = {}): Promise<Answer> {
  const evt = opts.evt ?? `evt-${O}`;
  return call(mf, 'POST', '/produce-shop/door-signal', SHOP_ARM_KEY, {
    orderId: O,
    command_id: `door-signal-${evt}-a${attempt}`,
    event: {
      name: 'payment.door_leg_confirmed.v1',
      envelope: { command_id: evt, correlation_id: `corr-${O}`, aggregateVersion: 1, actor: 'shop:commerce-core', serverTime: T, version: '1' },
      payload: {
        provider: 'sandbox-provider', payment_attempt_id: `payatt-${evt}`, collectRef: `collect-${O}`, amount: 11_500, fee: 0, status: 'captured', order_id: O, redelivery: 0,
        ...opts.payload,
      },
    },
  });
}

export async function registre(mf: Miniflare, O: string): Promise<{ custodian: unknown; entries: { kind: string; payload: Json }[] }> {
  const json = (await call(mf, 'GET', `/ops/ledger?orderId=${O}`, OPS)).json;
  return { custodian: json['currentCustodian'], entries: json['entries'] as { kind: string; payload: Json }[] };
}
export async function resultats(mf: Miniflare, O: string): Promise<unknown[]> {
  return (await registre(mf, O)).entries.filter((e) => e.kind === 'validation_decision').map((e) => e.payload['result']);
}
export async function evenements(mf: Miniflare, O: string): Promise<{ name: string; payload: Json }[]> {
  return (await call(mf, 'GET', `/ops/events?orderId=${O}`, OPS)).json['events'] as { name: string; payload: Json }[];
}
export async function alertes(mf: Miniflare, O: string, scenario: string): Promise<Json[]> {
  return (await evenements(mf, O)).filter((e) => e.name === 'reconciliation.alert.v1' && e.payload['scenario'] === scenario).map((e) => e.payload);
}
export async function attestations(mf: Miniflare, O: string): Promise<Json> {
  return (await call(mf, 'GET', `/ops/attestations?orderId=${O}`, OPS)).json;
}
export async function sain(mf: Miniflare, O: string): Promise<void> {
  expect((await call(mf, 'GET', `/ops/ledger/verify?orderId=${O}`, OPS)).json).toMatchObject({ valid: true, headMatches: true });
}

function sqliteSous(dir: string): string[] {
  const found: string[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.sqlite') && !p.includes('metadata')) found.push(p);
    }
  };
  walk(dir);
  return found;
}

/**
 * The command rows the order's custody file holds, read off the object's
 * own SQLite table: the one store of `dir` carrying a custody chain (one
 * order per directory).
 */
export function lignesDuJournal(dir: string): { rows: number; bytes: number } {
  const stores = sqliteSous(dir).flatMap((f) => {
    const db = new DatabaseSync(f, { readOnly: true, timeout: 2_000 });
    try {
      const rows = db.prepare('select key, length(value) as n from _cf_KV').all() as unknown as { key: Uint8Array | string; n: number }[];
      const keyed = rows.map((r) => ({ key: Buffer.from(r.key as never).toString(), n: r.n }));
      if (!keyed.some((r) => r.key === 'custody:chain:v1')) return [];
      const cmd = keyed.filter((r) => r.key.startsWith('custody:cmd:'));
      return [{ rows: cmd.length, bytes: cmd.reduce((s, r) => s + r.n, 0) }];
    } finally { db.close(); }
  });
  expect(stores).toHaveLength(1);
  return stores[0]!;
}
