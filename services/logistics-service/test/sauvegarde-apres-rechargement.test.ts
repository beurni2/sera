import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LogisticsDO, type LogisticsObjectEnv } from '../worker/logistics-do.js';

/**
 * ═══ A REQUEST THAT WAITED ON CUSTODY WHILE THE OBJECT RELOADED ═══
 *
 * « Reprendre » takes the course back in memory, then waits for custody's
 * word on each article. While it waits, the object serves other requests:
 * one can fail to save, which drops memory, and the next one reloads it from
 * storage. The waiting request now holds a change made on the copy that was
 * dropped. It may not answer « done » for a change that is not stored: it
 * fails by name, storage keeps what it had plus what the later request
 * stored, and the same act again takes the course back.
 *
 * These run the REAL logistics object in Node over the storage double and the
 * custody stand-in below — storage and the custody binding are platform
 * boundaries; no app code is stubbed. The clock is frozen (`Date` only).
 *
 * ═══ THE STORAGE DOUBLE'S BOUNDS (it may never exceed them) ═══
 * · get / put / delete / list / getAlarm / setAlarm / deleteAlarm with the
 *   platform's shapes: one key or many, a Map back from a many-key get and
 *   from list, list in key order with `prefix`, `start`, `startAfter`, `end`
 *   (exclusive) and `limit`, values cloned in and out.
 * · A refusal is an `Error` thrown BEFORE its call writes anything.
 * · It says nothing about time or durability. Its alarm never fires by
 *   itself, and no test here fires it.
 *
 * ═══ THE CUSTODY STAND-IN, CERTIFIED (Execution Contract §3) ═══
 * Against services/custody-service/worker/custody-do.ts and worker/index.ts:
 * · GET /produce/custodian answers as `/custodian` does for a file not yet
 *   opened: `{ ok: true, open: false, packageId: null, currentCustodian: null }`;
 * · the one read a test holds answers that same word only when the test lets
 *   it go, or ends when its request's signal aborts, rejecting with the
 *   signal's reason, as a fetch cut by its signal does; it keeps the request
 *   while it holds it, as a fetch in flight does;
 * · every other call answers the door's own `503 custody_object_unavailable`.
 * It records every call in order. It never decides anything custody decides.
 */

const T0 = new Date('2026-11-28T08:00:00.000Z');
const NOW = T0.getTime();
const iso = (ms: number): string => new Date(ms).toISOString();
const CLE = 'test-produce-essai';
const REFUS = 'QXREFUS-ecriture-refusee';

type Json = Record<string, unknown>;
type Op = 'put' | 'delete';

class Coffre {
  map = new Map<string, unknown>();
  alarm: number | null = null;
  refuser: (op: Op, cles: readonly string[]) => boolean = () => false;

  private lire(key: string | string[]): unknown {
    if (Array.isArray(key)) {
      const out = new Map<string, unknown>();
      for (const k of key) if (this.map.has(k)) out.set(k, structuredClone(this.map.get(k)));
      return out;
    }
    return this.map.has(key) ? structuredClone(this.map.get(key)) : undefined;
  }

  async get(key: string | string[]): Promise<unknown> {
    return this.lire(key);
  }
  async list(o: { prefix?: string; start?: string; startAfter?: string; end?: string; limit?: number } = {}): Promise<Map<string, unknown>> {
    const cles = [...this.map.keys()]
      .filter((k) => k.startsWith(o.prefix ?? '') && (o.start === undefined || k >= o.start) && (o.startAfter === undefined || k > o.startAfter) && (o.end === undefined || k < o.end))
      .sort()
      .slice(0, o.limit ?? Infinity);
    return new Map(cles.map((k) => [k, structuredClone(this.map.get(k))]));
  }
  async put(key: string | Record<string, unknown>, value?: unknown): Promise<void> {
    const entrees: [string, unknown][] = typeof key === 'string' ? [[key, value]] : Object.entries(key);
    if (this.refuser('put', entrees.map(([k]) => k))) throw new Error(REFUS);
    for (const [k, v] of entrees) this.map.set(k, structuredClone(v));
  }
  async delete(key: string | string[]): Promise<boolean | number> {
    const cles = Array.isArray(key) ? key : [key];
    if (this.refuser('delete', cles)) throw new Error(REFUS);
    const n = cles.filter((k) => this.map.delete(k)).length;
    return Array.isArray(key) ? n : n > 0;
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

const etat = (coffre: Coffre): DurableObjectState =>
  ({ storage: coffre, blockConcurrencyWhile: <T>(fn: () => Promise<T>) => fn() }) as unknown as DurableObjectState;

class Custody {
  appels: { method: string; path: string; orderId: string }[] = [];
  private tenue: { arrivee: () => void; lachee: Promise<void> } | null = null;
  private enVol = new Set<Request>();

  /** The next custodian read waits: `arrivee` once it has come in, `lacher` lets it answer. */
  tenir(): { arrivee: Promise<void>; lacher: () => void } {
    let arrivee!: () => void;
    let lacher!: () => void;
    const venue = new Promise<void>((r) => { arrivee = r; });
    const lachee = new Promise<void>((r) => { lacher = r; });
    this.tenue = { arrivee, lachee };
    return { arrivee: venue, lacher };
  }

  readonly fetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    this.appels.push({ method: request.method, path: url.pathname, orderId: url.searchParams.get('orderId') ?? '' });
    if (request.method !== 'GET' || url.pathname !== '/produce/custodian') {
      return Response.json({ ok: false, reason: 'custody_object_unavailable' }, { status: 503 });
    }
    const mot = (): Response => Response.json({ ok: true, open: false, packageId: null, currentCustodian: null });
    const tenue = this.tenue;
    if (tenue === null) return mot();
    this.tenue = null;
    const signal = request.signal;
    this.enVol.add(request);
    return new Promise<Response>((resolve, reject) => {
      signal.addEventListener('abort', () => {
        this.enVol.delete(request);
        reject(signal.reason);
      }, { once: true });
      tenue.arrivee();
      void tenue.lachee.then(() => {
        this.enVol.delete(request);
        resolve(mot());
      });
    });
  };
}

class Objet {
  readonly o: LogisticsDO;
  constructor(coffre: Coffre, env: LogisticsObjectEnv) {
    this.o = new LogisticsDO(etat(coffre), env);
  }

  async appel(path: string, body?: unknown, auth?: string): Promise<{ status: number; json: Json }> {
    const res = await this.o.fetch(new Request(`https://logistics${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', ...(auth === undefined ? {} : { Authorization: `Bearer ${auth}` }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }));
    return { status: res.status, json: (await res.json()) as Json };
  }

  async ok(path: string, body?: unknown, auth?: string): Promise<Json> {
    const r = await this.appel(path, body, auth);
    expect(r.status, `${path} ${JSON.stringify(r.json)}`).toBe(200);
    return r.json;
  }

  async riderEnService(riderId: string): Promise<void> {
    await this.ok('/ops/riders', { riderId, displayName: 'Coursier essai', phoneAlias: riderId });
    await this.ok('/ops/riders/certify', { riderId, certified: true });
    const code = (await this.ok('/ops/rider-code/mint', { riderId }))['code'] as string;
    await this.ok('/rider/ack-privacy', {}, code);
    await this.ok('/rider/shift/start', {}, code);
  }

  /** A course given to `riderId` and not yet accepted on his phone. */
  async offerte(riderId: string, orderId: string): Promise<string> {
    await this.ok('/intake/funding', { orderId, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: iso(NOW) });
    await this.ok('/intake/readiness', { orderId, ready: true, asOf: iso(NOW), supplierRef: 'fournisseur-essai' });
    const taskId = (await this.ok('/ops/task', {
      command_id: `t-${orderId}`,
      orderId,
      location: { pin: { lat: 0, lng: 0 }, zone: 'zone-essai', landmark: 'repere-essai', directions: 'chemin-essai', maskedRelay: 'relais-essai' },
      window: { start: iso(NOW), end: iso(NOW + 8 * 3_600_000) },
      repereAudioRef: 'media/00000000-0000-4000-8000-00000000a001',
    }))['taskId'] as string;
    const assignment = (await this.ok('/ops/assign', { command_id: `a-${orderId}`, taskId, riderId }))['assignment'] as Json;
    return assignment['assignmentId'] as string;
  }

  async tableau(): Promise<{ riders: Json[]; assignments: Json[] }> {
    return (await this.ok('/ops/board'))['board'] as { riders: Json[]; assignments: Json[] };
  }
}

const R = 'rider-recharge-1';
const O = 'ord-recharge-1';
const inscription = (riderId: string): Json => ({ riderId, displayName: 'Coursier essai', phoneAlias: riderId });

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.useFakeTimers({ toFake: ['Date'], now: T0 });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('« Reprendre » waits on custody while another request fails to save and the next one reloads', () => {
  it('it does not answer « done » for a course it never stored: it fails by name, storage keeps the course and the later rider, and « Reprendre » again takes the course back', async () => {
    const coffre = new Coffre();
    const custody = new Custody();
    const env: LogisticsObjectEnv = { CUSTODY: { fetch: custody.fetch }, SERA_PRODUCE_SECRET: CLE };
    const vivant = new Objet(coffre, env);
    await vivant.riderEnService(R);
    const assignmentId = await vivant.offerte(R, O);
    expect((await vivant.tableau()).assignments.map((a) => [a['assignmentId'], a['status']])).toEqual([[assignmentId, 'active_unacknowledged']]);

    const tenue = custody.tenir();
    const reprise = vivant.appel('/ops/assignment/take-back', { command_id: 'cmd-reprendre', assignmentId, custodyNotBegun: true });
    await tenue.arrivee;

    coffre.refuser = (op) => op === 'put';
    expect(await vivant.appel('/ops/riders', inscription('rider-recharge-b')), 'the save refused: memory is dropped').toEqual({ status: 500, json: { ok: false, reason: 'persist_failed' } });
    coffre.refuser = () => false;
    await vivant.ok('/ops/riders', inscription('rider-recharge-c'));

    tenue.lacher();
    const r = await reprise;
    expect(r.status, `« Reprendre » answered ${JSON.stringify(r.json)} for a change made on the dropped copy`).toBeGreaterThanOrEqual(400);
    expect(r.json['ok']).toBe(false);
    expect(typeof r.json['reason'], 'it fails by name').toBe('string');
    expect(r.json['reason'], 'a name of its own, not the catch-all').not.toBe('internal_error');

    // What storage holds, read by an object that was never in the race.
    const stocke = await new Objet(coffre, env).tableau();
    expect(stocke.assignments.map((a) => [a['assignmentId'], a['status']]), 'the course is still offered').toEqual([[assignmentId, 'active_unacknowledged']]);
    expect(stocke.riders.map((x) => x['riderId']), 'the later request\'s rider is kept, the refused one is not').toEqual([R, 'rider-recharge-c']);

    expect(await vivant.appel('/ops/assignment/take-back', { command_id: 'cmd-reprendre-2', assignmentId, custodyNotBegun: true })).toMatchObject({
      status: 200,
      json: { ok: true, duplicate: false, assignment: { assignmentId, status: 'taken_back_by_dispatch' } },
    });
    expect((await new Objet(coffre, env).tableau()).assignments, 'once taken back again, nothing is offered').toEqual([]);
  });
});
