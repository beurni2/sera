import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CustodyDO } from '../worker/custody-do.js';
import { PackageClaimDO } from '../worker/package-claim-do.js';

/**
 * ═══ ONE ACT HASHES ITS OWN LINE — WHATEVER THE FILE'S LENGTH ═══
 *
 * The custody file's head carries a running hash over every logged act
 * (`foldLogHash`: the previous hash, then the act's key-sorted JSON). Each
 * commit extends it by the act it writes: the hash work of one act is the
 * same on a file of ten acts and on a file of sixty. The head's bytes are
 * those of a fold over every row in order — `journal-tete.e2e.test.ts` holds
 * that on the real Worker, across a restart.
 *
 * Measured by counting `createHash` calls while ONE act runs, on the REAL
 * custody object in Node over the storage double below. The counter wraps
 * node's own `createHash` and hands back its real hash: every digest is the
 * one the object computes without it.
 *
 * ═══ THE DOUBLE'S BOUNDS (it may never exceed them) ═══
 * · get / put / delete / list / getAlarm / setAlarm / deleteAlarm with the
 *   platform's shapes: one key or many, a Map back from a many-key get and
 *   from list, list in key order, values cloned on the way in and out.
 * · It refuses nothing and says nothing about time, limits or durability.
 *   Its alarm never fires by itself.
 * · The claim object behind the namespace is the real `PackageClaimDO`, one
 *   per package name, as the platform routes it.
 */

const compte = vi.hoisted(() => ({ appels: 0 }));
vi.mock('node:crypto', async (importOriginal) => {
  const vrai = await importOriginal<typeof import('node:crypto')>();
  return {
    ...vrai,
    createHash: (...args: Parameters<typeof vrai.createHash>) => {
      compte.appels += 1;
      return vrai.createHash(...args);
    },
  };
});

const T0 = new Date('2026-12-01T09:00:00.000Z');

class Stockage {
  readonly map = new Map<string, unknown>();
  alarm: number | null = null;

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
  ({ storage, blockConcurrencyWhile: <T>(fn: () => Promise<T>) => fn() }) as unknown as DurableObjectState;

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

async function act(objet: CustodyDO, O: string, path: string, body: unknown): Promise<{ status: number; json: unknown }> {
  const res = await objet.fetch(new Request(`https://custody${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Custody-Object': O },
    body: JSON.stringify(body),
  }));
  return { status: res.status, json: await res.json() };
}

const LOG_PREFIX = 'custody:cmd:';
const arme = (O: string, i: number) => ({ orderId: O, command_id: `qxarm-${i}`, kind: 'seller_return_acceptance', secret: `QXSECRET-${i}` });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: T0 });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the hash work of one act does not grow with the file', () => {
  it('the same act on a file of 10 acts and on a file of 60: the same number of hash calls', async () => {
    const O = 'ord-tete-courante';
    const storage = new Stockage();
    const objet = new CustodyDO(etat(storage), { PACKAGE_CLAIM: espaceDesColis() });
    expect((await act(objet, O, '/order/open', {
      orderId: O, taskId: 'task-qxtete', packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: 'supplier-qxtete', paymentMode: 'FULL_PREPAY',
    })).status).toBe(200);

    let i = 0;
    const jusqua = async (lignes: number): Promise<void> => {
      while ((await storage.list({ prefix: LOG_PREFIX })).size < lignes) {
        i += 1;
        await act(objet, O, '/secrets/arm', arme(O, i));
      }
    };
    const unActe = async (): Promise<{ appels: number; reponse: unknown }> => {
      i += 1;
      compte.appels = 0;
      const reponse = await act(objet, O, '/secrets/arm', arme(O, i));
      return { appels: compte.appels, reponse };
    };

    await jusqua(10);
    const court = await unActe();
    await jusqua(60);
    const long = await unActe();

    expect((await storage.list({ prefix: LOG_PREFIX })).size, 'both acts were logged').toBe(61);
    expect(long.reponse, 'the same act, the same answer').toEqual(court.reponse);
    expect(court.appels, 'the counter sees the object\'s own hashing').toBeGreaterThan(0);
    expect(long.appels, `hash calls for one act: ${court.appels} on 10 rows, ${long.appels} on 60`).toBe(court.appels);
  });
});
