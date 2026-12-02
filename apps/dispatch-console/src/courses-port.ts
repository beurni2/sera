import { boardCourses, codesBloquesRows, type CodesBloques, type CourseRow, type Verrou } from './courses';
import { aReprogrammerRows, enDeuxiemePassageRows, renvoiColisOf, type DeuxiemePassageRow, type RenvoiColis, type ReprogRow } from './reprogrammation';
import { logisticsBase, type OpsAnswer } from './rider-codes-port';

/**
 * ═══ PURGE-ESSAI · the courses desk's wire ═══
 *
 * The second live port in this console, and it deliberately reuses the first
 * one's grammar: the SAME `OpsAnswer` taxonomy (`ok` · `bad_key` · `refused` ·
 * `unreachable`), the SAME in-memory ops key, the SAME bounded request. A
 * refusal and an unreachable service are never merged — one means « it
 * happened and the answer was no », the other « it did not happen », and a
 * destructive desk that confused them would report a removal that never ran.
 *
 * THERE IS NO « RETIRER TOUT » CALL HERE, and there must not be. The server
 * has one door and it takes ONE order; the sweep is a loop in the screen over
 * the rows the founder can see. A single request that empties a board is one
 * fat finger away from erasing a live one.
 */

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

/** What the retire door answered, for the ONE order it was asked about. */
import { manifesteRows, type ManifesteRow, type NextOwner } from './manifeste';

export type RetraitStatus = 'retire' | 'inconnu';

/** REPROGRAMMATION-1 — the next passage, two ISO instants. */
export interface FenetrePassage {
  readonly start: string;
  readonly end: string;
}

export interface CoursesPort {
  board(): Promise<OpsAnswer<readonly CourseRow[]>>;
  /** `inconnu` is a SUCCESS: the board no longer holds that order, which is
   *  what the founder asked for. A re-run of the sweep converges.
   *  COLIS-2 — `colisEntier` asks for the whole package a rider carries; the
   *  door takes ONE article otherwise. */
  retirer(orderId: string, colisEntier?: boolean): Promise<OpsAnswer<RetraitStatus>>;
  /**
   * REPRENDRE-1 — take a live course back by its assignment: the order
   * returns to « à préparer », to be given again. `custodyNotBegun` is the
   * founder's own answer to « does the rider already have the parcel? » and
   * has no default; the desk sets it at the one button that answers « Non ».
   * A 200 that does not name the taken-back status is reported as a refusal.
   */
  reprendre(assignmentId: string, custodyNotBegun: boolean): Promise<OpsAnswer<{ readonly status: 'taken_back_by_dispatch' }>>;
  /** REPROGRAMMATION-1 — the courses custody sent back for a next passage,
   *  off the SAME board read the courses desk uses. */
  reprogrammations(): Promise<OpsAnswer<readonly ReprogRow[]>>;
  /** Fix the next passage: the door opens the follow-up task and moves the
   *  live course onto it. The follow-up's id comes home so the desk can say
   *  the fix is REAL — a 200 that names no task is reported as a refusal.
   *  The command id is the DESK's (one per attempt, reused on a retry of the
   *  same window), so the door's replay ledger answers a retried tap. */
  reprogrammer(orderId: string, fenetre: FenetrePassage, commandId: string): Promise<OpsAnswer<{ readonly taskId: string }>>;
  /** REPROGRAMMATION-2 — the live courses already on their follow-up task,
   *  off the same board read. */
  deuxiemesPassages(): Promise<OpsAnswer<readonly DeuxiemePassageRow[]>>;
  /** Send a rescheduled package home. The door relays to custody FIRST and
   *  answers only on custody's word; the instant it answers is custody's.
   *  A 200 that names no instant is reported as a refusal — the rider's phone
   *  would not have turned, and the desk must not say it did. On a package
   *  the answer also says what became of each article (`colis`). */
  renvoyer(orderId: string, commandId: string): Promise<OpsAnswer<{ readonly decideAt: string; readonly colis?: RenvoiColis }>>;
  /**
   * MANIFESTE-1 — the riders' manifests off the board (SE3.1) and the
   * pending end-shift exceptions (SE3.2), one read.
   */
  manifestes(): Promise<OpsAnswer<readonly ManifesteRow[]>>;
  /**
   * SE3.2 — authorize a carrying rider's end of shift, naming the package's
   * next owner. A 200 that names no status is reported as a refusal
   * (`reponse_sans_statut`), the desk's own law.
   */
  autoriserFinDeService(riderId: string, nextOwner: NextOwner, commandId: string): Promise<OpsAnswer<{ readonly status: string; readonly packageIds: readonly string[] }>>;
  /** The live courses whose buyer's code locked after five wrong tries, off
   *  the same board read, and whether that list may be partial. */
  codesBloques(): Promise<OpsAnswer<CodesBloques>>;
  /** Unlock the buyer's code on every article of the order's live course —
   *  or, named, the pickup check or the return handover (PORTE-TABLEAU-1).
   *  A 200 that names neither status is reported as a refusal. */
  debloquer(orderId: string, commandId: string, lock?: Verrou): Promise<OpsAnswer<{ readonly status: 'debloque' | 'pas_bloque' }>>;
}

const TIMEOUT_MS = 15_000;

async function within(fetchFn: FetchFn, url: string, init: RequestInit, ms: number): Promise<Response | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function readReason(body: unknown): string {
  if (body === null || typeof body !== 'object') return 'unknown';
  const reason = (body as Record<string, unknown>)['reason'];
  return typeof reason === 'string' && reason !== '' ? reason : 'unknown';
}

/** A locally-minted command id: required by every ops door, and never reused
 *  across taps so a retried removal is a fresh, honest act. */
function commandId(orderId: string): string {
  return `cmd-console-retirer-${orderId}-${crypto.randomUUID()}`;
}

/** The take-back door ignores the id (it answers by state); a fresh one per tap keeps every act honest. */
function repriseCommandId(assignmentId: string): string {
  return `cmd-console-reprendre-${assignmentId}-${crypto.randomUUID()}`;
}

/** The reprogram door's own id, minted by the DESK once per attempt: a retry
 *  of the same window rides the same id (the door replays the fix it made),
 *  a changed window is a new act. */
export function reprogCommandId(orderId: string): string {
  return `cmd-console-reprog-${orderId}-${crypto.randomUUID()}`;
}

function taskIdOf(body: unknown): { taskId: string } | null {
  const taskId = body !== null && typeof body === 'object' ? (body as Record<string, unknown>)['taskId'] : null;
  return typeof taskId === 'string' && taskId !== '' ? { taskId } : null;
}

/** The decider door's own id, minted once per order on the desk and reused
 *  on a retry: logistics answers `deja_decide` by state, and custody replays
 *  the relayed command by this id if logistics' own write was lost. */
export function renvoiCommandId(orderId: string): string {
  return `cmd-console-renvoi-${orderId}-${crypto.randomUUID()}`;
}

/** SE3.2 — the end-of-service authorization's id, minted ONCE per request
 *  on the desk and reused on a retry (the door replays by id). */
export function finServiceCommandId(riderId: string): string {
  return `cmd-console-fin-service-${riderId}-${crypto.randomUUID()}`;
}

/** The unlock's id, minted ONCE per attempt on the desk and reused on a
 *  retry: every article already unlocked replays its answer by it. */
export function remiseCommandId(orderId: string): string {
  return `cmd-console-debloque-${orderId}-${crypto.randomUUID()}`;
}

function remiseStatusOf(body: unknown): { readonly status: 'debloque' | 'pas_bloque' } | null {
  const status = body !== null && typeof body === 'object' ? (body as Record<string, unknown>)['status'] : null;
  return status === 'debloque' || status === 'pas_bloque' ? { status } : null;
}

function decideAtOf(body: unknown): { decideAt: string; colis?: RenvoiColis } | null {
  const decideAt = body !== null && typeof body === 'object' ? (body as Record<string, unknown>)['decideAt'] : null;
  if (typeof decideAt !== 'string' || decideAt === '') return null;
  const colis = renvoiColisOf(body);
  return colis === null ? { decideAt } : { decideAt, colis };
}

function repriseOf(body: unknown): { readonly status: 'taken_back_by_dispatch' } | null {
  const assignment = body !== null && typeof body === 'object' ? (body as Record<string, unknown>)['assignment'] : null;
  const status = assignment !== null && typeof assignment === 'object' ? (assignment as Record<string, unknown>)['status'] : null;
  return status === 'taken_back_by_dispatch' ? { status } : null;
}

/** The door's own two answers, and nothing invented for a third. */
function statusOf(body: unknown): RetraitStatus | null {
  const status = body !== null && typeof body === 'object' ? (body as Record<string, unknown>)['status'] : null;
  if (status === 'retire' || status === 'inconnu') return status;
  return null;
}

export function httpCourses(
  base: string,
  opsKey: string,
  fetchFn: FetchFn = globalThis.fetch,
  timeoutMs: number = TIMEOUT_MS,
): CoursesPort {
  const root = base.replace(/\/+$/, '');

  async function call<T>(path: string, init: RequestInit, take: (body: unknown) => T): Promise<OpsAnswer<T>> {
    const res = await within(
      fetchFn,
      `${root}${path}`,
      {
        ...init,
        // The key rides the Authorization header and nowhere else — never a
        // query string, which lands in logs and browser history.
        headers: { Authorization: `Bearer ${opsKey}`, 'Content-Type': 'application/json' },
      },
      timeoutMs,
    );
    if (res === null) return { kind: 'unreachable' };
    if (res.status === 401 || res.status === 403) return { kind: 'bad_key' };
    const body: unknown = await res.json().catch(() => null);
    if (!res.ok) return { kind: 'refused', reason: readReason(body) };
    return { kind: 'ok', value: take(body) };
  }

  return {
    board: () => call('/ops/board', { method: 'GET' }, boardCourses),
    async retirer(orderId: string, colisEntier = false): Promise<OpsAnswer<RetraitStatus>> {
      const answer = await call(
        '/ops/order/retirer',
        {
          method: 'POST',
          body: JSON.stringify({ command_id: commandId(orderId), orderId, ...(colisEntier ? { colisEntier: true } : {}) }),
        },
        statusOf,
      );
      if (answer.kind !== 'ok') return answer;
      // A 200 THAT DOES NOT NAME A STATUS IS NOT A REMOVAL. Treating it as
      // one would tell the founder a course left the board when it may still
      // be there — and the very next board read is what he would then
      // disbelieve. It is reported as a refusal, by name.
      if (answer.value === null) return { kind: 'refused', reason: 'reponse_sans_statut' };
      return { kind: 'ok', value: answer.value };
    },
    async reprendre(assignmentId: string, custodyNotBegun: boolean): Promise<OpsAnswer<{ readonly status: 'taken_back_by_dispatch' }>> {
      const answer = await call(
        '/ops/assignment/take-back',
        { method: 'POST', body: JSON.stringify({ command_id: repriseCommandId(assignmentId), assignmentId, custodyNotBegun }) },
        repriseOf,
      );
      if (answer.kind !== 'ok') return answer;
      if (answer.value === null) return { kind: 'refused', reason: 'reponse_sans_statut' };
      return { kind: 'ok', value: answer.value };
    },
    reprogrammations: () => call('/ops/board', { method: 'GET' }, aReprogrammerRows),
    async reprogrammer(orderId: string, fenetre: FenetrePassage, commandId: string): Promise<OpsAnswer<{ readonly taskId: string }>> {
      const answer = await call(
        '/ops/reprogrammer',
        { method: 'POST', body: JSON.stringify({ command_id: commandId, orderId, fenetre }) },
        taskIdOf,
      );
      if (answer.kind !== 'ok') return answer;
      // A 200 THAT NAMES NO FOLLOW-UP TASK IS NOT A FIXED PASSAGE (the retire
      // door's own law): the rider's phone would show nothing new, and the
      // desk would have told the founder otherwise.
      if (answer.value === null) return { kind: 'refused', reason: 'reponse_sans_tache' };
      return { kind: 'ok', value: answer.value };
    },
    deuxiemesPassages: () => call('/ops/board', { method: 'GET' }, enDeuxiemePassageRows),
    async renvoyer(orderId: string, commandId: string): Promise<OpsAnswer<{ readonly decideAt: string; readonly colis?: RenvoiColis }>> {
      const answer = await call(
        '/ops/retour/decider',
        { method: 'POST', body: JSON.stringify({ command_id: commandId, orderId }) },
        decideAtOf,
      );
      if (answer.kind !== 'ok') return answer;
      if (answer.value === null) return { kind: 'refused', reason: 'reponse_sans_decision' };
      return { kind: 'ok', value: answer.value };
    },
    manifestes: () => call('/ops/board', { method: 'GET' }, manifesteRows),
    async autoriserFinDeService(riderId: string, nextOwner: NextOwner, commandId: string): Promise<OpsAnswer<{ readonly status: string; readonly packageIds: readonly string[] }>> {
      const answer = await call(
        '/ops/shift/exception',
        { method: 'POST', body: JSON.stringify({ command_id: commandId, riderId, nextOwner }) },
        finDeServiceOf,
      );
      if (answer.kind !== 'ok') return answer;
      if (answer.value === null) return { kind: 'refused', reason: 'reponse_sans_statut' };
      return { kind: 'ok', value: answer.value };
    },
    codesBloques: () => call('/ops/board', { method: 'GET' }, codesBloquesRows),
    async debloquer(orderId: string, commandId: string, lock?: Verrou): Promise<OpsAnswer<{ readonly status: 'debloque' | 'pas_bloque' }>> {
      // The buyer's code sends today's body exactly; only a named lock adds `lock`.
      const answer = await call(
        '/ops/remise/debloquer',
        { method: 'POST', body: JSON.stringify({ command_id: commandId, orderId, ...(lock !== undefined ? { lock } : {}) }) },
        remiseStatusOf,
      );
      if (answer.kind !== 'ok') return answer;
      if (answer.value === null) return { kind: 'refused', reason: 'reponse_sans_statut' };
      return { kind: 'ok', value: answer.value };
    },
  };
}

function finDeServiceOf(body: unknown): { readonly status: string; readonly packageIds: readonly string[] } | null {
  if (body === null || typeof body !== 'object') return null;
  const status = (body as Record<string, unknown>)['status'];
  const packageIds = (body as Record<string, unknown>)['packageIds'];
  if (typeof status !== 'string' || status === '') return null;
  return { status, packageIds: Array.isArray(packageIds) ? packageIds.filter((p): p is string => typeof p === 'string') : [] };
}

/** No base configured: the desk says so rather than showing an empty board
 *  that reads as « nothing to retire ». */
export function unwiredCourses(): CoursesPort {
  const no = async (): Promise<OpsAnswer<never>> => ({ kind: 'unreachable' });
  return {
    board: no, retirer: no, reprendre: no, reprogrammations: no, reprogrammer: no, deuxiemesPassages: no, renvoyer: no, manifestes: no, autoriserFinDeService: no,
    codesBloques: no, debloquer: no,
  };
}

export function resolveCourses(opsKey: string, base: string = logisticsBase()): CoursesPort {
  const trimmed = base.trim();
  return trimmed === '' ? unwiredCourses() : httpCourses(trimmed, opsKey);
}
