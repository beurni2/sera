import {
  CodeCheckAnswerV1Schema,
  CodeCheckAskV1Schema,
  DeliveryTaskSchema,
  FaultClassSchema,
  FundingMessageV1Schema,
  PickupStateAskV1Schema,
  PlatformEventSchema,
  ReadinessMessageV1Schema,
  ReturnCheckAnswerV1Schema,
  SupplierRefSchema,
} from '@platform/contracts';
import { LocationSchema, type Location } from '@platform/kernel-types';
import { createLogger, type Logger } from '@sera/observability';
import {
  archiveLeaseTasks,
  decideLease,
  emptyLeaseState,
  type AppliedOutcome,
  type LeaseAuthorityState,
  type LeaseCommand,
  type LeaseRecord,
} from '../src/assignment-lease.js';
import {
  GrantedLeaseWitness,
  LeasedDispatch,
  type LeaseAuthority,
} from '../src/leased-assignment.js';
import {
  AssignmentBook,
  type AssignmentBookSnapshot,
  type AssignmentRecord,
  type AssignOutcome,
} from '../src/manual-assignment.js';
import {
  ADMITTED_PAYMENT_MODES,
  ReadyQueue,
  type FundingCheck,
  type IntakeProjections,
  type QueuedTask,
  type ReadinessCheck,
  type ReadyQueueSnapshot,
} from '../src/ready-queue.js';
import { RescheduleBook, type RescheduleBookSnapshot } from '../src/reschedule.js';
import { PREFIXE_RESTAURATION, repondreRestauration } from './restauration.js';
import { CLE_REVEIL, PREFIXE_TROUVEUR, TRENTE_JOURS_MS, balayerAdresses, porteSesDonnees, prochainPassage, sansSesDonnees, trouveur } from './adresse-effacee.js';
import { colisRegle, lireColis, memeColis, voyageurs, type ColisMembership, type Reglement } from '../src/colis.js';
import {
  PRIVACY_NOTICE_VERSION,
  RiderRegistry,
  type RiderRecord,
  type RiderRegistrySnapshot,
  type ShiftOutcome,
} from '../src/rider-registry.js';
import {
  courierActor,
  deriveManifest,
  type CustodianFact,
  type ManifestCourse,
  type RiderManifestView,
} from '../src/route-manifest.js';
import { deliveryCostRange, parseHypotheses } from '../src/delivery-cost.js';
import {
  FLOTTE_CHAUDE_VIDE,
  FLOTTE_VIDE,
  PREFIXE_ENTREE,
  PREFIXE_QUART,
  addEntry,
  bornesFenetre,
  cleCourse,
  cleCourseVue,
  cleEntree,
  cleQuart,
  cleRejeu,
  closeShift,
  confierMoto,
  declareMoto,
  documentsDus,
  ecrituresDuDeplacement,
  estAncienne,
  logCourse,
  openShift,
  scinderAncienne,
  utilisation,
  type CourseLog,
  type EntryKind,
  type FleetEntry,
  type FlotteChaude,
  type FlotteSnapshot,
  type MotoStatus,
  type RejeuFlotte,
  type ShiftRecord,
} from '../src/flotte.js';
import {
  acknowledge as sosAcknowledge,
  SOS_EVENT_ACKNOWLEDGED,
  SOS_EVENT_CREATED,
  ackSeconds,
  board as sosBoard,
  raise as sosRaise,
  raiseFromBody,
  raiseUnnamed,
  opsView,
  sosKey,
  SOS_ADRESSE_PREFIX,
  SOS_PREFIX,
  unnamedFromBody,
  type SosIncident,
  type SosStore,
} from './sos-book.js';
import { cleAppelant } from './limite.js';

/**
 * LogisticsDO — SE-LIVE-1: THE one durable logistics authority.
 *
 * SE-I01 ("exactly one assignment authority per task; a courier MUST NOT
 * self-assign") is enforced by CONSTRUCTION: one object, idFromName
 * ('logistique'), composing the four tested cores — ReadyQueue (SE1.1 double
 * check), RiderRegistry (SE0.2 assignability), the pure decideLease law
 * (SE2.1), and the AssignmentBook — so the whole grant decision (task still
 * valid + rider assignable + atomic acquire + witnessed book entry) runs in
 * ONE workerd-serialized place. This class adds NO law of its own: it loads
 * snapshots, routes commands into the cores, persists snapshots. All law
 * stays in src/ where its unit suites pin it.
 *
 * Supersedes worker/assignment-lease-do.ts: the /authority/dispatch route is
 * preserved byte-compatibly (200/409/400 + only-successes-persisted) but now
 * decides against the SAME lease state the orchestrated /ops/assign path
 * uses — one lease truth, never two.
 *
 * PROJECTIONS (SE1.1): Séra never computes funding or readiness — it
 * consumes signals. The intake door stores the latest posted fact per order;
 * an order NO fact was ever posted for reads as unknown+stale, so the
 * admission gate REFUSES CLOSED ('funding_projection_stale') until the real
 * producers (SE-LIVE-2: Shop+ funding, Boutik+ readiness) start posting.
 * Fail-closed by construction — nothing is admitted on a guess.
 *
 * RIDER DOOR: personal rider codes mirror boutik's supplier-code pattern —
 * only the SHA-256 hash is stored (the hash IS the lookup key, no
 * secret-dependent comparison exists); a miss, a non-string, and a revoked
 * code are all the SAME uniform 401, never an oracle. Minting refuses for an
 * unregistered rider (the CONSOLE-3 phantom-code lesson).
 */

export const LOGISTICS_BOOK_NAME = 'logistique';

/** SE-LIVE-2c — the founder composing a task acts as himself, on the record. */
const OPS_ACTOR = 'ops:sera:fondateur';

const SNAP_QUEUE = 'snap:queue:v1';
const SNAP_REGISTRY = 'snap:registry:v1';
const SNAP_BOOK = 'snap:book:v1';
const SNAP_LEASE = 'snap:lease:v1';
const SNAP_WITNESS = 'snap:witness:v1';
const SNAP_PROJECTIONS = 'snap:projections:v1';
/**
 * COURSE-BRIEF (founder order 2026-08-09) — what the rider needs to SEE and
 * HEAR on arrival: the buyer's own repère voice note, and the supplier's
 * readiness proof photos the pickup check-up is read against.
 *
 * ⚠ WHY IT IS NOT ON THE TASK. `DeliveryTaskSchema` is canon and `.strict()`
 * — an extra key does not ride along, it makes the parse THROW, and widening
 * it is a `contracts/` version bump (a §7 founder trigger). These are media
 * pointers for one Séra surface, not a cross-repo shape, so they live beside
 * the task in Séra's own book, keyed by the task they brief.
 */
const SNAP_BRIEFS = 'snap:briefs:v1';
/**
 * RAMASSAGE (founder order 2026-08-09) — the handover code the RIDER'S APP
 * SHOWS and the SUPPLIER checks before handing the package over. A NEW,
 * logistics-owned secret: SE5 names the pickup TWO-PARTY, and this is the
 * supplier's half of the handshake — it authenticates the RIDER standing at
 * the stall, human to human. It is NOT one of the four custody secrets and
 * touches none of them: `pickupVerificationCode` (SE-I05) flows exactly as
 * before. Keyed by assignmentId: a re-assigned course mints a FRESH code and
 * a taken-back one leaves its code answering only « non confirmé ».
 */
const SNAP_RAMASSAGE = 'snap:ramassage:v1';
/**
 * VRAI-ROUTE (founder ruling 4, 2026-08-10, one-way amendment) — the
 * MACHINE-CARRIED `pickupVerificationCode`. The reverse reveal is RETIRED:
 * the supplier confirms the RIDER's ramassage code on his card, and that is
 * the whole human handshake. SE-I05's pickup code still exists and still
 * gates custody — but no human ever reads or types it again: this book mints
 * it at assign, arms custody with it over `/produce/*`, and hands it to the
 * rider's APP on `/rider/moi`, which presents it inside the verification act.
 * Keyed by assignmentId: a re-assigned course mints and re-arms a fresh one.
 * Plaintext at rest behind the founder's door — the CODE-REVU precedent.
 */
const SNAP_CODE_VERIFICATION = 'snap:code-verification:v1';
/**
 * VRAI-ROUTE (founder ruling 3) — « the chain opens itself at dispatch. »
 * The at-least-once outbox that carries TWO producer calls to the custody
 * Worker for each assigned order: `/produce/order/open` (the chain, with the
 * supplier Boutik+ named on its readiness fact) then `/produce/secrets/arm`
 * (the machine pickup code). Its OWN key inside the snapshot batch, so the
 * row commits atomically with the assignment that armed it.
 */
const SNAP_CUSTODY_OUTBOX = 'snap:custody-outbox:v1';
/**
 * RETOUR-VIVANT-1 (SE6.2 live) — the return handshake's own snapshot, the
 * ramassage's mirror image: when custody says a return OPENED, this object
 * mints the two handover keys — `codeRetour`, the RIDER's, shown on his
 * session at once and SAID to the supplier at the counter; `codeFournisseur`,
 * the SELLER's acceptance, released onto the rider's session ONLY once the
 * supplier typed the rider's code on his own console (`/intake/retour/verify`)
 * — and arms both on custody through the produce door, at-least-once, so the
 * spine consumes them together or not at all. Plaintext lives here, behind
 * this object's own storage, exactly as the pickup code's does.
 */
const SNAP_RETOURS = 'snap:retours:v1';
/**
 * REPROGRAMMATION-1 (SE6.1 live — the reschedule wire). Custody's
 * `reschedule` outcome (honest absence, unusable place, a provider failure:
 * the §6.4 window expired on a NON-escalating reason) reaches this object
 * over the produce door and rests in the RescheduleBook until the founder
 * fixes the next passage; the book was rebuilt EMPTY on every wake until this
 * key existed. `SNAP_REPROGRAMMATIONS` is the reprogram door's own replay
 * ledger (command_id → what it opened), so a retried tap answers the SAME
 * follow-up task rather than opening a third attempt.
 */
const SNAP_RESCHEDULES = 'snap:reschedules:v1';
const SNAP_REPROGRAMMATIONS = 'snap:reprogrammations:v1';
/**
 * REPROGRAMMATION-2 — the DISPATCHER's return decision on a rescheduled
 * course, keyed by assignmentId: recorded here only AFTER custody accepted
 * it (`/produce/return/apply`, relayed on the founder's console act), and
 * carried to the rider's session as `retourDecideAt` so his phone turns to
 * the return road. Custody still moves only on the two-key handover.
 */
const SNAP_RETOUR_DECIDE = 'snap:retour-decide:v1';
/**
 * MANIFESTE-1 (SE3.1 / SE3.2 live) — custody's OWN answers on who holds each
 * order's package, as last heard over the produce door (`GET /custodian`),
 * dated. The rider's manifest and the end-shift declaration are derived from
 * these, never from a task status (SE-I04). A fact is refreshed on every
 * rider read and every end-shift; an unreachable custody keeps the last
 * dated answer and says so.
 */
const SNAP_CUSTODY_FACTS = 'snap:custody-facts:v1';
/**
 * SE3.2 — the dispatcher's end-shift-with-custody exception, ONE pending per
 * rider: his acknowledgment and the package's named next owner, consumed by
 * the rider's next lawful end-shift and logged on the registry (the audit).
 */
const SNAP_FIN_DE_SERVICE = 'snap:fin-de-service:v1';
/** How long a custody answer is trusted for the end-shift check without a
 *  fresh read: the check re-asks; this bounds the fallback only. */
const CUSTODY_READ_TIMEOUT_MS = 4_000;
/** The media door's time to start answering her voice note: Boutik+ gives the
 *  same media read 30 s (supplier app `PHOTO_MS`). Until the first byte only,
 *  so a long note is never cut. */
const MEDIA_AUDIO_MS = 30_000;
/**
 * Custody calls one board read may make, the wire revivals first, the
 * buyer's code-lock reads with what is left, then the fresh custodian reads
 * with what those leave, in board order (coordinator rulings, 2026-11-26 and
 * 2026-12-02); the lock reads go round (`CLE_TOUR_VERROUS`). The platform
 * allows 32 Worker invocations per request and every service-binding call
 * counts, later ones throw: 32, minus this Worker's own, minus one spare. A
 * cut is said (`codesBloquesPartiel`, `gardiensPartiel`).
 */
const CUSTODY_CALLS_PER_BOARD = 30;
/**
 * TOUR-DES-VERROUS-1 — when a board read cannot ask custody about every live
 * article, where the next one takes up: its place among the live articles. A
 * number that no longer fits a list that changed only starts the round
 * elsewhere, so nothing else guards it.
 */
const CLE_TOUR_VERROUS = 'tour-verrous:v1';
/**
 * Custody calls one alarm run may make, the pickup road first, the return
 * keys with what it leaves, as one board read does (`CUSTODY_CALLS_PER_BOARD`):
 * the platform allows 32 Worker invocations per request and every
 * service-binding call counts, later ones throw: 32, minus this Worker's own,
 * minus one spare. A row is begun only when the run can make all its calls,
 * the least-tried rows first, so the run after one cut short starts at the
 * rows it did not reach; a cut run sets the alarm again.
 */
const CUSTODY_CALLS_PER_ALARM = 30;
/**
 * PORTE-TABLEAU-1 — custody's two locks beside the buyer's code: the name its
 * unlock takes as `lock`, and the field its lock read gives each one.
 */
const VERROUS_FICHIER = { pickup_check: 'pickupCheck', return_handover: 'returnHandover' } as const;
type VerrouFichier = keyof typeof VERROUS_FICHIER;
/** One locked course on the founder's board, as `codesBloques` gives it. */
type LigneBloquee = { assignmentId: string; riderId: string; orderIds: string[]; depuis: string };
/**
 * FLOTTE-1 (SE7.2) — the fleet book: motos, their papers and readings, the
 * shifts the registry opened and closed, the courses custody's wires closed
 * (on the moto the rider had), and the founder's cost hypotheses (⏳ his
 * numbers, null until typed). See `src/flotte.ts` and `src/delivery-cost.ts`.
 */
const SNAP_FLOTTE = 'snap:flotte:v1';
/**
 * COLIS-FOURNISSEUR-1 — the courses that carry a package of several orders,
 * keyed by assignmentId: the orders frozen at the moment the rider was given
 * the course (the first names the task), and how each one ended on custody's
 * own wires. The course closes when every order in it is delivered or home.
 */
const SNAP_COLIS_COURSES = 'snap:colis-courses:v1';
/**
 * The size watch. Each snapshot above is ONE stored value under the
 * platform's per-value cap (2 MiB); a value past this engineering bound —
 * half the cap — leaves an alert record, latest per snapshot key, that the
 * founder reads at GET /ops/stockage. Measured as an UPPER bound of the
 * stored size: twice the value's JSON length in UTF-16 units, since storage
 * spends at most two bytes a character on text and these values are text.
 * It keeps a whole string at two bytes a character once one character is
 * past U+00FF (the ’ a phone types), so the JSON's UTF-8 bytes could read
 * half the stored size and let a value reach the cap unseen. How he is
 * told is not decided here.
 */
const SIZE_WATCH_BYTES = 1_048_576;

/** The doors whose request leaves every hot value as it found it (see the
 *  save after the route): no save unless a cold write waits. */
const SANS_SAUVEGARDE: ReadonlySet<string> = new Set(['/verify/rider-code', '/produce/alerte', '/ops/expire-due']);

/** persist()'s own refusal, told apart from any other throw so every door names it. */
class SauvegardeRefusee extends Error {}
const ALERTE_STOCKAGE = 'alerte-stockage:v1';
type AlertesStockage = Record<string, { bytes: number; at: string }>;
/** Every snapshot value persist() writes, in one batch (also what ensureLoaded reads). */
export const SNAPSHOT_KEYS = [SNAP_QUEUE, SNAP_REGISTRY, SNAP_BOOK, SNAP_LEASE, SNAP_WITNESS, SNAP_PROJECTIONS, SNAP_BRIEFS, SNAP_RAMASSAGE, SNAP_CODE_VERIFICATION, SNAP_CUSTODY_OUTBOX, SNAP_RETOURS, SNAP_RESCHEDULES, SNAP_REPROGRAMMATIONS, SNAP_RETOUR_DECIDE, SNAP_CUSTODY_FACTS, SNAP_FIN_DE_SERVICE, SNAP_FLOTTE, SNAP_COLIS_COURSES] as const;
/**
 * CLOSED COURSES LEAVE THE HOT SNAPSHOTS. When custody's own wire closes a
 * course (the drop, or the two-key return), everything the snapshots held for
 * its order — and for every article of its package — moves to ONE stored
 * record per order, written in the same batch that removes it, so the hot
 * values are bounded by the work in flight and the history is kept, per
 * order, for good. The replay doors read it back and answer as they did.
 *
 * Three small pointers find a record from an id that is not an order id.
 * Each is written ONCE, by the request that creates the id, so a close never
 * writes more than one record per order of its course: the largest batch is
 * the snapshots + the size alert + PACKAGE_ORDERS_MAX records + the finder of
 * the one holding her place (persist) + the fleet's row and guard, well inside
 * the storage's 128 keys per write — one batch, never chunked, so the move
 * stays all-or-nothing.
 */
const COURSE_PREFIX = 'course:v1:';
const POINTEUR_AFFECTATION = 'course-affectation:v1:';
const POINTEUR_TACHE = 'course-tache:v1:';
const POINTEUR_REPROGRAMMATION = 'course-reprog:v1:';
/**
 * « Le coursier ne revient pas » whose cancel custody may have written while
 * its answer was lost: the course it named (or none), until the same command
 * finishes it. Keyed by the command id's hash, so any id fits a key.
 */
const ABSENT_EN_SUSPENS = 'coursier-absent:v1:';
interface AbsentEnSuspens {
  assignmentId: string | null;
  fini: boolean;
}

interface CourseArchive {
  orderId: string;
  /** An article of a package: its course is carried by the first order's record. */
  tete?: string;
  closedAt: string;
  assignments: AssignmentRecord[];
  bookCommands: [string, AssignOutcome][];
  tasks: [string, QueuedTask][];
  queueCommandIds: string[];
  leases: LeaseRecord[];
  leaseVersions: Record<string, number>;
  leaseCommands: [string, AppliedOutcome][];
  briefs: Record<string, CourseBrief>;
  ramassage: Record<string, { code: string; confirmeAt?: string }>;
  codesVerification: Record<string, { code: string; scelle?: string; scelleRetour?: string }>;
  colisCourses: Record<string, ColisCourse>;
  retours: Record<string, RetourRow>;
  retourDecide: Record<string, { orderId: string; decideAt: string }>;
  reprogrammations: Record<string, { orderId: string; taskId: string }>;
  funding?: FundingFact;
  readiness?: ReadinessFact;
  colis?: ColisMembership;
  retire?: true;
  /** Kept as it stood, plaintext code included, exactly as hot storage kept
   *  it — behind this object's own storage, returned by no door. */
  custodyOutbox?: CustodyProduceRow;
  custodyFact?: CustodianFact;
}
/** A package names at most ten orders (canon `PACKAGE_ORDERS_MAX`); an
 *  article's label is a product name, bounded like one. */
const MAX_LIBELLE = 80;

interface FinDeServiceRow {
  dispatcherAckId: string;
  dispatcherId: string;
  nextOwner: { kind: 'return_to_hub_task' | 'reassignment'; ref: string };
  /** The packages the ledger placed with the rider when he acknowledged —
   *  the exception covers these and nothing picked up after. */
  packageIds: string[];
  at: string;
}
const CODEHASH_PREFIX = 'codehash:';
const RIDERCODE_PREFIX = 'ridercode:';
/**
 * A rider number marked retired is never given to a new person: whatever Séra
 * keeps under that number stays with the rider who had it. « Retirer » writes
 * the mark; registration reads it.
 */
const RETRAIT_PREFIX = 'rider-retire:v1:';
/**
 * An order the desk retired: one cold record per order, so the hot values
 * every request loads and saves do not grow with every order ever retired.
 * It holds the dedupe memory « Retirer » left behind (book, queue and lease
 * entries naming the order's forgotten task and course — read by nothing once
 * they are gone, so a re-sent command answers the same without them) and,
 * for a whole order, the mark that it was retired — on EVERY article of a
 * whole retire, one with nothing left to sweep too. The mark lives here
 * alone: a mark an earlier release kept hot is copied here once, when the
 * object wakes, and the hot copy is written no more (§7.1 — logistics 60, the
 * floor, already reads this prefix). Logistics releases before 60 never read it.
 */
const RETRAIT_COMMANDE_PREFIX = 'retrait:v1:';
type RetraitCommande = { orderId: string; at: string; entier?: true } & Pick<CourseArchive, 'bookCommands' | 'queueCommandIds' | 'leases' | 'leaseVersions' | 'leaseCommands'>;
/** A whole order's cold record with nothing swept into it: the mark alone. */
const retraitEntier = (orderId: string, at: string, deja: RetraitCommande | undefined): RetraitCommande => ({
  bookCommands: [], queueCommandIds: [], leases: [], leaseVersions: {}, leaseCommands: [],
  ...deja,
  orderId,
  at,
  entier: true,
});
/**
 * Founder choice 10 — « this rider never carries for this supplier »: one
 * record per rider, keyed by the supplier's bare reference (the readiness
 * message's `supplierRef`) with the instant it was put on the list.
 */
const EXCLUSIONS_PREFIX = 'coursier-exclusions:v1:';
interface ExclusionsCoursier {
  riderId: string;
  fournisseurs: Record<string, string>;
}

/** The honest "no fact was ever posted" instant — visibly ancient, never now. */
const ABSENT_AS_OF = '1970-01-01T00:00:00.000Z';

interface FundingFact {
  status: 'funded' | 'unfunded' | 'cancelled';
  paymentMode: string;
  asOf: string;
  stale: boolean;
}

interface ReadinessFact {
  ready: boolean;
  asOf: string;
  stale: boolean;
  /** VRAI-ROUTE — WHO the package comes from, said by Boutik+ itself on the
   *  readiness fact (server to server). Custody's chain-open requires it;
   *  Séra never guesses a supplier. Optional: facts posted before the
   *  producer learned to say it are still lawful facts. */
  supplierRef?: string;
}

/**
 * One row per assigned order on its way into custody. `phase` is the road
 * position; `rest` is an HONEST parking reason (missing config or missing
 * supplier), re-checked on every flush — reviving is only ever an alarm.
 */
interface CustodyProduceRow {
  phase: 'open' | 'arm' | 'done';
  rest: 'none' | 'no_config' | 'no_supplier';
  attempts: number;
  taskId: string;
  assignmentId: string;
  paymentMode: string;
  /** The machine pickup code PLAINTEXT — custody hashes at its door and
   *  never stores it; this row lives behind this object's own storage. */
  code: string;
  supplierRef?: string;
  /** Set when a course ended before custody: the fresh code goes to custody
   *  under its own command id, since custody answers a reused id with the
   *  first secret's answer and would keep the old code armed. */
  armId?: string;
  /** « Retirer » took the order off the board while its fresh code was still
   *  on its way to custody: the row stays only until custody holds it. */
  retire?: true;
}

interface RetourRow {
  orderId: string;
  /**
   * COLIS-FOURNISSEUR-1 — every order going home in this return bag, in the
   * order custody opened them (the first is `orderId`). Absent on a row
   * written before packages existed: that return carries `orderId` alone.
   */
  orderIds?: string[];
  /** The orders whose two keys custody has accepted (the arm is per order). */
  armes?: string[];
  codeRetour: string;
  codeFournisseur: string;
  /**
   * SAC-RETOUR-1 — which seller key this is: absent (0) for the bag's first,
   * +1 each time an article joins after the supplier confirmed. Custody keeps
   * the first answer under a command id, so each key arms under its own.
   */
  tourVendeur?: number;
  ouvertAt: string;
  /** When the supplier confirmed the rider's code on his console. First-wins
   *  within one seller key; a later article joining clears it. */
  confirmeAt?: string;
  /**
   * The command that confirmed each seller key, and the bag its answer named.
   * His console writes the return only after hearing the answer, so a lost
   * answer comes back as the same command — after the course has closed too,
   * when only the closed course's record is left to answer it. One per
   * seller key, so never more than the bag's articles.
   */
  confirmations?: { commandId: string; orderIds: string[] }[];
  /** The two arms on custody: 'pending' until both answered ok. */
  armPhase: 'pending' | 'done';
  armAttempts: number;
  armRest: 'none' | 'no_config';
}

interface ProjectionsSnapshot {
  funding: Record<string, FundingFact>;
  readiness: Record<string, ReadinessFact>;
  /** COLIS-FOURNISSEUR-1 — orderId → the package its funding fact named. Write-once. */
  colis?: Record<string, ColisMembership>;
  /** COLIS-2 — the package articles the founder retired one by one. */
  retires?: Record<string, true>;
  /** The orders retired whole, as releases before the cold record alone kept
   *  them: read once on wake, copied cold, and dropped at the next save. */
  retiresEntiers?: Record<string, true>;
}

/** COLIS-FOURNISSEUR-1 — one course carrying a package (see SNAP_COLIS_COURSES). */
interface ColisCourse {
  packageId: string;
  orderIds: string[];
  reglement: Record<string, Reglement>;
}

interface RiderCodeRecord {
  readonly riderId: string;
  readonly mintedAt: string;
}

const isStr = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const isIso = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v));

/**
 * How far ahead of THIS Worker's clock a producer fact may be dated. Shop+ and
 * Boutik+ stamp `asOf` with their own Worker's clock — two server clocks,
 * never a phone — so honest skew is seconds. The intake keeps the newest fact
 * per order, so a fact dated further ahead would outrank every true fact after
 * it; this bound keeps a stamped-ahead fact from outranking a true one for
 * longer than this window. Refused by name (422), never acknowledged: both
 * senders keep a refused row pending and retry it.
 */
const AS_OF_MAX_AHEAD_MS = 5 * 60_000;
const dateEnAvance = (asOf: string): boolean => Date.parse(asOf) > Date.now() + AS_OF_MAX_AHEAD_MS;

/**
 * Why a funding fact is acknowledged but not applied, or null to apply it. A
 * cancel is final on this wire (Shop+ sends it once, after the order's one
 * « funded », when the supplier refuses): it lands over a non-cancel fact of
 * ANY age, so no earlier fact's date can outrank it, and no later non-cancel
 * fact re-opens admission (SE-I02). Otherwise an older redelivery never wins.
 */
function financementIgnore(stored: FundingFact | undefined, incoming: FundingFact): 'older_fact_ignored' | 'order_cancelled' | null {
  if (stored === undefined) return null;
  if (incoming.status === 'cancelled' && stored.status !== 'cancelled') return null;
  if (Date.parse(incoming.asOf) < Date.parse(stored.asOf)) return 'older_fact_ignored';
  if (stored.status === 'cancelled' && incoming.status !== 'cancelled') return 'order_cancelled';
  return null;
}

/**
 * THE FOUNDER'S ALERTS (Execution Contract §6: « a ready package has no task
 * past SLA · a package has an impossible custody sequence · evidence is
 * uploaded but not validated »). Custody raises its two over
 * `/produce/alerte`; each is stored here once, first wins. The ready parcel's
 * is computed from this book at each read. Only the founder closes one, on
 * the ops door, and a closed alert stays closed.
 */
const ALERTE_PREFIX = 'alerte:v1:';
const ALERTE_ACK_PREFIX = 'alerte-ack:v1:';
/** One page of the whole alert history: the size the fleet desk reads its lines by (`/ops/flotte`). */
const HISTORIQUE_ALERTES_PAGE = 200;
/**
 * How long a ready parcel may wait with no course before it is a problem: the
 * 60 minutes of runbook 03's window, the same number Boutik+ holds itself to
 * (`fulfillment-aging-policy.v2`, `readyPackageNoTaskMin`). Written here only.
 */
const PRET_SANS_COURSE_MS = 60 * 60_000;
/** The six ways a custody file fails to vouch for itself — the only details an
 *  impossible-custody alert may carry. */
const RAISONS_GARDE = [
  'existing_command_log_without_chain',
  'head_missing_for_existing_record',
  'chain_tampered',
  'command_log_tampered',
  'replay_diverged',
  'chain_does_not_name_this_object',
];
/** The messages custody may say did not reach their person — the only words a
 *  message-not-delivered alert may carry. */
const MESSAGES_NON_LIVRES = ['livraison', 'refus', 'transit', 'perdu'];
const idAlerte = (v: unknown): v is string => isStr(v) && v.length <= 256;

/** One alert as the founder reads it. `detail` only on impossible_custody,
 *  `message` only on message_not_delivered. */
interface AlerteVue {
  id: string;
  scenario:
    | 'ready_package_no_task' | 'impossible_custody' | 'evidence_not_validated_aging' | 'door_paid_then_refused' | 'door_paid_but_course_refused'
    | 'message_not_delivered' | 'producer_actor_mismatch' | 'order_cancelled_after_seal'
    | 'pickup_check_locked' | 'drop_code_locked' | 'return_handover_locked';
  orderId: string;
  message?: string;
  packageId?: string;
  orderIds?: string[];
  taskId?: string;
  since: string;
  detail?: string;
}
interface AlerteAck {
  acknowledgedAt: string;
  acknowledgedBy: string;
}
type AlerteStockee = AlerteVue & { recuAt: string } & Partial<AlerteAck>;
const VERROUS_ALERTE: readonly AlerteVue['scenario'][] = ['pickup_check_locked', 'drop_code_locked', 'return_handover_locked'];

/**
 * Custody's alert, read strictly: the canonical event, its name, and for each
 * scenario exactly the payload keys custody writes — anything else is a
 * producer bug and is refused (400), never stored half-read. `since` is
 * custody's own instant: when it first saw the damage, or when it recorded
 * the evidence.
 */
function lireAlerte(raw: unknown): AlerteVue | null {
  const parsed = PlatformEventSchema.safeParse(raw);
  if (!parsed.success || parsed.data.name !== 'reconciliation.alert.v1') return null;
  const p = parsed.data.payload;
  const orderId = p['order_id'];
  if (!idAlerte(orderId)) return null;
  const seules = (keys: readonly string[]): boolean => Object.keys(p).every((k) => keys.includes(k));
  const facultatif = (k: string): boolean => p[k] === undefined || idAlerte(p[k]);
  if (p['scenario'] === 'impossible_custody') {
    const detail = p['detail'];
    const since = parsed.data.envelope.serverTime;
    if (!seules(['scenario', 'order_id', 'package_id', 'task_id', 'detail']) || !facultatif('package_id') || !facultatif('task_id')) return null;
    if (typeof detail !== 'string' || !RAISONS_GARDE.includes(detail) || !isIso(since)) return null;
    return {
      id: `impossible_custody:${orderId}`,
      scenario: 'impossible_custody',
      orderId,
      ...(p['package_id'] !== undefined ? { packageId: p['package_id'] as string } : {}),
      ...(p['task_id'] !== undefined ? { taskId: p['task_id'] as string } : {}),
      since,
      detail,
    };
  }
  if (p['scenario'] === 'evidence_not_validated_aging') {
    const since = p['submitted_at'];
    const age = p['age_min'];
    if (!seules(['scenario', 'order_id', 'task_id', 'submitted_at', 'age_min']) || !facultatif('task_id')) return null;
    if (!isIso(since) || typeof age !== 'number' || !Number.isSafeInteger(age) || age < 0) return null;
    return {
      id: `evidence_not_validated_aging:${orderId}`,
      scenario: 'evidence_not_validated_aging',
      orderId,
      ...(p['task_id'] !== undefined ? { taskId: p['task_id'] as string } : {}),
      since,
    };
  }
  // Her door payment beside a parcel not handed over: the line names the
  // order and custody's instant only — no amount, no fault, no person.
  if (p['scenario'] === 'door_paid_then_refused') {
    const since = parsed.data.envelope.serverTime;
    if (!seules(['scenario', 'order_id', 'reason_code']) || p['reason_code'] !== 'change_of_mind' || !isIso(since)) return null;
    return { id: `door_paid_then_refused:${orderId}`, scenario: 'door_paid_then_refused', orderId, since };
  }
  if (p['scenario'] === 'door_paid_but_course_refused') {
    const since = parsed.data.envelope.serverTime;
    if (!seules(['scenario', 'order_id', 'fault_class', 'fee_retained'])) return null;
    if (p['fault_class'] !== 'unknown' && !FaultClassSchema.safeParse(p['fault_class']).success) return null;
    if (typeof p['fee_retained'] !== 'boolean' || !isIso(since)) return null;
    return { id: `door_paid_but_course_refused:${orderId}`, scenario: 'door_paid_but_course_refused', orderId, since };
  }
  // A lock custody set after five wrong tries (founder's card « Lock it, you
  // unlock »): one row per lock, named by custody's instant, so a lock set
  // again after his unlock is a new row and the one he closed stays closed.
  // The count is checked to be whole, never kept: no code, no person.
  const verrou = p['scenario'];
  if (verrou === 'pickup_check_locked' || verrou === 'drop_code_locked' || verrou === 'return_handover_locked') {
    const since = parsed.data.envelope.serverTime;
    const refusals = p['refusals'];
    if (!seules(['scenario', 'order_id', 'refusals']) || typeof refusals !== 'number' || !Number.isSafeInteger(refusals) || refusals < 1 || !isIso(since)) return null;
    return { id: `${verrou}:${orderId}:${since}`, scenario: verrou, orderId, since };
  }
  // A door payment custody refused because it did not come from the payment
  // provider: the sender is read to check the alert is whole, never kept.
  if (p['scenario'] === 'producer_actor_mismatch') {
    const since = parsed.data.envelope.serverTime;
    if (!seules(['scenario', 'event_name', 'order_id', 'actor', 'expected_class', 'actor_class'])) return null;
    if (p['event_name'] !== 'payment.door_leg_confirmed.v1' || p['expected_class'] !== 'payment_provider') return null;
    // The sender is whatever the refused signal claimed, of any length: it is
    // only checked to be there, so a long name cannot keep the line from him.
    if (!isStr(p['actor']) || !idAlerte(p['actor_class']) || !isIso(since)) return null;
    return { id: `producer_actor_mismatch:${orderId}`, scenario: 'producer_actor_mismatch', orderId, since };
  }
  // One of custody's messages that did not reach its person: one line per
  // order and message, since custody's instant. It repairs and decides nothing.
  if (p['scenario'] === 'message_not_delivered') {
    const message = p['message'];
    const since = parsed.data.envelope.serverTime;
    if (!seules(['scenario', 'order_id', 'message'])) return null;
    if (typeof message !== 'string' || !MESSAGES_NON_LIVRES.includes(message) || !isIso(since)) return null;
    return { id: `message_not_delivered:${orderId}:${message}`, scenario: 'message_not_delivered', orderId, message, since };
  }
  return null;
}

/** The founder's view of a stored alert: what it is, and the ack once he gave it. */
function vueAlerte(stored: AlerteStockee): AlerteVue {
  const { recuAt: _recu, acknowledgedAt: _at, acknowledgedBy: _by, ...vue } = stored;
  return vue;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** CSPRNG code over an unambiguous alphabet, grouped for voice handover —
 * the boutik supplier-code pattern. Never the seedable Math generator
 * (the mint-path entropy gate bans it repo-wide). */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
/** Six characters, grouped for the voice — the rider SAYS this across a
 * market stall; the supplier types it. Same unambiguous alphabet as the
 * personal codes, same CSPRNG law (the entropy gate binds repo-wide). */
function mintCodeRamassage(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  let raw = '';
  for (let i = 0; i < bytes.length; i += 1) raw += CODE_ALPHABET[(bytes[i] as number) % CODE_ALPHABET.length];
  return `${raw.slice(0, 3)}-${raw.slice(3, 6)}`;
}

/** What the supplier TYPES vs what was minted: case and separators forgiven,
 * the characters themselves never. */
function normaliseCodeRamassage(v: string): string {
  return v.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function mintRiderCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  let raw = '';
  for (let i = 0; i < bytes.length; i += 1) raw += CODE_ALPHABET[(bytes[i] as number) % CODE_ALPHABET.length];
  return `SR-${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

/** VRAI-ROUTE — the machine-carried pickup code: the SAME `XXX-XXX` shape as
 *  the ramassage code (the wire contract the rider app parses), minted
 *  independently. Single-use at custody's registry; presented only by the
 *  app, inside an authenticated verification act. */
function mintCodeVerification(): string {
  return mintCodeRamassage();
}

/**
 * ⚠ ROUTE-DIRECTE (founder ruling 2026-08-10) — THE SEAL STOPPED BEING A
 * SCREEN. « terminate that sealing code and the sealing photo proof
 * requirement … after the code is confirmed from supplier the next screen is
 * prendre la route ».
 *
 * So the seal id is MACHINE-CARRIED, exactly as he already ruled the pickup
 * code to be: minted here at dispatch, delivered on `/rider/moi`, presented by
 * the app inside an authenticated `beginCustody`. The rider never reads it,
 * never types it, and no screen displays it.
 *
 * ⚠ A DELIBERATELY DIFFERENT SHAPE from `XXX-XXX`. The pickup code and the
 * seal ride the same read, and « the four secrets are never substituted » —
 * so they must not be confusable for a parser, a log, or a human reading a
 * bug report. `SC-XXXX-XXXX` cannot be mistaken for a pickup code, and the
 * app's parser refuses each against its own shape.
 *
 * It is NOT one of §5.6's four secrets (custody-spine says so where it binds
 * the seal on first use), and its job is identity, not secrecy: single-use at
 * the registry, and equality-checked against the delivery evidence at the door.
 * Minting it server-side is what makes it survive an app restart — the value
 * arrives fresh on every `/rider/moi`, so a killed phone can still finish the
 * remise instead of hitting « il manque des repères ».
 */
function mintCodeScelle(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  let raw = '';
  for (let i = 0; i < bytes.length; i += 1) raw += CODE_ALPHABET[(bytes[i] as number) % CODE_ALPHABET.length];
  return `SC-${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

/**
 * RETOUR-VIVANT-1 — the RETURN seal (Séra §6.4: a refused item is « re-sealed
 * in a return bag with a new return-seal »). Minted beside the outbound seal,
 * carried on the same read from the first poll, presented by the rider's
 * return-open act and registered by custody as `return_seal`. Its OWN shape
 * (`RS-XXXX-XXXX`), so neither the outbound seal nor a pickup code can ever
 * stand in for it — the parser refuses each against its own bound.
 */
function mintCodeScelleRetour(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  let raw = '';
  for (let i = 0; i < bytes.length; i += 1) raw += CODE_ALPHABET[(bytes[i] as number) % CODE_ALPHABET.length];
  return `RS-${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

/** Single-package pilot (founder ruling 3): the package id custody's chain
 *  was opened with IS the order's own. Minted in one place so the rider's
 *  session and the produce wire can never disagree about it. */
function packageIdOf(orderId: string): string {
  return `pkg-${orderId}`;
}

/** The one 401 — IDENTICAL to the router's, for every rider-door rejection. */
function unauthorized(): Response {
  return Response.json({ error: 'unauthorized' }, { status: 401 });
}

function malformed(field?: string): Response {
  return Response.json(field === undefined ? { ok: false, reason: 'malformed' } : { ok: false, reason: 'malformed', field }, { status: 400 });
}

/** MESSAGES-PARTAGES-1 — the field a message that is not its canon shape is
 *  refused on: the field of the first problem the shape reports, which is
 *  always a field that is actually wrong. */
function champRefuse(issues: readonly { readonly code: string; readonly path: readonly PropertyKey[]; readonly keys?: readonly string[] }[]): string | undefined {
  const premier = issues[0]!;
  const champ = premier.code === 'unrecognized_keys' ? premier.keys?.[0] : premier.path[0];
  return champ === undefined ? undefined : String(champ);
}

/** An answer this Worker composed that is not its canon shape: thrown into the
 *  object's own catch (500, `request_failed`), named so the line says why. */
function formeRefusee(): Error {
  const e = new Error('shape_refused');
  e.name = 'shape_refused';
  return e;
}

const ACTIVE_ASSIGNMENT_STATUSES = ['active_unacknowledged', 'ack_pending_offline', 'acknowledged'];

/** The area of a stored location, and nothing else of it. */
function zoneSeule(location: unknown): { zone: string } | null {
  const zone = location !== null && typeof location === 'object' ? (location as Record<string, unknown>)['zone'] : undefined;
  return typeof zone === 'string' ? { zone } : null;
}

/**
 * COURSE-BRIEF — the media the rider is briefed with, per task.
 * `preuvePhotoRefs` is what the supplier photographed at readiness; the
 * pickup check-up is answered against it. `repereAudioRef` is the buyer's
 * recorded landmark (Law 5: recorded audio, never synthesized).
 */
interface CourseBrief {
  readonly repereAudioRef?: string;
  readonly preuvePhotoRefs: readonly string[];
  /**
   * COLIS-FOURNISSEUR-1 — what each article of a package IS, in words the
   * rider can say at the door (« le pagne », « les sandales »): the only way
   * to refuse ONE article and keep the rest is to know which is which. A
   * product name, never a price (riders never see money).
   */
  readonly articles?: readonly { orderId: string; libelle: string }[];
  /**
   * The supplier's shop (founder, 2026-12-24, « Yes, before the first
   * customer »): where the rider goes first, and the phone he may call there.
   * A copy taken when the course is composed; absent when Boutik+ holds no
   * place for that supplier. Never the supplier's name.
   */
  readonly ramassage?: LieuDeRamassage;
}

interface LieuDeRamassage {
  readonly location: Location;
  /** '' when the supplier's card has none. */
  readonly telephone: string;
}

/** A media pointer, and nothing else: no scheme, no host, no traversal. The
 *  app appends it to its OWN media base, so a ref that could escape the
 *  bucket would be a ref that could point the rider at anything. */
// CONTRACT-CERTIFIED to the media service's real key shape
// (`media-service/src/media-key.ts`): `media/<uuid-v4>` and nothing else.
// A wider bound let a ref through that the bucket can only 404 — a broken
// image on a rider's phone instead of a refusal the founder can see.
const MEDIA_REF = /^media\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MAX_BRIEF_PHOTOS = 4;
function isMediaRef(v: unknown): v is string {
  return typeof v === 'string' && MEDIA_REF.test(v) && !v.includes('..');
}

/** A short printable line: a product name, never a paragraph or a control byte. */
function isLibelle(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  const t = v.trim();
  if (t === '' || t.length > MAX_LIBELLE) return false;
  for (let i = 0; i < t.length; i += 1) {
    const c = t.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return false;
  }
  return true;
}

/** A phone the rider's button can dial: '' for none, else digits and the marks
 *  people write between them, one leading +. */
function isTelephone(v: unknown): v is string {
  if (v === '') return true;
  return typeof v === 'string' && v.length >= 6 && v.length <= 32 && /^\+?[0-9 .()-]+$/.test(v) && v.replace(/\D/g, '').length >= 6;
}

/** The shop's place on a compose, in the canon's own Location shape, its map
 *  point on the globe as the buyer's is. `undefined` when none was sent. */
function lireRamassage(raw: unknown): LieuDeRamassage | 'malformed' | undefined {
  if (raw === undefined) return undefined;
  if (raw === null || typeof raw !== 'object') return 'malformed';
  const { location, telephone, ...reste } = raw as Record<string, unknown>;
  if (Object.keys(reste).length > 0 || !isTelephone(telephone) || location === null || typeof location !== 'object') return 'malformed';
  const l = location as Record<string, unknown>;
  const rogne = (v: unknown): unknown => (typeof v === 'string' ? v.trim() : v);
  const lieu = LocationSchema.safeParse({ ...l, zone: rogne(l['zone']), landmark: rogne(l['landmark']), directions: rogne(l['directions']), maskedRelay: rogne(l['maskedRelay']) });
  if (!lieu.success) return 'malformed';
  const pin = lieu.data.pin;
  if (pin !== undefined && !(Math.abs(pin.lat) <= 90 && Math.abs(pin.lng) <= 180)) return 'malformed';
  return { location: lieu.data, telephone };
}

/** COLIS-FOURNISSEUR-1 — the article names of a package's brief, each naming
 *  one of its orders once. `undefined` when none were sent. */
function lireArticles(raw: unknown, duColis: readonly string[]): { orderId: string; libelle: string }[] | 'malformed' | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length > duColis.length) return 'malformed';
  const vus = new Set<string>();
  const out: { orderId: string; libelle: string }[] = [];
  for (const a of raw) {
    if (a === null || typeof a !== 'object') return 'malformed';
    const orderId = (a as Record<string, unknown>)['orderId'];
    const libelle = (a as Record<string, unknown>)['libelle'];
    if (typeof orderId !== 'string' || !duColis.includes(orderId) || vus.has(orderId) || !isLibelle(libelle)) return 'malformed';
    vus.add(orderId);
    out.push({ orderId, libelle: libelle.trim() });
  }
  return out;
}

/** What this object reaches outward for — the custody Worker's producer door.
 *  TRANSPORT over a service binding; the door still gates on the secret. */
export interface LogisticsObjectEnv {
  readonly CUSTODY?: { fetch(request: Request): Promise<Response> };
  /** The key to custody's `/produce/*` door; `wrangler secret put`, the
   *  founder's alone. Unset ⇒ the outbox rests honestly, nothing is lost. */
  readonly SERA_PRODUCE_SECRET?: string;
  /** The media Worker's audio door (`AudioRead`), reachable only through this
   *  binding: the buyer's voice note is served to her accepted rider through
   *  `/rider/repere-audio`, never from an open link. Unbound ⇒ that door 404s. */
  readonly MEDIA_AUDIO?: { fetch(request: Request): Promise<Response> };
}

/* ═══ THE SERVICE'S LOG — one line per fault, never a person's data ═══ */

const SERVICE_NAME = 'logistics-service';

/**
 * The order shape Shop+ mints (its storefront's `FORME_ID.orderId`). A fault
 * line names an order only when the value has this exact shape, so an id a
 * producer made up never reaches the log, whatever it holds.
 */
const FORME_ORDRE = /^ord-quote-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The order a fault line may carry: in its minted shape, else none. */
function idJournal(id: unknown): { orderId: string } | Record<string, never> {
  return typeof id === 'string' && FORME_ORDRE.test(id) ? { orderId: id } : {};
}

/** The service's logger on the order's own chain, else on a fresh one. */
function journalService(id?: unknown): Logger {
  const ids = idJournal(id);
  return createLogger({ service: SERVICE_NAME, correlationId: 'orderId' in ids ? `corr-${ids.orderId}` : crypto.randomUUID() });
}

export async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const keyBytes = crypto.getRandomValues(new Uint8Array(32));
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  const [da, db] = await Promise.all([
    crypto.subtle.sign('HMAC', key, enc.encode(a)),
    crypto.subtle.sign('HMAC', key, enc.encode(b)),
  ]);
  const va = new Uint8Array(da);
  const vb = new Uint8Array(db);
  let diff = 0;
  for (let i = 0; i < va.length; i += 1) diff |= (va[i] as number) ^ (vb[i] as number);
  return diff === 0;
}

/** An error's class name only: its message can carry the very data it failed on. */
export function nomErreur(e: unknown): string {
  return e instanceof Error ? e.name : 'non_error';
}

/** Why a wire's try did not deliver: custody's status (never its body), or a plain reason. */
type Panne = { readonly status: number } | { readonly reason: 'no_answer' | 'timeout' | 'not_configured' | 'no_supplier' };

function panneDe(res: Response): Panne {
  return { status: res.status };
}

function panneJetee(e: unknown): Panne {
  return { reason: e instanceof Error && e.name === 'TimeoutError' ? 'timeout' : 'no_answer' };
}

/** A refused key and a rest that waits on a person: error. Every other miss retries: warn. */
function niveauPanne(p: Panne): 'warn' | 'error' {
  if ('status' in p) return p.status === 401 || p.status === 403 ? 'error' : 'warn';
  return p.reason === 'not_configured' || p.reason === 'no_supplier' ? 'error' : 'warn';
}

export class LogisticsDO {
  private loaded = false;
  /** Times memory was loaded from storage: a request that sees this move while
   *  it waits made its change on a copy that is gone (see `fetch`). */
  private chargements = 0;
  private leaseState: LeaseAuthorityState = emptyLeaseState();
  private fundingFacts: Record<string, FundingFact> = {};
  private readinessFacts: Record<string, ReadinessFact> = {};
  /** COURSE-BRIEF, keyed by taskId — beside the canon task, never on it. */
  private briefs: Record<string, CourseBrief> = {};
  /** RAMASSAGE — assignmentId → the handover code its rider's app shows, and
   *  (VRAI-ROUTE) the instant the supplier CONFIRMED it, first-wins. */
  private ramassage: Record<string, { code: string; confirmeAt?: string }> = {};
  /** VRAI-ROUTE — assignmentId → the machine-carried pickup code, and
   *  (ROUTE-DIRECTE) the machine-carried seal id minted with it. `scelle` is
   *  OPTIONAL on the type so a snapshot written before this field restores
   *  without inventing one — a course composed then answers `null` and says so
   *  rather than sealing with a value nobody minted. */
  private codesVerification: Record<string, { code: string; scelle?: string; scelleRetour?: string }> = {};
  /** VRAI-ROUTE — orderId → its producer row on the road into custody. */
  private custodyOutbox: Record<string, CustodyProduceRow> = {};
  /** RETOUR-VIVANT-1 — keyed by assignmentId, like the ramassage handshake. */
  private retours: Record<string, RetourRow> = {};
  /** REPROGRAMMATION-1 — the reprogram door's replay ledger, by command_id. */
  private reprogrammations: Record<string, { orderId: string; taskId: string }> = {};
  /** REPROGRAMMATION-2 — the dispatcher's return decisions, by assignmentId. */
  private retourDecide: Record<string, { orderId: string; decideAt: string }> = {};
  /** MANIFESTE-1 — orderId → custody's last dated answer on its custodian. */
  private custodyFacts: Record<string, CustodianFact> = {};
  /** SE3.2 — riderId → the dispatcher's pending end-shift exception. */
  private finDeService: Record<string, FinDeServiceRow> = {};
  /** FLOTTE-1 — the fleet book's hot value; its history is one stored row per item (FLOTTE-BORNÉE-1). */
  private flotte: FlotteChaude = FLOTTE_CHAUDE_VIDE;
  /** COLIS-FOURNISSEUR-1 — orderId → its package, as its funding fact said. */
  private colisDe: Record<string, ColisMembership> = {};
  /** COLIS-FOURNISSEUR-1 — assignmentId → the package that course carries. */
  private colisCourses: Record<string, ColisCourse> = {};
  /** COLIS-2 — package articles retired alone: they stay behind like a
   *  cancelled one, and their package-mates still travel. */
  private retires: Record<string, true> = {};
  /** REPROGRAMMATION-2 — when each live course's custody wires were last
   *  asked to revive (in memory: a throttle, never a fact). */
  private wiresRevivedAt: Record<string, number> = {};
  /** When each order's road into custody was last woken by a read
   *  (`reveillerProduce`), on the revivals' own pace but apart from them: a
   *  wake never postpones a revival (in memory: a throttle, never a fact). */
  private reveilleAt: Record<string, number> = {};
  /** When custody was last asked about each paid order no live course
   *  carries (`gardiensFrais`; in memory: a throttle, never a fact). */
  private gardesHorsCourseAt: Record<string, number> = {};
  /**
   * The accepted courses « Reprendre » is deciding on, between custody's two
   * reads (in memory only: a crash drops it, and the course is simply
   * accepted again). While a course is here, custody hears it is not
   * accepted, so no check or seal can start on it until the take-back has
   * decided.
   */
  private reprisesEnCours = new Set<string>();
  /** The articles of a bag the funding door is cancelling, between custody's
   *  reads (in memory only, as above): custody hears none of them is
   *  accepted, so no check or seal of one lands meanwhile. */
  private annulationsEnCours = new Set<string>();
  /** Records and pointers to store in the next persist batch (see COURSE_PREFIX). */
  private aEcrire: Record<string, unknown> = {};
  /** The requests a door answered without changing any hot value (a stall or
   *  return code that confirms nothing new): the save after the route skips
   *  them as it skips SANS_SAUVEGARDE. Per request, never one flag on the
   *  object, so a request answered meanwhile can never lend another its skip. */
  private inchanges = new WeakSet<Request>();
  /**
   * The OPEN SOS incidents and the OPEN stored alerts, read once at load and
   * kept by every write that changes one (the SOS store, the three alert
   * writes). The founder's reads and the SOS limits then never rescan what
   * was answered. Nothing new is stored: a reload rebuilds both from storage.
   */
  private sosOuverts = new Map<string, SosIncident>();
  private alertesStockeesOuvertes = new Map<string, AlerteStockee>();
  /** The orders custody ever told the founder are locked, closed alert or not, and those a board read found so. */
  private verrousNommes = new Set<string>();
  /** The instant the 30-day sweep last set the alarm to (`CLE_REVEIL`, read at load). */
  private reveilBalayage: number | null = null;
  private queue!: ReadyQueue;
  private reschedules!: RescheduleBook;
  private registry!: RiderRegistry;
  private witness!: GrantedLeaseWitness;
  private book!: AssignmentBook;
  private dispatch!: LeasedDispatch;

  constructor(
    private readonly state: DurableObjectState,
    private readonly env: LogisticsObjectEnv = {},
  ) {}

  /** The async boundary of leased-assignment.ts, satisfied in-object: the
   * SAME pure decideLease, against THIS object's one lease state. The DO's
   * input gate is the serialization; persistence happens once per request. */
  private readonly authority: LeaseAuthority = {
    send: (cmd: LeaseCommand) => {
      const decision = decideLease(this.leaseState, cmd);
      if (decision.ok && !decision.idempotentReplay) this.leaseState = decision.state;
      return Promise.resolve(decision);
    },
  };

  private projections(): IntakeProjections {
    return {
      funding: {
        check: (orderId: string): FundingCheck =>
          this.fundingFacts[orderId] ?? { status: 'unknown', paymentMode: 'NONE', asOf: ABSENT_AS_OF, stale: true },
      },
      readiness: {
        check: (orderId: string): ReadinessCheck =>
          this.readinessFacts[orderId] ?? { ready: false, asOf: ABSENT_AS_OF, stale: true },
      },
      colis: {
        voyageurs: (orderId: string) => this.voyageursDe(orderId),
        nommeLaCourse: (orderId: string) => {
          const course = this.courseDe(orderId);
          if (course === undefined || course.orderId !== orderId || this.colisCourses[course.assignmentId]?.reglement[orderId] !== 'non_enlevee') return false;
          // Only the course's own next passage passes under that name: admitted
          // while its reschedule is open, and checked again just before the
          // course moves onto it, after the reschedule was consumed.
          return (
            this.reschedules.openFor(orderId) !== undefined ||
            this.queue.queuedTasks().some((q) => q.orderId === orderId && this.reschedules.priorTaskIdsOf(q.task.id).includes(course.taskId))
          );
        },
      },
    };
  }

  /** COLIS-FOURNISSEUR-1 — the orders this order's package still carries. */
  private voyageursDe(orderId: string): string[] | 'incomplet' {
    // COLIS-2 — an article the founder retired alone reads as cancelled: its
    // funding fact is gone, and « unheard » would hold the rest of the bag.
    return voyageurs(orderId, this.colisDe, (id) => (this.retires[id] === true ? 'cancelled' : this.fundingFacts[id]?.status));
  }

  /** COLIS-FOURNISSEUR-1 — every order a course carries (the first names it). */
  private ordresDeCourse(assignment: { assignmentId: string; orderId: string }): string[] {
    return this.colisCourses[assignment.assignmentId]?.orderIds ?? [assignment.orderId];
  }

  /**
   * The ONE course of a settled package closes on how its articles ended:
   * lost if any was declared lost, home if any went home, delivered otherwise
   * (founder ruling 2026-12-01 — nothing pays by the course's outcome).
   */
  private fermerColis(orderId: string, colis: ColisCourse, at: string) {
    if (colis.orderIds.some((id) => colis.reglement[id] === 'perdue')) return this.dispatch.declareLost(orderId, at);
    if (colis.orderIds.some((id) => colis.reglement[id] === 'retournee')) return this.dispatch.returnToSupplier(orderId, at);
    return this.dispatch.deliver(orderId, at);
  }

  /** The articles of a course neither in its return bag nor settled: what the rider still carries undecided. */
  private horsDuSac(assignment: { assignmentId: string; orderId: string }): string[] {
    const sac = this.retours[assignment.assignmentId];
    const dansLeSac = sac?.orderIds ?? (sac !== undefined ? [sac.orderId] : []);
    const reglement = this.colisCourses[assignment.assignmentId]?.reglement ?? {};
    return this.ordresDeCourse(assignment).filter((id) => !dansLeSac.includes(id) && reglement[id] === undefined);
  }

  /**
   * A package partly going home — an article in the return bag, or already
   * handed back — may only go home (founder ruling 2026-12-01; SE3: one
   * pickup, one drop, one current stop): no passage is fixed over it.
   */
  private colisEnRetour(assignment: { assignmentId: string; orderId: string }): boolean {
    const colis = this.colisCourses[assignment.assignmentId];
    if (colis === undefined) return false;
    const sac = this.retours[assignment.assignmentId];
    return sac !== undefined || colis.orderIds.some((id) => colis.reglement[id] === 'retournee');
  }

  /** The founder's « à préparer » list: every paid, ready order with no
   *  course, one line per package. `/ops/a-preparer` answers it, and the
   *  ready-parcel alert reads the same lines. */
  private lignesAPreparer() {
    const withTask = new Set(
      this.queue
        .snapshot()
        // COURSE-REPRISE: a taken-back course leaves its order TASK-LESS in
        // every sense that matters — it must reappear here or the founder
        // can never re-compose it. ONLY that status is exempt: a
        // closed_rescheduled order is replaced by its follow-up task
        // automatically and must not surface twice.
        .tasks.filter(([, queued]) => queued.status !== 'closed_taken_back')
        .map(([, queued]) => queued.orderId),
    );
    // COLIS-FOURNISSEUR-1 — a package's course covers every order in it.
    for (const id of [...withTask]) {
      const v = this.voyageursDe(id);
      if (Array.isArray(v)) for (const membre of v) withTask.add(membre);
    }
    const pret = (orderId: string): boolean => {
      const fact = this.fundingFacts[orderId];
      // PORTE-DISPATCH (2026-08-13): the SAME two-mode admission as the
      // compose gate (ADMITTED_PAYMENT_MODES) — a funded+ready door order
      // must appear on the founder's list; an unknown mode stays off it.
      if (fact === undefined || fact.status !== 'funded' || fact.stale || !ADMITTED_PAYMENT_MODES.includes(fact.paymentMode)) return false;
      const readiness = this.readinessFacts[orderId];
      return readiness !== undefined && readiness.ready && !readiness.stale;
    };
    const attente = Object.entries(this.fundingFacts)
      .flatMap(([orderId, fact]) => {
        if (withTask.has(orderId) || !pret(orderId)) return [];
        /**
         * COLIS-FOURNISSEUR-1 — a package is ONE line, under its first
         * travelling order, and only once EVERY order in it is paid and
         * ready: the founder composes one course for the whole bag, never
         * half of it.
         */
        const voyage = this.voyageursDe(orderId);
        if (voyage === 'incomplet' || voyage[0] !== orderId || !voyage.every(pret)) return [];
        const colis = this.colisDe[orderId];
        return [{
          orderId,
          paymentMode: fact.paymentMode,
          fundedAsOf: fact.asOf,
          readyAsOf: this.readinessFacts[orderId]?.asOf ?? null,
          ...(colis !== undefined && voyage.length > 1 ? { colis: { packageId: colis.packageId, orderIds: voyage } } : {}),
        }];
      })
      .sort((a, b) => (a.orderId < b.orderId ? -1 : 1));
    return attente;
  }

  /**
   * The ready parcels that have waited the window with no course: one per
   * « à préparer » line. The wait counts from the LATEST instant the line's
   * facts carry — each order's funding and readiness `asOf`, and the moment a
   * course carrying it was taken back, which starts a new episode with a new
   * id. Those `asOf` are the producers' own clocks (Séra stores no receive
   * time), so a fact that arrives late makes the alert earlier, never later.
   */
  private alertesPret(nowMs: number): AlerteVue[] {
    const reprises = this.book
      .snapshot()
      .assignments.map(([, r]) => r)
      .filter((r) => r.status === 'taken_back_by_dispatch' && r.takenBackAt !== undefined);
    return this.lignesAPreparer().flatMap((ligne) => {
      const orderIds = 'colis' in ligne && ligne.colis !== undefined ? ligne.colis.orderIds : [ligne.orderId];
      const instants = [
        ...orderIds.flatMap((id) => [this.fundingFacts[id]?.asOf, this.readinessFacts[id]?.asOf]),
        ...reprises.filter((r) => this.ordresDeCourse(r).some((id) => orderIds.includes(id))).map((r) => r.takenBackAt),
      ].filter(isIso);
      const since = instants.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));
      if (nowMs - Date.parse(since) < PRET_SANS_COURSE_MS) return [];
      return [{
        id: `ready_package_no_task:${ligne.orderId}:${since}`,
        scenario: 'ready_package_no_task' as const,
        orderId: ligne.orderId,
        ...('colis' in ligne && ligne.colis !== undefined ? { packageId: ligne.colis.packageId, orderIds } : {}),
        since,
      }];
    });
  }

  /** Every open alert: custody's stored ones not yet closed, and the ready
   *  parcels whose episode the founder has not closed — oldest first. */
  private async alertesOuvertes(): Promise<AlerteVue[]> {
    const stored = [...this.alertesStockeesOuvertes.values()].map(vueAlerte);
    const pret = this.alertesPret(Date.now());
    const closes = new Set<string>();
    for (let k = 0; k < pret.length; k += 128) {
      const keys = pret.slice(k, k + 128).map((a) => `${ALERTE_ACK_PREFIX}${a.id}`);
      for (const key of (await this.state.storage.get(keys)).keys()) closes.add(key);
    }
    return [...stored, ...pret.filter((a) => !closes.has(`${ALERTE_ACK_PREFIX}${a.id}`))]
      .sort((a, b) => Date.parse(a.since) - Date.parse(b.since) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  /**
   * Every alert the object keeps, in storage order, a page at a time: the
   * ready parcels the founder closed (`alerte-ack:v1:`), then custody's alerts
   * open or closed (`alerte:v1:`) — two prefixes, so `alerte-stockage:v1`
   * between them is never read as one. `suite` is the last key of a full page
   * when more follow, null on the last. An older release ignores the query
   * and answers the open list, without `suite`.
   */
  private async historiqueAlertes(apres: string | undefined): Promise<{ alertes: Array<AlerteVue & Partial<AlerteAck>>; suite: string | null }> {
    const lignes: Array<[string, AlerteStockee]> = [];
    for (const prefix of [ALERTE_ACK_PREFIX, ALERTE_PREFIX]) {
      if (prefix === ALERTE_ACK_PREFIX && apres?.startsWith(ALERTE_PREFIX) === true) continue;
      const lot = await this.state.storage.list<AlerteStockee>({
        prefix,
        ...(apres?.startsWith(prefix) === true ? { startAfter: apres } : {}),
        limit: HISTORIQUE_ALERTES_PAGE + 1 - lignes.length,
      });
      lignes.push(...lot.entries());
      if (lignes.length > HISTORIQUE_ALERTES_PAGE) break;
    }
    const page = lignes.slice(0, HISTORIQUE_ALERTES_PAGE);
    return {
      alertes: page.map(([, { recuAt: _recu, ...alerte }]) => alerte),
      suite: lignes.length > HISTORIQUE_ALERTES_PAGE ? page[page.length - 1]![0] : null,
    };
  }

  /**
   * Custody began on EVERY article of the course that has not already ended
   * on it: each one's last word names a courier or the customer, or the
   * course settled it (delivered, home, lost, left at the stall). A package
   * is one job (SE3 « package accounted at close »): one article sealed does
   * not cover another still at the stall.
   */
  private custodieCommencee(course: { assignmentId: string; orderId: string }): boolean {
    const reglement = this.colisCourses[course.assignmentId]?.reglement ?? {};
    return this.ordresDeCourse(course).every((id) => {
      if (reglement[id] !== undefined) return true;
      const holder = this.custodyFacts[id]?.custodian;
      return holder === 'customer' || (holder?.startsWith('courier:') ?? false);
    });
  }

  /** Custody's last word names this rider as the holder of one of the course's packages. */
  private tientUnColis(riderId: string, course: { assignmentId: string; orderId: string }): boolean {
    const mine = courierActor(riderId);
    return this.ordresDeCourse(course).some((id) => this.custodyFacts[id]?.custodian === mine);
  }

  /** The LIVE course carrying this order — its own, or the package it rides in. */
  private courseDe(orderId: string): AssignmentRecord | undefined {
    return this.book
      .snapshot()
      .assignments.map(([, r]) => r)
      .find((r) => ACTIVE_ASSIGNMENT_STATUSES.includes(r.status) && this.ordresDeCourse(r).includes(orderId));
  }

  /**
   * ═══ COLIS-FOURNISSEUR-1 — A PACKAGE'S COURSE ENDS WHEN EVERY ARTICLE HAS ═══
   *
   * Custody's two closing wires (`course-livree` on each article's drop,
   * `course-retournee` on each article's two-key handover) arrive once PER
   * ORDER. For an order carried alone this answers `null` and the wire
   * closes the course exactly as before. For an article of a package it
   * records how that article ended, counts it on the fleet book (a delivery
   * or a return is per order, as it always was), and closes the ONE course
   * only when the last article is settled — `returned` if any article went
   * home, `delivered` otherwise. Until then the rider keeps his course: the
   * refused article is still in his bag.
   *
   * Every settled condition answers 200 by name, the at-least-once sender's
   * law: a replay of an article already settled answers `deja_…`.
   */
  private async reglerColis(orderId: string, kind: Exclude<Reglement, 'perdue' | 'non_enlevee'>, at: string): Promise<Response | null> {
    // The LIVE course decides: an article re-composed alone after its bag was
    // taken back rides a course with no package entry, and closes on the
    // single order's road (`null`). An old bag's entry is read only when no
    // live course carries the order.
    const vivante = this.courseDe(orderId);
    const entree: [string, ColisCourse] | undefined = vivante !== undefined
      ? (this.colisCourses[vivante.assignmentId] === undefined ? undefined : [vivante.assignmentId, this.colisCourses[vivante.assignmentId]!])
      : Object.entries(this.colisCourses).find(([, c]) => c.orderIds.includes(orderId));
    if (entree === undefined) return null;
    const [assignmentId, colis] = entree;
    const deja = colis.reglement[orderId];
    if (deja !== undefined) {
      // Never picked up: it is still at its seller, and is said so — never « already returned ».
      if (deja === 'non_enlevee') return Response.json({ ok: true, status: 'non_enlevee' });
      return Response.json({ ok: true, status: deja === 'livree' ? 'deja_livree' : 'deja_retournee' });
    }
    const record = this.book.get(assignmentId);
    if (record === undefined || !ACTIVE_ASSIGNMENT_STATUSES.includes(record.status)) {
      return Response.json({ ok: true, status: 'aucune_course' });
    }
    colis.reglement[orderId] = kind;
    await this.compterCourse({ orderId, riderId: record.riderId, kind, at });
    if (!colisRegle(colis.orderIds, colis.reglement)) {
      await this.persist();
      return Response.json({
        ok: true,
        status: 'colis_en_cours',
        reste: colis.orderIds.filter((id) => colis.reglement[id] === undefined).length,
      });
    }
    const outcome = await this.fermerColis(record.orderId, colis, at);
    if (outcome.ok && !outcome.duplicate) this.archiverCourse(outcome.assignment, at);
    await this.persist();
    if (!outcome.ok) return Response.json({ ok: true, status: 'aucune_course' });
    return Response.json({
      ok: true,
      status: colis.orderIds.some((id) => colis.reglement[id] === 'perdue')
        ? 'perdue'
        : colis.orderIds.some((id) => colis.reglement[id] === 'retournee') ? 'retournee' : 'livree',
      leaseReleased: outcome.leaseReleased,
      assignment: {
        assignmentId: outcome.assignment.assignmentId,
        taskId: outcome.assignment.taskId,
        orderId: outcome.assignment.orderId,
        riderId: outcome.assignment.riderId,
        status: outcome.assignment.status,
      },
    });
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    this.chargements += 1;
    // A reload drops whatever a failed request had buffered with its memory.
    this.aEcrire = {};
    const stored = await this.state.storage.get<unknown>([...SNAPSHOT_KEYS]);
    const lease = stored.get(SNAP_LEASE) as LeaseAuthorityState | undefined;
    this.leaseState = lease ?? emptyLeaseState();
    const projections = stored.get(SNAP_PROJECTIONS) as ProjectionsSnapshot | undefined;
    this.fundingFacts = projections?.funding ?? {};
    this.readinessFacts = projections?.readiness ?? {};
    this.colisDe = projections?.colis ?? {};
    this.retires = projections?.retires ?? {};
    await this.froidPourChaqueRetire(Object.keys(projections?.retiresEntiers ?? {}));
    this.colisCourses = (stored.get(SNAP_COLIS_COURSES) as Record<string, ColisCourse> | undefined) ?? {};
    this.briefs = (stored.get(SNAP_BRIEFS) as Record<string, CourseBrief> | undefined) ?? {};
    this.ramassage = (stored.get(SNAP_RAMASSAGE) as Record<string, { code: string; confirmeAt?: string }> | undefined) ?? {};
    this.codesVerification = (stored.get(SNAP_CODE_VERIFICATION) as Record<string, { code: string; scelle?: string; scelleRetour?: string }> | undefined) ?? {};
    this.custodyOutbox = (stored.get(SNAP_CUSTODY_OUTBOX) as Record<string, CustodyProduceRow> | undefined) ?? {};
    this.retours = (stored.get(SNAP_RETOURS) as Record<string, RetourRow> | undefined) ?? {};
    this.reprogrammations = (stored.get(SNAP_REPROGRAMMATIONS) as Record<string, { orderId: string; taskId: string }> | undefined) ?? {};
    this.retourDecide = (stored.get(SNAP_RETOUR_DECIDE) as Record<string, { orderId: string; decideAt: string }> | undefined) ?? {};
    this.custodyFacts = (stored.get(SNAP_CUSTODY_FACTS) as Record<string, CustodianFact> | undefined) ?? {};
    this.finDeService = (stored.get(SNAP_FIN_DE_SERVICE) as Record<string, FinDeServiceRow> | undefined) ?? {};
    const flotte = stored.get(SNAP_FLOTTE);
    this.flotte = estAncienne(flotte) ? await this.sortirHistorique(flotte) : ((flotte as FlotteChaude | undefined) ?? FLOTTE_CHAUDE_VIDE);
    this.queue = new ReadyQueue(this.projections());
    const queueSnap = stored.get(SNAP_QUEUE) as ReadyQueueSnapshot | undefined;
    if (queueSnap !== undefined) this.queue.restore(queueSnap);
    this.reschedules = new RescheduleBook(this.queue);
    const reschedSnap = stored.get(SNAP_RESCHEDULES) as RescheduleBookSnapshot | undefined;
    if (reschedSnap !== undefined) this.reschedules.restore(reschedSnap);
    this.registry = new RiderRegistry();
    const registrySnap = stored.get(SNAP_REGISTRY) as RiderRegistrySnapshot | undefined;
    if (registrySnap !== undefined) this.registry.restore(registrySnap);
    this.witness = new GrantedLeaseWitness();
    const witnessSnap = stored.get(SNAP_WITNESS) as string[] | undefined;
    if (witnessSnap !== undefined) this.witness.restore(witnessSnap);
    this.book = new AssignmentBook(this.registry, this.queue, this.witness);
    const bookSnap = stored.get(SNAP_BOOK) as AssignmentBookSnapshot | undefined;
    if (bookSnap !== undefined) this.book.restore(bookSnap);
    this.dispatch = new LeasedDispatch({
      authority: this.authority,
      witness: this.witness,
      registry: this.registry,
      queue: this.queue,
      book: this.book,
      reschedules: this.reschedules,
    });
    this.reveilBalayage = (await this.state.storage.get<number>(CLE_REVEIL)) ?? null;
    this.sosOuverts = new Map(
      [...(await this.state.storage.list<SosIncident>({ prefix: SOS_PREFIX })).values()].filter((i) => i.state === 'open').map((i) => [i.commandId, i]),
    );
    const alertes = [...(await this.state.storage.list<AlerteStockee>({ prefix: ALERTE_PREFIX })).entries()];
    this.alertesStockeesOuvertes = new Map(alertes.filter(([, a]) => a.acknowledgedAt === undefined));
    this.verrousNommes = new Set(alertes.filter(([, a]) => VERROUS_ALERTE.includes(a.scenario)).map(([, a]) => a.orderId));
    this.loaded = true;
    // Records stored before the 30-day rule are reached without waiting for other alarm work.
    await this.armerBalayage();
  }

  private async persist(): Promise<void> {
    const values: Record<string, unknown> = {
      [SNAP_QUEUE]: this.queue.snapshot(),
      [SNAP_REGISTRY]: this.registry.snapshot(),
      [SNAP_BOOK]: this.book.snapshot(),
      [SNAP_LEASE]: this.leaseState,
      [SNAP_WITNESS]: this.witness.snapshot(),
      [SNAP_PROJECTIONS]: { funding: this.fundingFacts, readiness: this.readinessFacts, colis: this.colisDe, retires: this.retires },
      [SNAP_BRIEFS]: this.briefs,
      [SNAP_RAMASSAGE]: this.ramassage,
      [SNAP_CODE_VERIFICATION]: this.codesVerification,
      [SNAP_CUSTODY_OUTBOX]: this.custodyOutbox,
      [SNAP_RETOURS]: this.retours,
      [SNAP_RESCHEDULES]: this.reschedules.snapshot(),
      [SNAP_REPROGRAMMATIONS]: this.reprogrammations,
      [SNAP_RETOUR_DECIDE]: this.retourDecide,
      [SNAP_CUSTODY_FACTS]: this.custodyFacts,
      [SNAP_FIN_DE_SERVICE]: this.finDeService,
      [SNAP_FLOTTE]: this.flotte,
      [SNAP_COLIS_COURSES]: this.colisCourses,
    };
    const lourds = Object.entries(values)
      .map(([key, value]) => [key, 2 * JSON.stringify(value).length] as const)
      .filter(([, bytes]) => bytes > SIZE_WATCH_BYTES);
    if (lourds.length > 0) {
      const at = new Date().toISOString();
      const alertes: AlertesStockage = { ...((await this.state.storage.get<AlertesStockage>(ALERTE_STOCKAGE)) ?? {}) };
      for (const [key, bytes] of lourds) alertes[key] = { bytes, at };
      // Same batch as the snapshots: the alert names exactly what was stored.
      values[ALERTE_STOCKAGE] = alertes;
    }
    const lot: Record<string, unknown> = { ...values, ...this.aEcrire };
    // ADRESSE-30-JOURS-1 — every course record is saved here, and saved under
    // the 30-day rule: past its thirtieth day, without her place and voice;
    // before it, with what finds it then. A copy held in memory since a
    // refused save can never put back what the sweep took out.
    for (const [cle, valeur] of Object.entries(this.aEcrire)) {
      if (!cle.startsWith(COURSE_PREFIX) || !porteSesDonnees(valeur as CourseArchive)) continue;
      const fiche = valeur as CourseArchive;
      const orderId = cle.slice(COURSE_PREFIX.length);
      if (Date.parse(fiche.closedAt) + TRENTE_JOURS_MS <= Date.now()) lot[cle] = sansSesDonnees(fiche);
      else lot[trouveur(fiche.closedAt, orderId)] = orderId;
    }
    try {
      await this.state.storage.put(lot);
    } catch {
      throw new SauvegardeRefusee();
    }
    const trouveurEcrit = Object.keys(lot).some((k) => k.startsWith(PREFIXE_TROUVEUR));
    // Cleared only once stored: a refused batch keeps its records with the
    // memory they belong to, so a request resuming after the refusal can
    // never store a course's move without the course's record. The reload
    // that drops that memory drops them too (ensureLoaded).
    this.aEcrire = {};
    if (trouveurEcrit) await this.armerBalayage();
  }

  /** A closed course's record, by order id (an article's points to its package's first order). */
  private async archiveDe(orderId: string): Promise<CourseArchive | undefined> {
    const key = `${COURSE_PREFIX}${orderId}`;
    return (this.aEcrire[key] as CourseArchive | undefined) ?? (await this.state.storage.get<CourseArchive>(key));
  }

  /** The record carrying the course itself: the order's own, or its package's first order's. */
  private async archiveDeCourse(orderId: string): Promise<CourseArchive | undefined> {
    const archive = await this.archiveDe(orderId);
    return archive?.tete === undefined ? archive : this.archiveDe(archive.tete);
  }

  private async archiveParPointeur(prefix: string, id: string): Promise<CourseArchive | undefined> {
    const orderId = (this.aEcrire[`${prefix}${id}`] as string | undefined) ?? (await this.state.storage.get<string>(`${prefix}${id}`));
    return orderId === undefined ? undefined : this.archiveDeCourse(orderId);
  }

  /** The order's own facts leave the hot snapshots (see COURSE_PREFIX). */
  private prendreFaits(orderId: string): Pick<CourseArchive, 'funding' | 'readiness' | 'colis' | 'retire' | 'custodyOutbox' | 'custodyFact'> {
    const faits = {
      ...(this.fundingFacts[orderId] !== undefined ? { funding: this.fundingFacts[orderId] } : {}),
      ...(this.readinessFacts[orderId] !== undefined ? { readiness: this.readinessFacts[orderId] } : {}),
      ...(this.colisDe[orderId] !== undefined ? { colis: this.colisDe[orderId] } : {}),
      ...(this.retires[orderId] === true ? { retire: true as const } : {}),
      ...(this.custodyOutbox[orderId] !== undefined ? { custodyOutbox: this.custodyOutbox[orderId] } : {}),
      ...(this.custodyFacts[orderId] !== undefined ? { custodyFact: this.custodyFacts[orderId] } : {}),
    };
    delete this.fundingFacts[orderId];
    delete this.readinessFacts[orderId];
    delete this.colisDe[orderId];
    delete this.retires[orderId];
    delete this.custodyOutbox[orderId];
    delete this.custodyFacts[orderId];
    delete this.wiresRevivedAt[orderId];
    delete this.gardesHorsCourseAt[orderId];
    delete this.reveilleAt[orderId];
    return faits;
  }

  /**
   * FLOTTE-BORNÉE-1 — a book stored while its history was still inside the
   * hot value moves out ONCE, on the load that finds it: every row first, in
   * writes of at most the storage's 128 keys, in the order they were written,
   * and the shrunk hot value LAST. A move stopped before its last write
   * leaves the old hot value in place, so the next load moves again, writing
   * the same rows under the same keys: nothing lost, nothing doubled.
   */
  private async sortirHistorique(ancienne: FlotteSnapshot): Promise<FlotteChaude> {
    const ids = [...new Set([...ancienne.courses.map((c) => c.orderId), ...Object.keys(ancienne.replays)])];
    const empreintes = new Map(await Promise.all(ids.map(async (id) => [id, await sha256Hex(id)] as const)));
    const { chaude, lignes } = scinderAncienne(ancienne, (id) => empreintes.get(id)!);
    for (const ecriture of ecrituresDuDeplacement(SNAP_FLOTTE, chaude, lignes)) await this.state.storage.put(ecriture);
    return chaude;
  }

  /**
   * Every whole-order mark an earlier release kept hot gets its cold record:
   * one written hot alone (an article with nothing left to sweep) is copied
   * cold, once — its record kept, the mark added, nothing else changed.
   */
  private async froidPourChaqueRetire(ids: readonly string[]): Promise<void> {
    const at = new Date().toISOString();
    for (let k = 0; k < ids.length; k += 128) {
      const cles = ids.slice(k, k + 128).map((id) => `${RETRAIT_COMMANDE_PREFIX}${id}`);
      const froids = await this.state.storage.get<RetraitCommande>(cles);
      const manquants: Record<string, RetraitCommande> = {};
      for (const cle of cles) {
        const froid = froids.get(cle);
        if (froid?.entier !== true) manquants[cle] = retraitEntier(cle.slice(RETRAIT_COMMANDE_PREFIX.length), froid?.at ?? at, froid);
      }
      if (Object.keys(manquants).length > 0) await this.state.storage.put(manquants);
    }
  }

  /** One fleet row, as this request may already have written it. */
  private async ligneFlotte<T>(key: string): Promise<T | undefined> {
    return (this.aEcrire[key] as T | undefined) ?? (await this.state.storage.get<T>(key));
  }

  /** The suppliers this rider never carries for (founder choice 10): reference → when listed. */
  private async exclusionsDe(riderId: string): Promise<Record<string, string>> {
    return (await this.ligneFlotte<ExclusionsCoursier>(`${EXCLUSIONS_PREFIX}${riderId}`))?.fournisseurs ?? {};
  }

  /** The book as the fleet rules read it: the hot value, and only the rows the act at hand reads. */
  private vueFlotte(lignes: Partial<Pick<FlotteSnapshot, 'entries' | 'shifts' | 'courses' | 'replays'>> = {}): FlotteSnapshot {
    return { ...FLOTTE_VIDE, motos: this.flotte.motos, hypotheses: this.flotte.hypotheses, ...lignes };
  }

  /** The rider's open shift, if he has one. */
  private async quartOuvert(riderId: string): Promise<ShiftRecord[]> {
    const rang = this.flotte.ouverts[riderId];
    const ligne = rang === undefined ? undefined : await this.ligneFlotte<ShiftRecord>(cleQuart(rang));
    return ligne === undefined ? [] : [ligne];
  }

  /** What a fleet command already produced, under its own key. */
  private async rejeuFlotte(cle: string, commandId: string): Promise<{ replays: Record<string, string>; entries: FleetEntry[] }> {
    const rejeu = await this.ligneFlotte<RejeuFlotte>(cle);
    if (rejeu === undefined) return { replays: {}, entries: [] };
    const entree = rejeu.entree === undefined ? undefined : await this.ligneFlotte<FleetEntry>(rejeu.entree);
    return { replays: { [commandId]: rejeu.id }, entries: entree === undefined ? [] : [entree] };
  }

  /** FLOTTE-1 — a closed course counted once, on the moto the rider had: its row and its guard go in this request's save. */
  private async compterCourse(args: { orderId: string; riderId: string; kind: CourseLog['kind']; at: string }): Promise<void> {
    const garde = cleCourseVue(args.kind, await sha256Hex(args.orderId));
    const cle = await this.ligneFlotte<string>(garde);
    const deja = cle === undefined ? undefined : await this.ligneFlotte<CourseLog>(cle);
    const courses = deja === undefined ? [] : [deja];
    const apres = logCourse(this.vueFlotte({ courses, shifts: await this.quartOuvert(args.riderId) }), args);
    const neuve = apres.courses[courses.length];
    if (neuve === undefined) return;
    const rang = this.flotte.compteurs.courses;
    this.aEcrire[cleCourse(neuve.at, rang)] = neuve;
    this.aEcrire[garde] = cleCourse(neuve.at, rang);
    this.flotte = { ...this.flotte, compteurs: { ...this.flotte.compteurs, courses: rang + 1 } };
  }

  /**
   * FLOTTE-BORNÉE-1 — A REFUSED ORDER LEAVES THE HOT FACTS. A cancel for an
   * order no task, no course, no package course and no custody word or row
   * holds moves its facts, in this request's save, to its own record — the
   * record a closed course's facts live in, so every later fact is answered
   * there by the same rules. A package leaves whole, once every one of its
   * orders is cancelled and none is held; until then it stays hot, whole.
   */
  private rangerRefusee(orderId: string, now: string): void {
    const membres = this.colisDe[orderId]?.orderIds ?? [orderId];
    const taches = this.queue.snapshot().tasks;
    const affectations = this.book.snapshot().assignments;
    const libre = (id: string): boolean =>
      this.fundingFacts[id]?.status === 'cancelled' &&
      !taches.some(([, q]) => q.orderId === id) &&
      !affectations.some(([, r]) => this.ordresDeCourse(r).includes(id)) &&
      !Object.values(this.colisCourses).some((c) => c.orderIds.includes(id)) &&
      this.custodyOutbox[id] === undefined &&
      this.custodyFacts[id] === undefined;
    if (!membres.every(libre)) return;
    // Another order's package may name a member its own facts never named: moving it would leave that package incomplete.
    if (Object.entries(this.colisDe).some(([id, c]) => !membres.includes(id) && c.orderIds.some((m) => membres.includes(m)))) return;
    for (const id of membres) {
      this.aEcrire[`${COURSE_PREFIX}${id}`] = {
        orderId: id,
        closedAt: now,
        assignments: [], bookCommands: [], tasks: [], queueCommandIds: [], leases: [], leaseVersions: {}, leaseCommands: [], briefs: {}, ramassage: {}, codesVerification: {}, colisCourses: {}, retours: {}, retourDecide: {}, reprogrammations: {},
        ...this.prendreFaits(id),
      } satisfies CourseArchive;
    }
  }

  /**
   * The record a cancelled order's facts moved to with no road behind it —
   * no course ever filled, or only offers that ended before the stall
   * (declined, lapsed, taken back: see finirAnnulee) — while no fact of it
   * is hot. An article of such a package is answered by its first order's
   * record, which carries the task.
   */
  private async refuseeRangee(orderId: string): Promise<CourseArchive | undefined> {
    if (this.fundingFacts[orderId] !== undefined) return undefined;
    const fermee = await this.archiveDeCourse(orderId);
    const rangee =
      fermee !== undefined &&
      fermee.funding?.status === 'cancelled' &&
      fermee.assignments.every((a) => a.status !== 'delivered' && a.status !== 'returned' && a.status !== 'lost');
    return rangee ? fermee : undefined;
  }

  /**
   * A CANCELLED ORDER'S WAITING TASK ENDS ON ITS OWN (SE-I02 « Only funded …
   * non-cancelled tasks may enter the dispatch queue »). Once Shop+'s cancel
   * is known for every order of its package and no live course carries any
   * of them — composed and never offered, offered and declined or lapsed,
   * accepted and taken back — its tasks and the offers that ended move to
   * the order's own record, the way a closed course's do (archiverCourse,
   * closed at this moment), so the founder's desk no longer carries her place
   * and voice reference, and the 30-day rule takes them out of the record 30
   * days after this end. « Retirer »'s two rules hold: a package custody
   * places with a courier is not waiting and stays — custody's word read
   * fresh for every article, as « Retirer » reads it, never this book's
   * stored guess, and custody's silence ends nothing — and a pickup code
   * still on its way to custody keeps its row, marked, until custody holds
   * it. What does not end stays on the desk for « Retirer ».
   */
  private async finirAnnulee(orderId: string, now: string): Promise<void> {
    const membres = this.colisDe[orderId]?.orderIds ?? [orderId];
    const annulee = (id: string): boolean => this.retires[id] === true || this.fundingFacts[id]?.status === 'cancelled';
    // Asked again once custody has answered: the object serves other requests while it waits.
    const enAttente = (): Set<string> | null => {
      if ((this.colisDe[orderId]?.orderIds ?? [orderId]).join('|') !== membres.join('|')) return null;
      if (!membres.every(annulee)) return null;
      if (membres.some((id) => this.courseDe(id) !== undefined || (this.custodyFacts[id]?.custodian?.startsWith('courier:') ?? false))) return null;
      const tetes = new Set([
        ...this.queue.snapshot().tasks.filter(([, q]) => membres.includes(q.orderId)).map(([, q]) => q.orderId),
        ...this.book.snapshot().assignments.filter(([, r]) => this.ordresDeCourse(r).some((id) => membres.includes(id))).map(([, r]) => r.orderId),
      ]);
      // Nothing waits: a cancel with no task is rangerRefusee's to move.
      return tetes.size === 0 ? null : tetes;
    };
    // A cancelled article's own waiting task while the rest of its bag still
    // travels can never be given: it ends as « Reprendre » leaves a task, and
    // the bag comes back to « à préparer » under its next article.
    const surLaRoute = membres.some((id) => this.courseDe(id) !== undefined || (this.custodyFacts[id]?.custodian?.startsWith('courier:') ?? false));
    if (annulee(orderId) && !membres.every(annulee) && !surLaRoute) {
      for (const [taskId, q] of this.queue.snapshot().tasks) if (q.orderId === orderId && q.status === 'queued') this.queue.closeTakenBack(taskId);
    }
    if (enAttente() === null) return;
    for (const id of membres) if ((await this.readCustodian(id, now)) === 'unknown') return;
    // A record already written answers 'known' without custody's word being kept.
    for (const id of membres) if ((await this.archiveDe(id)) !== undefined) return;
    const tetes = enAttente();
    if (tetes === null) return;
    const enRoute: [string, CustodyProduceRow][] = [];
    for (const id of membres) {
      const row = this.custodyOutbox[id];
      if (row === undefined || row.phase !== 'arm') continue;
      enRoute.push([id, row]);
      delete this.custodyOutbox[id];
    }
    // One record for the bag, under its first article that holds a task: it takes every article's tasks.
    this.archiverCourse({ orderId: membres.find((id) => tetes.has(id)) ?? [...tetes][0]! }, now);
    for (const [id, row] of enRoute) this.custodyOutbox[id] = { ...row, retire: true };
  }

  /**
   * The move itself, run ONLY on the first close of a course by custody's own
   * word (course-livrée, course-retournée, or the last article of a package on
   * either) — so a producer row still short of `done` moves too: custody's
   * drop or return proves it holds that chain. A package moves whole, at its
   * last article: no article leaves while the course still carries another.
   */
  private archiverCourse(closed: { orderId: string; assignmentId?: string }, at: string): void {
    const tete = closed.orderId;
    const colis = closed.assignmentId === undefined ? undefined : this.colisCourses[closed.assignmentId];
    const membres = [...new Set([tete, ...(colis?.orderIds ?? []), ...(this.colisDe[tete]?.orderIds ?? [])])];
    // Every article's own tasks move with the bag — a cancelled article's ended task and its brief included — so the 30-day rule reaches them.
    const parMembre = membres.map((id) => ({ book: this.book.archiveOrder(id), queue: this.queue.archiveOrder(id) }));
    const book = { assignments: parMembre.flatMap((m) => m.book.assignments), commands: parMembre.flatMap((m) => m.book.commands) };
    const queue = { tasks: parMembre.flatMap((m) => m.queue.tasks), commandIds: parMembre.flatMap((m) => m.queue.commandIds) };
    const taskIds = [...new Set([...queue.tasks.map(([taskId]) => taskId), ...book.assignments.flatMap((a) => [a.taskId, a.lease.taskId])])];
    const lease = archiveLeaseTasks(this.leaseState, taskIds);
    this.leaseState = lease.state;
    const assignmentIds = book.assignments.map((a) => a.assignmentId);
    const prendre = <T>(store: Record<string, T>, keys: readonly string[]): Record<string, T> => {
      const out: Record<string, T> = {};
      for (const key of keys) {
        if (store[key] === undefined) continue;
        out[key] = store[key]!;
        delete store[key];
      }
      return out;
    };
    const vide = { assignments: [], bookCommands: [], tasks: [], queueCommandIds: [], leases: [], leaseVersions: {}, leaseCommands: [], briefs: {}, ramassage: {}, codesVerification: {}, colisCourses: {}, retours: {}, retourDecide: {}, reprogrammations: {} };
    const record: CourseArchive = {
      orderId: tete,
      closedAt: at,
      assignments: book.assignments,
      bookCommands: book.commands,
      tasks: queue.tasks,
      queueCommandIds: queue.commandIds,
      leases: lease.leases,
      leaseVersions: lease.versions,
      leaseCommands: lease.commands,
      briefs: prendre(this.briefs, taskIds),
      ramassage: prendre(this.ramassage, assignmentIds),
      codesVerification: prendre(this.codesVerification, assignmentIds),
      colisCourses: prendre(this.colisCourses, assignmentIds),
      retours: prendre(this.retours, assignmentIds),
      retourDecide: prendre(this.retourDecide, assignmentIds),
      reprogrammations: prendre(this.reprogrammations, Object.keys(this.reprogrammations).filter((id) => membres.includes(this.reprogrammations[id]!.orderId))),
      ...this.prendreFaits(tete),
    };
    this.aEcrire[`${COURSE_PREFIX}${tete}`] = record;
    for (const membre of membres) {
      if (membre === tete) continue;
      this.aEcrire[`${COURSE_PREFIX}${membre}`] = { orderId: membre, tete, closedAt: at, ...vide, ...this.prendreFaits(membre) } satisfies CourseArchive;
    }
  }

  /**
   * The producer's task wire, redelivered for a task whose course closed and
   * moved: the queue's own answers in the queue's own order (event, name,
   * replay, canon, claimed id), read from the course's record.
   */
  private async tacheFermee(body: unknown): Promise<Response | null> {
    const taskId = ((body as Record<string, unknown>)['payload'] as Record<string, unknown> | undefined)?.['task'] as Record<string, unknown> | undefined;
    if (typeof taskId?.['id'] !== 'string') return null;
    const archive = await this.archiveParPointeur(POINTEUR_TACHE, taskId['id']);
    if (archive === undefined) return null;
    // A cancelled order's record with no road behind it: the queue answers it, by the cancel the record keeps.
    if ((await this.refuseeRangee(archive.orderId)) !== undefined) return null;
    const refus = (reason: string) => Response.json({ ok: false, admitted: false, reason }, { status: 422 });
    const parsed = PlatformEventSchema.safeParse(body);
    if (!parsed.success) return refus('not_a_platform_event');
    if (parsed.data.name !== 'logistics.task_ready.v1') return refus('unexpected_event_name');
    if (archive.queueCommandIds.includes(parsed.data.envelope.command_id)) {
      const existing = archive.tasks.find(
        ([, q]) => q.correlationId === parsed.data.envelope.correlation_id && q.status !== 'closed_rescheduled' && q.status !== 'closed_taken_back',
      );
      if (existing !== undefined) return Response.json({ ok: true, admitted: true, duplicate: true, taskId: existing[1].task.id });
    }
    if (!DeliveryTaskSchema.safeParse(parsed.data.payload['task']).success) return refus('task_not_canonical');
    return refus('task_id_already_claimed');
  }

  /** custody's closing wire, redelivered for a course already moved: today's settled answer. */
  private async closRejoue(orderId: string, kind: Reglement): Promise<Response | null> {
    const archive = await this.archiveDe(orderId);
    if (archive === undefined) return null;
    const course = archive.tete === undefined ? archive : await this.archiveDe(archive.tete);
    const colis = Object.values(course?.colisCourses ?? {}).find((c) => c.orderIds.includes(orderId));
    if (colis !== undefined && colis.reglement[orderId] !== undefined) {
      if (colis.reglement[orderId] === 'non_enlevee') return Response.json({ ok: true, status: 'non_enlevee' });
      return Response.json({ ok: true, status: colis.reglement[orderId] === 'livree' ? 'deja_livree' : 'deja_retournee' });
    }
    const status = kind === 'livree' ? 'delivered' : 'returned';
    const ferme = course?.assignments.find((a) => a.status === status);
    if (ferme === undefined) return Response.json({ ok: true, status: 'aucune_course' });
    return Response.json({
      ok: true,
      status: kind === 'livree' ? 'deja_livree' : 'deja_retournee',
      leaseReleased: false,
      assignment: {
        assignmentId: ferme.assignmentId,
        taskId: ferme.taskId,
        orderId: ferme.orderId,
        riderId: ferme.riderId,
        status: ferme.status,
        ...(kind === 'livree' ? { deliveredAt: ferme.deliveredAt ?? null } : {}),
      },
    });
  }

  /**
   * ═══ MANIFESTE-1 — ASK THE LEDGER WHO HOLDS THE PACKAGE (SE-I04) ═══
   *
   * Custody's `GET /produce/custodian` over the service binding, bounded. A
   * known answer replaces the dated fact for the order; silence (unbound,
   * timeout, non-2xx, unreadable) changes nothing and is reported as such —
   * the caller decides what silence means (the end-shift fails CLOSED, the
   * manifest keeps the last dated answer).
   */
  private async readCustodian(orderId: string, now: string): Promise<'known' | 'unknown'> {
    const custody = this.env.CUSTODY;
    const key = this.env.SERA_PRODUCE_SECRET ?? '';
    if (custody === undefined || key === '') return 'unknown';
    try {
      const res = await custody.fetch(
        new Request(`https://custody/produce/custodian?orderId=${encodeURIComponent(orderId)}`, {
          method: 'GET',
          headers: { Authorization: `Bearer ${key}` },
          signal: AbortSignal.timeout(CUSTODY_READ_TIMEOUT_MS),
        }),
      );
      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (!res.ok || body === null || body['ok'] !== true) return 'unknown';
      // The course closed and moved while custody answered: its facts live in
      // its record now, and writing this one back would make it hot again.
      if ((await this.archiveDe(orderId)) !== undefined) return 'known';
      const custodian = body['currentCustodian'];
      const packageId = body['packageId'];
      // The pickup check-up time rides custody's same answer, kept as custody
      // judged it (D20: recorded and console-surfaced only) — never re-judged here.
      const controle = body['controleRamassage'] as Record<string, unknown> | null | undefined;
      this.custodyFacts[orderId] = {
        custodian: typeof custodian === 'string' ? custodian : null,
        packageId: typeof packageId === 'string' ? packageId : null,
        asOf: now,
        controleRamassage:
          typeof controle === 'object' && controle !== null && Number.isFinite(controle['dwellSec']) && typeof controle['withinTarget'] === 'boolean'
            ? { dwellSec: controle['dwellSec'] as number, withinTarget: controle['withinTarget'] }
            : null,
      };
      return 'known';
    } catch (e) {
      journalService(orderId).warn('custody_read_failed', { ...idJournal(orderId), error: nomErreur(e) });
      return 'unknown';
    }
  }

  /**
   * Before a door ends an ACCEPTED course: did the rider already check the
   * goods at the stall, with no courier ever sealed? That check spent the
   * order's only pickup code, so ending the course there leaves the parcel
   * with no road out (SE-I05, « package never unowned »). Custody's own word,
   * read fresh per article; silence fails closed, never a guess. `null` = the
   * door may go on.
   *
   * `refuserSiCommencee` — the take-back's own question, asked after that
   * one: has custody begun on any article (or on those named, still on their
   * road)? Then the parcel is the rider's and the course stays his
   * (`custody_begun`, naming those articles).
   */
  private async refusSiVerifieNonScelle(orderIds: readonly string[], refuserSiCommencee: boolean | readonly string[] = false): Promise<Response | null> {
    const muet = (): Response => Response.json({ ok: false, reason: 'custody_unverifiable' }, { status: 503 });
    if (this.env.CUSTODY === undefined || (this.env.SERA_PRODUCE_SECRET ?? '') === '') return muet();
    const verifies: string[] = [];
    const commencees: string[] = [];
    for (const orderId of orderIds) {
      const lu = await this.controleDe(orderId);
      if (lu === 'muet') return muet();
      if (lu.verifie && !lu.commencee) verifies.push(orderId);
      if (lu.commencee && (refuserSiCommencee === true || (Array.isArray(refuserSiCommencee) && refuserSiCommencee.includes(orderId)))) commencees.push(orderId);
    }
    if (verifies.length > 0) {
      return Response.json({ ok: false, reason: 'pickup_verified_not_sealed', orderIds: verifies }, { status: 409 });
    }
    if (commencees.length > 0) {
      return Response.json({ ok: false, reason: 'custody_begun', orderIds: commencees }, { status: 409 });
    }
    return null;
  }

  /**
   * Custody's own word on one article, read fresh: has a rider's pickup
   * check been accepted (and not cancelled by the founder), and has a
   * courier ever sealed it? No file yet is « neither ». Silence (unbound,
   * timeout, non-2xx, unreadable, or a custody one deploy behind that does
   * not say both) is `muet`, never a guess.
   */
  private async controleDe(orderId: string): Promise<{ verifie: boolean; commencee: boolean } | 'muet'> {
    const custody = this.env.CUSTODY;
    const key = this.env.SERA_PRODUCE_SECRET ?? '';
    if (custody === undefined || key === '') return 'muet';
    try {
      const res = await custody.fetch(
        new Request(`https://custody/produce/custodian?orderId=${encodeURIComponent(orderId)}`, {
          method: 'GET',
          headers: { Authorization: `Bearer ${key}` },
          signal: AbortSignal.timeout(CUSTODY_READ_TIMEOUT_MS),
        }),
      );
      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (!res.ok || body === null || body['ok'] !== true) return 'muet';
      // No file yet: nothing was checked, nothing can be stranded.
      if (body['open'] === false) return { verifie: false, commencee: false };
      if (body['open'] !== true) return 'muet';
      const verifiePar = body['pickupVerifiedBy'];
      const scelle = body['custodyBegun'];
      // A custody that does not say both (one deploy behind) is not read as « not checked ».
      if (typeof scelle !== 'boolean' || !(typeof verifiePar === 'string' || verifiePar === null)) return 'muet';
      return { verifie: typeof verifiePar === 'string', commencee: scelle };
    } catch {
      return 'muet';
    }
  }

  /**
   * A cancelled order carried alone, not sealed: custody cancels an accepted
   * check, then its course is taken back as « Reprendre » does (see the
   * funding door). `muet` when custody's word is missing — nothing moved.
   * A seal on record, or landed meanwhile, leaves the course untouched.
   * An offer he has not accepted is taken back without asking custody:
   * custody refuses any check unless logistics says the course was accepted
   * (the verify door's `courseAcceptee`), so no check of it can exist.
   * The cancel is stored just before the course is taken back, once custody
   * has answered: the object serves other requests while custody's reads
   * below are awaited, and a compose for this order must meet the cancel.
   */
  private async annulerAvantLeScelle(orderId: string, course: AssignmentRecord, annulee: FundingFact, now: string): Promise<'muet' | 'scelle' | 'repris'> {
    if (course.status === 'acknowledged') {
      const controle = await this.annulerControle(orderId, now);
      if (controle !== null) return controle;
    }
    this.fundingFacts[orderId] = annulee;
    const outcome = await this.dispatch.takeBack(course.assignmentId, 'annulation', now);
    if (!outcome.ok) return 'repris';
    if (!outcome.duplicate && this.desarmer(outcome.assignment)) {
      await this.state.storage.setAlarm(Date.now()).catch((e) => this.rearmeEchoue(e));
    }
    for (const id of this.ordresDeCourse(outcome.assignment)) await this.readCustodian(id, now);
    await this.state.storage.put(SNAP_CUSTODY_FACTS, this.custodyFacts);
    return 'repris';
  }

  /**
   * Shop+ cancelled an order whose parcel a rider already sealed: the parcel
   * is his and its road does not move (SE-I04), so the founder is told, on
   * his alerts, once per order — the first line stays, as custody's do.
   */
  private async annuleeApresScelle(orderId: string, now: string): Promise<void> {
    const id = `order_cancelled_after_seal:${orderId}`;
    const key = `${ALERTE_PREFIX}${id}`;
    if ((this.aEcrire[key] ?? (await this.state.storage.get<AlerteStockee>(key))) !== undefined) return;
    const ligne = { id, scenario: 'order_cancelled_after_seal', orderId, since: now, recuAt: now } satisfies AlerteStockee;
    this.aEcrire[key] = ligne;
    // A refused save reloads the book, and the list with it.
    this.alertesStockeesOuvertes.set(key, ligne);
  }

  /**
   * Custody's check of a cancelled order, accepted and not sealed, cancelled
   * by custody's own act for a check cancelled before the seal (command id
   * `annulation-<order>`). `scelle` when custody began (on record, or landed
   * meanwhile): the parcel is the rider's. `muet` when custody's word is
   * missing — nothing moved. `null` when no accepted check is left.
   */
  private async annulerControle(orderId: string, now: string): Promise<'muet' | 'scelle' | null> {
    const lu = await this.controleDe(orderId);
    if (lu === 'muet') return 'muet';
    if (lu.commencee) return 'scelle';
    if (!lu.verifie) return null;
    const custody = this.env.CUSTODY;
    const key = this.env.SERA_PRODUCE_SECRET ?? '';
    if (custody === undefined || key === '') return 'muet';
    try {
      const res = await custody.fetch(new Request('https://custody/produce/pickup/annuler', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ orderId, command_id: `annulation-${orderId}`, at: now }),
        signal: AbortSignal.timeout(CUSTODY_READ_TIMEOUT_MS),
      }));
      const answer = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (res.status === 409 && answer?.['reason'] === 'custody_begun') return 'scelle';
      if (!res.ok && !(res.status === 409 && answer?.['reason'] === 'verification_not_accepted')) return 'muet';
    } catch {
      return 'muet';
    }
    return null;
  }

  /**
   * Is this article still at its seller? Custody's own word, read fresh: no
   * courier ever took it under seal, no one but its seller holds it, and no
   * check at the stall was accepted. A file custody never opened is that too. Silence, or
   * a custody that does not say all of it, is `muet` — never read as « never
   * picked up ».
   */
  private async jamaisEnleve(orderId: string): Promise<boolean | 'muet'> {
    const custody = this.env.CUSTODY;
    const key = this.env.SERA_PRODUCE_SECRET ?? '';
    if (custody === undefined || key === '') return 'muet';
    try {
      const res = await custody.fetch(
        new Request(`https://custody/produce/custodian?orderId=${encodeURIComponent(orderId)}`, {
          method: 'GET',
          headers: { Authorization: `Bearer ${key}` },
          signal: AbortSignal.timeout(CUSTODY_READ_TIMEOUT_MS),
        }),
      );
      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (!res.ok || body === null || body['ok'] !== true) return 'muet';
      if (body['open'] === false) return true;
      if (body['open'] !== true) return 'muet';
      const verifiePar = body['pickupVerifiedBy'];
      const scelle = body['custodyBegun'];
      const tenu = body['currentCustodian'];
      if (typeof scelle !== 'boolean' || !(typeof verifiePar === 'string' || verifiePar === null) || !(typeof tenu === 'string' || tenu === null)) return 'muet';
      // A seller named with no check and no seal is still at the stall: older
      // custody releases wrote that line when they refused a seal sent before
      // any check, and a ledger is never rewritten.
      return !scelle && verifiePar === null && (tenu === null || tenu.startsWith('seller:'));
    } catch (e) {
      journalService(orderId).warn('custody_read_failed', { ...idJournal(orderId), error: nomErreur(e) });
      return 'muet';
    }
  }

  /**
   * Was a pickup code accepted for this order (`/intake/ramassage/etat`)?
   * The book first: a course of the order — live or finished, hot or in its
   * record — whose stall code the supplier confirmed; then the custody word
   * it holds naming someone other than the supplier, since custody begins
   * only after the stall. An order the book holds nothing for is `inconnue`,
   * custody not asked. Otherwise custody's own file, read fresh and kept
   * nowhere, decides before any « non confirmé »: a book put back by a
   * restore, or left so by an older release, can lag custody, and must not
   * say « no » for a parcel a courier holds. Custody's silence is `muet`.
   * It writes nothing: no memory, no storage, no wire.
   */
  private async etatRamassage(orderId: string): Promise<'confirme' | 'non_confirme' | 'inconnue' | 'muet'> {
    type Courses = { assignments: readonly AssignmentRecord[]; ramassage: Record<string, { confirmeAt?: string }>; colisCourses: Record<string, ColisCourse> };
    const confirmee = (c: Courses): boolean =>
      c.assignments.some((a) => (c.colisCourses[a.assignmentId]?.orderIds ?? [a.orderId]).includes(orderId) && c.ramassage[a.assignmentId]?.confirmeAt !== undefined);
    const affectations = this.book.snapshot().assignments.map(([, r]) => r);
    const fermee = await this.archiveDeCourse(orderId);
    if (confirmee({ assignments: affectations, ramassage: this.ramassage, colisCourses: this.colisCourses }) || (fermee !== undefined && confirmee(fermee))) return 'confirme';
    const propre = await this.archiveDe(orderId);
    const tenu = (this.custodyFacts[orderId] ?? propre?.custodyFact)?.custodian;
    if (typeof tenu === 'string' && !tenu.startsWith('seller:')) return 'confirme';
    const connue =
      propre !== undefined ||
      this.fundingFacts[orderId] !== undefined ||
      this.readinessFacts[orderId] !== undefined ||
      this.custodyFacts[orderId] !== undefined ||
      this.queue.snapshot().tasks.some(([, q]) => q.orderId === orderId) ||
      affectations.some((r) => this.ordresDeCourse(r).includes(orderId)) ||
      Object.values(this.colisDe).some((c) => c.orderIds.includes(orderId)) ||
      Object.values(this.colisCourses).some((c) => c.orderIds.includes(orderId));
    if (!connue) return 'inconnue';
    const aLEtal = await this.jamaisEnleve(orderId);
    if (aLEtal === 'muet') return 'muet';
    return aLEtal ? 'non_confirme' : 'confirme';
  }

  /**
   * The live courses whose buyer's code custody says is locked after five
   * wrong tries — custody's word, read fresh, never stored here. One row per
   * course with its locked articles. Bounded (see CUSTODY_CALLS_PER_BOARD),
   * in parallel, each read on the custodian read's own timeout; a read that
   * fails or is cut by the cap makes the list `partiel`, never quietly short.
   *
   * TOUR-DES-VERROUS-1 — past the cap, the articles custody named to the
   * founder as locked are asked on EVERY read (its alert sent him to this
   * list, and it stands until custody says unlocked, even once he closed the
   * alert), and so are those an earlier read found locked: every desk that
   * reads the board moves the turn, and only one shows the locks. The others
   * are asked in turn, each read taking up where the last stopped, so none
   * waits for ever behind the first ones.
   *
   * PORTE-TABLEAU-1 — the same read gives the pickup check's and the return
   * handover's locks: one `verrousBloques` row per course and kind, naming
   * its lock. A custody that does not say them gives no such row, and that
   * is not partial.
   */
  private async codesBloques(budget: number): Promise<{
    codesBloques: LigneBloquee[];
    verrousBloques: (LigneBloquee & { verrou: VerrouFichier })[];
    codesBloquesPartiel: boolean;
  }> {
    const courses = this.book
      .snapshot()
      .assignments.map(([, r]) => r)
      .filter((r) => ACTIVE_ASSIGNMENT_STATUSES.includes(r.status));
    const articles = courses.flatMap((course) => this.ordresDeCourse(course).map((orderId) => ({ course, orderId })));
    if (articles.length === 0) return { codesBloques: [], verrousBloques: [], codesBloquesPartiel: false };
    const custody = this.env.CUSTODY;
    const key = this.env.SERA_PRODUCE_SECRET ?? '';
    if (custody === undefined || key === '') return { codesBloques: [], verrousBloques: [], codesBloquesPartiel: true };
    const plafond = Math.max(0, budget);
    let lus = articles;
    let partiel = articles.length > plafond;
    if (partiel) {
      const depart = ((await this.state.storage.get<number>(CLE_TOUR_VERROUS)) ?? 0) % articles.length;
      const tour = [...articles.slice(depart), ...articles.slice(0, depart)];
      const nomme = ({ orderId }: { orderId: string }): boolean => this.verrousNommes.has(orderId);
      const ordre = [...tour.filter(nomme), ...tour.filter((a) => !nomme(a))];
      const laisses = new Set(ordre.slice(plafond));
      await this.state.storage.put(CLE_TOUR_VERROUS, articles.indexOf(ordre[plafond]!));
      lus = articles.filter((a) => !laisses.has(a));
    }
    const answers = await Promise.all(lus.map(async ({ orderId }) => {
      try {
        const res = await custody.fetch(
          new Request(`https://custody/produce/drop-code/lock?orderId=${encodeURIComponent(orderId)}`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${key}` },
            signal: AbortSignal.timeout(CUSTODY_READ_TIMEOUT_MS),
          }),
        );
        const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        if (!res.ok || body === null || body['ok'] !== true || typeof body['locked'] !== 'boolean') return null;
        const since = (v: unknown): string => (typeof v === 'string' ? v : '');
        const verrous: [VerrouFichier, string][] = [];
        for (const [verrou, champ] of Object.entries(VERROUS_FICHIER) as [VerrouFichier, string][]) {
          const lu = body[champ];
          if (typeof lu === 'object' && lu !== null && (lu as Record<string, unknown>)['locked'] === true) {
            verrous.push([verrou, since((lu as Record<string, unknown>)['since'])]);
          }
        }
        return { cliente: body['locked'] === true ? since(body['since']) : null, verrous };
      } catch (e) {
        journalService(orderId).warn('custody_read_failed', { ...idJournal(orderId), error: nomErreur(e) });
        return null;
      }
    }));
    const ranger = <L extends LigneBloquee>(lignes: Map<string, L>, cle: string, neuve: L, orderId: string, depuis: string): void => {
      const row = lignes.get(cle) ?? neuve;
      row.orderIds.push(orderId);
      if (depuis !== '' && (row.depuis === '' || depuis < row.depuis)) row.depuis = depuis;
      lignes.set(cle, row);
    };
    const rows = new Map<string, LigneBloquee>();
    const verrousRows = new Map<string, LigneBloquee & { verrou: VerrouFichier }>();
    lus.forEach(({ course, orderId }, i) => {
      const answer = answers[i];
      if (answer === null) {
        partiel = true;
        return;
      }
      if (answer === undefined) return;
      if (answer.cliente !== null || answer.verrous.length > 0) this.verrousNommes.add(orderId);
      const { assignmentId, riderId } = course;
      if (answer.cliente !== null) ranger(rows, assignmentId, { assignmentId, riderId, orderIds: [], depuis: answer.cliente }, orderId, answer.cliente);
      for (const [verrou, depuis] of answer.verrous) {
        ranger(verrousRows, `${verrou}:${assignmentId}`, { assignmentId, riderId, orderIds: [], depuis, verrou }, orderId, depuis);
      }
    });
    return { codesBloques: [...rows.values()], verrousBloques: [...verrousRows.values()], codesBloquesPartiel: partiel };
  }

  /**
   * The founder's board reads custody's word, not only the rider's last read:
   * every live article whose stored word does not place it with its course's
   * rider is asked again, custody's own custodian read on its own time limit,
   * in parallel, up to `budget` (see CUSTODY_CALLS_PER_BOARD) — in WHOLE
   * courses, in board order: a course read in part would show one article
   * with its rider and its package-mates elsewhere, so a course whose
   * articles do not all fit in what is left is not read fresh this time. A
   * fresh word is stored at once — a GET is not persisted by the wrapper.
   * Answers whether an article holding a dated word was left unread or not
   * answered: its reading on this board is as last heard, and that is said.
   * An article never heard reads `inconnue`, which says so on its own.
   */
  private async gardiensFrais(budget: number, now: string): Promise<boolean> {
    const parCourse = this.book
      .snapshot()
      .assignments.map(([, r]) => r)
      .filter((r) => ACTIVE_ASSIGNMENT_STATUSES.includes(r.status))
      .map((course) => this.ordresDeCourse(course).filter((orderId) => this.custodyFacts[orderId]?.custodian !== courierActor(course.riderId)));
    const date = new Set(parCourse.flat().filter((orderId) => this.custodyFacts[orderId] !== undefined));
    const lus: string[] = [];
    const laisses: string[] = [];
    for (const ids of parCourse) {
      if (lus.length + ids.length <= budget) lus.push(...ids);
      else laisses.push(...ids);
    }
    // A paid order no live course carries is asked too, with what the
    // courses leave, each at most once a minute (the wires' own pace): after
    // this book alone is rewound, custody may place with a rider a parcel
    // whose course the book no longer knows, and its word gives that parcel
    // its roads again — his day sheet, the end of his shift, « Colis perdu ».
    const enCourse = new Set(this.book.snapshot().assignments.map(([, r]) => r).filter((r) => ACTIVE_ASSIGNMENT_STATUSES.includes(r.status)).flatMap((r) => this.ordresDeCourse(r)));
    const nowMs = Date.now();
    const horsCourse = Object.entries(this.fundingFacts)
      .filter(([orderId, fait]) => fait.status === 'funded' && !enCourse.has(orderId) && (this.gardesHorsCourseAt[orderId] ?? 0) + 60_000 < nowMs)
      .map(([orderId]) => orderId)
      .slice(0, Math.max(0, budget - lus.length));
    for (const orderId of horsCourse) this.gardesHorsCourseAt[orderId] = nowMs;
    const answers = await Promise.all([...lus, ...horsCourse].map((orderId) => this.readCustodian(orderId, now)));
    if (answers.includes('known')) await this.state.storage.put(SNAP_CUSTODY_FACTS, this.custodyFacts);
    return laisses.some((orderId) => date.has(orderId)) || lus.some((orderId, i) => answers[i] !== 'known' && date.has(orderId));
  }

  /** The courses the manifest reads for one rider: every LIVE course, plus
   *  any closed-by-the-desk course whose package the ledger still places with
   *  him (« cancelled task can't leave custody inventory »). */
  private manifestCourses(riderId: string): ManifestCourse[] {
    const mine = courierActor(riderId);
    const rows: ManifestCourse[] = this.book
      .snapshot()
      .assignments.map(([, r]) => r)
      .filter((r) => r.riderId === riderId)
      .filter((r) => ACTIVE_ASSIGNMENT_STATUSES.includes(r.status) || this.ordresDeCourse(r).some((id) => this.custodyFacts[id]?.custodian === mine))
      .map((r) => {
        const autres = this.ordresDeCourse(r).slice(1);
        const retour = this.retours[r.assignmentId];
        return {
          assignmentId: r.assignmentId,
          taskId: r.taskId,
          orderId: r.orderId,
          active: ACTIVE_ASSIGNMENT_STATUSES.includes(r.status),
          retourOuvert: retour !== undefined,
          retourDecide: this.retourDecide[r.assignmentId] !== undefined,
          // COLIS-FOURNISSEUR-1 — each article of a package on its own word.
          ...(autres.length > 0 ? { autres, ...(retour?.orderIds !== undefined ? { enRetour: retour.orderIds } : {}) } : {}),
        };
      });
    // A course the desk RETIRED has no book row left (the orchestrator sweeps
    // book, queue, lease and witness together), yet the ledger may still place
    // its package with this rider: the fact read after the sweep is the only
    // trace, and it rides the inventory with no stop until a real road moves
    // it. « Cancelled task can't leave custody inventory » is the LEDGER's
    // word — the book's silence is a task-status fact and decides nothing.
    const listed = new Set(rows.flatMap((r) => [r.orderId, ...(r.autres ?? [])]));
    for (const [orderId, fact] of Object.entries(this.custodyFacts)) {
      if (fact.custodian !== mine || listed.has(orderId)) continue;
      rows.push({ assignmentId: `sans-course-${orderId}`, taskId: '', orderId, active: false, retourOuvert: false, retourDecide: false });
    }
    return rows;
  }

  /** Refresh custody's word for every course the rider's manifest reads.
   *  Answers whether EVERY course got a fresh answer — the end-shift's
   *  fail-closed condition. */
  private async refreshCustody(riderId: string, now: string): Promise<boolean> {
    const results = await Promise.all(
      this.manifestCourses(riderId)
        .flatMap((c) => [c.orderId, ...(c.autres ?? [])])
        .map((orderId) => this.readCustodian(orderId, now)),
    );
    return results.every((r) => r === 'known');
  }

  /** The parcels the ledger places with a rider that no course of his names —
   *  the manifest's own course-less rows, read for every rider custody names.
   *  The founder's desks list courses, so without this he never saw them.
   *  Derived, nothing stored. */
  private colisSansCourse(): { orderId: string; riderId: string; packageId: string | null; asOf: string }[] {
    const prefixe = courierActor('');
    const riders = new Set(
      Object.values(this.custodyFacts)
        .map((f) => f.custodian)
        .filter((c): c is string => c?.startsWith(prefixe) === true)
        .map((c) => c.slice(prefixe.length)),
    );
    return [...riders]
      .flatMap((riderId) =>
        this.manifestCourses(riderId)
          .filter((r) => r.assignmentId === `sans-course-${r.orderId}`)
          .map((r) => ({ orderId: r.orderId, riderId, packageId: this.custodyFacts[r.orderId]!.packageId, asOf: this.custodyFacts[r.orderId]!.asOf })),
      )
      .sort((a, b) => (a.orderId < b.orderId ? -1 : a.orderId > b.orderId ? 1 : 0));
  }

  private manifestFor(riderId: string): RiderManifestView {
    return deriveManifest(riderId, this.manifestCourses(riderId), (orderId) => this.custodyFacts[orderId]);
  }

  /** Whether the pending exception (if any) covers every package the ledger
   *  places with the rider right now. A package picked up AFTER the
   *  acknowledgment is not covered — the desk must look again. */
  private finDeServiceCouvre(riderId: string, held: readonly string[]): FinDeServiceRow | undefined {
    const row = this.finDeService[riderId];
    // Nothing carried ⇒ nothing to cover: an exception « for nothing » would
    // be a standing permission, never given.
    if (row === undefined || held.length === 0) return undefined;
    return held.every((id) => row.packageIds.includes(id)) ? row : undefined;
  }

  /** A pending exception that no longer covers what the ledger places with
   *  the rider — the package left by a real road, or another was picked up
   *  after the ack — is STALE: dropped, so it can neither lie to the rider's
   *  screen nor hide the desk's lever behind « en attente ». Answers whether
   *  a row was dropped (the caller persists). */
  private pruneFinDeService(riderId: string): boolean {
    if (this.finDeService[riderId] === undefined) return false;
    if (this.finDeServiceCouvre(riderId, this.manifestFor(riderId).custodyInventory) !== undefined) return false;
    delete this.finDeService[riderId];
    return true;
  }

  /** The pending exceptions the desk may act on: only those still covering
   *  what the ledger places with their rider (as last heard). */
  private finDeServiceEnAttente(): Record<string, FinDeServiceRow> {
    return Object.fromEntries(
      Object.entries(this.finDeService).filter(([riderId]) => this.finDeServiceCouvre(riderId, this.manifestFor(riderId).custodyInventory) !== undefined),
    );
  }

  /**
   * REPROGRAMMATION-2 — the founder's board read doubles as the recovery
   * hook for CUSTODY's wires too (the house law: a redelivered act or a
   * daily read revives a stranded wire, never a hand). For every live course
   * whose chain this object opened, custody's `/wires/reviver` re-arms a
   * reschedule row its spine says is due and wakes any rested return row —
   * so an order that was already in `reschedule` when the wire shipped tells
   * logistics on the founder's first read, not on its next act. Throttled to
   * once a minute per course, bounded, and each call on the custody reads'
   * own time limit: a custody that does not answer costs the board that
   * limit, never its answer.
   */
  private async reviveCustodyWires(): Promise<number> {
    const custody = this.env.CUSTODY;
    const key = this.env.SERA_PRODUCE_SECRET ?? '';
    if (custody === undefined || key === '') return 0;
    const nowMs = Date.now();
    const due = this.book
      .snapshot()
      .assignments.map(([, r]) => r)
      .filter((r) => ACTIVE_ASSIGNMENT_STATUSES.includes(r.status))
      // Only an article this book still has under way: custody tells again
      // an ending this book is asking about (see its `/wires/reviver`).
      .flatMap((r) => this.ordresDeCourse(r).filter((orderId) => this.colisCourses[r.assignmentId]?.reglement[orderId] === undefined))
      .filter((orderId) => this.custodyOutbox[orderId]?.phase === 'done' && (this.wiresRevivedAt[orderId] ?? 0) + 60_000 < nowMs)
      .slice(0, 20);
    for (const orderId of due) this.wiresRevivedAt[orderId] = nowMs;
    await Promise.all(due.map(async (orderId) => {
      try {
        const res = await custody.fetch(new Request('https://custody/produce/wires/reviver', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
          body: JSON.stringify({ orderId }),
          signal: AbortSignal.timeout(CUSTODY_READ_TIMEOUT_MS),
        }));
        await res.text();
      } catch (e) {
        // Not this read's affair: the next read asks again.
        journalService(orderId).warn('custody_revive_failed', { ...idJournal(orderId), error: nomErreur(e) });
      }
    }));
    return due.length;
  }

  /**
   * RETOUR-VIVANT-1 — arm the two handover keys on custody, at-least-once,
   * on `flushCustodyProduce`'s exact terms (same binding, same key, `res.ok`
   * alone decides — custody's arm replays its recorded answer on a
   * redelivery, so a retry can never double anything; missing config is the
   * honest `no_config` rest, re-checked every flush).
   */
  private async flushRetourArm(budget: { appels: number; coupe: boolean }): Promise<number> {
    const custody = this.env.CUSTODY;
    const key = this.env.SERA_PRODUCE_SECRET ?? '';
    let worst = 0;
    let changed = false;
    // Least-tried first: see CUSTODY_CALLS_PER_ALARM.
    for (const [assignmentId, row] of Object.entries(this.retours).sort(([, a], [, b]) => a.armAttempts - b.armAttempts)) {
      if (row.armPhase === 'done') continue;
      if (custody === undefined || key === '') {
        if (row.armRest !== 'no_config') {
          this.retours[assignmentId] = { ...row, armRest: 'no_config' };
          changed = true;
          this.nonLivre(SNAP_RETOURS, row.orderId, row.armAttempts, { reason: 'not_configured' });
        }
        continue;
      }
      let panne: Panne = { reason: 'no_answer' };
      const arm = async (orderId: string, kind: string, secret: string, suffix: string): Promise<boolean> => {
        budget.appels -= 1;
        try {
          const res = await custody.fetch(new Request('https://custody/produce/secrets/arm', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
            body: JSON.stringify({ orderId, command_id: `arm-retour-${suffix}-${assignmentId}`, kind, secret }),
            // Same alarm as the pickup road: a stall here would hold it too.
            signal: AbortSignal.timeout(CUSTODY_READ_TIMEOUT_MS),
          }));
          panne = panneDe(res);
          if (res.ok) return true;
          // SAC-RETOUR-1 — a key already spent on this file means its two-key
          // handover happened (custody consumes both or neither): the article
          // is home, and a new round's key has nothing left to open there.
          return res.status === 409 && ((await res.json().catch(() => null)) as { reason?: unknown } | null)?.reason === 'secret_already_used';
        } catch (e) {
          panne = panneJetee(e);
          return false;
        }
      };
      // SAC-RETOUR-1 — each seller key under its own id: custody answers a
      // reused id with its first answer, or refuses it when the key differs.
      const vendeur = row.tourVendeur === undefined || row.tourVendeur === 0 ? 'seller' : `seller-${row.tourVendeur}`;
      // COLIS-FOURNISSEUR-1 — the two keys go on EVERY article's own file in
      // the bag (each ledger consumes them for itself at the handover); an
      // article already armed is not asked again.
      const armes = new Set(row.armes ?? []);
      // Both keys of every article left, in this run or the next (a bag holds at most ten).
      if (budget.appels < 2 * (row.orderIds ?? [row.orderId]).filter((id) => !armes.has(id)).length) {
        budget.coupe = true;
        continue;
      }
      // The article whose arm did not land, if one did not.
      let enEchec: string | undefined;
      for (const orderId of row.orderIds ?? [row.orderId]) {
        if (armes.has(orderId)) continue;
        const rider = await arm(orderId, 'rider_return_confirmation', row.codeRetour, 'rider');
        const seller = rider && (await arm(orderId, 'seller_return_acceptance', row.codeFournisseur, vendeur));
        if (!seller) {
          enEchec = orderId;
          break;
        }
        armes.add(orderId);
      }
      // ⚠ MERGE ONTO THE CURRENT ROW, NOT THE ONE CAPTURED BEFORE THE AWAITS.
      // The supplier's `/intake/retour/verify` can land while this flush is
      // waiting on custody (outbound fetches do not hold the input gate), and
      // writing `...row` back would silently ERASE his `confirmeAt` — seen once
      // as a null confirmation in the cross-Worker seam under parallel load.
      // (And an article joining the bag meanwhile keeps the row pending.)
      const current = this.retours[assignmentId];
      // …and a row that LEFT meanwhile (its course closed and moved) stays gone.
      if (current === undefined) continue;
      // SAC-RETOUR-1 — an article joined after the supplier confirmed while
      // this flush waited: what it armed carries the replaced seller key, so
      // the new round's own list stands and every article is armed again.
      const retenus = (current.tourVendeur ?? 0) === (row.tourVendeur ?? 0) ? armes : new Set(current.armes ?? []);
      const tousArmes = (current.orderIds ?? [current.orderId]).every((id) => retenus.has(id));
      const next: RetourRow = { ...current, armes: [...retenus], armRest: 'none', armAttempts: current.armAttempts + 1, armPhase: tousArmes ? 'done' : 'pending' };
      this.retours[assignmentId] = next;
      changed = true;
      if (next.armPhase !== 'done') worst = Math.max(worst, next.armAttempts);
      if (enEchec !== undefined && next.armPhase !== 'done') this.nonLivre(SNAP_RETOURS, enEchec, next.armAttempts, panne);
    }
    if (changed) await this.state.storage.put(SNAP_RETOURS, this.retours);
    return worst;
  }

  /**
   * VRAI-ROUTE — the producer wire into custody, at-least-once. Two calls per
   * order, strictly ordered (custody refuses an arm before its chain is
   * open): `/produce/order/open`, then `/produce/secrets/arm` with the
   * machine pickup code. `res.ok` alone decides — custody's open answers
   * `already_open` 200 on a redelivery and its arm replays its recorded
   * answer, so a retry can never double anything. A 4xx is a producer bug
   * and stays a repeating refusal in both Workers' logs (the eligibility
   * wire's own taxonomy). Missing config or a readiness fact that never
   * named its supplier are HONEST rests, re-checked every flush.
   */
  private async flushCustodyProduce(budget: { appels: number; coupe: boolean }): Promise<number> {
    const custody = this.env.CUSTODY;
    const key = this.env.SERA_PRODUCE_SECRET ?? '';
    let worst = 0;
    let changed = false;
    let replaced = false;
    // Least-tried first: see CUSTODY_CALLS_PER_ALARM.
    for (const [orderId, row] of Object.entries(this.custodyOutbox).sort(([, a], [, b]) => a.attempts - b.attempts)) {
      if (row.phase === 'done') continue;
      if (custody === undefined || key === '') {
        if (row.rest !== 'no_config') {
          this.custodyOutbox[orderId] = { ...row, rest: 'no_config' };
          changed = true;
          this.nonLivre(SNAP_CUSTODY_OUTBOX, orderId, row.attempts, { reason: 'not_configured' }, row.phase === 'arm' ? 'arm' : 'open');
        }
        continue;
      }
      if (row.supplierRef === undefined) {
        if (row.rest !== 'no_supplier') {
          this.custodyOutbox[orderId] = { ...row, rest: 'no_supplier' };
          changed = true;
          this.nonLivre(SNAP_CUSTODY_OUTBOX, orderId, row.attempts, { reason: 'no_supplier' }, row.phase === 'arm' ? 'arm' : 'open');
        }
        continue;
      }
      // An open is followed by its arm: both in this run, or neither.
      if (budget.appels < (row.phase === 'open' ? 2 : 1)) {
        budget.coupe = true;
        continue;
      }
      const next: CustodyProduceRow = { ...row, rest: 'none' };
      let refus: unknown;
      let panne: Panne = { reason: 'no_answer' };
      const post = async (path: string, body: unknown): Promise<boolean> => {
        budget.appels -= 1;
        try {
          const res = await custody.fetch(new Request(`https://custody${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
            body: JSON.stringify(body),
            // The reads' bound fits these writes too (same binding, same hop): a
            // post cut off here is « not ok », retried on backoff, and custody
            // replays a write that did land, so nothing is doubled.
            signal: AbortSignal.timeout(CUSTODY_READ_TIMEOUT_MS),
          }));
          panne = panneDe(res);
          if (!res.ok) refus = ((await res.json().catch(() => null)) as Record<string, unknown> | null)?.['reason'];
          return res.ok;
        } catch (e) {
          panne = panneJetee(e);
          return false;
        }
      };
      if (next.phase === 'open') {
        const opened = await post('/produce/order/open', {
          orderId,
          taskId: next.taskId,
          // Single-package pilot (founder ruling 3): the package id is the
          // order's own, and the correlation is the order's own — the same
          // shapes the founder's hand used to type at the ops door.
          packageId: packageIdOf(orderId),
          correlationId: `corr-${orderId}`,
          supplierId: next.supplierRef,
          paymentMode: next.paymentMode,
          // RETOUR-CHANGEMENT-AVIS — custody may take her change of mind on this
          // article as final only if it TRAVELS with others: the course's
          // articles frozen at assign, never the package's membership (a
          // member cancelled before dispatch leaves the other alone — verifier m1).
          ...((this.colisCourses[next.assignmentId]?.orderIds.length ?? 1) > 1 ? { colis: true } : {}),
        });
        if (opened) next.phase = 'arm';
      }
      // The row was replaced or left while the open was answered: arming now
      // would send the ended course's code. The guards below settle the row.
      if (next.phase === 'arm' && this.custodyOutbox[orderId] === row) {
        const armed = await post('/produce/secrets/arm', {
          orderId,
          command_id: next.armId ?? `arm-pickup-${next.assignmentId}`,
          kind: 'pickup_verification_code',
          secret: next.code,
        });
        if (armed) next.phase = 'done';
        // An ending's re-arm over a code already used at the stall: custody
        // refuses it for ever, and a used code can never verify again, so
        // nothing a phone holds still opens this pickup. The row is at rest.
        else if (next.armId !== undefined && refus === 'secret_already_used') next.phase = 'done';
      }
      // The row left while custody answered (its course closed on custody's
      // word, or the desk retired the order): writing it back would make a
      // closed order hot again.
      if (this.custodyOutbox[orderId] === undefined) continue;
      // The row was rewritten while custody answered (the course ended and
      // re-armed, or a new course took the order): writing this answer back
      // would put the old code's row in its place. The new row is flushed
      // on its own, below.
      if (this.custodyOutbox[orderId] !== row) {
        replaced = true;
        continue;
      }
      // A retired order's row was kept only to carry its fresh code: once
      // custody holds it (or the old code was already spent), it leaves.
      if (next.phase === 'done' && row.retire === true) {
        delete this.custodyOutbox[orderId];
        changed = true;
        continue;
      }
      next.attempts = row.attempts + 1;
      this.custodyOutbox[orderId] = next;
      changed = true;
      if (next.phase !== 'done') worst = Math.max(worst, next.attempts);
      if (next.phase !== 'done') this.nonLivre(SNAP_CUSTODY_OUTBOX, orderId, next.attempts, panne, next.phase === 'arm' ? 'arm' : 'open');
    }
    if (changed) await this.state.storage.put(SNAP_CUSTODY_OUTBOX, this.custodyOutbox);
    return replaced ? Math.max(worst, await this.flushCustodyProduce(budget)) : worst;
  }

  /** Reviving is only ever an alarm: the flush re-judges every rest itself.
   *  Called from the founder's board read and from a replayed assign — the
   *  house recovery law (a redelivered act revives a stranded wire). */
  private async reviveCustodyProduce(): Promise<void> {
    if (!Object.values(this.custodyOutbox).some((r) => r.phase !== 'done')) return;
    if (this.horsBalayage(await this.state.storage.getAlarm()) !== null) return;
    await this.state.storage.setAlarm(Date.now()).catch((e) => this.rearmeEchoue(e));
  }

  /**
   * A road into custody resting on a long backoff is brought forward by a
   * read that already happens — the founder's board, or the rider's own poll
   * for HIS course (`orderIds`) — so a code custody could not take earlier
   * reaches it soon after custody answers. Never faster than the wire
   * revivals' own pace per order (once a minute, kept in `reveilleAt`), and
   * never when the next try is already booked within that pace: a sooner try
   * is never pushed back. Every row it wakes is stamped, since the flush
   * re-judges every row itself.
   */
  private async reveillerProduce(orderIds?: readonly string[]): Promise<void> {
    const nowMs = Date.now();
    const dus = (orderIds ?? Object.keys(this.custodyOutbox)).filter((orderId) => {
      const row = this.custodyOutbox[orderId];
      return row !== undefined && row.phase !== 'done' && (this.reveilleAt[orderId] ?? 0) + 60_000 < nowMs;
    });
    if (dus.length === 0) return;
    const reserve = this.horsBalayage(await this.state.storage.getAlarm());
    if (reserve !== null && reserve <= nowMs + 60_000) return;
    for (const [orderId, row] of Object.entries(this.custodyOutbox)) if (row.phase !== 'done') this.reveilleAt[orderId] = nowMs;
    await this.state.storage.setAlarm(nowMs).catch((e) => this.rearmeEchoue(e));
  }

  /**
   * A course that ended before custody (declined, its answer window passed,
   * taken back) must leave nothing a phone could still present at the stall:
   * each of its orders' rows is re-armed with a fresh code nobody holds,
   * through the same producer wire as the first arm. Custody's registry
   * replaces an unconsumed pickup code on re-arm (SE-I05: « Pickup also
   * requires assigned session + `pickupVerificationCode` »). A row already
   * rewritten for a newer course is left alone. Returns whether a row moved;
   * the caller's persist stores it with the ending.
   */
  private desarmer(ended: { assignmentId: string; orderId: string }): boolean {
    let moved = false;
    for (const id of this.ordresDeCourse(ended)) {
      const row = this.custodyOutbox[id];
      if (row === undefined || row.assignmentId !== ended.assignmentId) continue;
      this.custodyOutbox[id] = {
        ...row,
        phase: row.phase === 'open' ? 'open' : 'arm',
        attempts: 0,
        code: mintCodeVerification(),
        armId: `arm-pickup-fin-${ended.assignmentId}`,
      };
      moved = true;
    }
    return moved;
  }

  /** The sweep, followed by the re-arm of every course it gave back. */
  private async balayer(now: string): Promise<Awaited<ReturnType<LeasedDispatch['expireDue']>>> {
    const swept = await this.dispatch.expireDue(now);
    let moved = false;
    for (const ended of swept.requeued) moved = this.desarmer(ended) || moved;
    // An offer of a cancelled order given back has nothing left to wait for.
    for (const ended of swept.requeued) await this.finirAnnulee(ended.orderId, now);
    if (moved) await this.state.storage.setAlarm(Date.now()).catch((e) => this.rearmeEchoue(e));
    return swept;
  }

  /**
   * ═══ ADRESSE-30-JOURS-1 — THE 30-DAY SWEEP SHARES THE ALARM, NEVER ITS PACE ═══
   *
   * The sweep runs at the end of every alarm run, after the roads into
   * custody, and sets the alarm only for itself: when the slot is empty or
   * holds its own wake, and when no row those roads would try is waiting —
   * so it never moves their next try, nor adds one. While their work is
   * pending the sweep rides their runs.
   */
  private essaisEnAttente(): boolean {
    if (this.env.CUSTODY === undefined || (this.env.SERA_PRODUCE_SECRET ?? '') === '') return false;
    return (
      Object.values(this.custodyOutbox).some((r) => r.phase !== 'done' && r.supplierRef !== undefined) ||
      Object.values(this.retours).some((r) => r.armPhase !== 'done')
    );
  }

  /** The alarm as the other work reads it: the sweep's own wake is no alarm of theirs. */
  private horsBalayage(alarme: number | null): number | null {
    return alarme !== null && alarme === this.reveilBalayage ? null : alarme;
  }

  /** Set the sweep's wake when it has work and the slot is its to set (see above). */
  private async armerBalayage(): Promise<void> {
    try {
      if (this.essaisEnAttente()) return;
      const alarme = await this.state.storage.getAlarm();
      if (this.horsBalayage(alarme) !== null) return;
      const prochain = await prochainPassage(this.state.storage, COURSE_PREFIX, Date.now());
      if (prochain === null || prochain === alarme) return;
      await this.state.storage.put(CLE_REVEIL, prochain);
      this.reveilBalayage = prochain;
      await this.state.storage.setAlarm(prochain).catch((e) => this.rearmeEchoue(e));
    } catch (e) {
      this.rearmeEchoue(e);
    }
  }

  /** One run's erase. A refused write is said once and left for a later run: nothing is half-written, nothing re-arms for it. */
  private async balayerAdresses(): Promise<boolean> {
    try {
      await balayerAdresses(this.state.storage, COURSE_PREFIX, Date.now());
      return true;
    } catch (e) {
      journalService().error('course_erase_failed', { error: nomErreur(e) });
      return false;
    }
  }

  async alarm(): Promise<void> {
    await this.ensureLoaded();
    const budget = { appels: CUSTODY_CALLS_PER_ALARM, coupe: false };
    const producePending = await this.flushCustodyProduce(budget);
    // RETOUR-VIVANT-1 — the return keys' arm, same alarm, own state.
    const retourPending = await this.flushRetourArm(budget);
    const pending = Math.max(producePending, retourPending);
    if (pending > 0 || budget.coupe) {
      // A run its budget cut short with nothing failed goes on at once; a failure keeps its backoff.
      const backoffMs = pending > 0 ? Math.min(30_000 * 2 ** Math.min(pending, 7), 3_600_000) : 0;
      // An act that set an alarm for now while this one ran (an ending's
      // re-arm, an assign) keeps it: the backoff never pushes it back.
      const deja = await this.state.storage.getAlarm().catch(() => null);
      const at = Date.now() + backoffMs;
      await this.state.storage.setAlarm(deja === null ? at : Math.min(deja, at)).catch((e) => this.rearmeEchoue(e));
    }
    if (await this.balayerAdresses()) await this.armerBalayage();
  }

  async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname.startsWith(PREFIXE_RESTAURATION)) return repondreRestauration(this.state, request);
    await this.ensureLoaded();
    const chargement = this.chargements;
    let response: Response;
    try {
      response = await this.route(request);
    } catch (erreur) {
      // In-memory state may hold a half-applied mutation that was never
      // persisted — drop it and reload from the last durable truth.
      this.loaded = false;
      journalService().error('request_failed', { error: nomErreur(erreur) });
      // A door that saves on its own (a close, a shift) is named like the save below.
      if (erreur instanceof SauvegardeRefusee) return Response.json({ ok: false, reason: 'persist_failed' }, { status: 500 });
      return Response.json({ ok: false, reason: 'internal_error' }, { status: 500 });
    }
    // A save writes every hot value. Three doors change none on their own:
    // a code check reads, a founder alert stores its own row, and an empty
    // sweep moves nothing (the sweep door saves itself when it moves
    // something). Each skips the save while no record waits in the cold
    // writes; one that waits is stored by this request, as by any other.
    const sansSauvegarde =
      (SANS_SAUVEGARDE.has(new URL(request.url).pathname) || this.inchanges.has(request)) && Object.keys(this.aEcrire).length === 0;
    if (request.method !== 'GET' && !sansSauvegarde) {
      // Memory was loaded again while this request waited (a save was refused,
      // then a later request reloaded): its change was made on the copy that
      // was dropped. It saves nothing over what later requests stored, and
      // fails by name like a refused save.
      if (this.chargements !== chargement) {
        journalService().error('request_failed', { error: 'memory_reloaded' });
        return Response.json({ ok: false, reason: 'persist_failed' }, { status: 500 });
      }
      try {
        await this.persist();
      } catch (e) {
        // The storage refused the write: memory now holds a change that was
        // never stored. Serving it would split what riders and the board see
        // from what survives the next eviction, and every later write would
        // re-send the same refused value — so the change is dropped, the
        // next request reloads from storage, and this one fails by name.
        this.loaded = false;
        journalService().error('request_failed', { error: nomErreur(e) });
        return Response.json({ ok: false, reason: 'persist_failed' }, { status: 500 });
      }
    }
    return response;
  }

  /** One line for a send into custody that did not land, or for a row coming
   *  to rest. It names the wire and its fixed phase, never the body it carries. */
  private nonLivre(outbox: string, orderId: string, attempts: number, panne: Panne, phase?: 'open' | 'arm'): void {
    journalService(orderId)[niveauPanne(panne)]('outbox_undelivered', {
      outbox,
      ...(phase === undefined ? {} : { phase }),
      ...idJournal(orderId),
      attempts,
      ...panne,
    });
  }

  /** Nothing retries a lost re-arm by itself: the wire waits for the next
   *  act on the book, so the miss is said at error. */
  private rearmeEchoue(e: unknown): void {
    journalService().error('alarm_rearm_failed', { error: nomErreur(e) });
  }

  private async route(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    const now = new Date().toISOString();

    // ── THE authority's raw command door (preserved from AssignmentLeaseDO,
    //    ops-gated by the router since SE-LIVE-1) ──────────────────────────
    if (pathname === '/authority/dispatch') {
      if (request.method !== 'POST') {
        return Response.json({ ok: false, reason: 'method_not_allowed' }, { status: 405 });
      }
      let cmd: LeaseCommand;
      try {
        cmd = (await request.json()) as LeaseCommand;
      } catch {
        return malformed();
      }
      if (cmd == null || typeof cmd !== 'object' || typeof cmd.command_id !== 'string') {
        return malformed();
      }
      const decision = await this.authority.send(cmd);
      return Response.json(decision, { status: decision.ok ? 200 : 409 });
    }

    // ── Intake door (router-gated: SERA_INTAKE_SECRET) ────────────────────
    if (request.method === 'POST' && pathname === '/intake/task-ready') {
      const body = await request.json().catch(() => null);
      if (body === null) return malformed();
      const ferme = await this.tacheFermee(body);
      if (ferme !== null) return ferme;
      const outcome = this.queue.onTaskReady(body, now);
      if (!outcome.admitted) {
        // The gate finds no hot fact for a refused order whose facts moved: its record says « cancelled », as the fact did.
        const tache = ((body as Record<string, unknown>)['payload'] as Record<string, unknown> | undefined)?.['task'] as Record<string, unknown> | undefined;
        const annulee = outcome.reason === 'funding_projection_stale' && typeof tache?.['orderId'] === 'string' && (await this.refuseeRangee(tache['orderId'])) !== undefined;
        return Response.json({ ok: false, admitted: false, reason: annulee ? 'order_cancelled' : outcome.reason }, { status: 422 });
      }
      if (!outcome.duplicate) this.aEcrire[`${POINTEUR_TACHE}${outcome.task.id}`] = outcome.task.orderId;
      return Response.json({ ok: true, admitted: true, duplicate: outcome.duplicate, taskId: outcome.task.id });
    }
    if (request.method === 'POST' && pathname === '/intake/funding') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      const status = body?.['status'];
      if (
        body === null ||
        !isStr(body['orderId']) ||
        (status !== 'funded' && status !== 'unfunded' && status !== 'cancelled') ||
        !isStr(body['paymentMode']) ||
        !isIso(body['asOf']) ||
        (body['stale'] !== undefined && typeof body['stale'] !== 'boolean')
      ) {
        return malformed();
      }
      const orderId = body['orderId'] as string;
      /**
       * COLIS-FOURNISSEUR-1 — the package this order travels in, as Shop+
       * says it (canon `OrderPackageSchema`). REFUSED, NOT IGNORED when it is
       * not a package this order is in. WRITE-ONCE: an order's package is
       * decided when she pays and never moves, so a later fact that names
       * another one is a producer bug said by name (409) — never a silent
       * regroup of a bag a rider may already carry. A later fact that names
       * none keeps the one already heard.
       */
      const colis = lireColis(body['package'], orderId);
      if (colis === 'malformed') return Response.json({ ok: false, reason: 'package_malformed' }, { status: 400 });
      // MESSAGES-PARTAGES-1 — Shop+'s message in its canon shape, after every check this door already made.
      const fonds = FundingMessageV1Schema.safeParse(body);
      if (!fonds.success) return malformed(champRefuse(fonds.error.issues));
      // Before anything is read or written: a refused fact changes nothing, its package included.
      if (dateEnAvance(body['asOf'] as string)) return Response.json({ ok: false, reason: 'as_of_in_future' }, { status: 422 });
      // A CLOSED order's facts live in its record: the same rules, the same
      // answers, applied there — never back into the hot projections, so the
      // order can never come back to « à préparer ».
      const dansLeDossier = (fermee: CourseArchive): Response => {
        if (colis !== undefined && fermee.colis !== undefined && !memeColis(colis, fermee.colis)) {
          return Response.json({ ok: false, reason: 'package_contradicts_stored' }, { status: 409 });
        }
        const fait: FundingFact = { status, paymentMode: body['paymentMode'] as string, asOf: body['asOf'] as string, stale: (body['stale'] as boolean | undefined) ?? false };
        const ignoreFerme = financementIgnore(fermee.funding, fait);
        if (ignoreFerme !== null) return Response.json({ ok: true, orderId, applied: false, reason: ignoreFerme });
        this.aEcrire[`${COURSE_PREFIX}${orderId}`] = { ...fermee, funding: fait, ...(fermee.colis === undefined && colis !== undefined ? { colis } : {}) } satisfies CourseArchive;
        return Response.json({ ok: true, orderId, applied: true });
      };
      const fermee = await this.archiveDe(orderId);
      if (fermee !== undefined) return dansLeDossier(fermee);
      const colisConnu = this.colisDe[orderId];
      if (colis !== undefined && colisConnu !== undefined && !memeColis(colis, colisConnu)) {
        return Response.json({ ok: false, reason: 'package_contradicts_stored' }, { status: 409 });
      }
      if (colis !== undefined && colisConnu === undefined) this.colisDe[orderId] = colis;
      const incoming: FundingFact = {
        status,
        paymentMode: body['paymentMode'] as string,
        asOf: body['asOf'] as string,
        stale: (body['stale'] as boolean | undefined) ?? false,
      };
      // At-least-once producers REDELIVER. A fact older than the stored one
      // is acknowledged but never applied — a replayed 'funded' from before
      // a 'cancelled' must not re-open admission (SE-I02; verifier finding).
      const ignore = financementIgnore(this.fundingFacts[orderId], incoming);
      if (ignore !== null) return Response.json({ ok: true, orderId, applied: false, reason: ignore });
      /**
       * An article of a package on the road that Shop+ cancels ends « never
       * picked up » when custody's fresh word agrees: no courier ever took it
       * and no check at the stall was accepted. It is still at its seller, so
       * it is neither counted on the fleet book nor sent home, and the course
       * ends once the rest has. Custody silent: nothing is written, and Shop+
       * sends the same fact again.
       */
      const course = status === 'cancelled' ? this.courseDe(orderId) : undefined;
      const colisCourse = course === undefined ? undefined : this.colisCourses[course.assignmentId];
      /**
       * Founder choice: « Annuler et rembourser » keeps working after « prêt »
       * until a rider has sealed the parcel, and Séra refuses the rider's
       * pickup check once it hears of the cancel. An order carried ALONE on a
       * live course, cancelled before its seal, leaves the road: a check
       * custody accepted is cancelled by custody's own act for a check
       * cancelled before the seal, and the course is taken back as
       * « Reprendre » does — so the rider is free, the stall's check answers
       * « non confirmé », and his later check or seal is refused (he no
       * longer holds the course). The cancelled order's task then ends with
       * no return to the queue (`finirAnnulee` below). The course is marked
       * first, as « Reprendre » marks it, so no check or seal lands while
       * custody answers. A parcel already sealed is the rider's: nothing of
       * its road moves here. Custody silent: nothing is written, Shop+ sends
       * the same fact again.
       */
      /**
       * A cancel for an order no live course carries, which custody has a
       * file for (an older « Retirer » left sealed parcels in a rider's hands
       * with no course naming them): custody's own word is read once, as the
       * course branch reads it. Sealed → the founder's line; silent → nothing
       * stored, Shop+ sends the same fact again. A course or a record that
       * appeared while custody answered sends the retry down its own branch.
       */
      // A file exists once custody answered for the order, or once its open landed.
      const dossierCustody = this.custodyFacts[orderId] !== undefined || (this.custodyOutbox[orderId]?.phase ?? 'open') !== 'open';
      if (status === 'cancelled' && course === undefined && dossierCustody) {
        const lu = await this.controleDe(orderId);
        if (lu === 'muet' || this.courseDe(orderId) !== undefined) return Response.json({ ok: false, reason: 'custody_unverifiable' }, { status: 503 });
        const fermeeEntreTemps = await this.archiveDe(orderId);
        if (fermeeEntreTemps !== undefined) return dansLeDossier(fermeeEntreTemps);
        if (lu.commencee) await this.annuleeApresScelle(orderId, now);
      }
      if (course !== undefined && colisCourse === undefined) {
        if (this.reprisesEnCours.has(course.assignmentId)) return Response.json({ ok: false, reason: 'custody_unverifiable' }, { status: 503 });
        this.reprisesEnCours.add(course.assignmentId);
        try {
          const fin = await this.annulerAvantLeScelle(orderId, course, incoming, now);
          if (fin === 'muet') return Response.json({ ok: false, reason: 'custody_unverifiable' }, { status: 503 });
          if (fin === 'scelle') await this.annuleeApresScelle(orderId, now);
        } finally {
          this.reprisesEnCours.delete(course.assignmentId);
        }
      }
      /**
       * Founder choice, the bag half: an article of a bag cancelled after
       * « prêt » and before its seal ends « never picked up » too. A check
       * custody accepted for it is cancelled first, by the same act as above,
       * and the rest of the bag goes on. The article is marked while custody
       * answers, so no check or seal of it lands meanwhile (the verify door's
       * `courseAcceptee`). A sealed article is the rider's: nothing moves.
       */
      let jamaisEnleve = false;
      if (colisCourse !== undefined && colisCourse.reglement[orderId] === undefined) {
        this.annulationsEnCours.add(orderId);
        let mot: boolean | 'muet';
        try {
          const controle = await this.annulerControle(orderId, now);
          if (controle === 'scelle') await this.annuleeApresScelle(orderId, now);
          mot = controle === 'muet' ? 'muet' : controle === 'scelle' ? false : await this.jamaisEnleve(orderId);
        } finally {
          this.annulationsEnCours.delete(orderId);
        }
        if (mot === 'muet') return Response.json({ ok: false, reason: 'custody_unverifiable' }, { status: 503 });
        // The course closed or moved while custody answered: a closed one's
        // record takes the fact, and no ending is written over either.
        const memeCourse = course !== undefined && this.courseDe(orderId)?.assignmentId === course.assignmentId;
        if (!memeCourse) {
          const fermeeEntreTemps = await this.archiveDe(orderId);
          if (fermeeEntreTemps !== undefined) return dansLeDossier(fermeeEntreTemps);
        }
        jamaisEnleve = mot && memeCourse;
      }
      this.fundingFacts[orderId] = incoming;
      if (jamaisEnleve && course !== undefined && colisCourse !== undefined) {
        colisCourse.reglement[orderId] = 'non_enlevee';
        if (colisRegle(colisCourse.orderIds, colisCourse.reglement)) {
          const outcome = await this.fermerColis(course.orderId, colisCourse, now);
          if (outcome.ok && !outcome.duplicate) this.archiverCourse(outcome.assignment, now);
        }
      }
      if (status === 'cancelled') {
        await this.finirAnnulee(orderId, now);
        this.rangerRefusee(orderId, now);
      }
      return Response.json({ ok: true, orderId, applied: true });
    }
    if (request.method === 'POST' && pathname === '/intake/readiness') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (
        body === null ||
        !isStr(body['orderId']) ||
        typeof body['ready'] !== 'boolean' ||
        !isIso(body['asOf']) ||
        (body['stale'] !== undefined && typeof body['stale'] !== 'boolean') ||
        // VRAI-ROUTE — refused, not ignored: a supplierRef that is present
        // but not a usable string is a malformed fact, never a silent drop.
        (body['supplierRef'] !== undefined && !isStr(body['supplierRef']))
      ) {
        return malformed();
      }
      // MESSAGES-PARTAGES-1 — Boutik+'s message in its canon shape, after every check this door already made.
      const pret = ReadinessMessageV1Schema.safeParse(body);
      if (!pret.success) return malformed(champRefuse(pret.error.issues));
      if (dateEnAvance(body['asOf'] as string)) return Response.json({ ok: false, reason: 'as_of_in_future' }, { status: 422 });
      const orderId = body['orderId'] as string;
      const incoming: ReadinessFact = {
        ready: body['ready'] as boolean,
        asOf: body['asOf'] as string,
        stale: (body['stale'] as boolean | undefined) ?? false,
        ...(body['supplierRef'] !== undefined ? { supplierRef: body['supplierRef'] as string } : {}),
      };
      const fermee = await this.archiveDe(orderId);
      if (fermee !== undefined) {
        // A CLOSED order's facts live in its record (the funding door's law).
        if (fermee.readiness !== undefined && Date.parse(incoming.asOf) < Date.parse(fermee.readiness.asOf)) {
          return Response.json({ ok: true, orderId, applied: false, reason: 'older_fact_ignored' });
        }
        this.aEcrire[`${COURSE_PREFIX}${orderId}`] = { ...fermee, readiness: incoming } satisfies CourseArchive;
        return Response.json({ ok: true, orderId, applied: true });
      }
      // Same ordering law as funding: an older redelivered fact never wins.
      const stored = this.readinessFacts[orderId];
      if (stored !== undefined && Date.parse(incoming.asOf) < Date.parse(stored.asOf)) {
        return Response.json({ ok: true, orderId, applied: false, reason: 'older_fact_ignored' });
      }
      this.readinessFacts[orderId] = incoming;
      // VRAI-ROUTE — a producer row parked on « no_supplier » learns its
      // supplier from the redelivered fact and gets back on the road.
      const parked = this.custodyOutbox[orderId];
      if (parked !== undefined && parked.phase !== 'done' && parked.supplierRef === undefined && incoming.supplierRef !== undefined) {
        this.custodyOutbox[orderId] = { ...parked, supplierRef: incoming.supplierRef };
        await this.reviveCustodyProduce();
      }
      return Response.json({ ok: true, orderId, applied: true });
    }

    // ── Ops door (router-gated: SERA_OPS_SECRET — the founder) ────────────
    if (request.method === 'GET' && pathname === '/ops/board') {
      /**
       * ⚠ THE SWEEP RUNS LAZILY, HERE AND ON `/rider/moi` — nothing else ever
       * ran it. `/ops/expire-due` existed with NO caller, so an assignment a
       * rider never acknowledged (the founder's course to a rider whose app
       * predates the accept screen) stayed `active_unacknowledged` for ever:
       * the task never requeued, the rider never freed. Every live read now
       * settles overdue leases first, so what the founder and the rider see
       * is always the post-deadline truth. Same proven `expireDue` the ops
       * route calls; its events ride the response there — a lazy sweep's
       * outcome is fully visible in the very board it returns.
       */
      // A GET is not persisted by the wrapper: a sweep that gave a course back
      // stores the ending and its re-arm together, here.
      if ((await this.balayer(now)).requeued.length > 0) await this.persist();
      // VRAI-ROUTE — the founder's daily read doubles as the recovery hook
      // for a producer row parked before its config or supplier existed.
      await this.reviveCustodyProduce();
      // …and a road resting on a long backoff, at the pace.
      await this.reveillerProduce();
      // REPROGRAMMATION-2 — and for custody's own wires back to this book.
      const revivals = await this.reviveCustodyWires();
      // The lock reads take what the revivals leave, the fresh custodian
      // reads what both leave (see CUSTODY_CALLS_PER_BOARD).
      const resteVerrous = CUSTODY_CALLS_PER_BOARD - revivals;
      const articles = this.book
        .snapshot()
        .assignments.map(([, r]) => r)
        .filter((r) => ACTIVE_ASSIGNMENT_STATUSES.includes(r.status))
        .reduce((n, course) => n + this.ordresDeCourse(course).length, 0);
      const [{ codesBloques, verrousBloques, codesBloquesPartiel }, gardiensPartiel] = await Promise.all([
        this.codesBloques(resteVerrous),
        this.gardiensFrais(resteVerrous - Math.min(articles, resteVerrous), now),
      ]);
      // Additive, and only when there is something to say: a board with no
      // locked code and every word fresh keeps the exact form other apps'
      // walks already copy. Never kept by the browser: it carries her place.
      const sansCourse = this.colisSansCourse();
      return Response.json(
        {
          ok: true,
          board: {
            ...this.board(),
            ...(sansCourse.length > 0 ? { colisSansCourse: sansCourse } : {}),
            ...(codesBloques.length > 0 ? { codesBloques } : {}),
            ...(verrousBloques.length > 0 ? { verrousBloques } : {}),
            ...(codesBloquesPartiel ? { codesBloquesPartiel } : {}),
            ...(gardiensPartiel ? { gardiensPartiel } : {}),
          },
        },
        { headers: { 'Cache-Control': 'private, no-store' } },
      );
    }
    // The size watch's record, read-only (see SIZE_WATCH_BYTES).
    if (request.method === 'GET' && pathname === '/ops/stockage') {
      const alertes = (await this.state.storage.get<AlertesStockage>(ALERTE_STOCKAGE)) ?? {};
      return Response.json({
        ok: true,
        borne: SIZE_WATCH_BYTES,
        alertes: Object.entries(alertes)
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([key, alerte]) => ({ key, bytes: alerte.bytes, at: alerte.at })),
      });
    }
    if (request.method === 'POST' && pathname === '/ops/riders') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (
        body === null ||
        !isStr(body['riderId']) ||
        !isStr(body['displayName']) ||
        !isStr(body['phoneAlias']) ||
        (body['certified'] !== undefined && typeof body['certified'] !== 'boolean')
      ) {
        return malformed();
      }
      const riderId = (body['riderId'] as string).trim();
      if (this.registry.rider(riderId) !== undefined) {
        // Re-registering would silently wipe the privacy ack — refuse.
        return Response.json({ ok: false, reason: 'already_registered' }, { status: 409 });
      }
      if ((await this.state.storage.get(`${RETRAIT_PREFIX}${riderId}`)) !== undefined) {
        return Response.json({ ok: false, reason: 'rider_id_retired' }, { status: 409 });
      }
      const record: RiderRecord = {
        riderId,
        displayName: (body['displayName'] as string).trim(),
        phoneAlias: (body['phoneAlias'] as string).trim(),
        certified: (body['certified'] as boolean | undefined) ?? false,
      };
      this.registry.register(record);
      return Response.json({ ok: true, rider: record });
    }
    if (request.method === 'POST' && pathname === '/ops/riders/certify') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (body === null || !isStr(body['riderId']) || typeof body['certified'] !== 'boolean') {
        return malformed();
      }
      const existing = this.registry.rider((body['riderId'] as string).trim());
      if (existing === undefined) return Response.json({ ok: false, reason: 'unknown_rider' }, { status: 404 });
      // register() preserves the existing shift state; the spread preserves
      // the privacy ack — only the certification flag moves.
      this.registry.register({ ...existing, certified: body['certified'] as boolean });
      return Response.json({ ok: true, rider: this.registry.rider(existing.riderId) });
    }
    /**
     * Founder choice 10 — his riders desk keeps a short list « this rider
     * never carries for this supplier ». The supplier is named by its bare
     * reference only (never a phone, never a name). « Confier » and the two
     * pickup acts at custody read it; the road and the door never do.
     */
    if (request.method === 'GET' && pathname === '/ops/riders/exclusions') {
      const lignes = await this.state.storage.list<ExclusionsCoursier>({ prefix: EXCLUSIONS_PREFIX });
      const exclusions = [...lignes.values()]
        .flatMap((r) => Object.entries(r.fournisseurs).map(([supplierId, at]) => ({ riderId: r.riderId, supplierId, at })))
        .sort((a, b) => (a.riderId === b.riderId ? (a.supplierId < b.supplierId ? -1 : 1) : a.riderId < b.riderId ? -1 : 1));
      return Response.json({ ok: true, exclusions });
    }
    if (request.method === 'POST' && pathname === '/ops/riders/exclusions') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      // Only the rider, the supplier's bare reference and the switch: a name or
      // a phone beside them is refused, never quietly dropped.
      if (
        body === null || Object.keys(body).some((k) => k !== 'riderId' && k !== 'supplierId' && k !== 'exclu') ||
        !isStr(body['riderId']) || typeof body['exclu'] !== 'boolean' || !SupplierRefSchema.safeParse(body['supplierId']).success
      ) {
        return malformed();
      }
      const riderId = (body['riderId'] as string).trim();
      const supplierId = body['supplierId'] as string;
      const cle = `${EXCLUSIONS_PREFIX}${riderId}`;
      const fournisseurs = await this.exclusionsDe(riderId);
      if (body['exclu'] === true) {
        if (this.registry.rider(riderId) === undefined) return Response.json({ ok: false, reason: 'unknown_rider' }, { status: 404 });
        // Own keys only: a reference such as « constructor » is a supplier, not the object's own machinery.
        const deja = Object.hasOwn(fournisseurs, supplierId) ? fournisseurs[supplierId] : undefined;
        if (deja !== undefined) return Response.json({ ok: true, status: 'exclu', riderId, supplierId, at: deja, duplicate: true });
        this.aEcrire[cle] = { riderId, fournisseurs: { ...fournisseurs, [supplierId]: now } } satisfies ExclusionsCoursier;
        return Response.json({ ok: true, status: 'exclu', riderId, supplierId, at: now, duplicate: false });
      }
      if (!Object.hasOwn(fournisseurs, supplierId)) return Response.json({ ok: true, status: 'retire', riderId, supplierId, duplicate: true });
      const reste = Object.fromEntries(Object.entries(fournisseurs).filter(([id]) => id !== supplierId));
      if (Object.keys(reste).length === 0) await this.state.storage.delete(cle);
      else this.aEcrire[cle] = { riderId, fournisseurs: reste } satisfies ExclusionsCoursier;
      return Response.json({ ok: true, status: 'retire', riderId, supplierId, duplicate: false });
    }
    /**
     * ═══ RETIRER UN COURSIER — the roster removal (founder, 2026-08-12) ═══
     *
     * « add a way to remove riders as well on coursiers. » The desk could
     * revoke a CODE — lock them out, keep the row — and had no way to erase the
     * row itself. This is the second act, and it is the destructive one.
     *
     * ⚠ IT REFUSES A RIDER WHO IS CARRYING, BY NAME. Law 3: one current
     * custodian. Removing a rider mid-course would leave a parcel whose
     * custodian does not exist — unowned, and unassignable to anyone else,
     * because `ridersCarrying()` is exactly the set the assign path consults.
     * That is the stranding the rider app paid for this week, and it is not
     * being rebuilt on the ops side. `rider_carrying` is a NAMED refusal, never
     * a generic failure, so the desk can say WHY and he can act on it: end the
     * course, or hand the custody over, THEN remove. And because the book is
     * not custody truth (SE-I04), the door ALSO refuses `428
     * custody_bound_not_asserted` unless the dispatcher asserts the bound —
     * see the long note at the guard for the hole that makes that necessary.
     *
     * THE CODE DIES WITH THE ROSTER ROW. A one-time code that outlived its
     * rider would be a live credential belonging to nobody — it authenticates
     * by hash, so it would keep working. Both keys go in the same act; the
     * revoke route's own two-key delete is mirrored here rather than called, so
     * a removal is ONE storage write and cannot half-happen.
     */
    if (request.method === 'POST' && pathname === '/ops/riders/remove') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (body === null || !isStr(body['riderId'])) return malformed();
      const riderId = (body['riderId'] as string).trim();
      if (this.registry.rider(riderId) === undefined) {
        return Response.json({ ok: false, reason: 'unknown_rider' }, { status: 404 });
      }
      // The code desk's own question: a live course, or a parcel custody places with him off any course.
      const porte = await this.porteEncore(riderId, now);
      if (porte === 'muet') return Response.json({ ok: false, reason: 'custody_unverifiable' }, { status: 503 });
      if (porte === 'porte') return Response.json({ ok: false, reason: 'rider_carrying' }, { status: 409 });
      /**
       * ⚠ THE BOUND OF THE GUARD ABOVE, STATED TRUTHFULLY (verifier blocker).
       * The guard reads the ASSIGNMENT BOOK — his live courses, and custody
       * asked fresh about the orders of the courses it keeps taken back — and
       * SE-I04 says in the spec's own words: « task status alone MUST NOT be
       * custody truth ». So that guard is real but it is NOT the whole answer,
       * for one concrete reason on this very screen:
       *
       *   `/ops/order/retirer` — « Vider le tableau » on the Coursiers desk —
       *   DELETES the assignment row (`forgetOrder`, « every assignment …
       *   whatever its status ») while deliberately leaving custody open
       *   (« board yes, custody no »). One tap later the book no longer names
       *   the rider, the guard has no order to ask custody about, and a rider
       *   on the road with a sealed parcel would sail through this door: row
       *   erased, code dead, custody ledger naming a custodian who no longer
       *   exists.
       *
       * Logistics cannot list what custody places with a rider — it is the
       * custody Worker's ledger, asked here by order only. (I first wrote a
       * second check against
       * `shift().heldPackageIds` and the typecheck refused it: that field is on
       * the SE3.2 end-shift DECLARATION, not on `ShiftState`. Guessing a field
       * into existence to look thorough is worse than one guard that is real.)
       *
       * So this door does what the take-back door already does for the exact
       * same bound: it REFUSES unless the dispatcher ASSERTS it — a sentence
       * agreed to on purpose, never an accident of a generic button. The
       * console puts the assertion on screen, in words, above the destructive
       * tap. Ordering is deliberate: `rider_carrying` answers FIRST when the
       * book can see the truth, because that refusal is the actionable one.
       *
       * Whether this door should one day ASK the custody ledger over a service
       * binding — and stop asking a human to vouch — is the same open founder
       * decision flagged at `/ops/assignment/take-back`. Flagged, not closed.
       */
      if (body['custodyNotBegun'] !== true) {
        return Response.json({ ok: false, reason: 'custody_bound_not_asserted' }, { status: 428 });
      }
      const code = await this.state.storage.get<{ hash: string }>(`${RIDERCODE_PREFIX}${riderId}`);
      const keys = [`${RIDERCODE_PREFIX}${riderId}`];
      if (code !== undefined) keys.push(`${CODEHASH_PREFIX}${code.hash}`);
      await this.state.storage.delete(keys);
      this.registry.remove(riderId);
      // His number is never given to a new person (read at `/ops/riders`).
      this.aEcrire[`${RETRAIT_PREFIX}${riderId}`] = { riderId, at: now };
      // No explicit persist: `fetch` persists after EVERY non-GET (see the
      // wrapper), which is why `/ops/riders` and `/ops/riders/certify` do not
      // call it either. A second write here would be a second durable put for
      // one act.
      return Response.json({ ok: true, status: 'removed', codeRevoked: code !== undefined });
    }
    /**
     * ═══ SE3.2 — THE DISPATCHER'S END-SHIFT-WITH-CUSTODY EXCEPTION ═══
     *
     * Building-Plan SE3.2: « Mandatory transfer/hub exception. » The founder
     * acknowledges, BY NAME, that a rider still carrying a package may end
     * her shift, and names the package's next owner (the registry's two
     * kinds: back to the hub, or another courier). Recorded against the
     * packages the LEDGER places with her at this instant — asked fresh, and
     * refused `rider_not_carrying` when she holds nothing (an exception for
     * nothing would be a standing permission). Replayed by command id.
     * The ledger itself does not move here: custody stays hers until the
     * real road (a return, a re-assignment) closes it — stated, never hidden.
     */
    if (request.method === 'POST' && pathname === '/ops/shift/exception') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      const owner = body?.['nextOwner'] as Record<string, unknown> | undefined;
      if (
        body === null ||
        !isStr(body['command_id']) ||
        !isStr(body['riderId']) ||
        owner == null ||
        (owner['kind'] !== 'return_to_hub_task' && owner['kind'] !== 'reassignment') ||
        !isStr(owner['ref']) ||
        (body['dispatcherId'] !== undefined && !isStr(body['dispatcherId']))
      ) {
        return malformed();
      }
      const riderId = (body['riderId'] as string).trim();
      const commandId = (body['command_id'] as string).trim();
      if (this.registry.rider(riderId) === undefined) {
        return Response.json({ ok: false, reason: 'unknown_rider' }, { status: 404 });
      }
      const existing = this.finDeService[riderId];
      if (existing !== undefined && existing.dispatcherAckId === commandId) {
        return Response.json({ ok: true, status: 'deja_autorisee', packageIds: existing.packageIds, nextOwner: existing.nextOwner, at: existing.at });
      }
      const allKnown = await this.refreshCustody(riderId, now);
      const held = this.manifestFor(riderId).custodyInventory;
      if (!allKnown) {
        await this.state.storage.put(SNAP_CUSTODY_FACTS, this.custodyFacts);
        return Response.json({ ok: false, reason: 'custody_unverifiable' }, { status: 503 });
      }
      if (held.length === 0) {
        await this.state.storage.put(SNAP_CUSTODY_FACTS, this.custodyFacts);
        return Response.json({ ok: false, reason: 'rider_not_carrying' }, { status: 409 });
      }
      this.finDeService[riderId] = {
        dispatcherAckId: commandId,
        dispatcherId: ((body['dispatcherId'] as string | undefined) ?? 'fondateur').trim(),
        nextOwner: { kind: owner['kind'] as 'return_to_hub_task' | 'reassignment', ref: (owner['ref'] as string).trim() },
        packageIds: held.slice(),
        at: now,
      };
      await this.persist();
      return Response.json({ ok: true, status: 'autorisee', packageIds: held, nextOwner: this.finDeService[riderId]!.nextOwner, at: now });
    }
    /**
     * ═══ FLOTTE-1 (SE7.2) — the fleet desk's doors, on the founder's key ═══
     *
     * Records he types (a moto, a paper, a reading, a charge, a repair, who
     * holds which moto, his cost hypotheses) and the derived figures the desk
     * shows (utilization over a window, papers due, the §7.1 decomposition
     * for one order under his three scenarios). Nothing here is a fee, a
     * payroll line or a release gate — those are SE-I09's bound and SE7.3.
     */
    if (request.method === 'GET' && pathname === '/ops/flotte') {
      // FLOTTE-BORNÉE-1 — the last 200 lines, the last 50 shifts, and the courses of the window: three bounded reads.
      const fenetre = bornesFenetre(now);
      const [entrees, quarts, courses] = await Promise.all([
        this.state.storage.list<FleetEntry>({ prefix: PREFIXE_ENTREE, reverse: true, limit: 200 }),
        this.state.storage.list<ShiftRecord>({ prefix: PREFIXE_QUART, reverse: true, limit: 50 }),
        this.state.storage.list<CourseLog>({ start: fenetre.start, end: fenetre.end }),
      ]);
      const f = this.vueFlotte({ courses: [...courses.values()] });
      return Response.json({
        ok: true,
        motos: Object.values(f.motos).sort((a, b) => (a.label < b.label ? -1 : 1)),
        entries: [...entrees.values()],
        shifts: [...quarts.values()],
        coursesCount: this.flotte.compteurs.courses,
        hypotheses: f.hypotheses,
        utilisation: utilisation(f, now),
        documentsDus: documentsDus(f, now),
      });
    }
    if (request.method === 'POST' && pathname === '/ops/flotte/moto') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (
        body === null || !isStr(body['command_id']) ||
        (body['vehicleId'] !== undefined && !isStr(body['vehicleId'])) ||
        typeof body['label'] !== 'string' || typeof body['fleetTranche'] !== 'number' ||
        (body['status'] !== undefined && typeof body['status'] !== 'string') ||
        (body['odometerKm'] !== undefined && typeof body['odometerKm'] !== 'number')
      ) {
        return malformed();
      }
      const commandId = (body['command_id'] as string).trim();
      const cleRejouee = cleRejeu(await sha256Hex(commandId));
      const r = declareMoto(
        this.vueFlotte(await this.rejeuFlotte(cleRejouee, commandId)),
        {
          commandId,
          ...(body['vehicleId'] !== undefined ? { vehicleId: (body['vehicleId'] as string).trim() } : {}),
          label: body['label'] as string,
          fleetTranche: body['fleetTranche'] as number,
          ...(body['status'] !== undefined ? { status: body['status'] as MotoStatus } : {}),
          ...(body['odometerKm'] !== undefined ? { odometerKm: body['odometerKm'] as number } : {}),
        },
        now,
        () => `moto-${crypto.randomUUID()}`,
      );
      if (!r.ok) return Response.json({ ok: false, reason: r.reason }, { status: r.reason === 'unknown_vehicle' ? 404 : 400 });
      // Stored by the save after every write, so a refused one is named like any other door's.
      if (!r.replayed) {
        this.aEcrire[cleRejouee] = { commandId, id: r.moto.vehicleId } satisfies RejeuFlotte;
        this.flotte = { ...this.flotte, motos: r.snap.motos };
      }
      return Response.json({ ok: true, status: r.replayed ? 'deja_declaree' : 'declaree', moto: r.moto });
    }
    if (request.method === 'POST' && pathname === '/ops/flotte/moto/entree') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (body === null || !isStr(body['command_id']) || !isStr(body['vehicleId']) || !isStr(body['kind'])) return malformed();
      const doc = body['doc'] as Record<string, unknown> | undefined;
      const commandId = (body['command_id'] as string).trim();
      const cleRejouee = cleRejeu(await sha256Hex(commandId));
      const r = addEntry(
        this.vueFlotte(await this.rejeuFlotte(cleRejouee, commandId)),
        {
          commandId,
          vehicleId: (body['vehicleId'] as string).trim(),
          kind: body['kind'] as EntryKind,
          ...(body['at'] !== undefined ? { at: body['at'] as string } : {}),
          ...(body['note'] !== undefined ? { note: body['note'] as string } : {}),
          ...(body['odometerKm'] !== undefined ? { odometerKm: body['odometerKm'] as number } : {}),
          ...(body['costFcfa'] !== undefined ? { costFcfa: body['costFcfa'] as number } : {}),
          ...(body['kwh'] !== undefined ? { kwh: body['kwh'] as number } : {}),
          ...(doc !== undefined && doc !== null && typeof doc === 'object' ? { doc: { kind: doc['kind'] as string, expiresAt: doc['expiresAt'] as string } } : {}),
        },
        now,
        () => `entree-${crypto.randomUUID()}`,
      );
      if (!r.ok) {
        const status = r.reason === 'unknown_vehicle' ? 404 : r.reason === 'odometer_goes_backwards' ? 409 : 400;
        return Response.json({ ok: false, reason: r.reason }, { status });
      }
      if (!r.replayed) {
        const rang = this.flotte.compteurs.entrees;
        this.aEcrire[cleEntree(rang)] = r.entry;
        this.aEcrire[cleRejouee] = { commandId, id: r.entry.entryId, entree: cleEntree(rang) } satisfies RejeuFlotte;
        this.flotte = { ...this.flotte, motos: r.snap.motos, compteurs: { ...this.flotte.compteurs, entrees: rang + 1 } };
      }
      return Response.json({ ok: true, status: r.replayed ? 'deja_notee' : 'notee', entry: r.entry, moto: this.flotte.motos[r.entry.vehicleId] });
    }
    if (request.method === 'POST' && pathname === '/ops/flotte/moto/confier') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (body === null || !isStr(body['command_id']) || !isStr(body['vehicleId']) || (body['riderId'] !== null && !isStr(body['riderId']))) return malformed();
      const riderId = body['riderId'] === null ? null : (body['riderId'] as string).trim();
      if (riderId !== null && this.registry.rider(riderId) === undefined) return Response.json({ ok: false, reason: 'unknown_rider' }, { status: 404 });
      const r = confierMoto(this.vueFlotte(), (body['vehicleId'] as string).trim(), riderId);
      if (!r.ok) return Response.json({ ok: false, reason: r.reason }, { status: 404 });
      this.flotte = { ...this.flotte, motos: r.snap.motos };
      return Response.json({ ok: true, status: riderId === null ? 'reprise' : 'confiee', moto: this.flotte.motos[(body['vehicleId'] as string).trim()] });
    }
    if (request.method === 'POST' && pathname === '/ops/flotte/hypotheses') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (body === null || !isStr(body['command_id'])) return malformed();
      const parsed = parseHypotheses(body['hypotheses']);
      if (parsed === null) return Response.json({ ok: false, reason: 'hypotheses_malformees' }, { status: 400 });
      this.flotte = { ...this.flotte, hypotheses: parsed };
      return Response.json({ ok: true, status: 'enregistrees', hypotheses: parsed });
    }
    if (request.method === 'GET' && pathname === '/ops/flotte/cout') {
      const q = new URL(request.url).searchParams;
      const orderId = (q.get('orderId') ?? '').trim();
      const funding = Number(q.get('deliveryFunding'));
      if (orderId === '' || !Number.isInteger(funding) || funding < 0) return malformed();
      if (this.flotte.hypotheses === null) return Response.json({ ok: false, reason: 'hypotheses_absentes' }, { status: 409 });
      return Response.json({ ok: true, orderId, deliveryFunding: funding, couts: deliveryCostRange(orderId, funding, this.flotte.hypotheses) });
    }
    /** The registry's exception log — every custody-holding end-shift that
     *  actually happened, with the dispatcher's ack and the next owner. */
    if (request.method === 'GET' && pathname === '/ops/shift/exceptions') {
      return Response.json({ ok: true, exceptions: this.registry.custodyExceptionLog(), enAttente: this.finDeServiceEnAttente() });
    }
    if (request.method === 'GET' && pathname === '/ops/riders') {
      // Same `assignable` semantics as the board — one meaning, both doors.
      const carrying = this.ridersCarrying();
      const portant = this.ridersPortantHorsCourse();
      const riders = this.registry
        .snapshot()
        .riders.map(([, record]) => ({
          ...record,
          shift: this.registry.shift(record.riderId),
          assignable: this.registry.isAssignable(record.riderId) && !carrying.has(record.riderId) && !portant.has(record.riderId),
        }))
        .sort((a, b) => (a.riderId < b.riderId ? -1 : 1));
      return Response.json({ ok: true, riders });
    }
    if (request.method === 'POST' && pathname === '/ops/rider-code/mint') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (body === null || !isStr(body['riderId'])) return malformed();
      const riderId = (body['riderId'] as string).trim();
      if (this.registry.rider(riderId) === undefined) {
        // The CONSOLE-3 lesson: a typo'd id must never mint a phantom door.
        return Response.json({ ok: false, reason: 'unknown_rider' }, { status: 404 });
      }
      // A code he already has is not replaced while he carries (a first code is).
      if ((await this.state.storage.get(`${RIDERCODE_PREFIX}${riderId}`)) !== undefined) {
        const porte = await this.porteEncore(riderId, now);
        if (porte === 'muet') return Response.json({ ok: false, reason: 'custody_unverifiable' }, { status: 503 });
        if (porte === 'porte') return Response.json({ ok: false, reason: 'rider_carrying' }, { status: 409 });
      }
      const code = mintRiderCode();
      const hash = await sha256Hex(code);
      const mintedAt = now;
      const previous = await this.state.storage.get<{ hash: string }>(`${RIDERCODE_PREFIX}${riderId}`);
      if (previous !== undefined) await this.state.storage.delete(`${CODEHASH_PREFIX}${previous.hash}`);
      await this.state.storage.put({
        // CODE-REVU (founder ruling 2026-08-09, all code desks): the plaintext
        // is KEPT on the founder-side pointer so /ops/rider-code/reveal can
        // show it back — behind SERA_OPS_SECRET only; the rider door still
        // verifies on the hash, and no rider-facing read carries it.
        [`${CODEHASH_PREFIX}${hash}`]: { riderId, mintedAt } satisfies RiderCodeRecord,
        [`${RIDERCODE_PREFIX}${riderId}`]: { hash, mintedAt, code },
      });
      return Response.json({ ok: true, code, riderId, mintedAt });
    }
    /** CODE-REVU — the founder REREADS a code he already gave. Pre-ruling
     *  codes exist only as hashes and answer `code_anterieur`, honestly. */
    if (request.method === 'POST' && pathname === '/ops/rider-code/reveal') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (body === null || !isStr(body['riderId'])) return malformed();
      const riderId = (body['riderId'] as string).trim();
      const pointer = await this.state.storage.get<{ mintedAt: string; code?: string }>(`${RIDERCODE_PREFIX}${riderId}`);
      if (pointer === undefined) return Response.json({ ok: false, reason: 'no_code' }, { status: 404 });
      if (pointer.code === undefined) return Response.json({ ok: false, reason: 'code_anterieur' }, { status: 409 });
      return Response.json({ ok: true, code: pointer.code, riderId, mintedAt: pointer.mintedAt });
    }
    if (request.method === 'POST' && pathname === '/ops/rider-code/revoke') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (body === null || !isStr(body['riderId'])) return malformed();
      const riderId = (body['riderId'] as string).trim();
      const porte = await this.porteEncore(riderId, now);
      if (porte === 'muet') return Response.json({ ok: false, reason: 'custody_unverifiable' }, { status: 503 });
      if (porte === 'porte') return Response.json({ ok: false, reason: 'rider_carrying' }, { status: 409 });
      const existing = await this.state.storage.get<{ hash: string }>(`${RIDERCODE_PREFIX}${riderId}`);
      if (existing === undefined) return Response.json({ ok: true, status: 'no_code' });
      await this.state.storage.delete([`${CODEHASH_PREFIX}${existing.hash}`, `${RIDERCODE_PREFIX}${riderId}`]);
      return Response.json({ ok: true, status: 'revoked' });
    }
    if (request.method === 'GET' && pathname === '/ops/rider-codes') {
      // Allowlist projection: riderId + mintedAt (+ whether the reveal can
      // answer); the hash and the code NEVER leave on this list.
      const entries = await this.state.storage.list<{ mintedAt: string; code?: string }>({ prefix: RIDERCODE_PREFIX });
      const codes = [...entries.entries()]
        .map(([key, value]) => ({
          riderId: key.slice(RIDERCODE_PREFIX.length),
          mintedAt: value.mintedAt,
          revelable: value.code !== undefined,
        }))
        .sort((a, b) => (a.riderId < b.riderId ? -1 : 1));
      return Response.json({ ok: true, codes });
    }
    /**
     * ⚠ THE ACK IS THE FOUNDER'S ACT, AND ONLY HIS. It lives behind the ops
     * key so a rider can never acknowledge their own alert — the same
     * two-door separation custody draws between attesting and acting. Nothing
     * on this service acknowledges an incident on a timer: SE7.1's « ack
     * within SLA » is a target to MEASURE (`ackSeconds`), never a countdown
     * that answers for a human who has not looked.
     */
    if (request.method === 'GET' && pathname === '/ops/sos') {
      // The open incidents by default — what the founder's console shows; the
      // whole book behind `?tout=1`, for the drill's answer times.
      const incidents = await sosBoard(this.sosStore, new URL(request.url).searchParams.get('tout') === '1');
      return Response.json({
        ok: true,
        // Open first and never aged out — SE7.1, « persistent signal until ack ».
        incidents: incidents.map((i) => ({ ...opsView(i), ackSeconds: ackSeconds(i) })),
      });
    }
    /**
     * « Fausse alerte » — the founder closes an open alert as a false alarm.
     * It is his ack (same key, body and answers as `/ops/sos/ack`), marked
     * `fausseAlerte`; a no-name alert's place at its address is freed, as an
     * ack frees it. Any open incident may be marked.
     */
    if (request.method === 'POST' && (pathname === '/ops/sos/ack' || pathname === '/ops/sos/fausse-alerte')) {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (body === null || !isStr(body['command_id']) || !isStr(body['by'])) return malformed();
      const outcome = await sosAcknowledge(
        this.sosStore,
        (body['command_id'] as string).trim(),
        (body['by'] as string).trim(),
        now,
        pathname === '/ops/sos/fausse-alerte',
      );
      // An ack for an incident nobody raised is refused, never invented: the
      // ack asserts that a human is responding to a REAL alert.
      if (!outcome.ok) return Response.json(outcome, { status: 404 });
      return Response.json({
        ok: true,
        duplicate: outcome.duplicate,
        incident: opsView(outcome.incident),
        ackSeconds: ackSeconds(outcome.incident),
        event: SOS_EVENT_ACKNOWLEDGED,
      });
    }
    if (request.method === 'POST' && pathname === '/ops/assign') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (
        body === null ||
        !isStr(body['command_id']) ||
        !isStr(body['taskId']) ||
        !isStr(body['riderId']) ||
        (body['dispatcherId'] !== undefined && !isStr(body['dispatcherId']))
      ) {
        return malformed();
      }
      /**
       * A rider custody still places a package with, off any live course of
       * his, is not given another (SE-I03, SE3 single-job): custody's word
       * for his packages is read fresh first, the manifest's own read. An
       * assign moves no custody, so a silent custody does not stop the door:
       * the last word it gave stands. A live course of his is the book's own
       * refusal below, under the same name.
       */
      await this.refreshCustody((body['riderId'] as string).trim(), now);
      /**
       * Custody's fresh word on this task's own articles. A parcel a courier
       * holds goes on with him alone: any other rider is refused by the name
       * « Reprendre » uses, and he may be given its task — with the codes of
       * the course he sealed it under, because a sealed parcel never gets
       * fresh ones (his seal is the one custody registered).
       *
       * Asked only of a task still waiting. A task already given can only be
       * answered by the book as a repeat of the command that gave it, and its
       * rider sealing on that course since does not change that answer.
       */
      const enAttente = this.queue.get((body['taskId'] as string).trim())?.status === 'queued';
      const ordresTache = enAttente ? this.ordresDeTache((body['taskId'] as string).trim()) : [];
      await Promise.all(ordresTache.map((id) => this.readCustodian(id, now)));
      const tenus = ordresTache.filter((id) => this.custodyFacts[id]?.custodian?.startsWith('courier:') === true);
      const parUnAutre = tenus.filter((id) => this.custodyFacts[id]!.custodian !== courierActor((body['riderId'] as string).trim()));
      if (parUnAutre.length > 0) return Response.json({ ok: false, reason: 'custody_begun', orderIds: parUnAutre }, { status: 409 });
      const codesScelles = tenus.length > 0 ? this.codesDeLaCourseScellee((body['riderId'] as string).trim(), tenus) : undefined;
      if (tenus.length > 0 && codesScelles === undefined) {
        return Response.json({ ok: false, reason: 'custody_begun', orderIds: tenus }, { status: 409 });
      }
      /**
       * A pickup checked at the stall that no courier sealed (the rider who
       * checked left): that check spent the order's only pickup code, so a
       * new course could never arm its own and its road into custody would
       * be refused for ever. Refused to anyone, the rider who checked
       * included, until the founder cancels that check (« Le coursier ne
       * revient pas »). Asked only of a task still waiting (a repeat over a
       * live course replays as before); a silent custody does not stop the
       * door, as above.
       */
      if (this.queue.get((body['taskId'] as string).trim())?.status === 'queued') {
        const nonScelles: string[] = [];
        for (const id of ordresTache) {
          const lu = await this.controleDe(id);
          if (lu !== 'muet' && lu.verifie && !lu.commencee) nonScelles.push(id);
        }
        if (nonScelles.length > 0) {
          return Response.json({ ok: false, reason: 'pickup_verified_not_sealed', orderIds: nonScelles }, { status: 409 });
        }
      }
      // Founder choice 10: not given a course whose supplier he never carries
      // for. A parcel he already holds goes on with him (one custodian, SE-I04),
      // and an order whose supplier Séra was never told is not refused.
      if (enAttente) {
        const exclus = await this.exclusionsDe((body['riderId'] as string).trim());
        const refuses = ordresTache.filter((id) => {
          const fournisseur = this.readinessFacts[id]?.supplierRef;
          return !tenus.includes(id) && fournisseur !== undefined && Object.hasOwn(exclus, fournisseur);
        });
        if (refuses.length > 0) return Response.json({ ok: false, reason: 'rider_excluded_for_supplier', orderIds: refuses }, { status: 409 });
      }
      if (this.ridersPortantHorsCourse(tenus).has((body['riderId'] as string).trim())) {
        return Response.json({ ok: false, reason: 'rider_already_has_active_assignment' }, { status: 409 });
      }
      /**
       * PORTE-DISPATCH (verifier MINOR, 2026-08-13) — the payment mode is
       * SNAPSHOTTED BEFORE the lease-authority hop. The DO's input gate
       * reopens across that await, so a purge landing in the window could
       * empty `fundingFacts` between the gate's recheck and the custody-arm
       * write below — and the old `?? 'FULL_PREPAY'` default would then open
       * a DOOR order's custody file under the wrong mode, silently unarming
       * the SE-I11 door-payment gate at the drop. The snapshot predates any
       * such race; the live read stays as second chance. A mode still
       * missing after both — unreachable on the admitted road — fails the
       * request closed below: a payment mode is Shop+'s fact, never invented.
       */
      const teteAvantHop = this.queue.get((body['taskId'] as string).trim())?.orderId ?? '';
      /**
       * COLIS-FOURNISSEUR-1 — the orders this course will carry, and each
       * one's mode, snapshotted on the same side of the hop as the mode
       * above (the same purge race, the same answer).
       */
      const voyageAvantHop = this.voyageursDe(teteAvantHop);
      const ordresAvantHop =
        Array.isArray(voyageAvantHop) && voyageAvantHop.length > 1 && voyageAvantHop[0] === teteAvantHop
          ? voyageAvantHop
          : [teteAvantHop];
      const modesAvantHop: Record<string, string | undefined> = Object.fromEntries(
        ordresAvantHop.map((id) => [id, this.fundingFacts[id]?.paymentMode]),
      );
      const outcome = await this.dispatch.assign({
        command_id: (body['command_id'] as string).trim(),
        taskId: (body['taskId'] as string).trim(),
        riderId: (body['riderId'] as string).trim(),
        dispatcherId: ((body['dispatcherId'] as string | undefined) ?? 'fondateur').trim(),
        at: now,
        newAssignmentId: `as-${crypto.randomUUID()}`,
      });
      if (!outcome.ok) return Response.json(outcome, { status: 409 });
      // RAMASSAGE — a FRESH course mints a fresh handover code; a duplicate
      // replay keeps the one its rider is already showing. The code never
      // rides THIS response: the supplier's console must ask the RIDER, and a
      // console that could read it here would make the check theatre.
      if (!outcome.duplicate && this.ramassage[outcome.assignment.assignmentId] === undefined) {
        this.ramassage[outcome.assignment.assignmentId] = { code: mintCodeRamassage() };
      }
      /**
       * VRAI-ROUTE — dispatch is the moment the custody chain opens itself.
       * A fresh course mints the machine pickup code and arms the producer
       * row; the row rides the SAME persist batch as the book, so the
       * assignment and its road into custody commit together. A duplicate
       * replay mints nothing — but it DOES revive a resting row, the house
       * recovery law. Re-assign after a take-back overwrites the order's row
       * with the fresh assignment's code: custody's registry replaces an
       * unconsumed pickup code on re-arm, so the dead course's code dies.
       *
       * REPRENDRE-1 — the chain keeps the task of its FIRST attempt (the
       * same rule as the reschedule, and riderView's `chaine`). An order that
       * already has a row was opened, or may have been, under that row's
       * task; a course given again after a take-back opens with it too, so
       * custody answers `already_open` and the new course's code is armed.
       * A first assign has no row and opens with its own task.
       */
      if (!outcome.duplicate) {
        this.aEcrire[`${POINTEUR_AFFECTATION}${outcome.assignment.assignmentId}`] = outcome.assignment.orderId;
        if (this.codesVerification[outcome.assignment.assignmentId] === undefined) {
          // ROUTE-DIRECTE — the pickup code and the seal are minted together,
          // in the same batch as the assignment, so a course can never exist
          // with a road into custody but no seal to travel it on.
          this.codesVerification[outcome.assignment.assignmentId] = codesScelles !== undefined ? { ...codesScelles } : {
            code: mintCodeVerification(),
            scelle: mintCodeScelle(),
            // RETOUR-VIVANT-1 — the NEW return seal (§6.4), minted with the
            // outbound one so it exists before any return can open.
            scelleRetour: mintCodeScelleRetour(),
          };
        }
        /**
         * COLIS-FOURNISSEUR-1 — every order of the package gets ITS OWN road
         * into custody (its own chain, its own `pkg-<orderId>`), all under
         * this one course: the same task, the same assignment, the same
         * machine pickup code armed on each file — one code at the stall,
         * checked by every article's own ledger. The package's orders are
         * frozen HERE, with the assignment, in the same persist batch.
         */
        const ordres = ordresAvantHop[0] === outcome.assignment.orderId ? ordresAvantHop : [outcome.assignment.orderId];
        if (ordres.length > 1) {
          this.colisCourses[outcome.assignment.assignmentId] = {
            packageId: this.colisDe[outcome.assignment.orderId]?.packageId ?? outcome.assignment.orderId,
            orderIds: ordres,
            reglement: {},
          };
        }
        for (const id of ordres) {
          // A payment mode is Shop+'s fact, never invented (SE-I11 rides on
          // it at the drop). None here is a broken state: thrown, the wrapper
          // drops this request's memory and stores nothing — no course, no
          // custody file opened under a guessed mode.
          const paymentMode = modesAvantHop[id] ?? this.fundingFacts[id]?.paymentMode;
          if (paymentMode === undefined) {
            const e = new Error('payment_mode_unknown');
            e.name = 'payment_mode_unknown';
            throw e;
          }
          this.custodyOutbox[id] = {
            // A parcel he already sealed: its file is open and its pickup spent, nothing to send.
            phase: tenus.includes(id) ? 'done' : 'open',
            rest: 'none',
            attempts: 0,
            taskId: this.custodyOutbox[id]?.taskId ?? outcome.assignment.taskId,
            assignmentId: outcome.assignment.assignmentId,
            paymentMode,
            code: this.codesVerification[outcome.assignment.assignmentId]!.code,
            ...(this.readinessFacts[id]?.supplierRef !== undefined
              ? { supplierRef: this.readinessFacts[id]!.supplierRef as string }
              : {}),
          };
        }
        await this.state.storage.setAlarm(Date.now()).catch((e) => this.rearmeEchoue(e));
      } else {
        await this.reviveCustodyProduce();
      }
      return Response.json({ ok: true, assignment: outcome.assignment, lease: outcome.lease, duplicate: outcome.duplicate });
    }
    /**
     * ═══ COURSE-REPRISE — THE DISPATCHER TAKES A COURSE BACK ═══
     *
     * Founder report (2026-08-09): a rider carrying an ACKNOWLEDGED course had
     * no exit — decline and expiry only touch pre-ack statuses, and an in-time
     * ack ANCHORS the lease so no sweep ever ends it. The rider stayed
     * unassignable and the order uncomposable, for ever.
     *
     * By assignmentId ONLY, never riderId: a retried take-back must never land
     * on a LATER course the same rider was given (the RELAIS-REPRISE class of
     * bug, refused at the parameter). The board (`GET /ops/board`) names every
     * active assignment's id. The task closes `closed_taken_back`, the order
     * returns to the composable pool (`/ops/task` + `/ops/a-preparer` exempt
     * that status), and custody is untouched — this door reprises courses
     * whose custody never began; a sealed package is the custody ledger's
     * affair, not this route's, and custody's own word refuses it below.
     */
    if (request.method === 'POST' && pathname === '/ops/assignment/take-back') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (
        body === null ||
        !isStr(body['command_id']) ||
        !isStr(body['assignmentId']) ||
        // Same guard as /ops/assign: a non-string dispatcherId is malformed,
        // never a 500 (a 500 drops the DO's in-memory state — verifier minor).
        (body['dispatcherId'] !== undefined && !isStr(body['dispatcherId']))
      ) {
        return malformed();
      }
      /**
       * ⚠ THE CUSTODY BOUND, STATED AT THE DOOR (verifier blocker B2).
       * Logistics cannot SEE custody — it is the custody Worker's ledger. A
       * take-back after the seal would strip the carrying rider's every
       * custody screen (`/rider/moi` → null, and the app's seal/evidence/drop
       * paths all key off the live assignment) while the ledger still names
       * them custodian: the package would have NO discharge path until the
       * same rider is re-assigned the same order. This door therefore refuses
       * unless the dispatcher ASSERTS the bound — a sentence typed on
       * purpose, never an accident of a generic button. Founder ruling
       * (2026-12-01, « Séra refuses it »): « If Séra's parcel record says the
       * rider already has the parcel, « Reprendre » is refused whatever you
       * pressed » — so the door also asks custody itself, below.
       *
       * `command_id` is REQUIRED for shape-consistency with every ops door
       * and is deliberately UNUSED: idempotency here is by state (a repeat
       * answers duplicate), which is strictly stronger for a one-way act.
       */
      if (body['custodyNotBegun'] !== true) {
        return Response.json(
          { ok: false, reason: 'custody_bound_not_asserted' },
          { status: 428 },
        );
      }
      if (this.book.get((body['assignmentId'] as string).trim()) === undefined) {
        // A closed course's assignment answers as it did before it moved.
        const ferme = (await this.archiveParPointeur(POINTEUR_AFFECTATION, (body['assignmentId'] as string).trim()))?.assignments.find(
          (a) => a.assignmentId === (body['assignmentId'] as string).trim(),
        );
        if (ferme !== undefined && ferme.status === 'taken_back_by_dispatch') {
          return Response.json({
            ok: true,
            duplicate: true,
            leaseReleased: false,
            assignment: {
              assignmentId: ferme.assignmentId,
              taskId: ferme.taskId,
              orderId: ferme.orderId,
              riderId: ferme.riderId,
              status: ferme.status,
              takenBackAt: ferme.takenBackAt ?? null,
              takenBackBy: ferme.takenBackBy ?? null,
            },
          });
        }
        if (ferme !== undefined) return Response.json({ ok: false, reason: 'not_active' }, { status: 409 });
      }
      // Only an accepted course can hold a checked pickup or a sealed parcel: the code reaches no one before.
      const enCours = this.book.get((body['assignmentId'] as string).trim());
      const marquee = enCours !== undefined && enCours.status === 'acknowledged' ? enCours : undefined;
      if (marquee !== undefined) {
        const refus = await this.refusSiVerifieNonScelle(this.ordresDeCourse(marquee), true);
        if (refus !== null) return refus;
        // Another « Reprendre » of this course is still deciding: no answer yet, ask again.
        if (this.reprisesEnCours.has(marquee.assignmentId)) {
          return Response.json({ ok: false, reason: 'custody_unverifiable' }, { status: 503 });
        }
        this.reprisesEnCours.add(marquee.assignmentId);
      }
      let outcome: Awaited<ReturnType<LeasedDispatch['takeBack']>>;
      try {
        /**
         * Custody's first answer may be late: the rider can check and seal
         * while it travels. The course is marked first, so custody now hears
         * it is not accepted and nothing new can start on it, then custody is
         * asked again. What landed before the mark ends the race as if it
         * had landed before « Reprendre »: the same refusals, the course
         * untouched and still his.
         */
        if (marquee !== undefined) {
          const encore = await this.refusSiVerifieNonScelle(this.ordresDeCourse(marquee), true);
          if (encore !== null) return encore;
        }
        outcome = await this.dispatch.takeBack(
          (body['assignmentId'] as string).trim(),
          ((body['dispatcherId'] as string | undefined) ?? 'fondateur').trim(),
          now,
        );
      } finally {
        if (marquee !== undefined) this.reprisesEnCours.delete(marquee.assignmentId);
      }
      if (!outcome.ok) {
        // The refusal carries its reason and nothing else — no orchestrator
        // internals riding along (verifier minor).
        return Response.json(
          { ok: false, reason: outcome.reason },
          { status: outcome.reason === 'unknown_assignment' ? 404 : 409 },
        );
      }
      if (!outcome.duplicate && this.desarmer(outcome.assignment)) {
        await this.state.storage.setAlarm(Date.now()).catch((e) => this.rearmeEchoue(e));
      }
      // MANIFESTE-1 — « cancelled task can't leave custody inventory »: the
      // course is off the book, so the LEDGER is asked now, and its fresh
      // word is what keeps a sealed package on the rider's manifest (and
      // blocking his end of service) if the assertion above was false.
      // COLIS-FOURNISSEUR-1 — every article of a package has its own word.
      for (const id of this.ordresDeCourse(outcome.assignment)) await this.readCustodian(id, now);
      // A cancelled order's course taken back leaves nothing to wait for: it ends here.
      if (!outcome.duplicate) await this.finirAnnulee(outcome.assignment.orderId, now);
      await this.state.storage.put(SNAP_CUSTODY_FACTS, this.custodyFacts);
      return Response.json({
        ok: true,
        duplicate: outcome.duplicate,
        leaseReleased: outcome.leaseReleased,
        assignment: {
          assignmentId: outcome.assignment.assignmentId,
          taskId: outcome.assignment.taskId,
          orderId: outcome.assignment.orderId,
          riderId: outcome.assignment.riderId,
          status: outcome.assignment.status,
          // The audit IS the record (no platform event exists for this) — so
          // the record's audit answers to the hand that acted.
          takenBackAt: outcome.assignment.takenBackAt ?? null,
          takenBackBy: outcome.assignment.takenBackBy ?? null,
        },
      });
    }
    /**
     * ═══ « LE COURSIER NE REVIENT PAS » — THE FOUNDER CANCELS AN UNSEALED PICKUP CHECK ═══
     *
     * Founder ruling (batch 19 card « Yes, all of them »); the rule book:
     * « If the rider who checked the goods at the supplier leaves before
     * sealing them, the founder may cancel that check from his desk. Custody
     * never began, so nothing changes hands; a new pickup code is made and
     * another rider does the pickup. »
     *
     * By order: every article of the live course that carries it, or the
     * order alone when no course does (the check landed as « Reprendre »
     * took the course back). Custody's word on each article is read fresh
     * first: silence moves nothing, a sealed article refuses the whole act
     * (that parcel is the courier's), and nothing checked is refused by name.
     * Custody cancels each check first (and refuses there itself if a seal
     * landed meanwhile); then the course, if any, is taken back as
     * « Reprendre » does, which arms a fresh pickup code nobody holds, and
     * with no course the order's own row arms one. The next assign arms its own.
     *
     * The same command id again: custody replays its record. If custody
     * cancelled while its answer was lost, the repeat finishes this act's own
     * half — the course it named is taken back if still live, or the order's
     * row armed — once; nothing else moves, not even a course given since,
     * which this act did not name.
     */
    if (request.method === 'POST' && pathname === '/ops/course/coursier-absent') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (body === null || !isStr(body['command_id']) || !isStr(body['orderId'])) return malformed();
      const commandId = (body['command_id'] as string).trim();
      const orderId = (body['orderId'] as string).trim();
      const custody = this.env.CUSTODY;
      const key = this.env.SERA_PRODUCE_SECRET ?? '';
      if (custody === undefined || key === '') return Response.json({ ok: false, reason: 'custody_non_relie' }, { status: 503 });
      const active = this.courseDe(orderId);
      // With no live course, the parcel's own articles, as the assign reads its waiting task:
      // the desk names a parcel by one article, and the check may sit on another.
      const voyage = active === undefined ? this.voyageursDe(orderId) : undefined;
      const articles = active !== undefined
        ? this.ordresDeCourse(active)
        : Array.isArray(voyage) && voyage.includes(orderId) ? voyage : [orderId];
      const verifies: string[] = [];
      const commencees: string[] = [];
      for (const id of articles) {
        const lu = await this.controleDe(id);
        if (lu === 'muet') return Response.json({ ok: false, reason: 'custody_unverifiable' }, { status: 503 });
        if (lu.commencee) commencees.push(id);
        else if (lu.verifie) verifies.push(id);
      }
      if (commencees.length > 0) return Response.json({ ok: false, reason: 'custody_begun', orderIds: commencees }, { status: 409 });
      const annuler = async (id: string): Promise<{ status: number; reason: unknown; duplicate: boolean } | undefined> => {
        try {
          const res = await custody.fetch(new Request('https://custody/produce/pickup/annuler', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
            body: JSON.stringify({ orderId: id, command_id: `absent-${commandId}`, at: now }),
            signal: AbortSignal.timeout(CUSTODY_READ_TIMEOUT_MS),
          }));
          const answer = (await res.json().catch(() => null)) as Record<string, unknown> | null;
          return { status: res.status, reason: answer?.['reason'], duplicate: answer?.['duplicate'] === true };
        } catch {
          return undefined;
        }
      };
      const cleSuspens = `${ABSENT_EN_SUSPENS}${await sha256Hex(commandId)}`;
      /** The course taken back as « Reprendre » does, if still live; else each order's row arms a fresh code. */
      const finir = async (assignmentId: string | null, ids: readonly string[], armer: boolean): Promise<void> => {
        const course = assignmentId !== null ? this.book.get(assignmentId) : undefined;
        if (course !== undefined && ACTIVE_ASSIGNMENT_STATUSES.includes(course.status)) {
          const outcome = await this.dispatch.takeBack(course.assignmentId, 'fondateur', now);
          if (outcome.ok) {
            if (!outcome.duplicate && this.desarmer(outcome.assignment)) {
              await this.state.storage.setAlarm(Date.now()).catch((e) => this.rearmeEchoue(e));
            }
            for (const id of this.ordresDeCourse(outcome.assignment)) await this.readCustodian(id, now);
            if (!outcome.duplicate) await this.finirAnnulee(outcome.assignment.orderId, now);
            await this.state.storage.put(SNAP_CUSTODY_FACTS, this.custodyFacts);
          }
          return;
        }
        if (!armer) return;
        let arme = false;
        for (const id of ids) {
          const row = this.custodyOutbox[id];
          // A course given while custody answered arms its own code.
          if (row === undefined || this.courseDe(id) !== undefined) continue;
          this.custodyOutbox[id] = {
            ...row,
            phase: row.phase === 'open' ? 'open' : 'arm',
            attempts: 0,
            code: mintCodeVerification(),
            armId: `arm-pickup-absent-${commandId}`,
          };
          arme = true;
        }
        if (arme) await this.state.storage.setAlarm(Date.now()).catch((e) => this.rearmeEchoue(e));
      };
      const enSuspens = async (): Promise<AbsentEnSuspens | undefined> =>
        (this.aEcrire[cleSuspens] as AbsentEnSuspens | undefined) ?? (await this.state.storage.get<AbsentEnSuspens>(cleSuspens));
      if (verifies.length === 0) {
        // Nothing checked now: this act may be done already, and custody's record says so.
        const rejoues: string[] = [];
        for (const id of articles) {
          const r = await annuler(id);
          if (r !== undefined && r.status === 200 && r.duplicate) rejoues.push(id);
        }
        if (rejoues.length > 0) {
          // Custody cancelled under this id while its answer was lost: this act's own half, once.
          const suspens = await enSuspens();
          if (suspens !== undefined && !suspens.fini) {
            await finir(suspens.assignmentId, rejoues, suspens.assignmentId === null);
            this.aEcrire[cleSuspens] = { ...suspens, fini: true } satisfies AbsentEnSuspens;
          }
          return Response.json({ ok: true, status: 'annule', orderIds: rejoues, duplicate: true });
        }
        return Response.json({ ok: false, reason: 'pickup_not_verified' }, { status: 409 });
      }
      const annules: string[] = [];
      for (const id of verifies) {
        const r = await annuler(id);
        if (r === undefined || r.status >= 500) {
          // Custody may have cancelled and its answer been lost: the same command finishes it.
          if ((await enSuspens()) === undefined) {
            this.aEcrire[cleSuspens] = { assignmentId: active?.assignmentId ?? null, fini: false } satisfies AbsentEnSuspens;
          }
          return Response.json({ ok: false, reason: 'custody_unreachable' }, { status: 503 });
        }
        // Cancelled before under this id, and checked again since: a later check is not this act's.
        if (r.status === 200 && r.duplicate) return Response.json({ ok: true, status: 'annule', orderIds: [id], duplicate: true });
        if (r.status === 409 && r.reason === 'custody_begun') {
          return Response.json({ ok: false, reason: 'custody_begun', orderIds: [id] }, { status: 409 });
        }
        if (r.status !== 200) {
          return Response.json({ ok: false, reason: 'custody_refused', detail: typeof r.reason === 'string' ? r.reason : 'refused' }, { status: 409 });
        }
        annules.push(id);
      }
      await finir(active?.assignmentId ?? null, annules, true);
      const suspens = await enSuspens();
      if (suspens !== undefined && !suspens.fini) this.aEcrire[cleSuspens] = { ...suspens, fini: true } satisfies AbsentEnSuspens;
      return Response.json({ ok: true, status: 'annule', orderIds: annules });
    }
    /**
     * ═══ PURGE-ESSAI — THE FOUNDER RETIRES ONE TEST COURSE FROM THE BOARD ═══
     *
     * FOUNDER RULING (2026-08-10): « products on my ops console and suppliers
     * console that i used for the testing, remove all of them … cause i want
     * to use new products again », and, asked what Séra should clear:
     * « BOARD YES, CUSTODY NO ». So this door clears the DISPATCH board for
     * ONE order and writes nothing to the custody ledger — it is append-only
     * proof on no console (Ten Laws #3), and nothing here can reach it.
     *
     * It also finally answers the journalled debt « the Séra dispatch board
     * does not clear on course completion »: a delivered or abandoned test
     * course had no exit at all, so it sat on the board for ever.
     *
     * ⚠ ONE ORDER PER CALL, ON PURPOSE. There is no « retirer tout » on this
     * server, and there must not be: a single command that could empty the
     * whole board is one fat finger away from erasing a live one. The console
     * loops its own visible rows and calls this door once per order, so every
     * removal is a named, individually refusable act.
     *
     * WHAT LEAVES (for this orderId and nothing else): every queue task row
     * whatever its status · every assignment, with its witness ref revoked and
     * its lease released at THE authority (cause 'retire' — a stranded lease
     * would leave the rider unassignable for ever, SE-I01) · the ramassage and
     * machine-pickup-code entries of those assignments · the course brief ·
     * the custody-produce outbox row (see below) · AND BOTH PROJECTION FACTS.
     * Without the last two the order walks straight back onto
     * `/ops/a-preparer` as composable and the purge means nothing.
     *
     * GARDE-ASSIGNEE-1 — « Retirer » ENDS A COURSE LIKE EVERY OTHER ENDING
     * (a decline, a passed answer window, a take-back): the pickup code a
     * phone may hold is replaced at custody by a fresh one nobody holds,
     * through the same producer wire (`desarmer`); a course that had
     * already ended keeps the code its own ending gave. An arm is a registry
     * write, never a ledger entry. The outbox row then leaves at once when
     * custody never opened the order or already holds the fresh code, and
     * after the alarm's arm when the fresh code is still on its way — marked
     * `retire` until then, so a re-run finds nothing and answers `inconnu`.
     *
     * REPRENDRE-1 — A PAID ORDER STAYS UNTIL ITS ROAD ENDS (founder,
     * 2026-12-01: « Both boards refuse « Retirer » on a paid order until it
     * ends. Séra's board gets « Reprendre » to take a course back and give it
     * again. Paid test orders must finish their road. »). An order Shop+ says
     * is funded, in either payment mode, is refused 409
     * `commande_payee_en_cours` naming it — waiting, composed, or on a live
     * course — until custody's wire settles it: delivered, or handed back to
     * its supplier. A single course that ended closed itself and took its
     * facts to its record, so the door no longer finds it (`inconnu`); an
     * article of a package counts as ended once its own settlement is on the
     * course. Shop+'s cancellation is not « funded »: such an order leaves as
     * before. The way to move a paid course to another rider is the
     * take-back above, and the order composed and given again.
     *
     * WHAT STAYS: rider registry rows, rider codes, SOS incidents, the lease
     * HISTORY (append-only, and only ACTIVE leases are ever consulted), the
     * dedupe ledgers, and every other order's everything.
     *
     * ⚠ TWO HONEST BOUNDS, STATED RATHER THAN HIDDEN. (1) If the producers
     * (Shop+ funding, Boutik+ readiness) re-post their at-least-once facts for
     * a retired order, the order reappears on `/ops/a-preparer` — this door
     * clears Séra's copy, it cannot un-say what an upstream service keeps
     * saying. (2) If the custody chain already opened for this order, it stays
     * open on the custody Worker: that is exactly what « board yes, custody
     * no » means, and the console's confirmation says so before the tap.
     *
     * `command_id` is REQUIRED for shape-consistency with every ops door and
     * is deliberately UNUSED — idempotency here is by STATE: a re-run finds
     * nothing left and answers `inconnu` 200, which is strictly stronger for a
     * one-way act. An order the book never knew answers the SAME `inconnu`, so
     * a re-run of the console's sweep converges instead of erroring.
     */
    if (request.method === 'POST' && pathname === '/ops/order/retirer') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (body === null || !isStr(body['command_id']) || !isStr(body['orderId'])) return malformed();
      if (body['colisEntier'] !== undefined && typeof body['colisEntier'] !== 'boolean') return malformed();
      /**
       * COLIS-2 — ONE ARTICLE LEAVES, ITS PACKAGE-MATES STAY (founder,
       * 2026-09-23: « « Retirer » on your console removes the whole
       * package »). An article of a package no rider carries yet is retired
       * alone and then reads as cancelled — so the rest of the bag stays
       * composable, and a queued course keeps going with one article fewer
       * (its first article retired → the task goes, and the rest come back
       * to « à préparer » under their new first article).
       *
       * A package a rider ALREADY CARRIES is one bag in one pair of hands:
       * taking one article off the board would leave a course that can never
       * close (it closes when every article it carries is settled). So one
       * article of a live package is refused by name, `colis_en_course`, and
       * the whole bag leaves only on `colisEntier: true` — the console asks
       * for that in its own words, naming every article.
       */
      const demande = (body['orderId'] as string).trim();
      const colisEntier = body['colisEntier'] === true;
      const membre = this.colisDe[demande];
      let aRetirer: readonly string[] = colisEntier ? membre?.orderIds ?? [demande] : [demande];
      const articleSeul = membre !== undefined && !colisEntier;
      if (articleSeul) {
        const course = this.courseDe(demande);
        if (course !== undefined && this.ordresDeCourse(course).length > 1) {
          return Response.json(
            { ok: false, reason: 'colis_en_course', orderIds: this.ordresDeCourse(course) },
            { status: 409 },
          );
        }
        aRetirer = [demande];
      }
      /**
       * The take-back's rules on its scope, custody's word read fresh, never
       * this book's guess: an accepted course is not cleared while its goods
       * sit checked and unsealed, and a parcel a courier took stays on its
       * course, with its road home. Each article is read once; then a paid
       * order is refused; then the course is marked as « Reprendre » marks it
       * — custody hears it is not accepted, so no check or seal lands — and
       * each article is read once more under the mark, which is the word the
       * act follows. Unmarked once it is done.
       */
      const courses = [...new Map(aRetirer
        .map((orderId) => this.courseDe(orderId))
        .filter((course): course is AssignmentRecord => course?.status === 'acknowledged')
        .map((course) => [course.assignmentId, course] as const)).values()];
      if (courses.some((course) => this.reprisesEnCours.has(course.assignmentId))) {
        return Response.json({ ok: false, reason: 'custody_unverifiable' }, { status: 503 });
      }
      const lus = courses.flatMap((course) => this.ordresDeCourse(course));
      if (lus.length > 0) {
        const refus = await this.refusSiVerifieNonScelle(lus);
        if (refus !== null) return refus;
      }
      // A paid order leaves only once its road has ended; nothing is written before this answer.
      const routeOuverte = (orderId: string): boolean => {
        const course = this.courseDe(orderId);
        return course === undefined || this.colisCourses[course.assignmentId]?.reglement[orderId] === undefined;
      };
      const payees = aRetirer.filter((orderId) => this.fundingFacts[orderId]?.status === 'funded' && routeOuverte(orderId));
      if (payees.length > 0) {
        return Response.json({ ok: false, reason: 'commande_payee_en_cours', orderIds: payees }, { status: 409 });
      }
      const surLaRoute = aRetirer.filter((orderId) => this.courseDe(orderId)?.status === 'acknowledged' && routeOuverte(orderId));
      // Another act marked one of these courses while custody answered: its mark is its own, ask again.
      if (courses.some((course) => this.reprisesEnCours.has(course.assignmentId))) {
        return Response.json({ ok: false, reason: 'custody_unverifiable' }, { status: 503 });
      }
      for (const course of courses) this.reprisesEnCours.add(course.assignmentId);
      try {
        if (lus.length > 0) {
          const refus = await this.refusSiVerifieNonScelle(lus, surLaRoute);
          if (refus !== null) return refus;
        }
        const removed = { tasks: 0, assignments: 0, leases: 0, briefs: 0, ramassage: 0, codesVerification: 0, custodyOutbox: 0, funding: 0, readiness: 0 };
        let quelqueChose = false;
        for (const orderId of aRetirer) {
          const hasTask = this.queue.snapshot().tasks.some(([, queued]) => queued.orderId === orderId);
          const hasAssignment = this.book.snapshot().assignments.some(([, record]) => record.orderId === orderId);
          const hasFunding = this.fundingFacts[orderId] !== undefined;
          const hasReadiness = this.readinessFacts[orderId] !== undefined;
          // A row kept only to carry a fresh code to custody is not on the board.
          const hasOutbox = this.custodyOutbox[orderId] !== undefined && this.custodyOutbox[orderId]!.retire !== true;
          if (!hasTask && !hasAssignment && !hasFunding && !hasReadiness && !hasOutbox) continue;
          quelqueChose = true;
          // Read before the purge forgets the tasks: the ids that admitted them.
          const admis = this.queue.snapshot().tasks.filter(([, q]) => q.orderId === orderId).map(([, q]) => q.admittedByCommandId);
          // Book + queue + lease + witness move together — the orchestrator owns
          // that trio, never this route reaching behind a core's back.
          const swept = await this.dispatch.forgetOrder(orderId);
          // What the purge left in the hot dedupe memory moves to the order's
          // cold record (a second « Retirer » of a re-posted order adds to it).
          const bail = archiveLeaseTasks(this.leaseState, swept.taskIds);
          this.leaseState = bail.state;
          const cleRetrait = `${RETRAIT_COMMANDE_PREFIX}${orderId}`;
          const dejaRetire = (this.aEcrire[cleRetrait] as RetraitCommande | undefined) ?? (await this.state.storage.get<RetraitCommande>(cleRetrait));
          this.aEcrire[cleRetrait] = {
            orderId,
            at: now,
            ...(!articleSeul || dejaRetire?.entier === true ? { entier: true as const } : {}),
            bookCommands: [...(dejaRetire?.bookCommands ?? []), ...this.book.prendreCommandes(swept.assignments.map((a) => a.assignmentId))],
            queueCommandIds: [...(dejaRetire?.queueCommandIds ?? []), ...this.queue.prendreCommandes(admis)],
            leases: [...(dejaRetire?.leases ?? []), ...bail.leases],
            leaseVersions: { ...(dejaRetire?.leaseVersions ?? {}), ...bail.versions },
            leaseCommands: [...(dejaRetire?.leaseCommands ?? []), ...bail.commands],
          } satisfies RetraitCommande;
          // MANIFESTE-1 — the same law as the take-back: the ledger's fresh word
          // keeps a carried package on its rider's manifest after the board forgot
          // the course (« BOARD YES, CUSTODY NO »).
          await this.readCustodian(orderId, now);
          // One current custodian: a courier's word stays with the forgotten order; any other word would only keep it hot.
          if (this.custodyFacts[orderId]?.custodian?.startsWith('courier:') !== true) delete this.custodyFacts[orderId];
          for (const taskId of swept.taskIds) {
            if (this.briefs[taskId] === undefined) continue;
            delete this.briefs[taskId];
            removed.briefs += 1;
          }
          for (const assignment of swept.assignments) {
            if (this.ramassage[assignment.assignmentId] !== undefined) {
              delete this.ramassage[assignment.assignmentId];
              removed.ramassage += 1;
            }
            if (this.codesVerification[assignment.assignmentId] !== undefined) {
              delete this.codesVerification[assignment.assignmentId];
              removed.codesVerification += 1;
            }
            // Before its articles are forgotten: the replacement covers every
            // order the course carried. A course that had already ended was
            // replaced by its own ending, under that ending's command id; a
            // second fresh code under the same id is refused by custody for ever.
            if (ACTIVE_ASSIGNMENT_STATUSES.includes(assignment.status)) this.desarmer(assignment);
            delete this.colisCourses[assignment.assignmentId];
          }
          if (hasFunding) delete this.fundingFacts[orderId];
          if (hasReadiness) delete this.readinessFacts[orderId];
          removed.tasks += swept.taskIds.length;
          removed.assignments += swept.assignments.length;
          removed.leases += swept.leasesReleased;
          removed.custodyOutbox += hasOutbox ? 1 : 0;
          removed.funding += hasFunding ? 1 : 0;
          removed.readiness += hasReadiness ? 1 : 0;
        }
        // Only once every course is swept and its code replaced: a row custody
        // never opened, or one already at rest, leaves now; a row whose fresh
        // code is still on its way stays, marked, until custody holds it.
        let enRoute = false;
        for (const orderId of aRetirer) {
          const row = this.custodyOutbox[orderId];
          if (row === undefined || row.retire === true) continue;
          if (row.phase === 'arm') {
            this.custodyOutbox[orderId] = { ...row, retire: true };
            enRoute = true;
          } else {
            delete this.custodyOutbox[orderId];
          }
        }
        if (enRoute) await this.state.storage.setAlarm(Date.now()).catch((e) => this.rearmeEchoue(e));
        if (articleSeul) {
          // Its package-mates still name it: the membership stays, and the
          // marker says it no longer travels.
          if (quelqueChose) this.retires[demande] = true;
        } else {
          for (const orderId of aRetirer) {
            delete this.colisDe[orderId];
            delete this.retires[orderId];
            if (!quelqueChose) continue;
            // Its cold record says « whole » — an article retired alone
            // before, or with nothing left to sweep, as much as the others.
            const cleRetrait = `${RETRAIT_COMMANDE_PREFIX}${orderId}`;
            const deja = (this.aEcrire[cleRetrait] as RetraitCommande | undefined) ?? (await this.state.storage.get<RetraitCommande>(cleRetrait));
            if (deja?.entier !== true) this.aEcrire[cleRetrait] = retraitEntier(orderId, now, deja);
          }
        }
        if (!quelqueChose) return Response.json({ ok: true, status: 'inconnu' });
        return Response.json({ ok: true, status: 'retire', removed });
      } finally {
        for (const course of courses) this.reprisesEnCours.delete(course.assignmentId);
      }
    }
    /**
     * ═══ SE-LIVE-2c — THE FOUNDER COMPOSES THE DELIVERY TASK ═══
     *
     * FOUNDER RULING (2026-08-06, option 1): the buyer gives Shop+ only
     * phone + quartier + repère (BC-1a), so no producer can compose a task
     * without inventing an address it never had — the founder composes it,
     * here, from what he can actually see. Nothing is fabricated.
     * Canon v3.11.0 (founder ruling 2026-08-08) made the PIN optional too:
     * absence is representable, so even the founder no longer types a
     * coordinate he does not have.
     *
     * FOUNDER REPORT (2026-08-08): « it asks more useless additional
     * information. » What canon actually demands (kernel LocationSchema) is
     * pin + zone + landmark; `directions` and `maskedRelay` are plain
     * `z.string()` — EMPTY IS CANON-LEGAL. This door's first cut demanded all
     * five non-empty, which forced the founder to type a fake relay id
     * (« relais-1 ») to satisfy a field no relay service backs yet. A fake
     * value invented to pass a gate is worse than an honest absence: the two
     * optional fields now accept '' and the required trio stays required.
     *
     * WHAT HE SUPPLIES: the address only. WHAT HE CANNOT DO: skip the gate.
     * The composed task goes through the SAME `onTaskReady` admission the
     * producers' events go through, so SE-I02 (funded per mode + readiness
     * confirmed + non-cancelled + not stale) holds against the founder's own
     * hand exactly as it holds against a wire. A refusal answers 422 with the
     * gate's own reason, so he sees WHY rather than a silent nothing.
     */
    if (request.method === 'POST' && pathname === '/ops/task') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (body === null || !isStr(body['command_id']) || !isStr(body['orderId'])) return malformed();
      /**
       * COLIS-FOURNISSEUR-1 — a package is ONE course, named by its first
       * travelling order. The founder may compose from any article of the
       * package; the task is filed under the package's own head, so two
       * composes from two articles of one bag can never make two courses
       * (the open-task check below covers every order of the package).
       */
      const demande = (body['orderId'] as string).trim();
      const voyage = this.voyageursDe(demande);
      // The gate's own refusal, said before anything else is judged: a bag
      // whose members are not all heard yet is not composable at all.
      if (voyage === 'incomplet') {
        return Response.json({ ok: false, admitted: false, reason: 'colis_incomplet' }, { status: 422 });
      }
      const orderId = voyage.length > 0 ? voyage[0]! : demande;
      const duColis = voyage.length > 0 ? voyage : [demande];
      const loc = body['location'] as Record<string, unknown> | undefined;
      const win = body['window'] as Record<string, unknown> | undefined;
      const pin = loc?.['pin'] as Record<string, unknown> | undefined;
      if (
        loc == null ||
        // Canon v3.11.0 (founder ruling 2026-08-08): the pin is OPTIONAL —
        // absence is representable, a fabricated coordinate is not required.
        // When PRESENT it must still be a real, on-the-globe pair: a pin
        // outside the globe is a slip of the thumb, and it would reach a
        // rider unchallenged (verifier NOTE 10). Bounds, not geography: Séra
        // does not decide where Ouagadougou is.
        (pin !== undefined &&
          (typeof pin['lat'] !== 'number' ||
            typeof pin['lng'] !== 'number' ||
            !Number.isFinite(pin['lat']) ||
            !Number.isFinite(pin['lng']) ||
            (pin['lat'] as number) < -90 ||
            (pin['lat'] as number) > 90 ||
            (pin['lng'] as number) < -180 ||
            (pin['lng'] as number) > 180)) ||
        !isStr(loc['zone']) ||
        !isStr(loc['landmark']) ||
        // Canon's own line (kernel LocationSchema): directions and maskedRelay
        // are `z.string()`, not TrimmedNonEmptyString — empty is a lawful
        // absence, a non-string is still malformed.
        typeof loc['directions'] !== 'string' ||
        typeof loc['maskedRelay'] !== 'string' ||
        win == null ||
        !isIso(win['start']) ||
        !isIso(win['end']) ||
        // A window that ends before it starts is not a window.
        Date.parse(win['start'] as string) >= Date.parse(win['end'] as string)
      ) {
        return malformed();
      }
      /**
       * ⚠ VERIFIER BLOCKER (SE-LIVE-2c round 1) — THE ID IS NEVER THE
       * CALLER'S. The first cut accepted `body.taskId`, and the verifier drove
       * it on the real runtime: pasting the id of a LIVE, ASSIGNED task
       * overwrote that queue row with another order's address, re-queued the
       * same task for a second custodian, and left the assigned rider's screen
       * pointing at a stranger's door — Ten Laws #3 ("exactly one current
       * custodian") defeated through the very route this slice adds. The id is
       * now minted here and ONLY here; a body that carries one is refused
       * outright rather than ignored, so a founder who pastes an id learns it
       * did nothing instead of assuming it did something.
       */
      if (body['taskId'] !== undefined) {
        return Response.json({ ok: false, reason: 'task_id_is_not_yours_to_choose' }, { status: 400 });
      }
      /**
       * COURSE-BRIEF (founder order 2026-08-09) — the two media pointers the
       * rider is briefed with. Both OPTIONAL: a buyer who typed their repère
       * instead of recording it, or a supplier whose proof predates the photo
       * step, must still be dispatchable. Absent is absent — never an empty
       * string standing in for a recording nobody made.
       *
       * REFUSED, NOT IGNORED (the refuse-don't-ignore law): a malformed ref
       * ends the compose. Silently dropping it would hand the rider a course
       * with no photos to check against and no way to know one was meant.
       */
      const audioRaw = body['repereAudioRef'];
      const photosRaw = body['preuvePhotoRefs'];
      if (audioRaw !== undefined && !isMediaRef(audioRaw)) {
        return Response.json({ ok: false, reason: 'repere_audio_ref_malformed' }, { status: 400 });
      }
      if (
        photosRaw !== undefined &&
        (!Array.isArray(photosRaw) || photosRaw.length > MAX_BRIEF_PHOTOS || !photosRaw.every(isMediaRef))
      ) {
        return Response.json({ ok: false, reason: 'preuve_photo_refs_malformed' }, { status: 400 });
      }
      /**
       * COLIS-FOURNISSEUR-1 — the articles' names, for the rider's door
       * (decision c: refuse ONE article, keep the rest). Optional — a package
       * composed without them still travels, its articles then numbered on
       * the rider's screen. REFUSED, NOT IGNORED when malformed: an order not
       * in this package, a name twice, or a name that is not a short line.
       *
       * COLIS-2 — a package-mate that no longer travels (retired alone on
       * this console, or cancelled) is still IN the package: Boutik+'s
       * console, which never heard of the retire, may still name it. Its name
       * is checked against the whole package and then left out of the brief —
       * the rider is never briefed with an article he will not carry.
       */
      const articlesRaw = body['articles'];
      // A refused package's membership moved with its facts: its record still names every article.
      const rangee = await this.refuseeRangee(orderId);
      const articlesLus = lireArticles(articlesRaw, this.colisDe[orderId]?.orderIds ?? rangee?.colis?.orderIds ?? duColis);
      if (articlesLus === 'malformed') {
        return Response.json({ ok: false, reason: 'articles_malformed' }, { status: 400 });
      }
      const articles = articlesLus?.filter((a) => duColis.includes(a.orderId));
      // The shop's place (founder, 2026-12-24). Optional; REFUSED, NOT IGNORED
      // when malformed, or the rider would leave without a place nobody knows
      // was meant. A package has one supplier, so one place.
      const ramassage = lireRamassage(body['ramassage']);
      if (ramassage === 'malformed') {
        return Response.json({ ok: false, reason: 'ramassage_malformed' }, { status: 400 });
      }
      /**
       * VERIFIER MAJOR 3 — ONE OPEN TASK PER ORDER, at this door. A second
       * compose for an order that already has a live task is an accident (the
       * order has already left `/ops/a-preparer`, so nothing shows it to him);
       * it would put two riders on one delivery. A `closed_rescheduled` task
       * does NOT block — that is the lawful replacement path (WO-2.7), and it
       * runs through `openFollowUpTask`, never through this route.
       */
      const commandId = (body['command_id'] as string).trim();
      /**
       * ⚠ VERIFIER ROUND 2 — THE EXEMPTION IS PER TASK, NEVER GLOBAL. Round 1
       * exempted any command_id already in `processedCommandIds`, and the
       * verifier smuggled past it: a command admitted through the INTAKE door
       * with a foreign correlation_id made this route skip the check
       * entirely, while `onTaskReady`'s replay lookup (which matches on
       * correlation) found nothing and admitted a fresh task — two open tasks
       * for one order, the exact accident the rule exists to stop. The
       * exemption now asks the only question that is safe: was the open task
       * for THIS order put there by THIS command?
       */
      const openForOrder = this.queue
        .snapshot()
        .tasks.find(
          ([, queued]) =>
            (queued.orderId === orderId || duColis.includes(queued.orderId)) &&
            queued.status !== 'closed_rescheduled' &&
            // COURSE-REPRISE: a taken-back course's task blocks nothing — the
            // whole point of taking it back is composing a fresh one.
            queued.status !== 'closed_taken_back',
        );
      // A CLOSED order's task left the queue with its record: it still ends
      // the route, with the same two answers (see COURSE_PREFIX).
      const ouverteFermee =
        openForOrder !== undefined
          ? undefined
          : (await this.archiveDeCourse(orderId))?.tasks.find(
              ([, queued]) => queued.status !== 'closed_rescheduled' && queued.status !== 'closed_taken_back',
            );
      if (ouverteFermee !== undefined) {
        // A cancelled order's task that ended with no road behind it: the order is « cancelled », for any command, as the gate says.
        if (rangee !== undefined) return Response.json({ ok: false, admitted: false, reason: 'order_cancelled' }, { status: 422 });
        if (ouverteFermee[1].admittedByCommandId === commandId) {
          return Response.json({ ok: true, admitted: true, duplicate: true, taskId: ouverteFermee[0] });
        }
        return Response.json(
          { ok: false, reason: 'order_already_has_task', taskId: ouverteFermee[0], status: ouverteFermee[1].status },
          { status: 409 },
        );
      }
      if (openForOrder !== undefined) {
        // AN OPEN TASK FOR THIS ORDER ENDS THE ROUTE, both ways. Either this
        // very command composed it — answer duplicate from the task itself,
        // never by falling through to a fresh admission — or it did not, and
        // a second task is exactly the accident this refuses. Round 2's cut
        // exempted the command and fell through; `onTaskReady`'s replay
        // lookup matches on CORRELATION, so a task admitted under a foreign
        // correlation was not recognised and a second one was created.
        if (openForOrder[1].admittedByCommandId === commandId) {
          return Response.json({ ok: true, admitted: true, duplicate: true, taskId: openForOrder[0] });
        }
        return Response.json(
          { ok: false, reason: 'order_already_has_task', taskId: openForOrder[0], status: openForOrder[1].status },
          { status: 409 },
        );
      }
      // Composed THROUGH the pinned canon: a task this platform cannot parse
      // never reaches the queue (the strict schema owns the shape, not this
      // route). The id is CSPRNG-minted HERE, and the refusal above is what
      // makes that sentence true rather than aspirational.
      const task = {
        type: 'delivery' as const,
        id: `task-${crypto.randomUUID()}`,
        orderId,
        location: {
          // An absent pin stays ABSENT — never a zeroed coordinate.
          ...(pin !== undefined ? { pin: { lat: pin['lat'] as number, lng: pin['lng'] as number } } : {}),
          zone: (loc['zone'] as string).trim(),
          landmark: (loc['landmark'] as string).trim(),
          directions: (loc['directions'] as string).trim(),
          maskedRelay: (loc['maskedRelay'] as string).trim(),
        },
        window: { start: win['start'] as string, end: win['end'] as string },
        status: 'ready',
      };
      let event: unknown;
      try {
        event = PlatformEventSchema.parse({
          name: 'logistics.task_ready.v1',
          envelope: {
            command_id: (body['command_id'] as string).trim(),
            correlation_id: `corr-${orderId}`,
            aggregateVersion: 1,
            actor: OPS_ACTOR,
            serverTime: now,
            version: '1',
          },
          payload: { task: DeliveryTaskSchema.parse(task) },
        });
      } catch {
        return malformed();
      }
      const outcome = this.queue.onTaskReady(event, now);
      if (!outcome.admitted) {
        // The gate refused the FOUNDER, and says why — an unfunded or
        // unprepared order cannot be dispatched by hand any more than by wire.
        // A refused order whose facts moved is still « cancelled », as its record says.
        const reason = outcome.reason === 'funding_projection_stale' && rangee !== undefined ? 'order_cancelled' : outcome.reason;
        return Response.json({ ok: false, admitted: false, reason }, { status: 422 });
      }
      if (!outcome.duplicate) this.aEcrire[`${POINTEUR_TACHE}${outcome.task.id}`] = outcome.task.orderId;
      // COURSE-BRIEF filed against the ADMITTED task's own id — never the one
      // this route hoped for. A refused compose leaves no brief behind.
      this.briefs[outcome.task.id] = {
        ...(isMediaRef(audioRaw) ? { repereAudioRef: audioRaw } : {}),
        preuvePhotoRefs: Array.isArray(photosRaw) ? (photosRaw as string[]) : [],
        ...(articles !== undefined ? { articles } : {}),
        ...(ramassage !== undefined ? { ramassage } : {}),
      };
      return Response.json({
        ok: true,
        admitted: true,
        duplicate: outcome.duplicate,
        taskId: outcome.task.id,
        // COLIS-FOURNISSEUR-1 — which orders this course carries, said back.
        ...(duColis.length > 1 ? { colis: { orderIds: duColis } } : {}),
      });
    }

    /**
     * SE-LIVE-2c — WHAT IS WAITING FOR HIM. Orders both producers have
     * vouched for (funded per mode + ready) that carry no task yet. Derived
     * from the stored facts and the queue — never a guess, never a count that
     * outlives its evidence.
     */
    /**
     * RAMASSAGE — the supplier's half of the two-party pickup (SE5). The
     * SUPPLIER's console sends what the RIDER SAID; this door answers a
     * VERDICT and nothing else — never the expected code, never which
     * character missed, never whether an assignment exists (an absent course
     * and a wrong code are the same « non confirmé »: no oracle at a market
     * stall). Custody is untouched: confirming here authorises the HUMAN
     * handover; the custody chain still begins only at verification + seal
     * (SE-I05).
     *
     * ⚠ AN INTAKE DOOR, NOT AN OPS DOOR (founder, 2026-08-09: « that screen
     * should be on the supplier's console not mine »). The check stands where
     * the supplier stands, so the request arrives through Boutik+'s
     * offer-service — which already holds `SERA_INTAKE_SECRET` for readiness
     * — after IT has proven the order belongs to the asking supplier. The
     * founder's ops key opens every /ops/* door and deliberately NOT this
     * one: no secret that lives in one browser should be the handover's key.
     */
    if (request.method === 'POST' && pathname === '/intake/ramassage/verify') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (body === null || !isStr(body['command_id']) || !isStr(body['orderId']) || !isStr(body['code'])) {
        return malformed();
      }
      // MESSAGES-PARTAGES-1 — Boutik+'s ask in its canon shape.
      const demande = CodeCheckAskV1Schema.safeParse(body);
      if (!demande.success) return malformed(champRefuse(demande.error.issues));
      const orderId = (body['orderId'] as string).trim();
      // COLIS-FOURNISSEUR-1 — any article of a package names its one course:
      // one code at the stall for the whole bag.
      const active = this.courseDe(orderId);
      const attendu = active === undefined ? undefined : this.ramassage[active.assignmentId]?.code;
      const donne = normaliseCodeRamassage(body['code'] as string);
      const verdict =
        attendu !== undefined && donne !== '' && (await timingSafeEqual(donne, normaliseCodeRamassage(attendu)))
          ? 'confirme'
          : 'non_confirme';
      // MESSAGES-PARTAGES-1 — the answer is checked against its canon shape
      // before anything is written; the composed answer itself is what is sent.
      const reponse = { ok: true, verdict } as const;
      if (!CodeCheckAnswerV1Schema.safeParse(reponse).success) throw formeRefusee();
      /**
       * VRAI-ROUTE — the CONFIRMED handshake is a fact the rider's own screen
       * turns on (« En route » appears only after the supplier confirmed the
       * code — the founder's sequence). First-wins: a supplier re-typing the
       * same code re-hears « confirmé » but the instant never moves.
       */
      const rec = active === undefined ? undefined : this.ramassage[active.assignmentId];
      if (verdict === 'confirme' && active !== undefined && rec !== undefined && rec.confirmeAt === undefined) {
        this.ramassage[active.assignmentId] = { ...rec, confirmeAt: now };
      } else {
        // A wrong code, no course, or a code typed again: nothing to save.
        this.inchanges.add(request);
      }
      return Response.json(reponse);
    }

    /**
     * Canon 3.43.0, message 11 (founder, 2026-12-21, « Yes, add it ») — was
     * the rider's pickup code for this order accepted? Boutik+ asks it when
     * its own record of the stall check cannot tell. The same keys as the
     * check itself, the order alone in the ask, and the same answer shape;
     * an order the book holds nothing for is the door's own refusal, never a
     * verdict. It reads and changes nothing (`etatRamassage`).
     */
    if (request.method === 'POST' && pathname === '/intake/ramassage/etat') {
      const demande = PickupStateAskV1Schema.safeParse(await request.json().catch(() => null));
      if (!demande.success) return malformed(champRefuse(demande.error.issues));
      this.inchanges.add(request);
      const verdict = await this.etatRamassage(demande.data.orderId);
      if (verdict === 'inconnue') return Response.json({ ok: false, reason: 'inconnue' }, { status: 404 });
      // Séra cannot say, so it does not say « no »: the form « Retirer » uses.
      if (verdict === 'muet') return Response.json({ ok: false, reason: 'custody_unverifiable' }, { status: 503 });
      const reponse = { ok: true, verdict } as const;
      if (!CodeCheckAnswerV1Schema.safeParse(reponse).success) throw formeRefusee();
      return Response.json(reponse);
    }

    /**
     * RETOUR-VIVANT-1 — the supplier, package in hand, types the RIDER's
     * return code on his Boutik+ console (the ramassage handshake's mirror,
     * the same intake door). A confirmed code is his acceptance of the
     * package: it releases HIS key onto the rider's session so the rider's
     * handover act can present both keys to custody. First-wins, like the
     * ramassage: retyping re-hears « confirmé », the instant never moves.
     */
    if (request.method === 'POST' && pathname === '/intake/retour/verify') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (body === null || !isStr(body['command_id']) || !isStr(body['orderId']) || !isStr(body['code'])) {
        return malformed();
      }
      // MESSAGES-PARTAGES-1 — the same canon read as the ramassage door.
      const demande = CodeCheckAskV1Schema.safeParse(body);
      if (!demande.success) return malformed(champRefuse(demande.error.issues));
      const orderId = (body['orderId'] as string).trim();
      const active = this.courseDe(orderId);
      const retour = active === undefined ? undefined : this.retours[active.assignmentId];
      const donne = normaliseCodeRamassage(body['code'] as string);
      if (active === undefined && donne !== '') {
        // The course closed: only the command that confirmed a round, with
        // the same code, hears that round's answer again from the record.
        const commandId = (body['command_id'] as string).trim();
        for (const row of Object.values((await this.archiveDeCourse(orderId))?.retours ?? {})) {
          const tour = row.confirmations?.find((t) => t.commandId === commandId && t.orderIds.includes(orderId));
          if (tour === undefined || !(await timingSafeEqual(donne, normaliseCodeRamassage(row.codeRetour)))) continue;
          const rejeu = { ok: true as const, verdict: 'confirme' as const, orderIds: tour.orderIds };
          if (!ReturnCheckAnswerV1Schema.safeParse(rejeu).success) throw formeRefusee();
          this.inchanges.add(request);
          return Response.json(rejeu);
        }
      }
      const verdict =
        retour !== undefined && donne !== '' && (await timingSafeEqual(donne, normaliseCodeRamassage(retour.codeRetour)))
          ? 'confirme'
          : 'non_confirme';
      // SAC-RETOUR-1 (canon 3.31.0, message 10) — « confirmé » names the bag
      // this confirmation covers: every article in it now, those already
      // handed back included (the reader marks per order, so naming one again
      // changes nothing); « non confirmé » names nothing. Checked against the
      // canon shape before the write, as the ramassage door checks its own.
      const reponse =
        verdict === 'confirme' && retour !== undefined
          ? { ok: true as const, verdict, orderIds: retour.orderIds ?? [retour.orderId] }
          : { ok: true as const, verdict };
      if (!ReturnCheckAnswerV1Schema.safeParse(reponse).success) throw formeRefusee();
      if (verdict === 'confirme' && active !== undefined && retour !== undefined && retour.confirmeAt === undefined) {
        const tour = { commandId: (body['command_id'] as string).trim(), orderIds: retour.orderIds ?? [retour.orderId] };
        this.retours[active.assignmentId] = { ...retour, confirmeAt: now, confirmations: [...(retour.confirmations ?? []), tour] };
        await this.state.storage.put(SNAP_RETOURS, this.retours);
      } else {
        this.inchanges.add(request);
      }
      return Response.json(reponse);
    }

    if (request.method === 'GET' && pathname === '/ops/a-preparer') {
      return Response.json({ ok: true, attente: this.lignesAPreparer() });
    }

    if (request.method === 'GET' && pathname === '/ops/alertes') {
      // The whole history behind `?tout=1`, a page at a time from `&apres=`.
      const query = new URL(request.url).searchParams;
      if (query.get('tout') === '1') {
        const apres = query.get('apres') ?? undefined;
        if (
          apres !== undefined &&
          (apres.length > ALERTE_ACK_PREFIX.length + 1024 || !(apres.startsWith(ALERTE_ACK_PREFIX) || apres.startsWith(ALERTE_PREFIX)))
        ) {
          return malformed('apres');
        }
        return Response.json({ ok: true, ...(await this.historiqueAlertes(apres)) });
      }
      return Response.json({ ok: true, alertes: await this.alertesOuvertes() });
    }

    /**
     * The founder closes an alert — his act alone, on the ops door. Only an
     * alert that is really raised can be closed (404 `alerte_inconnue`
     * otherwise); a second ack answers the first one, unchanged.
     */
    if (request.method === 'POST' && pathname === '/ops/alertes/ack') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      const id = body?.['id'];
      const by = body?.['by'];
      if (!isStr(id) || id.length > 1024 || !idAlerte(by)) return malformed();
      const inconnue = () => Response.json({ ok: false, reason: 'alerte_inconnue' }, { status: 404 });
      if (id.startsWith('ready_package_no_task:')) {
        const deja = await this.state.storage.get<AlerteVue & AlerteAck>(`${ALERTE_ACK_PREFIX}${id}`);
        if (deja !== undefined) return Response.json({ ok: true, duplicate: true, alerte: deja });
        const levee = this.alertesPret(Date.now()).find((a) => a.id === id);
        if (levee === undefined) return inconnue();
        const alerte = { ...levee, acknowledgedAt: now, acknowledgedBy: by };
        await this.state.storage.put(`${ALERTE_ACK_PREFIX}${id}`, alerte);
        return Response.json({ ok: true, duplicate: false, alerte });
      }
      const stored = await this.state.storage.get<AlerteStockee>(`${ALERTE_PREFIX}${id}`);
      if (stored === undefined) return inconnue();
      if (stored.acknowledgedAt !== undefined) {
        return Response.json({ ok: true, duplicate: true, alerte: { ...vueAlerte(stored), acknowledgedAt: stored.acknowledgedAt, acknowledgedBy: stored.acknowledgedBy } });
      }
      await this.state.storage.put(`${ALERTE_PREFIX}${id}`, { ...stored, acknowledgedAt: now, acknowledgedBy: by } satisfies AlerteStockee);
      this.alertesStockeesOuvertes.delete(`${ALERTE_PREFIX}${id}`);
      return Response.json({ ok: true, duplicate: false, alerte: { ...vueAlerte(stored), acknowledgedAt: now, acknowledgedBy: by } });
    }

    if (request.method === 'POST' && pathname === '/ops/expire-due') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (body !== null && body['nowIso'] !== undefined && !isIso(body['nowIso'])) return malformed();
      // The sweep instant may be supplied (ops door only — deterministic
      // tests and honest re-runs); default is the server's now.
      const sweepAt = (body?.['nowIso'] as string | undefined) ?? now;
      const swept = await this.balayer(sweepAt);
      // The console calls this every minute and it usually finds nothing:
      // only a sweep that moved something is saved (the board's own rule).
      if (swept.expiredLeases.length > 0 || swept.requeued.length > 0) await this.persist();
      return Response.json({
        ok: true,
        expiredLeases: swept.expiredLeases,
        requeued: swept.requeued,
        events: swept.events,
      });
    }

    /**
     * ═══ SE-LIVE-4b-ii — THE ONE BOOK ANSWERS, IT DOES NOT LEND ═══
     *
     * FOUNDER RULING (2026-08-07): rider identity stays in logistics; custody
     * asks. « One place mints and revokes a rider code; custody only ever asks
     * *is this code this rider's, right now* and gets a riderId or a refusal. »
     *
     * This is that question and nothing else. It resolves a presented code to a
     * riderId — the same `resolveCode` the rider door itself uses, so a revoked
     * code stops answering HERE the instant it stops answering THERE, because
     * revoke deletes the hash both of them read. There is no second credential
     * store to fall out of step with this one, which is the whole point of the
     * ruling.
     *
     * It returns a riderId and NOTHING ELSE — no shift, no assignment, no
     * roster row. Custody needs to know who is holding the phone; it has no
     * business knowing what else this rider is doing today.
     *
     * GARDE-ASSIGNEE-1 — ONE yes/no more, only when custody names an order:
     * `courseAcceptee`, « does this rider hold THIS order's live course, and
     * has he accepted it ». SE-I05: « Pickup also requires assigned session +
     * `pickupVerificationCode` ». Custody asks it before the two acts that
     * make a rider custodian. Still no assignment, no other rider, no other
     * course: a « no » never says whose course it is.
     */
    if (request.method === 'POST' && pathname === '/verify/rider-code') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      const presented = body?.['code'];
      const orderId = body?.['orderId'];
      if (orderId !== undefined && !isStr(orderId)) return malformed();
      const record = await this.resolveCode(presented);
      // The SAME uniform refusal the rider door gives, for the same reason: a
      // caller must not be able to tell « no such code » from « revoked ».
      if (record === null) return unauthorized();
      if (orderId === undefined) return Response.json({ ok: true, riderId: record.riderId });
      const course = this.courseDe(orderId.trim());
      const fournisseur = this.readinessFacts[orderId.trim()]?.supplierRef;
      const exclu = fournisseur !== undefined && Object.hasOwn(await this.exclusionsDe(record.riderId), fournisseur);
      // Founder choice 4: an order Shop+ cancelled after the seal is never
      // handed over and no door payment is asked; custody refuses both by
      // this name. Only on a live course: a closed one's drop is answered from
      // custody's record (his re-typed code after a lost answer), never refused.
      const annulee = course !== undefined && this.fundingFacts[orderId.trim()]?.status === 'cancelled';
      return Response.json({
        ok: true,
        riderId: record.riderId,
        courseAcceptee:
          course !== undefined && course.riderId === record.riderId && course.status === 'acknowledged' && !this.reprisesEnCours.has(course.assignmentId) &&
          // An article of the bag cancelled, or being cancelled, is not his to check or seal.
          !this.annulationsEnCours.has(orderId.trim()) && this.colisCourses[course.assignmentId]?.reglement[orderId.trim()] !== 'non_enlevee',
        // Founder choice 10: custody refuses the check and the seal by this
        // name. Said only when true: absent is « not on the list », as an
        // older logistics answers and as custody's stand-ins answer.
        ...(exclu ? { fournisseurExclu: true } : {}),
        // Said only when true, as above: an older logistics sends nothing.
        ...(annulee ? { commandeAnnulee: true } : {}),
      });
    }

    /**
     * ═══ COURSE-LIVRÉE — CUSTODY'S DROP CONFIRMATION FREES THE RIDER ═══
     *
     * Founder (2026-08-13): « once delivery and everything is confirmé … on
     * rider's sera app make it close nicely and return to the initial state
     * waiting for another order ». The app half already holds (it resets when
     * `/rider/moi` answers `assignment: null`); THIS is the service half: the
     * custody Worker's at-least-once outbox posts here from its
     * provider-truth `/delivery/drop` commit — the moment the custody domain
     * knows `custody.transferred_to_customer.v1` — and the course ends as the
     * NAMED SUCCESS `delivered` (SE-I10 bans generic FAILED terminals; a
     * named success is lawful).
     *
     * NEVER FROM A RIDER'S HAND: a carrier must never validate their own
     * delivery. The router opens `/produce/*` only under
     * `SERA_COURSE_LIVREE_SECRET` (custody's own key, its own door — the
     * `/verify/` discipline), and the rider road cannot reach it: a
     * `/rider/produce/...` path falls through the rider block's allowlist to
     * its 404.
     *
     * EVERY SETTLED CONDITION ANSWERS 200, BY NAME. The sender retries on
     * `!res.ok` for ever (bounded backoff, never gives up), so a permanent
     * condition returned as 4xx/5xx would be hammered until the end of time:
     * `livree` (the transition happened, lease released, rider free),
     * `deja_livree` (idempotent replay — the book's state answers), and
     * `aucune_course` (no active course for this order: never assigned,
     * returned to the queue, or taken back — nothing to close, and saying so
     * settles the wire honestly). Only a malformed body is a 400: that is a
     * producer bug, and a repeating refusal in both Workers' logs is the
     * eligibility wire's own taxonomy for it.
     */
    /**
     * Custody's two alerts arrive here, on custody's own key. A readable alert
     * is stored once and answered 200 — a resend is the same alert, 200
     * `duplicate` — so the sender can stop; an unreadable one is a producer
     * bug and the one 400. The first copy stands: a resend never moves `since`.
     * A file's damage named anew (another `detail`) is a new alert under the
     * same id: it replaces the first copy, open, even if the founder closed
     * that one — he closed what he read, not what the file says now.
     */
    if (request.method === 'POST' && pathname === '/produce/alerte') {
      const alerte = lireAlerte(await request.json().catch(() => null));
      if (alerte === null) return malformed();
      const key = `${ALERTE_PREFIX}${alerte.id}`;
      const deja = await this.state.storage.get<AlerteStockee>(key);
      if (deja !== undefined && deja.detail === alerte.detail) return Response.json({ ok: true, duplicate: true });
      const ligne = { ...alerte, recuAt: now } satisfies AlerteStockee;
      await this.state.storage.put(key, ligne);
      this.alertesStockeesOuvertes.set(key, ligne);
      if (VERROUS_ALERTE.includes(ligne.scenario)) this.verrousNommes.add(ligne.orderId);
      return Response.json({ ok: true, duplicate: false });
    }

    if (request.method === 'POST' && pathname === '/produce/course-livree') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (body === null || !isStr(body['command_id']) || !isStr(body['orderId']) || !isIso(body['at'])) {
        return malformed();
      }
      const rejoue = await this.closRejoue((body['orderId'] as string).trim(), 'livree');
      if (rejoue !== null) return rejoue;
      const reglement = await this.reglerColis((body['orderId'] as string).trim(), 'livree', body['at'] as string);
      if (reglement !== null) return reglement;
      const outcome = await this.dispatch.deliver((body['orderId'] as string).trim(), body['at'] as string);
      if (!outcome.ok) {
        return Response.json({ ok: true, status: 'aucune_course' });
      }
      // FLOTTE-1 — the delivery is counted the instant custody's wire closes
      // the course, on the moto the rider had; the redelivery counts nothing.
      if (!outcome.duplicate) {
        // In the save after the route, with the course's record: a refused save stores neither.
        await this.compterCourse({ orderId: outcome.assignment.orderId, riderId: outcome.assignment.riderId, kind: 'livree', at: body['at'] as string });
        this.archiverCourse(outcome.assignment, body['at'] as string);
      }
      return Response.json({
        ok: true,
        status: outcome.duplicate ? 'deja_livree' : 'livree',
        leaseReleased: outcome.leaseReleased,
        assignment: {
          assignmentId: outcome.assignment.assignmentId,
          taskId: outcome.assignment.taskId,
          orderId: outcome.assignment.orderId,
          riderId: outcome.assignment.riderId,
          status: outcome.assignment.status,
          deliveredAt: outcome.assignment.deliveredAt ?? null,
        },
      });
    }

    /**
     * RETOUR-VIVANT-1 — custody says the return OPENED (its own ledger's
     * word, over the same produce wire as course-livrée): mint the two
     * handover keys ONCE for the active course, show the rider's on his
     * session, and arm both on custody from the alarm. Every settled
     * condition answers 200 by name so the at-least-once sender can stop.
     * An order no course carries is not settled — the return would be lost
     * with no key minted — so it answers 409 `aucune_course`: custody keeps
     * its message and sends it again until a course carries the order. A
     * course already closed, or an order the desk retired (whole, or one
     * article alone), answers 200 as before: no course will carry it.
     */
    if (request.method === 'POST' && pathname === '/produce/retour-ouvert') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (body === null || !isStr(body['command_id']) || !isStr(body['orderId']) || !isIso(body['at'])) {
        return malformed();
      }
      const orderId = (body['orderId'] as string).trim();
      const active = this.courseDe(orderId);
      if (active === undefined) {
        if ((await this.archiveDe(orderId)) !== undefined) return Response.json({ ok: true, status: 'aucune_course' });
        if (this.retires[orderId] === true) return Response.json({ ok: true, status: 'aucune_course' });
        const retrait = (this.aEcrire[`${RETRAIT_COMMANDE_PREFIX}${orderId}`] as RetraitCommande | undefined) ?? (await this.state.storage.get<RetraitCommande>(`${RETRAIT_COMMANDE_PREFIX}${orderId}`));
        if (retrait?.entier === true) return Response.json({ ok: true, status: 'aucune_course' });
        return Response.json({ ok: false, reason: 'aucune_course' }, { status: 409 });
      }
      const ouvert = this.retours[active.assignmentId];
      if (ouvert !== undefined) {
        /**
         * COLIS-FOURNISSEUR-1 — ONE return bag per course. A second article
         * of the package refused at the same door joins the bag already
         * open: the same two keys, armed on its own custody file too (the
         * alarm arms every order not yet armed), handed over together.
         */
        const membres = ouvert.orderIds ?? [ouvert.orderId];
        if (membres.includes(orderId)) return Response.json({ ok: true, status: 'deja_ouvert' });
        if (ouvert.confirmeAt === undefined) {
          this.retours[active.assignmentId] = { ...ouvert, orderIds: [...membres, orderId], armPhase: 'pending' };
        } else {
          /**
           * SAC-RETOUR-1 — the supplier's confirmation covered the bag as it
           * stood (§6.5: custody moves only on HIS two-key handoff). An
           * article joining after it waits for his next one: a fresh seller
           * key nobody holds, armed again on every article's file (custody
           * replaces a key not yet used; an article already handed back keeps
           * its spent one), and the rider's session shows no seller key until
           * the supplier confirms again. His own key does not change.
           */
          let codeFournisseur = mintCodeRamassage();
          // The key his session already holds must never open the new round.
          while (codeFournisseur === ouvert.codeFournisseur) codeFournisseur = mintCodeRamassage();
          const { confirmeAt: _confirmationCouverte, ...sansConfirmation } = ouvert;
          this.retours[active.assignmentId] = {
            ...sansConfirmation,
            orderIds: [...membres, orderId],
            codeFournisseur,
            tourVendeur: (ouvert.tourVendeur ?? 0) + 1,
            armes: [],
            armPhase: 'pending',
          };
        }
        // The package's passage leaves the desk only once nothing of it is
        // left outside the bag (founder ruling 2026-12-01): until then the
        // founder still decides the rest.
        if (this.horsDuSac(active).length === 0) this.reschedules.forgetOrder(active.orderId);
        await this.state.storage.put(SNAP_RETOURS, this.retours);
        if (this.horsBalayage(await this.state.storage.getAlarm()) === null) {
          await this.state.storage.setAlarm(Date.now()).catch((e) => this.rearmeEchoue(e));
        }
        return Response.json({ ok: true, status: 'retour_complete' });
      }
      this.retours[active.assignmentId] = {
        orderId,
        orderIds: [orderId],
        codeRetour: mintCodeRamassage(),
        codeFournisseur: mintCodeRamassage(),
        ouvertAt: body['at'] as string,
        armPhase: 'pending',
        armAttempts: 0,
        armRest: 'none',
      };
      // REPROGRAMMATION-2 (verifier MINOR, closed): the package is going home
      // — a passage the founder might still fix over it leaves the desk; an
      // article of it still outside the bag keeps the package's passage for
      // the founder's decision (founder ruling 2026-12-01).
      if (this.horsDuSac(active).length === 0) this.reschedules.forgetOrder(active.orderId);
      await this.state.storage.put(SNAP_RETOURS, this.retours);
      if (this.horsBalayage(await this.state.storage.getAlarm()) === null) {
        await this.state.storage.setAlarm(Date.now()).catch((e) => this.rearmeEchoue(e));
      }
      return Response.json({ ok: true, status: 'retour_ouvert' });
    }

    /**
     * RETOUR-VIVANT-1 — custody says the two keys were CONSUMED and the
     * package is with its supplier: the course closes `returned`, the lease
     * releases, the rider walks free. `deliver`'s twin, same settled answers.
     */
    if (request.method === 'POST' && pathname === '/produce/course-retournee') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (body === null || !isStr(body['command_id']) || !isStr(body['orderId']) || !isIso(body['at'])) {
        return malformed();
      }
      const rejoue = await this.closRejoue((body['orderId'] as string).trim(), 'retournee');
      if (rejoue !== null) return rejoue;
      const reglement = await this.reglerColis((body['orderId'] as string).trim(), 'retournee', body['at'] as string);
      if (reglement !== null) return reglement;
      const outcome = await this.dispatch.returnToSupplier((body['orderId'] as string).trim(), body['at'] as string);
      if (!outcome.ok) {
        return Response.json({ ok: true, status: 'aucune_course' });
      }
      // FLOTTE-1 — a return is a closed course too, counted once against the
      // failed-delivery rate the §7.2 gate will read (SE7.3).
      if (!outcome.duplicate) {
        await this.compterCourse({ orderId: outcome.assignment.orderId, riderId: outcome.assignment.riderId, kind: 'retournee', at: body['at'] as string });
        this.archiverCourse(outcome.assignment, body['at'] as string);
      }
      await this.persist();
      return Response.json({
        ok: true,
        status: outcome.duplicate ? 'deja_retournee' : 'retournee',
        leaseReleased: outcome.leaseReleased,
        assignment: {
          assignmentId: outcome.assignment.assignmentId,
          taskId: outcome.assignment.taskId,
          orderId: outcome.assignment.orderId,
          riderId: outcome.assignment.riderId,
          status: outcome.assignment.status,
        },
      });
    }

    /**
     * REPROGRAMMATION-1 — the SEVENTH wire from custody: the §6.4 window
     * expired on a NON-escalating reason, the ladder proceeded to a canonical
     * `reschedule` DeliveryOutcome (attempt 2), the rider keeps the package
     * (§6.5). The outcome rests in the RescheduleBook until the founder fixes
     * the next passage on his console. Every settled condition answers 200 by
     * name so the at-least-once sender can stop; only a malformed or
     * non-canonical body is a 400 — a producer bug, and a repeating refusal
     * in both Workers' logs is the eligibility wire's own taxonomy for it.
     */
    if (request.method === 'POST' && pathname === '/produce/reprogrammation') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (body === null || !isStr(body['command_id']) || !isStr(body['orderId']) || !isIso(body['at'])) {
        return malformed();
      }
      const orderId = (body['orderId'] as string).trim();
      const outcome = body['outcome'];
      if (outcome === null || typeof outcome !== 'object' || (outcome as Record<string, unknown>)['orderId'] !== orderId) {
        return malformed();
      }
      const active = this.courseDe(orderId);
      if (active === undefined) return Response.json({ ok: true, status: 'aucune_course' });
      /**
       * COLIS-FOURNISSEUR-1 — a package is rescheduled as ONE course, on its
       * first order's word: the rider names the absence for every article,
       * every article's ledger records it, and the desk fixes ONE next
       * passage. The other articles' wires are settled by name, never
       * recorded as passages of their own to fix.
       */
      if (active.orderId !== orderId) {
        // Founder ruling 2026-12-01 — the passage stays the package's, on its
        // first order. When that first article can no longer give its own word
        // (in the return bag, or already settled) and none is open, the word of
        // an article still on the road records it under the first order. Its
        // outcome names the package's one task (every article's chain carries
        // it), so the task check below is the same.
        if (this.reschedules.openFor(active.orderId) !== undefined) {
          return Response.json({ ok: true, status: 'colis_suit_la_tete' });
        }
        // A word about a passage the course has already moved past: the first
        // article's word landed and the founder fixed the next passage, so
        // there is nothing left for this word to wait on.
        const tacheDuMot = (outcome as Record<string, unknown>)['taskId'];
        if (typeof tacheDuMot === 'string' && this.reschedules.priorTaskIdsOf(active.taskId).includes(tacheDuMot)) {
          return Response.json({ ok: true, status: 'colis_suit_la_tete' });
        }
        // The first article is still on the road in this book, with no word of
        // its own yet: refused by name, so custody sends this word again once
        // the first article's own news has landed — never dropped.
        if (this.horsDuSac(active).includes(active.orderId)) {
          return Response.json({ ok: false, reason: 'tete_en_route' }, { status: 409 });
        }
      }
      /**
       * VERIFIER MAJOR (closed) — THE OUTCOME MUST NAME THE LIVE COURSE'S
       * TASK. Custody's outcome names the chain's task (the first attempt);
       * once a follow-up consumed the reschedule the course names ITS task,
       * and a redelivery (custody is at-least-once: a lost 200 re-sends) or
       * a stale outcome against a recomposed course would re-record a row no
       * fix could ever clear — `prior_task_mismatch` for ever, the only
       * clearing door a retire of a LIVE course. Settled by name instead:
       * the sender stops, nothing is recorded.
       */
      /**
       * REPRENDRE-1 — A COURSE GIVEN AGAIN. After a take-back the order is
       * composed and given again under a new task, while custody's chain
       * keeps the task of its first attempt — and custody's outcome names
       * that one. On the course given again, before it has any reschedule of
       * its own (no follow-up behind it, none open), custody's word naming
       * the chain's first task IS about the live course: it is recorded under
       * the live course's task, so the founder's fix opens the follow-up from
       * the task the course carries. Once a follow-up exists, the same word
       * is a redelivery and is settled by name as above.
       */
      const tacheDite = (outcome as Record<string, unknown>)['taskId'];
      const tacheChaine = this.custodyOutbox[orderId]?.taskId;
      const redonnee =
        tacheChaine !== undefined &&
        tacheChaine !== active.taskId &&
        tacheDite === tacheChaine &&
        this.reschedules.priorTaskIdsOf(active.taskId).length === 0 &&
        this.reschedules.openFor(orderId) === undefined;
      if (tacheDite !== active.taskId && !redonnee) {
        return Response.json({ ok: true, status: 'tache_differente' });
      }
      if (this.reschedules.openFor(orderId) !== undefined) return Response.json({ ok: true, status: 'deja_enregistre' });
      const duColis = orderId === active.orderId ? outcome : { ...outcome, orderId: active.orderId };
      const recorded = this.reschedules.recordRescheduleOutcome(redonnee ? { ...duColis, taskId: active.taskId } : duColis);
      if (!recorded.ok) return Response.json({ ok: false, reason: recorded.reason }, { status: 400 });
      return Response.json({ ok: true, status: 'enregistre' });
    }

    /**
     * ═══ REPROGRAMMATION-1 — THE FOUNDER FIXES THE NEXT PASSAGE ═══
     *
     * Custody said « reschedule » and the rider still holds the package. This
     * door opens the WO-2.7 follow-up task — a NEW task id on the SAME order,
     * the buyer's next window as its window, the first attempt's location —
     * through the FULL intake gate again (funded per mode + ready + not
     * cancelled + not stale: a reschedule buys a new attempt, never a
     * bypass), closes the prior task lawfully, and moves the SAME live course
     * onto it (`LeasedDispatch.reprogrammer`: same assignment, same rider,
     * same anchored lease — never a second course for a package the rider
     * already carries, never an instant where he reads as free). The rider's
     * next `/rider/moi` carries the follow-up's window and `passage: 2`.
     *
     * Custody is untouched: the chain, the seal and the buyer's code are
     * exactly what they were, and the drop at the 2e passage is the ordinary
     * drop. The brief (voice note + proof photos) follows the course onto the
     * new task id so nothing the rider was shown disappears.
     *
     * Idempotent by COMMAND (a retried tap answers the follow-up it already
     * opened) and refuse-closed by STATE: no open reschedule → nothing to fix;
     * an unacknowledged course → not yet; a window already past → said so.
     */
    if (request.method === 'POST' && pathname === '/ops/reprogrammer') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      const fenetre = body?.['fenetre'] as Record<string, unknown> | undefined;
      if (
        body === null ||
        !isStr(body['command_id']) ||
        !isStr(body['orderId']) ||
        fenetre === null || typeof fenetre !== 'object' ||
        !isIso(fenetre['start']) || !isIso(fenetre['end'])
      ) {
        return malformed();
      }
      const commandId = (body['command_id'] as string).trim();
      const orderId = (body['orderId'] as string).trim();
      const start = fenetre['start'] as string;
      const end = fenetre['end'] as string;
      // THE REPLAY IS JUDGED FIRST (verifier MINOR, closed): a retried tap
      // whose window has meanwhile passed is still the fix it already made,
      // never a fresh refusal over a passage the rider is already reading.
      const replay =
        this.reprogrammations[commandId] ??
        (await this.archiveParPointeur(POINTEUR_REPROGRAMMATION, commandId))?.reprogrammations[commandId];
      if (replay !== undefined) {
        return Response.json({
          ok: true,
          duplicate: true,
          taskId: replay.taskId,
          priorTaskIds: this.reschedules.priorTaskIdsOf(replay.taskId),
          passage: this.reschedules.priorTaskIdsOf(replay.taskId).length + 1,
        });
      }
      if (Date.parse(start) >= Date.parse(end)) {
        return Response.json({ ok: false, reason: 'fenetre_invalide' }, { status: 400 });
      }
      if (Date.parse(end) <= Date.parse(now)) {
        return Response.json({ ok: false, reason: 'fenetre_passee' }, { status: 400 });
      }
      const active = this.courseDe(orderId);
      if (active === undefined) return Response.json({ ok: false, reason: 'no_active_course' }, { status: 409 });
      if (active.status !== 'acknowledged') return Response.json({ ok: false, reason: 'course_non_acceptee' }, { status: 409 });
      // Part of the package is already going home: the rest can only follow it.
      if (this.colisEnRetour(active)) return Response.json({ ok: false, reason: 'colis_en_retour' }, { status: 409 });
      // COLIS-FOURNISSEUR-1 — the passage is the package's, kept on its first order.
      const open = this.reschedules.openFor(active.orderId);
      if (open === undefined) return Response.json({ ok: false, reason: 'order_not_rescheduled' }, { status: 409 });
      const prior = this.queue.get(active.taskId);
      if (prior === undefined) return Response.json({ ok: false, reason: 'prior_task_missing' }, { status: 409 });
      // The follow-up: the prior attempt's canonical task, re-identified and
      // re-windowed — through the pinned canon, exactly as `/ops/task` composes.
      let newTask: unknown;
      try {
        newTask = DeliveryTaskSchema.parse({ ...prior.task, id: `task-${crypto.randomUUID()}`, window: { start, end }, status: 'ready' });
      } catch {
        return malformed();
      }
      const outcome = this.dispatch.reprogrammer({
        command_id: commandId,
        dispatcherId: OPS_ACTOR,
        assignmentId: active.assignmentId,
        priorTaskId: active.taskId,
        newTask,
        at: now,
      });
      if (!outcome.ok) {
        return Response.json({ ok: false, reason: outcome.reason, ...(outcome.detail !== undefined ? { detail: outcome.detail } : {}) }, { status: 409 });
      }
      const brief = this.briefs[active.taskId];
      if (brief !== undefined) this.briefs[outcome.taskId] = brief;
      this.reprogrammations[commandId] = { orderId: active.orderId, taskId: outcome.taskId };
      this.aEcrire[`${POINTEUR_REPROGRAMMATION}${commandId}`] = active.orderId;
      this.aEcrire[`${POINTEUR_TACHE}${outcome.taskId}`] = active.orderId;
      return Response.json({
        ok: true,
        duplicate: false,
        taskId: outcome.taskId,
        priorTaskIds: outcome.priorTaskIds,
        passage: outcome.priorTaskIds.length + 1,
        fenetre: { start, end },
      });
    }

    /**
     * The founder unlocks the buyer's code from his console, after five wrong
     * tries (founder ruling 2026-11-26): relayed to EVERY article of the live
     * course on custody's produce door, as the return decision is. Any
     * article's failure is the whole answer, by name — never « débloqué » —
     * and a retry under the same command id re-sends to every article: the
     * ones already unlocked replay their recorded answer.
     *
     * PORTE-TABLEAU-1 (founder's card 2026-12-02, « Lock it, you unlock ») —
     * an optional `lock` names custody's pickup check or return handover and
     * is relayed unchanged; absent, the buyer's code, with today's body. Any
     * other value is refused before the course is looked up or custody asked.
     */
    if (request.method === 'POST' && pathname === '/ops/remise/debloquer') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (body === null || !isStr(body['command_id']) || !isStr(body['orderId'])) return malformed();
      const lock = body['lock'];
      if (lock !== undefined && !(typeof lock === 'string' && Object.hasOwn(VERROUS_FICHIER, lock))) return malformed();
      const commandId = (body['command_id'] as string).trim();
      const active = this.courseDe((body['orderId'] as string).trim());
      if (active === undefined) return Response.json({ ok: false, reason: 'no_active_course' }, { status: 409 });
      const custody = this.env.CUSTODY;
      const key = this.env.SERA_PRODUCE_SECRET ?? '';
      if (custody === undefined || key === '') return Response.json({ ok: false, reason: 'custody_non_relie' }, { status: 503 });
      let debloque = false;
      for (const id of this.ordresDeCourse(active)) {
        let res: Response;
        try {
          res = await custody.fetch(new Request('https://custody/produce/drop-code/unlock', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
            body: JSON.stringify({ orderId: id, command_id: `debloque-${commandId}`, at: now, ...(lock !== undefined ? { lock } : {}) }),
            signal: AbortSignal.timeout(CUSTODY_READ_TIMEOUT_MS),
          }));
        } catch {
          return Response.json({ ok: false, reason: 'custody_unreachable' }, { status: 503 });
        }
        const answer = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        if (res.status >= 500) return Response.json({ ok: false, reason: 'custody_unreachable' }, { status: 503 });
        if (!res.ok) {
          return Response.json({ ok: false, reason: 'custody_refused', detail: typeof answer?.['reason'] === 'string' ? answer['reason'] : 'refused' }, { status: 409 });
        }
        if (answer?.['status'] === 'debloque') debloque = true;
      }
      return Response.json({ ok: true, status: debloque ? 'debloque' : 'pas_bloque' });
    }

    /**
     * ═══ A PARCEL LOST ON THE ROAD (founder ruling 2026-11-27, §6.5) ═══
     *
     * Only the founder, from his console, only while a courier holds every
     * article, final. `montants` names EVERY article of the live course once,
     * each with the amount he typed: Séra splits, adds and computes nothing.
     * Every article's custodian is read fresh FIRST, so a parcel that is not
     * wholly with the rider moves nothing; then each article's own file moves
     * to its lost custodian, files its claim and tells Shop+, and is settled
     * on the course the moment custody answers for it; only once all are
     * settled does the course close `lost` and the rider go free. A retry
     * under the same command id re-sends to every article not yet settled
     * (each replays); one already settled is not told twice.
     */
    if (request.method === 'POST' && pathname === '/ops/colis/perdu') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      const montants = body?.['montants'];
      if (
        body === null || !isStr(body['command_id']) || !isStr(body['orderId']) || !Array.isArray(montants) ||
        !montants.every((m) => m !== null && typeof m === 'object' && isStr((m as Record<string, unknown>)['orderId'])
          && Number.isSafeInteger((m as Record<string, unknown>)['amount']) && ((m as Record<string, unknown>)['amount'] as number) > 0)
      ) {
        return malformed();
      }
      const commandId = (body['command_id'] as string).trim();
      const orderId = (body['orderId'] as string).trim();
      const montantDe = new Map<string, number>();
      for (const m of montants as { orderId: string; amount: number }[]) montantDe.set(m.orderId.trim(), m.amount);
      const couvre = (ids: readonly string[]): boolean =>
        montantDe.size === montants.length && montantDe.size === ids.length && ids.every((id) => montantDe.has(id));
      const custody = this.env.CUSTODY;
      const key = this.env.SERA_PRODUCE_SECRET ?? '';
      const relayer = (id: string): Promise<Response> => custody!.fetch(new Request('https://custody/produce/colis/perdu', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ orderId: id, command_id: `perdu-${commandId}`, amount: montantDe.get(id), at: now }),
        signal: AbortSignal.timeout(CUSTODY_READ_TIMEOUT_MS),
      }));
      /**
       * Already closed lost: the archive is the answer. Each article's file is
       * still told again, best effort, so a lost-parcel message resting
       * unsent (its key was missing) wakes on the founder's retry; each file
       * answers `deja_declare` and files nothing.
       */
      const dejaDeclare = async (): Promise<Response | null> => {
        const closed = await this.archiveDeCourse(orderId);
        const perdue = closed?.assignments.find((a) => a.status === 'lost');
        if (closed === undefined || perdue === undefined) return null;
        // The articles this course declared lost (a course closed before
        // articles were settled one by one: all of them).
        const colisClos = closed.colisCourses[perdue.assignmentId];
        const tous = colisClos?.orderIds ?? [perdue.orderId];
        const declares = tous.filter((id) => colisClos?.reglement[id] === 'perdue');
        const membres = declares.length > 0 ? declares : tous;
        if (custody !== undefined && key !== '' && couvre(membres)) {
          for (const id of membres) {
            try {
              await (await relayer(id)).text();
            } catch (e) {
              // Best effort: the archive already says the course is lost.
              journalService(id).error('custody_relay_failed', { ...idJournal(id), error: nomErreur(e) });
            }
          }
        }
        return Response.json({ ok: true, status: 'deja_declare' });
      };
      const active = this.courseDe(orderId);
      if (active === undefined) {
        const deja = await dejaDeclare();
        if (deja !== null) return deja;
        /**
         * A parcel custody's last word places with a courier — or already
         * with Séra's loss — that no live course carries: a course the desk
         * took back or retired, or one an older build forgot, while the rider
         * still holds it (the manifest's course-less row). It is still on the
         * road (§6.5 « only while a courier is the current custodian »), so it
         * is declared here, for this one order: custody's word is read fresh
         * first, and silence moves nothing. Then the stored word follows
         * custody's, so his inventory empties.
         */
        const dernier = this.custodyFacts[orderId]?.custodian ?? null;
        if (dernier !== 'lost:sera' && !(dernier?.startsWith('courier:') ?? false)) {
          return Response.json({ ok: false, reason: 'no_active_course' }, { status: 409 });
        }
        if (!couvre([orderId])) return Response.json({ ok: false, reason: 'montants_incomplets' }, { status: 400 });
        if (custody === undefined || key === '') return Response.json({ ok: false, reason: 'custody_non_relie' }, { status: 503 });
        if ((await this.readCustodian(orderId, now)) === 'unknown') {
          return Response.json({ ok: false, reason: 'custody_unverifiable' }, { status: 503 });
        }
        const holder = this.custodyFacts[orderId]?.custodian ?? null;
        if (holder !== 'lost:sera' && !(holder?.startsWith('courier:') ?? false)) {
          return Response.json({ ok: false, reason: 'pas_chez_le_livreur' }, { status: 409 });
        }
        let res: Response;
        try {
          res = await relayer(orderId);
        } catch {
          return Response.json({ ok: false, reason: 'custody_unreachable' }, { status: 503 });
        }
        const answer = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        if (res.status >= 500) return Response.json({ ok: false, reason: 'custody_unreachable' }, { status: 503 });
        if (!res.ok) {
          if (answer?.['reason'] === 'custody_not_with_courier') return Response.json({ ok: false, reason: 'pas_chez_le_livreur' }, { status: 409 });
          return Response.json({ ok: false, reason: 'custody_refused', detail: typeof answer?.['reason'] === 'string' ? answer['reason'] : 'refused' }, { status: 409 });
        }
        await this.readCustodian(orderId, now);
        // Already lost by the word this book kept: a retry, told again (a resting message wakes) and changing nothing.
        return Response.json({ ok: true, status: dernier !== 'lost:sera' && answer?.['status'] === 'declare' ? 'declare' : 'deja_declare' });
      }
      /**
       * Founder ruling 2026-12-01 — what the rider still holds is declared,
       * article by article: one already delivered or handed back keeps its
       * road, and naming it is refused by its name. Every amount names an
       * article of the course, once; every article still held needs one.
       * An article already declared lost on this course is not asked again,
       * and a retry that still names it is not refused and not relayed twice.
       * An article this course already settled (delivered, back home, never
       * taken) is not open: naming it is refused by its name here, before
       * custody is asked anything — custody's word for it could be older
       * than the book's (a restored file), and must never turn it lost.
       */
      const articles = this.ordresDeCourse(active);
      const reglement = this.colisCourses[active.assignmentId]?.reglement ?? {};
      const ouverts = articles.filter((id) => reglement[id] === undefined);
      const nommes = [...montantDe.keys()];
      if (montantDe.size !== montants.length || nommes.length === 0 || !nommes.every((id) => articles.includes(id))) {
        return Response.json({ ok: false, reason: 'montants_incomplets' }, { status: 400 });
      }
      const regles = nommes.filter((id) => reglement[id] !== undefined && reglement[id] !== 'perdue');
      if (regles.length > 0) {
        return Response.json({ ok: false, reason: 'pas_chez_le_livreur', ...(articles.length > 1 ? { orderIds: regles } : {}) }, { status: 409 });
      }
      if (custody === undefined || key === '') return Response.json({ ok: false, reason: 'custody_non_relie' }, { status: 503 });
      const tenus: string[] = [];
      for (const id of ouverts) {
        if ((await this.readCustodian(id, now)) === 'unknown') {
          return Response.json({ ok: false, reason: 'custody_unreachable' }, { status: 503 });
        }
        const holder = this.custodyFacts[id]?.custodian ?? null;
        if (holder === 'lost:sera' || (holder?.startsWith('courier:') ?? false)) tenus.push(id);
      }
      const pasTenus = nommes.filter((id) => reglement[id] !== 'perdue' && !tenus.includes(id));
      if (pasTenus.length > 0) {
        await this.state.storage.put(SNAP_CUSTODY_FACTS, this.custodyFacts);
        // A package names the article; a course of one order keeps its answer.
        return Response.json({ ok: false, reason: 'pas_chez_le_livreur', ...(articles.length > 1 ? { orderIds: pasTenus } : {}) }, { status: 409 });
      }
      if (!tenus.every((id) => montantDe.has(id))) {
        return Response.json({ ok: false, reason: 'montants_incomplets' }, { status: 400 });
      }
      /**
       * §6.5 « The course closes, and the rider is freed, once every article
       * it carries is delivered, back home or declared lost. » An article's
       * own closing message can land while custody answers for another, so
       * the package may be settled when an answer below stops this loop
       * early: it closes then, by the final close's own rule, before that
       * answer goes out — never left open with nothing left to end it.
       */
      const fermerSiRegle = async (): Promise<void> => {
        const regle = this.colisCourses[active.assignmentId];
        if (regle === undefined || this.courseDe(orderId)?.assignmentId !== active.assignmentId || !colisRegle(regle.orderIds, regle.reglement)) return;
        const outcome = await this.fermerColis(active.orderId, regle, now);
        if (outcome.ok && !outcome.duplicate) this.archiverCourse(outcome.assignment, now);
        await this.persist();
      };
      let declare = false;
      for (const id of tenus) {
        let res: Response;
        try {
          res = await relayer(id);
        } catch {
          await fermerSiRegle();
          return Response.json({ ok: false, reason: 'custody_unreachable' }, { status: 503 });
        }
        const answer = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        if (res.status >= 500) {
          await fermerSiRegle();
          return Response.json({ ok: false, reason: 'custody_unreachable' }, { status: 503 });
        }
        if (!res.ok) {
          await fermerSiRegle();
          if (answer?.['reason'] === 'custody_not_with_courier') {
            return Response.json({ ok: false, reason: 'pas_chez_le_livreur', ...(articles.length > 1 ? { orderIds: [id] } : {}) }, { status: 409 });
          }
          return Response.json({ ok: false, reason: 'custody_refused', detail: typeof answer?.['reason'] === 'string' ? answer['reason'] : 'refused' }, { status: 409 });
        }
        if (answer?.['status'] === 'declare') declare = true;
        // Settled on the course at once: a later article's failure must not
        // leave this one lost at custody and still owed on the board.
        const colisEnCours = this.colisCourses[active.assignmentId];
        if (colisEnCours !== undefined && colisEnCours.reglement[id] !== 'perdue') {
          colisEnCours.reglement[id] = 'perdue';
          await this.state.storage.put(SNAP_COLIS_COURSES, this.colisCourses);
        }
      }
      // The course closed while custody answered — by the same declaration
      // arriving twice, or otherwise: nothing is written over it.
      if (this.courseDe(orderId)?.assignmentId !== active.assignmentId) {
        if (this.book.get(active.assignmentId)?.status === 'lost') return Response.json({ ok: true, status: 'deja_declare' });
        return (await dejaDeclare()) ?? Response.json({ ok: false, reason: 'no_active_course' }, { status: 409 });
      }
      // A package closes only once every article is settled; an article of it
      // still on the road keeps the course open.
      const colis = this.colisCourses[active.assignmentId];
      if (colis !== undefined) {
        if (!colisRegle(colis.orderIds, colis.reglement)) {
          await this.persist();
          return Response.json({ ok: true, status: declare ? 'declare' : 'deja_declare' });
        }
      }
      const outcome = await this.dispatch.declareLost(active.orderId, now);
      if (outcome.ok && !outcome.duplicate) this.archiverCourse(outcome.assignment, now);
      await this.persist();
      return Response.json({ ok: true, status: declare ? 'declare' : 'deja_declare' });
    }

    /**
     * ═══ REPROGRAMMATION-2 — THE DISPATCHER SENDS A RESCHEDULED COURSE HOME ═══
     *
     * §6.5: « dispatcher applies retry / reschedule / return ». The buyer was
     * absent again at the 2e passage, or the founder will not plan another
     * trip: his console act arrives here on his ops key and is RELAYED to
     * custody's produce door (`/return/apply`) on this object's own key —
     * custody records the decision on the ladder (fee NOT retained: an
     * absence is not a refusal), and ONLY then does this book remember it.
     * The rider's next `/rider/moi` carries `retourDecideAt`, his phone turns
     * to the return road, and everything from there is RETOUR-VIVANT-1's:
     * the seal, the two keys, custody courier → seller on the ledger's word.
     *
     * A cancelled order's sealed parcel goes home on its own road (below,
     * `/return/annulee`): no refusal, no outcome, no fee.
     *
     * Refuse-closed by state: no live acknowledged course; a course custody
     * never rescheduled (no open reschedule, first passage) — custody would
     * refuse `no_reschedule_to_return` anyway, said here first in the
     * founder's words; custody unreachable is a 503 said as such, never a
     * silent « done ». Idempotent by state (`deja_decide`), and custody
     * replays the relayed command by id if this book's write was lost.
     */
    if (request.method === 'POST' && pathname === '/ops/retour/decider') {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (body === null || !isStr(body['command_id']) || !isStr(body['orderId'])) return malformed();
      const commandId = (body['command_id'] as string).trim();
      const active = this.courseDe((body['orderId'] as string).trim());
      if (active === undefined) return Response.json({ ok: false, reason: 'no_active_course' }, { status: 409 });
      if (active.status !== 'acknowledged') return Response.json({ ok: false, reason: 'course_non_acceptee' }, { status: 409 });
      // COLIS-FOURNISSEUR-1 — the decision is the package's: every article
      // goes home, each on its own ledger (below), the passage kept on the first.
      const orderId = active.orderId;
      const decided = this.retourDecide[active.assignmentId];
      if (decided !== undefined) return Response.json({ ok: true, status: 'deja_decide', decideAt: decided.decideAt });
      const enColis = this.ordresDeCourse(active).length > 1;
      // The rider already opened the return (a valid refusal at the door):
      // the package is on its way home without the founder's word — said by
      // name, never relayed to a custody that would refuse `return_in_progress`.
      // A package with an article still outside the bag is decided below.
      if (this.retours[active.assignmentId] !== undefined && (!enColis || this.horsDuSac(active).length === 0)) {
        return Response.json({ ok: false, reason: 'retour_deja_ouvert' }, { status: 409 });
      }
      /**
       * Founder choice 4 (card 2026-12-08) — « Renvoyer au vendeur » takes
       * home the sealed parcel of an order Shop+ cancelled. Only when EVERY
       * article the rider still carries undecided is cancelled: each goes to
       * custody's `/return/annulee`, which opens its return with no refusal,
       * no outcome and no fee (the cancel already settled the money), and
       * moves nothing — the parcel is the rider's until the two keys at the
       * stall. A bag with one live article keeps the answers below; so does a
       * course already on the desk for a missed delivery (her refusal is on
       * the ledger, and the return goes on that road as before).
       */
      const passage = this.reschedules.priorTaskIdsOf(active.taskId).length + 1;
      const reprogrammee = passage >= 2 || this.reschedules.openFor(orderId) !== undefined;
      const enRoute = this.horsDuSac(active);
      if (!reprogrammee && enRoute.length > 0 && enRoute.every((id) => this.fundingFacts[id]?.status === 'cancelled')) {
        const custodyRetour = this.env.CUSTODY;
        const cleRetour = this.env.SERA_PRODUCE_SECRET ?? '';
        if (custodyRetour === undefined || cleRetour === '') return Response.json({ ok: false, reason: 'custody_non_relie' }, { status: 503 });
        const reglement = this.colisCourses[active.assignmentId]?.reglement ?? {};
        const termines: { orderId: string; fin: Reglement | 'en_retour' }[] = this.ordresDeCourse(active)
          .filter((id) => !enRoute.includes(id))
          .map((id) => ({ orderId: id, fin: reglement[id] ?? 'en_retour' }));
        const renvoyes: string[] = [];
        // The first order's ledger last, as the rescheduled road does.
        for (const id of [...enRoute.filter((o) => o !== orderId), ...enRoute.filter((o) => o === orderId)]) {
          let res: Response;
          try {
            res = await custodyRetour.fetch(new Request('https://custody/produce/return/annulee', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cleRetour}` },
              body: JSON.stringify({ orderId: id, command_id: `retour-decide-${commandId}`, at: now }),
              signal: AbortSignal.timeout(CUSTODY_READ_TIMEOUT_MS),
            }));
          } catch {
            return Response.json({ ok: false, reason: 'custody_unreachable' }, { status: 503 });
          }
          const reponse = (await res.json().catch(() => null)) as Record<string, unknown> | null;
          if (res.status >= 500) return Response.json({ ok: false, reason: 'custody_unreachable' }, { status: 503 });
          if (res.ok) {
            renvoyes.push(id);
          } else if (enColis && reponse?.['reason'] === 'return_in_progress') {
            termines.push({ orderId: id, fin: 'en_retour' });
          } else if (enColis && reponse?.['reason'] === 'order_already_delivered') {
            termines.push({ orderId: id, fin: 'livree' });
          } else if (enColis && reponse?.['reason'] === 'colis_declare_perdu') {
            // An article custody holds as lost has ended, as on the rescheduled road.
            termines.push({ orderId: id, fin: 'perdue' });
          } else {
            return Response.json({ ok: false, reason: 'custody_refused', detail: typeof reponse?.['reason'] === 'string' ? reponse['reason'] : 'refused' }, { status: 409 });
          }
        }
        if (renvoyes.length === 0) return Response.json({ ok: false, reason: 'retour_deja_ouvert' }, { status: 409 });
        if (this.courseDe(orderId)?.assignmentId !== active.assignmentId) {
          return Response.json({ ok: false, reason: 'no_active_course' }, { status: 409 });
        }
        this.retourDecide[active.assignmentId] = { orderId, decideAt: now };
        this.reschedules.forgetOrder(orderId);
        if (!enColis) return Response.json({ ok: true, status: 'retour_decide', decideAt: now, outcome: null });
        const ordre = this.ordresDeCourse(active);
        return Response.json({
          ok: true,
          status: 'retour_decide',
          decideAt: now,
          outcome: null,
          renvoyes: ordre.filter((id) => renvoyes.includes(id)),
          termines: ordre.flatMap((id) => termines.filter((t) => t.orderId === id)),
        });
      }
      if (!reprogrammee) return Response.json({ ok: false, reason: 'course_non_reprogrammee' }, { status: 409 });
      const custody = this.env.CUSTODY;
      const key = this.env.SERA_PRODUCE_SECRET ?? '';
      if (custody === undefined || key === '') return Response.json({ ok: false, reason: 'custody_non_relie' }, { status: 503 });
      if (enColis) {
        /**
         * Founder ruling 2026-12-01 — « Articles already delivered or already
         * going home keep their road. The rest go home. » An article this book
         * already knows ended, or custody now places with the buyer, the
         * supplier or as lost, is reported and never asked; the others are
         * decided each on its own ledger. Custody's word that one has meanwhile
         * ended counts as ended; any other refusal decides nothing here.
         */
        const termines: { orderId: string; fin: Reglement | 'en_retour' }[] = [];
        const aDecider: string[] = [];
        const reglement = this.colisCourses[active.assignmentId]?.reglement ?? {};
        const horsDuSac = this.horsDuSac(active);
        for (const id of this.ordresDeCourse(active)) {
          const regle = reglement[id];
          if (regle !== undefined) {
            termines.push({ orderId: id, fin: regle });
            continue;
          }
          if (!horsDuSac.includes(id)) {
            termines.push({ orderId: id, fin: 'en_retour' });
            continue;
          }
          if ((await this.readCustodian(id, now)) === 'unknown') return Response.json({ ok: false, reason: 'custody_unreachable' }, { status: 503 });
          const holder = this.custodyFacts[id]?.custodian ?? null;
          const fin = holder === 'customer' ? 'livree' : holder?.startsWith('seller:') === true ? 'retournee' : holder === 'lost:sera' ? 'perdue' : null;
          if (fin === null) aDecider.push(id);
          else termines.push({ orderId: id, fin });
        }
        const renvoyes: string[] = [];
        let answer: Record<string, unknown> | null = null;
        // The first order's ledger last, as for the whole package before.
        for (const id of [...aDecider.filter((o) => o !== orderId), ...aDecider.filter((o) => o === orderId)]) {
          let res: Response;
          try {
            res = await custody.fetch(new Request('https://custody/produce/return/apply', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
              body: JSON.stringify({ orderId: id, command_id: `retour-decide-${commandId}`, at: now }),
              signal: AbortSignal.timeout(CUSTODY_READ_TIMEOUT_MS),
            }));
          } catch {
            return Response.json({ ok: false, reason: 'custody_unreachable' }, { status: 503 });
          }
          const reponse = (await res.json().catch(() => null)) as Record<string, unknown> | null;
          if (res.status >= 500) return Response.json({ ok: false, reason: 'custody_unreachable' }, { status: 503 });
          if (res.ok) {
            renvoyes.push(id);
            answer = reponse;
          } else if (reponse?.['reason'] === 'return_in_progress') {
            termines.push({ orderId: id, fin: 'en_retour' });
          } else if (reponse?.['reason'] === 'order_already_delivered') {
            termines.push({ orderId: id, fin: 'livree' });
          } else {
            return Response.json({ ok: false, reason: 'custody_refused', detail: typeof reponse?.['reason'] === 'string' ? reponse['reason'] : 'refused' }, { status: 409 });
          }
        }
        if (renvoyes.length === 0) return Response.json({ ok: false, reason: 'retour_deja_ouvert' }, { status: 409 });
        if (this.courseDe(orderId)?.assignmentId !== active.assignmentId) {
          return Response.json({ ok: false, reason: 'no_active_course' }, { status: 409 });
        }
        this.retourDecide[active.assignmentId] = { orderId, decideAt: now };
        this.reschedules.forgetOrder(orderId);
        const ordre = this.ordresDeCourse(active);
        return Response.json({
          ok: true,
          status: 'retour_decide',
          decideAt: now,
          outcome: answer?.['outcome'] ?? null,
          renvoyes: ordre.filter((id) => renvoyes.includes(id)),
          termines: ordre.flatMap((id) => termines.filter((t) => t.orderId === id)),
        });
      }
      /**
       * COLIS-FOURNISSEUR-1 — relayed to EVERY article's ledger, one after the
       * other, the first order's last; this book remembers the decision only
       * once all of them accepted. A retry after a partial answer is safe:
       * each ledger replays the same command id's recorded answer.
       */
      let answer: Record<string, unknown> | null = null;
      for (const id of [...this.ordresDeCourse(active).slice(1), orderId]) {
        let res: Response;
        try {
          res = await custody.fetch(new Request('https://custody/produce/return/apply', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
            body: JSON.stringify({ orderId: id, command_id: `retour-decide-${commandId}`, at: now }),
            signal: AbortSignal.timeout(CUSTODY_READ_TIMEOUT_MS),
          }));
        } catch {
          return Response.json({ ok: false, reason: 'custody_unreachable' }, { status: 503 });
        }
        answer = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        if (res.status >= 500) return Response.json({ ok: false, reason: 'custody_unreachable' }, { status: 503 });
        if (!res.ok) {
          return Response.json({ ok: false, reason: 'custody_refused', detail: typeof answer?.['reason'] === 'string' ? answer['reason'] : 'refused' }, { status: 409 });
        }
      }
      // The course closed and moved while custody answered (a drop is still
      // accepted after a return the founder applied): nothing is written over it.
      if (this.courseDe(orderId)?.assignmentId !== active.assignmentId) {
        return Response.json({ ok: false, reason: 'no_active_course' }, { status: 409 });
      }
      this.retourDecide[active.assignmentId] = { orderId, decideAt: now };
      // The passage the founder might still have fixed is off the desk: the
      // package is going home.
      this.reschedules.forgetOrder(orderId);
      return Response.json({ ok: true, status: 'retour_decide', decideAt: now, outcome: answer?.['outcome'] ?? null });
    }

    /**
     * ── The SOS door for a phone with no code (founder ruling, 2026-11-30) ──
     * « It leaves the phone with no name. » A rider in danger must not have
     * to sign in first, and the code lives only in the app's memory. No key,
     * so it reaches the SOS book and nothing else: no rider, no course, no
     * custody. The book applies the two limits; the phone is told only that
     * it arrived, or `complet` when twenty alerts with no name are open.
     */
    if (request.method === 'POST' && pathname === '/sos/inconnu') {
      const incident = unnamedFromBody(await request.json().catch(() => null), now);
      if (incident === null) return malformed();
      // The caller as Cloudflare names it, IPv6 by its /48 (`limite.ts`).
      const outcome = await raiseUnnamed(this.sosStore, incident, cleAppelant(request));
      if (!outcome.ok) return Response.json(outcome, { status: 429 });
      return Response.json({ ok: true, duplicate: outcome.duplicate });
    }

    // ── Rider door (personal code — resolved HERE, hashes live with the book) ──
    if (pathname.startsWith('/rider/')) {
      const header = request.headers.get('Authorization') ?? '';
      const presented = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
      const codeRecord = await this.resolveCode(presented);
      if (codeRecord === null) return unauthorized();
      const riderId = codeRecord.riderId;

      if (request.method === 'GET' && pathname === '/rider/moi') {
        // The lazy sweep (see /ops/board): a rider polling their session must
        // never be shown a course whose lease already died.
        if ((await this.balayer(now)).requeued.length > 0) await this.persist();
        // His course's road into custody, brought forward at the pace if it
        // rests on a long backoff: the code he will present at the stall.
        const course = this.book
          .snapshot()
          .assignments.map(([, r]) => r)
          .find((r) => r.riderId === riderId && ACTIVE_ASSIGNMENT_STATUSES.includes(r.status));
        if (course !== undefined) await this.reveillerProduce(this.ordresDeCourse(course));
        // MANIFESTE-1 — custody's word on his package, fresh for this read
        // (one bounded call per live course; the pilot has one).
        await this.refreshCustody(riderId, now);
        await this.state.storage.put(SNAP_CUSTODY_FACTS, this.custodyFacts);
        // …and a pending exception the fresh word no longer covers is dropped
        // here, on his own read — never a standing permission.
        if (this.pruneFinDeService(riderId)) await this.state.storage.put(SNAP_FIN_DE_SERVICE, this.finDeService);
        // Never kept by the phone: his accepted course carries her place and voice note.
        return Response.json({ ok: true, rider: this.riderView(riderId) }, { headers: { 'Cache-Control': 'private, no-store' } });
      }
      /**
       * The buyer's voice note, for HER accepted rider only (Séra Build Spec
       * §1: courier access to her location is just-in-time, task-scoped,
       * expiring). Nothing in the request names the note: it is the brief of
       * HIS course while that course is accepted. Every other case — no
       * course, offered or pending offline, no note, the course ended, the
       * media door not holding it — is the one uniform 404, so his code learns
       * nothing about any other course. A media door that cannot be reached,
       * fails, or has not started answering within 30 s is 502
       * media_indisponible: it says nothing about any course either.
       * Never cached: it is her voice.
       */
      if (request.method === 'GET' && pathname === '/rider/repere-audio') {
        const absent = Response.json({ ok: false, reason: 'not_found' }, { status: 404 });
        const course = this.book
          .snapshot()
          .assignments.map(([, r]) => r)
          .find((r) => r.riderId === riderId && ACTIVE_ASSIGNMENT_STATUSES.includes(r.status));
        const ref = course?.status === 'acknowledged' ? this.briefs[course.taskId]?.repereAudioRef : undefined;
        const media = this.env.MEDIA_AUDIO;
        if (ref === undefined || !isMediaRef(ref) || media === undefined) return absent;
        // A media door that is down, silent or failing is not « no note »: the
        // phone says « écoute impossible » either way, but the ops log and the
        // status tell the two apart.
        const indisponible = Response.json({ ok: false, reason: 'media_indisponible' }, { status: 502 });
        const range = request.headers.get('Range');
        // Aborted past the bound, and the bound cleared at the answer's first
        // byte, so a long note is never cut (AbortSignal.timeout would cut it).
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), MEDIA_AUDIO_MS);
        let answer: Response;
        try {
          answer = await media.fetch(new Request(`https://media/${ref}`, { method: 'GET', headers: range === null ? {} : { Range: range }, signal: ctl.signal }));
        } catch (e) {
          journalService().warn('media_read_failed', { error: nomErreur(e) });
          return indisponible;
        } finally {
          clearTimeout(timer);
        }
        if (answer.status === 404) return absent;
        if (answer.status !== 200 && answer.status !== 206 && answer.status !== 416) {
          journalService().warn('media_read_failed', { status: answer.status });
          return indisponible;
        }
        const headers = new Headers({ 'Cache-Control': 'private, no-store' });
        for (const name of ['Content-Type', 'Content-Range', 'Accept-Ranges']) {
          const value = answer.headers.get(name);
          if (value !== null) headers.set(name, value);
        }
        return new Response(answer.body, { status: answer.status, headers });
      }
      /**
       * His photo (founder, 2026-12-21, « Yes, in this batch »): the Worker
       * asks here, with no body, only whether this code is a rider's — the
       * uniform 401 above, or this go-ahead. The bytes never come here: the
       * Worker holds them and relays them to the media Worker (index.ts).
       */
      if (request.method === 'POST' && pathname === '/rider/photo') {
        this.inchanges.add(request);
        return Response.json({ ok: true });
      }
      /**
       * ⚠ SE-LIVE-4d — THE SOS WIRE (founder order, 2026-08-07). Until this
       * route existed the rider app's SOS reached NOTHING: the raise went to
       * the app's own demo store and the screen said « Alerte envoyée ». This
       * is where it actually arrives.
       *
       * THE RIDER IS THE ONE WHO RAISES, and their own code is what proves it
       * — `riderId` comes from `resolveCode` above, never from the body, so an
       * alert can never be filed under someone else's name. The app's minted
       * `command_id` makes one press one incident however many times the
       * outbox retries it.
       *
       * NO SHIFT CHECK, DELIBERATELY. A rider in danger off-shift is still a
       * rider in danger. `onShift` is recorded as context for the dispatcher,
       * never as a condition of being heard.
       */
      if (request.method === 'POST' && pathname === '/rider/sos') {
        const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
        const incident = raiseFromBody({ ...(body ?? {}), riderId }, now);
        if (incident === null) return malformed();
        const outcome = await sosRaise(this.sosStore, incident);
        if (!outcome.ok) return malformed();
        // The rider is told it ARRIVED — which is now a true statement — and
        // nothing more. Whether anyone has answered is `state`, not a promise.
        // A replayed command_id may name an alert raised with no name: its
        // phone id stays in the book, never in an answer.
        return Response.json({
          ok: true,
          duplicate: outcome.duplicate,
          incident: opsView(outcome.incident),
          event: SOS_EVENT_CREATED,
        });
      }
      if (request.method === 'POST' && pathname === '/rider/ack-privacy') {
        this.registry.acknowledgePrivacyNotice(riderId, PRIVACY_NOTICE_VERSION, now);
        return Response.json({ ok: true, noticeVersion: PRIVACY_NOTICE_VERSION });
      }
      if (request.method === 'POST' && pathname === '/rider/shift/start') {
        // A command that REACHED this object is server-confirmed by
        // definition; the offline outbox queues on the phone, never here.
        const outcome = this.registry.startShift(riderId, now, 'server_confirmed');
        if (outcome.ok) {
          // FLOTTE-1 — the shift record opens on the moto he holds.
          const ouvert = await this.quartOuvert(riderId);
          const neuf = openShift(this.vueFlotte({ shifts: ouvert }), riderId, now, () => `shift-${crypto.randomUUID()}`).shifts[ouvert.length];
          if (neuf !== undefined) {
            const rang = this.flotte.compteurs.quarts;
            this.aEcrire[cleQuart(rang)] = neuf;
            this.flotte = { ...this.flotte, ouverts: { ...this.flotte.ouverts, [riderId]: rang }, compteurs: { ...this.flotte.compteurs, quarts: rang + 1 } };
          }
          await this.persist();
        }
        return this.shiftResponse(outcome);
      }
      if (request.method === 'POST' && pathname === '/rider/shift/end') {
        /**
         * ═══ SE3.2 ON THE LIVE ROAD (MANIFESTE-1) — THE SEAM ASKS THE LEDGER ═══
         *
         * Until this build the declaration was honestly empty (« custody is
         * not live yet »); custody has been live since SE-LIVE-4b and the door
         * kept passing `[]`, so a carrying rider could end her shift. Now the
         * held packages are custody's OWN word, read fresh for every course
         * the manifest lists — never a caller's claim, never a task status.
         * Silence FAILS CLOSED: a shift does not end on a guess about a
         * package (« package never unowned »). The registry's law then rules:
         * holding ⇒ refused `custody_would_be_orphaned` unless the dispatcher's
         * exception covers every held package; the exception is consumed by
         * the end it authorized and logged on the registry as audit evidence.
         */
        const allKnown = await this.refreshCustody(riderId, now);
        const held = this.manifestFor(riderId).custodyInventory;
        if (!allKnown) {
          await this.state.storage.put(SNAP_CUSTODY_FACTS, this.custodyFacts);
          return Response.json({ ok: false, reason: 'custody_unverifiable' }, { status: 503 });
        }
        /**
         * A course still in his hand with an article custody never began on —
         * offered, or accepted and not yet picked up, or a package with one
         * article still at the stall — keeps him on shift (SE1, SE2.3: an
         * accepted course has no sweep to give it back; SE3: a package is one
         * job). Custody began only where an order's custodian is a courier or
         * the customer: a begin custody refused still writes the seller as
         * holder, so the seller alone proves nothing. An article the course
         * already settled needs no custody word. A course custody began on
         * for every article goes to the held-package law below, unchanged —
         * so a drop whose closing message is still on its way does not keep
         * him on shift.
         */
        const enMain = this.book
          .snapshot()
          .assignments.map(([, r]) => r)
          .find((r) => r.riderId === riderId && ACTIVE_ASSIGNMENT_STATUSES.includes(r.status));
        if (enMain !== undefined && !this.custodieCommencee(enMain)) {
          return Response.json({ ok: false, reason: 'course_en_cours' }, { status: 409 });
        }
        const exception = this.finDeServiceCouvre(riderId, held);
        const outcome = this.registry.endShift(riderId, now, 'server_confirmed', {
          heldPackageIds: held,
          ...(exception === undefined ? {} : { exception: { dispatcherAckId: exception.dispatcherAckId, nextOwner: exception.nextOwner } }),
        });
        // Consumed by ANY end that succeeded — used (logged on the registry),
        // or moot (nothing carried any more): a row never outlives the shift.
        if (outcome.ok) delete this.finDeService[riderId];
        // FLOTTE-1 — the shift record closes with the registry's word.
        const rang = this.flotte.ouverts[riderId];
        if (outcome.ok && rang !== undefined) {
          const ouvert = await this.quartOuvert(riderId);
          this.aEcrire[cleQuart(rang)] = closeShift(this.vueFlotte({ shifts: ouvert }), riderId, now).shifts[0];
          const { [riderId]: _ferme, ...ouverts } = this.flotte.ouverts;
          this.flotte = { ...this.flotte, ouverts };
        }
        await this.persist();
        return this.shiftResponse(outcome);
      }
      if (request.method === 'POST' && (pathname === '/rider/assignment/ack' || pathname === '/rider/assignment/decline')) {
        const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
        if (body === null || !isStr(body['assignmentId'])) return malformed();
        const assignmentId = (body['assignmentId'] as string).trim();
        const assignment = this.book.get(assignmentId);
        if (assignment === undefined) {
          // A closed course's assignment answers as it did before it moved:
          // its own rider hears « not active », never « unknown ».
          const ferme = (await this.archiveParPointeur(POINTEUR_AFFECTATION, assignmentId))?.assignments.find((a) => a.assignmentId === assignmentId);
          if (ferme !== undefined && ferme.riderId === riderId) {
            return Response.json(
              pathname === '/rider/assignment/ack'
                ? { ok: false, reason: 'not_active', anchored: false }
                : { ok: false, reason: 'not_active', leaseReleased: false },
              { status: 409 },
            );
          }
        }
        // Ownership: a rider acts only on THEIR assignment. Foreign and
        // unknown ids are the SAME answer — no oracle.
        if (assignment === undefined || assignment.riderId !== riderId) {
          return Response.json({ ok: false, reason: 'unknown_assignment' }, { status: 404 });
        }
        if (pathname === '/rider/assignment/ack') {
          // A repeated accept (the first answer lost on the road) is the same
          // acceptance: answered as such, and the lease is not anchored twice.
          if (assignment.status === 'acknowledged') {
            const lease = this.leaseState.leases.find((l) => l.taskId === assignment.lease.taskId && l.status === 'active');
            return Response.json({ ok: true, status: 'acknowledged', pending: false, anchored: lease?.anchoredAt !== undefined, duplicate: true });
          }
          // SE1 « certified + on-shift + server-confirmed before assignable »:
          // a rider the founder un-certified after the offer does not accept
          // it, by the assign door's own name. The offer stays unanswered and
          // goes back to the queue by its own lease, as every unanswered one does.
          if (this.registry.rider(riderId)?.certified !== true) {
            return Response.json({ ok: false, reason: 'rider_not_assignable' }, { status: 409 });
          }
          const outcome = await this.dispatch.acknowledge(assignmentId, 'server_confirmed', now);
          if (!outcome.ok) return Response.json(outcome, { status: 409 });
          return Response.json(outcome);
        }
        const outcome = await this.dispatch.decline(assignmentId, 'server_confirmed', now);
        if (!outcome.ok) return Response.json(outcome, { status: 409 });
        if (!outcome.pending && this.desarmer(assignment)) await this.state.storage.setAlarm(Date.now()).catch((e) => this.rearmeEchoue(e));
        // A cancelled order's offer declined has nothing left to wait for.
        if (!outcome.pending) await this.finirAnnulee(assignment.orderId, now);
        return Response.json(outcome);
      }
      return Response.json({ ok: false, reason: 'not_found' }, { status: 404 });
    }

    return Response.json({ ok: false, reason: 'not_found' }, { status: 404 });
  }

  /**
   * SE-LIVE-4d — the SOS book's storage, bound to this object. One durable
   * row per incident, keyed by the app's minted `command_id`, so a retry finds
   * the incident it already opened instead of opening another.
   */
  private get sosStore(): SosStore {
    return {
      get: (key) => this.state.storage.get<SosIncident>(key),
      put: async (key, value) => {
        await this.state.storage.put(key, value);
        if (value.state === 'open') this.sosOuverts.set(value.commandId, value);
        else this.sosOuverts.delete(value.commandId);
      },
      list: async () => {
        const rows = await this.state.storage.list<SosIncident>({ prefix: SOS_PREFIX });
        return [...rows.values()];
      },
      listOpen: async () => [...this.sosOuverts.values()],
      adresses: {
        get: (key) => this.state.storage.get<readonly string[]>(key),
        put: async (key, ids) => {
          await this.state.storage.put(key, ids);
        },
        delete: async (key) => {
          await this.state.storage.delete(key);
        },
        list: async () => new Map((await this.state.storage.list<readonly string[]>({ prefix: SOS_ADRESSE_PREFIX })).entries()),
      },
    };
  }

  /** Hash the presented code and look it up — a miss, a non-string, and a
   *  revoked code are all the SAME null (one uniform 401), never an oracle. */
  private async resolveCode(presented: unknown): Promise<RiderCodeRecord | null> {
    if (typeof presented !== 'string' || presented === '') return null;
    const record = await this.state.storage.get<RiderCodeRecord>(`${CODEHASH_PREFIX}${await sha256Hex(presented)}`);
    return record ?? null;
  }

  private shiftResponse(outcome: ShiftOutcome): Response {
    if (!outcome.ok) {
      const status = outcome.reason === 'unknown_rider' ? 404 : 409;
      return Response.json(outcome, { status });
    }
    return Response.json(outcome);
  }

  /**
   * Does the rider still carry? His code is the key to his road acts, so the
   * desk does not cut or replace it until the course ends or the parcel is
   * handed over. A live course of his carries. Otherwise custody is asked
   * fresh about every order he may still hold: the orders of each course the
   * book keeps for him that was taken back, unless the book shows that order
   * finished (delivered, returned, lost, or its course closed). A parcel can
   * reach his hands after the course was taken back, so the book's last word
   * is not enough. Then custody's last word here decides, as at the assign
   * door. `muet` when custody does not answer one of them: nothing moves.
   */
  private async porteEncore(riderId: string, now: string): Promise<'porte' | 'libre' | 'muet'> {
    if (this.ridersCarrying().has(riderId)) return 'porte';
    const livre = this.book.snapshot().assignments.map(([, r]) => r);
    const fini = (id: string): boolean => livre.some((r) => ['delivered', 'returned', 'lost'].includes(r.status) && this.ordresDeCourse(r).includes(id));
    const lus = new Set<string>();
    for (const r of livre) {
      if (r.riderId !== riderId || r.status !== 'taken_back_by_dispatch') continue;
      for (const id of this.ordresDeCourse(r)) if (!fini(id) && (await this.archiveDe(id)) === undefined) lus.add(id);
    }
    for (const id of lus) if ((await this.readCustodian(id, now)) === 'unknown') return 'muet';
    if (lus.size > 0) await this.state.storage.put(SNAP_CUSTODY_FACTS, this.custodyFacts);
    // Asked again after custody answered: a course given to him meanwhile carries too.
    if (this.ridersCarrying().has(riderId)) return 'porte';
    return this.ridersPortantHorsCourse().has(riderId) ? 'porte' : 'libre';
  }

  /** Riders holding a LIVE assignment right now — the book's truth, the same
   *  active set the one-active-per-rider invariant guards at assign time. */
  private ridersCarrying(): Set<string> {
    const carrying = new Set<string>();
    for (const [, record] of this.book.snapshot().assignments) {
      if (ACTIVE_ASSIGNMENT_STATUSES.includes(record.status)) carrying.add(record.riderId);
    }
    return carrying;
  }

  /**
   * Riders custody's last word still places a package with that no live
   * course of theirs carries — a course the desk took back or retired, or
   * one an older build forgot, while the parcel stayed with him. He holds a
   * job (SE-I03 one active manifest; SE3 single-job; SE-I04 the book's
   * silence is not custody truth): the assign door refuses him by its own
   * name, and `assignable` says so on the board and the roster. Read from the
   * stored facts as last heard — no custody call.
   */
  private ridersPortantHorsCourse(sauf: readonly string[] = []): Set<string> {
    const enCourse = new Set<string>();
    for (const [, record] of this.book.snapshot().assignments) {
      if (!ACTIVE_ASSIGNMENT_STATUSES.includes(record.status)) continue;
      for (const id of this.ordresDeCourse(record)) enCourse.add(`${courierActor(record.riderId)}|${id}`);
    }
    const portant = new Set<string>();
    for (const [orderId, fact] of Object.entries(this.custodyFacts)) {
      // `sauf`: the articles of the task the assign door is giving him.
      if (sauf.includes(orderId)) continue;
      if (fact.custodian?.startsWith('courier:') && !enCourse.has(`${fact.custodian}|${orderId}`)) portant.add(fact.custodian.slice('courier:'.length));
    }
    return portant;
  }

  /** The articles a queued task carries: its order, or its package's. */
  private ordresDeTache(taskId: string): string[] {
    const tete = this.queue.get(taskId)?.orderId;
    if (tete === undefined) return [];
    const voyage = this.voyageursDe(tete);
    return Array.isArray(voyage) && voyage.length > 1 && voyage[0] === tete ? [...voyage] : [tete];
  }

  /**
   * The codes of the course this rider sealed these articles under: his
   * latest course on them that « Reprendre » took back, still in the book.
   */
  private codesDeLaCourseScellee(riderId: string, orderIds: readonly string[]): { code: string; scelle?: string; scelleRetour?: string } | undefined {
    const sienne = this.book
      .snapshot()
      .assignments.map(([, r]) => r)
      .filter((r) => r.status === 'taken_back_by_dispatch' && r.riderId === riderId && this.codesVerification[r.assignmentId] !== undefined)
      .filter((r) => this.ordresDeCourse(r).some((id) => orderIds.includes(id)))
      .sort((a, b) => ((a.takenBackAt ?? '') < (b.takenBackAt ?? '') ? 1 : -1))[0];
    return sienne === undefined ? undefined : this.codesVerification[sienne.assignmentId];
  }

  /** The dispatch board — queued tasks, the roster, live assignments. Reads
   * from the same snapshots the persistence layer uses; recomputes nothing.
   *
   * ⚠ FOUNDER REPORT (2026-08-09): « after giving an order to boss it's still
   * showing confier à boss on other products ». The ASSIGN door has always
   * refused a busy rider (`rider_already_has_active_assignment`) — but this
   * projection said `assignable: true` for him, so every other order offered
   * a button whose only possible outcome was that refusal. `assignable` now
   * means what the door will actually do: certified + on-shift + NOT carrying. */
  private board(): {
    queued: {
      taskId: string; orderId: string; admittedAt: string; window: unknown; location: unknown; colis?: { orderIds: string[] };
      /** How the last offer of this course ended. Absent when it was never
       * offered, and when its last offer kept no word of it (an older record). */
      derniereOffre?: { riderId: string; issue: 'refusee' | 'expiree'; at: string };
    }[];
    riders: (RiderRecord & { shift: unknown; assignable: boolean })[];
    assignments: AssignmentRecord[];
    aReprogrammer: { orderId: string; taskId: string; assignmentId: string; riderId: string; reasonCode: string; recordedAt: string }[];
    enDeuxiemePassage: { orderId: string; taskId: string; assignmentId: string; riderId: string; passage: number; window: unknown }[];
    /** MANIFESTE-1 — one manifest per rider who has a course or a package (SE-I03). */
    manifestes: Record<string, RiderManifestView>;
    /** SE3.2 — the pending end-shift exceptions, by rider. */
    finDeService: Record<string, FinDeServiceRow>;
    /** COLIS-FOURNISSEUR-1 — live courses carrying a package, by assignmentId. */
    colisEnCourse: Record<string, ColisCourse>;
  } {
    // The founder gives a course again by hand: a waiting one says who had it
    // last. The book keeps its records in the order they were given, so the
    // last one read per task is the last offer.
    const offresFinies = new Map<string, AssignmentRecord>();
    for (const [, record] of this.book.snapshot().assignments) {
      if (record.status === 'returned_to_queue') offresFinies.set(record.taskId, record);
    }
    const queued = this.queue.queuedTasks().map((q) => {
      // COLIS-FOURNISSEUR-1 — a queued package says what it carries.
      const voyage = this.voyageursDe(q.orderId);
      const offre = offresFinies.get(q.task.id);
      const finieAt = offre?.declinedAt ?? offre?.lapsedAt;
      return {
        taskId: q.task.id,
        orderId: q.orderId,
        admittedAt: q.admittedAt,
        window: q.task.window,
        location: q.task.location,
        ...(Array.isArray(voyage) && voyage.length > 1 ? { colis: { orderIds: voyage } } : {}),
        ...(offre !== undefined && finieAt !== undefined
          ? { derniereOffre: { riderId: offre.riderId, issue: offre.declinedAt !== undefined ? ('refusee' as const) : ('expiree' as const), at: finieAt } }
          : {}),
      };
    });
    const carrying = this.ridersCarrying();
    const portant = this.ridersPortantHorsCourse();
    const riders = this.registry
      .snapshot()
      .riders.map(([, record]) => ({
        ...record,
        shift: this.registry.shift(record.riderId),
        assignable: this.registry.isAssignable(record.riderId) && !carrying.has(record.riderId) && !portant.has(record.riderId),
      }))
      .sort((a, b) => (a.riderId < b.riderId ? -1 : 1));
    const assignments = this.book
      .snapshot()
      .assignments.map(([, record]) => record)
      .filter((record) => ACTIVE_ASSIGNMENT_STATUSES.includes(record.status));
    // REPROGRAMMATION-1 — the courses custody sent back to the founder for a
    // next passage: each names the LIVE course still carrying the package. An
    // open reschedule whose course is gone (retired between the wire and the
    // read) is not a row — there is nothing left to fix a passage for.
    const aReprogrammer = this.reschedules
      .openAll()
      .flatMap(([orderId, outcome]) => {
        const course = assignments.find((record) => record.orderId === orderId);
        if (course === undefined) return [];
        return [{
          orderId,
          taskId: outcome.taskId,
          assignmentId: course.assignmentId,
          riderId: course.riderId,
          reasonCode: outcome.reasonCode,
          recordedAt: outcome.attempt.at,
          // Part of the package is going home: the desk offers the way home only.
          ...(this.colisEnRetour(course) ? { retourSeul: true } : {}),
        }];
      })
      .sort((a, b) => (a.orderId < b.orderId ? -1 : 1));
    // REPROGRAMMATION-2 — the live courses already on a follow-up task, with
    // the window the founder fixed: the list his « Renvoyer au vendeur » lever
    // also serves. A course whose return he already decided is on neither
    // list — it is going home.
    // Neither list holds a course whose return is already open on this book
    // (the rider's valid refusal): the package is going home, and a passage
    // fixed over it would be a task minted for nothing.
    // A package with an article still outside the bag stays: the founder
    // still decides the rest (founder ruling 2026-12-01).
    const enRetour = (assignmentId: string): boolean => {
      const course = assignments.find((record) => record.assignmentId === assignmentId);
      return this.retourDecide[assignmentId] !== undefined ||
        (this.retours[assignmentId] !== undefined && (course === undefined || this.horsDuSac(course).length === 0));
    };
    const enDeuxiemePassage = assignments
      .filter((record) => !enRetour(record.assignmentId))
      .map((record) => ({ record, passage: this.reschedules.priorTaskIdsOf(record.taskId).length + 1 }))
      .filter(({ passage }) => passage >= 2)
      .map(({ record, passage }) => ({
        orderId: record.orderId,
        taskId: record.taskId,
        assignmentId: record.assignmentId,
        riderId: record.riderId,
        passage,
        window: this.queue.get(record.taskId)?.task.window ?? null,
      }))
      .sort((a, b) => (a.orderId < b.orderId ? -1 : 1));
    // MANIFESTE-1 — every rider with a live course, or a package the ledger
    // still places with him, has ONE manifest on the board (derived; the
    // custody facts are those last heard — the rider's own reads and every
    // end-shift refresh them).
    const manifestes: Record<string, RiderManifestView> = {};
    for (const [, record] of this.registry.snapshot().riders) {
      const m = this.manifestFor(record.riderId);
      if (m.status === 'active') manifestes[record.riderId] = m;
    }
    return {
      queued,
      riders,
      assignments,
      aReprogrammer: aReprogrammer.filter((row) => !enRetour(row.assignmentId)),
      enDeuxiemePassage,
      manifestes,
      finDeService: this.finDeServiceEnAttente(),
      colisEnCourse: Object.fromEntries(
        assignments.flatMap((a) => (this.colisCourses[a.assignmentId] === undefined ? [] : [[a.assignmentId, this.colisCourses[a.assignmentId]!]])),
      ),
    };
  }

  private riderView(riderId: string): Record<string, unknown> {
    const record = this.registry.rider(riderId);
    const assignment = this.book
      .snapshot()
      .assignments.map(([, r]) => r)
      .find((r) => r.riderId === riderId && ACTIVE_ASSIGNMENT_STATUSES.includes(r.status));
    const queued = assignment === undefined ? undefined : this.queue.get(assignment.taskId);
    // What custody would accept at the stall reaches the phone only on a
    // course he accepted and the supplier confirmed; the seals also stay with
    // a rider custody already names as holder (a course begun before this
    // rule must still reach the door with the seal he carries).
    const acceptee = assignment?.status === 'acknowledged';
    const remis = acceptee && assignment !== undefined && this.ramassage[assignment.assignmentId]?.confirmeAt !== undefined;
    const porte = assignment !== undefined && this.tientUnColis(riderId, assignment);
    return {
      riderId,
      displayName: record?.displayName ?? '',
      certified: record?.certified ?? false,
      privacyAckOk: record?.privacyAck?.noticeVersion === PRIVACY_NOTICE_VERSION,
      noticeVersion: PRIVACY_NOTICE_VERSION,
      shift: this.registry.shift(riderId),
      /**
       * MANIFESTE-1 (SE3.1) — the rider's ONE manifest: ordered stops, the
       * one current stop, what the ledger places with him (as last heard),
       * and whether the desk authorized ending his service with it (SE3.2).
       */
      // The pickup check-up time is for the founder's board (D20 « console-
      // surfaced only »): the rider's own read carries the minimum, without it.
      manifest: (() => {
        const m = this.manifestFor(riderId);
        return { ...m, custodyReadings: m.custodyReadings.map(({ controleRamassage: _controle, ...lecture }) => lecture) };
      })(),
      finDeServiceAutorisee: this.finDeServiceCouvre(riderId, this.manifestFor(riderId).custodyInventory) !== undefined,
      assignment:
        assignment === undefined
          ? null
          : {
              assignmentId: assignment.assignmentId,
              taskId: assignment.taskId,
              orderId: assignment.orderId,
              status: assignment.status,
              ackDeadline: assignment.ackDeadline,
              window: queued?.task.window ?? null,
              /**
               * Her place reaches him just in time (Séra Build Spec §1, SE4:
               * « access expires »): on an offered course — and on a pending
               * offline ack, which is never an acceptance (Law 7) — the area
               * alone, so he can decide; the pin, landmark, directions and
               * relay once he accepted. Nothing is removed from storage.
               */
              location: acceptee ? (queued?.task.location ?? null) : zoneSeule(queued?.task.location),
              /**
               * The supplier's shop, on the same rule as her place: its area
               * alone on an offer, the whole place and the phone once he
               * accepted — kept to the course's end, because a return goes
               * back there. `null` when none was sent: honest, never invented.
               */
              ramassage: ((lieu) => (lieu === undefined ? null : acceptee ? lieu : { location: zoneSeule(lieu.location) }))(
                this.briefs[assignment.taskId]?.ramassage,
              ),
              /**
               * COURSE-BRIEF — the founder's order: « nowhere to listen the
               * repère audio … it has to carry as well the proof photos ».
               * Pointers only, so this read stays small on a 2G connection:
               * the app fetches the photos from its own media base, and the
               * voice note — sent only once he accepted — through this
               * Worker's rider door on his code (/rider/repere-audio). A course
               * composed before this existed answers an honest empty brief,
               * never a fabricated one.
               */
              repereAudioRef: acceptee ? (this.briefs[assignment.taskId]?.repereAudioRef ?? null) : null,
              preuvePhotoRefs: this.briefs[assignment.taskId]?.preuvePhotoRefs ?? [],
              /** RAMASSAGE — shown to its OWN rider, said to the supplier. */
              codeRamassage: acceptee ? (this.ramassage[assignment.assignmentId]?.code ?? null) : null,
              /**
               * VRAI-ROUTE — the two facts the rider's JOURNEY screens turn
               * on. `ramassageConfirmeAt` is when the supplier confirmed the
               * handshake (the « En route » button appears then, never
               * before); `codeVerification` is the machine-carried pickup
               * code the app presents INSIDE the custody verification act —
               * the rider never reads or types it, no other read carries it,
               * and this read carries it only on a course HE accepted and
               * the supplier confirmed (SE-I05, §6.2: the seller hands over
               * first), so no phone holds it before the handover.
               */
              ramassageConfirmeAt: this.ramassage[assignment.assignmentId]?.confirmeAt ?? null,
              codeVerification: remis ? (this.codesVerification[assignment.assignmentId]?.code ?? null) : null,
              /**
               * PORTE-CUSTODY part C (founder-approved 2026-08-14) — the
               * course's payment mode, as the FUNDING FACT said it (SE-I02:
               * the per-mode funding truth is the producer's; this only
               * carries it). The rider's road turns on it: a pay-at-door
               * course inserts the §6.3 door-inspection stage before the
               * buyer's code. `null` when the fact is gone (a course purged
               * or composed before facts) — honest, never a guessed mode:
               * the app then walks the plain road and custody, the
               * authority, refuses the drop by name if the door stage was
               * really due.
               */
              paymentMode: this.fundingFacts[assignment.orderId]?.paymentMode ?? null,
              /**
               * ROUTE-DIRECTE — the machine-carried seal id. The app registers
               * custody with it the moment the verification is accepted, with
               * no screen and no photo (founder ruling 2026-08-10), and
               * presents the SAME value again in the delivery evidence at the
               * door. `null` on a course composed before this existed: honest,
               * never a seal nobody minted.
               */
              codeScelle: remis || porte ? (this.codesVerification[assignment.assignmentId]?.scelle ?? null) : null,
              /**
               * RETOUR-VIVANT-1 — the NEW return seal (§6.4), machine-carried
               * like the outbound one: the app presents it when the refused
               * package is re-sealed for home, custody registers it. `null`
               * on a course composed before it was minted — honest, never a
               * seal nobody minted.
               */
              codeScelleRetour: remis || porte ? (this.codesVerification[assignment.assignmentId]?.scelleRetour ?? null) : null,
              /**
               * RETOUR-VIVANT-1 — the return handshake, the ramassage's mirror:
               * `codeRetour` is the RIDER's key, shown to him and SAID to the
               * supplier at the counter; `retourConfirmeAt` is when the
               * supplier typed it on his console; `codeRetourFournisseur` is
               * the SELLER's acceptance key, machine-carried onto this read
               * ONLY once he confirmed — the app presents both keys inside one
               * handover act and custody consumes them together or not at
               * all. `null` while no return is open, or before the
               * confirmation: honest, never a key nobody released.
               */
              codeRetour: this.retours[assignment.assignmentId]?.codeRetour ?? null,
              retourConfirmeAt: this.retours[assignment.assignmentId]?.confirmeAt ?? null,
              // …and only once custody holds this round's key on every
              // article's file: the phone only ever presents a pair custody
              // already holds.
              codeRetourFournisseur:
                this.retours[assignment.assignmentId]?.confirmeAt !== undefined &&
                this.retours[assignment.assignmentId]?.armPhase === 'done'
                  ? (this.retours[assignment.assignmentId]?.codeFournisseur ?? null)
                  : null,
              /**
               * REPROGRAMMATION-1 — which attempt this course is on: 1 on the
               * first road, 2 once the founder fixed the next passage (the
               * follow-up task's lineage, never a counter this app keeps).
               * The window above is then the NEXT passage's — the app says
               * « 2e passage » and shows it.
               */
              passage: this.reschedules.priorTaskIdsOf(assignment.taskId).length + 1,
              /**
               * REPROGRAMMATION-2 — the dispatcher decided the package goes
               * home (custody accepted it first). The app turns to the
               * return road; the seal act and the two keys stay the rider's.
               */
              retourDecideAt: this.retourDecide[assignment.assignmentId]?.decideAt ?? null,
              /**
               * The ids CUSTODY's chain was opened with, as this object opened
               * it (the produce row is the record of what was said): the task
               * of the FIRST attempt and the order's own package. The app's
               * delivery evidence must name exactly these — after a relaunch
               * (routine on the 2e passage, another day) the seal answer that
               * used to carry them is gone from the phone. `null` on a course
               * this object never opened a chain for: honest, never guessed.
               */
              chaine:
                this.custodyOutbox[assignment.orderId] === undefined
                  ? null
                  : { taskId: this.custodyOutbox[assignment.orderId]!.taskId, packageId: packageIdOf(assignment.orderId) },
              /**
               * COLIS-FOURNISSEUR-1 — the package this ONE course carries:
               * every article, the first being the course's own, each with
               * the chain custody opened for it (its acts name ITS order and
               * ITS package — one ledger per article), its name for the door
               * (decision c: refuse one, keep the rest), and how it stands on
               * custody's own wires — `livree` once its drop landed,
               * `en_retour` once its return opened, `retournee` once handed
               * back, `en_cours` otherwise. `null` on a course carrying one
               * order: the road is exactly as it was.
               */
              colis: this.colisVue(assignment.assignmentId),
            },
    };
  }

  private colisVue(assignmentId: string): Record<string, unknown> | null {
    const colis = this.colisCourses[assignmentId];
    if (colis === undefined) return null;
    const assignment = this.book.get(assignmentId);
    const brief = assignment === undefined ? undefined : this.briefs[assignment.taskId];
    const retour = this.retours[assignmentId];
    const enRetour = retour?.orderIds ?? (retour !== undefined ? [retour.orderId] : []);
    return {
      packageId: colis.packageId,
      articles: colis.orderIds.map((orderId) => ({
        orderId,
        libelle: brief?.articles?.find((a) => a.orderId === orderId)?.libelle ?? null,
        chaine:
          this.custodyOutbox[orderId] === undefined
            ? null
            : { taskId: this.custodyOutbox[orderId]!.taskId, packageId: packageIdOf(orderId) },
        // `non_enlevee`: left at its supplier, not his to carry; the phone
        // has read the word since the release before this one.
        etat:
          colis.reglement[orderId] === 'livree'
            ? 'livree'
            : colis.reglement[orderId] === 'retournee'
              ? 'retournee'
              : colis.reglement[orderId] === 'non_enlevee'
                ? 'non_enlevee'
                : enRetour.includes(orderId)
                ? 'en_retour'
                : 'en_cours',
      })),
    };
  }
}
