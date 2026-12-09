import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { custodyReelle, PRODUCE_KEY_REEL } from './custody-reelle';

/**
 * ═══ THE RIDER DOOR HAS A CEILING PER ADDRESS, ASKED BEFORE THE BOOK ═══
 *
 * Founder's card (2026-12-02, « Per address, twice a busy area »). Every
 * `/rider/*` knock reaches logistics' ONE book, where the personal code is
 * hashed and looked up. Cloudflare's Rate Limiting binding bounds how many
 * knocks one address makes in a minute, asked at the top of the rider door so
 * a knock past it costs the book nothing. A rider in danger is never told to
 * wait: the SOS doors stay outside it, and so do custody's machine door, the
 * producers', the founder's and the health door.
 *
 * The real bundle under Miniflare, with Miniflare's own limiter bound under
 * the declared name at a small ceiling; the real custody Worker behind the
 * book's `CUSTODY` binding, through a wire that only COUNTS. « The book never
 * saw the knock » is asked of the book itself: a rider's own record on the
 * founder's door, and the custody read every `/rider/moi` that reaches the
 * book makes for a rider with a live course.
 */

const OPS = 'test-ops-plafond';
const INTAKE = 'test-intake-plafond';
const VERIFY = 'test-verify-plafond';
const LIVREE = 'test-livree-plafond';
const SUPPLIER = 'supplier-plafond-1';
const T = '2026-12-02T09:00:00.000Z';
const LOC = { zone: 'Zogona, Ouagadougou', landmark: "À l'échangeur", directions: '', maskedRelay: '' };
const WIN = { start: T, end: '2026-12-02T16:00:00.000Z' };
const A = '203.0.113.51';
const B = '198.51.100.52';
const S = '192.0.2.53';
const TIMEOUT = 120_000;

type Json = Record<string, unknown>;

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose()));
  live = [];
});

/** Every call the book made to custody, by path. */
interface Fil { paths: string[] }

function spawn(opts: { plafond?: number } = {}): { mf: Miniflare; fil: Fil } {
  const fil: Fil = { paths: [] };
  const custody = custodyReelle(live);
  const mf = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'plafond-logistics-')),
    serviceBindings: {
      CUSTODY: (async (request: Request) => {
        fil.paths.push(new URL(request.url).pathname);
        return custody(request);
      }) as never,
    },
    bindings: {
      SERA_OPS_SECRET: OPS,
      SERA_INTAKE_SECRET: INTAKE,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_PRODUCE_SECRET: PRODUCE_KEY_REEL,
      SERA_COURSE_LIVREE_SECRET: LIVREE,
    },
    ...(opts.plafond !== undefined
      ? { ratelimits: { LIMITE_PORTE_LIVREUR: { namespace_id: '3002', simple: { limit: opts.plafond, period: 60 } } } }
      : {}),
  });
  live.push(mf);
  return { mf, fil };
}

async function appel(mf: Miniflare, method: string, path: string, auth: string | null, ip: string, body?: unknown): Promise<{ status: number; json: Json; headers: Headers }> {
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
    method,
    headers: {
      ...(auth === null ? {} : { Authorization: `Bearer ${auth}` }),
      'Content-Type': 'application/json',
      'CF-Connecting-IP': ip,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let json: Json = {};
  try { json = JSON.parse(text) as Json; } catch { json = { __brut: text.slice(0, 200) }; }
  return { status: res.status, json, headers: res.headers as unknown as Headers };
}

const ops = (mf: Miniflare, path: string, body?: unknown) => appel(mf, body === undefined ? 'GET' : 'POST', path, OPS, S, body);

/** A certified rider with a personal code, as the founder makes one (founder's door only). */
async function rider(mf: Miniflare, riderId: string): Promise<string> {
  await ops(mf, '/ops/riders', { riderId, displayName: riderId, phoneAlias: riderId });
  await ops(mf, '/ops/riders/certify', { riderId, certified: true });
  return (await ops(mf, '/ops/rider-code/mint', { riderId })).json['code'] as string;
}

/** The rider's own record on the founder's door, byte for byte. */
async function fiche(mf: Miniflare, riderId: string): Promise<string> {
  const riders = (await ops(mf, '/ops/riders')).json['riders'] as Json[];
  return JSON.stringify(riders.find((r) => r['riderId'] === riderId));
}

/** Miniflare's limiter counts in fixed minutes on the wall clock: start a counted run with room left. */
async function fenetreSure(): Promise<void> {
  const reste = 60_000 - (Date.now() % 60_000);
  if (reste < 25_000) await new Promise((r) => setTimeout(r, reste + 50));
}

const lecturesGardien = (fil: Fil) => fil.paths.filter((p) => p === '/produce/custodian').length;

describe('the rider door has a ceiling per address, asked before the book', () => {
  it('past the ceiling one address is answered 429 by name, with Retry-After 60, and the book never sees the knock; another address is served', async () => {
    const { mf, fil } = spawn({ plafond: 4 });
    // A rider with a live accepted course: each /rider/moi that reaches the
    // book reads custody's word on his parcel. Set up from address S.
    const O = 'ord-plafond-1';
    await appel(mf, 'POST', '/intake/funding', INTAKE, S, { orderId: O, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T });
    await appel(mf, 'POST', '/intake/readiness', INTAKE, S, { orderId: O, ready: true, asOf: T, supplierRef: SUPPLIER });
    const task = await ops(mf, '/ops/task', { command_id: 'pl-t', orderId: O, location: LOC, window: WIN });
    expect(task.status, JSON.stringify(task.json)).toBe(200);
    const code = await rider(mf, 'rider-plafond-course');
    expect((await appel(mf, 'POST', '/rider/ack-privacy', code, S)).status).toBe(200);
    expect((await appel(mf, 'POST', '/rider/shift/start', code, S)).status).toBe(200);
    const granted = await ops(mf, '/ops/assign', { command_id: 'pl-a', taskId: task.json['taskId'], riderId: 'rider-plafond-course' });
    const assignmentId = (granted.json['assignment'] as Json)['assignmentId'] as string;
    expect((await appel(mf, 'POST', '/rider/assignment/ack', code, S, { assignmentId })).status).toBe(200);
    // A second rider who has not yet read the privacy notice nor started a shift.
    const neuf = await rider(mf, 'rider-plafond-neuf');
    const ficheAvant = await fiche(mf, 'rider-plafond-neuf');

    await fenetreSure();
    for (let i = 1; i <= 4; i += 1) {
      const avant = lecturesGardien(fil);
      const r = await appel(mf, 'GET', '/rider/moi', code, A);
      expect(r.status, `knock ${i} reaches the book`).toBe(200);
      expect(lecturesGardien(fil), `knock ${i}: the book read custody`).toBeGreaterThan(avant);
    }
    const lu = lecturesGardien(fil);
    const trop = await appel(mf, 'GET', '/rider/moi', code, A);
    expect(trop.status).toBe(429);
    expect(trop.json).toEqual({ ok: false, reason: 'too_many_requests' });
    expect(trop.headers.get('retry-after')).toBe('60');
    // Every rider door, a write, an unknown path and a made-up code alike.
    expect((await appel(mf, 'POST', '/rider/ack-privacy', neuf, A)).status).toBe(429);
    expect((await appel(mf, 'POST', '/rider/shift/start', neuf, A)).status).toBe(429);
    expect((await appel(mf, 'POST', '/rider/assignment/ack', code, A, { assignmentId })).status).toBe(429);
    expect((await appel(mf, 'GET', '/rider/repere-audio', code, A)).status).toBe(429);
    expect((await appel(mf, 'GET', '/rider/nulle-part', code, A)).status).toBe(429);
    expect((await appel(mf, 'GET', '/rider/moi', 'CODE-INVENTE', A)).status).toBe(429);
    expect(lecturesGardien(fil), 'the book read nothing for a refused knock').toBe(lu);
    expect(await fiche(mf, 'rider-plafond-neuf'), 'the refused writes never reached the book').toBe(ficheAvant);

    // Another address has its own budget: its knocks reach the book.
    expect((await appel(mf, 'POST', '/rider/ack-privacy', neuf, B)).status).toBe(200);
    expect(await fiche(mf, 'rider-plafond-neuf')).not.toBe(ficheAvant);
    expect((await appel(mf, 'GET', '/rider/moi', code, B)).status).toBe(200);
    expect(lecturesGardien(fil)).toBeGreaterThan(lu);
  }, TIMEOUT);

  it('with no ceiling bound, the door stays open', async () => {
    const { mf } = spawn();
    const code = await rider(mf, 'rider-plafond-ouvert');
    for (let i = 1; i <= 10; i += 1) expect((await appel(mf, 'GET', '/rider/moi', code, A)).status, `knock ${i}`).toBe(200);
  }, TIMEOUT);

  it('an IPv6 caller counts by his first 48 bits: every /64 of one /48 shares one budget, another /48 has its own; an IPv4 address is still itself', async () => {
    const { mf } = spawn({ plafond: 4 });
    const code = await rider(mf, 'rider-plafond-48');
    await fenetreSure();
    // Four /64s of 2001:db8:aa::/48, one written the long way.
    for (const ip of ['2001:db8:aa:1::1', '2001:db8:aa:2::1', '2001:0DB8:00AA:00FF:1:2:3:4', '2001:db8:aa:3::9']) {
      expect((await appel(mf, 'GET', '/rider/moi', code, ip)).status, `${ip} within the /48's budget`).toBe(200);
    }
    const trop = await appel(mf, 'GET', '/rider/moi', code, '2001:db8:aa:4::1');
    expect(trop.status, 'a fifth /64 of the same /48 is past its budget').toBe(429);
    expect(trop.json).toEqual({ ok: false, reason: 'too_many_requests' });
    expect((await appel(mf, 'GET', '/rider/moi', code, '2001:db8:ab:1::1')).status, 'another /48 is served').toBe(200);

    for (let i = 1; i <= 4; i += 1) expect((await appel(mf, 'GET', '/rider/moi', code, '203.0.113.61')).status, `IPv4 knock ${i}`).toBe(200);
    expect((await appel(mf, 'GET', '/rider/moi', code, '203.0.113.61')).status, 'one IPv4 address past its budget').toBe(429);
    expect((await appel(mf, 'GET', '/rider/moi', code, '203.0.113.62')).status, 'the next IPv4 address is its own').toBe(200);
  }, TIMEOUT);

  it('from an address past the ceiling, a rider in danger is still heard, and custody\'s, the producers\', the founder\'s and the health doors still answer; every other rider door stays shut', async () => {
    const { mf } = spawn({ plafond: 1 });
    const code = await rider(mf, 'rider-plafond-sos');
    await fenetreSure();
    expect((await appel(mf, 'GET', '/rider/moi', code, A)).status).toBe(200);
    expect((await appel(mf, 'GET', '/rider/moi', code, A)).status, 'the address is past its ceiling').toBe(429);
    expect((await appel(mf, 'GET', '/rider/sos', code, A)).status, 'only the SOS act is outside the ceiling').toBe(429);

    const sos = await appel(mf, 'POST', '/rider/sos', code, A, { command_id: 'sos-plafond-1', hours: 'in_hours', raisedAt: T });
    expect(sos.status, JSON.stringify(sos.json)).toBe(200);
    const incidents = (await ops(mf, '/ops/sos')).json['incidents'] as Json[];
    expect(incidents.map((i) => [i['commandId'], i['riderId']]), 'the alert is in the SOS book').toContainEqual(['sos-plafond-1', 'rider-plafond-sos']);
    expect((await appel(mf, 'POST', '/sos/inconnu', null, A, { command_id: 'sos-plafond-2', phoneId: 'tel-plafond' })).status).toBe(200);
    expect((await appel(mf, 'GET', '/health', null, A)).status).toBe(200);
    expect((await appel(mf, 'GET', '/ops/board', OPS, A)).status).toBe(200);
    expect((await appel(mf, 'POST', '/verify/rider-code', VERIFY, A, { code })).json).toEqual({ ok: true, riderId: 'rider-plafond-sos' });
    expect((await appel(mf, 'POST', '/intake/funding', INTAKE, A, { orderId: 'ord-plafond-sos', status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T })).status).toBe(200);
    expect((await appel(mf, 'POST', '/produce/course-livree', LIVREE, A, {})).status, 'custody\'s machine door answers by itself').not.toBe(429);

    expect((await appel(mf, 'GET', '/rider/moi', code, A)).status, 'and the rider door is still shut for this address').toBe(429);
  }, TIMEOUT);
});
