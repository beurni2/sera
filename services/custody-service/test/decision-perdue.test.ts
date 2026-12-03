import { describe, expect, it } from 'vitest';
import { CustodyDO } from '../worker/custody-do.js';
import { PackageClaimDO } from '../worker/package-claim-do.js';

/**
 * ═══ A PROOF ON RECORD ALWAYS GETS ITS DECISION ═══
 *
 * The decision follows the proof in the same request, as its own logged
 * command (founder ruling 2, autoDecideAfterEvidence). If the platform loses
 * that second write, the proof is on record and the decision is not. The
 * rider app keeps an act's id in memory only, so after a relaunch it sends
 * the proof again under a FRESH id, or goes straight to the buyer's code.
 * Either act heals the decision from the proof on record — once, through the
 * same idempotent decision — and her code then hands the parcel over. No
 * second decision is ever written.
 *
 * The object runs in Node on a STORAGE DOUBLE (storage is a platform
 * boundary; no app code is stubbed), as retour-decide.test.ts does; the
 * namespace in front of the claim object only routes by name to a real
 * `PackageClaimDO`. The rider's acts carry the header the router sets for a
 * rider logistics vouched for (`X-Rider-Authenticated`).
 *
 * ═══ THE DOUBLE'S BOUNDS (it may never exceed them) ═══
 * · get / put / delete / list / getAlarm / setAlarm with the platform's
 *   shapes: one key or many, a Map back from a many-key get and from list,
 *   list in key order, values cloned on the way in and out.
 * · ONE stated fault, and only when a test asks for it: the first put that
 *   carries a logged decision row throws, writing nothing of that put — a
 *   platform write that fails (Execution Contract: « simulate partial
 *   failures »). Every other put lands.
 * · It says nothing about time, limits or durability, and never runs an
 *   alarm.
 */

const LOG_PREFIX = 'custody:cmd:';
const RIDER = 'rider-decision-0001';
const T = '2026-12-01T09:00:00.000Z';

class Stockage {
  readonly map = new Map<string, unknown>();
  alarm: number | null = null;
  /** How many puts carrying a logged decision row still fail. */
  constructor(private pannes = 0) {}

  async get(key: string | string[]): Promise<unknown> {
    if (Array.isArray(key)) {
      const out = new Map<string, unknown>();
      for (const k of key) if (this.map.has(k)) out.set(k, structuredClone(this.map.get(k)));
      return out;
    }
    return this.map.has(key) ? structuredClone(this.map.get(key)) : undefined;
  }

  async put(key: string | Record<string, unknown>, value?: unknown): Promise<void> {
    const entries = typeof key === 'string' ? [[key, value] as const] : Object.entries(key);
    const porteDecision = entries.some(([k, v]) => k.startsWith(LOG_PREFIX) && (v as { cmd?: { kind?: string } })?.cmd?.kind === 'decide_validation');
    if (porteDecision && this.pannes > 0) {
      this.pannes -= 1;
      throw new Error('storage write failed');
    }
    for (const [k, v] of entries) this.map.set(k, structuredClone(v));
  }

  async delete(key: string | string[]): Promise<boolean | number> {
    if (Array.isArray(key)) return key.filter((k) => this.map.delete(k)).length;
    return this.map.delete(key);
  }

  async list(options: { prefix?: string } = {}): Promise<Map<string, unknown>> {
    const prefix = options.prefix ?? '';
    const keys = [...this.map.keys()].filter((k) => k.startsWith(prefix)).sort();
    return new Map(keys.map((k) => [k, structuredClone(this.map.get(k))]));
  }

  async getAlarm(): Promise<number | null> {
    return this.alarm;
  }

  async setAlarm(at: number | Date): Promise<void> {
    this.alarm = typeof at === 'number' ? at : at.getTime();
  }

  async deleteAlarm(): Promise<void> {
    this.alarm = null;
  }
}

const etat = (storage: Stockage): DurableObjectState =>
  ({ storage, blockConcurrencyWhile: <U>(fn: () => Promise<U>) => fn() }) as unknown as DurableObjectState;

function espaceDesColis(): DurableObjectNamespace {
  const objets = new Map<string, PackageClaimDO>();
  return {
    idFromName: (name: string) => ({ name }),
    get: (id: { name: string }) => ({
      fetch: (request: Request) => {
        if (!objets.has(id.name)) objets.set(id.name, new PackageClaimDO(etat(new Stockage())));
        return objets.get(id.name)!.fetch(request);
      },
    }),
  } as unknown as DurableObjectNamespace;
}

const claims = espaceDesColis();
/** A fresh object on this storage: it rebuilds everything from the log, as a wake does. */
const reveil = (storage: Stockage): CustodyDO => new CustodyDO(etat(storage), { PACKAGE_CLAIM: claims });

async function act(objet: CustodyDO, O: string, method: string, path: string, body?: unknown, riderId?: string): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await objet.fetch(new Request(`https://custody${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Custody-Object': O, ...(riderId !== undefined ? { 'X-Rider-Authenticated': riderId } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }));
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

/** The logged command rows, in arrival order. */
const commandes = (storage: Stockage): { cmd: Record<string, unknown>; outcome: { httpStatus: number; body: Record<string, unknown> } }[] =>
  [...storage.map.entries()].filter(([k]) => k.startsWith(LOG_PREFIX)).sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, v]) => v as { cmd: Record<string, unknown>; outcome: { httpStatus: number; body: Record<string, unknown> } });

const preuve = (O: string, cmd: string) => ({ orderId: O, command_id: cmd, bundle: { taskId: `task-${O}`, packageId: `pkg-${O}`, custodySealId: `SEAL-${O}`, artifacts: [], capturedAt: T } });

/** Opened, codes armed, checked and sealed (founder-attested), on the road and arrived; her proof lands and its decision's write fails. */
async function preuveSansDecision(storage: Stockage, O: string): Promise<void> {
  const objet = reveil(storage);
  const pas: [string, unknown][] = [
    ['/order/open', { orderId: O, taskId: `task-${O}`, packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: 'supplier-decision-1' }],
    ['/secrets/arm', { orderId: O, command_id: 'arm-p', kind: 'pickup_verification_code', secret: `PICK-${O}` }],
    ['/secrets/arm', { orderId: O, command_id: 'arm-d', kind: 'buyer_drop_code', secret: `DROP-${O}` }],
    ['/verification', { orderId: O, command_id: 'v', riderId: RIDER, presentedPickupCode: `PICK-${O}`, checkResults: { produit_conforme: true, quantite_complete: true, emballage_intact: true }, dwellSec: 150, evidenceBundleId: `ev-${O}` }],
    ['/custody/begin', { orderId: O, command_id: 'b', riderId: RIDER, custodySealId: `SEAL-${O}`, sealPhotoRefs: [] }],
  ];
  for (const [path, body] of pas) {
    const r = await act(objet, O, 'POST', path, body);
    expect(r.status, `${path} ${JSON.stringify(r.json)}`).toBe(200);
  }
  expect((await act(objet, O, 'POST', '/transit/depart', { orderId: O, command_id: 'dep' }, RIDER)).status).toBe(200);
  expect((await act(objet, O, 'POST', '/transit/arrive', { orderId: O, command_id: 'arr' }, RIDER)).status).toBe(200);

  const perdue = await act(objet, O, 'POST', '/delivery/evidence', preuve(O, 'e-1'), RIDER);
  expect(perdue, 'the decision\'s write failed: the request answers the platform fault').toEqual({ status: 500, json: { ok: false, reason: 'internal_error' } });
  const lignes = commandes(storage);
  expect(lignes.filter((r) => r.cmd['kind'] === 'delivery_evidence').map((r) => r.outcome.httpStatus), 'the proof is on record').toEqual([200]);
  expect(lignes.filter((r) => r.cmd['kind'] === 'decide_validation'), 'its decision is not').toEqual([]);
}

async function decisions(objet: CustodyDO, O: string): Promise<unknown[]> {
  const entries = (await act(objet, O, 'GET', `/ledger?orderId=${O}`)).json['entries'] as { kind: string; payload: Record<string, unknown> }[];
  return entries.filter((e) => e.kind === 'validation_decision').map((e) => e.payload['result']);
}

describe('a proof on record always gets its one decision, whichever act comes next', () => {
  it('the proof sent again under a new id: « already held », the decision is written once, and her code hands the parcel over', async () => {
    const O = 'ord-decision-preuve';
    const storage = new Stockage(1);
    await preuveSansDecision(storage, O);

    const objet = reveil(storage);
    expect(await act(objet, O, 'POST', '/delivery/evidence', preuve(O, 'e-2'), RIDER)).toEqual({ status: 409, json: { ok: false, reason: 'evidence_already_submitted' } });
    expect(await decisions(objet, O), 'one validated decision on the ledger').toEqual(['validated']);

    expect(await act(objet, O, 'POST', '/delivery/drop', { orderId: O, command_id: 'drop-1', dropCode: `DROP-${O}` }, RIDER)).toEqual({ status: 200, json: { ok: true, status: 'custody_with_customer' } });
    expect((await act(objet, O, 'GET', `/ledger?orderId=${O}`)).json['currentCustodian']).toBe('customer');
    expect(await decisions(objet, O)).toEqual(['validated']);
    expect(commandes(storage).filter((r) => r.cmd['kind'] === 'decide_validation'), 'one decision row in the log').toHaveLength(1);
  });

  it('straight to her code: the decision is written once first, and the parcel is handed over', async () => {
    const O = 'ord-decision-code';
    const storage = new Stockage(1);
    await preuveSansDecision(storage, O);

    const objet = reveil(storage);
    expect(await act(objet, O, 'POST', '/delivery/drop', { orderId: O, command_id: 'drop-1', dropCode: `DROP-${O}` }, RIDER)).toEqual({ status: 200, json: { ok: true, status: 'custody_with_customer' } });
    expect((await act(objet, O, 'GET', `/ledger?orderId=${O}`)).json['currentCustodian']).toBe('customer');
    expect(await decisions(objet, O)).toEqual(['validated']);
    expect(commandes(storage).filter((r) => r.cmd['kind'] === 'decide_validation'), 'one decision row in the log').toHaveLength(1);
  });

  it('a decision the founder already wrote under his own id stands: a proof sent again and her code write no second one', async () => {
    const O = 'ord-decision-fondateur';
    const storage = new Stockage(1);
    await preuveSansDecision(storage, O);

    const objet = reveil(storage);
    expect(await act(objet, O, 'POST', '/delivery/decide', { orderId: O, command_id: 'd-fondateur' })).toMatchObject({ status: 200, json: { ok: true, result: 'validated' } });
    expect(await act(objet, O, 'POST', '/delivery/evidence', preuve(O, 'e-2'), RIDER)).toEqual({ status: 409, json: { ok: false, reason: 'evidence_already_submitted' } });
    expect(await act(objet, O, 'POST', '/delivery/drop', { orderId: O, command_id: 'drop-1', dropCode: `DROP-${O}` }, RIDER)).toEqual({ status: 200, json: { ok: true, status: 'custody_with_customer' } });
    expect(await decisions(objet, O), 'one validated decision on the ledger').toEqual(['validated']);
    expect(commandes(storage).filter((r) => r.cmd['kind'] === 'decide_validation').map((r) => r.cmd['command_id']), 'the founder\'s decision is the only one logged').toEqual(['d-fondateur']);
  });

  it('the proof sent again under its own id heals the decision as it always has', async () => {
    const O = 'ord-decision-meme';
    const storage = new Stockage(1);
    await preuveSansDecision(storage, O);

    const objet = reveil(storage);
    expect(await act(objet, O, 'POST', '/delivery/evidence', preuve(O, 'e-1'), RIDER)).toEqual({ status: 200, json: { ok: true, status: 'evidence_recorded', duplicate: true } });
    expect(await decisions(objet, O)).toEqual(['validated']);
    expect(commandes(storage).filter((r) => r.cmd['kind'] === 'decide_validation')).toHaveLength(1);
  });
});
