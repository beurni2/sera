/**
 * RENDU-RÉEL — the bodies Séra's two Workers really give at the rider's
 * doors, built in one place so every walk feeds its screens the same shapes.
 *
 * ⚠ THE SHAPE IS THE REAL DOOR'S, NOT THE WALK'S (Execution Contract §3). Each
 * builder writes every key the real door sends, and leaves a key null only
 * where the door was seen to send it null: the truth is the recording the
 * producers' own suites make (scripts/certifier-reponses.mjs), and the harness
 * judges every answer against it. A walk chooses the VALUES — which course,
 * which code, which reason — never which keys exist. A stand-in that dropped
 * a key the real door always sends would let a screen read a silence the real
 * door never gives.
 *
 * Read with the producers' own code beside it: logistics' `riderView` and
 * `deriveManifest` for `/rider/moi`, custody's answers for its acts, the
 * refusal ladder's outcome for the door.
 *
 * Its bound, like every double here: it says nothing about appearance.
 */

type Json = Record<string, unknown>;
export type Answer = { status: number; json: Json };

/** The notice version logistics answers on every read (`PRIVACY_NOTICE_VERSION`). */
export const NOTICE = 'privacy-notice.v2';
const DEBUT_SERVICE = '2026-08-10T07:00:00.000Z';

/** The relay number the real door carries on an accepted course: masked, never dialled from here. */
const RELAIS = '+226 •• •• •• 12';
/** The return seal minted beside the outbound one (`RS-XXXX-XXXX`). */
export const SCELLE_RETOUR = 'RS-7Q2N-4KPM';
const FENETRE = { start: '2026-08-10T09:00:00.000Z', end: '2026-08-10T12:00:00.000Z' };

export interface Lieu {
  readonly landmark?: string;
  readonly directions?: string;
  readonly zone?: string;
  readonly maskedRelay?: string;
  readonly pin?: { readonly lat: number; readonly lng: number };
}
export const LIEU: Lieu = { landmark: 'La pharmacie du marché', directions: 'Après le carrefour', zone: 'Gounghin, Ouagadougou' };

/** One course, as a walk names it. Everything it leaves out takes the value a plain first road has. */
export interface Course {
  readonly assignmentId: string;
  readonly taskId: string;
  readonly orderId: string;
  readonly status: string;
  readonly ackDeadline?: string | null;
  readonly window?: { readonly start: string; readonly end: string };
  readonly location?: Lieu;
  readonly repereAudioRef?: string | null;
  readonly preuvePhotoRefs?: readonly string[];
  readonly codeRamassage?: string | null;
  readonly ramassageConfirmeAt?: string | null;
  readonly codeVerification?: string | null;
  readonly paymentMode?: string | null;
  readonly codeScelle?: string | null;
  readonly codeScelleRetour?: string | null;
  readonly codeRetour?: string | null;
  readonly retourConfirmeAt?: string | null;
  readonly codeRetourFournisseur?: string | null;
  readonly passage?: number;
  readonly retourDecideAt?: string | null;
  /** The chain custody was opened with; `null` only where a walk names a course no chain was opened for. */
  readonly chaine?: { readonly taskId: string; readonly packageId: string } | null;
  /** The bag this course carries (logistics' `colisVue`), as the walk composes it. */
  readonly colis?: Json | null;
  /** The supplier's shop, as Boutik+ sent it with the course; none on a course composed without it. */
  readonly ramassage?: { readonly location: Lieu; readonly telephone: string } | null;
}

const lieuEntier = (l: Lieu): Json => ({
  landmark: l.landmark ?? '', directions: l.directions ?? '', zone: l.zone ?? '', maskedRelay: l.maskedRelay ?? RELAIS, ...(l.pin === undefined ? {} : { pin: l.pin }),
});

/**
 * `/rider/moi`'s assignment, every key of it. Her place follows the real
 * door's rule (`riderView`): the area alone on an offered course, the whole
 * place — with its masked relay — once he accepted.
 */
export function affectation(c: Course): Json {
  const lieu = c.location ?? LIEU;
  // `riderView`'s gates: the voice and the stall code once he accepted; the
  // check code and the seals once he accepted AND the supplier confirmed.
  const acceptee = c.status === 'acknowledged';
  const remis = acceptee && c.ramassageConfirmeAt != null;
  const scelle = remis ? (c.codeScelle ?? null) : null;
  return {
    assignmentId: c.assignmentId,
    taskId: c.taskId,
    orderId: c.orderId,
    status: c.status,
    // A fresh offer still has time to answer: its hour lies ahead of the walk's clock.
    ackDeadline: c.ackDeadline ?? '2099-08-10T08:05:00.000Z',
    window: c.window ?? FENETRE,
    location:
      c.status === 'acknowledged'
        ? lieuEntier(lieu)
        : { zone: lieu.zone ?? '' },
    // The shop's place, on the same rule as hers: its area alone before he accepts.
    ramassage: c.ramassage == null ? null : acceptee ? { location: lieuEntier(c.ramassage.location), telephone: c.ramassage.telephone } : { location: { zone: c.ramassage.location.zone ?? '' } },
    repereAudioRef: acceptee ? (c.repereAudioRef ?? null) : null,
    preuvePhotoRefs: [...(c.preuvePhotoRefs ?? [])],
    codeRamassage: acceptee ? (c.codeRamassage ?? null) : null,
    ramassageConfirmeAt: c.ramassageConfirmeAt ?? null,
    codeVerification: remis ? (c.codeVerification ?? null) : null,
    paymentMode: c.paymentMode ?? 'FULL_PREPAY',
    codeScelle: scelle,
    // The two seals are minted together and read off one record: a course
    // that carries the outbound seal carries the return one beside it.
    codeScelleRetour: !remis ? null : c.codeScelleRetour !== undefined ? c.codeScelleRetour : scelle ? SCELLE_RETOUR : null,
    codeRetour: c.codeRetour ?? null,
    retourConfirmeAt: c.retourConfirmeAt ?? null,
    codeRetourFournisseur: c.codeRetourFournisseur ?? null,
    passage: c.passage ?? 1,
    retourDecideAt: c.retourDecideAt ?? null,
    chaine: c.chaine === undefined ? { taskId: c.taskId, packageId: `pkg-${c.orderId}` } : c.chaine,
    colis: c.colis ?? null,
  };
}

/**
 * The rider's ONE manifest, as logistics derives it (`deriveManifest`): a
 * course not yet picked up walks « ramassage » then « livraison »; a package
 * the ledger places with him walks « livraison » or « retour » and rides the
 * inventory; no course and nothing carried is « closed ». A walk whose screen
 * turns on the manifest names the stop; every other walk reads the course as
 * custody has not yet placed it with him — the reading that moves no screen.
 */
export interface Manifeste {
  readonly etape?: 'ramassage' | 'livraison' | 'retour' | null;
  /** The package ids the ledger places with him. */
  readonly inventaire?: readonly string[];
}

/**
 * A bag's stop once its return is on the road (`deriveManifest`): the
 * buyer's door while any article he still holds is hers (`en_cours`), then
 * the road home for what is in the return bag (`en_retour`).
 */
export function etapeDuSac(etats: readonly string[]): Manifeste {
  if (etats.includes('en_cours')) return { etape: 'livraison' };
  if (etats.includes('en_retour')) return { etape: 'retour' };
  return {};
}

function manifeste(riderId: string, a: Json | null, m: Manifeste): Json {
  const inventaire = [...(m.inventaire ?? [])];
  const etape = m.etape === undefined ? (a === null ? null : 'ramassage') : m.etape;
  const stop = (kind: string): Json => ({
    stopId: `${kind}-${String(a?.['assignmentId'])}`,
    kind,
    assignmentId: a?.['assignmentId'],
    taskId: a?.['taskId'],
    orderId: a?.['orderId'],
  });
  const stops = a === null || etape === null ? [] : etape === 'ramassage' ? [stop('ramassage'), stop('livraison')] : [stop(etape)];
  const tenu = etape === 'livraison' || etape === 'retour';
  return {
    id: `man-${riderId}`,
    riderId,
    version: 1 + inventaire.length,
    orderedStops: stops.map((s) => s['stopId']),
    custodyInventory: inventaire,
    status: stops.length === 0 && inventaire.length === 0 ? 'closed' : 'active',
    stops,
    currentStop: stops[0] ?? null,
    custodyReadings:
      a === null
        ? []
        : [{ orderId: a['orderId'], reading: tenu ? 'coursier' : 'inconnue', asOf: tenu ? DEBUT_SERVICE : null }],
  };
}

export interface Moi {
  readonly riderId?: string;
  readonly displayName?: string;
  readonly certified?: boolean;
  readonly privacyAckOk?: boolean;
  readonly shift?: 'on_shift' | 'off_shift';
  /** A body from `affectation()`, or none. */
  readonly assignment: Json | null;
  readonly manifeste?: Manifeste;
  /** A manifest the walk derives itself from its own world, in logistics' shape — taken as it is. */
  readonly manifest?: Json;
  readonly finDeServiceAutorisee?: boolean;
}

/** `GET /rider/moi` — 200, the whole rider. */
export function moi(o: Moi): Answer {
  const riderId = o.riderId ?? 'rider-rendu';
  return {
    status: 200,
    json: {
      ok: true,
      rider: {
        riderId,
        displayName: o.displayName ?? 'Boss',
        certified: o.certified ?? true,
        privacyAckOk: o.privacyAckOk ?? true,
        noticeVersion: NOTICE,
        shift: (o.shift ?? 'on_shift') === 'on_shift' ? { status: 'on_shift', startedAt: DEBUT_SERVICE, confirmedBy: 'server' } : { status: 'off_shift' },
        manifest: o.manifest ?? manifeste(riderId, o.assignment, o.manifeste ?? {}),
        finDeServiceAutorisee: o.finDeServiceAutorisee ?? false,
        assignment: o.assignment,
      },
    },
  };
}

/** `POST /rider/assignment/ack` — 200. Logistics answers a repeated accept as the acceptance it repeats. */
export const accepte = (o: { duplicate?: boolean } = {}): Answer => ({
  status: 200,
  json: { ok: true, status: 'acknowledged', pending: false, anchored: true, ...(o.duplicate === true ? { duplicate: true } : {}) },
});

/** `POST /rider/assignment/decline` — 200: the book put the course back in the queue by his own
 *  answer (`decline`, server-confirmed: `assignment.declined.v1`, the rider its actor), and the
 *  lease went with it. */
export const declinee = (c: { assignmentId: string; taskId: string; orderId: string; riderId?: string }): Answer => {
  const riderId = c.riderId ?? 'rider-rendu';
  return {
    status: 200,
    json: {
      ok: true,
      pending: false,
      status: 'returned_to_queue',
      leaseReleased: true,
      event: {
        name: 'assignment.declined.v1',
        envelope: {
          command_id: `decline-${c.assignmentId}`,
          correlation_id: `corr-${c.orderId}`,
          aggregateVersion: 2,
          actor: `rider:${riderId}`,
          serverTime: '2026-08-10T10:00:00.000Z',
          version: '1',
        },
        payload: { delivery_task_id: c.taskId, order_id: c.orderId, assignment_id: c.assignmentId, rider_id: riderId, requeued: true },
      },
    },
  };
};

/** `POST /rider/custody/begin` — 200: custody names the rider and the chain it holds. */
export const scelle = (o: { riderId?: string; taskId: string; packageId: string; duplicate?: boolean }): Answer => ({
  status: 200,
  json: {
    ok: true,
    status: 'custody_with_courier',
    riderId: o.riderId ?? 'rider-rendu',
    chain: { task_id: o.taskId, package_id: o.packageId },
    ...(o.duplicate === true ? { duplicate: true } : {}),
  },
});

/** `POST /rider/transit/depart` and `/arrive` — 200, with the instant custody recorded. */
export const trajet = (status: 'departed' | 'arrived' | 'deja', at = '2026-08-10T10:30:00.000Z'): Answer => ({
  status: 200,
  json: { ok: true, status, at },
});

/** The refusal ladder's outcome, as custody's ladder writes it (`refusal-ladder.ts`). */
export interface Issue {
  readonly taskId: string;
  readonly orderId: string;
  readonly family: string;
  readonly reasonCode: string;
  readonly faultClass: string;
  readonly number: number;
  readonly at?: string | undefined;
  /** The one window's end — on the window's opening only. */
  readonly windowExpiresAt?: string;
}
export const issue = (i: Issue): Json => ({
  taskId: i.taskId,
  orderId: i.orderId,
  family: i.family,
  reasonCode: i.reasonCode,
  humanReasonRef: `reason.${i.reasonCode}`,
  faultClass: i.faultClass,
  attempt: {
    number: i.number,
    at: i.at ?? '2026-08-10T11:00:00.000Z',
    ...(i.windowExpiresAt === undefined ? {} : { windowExpiresAt: i.windowExpiresAt }),
  },
});

/** `POST /rider/door/refusal` — 200: the one window opened. */
export const fenetreOuverte = (i: Issue & { windowExpiresAt: string }, o: { duplicate?: boolean } = {}): Answer => ({
  status: 200,
  json: { ok: true, kind: 'window_opened', outcome: issue(i), ...(o.duplicate === true ? { duplicate: true } : {}) },
});

/** `POST /rider/door/expire` — 200: the window passed and the ladder moved on. Custody always says whether it repeats. */
export const fenetreExpiree = (i: Issue, o: { duplicate?: boolean } = {}): Answer => ({
  status: 200,
  json: { ok: true, kind: 'window_expired', duplicate: o.duplicate === true, outcome: issue({ taskId: i.taskId, orderId: i.orderId, family: i.family, reasonCode: i.reasonCode, faultClass: i.faultClass, number: i.number, ...(i.at === undefined ? {} : { at: i.at }) }) },
});

/** `POST /rider/sos` — 200: the incident logistics opened, as its book holds it. */
export const alerte = (o: { commandId: string; duplicate: boolean; riderId?: string; activeCourseId?: string | null }): Answer => ({
  status: 200,
  json: {
    ok: true,
    duplicate: o.duplicate,
    event: 'safety.sos_created.v1',
    incident: {
      commandId: o.commandId,
      state: 'open',
      riderId: o.riderId ?? 'rider-rendu',
      activeCourseId: o.activeCourseId ?? null,
      onShift: true,
      hours: 'in_hours',
      raisedAt: '2026-08-10T10:00:00.000Z',
      receivedAt: '2026-08-10T10:00:01.000Z',
      acknowledgedAt: null,
      acknowledgedBy: null,
    },
  },
});
