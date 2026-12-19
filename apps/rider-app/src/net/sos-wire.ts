import type { OutboxEntry, FlushOutcome, OutboxSender } from '../offline/outbox';
import { SOS_RAISE_KIND, type SosRaiseIntent } from '../offline/sos';

/**
 * ═══ SE-LIVE-4d · THE SOS SENDER — the alert finally leaves the phone ═══
 *
 * FOUNDER ORDER (2026-08-07): « Build the SOS wire. »
 *
 * ⚠ WHAT THIS REPLACES. `App.tsx` flushed the outbox through
 * `sandboxReconnectSender` — `async () => 'applied'` — a function that says
 * every queued write succeeded without sending anything. For the SOS that was
 * not a placeholder, it was a **false safety promise**: the raise went to the
 * demo store, the backlog cleared, and the sheet said « Alerte envoyée. / On
 * cherche quelqu'un pour vous. » while nothing had left the handset.
 *
 * This sender posts the raise to `POST /rider/sos` on the logistics Worker,
 * Bearer = the rider's own personal code, and reports what the SERVER said.
 *
 * ═══ WHY THE SOS *DOES* RIDE THE OUTBOX (unlike the custody acts) ═══
 *
 * The custody acts are deliberately not queued, because they carry two of the
 * four secrets and the outbox writes its payload to the phone's disk
 * (`custody-acts.ts`). **An SOS carries no secret** — a rider id, a shift flag,
 * a course id, a timestamp. Queueing it is not only safe, it is the whole
 * point: a rider in trouble in a dead zone must have their alert delivered the
 * moment there is signal, without touching the phone again. That is exactly
 * what the durable outbox was built for, and the `command_id` minted once at
 * the gesture means the retries can never become two emergencies.
 *
 * ⚠ AND IT STILL DOES NOT RING A PHONE. The server RECEIVES and RECORDS; the
 * out-of-hours escalation channel is unbound (`safety.ts`
 * ESCALATION_TRANSPORT). What the app may honestly say after a successful send
 * is « Séra a reçu l'alerte » — never « someone is coming ».
 */

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

/** Bounded like every other request in this app — a raise that hangs is a
 *  raise that never arrives, and the rider would never know. */
const SOS_TIMEOUT_MS = 15_000;

/**
 * Why an alert is still on the phone after a try — the sheet says a different
 * sentence for each, and only `reseau` may say « when the network returns »:
 *   · `reseau`  — no real answer came back: no network, the request timed
 *     out, or Séra's server itself failed (5xx), so nobody can say whether
 *     the alert was written — the result is unknown, never « refused »;
 *   · `refusee` — Séra answered, but did not take it;
 *   · `plein`   — Séra's door for alerts with no name is full (`complet`).
 */
export type SosRefus = 'reseau' | 'refusee' | 'plein';

type Envoi =
  | { readonly kind: 'arrivee'; readonly duplicate: boolean }
  | { readonly kind: 'code_mort' }
  | { readonly kind: SosRefus };

/** One POST, bounded, read for what Séra actually said. */
async function poster(
  url: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
  fetchFn: FetchFn,
  timeoutMs: number,
): Promise<Envoi> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      signal: controller.signal,
      body: JSON.stringify(body),
    });
    const answer = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (res.status === 401) return { kind: 'code_mort' };
    if (res.status === 429 && answer?.['reason'] === 'complet') return { kind: 'plein' };
    // A failing server is not a refusal: it may have written the alert
    // before it fell. Pack R73 keeps « unknown » apart from « refused ».
    if (res.status >= 500) return { kind: 'reseau' };
    if (!res.ok || answer?.['ok'] !== true) return { kind: 'refusee' };
    // The server already had this alert: the raise is delivered, not
    // duplicated. Settling is correct — retrying forever would be the lie.
    return { kind: 'arrivee', duplicate: answer['duplicate'] === true };
  } catch {
    // Timed out or the socket died: still pending, still queued, still
    // shown in the backlog. Never « sent ».
    return { kind: 'reseau' };
  } finally {
    clearTimeout(timer);
  }
}

/** The rider door: Bearer = the rider's own code. */
function envoyerNomme(root: string, code: string, entry: OutboxEntry, fetchFn: FetchFn, timeoutMs: number): Promise<Envoi> {
  const intent = entry.payload as SosRaiseIntent;
  return poster(`${root}/rider/sos`, { Authorization: `Bearer ${code}` }, {
    // The outbox's PERSISTED id — minted once at the gesture, never
    // recomputed, so a retry finds the incident it already opened.
    command_id: entry.commandId,
    // `riderId` is sent as context only; the server takes the identity
    // from the CODE and ignores this, exactly as the custody door does.
    riderId: intent.riderId,
    hours: intent.hours,
    onShift: intent.onShift,
    activeCourseId: intent.activeCourseId,
    raisedAt: intent.raisedAt,
  }, fetchFn, timeoutMs);
}

/** The door for a phone with no code: no key, the phone's own id, and no
 *  claim about a rider, a shift or a course — nothing proves them. */
function envoyerSansNom(root: string, phoneId: string, entry: OutboxEntry, fetchFn: FetchFn, timeoutMs: number): Promise<Envoi> {
  const intent = entry.payload as SosRaiseIntent;
  return poster(`${root}/sos/inconnu`, {}, {
    command_id: entry.commandId,
    phoneId,
    hours: intent.hours,
    raisedAt: intent.raisedAt,
  }, fetchFn, timeoutMs);
}

const outcomeOf = (envoi: Envoi): FlushOutcome =>
  envoi.kind !== 'arrivee' ? 'collision-refused' : envoi.duplicate ? 'idempotentReplay' : 'applied';

/**
 * Build the outbox sender for SOS entries on the rider door.
 *
 * ⚠ IT ONLY CLAIMS SUCCESS ON A REAL 200. Anything else keeps the entry
 * PENDING (`collision-refused` is the outbox's keep-and-surface outcome), so
 * the backlog still shows the alert as undelivered and the next reconnect
 * tries again with the same `command_id`. An SOS is the last thing that may
 * ever be silently dropped.
 *
 * Entries of other kinds are left to the caller's existing handling — this
 * sender speaks only for `sos.raise`.
 */
export function httpSosSender(
  base: string,
  code: string,
  fetchFn: FetchFn = globalThis.fetch,
  timeoutMs: number = SOS_TIMEOUT_MS,
): (entry: OutboxEntry) => Promise<FlushOutcome> {
  const root = base.replace(/\/+$/, '');
  return async (entry: OutboxEntry): Promise<FlushOutcome> => {
    // Not ours. Keep it pending rather than reporting a success we did not
    // perform — the outbox never silently drops what it did not deliver.
    if (entry.kind !== SOS_RAISE_KIND) return 'collision-refused';
    return outcomeOf(await envoyerNomme(root, code, entry, fetchFn, timeoutMs));
  };
}

export interface SosSenderParts {
  readonly base: string;
  /** The rider's code while he is signed in; null when the app has none. */
  readonly code: string | null;
  /** The rider that code belongs to; null when the app has none. */
  readonly riderId: string | null;
  /** The phone's own id (`offline/phoneId.ts`). */
  readonly phoneId: () => Promise<string>;
  /** The rider door answered 401: this code is dead, sign him out. */
  readonly onUnauthorized: (code: string) => void;
  /** An alert is still on the phone after this try, and why. */
  readonly onRefus: (commandId: string, why: SosRefus) => void;
  readonly fetchFn?: FetchFn;
  readonly timeoutMs?: number;
}

/**
 * The app's SOS sender (founder ruling, 2026-11-30: « It leaves the phone with
 * no name »). Signed in, the alert goes through the rider door as before. With
 * no code in memory — a fresh phone, an app restart, or a code the rider door
 * just refused (401, which signs him out) — the SAME entry, with the SAME
 * `command_id`, goes to Séra's door for alerts with no name under the phone's
 * own id. Either way it settles only on Séra's 200.
 *
 * One phone, riders in turn: an alert goes through the rider door only under
 * the code of the rider who raised it. An alert raised by another rider of
 * this phone, or with no one signed in, leaves with no name — never under the
 * next rider's code, and never with a course that is not his.
 */
export function resolveSosSender(parts: SosSenderParts): OutboxSender {
  const root = parts.base.replace(/\/+$/, '');
  const fetchFn = parts.fetchFn ?? globalThis.fetch;
  const timeoutMs = parts.timeoutMs ?? SOS_TIMEOUT_MS;
  return async (entry: OutboxEntry): Promise<FlushOutcome> => {
    if (entry.kind !== SOS_RAISE_KIND) return 'collision-refused';
    let envoi: Envoi | null = null;
    const sonAlerte = parts.riderId !== null && parts.riderId !== '' && (entry.payload as SosRaiseIntent).riderId === parts.riderId;
    if (parts.code !== null && sonAlerte) {
      envoi = await envoyerNomme(root, parts.code, entry, fetchFn, timeoutMs);
      if (envoi.kind === 'code_mort') {
        parts.onUnauthorized(parts.code);
        envoi = null;
      }
    }
    if (envoi === null) {
      envoi = await envoyerSansNom(root, await parts.phoneId(), entry, fetchFn, timeoutMs);
    }
    if (envoi.kind !== 'arrivee') parts.onRefus(entry.commandId, envoi.kind === 'code_mort' ? 'refusee' : envoi.kind);
    return outcomeOf(envoi);
  };
}

/**
 * ⚠ `sosReachedSera` AND `canSendSos` LIVED HERE AND NOTHING CALLED THEM. They
 * were written to gate « Séra a reçu l'alerte » and were never wired, which is
 * the same failure as the capture port: a safety check that reads as present
 * and does not run. Delivery is now decided by the only thing that actually
 * knows — `stillPending(outbox, commandId)`: `flush` drops what the server
 * settled, so an entry gone from the queue is one that arrived, and one still
 * there is one still owed. Nothing infers delivery from « the request did not
 * throw ».
 */
