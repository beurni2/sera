import { describe, expect, it } from 'vitest';
import { createManualConnectivity } from '../src/offline/connectivity';
import { demoShiftActs, httpShiftActs, refusFromBody, refusServiceKey, shiftFromActBody, type ShiftActsPort } from '../src/net/shift-acts';
import { t } from '../src/i18n';

/**
 * COURSIER-EN-SERVICE — the port's pure readers. The full seam (the app's own
 * ports climbing SE1's ladder against the REAL Worker, judged by the board's
 * `assignable`) lives in `services/logistics-service/test/shift-acts.e2e.test.ts`;
 * what is pinned here is the vocabulary: every refusal resolves to a real
 * catalog sentence, and an unwired build mimes nothing.
 */

describe('every refusal the screen can show is a real catalog sentence', () => {
  it('maps each named refusal to a string the catalog actually carries', () => {
    for (const refus of [
      'not_certified', 'privacy_notice_not_acknowledged', 'already_on_shift',
      'not_on_shift', 'custody_would_be_orphaned', 'autre',
    ] as const) {
      const key = refusServiceKey(refus);
      expect(t(key), key).not.toBe(key);
    }
  });

  it('a refusal body is read by NAME, and an unknown name degrades to the generic — never a raw token', () => {
    expect(refusFromBody({ ok: false, reason: 'not_certified' })).toBe('not_certified');
    expect(refusFromBody({ ok: false, reason: 'something_new' })).toBe('autre');
    expect(refusFromBody(null)).toBe('autre');
  });
});

describe('the 200 body’s state is required, never assumed', () => {
  it('a well-formed act answer yields the registry’s own state', () => {
    expect(shiftFromActBody({ ok: true, state: { status: 'on_shift', startedAt: 'x', confirmedBy: 'server' } }))
      .toEqual({ status: 'on_shift', startedAt: 'x', confirmedBy: 'server' });
  });

  it('a 200 whose body cannot be read is NO state — corroborated, not counted', () => {
    for (const bad of [null, 'ok', { ok: true }, { ok: true, state: 'on' }, { ok: true, state: {} }, { ok: false, state: { status: 'on_shift' } }]) {
      expect(shiftFromActBody(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe('an unwired build mimes no service state', () => {
  it('every act answers unauthorized, mirroring demoRiderSession', async () => {
    const demo = demoShiftActs();
    expect(await demo.ackPrivacy('SR-AAAA-BBBB-CCCC')).toEqual({ ok: false, reason: 'unauthorized' });
    expect(await demo.startShift('SR-AAAA-BBBB-CCCC')).toEqual({ ok: false, reason: 'unauthorized' });
    expect(await demo.endShift('SR-AAAA-BBBB-CCCC')).toEqual({ ok: false, reason: 'unauthorized' });
  });
});

describe('an unwired build mimes no decline either', () => {
  it('« Je ne peux pas » answers unauthorized, like every other act', async () => {
    const demo = demoShiftActs();
    expect(typeof demo.refuserCourse, 'the shift-acts port carries no refuserCourse').toBe('function');
    expect(await demo.refuserCourse('SR-AAAA-BBBB-CCCC', 'as-1')).toEqual({ ok: false, reason: 'unauthorized' });
  });
});

/**
 * « JE NE PEUX PAS » — the decline goes to the door the Worker serves, on his
 * code, and only Séra's own 200 says it was received. Each answer the door
 * gives is read by its name; nothing that left the phone without an answer is
 * ever read as a decline, and a phone with no network sends nothing (a decline
 * queued offline would confer nothing — the service says so itself).
 */
describe('« Je ne peux pas » — the decline reaches the door, and its answer is read by name', () => {
  const CODE = 'SR-ABCD-EFGH-JKMN';
  const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  type Appel = { url: string; init: RequestInit | undefined };

  /** The port, asserted to CARRY the decline before anything is asked of it. */
  function porte(
    answer: (init: RequestInit | undefined) => Promise<Response>,
    net = createManualConnectivity('online'),
    timeoutMs?: number,
  ): { port: ShiftActsPort; appels: Appel[] } {
    const appels: Appel[] = [];
    const port = httpShiftActs('https://logistics.example.dev/', net, async (url, init) => {
      appels.push({ url, init });
      return answer(init);
    }, timeoutMs);
    expect(typeof port.refuserCourse, 'the shift-acts port carries no refuserCourse — « Je ne peux pas » reaches no door').toBe('function');
    return { port, appels };
  }

  it('posts his assignment to the decline door with his code as the Bearer, and Séra’s 200 is the one « received »', async () => {
    const { port, appels } = porte(async () =>
      json({ ok: true, pending: false, status: 'returned_to_queue', leaseReleased: true }),
    );
    expect(await port.refuserCourse(CODE, 'as-1')).toEqual({ ok: true });
    expect(appels).toHaveLength(1);
    expect(appels[0]!.url).toBe('https://logistics.example.dev/rider/assignment/decline');
    expect(appels[0]!.init?.method).toBe('POST');
    const headers = new Headers(appels[0]!.init?.headers);
    expect(headers.get('Authorization')).toBe(`Bearer ${CODE}`);
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(JSON.parse(String(appels[0]!.init?.body))).toEqual({ assignmentId: 'as-1' });
  });

  it('the door’s two refusals keep their names: 409 not_active, 404 unknown_assignment', async () => {
    const pasActive = porte(async () => json({ ok: false, reason: 'not_active', leaseReleased: false }, 409));
    expect(await pasActive.port.refuserCourse(CODE, 'as-1')).toEqual({ ok: false, reason: 'refused', refus: 'not_active' });
    const inconnue = porte(async () => json({ ok: false, reason: 'unknown_assignment' }, 404));
    expect(await inconnue.port.refuserCourse(CODE, 'as-1')).toEqual({ ok: false, reason: 'refused', refus: 'unknown_assignment' });
  });

  it('401 is the dead-code answer, never a refusal of the course', async () => {
    const { port } = porte(async () => json({ error: 'unauthorized' }, 401));
    expect(await port.refuserCourse(CODE, 'as-1')).toEqual({ ok: false, reason: 'unauthorized' });
  });

  it('the door’s recorded 400 (it could not read the answer) is unreachable: Séra reads the course again — never « refused », never « received »', async () => {
    const { port } = porte(async () => json({ ok: false, reason: 'malformed' }, 400));
    expect(await port.refuserCourse(CODE, 'as-1')).toEqual({ ok: false, reason: 'unreachable' });
  });

  it('a phone with no network sends nothing and says offline — the decline is never queued', async () => {
    const { port, appels } = porte(async () => json({ ok: true, pending: false, status: 'returned_to_queue', leaseReleased: true }), createManualConnectivity('offline'));
    expect(await port.refuserCourse(CODE, 'as-1')).toEqual({ ok: false, reason: 'offline' });
    expect(appels, 'nothing left a phone with no network').toHaveLength(0);
  });

  it('sent with no readable answer is unreachable — never « received », never « refused »', async () => {
    const coupe = porte(async () => {
      throw new TypeError('network request failed');
    });
    expect(await coupe.port.refuserCourse(CODE, 'as-1')).toEqual({ ok: false, reason: 'unreachable' });
    const plateforme = porte(async () => json({ ok: false }, 503));
    expect(await plateforme.port.refuserCourse(CODE, 'as-1')).toEqual({ ok: false, reason: 'unreachable' });
    const illisible = porte(async () => new Response('<html>', { status: 200 }));
    expect(await illisible.port.refuserCourse(CODE, 'as-1')).toEqual({ ok: false, reason: 'unreachable' });
    const sansOk = porte(async () => json({ ok: false }, 200));
    expect(await sansOk.port.refuserCourse(CODE, 'as-1')).toEqual({ ok: false, reason: 'unreachable' });
  });

  it('the request is bounded: a door that never answers is unreachable once the time is up', async () => {
    const { port } = porte(
      (init) =>
        new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
      createManualConnectivity('online'),
      20,
    );
    expect(await port.refuserCourse(CODE, 'as-1')).toEqual({ ok: false, reason: 'unreachable' });
  });
});
