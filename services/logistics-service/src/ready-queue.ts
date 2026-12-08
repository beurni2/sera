import {
  DeliveryTaskSchema,
  PlatformEventSchema,
  type DeliveryTask,
} from '@platform/contracts';

/**
 * SE1.1 — ready-queue intake. A task_ready event is admitted ONLY when the
 * order is funded per its payment mode AND readiness-confirmed AND
 * non-cancelled — checked against projections that can be STALE, so the
 * check runs TWICE: at intake and again at assignment time ("stale →
 * unassignable"). Idempotent on envelope.command_id; everything not
 * explicitly admitted REFUSES CLOSED. Séra never computes any of these
 * truths — it consumes Shop+ funding and Boutik+ readiness signals (both
 * §3-misbehaving mocks until E1 assembly).
 */

/**
 * PORTE-DISPATCH (2026-08-13) — the payment modes this platform KNOWS, both
 * verbatim off the real wire (Shop+ order-do.ts posts `quote.paymentMode`;
 * spec §5.5: `paymentMode ∈ {FULL_PREPAY, DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR}`).
 * The E1 FULL_PREPAY-only bound is RETIRED — founder: « the creer course is
 * not working if the buyer chooses the pay at the door. » Shop+ opened
 * pay-at-door (Option B) to every buyer and posts 'funded' ONLY once its own
 * per-mode confirm law held, so the per-mode funding truth stays the
 * PRODUCER's (SE-I02: funded per mode; SE-I09: Séra never computes proceeds —
 * the gate asks « funded per mode? », never « how much? »). Any mode NOT
 * named here keeps the named E1 refusal: fail-closed for the unknown, never
 * allow-all.
 */
export const ADMITTED_PAYMENT_MODES: readonly string[] = [
  'FULL_PREPAY',
  'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR',
];

export interface FundingCheck {
  status: 'funded' | 'unfunded' | 'cancelled' | 'unknown';
  paymentMode: string;
  asOf: string;
  /** The projection admits it may be behind the truth. */
  stale: boolean;
}

export interface ReadinessCheck {
  ready: boolean;
  asOf: string;
  stale: boolean;
  /** Who the package comes from, as Boutik+ said it on the readiness fact. */
  supplierRef?: string;
}

export interface IntakeProjections {
  funding: { check: (orderId: string) => FundingCheck };
  readiness: { check: (orderId: string) => ReadinessCheck };
  /**
   * COLIS-FOURNISSEUR-1 — the orders this order's package still carries (the
   * first names the course), or `'incomplet'` while a member's word is
   * missing. Absent: every order travels alone, exactly as before.
   */
  colis?: {
    voyageurs: (orderId: string) => readonly string[] | 'incomplet';
    /**
     * This order names a LIVE course and its own ending on it is « never
     * picked up »: the course keeps that name on every passage, so its next
     * passage is filed under it while the articles it carries pass the gate.
     */
    nommeLaCourse?: (orderId: string) => boolean;
  };
}

export type IntakeRefusalReason =
  | 'not_a_platform_event'
  | 'unexpected_event_name'
  | 'task_not_canonical'
  | 'task_id_already_claimed'
  | 'not_funded_for_mode'
  | 'funding_projection_stale'
  | 'not_readiness_confirmed'
  | 'readiness_projection_stale'
  | 'order_cancelled'
  | 'payment_mode_not_available_e1'
  /** COLIS-FOURNISSEUR-1 — a member of the package has not been heard yet. */
  | 'colis_incomplet'
  /** COLIS-FOURNISSEUR-1 — a package's course is named by its first order. */
  | 'colis_tete_attendue'
  /** COLIS-FOURNISSEUR-1 — one package, ONE supplier: the readiness facts disagree. */
  | 'colis_fournisseurs_differents'
  /** COLIS-FOURNISSEUR-1 — one package is paid together, so in ONE mode. */
  | 'colis_modes_differents';

export type IntakeOutcome =
  | { admitted: true; duplicate: boolean; task: DeliveryTask }
  | { admitted: false; reason: IntakeRefusalReason };

export interface QueuedTask {
  task: DeliveryTask;
  orderId: string;
  correlationId: string;
  admittedAt: string;
  /** SE-LIVE-2c verifier round 2 — WHICH COMMAND PUT THIS TASK HERE. The ops
   * door's « one open task per order » rule must exempt a replay of the SAME
   * compose without exempting any command that merely exists somewhere in the
   * processed set; only per-task provenance can tell those apart. */
  admittedByCommandId: string;
  /** `closed_rescheduled` (WO-2.7): the attempt ended in a reschedule and a
   * follow-up task replaced this one — closed lawfully, never assignable
   * again, custody untouched by the closure.
   * `closed_taken_back` (COURSE-REPRISE): the dispatcher took the course back
   * before custody began — same closure laws (never assignable, never
   * requeued, custody untouched), but the ORDER goes back to the composable
   * pool: unlike a reschedule, nothing replaces this task automatically. */
  status: 'queued' | 'assigned' | 'closed_rescheduled' | 'closed_taken_back';
}

export class ReadyQueue {
  private readonly tasks = new Map<string, QueuedTask>();
  private readonly processedCommandIds = new Set<string>();

  constructor(private readonly projections: IntakeProjections) {}

  /** Intake (first check). The emitter redelivers refused events after fixing upstream state. */
  onTaskReady(raw: unknown, nowIso: string): IntakeOutcome {
    const parsed = PlatformEventSchema.safeParse(raw);
    if (!parsed.success) return { admitted: false, reason: 'not_a_platform_event' };
    const event = parsed.data;
    if (event.name !== 'logistics.task_ready.v1') {
      return { admitted: false, reason: 'unexpected_event_name' };
    }
    if (this.processedCommandIds.has(event.envelope.command_id)) {
      /**
       * ⚠ A DEDUPE RECORD MUST NEVER IMMORTALIZE A DEAD OUTCOME (verifier
       * blocker, COURSE-REPRISE round — the same RELAIS-REPRISE law already
       * applied at the book and the lease authority, which this door alone
       * still lacked). The founder composes by hand and re-runs saved
       * commands; matching the remembered admission by correlation ALONE
       * found the `closed_taken_back` task, answered « ok (duplicate) » over
       * a task nobody can ever be given, and filed the NEW brief (the voice
       * note + photos he re-composed FOR) onto the dead row. A replay answers
       * duplicate only while its task is still ALIVE; a closed one falls
       * through to a fresh admission, as a re-compose always was in the
       * dispatcher's head.
       */
      const existing = [...this.tasks.values()].find(
        (q) =>
          q.correlationId === event.envelope.correlation_id &&
          q.status !== 'closed_rescheduled' &&
          q.status !== 'closed_taken_back',
      );
      if (existing) return { admitted: true, duplicate: true, task: existing.task };
      // Same command replayed but nothing admitted: it was refused before —
      // re-evaluate rather than replay a refusal that may have healed.
    }
    const taskParse = DeliveryTaskSchema.safeParse(event.payload['task']);
    if (!taskParse.success) return { admitted: false, reason: 'task_not_canonical' };
    const task = taskParse.data;

    /**
     * SE-LIVE-2c verifier BLOCKER — A TASK ID IS CLAIMED ONCE. `tasks.set` is
     * an unconditional overwrite, so an event naming an id this queue already
     * holds silently replaced that row: another order's address on a live
     * task, a `closed_rescheduled` task resurrected to `queued`, an assigned
     * task re-queued for a second custodian. A distinct command naming an
     * existing id is a COLLISION, never an update — refuse closed. (A replay
     * of the same command_id is handled above and still answers duplicate.)
     */
    if (this.tasks.has(task.id)) return { admitted: false, reason: 'task_id_already_claimed' };

    const gate = this.admissionGate(task.orderId);
    if (gate !== null) return { admitted: false, reason: gate };

    this.processedCommandIds.add(event.envelope.command_id);
    this.tasks.set(task.id, {
      task,
      orderId: task.orderId,
      correlationId: event.envelope.correlation_id,
      admittedAt: nowIso,
      admittedByCommandId: event.envelope.command_id,
      status: 'queued',
    });
    return { admitted: true, duplicate: false, task };
  }

  /**
   * The SECOND check — at assignment time (SE1.1: "stale → unassignable").
   * A task admitted an hour ago is not trusted on yesterday's projection.
   */
  recheckAssignable(taskId: string): { assignable: true } | { assignable: false; reason: IntakeRefusalReason | 'not_in_queue' | 'already_assigned' | 'task_closed' } {
    const queued = this.tasks.get(taskId);
    if (!queued) return { assignable: false, reason: 'not_in_queue' };
    if (queued.status === 'closed_rescheduled' || queued.status === 'closed_taken_back') {
      return { assignable: false, reason: 'task_closed' };
    }
    if (queued.status !== 'queued') return { assignable: false, reason: 'already_assigned' };
    const gate = this.admissionGate(queued.orderId);
    if (gate !== null) return { assignable: false, reason: gate };
    return { assignable: true };
  }

  /**
   * Shared admission rule: funded-per-mode + readiness-confirmed +
   * non-cancelled + NOT STALE — for EVERY order the course carries.
   *
   * COLIS-FOURNISSEUR-1: a package leaves only when each of its travelling
   * orders passes the same gate an order alone passes, all in one mode and
   * from one supplier (the ruling's « ONE supplier » checked here on
   * Boutik+'s own readiness word, never assumed). A cancelled member stays
   * behind — the rest of the bag still goes.
   */
  private admissionGate(orderId: string): IntakeRefusalReason | null {
    const voyage = this.projections.colis?.voyageurs(orderId) ?? [orderId];
    if (voyage === 'incomplet') return 'colis_incomplet';
    if (voyage.length === 0) return 'order_cancelled';
    if (voyage[0] !== orderId && this.projections.colis?.nommeLaCourse?.(orderId) !== true) return 'colis_tete_attendue';
    let mode: string | undefined;
    let fournisseur: string | undefined;
    for (const id of voyage) {
      const gate = this.orderGate(id);
      if (gate !== null) return gate;
      const m = this.projections.funding.check(id).paymentMode;
      if (mode !== undefined && m !== mode) return 'colis_modes_differents';
      mode = m;
      const f = this.projections.readiness.check(id).supplierRef;
      if (f !== undefined) {
        if (fournisseur !== undefined && f !== fournisseur) return 'colis_fournisseurs_differents';
        fournisseur = f;
      }
    }
    return null;
  }

  private orderGate(orderId: string): IntakeRefusalReason | null {
    const funding = this.projections.funding.check(orderId);
    if (funding.status === 'cancelled') return 'order_cancelled';
    if (funding.stale) return 'funding_projection_stale';
    // PORTE-DISPATCH (2026-08-13): both known modes admit — see
    // ADMITTED_PAYMENT_MODES for the E1 bound's retirement and the founder's
    // sentence. The refusal keeps its name; it now guards the UNKNOWN mode.
    if (!ADMITTED_PAYMENT_MODES.includes(funding.paymentMode)) return 'payment_mode_not_available_e1';
    if (funding.status !== 'funded') return 'not_funded_for_mode';
    const readiness = this.projections.readiness.check(orderId);
    if (readiness.stale) return 'readiness_projection_stale';
    if (!readiness.ready) return 'not_readiness_confirmed';
    return null;
  }

  get(taskId: string): QueuedTask | undefined {
    return this.tasks.get(taskId);
  }

  markAssigned(taskId: string): void {
    const queued = this.tasks.get(taskId);
    if (queued) this.tasks.set(taskId, { ...queued, status: 'assigned' });
  }

  requeue(taskId: string): void {
    const queued = this.tasks.get(taskId);
    // A closed task stays closed — an expiring stale assignment must not
    // resurrect an attempt that a follow-up task already replaced (WO-2.7),
    // and a taken-back course must not ride back into the queue on a sweep.
    if (queued && queued.status !== 'closed_rescheduled' && queued.status !== 'closed_taken_back') {
      this.tasks.set(taskId, { ...queued, status: 'queued' });
    }
  }

  /** WO-2.7 item 4: the rescheduled attempt's task closes — a queue-state
   * change only; no custody surface exists here. A closed task can never be
   * re-checked assignable or requeued back to life by accident. */
  closeRescheduled(taskId: string): void {
    const queued = this.tasks.get(taskId);
    if (queued) this.tasks.set(taskId, { ...queued, status: 'closed_rescheduled' });
  }

  /** COURSE-REPRISE: the dispatcher took the course back — the task closes
   * under the same never-resurrect laws as a reschedule closure. The ORDER's
   * return to the composable pool is the ops door's affair (`/ops/task` and
   * `/ops/a-preparer` exempt this status); the queue only closes honestly. */
  closeTakenBack(taskId: string): void {
    const queued = this.tasks.get(taskId);
    if (queued) this.tasks.set(taskId, { ...queued, status: 'closed_taken_back' });
  }

  queuedTasks(): readonly QueuedTask[] {
    return [...this.tasks.values()].filter((q) => q.status === 'queued');
  }

  /**
   * PURGE-ESSAI (founder ruling 2026-08-10) — the founder clears a TEST order
   * off the board. Every task row this order ever had leaves the queue,
   * whatever its status: a `closed_taken_back` row is exactly as much residue
   * on his board as a `queued` one.
   *
   * This is a FORGET, not a closure — the closure statuses above all keep the
   * row so nothing resurrects it; here the row itself goes, so there is
   * nothing left to resurrect. The caller (LeasedDispatch.forgetOrder) is what
   * keeps the lease and the book in step; this store only forgets its own.
   *
   * ⚠ `processedCommandIds` IS DELIBERATELY LEFT INTACT. It is the idempotency
   * ledger, and one command id can legitimately name tasks of two different
   * orders (a founder re-running a saved compose against a second order falls
   * through the correlation replay lookup and admits a fresh task under the
   * same id). Dropping ids here would weaken dedupe for an order nobody
   * purged. Nothing is stranded by keeping them: `onTaskReady`'s replay branch
   * already falls through to a fresh admission when no LIVE task matches, and
   * after this purge no task matches at all.
   */
  forgetOrder(orderId: string): string[] {
    const taskIds = [...this.tasks.entries()]
      .filter(([, queued]) => queued.orderId === orderId)
      .map(([taskId]) => taskId);
    for (const taskId of taskIds) this.tasks.delete(taskId);
    return taskIds;
  }

  /**
   * A CLOSED order leaves the queue for its own stored record, with the
   * command ids that admitted its tasks — the caller answers their replays
   * from that record. An id that also admitted a task still held here stays
   * (one command can name tasks of two orders, see the purge above).
   */
  archiveOrder(orderId: string): { tasks: [string, QueuedTask][]; commandIds: string[] } {
    const tasks = [...this.tasks.entries()].filter(([, queued]) => queued.orderId === orderId);
    for (const [taskId] of tasks) this.tasks.delete(taskId);
    const held = new Set([...this.tasks.values()].map((q) => q.admittedByCommandId));
    const commandIds = [...new Set(tasks.map(([, q]) => q.admittedByCommandId))].filter(
      (id) => !held.has(id) && this.processedCommandIds.has(id),
    );
    for (const id of commandIds) this.processedCommandIds.delete(id);
    return { tasks, commandIds };
  }

  /**
   * A RETIRED order's admitting command ids leave for its cold record, as a
   * closed order's do above (`admittedBy`: its tasks' ids, read before the
   * purge forgot them). An id that also admitted a task still held here stays.
   */
  prendreCommandes(admittedBy: readonly string[]): string[] {
    const held = new Set([...this.tasks.values()].map((q) => q.admittedByCommandId));
    const commandIds = [...new Set(admittedBy)].filter((id) => !held.has(id) && this.processedCommandIds.has(id));
    for (const id of commandIds) this.processedCommandIds.delete(id);
    return commandIds;
  }

  /** SE-LIVE-1 — durable composition, ADDITIVE ONLY: the LogisticsDO persists
   * this store as a plain snapshot and rebuilds it on wake. The snapshot is
   * the WHOLE truth of this store; no admission behavior changes. */
  snapshot(): ReadyQueueSnapshot {
    return { tasks: [...this.tasks.entries()], processedCommandIds: [...this.processedCommandIds] };
  }

  restore(snap: ReadyQueueSnapshot): void {
    this.tasks.clear();
    for (const [id, queued] of snap.tasks) this.tasks.set(id, queued);
    this.processedCommandIds.clear();
    for (const id of snap.processedCommandIds) this.processedCommandIds.add(id);
  }
}

export interface ReadyQueueSnapshot {
  tasks: [string, QueuedTask][];
  processedCommandIds: string[];
}
