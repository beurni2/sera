/**
 * ═══ SE-LIVE-4d · THE SOS BOOK — the wire the rider app never had ═══
 *
 * FOUNDER ORDER (2026-08-07): « Build the SOS wire. »
 *
 * ⚠ WHAT WAS WRONG. The rider app has had the SOS gesture since WO-6.3 — the
 * disc on every screen, the deliberate hold, the durable outbox entry — and
 * **no server anywhere received it**. A verifier found the consequence: on a
 * build a real rider signs into, the raise went to the app's demo store,
 * drained through a sandbox sender that always answers `applied`, and the
 * sheet said « Alerte envoyée. / On cherche quelqu'un pour vous. » Nothing
 * left the phone. That is the most dangerous kind of false statement this
 * product can make, and this file is the answer to it.
 *
 * IT LIVES IN LOGISTICS because logistics is the dispatch authority: it holds
 * the riders, the codes, the shifts and the assignments. An SOS is a dispatch
 * fact — « this rider, on this course, needs someone now » — and it must be
 * readable beside the board the dispatcher is already watching.
 *
 * ═══ THE HONESTY LAWS THIS BOOK KEEPS ═══
 *
 * 1. **AN ACK IS A HUMAN ACT, NEVER A TIMER.** Nothing in here acknowledges an
 *    incident on its own. `acknowledge` is reachable only through the
 *    founder's ops key, and it records WHO answered. The rider app's
 *    long-standing rule (« a queued SOS is unacknowledgeable ») becomes a
 *    server rule: an ack for an unknown incident is refused, not invented.
 * 2. **A RIDER CANNOT ACKNOWLEDGE THEIR OWN SOS.** The raise comes through the
 *    rider door; the ack comes only through the ops door. Two doors, two keys
 *    — the same separation custody draws between attesting and acting.
 * 3. **ONE PRESS IS ONE INCIDENT.** The app mints the `command_id` once, at
 *    the gesture, and the outbox replays it on every retry (`offline/sos.ts`).
 *    A repeat of that id REPLAYS the recorded answer instead of opening a
 *    second incident — a rider pressing twice in fear, or a phone retrying on
 *    a bad connection, must not fill the board with duplicates of one
 *    emergency.
 * 4. **OPEN UNTIL ANSWERED.** SE7.1: « persistent signal until ack. » An open
 *    incident stays open and readable; nothing ages it out, and there is no
 *    auto-close.
 * 5. **THE SERVER STAMPS THE CLOCK.** `raisedAt` from a phone is recorded as
 *    the rider's own claim (their clock may be hours off), but the ORDER of
 *    the board is the server's `receivedAt`. An emergency must not sort itself
 *    to the bottom because a handset's date is wrong.
 *
 * 6. **AN ALERT WITH NO NAME IS STILL AN ALERT.** Founder ruling (2026-11-30):
 *    « It leaves the phone with no name. One open alert per phone, at most 20
 *    unnamed open at once; past that the sheet says to call Séra. » A rider
 *    with no code in memory raises through `POST /sos/inconnu`: the incident
 *    carries `riderId: null` and `unnamed: true`, keyed by an id the phone
 *    minted for itself. While one is OPEN for a phone, that phone's next raise
 *    is answered as a replay of it; while twenty are OPEN, a new phone is
 *    refused by name (`complet`) and nothing is written. An acknowledged one
 *    counts toward neither. The phone id is kept for those two rules only and
 *    never leaves through the ops door (`opsView`).
 * 7. **THREE PER ADDRESS, AND A FALSE ALARM FREES ITS PLACE.** Founder choice
 *    (2026-12-08): the door needs no key, so one caller inventing phone ids
 *    could fill the twenty places alone. One caller address (the one
 *    Cloudflare names; IPv6 by its /48; every request with no address shares
 *    one count) holds at most three OPEN alerts with no name. Its count lives
 *    under its own key (`sos-adresse:v1:`), never `sos:`, so a release that
 *    does not know it never lists it; it is removed once nothing is open
 *    there. The founder may mark an open alert as a false alarm: it is closed
 *    as answered, by him, marked `fausseAlerte`, and its place is freed, as
 *    an answer frees it.
 *
 * ⚠ WHAT THIS STILL DOES NOT DO, stated so nobody reads it as more than it is:
 * it RECEIVES and it RECORDS. It does not ring a phone. Out-of-hours
 * escalation to the founder has no transport bound (`safety.ts`
 * ESCALATION_TRANSPORT = pending/null), so an incident raised at 03:00 sits on
 * the board until someone looks. Closing that is a founder decision about a
 * channel (SMS? call? push?), and until it is made the app must not claim
 * anyone was woken.
 */

/** Canonical, from the pinned `@platform/contracts` EVENT_NAMES — never
 *  invented here (`safety.ts` mirrors the same three in the app). */
export const SOS_EVENT_CREATED = 'safety.sos_created.v1';
export const SOS_EVENT_ACKNOWLEDGED = 'safety.sos_acknowledged.v1';

export type SosState = 'open' | 'acknowledged';
/** In dispatch hours a dispatcher answers; out of hours it is the founder.
 *  Recorded as the rider's context, never as a promise that either was
 *  reached. */
export type DispatchHours = 'in_hours' | 'out_of_hours';

export interface SosIncident {
  /** The app's minted `command_id` — the incident's stable identity across
   *  every retry. One press, one id, one incident. */
  readonly commandId: string;
  /** Null only on an alert raised with no code (`unnamed`). */
  readonly riderId: string | null;
  /** Present, and true, only on an alert raised with no code. */
  readonly unnamed?: true;
  /** The id the phone minted for itself — on unnamed alerts only, and never
   *  shown on the ops door. */
  readonly phoneId?: string;
  readonly hours: DispatchHours;
  readonly onShift: boolean;
  /** The course the rider was on, when there was one. */
  readonly activeCourseId: string | null;
  /** The rider's own clock, recorded as their claim. */
  readonly raisedAt: string;
  /** The SERVER's clock — what the board sorts and measures by. */
  readonly receivedAt: string;
  readonly state: SosState;
  /** Set only by a human through the ops door. */
  readonly acknowledgedAt: string | null;
  readonly acknowledgedBy: string | null;
  /** Present, and true, only on an alert the founder closed as a false alarm. */
  readonly fausseAlerte?: true;
}

export type RaiseOutcome =
  | { readonly ok: true; readonly incident: SosIncident; readonly duplicate: boolean }
  | { readonly ok: false; readonly reason: 'malformed' };

/** What the phone with no code is told: that it arrived, and nothing about any
 *  other alert. */
export type UnnamedRaiseOutcome =
  | { readonly ok: true; readonly duplicate: boolean }
  | { readonly ok: false; readonly reason: 'complet' };

export type AckOutcome =
  | { readonly ok: true; readonly incident: SosIncident; readonly duplicate: boolean }
  | { readonly ok: false; readonly reason: 'unknown_incident' };

const MAX_ID = 256;
const isId = (v: unknown): v is string =>
  typeof v === 'string' && v.trim() !== '' && v.trim().length <= MAX_ID;

/** What the rider's phone sends (mirrors `offline/sos.ts` `SosRaiseIntent`
 *  plus the outbox's `command_id`). Parsed field by field — never spread — so
 *  a field the app adds later cannot silently become a dispatch fact. */
export function raiseFromBody(body: unknown, receivedAt: string): SosIncident | null {
  if (body === null || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  if (!isId(b['command_id']) || !isId(b['riderId'])) return null;
  const hours = b['hours'] === 'out_of_hours' ? 'out_of_hours' : 'in_hours';
  const course = b['activeCourseId'];
  return {
    commandId: (b['command_id'] as string).trim(),
    riderId: (b['riderId'] as string).trim(),
    hours,
    onShift: b['onShift'] === true,
    activeCourseId: isId(course) ? (course as string).trim() : null,
    // A phone clock that is wrong (or absent) must not stop an emergency being
    // recorded — we fall back to the server's own instant rather than refuse.
    raisedAt: isId(b['raisedAt']) ? (b['raisedAt'] as string).trim() : receivedAt,
    receivedAt,
    state: 'open',
    acknowledgedAt: null,
    acknowledgedBy: null,
  };
}

/** Founder ruling (2026-11-30): at most twenty alerts with no name OPEN at once. */
export const UNNAMED_OPEN_CEILING = 20;
/** Founder choice (2026-12-08): at most three of them from one caller address. */
export const UNNAMED_OPEN_PER_ADDRESS = 3;

/** What a phone with no code sends. Parsed field by field with the rider
 *  door's bounds; the rider, shift and course it might claim are not read —
 *  no code proves them. */
export function unnamedFromBody(body: unknown, receivedAt: string): SosIncident | null {
  if (body === null || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  if (!isId(b['command_id']) || !isId(b['phoneId'])) return null;
  return {
    commandId: (b['command_id'] as string).trim(),
    riderId: null,
    unnamed: true,
    phoneId: (b['phoneId'] as string).trim(),
    hours: b['hours'] === 'out_of_hours' ? 'out_of_hours' : 'in_hours',
    onShift: false,
    activeCourseId: null,
    raisedAt: isId(b['raisedAt']) ? (b['raisedAt'] as string).trim() : receivedAt,
    receivedAt,
    state: 'open',
    acknowledgedAt: null,
    acknowledgedBy: null,
  };
}

/**
 * The durable book. Storage is injected so the Durable Object owns persistence
 * and this stays a pure, testable rule set — the same shape the rest of this
 * service uses.
 */
export interface SosStore {
  get(key: string): Promise<SosIncident | undefined>;
  put(key: string, value: SosIncident): Promise<void>;
  /** The whole book, answered or not. */
  list(): Promise<SosIncident[]>;
  /** The OPEN incidents only. */
  listOpen(): Promise<SosIncident[]>;
  /** The open alerts with no name, counted per caller address. */
  readonly adresses: {
    get(key: string): Promise<readonly string[] | undefined>;
    put(key: string, commandIds: readonly string[]): Promise<void>;
    delete(key: string): Promise<void>;
    list(): Promise<Map<string, readonly string[]>>;
  };
}

export const SOS_PREFIX = 'sos:';
export const sosKey = (commandId: string): string => `${SOS_PREFIX}${commandId}`;
/** Not under `SOS_PREFIX`: a release that does not know it never lists it as an incident. */
export const SOS_ADRESSE_PREFIX = 'sos-adresse:v1:';
export const sosAdresseKey = (adresse: string): string => `${SOS_ADRESSE_PREFIX}${adresse}`;

/**
 * Record a raise. FIRST-WINS on `command_id`: a repeat returns the incident
 * already recorded, marked `duplicate`, and changes nothing — a rider pressing
 * again, or the outbox retrying, must never open a second emergency or
 * overwrite the first one's timestamps.
 */
export async function raise(store: SosStore, incident: SosIncident): Promise<RaiseOutcome> {
  const existing = await store.get(sosKey(incident.commandId));
  if (existing !== undefined) return { ok: true, incident: existing, duplicate: true };
  await store.put(sosKey(incident.commandId), incident);
  return { ok: true, incident, duplicate: false };
}

/**
 * Record a raise from a phone with no code, under the founder's three limits.
 * The order matters: a phone whose alert is already open is told it arrived
 * even when the board is full, because it has; then three per address; then
 * twenty in all. `adresse` is the caller's key (`limite.ts`). An id kept at
 * the address whose alert is no longer open never counts.
 */
export async function raiseUnnamed(store: SosStore, incident: SosIncident, adresse: string): Promise<UnnamedRaiseOutcome> {
  if ((await store.get(sosKey(incident.commandId))) !== undefined) return { ok: true, duplicate: true };
  const open = (await store.listOpen()).filter((i) => i.unnamed === true);
  if (open.some((i) => i.phoneId === incident.phoneId)) return { ok: true, duplicate: true };
  const cle = sosAdresseKey(adresse);
  const ici = ((await store.adresses.get(cle)) ?? []).filter((id) => open.some((i) => i.commandId === id));
  if (ici.length >= UNNAMED_OPEN_PER_ADDRESS) return { ok: false, reason: 'complet' };
  if (open.length >= UNNAMED_OPEN_CEILING) return { ok: false, reason: 'complet' };
  await store.put(sosKey(incident.commandId), incident);
  await store.adresses.put(cle, [...ici, incident.commandId]);
  return { ok: true, duplicate: false };
}

/** The alert is no longer open: its place at its address is free, and an
 *  address with nothing open keeps no count. */
async function liberer(store: SosStore, commandId: string): Promise<void> {
  for (const [cle, ids] of await store.adresses.list()) {
    if (!ids.includes(commandId)) continue;
    const reste = ids.filter((id) => id !== commandId);
    if (reste.length === 0) await store.adresses.delete(cle);
    else await store.adresses.put(cle, reste);
  }
}

/** An incident as the ops door shows it: everything but the phone's own id. */
export function opsView(incident: SosIncident): Omit<SosIncident, 'phoneId'> {
  const { phoneId: _kept, ...shown } = incident;
  return shown;
}

/**
 * A human answered. Refuses an incident it has never seen — an ack is a
 * statement that someone is responding to a REAL alert, so it may not conjure
 * the alert it answers. Re-acking an already-acknowledged incident is absorbed
 * (the first responder keeps the record) rather than rewritten.
 */
export async function acknowledge(
  store: SosStore,
  commandId: string,
  by: string,
  at: string,
  /** The founder's « Fausse alerte »: the same close, marked. */
  fausseAlerte = false,
): Promise<AckOutcome> {
  const existing = await store.get(sosKey(commandId));
  if (existing === undefined) return { ok: false, reason: 'unknown_incident' };
  if (existing.state === 'acknowledged') return { ok: true, incident: existing, duplicate: true };
  // The phone's own id serves only the one-open-alert-per-phone rule, which
  // reads open alerts alone: an answered alert keeps who answered and when,
  // never the phone. Alerts answered before this rule lose it here too.
  const { phoneId: _oublie, ...sansTelephone } = existing;
  const acked: SosIncident = {
    ...sansTelephone,
    state: 'acknowledged',
    acknowledgedAt: at,
    acknowledgedBy: by,
    ...(fausseAlerte ? { fausseAlerte: true as const } : {}),
  };
  await store.put(sosKey(commandId), acked);
  if (existing.unnamed === true) await liberer(store, commandId);
  for (const ancien of await store.list()) {
    if (ancien.state !== 'acknowledged' || ancien.phoneId === undefined) continue;
    const { phoneId: _aussi, ...reste } = ancien;
    await store.put(sosKey(ancien.commandId), reste);
  }
  return { ok: true, incident: acked, duplicate: false };
}

/**
 * The board: OPEN incidents first (SE7.1 — persistent until ack), each list
 * ordered by the SERVER's clock, newest first. By default it is the open ones
 * alone — what the founder's console shows — so a read does not grow with
 * every alert ever answered. On asking (`tout`), the acknowledged ones follow
 * below: the drill has to be able to measure how long an ack took.
 */
export async function board(store: SosStore, tout = false): Promise<SosIncident[]> {
  const byReceivedDesc = (a: SosIncident, b: SosIncident): number =>
    a.receivedAt < b.receivedAt ? 1 : a.receivedAt > b.receivedAt ? -1 : 0;
  if (!tout) return [...(await store.listOpen())].sort(byReceivedDesc);
  const all = await store.list();
  return [
    ...all.filter((i) => i.state === 'open').sort(byReceivedDesc),
    ...all.filter((i) => i.state === 'acknowledged').sort(byReceivedDesc),
  ];
}

/** Seconds from receipt to ack — what the live drill measures against
 *  `SOS_ACK_SLA_POLICY.inHoursTargetSeconds`. Null while still open: an
 *  unanswered alert has no ack time, and reporting one would be a lie. */
export function ackSeconds(incident: SosIncident): number | null {
  if (incident.state !== 'acknowledged' || incident.acknowledgedAt === null) return null;
  const delta = (Date.parse(incident.acknowledgedAt) - Date.parse(incident.receivedAt)) / 1000;
  return Number.isFinite(delta) ? Math.max(0, Math.round(delta)) : null;
}
