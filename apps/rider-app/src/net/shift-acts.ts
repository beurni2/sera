import type { ConnectivityPort } from '../offline/connectivity';

/**
 * ═══ COURSIER-EN-SERVICE · the rider's THREE service acts, on the real
 * registry (founder report 2026-08-08) ═══
 *
 * ⚠ WHY THIS EXISTS. SE1's own sentence — « certified + on-shift +
 * server-confirmed before assignable » — and the spec's Travail tab —
 * « Commencer service » — were both live on the Worker (`/rider/ack-privacy`,
 * `/rider/shift/start`, `/rider/shift/end`, SE-LIVE-4b) and CALLED BY NOTHING.
 * A port that exists is not a port that is called: the founder registered a
 * real rider, opened the dispatch screen and hit « Aucun coursier libre »
 * forever, because no rider anywhere had a road to on-shift. This file is
 * that road.
 *
 * SAME DISCIPLINE AS `httpRiderSession` (this seam's elder): the code is the
 * Bearer and is CARRIED, never stored; the offline check runs first (SE-I06 —
 * the app never invents connectivity); every request is bounded; a 401 is the
 * one « your code is dead » answer; anything ambiguous reads as `unreachable`,
 * never as a pass and never as « your code is dead ».
 *
 * ⚠ THE SHIFT THE APP SHOWS AFTERWARDS IS THE SERVER'S OWN ANSWER. A 200 from
 * `/rider/shift/*` carries the registry's new `state` — the caller patches the
 * session with THAT, never with what it hoped. (`shiftFromActBody` parses it;
 * a 200 whose body cannot be read is `unreachable`, the corroborated-not-
 * counted law.) Queued-offline never arises on this wire: a command that
 * reached the Worker is server-confirmed by definition, and one that could not
 * be sent returns `offline`/`unreachable` and changes NOTHING on screen.
 */

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

const REQUEST_TIMEOUT_MS = 15_000;

async function fetchWithin(
  fetchFn: FetchFn,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The registry's own refusal names (`ShiftOutcome.reason`), passed through so
 *  the screen can answer each with its own sentence. Anything the server adds
 *  later degrades to the generic refusal, never to a raw token on screen. */
export type RefusService =
  | 'not_certified'
  | 'privacy_notice_not_acknowledged'
  | 'already_on_shift'
  | 'not_on_shift'
  | 'custody_would_be_orphaned'
  // MANIFESTE-1 — the door could not read the ledger: the shift stays on,
  // said by name (the action is « try again », the cause is not hidden).
  | 'custody_unverifiable'
  // A course still in hand (offered, or accepted and not picked up): the
  // shift stays on, and the rider is told what to do with it.
  | 'course_en_cours'
  | 'autre';

export type ActeServiceResult =
  /** The 200 body's OWN `state` — what the registry now holds, opaque like
   *  `RiderSession.shift` (only `onShiftFromSession` may read it). */
  | { readonly ok: true; readonly shift: unknown }
  | { readonly ok: false; readonly reason: 'unauthorized' | 'offline' | 'unreachable' }
  | { readonly ok: false; readonly reason: 'refused'; readonly refus: RefusService };

export type AckPrivacyResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'unauthorized' | 'offline' | 'unreachable' };

/** Accepting a course. `refused` carries the door's own names —
 *  `unknown_assignment` (404) and `not_active` (409: expired back to the
 *  queue, or already settled) — bounded like every refusal here. */
export type AccepterCourseResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'unauthorized' | 'offline' | 'unreachable' }
  | { readonly ok: false; readonly reason: 'refused'; readonly refus: 'unknown_assignment' | 'not_active' | 'autre' };

/** « Je ne peux pas ». `refused` is the door's own two names only —
 *  `not_active` (409: answered, expired back to the queue, or settled) and
 *  `unknown_assignment` (404: not his). Any other answer may hide a decline
 *  the book took, so it is `unreachable`, settled by the next read of his
 *  session — never read as a decline, never as a refusal. */
export type RefuserCourseResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'unauthorized' | 'offline' | 'unreachable' }
  | { readonly ok: false; readonly reason: 'refused'; readonly refus: 'unknown_assignment' | 'not_active' };

export interface ShiftActsPort {
  ackPrivacy(code: string): Promise<AckPrivacyResult>;
  startShift(code: string): Promise<ActeServiceResult>;
  endShift(code: string): Promise<ActeServiceResult>;
  /** SERA-FLOW (founder 2026-08-09): the rider TAPS TO ACCEPT — the
   *  `/rider/assignment/ack` route existed from SE-LIVE-4b and, like the
   *  shift routes before it, was called by NOTHING. */
  accepterCourse(code: string, assignmentId: string): Promise<AccepterCourseResult>;
  /** The founder (2026-12-21): « Add a quiet « Je ne peux pas » under
   *  « Accepter ». The course goes back in the queue at once. » Only Séra's
   *  200 says his answer was received, and it is never queued: the service
   *  itself holds that a decline queued offline confers nothing. */
  refuserCourse(code: string, assignmentId: string): Promise<RefuserCourseResult>;
}

/** The 200 body → the registry's new shift state, or null when the body is not
 *  the shape the route promises (`{ok:true, state:{status:…}}`). */
export function shiftFromActBody(body: unknown): unknown | null {
  if (body === null || typeof body !== 'object') return null;
  const root = body as Record<string, unknown>;
  if (root['ok'] !== true) return null;
  const state = root['state'];
  if (state === null || typeof state !== 'object') return null;
  if (typeof (state as Record<string, unknown>)['status'] !== 'string') return null;
  return state;
}

/** A refusal body → the registry's named reason, bounded to the names the
 *  screen has sentences for. */
export function refusFromBody(body: unknown): RefusService {
  if (body === null || typeof body !== 'object') return 'autre';
  const reason = (body as Record<string, unknown>)['reason'];
  const known: readonly RefusService[] = [
    'not_certified',
    'privacy_notice_not_acknowledged',
    'already_on_shift',
    'not_on_shift',
    'custody_would_be_orphaned',
    'custody_unverifiable',
    'course_en_cours',
  ];
  return known.includes(reason as RefusService) ? (reason as RefusService) : 'autre';
}

/** The catalog key for each refusal — words, never the server's enum. */
export function refusServiceKey(refus: RefusService): string {
  switch (refus) {
    case 'not_certified':
      return 'service.refus_certif';
    case 'privacy_notice_not_acknowledged':
      return 'service.refus_privacy';
    case 'already_on_shift':
    case 'not_on_shift':
      // Both mean « the screen was stale » — the caller refreshes the session
      // and the true state replaces the sentence almost at once.
      return 'service.refus_deja';
    case 'custody_would_be_orphaned':
      return 'service.refus_garde';
    case 'custody_unverifiable':
      return 'service.refus_garde_illisible';
    case 'course_en_cours':
      return 'service.refus_course';
    default:
      return 'service.act_failed';
  }
}

export function httpShiftActs(
  base: string,
  connectivity: ConnectivityPort,
  fetchFn: FetchFn = globalThis.fetch,
  timeoutMs: number = REQUEST_TIMEOUT_MS,
): ShiftActsPort {
  const root = base.replace(/\/+$/, '');

  async function post(code: string, path: string): Promise<Response | null | 'offline'> {
    if (connectivity.current() === 'offline') return 'offline';
    return fetchWithin(fetchFn, `${root}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${code}` },
    }, timeoutMs);
  }

  async function acte(code: string, path: string): Promise<ActeServiceResult> {
    const res = await post(code, path);
    if (res === 'offline') return { ok: false, reason: 'offline' };
    if (res === null) return { ok: false, reason: 'unreachable' };
    if (res.status === 401) return { ok: false, reason: 'unauthorized' };
    const body = (await res.json().catch(() => null)) as unknown;
    if (res.status === 200) {
      const shift = shiftFromActBody(body);
      return shift === null ? { ok: false, reason: 'unreachable' } : { ok: true, shift };
    }
    // 404/409 carry the registry's named reason; 5xx and the rest are the
    // directory failing, which is « try again », never a refusal invented —
    // except the ONE 503 the door names (custody could not be read: the shift
    // stays on, and the rider is told why, not just « no answer »).
    if (res.status === 404 || res.status === 409 || (res.status === 503 && refusFromBody(body) === 'custody_unverifiable')) {
      return { ok: false, reason: 'refused', refus: refusFromBody(body) };
    }
    return { ok: false, reason: 'unreachable' };
  }

  return {
    async ackPrivacy(code: string): Promise<AckPrivacyResult> {
      const res = await post(code, '/rider/ack-privacy');
      if (res === 'offline') return { ok: false, reason: 'offline' };
      if (res === null) return { ok: false, reason: 'unreachable' };
      if (res.status === 401) return { ok: false, reason: 'unauthorized' };
      if (res.status !== 200) return { ok: false, reason: 'unreachable' };
      const body = (await res.json().catch(() => null)) as unknown;
      const ok = body !== null && typeof body === 'object' && (body as Record<string, unknown>)['ok'] === true;
      return ok ? { ok: true } : { ok: false, reason: 'unreachable' };
    },
    startShift: (code) => acte(code, '/rider/shift/start'),
    endShift: (code) => acte(code, '/rider/shift/end'),
    async accepterCourse(code: string, assignmentId: string): Promise<AccepterCourseResult> {
      if (connectivity.current() === 'offline') return { ok: false, reason: 'offline' };
      const res = await fetchWithin(fetchFn, `${root}/rider/assignment/ack`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${code}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ assignmentId }),
      }, timeoutMs);
      if (res === null) return { ok: false, reason: 'unreachable' };
      if (res.status === 401) return { ok: false, reason: 'unauthorized' };
      const body = (await res.json().catch(() => null)) as unknown;
      if (res.status === 200) {
        const ok = body !== null && typeof body === 'object' && (body as Record<string, unknown>)['ok'] === true;
        return ok ? { ok: true } : { ok: false, reason: 'unreachable' };
      }
      if (res.status === 404 || res.status === 409) {
        const reason = body !== null && typeof body === 'object' ? (body as Record<string, unknown>)['reason'] : null;
        return {
          ok: false,
          reason: 'refused',
          refus: reason === 'unknown_assignment' || reason === 'not_active' ? reason : 'autre',
        };
      }
      return { ok: false, reason: 'unreachable' };
    },
    async refuserCourse(code: string, assignmentId: string): Promise<RefuserCourseResult> {
      if (connectivity.current() === 'offline') return { ok: false, reason: 'offline' };
      const res = await fetchWithin(fetchFn, `${root}/rider/assignment/decline`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${code}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ assignmentId }),
      }, timeoutMs);
      if (res === null) return { ok: false, reason: 'unreachable' };
      if (res.status === 401) return { ok: false, reason: 'unauthorized' };
      const body = (await res.json().catch(() => null)) as unknown;
      const champ = (nom: string): unknown =>
        body !== null && typeof body === 'object' ? (body as Record<string, unknown>)[nom] : undefined;
      if (res.status === 200 && champ('ok') === true) return { ok: true };
      if (res.status === 409 && champ('reason') === 'not_active') return { ok: false, reason: 'refused', refus: 'not_active' };
      if (res.status === 404 && champ('reason') === 'unknown_assignment') return { ok: false, reason: 'refused', refus: 'unknown_assignment' };
      return { ok: false, reason: 'unreachable' };
    },
  };
}

/** UNWIRED ⇒ every act answers `unauthorized`, mirroring `demoRiderSession`:
 *  a build with no Séra must never mime a service state. */
export function demoShiftActs(): ShiftActsPort {
  return {
    async ackPrivacy(): Promise<AckPrivacyResult> {
      return { ok: false, reason: 'unauthorized' };
    },
    async startShift(): Promise<ActeServiceResult> {
      return { ok: false, reason: 'unauthorized' };
    },
    async endShift(): Promise<ActeServiceResult> {
      return { ok: false, reason: 'unauthorized' };
    },
    async accepterCourse(): Promise<AccepterCourseResult> {
      return { ok: false, reason: 'unauthorized' };
    },
    async refuserCourse(): Promise<RefuserCourseResult> {
      return { ok: false, reason: 'unauthorized' };
    },
  };
}

export function resolveShiftActs(
  connectivity: ConnectivityPort,
  base: string | undefined = process.env.EXPO_PUBLIC_SERA_LOGISTICS_BASE,
): ShiftActsPort {
  const trimmed = typeof base === 'string' ? base.trim() : '';
  return trimmed === '' ? demoShiftActs() : httpShiftActs(trimmed, connectivity);
}
