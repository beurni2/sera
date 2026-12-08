import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { objetCustody } from './objet-custody';

/**
 * ═══ A SEAL WITH NO ACCEPTED CHECK WRITES NOTHING ═══
 *
 * SE-I05 (Sera-Build-Spec.md:37): « Custody begins only after rider pickup
 * verification (objective conformity) AND custody-seal registration. »
 * SE-I04: « Every package has exactly one current custodian. »
 *
 * The seller's hold is written into the ledger by the act that ends it — the
 * seal — so that the courier's `from: seller:{supplierId}` is corroborated.
 * A seal presented while no check at the stall stands (never checked, or a
 * check the founder cancelled) is refused by name, `409
 * verification_not_accepted`, before the file is touched: no ledger line, no
 * logged command, so nothing comes back when the file wakes again. A seal
 * that goes still writes the seller's hold, then the courier's.
 *
 * Driven on the REAL bundled custody Worker (miniflare, real object storage);
 * the outcome is asked of the ledger, live and after a restart over the same
 * storage, never of the answer alone.
 */

const OPS = 'test-custody-ops-sceau-sans-controle';
const SCRIPT = 'dist-worker/worker.mjs';
const SUPPLIER = 'supplier-sceau-sans-controle';
const RIDER = 'rider-sceau-sans-controle';
const T = '2026-12-08T09:00:00.000Z';
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };

type Json = Record<string, unknown>;

const dirs: string[] = [];
let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose()));
  live = [];
});
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function freshDir(tag: string): string {
  const d = mkdtempSync(join(tmpdir(), `custody-sceau-sans-controle-${tag}-`));
  dirs.push(d);
  return d;
}

function boot(dir: string): Miniflare {
  const mf = new Miniflare({
    modules: true,
    scriptPath: SCRIPT,
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: dir,
    bindings: { SERA_CUSTODY_OPS_SECRET: OPS },
  });
  live.push(mf);
  return mf;
}

async function stop(mf: Miniflare): Promise<void> {
  live = live.filter((m) => m !== mf);
  await mf.dispose();
}

async function ledger(mf: Miniflare, orderId: string): Promise<{ currentCustodian: unknown; entries: Json[] }> {
  const res = await mf.dispatchFetch(`http://custody/ops/ledger?orderId=${orderId}`, { headers: { Authorization: `Bearer ${OPS}` } });
  const json = (await res.json()) as Json;
  expect(res.status, JSON.stringify(json)).toBe(200);
  return { currentCustodian: json['currentCustodian'], entries: json['entries'] as Json[] };
}

async function verifie(mf: Miniflare, orderId: string): Promise<Json> {
  const res = await mf.dispatchFetch(`http://custody/ops/ledger/verify?orderId=${orderId}`, { headers: { Authorization: `Bearer ${OPS}` } });
  return (await res.json()) as Json;
}

/** The file opened, its pickup code and its seal armed. */
async function fichierArme(mf: Miniflare, orderId: string): Promise<void> {
  expect((await objetCustody(mf, 'POST', '/order/open', {
    orderId, taskId: `task-${orderId}`, packageId: `pkg-${orderId}`, correlationId: `corr-${orderId}`, supplierId: SUPPLIER,
  })).status).toBe(200);
  for (const [kind, secret] of [['pickup_verification_code', `PICK-${orderId}`], ['custody_seal', `SEAL-${orderId}`]] as const) {
    expect((await objetCustody(mf, 'POST', '/secrets/arm', { orderId, command_id: `arm-${kind}-${orderId}`, kind, secret })).status).toBe(200);
  }
}

const controle = (mf: Miniflare, orderId: string, id: string) =>
  objetCustody(mf, 'POST', '/verification', {
    orderId, command_id: id, riderId: RIDER, presentedPickupCode: `PICK-${orderId}`,
    evidenceBundleId: `ev-${id}`, dwellSec: 150, checkResults: ALL_PASS, at: T,
  });

const sceau = (mf: Miniflare, orderId: string, id: string) =>
  objetCustody(mf, 'POST', '/custody/begin', {
    orderId, command_id: id, riderId: RIDER, custodySealId: `SEAL-${orderId}`, sealPhotoRefs: [], at: T,
  });

const versQui = (entries: Json[]): unknown[] =>
  entries.filter((e) => e['kind'] === 'custody_transition').map((e) => (e['payload'] as Json)['to']);

describe('a seal with no accepted check is refused and writes nothing', () => {
  it('never checked: refused by name, the ledger stays empty live and after a restart, and the file still vouches for itself', async () => {
    const dir = freshDir('jamais');
    let mf = boot(dir);
    const O = 'ord-sceau-sans-controle-1';
    await fichierArme(mf, O);

    const refus = await sceau(mf, O, 'b-sans-controle');
    expect({ status: refus.status, json: refus.json }).toEqual({ status: 409, json: { ok: false, reason: 'verification_not_accepted' } });
    expect(await ledger(mf, O), 'nobody holds it on the ledger, live').toEqual({ currentCustodian: null, entries: [] });

    await stop(mf);
    mf = boot(dir);
    expect(await ledger(mf, O), 'nothing comes back when the file wakes').toEqual({ currentCustodian: null, entries: [] });
    expect(await verifie(mf, O)).toMatchObject({ ok: true, headMatches: true });
  }, 60_000);

  it('then checked: the same seal goes, and the ledger names the seller first, then the courier', async () => {
    const dir = freshDir('puis');
    const mf = boot(dir);
    const O = 'ord-sceau-sans-controle-2';
    await fichierArme(mf, O);

    expect((await sceau(mf, O, 'b-trop-tot')).status).toBe(409);
    expect((await controle(mf, O, 'v-ensuite')).json).toMatchObject({ ok: true, kind: 'accepted' });
    const va = await sceau(mf, O, 'b-ensuite');
    expect(va.status, va.text).toBe(200);

    const l = await ledger(mf, O);
    expect(l.currentCustodian).toBe(`courier:${RIDER}`);
    expect(versQui(l.entries), 'one seller line, written by the seal that went').toEqual([`seller:${SUPPLIER}`, `courier:${RIDER}`]);
  }, 60_000);

  it('checked, then the founder cancelled the check: the seal is refused and writes nothing', async () => {
    const dir = freshDir('annule');
    const mf = boot(dir);
    const O = 'ord-sceau-sans-controle-3';
    await fichierArme(mf, O);
    expect((await controle(mf, O, 'v-annule')).json).toMatchObject({ ok: true, kind: 'accepted' });
    const annule = await objetCustody(mf, 'POST', '/pickup/annuler', { orderId: O, command_id: `annulation-${O}`, at: T });
    expect(annule.status, annule.text).toBe(200);

    const refus = await sceau(mf, O, 'b-apres-annulation');
    expect({ status: refus.status, json: refus.json }).toEqual({ status: 409, json: { ok: false, reason: 'verification_not_accepted' } });
    expect(versQui((await ledger(mf, O)).entries), 'no hold written by the refused seal').toEqual([]);
  }, 60_000);
});
