import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * ═══ THE TWO SOS DOORS READ AT MOST 64 KiB — BEFORE THE ONE BOOK ═══
 *
 * The SOS door with no name needs no key, and the rider's SOS door is outside
 * the rider ceiling by law (an SOS is never slowed). Neither may make the one
 * logistics book read and parse a body of any size: every other rider's read
 * waits behind it. Custody's own bound on what one act may carry is 64 KiB;
 * the same bound holds here, judged at the Worker's front door, before the
 * book is asked anything:
 *
 *   · a declared length over 64 KiB is refused at once;
 *   · a body with no declared length is read only up to 64 KiB;
 *   · a body of exactly 64 KiB is read as today.
 *
 * The refusal is `413 { ok: false, reason: 'body_too_large' }`, and nothing is
 * stored: the founder's board `GET /ops/sos` is asked, never the answer alone.
 */

const OPS = 'test-ops-sos-borne';
const INTAKE = 'test-intake-sos-borne';
const VERIFY = 'test-verify-sos-borne';
const BORNE = 64 * 1024;
const TROP = { status: 413, json: { ok: false, reason: 'body_too_large' } };

type Json = Record<string, unknown>;

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose()));
  live = [];
});

function spawn(): Miniflare {
  const mf = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'sos-borne-')),
    bindings: { SERA_OPS_SECRET: OPS, SERA_INTAKE_SECRET: INTAKE, SERA_RIDER_VERIFY_SECRET: VERIFY },
  });
  live.push(mf);
  return mf;
}

/** A well-formed no-name SOS padded to exactly `octets` bytes of JSON. */
function sosDe(octets: number, commandId: string): string {
  const base = JSON.stringify({ command_id: commandId, phoneId: `phone-${commandId}`, hours: 'in_hours', raisedAt: '2026-12-08T09:00:00.000Z', pad: '' });
  const corps = JSON.stringify({ command_id: commandId, phoneId: `phone-${commandId}`, hours: 'in_hours', raisedAt: '2026-12-08T09:00:00.000Z', pad: 'a'.repeat(octets - base.length) });
  expect(Buffer.byteLength(corps)).toBe(octets);
  return corps;
}

/** The same bytes with no declared length: sent in pieces, as a stream. */
function enMorceaux(texte: string): ReadableStream<Uint8Array> {
  const octets = new TextEncoder().encode(texte);
  let i = 0;
  return new ReadableStream({
    pull(c) {
      if (i >= octets.length) return c.close();
      c.enqueue(octets.slice(i, i + 8192));
      i += 8192;
    },
  });
}

/**
 * A body with no declared length that crosses the bound and then never ends:
 * the Worker must answer at the chunk that crosses it, without waiting for
 * the rest. The rest is never sent: pushed into a socket the Worker has
 * stopped reading, it can make the network cut the line before the answer is
 * read (seen on a CI runner), a race of the runner and never of the Worker.
 */
function sansFin(texte: string): ReadableStream<Uint8Array> {
  const octets = new TextEncoder().encode(texte);
  expect(octets.length, 'the text reaches past the bound and the chunk that crosses it').toBeGreaterThan(BORNE + 8192);
  const envoyes = octets.slice(0, BORNE + 8192);
  let i = 0;
  let finir: () => void = () => undefined;
  return new ReadableStream({
    pull(c) {
      if (i >= envoyes.length) return new Promise<void>((r) => { finir = r; });
      c.enqueue(envoyes.slice(i, i + 8192));
      i += 8192;
    },
    cancel() {
      finir();
    },
  });
}

async function poster(mf: Miniflare, path: string, corps: string | ReadableStream<Uint8Array>, auth?: string): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(auth === undefined ? {} : { Authorization: `Bearer ${auth}` }) },
    body: corps as never,
    ...(typeof corps === 'string' ? {} : { duplex: 'half' }),
  } as never);
  const texte = await res.text();
  let json: Json = {};
  try { json = JSON.parse(texte) as Json; } catch { json = { __brut: texte.slice(0, 120) }; }
  return { status: res.status, json };
}

async function incidents(mf: Miniflare): Promise<Json[]> {
  const res = await mf.dispatchFetch('http://logistics/ops/sos', { headers: { Authorization: `Bearer ${OPS}` } });
  return ((await res.json()) as { incidents: Json[] }).incidents;
}

describe('the SOS door with no name reads at most 64 KiB — the real Worker', () => {
  it('a declared body one byte over is refused before the book and stores nothing; exactly 64 KiB is heard', async () => {
    const mf = spawn();
    expect(await poster(mf, '/sos/inconnu', sosDe(BORNE + 1, 'cmd-trop'))).toEqual(TROP);
    expect(await incidents(mf), 'nothing reached the book').toEqual([]);
    expect(await poster(mf, '/sos/inconnu', sosDe(BORNE, 'cmd-juste'))).toEqual({ status: 200, json: { ok: true, duplicate: false } });
    expect((await incidents(mf)).map((i) => i['commandId'])).toEqual(['cmd-juste']);
  }, 120_000);

  it('a body with no declared length is read only up to 64 KiB', async () => {
    const mf = spawn();
    expect(await poster(mf, '/sos/inconnu', enMorceaux(sosDe(BORNE + 1, 'cmd-flot-trop')))).toEqual(TROP);
    expect(await poster(mf, '/sos/inconnu', sansFin(sosDe(3 * BORNE, 'cmd-flot-gros'))), 'a body that keeps coming is answered at the bound').toEqual(TROP);
    expect(await incidents(mf)).toEqual([]);
    expect(await poster(mf, '/sos/inconnu', enMorceaux(sosDe(2_000, 'cmd-flot-petit'))), 'a small streamed SOS is heard').toEqual({ status: 200, json: { ok: true, duplicate: false } });
    expect((await incidents(mf)).map((i) => i['commandId'])).toEqual(['cmd-flot-petit']);
  }, 120_000);
});

describe('the rider SOS door reads at most 64 KiB, whatever the code — the real Worker', () => {
  it('a wrong code with a body over the bound is refused 413 before the book; a small body is still judged on its code', async () => {
    const mf = spawn();
    expect(await poster(mf, '/rider/sos', 'x'.repeat(BORNE + 1), 'SR-AAAA-BBBB-CCCC')).toEqual(TROP);
    expect(await poster(mf, '/rider/sos', sansFin('x'.repeat(2 * BORNE)), 'SR-AAAA-BBBB-CCCC')).toEqual(TROP);
    expect((await poster(mf, '/rider/sos', '{}', 'SR-AAAA-BBBB-CCCC')).status, 'the book still judges the code of a small body').toBe(401);
  }, 120_000);
});
