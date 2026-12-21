import { readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deserialize } from 'node:v8';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DOOR, PREPAID, accord, aLaPorte, call, lignesDuJournal, paye, porte, preuve, registre, remise, resultats, rider, sain,
  type Answer, type Json, type Porte,
} from './porte-banc';

/**
 * ═══ TWO ACT NAMES BELONG TO THE CUSTODY OBJECT ITSELF ═══
 *
 * The object logs two acts of its own, each under a name it builds:
 *
 *   · the decision that follows a proof — `auto-decide-` and the proof's id;
 *   · a door payment judged again once her accord lands — `rejuge-` and the
 *     payment's id.
 *
 * A caller's act whose id takes one of these names is refused at the door,
 * before the object sees it: `400 { ok: false, reason: 'command_id_reserved' }`.
 * The object reads an id with its spaces trimmed, so the door does too.
 * Nothing is logged under the name, the object's own act takes it when its
 * moment comes, and the order goes on to her code.
 *
 * Driven on the real bundled custody Worker (`porte-banc.ts`), through the
 * rider's, Shop+'s and the producer's own doors; the outcome is asked of the
 * object's stored command rows and of the ledger.
 */

// porte-banc.ts's test values: its Worker is bound to them.
const PRODUCE_KEY = 'test-produce-secret-porte-banc';
const SHOP_ARM_KEY = 'test-shop-arm-secret-porte-banc';
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };
const RESERVE: Answer = { status: 400, json: { ok: false, reason: 'command_id_reserved' } };
const PAS_ATTENDU: Answer = { status: 409, json: { ok: false, reason: 'door_signal_not_awaited' } };

let ouverts: Porte[] = [];
afterEach(async () => {
  for (const p of ouverts) {
    await p.fermer();
    rmSync(p.dir, { recursive: true, force: true });
  }
  ouverts = [];
});
function ouvrir(tag: string): Porte {
  const p = porte(tag);
  ouverts.push(p);
  return p;
}

/** Opened, both machine codes armed, checked and sealed, on the road, arrived — no proof yet. */
async function arrivee(p: Porte, O: string, mode: typeof DOOR | typeof PREPAID): Promise<void> {
  const ok = async (what: string, r: Promise<Answer>): Promise<void> => {
    const a = await r;
    expect(a.status, `${what}: ${JSON.stringify(a.json)}`).toBe(200);
  };
  await ok('open', call(p.mf, 'POST', '/produce/order/open', PRODUCE_KEY, {
    orderId: O, taskId: `task-${O}`, packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: 'supplier-porte-banc', paymentMode: mode,
  }));
  await ok('arm pickup', call(p.mf, 'POST', '/produce/secrets/arm', PRODUCE_KEY, { orderId: O, command_id: `arm-p-${O}`, kind: 'pickup_verification_code', secret: `PICKUP-${O}` }));
  await ok('arm drop', call(p.mf, 'POST', '/produce-shop/secrets/arm', SHOP_ARM_KEY, { orderId: O, command_id: `arm-d-${O}`, kind: 'buyer_drop_code', secret: `DROP-${O}` }));
  await ok('check', rider(p.mf, '/verification', { orderId: O, command_id: `v-${O}`, presentedPickupCode: `PICKUP-${O}`, checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${O}` }));
  await ok('seal', rider(p.mf, '/custody/begin', { orderId: O, command_id: `b-${O}`, custodySealId: `SEAL-${O}`, sealPhotoRefs: [] }));
  await ok('depart', rider(p.mf, '/transit/depart', { orderId: O, command_id: `dep-${O}` }));
  await ok('arrive', rider(p.mf, '/transit/arrive', { orderId: O, command_id: `arr-${O}` }));
}

function sqliteSous(dir: string): string[] {
  const found: string[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const f = join(d, name);
      if (statSync(f).isDirectory()) walk(f);
      else if (f.endsWith('.sqlite') && !f.includes('metadata')) found.push(f);
    }
  };
  walk(dir);
  return found;
}

/** Every command row the order's custody file holds, in arrival order: its id and its kind. */
function actesDuJournal(dir: string): { id: string; kind: string }[] {
  const stores = sqliteSous(dir).flatMap((f) => {
    const db = new DatabaseSync(f, { readOnly: true, timeout: 2_000 });
    try {
      const rows = db.prepare('select key, value from _cf_KV order by key').all() as unknown as { key: Uint8Array | string; value: Uint8Array }[];
      const keyed = rows.map((r) => ({ key: Buffer.from(r.key as never).toString(), value: r.value }));
      if (!keyed.some((r) => r.key === 'custody:chain:v1')) return [];
      return [keyed.filter((r) => r.key.startsWith('custody:cmd:')).map((r) => {
        const cmd = (deserialize(Buffer.from(r.value)) as { cmd: Json }).cmd;
        return { id: String(cmd['command_id']), kind: String(cmd['kind']) };
      })];
    } finally {
      db.close();
    }
  });
  expect(stores).toHaveLength(1);
  return stores[0]!;
}
const sousLeNom = (dir: string, prefixe: string) => actesDuJournal(dir).filter((a) => a.id.trim().startsWith(prefixe));

describe('a caller\'s act under a name the custody object keeps for its own act is refused at the door', () => {
  it('the decision\'s name: the act is refused, spaces or not, nothing is logged under it, and her code still hands the parcel over', async () => {
    const p = ouvrir('nom-decision');
    const O = 'ord-nom-reserve-decision';
    await arrivee(p, O, PREPAID);
    const avant = lignesDuJournal(p.dir).rows;

    for (const nom of [`auto-decide-e-${O}`, `  auto-decide-e-${O}`]) {
      expect(await rider(p.mf, '/delivery/drop', { orderId: O, command_id: nom, dropCode: `DROP-${O}` }), JSON.stringify(nom)).toEqual(RESERVE);
    }
    expect(lignesDuJournal(p.dir).rows, 'nothing written').toBe(avant);
    expect(sousLeNom(p.dir, 'auto-decide-'), 'no row under the name').toEqual([]);

    expect((await preuve(p.mf, O)).json).toEqual({ ok: true, status: 'evidence_recorded' });
    expect(await resultats(p.mf, O), 'the decision follows her proof').toContain('validated');
    expect(sousLeNom(p.dir, 'auto-decide-'), 'the object\'s own decision holds the name').toEqual([{ id: `auto-decide-e-${O}`, kind: 'decide_validation' }]);
    expect((await remise(p.mf, O, `d-${O}`)).json).toMatchObject({ ok: true, status: 'custody_with_customer' });
    expect((await registre(p.mf, O)).custodian).toBe('customer');
    await p.redemarrer();
    await sain(p.mf, O);
  }, 90_000);

  it('the name of a payment judged again: the act is refused, nothing is logged under it, her accord counts her payment, and her code hands the parcel over', async () => {
    const p = ouvrir('nom-rejuge');
    const O = 'ord-nom-reserve-rejuge';
    await aLaPorte(p.mf, O, DOOR);
    // Shop+ forwards her payment under `door-signal-evt-<order>-a0` (`paye`, attempt 0).
    const nom = `rejuge-door-signal-evt-${O}-a0`;
    const avant = lignesDuJournal(p.dir).rows;

    expect(await rider(p.mf, '/delivery/drop', { orderId: O, command_id: nom, dropCode: `DROP-${O}` })).toEqual(RESERVE);
    expect(lignesDuJournal(p.dir).rows, 'nothing written').toBe(avant);
    expect(sousLeNom(p.dir, 'rejuge-'), 'no row under the name').toEqual([]);

    expect(await paye(p.mf, O, 0), 'her payment lands before her accord').toEqual(PAS_ATTENDU);
    expect((await accord(p.mf, O)).json).toEqual({ ok: true, kind: 'accepted' });
    expect(await resultats(p.mf, O), 'her accord counts the payment already received').toContain('door_payment_confirmed');
    expect(sousLeNom(p.dir, 'rejuge-'), 'the object\'s own judgement holds the name').toEqual([{ id: nom, kind: 'door_signal' }]);
    expect((await remise(p.mf, O, `d-${O}`)).json).toMatchObject({ ok: true, status: 'custody_with_customer' });
    expect((await registre(p.mf, O)).custodian).toBe('customer');
    await p.redemarrer();
    await sain(p.mf, O);
  }, 90_000);

  it('the same names at Shop+\'s door and the producer\'s door: refused there too, nothing logged, and each code arms under its own name', async () => {
    const p = ouvrir('nom-portes');
    const O = 'ord-nom-reserve-portes';
    expect((await call(p.mf, 'POST', '/produce/order/open', PRODUCE_KEY, {
      orderId: O, taskId: `task-${O}`, packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: 'supplier-porte-banc', paymentMode: PREPAID,
    })).status).toBe(200);
    const avant = lignesDuJournal(p.dir).rows;

    expect(await call(p.mf, 'POST', '/produce/secrets/arm', PRODUCE_KEY, { orderId: O, command_id: `rejuge-arm-p-${O}`, kind: 'pickup_verification_code', secret: `PICKUP-${O}` }), 'the producer\'s door').toEqual(RESERVE);
    expect(await call(p.mf, 'POST', '/produce-shop/secrets/arm', SHOP_ARM_KEY, { orderId: O, command_id: `auto-decide-arm-d-${O}`, kind: 'buyer_drop_code', secret: `DROP-${O}` }), 'Shop+\'s door').toEqual(RESERVE);
    expect(lignesDuJournal(p.dir).rows, 'nothing written').toBe(avant);

    expect((await call(p.mf, 'POST', '/produce/secrets/arm', PRODUCE_KEY, { orderId: O, command_id: `arm-p-${O}`, kind: 'pickup_verification_code', secret: `PICKUP-${O}` })).json)
      .toEqual({ ok: true, status: 'armed', kind: 'pickup_verification_code' });
    expect((await call(p.mf, 'POST', '/produce-shop/secrets/arm', SHOP_ARM_KEY, { orderId: O, command_id: `arm-d-${O}`, kind: 'buyer_drop_code', secret: `DROP-${O}` })).json)
      .toEqual({ ok: true, status: 'armed', kind: 'buyer_drop_code' });
    expect(actesDuJournal(p.dir).map((a) => a.id)).toEqual([`arm-p-${O}`, `arm-d-${O}`]);
  }, 60_000);
});
