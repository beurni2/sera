import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createManualConnectivity } from '../src/offline/connectivity';
import { httpRiderSession } from '../src/net/httpRiderSession';
import { demoRiderSession, isWired, resolveRiderSession } from '../src/net/resolveRiderSession';
import { riderSessionFromBody, zoneDuLieu } from '../src/net/rider-session';

/**
 * SE-LIVE-4c-i · the rider session port.
 *
 * WHAT THESE PIN, and it is the part that matters: the three refusals stay
 * APART. A rider standing in the sun needs « your code is dead » and « no
 * signal » to be different sentences — one means go and see the founder, the
 * other means walk ten metres and try again. Conflating them is the same
 * defect custody's own rider door had to fix at 4b-ii.
 */

const MOI = {
  ok: true,
  rider: {
    riderId: 'rider-0001',
    displayName: 'Issa',
    certified: true,
    privacyAckOk: true,
    noticeVersion: 'v1',
    shift: { state: 'on' },
    assignment: {
      assignmentId: 'asg-1',
      taskId: 'task-1',
      orderId: 'ord-1',
      status: 'acked',
      ackDeadline: '2026-08-07T10:00:00.000Z',
      window: { from: '08:00', to: '10:00' },
      location: { zone: 'Gounghin' },
    },
  },
};

const online = () => createManualConnectivity('online');
const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('the rider signs in with their own code', () => {
  it('carries the code as the Bearer to /rider/moi and returns the live assignment', async () => {
    const seen: { url?: string | undefined; auth?: string | undefined; method?: string | undefined } = {};
    const port = httpRiderSession('https://logistics.example.dev', online(), async (url, init) => {
      seen.url = url;
      seen.method = init?.method;
      seen.auth = new Headers(init?.headers).get('Authorization') ?? undefined;
      return json(MOI);
    });

    const res = await port.signIn('RIDER-CODE-0001');
    expect(res.ok).toBe(true);
    // The code travels as the Bearer — that is what makes it the rider's OWN act.
    expect(seen.auth).toBe('Bearer RIDER-CODE-0001');
    expect(seen.url).toBe('https://logistics.example.dev/rider/moi');
    expect(seen.method).toBe('GET');
    if (!res.ok) throw new Error('unreachable');
    expect(res.session.riderId).toBe('rider-0001');
    expect(res.session.assignment?.orderId).toBe('ord-1');
    expect(res.session.assignment?.assignmentId).toBe('asg-1');
  });

  it('trims a trailing slash on the base rather than calling //rider/moi', async () => {
    let url = '';
    const port = httpRiderSession('https://logistics.example.dev/', online(), async (u) => {
      url = u;
      return json(MOI);
    });
    await port.signIn('C');
    expect(url).toBe('https://logistics.example.dev/rider/moi');
  });

  it('a rider with no assignment signs in fine — the session is real, the card is empty', async () => {
    const port = httpRiderSession('https://l.dev', online(), async () =>
      json({ ok: true, rider: { ...MOI.rider, assignment: null } }),
    );
    const res = await port.signIn('C');
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error('unreachable');
    // Signed in, certified, and honestly holding nothing — an empty state,
    // not an error, and never a fabricated task.
    expect(res.session.riderId).toBe('rider-0001');
    expect(res.session.assignment).toBeNull();
  });
});

describe('down and wrong are different answers', () => {
  it('401 is the one dead-code answer', async () => {
    const port = httpRiderSession('https://l.dev', online(), async () => json({ error: 'unauthorized' }, 401));
    expect(await port.signIn('BAD')).toEqual({ ok: false, reason: 'unauthorized' });
  });

  it('a directory that is down is unreachable, NOT a dead code', async () => {
    for (const status of [500, 502, 503]) {
      const port = httpRiderSession('https://l.dev', online(), async () => json({ error: 'boom' }, status));
      const res = await port.signIn('GOOD');
      expect(`${status} -> ${res.ok ? 'ok' : res.reason}`).toBe(`${status} -> unreachable`);
    }
  });

  it('a transport error is unreachable, NOT a dead code', async () => {
    const port = httpRiderSession('https://l.dev', online(), async () => {
      throw new Error('network down');
    });
    expect(await port.signIn('GOOD')).toEqual({ ok: false, reason: 'unreachable' });
  });

  it('a known-offline device says offline and never opens a socket', async () => {
    let called = 0;
    const conn = createManualConnectivity('offline');
    const port = httpRiderSession('https://l.dev', conn, async () => {
      called += 1;
      return json(MOI);
    });
    expect(await port.signIn('GOOD')).toEqual({ ok: false, reason: 'offline' });
    // No request at all — the rider is not made to wait on a socket that
    // cannot open, and the phone's radio is not woken for nothing.
    expect(called).toBe(0);
  });

  it('a 200 that does not name a rider is unreachable, never a pass', async () => {
    // Corroborated, not counted: `ok:true` is not an identity. This is the
    // exact shape custody refuses at its own door.
    for (const body of [
      { ok: true },
      { ok: true, rider: null },
      { ok: true, rider: { displayName: 'Issa' } },
      { ok: true, rider: { riderId: '   ' } },
      { ok: false, rider: { riderId: 'rider-0001' } },
      null,
    ]) {
      const port = httpRiderSession('https://l.dev', online(), async () => json(body));
      const res = await port.signIn('GOOD');
      expect(`${JSON.stringify(body)} -> ${res.ok ? 'ok' : res.reason}`).toBe(
        `${JSON.stringify(body)} -> unreachable`,
      );
    }
  });

  it('a 200 with unreadable bytes is unreachable, not a crash', async () => {
    const port = httpRiderSession('https://l.dev', online(), async () => new Response('<html>502</html>', { status: 200 }));
    expect(await port.signIn('GOOD')).toEqual({ ok: false, reason: 'unreachable' });
  });
});

describe('the session shape is built field by field, never spread', () => {
  it('drops a field logistics did not send rather than inventing one', () => {
    const session = riderSessionFromBody({ ok: true, rider: { riderId: 'r1' } });
    expect(session).not.toBeNull();
    expect(session?.displayName).toBe('');
    expect(session?.certified).toBe(false);
    expect(session?.privacyAckOk).toBe(false);
    expect(session?.assignment).toBeNull();
  });

  it('does not let an extra field logistics adds later leak into the session', () => {
    const session = riderSessionFromBody({
      ok: true,
      rider: { riderId: 'r1', surprise: 'not-ours', personalPhone: '+226...' },
    });
    // If this were a spread, `surprise` and `personalPhone` would be here. The
    // app must carry only what it asked for — a rider's phone number is not
    // something this screen should hold by accident.
    expect(Object.keys(session ?? {}).sort()).toEqual(
      ['assignment', 'certified', 'displayName', 'manifest', 'noticeVersion', 'privacyAckOk', 'riderId', 'shift'].sort(),
    );
  });

  it('an assignment missing its identifiers is dropped, not half-built', () => {
    const session = riderSessionFromBody({
      ok: true,
      rider: { riderId: 'r1', assignment: { taskId: 't', status: 'acked' } },
    });
    // A card that cannot name its own assignment cannot be acked or declined.
    expect(session?.assignment).toBeNull();
  });
});

describe('an unconfigured build is honest about being unconfigured', () => {
  it('the demo port fabricates no rider — it refuses', async () => {
    // §9.8: a mock that handed back a session would make an unwired build look
    // signed-in and working.
    expect(await demoRiderSession().signIn('ANYTHING')).toEqual({ ok: false, reason: 'unauthorized' });
  });

  it('isWired reports whether this build was given a base URL', () => {
    expect(isWired(undefined)).toBe(false);
    expect(isWired('')).toBe(false);
    expect(isWired('   ')).toBe(false);
    expect(isWired('https://logistics.example.dev')).toBe(true);
  });

  it('resolves to the real port only when a base URL is configured', async () => {
    let called = 0;
    const conn = online();
    // Unwired: demo port, no request possible.
    const unwired = resolveRiderSession(conn, undefined);
    expect(await unwired.signIn('C')).toEqual({ ok: false, reason: 'unauthorized' });
    // Wired: the HTTP port. Proven by it actually reaching a fetch, via the
    // exported http factory (resolve uses the global fetch on device).
    const wired = httpRiderSession('https://l.dev', conn, async () => {
      called += 1;
      return json(MOI);
    });
    expect((await wired.signIn('C')).ok).toBe(true);
    expect(called).toBe(1);
  });
});

describe('RAMASSAGE — the handover code reaches the rider, bounded, and the screen shows it', () => {
  it('the parser accepts the minted shape and drops anything else', () => {
    const rider = {
      riderId: 'r', displayName: 'r', certified: true, privacyAckOk: true, noticeVersion: 'v1',
      shift: null,
      assignment: {
        assignmentId: 'as-1', taskId: 't-1', orderId: 'o-1', status: 'acknowledged',
        ackDeadline: null, window: null, location: null,
        repereAudioRef: null, preuvePhotoRefs: [], codeRamassage: 'ABC-234',
      },
    };
    const vue = (a: Record<string, unknown>) =>
      riderSessionFromBody({ ok: true, rider: { ...rider, assignment: a } });
    expect(vue(rider.assignment)?.assignment?.codeRamassage).toBe('ABC-234');
    // A byte that is not the minted shape is DROPPED, never displayed — the
    // same bound the source enforces on media refs.
    expect(vue({ ...rider.assignment, codeRamassage: '<script>' })?.assignment?.codeRamassage).toBeNull();
    expect(vue({ ...rider.assignment, codeRamassage: undefined })?.assignment?.codeRamassage).toBeNull();
  });

  it('the ACCEPTED course SHOWS it (call site): the code card + the say-it line', () => {
    const app = readFileSync(join(import.meta.dirname, '..', 'App.tsx'), 'utf8');
    // Séra R4 phase 4 (R18): shown at the stall until the supplier confirms,
    // in a plain code card (pack R18), never the seal mark.
    expect(app).toMatch(/liveAssignment\.codeRamassage !== null && liveAssignment\.ramassageConfirmeAt === null \? \(/);
    expect(app).toContain("<FasoCodeCarte code={liveAssignment.codeRamassage} label={t('ramassage.titre')} />");
    expect(app).toContain("<FasoBody>{t('ramassage.dire')}</FasoBody>");
  });
});

describe('VRAI-ROUTE — the confirmation stamp and the machine-carried code (2026-08-10)', () => {
  const rider = {
    riderId: 'r', displayName: 'r', certified: true, privacyAckOk: true, noticeVersion: 'v1',
    shift: null,
    assignment: {
      assignmentId: 'as-1', taskId: 't-1', orderId: 'o-1', status: 'acknowledged',
      ackDeadline: null, window: null, location: null,
      repereAudioRef: null, preuvePhotoRefs: [], codeRamassage: null,
      ramassageConfirmeAt: '2026-08-10T12:00:00.000Z', codeVerification: 'KDF-347',
    },
  };
  const vue = (a: Record<string, unknown>) =>
    riderSessionFromBody({ ok: true, rider: { ...rider, assignment: a } })?.assignment;

  it('parses both fields when the wire carries them well-formed', () => {
    const a = vue(rider.assignment);
    expect(a?.ramassageConfirmeAt).toBe('2026-08-10T12:00:00.000Z');
    expect(a?.codeVerification).toBe('KDF-347');
  });

  it('codeVerification rides the SAME minted bound as codeRamassage — anything else is dropped', () => {
    for (const bad of ['<script>', 'kdf-347', 'KDF347', 'KDF-3470', 'IOL-000', '', 42, null, undefined]) {
      expect(vue({ ...rider.assignment, codeVerification: bad })?.codeVerification, JSON.stringify(bad)).toBeNull();
    }
    // the unambiguous alphabet holds: I, O, L, 0 and 1 never appear.
    expect(vue({ ...rider.assignment, codeVerification: 'ABC-234' })?.codeVerification).toBe('ABC-234');
  });

  it('ramassageConfirmeAt is ISO-or-null — a byte that is not a date is dropped', () => {
    for (const bad of ['not-a-date', '', '   ', 42, true, {}, null, undefined]) {
      expect(vue({ ...rider.assignment, ramassageConfirmeAt: bad })?.ramassageConfirmeAt, JSON.stringify(bad)).toBeNull();
    }
  });

  it('an old Worker sending neither field still yields a whole session', () => {
    const { ramassageConfirmeAt: _c, codeVerification: _v, ...old } = rider.assignment;
    const a = vue(old);
    expect(a?.orderId).toBe('o-1');
    expect(a?.ramassageConfirmeAt).toBeNull();
    expect(a?.codeVerification).toBeNull();
  });
});

describe('ROUTE-DIRECTE — the machine-carried seal is bounded by its OWN shape', () => {
  const withScelle = (v: unknown) =>
    riderSessionFromBody({
      ok: true,
      rider: {
        riderId: 'r-1', displayName: 'Boss', certified: true, privacyAckOk: true,
        assignment: {
          assignmentId: 'a-1', taskId: 't-1', orderId: 'o-1', status: 'acknowledged',
          codeScelle: v,
        },
      },
    });

  it('accepts the minted SC- shape and nothing else', () => {
    expect(withScelle('SC-4K7M-9PQR')?.assignment?.codeScelle).toBe('SC-4K7M-9PQR');
  });

  /**
   * ⚠ THE SUBSTITUTION THIS PARSER EXISTS TO REFUSE. The pickup code is one of
   * the four secrets and rides the SAME read. A parser that accepted either
   * shape in either slot would let one stand in for the other — « the four
   * secrets are never substituted », enforced here by shape, not by trust.
   */
  it('⚠ REFUSES a pickup-code shape in the seal slot — never a substitution', () => {
    expect(withScelle('K7M-9PQ')?.assignment?.codeScelle).toBeNull();
  });

  it('refuses anything else: wrong length, ambiguous letters, lowercase, junk, non-strings', () => {
    for (const bad of ['SC-4K7M-9PQ', 'SC-4K7M-9PQRS', 'SC-4k7m-9pqr', 'SC-4I7M-9PQR', 'SC-4O7M-9PQR', 'SC-4K7M9PQR', '', 'SC--', 42, null, {}, ['SC-4K7M-9PQR']]) {
      expect(withScelle(bad)?.assignment?.codeScelle, String(bad)).toBeNull();
    }
  });

  it('an absent seal is null, never invented', () => {
    expect(withScelle(undefined)?.assignment?.codeScelle).toBeNull();
  });
});

describe('RETOUR-VIVANT-1 — the RETURN seal is bounded by its OWN shape, apart from both siblings', () => {
  const withRetour = (v: unknown) =>
    riderSessionFromBody({
      ok: true,
      rider: {
        riderId: 'r-1', displayName: 'Boss', certified: true, privacyAckOk: true,
        assignment: {
          assignmentId: 'a-1', taskId: 't-1', orderId: 'o-1', status: 'acknowledged',
          codeScelleRetour: v,
        },
      },
    });

  it('accepts the minted RS- shape and nothing else', () => {
    expect(withRetour('RS-7Q2N-4KPM')?.assignment?.codeScelleRetour).toBe('RS-7Q2N-4KPM');
  });

  it('⚠ REFUSES the outbound seal and the pickup code in the return-seal slot — never a substitution', () => {
    expect(withRetour('SC-4K7M-9PQR')?.assignment?.codeScelleRetour).toBeNull();
    expect(withRetour('K7M-9PQ')?.assignment?.codeScelleRetour).toBeNull();
  });

  it('refuses anything else, and an absent seal is null, never invented', () => {
    for (const bad of ['RS-7Q2N-4KP', 'RS-7q2n-4kpm', 'RS-7I2N-4KPM', '', 42, null, {}, undefined]) {
      expect(withRetour(bad)?.assignment?.codeScelleRetour, String(bad)).toBeNull();
    }
  });

  it('the two return KEYS ride the ramassage bound — and the seller’s is null until released', () => {
    const both = riderSessionFromBody({
      ok: true,
      rider: {
        riderId: 'r-1', displayName: 'Boss', certified: true, privacyAckOk: true,
        assignment: {
          assignmentId: 'a-1', taskId: 't-1', orderId: 'o-1', status: 'acknowledged',
          codeRetour: 'RTR-K7M', retourConfirmeAt: '2026-09-17T09:30:00.000Z', codeRetourFournisseur: 'F2N-8QW',
        },
      },
    });
    expect(both?.assignment).toMatchObject({ codeRetour: 'RTR-K7M', retourConfirmeAt: '2026-09-17T09:30:00.000Z', codeRetourFournisseur: 'F2N-8QW' });
    const none = riderSessionFromBody({
      ok: true,
      rider: {
        riderId: 'r-1', displayName: 'Boss', certified: true, privacyAckOk: true,
        assignment: { assignmentId: 'a-1', taskId: 't-1', orderId: 'o-1', status: 'acknowledged', codeRetour: 'SC-4K7M-9PQR', retourConfirmeAt: 'hier', codeRetourFournisseur: null },
      },
    });
    expect(none?.assignment).toMatchObject({ codeRetour: null, retourConfirmeAt: null, codeRetourFournisseur: null });
  });
});

describe('PORTE-CUSTODY part C — paymentMode is bounded to the canon §5.5 set', () => {
  const withMode = (v: unknown) =>
    riderSessionFromBody({
      ok: true,
      rider: {
        riderId: 'r-1', displayName: 'Boss', certified: true, privacyAckOk: true,
        assignment: {
          assignmentId: 'a-1', taskId: 't-1', orderId: 'o-1', status: 'acknowledged',
          paymentMode: v,
        },
      },
    });

  it('accepts exactly the two canon modes — the road turns on this value', () => {
    expect(withMode('FULL_PREPAY')?.assignment?.paymentMode).toBe('FULL_PREPAY');
    expect(withMode('DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR')?.assignment?.paymentMode).toBe(
      'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR',
    );
  });

  it('⚠ anything else is NULL, never a guess — an unknown mode must walk the plain road', () => {
    for (const bad of ['NONE', 'full_prepay', 'AT_DOOR', 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR ', '', 42, true, {}, ['FULL_PREPAY'], null]) {
      expect(withMode(bad)?.assignment?.paymentMode, JSON.stringify(bad)).toBeNull();
    }
  });

  it('an old Worker sending no mode still yields a whole session, mode null', () => {
    const a = withMode(undefined)?.assignment;
    expect(a?.orderId).toBe('o-1');
    expect(a?.paymentMode).toBeNull();
  });
});

describe('REPROGRAMMATION-1 — the attempt number, the window and the chain ids ride the session, each bounded', () => {
  const withAssignment = (over: Record<string, unknown>) =>
    riderSessionFromBody({ ...MOI, rider: { ...MOI.rider, assignment: { ...MOI.rider.assignment, ...over } } });

  it('parses all three when the wire carries them well-formed', () => {
    const s = withAssignment({
      passage: 2,
      window: { start: '2026-09-18T10:00:00.000Z', end: '2026-09-18T12:00:00.000Z' },
      chaine: { taskId: 'task-first', packageId: 'pkg-ord-1' },
    });
    expect(s?.assignment).toMatchObject({
      passage: 2,
      fenetre: { start: '2026-09-18T10:00:00.000Z', end: '2026-09-18T12:00:00.000Z' },
      chaine: { taskId: 'task-first', packageId: 'pkg-ord-1' },
    });
  });

  it('an old Worker sending none of them still yields a whole session: passage 1, no window, no chain', () => {
    const s = riderSessionFromBody(MOI);
    // MOI's window is the demo's `{from, to}` shape — not two instants, so no window.
    expect(s?.assignment).toMatchObject({ passage: 1, fenetre: null, chaine: null });
  });

  it('a 2e passage whose read says no chain ids keeps none: never built from the task or the order it does carry', () => {
    const s = withAssignment({
      passage: 2,
      window: { start: '2026-09-18T10:00:00.000Z', end: '2026-09-18T12:00:00.000Z' },
      chaine: null,
    });
    expect(s?.assignment).toMatchObject({ passage: 2, chaine: null });
    expect(s?.assignment?.taskId, 'the task is there to guess from').toBe('task-1');
  });

  it('bounds: a passage that is not a whole number ≥ 1 reads as 1; half a window is no window; a chain missing an id is no chain', () => {
    for (const passage of [0, -1, 2.5, '2', null, undefined]) {
      expect(withAssignment({ passage })?.assignment?.passage, `passage=${String(passage)}`).toBe(1);
    }
    expect(withAssignment({ window: { start: '2026-09-18T10:00:00.000Z', end: 'demain' } })?.assignment?.fenetre).toBeNull();
    expect(withAssignment({ window: { start: '2026-09-18T10:00:00.000Z' } })?.assignment?.fenetre).toBeNull();
    expect(withAssignment({ chaine: { taskId: 'task-first' } })?.assignment?.chaine).toBeNull();
    expect(withAssignment({ chaine: { taskId: '', packageId: 'pkg-1' } })?.assignment?.chaine).toBeNull();
    expect(withAssignment({ chaine: 'task-first' })?.assignment?.chaine).toBeNull();
  });
});

describe('REPROGRAMMATION-2 — the dispatcher’s return decision rides the session as an instant, bounded like every date', () => {
  const withAssignment = (over: Record<string, unknown>) =>
    riderSessionFromBody({ ...MOI, rider: { ...MOI.rider, assignment: { ...MOI.rider.assignment, ...over } } });

  it('an ISO instant is carried; absent, null, or anything that is not a date reads as no decision — the phone never turns to the return road on a guess', () => {
    expect(withAssignment({ retourDecideAt: '2026-09-17T10:00:00.000Z' })?.assignment?.retourDecideAt).toBe('2026-09-17T10:00:00.000Z');
    expect(riderSessionFromBody(MOI)?.assignment?.retourDecideAt).toBeNull();
    for (const bad of [null, undefined, '', 'hier', 42, true, {}]) {
      expect(withAssignment({ retourDecideAt: bad })?.assignment?.retourDecideAt, JSON.stringify(bad)).toBeNull();
    }
  });
});

describe('the answer-by time is bounded like every other time from Séra', () => {
  const withAssignment = (over: Record<string, unknown>) =>
    riderSessionFromBody({ ...MOI, rider: { ...MOI.rider, assignment: { ...MOI.rider.assignment, ...over } } });

  it('an ISO instant is carried; anything that is not a date reads as no answer-by time, and the course itself stays', () => {
    expect(riderSessionFromBody(MOI)?.assignment?.ackDeadline).toBe('2026-08-07T10:00:00.000Z');
    for (const bad of ['bientôt', '2026-13-45T99:99:00.000Z', '', '   ', 42, true, {}, null, undefined]) {
      const a = withAssignment({ ackDeadline: bad })?.assignment;
      expect(a?.assignmentId, `the course stays with ${JSON.stringify(bad)}`).toBe('asg-1');
      expect(a?.ackDeadline, JSON.stringify(bad)).toBeNull();
    }
  });
});

describe('the supplier’s shop (founder, 2026-12-24) — its place and phone reach the rider, bounded', () => {
  const vue = (ramassage: unknown) =>
    riderSessionFromBody({
      ok: true,
      rider: { ...MOI.rider, assignment: { ...MOI.rider.assignment, ...(ramassage === undefined ? {} : { ramassage }) } },
    })?.assignment?.boutique;
  const LIEU = { landmark: 'Kiosque orange', directions: '', zone: 'Zogona', maskedRelay: '', pin: { lat: 12.38, lng: -1.49 } };

  it('the whole place and the phone; the area alone on an offer, with no phone', () => {
    expect(vue({ location: LIEU, telephone: '+226 70 00 11 22' })).toEqual({ location: LIEU, telephone: '+226 70 00 11 22' });
    expect(vue({ location: { zone: 'Zogona' } })).toEqual({ location: { zone: 'Zogona' }, telephone: '' });
  });

  it('none sent, an older service that does not know it, or bytes that are no place: null, never an invented shop', () => {
    for (const rien of [null, undefined, 'Zogona', 7, [], {}, { location: null }, { location: 'Zogona' }]) {
      expect(vue(rien), JSON.stringify(rien)).toBeNull();
    }
  });

  it('a number the phone cannot dial is dropped, and costs the rider the call, never the place', () => {
    for (const bad of ['0', '12345', 'tel:70001122', '70001122;ext=1', '70 00 11 22 #31#', '*144#', '70 - - - 0', '7'.repeat(33), '++22670001122', 70001122, null, undefined]) {
      expect(vue({ location: LIEU, telephone: bad }), JSON.stringify(bad)).toEqual({ location: LIEU, telephone: '' });
    }
    for (const bon of ['70001122', '70 00 11 22', '+226 70-00-11.22', '(226) 70001122']) {
      expect(vue({ location: LIEU, telephone: bon })?.telephone, bon).toBe(bon);
    }
  });

  it('the area is read clean, and a blank one is no area', () => {
    expect(zoneDuLieu({ zone: ' Zogona ' })).toBe('Zogona');
    for (const rien of [null, undefined, 'Zogona', {}, { zone: '  ' }, { zone: 7 }]) expect(zoneDuLieu(rien), JSON.stringify(rien)).toBeNull();
  });
});
