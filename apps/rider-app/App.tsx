import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StatusBar } from 'expo-status-bar';
import {
  AccessibilityInfo,
  AppState,
  BackHandler,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type ScrollViewInstance,
} from 'react-native';
import { spacing, radius, touch, type as typo, interaction, money } from '@platform/ui-tokens/legacy';
import {
  FAILURE_REASON_IDS,
  POLICY_CHECK_IDS,
  reasonIdsFor,
  SANDBOX_DOOR_SIGNAL,
  SANDBOX_EVIDENCE_ACK,
  type PolicyCheckId,
} from './src/custody-flow';
import { SANDBOX_DISPATCH_HOURS } from './src/safety';
import { IS_PREVIEW } from './src/preview';
import { t } from './src/i18n';
import { COURSE_BACK_STEPS, JOURNEY, START, type Screen } from './src/journey';
import { attemptReturnHandover } from './src/two-key-return';
import { initialWindowMetrics, SafeAreaProvider } from 'react-native-safe-area-context';
import { mintCommandId } from './src/offline/commandId';
import { appendSosRaise, SOS_RAISE_KIND, type SosRaiseIntent } from './src/offline/sos';
import { appendEvidence } from './src/offline/evidence';
import { createDocumentActMemoryStore, createDocumentDerniereCourseStore, createDocumentOutboxStore, createDocumentPhoneIdStore, onFileKeptAside } from './src/offline/documentStore';
import { createManualConnectivity, type Connectivity } from './src/offline/connectivity';
import { bindDeviceConnectivity } from './src/offline/expoConnectivity';
import { pendingCount, drainOnReconnect, stillPending } from './src/offline/backlog';
import type { FlushOutcome, OutboxEntry } from './src/offline/outbox';
import {
  acceptInspection,
  acknowledgeCourse,
  acknowledgeSos,
  applyEvidenceServerAck,
  applyProviderDoorSignal,
  beginPickup,
  captureEvidence,
  chooseFailureReason,
  clearSos,
  completeReturn,
  createDemoWorld,
  declineCourse,
  expireProposal,
  expireRetryWindow,
  passVerification,
  prepareReturn,
  raiseSos,
  refusePickup,
  registerSeal,
  reportProblem,
  retryDelivery,
  validateDropCode,
  type CourseKind,
  type CourseStep,
  type DemoCourse,
  type DemoWorld,
} from './src/demo/store';
import { SosButton, SosSheet, SOS_HOLD_MS, type SosPage, type SosState } from './src/ui/faso-sos';
import { FasoSignIn } from './src/ui/faso-signin';
import { IDLE, refusalKeys, submit as submitSignIn, type SignInState } from './src/net/signin-model';
import { isWired, resolveRiderSession } from './src/net/resolveRiderSession';
import { assignmentStateKey, etapeKey, fenetreLisible, landmarkLines, numeroNotice, onShiftFromSession, pinItineraire, zoneDuLieu } from './src/net/rider-session';
import { refusServiceKey, resolveShiftActs, type RefusService } from './src/net/shift-acts';

/** How often a signed-in wired build re-asks `/rider/moi`. The ack window is
 *  five minutes (logistics `ACK_DEADLINE_MS`) — 20 s keeps a confided course
 *  well inside it. */
/** COURSE-BRIEF — what a verification carries when the package matched and
 *  the rider took no photo. Never shaped like a bundle ref (blocker A7). */
const SANS_PHOTO = 'sans-photo';

/** VRAI-ROUTE — the attempt-key slot while the session has not yet delivered
 *  the machine-carried verification code. Nothing is sent in that state (the
 *  port refuses locally, by name), so this value never reaches the wire; it
 *  only keys the attempt so a code arriving later is a NEW attempt. */
const SANS_CODE = 'sans-code';

/** Séra R4 phase 4 — the stall's screens (pack R18–R29), one at a time:
 *  the pickup code, the wait for the supplier, the check and the supplier's
 *  photos, the check on its way, not recorded, or refused, then the seal
 *  Séra registers by itself, missing, or not confirmed. */
type EtatRamassage =
  | 'code'
  | 'attente'
  | 'verif'
  | 'photos'
  | 'envoi'
  | 'non_enregistree'
  | 'refuse'
  | 'scelle'
  | 'scelle_absent'
  | 'scelle_non_confirme';
const TITRE_RAMASSAGE: Record<EtatRamassage, string> = {
  code: 'ramassage.titre',
  attente: 'ramassage.titre_attente',
  verif: 'verify.title',
  photos: 'verify.photos_titre',
  envoi: 'verify.titre_envoi',
  non_enregistree: 'verify.titre_non_enregistree',
  refuse: 'verify.titre_refus',
  scelle: 'seal.auto_titre',
  scelle_absent: 'seal.titre_absent',
  scelle_non_confirme: 'seal.titre_non_confirme',
};

/** Séra R4 phase 5 — the road (pack R31–R32): on the way to her, or the
 *  departure or the arrival Séra has not confirmed. */
type EtatRoute = 'depart_non_confirme' | 'en_route' | 'arrivee_non_confirmee';
const TITRE_ROUTE: Record<EtatRoute, string> = {
  depart_non_confirme: 'route.titre_depart_non_confirme',
  en_route: 'route.arrivee_titre',
  arrivee_non_confirmee: 'route.titre_arrivee_non_confirmee',
};
/** Séra R4 phase 5 — her door, one order (pack R33–R39, R41–R43): the
 *  proof on its way, the arrival, the inspection by payment mode, the
 *  payment wait, her code and what Séra answered to it, the confirmed
 *  hand-over. A package's door keeps its own screens. */
type EtatPorte =
  | 'preuve'
  | 'arrivee'
  | 'prepaye'
  | 'accord'
  | 'attente'
  | 'code'
  | 'code_refuse'
  | 'code_bloque'
  | 'confirmee'
  // Séra R4 phase 6 — a package's door (pack R40, R44, R45): the articles
  // before the first is shown, one article, the outcomes before her code.
  | 'colis_articles'
  | 'colis_article'
  | 'colis_bilan'
  // Séra R4 phase 7 — when the door does not go as planned (pack R46–R53):
  // the reason list, an article she refuses, what is wrong with it, the wait
  // Séra opened, its answer that the wait is not over, her payment inside the
  // wait, a new visit Séra fixed, and the delivery stopped for today.
  | 'raisons'
  | 'refus_article'
  | 'probleme'
  | 'attente_delai'
  | 'delai_court'
  | 'paye_fenetre'
  | 'nouveau_passage'
  | 'interrompue';
const TITRE_PORTE: Record<EtatPorte, string> = {
  preuve: 'remise.titre_preuve',
  arrivee: 'remise.titre_arrivee',
  prepaye: 'remise.titre_prepaye',
  accord: 'remise.titre_accord',
  attente: 'remise.titre_attente',
  code: 'remise.titre_code',
  code_refuse: 'remise.titre_code_refuse',
  code_bloque: 'remise.titre_code_bloque',
  confirmee: 'remise.titre_confirmee',
  colis_articles: 'colis.titre_articles',
  // « Article 2 sur 3 » is composed where it is drawn (no interpolation in t()).
  colis_article: 'colis.article',
  colis_bilan: 'colis.titre_bilan',
  raisons: 'reason.titre',
  refus_article: 'colis.titre_refus',
  probleme: 'reject.titre_probleme',
  attente_delai: 'retry.titre',
  delai_court: 'retry.titre_non_termine',
  paye_fenetre: 'retry.titre_paye',
  nouveau_passage: 'reschedule.titre_nouveau_passage',
  interrompue: 'reschedule.titre',
};

/** The end of a course this phone saw, by Séra's own word: handed to the
 *  buyer, given back to its supplier, or a package with nothing left in hand. */
type FinDeCourse = 'livree' | 'rendue' | 'reglee';
type CourseQuittee = 'fermee' | 'reprise' | FinDeCourse | null;
const finDite = (c: CourseQuittee): c is FinDeCourse => c === 'livree' || c === 'rendue' || c === 'reglee';

/** Phase 7b (pack R54–R59, R68): the road home and the order cancelled after
 *  the seal, each its own page. */
type EtatRetour = 'preparer' | 'non_enregistre' | 'rendre' | 'chez_vendeur' | 'pret_valider' | 'bloque' | 'terminee' | 'annulee';
const TITRE_RETOUR: Record<EtatRetour, string> = {
  preparer: 'retour.titre_preparer',
  non_enregistre: 'retour.titre_non_enregistre',
  rendre: 'retour.titre_rendre',
  chez_vendeur: 'retour.titre_au_vendeur',
  pret_valider: 'retour.titre_pret',
  bloque: 'retour.titre_bloque',
  terminee: 'retour.titre_termine',
  annulee: 'annulee.titre',
};

/** PORTE-CUSTODY part C — the conservative category the door inspection
 *  sends while no category rides the task (founder ruling 2026-08-14,
 *  decision (b): category-less products inspect under the conservative
 *  category). A constant, so the attempt's content can never drift. */
const CATEGORIE_CONSERVATRICE = 'uncategorised_conservative';

/** PORTE-CUSTODY part C — the §6.3 pay-at-door mode, the ONE mode that
 *  inserts the door-inspection stage before the buyer's code. Canon §5.5
 *  vocabulary, bounded at the session parser — never compared loosely. */
const MODE_PORTE = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR';

const MOI_POLL_MS = 20_000;
import { resolveCustodyActs } from './src/net/resolveCustodyActs';
import { resolveSosSender, type SosRefus } from './src/net/sos-wire';
import { phoneIdOf } from './src/offline/phoneId';
import { resolveEvidenceCapture, type CaptureOutcome } from './src/net/evidence-capture';
import { expoPhotoSource } from './src/net/expoPhotoSource';
import { ensureSha256 } from './src/offline/ensureSha256';
import { ensureCsprng } from './src/offline/ensureCsprng';

// RIDER-DELIVERY-SCREEN — the handoff photo's content hash is measured on
// this device; a bare Hermes carries no WebCrypto digest, so the expo-crypto
// shim installs one (no-op wherever the runtime already provides it).
ensureSha256();
/**
 * ⚠ « ENVOYER LA VÉRIFICATION » DID NOTHING ON DEVICE, AND THIS IS WHY
 * (founder report 2026-08-09). `mintCommandId` reads the ambient
 * `globalThis.crypto.randomUUID` and THROWS when there is none rather than
 * fall back to `Math.random` — correct, that is a custody idempotency key.
 * But nothing on a real build ever installed it: Hermes has no WebCrypto,
 * Expo's winter runtime installs TextDecoder/URL/structuredClone/FormData and
 * NO crypto, and this shim — written for exactly this and marked « wired in a
 * later slice » — was called by nobody. So `attemptFor` threw on the first
 * line of every custody act, BEFORE `runAct` could set a phase: no spinner, no
 * refusal, no outcome. A dead primary action on the custody spine, and the
 * same throw on the SOS mint and every outbox enqueue.
 *
 * Its twin above was wired; this one was not. Both must run before any mint.
 */
ensureCsprng();
import {
  custodyWithCustomer,
  deliveryChainOf,
  inspectionHeld,
  mintActId,
  returnOpened,
  validRejectionFault,
  validRejectionRecorded,
  changementAvisRecorded,
  windowExpiresAtOf,
  type CustodyActsPort,
  type CustodyAnswer,
} from './src/net/custody-acts';
import { surChaqueArticle, TENU, tenuVerification } from './src/net/colis-acts';
import { heureOuaga } from './src/heure-fr';
import type { ArticleColis } from './src/net/rider-session';
import {
  absenceWindow,
  ACT_IDLE,
  arriveDone,
  arriveOutcome,
  buyerRefusalRecorded,
  departDone,
  departOutcome,
  dropDone,
  dropOutcome,
  evidenceIsHeld,
  evidenceOutcome,
  expireOutcome,
  handoverOutcome,
  holdsPackage,
  inspectionIsHeld,
  inspectionOutcome,
  maySeal,
  notArrived,
  packageIsHeld,
  paidInsideWindow,
  refusalOutcome,
  refusedFinalDue,
  rememberedWithSession,
  rescheduleDue,
  returnAlreadyDecided,
  returnDone,
  returnIsOpen,
  returnOpenOutcome,
  returnRoadOpen,
  roadArrived,
  roadDeparted,
  sealScreenIsDue,
  sealOutcome,
  validRejectionDue,
  validRejectionHeld,
  verifyOutcome,
  windowExpiredTo,
  windowIsOpen,
  type ActPhase,
} from './src/net/act-model';
import {
  forgetActs, forgetCourseOfOtherRider, forgetDerniereCourse, forgetVerificationEnVol, loadActMemory, loadDerniereCourse, loadVerificationEnVol,
  rememberAct, rememberDerniereCourse, rememberVerificationEnVol, type ActStage, type VerificationEnVol,
} from './src/net/act-memory';
import { FasoActCode, FasoCheckAnswer, FasoChoix } from './src/ui/faso-act-code';
import { FpIn, FpPulseDot, QuoteRule as FasoQuoteRule, CornerTicks as FasoCornerTicks } from './src/ui/signature';
import { C as FASO, L as LAYOUT, TAILLE } from './src/ui/faso';
import {
  FasoHeader,
  CourseCard as FasoCourseCard,
  ScreenTitle as FasoScreenTitle,
  PosterTitle as FasoPosterTitle,
  Card as FasoCard,
  LandmarkCard as FasoLandmarkCard,
  CheckRow as FasoCheckRow,
  SealMark as FasoSealMark,
  CodeCarte as FasoCodeCarte,
  ProofSeal as FasoProofSeal,
  Celebration as FasoCelebration,
  CourierDock as FasoCourierDock,
  BandeSysteme as FasoBandeSysteme,
  AccountButton as FasoAccountButton,
  StatusChip as FasoStatusChip,
  Overline as FasoOverline,
  EmptyState as FasoEmptyState,
  Body as FasoBody,
  PrimaryButton as FasoPrimaryButton,
  SecondaryButton as FasoSecondaryButton,
  DangerButton as FasoDangerButton,
  GhostButton as FasoGhostButton,
  PendingNotice as FasoPendingNotice,
  Notice as FasoNotice,
  FactCard as FasoFactCard,
  StageStrip as FasoStageStrip,
  OfflineBanner as FasoOfflineBanner,
  InspectionChrono as FasoInspectionChrono,
  RelaisRow as FasoRelaisRow,
  CodeCells as FasoCodeCells,
  Keypad as FasoKeypad,
  VoicePlayRow as FasoVoicePlayRow,
  type ChipTone,
  type EtapeCourse,
} from './src/ui/faso-kit';
import { dureeVoix, mediaUrl, resolveRepereAudio, type RepereAudioEtat } from './src/net/repere-audio';
import {
  IconColis,
  IconReprendre,
  IconRefus,
  IconMoto,
  IconScelle,
  IconCamera,
  IconCle,
  IconCoche,
  type IconProps,
} from './src/ui/icons';
import { DessusTape } from './src/ui/garde-tape';

/**
 * WO-6.1 — LE VISAGE, Grand Teint (sera theme), over WO-4.1/4.3's walkable
 * custody world. The RESKIN law: every screen adopts the Grand Teint kit but
 * the journey spine and custody SEMANTICS stay byte-identical — same 17
 * screens, same edges, same TOTAL back law (course → liste → accueil, no pop
 * arm), same custody moves through the same demo store (which calls
 * custody-flow.ts, the rule source, and throws on any out-of-order move).
 * R1–R14 is the design bundle's vocabulary over these screens; R4 « le repère »
 * is the illustrated LandmarkCard treatment on affectation + the door, R14
 * « SOS » is an overlay mounted UNCONDITIONALLY (one gesture, every screen),
 * never a spine node. Offline law unchanged: queued = pending, never done.
 */

const T = typo.scale;

type ShiftView = 'off' | 'pending' | 'on';

/**
 * R9 « à la porte » inspection chrono — the buyer's inspection time, shown to the
 * rider with dignity (« Le temps est noté, jamais imposé »). EPHEMERAL + DISPLAY
 * ONLY: a local count-up from door-arrival (this component mounts with the
 * door_inspection screen), ticking each second, torn down on unmount. It records
 * NOTHING and enforces NOTHING — no store write, no event, no custody field
 * (D20, founder ruling 2026-07-10: dwell is console-only in canon). Deterministic:
 * elapsed = now − start, no ETA and no model (Law #5). mm:ss is tabular so the
 * width never jitters as it ticks; the « : » is a clock separator, never a franc.
 */
function DoorChrono() {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(id);
  }, []);
  const mm = String(Math.floor(elapsed / 60)).padStart(2, '0');
  const ss = String(elapsed % 60).padStart(2, '0');
  return (
    <FasoInspectionChrono
      label={t('inspect.chrono_label')}
      time={`${mm}:${ss}`}
      note={t('inspect.chrono_note')}
    />
  );
}

/** Course-list badges: honest status per step (keys live in the catalog). */
const STATUS_KEY: Record<CourseStep, string> = {
  affectation: 'courses.statut_a_ramasser',
  verify: 'courses.statut_a_ramasser',
  seal: 'courses.statut_a_ramasser',
  refused: 'refuse.status',
  evidence: 'courses.statut_en_route',
  evidence_pending: 'evidence.pending',
  // en_route is a display waypoint, never a stored course.step — this entry is
  // type-completeness only (CourseStep = Exclude<Screen,…>); it is never read.
  en_route: 'courses.statut_en_route',
  door_inspection: 'courses.statut_en_route',
  payment_wait: 'courses.statut_en_route',
  drop: 'courses.statut_en_route',
  delivered: 'delivered.status',
  refusal_reason: 'courses.statut_en_route',
  retry_window: 'courses.statut_en_route',
  refused_final: 'refused_final.status',
  reschedule_planned: 'reschedule.status',
  retour_colis: 'courses.statut_retour_en_cours',
};

const statusKeyFor = (course: DemoCourse): string =>
  course.proposalOutcome === 'declined'
    ? 'courses.statut_rendue'
    : course.proposalOutcome === 'expired'
      ? 'courses.statut_expiree'
      : course.step === 'affectation' && course.ack === 'decline_pending'
        ? 'assignment.decline_pending'
        : course.step === 'retour_colis' && course.closed
          ? 'courses.statut_retour_fait'
          : STATUS_KEY[course.step];

/** Chip tones mirror the honest status — never a fake green, never a shame red. */
const STATUS_TONE: Record<CourseStep, ChipTone> = {
  affectation: 'info',
  verify: 'info',
  seal: 'info',
  refused: 'muted',
  evidence: 'info',
  evidence_pending: 'warn',
  en_route: 'info', // type-completeness only — en_route is never a stored course.step
  door_inspection: 'info',
  payment_wait: 'warn',
  drop: 'info',
  delivered: 'ok',
  refusal_reason: 'warn',
  retry_window: 'warn',
  refused_final: 'bad',
  reschedule_planned: 'info',
  retour_colis: 'info',
};

const toneFor = (course: DemoCourse): ChipTone =>
  course.proposalOutcome !== null
    ? 'muted' // a closed proposal is honest and at rest — never a shame red
    : course.step === 'affectation' && course.ack === 'decline_pending'
      ? 'warn' // queued = pending, never done
      : course.step === 'retour_colis' && course.closed
        ? 'ok'
        : STATUS_TONE[course.step];

/** R2 card register (planche R2): the offer window (affectation, not closed) is the
 * gold proposed card; a closed course is the receded done card; the accepted walk
 * is the hairline active card. The honest status/tone still ride the states law. */
const variantFor = (course: DemoCourse): 'proposed' | 'active' | 'done' =>
  course.closed ? 'done' : course.step === 'affectation' ? 'proposed' : 'active';

/** Course glyphs by kind — icons always paired with text (the chip + title). */
const KIND_ICON: Record<CourseKind, (p: IconProps) => React.JSX.Element> = {
  livraison: IconColis,
  deuxieme_passage: IconReprendre,
  retour: IconRefus,
};

/** The bottom hubs (WO-4.2R): Service · Courses — waypoint resets only. */
const HUBS: readonly Screen[] = ['service', 'courses'];

/** Directions to one point, in the phone's own GPS (Law 5: Séra computes no route). */
const ouvrirGps = (pin: { lat: number; lng: number }): void => {
  void Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${pin.lat},${pin.lng}`);
};

/** WO-4.3 — the demo's answer window for a proposed course (« Réponds
 * avant : HH:MM »). ⚠ CTO safest default: reuses WO-1.2's founder-reviewed
 * ACK_DEADLINE_MS (5 min — assignment-lease-ttl.v1). */
const proposalDeadlineHhmm = (): string => heureOuaga(new Date(Date.now() + 5 * 60_000));

/** A fixed demo rider identity for the SOS incident (obviously not real). */
const DEMO_RIDER_ID = 'rider-moussa-demo';

/** The buyer's code is six digits (demo). The store's validateDropCode owns
 * finality; this is only the entry surface, and it exists ONLY on the drop
 * screen — which the spine makes reachable only after provider confirmation. */
const DROP_CODE_LEN = 6;

export default function App() {
  const [world, setWorld] = useState<DemoWorld>(() => createDemoWorld());
  // SERA-S3: the device-durable SOS outbox (document dir — survives kill+reboot).
  // ONE durable outbox for every rider write kind (SOS raise, delivery evidence):
  // a single document-dir queue, entries discriminated by `kind`.
  const outboxStore = useMemo(() => createDocumentOutboxStore(), []);
  /**
   * ⚠ ITS OWN FILE, NOT THE OUTBOX'S (blocker A1). Sharing one file meant two
   * incompatible top-level shapes — an array and an object — destroying each
   * other: a raised SOS that was never persisted and never sent while the sheet
   * said « Alerte en cours d'envoi… », or a custody stage silently dropped so a
   * killed app put the rider back on a spent pickup code.
   */
  const actMemoryStore = useMemo(() => createDocumentActMemoryStore(), []);
  const derniereCourseStore = useMemo(() => createDocumentDerniereCourseStore(), []);
  // SERA-S4: connectivity is REAL, behind a port (expo-network on device); the
  // manual port also backs the demo toggle. `offline` is DERIVED from it — the
  // retired compile-time connectivity constant is gone. `backlog` is the REAL
  // count of pending durable writes; `persistFailed` is where a background-persist
  // failure surfaces (the offline banner is that surface).
  const net = useMemo(() => createManualConnectivity(), []);
  const [connectivity, setConnectivity] = useState<Connectivity>('online');
  const [backlog, setBacklog] = useState(0);
  const [persistFailed, setPersistFailed] = useState(false);
  /**
   * The course's stage on this phone's own disk, kept apart from the outbox's
   * notice: only a save of that stage that lands takes the warning away —
   * never the network coming back, the outbox emptying or a session read.
   * A failed save waits here, per store, for « Réessayer »; only the latest
   * save of a store speaks for it, so an older one never overwrites a newer.
   */
  const [etapeNonGardee, setEtapeNonGardee] = useState(false);
  const etapesARefaire = useRef(new Map<'etape' | 'course', () => Promise<void>>());
  const essaisEtape = useRef({ etape: 0, course: 0 });
  const garderEtape = useCallback((quoi: 'etape' | 'course', sauver: () => Promise<void>) => {
    const n = (essaisEtape.current[quoi] += 1);
    void sauver().then(
      () => {
        if (essaisEtape.current[quoi] !== n) return;
        etapesARefaire.current.delete(quoi);
        setEtapeNonGardee(etapesARefaire.current.size > 0);
      },
      () => {
        if (essaisEtape.current[quoi] !== n) return;
        etapesARefaire.current.set(quoi, sauver);
        setEtapeNonGardee(true);
      },
    );
  }, []);
  const refaireEtapes = useCallback(() => {
    for (const [quoi, sauver] of [...etapesARefaire.current]) garderEtape(quoi, sauver);
  }, [garderEtape]);
  const offline = connectivity === 'offline';
  const [stack, setStack] = useState<Screen[]>([START]);
  const [shift, setShift] = useState<ShiftView>('off');
  const [activeId, setActiveId] = useState<string | null>(null);
  const [checks, setChecks] = useState<Partial<Record<PolicyCheckId, boolean>>>({});
  const [windowUntil, setWindowUntil] = useState('');
  const [proposalUntil, setProposalUntil] = useState(proposalDeadlineHhmm);
  const [playing, setPlaying] = useState(false);
  // R4/R8 relais masked-call: a local calling toggle (no telephony backend at the
  // walking-skeleton stage — no number is ever dialed, so « masqué » holds).
  const [calling, setCalling] = useState(false);
  const [codeStr, setCodeStr] = useState('');
  const [celebrate, setCelebrate] = useState(false);
  const [sos, setSos] = useState<SosState>('closed');
  /**
   * ⚠ DID THIS ALERT ACTUALLY LEAVE THE PHONE? (verifier blockers A4 + A5.)
   * The sheet's own state says what the rider DID; this says what the SERVER
   * has. They are different facts and the screen must not conflate them:
   * `null` = not yet known, 'reached' = the outbox settled it against a real
   * 200, 'owed' = it is still queued and still undelivered.
   */
  const [sosDelivered, setSosDelivered] = useState<'reached' | 'owed' | null>(null);
  /** Why an 'owed' alert is still on the phone — only 'reseau' may blame the
   *  network (SOS-VRAI-1). */
  const [sosPourquoi, setSosPourquoi] = useState<SosRefus>('reseau');
  /**
   * Pack R70: « Alerte enregistrée ici » only once the phone has really saved
   * the alert. 'attente' until the save answers, 'oui' once it is on the
   * phone's disk, 'non' when the disk refused it (X06: held in memory only).
   */
  const [sosGarde, setSosGarde] = useState<'attente' | 'oui' | 'non'>('attente');
  const [key1, setKey1] = useState(false);
  const [key2, setKey2] = useState(false);
  const [oneKeyMsg, setOneKeyMsg] = useState(false);
  /**
   * ═══ SE-LIVE-4c-v · THE DOOR, WHEN THERE IS A SÉRA TO OPEN ═══
   *
   * `WIRED` is decided at BUILD time from `EXPO_PUBLIC_SERA_LOGISTICS_BASE`:
   *
   *   WIRED   ⇒ the app asks for the rider's own code first, and shows their
   *             REAL session and REAL assignment from `GET /rider/moi`.
   *   UNWIRED ⇒ the walkable demo world, exactly as before — the founder's
   *             preview, the gallery and every existing test are untouched.
   *
   * That split is deliberate, not a hedge: a build that cannot reach Séra must
   * not present a sign-in it can never satisfy, and a build that CAN reach
   * Séra must never show demo courses beside real ones. One or the other,
   * decided once, visible in `signInState`.
   *
   * ⚠ THE CODE LIVES IN THIS STATE AND NOWHERE ELSE — held for the session so
   * the custody acts can use it as their Bearer, never written to the outbox,
   * the document store, or a log. Signing out drops it.
   */
  const [signInState, setSignInState] = useState<SignInState>(IDLE);
  /**
   * Séra's two addresses as the build carries them, trimmed ONCE: the sign-in,
   * the acts, his photo, the alert, her voice and the supplier's photos all
   * ask the same address. A space typed at the end of one cannot be seen, and
   * the alert must never be the one door that misses it.
   */
  const baseLogistique = (process.env.EXPO_PUBLIC_SERA_LOGISTICS_BASE ?? '').trim();
  const baseMedia = (process.env.EXPO_PUBLIC_SERA_MEDIA_BASE ?? '').trim();
  const sessionPort = useMemo(() => resolveRiderSession(net, baseLogistique), [net, baseLogistique]);
  const WIRED = isWired();
  /**
   * ═══ SE-LIVE-4c-vi · THE RIDER'S TWO ACTS, ON THE REAL LEDGER ═══
   *
   * Founder rulings (2026-08-07): the SEAL ID IS TYPED off the seal. AMENDED
   * 2026-08-10 (#4 as amended): the pickup code stopped being a phone call —
   * it is MACHINE-CARRIED, arriving on the session read (`codeVerification`)
   * once the supplier confirms the ramassage, and the verification act
   * presents it itself. The rider never types it and no screen displays it.
   *
   * ⚠ THE COMMAND ID IS MINTED ONCE PER ACT, at the moment the rider opens
   * the screen, and every retry in this session reuses it — custody dedupes on
   * it and replays its recorded answer, so a double tap or a lost response can
   * never produce two verifications or two custody transitions. It lives in
   * memory only: an act that never reached custody left no custody record, so
   * re-doing it from the top is correct.
   *
   * ⚠ DWELL IS MEASURED, NEVER INVENTED. `PICKUP_VERIFICATION_POLICY_V1`
   * targets 120–240 s and RECORDS whether the real dwell fell inside it — it
   * does not gate on it. So this is the true elapsed time on the verification
   * screen, and a rider who is quick is recorded as quick rather than padded
   * into looking compliant.
   */
  /**
   * A 401 is final for the code that heard it: logistics deletes a code's hash
   * when the founder mints the next one, and every rider door asks logistics
   * (logistics down is custody's 503, never a 401). So the rider goes back to
   * the code field, whose sentences already say what to do, and types the new
   * one. Only the code that heard the 401 is dropped — an answer landing after
   * he signed in again under a new code changes nothing. The act memory on the
   * phone is untouched, so the new code resumes the remembered step. A step
   * that was refused under the old code was never recorded, so it may go again
   * as a new attempt: after a mismatch check the course reset clears the
   * difference photo, and he takes it again under the new code.
   */
  const codeMort = useCallback((code: string) => {
    // Séra R4 (pack R67): a code that WAS signed in and is now refused reads
    // « accès expiré ou révoqué », with the truth that nothing changed for the
    // packages he carries — not the « this code does not work » of a code he
    // just typed wrong.
    setSignInState((prev) => (prev.kind === 'signed_in' && prev.code === code ? { kind: 'refused', why: 'revoked' } : prev));
  }, []);
  const custodyActs = useMemo((): CustodyActsPort => {
    const port = resolveCustodyActs(net);
    const garde = (code: string, answer: Promise<CustodyAnswer>): Promise<CustodyAnswer> =>
      answer.then((a) => {
        if (a.kind === 'unauthorized') codeMort(code);
        return a;
      });
    return {
      verifyPickup: (act, code) => garde(code, port.verifyPickup(act, code)),
      beginCustody: (act, code) => garde(code, port.beginCustody(act, code)),
      depart: (code, orderId, commandId) => garde(code, port.depart(code, orderId, commandId)),
      arrive: (code, orderId, commandId) => garde(code, port.arrive(code, orderId, commandId)),
      submitDeliveryEvidence: (act, code) => garde(code, port.submitDeliveryEvidence(act, code)),
      recordDoorInspection: (act, code) => garde(code, port.recordDoorInspection(act, code)),
      confirmDrop: (act, code) => garde(code, port.confirmDrop(act, code)),
      refuseAtDoor: (act, code) => garde(code, port.refuseAtDoor(act, code)),
      expireWindow: (code, orderId, commandId) => garde(code, port.expireWindow(code, orderId, commandId)),
      openReturn: (act, code) => garde(code, port.openReturn(act, code)),
      completeReturn: (act, code) => garde(code, port.completeReturn(act, code)),
    };
  }, [net, codeMort]);
  const [verifyPhase, setVerifyPhase] = useState<ActPhase>(ACT_IDLE);
  const [sealPhase, setSealPhase] = useState<ActPhase>(ACT_IDLE);
  /** VRAI-ROUTE — the two transit facts' phases, same shape as every act:
   *  idle → working → answered, and only the LEDGER's answer moves a screen. */
  const [departPhase, setDepartPhase] = useState<ActPhase>(ACT_IDLE);
  const [arrivePhase, setArrivePhase] = useState<ActPhase>(ACT_IDLE);
  /**
   * ═══ RIDER-DELIVERY-SCREEN — what the delivery act needs, kept from the
   * moments that produced it (live-session state, deliberately) ═══
   *
   * The canon EvidenceBundle names the task, the package and the seal. The
   * SEAL is what the rider themself typed at the seal act; the TASK and
   * PACKAGE ids arrive on the BEGIN answer's `chain` — the moment this phone
   * starts holding the package is the moment it learns which one. None of it
   * is persisted (act memory keeps order + stage only, by design — a test
   * scans the persisted bytes), so an app killed mid-course loses the ids and
   * the screen says so honestly instead of inventing them.
   */
  /** The seal this course travels on. Set when the app registered custody —
   *  and, since ROUTE-DIRECTE made it machine-carried, recoverable from the
   *  SESSION after a phone restart, which is what stops a killed app from
   *  losing the remise (« il manque des repères »). */
  const [sealSaisi, setSealSaisi] = useState<string | null>(null);
  const [livraisonIds, setLivraisonIds] = useState<{ taskId: string; packageId: string } | null>(null);
  const [evidencePhase, setEvidencePhase] = useState<ActPhase>(ACT_IDLE);
  /** PORTE-CUSTODY part C — the §6.3 door inspection's phase, same shape as
   *  every act. Not remembered across a kill on purpose: a relaunch re-runs
   *  the accept and custody answers what it recorded (her accord again,
   *  `duplicate: true`, or a refusal named for what it holds). */
  const [inspectionPhase, setInspectionPhase] = useState<ActPhase>(ACT_IDLE);
  const [dropPhase, setDropPhase] = useState<ActPhase>(ACT_IDLE);
  /**
   * RETOUR-VIVANT-1 (SE6.1 + SE6.2 live) — the §6.4 ladder's two rungs and
   * the §6.5 road home, same shape as every act: idle → working → answered,
   * and only the LEDGER's answer moves a screen. The two return keys they
   * present ride the SESSION (`/rider/moi`), never this state.
   */
  const [refusalPhase, setRefusalPhase] = useState<ActPhase>(ACT_IDLE);
  const [expirePhase, setExpirePhase] = useState<ActPhase>(ACT_IDLE);
  const [returnOpenPhase, setReturnOpenPhase] = useState<ActPhase>(ACT_IDLE);
  const [handoverPhase, setHandoverPhase] = useState<ActPhase>(ACT_IDLE);
  /** SCREEN state, never ledger state: « Un souci ? » opened the reason list;
   *  « Réessayer » sent the rider back to the door inside the open window;
   *  « La cliente refuse le colis » opened the seal question. */
  const [raisonOuverte, setRaisonOuverte] = useState(false);
  const [reessaiEnCours, setReessaiEnCours] = useState(false);
  const [refusValideOuvert, setRefusValideOuvert] = useState(false);
  /** Pack 02: the door pages on screen that draw their own « Retour », newest
   *  last — Android Back is that « Retour » (`PageAvecRetour`). */
  const pagesRetour = useRef<Array<{ retour: () => void }>>([]);
  /** The dock's « Ouvrir SOS »: a screen reader goes back to it when the page closes. */
  const sosBouton = useRef<React.ComponentRef<typeof Pressable>>(null);
  /** REPROGRAMMATION-2 — the buyer reappeared after the window expired,
   *  before the founder fixed a passage: the rider goes back to the door
   *  road. A screen choice, never a custody claim (custody accepts the
   *  ordinary drop right then — on a pay-at-door course once this visit's
   *  accord is recorded, see `visitePorte`); a relaunch simply asks again. */
  const [clientRevenu, setClientRevenu] = useState(false);
  /** Phase 5 (pack R33, R35) — screen state only, never ledger state: he read
   *  the arrival screen, and the prepaid inspection, for this course and
   *  passage. Nothing is sent; a relaunch shows them again. */
  const [porteLue, setPorteLue] = useState<string | null>(null);
  const [remiseOuverte, setRemiseOuverte] = useState<string | null>(null);
  /** Pack R40 / R45 — a package's list and its outcomes are pages of this
   *  screen: turning them sends nothing, keyed to the package and passage. */
  const [colisVu, setColisVu] = useState<string | null>(null);
  const [bilanVu, setBilanVu] = useState<string | null>(null);
  /** Phase 7 (pack R46–R48) — what he picked on a problem page. Picking sends
   *  nothing; the page's one primary action records it. */
  const [raisonChoisie, setRaisonChoisie] = useState<string | null>(null);
  const [sceauChoisi, setSceauChoisi] = useState<'intact' | 'abime' | null>(null);
  const [refusChoisi, setRefusChoisi] = useState<'probleme' | 'avis' | null>(null);
  /** Phase 7 (pack R51, R52, R53) — pages read, keyed to the course and
   *  passage: her payment inside the wait, the new visit Séra fixed, and his
   *  last « Voir la prochaine action » that brought nothing new. */
  const [payeVu, setPayeVu] = useState<string | null>(null);
  const [passageVu, setPassageVu] = useState<string | null>(null);
  const [suiteLue, setSuiteLue] = useState<string | null>(null);
  /** Pack R56 — « Je suis chez le vendeur » turns the road home's first page
   *  (screen state, per course and passage; nothing is sent). */
  const [retourVu, setRetourVu] = useState<string | null>(null);
  /** Pack R58A — the refusal of the two keys he has read again past: the
   *  page gives way to the return's own page until a new answer comes. */
  const [blocageLu, setBlocageLu] = useState<CustodyAnswer | null>(null);
  /** Pack R37 — Séra's last word on her code was « payment not confirmed »:
   *  the wait stays on screen while « Actualiser l'autorisation » asks again.
   *  Her code is kept in memory for that one resend, never stored. */
  const [attenteAutorisation, setAttenteAutorisation] = useState(false);
  const dernierCode = useRef<string | null>(null);
  /**
   * Which door visit of this course the rider is on: 0 the first, one more
   * each time « Le client est là » takes him back to her door, or a next
   * passage reaches this phone while it stays open. A window that
   * passes into a reschedule ends custody's attempt and its one inspection
   * (custody-spine, rule 2), so on a pay-at-door course her accord is asked
   * again — and every inspection act carries the visit in its key, because
   * custody answers a command id it already holds with that id's recorded
   * answer: the first visit's « yes » would come back while the ledger holds
   * none, and her code would be refused.
   */
  const visitePorte = useRef(0);
  const cleVisite = useCallback((cle: string) => (visitePorte.current === 0 ? cle : `${cle}|visite-${visitePorte.current}`), []);
  /**
   * ═══ COLIS-FOURNISSEUR-1 — THE DOOR OF A PACKAGE, ONE ARTICLE AT A TIME ═══
   *
   * Decision (c), founder ruling 2026-09-23: at the door she may refuse one
   * article and keep the rest; the refused one goes back sealed on its own.
   * Each article's choice is its OWN custody act on its OWN ledger (the §6.3
   * inspection — accept, or her valid refusal with the seal question), and a
   * refused article is re-sealed for home at once in the course's return bag.
   * SCREEN state for this session only — what outlives a kill is the
   * SESSION's word (`colis.articles[].etat`: delivered, in the return bag,
   * home), and an article only kept here is simply asked again (custody
   * answers her recorded accord again, `duplicate: true`).
   */
  const [porteColis, setPorteColis] = useState<Record<string, { choix: 'garde' | 'refuse'; etape: 'inspection' | 'retour'; phase: ActPhase }>>({});
  /** The article whose « refused » seal question is open. */
  const [refusArticle, setRefusArticle] = useState<string | null>(null);
  /** RETOUR-CHANGEMENT-AVIS — why she gives it back: asked first, then (a problem) the seal question. */
  const [refusProbleme, setRefusProbleme] = useState(false);
  /** Articles this session handed over (the drop answered) before the session says so. */
  const [livresLocal, setLivresLocal] = useState<string[]>([]);
  /** Articles this session put in the return bag (the return answered) before the session says so. */
  const [retourLocal, setRetourLocal] = useState<string[]>([]);
  /** SAC-RETOUR-1 — the supplier confirmed once on this course: a seller key
   *  missing after that means the bag grew and waits for his next word. */
  const [retourDejaConfirme, setRetourDejaConfirme] = useState(false);
  /** Which articles the in-flight drop / return-open carries, read when it answers. */
  const remiseEnVol = useRef<string[]>([]);
  const retourEnVol = useRef<string[]>([]);
  /** `capturedAt` is part of the bundle custody FINGERPRINTS, so it is minted
   *  once per attempt and reused on retry — a moving clock would turn every
   *  retry into `command_id_reused_with_other_content`. */
  const capturedAtFor = useRef(new Map<string, string>());
  /**
   * ⚠ WHAT THIS PHONE REMEMBERS THE LEDGER SAID (verifier blocker A2, founder
   * ruling ③ « persisting act on the phone »). `act-memory.ts` was written,
   * tested and imported by NOBODY, so the harm it was built to prevent was
   * still live: an Android kill between an accepted verification and the seal
   * — routine on the 1 GB target class — put the rider back on the checklist
   * against a pickup code the spine had already spent, with no way back.
   *
   * It carries the ORDER, the STAGE and the attempt ids. Never the pickup
   * code, never the seal id, never the rider's own code.
   */
  const [rememberedOnPhone, setRemembered] = useState<ActStage>('none');
  /** A pickup check that may have reached Séra before a relaunch, its answer
   *  never heard: his answers come back, locked, and go again as the same act. */
  const [verifEnVol, setVerifEnVol] = useState<VerificationEnVol | null>(null);
  /** A check that may have reached Séra with no answer read yet: set by a lost
   *  answer or a restored record, ended only by Séra's own answer. A try that
   *  never left (offline, a dead code) leaves it standing. */
  const [verifDouteuse, setVerifDouteuse] = useState(false);
  /**
   * ⚠ VERIFIER BLOCKER A3 — MY RETRY REASONING WAS WRONG, AND IT POISONED THE
   * ACT. I minted the id once per mount and said that made retries safe.
   * Custody's idempotency is CONTENT-KEYED: `fingerprint()` hashes everything
   * except `command_id` and `at`, so the same id with ANY changed field is
   * `409 command_id_reused_with_other_content` — which my `readAnswer` maps to
   * « refused ». Measured on the shipped Worker: a rider mistypes the dictated
   * code, corrects it, and is told the LEDGER refused. Worse, `dwellSec` was
   * recomputed from `Date.now()` on every send, so even a byte-identical retry
   * after the 15 s timeout conflicted — and the ledger had ACCEPTED.
   *
   * THE ID NOW IDENTIFIES THE CONTENT, not the screen. A retry of the SAME
   * value reuses it (custody replays its recorded answer — a true, safe
   * retry); a CORRECTED value is a genuinely different act and gets a fresh
   * id. `attemptFor` keeps that mapping for the session.
   *
   * DWELL IS FROZEN WITH THE ATTEMPT for the same reason: it is part of the
   * fingerprint, so a moving number makes every retry a new conflict.
   */
  /**
   * ⚠ VERIFIER BLOCKER A7 — THE PROOF PHOTO IS REAL NOW, OR THE ACT DOES NOT
   * GO. Both refs used to be `ev-<uuid>`: pointers to a bundle that never
   * existed, defeating the spine's `no_evidence_refs` guard and writing a
   * dangling reference permanently into the hash-chained ledger. The ref is
   * now whatever the media bucket returned for bytes it actually stored — and
   * when there is no photo there is NO REF, so custody refuses the seal by
   * name instead of recording a fiction.
   */
  const evidence = useMemo(() => resolveEvidenceCapture(expoPhotoSource, net, baseLogistique), [net, baseLogistique]);
  const [verifyBundleId, setVerifyBundleId] = useState<string | null>(null);
  const [captureIssue, setCaptureIssue] = useState<CaptureOutcome | null>(null);
  const captureIssueKey = (issue: CaptureOutcome | null): string | undefined => {
    if (issue === null || issue.ok) return undefined;
    if (issue.reason === 'offline') return 'photo.offline';
    if (issue.reason === 'rejected') return 'photo.refused';
    // « Réessayez » would be false advice: this build has nowhere to send a photo.
    if (issue.reason === 'unconfigured') return 'photo.unconfigured';
    if (issue.reason === 'camera_refusee') return 'photo.camera_refusee';
    return 'photo.lost';
  };
  /** Generous — the rider is framing a parcel, not filling a form — but finite.
   *  Beyond this the screen unlocks and says the photo did not arrive. */
  const CAPTURE_DEADLINE_MS = 120_000;
  const [capturing, setCapturing] = useState(false);
  const takePhoto = useCallback(
    (keep: (art: { ref: string; sha256: string | null; mimeType: string }) => void) => {
      // His code as it stands at this tap: a code Séra replaced since an
      // earlier photo is never the one sent.
      const code = signInState.kind === 'signed_in' ? signInState.code : null;
      setCaptureIssue(null);
      setCapturing(true);
      /**
       * ⚠ A CAMERA THAT NEVER ANSWERS MUST NOT LOCK THE SCREEN. While
       * `capturing` is true the photo button gives way to « Un instant… » and
       * the send is disabled — so a `launchCameraAsync` that never settles (a
       * killed camera app, a permission dialog the OS loses) left the rider
       * with a screen they could not use and no way out. Every other network
       * call in this app is bounded; this one was not.
       */
      let settled = false;
      const giveUp = setTimeout(() => {
        if (settled) return;
        settled = true;
        setCapturing(false);
        setCaptureIssue({ ok: false, reason: 'unreachable' });
      }, CAPTURE_DEADLINE_MS);
      void evidence.captureAndUpload(code).then((outcome) => {
        if (settled) return;
        settled = true;
        clearTimeout(giveUp);
        setCapturing(false);
        if (outcome.ok) keep({ ref: outcome.ref, sha256: outcome.sha256, mimeType: outcome.mimeType });
        // His code refused is every act's 401 (pack R67): back to the code
        // field, and nothing is said about the photo.
        else if (outcome.reason === 'unauthorized' && code !== null) codeMort(code);
        // Cancelled is the rider's own decision — say nothing about it.
        else if (outcome.reason !== 'cancelled') setCaptureIssue(outcome);
      }, () => {
        if (settled) return;
        settled = true;
        clearTimeout(giveUp);
        setCapturing(false);
        setCaptureIssue({ ok: false, reason: 'unreachable' });
      });
    },
    [evidence, signInState, codeMort],
  );

  const attempts = useRef(new Map<string, { id: ReturnType<typeof mintActId>; cle: string; dwellSec: number }>());
  /**
   * ⚠ VERIFIER BLOCKER A6 — THIS CLOCK STARTED AT THE WRONG MOMENT. It was
   * `useRef(Date.now())`, initialised on FIRST RENDER — app launch, which on a
   * wired build is before the rider has even signed in — and never reset. A
   * rider who opened the app at 08:00, rode to the stall and verified at 08:25
   * after a careful three-minute inspection recorded `dwellSec ≈ 1500`, and
   * `PICKUP_VERIFICATION_POLICY_V1` (targets 120–240 s) wrote `withinTarget:
   * false` permanently against them; a relaunch just before verifying recorded
   * ~30 s. The number measured nothing, and it goes into a hash-chained ledger.
   *
   * It then moved to the course's OFFER, which still counted the whole ride to
   * the stall. It now starts on the first session read that hands this order's
   * pickup code to the phone: logistics serves it only once the supplier
   * confirmed the handover at the stall, so that is when the check becomes
   * answerable. After a relaunch it starts again at that first read — never at
   * an earlier instant the phone cannot know. Still frozen with the attempt,
   * because it is part of custody's fingerprint and a moving number makes
   * every retry a conflict.
   */
  const dwellStart = useRef<number>(Date.now());
  const attemptFor = useCallback((key: string) => {
    const held = attempts.current.get(key);
    if (held !== undefined) return held;
    const fresh = {
      id: mintActId(),
      // COLIS-FOURNISSEUR-1 — the attempt's own key: each other article of a
      // package gets its id minted under `${cle}|<orderId>`, for this attempt.
      cle: key,
      // Measured, then FROZEN with this attempt — the policy records whether
      // the real dwell fell in its 120–240 s target, so it must not drift
      // between a send and its retry.
      dwellSec: Math.max(0, Math.round((Date.now() - dwellStart.current) / 1000)),
    };
    attempts.current.set(key, fresh);
    return fresh;
  }, []);
  /** Forget an attempt so the next tap is a FRESH act — and, for a package,
   *  every article's id minted under it (`${key}|<orderId>`) with it. */
  const oublierTentative = useCallback((key: string) => {
    for (const k of [...attempts.current.keys()]) {
      if (k === key || k.startsWith(`${key}|`)) attempts.current.delete(k);
    }
  }, []);
  /** Her code lives in memory only while it can still serve: the wait's
   *  resend, and the attempts keyed by it. A new visit or another course
   *  forgets it. */
  const oublierCodesRemise = useCallback(() => {
    dernierCode.current = null;
    for (const k of [...attempts.current.keys()]) {
      if (k.startsWith('drop|')) attempts.current.delete(k);
    }
  }, []);

  const riderCode = signInState.kind === 'signed_in' ? signInState.code : null;
  const liveSession = signInState.kind === 'signed_in' ? signInState.session : null;
  /**
   * « Je ne peux pas » that Séra took — its 200, or a read that no longer
   * offers him the course after an answer with none: the offer leaves the
   * screen at once and for good. A read that left before his answer still
   * carries it, and must not draw it again.
   */
  const [courseLaissee, setCourseLaissee] = useState<string | null>(null);
  const liveAssignment =
    signInState.kind === 'signed_in' && signInState.session.assignment?.assignmentId !== courseLaissee ? signInState.session.assignment : null;
  /**
   * COLIS-FOURNISSEUR-1 — the package this course carries, or null. The
   * whole-bag gestures (verification, seal, road, door evidence, « Un
   * souci ? », a return decided for the whole bag) go to every article still
   * in play; a course carrying one order is a list of one, and walks the road
   * exactly as before.
   */
  const colis = liveAssignment?.colis ?? null;
  const ordresEnCoursCle =
    liveAssignment === null
      ? ''
      : colis === null
        ? liveAssignment.orderId
        : colis.articles.filter((a) => a.etat === 'en_cours').map((a) => a.orderId).join('|');
  const ordresEnCours = useMemo(() => (ordresEnCoursCle === '' ? [] : ordresEnCoursCle.split('|')), [ordresEnCoursCle]);
  /** One gesture, each article's own act under its own id (see colis-acts). */
  const surColis = useCallback(
    (
      ordres: readonly string[],
      premier: { readonly id: ReturnType<typeof mintActId>; readonly cle: string },
      acte: (orderId: string, commandId: ReturnType<typeof mintActId>) => Promise<CustodyAnswer>,
      tenu: (answer: CustodyAnswer) => boolean,
      options?: Parameters<typeof surChaqueArticle>[4],
    ) => surChaqueArticle(ordres, (orderId, rang) => (rang === 0 ? premier.id : attemptFor(`${premier.cle}|${orderId}`).id), acte, tenu, options),
    [attemptFor],
  );
  /**
   * COLIS-FOURNISSEUR-1 — what she chose for each article at the door, the
   * SESSION's word first (delivered, in the return bag, home — custody's own
   * wires, as logistics heard them), then this session's (the drop or the
   * return answered, an accord the ledger holds). An article with none of
   * these is still to be shown to her.
   */
  const choixArticle = (a: ArticleColis): 'garde' | 'refuse' | 'annulee' | null => {
    if (a.etat === 'livree' || livresLocal.includes(a.orderId)) return 'garde';
    if (a.etat === 'en_retour' || a.etat === 'retournee' || retourLocal.includes(a.orderId)) return 'refuse';
    const p = porteColis[a.orderId];
    // Shop+ cancelled this order after the seal: custody refuses its door acts
    // by name, so it is set aside (pack §06: each article of a mixed package
    // waits for Séra's own decision) and her other articles carry on.
    if (p !== undefined && p.phase.kind === 'answered' && p.phase.answer.kind === 'refused' && p.phase.answer.reason === 'order_cancelled') return 'annulee';
    if (p !== undefined && p.choix === 'garde' && p.phase.kind === 'answered' && inspectionHeld(p.phase.answer)) return 'garde';
    return null;
  };
  /** The articles he carries: one left at its supplier (`non_enlevee`) is
   *  never shown at her door, counted in his bag, or waited on. */
  const articlesPortes = colis === null ? [] : colis.articles.filter((a) => a.etat !== 'non_enlevee');
  const articlesIndecis = articlesPortes.filter((a) => choixArticle(a) === null);
  /** What still rides with him: not handed over to her, not back at its supplier. */
  const avecLui = articlesPortes.filter((a) => a.etat !== 'livree' && a.etat !== 'retournee' && !livresLocal.includes(a.orderId));
  /**
   * Part of the package rides home — an article in the return bag or already
   * handed back, on logistics' own word for each article (`colis.articles[].etat`,
   * from its `colisVue`), or on this phone's own return answered before
   * custody's message reached logistics. It is the same fact behind the desk's
   * « retour seul » (logistics' `colisEnRetour`): no new passage is fixed over
   * this package.
   */
  const colisRepartEnPartie =
    colis !== null && colis.articles.some((a) => a.etat === 'en_retour' || a.etat === 'retournee' || retourLocal.includes(a.orderId));
  /** Kept, and not yet handed over — what the buyer's one code gives her. */
  const aRemettreIds =
    colis === null
      ? []
      : colis.articles
          .filter((a) => choixArticle(a) === 'garde' && a.etat !== 'livree' && !livresLocal.includes(a.orderId))
          .map((a) => a.orderId);
  /** Set aside at her door (cancelled after the seal): still his, never hers. */
  const annuleesIds = colis === null ? [] : articlesPortes.filter((a) => choixArticle(a) === 'annulee').map((a) => a.orderId);
  /** In the return bag and not yet handed back — what the two keys give back. */
  const enRetourIds =
    colis === null
      ? []
      : colis.articles
          .filter((a) => a.etat !== 'retournee' && (a.etat === 'en_retour' || retourLocal.includes(a.orderId)))
          .map((a) => a.orderId);
  /** Nothing decided at this door yet — « Un souci ? » is still about the whole bag. */
  const aucunChoixColis =
    colis !== null &&
    articlesPortes.every((a) => a.etat === 'en_cours' && !retourLocal.includes(a.orderId) && porteColis[a.orderId] === undefined);
  /**
   * What the whole-bag ladder (« Un souci ? », its window, the road home)
   * acts on: the whole bag before anything is decided at this door; after,
   * only what she kept and still holds — a refused article is already in the
   * return bag on its own (verifier M4: she kept it, cannot pay for it).
   */
  const ordresEchelle = colis === null || aucunChoixColis ? ordresEnCours : aRemettreIds;
  /** Her accord, held on every order the ladder acts on — in a bag it is
   *  recorded article by article, so a kept article carries it. */
  const accordTenu = colis === null ? inspectionIsHeld(inspectionPhase) : ordresEchelle.length > 0 && ordresEchelle.every((id) => aRemettreIds.includes(id));
  /** The package's door is still the rider's screen: an article to show, or kept ones to hand over. */
  const colisPorteDue = colis !== null && (articlesIndecis.length > 0 || aRemettreIds.length > 0);
  const assignmentLines = liveAssignment === null ? null : landmarkLines(liveAssignment.location);
  /** The area alone — what an offered course carries of her place. */
  const zoneProposee = zoneDuLieu(liveAssignment?.location);
  /**
   * GEO-SERA-1 (founder, 2026-08-31) — the buyer's confirmed point becomes
   * the ONE « Itinéraire » act on the landmark card: it opens the phone's
   * GPS in directions mode on her exact coordinates. A universal maps URL,
   * deterministic (Law 5 — Séra computes no route; the phone's own GPS
   * does), and the words stay the guide (SE0.3: the pin never leads). No
   * pin, no row — absence is lawful and silent.
   */
  const pinCourse = liveAssignment === null ? null : pinItineraire(liveAssignment.location);
  const itineraireCourse = useMemo(
    () =>
      pinCourse === null
        ? undefined
        : {
            label: t('assignment.itineraire'),
            nom: t('assignment.itineraire_ouvrir'),
            aide: t('assignment.itineraire_aide'),
            onPress: () => ouvrirGps(pinCourse),
          },
    [pinCourse === null ? null : `${pinCourse.lat},${pinCourse.lng}`],
  );

  /**
   * ═══ THE SUPPLIER'S SHOP (founder, 2026-12-24) ═══
   *
   * Where the parcel is fetched — and brought back to on a return: the same
   * landmark card as hers, its own itinerary, and one call to the phone on the
   * supplier's card. The number is shown too, for a phone that cannot dial.
   * Not the masked relay: that promise is the buyer's, and stays hers.
   * Called as functions, like `RepereVoix`, so a poll never remounts them.
   */
  const boutique = liveAssignment?.boutique ?? null;
  const lignesBoutique = boutique === null ? null : landmarkLines(boutique.location);
  const pinBoutique = boutique === null ? null : pinItineraire(boutique.location);
  const zoneBoutique = zoneDuLieu(boutique?.location);
  const BoutiqueAppel = (): React.JSX.Element | null =>
    boutique === null || boutique.telephone === '' ? null : (
      <>
        <FasoSecondaryButton
          label={t('boutique.appeler')}
          onPress={() => void Linking.openURL(`tel:${boutique.telephone.replace(/[^+\d]/g, '')}`)}
        />
        {/* On a narrow phone a number written with spaces moves to the next line whole. */}
        <FasoBody>{`${t('boutique.telephone')} ${boutique.telephone.replace(/ /g, '\u00a0')}`}</FasoBody>
      </>
    );
  const BoutiqueLieu = (): React.JSX.Element | null =>
    lignesBoutique === null ? null : (
      <FasoLandmarkCard
        zone={lignesBoutique[2]}
        lines={lignesBoutique}
        repereLabel={t('boutique.repere')}
        indicationsLabel={t('repere.indications')}
        itineraire={
          pinBoutique === null
            ? undefined
            : {
                label: t('boutique.itineraire'),
                nom: t('boutique.itineraire_ouvrir'),
                aide: t('boutique.itineraire_aide'),
                onPress: () => ouvrirGps(pinBoutique),
              }
        }
      />
    );

  /**
   * ═══ COURSE-BRIEF — what the rider SEES and HEARS about this course ═══
   *
   * FOUNDER ORDER (2026-08-09): the buyer's repère voice note and the
   * supplier's readiness photos now ride the course (Séra's task brief), and
   * this is where they surface. Photo pointers become URLs only against the
   * app's OWN media base — nothing the server says can point this phone
   * elsewhere. The voice note is heard through Séra's rider door, on his code,
   * once he accepted (below).
   */
  const repereAudio = useMemo(() => resolveRepereAudio(), []);
  /**
   * VOIX-ÉTAT-2 (founder 2026-08-09): « the button is not displaying the pause
   * sign and the seconds are not counting ». This state used to be a single
   * boolean the SCREEN set on tap and nothing ever cleared — so the row claimed
   * « en lecture » after the note had finished, and had no seconds to show at
   * all. It now comes from the player itself (`subscribe`), which is the only
   * thing that knows whether sound is actually coming out of the phone.
   */
  const [repereEtat, setRepereEtat] = useState<RepereAudioEtat>({ playing: false, seconds: 0, echec: false });
  useEffect(() => {
    if (repereAudio === null) return undefined;
    return repereAudio.subscribe(setRepereEtat);
  }, [repereAudio]);
  // ⚠ KEYED ON THE REF VALUES, NOT THE SESSION OBJECT. `/rider/moi` replaces
  // that object every 20 s poll, so keying on it rebuilt these on every poll
  // and remounted the <Image> subtree — on a 1 GB Android over 2G.
  const repereRef = liveAssignment?.repereAudioRef ?? null;
  const preuveKey = (liveAssignment?.preuvePhotoRefs ?? []).join('|');
  /**
   * The buyer's voice is heard through Séra's own door, on HIS code, in a
   * header — never an open link, never a code in a URL. Logistics sends the
   * ref only on a course he accepted; the door answers only that course's
   * note. The ref here says « there is a note »; it never builds the URL.
   */
  const repereUrl = useMemo(() => {
    if (repereRef === null || baseLogistique === '' || riderCode === null) return null;
    return `${baseLogistique.replace(/\/+$/, '')}/rider/repere-audio`;
  }, [repereRef, riderCode, baseLogistique]);
  const repereCle = liveAssignment === null ? null : `${liveAssignment.assignmentId}|${repereRef ?? ''}`;
  const preuveUrls = useMemo(
    () =>
      (preuveKey === '' ? [] : preuveKey.split('|'))
        .map((r) => mediaUrl(baseMedia, r))
        .filter((u): u is string => u !== null),
    [preuveKey, baseMedia],
  );
  /**
   * The note stops when the card that offered it goes away — on ACCEPT, on a
   * course ending, and on unmount. The first cut only cleaned up on unmount,
   * which in an RN app means process death: a rider tapped « Écouter », then
   * « Accepter », and the buyer's voice kept playing with no control left on
   * screen to stop it.
   */
  /**
   * ⚠ « THE CARD THAT OFFERED IT » IS NOW THE WHOLE COURSE (founder,
   * 2026-08-15). This read `status !== 'acknowledged'`, which stopped the note
   * on ACCEPT — correct while the row lived only on the proposal, and wrong the
   * moment the row followed the rider onto the road: it would have cut the
   * buyer's directions mid-sentence.
   *
   * ⚠ AND IT IS NOT SIMPLY « there is a course ». The three rungs of the SE1
   * ladder above the assignment arms — not certified, privacy not acknowledged,
   * off shift — render NO voice row while `liveAssignment` stays non-null, so a
   * rider who tapped « Écouter » and then went off shift would hear the buyer's
   * voice with nothing on screen to stop it: the exact failure the stop effect
   * was written for. The predicate mirrors that ladder, so the rule it encodes
   * is unchanged — the note stops when the control that governs it leaves the
   * screen.
   *
   * ⚠ AND THE ROW LIVES ONLY ON AN ACCEPTED COURSE (her voice comes with
   * « Accepter »). A course taken back and replaced by an OFFERED one inside
   * one poll leaves `liveAssignment` non-null with no voice row on screen, so
   * the status is part of the predicate too.
   */
  const repereVisible =
    liveAssignment !== null &&
    liveAssignment.status === 'acknowledged' &&
    liveSession !== null &&
    liveSession.certified &&
    liveSession.privacyAckOk &&
    onShiftFromSession(liveSession.shift) !== false;
  useEffect(() => {
    // `stop()` reports its own rest state through the subscription, so the row
    // goes back to « Écouter » without this screen having to assert it.
    if (!repereVisible) repereAudio?.stop();
  }, [repereVisible, repereAudio]);
  useEffect(() => () => repereAudio?.stop(), [repereAudio]);

  /**
   * « Écouter le repère » — rendered ONLY when there is a note AND something
   * that can play it; a control that cannot work is never drawn.
   *
   * ⚠ CALLED AS `{RepereVoix()}`, NEVER `<RepereVoix />` (verifier, 2026-08-09).
   * Its identity changes whenever `repereEtat` does — twice a second while a
   * note plays — and React treats a new component TYPE as a different element:
   * it would unmount and remount the Pressable + SVG subtree on every status
   * tick, on a 1 GB Android. Calling it returns the element tree into the
   * parent's own render, which reconciles by position and remounts nothing.
   */
  const RepereVoix = useCallback((): React.JSX.Element | null => {
    // No note on this course — a lawful absence. The card simply has no voice row.
    if (repereUrl === null) return null;
    /**
     * ⚠ A NOTE EXISTS AND NOTHING CAN PLAY IT — SAY SO (founder, 2026-08-09:
     * « i still do not see the audio on the sera app for the rider »).
     *
     * `resolveRepereAudio()` returns null when `require('expo-audio')` throws,
     * and it throws on any binary built before expo-audio was added: the module
     * runs `requireNativeModule('ExpoAudio')` at module scope, and an OTA
     * update ships JavaScript — it cannot register native code. The old guard
     * folded that FAULT into the same silence as « this course has no note », so
     * the rider saw an empty space with no cause and the founder could not tell
     * the two apart. Neither could I, until I read the module.
     *
     * « A control that cannot work is never drawn » was the right instinct for a
     * BUTTON; applied to a missing capability it hid a broken build. An honest
     * state names what exists, what cannot happen, and what to do instead — and
     * the written repère is right above this line, so the rider is never stuck.
     */
    if (repereAudio === null) return <FasoBody>{t('repere.voix_indisponible')}</FasoBody>;
    return (
      <>
      <FasoVoicePlayRow
        label={t(repereEtat.playing ? 'repere.voix_pause' : 'repere.voix_ecouter')}
        // Blank until the note has actually run: « 0:00 » before the first tap
        // would be a clock claiming a position in a note nobody has started.
        time={repereEtat.playing || repereEtat.seconds > 0 ? dureeVoix(repereEtat.seconds) : ''}
        playing={repereEtat.playing}
        onPress={() => {
          // The pause glyph has to MEAN something when the rider taps it.
          if (repereEtat.playing) {
            repereAudio.pause();
            return;
          }
          void repereAudio
            .play(repereUrl, { Authorization: `Bearer ${riderCode ?? ''}` }, repereCle ?? repereUrl)
            .catch(() => repereAudio.stop());
        }}
      />
      {/* VOIX-MUETTE — the player NAMED a failure (bad ref, dead network):
          say so under the row instead of an eternal « Écouter » (founder,
          2026-08-09: « I am not hearing anything »). */}
      {repereEtat.echec ? <FasoBody>{t('repere.voix_echec')}</FasoBody> : null}
    </>
    );
  }, [repereUrl, repereAudio, repereEtat, riderCode, repereCle]);

  /** The supplier's readiness photos — what the check-up is answered against. */
  const PreuvePhotos = useCallback((): React.JSX.Element | null => {
    if (preuveUrls.length === 0) return null;
    return (
      <FasoCard>
        <FasoBody>{t('preuve.titre')}</FasoBody>
        {preuveUrls.map((u) => (
          <Image
            key={u}
            source={{ uri: u }}
            // Capped like every other proof photo in this ecosystem: the PHOTO
            // is bounded, never the screen (founder report 2026-08-08).
            style={styles.preuvePhoto}
            resizeMode="cover"
          />
        ))}
      </FasoCard>
    );
  }, [preuveUrls]);
  const dwellOrderId = liveAssignment?.orderId ?? null;
  const dwellAssignmentId = liveAssignment?.assignmentId ?? null;
  const courseCourante = dwellOrderId === null || dwellAssignmentId === null ? null : `${dwellOrderId}|${dwellAssignmentId}`;
  /** The course this session's act phases belong to. A new course is known
   *  one render before its phases are reset; until then the old course's
   *  answers must neither be remembered for it nor fire its seal. */
  const [phasesDe, setPhasesDe] = useState<string | null>(null);
  const phasesDeCetteCourse = phasesDe !== null && phasesDe === courseCourante;
  /** The course on screen now, for an answer that lands later than the read
   *  that replaced its course (pack 02: ids must match before a late response
   *  is applied). Assigned during render, the app's latest-ref pattern. */
  const courseAffichee = useRef<string | null>(null);
  courseAffichee.current = courseCourante;
  /**
   * The rung every screen reads: what this phone remembers the ledger said,
   * floored by the session's word that custody places the package with him
   * (`rememberedWithSession` — never above 'custody_taken', never written to
   * the phone). A phone that kept nothing resumes on the road, one `deja`
   * answer below where custody is, never on the stall's checklist.
   */
  const remembered = rememberedWithSession(rememberedOnPhone, liveSession?.manifest.currentStop ?? null, dwellOrderId);
  const codeRemis = (liveAssignment?.codeVerification ?? null) !== null;
  const horlogePour = useRef<string | null>(null);
  useEffect(() => {
    // Started ONCE per order, at the read that hands over its code: a second
    // course starts its own clock, while later reads — or a new rider code
    // typed mid-check, which empties the course for a moment — do NOT restart
    // it under a rider who is mid-inspection.
    if (dwellOrderId === null || !codeRemis || horlogePour.current === dwellOrderId) return;
    horlogePour.current = dwellOrderId;
    dwellStart.current = Date.now();
  }, [dwellOrderId, codeRemis]);
  /**
   * ⚠ THE ACT PHASES BELONG TO ONE COURSE. They were never reset when the
   * assignment changed — tolerable while every act was a TAP, and not now that
   * the seal fires from an effect: a rider reassigned while `sealPhase` was
   * still idle would have `beginCustody` fired for order B carrying order A's
   * accepted verification. The spine refuses that closed
   * (`verification_not_accepted`, BEFORE the seal is consumed — nothing is
   * burned), but it writes a spurious refused command into B's log and lands
   * the rider on a screen for an act that never made sense.
   *
   * Resetting on the ORDER also gives the auto-seal a legitimate second life:
   * a new course gets a fresh, idle phase instead of inheriting a spent one.
   *
   * ⚠ ALL SIX PHASES, AND THE THREE VALUES THEY LEAVE BEHIND. This list was
   * four when only the seal fired by itself; the door's bundle fires by itself
   * too now, and the omissions were not cosmetic:
   *
   *   · `evidencePhase` — a rider pulled off course A at the door and given B
   *     kept A's arrival, A's `livraisonIds` and A's seal, so the effect POSTed
   *     **A's chain ids to B's custody object**. The spine refuses that closed
   *     (`evidence_chain_mismatch`) so nothing moves, but it writes a spurious
   *     refused command into B's log and poisons the phase.
   *   · `dropPhase` — worse, and PRE-EXISTING: `dropDone(dropPhase)` stayed
   *     true across courses, so the « Livré. Merci. » celebration rendered for
   *     course B the moment its seal registered. A false delivery claim, on
   *     screen, over a package still in the rider's hands.
   *   · `livraisonIds` / `sealSaisi` / `verifyBundleId` — the values the acts
   *     compose from. Carrying one course's ids into the next is how the two
   *     above became reachable at all.
   */
  useEffect(() => {
    setVerifyPhase(ACT_IDLE);
    setSealPhase(ACT_IDLE);
    setDepartPhase(ACT_IDLE);
    setArrivePhase(ACT_IDLE);
    setEvidencePhase(ACT_IDLE);
    setDropPhase(ACT_IDLE);
    // RETOUR-VIVANT-1 — the ladder and the road home belong to one course
    // too: a rider reassigned mid-return must not carry course A's open
    // window, its return, or its half-typed refusal onto course B.
    setRefusalPhase(ACT_IDLE);
    setExpirePhase(ACT_IDLE);
    setReturnOpenPhase(ACT_IDLE);
    setHandoverPhase(ACT_IDLE);
    // The stall's checklist and her accord at the door are one course's too:
    // course B starts with nothing ticked and no accord noted.
    setChecks({});
    setInspectionPhase(ACT_IDLE);
    setRaisonOuverte(false);
    setReessaiEnCours(false);
    setRefusValideOuvert(false);
    setClientRevenu(false);
    visitePorte.current = 0;
    setLivraisonIds(null);
    setSealSaisi(null);
    setVerifyBundleId(null);
    // COLIS-FOURNISSEUR-1 — the door of one package never leaks onto the next.
    setPorteColis({});
    setColisVu(null);
    setBilanVu(null);
    setRefusArticle(null);
    setRefusProbleme(false);
    setLivresLocal([]);
    setRetourLocal([]);
    setRetourDejaConfirme(false);
    // Her code was this course's: it leaves memory with it.
    oublierCodesRemise();
    // The same order given again is a new course (after « Le coursier ne
    // revient pas »): its acts start over, even between two polls.
    setPhasesDe(courseCourante);
  }, [courseCourante]);
  /**
   * A course that leaves the session without this phone hearing it end —
   * taken back, closed, or forgotten by the book — is said, never silent:
   * « Séra a repris cette course » when the ledger never placed the package
   * with him, « Séra a fermé cette course » when it did. A course this phone
   * saw end needs neither. Kept per course, because the celebration's
   * « Revenir en service » clears the drop's phase before the course leaves.
   *
   * Its end is said until HE closes it (FIN-DITE-1): the book closes the
   * course within seconds of « Livré. Merci. » or « Colis rendu au vendeur. »,
   * and the next read takes the page away. That word then stands on the card
   * of the course that left. Pressing « Revenir en service » is having read it.
   * With the next parcel in his hands it goes by itself: at the next door it
   * would read as said of that one.
   */
  /**
   * Is the parcel his? The seal's own answer, or Séra's read. A seal whose
   * answer was lost (or refused, then sent again from elsewhere) leaves this
   * phone's answer short of custody while Séra's session already names her
   * door: the read is the fresher word and wins, so « Scellé non confirmé »
   * and the supplier as holder never stand over a parcel Séra placed with him.
   * Not on a package: the read names her door once ANY article is held, so it
   * would cover an article whose seal did not land; there « Réessayer » sends
   * every article's seal again under its own id, and custody replays the rest.
   */
  const colisTenu =
    packageIsHeld(sealPhase, remembered) ||
    (colis === null &&
      rememberedWithSession('none', liveSession?.manifest.currentStop ?? null, dwellOrderId) === 'custody_taken');
  const courseTenue = colisTenu;
  // A package is not at its end while an article of it is still his: one
  // riding home after her code, or one cancelled after the seal.
  const finAffichee: FinDeCourse | null =
    annuleesIds.length > 0
      ? null
      : dropDone(dropPhase)
        ? enRetourIds.length > 0
          ? null
          : 'livree'
        : returnDone(handoverPhase)
          ? colis === null
            ? 'rendue'
            : 'reglee'
          : null;
  const courseFinie =
    finAffichee !== null ||
    (verifyPhase.kind === 'answered' && verifyPhase.answer.kind === 'recorded' && !maySeal(verifyPhase));
  const finLue = useRef<FinDeCourse | null>(null);
  const connecte = liveSession !== null;
  const riderIdSession = liveSession?.riderId ?? null;
  const derniereCourse = useRef<{ code: string; orderId: string; tenue: boolean; finie: boolean; fin: FinDeCourse | null } | null>(null);
  const [courseQuittee, setCourseQuittee] = useState<CourseQuittee>(null);
  /** R15 — the course offered on screen and its answer-by time (Séra's, never
   *  a phone timer), and the book's own reason when it refused his answer —
   *  his accord or his « Je ne peux pas »: a course that leaves before he held
   *  it is told by its own fact. */
  const offreVue = useRef<{ id: string; avant: string | null } | null>(null);
  const refusAccord = useRef<{ id: string; refus: 'unknown_assignment' | 'not_active' | 'autre' } | null>(null);
  const [raisonIndispo, setRaisonIndispo] = useState<'delai' | 'refus' | 'reprise'>('reprise');
  /** The card about a course that left, with its reason fixed in the same
   *  render — the line never changes under his eyes as the clock passes the
   *  answer-by time later. His accord refused by name for anything but « no
   *  longer active » means the course is not his to take; past Séra's
   *  answer-by time (by the phone's clock), it went back by the clock;
   *  anything else is Séra taking it back. */
  const quitter = useCallback((k: CourseQuittee) => {
    if (k === 'reprise') {
      const o = offreVue.current;
      const r = refusAccord.current;
      setRaisonIndispo(
        o !== null && r !== null && r.id === o.id && r.refus !== 'not_active'
          ? 'refus'
          : o !== null && o.avant !== null && Date.now() >= Date.parse(o.avant)
            ? 'delai'
            : 'reprise',
      );
    }
    // An end he has not closed outlives the read that brings the next course.
    setCourseQuittee((c) => k ?? (finDite(c) ? c : null));
  }, []);
  const ligneIndispo = t(raisonIndispo === 'refus' ? 'course.plus_pour_vous' : raisonIndispo === 'delai' ? 'course.delai_passe' : 'service.course_reprise');
  // One phone, riders in turn: the card about a course is said to its own
  // rider only. Another rider signing in starts with no card; the same rider
  // signing in again keeps his.
  const riderDuTelephone = useRef<string | null>(null);
  useEffect(() => {
    if (riderIdSession === null) return;
    if (riderDuTelephone.current !== null && riderDuTelephone.current !== riderIdSession) setCourseQuittee(null);
    riderDuTelephone.current = riderIdSession;
    // And what the phone kept of another rider's course goes, even after a
    // kill — queued in the record's lane before this rider's own course is
    // written to it, by the effects below.
    void forgetCourseOfOtherRider(derniereCourseStore, actMemoryStore, riderIdSession).catch(() => setPersistFailed(true));
  }, [riderIdSession, derniereCourseStore, actMemoryStore]);
  // After a kill the memory above is empty: the phone's own record of the
  // course it last carried says the card — for this rider only, by his id.
  useEffect(() => {
    if (!connecte || riderIdSession === null || dwellOrderId !== null) return;
    let live = true;
    void loadDerniereCourse(derniereCourseStore, riderIdSession).then(
      (course) => {
        if (live && course !== null && !course.finie) quitter(course.tenue ? 'fermee' : 'reprise');
      },
      // Unreadable memory is no memory — never a crash on a rider's launch.
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [connecte, riderIdSession, dwellOrderId, derniereCourseStore, quitter]);
  useEffect(() => {
    // A sign-in under way empties the course for a moment: not the course leaving.
    if (riderCode === null || !connecte) return;
    const avant = derniereCourse.current;
    const dite =
      avant === null || avant.code !== riderCode
        ? null
        : !avant.finie
          ? avant.tenue ? 'fermee' : 'reprise'
          : avant.fin === finLue.current ? null : avant.fin;
    if (dwellOrderId !== null) {
      const meme = avant !== null && avant.code === riderCode && avant.orderId === dwellOrderId;
      // A course that comes in the read where the last one left still stands
      // over that one's phases for one render: it takes neither its parcel nor its end.
      const course = {
        code: riderCode,
        orderId: dwellOrderId,
        tenue: (phasesDeCetteCourse && courseTenue) || (meme && avant.tenue),
        finie: (phasesDeCetteCourse && courseFinie) || (meme && avant.finie),
        fin: phasesDeCetteCourse ? finAffichee : null,
      };
      derniereCourse.current = course;
      if (riderIdSession !== null) {
        const riderId = riderIdSession;
        garderEtape('course', () => rememberDerniereCourse(derniereCourseStore, { orderId: course.orderId, riderId, tenue: course.tenue, finie: course.finie }));
      }
      // Another course in the same read: what the one that left has to say is still said, above the new one.
      if (!meme) {
        finLue.current = null;
        quitter(dite);
      } else if (course.tenue) setCourseQuittee((c) => (finDite(c) ? null : c));
      return;
    }
    derniereCourse.current = null;
    finLue.current = null;
    if (dite !== null) quitter(dite);
  }, [riderCode, connecte, dwellOrderId, phasesDeCetteCourse, courseTenue, courseFinie, finAffichee, riderIdSession, derniereCourseStore, garderEtape, quitter]);
  /**
   * The course ends on this phone by his own answer: no card says Séra took it
   * back, and the phone's record of it is finished, so a relaunch never brings
   * the card back. The record is marked before the read that takes the course
   * away is drawn.
   */
  const laisserCourse = useCallback((assignmentId: string, orderId: string) => {
    const avant = derniereCourse.current;
    if (avant !== null && avant.orderId === orderId && riderIdSession !== null) {
      derniereCourse.current = { ...avant, finie: true };
      const riderId = riderIdSession;
      garderEtape('course', () => rememberDerniereCourse(derniereCourseStore, { orderId, riderId, tenue: avant.tenue, finie: true }));
    }
    setCourseLaissee(assignmentId);
  }, [riderIdSession, derniereCourseStore, garderEtape]);
  const colisGardes = liveSession?.manifest.custodyCount ?? 0;
  useEffect(() => {
    if (liveAssignment === null) return;
    offreVue.current = liveAssignment.status === 'acknowledged' ? null : { id: liveAssignment.assignmentId, avant: liveAssignment.ackDeadline };
  }, [liveAssignment]);
  /** R16 — « Continuer le ramassage » opens the pickup for this course; until
   *  then an accepted course whose pickup has not begun shows the way there.
   *  The screen's choice only: no act, no arrival recorded. */
  const [ramassageOuvert, setRamassageOuvert] = useState<string | null>(null);
  /** R19 — the stall read again on his tap while the supplier had not yet
   *  confirmed: the code gives way to the wait. Kept per course. */
  const [attenteRelue, setAttenteRelue] = useState<string | null>(null);
  /** R21 — the supplier's photos opened over the check (per course); the
   *  answers stay where he left them. */
  const [photosOuvertes, setPhotosOuvertes] = useState<string | null>(null);
  /** R25/R26 « Retour à la course » — the check shown again over THIS answer;
   *  the next answer brings its own screen back. */
  const [revoirVerif, setRevoirVerif] = useState<ActPhase | null>(null);
  /** R26 — « Retour au service » read the session and the course was still there. */
  const [refusRelu, setRefusRelu] = useState<string | null>(null);
  const finDeServiceAutorisee = liveSession?.manifest.finDeServiceAutorisee === true;
  // After the reset above, so a course that arrives already confirmed keeps its flag.
  const retourConfirmeAt = liveAssignment?.retourConfirmeAt ?? null;
  useEffect(() => {
    if (retourConfirmeAt !== null) setRetourDejaConfirme(true);
  }, [retourConfirmeAt]);

  /**
   * ⚠ THE THREE HALVES OF RULING ③ — LOAD, REMEMBER, FORGET.
   *
   * LOAD: when this rider's order becomes known, ask the phone what stage the
   * LEDGER had reached for THAT order. `loadActMemory` refuses to hand back
   * another order's stage, so a new course can never inherit a seal screen —
   * nor the same order given again as a new course (after « Le coursier ne
   * revient pas »): the stage belongs to its assignment.
   */
  useEffect(() => {
    setVerifEnVol(null);
    setVerifDouteuse(false);
    if (dwellOrderId === null || dwellAssignmentId === null) {
      setRemembered('none');
      return;
    }
    // Nothing from the last course stands while this one's memory is read.
    setRemembered('none');
    let live = true;
    void loadActMemory(actMemoryStore, dwellOrderId, dwellAssignmentId).then(
      (memory) => {
        if (live) setRemembered(memory?.stage ?? 'none');
      },
      // Unreadable memory is no memory — never a crash on a rider's launch.
      () => {
        if (live) setRemembered('none');
      },
    );
    void loadVerificationEnVol(actMemoryStore, dwellOrderId, dwellAssignmentId).then(
      (enVol) => {
        // A record that does not answer every question of this version would
        // lock a page that can never send.
        if (!live || enVol === null || !POLICY_CHECK_IDS.every((id) => typeof enVol.checks[id] === 'boolean')) return;
        setVerifEnVol(enVol);
        setVerifDouteuse(true);
        setChecks(enVol.checks as Partial<Record<PolicyCheckId, boolean>>);
        setVerifyBundleId(enVol.bundle);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [dwellOrderId, dwellAssignmentId, actMemoryStore]);

  /**
   * REMEMBER: only ever what the LEDGER answered, never what was merely sent.
   * `sealScreenIsDue`/`packageIsHeld` read `phase.kind === 'answered'` first,
   * so writing a stage the server did not confirm would put a rider on a seal
   * screen for goods nobody accepted.
   */
  useEffect(() => {
    if (dwellOrderId === null || dwellAssignmentId === null || !phasesDeCetteCourse) return;
    // VRAI-ROUTE: the road rungs sit ABOVE the seal on the ladder, so the
    // highest ledger-confirmed rung wins — an app killed between « En route »
    // and the door restores the arrival screen, not a spent checklist.
    // RETOUR-VIVANT-1 (verifier BLOCKER, closed): the return road's rungs
    // sit above the door, so a phone killed mid-return relaunches onto the
    // return — each written from the LEDGER's answer, never from a tap.
    const stage: ActStage | null = returnIsOpen(returnOpenPhase)
      ? 'return_open'
      : windowExpiredTo(expirePhase) === 'return'
        ? 'refused_final'
        : windowExpiredTo(expirePhase) === 'reschedule'
          ? 'reschedule'
          : validRejectionHeld(inspectionPhase)
            ? 'valid_rejection'
            : arriveDone(arrivePhase)
              ? 'arrived'
              : departDone(departPhase)
                ? 'departed'
                : holdsPackage(sealPhase)
                  ? 'custody_taken'
                  : maySeal(verifyPhase)
                    ? 'verification_accepted'
                    : null;
    if (stage === null) return;
    setRemembered(stage);
    const [orderId, assignmentId] = [dwellOrderId, dwellAssignmentId];
    // ORDER, COURSE AND STAGE ONLY. The pickup code, the seal id and the
    // rider's own code are deliberately not here — a test scans the
    // persisted bytes.
    garderEtape('etape', () => rememberAct(actMemoryStore, { orderId, assignmentId, stage }));
  }, [dwellOrderId, dwellAssignmentId, phasesDeCetteCourse, verifyPhase, sealPhase, departPhase, arrivePhase, inspectionPhase, expirePhase, returnOpenPhase, actMemoryStore, garderEtape]);

  /**
   * « Préparer le retour » answered « she already paid »: custody heard her
   * payment, made before her window ended, after that end had sent the
   * parcel home, and undid the return. This course's window-end refusal is
   * forgotten — on screen and on the phone, for this course only — and the
   * window's paid answer takes its place, so the screen is the one custody's
   * « déjà payé » at the window's end already gives: her code is the road.
   */
  useEffect(() => {
    // The answer of a course that already left is not this course's to keep (REMEMBER's own guard).
    if (!paidInsideWindow(returnOpenPhase) || dwellOrderId === null || dwellAssignmentId === null || !phasesDeCetteCourse) return;
    setExpirePhase(returnOpenPhase);
    setReturnOpenPhase(ACT_IDLE);
    setRemembered('arrived');
    const [orderId, assignmentId] = [dwellOrderId, dwellAssignmentId];
    garderEtape('etape', () => rememberAct(actMemoryStore, { orderId, assignmentId, stage: 'arrived' }));
  }, [returnOpenPhase, dwellOrderId, dwellAssignmentId, phasesDeCetteCourse, actMemoryStore, garderEtape]);

  /** The course an act left for: its late answer lands only there, as in
   *  `runAct` below — for the door's per-article acts, which write their
   *  answers themselves. */
  const pourCetteCourse = useCallback((): (() => boolean) => {
    const pour = courseAffichee.current;
    return () => {
      const maintenant = courseAffichee.current;
      return maintenant === null || maintenant === pour;
    };
  }, []);

  const runAct = useCallback(
    (set: (p: ActPhase) => void, act: () => Promise<CustodyAnswer>) => {
      // An answer is its own course's. Séra can swap the course while the act
      // is on the road (up to its 15 s bound, inside the 20 s read): landing
      // on the course that replaced it would hand that course an accepted
      // check, a seal or a road it never had, and the phone would remember
      // them for it. A course that merely left (none on screen) keeps today's
      // landing; the next course's reset clears it.
      const pour = courseAffichee.current;
      const poser = (p: ActPhase): void => {
        const maintenant = courseAffichee.current;
        if (maintenant !== null && maintenant !== pour) return;
        set(p);
      };
      set({ kind: 'working' });
      void act().then(
        (answer) => poser({ kind: 'answered', answer }),
        // A thrown port is still an answer the rider deserves — « Séra ne
        // répond pas », never a button that spins forever.
        () => poser({ kind: 'answered', answer: { kind: 'unreachable', reason: 'transport' } }),
      );
    },
    [],
  );

  const sendVerification = useCallback(
    () => {
      if (riderCode === null || liveAssignment === null) return;
      /**
       * VRAI-ROUTE (founder ruling 2026-08-10, #4 as amended) — the pickup
       * code stopped being a phone call. It is MACHINE-CARRIED: `/rider/moi`
       * delivers it (`codeVerification`) once the supplier confirms the
       * ramassage, and the act presents it itself. The rider never types it,
       * and no screen displays it. When the session carries none, the PORT
       * refuses locally by name and the screen says what is missing — never
       * an empty string on the wire, never a silent dead button.
       */
      // The supplier hands over before the rider verifies (§6.2, steps 1→3):
      // the code is presented only once the session carries his confirmation,
      // whatever else it carries — otherwise the port refuses by the same name
      // and the stall says Séra is still waiting for him.
      const codeVerification = liveAssignment.ramassageConfirmeAt !== null ? liveAssignment.codeVerification : null;
      /**
       * ⚠ FOUNDER RULING (2026-08-09) — THE PHOTO IS OPTIONAL HERE, AND ONLY
       * HERE. « camera capture is optional, and it's used only in case if
       * product on pick up is different from the photos. »
       *
       * What this replaces was worse than a missing feature: `if
       * (verifyBundleId === null) return;` made « Envoyer » a DEAD BUTTON
       * whenever the rider had not photographed a package that matched
       * perfectly — the tap did nothing, said nothing, and the rider had no
       * way to learn why. Now a conforming pickup sends without a photo.
       *
       * ⚠ WHAT DID NOT CHANGE: the SEAL photo (§6.2 step 6, kept mandatory on
       * his ruling). Custody still cannot begin without a picture — this only
       * stops demanding one before the rider has anything to report.
       */
      /**
       * ⚠ KEYED BY EVERY FIELD CUSTODY FINGERPRINTS — INCLUDING THE PHOTO.
       * `evidenceBundleId` was missing here while the seal key already carried
       * its refs, and custody's `fingerprint()` excludes only `command_id` and
       * `at`. So: send → 15 s deadline → « Séra ne répond pas. Réessayez. » →
       * the rider retakes the photo as part of retrying → new ref, same held
       * command_id → `409 command_id_reused_with_other_content` → the app says
       * « Séra a refusé. » If the first attempt HAD reached the ledger and been
       * accepted, the rider is now told their accepted goods were refused.
       * A new photo is a new attempt, not a retry of the old one.
       */
      const cle = `verify|${liveAssignment.orderId}|${codeVerification ?? SANS_CODE}|${verifyBundleId ?? SANS_PHOTO}|${JSON.stringify(checks)}`;
      // After a relaunch: the check that may have reached Séra goes again
      // under its own numbers, so custody replays what it recorded.
      if (
        verifEnVol !== null &&
        !attempts.current.has(cle) &&
        verifEnVol.orderId === liveAssignment.orderId &&
        verifEnVol.assignmentId === liveAssignment.assignmentId &&
        verifEnVol.bundle === verifyBundleId &&
        JSON.stringify(verifEnVol.checks) === JSON.stringify(checks)
      ) {
        attempts.current.set(cle, { id: verifEnVol.id as ReturnType<typeof mintActId>, cle, dwellSec: verifEnVol.dwellSec });
        for (const [orderId, id] of Object.entries(verifEnVol.articles)) {
          attempts.current.set(`${cle}|${orderId}`, { id: id as ReturnType<typeof mintActId>, cle: `${cle}|${orderId}`, dwellSec: verifEnVol.dwellSec });
        }
      }
      setVerifEnVol(null);
      let attempt = attemptFor(cle);
      // The drop's rule: an answer that will change once a fact lands (the
      // waiting tones — custody not holding the code yet) makes the next tap
      // a fresh check; any other answer keeps the held id, replay-safe. Never
      // while an earlier try may have landed: that one is still the act.
      if (
        !verifDouteuse &&
        verifyPhase.kind === 'answered' &&
        verifyPhase.answer.kind === 'refused' &&
        verifyOutcome(verifyPhase.answer).tone === 'waiting'
      ) {
        oublierTentative(attempt.cle);
        attempt = attemptFor(attempt.cle);
      }
      // On the phone before it leaves: a kill while it travels keeps his
      // answers and its numbers (never the pickup code). A disk that refuses
      // costs only that, never the check.
      const articles: Record<string, string> = {};
      for (const [rang, orderId] of ordresEnCours.entries()) if (rang > 0) articles[orderId] = attemptFor(`${attempt.cle}|${orderId}`).id;
      const enVol: VerificationEnVol = {
        orderId: liveAssignment.orderId,
        assignmentId: liveAssignment.assignmentId,
        checks: checks as Record<string, boolean>,
        bundle: verifyBundleId,
        id: attempt.id,
        dwellSec: attempt.dwellSec,
        articles,
      };
      // COLIS-FOURNISSEUR-1 — one check at the stall, verified on every
      // article's own ledger with the one machine code logistics armed on
      // each (the same dwell, frozen with the attempt, for all of them).
      runAct(setVerifyPhase, () => rememberVerificationEnVol(actMemoryStore, enVol).catch(() => undefined).then(() =>
        surColis(ordresEnCours, attempt, (orderId, commandId) => custodyActs.verifyPickup(
          {
            commandId,
            orderId,
            presentedPickupCode: codeVerification,
            /**
             * The bundle names REAL BYTES when the rider photographed a
             * difference. When the package matched and no photo was taken, the
             * value SAYS SO (`sans-photo-…`) rather than wearing the shape of a
             * bundle that was never filled — blocker A7's lesson kept while its
             * guard is lifted: a dangling `ev-<uuid>` was indistinguishable
             * from real evidence, and this can never be mistaken for it. It is
             * a CONSTANT, so the value sent is a pure function of
             * `verifyBundleId` — which is what lets the attempt key below
             * cover it exactly, instead of deriving it from the very attempt
             * it must key (custody fingerprints this field: a value the key
             * cannot see returns as `409 command_id_reused_with_other_content`).
             *
             * ⚠ AND THE SEAL'S OWN `no_evidence_refs` GUARD IS GONE TOO
             * (ROUTE-DIRECTE, 2026-08-10) — this used to say it was untouched.
             * Custody now begins on zero photos by the founder's ruling; what
             * did NOT change is that nothing here ever invents a ref.
             */
            evidenceBundleId: verifyBundleId ?? SANS_PHOTO,
            dwellSec: attempt.dwellSec,
            checkResults: checks,
          },
          riderCode,
        ), tenuVerification(Object.values(checks).some((v) => v === false)))),
      );
    },
    [custodyActs, riderCode, liveAssignment, checks, runAct, attemptFor, oublierTentative, verifyPhase, verifyBundleId, surColis, ordresEnCours, verifEnVol, verifDouteuse, actMemoryStore],
  );
  /** Séra's own answer ends the doubt, and the record with it (an accepted
   *  check is dropped with its stage too). A try that never left the phone
   *  (offline, a dead code, no code in the session yet) forgets the record
   *  only when no earlier try may have landed: otherwise the next send must
   *  still be that act. */
  useEffect(() => {
    if (verifyPhase.kind !== 'answered') return;
    const a = verifyPhase.answer;
    if (a.kind === 'unreachable') {
      setVerifDouteuse(true);
      return;
    }
    if (a.kind === 'offline' || a.kind === 'unauthorized' || (a.kind === 'refused' && a.reason === 'verification_code_missing')) {
      if (!verifDouteuse) void forgetVerificationEnVol(actMemoryStore).catch(() => undefined);
      return;
    }
    setVerifDouteuse(false);
    void forgetVerificationEnVol(actMemoryStore).catch(() => undefined);
  }, [verifyPhase, verifDouteuse, actMemoryStore]);

  /**
   * ═══ ROUTE-DIRECTE (founder ruling 2026-08-10) — THE SEAL IS NO LONGER A
   * SCREEN, AND NO LONGER A PHOTO ═══
   *
   * « I told you terminate that sealing code and the sealing photo proof
   * requirement. I told you after the code is confirmed from supplier the next
   * screen is prendre la route… » He is right that the flow he specified had
   * no seal step in it, and I built one in anyway.
   *
   * So the seal happens WITHOUT the rider: the id is machine-carried on
   * `/rider/moi` (`codeScelle`, minted by logistics beside the pickup code),
   * and custody is registered the instant the LEDGER accepts the verification.
   * The rider taps « Envoyer la vérification » and the next thing they see is
   * « Prendre la route ».
   *
   * ⚠ AN ACT THAT FIRES WITHOUT A TAP MUST NOT FIRE TWICE. Three things hold
   * that: `packageIsHeld` (this session's answer OR the remembered rung, so a
   * relaunch mid-course does not re-seal), the `working` guard, and the
   * command_id — `attemptFor` keys it on order+seal, so even a duplicate send
   * is the SAME command and custody replays its recorded answer instead of
   * moving custody twice.
   *
   * ⚠ NO SEAL ID, NO ACT. `codeScelle` is null on a course composed before
   * logistics minted them; the app then sends NOTHING and the screen says so.
   * It never invents one — A7's lesson, kept exactly.
   */
  /** The articles the last seal gesture went out for (see the re-arm below). */
  const scellePour = useRef<readonly string[]>([]);
  const sendSeal = useCallback(
    (sealId: string) => {
      if (riderCode === null || liveAssignment === null) return;
      // The seal id the ledger binds is ALSO the one the delivery-evidence
      // bundle must present at the door. It comes from the SESSION now, so a
      // phone killed mid-course gets it back on the next read instead of
      // losing the remise.
      setSealSaisi(sealId);
      // COLIS-FOURNISSEUR-1 — ONE seal on the bag, registered on every
      // article's own ledger; the answer the screen keeps is the course's own
      // order's (its chain is the one the door evidence names first).
      const attempt = attemptFor(`seal|${liveAssignment.orderId}|${sealId}`);
      scellePour.current = ordresEnCours;
      runAct(setSealPhase, () =>
        surColis(ordresEnCours, attempt, (orderId, commandId) => custodyActs.beginCustody(
          {
            commandId,
            orderId,
            custodySealId: sealId,
            // FOUNDER OVERRIDE 2026-08-10: no photo at the seal. An EMPTY list
            // is honest — the spine's guard was lifted for it, and nothing here
            // fabricates a ref to fill the gap (that was blocker A7).
            sealPhotoRefs: [],
          },
          riderCode,
        ), TENU.scelle),
      );
    },
    [custodyActs, riderCode, liveAssignment, runAct, attemptFor, surColis, ordresEnCours],
  );

  /**
   * The seal, fired by the LEDGER's acceptance rather than by a tap. Keyed on
   * the accepted verification, guarded on custody not already being held.
   */
  const scelleAuto = phasesDeCetteCourse
    && sealScreenIsDue(verifyPhase, remembered)
    && !colisTenu
    && sealPhase.kind === 'idle'
    && (liveAssignment?.codeScelle ?? null) !== null;
  useEffect(() => {
    if (!WIRED || !scelleAuto) return;
    const scelle = liveAssignment?.codeScelle ?? null;
    if (scelle === null) return;
    sendSeal(scelle);
  }, [WIRED, scelleAuto, liveAssignment, sendSeal]);
  /**
   * An article the seal went out for that is no longer in play (cancelled at
   * the stall: custody refuses it, and the session soon names it
   * `non_enlevee`) leaves the seal answered without the parcel held. The seal
   * is armed again, so it fires once more for what he still carries: each
   * kept article under its own command id, custody replaying what it already
   * recorded, and never the article left behind.
   */
  useEffect(() => {
    if (sealPhase.kind !== 'answered' || colisTenu) return;
    if (scellePour.current.some((orderId) => !ordresEnCours.includes(orderId))) setSealPhase(ACT_IDLE);
  }, [sealPhase, colisTenu, ordresEnCours]);

  /**
   * The seal the DELIVERY evidence must present at the door — the same value
   * custody bound at pickup. This session's own act first; the session read
   * second, because `/rider/moi` carries it on every poll and that is what
   * survives an OS kill mid-course.
   */
  const sealPourRemise = sealSaisi ?? liveAssignment?.codeScelle ?? null;

  /**
   * VRAI-ROUTE — « En route » and « Je suis arrivé » are REAL transit facts
   * (Spec l.63: « custody begins → transit (one current stop) → arrival »).
   * A tap is not the fact: the LEDGER's answer is, and only it advances the
   * screen (`roadDeparted`/`roadArrived` read the answer; the remembered rung
   * fills a relaunch's gap and never outranks a live answer). One command id
   * per order and act for the session, so a double tap or a lost response
   * replays custody's recorded answer instead of writing a second transition.
   * NEVER queued offline — the port refuses honestly and the rider retries
   * here, with signal.
   */
  const sendDepart = useCallback(() => {
    if (riderCode === null || liveAssignment === null) return;
    const attempt = attemptFor(`depart|${liveAssignment.orderId}`);
    runAct(setDepartPhase, () =>
      surColis(ordresEnCours, attempt, (orderId, commandId) => custodyActs.depart(riderCode, orderId, commandId), TENU.depart),
    );
  }, [custodyActs, riderCode, liveAssignment, runAct, attemptFor, surColis, ordresEnCours]);

  const sendArrive = useCallback(() => {
    if (riderCode === null || liveAssignment === null) return;
    const attempt = attemptFor(`arrive|${liveAssignment.orderId}`);
    runAct(setArrivePhase, () =>
      surColis(ordresEnCours, attempt, (orderId, commandId) => custodyActs.arrive(riderCode, orderId, commandId), TENU.arrivee),
    );
  }, [custodyActs, riderCode, liveAssignment, runAct, attemptFor, surColis, ordresEnCours]);

  /**
   * A door act custody refused because it holds no arrival for this attempt
   * (`not_arrived` — nothing logged, so the same act sent again is judged
   * afresh). The way out is the arrival itself, from the door screen, as a
   * FRESH act: an id this phone already used would only replay its old
   * answer. His own act is never re-fired for him — he sends it again. An
   * arrival that does not land puts the arrival screen back, with its answer.
   * Called as `{ArriveeAReprendre(…)}`, never as an element (the RepereVoix law).
   */
  const ArriveeAReprendre = useCallback(
    (phase: ActPhase): React.JSX.Element | null => {
      if (phase.kind !== 'answered' || !notArrived(phase.answer) || liveAssignment === null) return null;
      const orderId = liveAssignment.orderId;
      return (
        <FasoGhostButton
          label={t(arrivePhase.kind === 'working' ? 'acts.sending' : 'route.arrive_action')}
          disabled={arrivePhase.kind === 'working'}
          onPress={() => {
            oublierTentative(`arrive|${orderId}`);
            sendArrive();
          }}
        />
      );
    },
    [liveAssignment, arrivePhase, oublierTentative, sendArrive],
  );

  /**
   * COLIS-FOURNISSEUR-1 — the ledgers' answers, remembered for this course
   * until the session catches up (the 20 s poll): the articles the drop just
   * handed over, the articles a whole-bag return just re-sealed. Written from
   * the ANSWER only, never from the tap.
   */
  useEffect(() => {
    if (colis === null || dropPhase.kind !== 'answered' || !custodyWithCustomer(dropPhase.answer)) return;
    const remis = remiseEnVol.current;
    setLivresLocal((l) => [...l, ...remis.filter((id) => !l.includes(id))]);
  }, [dropPhase, colis]);
  useEffect(() => {
    if (colis === null || returnOpenPhase.kind !== 'answered' || !returnOpened(returnOpenPhase.answer)) return;
    const rescelles = retourEnVol.current;
    setRetourLocal((r) => [...r, ...rescelles.filter((id) => !r.includes(id))]);
  }, [returnOpenPhase, colis]);

  /** RIDER-DELIVERY-SCREEN — the BEGIN answer names the chain this phone now
   *  holds (task + package, identifiers only); keep it for the delivery act.
   *  An answer without it (an old Worker, a replayed pre-upgrade command)
   *  keeps null, and the delivery act refuses to compose rather than guess. */
  useEffect(() => {
    if (sealPhase.kind !== 'answered') return;
    const chain = deliveryChainOf(sealPhase.answer);
    if (chain !== null) setLivraisonIds(chain);
  }, [sealPhase]);

  /**
   * ═══ PORTE-SANS-PHOTO (founder ruling 2026-08-10) — « for the door photo I
   * want it gone » ═══
   *
   * The bundle still goes: it is what binds this delivery to its chain and its
   * seal, and `validation_before_evidence` refuses the drop without it. What
   * is gone is the ARTIFACT — an empty list, never a fabricated ref (A7's
   * lesson, kept exactly as it was kept at the seal).
   *
   * ⚠ AND THE KEY IS ORDER-ONLY NOW. It used to carry the photo's ref; with no
   * ref there is nothing else to vary, and a key that varied per attempt over
   * content custody FINGERPRINTS would answer every retry with
   * `409 command_id_reused_with_other_content` — which the screen reads as
   * « Séra a refusé ». Same law as the seal: one attempt, one id, retry safe.
   */
  /**
   * REPROGRAMMATION-1 — the chain ids the remise names: this session's seal
   * answer first (a live ledger answer), else the SESSION's `chaine` (what
   * logistics opened custody with). Until this fallback a phone killed
   * between the seal and the door landed on « il manque des repères » for
   * good — and the 2e passage is, routinely, another day on a relaunched
   * app. Memory never outranks an answer; a session that carries none keeps
   * the honest card.
   */
  const idsRemise = livraisonIds ?? liveAssignment?.chaine ?? null;
  /**
   * COLIS-FOURNISSEUR-1 — each article's door evidence names ITS chain: the
   * course's own order the one above, every other article the chain
   * logistics opened for it (the same task, its own `pkg-<orderId>`). A
   * package missing any of them lands on the same honest « il manque des
   * repères » card — never an article's evidence composed on a guess.
   */
  const chaineDe = (orderId: string): { taskId: string; packageId: string } | null =>
    liveAssignment !== null && orderId === liveAssignment.orderId
      ? idsRemise
      : (colis?.articles.find((a) => a.orderId === orderId)?.chaine ?? null);
  const colisSansChaine = colis !== null && ordresEnCours.some((id) => chaineDe(id) === null);

  const sendDeliveryEvidence = useCallback(() => {
    if (riderCode === null || liveAssignment === null) return;
    if (idsRemise === null || sealPourRemise === null || colisSansChaine) return;
    const attempt = attemptFor(`delivery-evidence|${liveAssignment.orderId}`);
    const held = capturedAtFor.current.get(attempt.id) ?? new Date().toISOString();
    capturedAtFor.current.set(attempt.id, held);
    runAct(setEvidencePhase, () =>
      surColis(ordresEnCours, attempt, (orderId, commandId) => {
        const chaine = chaineDe(orderId);
        if (chaine === null) return Promise.resolve<CustodyAnswer>({ kind: 'refused', reason: 'delivery_ids_missing' });
        return custodyActs.submitDeliveryEvidence(
          {
            commandId,
            orderId,
            custodySealId: sealPourRemise,
            taskId: chaine.taskId,
            packageId: chaine.packageId,
            artifacts: [],
            capturedAt: held,
          },
          riderCode,
        );
      }, TENU.preuve),
    );
  }, [custodyActs, riderCode, liveAssignment, idsRemise, sealPourRemise, runAct, attemptFor, surColis, ordresEnCours, colisSansChaine, colis]);

  /**
   * The bundle, fired by the ARRIVAL rather than by a tap — the founder's flow
   * is « Je suis arrivé » → the buyer's code, with nothing in between.
   *
   * ⚠ SAME THREE GUARDS AS THE SEAL, FOR THE SAME REASON. `evidenceIsHeld`
   * (this session's answer) stops a second send, `kind === 'idle'` stops a
   * re-fire while one is in flight, and the ids must both exist — so a course
   * missing them lands on the honest `delivery.ids_missing` card instead of on
   * an effect that silently returns and leaves a rider staring at nothing.
   */
  const preuveAuto = roadArrived(arrivePhase, remembered)
    && !evidenceIsHeld(evidencePhase)
    && evidencePhase.kind === 'idle'
    && idsRemise !== null
    && sealPourRemise !== null
    && !colisSansChaine;
  useEffect(() => {
    if (!WIRED || !preuveAuto) return;
    sendDeliveryEvidence();
  }, [WIRED, preuveAuto, sendDeliveryEvidence]);

  /**
   * How long the buyer looked at her parcel (Spec l.63: « buyer inspection
   * (category rules, dwell 2–4 min) »). Every door inspection used to carry
   * one frozen instant as both its start and its end, so custody recorded 0 s
   * for every buyer. The start is the moment the door screen opens for THIS
   * visit — it opens again on a 2e passage, when the buyer comes back after an
   * absence, or on a new try inside the window, and the wait before it is not
   * her inspection (`porteOuverte`, below). The send is the end. Both are
   * frozen with the attempt (custody fingerprints them), so a resend carries
   * the same two times; after a relaunch the start is that run's opening —
   * never an earlier instant this phone cannot know.
   */
  const porteOuverteA = useRef<{ orderId: string; passage: number; at: string } | null>(null);
  const ordreCourant = useRef<string | null>(null);
  ordreCourant.current = dwellOrderId;
  const debutPorteFor = useRef(new Map<string, string>());
  const bornesPorte = useCallback((attemptId: string): { startedAt: string; completedAt: string } => {
    const completedAt = capturedAtFor.current.get(attemptId) ?? new Date().toISOString();
    capturedAtFor.current.set(attemptId, completedAt);
    const ouverte = porteOuverteA.current;
    const startedAt =
      debutPorteFor.current.get(attemptId) ??
      (ouverte !== null && ouverte.orderId === ordreCourant.current ? ouverte.at : completedAt);
    debutPorteFor.current.set(attemptId, startedAt);
    return { startedAt, completedAt };
  }, []);

  /**
   * ═══ PORTE-CUSTODY part C (founder-approved 2026-08-14) — THE §6.3 DOOR
   * STAGE, WIRED ═══
   *
   * On a pay-at-door course the buyer inspects at the door and the rider
   * records the OBSERVABLE session — the ACCEPT road only: nothing opened
   * beyond the buyer's own act, the custody seal intact, the buyer accepts.
   * SE-I11 stands untouched: this asserts NOTHING about payment (the
   * provider's signal reaches custody on its own wire), and the code entry
   * that follows still ends on the LEDGER's word alone.
   *
   * Same laws as every act around it: one command_id per session
   * (`attemptFor`), never queued offline (the port refuses honestly), and
   * the screen advances on custody's answer — a relaunch that re-records
   * hears what custody recorded: her accord again (`duplicate: true`), or
   * a refusal named for it, which takes the road home (`validRejectionHeld`).
   */
  const sendDoorInspection = useCallback(() => {
    if (riderCode === null || liveAssignment === null) return;
    const attempt = attemptFor(cleVisite(`door-inspection|${liveAssignment.orderId}`));
    // The instants are FROZEN with the attempt — custody fingerprints the
    // content, so a moving clock would turn every retry into
    // `409 command_id_reused_with_other_content` (the capturedAt law).
    const porte = bornesPorte(attempt.id);
    runAct(setInspectionPhase, () =>
      custodyActs.recordDoorInspection(
        {
          commandId: attempt.id,
          orderId: liveAssignment.orderId,
          // Decision (b), founder ruling 2026-08-14: no category rides the
          // task yet — the CONSERVATIVE category, never a guess at a kinder one.
          inspectionCategory: CATEGORIE_CONSERVATRICE,
          packageOpened: false,
          manufacturerSealOpened: false,
          custodySealIntact: true,
          buyerAccepts: true,
          startedAt: porte.startedAt,
          completedAt: porte.completedAt,
          // No camera at the door (PORTE-SANS-PHOTO) — the value SAYS SO
          // (the `sans-photo` convention, A7's lesson) and is a pure
          // function of the order, so the attempt's content cannot drift.
          evidenceBundleId: `${SANS_PHOTO}-porte-${liveAssignment.orderId}`,
        },
        riderCode,
      ),
    );
  }, [custodyActs, riderCode, liveAssignment, runAct, attemptFor, cleVisite, bornesPorte]);

  const sendDrop = useCallback(
    (dropCode: string) => {
      if (riderCode === null || liveAssignment === null) return;
      // The buyer's code is a custody secret: same no-offline-queue law as
      // the pickup code — the port refuses offline, nothing rests here.
      /**
       * ⚠ A RETRY AFTER A *WAITING* REFUSAL IS A NEW COMMAND. Custody commits
       * refusals into its dedupe log and REPLAYS them for the same command_id
       * (custody-do `priorFor`/`commit`) — so re-presenting the code under
       * the held id after `door_payment_not_confirmed` / `not_validated`
       * would answer the OLD 409 for ever, and « réessayez — le code
       * marchera » would be a lie against the shipped Worker. The held id is
       * released exactly when the sentence on screen promises a retry WILL
       * work once the fact lands (the waiting tones), so the next tap is a
       * fresh act custody judges against the world as it now stands. It
       * stays held everywhere else: offline/unreachable never reached the
       * log (the true lost-response retries, replay-safe by design), and a
       * NAMED final refusal (`drop_code_refused` on the same re-typed code)
       * honestly replays the same true answer.
       */
      const key = `drop|${liveAssignment.orderId}|${dropCode}`;
      if (
        dropPhase.kind === 'answered' &&
        dropPhase.answer.kind === 'refused' &&
        dropOutcome(dropPhase.answer).tone === 'waiting'
      ) {
        oublierTentative(key);
      }
      /**
       * COLIS-FOURNISSEUR-1 — ONE code from the buyer hands over every
       * article she KEPT, each on its own ledger (Shop+ armed the same code
       * on each); a refused article is in the return bag and is not offered.
       * On a pay-at-door package each kept article waits for its own door
       * payment to be confirmed by the provider — the waiting sentence is the
       * wait, exactly as for one order.
       */
      const remise = colis === null ? [liveAssignment.orderId] : aRemettreIds;
      remiseEnVol.current = remise;
      if (colis === null) dernierCode.current = dropCode;
      const attempt = attemptFor(key);
      // Her code answers for this visit only: a new visit asks it again.
      const visite = visitePorte.current;
      const ici = pourCetteCourse();
      runAct((p) => {
        if (visitePorte.current === visite) setDropPhase(p);
      }, () =>
        surColis(remise, attempt, (orderId, commandId) => custodyActs.confirmDrop({ commandId, orderId, dropCode }, riderCode), TENU.remise, {
          jusquauBout: colis !== null,
          quandTenu: (orderId) => {
            if (colis !== null && ici()) setLivresLocal((l) => (l.includes(orderId) ? l : [...l, orderId]));
          },
        }),
      );
    },
    [custodyActs, riderCode, liveAssignment, dropPhase, runAct, attemptFor, oublierTentative, surColis, colis, aRemettreIds, pourCetteCourse],
  );

  /** Pack R37 — the payment wait holds while its own resend is in flight,
   *  and through a resend that never reached Séra (offline, no answer: the
   *  same command goes again, replay-safe). Any other answer ends it, and
   *  her code leaves memory with it. */
  useEffect(() => {
    if (dropPhase.kind === 'working') return;
    const perdue = dropPhase.kind === 'answered' && (dropPhase.answer.kind === 'offline' || dropPhase.answer.kind === 'unreachable');
    const attente = perdue
      ? attenteAutorisation
      : dropPhase.kind === 'answered' && dropPhase.answer.kind === 'refused' && dropPhase.answer.reason === 'door_payment_not_confirmed';
    setAttenteAutorisation(attente);
    if (!attente) dernierCode.current = null;
  }, [dropPhase, attenteAutorisation]);

  /**
   * ═══ RETOUR-VIVANT-1 — THE LADDER AND THE ROAD HOME, WIRED ═══
   *
   * SE6.1 (§6.4): a buyer who cannot or will not take the package is not an
   * error — the rider names the reason from the canon list, custody opens the
   * ONE retry window on ITS clock, and when that window has passed the ledger
   * decides the arm: RETURN (buyer fault, fee retained, the package goes
   * home) or RESCHEDULE (honest absence, provider failure — nothing lost).
   * SE6.2 (§6.5): the return opens on the ledger, logistics mints the two
   * handover keys, the supplier confirms the rider's on his console, and the
   * handover consumes both or neither. Each act below: one command_id per
   * attempt, never queued offline, `at` never sent — the standing laws.
   */
  const sendRefusal = useCallback(
    (reasonCode: string) => {
      if (riderCode === null || liveAssignment === null) return;
      const attempt = attemptFor(`door-refusal|${liveAssignment.orderId}|${reasonCode}`);
      setRaisonOuverte(false);
      // COLIS-FOURNISSEUR-1 — « Un souci ? » is about the whole bag (she is
      // not there, the place is unusable): every article's ledger opens its
      // one window on the same reason.
      runAct(setRefusalPhase, () =>
        surColis(ordresEchelle, attempt, (orderId, commandId) =>
          custodyActs.refuseAtDoor({ commandId, orderId, reasonCode }, riderCode), TENU.souci),
      );
    },
    [custodyActs, riderCode, liveAssignment, runAct, attemptFor, surColis, ordresEchelle],
  );

  const sendExpire = useCallback(() => {
    if (riderCode === null || liveAssignment === null) return;
    const key = `door-expire|${liveAssignment.orderId}`;
    // `window_not_expired` is COMMITTED under its command_id and replays for
    // ever (the drop's waiting-tone law): the tap after the hour has passed
    // must be a FRESH act custody judges against its clock as it now stands.
    if (
      expirePhase.kind === 'answered' &&
      expirePhase.answer.kind === 'refused' &&
      expirePhase.answer.reason === 'window_not_expired'
    ) {
      oublierTentative(key);
    }
    const attempt = attemptFor(key);
    runAct(setExpirePhase, () =>
      surColis(ordresEchelle, attempt, (orderId, commandId) => custodyActs.expireWindow(riderCode, orderId, commandId), TENU.expiration),
    );
  }, [custodyActs, riderCode, liveAssignment, expirePhase, runAct, attemptFor, oublierTentative, surColis, ordresEchelle]);

  /** Pack R50 « Retour au délai » — back to the wait; the answer Séra gave is
   *  committed under its command id, so the next check is a fresh act. */
  const retourAuDelai = useCallback(() => {
    if (liveAssignment === null) return;
    oublierTentative(`door-expire|${liveAssignment.orderId}`);
    setExpirePhase(ACT_IDLE);
  }, [liveAssignment, oublierTentative]);

  /**
   * The refused package is re-sealed for home with the NEW return seal (§6.4)
   * the session carries — minted by logistics beside the outbound seal and
   * machine-carried like it (ROUTE-DIRECTE's law), so the rider re-seals the
   * bag with the code on his screen and the act presents that same value.
   * When the session carries none (a course composed before it was minted)
   * the act does not compose and the screen says so — never a value this
   * phone invents (A7's law), never the outbound seal standing in for it.
   */
  const scelleRetour = liveAssignment?.codeScelleRetour ?? null;
  /**
   * REPROGRAMMATION-1 — which attempt this course is on, from the SESSION
   * (logistics counts it off the follow-up task's lineage). On the 2e passage
   * the ladder's poster and window yield to the door road again, and the
   * ladder itself is not re-offered: custody opens ONE window per order
   * (§6.4), so a second absence has no rung to record — the phone says to
   * call Séra, which is the honest state (journalled as open).
   */
  const passageCourant = liveAssignment?.passage ?? 1;
  /**
   * REPROGRAMMATION-2 — the DISPATCHER decided this rescheduled package goes
   * home (the session carries custody's accepted decision): the screen turns
   * to the return road, the seal act and the two keys stay the rider's.
   */
  const retourDecide = (liveAssignment?.retourDecideAt ?? null) !== null;
  /** The one §6.4 window is spent — on the 2e passage, or the moment it
   *  expired: no second ladder exists on the ledger to offer. */
  // The remembered rung counts too (verifier MINOR, closed): after a relaunch
  // the expiry answer is gone from memory while the ledger's one window is
  // still spent — the ladder must not be offered over it.
  const ladderSpent = passageCourant >= 2 || windowExpiredTo(expirePhase) !== null || remembered === 'reschedule';
  /** Her door payment landed inside the window (custody refused its expiry
   *  `door_already_paid`): the window steps aside, and her code is the road. */
  const payeeDansFenetre = paidInsideWindow(expirePhase);
  /** Séra said her door payment is confirmed (`door_already_paid`, to a
   *  reason or to the window's end): the only positive payment fact this
   *  phone ever gets. */
  const paiementConfirme = payeeDansFenetre || paidInsideWindow(refusalPhase);
  /** Pack R49 — the wait Séra opened holds the screen (he is not back at
   *  her door inside it); R50 when Séra said its end has not come. */
  const fenetreEcran = windowIsOpen(refusalPhase) && !reessaiEnCours && passageCourant < 2 && !payeeDansFenetre;
  const delaiCourt =
    expirePhase.kind === 'answered' && expirePhase.answer.kind === 'refused' && expirePhase.answer.reason === 'window_not_expired';
  /** A door act of this single order was refused because a return home is
   *  already decided — an answer this phone lost decided it (a relaunch).
   *  The road home takes the screen, so « Préparer le retour » is reachable. */
  const retourDejaDecide =
    colis === null && (returnAlreadyDecided(inspectionPhase) || returnAlreadyDecided(refusalPhase) || returnAlreadyDecided(dropPhase));
  /** COLIS-FOURNISSEUR-1 — the whole-bag ladder is not holding the screen (no
   *  window, no reason list, no reschedule poster, no return to prepare): only
   *  then is the package's door, article by article, the rider's screen. */
  const colisEchelleAuRepos =
    !refusedFinalDue(expirePhase, remembered) &&
    !retourDecide &&
    !(rescheduleDue(expirePhase, remembered, passageCourant) && !clientRevenu) &&
    !(windowIsOpen(refusalPhase) && !reessaiEnCours && passageCourant < 2 && !payeeDansFenetre) &&
    !raisonOuverte;
  /** The door screen is the rider's screen — the package's articles, or the
   *  single order's inspection — once none of the arms the course screen puts
   *  before it (the ladder's window and poster, the road home) holds the
   *  screen. « Un souci ? » opened and closed again is the same visit. */
  const porteOuverte =
    dwellOrderId !== null &&
    evidenceIsHeld(evidencePhase) &&
    !(rescheduleDue(expirePhase, remembered, passageCourant) && !clientRevenu) &&
    !(windowIsOpen(refusalPhase) && !reessaiEnCours && passageCourant < 2 && !payeeDansFenetre) &&
    (colis !== null
      ? colisPorteDue && !refusedFinalDue(expirePhase, remembered) && !retourDecide
      : !returnDone(handoverPhase) &&
        !returnRoadOpen(returnOpenPhase, liveAssignment?.codeRetour ?? null, remembered) &&
        !(refusedFinalDue(expirePhase, remembered) || validRejectionDue(inspectionPhase, remembered) || retourDecide || retourDejaDecide));
  useEffect(() => {
    const ouverte = porteOuverteA.current;
    if (!porteOuverte || dwellOrderId === null) porteOuverteA.current = null;
    else if (ouverte === null || ouverte.orderId !== dwellOrderId || ouverte.passage !== passageCourant) {
      porteOuverteA.current = { orderId: dwellOrderId, passage: passageCourant, at: new Date().toISOString() };
    }
  }, [porteOuverte, dwellOrderId, passageCourant]);
  /**
   * A new door visit on a pay-at-door course: custody asks THIS visit's accord
   * before her code (the reschedule ended the attempt's inspection,
   * custody-spine.ts:1128), so what she kept and has not yet received is shown
   * to her again. Refused or handed over stays as is.
   */
  const oublierAccordsPorte = (): void => {
    // A new visit at her door: the list and the outcomes are shown again.
    setColisVu(null);
    setBilanVu(null);
    if (liveAssignment?.paymentMode !== MODE_PORTE) return;
    if (colis === null) {
      setInspectionPhase((p) => (inspectionIsHeld(p) ? ACT_IDLE : p));
      return;
    }
    const remis = (orderId: string): boolean =>
      livresLocal.includes(orderId) || colis.articles.some((a) => a.orderId === orderId && a.etat === 'livree');
    setPorteColis((p) => Object.fromEntries(Object.entries(p).filter(([orderId, x]) => x.choix !== 'garde' || remis(orderId))));
  };
  /** The passage this course was last seen on: a higher one on the SAME order
   *  reached this open phone (the founder fixed it) — a new door visit. After
   *  a relaunch nothing is remembered, so nothing is held to forget. */
  const passageDeLaPorte = useRef<{ orderId: string; passage: number } | null>(null);
  useEffect(() => {
    const vu = passageDeLaPorte.current;
    passageDeLaPorte.current = dwellOrderId === null ? null : { orderId: dwellOrderId, passage: passageCourant };
    if (vu !== null && vu.orderId === dwellOrderId && passageCourant > vu.passage) {
      visitePorte.current += 1;
      oublierAccordsPorte();
      // Her code and what Séra answered to it were the last visit's: this
      // visit asks it again, as a new act.
      oublierCodesRemise();
      // A code still on its way was the last visit's: its answer stays there.
      setDropPhase(ACT_IDLE);
      // A page open on the last visit never rides into the new one (each
      // page clears its own pick when it opens).
      setRefusValideOuvert(false);
      setRefusArticle(null);
      setRaisonOuverte(false);
    }
  }, [dwellOrderId, passageCourant]);
  /** The dispatcher's decision sends home every article still with her —
   *  still on the road, not handed over nor bagged on this phone — whatever
   *  was chosen at the door before it came (founder ruling 2026-12-01). */
  const ordresRetour =
    retourDecide && colis !== null
      ? colis.articles
          .filter((a) => a.etat === 'en_cours' && !livresLocal.includes(a.orderId) && !retourLocal.includes(a.orderId))
          .map((a) => a.orderId)
      : ordresEchelle;
  const sendOpenReturn = useCallback(() => {
    if (riderCode === null || liveAssignment === null || scelleRetour === null) return;
    // COLIS-FOURNISSEUR-1 — a bag going home whole (the ladder ended on
    // « return », or the dispatcher decided it): every article still in it is
    // re-sealed in the one return bag, each on its own ledger.
    const attempt = attemptFor(`return-open|${liveAssignment.orderId}|${scelleRetour}`);
    retourEnVol.current = ordresRetour;
    runAct(setReturnOpenPhase, () =>
      surColis(ordresRetour, attempt, (orderId, commandId) =>
        custodyActs.openReturn({ commandId, orderId, returnSealId: scelleRetour }, riderCode), TENU.retour),
    );
  }, [custodyActs, riderCode, liveAssignment, scelleRetour, runAct, attemptFor, surColis, ordresRetour]);

  /**
   * ═══ COLIS-FOURNISSEUR-1 — KEEP OR REFUSE ONE ARTICLE (decision c) ═══
   *
   * « Il le garde »: the §6.3 accept, on THIS article's ledger — the same act
   * a single pay-at-door order records, one per article. « Il le refuse »:
   * her VALID refusal (the seal question decides whose fault — the service
   * derives it, never the rider), then at once the article is re-sealed in
   * the course's return bag on its own ledger, so it goes back on its own
   * and Shop+ hears of the refusal before she pays for what she keeps.
   * One command id per article and choice (`attemptFor`), a frozen instant,
   * never queued offline — the standing laws of every act.
   */
  const garderArticle = useCallback(
    (orderId: string) => {
      if (riderCode === null) return;
      const attempt = attemptFor(cleVisite(`door-inspection|${orderId}|garde`));
      const porte = bornesPorte(attempt.id);
      const ici = pourCetteCourse();
      const noter = (phase: ActPhase): void => {
        if (ici()) setPorteColis((p) => ({ ...p, [orderId]: { choix: 'garde', etape: 'inspection', phase } }));
      };
      noter({ kind: 'working' });
      void custodyActs
        .recordDoorInspection(
          {
            commandId: attempt.id,
            orderId,
            inspectionCategory: CATEGORIE_CONSERVATRICE,
            packageOpened: false,
            manufacturerSealOpened: false,
            custodySealIntact: true,
            buyerAccepts: true,
            startedAt: porte.startedAt,
            completedAt: porte.completedAt,
            evidenceBundleId: `${SANS_PHOTO}-porte-${orderId}`,
          },
          riderCode,
        )
        .then(
          (answer) => {
            // Her final change of mind is already this article's one inspection:
            // her refusal stands, and the one step left is the re-seal into the
            // return bag — the same state as a refusal whose re-seal did not land.
            if (answer.kind === 'refused' && answer.reason === 'change_of_mind_recorded') {
              if (ici()) setPorteColis((p) => ({ ...p, [orderId]: { choix: 'refuse', etape: 'retour', phase: { kind: 'answered', answer } } }));
              return;
            }
            noter({ kind: 'answered', answer });
          },
          () => noter({ kind: 'answered', answer: { kind: 'unreachable', reason: 'transport' } }),
        );
    },
    [custodyActs, riderCode, attemptFor, cleVisite, bornesPorte, pourCetteCourse],
  );

  /**
   * RETOUR-CHANGEMENT-AVIS (founder ruling 2026-09-23, « 1 ») — « Elle a
   * changé d'avis »: the same road home, but the inspection records HER
   * choice (`buyer_risk`, `definitive`): final at once on a package's
   * article, its delivery-fee share kept — the service says so, never the
   * rider. The seal question is not asked: nothing is wrong with the article.
   */
  const refuserArticle = useCallback(
    (orderId: string, motif: 'intact' | 'abime' | 'avis') => {
      if (riderCode === null || scelleRetour === null) return;
      setRefusArticle(null);
      setRefusProbleme(false);
      const avis = motif === 'avis';
      const custodySealIntact = motif !== 'abime';
      const attempt = attemptFor(cleVisite(`door-inspection|${orderId}|${avis ? 'changement-avis' : `refus-valide|${motif}`}`));
      const porte = bornesPorte(attempt.id);
      const ici = pourCetteCourse();
      const noter = (etape: 'inspection' | 'retour', phase: ActPhase): void => {
        if (ici()) setPorteColis((p) => ({ ...p, [orderId]: { choix: 'refuse', etape, phase } }));
      };
      noter('inspection', { kind: 'working' });
      void (async () => {
        const inspection = await custodyActs.recordDoorInspection(
          {
            commandId: attempt.id,
            orderId,
            inspectionCategory: CATEGORIE_CONSERVATRICE,
            packageOpened: false,
            manufacturerSealOpened: false,
            custodySealIntact,
            buyerAccepts: false,
            ...(avis ? { refusalColumn: 'buyer_risk' as const, definitive: true as const } : { refusalColumn: 'valid' as const }),
            startedAt: porte.startedAt,
            completedAt: porte.completedAt,
            evidenceBundleId: `${SANS_PHOTO}-porte-${orderId}`,
          },
          riderCode,
        );
        // Her refusal is on the ledger (or already was, on a relaunch): the
        // article goes into the return bag now. Anything else is shown as it is.
        const refusTenu =
          (avis ? changementAvisRecorded(inspection) : validRejectionRecorded(inspection)) ||
          (inspection.kind === 'refused' && inspection.reason === 'inspection_already_recorded');
        if (!refusTenu) {
          noter('inspection', { kind: 'answered', answer: inspection });
          return;
        }
        const ouverture = await custodyActs.openReturn(
          { commandId: attemptFor(`return-open|${orderId}|${scelleRetour}`).id, orderId, returnSealId: scelleRetour },
          riderCode,
        );
        if (returnOpened(ouverture) && ici()) setRetourLocal((r) => (r.includes(orderId) ? r : [...r, orderId]));
        noter('retour', { kind: 'answered', answer: ouverture });
      })().catch(() => noter('inspection', { kind: 'answered', answer: { kind: 'unreachable', reason: 'transport' } }));
    },
    [custodyActs, riderCode, attemptFor, cleVisite, scelleRetour, bornesPorte, pourCetteCourse],
  );

  /** Her refusal is on the ledger, the re-seal did not land: ONLY the re-seal
   *  again (same id — a landed one replays), never the question a second time. */
  const reessayerRetourArticle = useCallback(
    (orderId: string) => {
      if (riderCode === null || scelleRetour === null) return;
      const ici = pourCetteCourse();
      const noter = (phase: ActPhase): void => {
        if (ici()) setPorteColis((p) => ({ ...p, [orderId]: { choix: 'refuse', etape: 'retour', phase } }));
      };
      noter({ kind: 'working' });
      void custodyActs
        .openReturn({ commandId: attemptFor(`return-open|${orderId}|${scelleRetour}`).id, orderId, returnSealId: scelleRetour }, riderCode)
        .then(
          (answer) => {
            if (returnOpened(answer) && ici()) setRetourLocal((r) => (r.includes(orderId) ? r : [...r, orderId]));
            noter({ kind: 'answered', answer });
          },
          () => noter({ kind: 'answered', answer: { kind: 'unreachable', reason: 'transport' } }),
        );
    },
    [custodyActs, riderCode, attemptFor, scelleRetour, pourCetteCourse],
  );

  /**
   * BOTH keys, from the session, in ONE act (SE6.2). The seller's key is on
   * the read only once the supplier confirmed; with either key absent nothing
   * is sent — the screen shows the wait instead of a button.
   */
  const sendHandover = useCallback(() => {
    if (riderCode === null || liveAssignment === null) return;
    const sellerKey = liveAssignment.codeRetourFournisseur;
    const riderKey = liveAssignment.codeRetour;
    if (sellerKey === null || riderKey === null) return;
    const key = `return-handover|${liveAssignment.orderId}|${sellerKey}|${riderKey}`;
    // A refused pair spends neither key and is committed under its id, so the
    // retry is a fresh act (the same law as above). Each refusal of armed keys
    // counts toward the five-try lock; a refusal before they are armed does not.
    // The lock (PORTE-FICHIER-1) too: once Séra unlocks, the held id would
    // replay the committed lock for ever.
    if (
      handoverPhase.kind === 'answered' &&
      handoverPhase.answer.kind === 'refused' &&
      (handoverPhase.answer.reason === 'return_two_key_refused' || handoverPhase.answer.reason === 'return_handover_locked')
    ) {
      oublierTentative(key);
    }
    // COLIS-FOURNISSEUR-1 — the two keys hand back every article in the
    // return bag, each on its own ledger (logistics armed both keys on each).
    const rendus = colis === null ? [liveAssignment.orderId] : enRetourIds;
    const attempt = attemptFor(key);
    runAct(setHandoverPhase, () =>
      surColis(rendus, attempt, (orderId, commandId) => custodyActs.completeReturn({ commandId, orderId, sellerKey, riderKey }, riderCode), TENU.remiseRetour),
    );
  }, [custodyActs, riderCode, liveAssignment, handoverPhase, runAct, attemptFor, oublierTentative, surColis, colis, enRetourIds]);

  /**
   * The buyer REFUSES on a valid ground at the door (§6.2's valid column):
   * the same inspection act as the accept, with `buyerAccepts` false and the
   * column named; the ONE fact the rider adds is whether the Séra seal is
   * intact, from which the SERVICE derives the fault (broken → Séra's, intact
   * → the seller's). Keyed on that answer, so the two answers are two acts.
   */
  const sendValidRejection = useCallback(
    (custodySealIntact: boolean) => {
      if (riderCode === null || liveAssignment === null) return;
      const attempt = attemptFor(
        cleVisite(`door-inspection|${liveAssignment.orderId}|refus-valide|${custodySealIntact ? 'intact' : 'abime'}`),
      );
      const porte = bornesPorte(attempt.id);
      setRefusValideOuvert(false);
      runAct(setInspectionPhase, () =>
        custodyActs.recordDoorInspection(
          {
            commandId: attempt.id,
            orderId: liveAssignment.orderId,
            inspectionCategory: CATEGORIE_CONSERVATRICE,
            packageOpened: false,
            manufacturerSealOpened: false,
            custodySealIntact,
            buyerAccepts: false,
            refusalColumn: 'valid',
            startedAt: porte.startedAt,
            completedAt: porte.completedAt,
            evidenceBundleId: `${SANS_PHOTO}-porte-${liveAssignment.orderId}`,
          },
          riderCode,
        ),
      );
    },
    [custodyActs, riderCode, liveAssignment, runAct, attemptFor, cleVisite, bornesPorte],
  );

  /**
   * Card B (founder): absent, she came back inside her window and no longer
   * wants it. Her refusal is her inspection (`buyer_risk`, never final on a
   * single order): custody puts her change of mind in the absence's place,
   * same window end, and the window is the rider's screen again.
   */
  const sendChangementAvisFenetre = useCallback(() => {
    if (riderCode === null || liveAssignment === null) return;
    const attempt = attemptFor(cleVisite(`door-inspection|${liveAssignment.orderId}|changement-avis-fenetre`));
    const porte = bornesPorte(attempt.id);
    runAct(setInspectionPhase, async () => {
      const answer = await custodyActs.recordDoorInspection(
        {
          commandId: attempt.id,
          orderId: liveAssignment.orderId,
          inspectionCategory: CATEGORIE_CONSERVATRICE,
          packageOpened: false,
          manufacturerSealOpened: false,
          custodySealIntact: true,
          buyerAccepts: false,
          refusalColumn: 'buyer_risk',
          startedAt: porte.startedAt,
          completedAt: porte.completedAt,
          evidenceBundleId: `${SANS_PHOTO}-porte-${liveAssignment.orderId}`,
        },
        riderCode,
      );
      if (answer.kind === 'recorded' && answer.body['kind'] === 'invalid_rejection') {
        setReessaiEnCours(false);
        /* Her window is renamed, same end: an expiry asked before is an old
           question, as on card A — the wait page, never « Délai non terminé ». */
        oublierTentative(`door-expire|${liveAssignment.orderId}`);
        setExpirePhase(ACT_IDLE);
      }
      return answer;
    });
  }, [custodyActs, riderCode, liveAssignment, runAct, attemptFor, cleVisite, bornesPorte, oublierTentative]);

  /** The hour custody promised the buyer, from the ledger's answer — never
   *  from this phone's clock. Null when the answer carried none. */
  const fenetreJusqua = (() => {
    if (refusalPhase.kind !== 'answered') return null;
    const iso = windowExpiresAtOf(refusalPhase.answer);
    return iso === null ? null : heureOuaga(new Date(iso));
  })();

  /** Pack R48 — « La cliente refuse le colis » opens its own page, nothing
   *  picked yet. */
  const ouvrirProbleme = useCallback(() => {
    setSceauChoisi(null);
    setRefusValideOuvert(true);
  }, []);

  /**
   * ═══ « UN SOUCI ? » — THE DOOR'S SECONDARY ROAD, on both door screens ═══
   *
   * Under the accept (door mode) and under the code card: the whispering
   * secondary that opens the ladder. Inside an open window it becomes the
   * window itself — the hour, and « Vérifier la fin du délai ». On the door-mode
   * screen it also offers the buyer's VALID refusal (`avecRefusValide`),
   * which is the inspection act's road, not the ladder's.
   *
   * Called as `{PorteSoucis(…)}`, never as an element (the RepereVoix law).
   */
  const PorteSoucis = useCallback((avecRefusValide: boolean): React.JSX.Element => {
    if (ladderSpent) {
      // The 2e passage, or a buyer back after the window expired: no second
      // window exists on the ledger to offer. The buyer's VALID refusal (door
      // mode) is the inspection's road, not the ladder's, and stays reachable.
      return (
        <>
          <FasoBody>{t('reschedule.souci_2e')}</FasoBody>
          {/* REPROGRAMMATION-2 (verifier MINOR, closed): « Le client est là »
              was a mis-tap — the way back to the poster, without a kill. */}
          {clientRevenu ? (
            <FasoGhostButton
              label={t('reschedule.client_pas_la')}
              onPress={() => {
                setClientRevenu(false);
                setReessaiEnCours(false);
              }}
            />
          ) : null}
          {avecRefusValide ? <FasoGhostButton label={t('reject.action')} onPress={ouvrirProbleme} /> : null}
        </>
      );
    }
    if (windowIsOpen(refusalPhase) && expirePhase.kind === 'answered' && payeeDansFenetre) {
      // She paid inside the window: there is no expiry left to ask, and her
      // code, on the card above, finishes the delivery.
      const o = expireOutcome(expirePhase.answer);
      return (
        <>
          <FasoStatusChip tone="ok" label={t(o.title)} />
          {o.hint === undefined ? null : <FasoBody>{t(o.hint)}</FasoBody>}
          {/* Paying does not take away her change of mind (founder, card A).
              Custody renames the open window on it, same end; the expiry
              then asked again is a new question, so both ids are fresh. */}
          <FasoGhostButton
            label={t('reason.change_of_mind')}
            onPress={() => {
              if (liveAssignment === null) return;
              oublierTentative(`door-refusal|${liveAssignment.orderId}|change_of_mind`);
              oublierTentative(`door-expire|${liveAssignment.orderId}`);
              setExpirePhase(ACT_IDLE);
              sendRefusal('change_of_mind');
            }}
          />
        </>
      );
    }
    if (windowIsOpen(refusalPhase)) {
      return (
        <>
          <FasoStatusChip tone="warn" label={fenetreJusqua === null ? t('retry.status') : `${t('retry.until')} ${fenetreJusqua}`} />
          <FasoBody>{t('retry.window_note')}</FasoBody>
          <FasoGhostButton
            label={t(expirePhase.kind === 'working' ? 'acts.sending' : 'retry.expired_action')}
            disabled={expirePhase.kind === 'working'}
            onPress={sendExpire}
          />
          {expirePhase.kind === 'answered' ? (
            (() => {
              const o = expireOutcome(expirePhase.answer);
              return (
                <>
                  <FasoStatusChip tone={o.tone === 'ok' ? 'ok' : o.tone === 'waiting' ? 'warn' : 'bad'} label={t(o.title)} />
                  {o.hint === undefined ? null : <FasoBody>{t(o.hint)}</FasoBody>}
                </>
              );
            })()
          ) : null}
          {ArriveeAReprendre(expirePhase)}
          {/* Card B: back inside the window opened for her absence, she no
              longer wants it — never offered on any other window. */}
          {colis === null && absenceWindow(refusalPhase) && !buyerRefusalRecorded(inspectionPhase) ? (
            <FasoGhostButton
              label={t(inspectionPhase.kind === 'working' ? 'acts.sending' : 'reason.change_of_mind')}
              disabled={inspectionPhase.kind === 'working'}
              onPress={sendChangementAvisFenetre}
            />
          ) : null}
        </>
      );
    }
    return (
      <>
        {refusalPhase.kind === 'answered' ? (
          (() => {
            const o = refusalOutcome(refusalPhase.answer);
            return (
              <>
                <FasoStatusChip tone={o.tone === 'ok' ? 'ok' : o.tone === 'waiting' ? 'warn' : 'bad'} label={t(o.title)} />
                {o.hint === undefined ? null : <FasoBody>{t(o.hint)}</FasoBody>}
              </>
            );
          })()
        ) : null}
        {ArriveeAReprendre(refusalPhase)}
        {avecRefusValide ? <FasoGhostButton label={t('reject.action')} onPress={ouvrirProbleme} /> : null}
        <FasoGhostButton
          label={t(refusalPhase.kind === 'working' ? 'acts.sending' : 'problem.action')}
          disabled={refusalPhase.kind === 'working'}
          onPress={() => {
            setRaisonChoisie(null);
            setRaisonOuverte(true);
          }}
        />
      </>
    );
  }, [refusalPhase, expirePhase, fenetreJusqua, sendExpire, ladderSpent, clientRevenu, payeeDansFenetre, ArriveeAReprendre, liveAssignment, oublierTentative, sendRefusal, colis, inspectionPhase, sendChangementAvisFenetre, ouvrirProbleme]);

  /**
   * ═══ COLIS-FOURNISSEUR-1 — THE PACKAGE'S DOOR (decision c) ═══
   *
   * One article at a time, named in the rider's words (the founder's brief:
   * « le pagne », « les sandales »), one primary action — she keeps it — and
   * the whispering other road — she refuses it, the seal question, and the
   * article goes into the return bag on its own. Then ONE code from her hands
   * over everything she kept. « Un souci ? » stays the whole bag's (she is not
   * there) until the first article is shown.
   *
   * Called as `{PorteColisVue()}`, never as an element (the RepereVoix law).
   */
  const nom = (a: ArticleColis): string =>
    a.libelle ?? `${t('colis.article')} ${articlesPortes.findIndex((x) => x.orderId === a.orderId) + 1}`;
  /** Pack R40/R44/R45 — each article's own outcome, from the session's word
   *  or an act Séra answered; « Accord enregistré » is never « Remis ». */
  const etiquette = (a: ArticleColis): string =>
    t(
      a.etat === 'livree' || livresLocal.includes(a.orderId)
        ? 'colis.etat_remis'
        : a.etat === 'retournee' || (returnDone(handoverPhase) && enRetourIds.includes(a.orderId))
          ? 'colis.etat_rendu'
          : a.etat === 'en_retour' || retourLocal.includes(a.orderId)
            ? 'colis.etat_en_retour'
            : choixArticle(a) === 'annulee'
              ? 'colis.etat_annulee'
              : choixArticle(a) === 'garde'
                ? 'colis.etat_accord'
                : 'colis.etat_a_verifier',
    );
  /** One row per article he carries: its name, then its own outcome. */
  const lignes = (): React.JSX.Element => (
    <>
      {articlesPortes.map((a) => (
        <FasoFactCard key={a.orderId} title={nom(a)} lines={[etiquette(a)]} />
      ))}
    </>
  );
  const PorteColisVue = (): React.JSX.Element | null => {
    if (colis === null) return null;
    if (etatPorte === 'colis_articles') {
      /* Pack R40 « Articles du colis » — what the one package holds, before
         the first article is shown to her. Turning the page sends nothing. */
      const n = articlesIndecis.length;
      return (
        <>
          <FasoBody>{t('colis.porte_aide')}</FasoBody>
          {lignes()}
          <FasoBody>{`${n} ${t(n === 1 ? 'colis.a_verifier_un' : 'colis.a_verifier_plusieurs')}`}</FasoBody>
          <FasoPrimaryButton label={t('colis.verifier_premier')} onPress={() => setColisVu(cleColis)} />
          {PorteSoucis(false)}
        </>
      );
    }
    const courant = articlesIndecis[0];
    if (courant !== undefined && (etatPorte === 'refus_article' || etatPorte === 'probleme')) {
      /* Pack R47 « Refus d'un article », then R48 « Problème avec le produit »:
         the article, why she gives it back, and — for a problem — only what
         the seal looks like. Picking sends nothing; Séra decides the rest. */
      return (
        <>
          <FasoFactCard title={nom(courant)} lines={[t('colis.article_actuel')]} />
          {scelleRetour === null ? (
            <FasoCard>
              <FasoBody>{t('retour.scelle_absent')}</FasoBody>
            </FasoCard>
          ) : etatPorte === 'probleme' ? (
            <>
              <FasoBody>{t('reject.probleme_aide')}</FasoBody>
              <FasoChoix
                label={t('reject.seal_question')}
                options={[
                  { id: 'intact', label: t('reject.seal_intact') },
                  { id: 'abime', label: t('reject.seal_broken') },
                ]}
                choix={sceauChoisi}
                onChoisir={(id) => setSceauChoisi(id === 'abime' ? 'abime' : 'intact')}
              />
              <FasoSealMark code={scelleRetour} label={t('retour.scelle_titre')} />
              <FasoBody>{t('colis.refus_sac')}</FasoBody>
              <FasoPrimaryButton
                label={t('reject.enregistrer')}
                disabled={sceauChoisi === null}
                onPress={() => {
                  if (sceauChoisi !== null) refuserArticle(courant.orderId, sceauChoisi);
                }}
              />
            </>
          ) : (
            <>
              <FasoChoix
                label={t('colis.refus_pourquoi')}
                options={[
                  { id: 'probleme', label: t('colis.refus_probleme') },
                  { id: 'avis', label: t('colis.refus_avis') },
                ]}
                choix={refusChoisi}
                onChoisir={(id) => setRefusChoisi(id === 'avis' ? 'avis' : 'probleme')}
              />
              <FasoSealMark code={scelleRetour} label={t('retour.scelle_titre')} />
              <FasoBody>{t('colis.refus_sac')}</FasoBody>
              {/* A problem is not recorded here: its page asks the seal first. */}
              <FasoPrimaryButton
                label={t(refusChoisi === 'probleme' ? 'colis.refus_suite' : 'colis.refus_enregistrer')}
                disabled={refusChoisi === null}
                onPress={() => {
                  if (refusChoisi === 'avis') refuserArticle(courant.orderId, 'avis');
                  else if (refusChoisi === 'probleme') {
                    setSceauChoisi(null);
                    setRefusProbleme(true);
                  }
                }}
              />
            </>
          )}
          <FasoGhostButton
            label={t('nav.retour')}
            onPress={() => (etatPorte === 'probleme' ? setRefusProbleme(false) : setRefusArticle(null))}
          />
          <PageAvecRetour pile={pagesRetour} retour={() => (etatPorte === 'probleme' ? setRefusProbleme(false) : setRefusArticle(null))} />
        </>
      );
    }
    if (courant !== undefined) {
      const noteLa = porteColis[courant.orderId];
      const travail = noteLa?.phase.kind === 'working';
      const issue =
        noteLa?.phase.kind === 'answered'
          ? noteLa.etape === 'retour' && !(noteLa.phase.answer.kind === 'refused' && noteLa.phase.answer.reason === 'change_of_mind_recorded')
            ? returnOpenOutcome(noteLa.phase.answer)
            : inspectionOutcome(noteLa.phase.answer)
          : null;
      const retourEnAttente = noteLa?.choix === 'refuse' && noteLa.etape === 'retour';
      /* Pack R44 — the articles already decided, read only, each its own fact. */
      const avant = articlesPortes.filter((a) => a.orderId !== courant.orderId && etiquette(a) !== t('colis.etat_a_verifier'));
      const accordAvant = avant.some((a) => etiquette(a) === t('colis.etat_accord'));
      return (
        <>
          <FasoFactCard
            title={nom(courant)}
            lines={[retourEnAttente ? t('colis.article_actuel') : `${t('colis.etat_a_verifier')} · ${t('colis.article_actuel')}`]}
          />
          <FasoBody>{t('colis.porte_aide')}</FasoBody>
          {avant.length > 0 ? (
            <FasoNotice
              tone="info"
              lines={[...avant.map((a) => `${nom(a)} : ${etiquette(a)}`), ...(accordAvant ? [t('colis.accord_pas_remis')] : [])]}
            />
          ) : null}
          {retourEnAttente && scelleRetour !== null ? (
            /* Her refusal is recorded; only the re-seal is left to land. */
            <>
              <FasoSealMark code={scelleRetour} label={t('retour.scelle_titre')} />
              <FasoBody>{t('colis.refus_sac')}</FasoBody>
              <FasoPrimaryButton
                label={t(travail ? 'acts.sending' : 'colis.retour_reessayer')}
                disabled={travail}
                onPress={() => reessayerRetourArticle(courant.orderId)}
              />
            </>
          ) : (
            <>
              <FasoPrimaryButton
                label={t(travail ? 'acts.sending' : 'colis.garde')}
                disabled={travail}
                onPress={() => garderArticle(courant.orderId)}
              />
              <FasoGhostButton
                label={t('colis.refuse')}
                disabled={travail}
                onPress={() => {
                  setRefusChoisi(null);
                  setRefusProbleme(false);
                  setRefusArticle(courant.orderId);
                }}
              />
            </>
          )}
          {issue !== null && issue.tone !== 'ok' ? (
            <FasoNotice
              tone={issue.tone === 'waiting' ? 'warn' : 'bad'}
              live
              lines={[t(issue.title), ...(issue.hint === undefined ? [] : [t(issue.hint)])]}
            />
          ) : null}
          {noteLa === undefined ? null : ArriveeAReprendre(noteLa.phase)}
          {aucunChoixColis ? PorteSoucis(false) : null}
        </>
      );
    }
    const refuses = colis.articles.filter((a) => choixArticle(a) === 'refuse').length;
    /* Part of the package may already be hers (the one code hands over each
       paid article, an unpaid one waits): its row says « Remis », and the
       wait never says no hand-over happened. */
    const dejaRemis = articlesPortes.some((a) => a.etat === 'livree' || livresLocal.includes(a.orderId));
    const reste = (
      <>
        <FasoBody>{`${aRemettreIds.length} ${t(aRemettreIds.length === 1 ? 'colis.a_remettre_un' : 'colis.a_remettre_plusieurs')}`}</FasoBody>
        {refuses > 0 ? <FasoBody>{t('colis.refuses_retour')}</FasoBody> : null}
        {annuleesIds.length > 0 ? <FasoBody>{t('colis.annulee_note')}</FasoBody> : null}
      </>
    );
    if (etatPorte === 'colis_bilan') {
      /* Pack R45 « Bilan des articles » — every article's own outcome, then
         what is left: her code for what she kept. Nothing is sent here. */
      return (
        <>
          {lignes()}
          {reste}
          <FasoPrimaryButton label={t('colis.continuer')} onPress={() => setBilanVu(cleColis)} />
          {/* What she kept and cannot pay for keeps its way out here too. */}
          {PorteSoucis(false)}
        </>
      );
    }
    return (
      <>
        {dejaRemis ? lignes() : null}
        {reste}
        {etatPorte === 'attente' ? (
          /* Pack R37 on a package: Séra has not cleared the door payment of
             what she kept; her code is typed again once she has paid. */
          <>
            <FasoNotice tone="warn" live lines={[t('remise.verifie_autorisation')]} />
            {/* Pack 05: no amount reaches the rider's read, so it is said unknown. */}
            <FasoBody>{t('remise.montant_indisponible')}</FasoBody>
            {dejaRemis ? (
              <FasoBody>{t('remise.capture_pas_preuve')}</FasoBody>
            ) : (
              <FasoFactCard title={t('remise.aucune_confirmee')} lines={[t('remise.capture_pas_preuve')]} />
            )}
            <FasoBody>{t('colis.paie_puis_code')}</FasoBody>
          </>
        ) : liveAssignment?.paymentMode === MODE_PORTE && accordTenu && !paiementConfirme ? (
          /* Pack 09, as on a single article: her accords are recorded, and
             only the payment provider settles the rest. */
          <FasoNotice tone="info" lines={[t('remise.accord_paiement')]} />
        ) : null}
        <FasoActCode
          champ
          chiffres
          note={t('remise.soumise')}
          strings={{
            title: t('remise.code_label'),
            hint: t('remise.code_aide'),
            placeholder: t('remise.code_placeholder'),
            action: t('remise.valider_code'),
            working: t('acts.sending'),
          }}
          working={dropPhase.kind === 'working'}
          outcome={
            // On the wait, its notice says Séra's refusal; no network or no answer still shows.
            dropPhase.kind === 'answered' && !(etatPorte === 'attente' && dropPhase.answer.kind === 'refused')
              ? (() => {
                  const o = dropOutcome(dropPhase.answer);
                  return { title: t(o.title), hint: o.hint === undefined ? undefined : t(o.hint), tone: o.tone };
                })()
              : undefined
          }
          onSubmit={sendDrop}
          onFocus={() => scrollRef.current?.scrollToEnd({ animated: true })}
        />
        {/* Verifier M4 — the ladder's door under the code, as on the single
            road: what she kept and cannot pay for has its way out. */}
        {PorteSoucis(false)}
      </>
    );
  };

  const signIn = useCallback(
    (typed: string) => {
      setSignInState({ kind: 'working' });
      void submitSignIn(sessionPort, typed).then(setSignInState, () =>
        // A thrown port is still an answer the rider deserves: « Séra did not
        // reply », never a silent dead button.
        setSignInState({ kind: 'refused', why: 'unreachable' }),
      );
    },
    [sessionPort],
  );
  /**
   * ═══ COURSIER-EN-SERVICE — the three service acts (founder report
   * 2026-08-08: his rider could NEVER become « libre ») ═══
   *
   * The screen state afterwards is always the SERVER'S word: a shift act's 200
   * carries the registry's own new `state` and THAT is patched into the
   * session; the privacy ack patches only the flag its 200 confirmed; the
   * stale-screen refusals (`already_on_shift` / `not_on_shift`) re-ask
   * `/rider/moi` rather than guessing. Nothing here marks a rider on-shift
   * because a button was tapped (Law 7: queued = pending, never done — an
   * offline act answers `offline` and changes NOTHING).
   */
  const shiftActs = useMemo(() => resolveShiftActs(net, baseLogistique), [net, baseLogistique]);
  const [serviceBusy, setServiceBusy] = useState(false);
  const [serviceAvis, setServiceAvis] = useState<string | null>(null);
  // R14 — an accord on its way: said on screen, and no second tap goes.
  const [accordEnvoi, setAccordEnvoi] = useState(false);
  /** R14 — an accord with no readable answer, once a read of his session
   *  landed: the read says whether Séra has it, and the notice follows it. */
  const [accordRelu, setAccordRelu] = useState<string | null>(null);
  /** The accord with no readable answer, and the read number it was sent
   *  after: only a read that left later can settle it. */
  const accordIncertain = useRef<{ id: string; depuis: number } | null>(null);
  // « Je ne peux pas » on its way: said on screen, and no second answer goes.
  const [refusEnvoi, setRefusEnvoi] = useState(false);
  /** « Je ne peux pas » with no readable answer, the course it named, and the
   *  read number it was sent after: only a read that left later settles it. */
  const refusIncertain = useRef<{ id: string; orderId: string; depuis: number } | null>(null);
  /**
   * Séra R4 (pack R10–R11, R60–R62) — what the service acts left to say,
   * each the server's word or its silence, never a hope:
   *  · `serviceIncertain`: a start or end that got NO readable answer. Séra
   *    may have done it or not, so the act is not offered again until the
   *    session is read (« Actualiser », or the clock's own read).
   *  · `finDemandee`: « Passer hors ligne » was tapped; the confirmation with
   *    the custody read stands until he confirms or stays.
   *  · `finBloquee`: Séra refused the end, by this name; he is still on line.
   *    Its custody word is fresher than the manifest the screen last read,
   *    so it decides what the screen says about his packages.
   *  · `serviceTermine`: the end the registry confirmed, said once on the
   *    off-line screen.
   *  · `privacyEchec`: the acceptance of the notice was not recorded.
   */
  const [serviceIncertain, setServiceIncertain] = useState<'start' | 'end' | null>(null);
  const [finDemandee, setFinDemandee] = useState(false);
  const [finBloquee, setFinBloquee] = useState<RefusService | null>(null);
  /** Reads are numbered: a read sent before an act with no answer cannot
   *  settle it (it may have left before the act reached Séra). */
  const lectureSeq = useRef(0);
  /** The newest read whose session is on screen. */
  const lectureMontree = useRef(0);
  const incertainDepuis = useRef(0);
  const [serviceTermine, setServiceTermine] = useState(false);
  const [privacyEchec, setPrivacyEchec] = useState<'offline' | 'unreachable' | null>(null);
  const [relecture, setRelecture] = useState(false);
  /** Séra R4 phase 8 (pack 02, R63–R66): which of his two destinations he
   *  chose, and the account sheet when it is open. Screen state only: a
   *  switch sends nothing, and a relaunch opens on Service. */
  const [onglet, setOnglet] = useState<'service' | 'courses'>('service');
  const [compte, setCompte] = useState<'compte' | 'confidentialite' | null>(null);
  /** The account's own read result: never written over a course's sentence
   *  (an unconfirmed « Accepter » keeps its guard until Séra answers). */
  const [compteAvis, setCompteAvis] = useState<string | null>(null);
  // A new code, or none, is a new session: nothing an act said under the old
  // one may greet it (a confirmation, a refusal, an unconfirmed answer).
  useEffect(() => {
    setServiceAvis(null);
    setServiceIncertain(null);
    setFinDemandee(false);
    setFinBloquee(null);
    setServiceTermine(false);
    setPrivacyEchec(null);
  }, [riderCode]);
  // A course offered while he was asked « Passer hors ligne ? » is answered
  // first, and the question is dropped: it is asked again, if ever, from a
  // screen that shows what he holds then.
  const propositionId = liveAssignment !== null && liveAssignment.status !== 'acknowledged' ? liveAssignment.assignmentId : null;
  useEffect(() => {
    if (propositionId === null) return;
    // What Séra said of his answer to the last offer is not about this one.
    setServiceAvis((avant) => (avant === 'course.refus_recu' ? null : avant));
    setFinDemandee(false);
    // Its answer window runs: the offer is shown, not left behind a tab or
    // the account sheet.
    setOnglet('service');
    setCompte(null);
  }, [propositionId]);
  /**
   * « Cette course est repartie dans la file » answers a refused « Accepter »
   * before his session is read again. Once that read shows the taken-back
   * card, the card's line is the true one on every road — a cancel sends
   * nothing back to the queue — so the queue sentence goes.
   */
  const carteReprise = colisGardes === 0 && courseQuittee !== null && !finDite(courseQuittee);
  const fermerCourseQuittee = useCallback(() => {
    setCourseQuittee(null);
    // The phone keeps one course: with a new course live, that record is the new course's, and it stays.
    // With none, the steps custody answered for the course that left go with its record: the next rider
    // signing in on this phone finds no record naming this one, so nothing else would forget them.
    if (dwellOrderId === null) {
      void forgetDerniereCourse(derniereCourseStore)
        .then(() => forgetActs(actMemoryStore))
        .catch(() => setPersistFailed(true));
    }
  }, [dwellOrderId, derniereCourseStore, actMemoryStore]);
  // Said with no course on screen, and above a new course that took its place, until he closes it.
  const carteQuittee =
    courseQuittee === null ? null : (
      <FasoCard>
        {courseQuittee === 'livree' ? (
          <FasoNotice tone="ok" lines={[t('delivery.done'), t('remise.sera_confirme')]} />
        ) : courseQuittee === 'rendue' || courseQuittee === 'reglee' ? (
          <FasoNotice tone="ok" lines={[t(courseQuittee === 'rendue' ? 'retour.done' : 'retour.tout_regle')]} />
        ) : (
          <>
            <FasoBody>{courseQuittee === 'fermee' ? t('service.course_fermee') : ligneIndispo}</FasoBody>
            <FasoBody>{t('service.course_aide')}</FasoBody>
          </>
        )}
        <FasoGhostButton label={t('sos.close')} onPress={fermerCourseQuittee} />
      </FasoCard>
    );
  useEffect(() => {
    if (carteReprise && (serviceAvis === 'course.repartie' || serviceAvis === 'course.plus_pour_vous')) setServiceAvis(null);
  }, [carteReprise, serviceAvis]);
  const refreshSession = useCallback((): Promise<'lu' | 'hors_reseau' | 'echec' | 'mort'> => {
    if (riderCode === null) return Promise.resolve('echec');
    lectureSeq.current += 1;
    const numero = lectureSeq.current;
    return submitSignIn(sessionPort, riderCode).then((next) => {
      // Only a full session replaces the session — offline or Séra down must
      // not sign the rider out mid-repair; the act's own sentence stands.
      // A read that lands after the code changed — refused, or a new one typed
      // — speaks for a code that is no longer his: it changes nothing.
      if (next.kind === 'signed_in') {
        // A read that left before one already shown is older news: the newer
        // one stands (a slow road must not put back what Séra took away).
        if (numero < lectureMontree.current) return 'lu';
        lectureMontree.current = numero;
        // A read that brings nothing new keeps the session on screen as it is:
        // read every twenty seconds all day, it draws nothing again.
        setSignInState((prev) =>
          prev.kind !== 'signed_in' || prev.code !== riderCode || JSON.stringify(prev.session) === JSON.stringify(next.session) ? prev : next,
        );
        // What the alerts' outbox owes goes again on every read, even one that
        // changes nothing; with nothing owed, no file is read for it.
        if (sosDu.current) setRelanceSos((n) => n + 1);
        // The server's word is in: an act with no answer is now told by the
        // session itself — if this read left after the act did.
        if (numero > incertainDepuis.current) setServiceIncertain(null);
        const doute = accordIncertain.current;
        if (doute !== null && numero > doute.depuis) {
          accordIncertain.current = null;
          setAccordRelu(doute.id);
        }
        // His « Je ne peux pas » with no answer, read back: still offered to
        // him, Séra has no answer and he may answer again; gone, it ends as his
        // decline — decided here, before this read is drawn without it.
        const refus = refusIncertain.current;
        if (refus !== null && numero > refus.depuis) {
          refusIncertain.current = null;
          if (next.session.assignment?.assignmentId === refus.id) {
            setServiceAvis((avant) => (avant === 'course.refus_incertain' ? 'course.refus_pas_recu' : avant));
          } else {
            laisserCourse(refus.id, refus.orderId);
            setServiceAvis((avant) => (avant === 'course.refus_incertain' ? null : avant));
          }
        }
        return 'lu';
      }
      // …but a 401 is final for this code (see `codeMort`): back to the field.
      if (next.kind === 'refused' && next.why === 'bad_code') {
        codeMort(riderCode);
        return 'mort';
      }
      return next.kind === 'refused' && next.why === 'offline' ? 'hors_reseau' : 'echec';
    }, () => 'echec' as const);
  }, [sessionPort, riderCode, codeMort, laisserCourse]);
  /** « Actualiser » (pack R06, R11, R12, R61): the session read again, on his
   *  tap, with the wait said and the failure named — never an act resent. */
  const relireAvec = useCallback((siLu: (() => void) | null) => {
    if (riderCode === null || relecture) return;
    setRelecture(true);
    setServiceAvis(null);
    void refreshSession().then((r) => {
      setRelecture(false);
      // He asked for the truth and got it: a refused end gives way to it.
      if (r === 'lu') {
        setFinBloquee(null);
        siLu?.();
      } else if (r === 'hors_reseau') setServiceAvis('service.relire_hors_reseau');
      else if (r === 'echec') setServiceAvis('service.relire_echec');
    });
  }, [riderCode, relecture, refreshSession]);
  const relire = useCallback(() => relireAvec(null), [relireAvec]);
  /** R65 « Actualiser mon accès »: the same read, its result said on the
   *  account only. */
  const actualiserAcces = useCallback(() => {
    if (riderCode === null || relecture) return;
    setRelecture(true);
    setCompteAvis(null);
    void refreshSession().then((r) => {
      setRelecture(false);
      if (r === 'hors_reseau') setCompteAvis('service.relire_hors_reseau');
      else if (r === 'echec') setCompteAvis('service.relire_echec');
    });
  }, [riderCode, relecture, refreshSession]);
  // R15 is closed by a read that landed — after it renders, so the phone's
  // record of its course is dropped only when no new course took its place.
  const [fermerApresLecture, setFermerApresLecture] = useState(false);
  useEffect(() => {
    if (!fermerApresLecture) return;
    setFermerApresLecture(false);
    fermerCourseQuittee();
  }, [fermerApresLecture, fermerCourseQuittee]);
  /**
   * ⚠ FOUNDER REPORT (2026-08-09): « I sent the coursier but nothing shows on
   * the sera app. » The session was fetched ONCE, at sign-in, and never again
   * — a course confided a minute later had no road to the screen until the
   * rider signed out and back in, and by then its five-minute ack window was
   * long dead. A signed-in wired build now re-asks `/rider/moi` on a clock;
   * what arrives is always the SERVER'S session, never an invention.
   */
  useEffect(() => {
    if (!WIRED || riderCode === null) return;
    const timer = setInterval(() => void refreshSession(), MOI_POLL_MS);
    // Back from the map app (or any other): what he sees may be a poll old,
    // so the session is read once, now.
    const retour = AppState.addEventListener('change', (etat) => {
      if (etat === 'active') void refreshSession();
    });
    return () => {
      clearInterval(timer);
      retour.remove();
    };
  }, [WIRED, riderCode, refreshSession]);
  const accepterPrivacy = useCallback(() => {
    if (riderCode === null || serviceBusy) return;
    setServiceBusy(true);
    setServiceAvis(null);
    setPrivacyEchec(null);
    void shiftActs.ackPrivacy(riderCode).then((r) => {
      setServiceBusy(false);
      if (r.ok) {
        setSignInState((prev) =>
          prev.kind === 'signed_in'
            ? { ...prev, session: { ...prev.session, privacyAckOk: true } }
            : prev,
        );
        return;
      }
      // A 401 is the code's death, never « no answer » (pack R67).
      if (r.reason === 'unauthorized') codeMort(riderCode);
      else setPrivacyEchec(r.reason);
    });
  }, [shiftActs, riderCode, serviceBusy, codeMort]);
  const acteService = useCallback(
    (quel: 'start' | 'end') => {
      if (riderCode === null || serviceBusy) return;
      setServiceBusy(true);
      setServiceAvis(null);
      setServiceIncertain(null);
      setFinBloquee(null);
      setServiceTermine(false);
      // Any read already on its way left before this act.
      incertainDepuis.current = lectureSeq.current;
      const act = quel === 'start' ? shiftActs.startShift(riderCode) : shiftActs.endShift(riderCode);
      void act.then((r) => {
        setServiceBusy(false);
        if (r.ok) {
          setSignInState((prev) =>
            prev.kind === 'signed_in' ? { ...prev, session: { ...prev.session, shift: r.shift } } : prev,
          );
          setFinDemandee(false);
          if (quel === 'end') setServiceTermine(true);
          return;
        }
        if (r.reason === 'refused') {
          setServiceAvis(refusServiceKey(r.refus));
          setFinDemandee(false);
          // An end refused by name leaves him on line (pack R61); a stale
          // screen is not a block — the read below tells the truth.
          if (quel === 'end' && r.refus !== 'not_on_shift') setFinBloquee(r.refus);
          // Every refusal means the screen's facts were behind Séra's: read
          // them again (the sentence above explains any jump).
          void refreshSession();
          return;
        }
        // A 401 is the code's death, never « no answer » (pack R67).
        if (r.reason === 'unauthorized') {
          codeMort(riderCode);
          return;
        }
        // Offline: nothing left the phone, so nothing changed — said, and the
        // same act may go again from the same screen.
        if (r.reason === 'offline') {
          setServiceAvis('service.hors_reseau');
          return;
        }
        // No readable answer: Séra may have done it. Never resent by itself,
        // never offered again before the session is read (pack R11).
        setFinDemandee(false);
        setServiceIncertain(quel);
      });
    },
    [shiftActs, riderCode, serviceBusy, refreshSession, codeMort],
  );
  /**
   * SERA-FLOW — the ACCEPT (founder 2026-08-09: « it will tap and accept it »).
   * The 200 is the BOOK's word (`acknowledged`); the session is then re-asked
   * rather than patched by hope. A refusal means the course is no longer his
   * to accept — expired back to the queue or gone — said in one sentence, and
   * the refresh clears the card.
   */
  const accepterCourse = useCallback(
    (assignmentId: string) => {
      if (riderCode === null || serviceBusy) return;
      setServiceBusy(true);
      setAccordEnvoi(true);
      setServiceAvis(null);
      void shiftActs.accepterCourse(riderCode, assignmentId).then((r) => {
        // An answer that moves the course is read back before « Accepter »
        // can show again: until the read lands, the accord is still on its way.
        const fini = (): void => {
          setServiceBusy(false);
          setAccordEnvoi(false);
        };
        if (r.ok) {
          // Séra has the accord. A read that fails after it would leave the
          // offer drawn as before, with no word: it says Séra has it.
          void refreshSession()
            .then((lu) => {
              if (lu !== 'lu') setServiceAvis('course.accord_recu');
            })
            .finally(fini);
          return;
        }
        if (r.reason === 'refused') {
          // R15: the book said no — the read that follows takes the course
          // away (or, for a rider Séra no longer counts certified, shows why),
          // and the screen says why from this answer.
          refusAccord.current = { id: assignmentId, refus: r.refus };
          setServiceAvis(r.refus === 'not_active' ? 'course.repartie' : 'course.plus_pour_vous');
          void refreshSession().finally(fini);
          return;
        }
        fini();
        // A 401 is the code's death, never « no answer » (pack R67).
        if (r.reason === 'unauthorized') {
          codeMort(riderCode);
          return;
        }
        if (r.reason === 'offline') {
          setServiceAvis('course.accord_hors_reseau');
          return;
        }
        // No readable answer: the book may have it. « Accepter » waits for a
        // read sent after it (his own, at once, or the clock's), so a recorded
        // accord leads on and an unrecorded one may go again — the door
        // answers a repeated accord as the same one.
        accordIncertain.current = { id: assignmentId, depuis: lectureSeq.current };
        setServiceAvis('course.accord_incertain');
        void refreshSession();
      });
    },
    [shiftActs, riderCode, serviceBusy, refreshSession, codeMort],
  );
  /**
   * « JE NE PEUX PAS » (founder 2026-12-21: « Add a quiet « Je ne peux pas »
   * under « Accepter ». The course goes back in the queue at once. »). His
   * answer goes once, on his code, and only Séra's 200 says it was received.
   * It is never queued: with no network nothing left the phone, he is told so,
   * and the offer and its answer-by time stay with both answers. With no
   * readable answer Séra may have it: the next read of his session settles it.
   */
  const refuserCourse = useCallback(
    (assignmentId: string, orderId: string) => {
      if (riderCode === null || serviceBusy) return;
      setServiceBusy(true);
      setRefusEnvoi(true);
      setServiceAvis(null);
      void shiftActs.refuserCourse(riderCode, assignmentId).then((r) => {
        const fini = (): void => {
          setServiceBusy(false);
          setRefusEnvoi(false);
        };
        if (r.ok) {
          fini();
          laisserCourse(assignmentId, orderId);
          setServiceAvis('course.refus_recu');
          void refreshSession();
          return;
        }
        if (r.reason === 'refused') {
          // The book said no: the course was no longer his to answer — told as
          // a refused accord is, and the read that follows takes it away.
          refusAccord.current = { id: assignmentId, refus: r.refus };
          setServiceAvis(r.refus === 'not_active' ? 'course.repartie' : 'course.plus_pour_vous');
          void refreshSession().finally(fini);
          return;
        }
        fini();
        // A 401 is the code's death, never « no answer » (pack R67).
        if (r.reason === 'unauthorized') {
          codeMort(riderCode);
          return;
        }
        if (r.reason === 'offline') {
          setServiceAvis('course.refus_hors_reseau');
          return;
        }
        refusIncertain.current = { id: assignmentId, orderId, depuis: lectureSeq.current };
        setServiceAvis('course.refus_incertain');
        void refreshSession();
      });
    },
    [shiftActs, riderCode, serviceBusy, refreshSession, codeMort, laisserCourse],
  );
  // The course Séra took the accord for is open, or gone: the line has said its part.
  useEffect(() => {
    if (liveAssignment !== null && liveAssignment.status !== 'acknowledged') return;
    setServiceAvis((avant) => (avant === 'course.accord_recu' ? null : avant));
  }, [liveAssignment]);
  // The read has landed: the course still offered means Séra has no accord,
  // and « Accepter » may go again; accepted or gone, the doubt is over.
  useEffect(() => {
    if (accordRelu === null) return;
    setAccordRelu(null);
    const encoreOfferte = liveAssignment !== null && liveAssignment.assignmentId === accordRelu && liveAssignment.status !== 'acknowledged';
    setServiceAvis((avant) => (avant !== 'course.accord_incertain' ? avant : encoreOfferte ? 'course.accord_pas_recu' : null));
  }, [accordRelu, liveAssignment]);
  /** An answer to the offer is in the air, or Séra's word on it is not read
   *  back yet: neither answer may go. */
  const reponseEnVol =
    serviceBusy || serviceAvis === 'course.accord_incertain' || serviceAvis === 'course.accord_recu' || serviceAvis === 'course.refus_incertain';
  const screen = stack[stack.length - 1] ?? START;
  const active = world.courses.find((c) => c.id === activeId) ?? null;
  const allChecked = POLICY_CHECK_IDS.every((id) => checks[id] === true);
  /** ⚠ ANSWERED, not ticked (A4). `allChecked` asks « are they all conforme »;
   *  this asks « has the rider said something about every one » — the gate that
   *  stops an unfinished list ever reaching the single-use pickup code. */
  const allAnswered = POLICY_CHECK_IDS.every((id) => checks[id] !== undefined);
  /**
   * COURSE-BRIEF (founder ruling 2026-08-09) — « camera capture is optional,
   * and it's used only in case if product on pick up is different from the
   * photos. » A difference is exactly a check answered « Non »: that is when
   * the camera is offered and its sentence changes from an invitation to the
   * thing that supports the refusal (§6.1 puts the pickup cost on the seller,
   * so the picture is what makes that claim answerable).
   */
  const ecartConstate = POLICY_CHECK_IDS.some((id) => checks[id] === false);

  // SERA-S4 · the reconnect drain sender. The LIVE sender posts each queued write to
  // its service at assembly; here it models the server accepting on reconnect
  // ('applied', like SANDBOX_EVIDENCE_ACK) so the backlog drains truthfully in the
  // walkable demo. The rider never asserts this.
  /**
   * ═══ ⚠ VERIFIER BLOCKER A1 — THE SOS WAS BEING DELETED, NOT SENT ═══
   *
   * This was `async () => 'applied'` for EVERY entry, and `outbox.flush` drops
   * anything reported `applied`. So a raised SOS persisted to disk, and the
   * next reconnect — which fires on MOUNT, since connectivity initialises
   * `'online'` — marked it delivered and **erased it**. Nothing was sent, the
   * backlog cleared, and the rider believed Séra had it. 4d built
   * `httpSosSender` to fix exactly this and I never wired it; the commit
   * message claiming otherwise was false, and this is where that is undone.
   *
   * WIRED   ⇒ the real sender. An SOS settles ONLY on a server 200; anything
   *            else keeps it pending and visible in the backlog, and the next
   *            reconnect retries it with the same `command_id`.
   * UNWIRED ⇒ the demo world's stand-in, unchanged: there is no server to
   *            reach, the whole app is a walkable demo, and its own footer
   *            says so.
   *
   * ⚠ A KIND THIS SENDER DOES NOT SPEAK IS KEPT PENDING, NEVER « APPLIED ».
   * Today the wired arm creates no `delivery.evidence` entries (that capture
   * lives in the demo tree), so nothing accumulates — but if one ever appears,
   * it stays queued and counted rather than being silently dropped the way the
   * SOS was. Reporting a success we did not perform is the bug, not the
   * backlog.
   */
  /**
   * SOS-VRAI-1 (founder ruling, 2026-11-30: « It leaves the phone with no
   * name »). With no code in memory — a fresh phone, an app restart, a code
   * the rider door just refused — the alert goes to Séra's door for alerts
   * with no name, under this phone's own id, instead of waiting for a sign-in
   * that may never come. A 401 at the rider door signs him out (`codeMort`)
   * and the same alert goes the unnamed way at once.
   */
  const phoneIdStore = useMemo(() => createDocumentPhoneIdStore(), []);
  /** Why an alert the sheet speaks for is still on the phone. */
  const sosRefus = useRef(new Map<string, SosRefus>());
  /** Why the last try that left an alert on the phone did not land. After a
   *  refusal Séra named, nothing goes by itself and nothing promises it will
   *  (pack 07, R73); after a relaunch it is unknown until the next try. */
  const [sosRaison, setSosRaison] = useState<SosRefus | null>(null);
  const sosRefusFinal = sosRaison === 'refusee' || sosRaison === 'plein';
  const reconnectSender = useMemo(() => {
    const base = baseLogistique;
    if (!WIRED || base === '') {
      return async (): Promise<FlushOutcome> => (WIRED ? 'collision-refused' : 'applied');
    }
    return resolveSosSender({
      base,
      code: signInState.kind === 'signed_in' ? signInState.code : null,
      riderId: signInState.kind === 'signed_in' ? signInState.session.riderId : null,
      phoneId: () => phoneIdOf(phoneIdStore),
      onUnauthorized: codeMort,
      onRefus: (commandId, why) => {
        sosRefus.current.set(commandId, why);
        setSosRaison(why);
      },
    });
  }, [WIRED, baseLogistique, signInState, phoneIdStore, codeMort]);
  const refreshBacklog = useCallback(() => {
    // a durable-read failure is itself a durability-health signal → surface it,
    // never an unhandled rejection.
    void pendingCount(outboxStore).then(setBacklog, () => setPersistFailed(true));
  }, [outboxStore]);
  // The port drives `connectivity`; on device expo-network feeds the same port.
  useEffect(() => {
    const unsubscribe = net.subscribe(setConnectivity);
    const unbind = bindDeviceConnectivity(net);
    return () => {
      unsubscribe();
      unbind();
    };
  }, [net]);
  /**
   * A FILE KEPT ASIDE STAYS SAID. The device store moved bytes it could not
   * read out of the way and started a fresh file; whatever they held was never
   * sent, so an empty drain later must not clear the notice.
   */
  const keptAside = useRef(false);
  useEffect(
    () =>
      onFileKeptAside(() => {
        keptAside.current = true;
        setPersistFailed(true);
      }),
    [],
  );
  /**
   * ⚠ AN SOS THE PHONE COULD NOT SAVE IS STILL OWED. Saving is the safety net,
   * never the gate: a refused save sends the alert anyway, and until Séra has
   * it, it is held here — in memory, since the disk said no — and sent again on
   * every reconnect with the same command_id.
   */
  const unsavedSos = useRef<OutboxEntry[]>([]);
  /** The SOS the open sheet speaks for. An older alert's late answer never
   *  speaks for a newer one. */
  const sosShown = useRef<string | null>(null);
  /**
   * ⚠ ONLY THE LAST TRY TO LAND SPEAKS. Several sends can carry the same
   * alert at once: the hold, « Réessayer l'envoi », and the reconnect drain,
   * which runs again on every poll, network bounce or sign-out. A drain that
   * finds the alert already in another try's hands skips it and finds it
   * « still owed »; said aloud, that was « Pas de réponse de Séra » over an
   * alert still on its way, with a retry that had nothing to send. So each
   * try is counted while it is in the air, the page waits for the last one,
   * and what it then says is what the phone still owes, read again, never the
   * answer one try happened to get.
   */
  const sosEnVol = useRef(new Map<string, number>());
  const sosDecolle = useCallback((commandId: string) => {
    sosEnVol.current.set(commandId, (sosEnVol.current.get(commandId) ?? 0) + 1);
  }, []);
  const sosAtterrit = useCallback(
    async (commandId: string, leve: boolean) => {
      const reste = (sosEnVol.current.get(commandId) ?? 1) - 1;
      if (reste > 0) {
        sosEnVol.current.set(commandId, reste);
        return;
      }
      sosEnVol.current.delete(commandId);
      if (sosShown.current !== commandId) return;
      const owed =
        unsavedSos.current.some((e) => e.commandId === commandId) ||
        (await stillPending(outboxStore, commandId).catch(() => true));
      if (sosShown.current !== commandId || sosEnVol.current.has(commandId)) return;
      setSosPourquoi(sosRefus.current.get(commandId) ?? 'reseau');
      setSosDelivered(owed ? 'owed' : 'reached');
      // Pressed offline, the page said the alert waits for the network; once
      // Séra has answered, that is no longer true.
      if (leve && WIRED) setSos((s) => (s === 'queued' ? 'raised' : s));
    },
    [outboxStore, WIRED],
  );
  /** An alert the disk refused is said by the notice until Séra has it, then
   *  the notice goes under the drain's own rule: nothing owed, nothing set aside. */
  const leverAvisDisque = useCallback(() => {
    if (unsavedSos.current.length > 0 || keptAside.current) return;
    void pendingCount(outboxStore).then((n) => {
      if (n === 0 && unsavedSos.current.length === 0 && !keptAside.current) setPersistFailed(false);
    }, () => setPersistFailed(true));
  }, [outboxStore]);
  /**
   * Signed in, every read of his session sends what is owed again: the read
   * itself beats (`refreshSession`), while the outbox holds an alert or the
   * disk refused one. Signed out nothing reads, so an alert Séra did not
   * take waits on a beat of its own while the phone is online: the same alert,
   * under its command_id, so Séra counts it once.
   */
  const [relanceSos, setRelanceSos] = useState(0);
  const sosDu = useRef(false);
  sosDu.current = backlog > 0 || persistFailed;
  const connecteSos = signInState.kind === 'signed_in';
  useEffect(() => {
    if (!WIRED || connectivity !== 'online' || connecteSos || sosRefusFinal || (backlog === 0 && !persistFailed)) return;
    const id = setInterval(() => setRelanceSos((n) => n + 1), MOI_POLL_MS);
    return () => clearInterval(id);
  }, [WIRED, connectivity, connecteSos, sosRefusFinal, backlog, persistFailed]);
  // Reconnect → flush the durable outbox, the banner clears with the backlog; offline
  // just re-counts what is queued (queued = pending, never done — SE-I06 family).
  useEffect(() => {
    if (connectivity === 'online') {
      // Beside the drain, never behind it: a drain that fails must not hold back
      // an alert that was never saved. One already in the air is left to its try.
      for (const entry of unsavedSos.current) {
        if (sosEnVol.current.has(entry.commandId)) continue;
        sosDecolle(entry.commandId);
        void reconnectSender(entry)
          .then((outcome) => {
            if (outcome !== 'collision-refused') {
              unsavedSos.current = unsavedSos.current.filter((e) => e.commandId !== entry.commandId);
              leverAvisDisque();
            }
          })
          .finally(() => sosAtterrit(entry.commandId, true));
      }
      // An alert the disk never held is not in the outbox: its own send above speaks for it.
      const shown = sosShown.current;
      const parle = shown !== null && !unsavedSos.current.some((e) => e.commandId === shown) ? shown : null;
      if (parle !== null) sosDecolle(parle);
      void drainOnReconnect(outboxStore, reconnectSender)
        .then((remaining) => {
          setBacklog(remaining);
          if (remaining === 0 && unsavedSos.current.length === 0 && !keptAside.current) setPersistFailed(false);
        })
        .finally(() => {
          if (parle !== null) void sosAtterrit(parle, true);
        });
    } else {
      refreshBacklog();
    }
  }, [connectivity, outboxStore, reconnectSender, refreshBacklog, sosDecolle, sosAtterrit, leverAvisDisque, relanceSos]);

  // SOS hold timer — a deliberate HOLD fires the SOS; released or unmounted, it
  // is cleared. There are NO post-fire timers: the acknowledgment comes from the
  // store (a real dispatch/network response), never a fake countdown.
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearHold = useCallback(() => {
    if (holdTimer.current) {
      clearTimeout(holdTimer.current);
      holdTimer.current = null;
    }
  }, []);
  useEffect(() => clearHold, [clearHold]);

  const go = useCallback((next: Screen) => {
    if (!JOURNEY[stack[stack.length - 1] ?? START].includes(next)) return;
    setStack((s) => [...s, next]);
  }, [stack]);
  // The course list is a fixed waypoint, never a pushed layer: every in-course
  // « Retour aux courses » lands here, so the list can never sit above a stale
  // course screen (the verifier's push-then-pop route).
  const toCourses = useCallback(() => setStack([START, 'courses']), []);
  /**
   * BACK TO WAITING — `service` is the rider's initial, available state, and
   * `setStack([START])` makes it the WHOLE stack: nothing of the finished course
   * is left behind to pop back into. The delivered screen's one action uses it.
   */
  const enService = useCallback(() => setStack([START]), []);
  const back = useCallback(() => {
    // WO-4.1 rule (journaled; a TOTAL rule after two verifier findings — stale
    // in-course screens must be unreachable BY CONSTRUCTION): a course's truth
    // lives in course.step, so no course screen is ever revealed by popping.
    // « Retour » on a course screen goes to the course list; on the list it
    // goes home; on the root it does nothing. No pop arm exists.
    const current = stack[stack.length - 1] ?? START;
    if (current === 'courses') {
      setStack([START]);
      return;
    }
    if (COURSE_BACK_STEPS.includes(current)) {
      setStack([START, 'courses']);
    }
  }, [stack]);
  const reset = useCallback(() => {
    clearHold();
    // createDemoWorld() also clears any incident (incident: null).
    setWorld(createDemoWorld());
    setStack([START]);
    setShift('off');
    net.set('online');
    setBacklog(0);
    setPersistFailed(false);
    setActiveId(null);
    setChecks({});
    setWindowUntil('');
    setProposalUntil(proposalDeadlineHhmm());
    setPlaying(false);
    setCalling(false);
    setCodeStr('');
    setCelebrate(false);
    setSos('closed');
    setKey1(false);
    setKey2(false);
    setOneKeyMsg(false);
  }, [clearHold, net]);

  /** Every custody move: the store calls custody-flow (throws out-of-order),
   * the world re-renders, the stack follows the rule's outcome. */
  const walk = useCallback((move: (w: DemoWorld) => CourseStep) => {
    const next = move(world);
    setWorld({ ...world });
    go(next);
  }, [world, go]);

  const openCourse = useCallback((course: DemoCourse) => {
    setActiveId(course.id);
    setChecks({});
    setCodeStr('');
    setPlaying(false);
    setCalling(false);
    setKey1(false);
    setKey2(false);
    setOneKeyMsg(false);
    go(course.step);
  }, [go]);

  // The arrival celebration fires when the drop code lands the course at
  // 'delivered' — ≤ 800 ms, non-blocking, tap-to-skip, static under reduced
  // motion (the component owns that).
  useEffect(() => {
    if (screen === 'delivered') setCelebrate(true);
  }, [screen]);

  // SOS — one gesture from any screen; opening only reveals the sheet, firing
  // requires a deliberate HOLD (neither accidental nor missable).
  const openSos = useCallback(() => {
    // The page covers everything: a keyboard left up would cover its hold.
    Keyboard.dismiss();
    setSosDelivered(null);
    setSosGarde('attente');
    sosShown.current = null;
    setSos('confirm');
  }, []);
  const cancelSos = useCallback(() => {
    clearHold();
    setSos('closed');
  }, [clearHold]);
  // Firing builds the REAL incident in the store (custody-safe: no course is
  // read or moved) and drives the sheet from its honest status — queued
  // (offline, no ack) / raised (in-hours) / escalated (out-of-hours). SERA-S4:
  // the connectivity is now the REAL port signal (the dispatch-hours stay a typed
  // sandbox value the live roster feed drives at assembly).
  const fireSos = useCallback(() => {
    // SERA-S3: mint the command_id ONCE at the gesture (the incident's stable
    // identity), raise the in-memory incident INSTANTLY (a safety SOS never waits
    // on disk), then persist the raise to the outbox in the background — so it
    // survives a kill+reboot and flushes at-least-once with dedup on this id.
    const commandId = mintCommandId();
    /**
     * ⚠ VERIFIER BLOCKER A9 — EVERY SOS FROM A WIRED BUILD MISREPORTED ITSELF.
     * `DEMO_RIDER_ID` ('rider-moussa-demo') went into the payload; `onShift`
     * was always false (the shift control lives in the demo tree, which a
     * wired build never renders) and `activeCourseId` always null. The
     * dispatcher would have been handed an alert naming a rider who does not
     * exist. On a wired build the identity is the SIGNED-IN rider and the
     * course is their live assignment; the SERVER overrides `riderId` from the
     * code regardless, but sending a fiction was indefensible.
     */
    const sosRiderId = WIRED ? (signInState.kind === 'signed_in' ? signInState.session.riderId : '') : DEMO_RIDER_ID;
    const sosCourseId = WIRED ? (liveAssignment?.orderId ?? null) : activeId;
    /**
     * ⚠ FROM THE SERVER, NOT THE DEMO TOGGLE (blocker A4). `shift` is demo
     * state whose setters all live in the `!WIRED` tree, so a wired build filed
     * every alert as `onShift: false` WHILE NAMING THE RIDER'S LIVE COURSE —
     * one object contradicting itself on the dispatcher's safety board. When
     * the server's answer is unrecognisable we send the live-course fact rather
     * than asserting a shift state nobody confirmed.
     */
    const sosOnShift = WIRED
      ? (onShiftFromSession(signInState.kind === 'signed_in' ? signInState.session.shift : null)
         ?? sosCourseId !== null)
      : shift === 'on';
    const raised = raiseSos(world, commandId, {
      riderId: sosRiderId,
      onShift: sosOnShift,
      activeCourseId: sosCourseId,
      connectivity,
      hours: SANDBOX_DISPATCH_HOURS,
    });
    setWorld({ ...world });
    sosShown.current = commandId;
    setSosGarde('attente');
    const sosIntent: SosRaiseIntent = {
      riderId: sosRiderId,
      hours: SANDBOX_DISPATCH_HOURS,
      onShift: sosOnShift,
      activeCourseId: sosCourseId,
      raisedAt: raised.raisedAt,
    };
    // SERA-S4: the S3-named `.catch` hardening lands here — a background-persist
    // failure routes to the banner surface (persistFailed); success refreshes the
    // real backlog count. The safety incident already showed instantly regardless.
    void appendSosRaise(outboxStore, commandId, sosIntent)
      .then(async () => {
        if (sosShown.current === commandId) setSosGarde('oui');
        /**
         * ⚠ VERIFIER BLOCKER A4 — THE ALERT WAS NOT SENT WHEN IT WAS RAISED.
         * Appending to the outbox was the whole of `fireSos`, and the only
         * caller of the sender is the reconnect effect, whose deps
         * (`connectivity`, `outboxStore`, `reconnectSender`, `refreshBacklog`)
         * this function changes NONE of. So a rider in danger, online, signed
         * in, held the disc — and the raise sat on the handset until the
         * device happened to bounce offline→online. The wire built in 4d was
         * never reached on the one path it exists for.
         *
         * It is sent HERE, now, and the entry keeps its persisted command_id,
         * so the reconnect drain remains the safety net rather than the plan.
         */
        // Delivered = the outbox no longer owes it, read when the last try lands.
        // Never inferred from « the request did not throw ». Pressed offline,
        // nothing was tried and nothing is said: the page waits for the network.
        if (connectivity === 'online') {
          sosDecolle(commandId);
          await drainOnReconnect(outboxStore, reconnectSender).finally(() => sosAtterrit(commandId, false));
        }
        await refreshBacklog();
      }, async () => {
        setPersistFailed(true);
        if (sosShown.current === commandId) setSosGarde('non');
        // The disk refused it: send it as is, and hold it in memory until Séra has it.
        const entry: OutboxEntry = { commandId, kind: SOS_RAISE_KIND, payload: sosIntent, status: 'pending' };
        unsavedSos.current = [...unsavedSos.current, entry];
        if (connectivity !== 'online') return;
        sosDecolle(commandId);
        await reconnectSender(entry)
          .then((outcome) => {
            if (outcome !== 'collision-refused') {
              unsavedSos.current = unsavedSos.current.filter((e) => e.commandId !== commandId);
              leverAvisDisque();
            }
          })
          .finally(() => sosAtterrit(commandId, false));
      });
    const status = raised.status;
    if (status === 'queued') setSos('queued');
    else if (status === 'escalated') setSos('escalated');
    else if (status === 'acknowledged') setSos('acknowledged');
    else setSos('raised');
  }, [world, shift, activeId, connectivity, outboxStore, refreshBacklog, reconnectSender, sosDecolle, sosAtterrit, leverAvisDisque, WIRED, signInState, liveAssignment]);
  const sosHoldStart = useCallback(() => {
    if (holdTimer.current) clearTimeout(holdTimer.current);
    holdTimer.current = setTimeout(fireSos, SOS_HOLD_MS);
  }, [fireSos]);
  const sosHoldEnd = useCallback(() => clearHold(), [clearHold]);
  // The rider CANNOT self-acknowledge. This is the dispatch/network response
  // arriving — a SANDBOX stand-in that drives the store's acknowledgeSos (which
  // THROWS on a queued incident), never the rider's own hand.
  const sosSandboxAck = useCallback(() => {
    /**
     * ⚠ VERIFIER BLOCKER A2, THE HALF I MISSED. My first fix changed the
     * `raised` words on a wired build but left this preview button, so ONE TAP
     * still flipped the sheet to « On vous a vu. / Quelqu'un arrive pour
     * vous. » — the same false promise, on a build a real rider signs into.
     * The stand-in exists to make the demo walkable; on a wired build there is
     * a real dispatcher and a real ack, and nothing here may stand in for
     * either.
     */
    if (WIRED) return;
    if (world.incident === null) return;
    acknowledgeSos(world, world.incident.responder);
    setWorld({ ...world });
    setSos('acknowledged');
  }, [world, WIRED]);
  const sosSafe = useCallback(() => setSos('over'), []);
  const sosClose = useCallback(() => {
    clearSos(world);
    setWorld({ ...world });
    clearHold();
    setSos('closed');
  }, [world, clearHold]);
  /**
   * Pack R73 « Réessayer si permis ». The SAME alert again, under its own
   * command_id, so Séra counts it once: an alert the disk never held goes
   * from memory, a saved one drains with the outbox. Never a second alert, and
   * never offered while a try is in the air (the page shows « Envoi du SOS »).
   */
  const renvoyerSos = useCallback(() => {
    const shown = sosShown.current;
    if (shown === null || connectivity !== 'online') return;
    setSosDelivered(null);
    // A try of this alert is already in the air (the reconnect drain went
    // again): it speaks when it lands. A second send would add nothing.
    if (sosEnVol.current.has(shown)) return;
    sosDecolle(shown);
    const enMemoire = unsavedSos.current.find((e) => e.commandId === shown);
    const essai: Promise<unknown> =
      enMemoire !== undefined
        ? reconnectSender(enMemoire).then((outcome) => {
            if (outcome !== 'collision-refused') {
              unsavedSos.current = unsavedSos.current.filter((e) => e.commandId !== shown);
              leverAvisDisque();
            }
          })
        : drainOnReconnect(outboxStore, reconnectSender).then(setBacklog);
    // A try that throws has not reached Séra: what is still owed says so.
    void essai.catch(() => undefined).then(() => sosAtterrit(shown, false));
  }, [connectivity, outboxStore, reconnectSender, sosDecolle, sosAtterrit, leverAvisDisque]);
  /**
   * ⚠ THE WIRED PAGE SAYS WHAT SÉRA HAS, NEVER WHAT THE RIDER DID (verifier
   * blockers A2, then A5; pack R70–R73). The words follow the DELIVERY FACT,
   * not the build flag and not the gesture:
   *   · 'reached' — the outbox settled it against a real 200. « Séra a reçu
   *     l'alerte » and that no human has answered yet: the server recorded
   *     it, nobody has necessarily seen it, no phone has rung.
   *   · 'owed'   — still on the phone. WHY picks the page (SOS-VRAI-1): only
   *     'reseau' (no real answer: no network, a timeout or a failing server)
   *     claims no refusal it never heard — offline it waits for the network,
   *     online its result is unknown (pack R73); 'refusee' and 'plein' are
   *     « SOS non enregistré », and a full door says to call Séra now (his
   *     ruling).
   *   · null     — in the air. « Envoi du SOS », never a claim.
   * Whether the phone itself holds the alert (`sosGarde`) is said beside it:
   * « enregistrée ici » only after the save answered yes.
   */
  const sosNonGardee = sosGarde === 'non' ? [t('sos.non_gardee')] : [];
  const sosEnvoi: SosPage =
    sosDelivered === 'reached'
      ? { title: t('sos.titre_recu'), notice: [t('sos.reached'), t('sos.humain_non_confirme')] }
      : sosDelivered === 'owed'
        ? sosPourquoi === 'plein'
          ? { title: t('sos.titre_refus'), notice: [t('sos.plein'), t('sos.plein_hint'), ...sosNonGardee] }
          : sosPourquoi === 'refusee'
            ? { title: t('sos.titre_refus'), notice: [t('sos.pas_notee_hint'), ...sosNonGardee] }
            : {
                title: t(connectivity === 'online' ? 'sos.titre_inconnu' : 'sos.queued'),
                // « repart avec le réseau » only while offline. Online, the
                // phone sends it again by itself: on every read of his session
                // when signed in, on its own beat when signed out.
                notice: [
                  t('sos.sans_reponse'),
                  ...(sosGarde === 'oui' ? [t(connectivity === 'online' ? 'sos.gardee_ici' : 'sos.reste_ici')] : sosNonGardee),
                  ...(connectivity === 'online' ? [t('sos.renvoi_seul')] : []),
                ],
              }
        : { title: t('sos.titre_envoi'), notice: [t('sos.envoi_en_cours'), ...sosNonGardee] };
  /** An earlier alert Séra does not have yet. On a live build the outbox holds
   *  only alerts (see the sender above), so what it owes is an alert. Its line
   *  follows the last try: a refusal Séra named sends people to Séra, and only
   *  an unknown result is sent again by itself. */
  const sosPrecedente = WIRED && (backlog > 0 || unsavedSos.current.length > 0)
    ? [
        t('sos.precedente_due'),
        t(sosRaison === 'plein' ? 'sos.plein_hint' : sosRaison === 'refusee' ? 'sos.precedente_refusee' : 'sos.renvoi_seul'),
      ]
    : [];
  /** Pressed offline: it has never left the phone. */
  const sosEnAttente: SosPage = {
    title: t('sos.queued'),
    notice:
      sosGarde === 'oui'
        ? [t('sos.enregistree_ici')]
        : [t('sos.pas_envoyee'), ...sosNonGardee],
  };

  const arriving = world.courses.find((c) => !c.closed && c.step === 'affectation') ?? null;
  const shiftAction = shift === 'off' ? t('shift.start_action') : t('shift.end_action');

  /**
   * ⚠ THE CHIP MUST NOT ASSERT A SHIFT NOBODY CONFIRMED (blocker A4). `shift`
   * is demo state, so a wired build stamped « Hors service » on EVERY screen —
   * including the one where the rider is holding a sealed package. Same class
   * as the certified-name blocker: a status claim about state this build
   * neither owns nor confirms. On a wired build it names the screen instead,
   * unless the server actually said the rider is on shift.
   */
  const wiredOnShift = WIRED
    ? onShiftFromSession(signInState.kind === 'signed_in' ? signInState.session.shift : null)
    : shift === 'on';
  /**
   * Séra R4 phase 2 — WHICH access or service state the signed-in rider is in
   * (pack R06–R12, R60–R62), read from the session and the acts' own answers,
   * in the ladder's order. `null` is a course on screen (its own arms below).
   */
  const ecranService: 'certif' | 'notice' | 'incertain' | 'fin' | 'hors' | 'bloque' | 'attente' | null =
    liveSession === null
      ? null
      : !liveSession.certified
        ? 'certif'
        : !liveSession.privacyAckOk
          ? 'notice'
          : serviceIncertain !== null
            ? 'incertain'
            // A course offered meanwhile is answered first: its deadline runs.
            : finDemandee && wiredOnShift === true && (liveAssignment === null || liveAssignment.status === 'acknowledged')
              ? 'fin'
              : wiredOnShift === false
                ? 'hors'
                : liveAssignment !== null || wiredOnShift !== true
                  ? null
                  : finBloquee !== null
                    ? 'bloque'
                    : 'attente';
  const titreService: Record<NonNullable<typeof ecranService>, string> = {
    certif: 'service.titre_certif',
    notice: privacyEchec !== null ? 'privacy.titre_echec' : 'privacy.title',
    incertain: 'service.titre_incertain',
    fin: 'service.titre_fin',
    hors: 'service.titre_hors',
    bloque: 'service.titre_bloque',
    // Pack R58: a parcel still his with no course is its own page.
    attente: colisGardes > 0 ? 'service.titre_sans_course' : 'service.titre_attente',
  };
  /** R15 — a course that left before he held it: the waiting screen becomes
   *  « Course non disponible » until he reads the session again. */
  const coursePerdue = ecranService === 'attente' && courseQuittee === 'reprise' && colisGardes === 0;
  /** R16 — accepted, on its first passage, the supplier's handover not yet
   *  confirmed (every later act, and any return, comes after it), and no
   *  parcel already his to speak of first. */
  const allerAuRamassage =
    ecranService === null &&
    liveAssignment !== null &&
    liveAssignment.status === 'acknowledged' &&
    ramassageOuvert !== liveAssignment.assignmentId &&
    liveAssignment.ramassageConfirmeAt === null &&
    liveAssignment.passage === 1 &&
    colisGardes === 0;
  /** Phase 4 (pack R18–R29) — the stall: accepted, past the way there, and
   *  the parcel not yet placed with him by Séra's word. Which screen comes
   *  from Séra's read and the acts' own answers, never from a tap alone. */
  const etatRamassage: EtatRamassage | null =
    ecranService !== null || liveAssignment === null || liveAssignment.status !== 'acknowledged' || allerAuRamassage || colisTenu
      ? null
      : sealScreenIsDue(verifyPhase, remembered)
        ? liveAssignment.codeScelle === null
          ? 'scelle_absent'
          : sealPhase.kind === 'answered'
            ? 'scelle_non_confirme'
            : 'scelle'
        : verifyPhase.kind === 'working'
          ? 'envoi'
          : verifyPhase.kind === 'answered' && revoirVerif !== verifyPhase
            ? verifyPhase.answer.kind === 'recorded'
              ? 'refuse'
              : 'non_enregistree'
            : liveAssignment.ramassageConfirmeAt === null || liveAssignment.codeVerification === null
              ? liveAssignment.codeRamassage !== null && liveAssignment.ramassageConfirmeAt === null && attenteRelue !== liveAssignment.assignmentId
                ? 'code'
                : 'attente'
              : photosOuvertes === liveAssignment.assignmentId
                ? 'photos'
                : 'verif';
  /** The code page leads back to « Aller au ramassage », where the shop's
   *  place is. With no way back, the page carries the place itself. */
  const retourAuLieu = etatRamassage === 'code' && passageCourant === 1 && colisGardes === 0;
  /** The stall's screens draw no voice row: the note stops when he steps
   *  onto them, as it does whenever the control that governs it leaves the
   *  screen. */
  const auStand = etatRamassage !== null;
  /** Séra's answer to the check is unknown (it may have recorded it): the
   *  answers and the photo stay as sent, so the next send is the SAME act
   *  under the same command id and custody replays what it recorded —
   *  never a new check over one that may have landed. */
  const reponsesFigees = verifDouteuse;
  useEffect(() => {
    if (auStand) repereAudio?.stop();
  }, [auStand, repereAudio]);
  /** R30 « Prêt à partir » — Séra placed the parcel with him on the first
   *  passage; the departure is his next act. A later passage or the road home
   *  keeps its own words. */
  const pretAPartir =
    ecranService === null &&
    liveAssignment !== null &&
    liveAssignment.status === 'acknowledged' &&
    liveAssignment.passage === 1 &&
    liveSession?.manifest.currentStop?.kind !== 'retour' &&
    !allerAuRamassage &&
    colisTenu &&
    !roadDeparted(departPhase, remembered);
  /** Phase 5 — the road and her door, once Séra placed the parcel with him
   *  (the road home keeps its own screens). Every state comes from Séra's
   *  answers and read; a tap alone only turns a page he has read. */
  const surLaRoute =
    ecranService === null &&
    liveAssignment !== null &&
    liveAssignment.status === 'acknowledged' &&
    liveSession?.manifest.currentStop?.kind !== 'retour' &&
    !allerAuRamassage &&
    etatRamassage === null &&
    colisTenu &&
    !dropDone(dropPhase);
  const parti = roadDeparted(departPhase, remembered);
  const arrive = roadArrived(arrivePhase, remembered);
  /** R30/R32 before the departure, R31/R32 on the way: the holder first. */
  const cadreRoute = surLaRoute && !arrive;
  const etatRoute: EtatRoute | null = !cadreRoute
    ? null
    : !parti
      ? departPhase.kind === 'answered'
        ? 'depart_non_confirme'
        : null
      : arrivePhase.kind === 'answered'
        ? 'arrivee_non_confirmee'
        : 'en_route';
  /** The arms the course screen puts before the proof (the road home, the
   *  ladder's window and poster, the reason list): when one holds, the proof
   *  screen is not his screen. */
  const brasAvantPreuve =
    returnDone(handoverPhase) ||
    (colis === null ? returnRoadOpen(returnOpenPhase, liveAssignment?.codeRetour ?? null, remembered) : enRetourIds.length > 0 && !colisPorteDue) ||
    refusedFinalDue(expirePhase, remembered) ||
    validRejectionDue(inspectionPhase, remembered) ||
    retourDecide ||
    retourDejaDecide ||
    (rescheduleDue(expirePhase, remembered, passageCourant) && !clientRevenu) ||
    (windowIsOpen(refusalPhase) && !reessaiEnCours && passageCourant < 2 && !payeeDansFenetre) ||
    raisonOuverte;
  /** Nothing done at this door yet on this visit: the arrival and the
   *  prepaid inspection are pages to read before the acts. */
  const porteVierge =
    // An act sent from R33/R35 keeps its page until Séra answers it.
    refusalPhase.kind !== 'answered' &&
    inspectionPhase.kind !== 'answered' &&
    dropPhase.kind === 'idle' &&
    expirePhase.kind === 'idle' &&
    !reessaiEnCours &&
    !clientRevenu;
  const cleIntro = liveAssignment === null ? null : `${liveAssignment.assignmentId}|${liveAssignment.orderId}|${passageCourant}`;
  /** Her code, by Séra's last answer to it (R39, R41, R42) — R37 while the
   *  payment is not confirmed, also during its own resend. */
  const etatCode: EtatPorte =
    (attenteAutorisation &&
      (dropPhase.kind === 'working' ||
        (dropPhase.kind === 'answered' && (dropPhase.answer.kind === 'offline' || dropPhase.answer.kind === 'unreachable')))) ||
    (dropPhase.kind === 'answered' && dropPhase.answer.kind === 'refused' && dropPhase.answer.reason === 'door_payment_not_confirmed')
      ? 'attente'
      : dropPhase.kind === 'answered' && dropPhase.answer.kind === 'refused' && dropPhase.answer.reason === 'drop_code_refused'
        ? 'code_refuse'
        : dropPhase.kind === 'answered' && dropPhase.answer.kind === 'refused' && dropPhase.answer.reason === 'drop_code_locked'
          ? 'code_bloque'
          : 'code';
  const cleColis = colis === null ? null : `${colis.packageId}|${passageCourant}`;
  /** The package's door, as the course screen draws it: the list before
   *  anything is shown to her, one article, then the outcomes and her code. */
  const etatColis: EtatPorte | null =
    colis === null || !colisPorteDue || !colisEchelleAuRepos
      ? null
      : articlesIndecis.length > 0
        ? aucunChoixColis && colisVu !== cleColis
          ? 'colis_articles'
          : refusArticle === articlesIndecis[0]?.orderId
            ? refusProbleme
              ? 'probleme'
              : 'refus_article'
            : 'colis_article'
        : bilanVu !== cleColis
          ? 'colis_bilan'
          : etatCode;
  /** Phase 7 (pack R46, R49, R50, R53) — the ladder's own pages, in the
   *  order the course screen draws them, once no road home holds it. */
  const brasRetour =
    returnDone(handoverPhase) ||
    (colis === null ? returnRoadOpen(returnOpenPhase, liveAssignment?.codeRetour ?? null, remembered) : enRetourIds.length > 0 && !colisPorteDue) ||
    refusedFinalDue(expirePhase, remembered) ||
    validRejectionDue(inspectionPhase, remembered) ||
    retourDecide ||
    retourDejaDecide;
  const etatEchelle: EtatPorte | null = brasRetour
    ? null
    : rescheduleDue(expirePhase, remembered, passageCourant) && !clientRevenu
      ? 'interrompue'
      : fenetreEcran
        ? delaiCourt
          ? 'delai_court'
          : 'attente_delai'
        : raisonOuverte
          ? 'raisons'
          : null;
  const etatPorteBrut: EtatPorte | null =
    ecranService !== null || liveAssignment === null
      ? null
      : dropDone(dropPhase)
        ? 'confirmee'
        : !surLaRoute || !arrive
          ? null
          : etatEchelle !== null
            ? etatEchelle
          : !evidenceIsHeld(evidencePhase)
            ? brasAvantPreuve
              ? null
              : 'preuve'
            : colis !== null
              ? etatColis
              : !porteOuverte || raisonOuverte
                ? null
              : refusValideOuvert
                ? 'probleme'
              : porteVierge && porteLue !== cleIntro
                ? 'arrivee'
                : liveAssignment.paymentMode === MODE_PORTE
                  ? inspectionIsHeld(inspectionPhase)
                    ? etatCode
                    : 'accord'
                  : liveAssignment.paymentMode === 'FULL_PREPAY' && porteVierge && remiseOuverte !== cleIntro
                    ? 'prepaye'
                    : etatCode;
  /** A page of her door proper (not the ladder's, not the hand-over). */
  const pageDePorte = etatPorteBrut !== null && etatPorteBrut !== 'confirmee' && etatEchelle === null;
  /** Pack R52 then R51 — read once before her door, per course and passage:
   *  the new visit Séra fixed, and her payment that landed inside the wait. */
  const etatPorte: EtatPorte | null =
    pageDePorte && passageCourant >= 2 && passageVu !== cleIntro
      ? 'nouveau_passage'
      : pageDePorte && payeeDansFenetre && payeVu !== cleIntro
        ? 'paye_fenetre'
        : etatPorteBrut;
  /** Pack R45 after her code: some articles are hers, some still ride home
   *  with him. The holder card leads every road and door screen until her
   *  hand-over, and stays on that page. */
  const bilanApresRemise = etatPorte === 'confirmee' && colis !== null && (enRetourIds.length > 0 || annuleesIds.length > 0);
  /**
   * Phase 7b (pack R54–R59, R68) — the road home and an order cancelled
   * after the seal, one page each, from the same facts the screen's arms
   * already read: the session's keys and decisions and the acts' answers.
   * Null wherever an earlier arm of the course screen takes the page.
   */
  const routeRetour =
    liveAssignment !== null &&
    (colis === null ? returnRoadOpen(returnOpenPhase, liveAssignment.codeRetour, remembered) : enRetourIds.length > 0 && !colisPorteDue);
  const retourAOuvrir =
    refusedFinalDue(expirePhase, remembered) || validRejectionDue(inspectionPhase, remembered) || retourDecide || retourDejaDecide;
  /** The two keys refused by name, not yet read past. */
  const blocageRetour =
    handoverPhase.kind === 'answered' && handoverPhase.answer.kind === 'refused' && blocageLu !== handoverPhase.answer;
  /** Shop+ cancelled this order after the seal: custody refused her accord or her code by name. */
  const annuleeApresScelle = (phase: ActPhase): boolean =>
    phase.kind === 'answered' && phase.answer.kind === 'refused' && phase.answer.reason === 'order_cancelled';
  const etatRetour: EtatRetour | null =
    ecranService !== null ||
    liveAssignment === null ||
    dropDone(dropPhase) ||
    !roadDeparted(departPhase, remembered) ||
    !roadArrived(arrivePhase, remembered) ||
    etatPorte === 'nouveau_passage' ||
    etatPorte === 'paye_fenetre' ||
    (etatPorte === 'probleme' && colis === null) ||
    (colis !== null && colisPorteDue && colisEchelleAuRepos && evidenceIsHeld(evidencePhase))
      ? null
      : returnDone(handoverPhase)
        ? 'terminee'
        : routeRetour
          ? blocageRetour
            ? 'bloque'
            : liveAssignment.codeRetourFournisseur !== null && liveAssignment.codeRetour !== null
              ? 'pret_valider'
              : retourVu === cleIntro
                ? 'chez_vendeur'
                : 'rendre'
          : retourAOuvrir
            ? returnOpenPhase.kind === 'answered' && !returnOpened(returnOpenPhase.answer)
              ? 'non_enregistre'
              : 'preparer'
            : colis === null && (annuleeApresScelle(dropPhase) || annuleeApresScelle(inspectionPhase))
              ? 'annulee'
              : null;
  /** Why the parcel goes home, as this phone knows it (pack R54, and R55's
   *  facts that do not change). Her valid refusal: her right, the fault the
   *  SERVICE's word from this session's answer (a relaunch remembers the
   *  refusal, not the fault); Séra's decision (REPROGRAMMATION-2: no fee);
   *  custody's word that it is decided, and nothing more; else the window's
   *  end on a buyer fault — the fee stays (his ruling). */
  const raisonsRetour: readonly string[] = validRejectionDue(inspectionPhase, remembered)
    ? (() => {
        const fault = inspectionPhase.kind === 'answered' ? validRejectionFault(inspectionPhase.answer) : null;
        return [t('reject.title'), ...(fault === null ? [] : [t(fault === 'sera' ? 'reject.fault_sera' : 'reject.fault_seller')]), t('reject.no_fee')];
      })()
    : retourDecide && !refusedFinalDue(expirePhase, remembered)
      ? [t('retour.decide_titre'), t('retour.decide_body')]
      : retourDejaDecide && !refusedFinalDue(expirePhase, remembered)
        ? [t('retour.deja_decide')]
        : [t('refused_final.status'), t('refused_final.fee')];
  /** The supplier's road: its own overline, no stage strip (pack R54–R58A). */
  const surRouteRetour = etatRetour !== null && etatRetour !== 'terminee' && etatRetour !== 'annulee';
  const gardeEnTete =
    cadreRoute || (etatPorte !== null && etatPorte !== 'confirmee') || bilanApresRemise || (etatRetour !== null && etatRetour !== 'terminee');
  /** The four stages, from confirmed acts only; the road home gets no strip.
   *  The ladder's pages are her door's: « Remise ». */
  const etapeStrip: EtapeCourse | null =
    allerAuRamassage || etatRamassage !== null || pretAPartir || (cadreRoute && !parti && liveAssignment?.passage === 1)
      ? 'ramassage'
      : cadreRoute && parti
        ? 'en_route'
        : // « Terminée » needs the recorded final outcome: a package with
          // articles still going home is not finished.
          (etatPorte === 'confirmee' && !bilanApresRemise) || etatRetour === 'terminee'
          ? 'terminee'
          : surRouteRetour
            ? null
            : etatPorte !== null || etatRetour === 'annulee'
              ? 'remise'
              : null;
  /** R43 and the return's pages draw no voice row: her directions stop with
   *  the hand-over, and the road home is not hers. */
  const voixCoupee = etatPorte === 'confirmee' || etatRetour !== null;
  useEffect(() => {
    if (voixCoupee) repereAudio?.stop();
  }, [voixCoupee, repereAudio]);
  const titreEcran = coursePerdue
    ? 'course.titre_indispo'
    : ecranService !== null
      ? titreService[ecranService]
      : liveAssignment !== null && liveAssignment.status !== 'acknowledged'
        ? (accordEnvoi ? 'course.titre_acceptation' : 'assignment.title')
        : allerAuRamassage
          ? 'course.titre_ramassage'
          : etatRamassage !== null
            ? TITRE_RAMASSAGE[etatRamassage]
            : etatRoute !== null
              ? TITRE_ROUTE[etatRoute]
              : pretAPartir
                ? 'route.pret_titre'
                : bilanApresRemise || (colis !== null && annuleesIds.length > 0 && etatPorte === null && etatRetour === null)
                  ? 'colis.titre_bilan'
                  : etatRetour !== null
                    ? TITRE_RETOUR[etatRetour]
                    : etatPorte !== null
                      ? TITRE_PORTE[etatPorte]
                      : 'signin.greeting';
  /** The custody read in the rider's words (pack R12/R60/R61): a package the
   *  ledger places with him, none, or a read Séra could not make — never
   *  « aucun colis » for a read that failed. */
  const gardeInconnue = liveSession?.manifest.custodyInconnue === true;
  const lignesGarde: readonly string[] =
    colisGardes > 0
      ? [t('service.colis_garde'), t('service.colis_garde_aide'), ...(gardeInconnue ? [t('service.garde_inconnue')] : [])]
      : [t(gardeInconnue ? 'service.garde_inconnue' : 'service.garde_aucun')];
  /** R61 — Séra's refusal is its freshest custody word: a package it says he
   *  holds, or a read it could not make. Never « aucun colis » under it. */
  const lignesBloque: readonly string[] =
    finBloquee === 'custody_would_be_orphaned'
      ? [t('service.colis_garde'), t('service.colis_garde_aide')]
      : finBloquee === 'custody_unverifiable'
        ? [t('service.garde_inconnue')]
        : lignesGarde;
  // Séra R4: on a wired build the chip says only what the server said about
  // the shift — « En ligne », « Hors ligne », or nothing at all (signed out,
  // or a shift it did not name). « Nouvelle course » above the sign-in field
  // claimed a course nobody had offered.
  const headerChip = WIRED
    ? (wiredOnShift === true ? t('shift.on') : wiredOnShift === false ? t('shift.off') : null)
    : screen === 'service'
      ? (shift === 'on' ? t('shift.on') : t('shift.off'))
      : t('assignment.title');
  /**
   * Séra R4 phase 8 (pack 02, R63–R67): his two destinations and his account
   * open only once access is complete — signed in, certified, the notice
   * accepted. Before that, and the moment a read takes any of it back, the
   * access page is the only page.
   */
  const accesComplet = WIRED && liveSession !== null && ecranService !== 'certif' && ecranService !== 'notice';
  const vueCourses = accesComplet && onglet === 'courses';
  const compteOuvert = accesComplet ? compte : null;
  // Access taken back (a new code, a notice to accept again, a certification
  // taken back): once it is complete again, he starts on Service.
  useEffect(() => {
    if (accesComplet) return;
    setOnglet('service');
    setCompte(null);
  }, [accesComplet]);
  /**
   * Pack 09: a page laid over Service takes the screen reader to its title,
   * and closing it gives the reader back to the control that opened it.
   * R60 asks something that cannot be taken back, so it starts on the safe
   * answer (« Rester en ligne »). Each moves the reader once, on the change.
   * Séra's « en ligne », the answer to « Passer en ligne », is said once when
   * it lands; the R12 line itself is a standing state, never a live region.
   */
  const titreCompte = useRef<React.ComponentRef<typeof Text>>(null);
  const titreConfidentialite = useRef<React.ComponentRef<typeof Text>>(null);
  const boutonConfidentialite = useRef<React.ComponentRef<typeof Pressable>>(null);
  const boutonMoi = useRef<React.ComponentRef<typeof Pressable>>(null);
  const boutonRester = useRef<React.ComponentRef<typeof Pressable>>(null);
  const boutonFin = useRef<React.ComponentRef<typeof Pressable>>(null);
  const compteAvant = useRef<typeof compteOuvert>(null);
  useEffect(() => {
    const avant = compteAvant.current;
    compteAvant.current = compteOuvert;
    if (avant === compteOuvert) return;
    const cible = compteOuvert === 'compte'
      ? (avant === 'confidentialite' ? boutonConfidentialite.current : titreCompte.current)
      : compteOuvert === 'confidentialite' ? titreConfidentialite.current : boutonMoi.current;
    if (cible !== null) AccessibilityInfo.sendAccessibilityEvent(cible, 'focus');
  }, [compteOuvert]);
  const finAvant = useRef(false);
  useEffect(() => {
    const fin = ecranService === 'fin';
    const avant = finAvant.current;
    finAvant.current = fin;
    if (fin === avant) return;
    const cible = fin ? boutonRester.current : boutonFin.current;
    if (cible !== null) AccessibilityInfo.sendAccessibilityEvent(cible, 'focus');
  }, [ecranService]);
  const ecranAvant = useRef(ecranService);
  useEffect(() => {
    const avant = ecranAvant.current;
    ecranAvant.current = ecranService;
    if (avant === 'hors' && ecranService === 'attente') AccessibilityInfo.announceForAccessibility(t('service.en_ligne_ok'));
  }, [ecranService]);
  /**
   * Pack 02 « Back, interruption and restoration »: Android Back closes the
   * topmost sheet, the photo viewer or a confirmation not yet sent, exactly as
   * that page's own button does. It never sends an act and never undoes one:
   * closing the SOS page keeps the alert, and while « Passer hors ligne » is
   * being sent the confirmation is no longer his to dismiss. Anywhere else the
   * phone does what it always does.
   */
  const retourAndroid = useRef<() => boolean>(() => false);
  retourAndroid.current = () => {
    if (sos !== 'closed') {
      // The page's own close, where it draws one. The demo's stand-in pages
      // (awaiting the stand-in, or answered by it) draw none: Back is kept and
      // closes nothing.
      if (sos === 'over') sosClose();
      else if (sos === 'confirm' || sos === 'queued' || (WIRED && (sos === 'raised' || sos === 'escalated'))) cancelSos();
      return true;
    }
    if (compteOuvert === 'confidentialite') {
      setCompte('compte');
      return true;
    }
    if (compteOuvert === 'compte') {
      setCompte(null);
      return true;
    }
    // Mes courses hides Service: nothing of Service is on top.
    if (vueCourses) return false;
    // While « Passer hors ligne » is being sent the question is no longer his
    // to dismiss, and the phone does not leave in the middle of it either.
    if (ecranService === 'fin') {
      if (!serviceBusy) setFinDemandee(false);
      return true;
    }
    const page = pagesRetour.current[pagesRetour.current.length - 1];
    if (page !== undefined) {
      page.retour();
      return true;
    }
    if (etatRamassage === 'photos') {
      setPhotosOuvertes(null);
      return true;
    }
    return false;
  };
  useEffect(() => {
    const abonnement = BackHandler.addEventListener('hardwareBackPress', () => retourAndroid.current());
    return () => abonnement.remove();
  }, []);
  /** The page title a course shows on Service, said again on Mes courses. */
  const titreCourse =
    etatPorte === 'colis_article' && articlesIndecis[0] !== undefined
      ? `${t('colis.article')} ${articlesPortes.findIndex((a) => a.orderId === articlesIndecis[0]?.orderId) + 1} ${t('colis.sur')} ${articlesPortes.length}`
      : t(titreEcran);
  // Her voice row lives on Service: another page stops the note.
  const ailleurs = vueCourses || compteOuvert !== null;
  useEffect(() => {
    if (ailleurs) repereAudio?.stop();
  }, [ailleurs, repereAudio]);

  /**
   * ⚠ THE DEMO ROW STOPPED CLAIMING PLAYBACK IT CANNOT DELIVER (verifier,
   * 2026-08-09). This tree has NO audio element at all — `playing` was a local
   * toggle and `time` a hardcoded string. That was merely inert while the row
   * always drew a triangle; the moment `VoicePlayRow` learned to swap glyphs it
   * became the founder's exact reported symptom, manufactured: a pause sign and
   * a frozen clock over total silence, on the build a bare `expo start` opens.
   *
   * A specimen row may be sparse; it may not lie. `playing` is now false for
   * ever here and the clock is blank — the REAL row (`RepereVoix`, wired arm)
   * is the one that reports, because it is the one with a player behind it.
   */
  const voiceFor = () => ({
    label: t('repere.voice'),
    time: '',
    playing: false,
    onPress: () => setPlaying((p) => !p),
  });
  // R4/R8 relais props — the masked-call affordance, shared across the repère
  // screens (affectation · en_route · door). A local toggle; no number dialed.
  const relaisFor = () => ({
    calling,
    callLabel: t('relais.call'),
    privacyLabel: t('relais.privacy'),
    hangUpLabel: t('relais.hang_up'),
    onToggle: () => setCalling((c) => !c),
  });
  // The seal ID's digit grouping uses the canon narrow-no-break-space (U+202F,
  // money.groupSeparator) — the one place any grouping surfaces in Séra, which
  // carries NO franc amount anywhere. Its glyph is whitespace; the fallback
  // system face carries it, so no tofu.
  const SEAL_ID = `SC-77${money.groupSeparator}412`;

  /**
   * The scroll surface, so the code field can bring itself into view when the
   * keyboard rises (see the `KeyboardAvoidingView` below). In a wired build the
   * code card is the LAST content in the scroll, so its end is where the field
   * is — no measuring, and nothing to drift when a screen above it changes.
   */
  const scrollRef = useRef<ScrollViewInstance>(null);
  /**
   * ⚠ THE SCROLL HAPPENS WHEN THE KEYBOARD IS UP, NOT WHEN THE FIELD IS TAPPED.
   * `onFocus` fires before the `KeyboardAvoidingView` has taken the keyboard's
   * height off the bottom, so a focus-time scroll aims at the OLD viewport and
   * leaves the last ~250 px — the send button — under the keyboard anyway. This
   * fires after the rise, on the shrunken surface. The field's own `onFocus`
   * stays as well: on a build where the window really does resize itself, the
   * focus-time scroll is the one that is already correct.
   *
   * Gated on a live session because that is the only tree with a field in it:
   * the sign-in door replaces the whole content area, and its own field is the
   * top of a short screen that must not be scrolled away from.
   */
  useEffect(() => {
    if (signInState.kind !== 'signed_in') return undefined;
    const sub = Keyboard.addListener('keyboardDidShow', () => {
      scrollRef.current?.scrollToEnd({ animated: true });
    });
    return () => sub.remove();
  }, [signInState.kind]);

  return (
    // The phone's screen edges, measured, for the bars that sit on them.
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
    <SafeAreaView style={styles.screen}>
      {/* EXPO-57-3: `backgroundColor` left expo-status-bar at SDK 56 — Android is
          edge-to-edge, so the bar's ground is this SafeAreaView's own fill
          (`styles.screen`, the paper token). The SDK-54 restore (WO-4.0d-prep
          ruling ③) is retired with the re-target. */}
      <StatusBar style="dark" />
      {/* Android draws the app under its status bar; this keeps the bar's room. */}
      <FasoBandeSysteme />
      {/**
        * ⚠ THE KEYBOARD COVERED THE ONLY FIELD IN THE APP (founder, 2026-08-15:
        * « while typing the buyer's code the keyboard on my phone is hiding
        * that section »). Expo SDK 54 draws Android edge-to-edge, and an
        * edge-to-edge window does NOT resize for the IME — so the scroll
        * surface kept its full height and the keyboard simply sat on top of the
        * code card and its « Valider le code ». This view gives the
        * keyboard its own space back; the focus handler below scrolls the field
        * into what is left.
        */}
      <DessusTape.Provider value={sos === 'closed' ? '' : 'sos'}>
      <KeyboardAvoidingView
        style={styles.screen}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        // Under the SOS page a screen reader reaches only the page.
        importantForAccessibility={sos !== 'closed' ? 'no-hide-descendants' : 'auto'}
      >
      {/* Full-bleed scroll: the SCREEN is the scroll surface. The chrome (header +
          banners) scrolls WITH the content — NO nested scroll containers, no fixed-
          region-under-fixed-chrome. The courier dock (tabs + SOS region) stays fixed below. */}
      <ScrollView
        ref={scrollRef}
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {/* The R4 header (pack 02): the « Séra » wordmark, the rider's name once
            signed in, the right state chip. The screen NAME lives in each view's
            body title. */}
        <FasoHeader
        title={t('app.title')}
        /**
         * ⚠ VERIFIER BLOCKER A6 — THE DOOR ASSERTED ANOTHER RIDER'S IDENTITY.
         * This was unconditionally `service.certified_name` (« Moussa K. ·
         * Séra 2026 »), rendered directly above « Votre code » — a WIRED
         * build's sign-in screen claimed a certified rider that no server had
         * confirmed and who was not the person holding the phone. On a wired
         * build the subtitle is now the rider logistics actually named, and
         * before sign-in it claims nothing at all.
         */
        subtitle={
          WIRED
            ? (signInState.kind === 'signed_in' ? signInState.session.displayName : undefined)
            : t('service.certified_name')
        }
        backLabel={`‹ ${t('nav.retour')}`}
        onBack={stack.length > 1 ? back : undefined}
        right={
          // Pack 02: the 48 dp account target sits right of the state chip once
          // access is complete; the sheet it opens does not draw it again.
          accesComplet && compteOuvert === null ? (
            <View style={styles.headerRight}>
              {headerChip === null ? null : <FasoStatusChip tone={wiredOnShift === true ? 'ok' : 'muted'} label={headerChip} />}
              <FasoAccountButton
                ref={boutonMoi}
                label={t('compte.moi')}
                a11yLabel={t('compte.ouvrir')}
                onPress={() => {
                  setCompteAvis(null);
                  setCompte('compte');
                }}
              />
            </View>
          ) : headerChip === null ? undefined : (
            <FasoStatusChip tone={wiredOnShift === true ? 'ok' : 'muted'} label={headerChip} />
          )
        }
      />
      {offline && (
        <FasoOfflineBanner
          label={
            backlog === 0
              ? // X03: on a live build nothing of the course waits on the phone —
                // every act is refused offline — so the banner says that, not
                // « vos actions attendent le réseau ».
                WIRED ? t('offline.banner_wired') : t('offline.banner')
              : `${t('offline.backlog_prefix')} ${backlog} ${backlog === 1 ? t('offline.backlog_suffix_one') : t('offline.backlog_suffix_many')}`
          }
        />
      )}
      {/* SERA-S4: a background-persist failure surfaces HERE (the CTO's banner
          surface) — honest « à réessayer », never a lost-in-silence write. */}
      {persistFailed && <FasoPendingNotice lines={[t('offline.persist_failed')]} />}
      {/* Online, the page closed: an alert Séra does not have yet is still said.
          Offline, the banner above counts it. */}
      {!offline && sosPrecedente.length > 0 && <FasoPendingNotice lines={sosPrecedente} />}
      {etapeNonGardee && (
        <>
          <FasoPendingNotice lines={[t('offline.etape_non_gardee')]} />
          <FasoSecondaryButton label={t('retry.retry_action')} onPress={refaireEtapes} />
        </>
      )}
      {IS_PREVIEW && (
        <View style={styles.previewBanner}>
          <Text style={styles.previewBannerText}>{t('preview.banner')}</Text>
        </View>
      )}

        {/* Each screen block is FpIn-wrapped (the planche fpIn entry), which
            re-animates on screen change — the per-screen entry replaces the old
            cross-screen ScreenTransition (redundant + flex:1 broke the scroll). */}
        <View style={styles.content}>
          {/**
            * ═══ SE-LIVE-4c-v · THE DOOR, WHEN THERE IS A SÉRA TO OPEN ═══
            *
            * `WIRED` is decided at BUILD time from
            * `EXPO_PUBLIC_SERA_LOGISTICS_BASE`:
            *   WIRED   ⇒ the rider's own code first, then their REAL session.
            *   UNWIRED ⇒ the walkable demo world, exactly as before — the
            *             founder's preview and the gallery are untouched.
            * One or the other, never both: a build that can reach Séra must
            * never show demo courses beside real ones.
            *
            * ⚠ IT LIVES INSIDE THE ONE SCROLL SURFACE, NOT BESIDE IT. My first
            * cut early-returned a whole second shell — its own safe area and its
            * own scroll container — and two pinned invariants caught it, rightly:
            *   · `faso-scroll`: exactly ONE scroll surface in this app;
            *   · `wo6-invariants` R14: **the SOS is mounted unconditionally,
            *     outside every screen branch.**
            * The second was a genuine design error, not a test to bend. A rider
            * in danger must not have to sign in first — « SOS visible from
            * every rider screen » (Building Plan) means THIS screen too, and my
            * comment justifying its absence reasoned about how useful the data
            * would be to a dispatcher rather than about the person holding the
            * phone. Rendering here gives the sign-in the header, the offline
            * banner and the SOS dock for free, because it is simply another
            * screen in the one tree.
            */}
          {WIRED && signInState.kind !== 'signed_in' ? (
            <FpIn style={styles.stackGap}>
              <FasoSignIn
                strings={{
                  title: t('signin.title'),
                  hint: t('signin.hint'),
                  label: t('signin.field_label'),
                  confidentiel: t('signin.confidentiel'),
                  // Pack R01/R02/R03/R67: the action says what the tap does now.
                  action: t(
                    signInState.kind !== 'refused'
                      ? 'signin.action'
                      : signInState.why === 'revoked'
                        ? 'signin.reconnect'
                        : 'retry.retry_action',
                  ),
                  working: t('signin.working'),
                  placeholder: t('signin.placeholder'),
                }}
                working={signInState.kind === 'working'}
                refusal={
                  signInState.kind === 'refused'
                    ? { title: t(refusalKeys(signInState.why).title), hint: t(refusalKeys(signInState.why).hint) }
                    : undefined
                }
                onSubmit={signIn}
              />
            </FpIn>
          ) : WIRED && compteOuvert === 'compte' ? (
            /* R65 « Mon compte » — his own session as Séra last read it: who
               he is, his access, his certification, and the notice one tap
               away. No sign-out: the app has none to offer. */
            <FpIn style={styles.stackGap}>
              <FasoScreenTitle ref={titreCompte}>{t('compte.titre')}</FasoScreenTitle>
              {compteAvis !== null ? <FasoNotice tone="warn" live lines={[t(compteAvis)]} /> : null}
              {liveSession !== null && liveSession.displayName !== '' ? (
                <FasoFactCard title={t('compte.identite')} lines={[liveSession.displayName]} />
              ) : null}
              <FasoFactCard title={t('compte.acces')} lines={[t('compte.acces_ok')]} />
              <FasoFactCard title={t('compte.certification')} lines={[t('service.certifie_par')]} />
              <FasoPrimaryButton
                label={t(relecture ? 'acts.sending' : 'compte.actualiser')}
                disabled={relecture}
                onPress={actualiserAcces}
              />
              <FasoSecondaryButton ref={boutonConfidentialite} label={t('compte.confidentialite')} onPress={() => setCompte('confidentialite')} />
              <FasoSecondaryButton label={t('sos.close')} onPress={() => setCompte(null)} />
            </FpIn>
          ) : WIRED && compteOuvert === 'confidentialite' ? (
            /* R66 « Confidentialité » — the notice he accepted, in full, with
               its version; nothing to accept again here. */
            <FpIn style={styles.stackGap}>
              <FasoScreenTitle ref={titreConfidentialite}>{t('compte.confidentialite')}</FasoScreenTitle>
              <FasoCard>
                {liveSession !== null && numeroNotice(liveSession.noticeVersion) !== null ? (
                  <FasoBody style={styles.noticeVersion}>{`${t('privacy.version')} ${numeroNotice(liveSession.noticeVersion)}`}</FasoBody>
                ) : null}
                <FasoBody>{t('privacy.body')}</FasoBody>
              </FasoCard>
              <FasoPrimaryButton label={t('privacy.retour_profil')} onPress={() => setCompte('compte')} />
            </FpIn>
          ) : WIRED && vueCourses ? (
            /* R63 « Mes courses » — the course Service shows, said in a line,
               and the plain fact that no finished course reaches the phone.
               Both tabs open the same course: nothing here is a copy. */
            <FpIn style={styles.stackGap}>
              <FasoScreenTitle>{t('courses.titre_mes')}</FasoScreenTitle>
              <FasoFactCard
                title={t('courses.actuelle')}
                lines={liveAssignment !== null ? [titreCourse] : [t('courses.aucune'), ...lignesGarde]}
              />
              <FasoNotice tone="info" lines={[t('courses.historique')]} />
              {liveAssignment !== null ? (
                <FasoPrimaryButton label={t('courses.ouvrir')} onPress={() => setOnglet('service')} />
              ) : (
                <FasoSecondaryButton label={t('courses.vers_service')} onPress={() => setOnglet('service')} />
              )}
            </FpIn>
          ) : WIRED ? (
            /**
             * ⚠ VERIFIER BLOCKER A3 — A SIGNED-IN RIDER WAS SHOWN THE DEMO
             * WORLD. The gate only covered the SIGN-IN; the success arm fell
             * straight through to the demo tree, so a rider holding a real,
             * server-verified session walked a full verify → seal → drop →
             * « Course validée » flow that **no ledger anywhere recorded**.
             * That is the exact sentence this slice's own journal claimed was
             * impossible (« a build that can reach Séra must never show demo
             * courses beside real ones ») and it is §9.8 on the custody path.
             *
             * A WIRED BUILD NOW SHOWS ONLY WHAT A SERVER SAID. That is the
             * rider's identity and their one live assignment from
             * `GET /rider/moi` — no demo courses, no demo checklist, no demo
             * seal, no demo drop code.
             *
             * AND IT SAYS WHAT IS MISSING RATHER THAN MIMING IT. The
             * verification and seal acts exist as proven ports but have no
             * input surface yet (the app never collects a `pickupVerificationCode`
             * and has no real `custodySealId`), and how a rider receives those
             * two secrets is a founder question, not mine. So this screen ends
             * honestly at « la vérification et le scellé arrivent bientôt »
             * instead of offering a button that would record nothing.
             */
            <FpIn style={styles.stackGap}>
              {/* Pack 09: title first, then the stage. The strip is drawn
                  above the title and stays silent; the title says the stage. */}
              {etapeStrip !== null ? <FasoStageStrip current={etapeStrip} /> : null}
              {surRouteRetour ? <FasoOverline>{t('retour.surtitre')}</FasoOverline> : null}
              <FasoScreenTitle etape={etapeStrip ?? undefined}>{titreCourse}</FasoScreenTitle>
              {/**
                * ═══ COURSIER-EN-SERVICE (founder report 2026-08-08) ═══
                *
                * The wired arm showed identity and assignment and NOTHING of
                * the road that makes assignment possible: SE1's ladder —
                * certified (Séra's act) → privacy ack → « Commencer service »
                * (the spec's own Travail tab) — had no surface, so every
                * wired rider was off-shift for ever and the founder's
                * dispatch screen honestly said « aucun coursier libre » with
                * no way anywhere to change it. The ladder renders here, one
                * rung at a time, one primary action per screen; every state
                * shown is the SERVER'S answer, never a tap's echo.
                */}
              {serviceAvis !== null ? (
                <FasoNotice
                  tone="warn"
                  live
                  // With his course on screen, finishing it is the way; with none, Séra is.
                  lines={[t(serviceAvis === 'service.refus_garde' && liveAssignment === null ? 'service.refus_garde_sans_course' : serviceAvis)]}
                />
              ) : null}
              {liveAssignment !== null && ecranService === null ? carteQuittee : null}
              {ecranService === 'certif' ? (
                /* R06 — only Séra can certify: the prerequisite named, the
                   person to ask, and a read of the session on his tap. */
                <>
                  <FasoNotice tone="warn" lines={[t('service.certif_requise')]} />
                  <FasoFactCard title={t('service.indisponible')} lines={[t('service.non_certifie')]} />
                  <FasoPrimaryButton
                    label={t(relecture ? 'acts.sending' : 'service.actualiser')}
                    disabled={relecture}
                    onPress={relire}
                  />
                </>
              ) : ecranService === 'notice' ? (
                /* R07 — the notice in full, with its version; R08 — an
                   acceptance Séra did not record keeps service shut. */
                <>
                  {privacyEchec !== null ? (
                    // Offline: it never left the phone. No answer: Séra may
                    // have it — said as unconfirmed, and asking again is safe.
                    <FasoNotice
                      tone="warn"
                      live
                      lines={privacyEchec === 'offline' ? [t('privacy.echec'), t('signin.offline')] : [t('privacy.echec_incertain')]}
                    />
                  ) : (
                    <FasoNotice tone="info" lines={[t('service.location_note')]} />
                  )}
                  <FasoCard>
                    <FasoBody>{t('privacy.body')}</FasoBody>
                    <FasoBody>{t('privacy.question')}</FasoBody>
                    {liveSession !== null && numeroNotice(liveSession.noticeVersion) !== null ? (
                      <FasoBody style={styles.noticeVersion}>{`${t('privacy.version')} ${numeroNotice(liveSession.noticeVersion)}`}</FasoBody>
                    ) : null}
                  </FasoCard>
                  <FasoPrimaryButton
                    label={t(serviceBusy ? 'acts.sending' : privacyEchec !== null ? 'retry.retry_action' : 'privacy.accept')}
                    disabled={serviceBusy}
                    onPress={accepterPrivacy}
                  />
                </>
              ) : ecranService === 'incertain' ? (
                /* R11 — no readable answer: nothing is claimed, nothing is
                   resent; the one way on is to read the session. */
                <>
                  <FasoNotice tone="warn" live lines={[t('service.incertain')]} />
                  <FasoFactCard
                    title={t('service.a_verifier')}
                    lines={[t(serviceIncertain === 'end' ? 'service.incertain_end' : 'service.incertain_start'), t('service.rien_confirme')]}
                  />
                  <FasoPrimaryButton
                    label={t(relecture ? 'acts.sending' : 'service.actualiser')}
                    disabled={relecture}
                    onPress={relire}
                  />
                </>
              ) : ecranService === 'fin' ? (
                /* R60 — the end asked once, with what he holds and what it
                   changes; staying is one tap. */
                <>
                  <FasoNotice tone="info" lines={[t('service.en_ligne')]} />
                  <FasoFactCard title={t('service.garde_titre')} lines={lignesGarde} />
                  {finDeServiceAutorisee && colisGardes > 0 ? (
                    <FasoCard>
                      <FasoBody>{t('manifeste.fin_autorisee')}</FasoBody>
                    </FasoCard>
                  ) : null}
                  <FasoBody>{t('service.fin_consequence')}</FasoBody>
                  {serviceBusy ? <FasoPendingNotice lines={[t('service.fin_attente')]} /> : null}
                  <FasoPrimaryButton
                    label={t(serviceBusy ? 'acts.sending' : 'shift.end_action')}
                    disabled={serviceBusy}
                    onPress={() => acteService('end')}
                  />
                  {serviceBusy ? null : <FasoSecondaryButton ref={boutonRester} label={t('service.rester')} onPress={() => setFinDemandee(false)} />}
                </>
              ) : ecranService === 'hors' ? (
                /* R09 (R10 while Séra is asked, R62 once it confirmed the end). */
                <>
                  <FasoNotice
                    tone={serviceTermine ? 'ok' : 'info'}
                    live={serviceTermine}
                    lines={[t(serviceTermine ? 'service.fin_ok' : 'service.off_title')]}
                  />
                  <FasoFactCard
                    title={t('service.acces_ok')}
                    lines={[...(liveSession !== null && liveSession.displayName !== '' ? [liveSession.displayName] : []), t('service.certifie_par')]}
                  />
                  {/* An end Séra allowed with a package in hand: the package is
                      still his, said here too (pack R62). */}
                  {colisGardes > 0 ? <FasoFactCard title={t('service.colis_garde')} lines={[t('service.colis_garde_aide')]} /> : null}
                  <FasoCard>
                    <FasoBody>{t('service.location_note')}</FasoBody>
                  </FasoCard>
                  {/* Only a start waits here: an end still in flight when a
                      read already said « hors ligne » keeps its own silence. */}
                  {serviceBusy && !finDemandee ? <FasoPendingNotice lines={[t('service.demarrage_attente')]} /> : null}
                  <FasoPrimaryButton
                    label={t(serviceBusy ? 'acts.sending' : 'shift.start_action')}
                    disabled={serviceBusy}
                    onPress={() => acteService('start')}
                  />
                </>
              ) : ecranService === 'bloque' ? (
                /* R61 — Séra refused the end (its sentence is above): he is
                   still on line, still holding what the ledger says. */
                <>
                  <FasoFactCard title={t('service.garde_titre')} lines={lignesBloque} />
                  <FasoPrimaryButton
                    label={t(relecture ? 'acts.sending' : 'service.actualiser')}
                    disabled={relecture}
                    onPress={relire}
                  />
                </>
              ) : liveAssignment !== null && liveAssignment.status !== 'acknowledged' ? (
                /**
                 * ═══ SERA-FLOW — THE PROPOSAL (founder 2026-08-09): the course
                 * arrives, the rider SEES it and ACCEPTS it — before any
                 * custody act. Until now the wired arm dropped a rider
                 * straight onto the verification checklist of a course they
                 * had never said yes to, and the book's five-minute ack
                 * window ran out unanswered. The area and one sentence say
                 * where (her exact place comes with the acceptance); the
                 * deadline is stated; the one primary action is the
                 * acceptance.
                 */
                /* R13 « Nouvelle course » (R14 while the accord travels): the
                   course's scope, then where it goes, then Séra's answer-by
                   time only when Séra gave one — never a phone timer. */
                <>
                  {/* COLIS-FOURNISSEUR-1 — one course, one bag, several articles: said first. */}
                  <FasoFactCard
                    title={t('course.assignee')}
                    lines={[
                      ...(colis !== null
                        ? [`${t('colis.un_colis')} ${articlesPortes.length} ${t(articlesPortes.length === 1 ? 'colis.article_un' : 'colis.articles')}`]
                        : []),
                      t('course.ramassage_puis'),
                      ...(zoneBoutique !== null ? [`${t('course.ramassage_a')} ${zoneBoutique}`] : []),
                    ]}
                  />
                  {/* Her exact place, her landmark, « Itinéraire » and her voice
                      come with « Accepter » (Séra Build Spec §1: just-in-time
                      access). Before, the area is enough to decide. */}
                  <FasoFactCard
                    title={zoneProposee !== null ? `${t('course.livraison_a')} ${zoneProposee}` : t('course.livraison')}
                    lines={[t('course.lieu_apres_accord')]}
                  />
                  <PreuvePhotos />
                  {liveAssignment.ackDeadline !== null ? (
                    <FasoNotice
                      tone="info"
                      lines={[`${t('course.repondre_avant')} ${heureOuaga(new Date(liveAssignment.ackDeadline))}`, t('course.apres_delai')]}
                    />
                  ) : null}
                  {accordEnvoi ? <FasoNotice tone="info" live lines={[t('course.accord_attente')]} /> : null}
                  {refusEnvoi ? <FasoNotice tone="info" live lines={[t('course.refus_attente')]} /> : null}
                  <FasoPrimaryButton
                    label={t(serviceBusy ? 'acts.sending' : 'course.accepter')}
                    disabled={reponseEnVol}
                    onPress={() => accepterCourse(liveAssignment.assignmentId)}
                  />
                  {/* The second answer whispers under the one primary action,
                      and is not there while an answer to this offer is
                      unsettled (the « Rester » rule): never two in the air. */}
                  {reponseEnVol ? null : (
                    <FasoSecondaryButton
                      label={t('course.refuser')}
                      onPress={() => refuserCourse(liveAssignment.assignmentId, liveAssignment.orderId)}
                    />
                  )}
                </>
              ) : allerAuRamassage ? (
                /* R16 « Aller au ramassage » (R17 when her repère has not
                   arrived): the pickup first, with the supplier's shop — or
                   the plain word that its place was not sent — then her
                   place, labelled as the delivery that follows, with her
                   voice. « Continuer le ramassage » opens the pickup; it
                   records nothing. */
                <>
                  <FasoFactCard
                    title={t('course.chez_fournisseur')}
                    lines={[
                      ...(colis !== null
                        ? [`${t('colis.un_colis')} ${articlesPortes.length} ${t(articlesPortes.length === 1 ? 'colis.article_un' : 'colis.articles')}`]
                        : []),
                      t('course.pas_sous_garde'),
                    ]}
                  />
                  {BoutiqueLieu() ?? <FasoBody>{t('boutique.lieu_absent')}</FasoBody>}
                  {BoutiqueAppel()}
                  {assignmentLines !== null ? (
                    <>
                      <FasoBody>{t('course.livraison_ensuite')}</FasoBody>
                      <FasoLandmarkCard
                        zone={assignmentLines[2]}
                        lines={assignmentLines}
                        repereLabel={t('assignment.landmark_label')}
                        indicationsLabel={t('repere.indications')}
                        itineraire={itineraireCourse}
                      />
                      {RepereVoix()}
                      <FasoBody>{t('course.indications_arret')}</FasoBody>
                    </>
                  ) : (
                    <>
                      <FasoFactCard
                        title={t('course.indications_indispo')}
                        lines={[t('course.repere_pas_arrive'), ...(zoneProposee !== null ? [`${t('course.livraison_a')} ${zoneProposee}`] : [])]}
                      />
                      {RepereVoix()}
                      {/* R17: reading her repère again leads; the pickup is
                          never blocked by it. */}
                      <FasoPrimaryButton
                        label={t(relecture ? 'acts.sending' : 'course.actualiser_indications')}
                        disabled={relecture}
                        onPress={relire}
                      />
                    </>
                  )}
                  {assignmentLines !== null ? (
                    <FasoPrimaryButton
                      label={t('course.continuer_ramassage')}
                      onPress={() => setRamassageOuvert(liveAssignment?.assignmentId ?? null)}
                    />
                  ) : (
                    <FasoSecondaryButton
                      label={t('course.continuer_ramassage')}
                      onPress={() => setRamassageOuvert(liveAssignment?.assignmentId ?? null)}
                    />
                  )}
                </>
              ) : etatRamassage !== null && liveAssignment !== null ? (
                /* Phase 4 (pack R18–R29) — the stall, one screen at a time.
                   The supplier keeps the parcel on every one of them: Séra's
                   word alone places it with him (then « Prêt à partir »). */
                <>
                  <FasoFactCard
                    title={t('ramassage.garde_fournisseur')}
                    lines={[
                      ...(colis !== null
                        ? [`${t('colis.un_colis')} ${articlesPortes.length} ${t(articlesPortes.length === 1 ? 'colis.article_un' : 'colis.articles')}`]
                        : []),
                      t('ramassage.reste_fournisseur'),
                      // R29: the last holder Séra confirmed, not a new check.
                      ...(etatRamassage === 'scelle_non_confirme' ? [t('seal.dernier_confirme')] : []),
                    ]}
                  />
                  {/* An article of the bag cancelled at the stall stays with
                      its supplier: said at the stall, never at her door. */}
                  {colis !== null && colis.articles.some((a) => a.etat === 'non_enlevee') ? (
                    <FasoCard>
                      <FasoBody>{t('colis.annule_laisser')}</FasoBody>
                    </FasoCard>
                  ) : null}
                  {etatRamassage === 'code' || etatRamassage === 'attente' ? (
                    /* R18 « Code de ramassage »: the code he says at the stall
                       (logistics', shown to its own rider only; never the
                       machine-carried check code). The supplier confirms in
                       her own console; he cannot. R19 once a read he asked
                       for still had no confirmation, or the check code has
                       not reached his phone: nothing to send yet. */
                    <>
                      {etatRamassage === 'attente' ? (
                        <FasoNotice
                          tone="warn"
                          live
                          lines={[t(liveAssignment.ramassageConfirmeAt === null ? 'ramassage.attente_fournisseur' : 'verify.code_pas_encore')]}
                        />
                      ) : null}
                      {liveAssignment.codeRamassage !== null && liveAssignment.ramassageConfirmeAt === null ? (
                        <>
                          <FasoCodeCarte code={liveAssignment.codeRamassage} label={t('ramassage.titre')} />
                          <FasoBody>{t('ramassage.dire')}</FasoBody>
                        </>
                      ) : null}
                      {etatRamassage === 'code' ? <FasoNotice tone="info" lines={[t('ramassage.confirme_espace')]} /> : null}
                      {retourAuLieu ? null : BoutiqueLieu()}
                      {BoutiqueAppel()}
                      <FasoPrimaryButton
                        label={t(relecture ? 'acts.sending' : 'service.actualiser')}
                        disabled={relecture}
                        onPress={() => {
                          const id = liveAssignment.assignmentId;
                          relireAvec(() => setAttenteRelue(id));
                        }}
                      />
                      {retourAuLieu ? (
                        <FasoSecondaryButton label={t('course.retour_course')} onPress={() => setRamassageOuvert(null)} />
                      ) : null}
                    </>
                  ) : etatRamassage === 'photos' ? (
                    /* R21 — the supplier's readiness photos, larger, with what
                       they can and cannot show; his answers wait behind. */
                    <>
                      {preuveUrls.length > 0 ? <PreuvePhotos /> : <FasoBody>{t('verify.photos_aucune')}</FasoBody>}
                      <FasoBody>{t('verify.photos_limite')}</FasoBody>
                      <FasoPrimaryButton label={t('verify.retour_verif')} onPress={() => setPhotosOuvertes(null)} />
                      <FasoSecondaryButton label={t(relecture ? 'acts.sending' : 'verify.actualiser_photos')} onPress={relire} />
                    </>
                  ) : etatRamassage === 'verif' ? (
                    /**
                     * R20 « Vérifier le colis » — the three objective checks
                     * (SE-I12), each ANSWERED « Oui » or « Non », none chosen
                     * for him (blockers A4+A8: a partial list burned the code,
                     * an untouched box became a supplier fault). « Non » is a
                     * valid answer to send. The code is machine-carried
                     * (VRAI-ROUTE): nothing to type, nothing shown. The photo
                     * is offered only after a « Non », never demanded (founder
                     * ruling 2026-08-09): R22 says what it is for before the
                     * camera opens, R23 says where the picture stands.
                     */
                    <>
                      <FasoBody>{t('verify.body')}</FasoBody>
                      {/* The check is answered against the supplier's photos
                          (founder ruling 2026-08-09): the way to them comes
                          before the questions. */}
                      {preuveUrls.length > 0 ? (
                        <>
                          <FasoBody>{t('check.aide_photos')}</FasoBody>
                          <FasoSecondaryButton label={t('verify.photos_action')} onPress={() => setPhotosOuvertes(liveAssignment.assignmentId)} />
                        </>
                      ) : null}
                      {POLICY_CHECK_IDS.map((id) => (
                        <FasoCheckAnswer
                          key={id}
                          label={t(`check.${id}`)}
                          answer={checks[id]}
                          locked={reponsesFigees}
                          labels={{ yes: t('check.yes'), no: t('check.no') }}
                          onAnswer={(value) => setChecks((c) => ({ ...c, [id]: value }))}
                        />
                      ))}
                      {!allAnswered ? <FasoBody>{t('verify.answer_all')}</FasoBody> : null}
                      {reponsesFigees ? <FasoBody>{t('verify.reponses_gardees')}</FasoBody> : null}
                      {ecartConstate ? (
                        <FasoCard>
                          {verifyBundleId === null ? (
                            <>
                              <FasoBody>{t('verify.photo_ecart')}</FasoBody>
                              <FasoBody>{t('verify.photo_cadre')}</FasoBody>
                            </>
                          ) : (
                            <FasoBody>{t('verify.photo_envoyee')}</FasoBody>
                          )}
                          {(() => {
                            const key = captureIssueKey(captureIssue);
                            return key === undefined ? null : <FasoBody>{t(key)}</FasoBody>;
                          })()}
                          {/* The wait is said; no second tap opens a second camera. */}
                          {reponsesFigees ? null : capturing ? (
                            <FasoPendingNotice lines={[t('acts.sending')]} />
                          ) : (
                            <FasoSecondaryButton
                              label={t(verifyBundleId !== null ? 'photo.retake' : 'photo.take')}
                              onPress={() => takePhoto((art) => setVerifyBundleId(art.ref))}
                            />
                          )}
                          <FasoBody>{t('verify.photo_facultative')}</FasoBody>
                        </FasoCard>
                      ) : null}
                      <FasoBody>{t('verify.par_sera')}</FasoBody>
                      <FasoPrimaryButton
                        label={t('verify.action_send')}
                        // Gated on ANSWERED (never on all-conforme) and while the
                        // camera is out — NEVER on the photo: it is facultative.
                        disabled={!allAnswered || capturing}
                        onPress={sendVerification}
                      />
                      {verifyPhase.kind === 'answered' ? (
                        (() => {
                          const o = verifyOutcome(verifyPhase.answer);
                          return (
                            <>
                              <FasoStatusChip
                                tone={o.tone === 'ok' ? 'ok' : o.tone === 'waiting' ? 'warn' : 'bad'}
                                label={t(o.title)}
                              />
                              {o.hint === undefined ? null : <FasoBody>{t(o.hint)}</FasoBody>}
                            </>
                          );
                        })()
                      ) : null}
                    </>
                  ) : etatRamassage === 'envoi' ? (
                    /* R24 — on its way: one send, nothing to tap twice. */
                    <FasoPendingNotice lines={[t('verify.envoi_note')]} />
                  ) : etatRamassage === 'non_enregistree' && verifyPhase.kind === 'answered' ? (
                    /* R25 — the check did not land, by its own named answer.
                       « Réessayer » sends the same answers under the same
                       command id (custody replays what it may already have
                       recorded), always by his tap, never by itself; his
                       answers wait behind « Retour à la course ». */
                    (() => {
                      const o = verifyOutcome(verifyPhase.answer);
                      return (
                        <>
                          <FasoNotice
                            tone={o.tone === 'waiting' ? 'warn' : 'bad'}
                            live
                            lines={[t(o.title), ...(o.hint === undefined ? [] : [t(o.hint)])]}
                          />
                          <FasoBody>{t('verify.reponses_gardees')}</FasoBody>
                          <FasoPrimaryButton label={t('verify.reessayer')} onPress={sendVerification} />
                          <FasoSecondaryButton label={t('course.retour_course')} onPress={() => setRevoirVerif(verifyPhase)} />
                        </>
                      );
                    })()
                  ) : etatRamassage === 'refuse' ? (
                    /* R26 « Colis non conforme » — the refusal the ledger
                       recorded: the supplier keeps the parcel, no seal, no
                       road, nothing invented about what follows. */
                    <>
                      {/* A recorded refusal is not an error: the rider did his job. */}
                      <FasoNotice tone="warn" live lines={[t('acts.verify_refused'), t('verify.refus_suite')]} />
                      {refusRelu === liveAssignment.assignmentId ? <FasoBody>{t('verify.refus_pas_ferme')}</FasoBody> : null}
                      <FasoPrimaryButton
                        label={t(relecture ? 'acts.sending' : 'service.retour_service')}
                        disabled={relecture}
                        onPress={() => {
                          const id = liveAssignment.assignmentId;
                          relireAvec(() => setRefusRelu(id));
                        }}
                      />
                    </>
                  ) : etatRamassage === 'scelle' ? (
                    /* R27 — ROUTE-DIRECTE (founder ruling 2026-08-10): the
                       seal registers by itself once Séra accepted the check;
                       nothing here is tapped, and custody is his only on
                       Séra's answer. */
                    <FasoPendingNotice lines={[t('seal.attente_garde'), t('seal.auto_note')]} />
                  ) : etatRamassage === 'scelle_absent' ? (
                    /* R28 — Séra's read carries no seal for this course: never
                       one invented. He stays, and reads again. */
                    <>
                      <FasoNotice tone="bad" live lines={[t('seal.ne_partez_pas'), t('seal.absent')]} />
                      <FasoPrimaryButton
                        label={t(relecture ? 'acts.sending' : 'service.actualiser')}
                        disabled={relecture}
                        onPress={relire}
                      />
                    </>
                  ) : sealPhase.kind === 'answered' ? (
                    /* R29 — the seal's answer, by name. « Réessayer » is the
                       same command id (order + seal): custody replays what it
                       recorded rather than moving custody twice. A named
                       refusal keeps its sentence and no button. */
                    (() => {
                      const o = sealOutcome(sealPhase.answer);
                      const scelle = liveAssignment.codeScelle;
                      return (
                        <>
                          <FasoNotice
                            tone={o.tone === 'waiting' ? 'warn' : 'bad'}
                            live
                            lines={[t(o.title), ...(o.hint === undefined ? [] : [t(o.hint)])]}
                          />
                          {o.tone === 'waiting' && scelle !== null ? (
                            <FasoPrimaryButton label={t('seal.reessayer')} onPress={() => sendSeal(scelle)} />
                          ) : null}
                          {/* Pack R29: reconcile before retry. A read sends
                              no act; if Séra placed the parcel with him, the
                              road opens on its word. */}
                          {o.tone === 'waiting' && scelle !== null ? (
                            <FasoSecondaryButton label={t(relecture ? 'acts.sending' : 'service.actualiser')} onPress={relire} />
                          ) : (
                            <FasoPrimaryButton
                              label={t(relecture ? 'acts.sending' : 'service.actualiser')}
                              disabled={relecture}
                              onPress={relire}
                            />
                          )}
                        </>
                      );
                    })()
                  ) : null}
                </>
              ) : liveAssignment !== null ? (
                <>
                  {/**
                    * ⚠ LANDMARK-FIRST, NOT IDENTIFIERS (verifier blocker A10).
                    * This card read « État · active_unacknowledged » and
                    * « Course · task-<uuid> »: the server's own English enums
                    * and UUIDs, inline where the copy-lint cannot see them,
                    * and useless to someone navigating by « la pharmacie du
                    * marché ». SE0.3 fixed this display order for BOTH shells
                    * — landmark, then indications, then zone; the GPS pin
                    * never leads — and the demo screen has always rendered it
                    * that way. The wired arm now uses the SAME card and the
                    * SAME catalog labels; the ids stay server-side.
                    */}
                  {/* Phase 5 (pack R30–R42) — on the road and at her door the
                      holder leads: Séra's word placed the parcel with him. */}
                  {gardeEnTete ? (
                    <FasoFactCard
                      title={t('ramassage.garde_vous')}
                      lines={[
                        ...(colis === null
                          ? []
                          : avecLui.length < articlesPortes.length
                            ? // Part of the package is hers: only what still rides with him.
                              [`${avecLui.length} ${t(avecLui.length === 1 ? 'colis.encore_avec_vous_un' : 'colis.encore_avec_vous_plusieurs')}`]
                            : [`${t('colis.un_colis')} ${articlesPortes.length} ${t(articlesPortes.length === 1 ? 'colis.article_un' : 'colis.articles')}`]),
                        ...(cadreRoute ? [t(parti ? 'route.depart_confirme' : 'ramassage.prise_confirmee')] : []),
                      ]}
                    />
                  ) : null}
                  {/* R43: the hand-over is done; the place, the voice and the
                      course chips leave with the parcel. */}
                  {etatPorte === 'confirmee' || etatRetour === 'terminee' ? null : (
                  <>
                  {/* The road home is the supplier's, not hers: her place and
                      her voice stay off the return's pages (phase 7b). */}
                  {etatRetour !== null ? null : assignmentLines !== null ? (
                    <FasoLandmarkCard
                      zone={assignmentLines[2]}
                      lines={assignmentLines}
                      repereLabel={t('assignment.landmark_label')}
                      indicationsLabel={t('repere.indications')}
                      itineraire={itineraireCourse}
                    />
                  ) : (
                    /* Honest: the server has sent no usable landmark yet.
                       Never an invented address, never a raw id instead. */
                    <FasoCard>
                      <FasoBody>{t('assignment.no_landmark')}</FasoBody>
                    </FasoCard>
                  )}
                  {/* ⚠ THE VOICE BELONGS TO THE WHOLE COURSE, NOT ONLY TO THE
                      PROPOSAL (founder, 2026-08-15: « the audio repère is
                      absent »). It was written in the acceptance arm alone, so
                      the buyer's own directions vanished at the exact moment
                      the rider set off to find her door. Here it sits under the
                      written repère for every rung — pickup, road, arrival,
                      door. */}
                  {etatRetour !== null ? null : RepereVoix()}
                  {/* The strip and the holder card say the stage there. */}
                  {gardeEnTete ? null : <FasoStatusChip tone="info" label={t(assignmentStateKey(liveAssignment.status))} />}
                  {colis !== null && !gardeEnTete ? (
                    <FasoStatusChip tone="accent" label={`${t('colis.un_colis')} ${articlesPortes.length} ${t(articlesPortes.length === 1 ? 'colis.article_un' : 'colis.articles')}`} />
                  ) : null}
                  {/* An article of the bag cancelled at the stall stays with its
                      supplier: said here until he sets off, never at her door. */}
                  {colis !== null && colis.articles.some((a) => a.etat === 'non_enlevee') && !roadDeparted(departPhase, remembered) ? (
                    <FasoCard>
                      <FasoBody>{t('colis.annule_laisser')}</FasoBody>
                    </FasoCard>
                  ) : null}
                  {/* MANIFESTE-1 (SE3.1, SE-I03) — the ONE current stop, as
                      logistics derives it from the book and the LEDGER (never
                      this phone's guess): pickup at the seller until custody
                      is his, then the delivery, or the return. */}
                  {!gardeEnTete && liveSession?.manifest.currentStop !== null && liveSession?.manifest.currentStop !== undefined ? (
                    <FasoStatusChip tone="accent" label={`${t('manifeste.etape_prefixe')} ${t(etapeKey(liveSession.manifest.currentStop.kind))}`} />
                  ) : null}
                  {/* SE3.2 — the desk authorized ending the day with this
                      package (its next owner named there): the end act comes
                      back on screen, with the truth that custody stays his. */}
                  {liveSession?.manifest.finDeServiceAutorisee === true && onShiftFromSession(liveSession.shift) === true ? (
                    <>
                      <FasoCard>
                        <FasoBody>{t('manifeste.fin_autorisee')}</FasoBody>
                      </FasoCard>
                      <FasoSecondaryButton ref={boutonFin} label={t('shift.end_action')} onPress={() => setFinDemandee(true)} />
                    </>
                  ) : null}
                  {/* REPROGRAMMATION-1 — the 2e passage the founder fixed: said
                      first, with its window in the rider's own words, above
                      everything the door road shows again below. Never on the
                      road home: that visit is over, or will not happen. */}
                  {liveAssignment.passage >= 2 && etatRetour === null && liveSession?.manifest.currentStop?.kind !== 'retour' ? (
                    <>
                      <FasoStatusChip tone="info" label={t('reschedule.passage_titre')} />
                      {liveAssignment.fenetre !== null ? (
                        <FasoBody>{`${t('reschedule.passage_fenetre')} ${fenetreLisible(liveAssignment.fenetre)}`}</FasoBody>
                      ) : null}
                    </>
                  ) : null}
                  </>
                  )}

                  {/* Held: Séra's word placed the parcel with him (the stall's
                      screens, before it, are their own arm above). */}
                  {(
                    /**
                     * ═══ RIDER-DELIVERY-SCREEN (founder order 2026-08-08) ═══
                     *
                     * The road §63 fixes, on the proven port: the handoff
                     * PHOTO (evidence — it SUPPORTS, never releases) → the
                     * BUYER'S CODE, entered LAST, on this device → done, by
                     * the LEDGER's word (`custody_with_customer`), never by a
                     * tap. Validation is the FOUNDER'S act on his own door —
                     * a carrier never validates their own delivery, so a
                     * too-early code is answered with the honest waiting
                     * sentence, not an error wall.
                     */
                    dropDone(dropPhase) ? (
                      /**
                       * ═══ THE END OF A COURSE HAD NO WAY OUT (verifier BLOCKER,
                       *     2026-08-12) — AND IT WAS THE SHIPPED BUILD ═══
                       *
                       * Founder: « once delivery … is confirmé … make it close
                       * nicely and return to the initial state waiting for
                       * another order. » The first attempt edited the `delivered`
                       * screen — which lives in the DEMO arm of this tree and is
                       * never rendered by a wired build. THIS is the screen a
                       * real rider reaches, and it was a dead end: the
                       * celebration's only handler was `() => void 0`, there is
                       * no timer, the stack is `[START]` so the header carries no
                       * back, and the footer and tab bar are both `!WIRED`. After
                       * every real delivery the only live control left on screen
                       * was SOS.
                       *
                       * Clearing the act's phase is what closes it: this arm is
                       * chosen by `dropDone(dropPhase)`, so returning the phase to
                       * idle returns him to his live view — in a wired build that
                       * IS the waiting state, since the whole tree is one screen
                       * driven by `/rider/moi`.
                       *
                       * The way out is a NAMED primary button that says what it
                       * does — never a hidden gesture: a screen whose only exit
                       * is « tap somewhere » is the same failure one step
                       * quieter. Pack R43 « Remise confirmée » (phase 5): only
                       * Séra's recorded answer says it; no scrim, no payout.
                       */
                      <>
                        {/* COLIS-FOURNISSEUR-1 — a split package is not over at
                            the buyer's door: what she kept is remis, what she
                            refused still rides home. Pack R45 says each
                            article's own outcome, then the way on. */}
                        {bilanApresRemise ? (
                          <>
                            <FasoNotice tone="ok" live lines={[t('remise.sera_confirme'), ...(enRetourIds.length > 0 ? [t('colis.livre_suite')] : [])]} />
                            {lignes()}
                            {enRetourIds.length > 0 ? <FasoBody>{t('colis.vers_retour_note')}</FasoBody> : null}
                            {annuleesIds.length > 0 ? <FasoBody>{t('colis.annulee_note')}</FasoBody> : null}
                            <FasoPrimaryButton label={t('colis.continuer')} onPress={() => setDropPhase(ACT_IDLE)} />
                          </>
                        ) : (
                          <>
                            <FasoNotice tone="ok" live lines={[t('delivery.done'), t('remise.sera_confirme')]} />
                            {/* Pack R43: a package names each article's outcome. */}
                            {colis === null ? null : lignes()}
                            <FasoBody>{t('delivery.done_next')}</FasoBody>
                            <FasoBody>{t('delivered.retour_service')}</FasoBody>
                            {/* The read comes first: once it lands the course
                                is closed there, so the code card never comes
                                back over a recorded hand-over. */}
                            <FasoPrimaryButton
                              label={t(relecture ? 'acts.sending' : 'delivered.fermer')}
                              disabled={relecture}
                              onPress={() => {
                                finLue.current = finAffichee;
                                relireAvec(() => setDropPhase(ACT_IDLE));
                              }}
                            />
                          </>
                        )}
                      </>
                    ) : (
                      <>
                        {/* R30 says it itself, in its own card; on the road
                            and at the door the holder card already does. */}
                        {pretAPartir || gardeEnTete || etatRetour === 'terminee' ? null : (
                          <FasoCard>
                            <ProofLine label={t('acts.custody_taken')} />
                          </FasoCard>
                        )}
                        {/**
                          * ═══ VRAI-ROUTE (founder ruling 2026-08-10) — THE ROAD
                          * IS REAL ═══
                          *
                          * Spec l.63: « custody begins → transit (one current
                          * stop) → arrival + buyer inspection … buyerDropCode
                          * entered last ». After the seal the screen becomes
                          * the ROAD: one primary action « En route » (a real
                          * transit fact on the ledger), then the destination
                          * with ONE primary action « Je suis arrivé » (a real
                          * arrival fact), and then the buyer's code — the door
                          * photo between them is gone (PORTE-SANS-PHOTO,
                          * founder ruling 2026-08-10). Each screen advances on the
                          * LEDGER's answer, never on the tap; a refusal or an
                          * offline gets its honest sentence in place.
                          */}
                        {!roadDeparted(departPhase, remembered) ? (
                          etatRoute === 'depart_non_confirme' && departPhase.kind === 'answered' ? (
                            /* Pack R32 — the departure Séra has not confirmed,
                               by its own named answer; the last confirmed stage
                               (the parcel with him) stays above. « Réessayer »
                               is the same act under the same command id, so
                               Séra replays what it may already have recorded;
                               the read cannot say it. */
                            (() => {
                              const o = departOutcome(departPhase.answer);
                              return (
                                <>
                                  <FasoNotice
                                    tone={o.tone === 'waiting' ? 'warn' : 'bad'}
                                    live
                                    lines={[t(o.title), ...(o.hint === undefined ? [] : [t(o.hint)]), ...(o.tone === 'waiting' ? [t('route.rien_change')] : [])]}
                                  />
                                  <FasoPrimaryButton label={t('route.reessayer')} onPress={sendDepart} />
                                  {/* relire ignores a tap while its read is in flight. */}
                                  <FasoSecondaryButton label={t(relecture ? 'acts.sending' : 'service.actualiser')} onPress={relire} />
                                </>
                              );
                            })()
                          ) : (
                          <>
                            {/* R30 « Prêt à partir » — custody is his by Séra's
                                answer; leaving is its own act, recorded only on
                                Séra's word, never on this tap. The holder card
                                leads the screen above, except on the road home. */}
                            {cadreRoute ? null : (
                              <FasoFactCard title={t('ramassage.garde_vous')} lines={[t('ramassage.prise_confirmee')]} />
                            )}
                            <FasoBody>{t('route.depart_body')}</FasoBody>
                            <FasoPrimaryButton
                              label={t(departPhase.kind === 'working' ? 'acts.sending' : 'route.en_route_action')}
                              disabled={departPhase.kind === 'working'}
                              onPress={sendDepart}
                            />
                            {departPhase.kind === 'answered' ? (
                              (() => {
                                const o = departOutcome(departPhase.answer);
                                return (
                                  <>
                                    <FasoStatusChip
                                      tone={o.tone === 'ok' ? 'ok' : o.tone === 'waiting' ? 'warn' : 'bad'}
                                      label={t(o.title)}
                                    />
                                    {o.hint === undefined ? null : <FasoBody>{t(o.hint)}</FasoBody>}
                                  </>
                                );
                              })()
                            ) : null}
                          </>
                          )
                        ) : !roadArrived(arrivePhase, remembered) ? (
                          etatRoute === 'arrivee_non_confirmee' && arrivePhase.kind === 'answered' ? (
                            /* Pack R32 — the arrival Séra has not confirmed: the
                               departure it did confirm stays above, and the
                               same act goes again under the same id. */
                            (() => {
                              const o = arriveOutcome(arrivePhase.answer);
                              return (
                                <>
                                  <FasoNotice
                                    tone={o.tone === 'waiting' ? 'warn' : 'bad'}
                                    live
                                    lines={[t(o.title), ...(o.hint === undefined ? [] : [t(o.hint)]), ...(o.tone === 'waiting' ? [t('route.rien_change')] : [])]}
                                  />
                                  <FasoPrimaryButton label={t('route.reessayer')} onPress={sendArrive} />
                                  {/* relire ignores a tap while its read is in flight. */}
                                  <FasoSecondaryButton label={t(relecture ? 'acts.sending' : 'service.actualiser')} onPress={relire} />
                                </>
                              );
                            })()
                          ) : (
                          <>
                            {/* Pack R31 — the place leads above (the landmark,
                                her voice, the GPS); the one act is the arrival,
                                recorded on Séra's word. On the road home the
                                old title stays in the arm. */}
                            {etatRoute === 'en_route' ? (
                              <FasoBody>{t('route.indications_arret')}</FasoBody>
                            ) : (
                              <FasoPosterTitle>{t('route.arrivee_titre')}</FasoPosterTitle>
                            )}
                            {/* ⚠ NO SECOND LANDMARK CARD HERE (founder,
                                2026-08-15: « the written repère is showing
                                twice »). The destination still leads — the
                                course-wide card at the top of this branch is
                                the SAME `assignmentLines`, on screen above
                                this title for every rung of the road, so
                                repeating it told the rider the same place
                                twice and pushed the one action further down. */}
                            <FasoBody>{t('route.arrivee_body')}</FasoBody>
                            <FasoPrimaryButton
                              label={t(arrivePhase.kind === 'working' ? 'acts.sending' : 'route.arrive_action')}
                              disabled={arrivePhase.kind === 'working'}
                              onPress={sendArrive}
                            />
                            {arrivePhase.kind === 'answered' ? (
                              (() => {
                                const o = arriveOutcome(arrivePhase.answer);
                                return (
                                  <>
                                    <FasoStatusChip
                                      tone={o.tone === 'ok' ? 'ok' : o.tone === 'waiting' ? 'warn' : 'bad'}
                                      label={t(o.title)}
                                    />
                                    {o.hint === undefined ? null : <FasoBody>{t(o.hint)}</FasoBody>}
                                  </>
                                );
                              })()
                            ) : null}
                          </>
                          )
                        ) : etatPorte === 'nouveau_passage' ? (
                          /* Pack R52 « Nouveau passage » — the visit Séra fixed
                             (its window is above, on the course card), the
                             parcel still his; turning the page sends nothing. */
                          <>
                            <FasoBody>{t('reschedule.nouveau_passage_aide')}</FasoBody>
                            <FasoPrimaryButton label={t('reschedule.prochain_arret')} onPress={() => setPassageVu(cleIntro)} />
                          </>
                        ) : etatPorte === 'paye_fenetre' ? (
                          /* Pack R51 — Séra's answer says she paid inside the
                             wait: no new charge, her door's next step again. */
                          <>
                            <FasoNotice tone="ok" live lines={[t('retry.deja_paye')]} />
                            <FasoPrimaryButton label={t('retry.reprendre')} onPress={() => setPayeVu(cleIntro)} />
                          </>
                        ) : etatPorte === 'probleme' && colis === null ? (
                          /* Pack R48 « Problème avec le produit » — only what the
                             Séra seal looks like; the SERVICE names the fault. */
                          <>
                            <FasoBody>{t('reject.probleme_aide')}</FasoBody>
                            <FasoChoix
                              label={t('reject.seal_question')}
                              options={[
                                { id: 'intact', label: t('reject.seal_intact') },
                                { id: 'abime', label: t('reject.seal_broken') },
                              ]}
                              choix={sceauChoisi}
                              onChoisir={(id) => setSceauChoisi(id === 'abime' ? 'abime' : 'intact')}
                            />
                            <FasoPrimaryButton
                              label={t('reject.enregistrer')}
                              disabled={sceauChoisi === null}
                              onPress={() => {
                                if (sceauChoisi !== null) sendValidRejection(sceauChoisi === 'intact');
                              }}
                            />
                            <FasoGhostButton label={t('nav.retour')} onPress={() => setRefusValideOuvert(false)} />
                            <PageAvecRetour pile={pagesRetour} retour={() => setRefusValideOuvert(false)} />
                          </>
                        ) : colis !== null && colisPorteDue && colisEchelleAuRepos && evidenceIsHeld(evidencePhase) ? (
                          /* COLIS-FOURNISSEUR-1 — the package's door: each
                             article kept or refused, then her one code. */
                          PorteColisVue()
                        ) : etatRetour === 'terminee' ? (
                          /**
                           * ═══ RETOUR-VIVANT-1 — THE ROAD HOME ENDS HERE ═══
                           * Pack R59 « Course terminée »: the ledger said
                           * `returned_to_supplier` for every article going
                           * home, so nothing of this course is left with him.
                           * Each article's own outcome, a return never called a
                           * delivery; sober, no payout, and one named way out —
                           * the session re-asked, which closes the course.
                           */
                          <>
                            <FasoNotice tone="ok" live lines={[t(colis === null ? 'retour.done' : 'retour.tout_regle')]} />
                            {colis === null ? null : lignes()}
                            <FasoBody>{t('retour.done_next')}</FasoBody>
                            {/* Re-ask the session ONLY (verifier MINOR, closed):
                                clearing the phase re-armed the two keys over a
                                handover the ledger already held. The phases reset
                                by themselves when the course leaves the session.
                                The read says how it went, as « Actualiser » does. */}
                            <FasoPrimaryButton
                              label={t(relecture ? 'acts.sending' : 'delivered.fermer')}
                              disabled={relecture}
                              onPress={() => {
                                finLue.current = finAffichee;
                                relire();
                              }}
                            />
                          </>
                        ) : routeRetour ? (
                          /**
                           * ═══ RETOUR-VIVANT-1 — the two keys, on the LIVE road ═══
                           *
                           * Both keys are MACHINE-CARRIED by the session: his
                           * own (`codeRetour`) is shown and said to the supplier;
                           * the supplier's (`codeRetourFournisseur`) arrives on
                           * the poll only once he typed his on his console.
                           * Pack R56 → R57 → R57A, and R58A on a refusal by name.
                           * Custody consumes both keys or neither.
                           */
                          etatRetour === 'bloque' && handoverPhase.kind === 'answered' ? (
                            /* Pack R58A « Retour bloqué » — the refusal by its
                               name, the parcel still his; « Actualiser » reads
                               Séra again, then the return's page. Never her code. */
                            (() => {
                              const o = handoverOutcome(handoverPhase.answer);
                              const lue = handoverPhase.answer;
                              return (
                                <>
                                  <FasoNotice tone="warn" live lines={[t(o.title), ...(o.hint === undefined ? [] : [t(o.hint)])]} />
                                  <FasoQuoteRule accent>{t('retour.custodian')}</FasoQuoteRule>
                                  <FasoPrimaryButton
                                    label={t(relecture ? 'acts.sending' : 'service.actualiser')}
                                    disabled={relecture}
                                    onPress={() => relireAvec(() => setBlocageLu(lue))}
                                  />
                                </>
                              );
                            })()
                          ) : etatRetour === 'pret_valider' ? (
                            /* Pack R57A « Retour prêt à valider » — the supplier
                               confirmed: the one act hands it back; until Séra
                               answers, the parcel is his. */
                            <>
                              <FasoNotice tone="ok" live lines={[t('retour.vendeur_ok')]} />
                              <FasoNotice tone="warn" lines={[t('retour.garde_jusqua')]} />
                              {handoverPhase.kind === 'answered' && handoverPhase.answer.kind !== 'refused' ? (
                                (() => {
                                  const o = handoverOutcome(handoverPhase.answer);
                                  return (
                                    <>
                                      <FasoStatusChip tone={o.tone === 'ok' ? 'ok' : o.tone === 'waiting' ? 'warn' : 'bad'} label={t(o.title)} />
                                      {o.hint === undefined ? null : <FasoBody>{t(o.hint)}</FasoBody>}
                                    </>
                                  );
                                })()
                              ) : null}
                              <FasoPrimaryButton
                                label={t(handoverPhase.kind === 'working' ? 'acts.sending' : 'retour.action')}
                                disabled={handoverPhase.kind === 'working'}
                                onPress={sendHandover}
                              />
                            </>
                          ) : etatRetour === 'chez_vendeur' ? (
                            /* Pack R57 « Retour au fournisseur » — his code, said
                               to the supplier; the supplier's confirmation is
                               waited for, never typed here. */
                            <>
                              {liveAssignment.codeRetour === null ? (
                                <FasoPendingNotice title={t('retour.code_attente')} lines={[t('retour.two_keys')]} />
                              ) : (
                                <>
                                  <FasoCodeCarte code={liveAssignment.codeRetour} label={t('retour.code_titre')} />
                                  <FasoBody>{t('retour.dire')}</FasoBody>
                                  <FasoCard>
                                    <FasoStatusChip tone="warn" label={t('retour.attente_vendeur')} />
                                    {retourDejaConfirme ? <FasoBody>{t('retour.reconfirmer')}</FasoBody> : null}
                                    <FasoBody>{t('retour.next')}</FasoBody>
                                  </FasoCard>
                                </>
                              )}
                              <FasoQuoteRule accent>{t('retour.custodian')}</FasoQuoteRule>
                              {BoutiqueAppel()}
                              {suiteLue === `${cleIntro}|retour` ? <FasoNotice tone="info" live lines={[t('retour.rien_nouveau')]} /> : null}
                              <FasoPrimaryButton
                                label={t(relecture ? 'acts.sending' : 'service.actualiser')}
                                disabled={relecture}
                                onPress={() => {
                                  setSuiteLue(null);
                                  relireAvec(() => setSuiteLue(`${cleIntro}|retour`));
                                }}
                              />
                            </>
                          ) : (
                            /* Pack R56 « Rendre au fournisseur » — what goes
                               back, in its bag, to the supplier who handed it
                               over, and where their shop is when Séra has it;
                               the page turns on his word, nothing sent. */
                            <>
                              {colis === null ? null : (
                                <FasoFactCard title={t('retour.portee_titre')} lines={colis.articles.filter((a) => enRetourIds.includes(a.orderId)).map(nom)} />
                              )}
                              {scelleRetour === null ? null : <FasoSealMark code={scelleRetour} label={t('retour.scelle_titre')} />}
                              <FasoBody>{t('retour.destination')}</FasoBody>
                              {BoutiqueLieu()}
                              {BoutiqueAppel()}
                              <FasoPrimaryButton label={t('retour.chez_vendeur')} onPress={() => setRetourVu(cleIntro)} />
                            </>
                          )
                        ) : retourAOuvrir ? (
                          /**
                           * ═══ RETOUR-VIVANT-1 — R12's refused_final arm and
                           * the buyer's VALID refusal, both ending in the return
                           * opened on the ledger ═══
                           *
                           * Pack R54 « Préparer le retour »: why it goes home
                           * (buyer fault: the fee stays, no shame; her valid
                           * refusal: her right, the fault the SERVICE's; Séra's
                           * decision), what goes in the bag, the return seal the
                           * session carries — never invented — and the one act.
                           * R55 « Retour non enregistré » when that act did not
                           * land: what failed, what stays recorded, and a retry
                           * only where a retry can help.
                           */
                          etatRetour === 'non_enregistre' && returnOpenPhase.kind === 'answered' ? (
                            (() => {
                              const o = returnOpenOutcome(returnOpenPhase.answer);
                              return (
                                <>
                                  <FasoNotice tone={o.tone === 'waiting' ? 'warn' : 'bad'} live lines={[t(o.title), ...(o.hint === undefined ? [] : [t(o.hint)])]} />
                                  {/* What is recorded does not change. */}
                                  <FasoNotice tone="info" lines={raisonsRetour} />
                                  <FasoBody>{t('retour.non_enregistre_aide')}</FasoBody>
                                  {scelleRetour === null ? null : <FasoSealMark code={scelleRetour} label={t('retour.scelle_titre')} />}
                                  {ArriveeAReprendre(returnOpenPhase)}
                                  {o.tone === 'refused' ? (
                                    /* Refused by name: the same act would only
                                       replay it. Séra's read is the way on. */
                                    <FasoPrimaryButton
                                      label={t(relecture ? 'acts.sending' : 'service.actualiser')}
                                      disabled={relecture}
                                      onPress={relire}
                                    />
                                  ) : (
                                    /* The same act again (its id kept): Séra
                                       answers what it already holds, or opens it.
                                       While it travels, « Préparer le retour »
                                       says « Envoi… ». */
                                    <FasoPrimaryButton label={t('route.reessayer')} onPress={sendOpenReturn} />
                                  )}
                                </>
                              );
                            })()
                          ) : (
                          <>
                            <FasoNotice tone="info" lines={raisonsRetour} />
                            <FasoBody>{t('refused_final.next')}</FasoBody>
                            {colis === null ? null : (
                              <FasoFactCard
                                title={t('retour.portee_titre')}
                                lines={colis.articles.filter((a) => ordresRetour.includes(a.orderId)).map(nom)}
                              />
                            )}
                            {scelleRetour === null ? (
                              /* No return seal was minted for this course (composed
                                 before RETOUR-VIVANT-1). Never invent one — say it. */
                              <FasoCard>
                                <FasoBody>{t('retour.scelle_absent')}</FasoBody>
                              </FasoCard>
                            ) : (
                              <>
                                {/* The NEW seal the rider writes on the return bag
                                    (§6.4) — the same value the act presents. */}
                                <FasoSealMark code={scelleRetour} label={t('retour.scelle_titre')} />
                                <FasoBody>{t('retour.scelle_aide')}</FasoBody>
                                <FasoPrimaryButton
                                  label={t(returnOpenPhase.kind === 'working' ? 'acts.sending' : 'refused_final.retour_action')}
                                  disabled={returnOpenPhase.kind === 'working'}
                                  onPress={sendOpenReturn}
                                />
                              </>
                            )}
                            {returnOpenPhase.kind === 'answered' ? (
                              (() => {
                                const o = returnOpenOutcome(returnOpenPhase.answer);
                                return <FasoStatusChip tone={o.tone === 'ok' ? 'ok' : o.tone === 'waiting' ? 'warn' : 'bad'} label={t(o.title)} />;
                              })()
                            ) : null}
                          </>
                          )
                        ) : etatRetour === 'annulee' ? (
                          /* Pack R68 « Commande annulée après scellé » — Shop+
                             cancelled it after the seal: her code and her door
                             payment are refused for it, in the founder's words;
                             the parcel stays his until Séra says where it goes
                             (its decision brings « Préparer le retour »). */
                          <>
                            <FasoNotice tone="warn" live lines={[t('delivery.commande_annulee')]} />
                            <FasoBody>{t('annulee.aide')}</FasoBody>
                            {suiteLue === `${cleIntro}|annulee` ? <FasoNotice tone="info" live lines={[t('reschedule.rien_nouveau')]} /> : null}
                            <FasoPrimaryButton
                              label={t(relecture ? 'acts.sending' : 'annulee.actualiser')}
                              disabled={relecture}
                              onPress={() => {
                                setSuiteLue(null);
                                relireAvec(() => setSuiteLue(`${cleIntro}|annulee`));
                              }}
                            />
                          </>
                        ) : rescheduleDue(expirePhase, remembered, passageCourant) && !clientRevenu ? (
                          /**
                           * The non-escalating arm (honest absence, unusable
                           * place, a provider failure): nothing is lost, the
                           * order stays whole, the rider keeps the package.
                           * HONEST ABOUT WHAT IS NOT WIRED YET: the second
                           * passage is composed by Séra's dispatcher, not by
                           * this screen — so the sentence says to keep the
                           * package and wait for the call, and claims no
                           * lineage this build cannot show (SE6.1's remaining
                           * piece, journalled).
                           */
                          <>
                            <FasoPosterTitle>{t(colisRepartEnPartie ? 'reschedule.retour_seul_status' : 'reschedule.status')}</FasoPosterTitle>
                            {colisRepartEnPartie ? null : <FasoBody>{t('reschedule.next')}</FasoBody>}
                            <FasoCard>
                              <FasoBody>{t(colisRepartEnPartie ? 'reschedule.retour_seul_note' : 'reschedule.live_note')}</FasoBody>
                            </FasoCard>
                            {/* Pack R53 « Livraison interrompue » — never a dead
                                end: Séra's next word (a new visit, or the road
                                home) is read now, on his tap; a read that brings
                                nothing new says so. */}
                            {suiteLue === cleIntro ? <FasoNotice tone="info" live lines={[t('reschedule.rien_nouveau')]} /> : null}
                            <FasoPrimaryButton
                              label={t(relecture ? 'acts.sending' : 'reschedule.prochaine_action')}
                              disabled={relecture}
                              onPress={() => {
                                // The line speaks for his last read only.
                                setSuiteLue(null);
                                relireAvec(() => setSuiteLue(cleIntro));
                              }}
                            />
                            {/* REPROGRAMMATION-2 (founder, 2026-09-17): the buyer
                                came back before a passage was fixed — the door
                                road again, right now. Custody accepts the
                                ordinary drop; the spent window is not re-offered. */}
                            <FasoGhostButton
                              label={t('reschedule.client_la')}
                              onPress={() => {
                                setClientRevenu(true);
                                setReessaiEnCours(true);
                                setSuiteLue(null);
                                visitePorte.current += 1;
                                oublierAccordsPorte();
                              }}
                            />
                          </>
                        ) : windowIsOpen(refusalPhase) && !reessaiEnCours && passageCourant < 2 && !payeeDansFenetre ? (
                          /**
                           * R12's retry arm, LIVE: the ONE window custody
                           * opened, its hour from the LEDGER's answer (never
                           * this phone's clock). « Réessayer » returns the
                           * rider to the door — the same code card, inside the
                           * window; « Vérifier la fin du délai » asks custody, whose
                           * clock alone can say so.
                           */
                          delaiCourt ? (
                            /* Pack R50 « Délai non terminé » — Séra's clock said
                               no; its hour stays. « Retour au délai » sends
                               nothing: the next check is a fresh question. */
                            <>
                              <FasoNotice tone="warn" live lines={[t('retry.not_expired'), t('retry.revenir_delai')]} />
                              <FasoFactCard
                                title={t('retry.delai_sera')}
                                lines={[fenetreJusqua === null ? t('retry.heure_absente') : `${t('retry.until')} ${fenetreJusqua}`]}
                              />
                              <FasoPrimaryButton label={t('retry.retour_delai')} onPress={retourAuDelai} />
                              <PageAvecRetour pile={pagesRetour} retour={retourAuDelai} />
                            </>
                          ) : (
                          <>
                            {/* Pack R49 « On attend un peu » — the hour is Séra's,
                                never this phone's countdown. */}
                            <FasoFactCard
                              title={t('retry.delai_sera')}
                              lines={[fenetreJusqua === null ? t('retry.heure_absente') : `${t('retry.until')} ${fenetreJusqua}`]}
                            />
                            <FasoBody>{t('retry.window_note')}</FasoBody>
                            <FasoNotice tone="warn" lines={[t('retry.seul_sera')]} />
                            <FasoPrimaryButton label={t('retry.retry_action')} onPress={() => setReessaiEnCours(true)} />
                            <FasoGhostButton
                              label={t(expirePhase.kind === 'working' ? 'acts.sending' : 'retry.expired_action')}
                              disabled={expirePhase.kind === 'working'}
                              onPress={sendExpire}
                            />
                            {expirePhase.kind === 'answered' ? (
                              (() => {
                                const o = expireOutcome(expirePhase.answer);
                                return (
                                  <>
                                    <FasoStatusChip
                                      tone={o.tone === 'ok' ? 'ok' : o.tone === 'waiting' ? 'warn' : 'bad'}
                                      label={t(o.title)}
                                    />
                                    {o.hint === undefined ? null : <FasoBody>{t(o.hint)}</FasoBody>}
                                  </>
                                );
                              })()
                            ) : null}
                            {ArriveeAReprendre(expirePhase)}
                          </>
                          )
                        ) : raisonOuverte ? (
                          /**
                           * R12 « L'échelle des échecs », LIVE: the canon
                           * reasons, one tap each, straight to custody. No
                           * generic « échec » exists; the ledger names the arm.
                           */
                          (() => {
                            /* Pack R46 « Quel est le blocage ? » — only the
                               reasons this course allows; picking one sends
                               nothing, « Enregistrer la situation » does. */
                            const ids = reasonIdsFor(liveAssignment.paymentMode, accordTenu);
                            const choisie = ids.find((id) => id === raisonChoisie) ?? null;
                            return (
                              <>
                                <FasoBody>{t('reason.seul_sera')}</FasoBody>
                                <FasoChoix
                                  label={t('reason.choisir')}
                                  options={ids.map((id) => ({ id, label: t(`reason.${id}`) }))}
                                  choix={choisie}
                                  onChoisir={setRaisonChoisie}
                                />
                                <FasoPrimaryButton
                                  label={t('reason.enregistrer')}
                                  disabled={choisie === null}
                                  onPress={() => {
                                    if (choisie !== null) sendRefusal(choisie);
                                  }}
                                />
                                <FasoSecondaryButton label={t('nav.retour')} onPress={() => setRaisonOuverte(false)} />
                                <PageAvecRetour pile={pagesRetour} retour={() => setRaisonOuverte(false)} />
                              </>
                            );
                          })()
                        ) : !evidenceIsHeld(evidencePhase) ? (
                          /**
                           * ═══ PORTE-SANS-PHOTO — THERE IS NO PHOTO SCREEN AT
                           * THE DOOR ANY MORE (founder ruling 2026-08-10) ═══
                           *
                           * « for the door photo I want it gone. » So this arm
                           * is not a screen the rider works either: it is the
                           * half-second while the bundle the arrival fired
                           * registers itself, and the honest sentence for the
                           * ways it can fail to land. On success
                           * `evidenceIsHeld` flips and the buyer's code screen
                           * takes over.
                           */
                          <>
                            {/* Pack R34 « Preuve de remise en attente »: the
                                screen title says it; her code is not asked yet. */}
                            {etatPorte === 'preuve' ? null : (
                              <>
                                <FasoPosterTitle>{t('delivery.title')}</FasoPosterTitle>
                                <FasoBody>{t('delivery.body')}</FasoBody>
                              </>
                            )}
                            {idsRemise === null || sealPourRemise === null || colisSansChaine ? (
                              /* The ids the bundle must name are gone (a Worker
                                 that predates the chain answer, and a session
                                 that carries none). Honest, and never guessed. */
                              <FasoCard>
                                <FasoBody>{t('delivery.ids_missing')}</FasoBody>
                              </FasoCard>
                            ) : evidencePhase.kind === 'answered' ? (
                              (() => {
                                const o = evidenceOutcome(evidencePhase.answer);
                                return (
                                  <>
                                    {/* ⚠ THE HINT WAS BEING SWALLOWED HERE,
                                        alone among the five acts. An offline
                                        submit showed « Pas de réseau. » and
                                        dropped « Réessayez ici même » — the
                                        one line that tells the rider the
                                        button below is real. */}
                                    <FasoNotice
                                      tone={o.tone === 'ok' ? 'ok' : o.tone === 'waiting' ? 'warn' : 'bad'}
                                      live
                                      lines={[t(o.title), ...(o.hint === undefined ? [] : [t(o.hint)]), t('remise.garde_colis')]}
                                    />
                                    {ArriveeAReprendre(evidencePhase)}
                                    {/**
                                      * ⚠ THE DOOR'S ACT IS AUTOMATIC, SO THIS
                                      * ARM IS THE ONLY WAY OUT — and « offered
                                      * only on the waiting tones » was too
                                      * narrow for it. It deleted the « Envoyer
                                      * la preuve » button that used to sit
                                      * here for EVERY outcome, and
                                      * `preuveAuto` cannot re-fire (it needs
                                      * `idle`). A rider whose code was rotated
                                      * at the console mid-shift got 401 →
                                      * « Demandez un nouveau code à Séra » →
                                      * they do, they sign back in — and the
                                      * screen is still the refused chip, for
                                      * ever. The delivery could not be
                                      * finished on that phone.
                                      *
                                      * So the retry follows what a rider can
                                      * actually change: the network coming
                                      * back (waiting) OR a fresh code
                                      * (`unauthorized` — which `act-model`
                                      * itself calls « not a statement about
                                      * the package »).
                                      */}
                                    {o.tone === 'waiting' || evidencePhase.answer.kind === 'unauthorized' ? (
                                      <FasoPrimaryButton
                                        label={t('remise.preuve_reessayer')}
                                        onPress={sendDeliveryEvidence}
                                      />
                                    ) : (
                                      /* A refusal custody NAMED (chain or seal
                                         mismatch, custody elsewhere). Retrying
                                         replays the same answer, so no lever —
                                         but never a dead end either: the way
                                         out is a phone call, said plainly, the
                                         same escape `delivery.ids_missing`
                                         already offers. */
                                      <>
                                        <FasoCard>
                                          <FasoBody>{t('delivery.preuve_bloquee')}</FasoBody>
                                        </FasoCard>
                                        {/* Pack R34: a read, never the act
                                            again; if Séra settles it, the
                                            course follows its word. */}
                                        <FasoPrimaryButton
                                          label={t(relecture ? 'acts.sending' : 'service.actualiser')}
                                          disabled={relecture}
                                          onPress={relire}
                                        />
                                      </>
                                    )}
                                  </>
                                );
                              })()
                            ) : (
                              <FasoPendingNotice lines={[t('remise.preuve_attente'), t('remise.garde_colis')]} />
                            )}
                          </>
                        ) : colis !== null && annuleesIds.length > 0 ? (
                          /* An article cancelled after the seal stays with him
                             until Séra says where it goes (pack §06, R4-15).
                             Nothing here is sent; the read brings Séra's word. */
                          <>
                            {lignes()}
                            <FasoNotice tone="warn" live lines={[t('colis.annulee_note')]} />
                            <FasoPrimaryButton
                              label={t(relecture ? 'acts.sending' : 'service.actualiser')}
                              disabled={relecture}
                              onPress={relire}
                            />
                          </>
                        ) : colis !== null ? (
                          /* COLIS-FOURNISSEUR-1 — every article handed over or
                             home. Pack R43: each article's own outcome, then
                             the way out, which reads Séra and says how it went.
                             No promise of when the course closes: Séra has not
                             said. Never the single-order door below. */
                          <>
                            <FasoPosterTitle>{t('colis.fin_titre')}</FasoPosterTitle>
                            {lignes()}
                            <FasoPendingNotice lines={[t('delivery.done_next')]} />
                            <FasoPrimaryButton
                              label={t(relecture ? 'acts.sending' : 'delivered.fermer')}
                              disabled={relecture}
                              onPress={relire}
                            />
                          </>
                        ) : etatPorte === 'arrivee' ? (
                          /* Pack R33 « Arrivée chez la cliente » — Séra noted
                             the arrival and the proof; what comes next is said
                             before any act, and her code comes last. Turning
                             the page sends nothing. */
                          <>
                            <FasoFactCard title={t('remise.inspection_titre')} lines={[t('inspect.body'), t('remise.code_a_la_fin')]} />
                            <FasoNotice tone="info" lines={[t('remise.arrivee_confirmee')]} />
                            <FasoPrimaryButton label={t('remise.continuer_inspection')} onPress={() => setPorteLue(cleIntro)} />
                            {/* She is looking at the parcel now: her refusal
                                after the inspection is offered here as on
                                every inspection screen. */}
                            {PorteSoucis(true)}
                          </>
                        ) : etatPorte === 'prepaye' ? (
                          /* Pack R35 « Inspection · prépayé » — only when Séra's
                             course says the order is fully paid: nothing to
                             ask at the door, her refusal still hers. */
                          <>
                            <FasoFactCard title={t('remise.inspection_titre')} lines={[t('inspect.body'), t('remise.code_a_la_fin')]} />
                            <FasoNotice tone="ok" lines={[t('remise.rien_a_payer')]} />
                            <FasoPrimaryButton label={t('remise.continuer_remise')} onPress={() => setRemiseOuverte(cleIntro)} />
                            {PorteSoucis(true)}
                          </>
                        ) : liveAssignment.paymentMode === MODE_PORTE && !inspectionIsHeld(inspectionPhase) ? (
                          /**
                           * ═══ PORTE-CUSTODY part C — THE DOOR INSPECTION,
                           * BEFORE THE CODE (§6.3, pay-at-door ONLY) ═══
                           *
                           * The buyer opens and judges at the door; the rider
                           * records that she ACCEPTS — one primary action, on
                           * the ledger's answer, exactly like the road rungs
                           * before it. Only the held truth opens the code
                           * entry; a FULL_PREPAY course never renders this arm
                           * and walks byte-identically to before. The demo
                           * shell's door screen (`inspect.*`) already carries
                           * these words — same catalog keys, the WIRED road.
                           *
                           * There is NO payment screen after it on purpose:
                           * the code card's `door_payment_not_confirmed`
                           * waiting sentence IS the wait — custody stays the
                           * authority and the rider retries after the buyer
                           * pays (SE-I11: the rider can never assert payment).
                           */
                          /* Pack R36 « Inspection · paiement à la livraison »:
                             her accord is recorded first, and it says nothing
                             about payment — Séra hears that from the payment
                             provider alone. */
                          <>
                            <FasoFactCard title={t('remise.inspection_titre')} lines={[t('inspect.body'), t('remise.code_a_la_fin')]} />
                            <FasoNotice tone="info" lines={[t('remise.accord_avant')]} />
                            <FasoPrimaryButton
                              label={t(inspectionPhase.kind === 'working' ? 'acts.sending' : 'remise.enregistrer_accord')}
                              disabled={inspectionPhase.kind === 'working'}
                              onPress={sendDoorInspection}
                            />
                            {inspectionPhase.kind === 'answered' ? (
                              (() => {
                                const o = inspectionOutcome(inspectionPhase.answer);
                                return (
                                  <FasoNotice
                                    tone={o.tone === 'ok' ? 'ok' : o.tone === 'waiting' ? 'warn' : 'bad'}
                                    live
                                    // On a later passage « Un souci ? » below already says to
                                    // call Séra: one call line, never two.
                                    lines={[t(o.title), ...(o.hint === undefined || (ladderSpent && o.hint === 'acts.refused_hint') ? [] : [t(o.hint)])]}
                                  />
                                );
                              })()
                            ) : null}
                            {ArriveeAReprendre(inspectionPhase)}
                            {/* RETOUR-VIVANT-1 — the door's secondary road:
                                her valid refusal, or « Un souci ? ». */}
                            {PorteSoucis(true)}
                          </>
                        ) : etatPorte === 'attente' ? (
                          /* Pack R37 « Remise en attente » — Séra refused the
                             hand-over because the door payment is not
                             confirmed. Neutral words: no amount, no « payé »
                             (the rider's read carries neither). The one way
                             on presents her code again, from memory only,
                             as a fresh act Séra judges against the world as
                             it now stands. */
                          <>
                            <FasoNotice tone="warn" live lines={[t('remise.verifie_autorisation')]} />
                            {/* Pack 05: no amount reaches the rider's read, so it is said unknown. */}
                            <FasoFactCard title={t('remise.aucune_confirmee')} lines={[t('remise.montant_indisponible'), t('remise.capture_pas_preuve')]} />
                            <FasoBody>{t('remise.paie_page')}</FasoBody>
                            {/* The pack names this « Actualiser l'autorisation », but
                                no read of the payment exists: the press presents
                                her code again, which IS the hand-over once paid.
                                So it says what it does, and what follows. */}
                            <FasoBody>{t('remise.renvoi_enregistre')}</FasoBody>
                            <FasoPrimaryButton
                              label={t(dropPhase.kind === 'working' ? 'acts.sending' : 'remise.renvoyer_code')}
                              disabled={dropPhase.kind === 'working'}
                              onPress={() => {
                                if (dernierCode.current !== null) sendDrop(dernierCode.current);
                              }}
                            />
                            {dropPhase.kind === 'answered' && dropPhase.answer.kind !== 'refused' ? (
                              (() => {
                                const o = dropOutcome(dropPhase.answer);
                                return <FasoNotice tone="warn" live lines={[t(o.title), ...(o.hint === undefined ? [] : [t(o.hint)])]} />;
                              })()
                            ) : null}
                            {ArriveeAReprendre(inspectionPhase)}
                            {PorteSoucis(liveAssignment.paymentMode !== MODE_PORTE)}
                          </>
                        ) : (
                          <>
                            {/* Pack R39/R41/R42 — the code is the last step;
                                the screen's title says which of the three
                                this is, the field stays (a locked code is
                                re-typed once Séra unlocks it). */}
                            {/* Pack 09: her accord is recorded, and only the
                                payment provider can settle the rest — the
                                rider's read carries no payment fact. */}
                            {liveAssignment.paymentMode === MODE_PORTE && accordTenu && !paiementConfirme ? (
                              <FasoNotice tone="info" lines={[t('remise.accord_paiement')]} />
                            ) : null}
                            <FasoActCode
                              champ
                              chiffres
                              note={t('remise.soumise')}
                              strings={{
                                title: t('remise.code_label'),
                                hint: t('remise.code_aide'),
                                placeholder: t('remise.code_placeholder'),
                                action: t('remise.valider_code'),
                                working: t('acts.sending'),
                              }}
                              working={dropPhase.kind === 'working'}
                              outcome={
                                dropPhase.kind === 'answered'
                                  ? (() => {
                                      const o = dropOutcome(dropPhase.answer);
                                      // Same law as the door's accord above: one call line on a later passage.
                                      const hint = o.hint === undefined || (ladderSpent && o.hint === 'acts.refused_hint') ? undefined : t(o.hint);
                                      return { title: t(o.title), hint, tone: o.tone };
                                    })()
                                  : undefined
                              }
                              onSubmit={sendDrop}
                              // The keyboard rises the moment this is tapped;
                              // the card is the end of the scroll, so this puts
                              // the field and « Valider le code » back in
                              // the space the keyboard left.
                              onFocus={() => scrollRef.current?.scrollToEnd({ animated: true })}
                            />
                            {/* What custody answered to an inspection act sent
                                from here: her accord already noted (door mode),
                                or her refusal on a prepaid order that did not
                                land — said, with its way out. A recorded answer
                                has moved the screen already. */}
                            {inspectionPhase.kind === 'answered' && inspectionPhase.answer.kind !== 'recorded' ? (
                              (() => {
                                const o = inspectionOutcome(inspectionPhase.answer);
                                return (
                                  <>
                                    <FasoStatusChip
                                      tone={o.tone === 'ok' ? 'ok' : o.tone === 'waiting' ? 'warn' : 'bad'}
                                      label={t(o.title)}
                                    />
                                    {/* One call line on a later passage, as above. */}
                                    {o.hint === undefined || (ladderSpent && o.hint === 'acts.refused_hint') ? null : <FasoBody>{t(o.hint)}</FasoBody>}
                                  </>
                                );
                              })()
                            ) : null}
                            {ArriveeAReprendre(inspectionPhase)}
                            {/* RETOUR-VIVANT-1 — « Un souci ? » under the code
                                card: the ladder's door on every mode. Inside
                                an open window it is the window itself. A
                                prepaid order has no accord step before this
                                card, so her valid refusal is offered here. */}
                            {PorteSoucis(liveAssignment.paymentMode !== MODE_PORTE)}
                          </>
                        )}
                      </>
                    )
                  )}
                </>
              ) : coursePerdue ? (
                /* R15 « Course non disponible »: what happened to the course,
                   by its own fact, what to do with a parcel he may still
                   hold, what Séra places with him, then one way on — the
                   session read again, which also closes this. */
                <>
                  <FasoNotice tone="warn" live lines={[ligneIndispo, t('service.course_aide')]} />
                  <FasoFactCard title={t('service.garde_titre')} lines={lignesGarde} />
                  <FasoPrimaryButton
                    label={t(relecture ? 'acts.sending' : 'service.actualiser')}
                    disabled={relecture}
                    onPress={() => relireAvec(() => setFermerApresLecture(true))}
                  />
                </>
              ) : (
                /* R12 — on line, waiting: the server's « en ligne », the
                   custody read as Séra gave it, « Actualiser » first and the
                   end of the day as the deliberate outlined alternative. */
                <>
                  {onShiftFromSession(liveSession?.shift ?? null) === true ? (
                    <FasoNotice tone="ok" lines={[t('service.en_ligne_ok')]} />
                  ) : null}
                  {/* A package custody still places with him outlives its
                      course (SE3.1: a cancelled task can't leave custody
                      inventory) — said first, with the one next step. */}
                  {colisGardes > 0 ? (
                    /* Pack R58 « Colis sous garde sans course » — the parcel
                       first, then that no course carries it, then Séra's word
                       (founder, 9 Dec: never straight back to the seller). */
                    <>
                      <FasoCard>
                        <FasoBody>{t('service.colis_garde')}</FasoBody>
                        <FasoBody>{t('service.sans_course')}</FasoBody>
                      </FasoCard>
                      <FasoNotice tone="warn" lines={[t('service.colis_garde_aide'), t('service.pas_retour_seul')]} />
                    </>
                  ) : (
                    <>
                      {carteQuittee}
                      {/* Honest waiting — no illustration, never a fake count. */}
                      <FasoFactCard title={t('service.prochaine')} lines={lignesGarde} />
                    </>
                  )}
                  {/* The clock re-asks every 20 s; the button is for the rider
                      who was just TOLD a course is coming and wants it NOW. */}
                  <FasoPrimaryButton
                    label={t(relecture ? 'acts.sending' : 'service.actualiser')}
                    disabled={relecture}
                    onPress={relire}
                  />
                  {onShiftFromSession(liveSession?.shift ?? null) === true && colisGardes > 0 && finDeServiceAutorisee ? (
                    <FasoCard>
                      <FasoBody>{t('manifeste.fin_autorisee')}</FasoBody>
                    </FasoCard>
                  ) : null}
                  {onShiftFromSession(liveSession?.shift ?? null) === true && (colisGardes === 0 || finDeServiceAutorisee) ? (
                    /* Ending the day is offered only with nothing in hand, or
                       once the desk authorized it (SE3.2) — the registry
                       refuses a custody-holding end anyway; this keeps the
                       trap off the screen. It opens the confirmation (R60). */
                    <FasoSecondaryButton ref={boutonFin} label={t('shift.end_action')} onPress={() => setFinDemandee(true)} />
                  ) : null}
                </>
              )}
            </FpIn>
          ) : (
          <>
          {/* R1 « Service » — Faso Premium (planche l.55–94): the old skeleton
              retired. shiftOff = a white cert card + « Prendre mon service »;
              shiftPending = the honest fpBar pending (queued confers NOTHING — R1
              law); shiftOn = the warm accent « En service » card w/ a live pulse. */}
          {screen === 'service' && (
            <FpIn style={styles.stackGap}>
              {shift === 'off' && (
                <>
                  <FasoPosterTitle>{t('service.off_title')}</FasoPosterTitle>
                  <FasoBody>{t('service.off_body')}</FasoBody>
                  <FasoCard>
                    <View style={styles.certRow}>
                      <IconScelle size={T.body.size} color={FASO.accent} />
                      <FasoBody style={styles.certText}>{t('service.location_note')}</FasoBody>
                    </View>
                    <View style={styles.certRow}>
                      <FasoStatusChip tone="accent" label={t('service.certified')} />
                      <FasoBody style={styles.certText}>{t('service.certified_name')}</FasoBody>
                    </View>
                  </FasoCard>
                  <FasoPrimaryButton
                    label={shiftAction}
                    onPress={() => {
                      // No server in the sandbox: a start stays queued = PENDING —
                      // an offline shift-start confers NOTHING (R1 law).
                      setShift('pending');
                    }}
                  />
                </>
              )}
              {shift === 'pending' && (
                // Queued = pending, never done — never a fake « En service ».
                <FasoPendingNotice title={t('shift.pending_title')} lines={[t('service.pending_note')]} />
              )}
              {shift === 'on' && (
                <>
                  <FasoCard accent>
                    <View style={styles.onRow}>
                      <FpPulseDot color={FASO.okFg} />
                      <FasoPosterTitle>{t('shift.on')}</FasoPosterTitle>
                    </View>
                    <FasoBody>{t('service.on_note')}</FasoBody>
                  </FasoCard>
                  {arriving !== null && (
                    <FasoCourseCard
                      variant="proposed"
                      code={arriving.id.toUpperCase()}
                      status={{ label: t('courses.statut_proposee'), tone: 'accent' }}
                      deadline={`${t('courses.before')} ${proposalUntil}`}
                      title={arriving.locationLines[0]}
                      subtitle={`${arriving.locationLines[2]} · ${t('assignment.landmark_label')}`}
                      onPress={() => openCourse(arriving)}
                    />
                  )}
                  <FasoPrimaryButton label={t('courses.title')} onPress={() => go('courses')} />
                  <FasoSecondaryButton label={t('shift.end_action')} onPress={() => setShift('off')} />
                </>
              )}
              <FasoSecondaryButton label={t('offline.toggle')} onPress={() => net.set(offline ? 'online' : 'offline')} />
            </FpIn>
          )}

          {/* R2 « Mes courses » — Faso Premium (WO-FP-SERA proof view 2/3), TRUE
              planche anatomy (« Sera - Redesign » R2, lines 96–141): a Bricolage-800
              screen title over editorial CourseCards — the proposed course is the
              gold-glow card (left bar · CRS eyebrow · filled PROPOSÉE pill · « avant
              HH:MM » deadline), NOT a glyph-tile row. The custody semantics + the
              honest status vocabulary (statusKeyFor/toneFor) ride the states law. */}
          {screen === 'courses' && (
            <FpIn style={styles.listWrap}>
              <FasoScreenTitle>{t('courses.overline')}</FasoScreenTitle>
              {/* A MAP, not a FlatList — no nested scroll container; the whole
                  screen is the single scroll surface (full-bleed). */}
              {world.courses.length === 0 ? (
                <FasoEmptyState Icon={IconMoto} title={t('shell.no_task')} hint={t('courses.empty_hint')} />
              ) : (
                world.courses.map((item) => {
                  // The offer window (affectation, not yet acted, not closed) shows
                  // « Proposée » + the response deadline — the REAL ack/decline
                  // window; every other course shows its honest status + tone.
                  const proposed = item.step === 'affectation' && item.ack === 'none' && !item.closed;
                  return (
                    <FasoCourseCard
                      key={item.id}
                      variant={variantFor(item)}
                      code={item.id.toUpperCase()}
                      status={proposed ? { label: t('courses.statut_proposee'), tone: 'accent' } : { label: t(statusKeyFor(item)), tone: toneFor(item) }}
                      deadline={proposed ? `${t('courses.before')} ${proposalUntil}` : undefined}
                      lineage={item.attempt === 2 ? t('courses.lineage_2e') : undefined}
                      title={item.locationLines[0]}
                      subtitle={`${item.locationLines[2]} · ${item.name}`}
                      onPress={item.closed ? undefined : () => openCourse(item)}
                    />
                  );
                })
              )}
              <Text style={styles.listFoot}>{t('courses.one_guardian')}</Text>
            </FpIn>
          )}

          {/* R3 « Course proposée » + R4 « Le repère » (planche l.143–223) — the
              app's affectation screen carries both: the response deadline, the
              illustrated repère card (voice playable), then the ack/decline arms.
              Offline law + SERA-S4 connectivity semantics untouched. */}
          {screen === 'affectation' && (
            active === null ? (
              <FasoCard style={styles.flexCard}><FasoEmptyState Icon={IconMoto} title={t('shell.no_task')} /></FasoCard>
            ) : (
              <FpIn style={styles.stackGap}>
                <FasoOverline>{`${t('assignment.deadline')} ${proposalUntil}`}</FasoOverline>
                <FasoLandmarkCard
                  zone={active.locationLines[2]}
                  lines={active.locationLines}
                  repereLabel={t('assignment.landmark_label')}
                  indicationsLabel={t('repere.indications')}
                  illustrated
                  voice={voiceFor()}
                />
                <FasoRelaisRow {...relaisFor()} />
                <FasoQuoteRule>{t('repere.no_gps')}</FasoQuoteRule>
                {active.ack === 'decline_pending' ? (
                  /* The refusal went out WITHOUT the network: queued = PENDING, it
                     confers nothing — only a server-confirmed decline releases; the
                     window still runs. */
                  <FasoPendingNotice lines={[t('assignment.decline_pending')]} />
                ) : active.ack === 'ack_pending' ? (
                  <>
                    {/* Queued = PENDING; walking to the pickup is navigation. */}
                    <FasoPendingNotice lines={[t('assignment.ack_pending')]} />
                    <FasoPrimaryButton label={t('assignment.pickup_action')} onPress={() => walk((w) => beginPickup(w, active.id))} />
                    <FasoDangerButton
                      label={t('assignment.decline_action')}
                      onPress={() => {
                        // SERA-S4: the REAL connectivity decides queued-vs-sent —
                        // offline = decline_pending (confers nothing), online =
                        // server-confirmed decline. The retired constant lied here.
                        declineCourse(world, active.id, connectivity);
                        setWorld({ ...world });
                        toCourses();
                      }}
                    />
                  </>
                ) : (
                  <>
                    <FasoPrimaryButton
                      label={t('assignment.ack_action')}
                      onPress={() => {
                        acknowledgeCourse(world, active.id);
                        setWorld({ ...world });
                      }}
                    />
                    <FasoDangerButton
                      label={t('assignment.decline_action')}
                      onPress={() => {
                        declineCourse(world, active.id, connectivity);
                        setWorld({ ...world });
                        toCourses();
                      }}
                    />
                  </>
                )}
                <FasoGhostButton
                  label={t('assignment.expired_action')}
                  onPress={() => {
                    expireProposal(world, active.id);
                    setWorld({ ...world });
                    toCourses();
                  }}
                />
              </FpIn>
            )
          )}

          {/* The custody walk — every transition below goes through the demo
              store, which calls custody-flow.ts (the rule source) and throws
              on any out-of-order move. */}
          {/* R5 « Vérification » (planche l.225–253) — objective conformity only,
              never quality/authenticity. The checks fill green; the refusal arm is
              the screen's one DangerButton (the app models a single checkbox, not
              the planche's per-row bad-button). */}
          {screen === 'verify' && active !== null && (
            <FpIn style={styles.stackGap}>
              <FasoPosterTitle>{t('verify.title')}</FasoPosterTitle>
              <FasoBody>{t('verify.body')}</FasoBody>
              {/* ⚠ THE CHECK-UP IS ANSWERED AGAINST THESE (founder ruling
                  2026-08-09): the supplier's readiness photos come FIRST, then
                  the three questions that read them. The rider compares a
                  picture, not nine remembered fields. */}
              <PreuvePhotos />
              {RepereVoix()}
              <FasoCard>
                {/* Ecrans R5: the card leads with the colis identity — the order ref
                    chip + what's being verified — before the 7 checks. */}
                <View style={styles.verifyHead}>
                  <FasoStatusChip tone="muted" label={active.id.toUpperCase()} />
                  <FasoBody style={styles.verifyHeadName}>{active.name}</FasoBody>
                </View>
                {POLICY_CHECK_IDS.map((id) => (
                  <FasoCheckRow key={id} label={t(`check.${id}`)} checked={checks[id] === true} onPress={() => setChecks({ ...checks, [id]: !checks[id] })} />
                ))}
                {preuveUrls.length > 0 ? <FasoBody>{t('check.aide_photos')}</FasoBody> : null}
              </FasoCard>
              <FasoPrimaryButton
                label={t('verify.accept_action')}
                disabled={!allChecked}
                onPress={() => walk((w) => passVerification(w, active.id, checks))}
              />
              {/* The refusal arm is as dignified as acceptance — its own
                  polished danger style, never a shame path. */}
              <FasoDangerButton label={t('verify.refuse_action')} onPress={() => walk((w) => refusePickup(w, active.id))} />
            </FpIn>
          )}

          {/* R6 « Le refus digne » (planche l.256–291, r6Done) — money-register calm:
              what happened, what happens next; the course closes with dignity. */}
          {screen === 'refused' && (
            <FpIn style={styles.stackGap}>
              <FasoPosterTitle>{t('refuse.status')}</FasoPosterTitle>
              <FasoBody>{t('refuse.next')}</FasoBody>
              <FasoSecondaryButton label={t('nav.retour_courses')} onPress={toCourses} />
            </FpIn>
          )}

          {/* R7 « Le scellé » (planche l.293–334) — custody begins HERE, not a second
              before. Offline: the seal is queued = PENDING; the garde does not begin
              offline (seal.offline honesty verbatim). */}
          {screen === 'seal' && active !== null && (
            <FpIn style={styles.stackGap}>
              <FasoPosterTitle>{t('seal.title')}</FasoPosterTitle>
              <FasoBody>{t('seal.body')}</FasoBody>
              <FasoSealMark code={SEAL_ID} label={t('seal.single_use')} />
              {offline ? (
                <FasoPendingNotice lines={[t('seal.offline')]} />
              ) : (
                <FasoPrimaryButton label={t('seal.action')} onPress={() => walk((w) => registerSeal(w, active.id))} />
              )}
            </FpIn>
          )}

          {/* R8 « En route » — the proof-photo moment (SE-I06). The documentary
              frame with corner ticks (signature element 5); the capture lands
              evidence_pending INSTANTLY, then persists in the background. */}
          {screen === 'evidence' && active !== null && (
            <FpIn style={styles.stackGap}>
              <FasoPosterTitle>{t('evidence.title')}</FasoPosterTitle>
              <View style={styles.photoFrame}>
                <IconCamera size={T.display.size} color={FASO.accentSoft} />
                <FasoCornerTicks />
              </View>
              <FasoPrimaryButton
                label={t('evidence.action')}
                onPress={() => {
                  // SERA-S2 · SE-I06: mint the command_id ONCE at the gesture (the
                  // capture's identity), land evidence_pending INSTANTLY, then persist
                  // the capture to the outbox in the background — durable across a
                  // kill+reboot, flushed at-least-once with dedup on this id. The drop
                  // stays LOCKED until that flush returns the authoritative server ack;
                  // being online is not being acked.
                  const commandId = mintCommandId();
                  walk((w) => captureEvidence(w, active.id));
                  // SERA-S4 `.catch`: a background-persist failure routes to the
                  // banner surface; success refreshes the real backlog count.
                  void appendEvidence(outboxStore, commandId, {
                    courseId: active.id,
                    capturedAt: new Date().toISOString(),
                  }).then(refreshBacklog, () => setPersistFailed(true));
                }}
              />
            </FpIn>
          )}

          {screen === 'evidence_pending' && active !== null && (
            <FpIn style={styles.stackGap}>
              {/* SE-I06: capturing queued the photo = PENDING and the drop is
                  LOCKED. The rider CANNOT unlock it — ONLY the authoritative
                  server ack (the outbox flush outcome) advances this screen. Being
                  online is not being acked; offline shows only the wait. The
                  sandbox constant stands in for the live flush outcome at assembly. */}
              {!offline && SANDBOX_EVIDENCE_ACK === 'applied' ? (
                <>
                  <FasoPosterTitle>{t('evidence.confirmed_status')}</FasoPosterTitle>
                  <FasoPrimaryButton
                    label={t('evidence.continue_action')}
                    onPress={() => {
                      // R8: the ack is the custody move — the store advances the
                      // course to the door (custody target UNCHANGED). We do NOT
                      // walk() straight there: the rider steps through « En route »
                      // (a display waypoint) first, then taps « Je suis à la porte ».
                      applyEvidenceServerAck(world, active.id, SANDBOX_EVIDENCE_ACK);
                      setWorld({ ...world });
                      go('en_route');
                    }}
                  />
                </>
              ) : (
                <>
                  <FasoPendingNotice lines={[t('evidence.pending')]} />
                  <FasoSecondaryButton label={t('nav.retour_courses')} onPress={toCourses} />
                </>
              )}
            </FpIn>
          )}

          {/* R8 « En route » (planche HANDOFF §4 R8) — a DISPLAY waypoint between
              the acked proof and the door: « un seul arrêt », the repère IS the
              navigation (Law #5 — no GPS point, no route model). No custody move
              here — the store already set the door; « Je suis à la porte » walks
              to the door_inspection the rule produced (custody target unchanged).
              RELAIS (masked call) is not wired — same as R4/affectation. */}
          {screen === 'en_route' && active !== null && (
            <FpIn style={styles.stackGap}>
              <FasoPosterTitle>{t('enroute.title')}</FasoPosterTitle>
              <FasoLandmarkCard
                zone={active.locationLines[2]}
                lines={active.locationLines}
                repereLabel={t('assignment.landmark_label')}
                indicationsLabel={t('repere.indications')}
              />
              <FasoRelaisRow {...relaisFor()} />
              <FasoQuoteRule>{t('repere.no_gps')}</FasoQuoteRule>
              <FasoPrimaryButton label={t('enroute.arrived_action')} onPress={() => go('door_inspection')} />
            </FpIn>
          )}

          {/* R9 « À la porte » — door inspection. The buyer opens, verifies; the
              rider waits (2–4 min, noted, never imposed). The rider stands at the
              repère, never a street address. */}
          {screen === 'door_inspection' && active !== null && (
            <FpIn style={styles.stackGap}>
              <FasoPosterTitle>{t('inspect.title')}</FasoPosterTitle>
              <FasoBody>{t('inspect.body')}</FasoBody>
              {active.attempt === 2 && <FasoStatusChip tone="info" label={t('courses.lineage_2e')} />}
              {/* R9 `inspecting` — the live inspection chrono (display only; D20:
                  records nothing, enforces nothing). Sits above the door repère. */}
              <DoorChrono />
              <FasoLandmarkCard
                zone={active.locationLines[2]}
                lines={active.locationLines}
                repereLabel={t('assignment.landmark_label')}
                indicationsLabel={t('repere.indications')}
              />
              <FasoRelaisRow {...relaisFor()} />
              <FasoPrimaryButton label={t('inspect.accept_action')} onPress={() => walk((w) => acceptInspection(w, active.id))} />
              <FasoDangerButton label={t('problem.action')} onPress={() => walk((w) => reportProblem(w, active.id))} />
              <FasoGhostButton label={t('inspect.cantpay')} onPress={() => walk((w) => reportProblem(w, active.id))} />
            </FpIn>
          )}

          {screen === 'payment_wait' && active !== null && (
            <FpIn style={styles.stackGap}>
              {/* R9 « à la porte » — SE-I11: the rider CANNOT assert payment.
                  No button, no field, no gesture advances this screen; ONLY the
                  provider signal does. The waiting screen is UNSKIPPABLE. The
                  sandbox constant stands in for the live signal at assembly. */}
              {SANDBOX_DOOR_SIGNAL === 'confirmed' ? (
                <>
                  <FasoPosterTitle>{t('pay_ok.status')}</FasoPosterTitle>
                  <FasoBody>{t('pay_ok.body')}</FasoBody>
                  <FasoPrimaryButton
                    label={t('pay_ok.continue_action')}
                    onPress={() => walk((w) => applyProviderDoorSignal(w, active.id, SANDBOX_DOOR_SIGNAL))}
                  />
                </>
              ) : (
                <>
                  <FasoPosterTitle>{t('pay_wait.status')}</FasoPosterTitle>
                  <FasoPendingNotice lines={[t('pay_wait.hint'), t('pay_wait.operator')]} />
                </>
              )}
            </FpIn>
          )}

          {/* R10 « le code de remise » — Faso Premium (WO-FP-SERA proof view 3/3):
              the buyer's code is the LAST key. The gold-cursor cells + white keypad
              on the Séra paper; the honesty (drop.title/hint) renders verbatim. This
              entry exists ONLY here; the spine makes 'drop' reachable only after the
              provider-confirmed payment (custody semantics untouched). */}
          {screen === 'drop' && active !== null && (
            <FpIn style={styles.dropWrap}>
              {/* planche R10 codeEntry: the overline + honesty are CENTERED over the
                  gold-cursor cells + white keypad. drop.title/hint render verbatim. */}
              <FasoOverline center>{t('drop.title')}</FasoOverline>
              <FasoBody style={styles.dropHint}>{t('drop.hint')}</FasoBody>
              <FasoCodeCells value={codeStr} length={DROP_CODE_LEN} />
              <FasoKeypad
                onKey={(d) => setCodeStr((c) => (c.length < DROP_CODE_LEN ? c + d : c))}
                onBack={() => setCodeStr((c) => c.slice(0, -1))}
              />
              <FasoPrimaryButton
                label={t('drop.action')}
                disabled={codeStr.length !== DROP_CODE_LEN}
                onPress={() => walk((w) => validateDropCode(w, active.id))}
              />
              {/* WO-2.2 refusal ladder entry — as dignified as the purchase
                  path; it whispers, never shouts. */}
              <FasoGhostButton label={t('problem.action')} onPress={() => walk((w) => reportProblem(w, active.id))} />
            </FpIn>
          )}

          {/* R12 « L'échelle des échecs » (planche l.460–502) — no generic « échec »
              exists; a colis never has zero guardian. The family picker → retry /
              refused_final / reschedule; the drop code stays LAST, behind payment. */}
          {screen === 'refusal_reason' && active !== null && (
            <FpIn style={styles.stackGap}>
              <FasoPosterTitle>{t('reason.title')}</FasoPosterTitle>
              {FAILURE_REASON_IDS.map((id) => (
                <FasoGhostButton
                  key={id}
                  label={t(`reason.${id}`)}
                  onPress={() => {
                    // The ONE retry window (~15 min policy default; the live
                    // windowExpiresAt arrives with the service outcome at
                    // assembly — the display is honest either way).
                    const until = new Date(Date.now() + 15 * 60_000);
                    setWindowUntil(heureOuaga(until));
                    walk((w) => chooseFailureReason(w, active.id, id));
                  }}
                />
              ))}
            </FpIn>
          )}

          {screen === 'retry_window' && active !== null && (
            <FpIn style={styles.stackGap}>
              {/* R12 retry arm — the honest countdown window, shown never hidden. */}
              <FasoPosterTitle>{t('retry.status')}</FasoPosterTitle>
              <FasoStatusChip tone="warn" label={`${t('retry.until')} ${windowUntil}`} />
              <FasoPrimaryButton label={t('retry.retry_action')} onPress={() => walk((w) => retryDelivery(w, active.id))} />
              <FasoGhostButton label={t('retry.expired_action')} onPress={() => walk((w) => expireRetryWindow(w, active.id))} />
            </FpIn>
          )}

          {screen === 'refused_final' && active !== null && (
            <FpIn style={styles.stackGap}>
              {/* Buyer-fault refusal, register:money — calm, cause and
                  what-happens-next stated; no shame, no jargon. */}
              <FasoPosterTitle>{t('refused_final.status')}</FasoPosterTitle>
              <FasoBody>{t('refused_final.fee')}</FasoBody>
              <FasoBody>{t('refused_final.next')}</FasoBody>
              <FasoPrimaryButton label={t('refused_final.retour_action')} onPress={() => walk((w) => prepareReturn(w, active.id))} />
            </FpIn>
          )}

          {screen === 'reschedule_planned' && (
            <FpIn style={styles.stackGap}>
              {/* The non-escalating arm: honest absence / provider failure —
                  nothing is lost, the order stays whole; the 2e passage appears
                  on the course list with its lineage. */}
              <FasoPosterTitle>{t('reschedule.status')}</FasoPosterTitle>
              <FasoBody>{t('reschedule.next')}</FasoBody>
              <FasoStatusChip tone="info" label={t('reschedule.lineage')} />
              <FasoSecondaryButton label={t('nav.retour_courses')} onPress={toCourses} />
            </FpIn>
          )}

          {/* R13 « Le retour à deux clés » (planche l.504–541, SE6.2): the seller's
              key and the rider's key, both or neither. A single key REFUSES — the
              garde does not move on one hand (attemptReturnHandover is the pure gate). */}
          {screen === 'retour_colis' && active !== null && (
            <FpIn style={styles.stackGap}>
              <FasoPosterTitle>{t('retour.title')}</FasoPosterTitle>
              <FasoQuoteRule accent>{t('retour.custodian')}</FasoQuoteRule>
              <FasoOverline>{t('retour.two_keys')}</FasoOverline>
              <FasoCard>
                <View style={styles.keyRow}>
                  <View style={styles.keyLabel}>
                    <IconCle size={T.body.size} color={FASO.accentDeepAlt} />
                    <FasoBody style={styles.keyText}>{t('retour.key_seller')}</FasoBody>
                  </View>
                  {key1 ? (
                    <IconCoche size={T.title.size} color={FASO.okFg} />
                  ) : (
                    <FasoGhostButton label={t('retour.key_seller_action')} onPress={() => setKey1(true)} />
                  )}
                </View>
                <View style={styles.keyRow}>
                  <View style={styles.keyLabel}>
                    <IconCle size={T.body.size} color={FASO.accentDeepAlt} />
                    <FasoBody style={styles.keyText}>{t('retour.key_rider')}</FasoBody>
                  </View>
                  {key2 ? (
                    <IconCoche size={T.title.size} color={FASO.okFg} />
                  ) : (
                    <FasoGhostButton
                      label={t('retour.key_rider_action')}
                      onPress={() => {
                        // A single-key attempt REFUSES: both hands, or the custody
                        // does not move (attemptReturnHandover is the pure gate).
                        if (attemptReturnHandover({ seller: key1, rider: true }) === 'refused') {
                          setOneKeyMsg(true);
                          return;
                        }
                        setKey2(true);
                      }}
                    />
                  )}
                </View>
              </FasoCard>
              {oneKeyMsg && !key2 && (
                <View style={styles.refuseNote}>
                  <Text style={styles.refuseNoteText}>{t('retour.one_key_refused')}</Text>
                </View>
              )}
              <FasoPrimaryButton
                label={t('retour.action')}
                disabled={attemptReturnHandover({ seller: key1, rider: key2 }) === 'refused'}
                onPress={() => {
                  completeReturn(world, active.id);
                  setWorld({ ...world });
                  toCourses();
                }}
              />
            </FpIn>
          )}

          {/* R11 « Course validée » (planche l.442–458) — the proof is complete;
              Séra emits a SIGNAL, never money. A gold proof seal, the three-line
              proof, the no-money quote; the celebration overlays it on entry. */}
          {screen === 'delivered' && (
            <FpIn style={styles.stackGap}>
              <View style={styles.validHead}>
                <FasoProofSeal />
                <FasoPosterTitle>{t('delivered.status')}</FasoPosterTitle>
              </View>
              <FasoCard>
                <ProofLine label={t('delivered.proof_package')} />
                <ProofLine label={t('delivered.proof_seal')} />
                <ProofLine label={t('delivered.proof_code')} />
              </FasoCard>
              <FasoQuoteRule>{t('delivered.no_money')}</FasoQuoteRule>
              {/* ═══ THE COURSE CLOSES, AND HE IS BACK IN SERVICE ═══
                  Founder, 2026-08-12: « once delivery and everything is confirmé
                  … make it close nicely and return to the initial state waiting
                  for another order for rider's sera app. »

                  This was « Retour aux courses » — a SECONDARY button onto the
                  LIST, which left the finished course as one row among others
                  and made him navigate himself back to being available. The
                  proof above is unchanged and still his to read; what changed is
                  the way out. It is now the PRIMARY action, it says what it does
                  before he taps it, and it lands on `service` — the waiting
                  screen — because that is the state a rider who has just
                  delivered is actually in. */}
              <FasoBody style={styles.deliveredRetour}>{t('delivered.retour_service')}</FasoBody>
              <FasoPrimaryButton label={t('delivered.fermer')} onPress={enService} />
            </FpIn>
          )}
          </>
          )}
        </View>

        {/* The demo footer belongs to the demo world only — a wired build
            must not offer « Recommencer la démo » to a working rider. */}
        {!WIRED && <View style={styles.footer}>
          <Text style={styles.footerHint}>{t('demo.donnees')}</Text>
          <Pressable style={styles.resetAction} onPress={reset}>
            <Text style={styles.resetActionText}>{t('nav.recommencer')}</Text>
          </Pressable>
        </View>}
      </ScrollView>
      {/* R11 « Course validée » peak — a top-level full-screen overlay (outside the
          ScrollView) so the scrim covers the whole screen, never the scroll content.
          Rendered UNDER the SOS so the safety gesture stays reachable in the moment. */}
      {celebrate && screen === 'delivered' && sos === 'closed' && (
        <FasoCelebration label={t('delivered.next')} sublabel={t('delivered.proof_complete')} onDone={() => setCelebrate(false)} />
      )}

      {/* R4 courier dock (pack 02): the two destinations on the left where
          this world has them, SOS in its own right region on EVERY screen —
          one gesture, never a tab, never behind the content. Inside the
          keyboard-aware view: outside it, Android's keyboard sat on top of the
          dock, and of SOS with it, while he typed a code. */}
      <FasoCourierDock
        items={!WIRED && HUBS.includes(screen) ? [
          { key: 'service', label: t('nav.tab_service'), active: screen === 'service', onPress: () => setStack([START]) },
          { key: 'courses', label: t('nav.tab_courses'), active: screen === 'courses', onPress: () => toCourses() },
        ] : accesComplet && compteOuvert === null ? [
          // Pack R63: Service and Mes courses, once access is complete. A tab
          // switch sends nothing.
          { key: 'service', label: t('nav.tab_service'), active: !vueCourses, onPress: () => setOnglet('service') },
          { key: 'courses', label: t('nav.tab_mes_courses'), active: vueCourses, onPress: () => setOnglet('courses') },
        ] : undefined}
        // Pack R01–R08: before he may reach any destination, the left region
        // names where he is; SOS keeps its own region throughout. The account
        // sheet names itself there (pack R65).
        caption={
          WIRED && (signInState.kind !== 'signed_in' || ecranService === 'certif' || ecranService === 'notice')
            ? t('signin.dock')
            : compteOuvert !== null
              ? t('compte.titre')
              : undefined
        }
        sos={<SosButton label={t('sos.label')} nom={t('sos.ouvrir')} onOpen={openSos} ref={sosBouton} />}
        masque={sos !== 'closed'}
      />
      </KeyboardAvoidingView>
      </DessusTape.Provider>
      <SosSheet
        state={sos}
        strings={{
          brand: t('app.title'),
          lead: t('sos.lead'),
          aide: t('sos.aide_locale'),
          footer: t('sos.garde'),
          // Pack R69: opening this page sends nothing, and it says so.
          // An earlier alert still owed is said here, so a closed page never
          // hides it; a new alert stays possible.
          confirm: { title: t('sos.title'), notice: [t('sos.ouvrir_sans_envoi'), ...sosPrecedente] },
          hold: t('sos.hold'),
          holdAide: t('sos.hold_aide'),
          holding: t('sos.maintenez'),
          queued: WIRED ? sosEnAttente : { title: t('sos.queued'), notice: [t('sos.queued_hint')] },
          // The demo world keeps its stand-in words; a wired page says only
          // what Séra has (`sosEnvoi`). « Escalated » is unreachable on a wired
          // build today (the dispatch hours are a fixed in-hours value), and if
          // it ever is reached it says the same delivery fact, never « on
          // alerte le responsable » over a channel that is not bound.
          raised: WIRED ? sosEnvoi : { title: t('sos.raised'), notice: [t('sos.raised_hint')] },
          escalated: WIRED
            ? sosEnvoi
            : { title: t('sos.escalated'), notice: [t('sos.escalated_hint'), t('sos.transport_pending')] },
          acknowledged: { title: t('sos.acknowledged'), notice: [t('sos.acknowledged_hint')] },
          over: { title: t('sos.over'), notice: [t('sos.over_hint')] },
          previewAck: t('sos.preview_ack'),
          previewAckEscalated: t('sos.preview_ack_escalated'),
          safe: t('sos.safe'),
          close: t('sos.close'),
          retry: t('sos.reessayer'),
        }}
        onHoldStart={sosHoldStart}
        onHoldEnd={sosHoldEnd}
        onCancel={cancelSos}
        // R73: the same alert again, only while Séra has not taken it and the
        // phone can reach Séra.
        onRetry={WIRED && sosDelivered === 'owed' && connectivity === 'online' ? renvoyerSos : undefined}
        // A2: no dispatch stand-in exists on a wired build — see sosSandboxAck.
        {...(WIRED ? {} : { onSandboxAck: sosSandboxAck })}
        onSafe={sosSafe}
        onClose={sosClose}
        invocateur={sosBouton}
      />
    </SafeAreaView>
    </SafeAreaProvider>
  );
}

/**
 * Pack 02: a door page drawn with its own « Retour » lends it to Android Back
 * for as long as it is on screen. It draws nothing; the page's button and Back
 * do the same thing, and neither sends an act.
 */
function PageAvecRetour({ pile, retour }: { pile: { current: Array<{ retour: () => void }> }; retour: () => void }) {
  const entree = useRef({ retour });
  entree.current.retour = retour;
  useEffect(() => {
    const e = entree.current;
    pile.current = [...pile.current, e];
    return () => {
      pile.current = pile.current.filter((x) => x !== e);
    };
  }, [pile]);
  return null;
}

function ProofLine({ label }: { label: string }) {
  return (
    <View style={styles.proofRow}>
      <IconCoche size={T.body.size} color={FASO.okFg} />
      <Text style={styles.proofText}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: FASO.paper },
  // The full-bleed scroll surface (the whole screen). The courier dock sits
  // below it; the bottom pad keeps the last action clear of the edge.
  scroll: { flex: 1 },
  scrollContent: { paddingBottom: spacing.xxl * 3, flexGrow: 1 },
  // Pack layout: one column, never wider than its 480 dp on a big screen.
  content: {
    width: '100%',
    maxWidth: LAYOUT.contentMaxDp,
    alignSelf: 'center',
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    gap: spacing.md,
  },
  flexCard: { flex: 0 },
  stackGap: { gap: spacing.md, paddingTop: spacing.sm },
  /** COURSE-BRIEF — the supplier's readiness photo. The PHOTO is capped, never
   *  the screen (founder report 2026-08-08); every value is a token. */
  preuvePhoto: {
    width: '100%',
    maxWidth: touch.minTargetPx * 7,
    height: touch.minTargetPx * 4,
    borderRadius: radius.card,
    marginTop: spacing.sm,
    backgroundColor: FASO.paper,
  },
  listWrap: { gap: spacing.sm },
  dropWrap: { gap: spacing.lg, paddingHorizontal: spacing.md, paddingTop: spacing.xl },
  dropHint: { textAlign: 'center' },
  listContent: { gap: spacing.sm, paddingBottom: spacing.sm },
  listFoot: { color: FASO.sub, fontSize: T.caption.size, lineHeight: T.caption.size * T.caption.lh, textAlign: 'center', paddingVertical: spacing.md },
  checkList: { gap: spacing.sm },
  certRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  certText: { flex: 1 },
  // The notice's version line (pack R07): quieter than the notice itself.
  noticeVersion: { color: FASO.sub },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  onRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  onDot: { width: spacing.sm, height: spacing.sm, borderRadius: radius.pill, backgroundColor: FASO.okFg },
  photoFrame: {
    minHeight: spacing.xxl * 3,
    borderWidth: interaction.hairline.thin,
    borderColor: FASO.hairline,
    backgroundColor: FASO.tintCard,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.lg,
  },
  cornerTick: { position: 'absolute', width: interaction.cornerTick.sizePx, height: interaction.cornerTick.sizePx, borderColor: FASO.ink },
  tickTL: { top: spacing.sm, left: spacing.sm, borderTopWidth: interaction.cornerTick.strokePx, borderLeftWidth: interaction.cornerTick.strokePx },
  tickTR: { top: spacing.sm, right: spacing.sm, borderTopWidth: interaction.cornerTick.strokePx, borderRightWidth: interaction.cornerTick.strokePx },
  tickBL: { bottom: spacing.sm, left: spacing.sm, borderBottomWidth: interaction.cornerTick.strokePx, borderLeftWidth: interaction.cornerTick.strokePx },
  tickBR: { bottom: spacing.sm, right: spacing.sm, borderBottomWidth: interaction.cornerTick.strokePx, borderRightWidth: interaction.cornerTick.strokePx },
  linkRow: { alignItems: 'center', paddingVertical: spacing.sm, minHeight: touch.minTargetPx, justifyContent: 'center' },
  linkText: { color: FASO.accent, fontSize: T.label.size, lineHeight: T.label.size * T.label.lh, fontWeight: '800', letterSpacing: T.label.ls, textTransform: 'uppercase', textDecorationLine: 'underline' },
  keyRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: touch.minTargetPx },
  keyLabel: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  keyText: { flex: 1 },
  refuseNote: { borderRadius: spacing.lg, backgroundColor: FASO.dangerBg, padding: spacing.md },
  refuseNoteText: { color: FASO.dangerFg, fontSize: T.body.size, lineHeight: T.body.size * T.body.lh, fontWeight: '600' },
  validRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  validHead: { alignItems: 'center', gap: spacing.sm, paddingTop: spacing.md },
  // The sentence above the closing action, on the demo tree's LIGHT card. It
  // now carries only its deltas — `FasoBody` supplies the type scale and the
  // ink, which is the whole point of the kit component. Written first as a bare
  // `<Text>` with colour and spacing tokens but NO type token, so it fell to
  // RN's 14 dp default while `proofText` beside it read at 16; the comment then
  // claimed it was "on the same tokens as every other supporting line here",
  // which was the part that made it invisible. Named by the verifier.
  deliveredRetour: { textAlign: 'center', paddingHorizontal: spacing.md },
  verifyHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingBottom: spacing.sm, borderBottomWidth: interaction.hairline.thin, borderBottomColor: FASO.hairline },
  verifyHeadName: { flex: 1, fontWeight: '700' },
  proofList: { gap: spacing.sm },
  proofRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  // GARDE-LISIBLE (founder, 2026-08-14): `C.onInk` here was cream-on-white —
  // the dark-band text token with no dark band under it, 1.05:1. Card ink.
  proofText: { color: FASO.ink, fontSize: T.body.size, lineHeight: T.body.size * T.body.lh, flex: 1 },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    minHeight: touch.minTargetPx,
  },
  footerHint: { color: FASO.sub, fontSize: T.caption.size, lineHeight: T.caption.size * T.caption.lh },
  resetAction: { minHeight: touch.minTargetPx, justifyContent: 'center', paddingHorizontal: spacing.md },
  resetActionText: { color: FASO.sub, fontSize: T.caption.size, lineHeight: T.caption.size * T.caption.lh, fontWeight: '800', letterSpacing: T.label.ls, textTransform: 'uppercase' },
  previewBanner: {
    backgroundColor: FASO.warnBg,
    borderBottomWidth: interaction.hairline.thin,
    borderBottomColor: FASO.warnFg,
    paddingVertical: spacing.xs,
    alignItems: 'center',
  },
  // Pack 08: supporting text 14 sp at least, no capitals.
  previewBannerText: {
    color: FASO.warnFg,
    fontSize: TAILLE.appui,
    lineHeight: TAILLE.appui * 1.4,
    fontWeight: '700',
  },
});
