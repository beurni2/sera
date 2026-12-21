import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LogisticsDO, type LogisticsObjectEnv } from '../worker/logistics-do.js';

/**
 * ═══ EVERY CALL INTO CUSTODY IS BOUNDED: IN TIME, AND IN NUMBER PER ALARM RUN ═══
 *
 * 1. Every write logistics sends to custody's produce door carries the reads'
 *    own time limit (`CUSTODY_READ_TIMEOUT_MS`, 4 s): the founder's and the
 *    funding door's seven writes — a cancelled pickup check (two doors), the
 *    buyer's code unlocked, a parcel declared lost, and the three roads home of
 *    « Renvoyer au vendeur ». A custody that never answers ends the write at
 *    the limit, and the door answers the unreachable answer it already has —
 *    no new word. A retry sends the same command id, so custody replays it.
 * 2. One alarm run makes at most 30 calls into custody, as one board read
 *    does (`CUSTODY_CALLS_PER_BOARD`: the platform's 32 invocations per
 *    request, minus the Worker's own, minus one spare): the road into custody
 *    first, then the keys of the bags going home, in the same count. A run
 *    cut short sets the alarm again, and the next run starts where the last
 *    one stopped, so every waiting row is tried.
 *
 * These run the REAL logistics object in Node over the storage double and
 * the custody stand-in below — storage and the custody binding are platform
 * boundaries; no app code is stubbed. The clock is frozen (`Date` only).
 *
 * ═══ THE TIME LIMIT, SCALED (its bounds) ═══
 * `AbortSignal.timeout` keeps the platform's own timer and signal, at one
 * hundredth of the limit asked (4 s → 40 ms), and records the limit each
 * signal was asked for. It proves which limit a write carried and that its
 * end is the door's unreachable answer; it says nothing about the
 * platform's timer accuracy.
 *
 * ═══ THE STORAGE DOUBLE'S BOUNDS (it may never exceed them) ═══
 * · get / put / delete / list / getAlarm / setAlarm / deleteAlarm with the
 *   platform's shapes: one key or many, a Map back from a many-key get and
 *   from list, list in key order with `prefix`, `start`, `startAfter`, `end`
 *   (exclusive) and `limit`, values cloned in and out.
 * · It refuses nothing, and says nothing about time or durability. Its alarm
 *   never fires by itself: a test fires it, emptying the slot first as the
 *   platform does.
 *
 * ═══ THE CUSTODY STAND-IN, CERTIFIED (Execution Contract §3) ═══
 * Against services/custody-service/worker/custody-do.ts and worker/index.ts:
 * · GET /produce/custodian answers as `/custodian` does: an unopened file
 *   `{ ok, open: false, packageId: null, currentCustodian: null }`; an open
 *   one `{ ok, open: true, packageId, currentCustodian, pickupVerifiedBy,
 *   custodyBegun, controleRamassage }` — checked at the stall and not sealed
 *   (no custodian yet, the checking rider named, not begun), or sealed (the
 *   courier holds it, begun);
 * · POST /produce/order/open answers `{ ok, status: 'open', chain }`, and
 *   /produce/secrets/arm `{ ok, status: 'armed', kind }`;
 * · down, every write answers the door's own `503 custody_object_unavailable`;
 * · the one write path a test holds never answers: it ends only when its
 *   request's signal aborts, rejecting with the signal's reason, as a fetch
 *   cut by its signal does. It keeps the request while it holds it, as a
 *   fetch in flight does — the request is what carries the limit's signal to
 *   it, and a request no one keeps can be collected before its signal fires.
 * It records every call in order. It never decides anything custody decides.
 */

const T0 = new Date('2026-11-28T08:00:00.000Z');
const NOW = T0.getTime();
const iso = (ms: number): string => new Date(ms).toISOString();
const CLE = 'test-produce-essai';
const LIMITE_MS = 4_000;
const ECHELLE = 100;
/** Well past a scaled limit, well short of a real one. */
const ATTENTE_MS = 2_000;
const BUDGET = 30;
const SNAP_CUSTODY_OUTBOX = 'snap:custody-outbox:v1';

type Json = Record<string, unknown>;
type EtatColis = 'ferme' | 'verifie' | 'scelle';

class Coffre {
  map = new Map<string, unknown>();
  alarm: number | null = null;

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
    for (const [k, v] of entrees) this.map.set(k, structuredClone(v));
  }
  async delete(key: string | string[]): Promise<boolean | number> {
    const cles = Array.isArray(key) ? key : [key];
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

/** The limit each scaled signal was asked for, by the reason it aborts with. */
const limiteDe = new Map<unknown, number>();

class Custody {
  etats = new Map<string, { etat: EtatColis; riderId: string }>();
  appels: { method: string; path: string; orderId: string; commandId?: string }[] = [];
  enPanne = false;
  retenu: string | null = null;
  coupes: { path: string; orderId: string; commandId?: string; limite: number | undefined }[] = [];
  private enVol = new Set<Request>();

  dire(orderId: string, e: EtatColis, riderId: string): void {
    this.etats.set(orderId, { etat: e, riderId });
  }

  private custodian(orderId: string): Json {
    const lu = this.etats.get(orderId);
    if (lu === undefined || lu.etat === 'ferme') return { ok: true, open: false, packageId: null, currentCustodian: null };
    const scelle = lu.etat === 'scelle';
    return {
      ok: true, open: true, packageId: `pkg-${orderId}`,
      currentCustodian: scelle ? `courier:${lu.riderId}` : null,
      pickupVerifiedBy: lu.riderId, custodyBegun: scelle, controleRamassage: null,
    };
  }

  readonly fetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const path = url.pathname;
    if (request.method === 'GET' && path === '/produce/custodian') {
      const orderId = url.searchParams.get('orderId') ?? '';
      this.appels.push({ method: 'GET', path, orderId });
      return Response.json(this.custodian(orderId));
    }
    const body = (await request.json().catch(() => null)) as Json | null;
    const orderId = String(body?.['orderId'] ?? '');
    const commandId = typeof body?.['command_id'] === 'string' ? body['command_id'] : undefined;
    this.appels.push({ method: request.method, path, orderId, ...(commandId === undefined ? {} : { commandId }) });
    if (path === this.retenu) {
      const signal = request.signal;
      this.enVol.add(request);
      return new Promise<Response>((_, reject) => {
        const fin = (): void => {
          this.enVol.delete(request);
          this.coupes.push({ path, orderId, ...(commandId === undefined ? {} : { commandId }), limite: limiteDe.get(signal.reason) });
          reject(signal.reason);
        };
        if (signal.aborted) fin();
        else signal.addEventListener('abort', fin, { once: true });
      });
    }
    if (this.enPanne) return Response.json({ ok: false, reason: 'custody_object_unavailable' }, { status: 503 });
    if (path === '/produce/order/open') {
      return Response.json({
        ok: true, status: 'open',
        chain: { order_id: orderId, task_id: body?.['taskId'], package_id: body?.['packageId'], correlation_id: body?.['correlationId'], supplierId: body?.['supplierId'], paymentMode: body?.['paymentMode'] },
      });
    }
    if (path === '/produce/secrets/arm') return Response.json({ ok: true, status: 'armed', kind: body?.['kind'] });
    return Response.json({ ok: false, reason: 'custody_object_unavailable' }, { status: 503 });
  };
}

class Objet {
  readonly o: LogisticsDO;
  constructor(readonly coffre: Coffre, env: LogisticsObjectEnv) {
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

  /** A course given to `riderId` and accepted on his phone. */
  async acceptee(riderId: string, orderId: string, n: number, extra: Json = {}): Promise<{ taskId: string; assignmentId: string }> {
    const code = await this.riderEnService(riderId);
    for (const id of (extra['articles'] as { orderId: string }[] | undefined)?.map((a) => a.orderId) ?? [orderId]) {
      await this.faits(id, extra['articles'] === undefined ? undefined : { packageId: `col-${orderId}`, orderIds: (extra['articles'] as { orderId: string }[]).map((a) => a.orderId) });
    }
    const course = await this.donnee(riderId, orderId, n, extra);
    await this.ok('/rider/assignment/ack', { assignmentId: course.assignmentId }, code);
    return course;
  }

  /** Custody's word that the buyer was absent: a next passage to fix, or the way home. */
  async reprogrammee(orderId: string, taskId: string): Promise<void> {
    const outcome = { taskId, orderId, family: 'reschedule', reasonCode: 'honest_absence', humanReasonRef: 'reason.honest_absence', faultClass: 'buyer', attempt: { number: 2, at: iso(NOW) } };
    expect((await this.ok('/produce/reprogrammation', { command_id: `w-${orderId}`, orderId, at: iso(NOW), outcome }))['status']).toBe('enregistre');
  }

  /** The platform fires the alarm: the slot empties, then the handler runs. */
  async sonner(): Promise<void> {
    this.coffre.alarm = null;
    await this.o.alarm();
  }
}

function monde(): { coffre: Coffre; custody: Custody; o: Objet } {
  const coffre = new Coffre();
  const custody = new Custody();
  return { coffre, custody, o: new Objet(coffre, { CUSTODY: { fetch: custody.fetch }, SERA_PRODUCE_SECRET: CLE }) };
}

/** The door's answer, or « no answer » once `ATTENTE_MS` has passed. */
async function aTemps<T>(envoi: Promise<T>): Promise<T | 'pas de réponse'> {
  envoi.catch(() => undefined);
  let minuteur: ReturnType<typeof setTimeout> | undefined;
  const delai = new Promise<'pas de réponse'>((r) => { minuteur = setTimeout(() => r('pas de réponse'), ATTENTE_MS); });
  try {
    return await Promise.race([envoi, delai]);
  } finally {
    clearTimeout(minuteur);
  }
}

const INJOIGNABLE = { status: 503, json: { ok: false, reason: 'custody_unreachable' } };
const INVERIFIABLE = { status: 503, json: { ok: false, reason: 'custody_unverifiable' } };

/**
 * The act twice, custody holding the write each time: custody is asked under
 * the act's own command, each try ends at the limit with the door's own
 * answer, and both tries name the same command.
 */
async function deuxFoisAuxLimites(m: ReturnType<typeof monde>, chemin: string, acte: () => Promise<{ status: number; json: Json }>, attendu: { status: number; json: Json }, commande: string): Promise<void> {
  m.custody.retenu = chemin;
  const premier = await aTemps(acte());
  expect(m.custody.appels.filter((a) => a.path === chemin), 'custody is asked, under the act\'s own command').toEqual([expect.objectContaining({ path: chemin, commandId: commande })]);
  expect(premier, 'the first try').toEqual(attendu);
  expect(await aTemps(acte()), 'the retry').toEqual(attendu);
  expect(m.custody.coupes, 'each write ended at the reads\' own limit, under the same command').toEqual([
    expect.objectContaining({ path: chemin, commandId: commande, limite: LIMITE_MS }),
    expect.objectContaining({ path: chemin, commandId: commande, limite: LIMITE_MS }),
  ]);
}

beforeEach(() => {
  limiteDe.clear();
  const vraie = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
    const signal = vraie(Math.max(1, Math.round(ms / ECHELLE)));
    signal.addEventListener('abort', () => limiteDe.set(signal.reason, ms), { once: true });
    return signal;
  });
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.useFakeTimers({ toFake: ['Date'], now: T0 });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('every write logistics sends to custody ends at the reads\' own time limit', () => {
  it('control — the alarm\'s open already carries it: held, it ends at 4 s and the row waits for its next try', async () => {
    const m = monde();
    await m.o.riderEnService('rider-limite-0');
    await m.o.faits('ord-limite-0');
    await m.o.donnee('rider-limite-0', 'ord-limite-0', 0);
    m.custody.retenu = '/produce/order/open';
    expect(await aTemps(m.o.sonner()), 'the run ends').toBeUndefined();
    expect(m.custody.coupes).toEqual([{ path: '/produce/order/open', orderId: 'ord-limite-0', limite: LIMITE_MS }]);
    expect((m.coffre.map.get(SNAP_CUSTODY_OUTBOX) as Record<string, Json>)['ord-limite-0']).toMatchObject({ phase: 'open', attempts: 1 });
  });

  it('Shop+ cancels after the stall\'s accepted check, before the seal: the check\'s cancel ends at the limit, « custody unverifiable »', async () => {
    const m = monde();
    const O = 'ord-limite-1';
    await m.o.acceptee('rider-limite-1', O, 1);
    m.custody.dire(O, 'verifie', 'rider-limite-1');
    await deuxFoisAuxLimites(m, '/produce/pickup/annuler',
      () => m.o.appel('/intake/funding', { orderId: O, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: iso(NOW + 1_000) }),
      INVERIFIABLE, `annulation-${O}`);
  });

  it('« Le coursier ne revient pas »: the check\'s cancel ends at the limit, « custody unreachable »', async () => {
    const m = monde();
    const O = 'ord-limite-2';
    await m.o.acceptee('rider-limite-2', O, 2);
    m.custody.dire(O, 'verifie', 'rider-limite-2');
    await deuxFoisAuxLimites(m, '/produce/pickup/annuler',
      () => m.o.appel('/ops/course/coursier-absent', { command_id: 'cmd-absent', orderId: O }),
      INJOIGNABLE, 'absent-cmd-absent');
  });

  it('the buyer\'s code unlocked from the console: the unlock ends at the limit, « custody unreachable »', async () => {
    const m = monde();
    const O = 'ord-limite-3';
    await m.o.acceptee('rider-limite-3', O, 3);
    await deuxFoisAuxLimites(m, '/produce/drop-code/unlock',
      () => m.o.appel('/ops/remise/debloquer', { command_id: 'cmd-debloque', orderId: O }),
      INJOIGNABLE, 'debloque-cmd-debloque');
  });

  it('a parcel declared lost on the road: the declaration ends at the limit, « custody unreachable »', async () => {
    const m = monde();
    const O = 'ord-limite-4';
    await m.o.acceptee('rider-limite-4', O, 4);
    m.custody.dire(O, 'scelle', 'rider-limite-4');
    await deuxFoisAuxLimites(m, '/produce/colis/perdu',
      () => m.o.appel('/ops/colis/perdu', { command_id: 'cmd-perdu', orderId: O, montants: [{ orderId: O, amount: 10_000 }] }),
      INJOIGNABLE, 'perdu-cmd-perdu');
  });

  it('« Renvoyer au vendeur », a cancelled order\'s sealed parcel: its way home ends at the limit, « custody unreachable »', async () => {
    const m = monde();
    const O = 'ord-limite-5';
    await m.o.acceptee('rider-limite-5', O, 5);
    m.custody.dire(O, 'scelle', 'rider-limite-5');
    expect((await m.o.appel('/intake/funding', { orderId: O, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: iso(NOW + 1_000) })).json).toEqual({ ok: true, orderId: O, applied: true });
    await deuxFoisAuxLimites(m, '/produce/return/annulee',
      () => m.o.appel('/ops/retour/decider', { command_id: 'cmd-rd', orderId: O }),
      INJOIGNABLE, 'retour-decide-cmd-rd');
  });

  it('« Renvoyer au vendeur », a package the buyer was absent for: its way home ends at the limit, « custody unreachable »', async () => {
    const m = monde();
    const [A, B] = ['ord-limite-6a', 'ord-limite-6b'];
    const { taskId } = await m.o.acceptee('rider-limite-6', A, 6, { articles: [{ orderId: A, libelle: 'Article 1' }, { orderId: B, libelle: 'Article 2' }] });
    await m.o.reprogrammee(A, taskId);
    m.custody.dire(A, 'scelle', 'rider-limite-6');
    m.custody.dire(B, 'scelle', 'rider-limite-6');
    await deuxFoisAuxLimites(m, '/produce/return/apply',
      () => m.o.appel('/ops/retour/decider', { command_id: 'cmd-rd', orderId: A }),
      INJOIGNABLE, 'retour-decide-cmd-rd');
  });

  it('« Renvoyer au vendeur », one order the buyer was absent for: its way home ends at the limit, « custody unreachable »', async () => {
    const m = monde();
    const O = 'ord-limite-7';
    const { taskId } = await m.o.acceptee('rider-limite-7', O, 7);
    await m.o.reprogrammee(O, taskId);
    await deuxFoisAuxLimites(m, '/produce/return/apply',
      () => m.o.appel('/ops/retour/decider', { command_id: 'cmd-rd', orderId: O }),
      INJOIGNABLE, 'retour-decide-cmd-rd');
  });
});

describe('one alarm run makes at most 30 calls into custody', () => {
  /** Forty courses given, each with its road into custody waiting to open. */
  async function quarante(m: ReturnType<typeof monde>): Promise<string[]> {
    const ordres: string[] = [];
    for (let n = 0; n < 40; n += 1) {
      const O = `ord-budget-${String(n).padStart(2, '0')}`;
      const riderId = `rider-budget-${String(n).padStart(2, '0')}`;
      await m.o.riderEnService(riderId);
      await m.o.faits(O);
      await m.o.donnee(riderId, O, n);
      ordres.push(O);
    }
    const lignes = m.coffre.map.get(SNAP_CUSTODY_OUTBOX) as Record<string, Json>;
    expect(Object.values(lignes).filter((l) => l['phase'] === 'open')).toHaveLength(40);
    return ordres;
  }
  /** Every call into custody the run made, reads and writes alike: the platform counts them all. */
  const duRun = (m: ReturnType<typeof monde>) => [...m.custody.appels];
  /** `n` courses whose road into custody is done, each with its bag going home (custody opened the return). */
  async function sacsOuverts(m: ReturnType<typeof monde>, n: number): Promise<string[]> {
    const ordres: string[] = [];
    for (let i = 0; i < n; i += 1) {
      const O = `ord-sac-${String(i).padStart(2, '0')}`;
      const riderId = `rider-sac-${String(i).padStart(2, '0')}`;
      await m.o.riderEnService(riderId);
      await m.o.faits(O);
      await m.o.donnee(riderId, O, 100 + i);
      ordres.push(O);
    }
    const enRoute = (): boolean => Object.values(m.coffre.map.get(SNAP_CUSTODY_OUTBOX) as Record<string, Json>).some((l) => l['phase'] !== 'done');
    for (let run = 0; run < 10 && enRoute(); run += 1) await m.o.sonner();
    expect(enRoute(), 'every road into custody is done').toBe(false);
    for (const O of ordres) {
      expect((await m.o.ok('/produce/retour-ouvert', { command_id: `ro-${O}`, orderId: O, at: iso(NOW) }))['status']).toBe('retour_ouvert');
    }
    return ordres;
  }

  it('custody down: a run tries at most 30 rows and sets the alarm again; the next run starts at another row, and two runs try every row', async () => {
    const m = monde();
    const ordres = await quarante(m);
    m.custody.enPanne = true;

    m.custody.appels = [];
    await m.o.sonner();
    const premier = duRun(m);
    expect(premier.length, 'calls into custody in one run').toBeLessThanOrEqual(BUDGET);
    expect(m.coffre.alarm, 'rows still wait: the alarm is set again').not.toBeNull();

    m.custody.appels = [];
    await m.o.sonner();
    const second = duRun(m);
    expect(second.length, 'calls into custody in the next run').toBeLessThanOrEqual(BUDGET);
    expect(second[0]?.orderId, 'the next run starts at another row').not.toBe(premier[0]?.orderId);
    expect(new Set([...premier, ...second].map((a) => a.orderId)), 'over two runs, every row is tried').toEqual(new Set(ordres));
  });

  it('custody answering: no run makes more than 30 calls, the alarm is set again while rows wait, and every row is opened and armed once', async () => {
    const m = monde();
    const ordres = await quarante(m);
    const parRun: number[] = [];
    const tous: { path: string; orderId: string }[] = [];
    for (let run = 0; run < 8; run += 1) {
      m.custody.appels = [];
      await m.o.sonner();
      parRun.push(duRun(m).length);
      tous.push(...duRun(m));
      const lignes = m.coffre.map.get(SNAP_CUSTODY_OUTBOX) as Record<string, Json>;
      if (Object.values(lignes).every((l) => l['phase'] === 'done')) break;
      expect(m.coffre.alarm, `run ${run + 1} left rows waiting: the alarm is set again`).not.toBeNull();
      expect(m.coffre.alarm!, 'no later than a first retry').toBeLessThanOrEqual(NOW + 60_000);
    }
    expect(Math.max(...parRun), `calls into custody per run: ${parRun.join(', ')}`).toBeLessThanOrEqual(BUDGET);
    const lignes = m.coffre.map.get(SNAP_CUSTODY_OUTBOX) as Record<string, Json>;
    expect(ordres.filter((O) => lignes[O]?.['phase'] !== 'done'), 'every row reached custody').toEqual([]);
    for (const O of ordres) {
      expect(tous.filter((a) => a.orderId === O).map((a) => a.path), `${O}: opened once, then armed once`).toEqual(['/produce/order/open', '/produce/secrets/arm']);
    }
  });

  it('custody answering, ten bags going home and ten new courses: the keys home count in the same 30, and every key is armed once', async () => {
    const m = monde();
    const sacs = await sacsOuverts(m, 10);
    const nouvelles: string[] = [];
    for (let n = 0; n < 10; n += 1) {
      const O = `ord-budget-${String(n).padStart(2, '0')}`;
      const riderId = `rider-budget-${String(n).padStart(2, '0')}`;
      await m.o.riderEnService(riderId);
      await m.o.faits(O);
      await m.o.donnee(riderId, O, n);
      nouvelles.push(O);
    }
    const parRun: number[] = [];
    const tous: { path: string; orderId: string; commandId?: string }[] = [];
    for (let run = 0; run < 4; run += 1) {
      m.custody.appels = [];
      await m.o.sonner();
      parRun.push(duRun(m).length);
      tous.push(...duRun(m));
      if (run === 0) expect(m.coffre.alarm, 'bags still wait: the alarm is set again').not.toBeNull();
    }
    expect(Math.max(...parRun), `calls into custody per run: ${parRun.join(', ')}`).toBeLessThanOrEqual(BUDGET);
    for (const O of nouvelles) {
      expect(tous.filter((a) => a.orderId === O).map((a) => a.path), `${O}: opened once, then armed once`).toEqual(['/produce/order/open', '/produce/secrets/arm']);
    }
    for (const O of sacs) {
      expect(tous.filter((a) => a.orderId === O).map((a) => a.commandId?.split('-').slice(0, 3).join('-')), `${O}: the rider's key home, then the seller's, once each`).toEqual(['arm-retour-rider', 'arm-retour-seller']);
    }
  });

  it('custody down, forty bags going home: a run makes at most 30 calls and sets the alarm again; the next run starts at another bag, and two runs try every bag', async () => {
    const m = monde();
    const sacs = await sacsOuverts(m, 40);
    m.custody.enPanne = true;

    m.custody.appels = [];
    await m.o.sonner();
    const premier = duRun(m);
    expect(premier.length, 'calls into custody in one run').toBeLessThanOrEqual(BUDGET);
    expect(m.coffre.alarm, 'bags still wait: the alarm is set again').not.toBeNull();

    m.custody.appels = [];
    await m.o.sonner();
    const second = duRun(m);
    expect(second.length, 'calls into custody in the next run').toBeLessThanOrEqual(BUDGET);
    expect(second[0]?.orderId, 'the next run starts at another bag').not.toBe(premier[0]?.orderId);
    expect(new Set([...premier, ...second].map((a) => a.orderId)), 'over two runs, every bag is tried').toEqual(new Set(sacs));
  });
});
