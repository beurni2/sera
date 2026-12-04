import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LogisticsDO, type LogisticsObjectEnv } from '../worker/logistics-do.js';

/**
 * ═══ THE 30-DAY ERASE, WRITE BY WRITE, ON THE ALARM IT SHARES ═══
 *
 * What a storage double can show and Miniflare cannot: a write refused
 * half-way, the size of every write, and the alarm slot read and set at
 * exact instants. These run the REAL logistics object in Node over the
 * double below — storage is a platform boundary; no app code is stubbed.
 * The clock is frozen (`Date` only), so every instant is exact.
 *
 * ═══ THE DOUBLE'S BOUNDS (it may never exceed them) ═══
 * · get / put / delete / list / getAlarm / setAlarm / deleteAlarm /
 *   transaction with the platform's shapes: one key or many, a Map back from
 *   a many-key get and from list, list in key order with `prefix`, `start`,
 *   `startAfter`, `end` (exclusive) and `limit`, values cloned in and out.
 * · A transaction is all or nothing: a throw inside it leaves the store as
 *   it was. A refusal is an `Error` thrown BEFORE its call writes anything.
 * · It records the keys of every write: one entry per put or delete outside
 *   a transaction, one per transaction. It enforces no limit: the tests
 *   measure the writes against the storage's 128 keys.
 * · It says nothing about time or durability. Its alarm never fires by
 *   itself: a test fires it, emptying the slot first as the platform does.
 */

const T0 = new Date('2026-11-28T08:00:00.000Z');
const NOW = T0.getTime();
const JOUR = 86_400_000;
const REFUS = 'QXREFUS-ecriture-refusee';
const iso = (ms: number): string => new Date(ms).toISOString();

type Op = 'put' | 'delete';

class Coffre {
  map = new Map<string, unknown>();
  alarm: number | null = null;
  ecritures: string[][] = [];
  refuser: (op: Op, cles: readonly string[]) => boolean = () => false;

  private lire(map: Map<string, unknown>, key: string | string[]): unknown {
    if (Array.isArray(key)) {
      const out = new Map<string, unknown>();
      for (const k of key) if (map.has(k)) out.set(k, structuredClone(map.get(k)));
      return out;
    }
    return map.has(key) ? structuredClone(map.get(key)) : undefined;
  }

  private lister(map: Map<string, unknown>, o: { prefix?: string; start?: string; startAfter?: string; end?: string; limit?: number }): Map<string, unknown> {
    const cles = [...map.keys()]
      .filter((k) => k.startsWith(o.prefix ?? '') && (o.start === undefined || k >= o.start) && (o.startAfter === undefined || k > o.startAfter) && (o.end === undefined || k < o.end))
      .sort()
      .slice(0, o.limit ?? Infinity);
    return new Map(cles.map((k) => [k, structuredClone(map.get(k))]));
  }

  private ecrire(map: Map<string, unknown>, op: Op, key: string | string[] | Record<string, unknown>, value?: unknown): string[] {
    const entrees: [string, unknown][] =
      op === 'delete' ? (Array.isArray(key) ? key : [key as string]).map((k) => [k, undefined]) : typeof key === 'string' ? [[key, value]] : Object.entries(key);
    const cles = entrees.map(([k]) => k);
    if (this.refuser(op, cles)) throw new Error(REFUS);
    for (const [k, v] of entrees) {
      if (op === 'delete') map.delete(k);
      else map.set(k, structuredClone(v));
    }
    return cles;
  }

  async get(key: string | string[]): Promise<unknown> {
    return this.lire(this.map, key);
  }
  async list(o: { prefix?: string; start?: string; startAfter?: string; end?: string; limit?: number } = {}): Promise<Map<string, unknown>> {
    return this.lister(this.map, o);
  }
  async put(key: string | Record<string, unknown>, value?: unknown): Promise<void> {
    this.ecritures.push(this.ecrire(this.map, 'put', key, value));
  }
  async delete(key: string | string[]): Promise<boolean | number> {
    const avant = this.map.size;
    this.ecritures.push(this.ecrire(this.map, 'delete', key));
    return Array.isArray(key) ? avant - this.map.size : avant !== this.map.size;
  }
  async transaction<T>(fn: (txn: unknown) => Promise<T>): Promise<T> {
    const copie = new Map(this.map);
    const cles: string[] = [];
    const txn = {
      get: async (key: string | string[]) => this.lire(copie, key),
      list: async (o: { prefix?: string } = {}) => this.lister(copie, o),
      put: async (key: string | Record<string, unknown>, value?: unknown) => {
        cles.push(...this.ecrire(copie, 'put', key, value));
      },
      delete: async (key: string | string[]) => {
        cles.push(...this.ecrire(copie, 'delete', key));
      },
    };
    const r = await fn(txn);
    this.map = copie;
    this.ecritures.push(cles);
    return r;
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

/** Custody behind the binding, unreachable: every call answers 503. */
const custodyInjoignable: LogisticsObjectEnv = {
  CUSTODY: { fetch: async () => Response.json({ ok: false, reason: 'indisponible' }, { status: 503 }) },
  SERA_PRODUCE_SECRET: 'test-produce-essai',
};

type Json = Record<string, unknown>;

class Objet {
  readonly o: LogisticsDO;
  constructor(readonly coffre: Coffre, env: LogisticsObjectEnv = {}) {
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

  async riderEnService(riderId: string): Promise<string> {
    await this.ok('/ops/riders', { riderId, displayName: 'Coursier essai', phoneAlias: riderId });
    await this.ok('/ops/riders/certify', { riderId, certified: true });
    const code = (await this.ok('/ops/rider-code/mint', { riderId }))['code'] as string;
    await this.ok('/rider/ack-privacy', {}, code);
    await this.ok('/rider/shift/start', {}, code);
    return code;
  }

  async faits(orderId: string, colis?: unknown): Promise<void> {
    await this.ok('/intake/funding', { orderId, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: iso(NOW), ...(colis === undefined ? {} : { package: colis }) });
    await this.ok('/intake/readiness', { orderId, ready: true, asOf: iso(NOW), supplierRef: 'fournisseur-essai' });
  }

  /** A course given to `riderId`: her place and voice note in its task. */
  async donnee(riderId: string, orderId: string, n: number, extra: Json = {}): Promise<{ taskId: string; assignmentId: string }> {
    const taskId = (await this.ok('/ops/task', {
      command_id: `t-${orderId}`,
      orderId,
      location: { pin: { lat: 0, lng: 0 }, zone: `zone-essai-${n}`, landmark: `repere-essai-${n}`, directions: `chemin-essai-${n}`, maskedRelay: `relais-essai-${n}` },
      window: { start: iso(NOW), end: iso(NOW + 8 * 3_600_000) },
      repereAudioRef: `media/00000000-0000-4000-8000-${(0xa000 + n).toString(16).padStart(12, '0')}`,
      ...extra,
    }))['taskId'] as string;
    const assignment = (await this.ok('/ops/assign', { command_id: `a-${orderId}`, taskId, riderId }))['assignment'] as Json;
    return { taskId, assignmentId: assignment['assignmentId'] as string };
  }

  /** Custody's word that the course was delivered at `closedAtMs`. */
  async livree(orderId: string, closedAtMs: number): Promise<void> {
    expect((await this.ok('/produce/course-livree', { command_id: `livree-${orderId}`, orderId, at: iso(closedAtMs) }))['status']).toBe('livree');
  }

  /**
   * The same word, saved before the record's thirtieth day: for a course
   * closed longer ago than that, the clock stands 1 ms short of that day for
   * this one request, then comes back to `NOW`. A record saved after that day
   * is saved without her place and voice (the last describe), so this is how
   * a record stored with them comes to be due by the run.
   */
  async livreeALHeure(orderId: string, closedAtMs: number): Promise<void> {
    vi.setSystemTime(Math.min(NOW, closedAtMs + 30 * JOUR - 1));
    try {
      await this.livree(orderId, closedAtMs);
    } finally {
      vi.setSystemTime(NOW);
    }
  }

  async fermee(riderId: string, orderId: string, n: number, closedAtMs: number): Promise<void> {
    await this.faits(orderId);
    await this.donnee(riderId, orderId, n);
    await this.livreeALHeure(orderId, closedAtMs);
  }

  /** The platform fires the alarm: the slot empties, then the handler runs. */
  async sonner(): Promise<void> {
    this.coffre.alarm = null;
    await this.o.alarm();
  }
}

const FICHE = 'course:v1:';
const TROUVEUR = 'course-efface:v1:';
const CHAMPS = ['pin', 'landmark', 'directions', 'maskedRelay'] as const;

/** What of her place and voice a stored record still holds. */
function ceQuiReste(fiche: unknown): string[] {
  const f = fiche as { tasks: [string, { task: { location: Json } }][]; briefs: Record<string, Json> };
  return [
    ...f.tasks.flatMap(([id, q]) => CHAMPS.filter((c) => c in q.task.location).map((c) => `${id}.${c}`)),
    ...Object.entries(f.briefs).flatMap(([id, b]) => ('repereAudioRef' in b ? [`${id}.repereAudioRef`] : [])),
  ];
}
const trouveurs = (c: Coffre): string[] => [...c.map.keys()].filter((k) => k.startsWith(TROUVEUR)).sort();

let ecrits: string[] = [];
const lignes = (): Json[] => ecrits.map((m) => JSON.parse(m) as Json);

beforeEach(() => {
  ecrits = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    ecrits.push(args.map(String).join(' '));
  });
  vi.useFakeTimers({ toFake: ['Date'], now: T0 });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the erase of a record and the removal of what finds it are one write', () => {
  it('a write the storage refuses leaves her place and its finder as they were; the alarm resolves, its road into custody is tried and re-armed as when the write is taken; one line says so, and nothing re-arms for it', async () => {
    const run = async (refuse: boolean) => {
      const coffre = new Coffre();
      const x = new Objet(coffre, custodyInjoignable);
      await x.riderEnService('rider-attente');
      await x.faits('ord-attente');
      await x.donnee('rider-attente', 'ord-attente', 1);
      await x.riderEnService('rider-ferme');
      await x.fermee('rider-ferme', 'ord-ferme', 2, NOW - 31 * JOUR);
      const fiche = coffre.map.get(`${FICHE}ord-ferme`);
      const avant = { fiche: structuredClone(fiche), trouveurs: trouveurs(coffre) };
      expect(ceQuiReste(fiche)).toHaveLength(5);
      expect(avant.trouveurs).toHaveLength(1);
      // Refused at the second half of the write: the finders' removal.
      coffre.refuser = (op, cles) => refuse && op === 'delete' && cles.some((k) => k.startsWith(TROUVEUR));
      ecrits = [];
      await expect(x.sonner()).resolves.toBeUndefined();
      return { coffre, avant, ligne: (coffre.map.get('snap:custody-outbox:v1') as Record<string, Json>)['ord-attente'] };
    };

    const refuse = await run(true);
    expect(refuse.coffre.map.get(`${FICHE}ord-ferme`), 'the record, as it was').toStrictEqual(refuse.avant.fiche);
    expect(trouveurs(refuse.coffre), 'its finder, as it was').toEqual(refuse.avant.trouveurs);
    expect(lignes().filter((l) => l['level'] === 'error')).toEqual([
      { ts: expect.any(String), level: 'error', correlation_id: expect.any(String), service: 'logistics-service', msg: 'course_erase_failed', error: 'Error' },
    ]);
    expect(ecrits.some((l) => l.includes('essai') || l.includes(REFUS)), 'no value of hers, nor the refusal’s message, in any line').toBe(false);

    const pris = await run(false);
    expect(ceQuiReste(pris.coffre.map.get(`${FICHE}ord-ferme`))).toEqual([]);
    expect(trouveurs(pris.coffre)).toEqual([]);

    // The road into custody: tried once in that run either way, and re-armed on today's backoff for one attempt.
    const essai = (l: Json) => ({ attempts: l['attempts'], phase: l['phase'], rest: l['rest'] });
    expect(essai(refuse.ligne)).toEqual({ attempts: 1, phase: 'open', rest: 'none' });
    expect(essai(pris.ligne)).toEqual(essai(refuse.ligne));
    expect(refuse.coffre.alarm, 'the backoff, as the alarm sets it').toBe(NOW + 30_000 * 2 ** 1);
    expect(pris.coffre.alarm).toBe(refuse.coffre.alarm);
  });

  it('with nothing else waiting, a refused write sets no alarm for itself; the next run, with other work, erases', async () => {
    const coffre = new Coffre();
    const x = new Objet(coffre);
    await x.riderEnService('rider-seul');
    await x.fermee('rider-seul', 'ord-seul', 3, NOW - 31 * JOUR);
    coffre.refuser = (op, cles) => op === 'delete' && cles.some((k) => k.startsWith(TROUVEUR));
    await x.sonner();
    expect(ceQuiReste(coffre.map.get(`${FICHE}ord-seul`))).toHaveLength(5);
    expect(coffre.alarm, 'no alarm set for the refused write').toBeNull();

    coffre.refuser = () => false;
    await x.faits('ord-autre');
    await x.donnee('rider-seul', 'ord-autre', 4);
    await x.sonner();
    expect(ceQuiReste(coffre.map.get(`${FICHE}ord-seul`))).toEqual([]);
  });

  it('a course closed while the alarm waits on custody: its road keeps today’s backoff, the sweep sets no wake of its own, and erases in that same run', async () => {
    const coffre = new Coffre();
    let pendant: (() => Promise<void>) | null = null;
    const env: LogisticsObjectEnv = {
      CUSTODY: {
        fetch: async (request: Request) => {
          if (pendant !== null && (await request.clone().text()).includes('"ord-attend"')) {
            const acte = pendant;
            pendant = null;
            await acte();
          }
          return Response.json({ ok: false, reason: 'indisponible' }, { status: 503 });
        },
      },
      SERA_PRODUCE_SECRET: 'test-produce-essai',
    };
    const x = new Objet(coffre, env);
    await x.riderEnService('rider-attend');
    await x.faits('ord-attend');
    await x.donnee('rider-attend', 'ord-attend', 5);
    await x.riderEnService('rider-pendant');
    await x.faits('ord-pendant');
    await x.donnee('rider-pendant', 'ord-pendant', 6);
    // While the run waits on custody for one course, custody's word closes the other: 31 days ago, saved before its thirtieth day.
    pendant = () => x.livreeALHeure('ord-pendant', NOW - 31 * JOUR);
    await x.sonner();

    expect(pendant, 'the close came while the run waited').toBeNull();
    expect(ceQuiReste(coffre.map.get(`${FICHE}ord-pendant`)), 'erased in that same run').toEqual([]);
    expect(coffre.alarm, 'today’s backoff for one attempt').toBe(NOW + 30_000 * 2 ** 1);
    expect(coffre.map.has('course-efface-reveil:v1'), 'no wake of the sweep’s own').toBe(false);
  });

  it('due records go at most 128 / 2 a run, each with its finder in one write of at most 128 keys; the rest go the next run', async () => {
    const coffre = new Coffre();
    const x = new Objet(coffre);
    await x.riderEnService('rider-borne');
    for (let k = 0; k < 70; k++) await x.fermee('rider-borne', `ord-borne-${String(k).padStart(2, '0')}`, 100 + k, NOW - 31 * JOUR);
    expect(trouveurs(coffre)).toHaveLength(70);

    coffre.ecritures = [];
    await x.sonner();
    const reste = [...coffre.map].filter(([k, v]) => k.startsWith(FICHE) && ceQuiReste(v).length > 0).map(([k]) => k);
    expect(reste, 'left for the next run').toHaveLength(70 - 128 / 2);
    expect(trouveurs(coffre)).toHaveLength(70 - 128 / 2);
    const effacement = coffre.ecritures.filter((cles) => cles.some((k) => k.startsWith(TROUVEUR)));
    expect(effacement.map((cles) => cles.length), 'one write: 64 records and their 64 finders').toEqual([128]);
    expect(coffre.ecritures.every((cles) => cles.length <= 128)).toBe(true);
    // More is due: the sweep's wake is set for it, and nothing else holds the slot.
    expect(coffre.alarm).not.toBeNull();

    coffre.ecritures = [];
    await x.sonner();
    expect([...coffre.map].filter(([k, v]) => k.startsWith(FICHE) && ceQuiReste(v).length > 0)).toEqual([]);
    expect(trouveurs(coffre)).toEqual([]);
    expect(coffre.ecritures.every((cles) => cles.length <= 128)).toBe(true);
  });

  it('records stored before the rule: the pass takes at most 128 − 1 a run with its place, moves on from there, and reaches every one — the due erased, the others found', async () => {
    const coffre = new Coffre();
    const x = new Objet(coffre);
    await x.riderEnService('rider-ancien');
    await x.fermee('rider-ancien', 'ord-modele', 1, NOW);
    const modele = coffre.map.get(`${FICHE}ord-modele`) as Json;
    // The book as a release before this rule left it: 300 records, nothing that finds them, no wake.
    const ids = Array.from({ length: 300 }, (_, k) => `ord-ancien-${String(k).padStart(3, '0')}`);
    for (const [k, id] of ids.entries()) coffre.map.set(`${FICHE}${id}`, { ...structuredClone(modele), orderId: id, closedAt: iso(k % 2 === 0 ? NOW - 31 * JOUR : NOW - 10 * JOUR) });
    for (const k of [...coffre.map.keys()]) if (k.startsWith('course-efface')) coffre.map.delete(k);
    coffre.alarm = null;

    // The object starts again over that book.
    const y = new Objet(coffre);
    coffre.ecritures = [];
    expect((await y.appel('/ops/stockage')).status).toBe(200);
    expect(coffre.alarm, 'the pass is set to run now').toBe(NOW);
    for (let run = 0; run < 6 && coffre.alarm !== null; run++) await y.sonner();

    expect(coffre.ecritures.every((cles) => cles.length <= 128), 'every write within 128 keys').toBe(true);
    const pass = coffre.ecritures.filter((cles) => cles.includes('course-efface-reprise:v1'));
    // 301 records (the 300 and the one they were copied from), each holding her place: one key each, and the place it reached.
    expect(pass.map((cles) => cles.length), 'three runs: 127 records and the place, twice, then the last 47').toEqual([128, 128, 48]);
    for (const [k, id] of ids.entries()) {
      const fiche = coffre.map.get(`${FICHE}${id}`);
      if (k % 2 === 0) expect(ceQuiReste(fiche), id).toEqual([]);
      else {
        expect(ceQuiReste(fiche), id).toHaveLength(5);
        expect(trouveurs(coffre).filter((t) => t.endsWith(`:${id}`)), id).toEqual([`${TROUVEUR}${iso(NOW + 20 * JOUR)}:${id}`]);
      }
    }
    expect(coffre.map.get('course-efface-reprise:v1'), 'ended, and when: the next pass is 30 days later').toEqual({ fini: true, le: NOW });
  });
});

/**
 * Four doors set the alarm only when its slot is empty (or, for the
 * rider's own read, not due within the minute). The sweep's own wake is not
 * theirs to respect: with only that wake in the slot they set the alarm as on
 * an empty slot; with any other act's alarm there they leave it, as today.
 */
describe('the sweep’s own wake is no alarm of the others', () => {
  const PROCHE = NOW + 30_000;
  const AUTRE = NOW + 45_000;

  /** An object whose slot holds only the sweep's wake, due in 30 s (a course closed 30 days less 30 s ago). */
  async function reveilSeul(): Promise<Objet> {
    const coffre = new Coffre();
    const x = new Objet(coffre);
    await x.riderEnService('rider-reveil');
    await x.fermee('rider-reveil', 'ord-reveil', 1, PROCHE - 30 * JOUR);
    await x.sonner();
    await x.sonner();
    expect(coffre.alarm, 'the sweep’s wake alone').toBe(PROCHE);
    return x;
  }

  const portes: [string, (x: Objet) => Promise<() => Promise<void>>][] = [
    ['a replayed assign revives the road into custody', async (x) => {
      await x.riderEnService('rider-p1');
      await x.faits('ord-p1');
      const { taskId } = await x.donnee('rider-p1', 'ord-p1', 11);
      await x.sonner();
      return async () => void (await x.ok('/ops/assign', { command_id: 'a-ord-p1', taskId, riderId: 'rider-p1' }));
    }],
    ['the rider’s own read wakes his road into custody', async (x) => {
      const code = await x.riderEnService('rider-p2');
      await x.faits('ord-p2');
      await x.donnee('rider-p2', 'ord-p2', 12);
      await x.sonner();
      return async () => void (await x.ok('/rider/moi', undefined, code));
    }],
    ['a return opens its bag', async (x) => {
      await x.riderEnService('rider-p3');
      await x.faits('ord-p3');
      await x.donnee('rider-p3', 'ord-p3', 13);
      await x.sonner();
      return async () => void expect((await x.ok('/produce/retour-ouvert', { command_id: 'ro-p3', orderId: 'ord-p3', at: iso(NOW) }))['status']).toBe('retour_ouvert');
    }],
    ['an article joins the open bag', async (x) => {
      await x.riderEnService('rider-p4');
      const colis = { packageId: 'col-p4', orderIds: ['ord-p4a', 'ord-p4b'] };
      await x.faits('ord-p4a', colis);
      await x.faits('ord-p4b', colis);
      await x.donnee('rider-p4', 'ord-p4a', 14, { articles: [{ orderId: 'ord-p4a', libelle: 'Article 1' }, { orderId: 'ord-p4b', libelle: 'Article 2' }] });
      expect((await x.ok('/produce/retour-ouvert', { command_id: 'ro-p4a', orderId: 'ord-p4a', at: iso(NOW) }))['status']).toBe('retour_ouvert');
      await x.sonner();
      return async () => void expect((await x.ok('/produce/retour-ouvert', { command_id: 'ro-p4b', orderId: 'ord-p4b', at: iso(NOW) }))['status']).toBe('retour_complete');
    }],
  ];

  for (const [nom, preparer] of portes) {
    it(`${nom}: with only the sweep’s wake in the slot, the alarm is set for now`, async () => {
      const x = await reveilSeul();
      const porte = await preparer(x);
      expect(x.coffre.alarm, 'still only the sweep’s wake').toBe(PROCHE);
      await porte();
      expect(x.coffre.alarm).toBe(NOW);
    });

    it(`${nom}: with another act’s alarm in the slot, it is left as it is`, async () => {
      const x = await reveilSeul();
      const porte = await preparer(x);
      x.coffre.alarm = AUTRE;
      await porte();
      expect(x.coffre.alarm).toBe(AUTRE);
    });
  }

  it('the sweep moves only its own wake: earlier for a record due sooner, never for one due later, and never another act’s alarm', async () => {
    const x = await reveilSeul();
    await x.riderEnService('rider-tot');
    // Each course is given (its assign sets the alarm for now) and that run passes before custody's word closes it.
    const donneePuisRun = async (orderId: string, n: number): Promise<void> => {
      await x.faits(orderId);
      await x.donnee('rider-tot', orderId, n);
      await x.sonner();
    };
    await donneePuisRun('ord-tot', 21);
    expect(x.coffre.alarm, 'the sweep’s wake alone').toBe(PROCHE);
    await x.livree('ord-tot', NOW + 10_000 - 30 * JOUR);
    expect(x.coffre.alarm, 'earlier, for the record due sooner').toBe(NOW + 10_000);
    expect(x.coffre.map.get('course-efface-reveil:v1')).toBe(NOW + 10_000);

    await donneePuisRun('ord-tard', 22);
    expect(x.coffre.alarm).toBe(NOW + 10_000);
    await x.livree('ord-tard', NOW);
    expect(x.coffre.alarm, 'not for a record due later').toBe(NOW + 10_000);

    await donneePuisRun('ord-du', 23);
    x.coffre.alarm = NOW + 3_600_000;
    await x.livreeALHeure('ord-du', NOW - 31 * JOUR);
    expect(x.coffre.alarm, 'another act’s alarm stays, even with a record already due').toBe(NOW + 3_600_000);
  });
});

describe('every save of a closed course’s record keeps the 30-day rule', () => {
  it('a late fact whose save is refused, then the sweep erases the record after day 30: the next save, which still carries that fact, stores none of her place or voice and nothing that finds it', async () => {
    const coffre = new Coffre();
    const retenue = () => {
      let arrive = (): void => undefined;
      let lacher = (): void => undefined;
      const arrivee = new Promise<void>((r) => (arrive = r));
      const lache = new Promise<void>((r) => (lacher = r));
      return { arrive, arrivee, lache, lacher };
    };
    let tenueAlarme: ReturnType<typeof retenue> | null = null;
    let tenueReprise: ReturnType<typeof retenue> | null = null;
    const env: LogisticsObjectEnv = {
      CUSTODY: {
        fetch: async (request: Request) => {
          const url = new URL(request.url);
          if (url.pathname === '/produce/custodian') {
            if (url.searchParams.get('orderId') === 'ord-a-repris' && tenueReprise !== null) {
              const t = tenueReprise;
              tenueReprise = null;
              t.arrive();
              await t.lache;
            }
            // No file at custody: nothing checked, nothing begun.
            return Response.json({ ok: true, open: false });
          }
          if (tenueAlarme !== null && (await request.clone().text()).includes('"ord-a-attente"')) {
            const t = tenueAlarme;
            tenueAlarme = null;
            t.arrive();
            await t.lache;
          }
          return Response.json({ ok: false, reason: 'indisponible' }, { status: 503 });
        },
      },
      SERA_PRODUCE_SECRET: 'test-produce-essai',
    };
    const x = new Objet(coffre, env);
    await x.riderEnService('rider-a-attente');
    await x.faits('ord-a-attente');
    await x.donnee('rider-a-attente', 'ord-a-attente', 41);
    await x.riderEnService('rider-a-ferme');
    await x.fermee('rider-a-ferme', 'ord-a-ferme', 42, NOW);
    const R = `${FICHE}ord-a-ferme`;
    expect(ceQuiReste(coffre.map.get(R))).toHaveLength(5);
    expect(trouveurs(coffre)).toEqual([`${TROUVEUR}${iso(NOW + 30 * JOUR)}:ord-a-ferme`]);
    const code = await x.riderEnService('rider-a-repris');
    await x.faits('ord-a-repris');
    const { assignmentId } = await x.donnee('rider-a-repris', 'ord-a-repris', 43);
    await x.ok('/rider/assignment/ack', { assignmentId }, code);

    // The alarm's run waits on custody; so does the founder's take-back, which saves when custody answers.
    tenueAlarme = retenue();
    const alarme = tenueAlarme;
    const run = x.sonner();
    await alarme.arrivee;
    tenueReprise = retenue();
    const tenue = tenueReprise;
    const reprise = x.appel('/ops/assignment/take-back', { command_id: 'tb-a', assignmentId, custodyNotBegun: true });
    await tenue.arrivee;

    // Meanwhile a late fact lands on the closed record, before day 30, and its save is refused.
    coffre.refuser = (op, cles) => op === 'put' && cles.includes(R);
    const tard = await x.appel('/intake/readiness', { orderId: 'ord-a-ferme', ready: true, asOf: iso(NOW), supplierRef: 'fournisseur-tard' });
    expect(tard).toEqual({ status: 500, json: { ok: false, reason: 'persist_failed' } });
    coffre.refuser = () => false;

    // Day 31: the run goes on, and its sweep erases the stored record and what found it.
    vi.setSystemTime(NOW + 31 * JOUR);
    alarme.lacher();
    await run;
    expect(ceQuiReste(coffre.map.get(R)), 'erased by the sweep').toEqual([]);
    expect(trouveurs(coffre)).toEqual([]);

    // The take-back's save is the next one, and it carries the late fact held since the refusal.
    tenue.lacher();
    expect((await reprise).status).toBe(200);
    const fiche = coffre.map.get(R) as Json;
    expect(fiche['readiness'], 'the late fact, saved').toMatchObject({ supplierRef: 'fournisseur-tard' });
    expect(ceQuiReste(fiche), 'what of her place and voice the record holds after that save').toEqual([]);
    expect(trouveurs(coffre), 'what still finds it').toEqual([]);
  });

  it('control: a late fact on a closed course before day 30 is saved with her place and voice, and its finder is written beside it in that same save', async () => {
    const coffre = new Coffre();
    const x = new Objet(coffre);
    await x.riderEnService('rider-b');
    await x.fermee('rider-b', 'ord-b', 51, NOW - 10 * JOUR);
    const R = `${FICHE}ord-b`;
    const T = `${TROUVEUR}${iso(NOW + 20 * JOUR)}:ord-b`;
    coffre.ecritures = [];
    await x.ok('/intake/readiness', { orderId: 'ord-b', ready: true, asOf: iso(NOW), supplierRef: 'fournisseur-tard' });
    const fiche = coffre.map.get(R) as Json;
    expect(fiche['readiness']).toMatchObject({ supplierRef: 'fournisseur-tard' });
    expect(ceQuiReste(fiche)).toHaveLength(5);
    expect(trouveurs(coffre)).toEqual([T]);
    expect(coffre.ecritures.filter((cles) => cles.includes(R)), 'the record and its finder, in one save').toEqual([expect.arrayContaining([R, T])]);
  });
});

describe('the pass over records runs again 30 days after it last ended', () => {
  const REPRISE = 'course-efface-reprise:v1';

  /** An object whose pass ended at NOW over its one record, erased; nothing due, so its slot holds the next pass. */
  async function passeFinie(): Promise<{ x: Objet; modele: Json }> {
    const coffre = new Coffre();
    const x = new Objet(coffre);
    await x.riderEnService('rider-repasse');
    await x.fermee('rider-repasse', 'ord-repasse', 1, NOW - 31 * JOUR);
    const modele = structuredClone(coffre.map.get(`${FICHE}ord-repasse`)) as Json;
    expect(ceQuiReste(modele)).toHaveLength(5);
    await x.sonner();
    expect(ceQuiReste(coffre.map.get(`${FICHE}ord-repasse`))).toEqual([]);
    expect(coffre.map.get(REPRISE)).toEqual({ fini: true, le: NOW });
    expect(coffre.alarm, 'the next pass, 30 days after this one ended').toBe(NOW + 30 * JOUR);
    return { x, modele };
  }

  /** A record as an older version writes it at its close: her place and voice, nothing that finds it. */
  const ecritParUneAncienneVersion = (x: Objet, modele: Json, orderId: string, closedAtMs: number): Json => {
    const fiche = { ...structuredClone(modele), orderId, closedAt: iso(closedAtMs) };
    x.coffre.map.set(`${FICHE}${orderId}`, fiche);
    return fiche;
  };

  it('records an older version wrote without a finder after the pass ended are reached by the next pass, 30 days on: found if not yet due, erased if due', async () => {
    const { x, modele } = await passeFinie();
    // A release rolled back, then forward: two courses it closed, after the pass had ended.
    ecritParUneAncienneVersion(x, modele, 'ord-v-du', NOW);
    ecritParUneAncienneVersion(x, modele, 'ord-v-trouve', NOW + JOUR);
    expect(trouveurs(x.coffre)).toEqual([]);

    vi.setSystemTime(NOW + 30 * JOUR);
    expect(x.coffre.alarm, 'the wake has come').toBe(Date.now());
    await x.sonner();
    expect(ceQuiReste(x.coffre.map.get(`${FICHE}ord-v-du`)), 'due at its own day 30: erased').toEqual([]);
    expect(ceQuiReste(x.coffre.map.get(`${FICHE}ord-v-trouve`))).toHaveLength(5);
    expect(trouveurs(x.coffre), 'not yet due: found').toEqual([`${TROUVEUR}${iso(NOW + 31 * JOUR)}:ord-v-trouve`]);
    expect(x.coffre.map.get(REPRISE)).toEqual({ fini: true, le: NOW + 30 * JOUR });
    expect(x.coffre.alarm, 'the sooner of its finder and the pass after').toBe(NOW + 31 * JOUR);
  });

  it('control: before 30 days have passed since the pass ended, no pass starts again', async () => {
    const { x, modele } = await passeFinie();
    const fiche = ecritParUneAncienneVersion(x, modele, 'ord-v-avant', NOW);
    vi.setSystemTime(NOW + 30 * JOUR - 1);
    await x.sonner();
    expect(x.coffre.map.get(`${FICHE}ord-v-avant`), 'the record, as written').toStrictEqual(fiche);
    expect(trouveurs(x.coffre)).toEqual([]);
    expect(x.coffre.map.get(REPRISE)).toEqual({ fini: true, le: NOW });
    expect(x.coffre.alarm, 'the wake stays on the next pass').toBe(NOW + 30 * JOUR);
  });
});

describe('records falling due never starve the pass', () => {
  it('a run that erases fewer than 128 / 2 goes on with the pass in a second write of its own: both progress, and each write holds at most 128 keys', async () => {
    const coffre = new Coffre();
    const x = new Objet(coffre);
    await x.riderEnService('rider-faim');
    const dus = ['ord-du-0', 'ord-du-1', 'ord-du-2'];
    for (const [k, id] of dus.entries()) await x.fermee('rider-faim', id, 60 + k, NOW - 31 * JOUR);
    const modele = coffre.map.get(`${FICHE}${dus[0]}`) as Json;
    // Records an older version stored, none found yet, and the pass not yet run over them.
    const anciens = Array.from({ length: 200 }, (_, k) => `ord-ancien-${String(k).padStart(3, '0')}`);
    for (const id of anciens) coffre.map.set(`${FICHE}${id}`, { ...structuredClone(modele), orderId: id, closedAt: iso(NOW - 10 * JOUR) });
    expect(trouveurs(coffre)).toHaveLength(dus.length);
    expect(coffre.map.has('course-efface-reprise:v1')).toBe(false);

    coffre.ecritures = [];
    await x.sonner();
    expect(dus.map((id) => ceQuiReste(coffre.map.get(`${FICHE}${id}`))), 'the due records, erased').toEqual([[], [], []]);
    const trouve = anciens.filter((id) => trouveurs(coffre).some((t) => t.endsWith(`:${id}`)));
    expect(trouve, 'the pass, moved on in the same run').toEqual(anciens.slice(0, 127));
    expect(coffre.map.get('course-efface-reprise:v1')).toEqual({ apres: `${FICHE}${anciens[126]}` });

    const effacement = coffre.ecritures.filter((cles) => cles.some((k) => dus.some((id) => k === `${FICHE}${id}`)));
    expect(effacement, 'the erase: its records and their finders, alone').toEqual([
      expect.arrayContaining([...dus.map((id) => `${FICHE}${id}`), ...trouveursDe(dus)]),
    ]);
    expect(effacement[0]).toHaveLength(2 * dus.length);
    const pass = coffre.ecritures.filter((cles) => cles.includes('course-efface-reprise:v1'));
    expect(pass.map((cles) => cles.length), 'the pass: 127 records and its place, in a write of its own').toEqual([128]);
    expect(coffre.ecritures.every((cles) => cles.length <= 128)).toBe(true);
  });
});

/** The finder keys of these orders, closed 31 days before NOW. */
function trouveursDe(ids: readonly string[]): string[] {
  return ids.map((id) => `${TROUVEUR}${iso(NOW - JOUR)}:${id}`);
}
