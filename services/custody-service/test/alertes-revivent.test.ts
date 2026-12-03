import { describe, expect, it } from 'vitest';
import { CustodyDO } from '../worker/custody-do.js';
import { PackageClaimDO } from '../worker/package-claim-do.js';

/**
 * ═══ EVERY FOUNDER ALERT IS SENT ONCE THE KEY IS SET ═══
 *
 * An alert raised while logistics' key or binding is missing rests
 * `unsendable_no_config`, visible in storage. The next request the file
 * serves puts every such row back to pending and takes a free wake, exactly
 * as the refusal wire heals; once the key is set, that wake sends it. All eight
 * alert rows heal: the file's own alert, the proof's, the two door-payment
 * alerts and the four « message not delivered » alerts. A row already sent,
 * or still pending, is left as it is; a row is never re-dated, and keeps its
 * alert and its attempts. A file that fails its check stops before the
 * route-top heals, so its own alert heals where it is raised, and its answer
 * stays the refusal.
 *
 * The object runs in Node on a STORAGE DOUBLE (storage is a platform
 * boundary; no app code is stubbed), as retour-decide.test.ts does; the
 * namespace in front of the claim object only routes by name to a real
 * `PackageClaimDO`. The Miniflare file alertes-reveillees.e2e.test.ts drives
 * three of these rows end to end; this one checks all eight keys.
 *
 * ═══ THE DOUBLES' BOUNDS (they may never exceed them) ═══
 * · Storage: get / put / delete / list / getAlarm / setAlarm with the
 *   platform's shapes: one key or many, a Map back from a many-key get and
 *   from list, list in key order, values cloned on the way in and out. It
 *   says nothing about time, limits or durability, and never runs an alarm:
 *   a test that wants the wake calls the object's own `alarm()`.
 * · Logistics' binding: answers 200 to every request and records it. It
 *   judges nothing.
 * · The rows this file writes by hand are alert rows in the shape the wire
 *   rests them (`status`, `attempts`, `body`); the heal reads only `status`.
 */

const SECRET = 'test-livree-alertes-revivent-01';
const ALERTES = [
  'custody:alerte-garde-outbox:v1',
  'custody:alerte-preuve-outbox:v1',
  'custody:alerte-porte-payee-refus-outbox:v1',
  'custody:alerte-porte-payee-reglee-outbox:v1',
  'custody:alerte-message-livraison-outbox:v1',
  'custody:alerte-message-refus-outbox:v1',
  'custody:alerte-message-transit-outbox:v1',
  'custody:alerte-message-perdu-outbox:v1',
] as const;
const LOG_PREFIX = 'custody:cmd:';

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

/** Logistics' binding: records every request, answers 200. */
function logistique(): { envois: string[]; binding: { fetch(request: Request): Promise<Response> } } {
  const envois: string[] = [];
  return { envois, binding: { fetch: async (request: Request) => { envois.push(new URL(request.url).pathname); return Response.json({ ok: true }); } } };
}

/** A fresh object on this storage: it rebuilds everything from the log, as a wake does. With `cle`, logistics' key and binding are set. */
function reveil(storage: Stockage, cle: false | { fetch(request: Request): Promise<Response> }): CustodyDO {
  return new CustodyDO(etat(storage), cle === false ? { PACKAGE_CLAIM: claims } : { PACKAGE_CLAIM: claims, LOGISTICS: cle, SERA_COURSE_LIVREE_SECRET: SECRET });
}

async function act(objet: CustodyDO, O: string, method: string, path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await objet.fetch(new Request(`https://custody${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Custody-Object': O },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }));
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

const ouvrir = async (objet: CustodyDO, O: string): Promise<void> => {
  const r = await act(objet, O, 'POST', '/order/open', { orderId: O, taskId: `task-${O}`, packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: 'supplier-alertes-1' });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
};

/** An alert row as the wire rests it; each key keeps its own attempts. */
const ligne = (key: string, i: number, status: 'unsendable_no_config' | 'pending' | 'delivered') => ({
  status,
  attempts: i % 3,
  body: { name: 'reconciliation.alert.v1', event_id: `alerte-${i}`, payload: { key } },
});

describe('a founder alert that rested for want of the key is sent once the key is set', () => {
  it('all eight resting alert rows go back to pending on the next request served, alert and attempts unchanged, a free wake is taken, and with the key set that wake sends all eight', async () => {
    const O = 'ord-alertes-revivent-huit';
    const storage = new Stockage();
    await ouvrir(reveil(storage, false), O);
    ALERTES.forEach((key, i) => storage.map.set(key, ligne(key, i, 'unsendable_no_config')));
    storage.alarm = null;

    const { envois, binding } = logistique();
    const objet = reveil(storage, binding);
    const avant = Date.now();
    expect((await act(objet, O, 'GET', `/ledger?orderId=${O}`)).status).toBe(200);
    ALERTES.forEach((key, i) => expect(storage.map.get(key), key).toEqual(ligne(key, i, 'pending')));
    expect(storage.alarm, 'a wake is taken now').not.toBeNull();
    expect(storage.alarm!).toBeGreaterThanOrEqual(avant);
    expect(storage.alarm!).toBeLessThanOrEqual(Date.now());
    expect(envois, 'the request sends nothing; the wake does').toEqual([]);

    await objet.alarm();
    expect(envois).toEqual(ALERTES.map(() => '/produce/alerte'));
    ALERTES.forEach((key, i) => expect(storage.map.get(key), key).toEqual({ ...ligne(key, i, 'delivered'), attempts: (i % 3) + 1 }));
  });

  it('without the key, the wake rests them again: nothing is sent and nothing is lost', async () => {
    const O = 'ord-alertes-revivent-sans-cle';
    const storage = new Stockage();
    await ouvrir(reveil(storage, false), O);
    ALERTES.forEach((key, i) => storage.map.set(key, ligne(key, i, 'unsendable_no_config')));
    storage.alarm = null;

    const objet = reveil(storage, false);
    expect((await act(objet, O, 'GET', `/ledger?orderId=${O}`)).status).toBe(200);
    ALERTES.forEach((key, i) => expect(storage.map.get(key), key).toEqual(ligne(key, i, 'pending')));
    await objet.alarm();
    ALERTES.forEach((key, i) => expect(storage.map.get(key), key).toEqual(ligne(key, i, 'unsendable_no_config')));
  });

  it('a row already sent or still pending is left as it is, and no wake is taken for it', async () => {
    const O = 'ord-alertes-revivent-laissees';
    const storage = new Stockage();
    await ouvrir(reveil(storage, false), O);
    ALERTES.forEach((key, i) => storage.map.set(key, ligne(key, i, i % 2 === 0 ? 'delivered' : 'pending')));
    storage.alarm = null;

    const { envois, binding } = logistique();
    expect((await act(reveil(storage, binding), O, 'GET', `/ledger?orderId=${O}`)).status).toBe(200);
    ALERTES.forEach((key, i) => expect(storage.map.get(key), key).toEqual(ligne(key, i, i % 2 === 0 ? 'delivered' : 'pending')));
    expect(storage.alarm).toBeNull();
    expect(envois).toEqual([]);
  });

  it('a file that fails its check: its own alert, rested without the key, heals where it is raised; the answer stays the refusal and the wake sends it', async () => {
    const O = 'ord-alertes-revivent-garde';
    const storage = new Stockage();
    const objet = reveil(storage, false);
    await ouvrir(objet, O);
    expect((await act(objet, O, 'POST', '/secrets/arm', { orderId: O, command_id: 'arm-p', kind: 'pickup_verification_code', secret: `PICK-${O}` })).status).toBe(200);

    // One logged act altered after the fact: the head no longer matches.
    const [cle, row] = [...storage.map.entries()].find(([k]) => k.startsWith(LOG_PREFIX))!;
    storage.map.set(cle, { ...(row as Record<string, unknown>), outcome: { httpStatus: 200, body: { ok: true, altered: true } } });

    const sansCle = reveil(storage, false);
    const refus = await act(sansCle, O, 'GET', `/ledger?orderId=${O}`);
    expect(refus.status).toBe(409);
    expect(storage.map.get(ALERTES[0]), 'the file\'s alert is raised').toMatchObject({ status: 'pending', attempts: 0 });
    // The object's own wake without the key: the row rests.
    await sansCle.alarm();
    const reposee = storage.map.get(ALERTES[0]) as Record<string, unknown>;
    expect(reposee).toMatchObject({ status: 'unsendable_no_config' });
    storage.alarm = null;

    const { envois, binding } = logistique();
    const avecCle = reveil(storage, binding);
    expect(await act(avecCle, O, 'GET', `/ledger?orderId=${O}`), 'the answer is the one it gives today').toEqual(refus);
    expect(storage.map.get(ALERTES[0])).toEqual({ ...reposee, status: 'pending' });
    expect(storage.alarm, 'a wake is taken').not.toBeNull();
    expect(envois).toEqual([]);

    await avecCle.alarm();
    expect(envois).toEqual(['/produce/alerte']);
    expect(storage.map.get(ALERTES[0])).toMatchObject({ status: 'delivered', attempts: 1 });
  });
});
