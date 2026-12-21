import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * ═══ THE RIDER DOOR READS AT MOST 64 KiB — BEFORE LOGISTICS IS ASKED ═══
 *
 * A door act through `/rider/*` (every act but the two pickup acts) reads its
 * body before the door asks logistics who the code is and whether he holds
 * this order's course. That read has logistics' own front-door bound, 64 KiB:
 *
 *   · a declared length over 64 KiB is refused at once, the body unread;
 *   · a body with no declared length is read only up to 64 KiB;
 *   · a body of exactly 64 KiB is read in full, and judged on its code.
 *
 * The refusal is `413 { ok: false, reason: 'body_too_large' }`, and logistics
 * is never asked: the stand-in below counts every question it is put.
 *
 * ═══ THE LOGISTICS STAND-IN'S BOUNDS (Execution Contract §3) ═══
 * It answers `/verify/rider-code` as `porte-banc.ts`'s does — one code opens
 * it, the course accepted when an order is named — and counts the questions.
 * It proves how many times the door asked logistics; it says nothing about
 * logistics' own judgement of a code, its timing or its failures.
 */

const OPS = 'test-ops-secret-corps-borne';
const VERIFY_KEY = 'test-rider-verify-corps-borne';
const RIDER = 'rider-corps-borne-1';
const RIDER_CODE = 'SR-CORPS-BORNE-PERSONAL-1';
const MAUVAIS_CODE = 'SR-CORPS-BORNE-PAS-LE-SIEN';
const BORNE = 64 * 1024;
const TROP = { status: 413, json: { ok: false, reason: 'body_too_large' } };
const NON = { status: 401, json: { error: 'unauthorized' } };
/** Long enough for a door that answers at the bound; a door still reading has not answered by then. */
const ATTENTE_MS = 5_000;

type Json = Record<string, unknown>;

const dirs: string[] = [];
let live: Miniflare[] = [];
let couper: (() => void)[] = [];
afterEach(async () => {
  for (const c of couper) c();
  couper = [];
  await Promise.all(live.map((m) => m.dispose()));
  live = [];
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function spawn(): { mf: Miniflare; questions: () => number } {
  let n = 0;
  const dir = mkdtempSync(join(tmpdir(), 'custody-corps-borne-'));
  dirs.push(dir);
  const mf = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: dir,
    serviceBindings: {
      LOGISTICS: async (request: Request) => {
        if (new URL(request.url).pathname !== '/verify/rider-code') return Response.json({ ok: true });
        n += 1;
        if (request.headers.get('Authorization') !== `Bearer ${VERIFY_KEY}`) return Response.json({ error: 'unauthorized' }, { status: 401 });
        const body = (await request.json().catch(() => null)) as Json | null;
        if (String(body?.['code'] ?? '') !== RIDER_CODE) return Response.json({ error: 'unauthorized' }, { status: 401 });
        return Response.json(body?.['orderId'] === undefined ? { ok: true, riderId: RIDER } : { ok: true, riderId: RIDER, courseAcceptee: true });
      },
    },
    bindings: { SERA_CUSTODY_OPS_SECRET: OPS, SERA_RIDER_VERIFY_SECRET: VERIFY_KEY },
  });
  live.push(mf);
  return { mf, questions: () => n };
}

/** A well-formed proof for the rider door, padded to exactly `octets` bytes of JSON. */
function preuveDe(octets: number, O: string): string {
  const corps = (pad: string): string => JSON.stringify({
    orderId: O, command_id: `e-${O}`, pad,
    bundle: { taskId: `task-${O}`, packageId: `pkg-${O}`, custodySealId: `SEAL-${O}`, artifacts: [], capturedAt: '2026-12-01T09:00:00.000Z' },
  });
  const texte = corps('a'.repeat(octets - corps('').length));
  expect(Buffer.byteLength(texte)).toBe(octets);
  return texte;
}

/**
 * The same bytes with no declared length, sent in pieces, that cross the
 * bound and then never end: a door reading at most 64 KiB answers at the
 * chunk that crosses it. `couper` ends the stream when the test is over.
 */
function sansFin(texte: string): ReadableStream<Uint8Array> {
  const octets = new TextEncoder().encode(texte);
  expect(octets.length, 'the text reaches past the bound and the chunk that crosses it').toBeGreaterThan(BORNE + 8192);
  const envoyes = octets.slice(0, BORNE + 8192);
  let i = 0;
  let finir: () => void = () => undefined;
  const flot = new ReadableStream<Uint8Array>({
    start(c) {
      couper.push(() => {
        finir();
        try { c.error(new Error('fin du test')); } catch { /* already closed */ }
      });
    },
    pull(c) {
      if (i >= envoyes.length) return new Promise<void>((r) => { finir = r; });
      c.enqueue(envoyes.slice(i, i + 8192));
      i += 8192;
    },
    cancel() {
      finir();
    },
  });
  return flot;
}

/** 1 KiB, then nothing: only a door that trusts the declared length answers before the test cuts it. */
function premierKio(texte: string): ReadableStream<Uint8Array> {
  const octets = new TextEncoder().encode(texte).slice(0, 1024);
  let envoye = false;
  let finir: () => void = () => undefined;
  return new ReadableStream<Uint8Array>({
    start(c) {
      couper.push(() => {
        finir();
        try { c.error(new Error('fin du test')); } catch { /* already closed */ }
      });
    },
    pull(c) {
      if (envoye) return new Promise<void>((r) => { finir = r; });
      c.enqueue(octets);
      envoye = true;
    },
    cancel() {
      finir();
    },
  });
}

async function poster(mf: Miniflare, path: string, code: string, corps: string | ReadableStream<Uint8Array>, longueur?: number): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://custody${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${code}`,
      ...(longueur === undefined ? {} : { 'Content-Length': String(longueur) }),
    },
    body: corps as never,
    ...(typeof corps === 'string' ? {} : { duplex: 'half' }),
  } as never);
  const texte = await res.text();
  let json: Json = {};
  try { json = JSON.parse(texte) as Json; } catch { json = { __brut: texte.slice(0, 120) }; }
  return { status: res.status, json };
}

/** The door's answer, or « no answer » once `ATTENTE_MS` has passed. */
async function aTemps<T>(envoi: Promise<T>): Promise<T | 'pas de réponse'> {
  envoi.catch(() => undefined);
  let minuteur: ReturnType<typeof setTimeout> | undefined;
  const delai = new Promise<'pas de réponse'>((r) => { minuteur = setTimeout(() => r('pas de réponse'), ATTENTE_MS); });
  try {
    return await Promise.race([envoi, delai]);
  } finally {
    clearTimeout(minuteur);
  }
}

describe('a door act\'s body is read up to 64 KiB, before logistics is asked — the real Worker', () => {
  it('a body over the bound with a code that is not his: refused 413, and logistics is never asked', async () => {
    const { mf, questions } = spawn();
    const O = 'ord-corps-trop';
    expect(await poster(mf, '/rider/delivery/evidence', MAUVAIS_CODE, preuveDe(100 * 1024, O))).toEqual(TROP);
    expect(questions(), 'logistics asked nothing').toBe(0);
    expect(await poster(mf, '/rider/delivery/evidence', MAUVAIS_CODE, preuveDe(BORNE + 1, O)), 'one byte over').toEqual(TROP);
    expect(questions()).toBe(0);
  }, 60_000);

  it('a body with no declared length that runs past the bound and never ends: answered 413 at the bound, logistics never asked', async () => {
    const { mf, questions } = spawn();
    const O = 'ord-corps-sans-fin';
    expect(await aTemps(poster(mf, '/rider/delivery/evidence', MAUVAIS_CODE, sansFin(preuveDe(3 * BORNE, O)))), 'a body that keeps coming is answered at the bound').toEqual(TROP);
    expect(questions(), 'logistics asked nothing').toBe(0);
  }, 60_000);

  it('a declared length over the bound: refused 413 before the body is read, logistics never asked', async () => {
    const { mf, questions } = spawn();
    const O = 'ord-corps-declare';
    expect(await aTemps(poster(mf, '/rider/delivery/evidence', MAUVAIS_CODE, premierKio(preuveDe(100 * 1024, O)), 100 * 1024)), 'answered on the declared length alone').toEqual(TROP);
    expect(questions(), 'logistics asked nothing').toBe(0);
  }, 60_000);

  it('control — exactly 64 KiB, or a small body: read in full, and a code that is not his is asked of logistics once and refused', async () => {
    const { mf, questions } = spawn();
    const O = 'ord-corps-juste';
    expect(await poster(mf, '/rider/delivery/evidence', MAUVAIS_CODE, preuveDe(BORNE, O))).toEqual(NON);
    expect(questions(), 'one question for one act').toBe(1);
    expect(await poster(mf, '/rider/delivery/evidence', MAUVAIS_CODE, preuveDe(2_000, O))).toEqual(NON);
    expect(questions()).toBe(2);
  }, 60_000);
});
