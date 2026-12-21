import { inLane } from '../offline/outbox';

/**
 * ═══ SE-LIVE-4c-ix · WHAT THE PHONE REMEMBERS ABOUT AN ACT ═══
 *
 * FOUNDER RULING (2026-08-07), on how to close verifier blocker A6:
 * « persisting act on the phone ».
 *
 * ⚠ THE HARM. Act state lived only in React state, and the app performs no
 * custody read (the 4b allowlist deliberately opens none to a rider). So an OS
 * kill between an ACCEPTED verification and the seal — routine on a 1 GB
 * Android, which kills backgrounded apps — left the rider staring at the
 * checklist again, against a pickup code that was already spent.
 * `pickup_code_refused` for ever, `maySeal` never true, the package
 * unsealable. On the target device class that is not an edge case.
 *
 * ═══ ⚠ WHAT IS REMEMBERED, AND WHAT IS DELIBERATELY FORGOTTEN ═══
 *
 * REMEMBERED: which order, and which stage was reached. That is enough to put
 * the rider back where they were.
 *
 * ⚠ `attemptIds` WAS HERE AND IS GONE (verifier blocker A4, round three). It was
 * persisted, round-tripped, documented as « so a retry after a relaunch is still
 * the SAME command to custody and replays rather than re-applying » — and never
 * read back by anything. Worse, it could not have worked: `attemptFor` keys an
 * attempt by its CONTENT, and that content includes the pickup code (which is a
 * secret this file must never hold) and the photo ref (which changes the moment
 * the rider retakes it). A restored id could never match a rebuilt key. A field
 * whose stated purpose is impossible is worse than no field: it reads like the
 * problem is handled.
 *
 * **NEVER WRITTEN: the pickup code, the seal id, or the rider's own code.**
 * They are two of the four secrets and a live credential. The whole reason the
 * custody ACTS are not queued offline (`custody-acts.ts`) is that the outbox
 * writes its payload to the document store in plaintext; remembering the
 * secrets here would smuggle in exactly what that refusal exists to prevent.
 * A rider whose phone was killed re-types the seal id off the seal in their
 * hand and hears the pickup code from the dispatcher again — both are still
 * available to them, and neither has to rest on the device.
 *
 * A test asserts the persisted bytes contain neither secret.
 */

/** The stage this order has reached, as far as the LEDGER told this phone.
 *  VRAI-ROUTE added the two road rungs between the seal and the door —
 *  'departed' and 'arrived' — so an app killed mid-road restores the right
 *  screen instead of re-offering « En route » for a departure the ledger
 *  already holds. Same law as the first three: only ever what the LEDGER
 *  answered, and never a secret. */
export type ActStage =
  | 'none'
  | 'verification_accepted'
  | 'custody_taken'
  | 'departed'
  | 'arrived'
  /**
   * RETOUR-VIVANT-1 (verifier BLOCKER, closed) — the return road's rungs.
   * A phone killed between the ladder's end and the handover restored onto
   * the BUYER'S CODE CARD: the return screens were gated on in-memory phases
   * only, so the rider's return key was shown nowhere, the supplier could
   * never confirm it, and the package stayed the rider's for ever. Same law
   * as the five above — only what the LEDGER answered, never a secret (the
   * return keys ride the session, not this file).
   */
  | 'valid_rejection'
  | 'refused_final'
  | 'reschedule'
  | 'return_open';

export interface ActMemory {
  readonly orderId: string;
  /**
   * The course the stage belongs to. Logistics may give the same order again
   * as a NEW course — after « Le coursier ne revient pas » cancelled the
   * check, even to the same rider — and a stage from the cancelled course
   * must never reach it (a seal custody refuses, the rider stuck there). A
   * memory written before this field existed names no course and still
   * restores on its order, so an update mid-course loses nothing.
   */
  readonly assignmentId?: string;
  readonly stage: ActStage;
}

const KEY = 'custody-act-memory.v1';

/** Reuses the app's existing document-dir store shape — one durable surface,
 *  not a second one nobody remembers to clear. */
export interface ActMemoryStore {
  read(): Promise<string | null>;
  write(serialized: string): Promise<void>;
  keepAside(raw: string): Promise<void>;
}

/**
 * The parsed root, or `null` when there is none. Bytes that do not parse as a
 * JSON object or array are DAMAGED — zero bytes from a file that exists among
 * them, since this memory never writes them (an empty memory is « {} ») — so
 * they are kept aside, never overwritten, and a fresh memory starts: a damaged
 * memory is no memory, never a guessed stage. Call it only inside the lane.
 */
async function readRoot(store: ActMemoryStore): Promise<Record<string, unknown> | null> {
  const raw = await store.read();
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  if (parsed !== null && typeof parsed === 'object') return parsed as Record<string, unknown>;
  await store.keepAside(raw);
  await store.write('{}');
  return null;
}

/**
 * ⚠ `asActMemoryStore(outboxStore)` USED TO LIVE HERE, and it was blocker A1.
 * « The key namespaces them apart » was wrong: the outbox writes a JSON ARRAY
 * and this writes a JSON OBJECT, so sharing one file meant each destroyed the
 * other — a dead SOS in one order, a lost custody stage in the other. The act
 * memory now has its own file (`createDocumentActMemoryStore`). Nothing may
 * hand it the outbox's store again, and `rememberAct` refuses an array root so
 * that a future attempt fails loudly instead of eating the queue.
 */

export function loadActMemory(store: ActMemoryStore, orderId: string, assignmentId?: string): Promise<ActMemory | null> {
  return inLane(store, () => loadIn(store, orderId, assignmentId));
}

async function loadIn(store: ActMemoryStore, orderId: string, assignmentId: string | undefined): Promise<ActMemory | null> {
  // Unreadable memory is no memory — never a crash on a rider's launch.
  const parsed = await readRoot(store);
  if (parsed === null) return null;
  const held = parsed[KEY];
  if (held === null || typeof held !== 'object') return null;
  const m = held as Record<string, unknown>;
  // ⚠ IT MUST NAME THIS ORDER. Restoring one order's stage onto another is how
  // a rider would be shown a seal screen for goods they never verified.
  if (m['orderId'] !== orderId) return null;
  // ⚠ AND THIS COURSE. The same order given again is a new course: what the
  // cancelled one reached is not where this one stands.
  const course = m['assignmentId'];
  if (assignmentId !== undefined && typeof course === 'string' && course !== assignmentId) return null;
  const stage = m['stage'];
  return {
    orderId,
    ...(typeof course === 'string' ? { assignmentId: course } : {}),
    stage:
      stage === 'verification_accepted' ||
      stage === 'custody_taken' ||
      stage === 'departed' ||
      stage === 'arrived' ||
      stage === 'valid_rejection' ||
      stage === 'refused_final' ||
      stage === 'reschedule' ||
      stage === 'return_open'
        ? stage
        : 'none',
  };
}

/**
 * Remember a stage. Read-modify-write on one key so this never clobbers
 * whatever else shares the store.
 *
 * ⚠ THE GUARD IS THE TEST THAT SCANS WHAT ACTUALLY LANDS ON DISK — the same
 * shape as the credential scans elsewhere. This function cannot police what a
 * future caller hands it.
 */
export function rememberAct(store: ActMemoryStore, memory: ActMemory): Promise<void> {
  return inLane(store, async () => {
    const root = (await readRoot(store)) ?? {};
    // ⚠ AN ARRAY IS SOMEONE ELSE'S FILE (blocker A1). `typeof [] === 'object'`,
    // so this once accepted the outbox's queue as its root and then wrote it
    // back as an object — silently deleting every pending write, an SOS
    // among them. Refuse loudly rather than destroy what we do not own.
    if (Array.isArray(root)) {
      throw new Error('act-memory: refusing to write over a non-memory store');
    }
    root[KEY] = memory;
    // A stage the ledger answered for this order: its check is no longer in
    // the air, so its answers and numbers go.
    const enVol = root[KEY_VERIF];
    if (enVol !== null && typeof enVol === 'object' && (enVol as Record<string, unknown>)['orderId'] === memory.orderId) delete root[KEY_VERIF];
    await store.write(JSON.stringify(root));
  });
}

/** Forget this order entirely — used when the rider signs out, so a shared or
 *  handed-on phone carries nothing about someone else's package. */
export function forgetActs(store: ActMemoryStore): Promise<void> {
  return inLane(store, async () => {
    // Nothing readable to forget: damaged bytes were kept aside by the read.
    const root = await readRoot(store);
    if (root === null) return;
    delete root[KEY];
    delete root[KEY_VERIF];
    await store.write(JSON.stringify(root));
  });
}

/**
 * A pickup check that may have reached Séra with no answer back to this
 * phone: his three answers, the photo he sent (a stored picture's ref) and
 * the act's numbers. After a relaunch the same check goes again as the SAME
 * act — custody replays what it recorded instead of meeting a spent pickup
 * code under a new number. **Never the pickup code**: the act takes it from
 * the session read again, and a test scans the bytes on disk.
 */
export interface VerificationEnVol {
  readonly orderId: string;
  readonly assignmentId: string;
  readonly checks: Readonly<Record<string, boolean>>;
  readonly bundle: string | null;
  readonly id: string;
  readonly dwellSec: number;
  /** The package's other articles, each with its own number for this check. */
  readonly articles: Readonly<Record<string, string>>;
}

const KEY_VERIF = 'verification-en-vol.v1';

const estTexte = (v: unknown): v is string => typeof v === 'string' && v !== '';

/** The check in the air for THIS order and course, or `null`. */
export function loadVerificationEnVol(store: ActMemoryStore, orderId: string, assignmentId: string): Promise<VerificationEnVol | null> {
  return inLane(store, async () => {
    const parsed = await readRoot(store);
    if (parsed === null) return null;
    const held = parsed[KEY_VERIF];
    if (held === null || typeof held !== 'object') return null;
    const v = held as Record<string, unknown>;
    if (v['orderId'] !== orderId || v['assignmentId'] !== assignmentId) return null;
    const checks = v['checks'];
    const articles = v['articles'];
    if (!estTexte(v['id']) || typeof v['dwellSec'] !== 'number') return null;
    if (checks === null || typeof checks !== 'object' || !Object.values(checks).every((c) => typeof c === 'boolean')) return null;
    if (articles === null || typeof articles !== 'object' || !Object.values(articles).every(estTexte)) return null;
    if (v['bundle'] !== null && !estTexte(v['bundle'])) return null;
    return {
      orderId,
      assignmentId,
      checks: checks as Record<string, boolean>,
      bundle: v['bundle'] as string | null,
      id: v['id'],
      dwellSec: v['dwellSec'],
      articles: articles as Record<string, string>,
    };
  });
}

export function rememberVerificationEnVol(store: ActMemoryStore, v: VerificationEnVol): Promise<void> {
  return inLane(store, async () => {
    const root = (await readRoot(store)) ?? {};
    if (Array.isArray(root)) {
      throw new Error('act-memory: refusing to write over a non-memory store');
    }
    root[KEY_VERIF] = {
      orderId: v.orderId, assignmentId: v.assignmentId, checks: v.checks, bundle: v.bundle,
      id: v.id, dwellSec: v.dwellSec, articles: v.articles,
    };
    await store.write(JSON.stringify(root));
  });
}

/** The check is settled, or never left the phone: nothing to send again. */
export function forgetVerificationEnVol(store: ActMemoryStore): Promise<void> {
  return inLane(store, async () => {
    const root = await readRoot(store);
    if (root === null || !(KEY_VERIF in root)) return;
    delete root[KEY_VERIF];
    await store.write(JSON.stringify(root));
  });
}

/**
 * The course this phone last carried, as far as « Séra a repris / a fermé
 * cette course » needs it: which order, which rider, whether custody had the
 * package in his hands, and whether this phone saw the course end. Kept under
 * its own key so the card outlives a kill. It names the rider by his id —
 * never his code — and holds no secret.
 */
export interface DerniereCourse {
  readonly orderId: string;
  readonly riderId: string;
  readonly tenue: boolean;
  readonly finie: boolean;
}

const KEY_COURSE = 'derniere-course.v1';

/** The last course this rider carried on this phone, or `null`. */
export function loadDerniereCourse(store: ActMemoryStore, riderId: string): Promise<DerniereCourse | null> {
  return inLane(store, async () => {
    const parsed = await readRoot(store);
    if (parsed === null) return null;
    const held = parsed[KEY_COURSE];
    if (held === null || typeof held !== 'object') return null;
    const c = held as Record<string, unknown>;
    // Another rider's course on a shared phone is not his to be told about.
    if (c['riderId'] !== riderId || typeof c['orderId'] !== 'string') return null;
    if (typeof c['tenue'] !== 'boolean' || typeof c['finie'] !== 'boolean') return null;
    return { orderId: c['orderId'], riderId, tenue: c['tenue'], finie: c['finie'] };
  });
}

export function rememberDerniereCourse(store: ActMemoryStore, course: DerniereCourse): Promise<void> {
  return inLane(store, async () => {
    const root = (await readRoot(store)) ?? {};
    if (Array.isArray(root)) {
      throw new Error('act-memory: refusing to write over a non-memory store');
    }
    root[KEY_COURSE] = { orderId: course.orderId, riderId: course.riderId, tenue: course.tenue, finie: course.finie };
    await store.write(JSON.stringify(root));
  });
}

/** « Fermer » on the card: the course is said, and nothing about it stays. */
export function forgetDerniereCourse(store: ActMemoryStore): Promise<void> {
  return inLane(store, async () => {
    const root = await readRoot(store);
    if (root === null) return;
    delete root[KEY_COURSE];
    await store.write(JSON.stringify(root));
  });
}

/**
 * One phone, riders in turn: what it kept of a course — the card's record and
 * the steps custody answered — is the rider's its last course names. Another
 * rider signing in, even after a kill, finds none of it; the same rider keeps
 * all of it (a new code after one was taken back resumes where he was). The
 * alerts' outbox is not this memory, and is never touched here.
 */
export async function forgetCourseOfOtherRider(courses: ActMemoryStore, acts: ActMemoryStore, riderId: string): Promise<void> {
  const autre = await inLane(courses, async () => {
    const root = await readRoot(courses);
    if (root === null) return false;
    const held = root[KEY_COURSE];
    if (held === null || typeof held !== 'object' || (held as Record<string, unknown>)['riderId'] === riderId) return false;
    delete root[KEY_COURSE];
    await courses.write(JSON.stringify(root));
    return true;
  });
  if (autre) await forgetActs(acts);
}
