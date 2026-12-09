import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { custodyReelle, PRODUCE_KEY_REEL } from './custody-reelle';
import { createManualConnectivity } from '../../../apps/rider-app/src/offline/connectivity';
import { httpShiftActs } from '../../../apps/rider-app/src/net/shift-acts';
import { mediaAudioStandIn } from './doubles/media-audio';

/**
 * ═══ THE BUYER'S VOICE NOTE: A MEDIA DOOR THAT DOES NOT ANSWER IS GIVEN 30 SECONDS ═══
 *
 * The rider's « écouter » reads her note through the media Worker's audio
 * door. A door that never answers held his request for ever; Boutik+ gives
 * the same media read 30 seconds. Past them — or when the media door cannot
 * be reached, or fails — logistics answers `502 { ok: false, reason:
 * 'media_indisponible' }`, and the phone shows its « écoute impossible » as it
 * does for a note that is not there (a note that is not there stays the one
 * uniform 404). The limit runs until the answer's first byte only: a slow
 * door that answers in time, or a long note, is never cut.
 *
 * The real logistics Worker; the media door is the stand-in of
 * `doubles/media-audio.ts`, made late, silent or failing by the wire in
 * front of it, which never answers in its place with a success.
 */

const OPS = 'test-ops-repere-delai';
const INTAKE = 'test-intake-repere-delai';
const T = '2026-11-27T09:00:00.000Z';
const WIN = { start: T, end: '2026-11-27T16:00:00.000Z' };
const LOC = { pin: { lat: 12.3714, lng: -1.5197 }, zone: 'Gounghin, Ouagadougou', landmark: 'Face à la pharmacie du marché', directions: '', maskedRelay: '' };
const AUDIO = 'media/11111111-2222-4333-8444-555555555555';
const SON = new Uint8Array([0x49, 0x44, 0x33, 1, 2, 3, 4, 5, 6, 7]);
const INDISPONIBLE = { ok: false, reason: 'media_indisponible' };

type Json = Record<string, unknown>;

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose().catch(() => undefined)));
  live = [];
});

/** The real stand-in behind a wire that can hold its answer (`apresMs`), never answer, or fail. */
function porteMedia(mode: { apresMs: number } | 'jamais' | 'injoignable' | 'panne') {
  const vraie = mediaAudioStandIn({ [AUDIO]: { bytes: SON, contentType: 'audio/mp4' } });
  let demandes = 0;
  const fetch = async (request: Request): Promise<Response> => {
    demandes += 1;
    if (mode === 'jamais') return new Promise<Response>(() => undefined);
    if (mode === 'injoignable') throw new Error('media is down');
    if (mode === 'panne') return Response.json({ error: 'internal' }, { status: 500 });
    await new Promise((r) => setTimeout(r, mode.apresMs));
    return vraie.fetch(request);
  };
  return { fetch, demandes: () => demandes };
}

function spawn(media: (r: Request) => Promise<Response>): Miniflare {
  const mf = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'repere-delai-')),
    serviceBindings: { MEDIA_AUDIO: media as never, CUSTODY: custodyReelle(live) as never },
    bindings: { SERA_OPS_SECRET: OPS, SERA_INTAKE_SECRET: INTAKE, SERA_RIDER_VERIFY_SECRET: 'test-verify-repere-delai', SERA_COURSE_LIVREE_SECRET: 'test-livree-repere-delai', SERA_PRODUCE_SECRET: PRODUCE_KEY_REEL },
  });
  live.push(mf);
  return mf;
}

async function post(mf: Miniflare, key: string, path: string, body: unknown): Promise<Json> {
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return (await res.json()) as Json;
}
const acts = (mf: Miniflare) => httpShiftActs('http://logistics', createManualConnectivity('online'), ((url: string, init?: RequestInit) => mf.dispatchFetch(url, init as never)) as never);

/** Her note on his accepted course: the state in which the door plays it. */
async function courseAcceptee(mf: Miniflare): Promise<string> {
  const orderId = 'ord-repere-delai';
  expect((await post(mf, INTAKE, '/intake/funding', { orderId, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T }))['ok']).toBe(true);
  expect((await post(mf, INTAKE, '/intake/readiness', { orderId, ready: true, asOf: T, supplierRef: 'supplier-repere-delai' }))['ok']).toBe(true);
  const composed = await post(mf, OPS, '/ops/task', { command_id: 't-repere-delai', orderId, location: LOC, window: WIN, repereAudioRef: AUDIO });
  expect(composed['ok'], JSON.stringify(composed)).toBe(true);
  await post(mf, OPS, '/ops/riders', { riderId: 'rider-repere-delai', displayName: 'rider-repere-delai', phoneAlias: 'alias-repere-delai' });
  await post(mf, OPS, '/ops/riders/certify', { riderId: 'rider-repere-delai', certified: true });
  const code = (await post(mf, OPS, '/ops/rider-code/mint', { riderId: 'rider-repere-delai' }))['code'] as string;
  await acts(mf).ackPrivacy(code);
  expect((await acts(mf).startShift(code)).ok).toBe(true);
  const granted = await post(mf, OPS, '/ops/assign', { command_id: 'a-repere-delai', taskId: composed['taskId'], riderId: 'rider-repere-delai' });
  expect((await acts(mf).accepterCourse(code, (granted['assignment'] as Json)['assignmentId'] as string)).ok).toBe(true);
  return code;
}

/** His « écouter », with a bound of our own so a held request cannot hang the test. */
async function ecouter(mf: Miniflare, code: string, borneMs: number): Promise<{ status: number; json: unknown; ms: number } | 'tenue'> {
  const t0 = Date.now();
  const reponse = mf.dispatchFetch('http://logistics/rider/repere-audio', { headers: { Authorization: `Bearer ${code}` } }).then(async (r) => {
    const status = r.status;
    const type = r.headers.get('Content-Type') ?? '';
    const json = type.includes('json') ? await r.json() : (await r.arrayBuffer()).byteLength;
    return { status, json, ms: Date.now() - t0 };
  });
  return Promise.race([reponse, new Promise<'tenue'>((r) => setTimeout(() => r('tenue'), borneMs))]);
}

describe('the voice-note door gives the media door 30 seconds — the real Worker', () => {
  it('a media door that never answers: 502 media_indisponible after 30 s, and the book keeps serving meanwhile', async () => {
    const porte = porteMedia('jamais');
    const mf = spawn(porte.fetch);
    const code = await courseAcceptee(mf);
    const lecture = ecouter(mf, code, 45_000);
    await new Promise((r) => setTimeout(r, 1_000));
    const moi = await mf.dispatchFetch('http://logistics/rider/moi', { headers: { Authorization: `Bearer ${code}` } });
    expect(moi.status, 'his session read while the note is awaited').toBe(200);
    await moi.text();
    const issue = await lecture;
    expect(issue, 'the read ends').not.toBe('tenue');
    if (issue === 'tenue') return;
    expect({ status: issue.status, json: issue.json }).toEqual({ status: 502, json: INDISPONIBLE });
    expect(issue.ms).toBeGreaterThanOrEqual(29_000);
    expect(issue.ms).toBeLessThan(40_000);
    expect(porte.demandes()).toBe(1);
  }, 90_000);

  it('a media door that cannot be reached, or fails, answers 502 at once; a note not there stays 404', async () => {
    for (const mode of ['injoignable', 'panne'] as const) {
      const mf = spawn(porteMedia(mode).fetch);
      const issue = await ecouter(mf, await courseAcceptee(mf), 20_000);
      expect(issue === 'tenue' ? issue : { status: issue.status, json: issue.json }, mode).toEqual({ status: 502, json: INDISPONIBLE });
    }
    const vide = spawn(mediaAudioStandIn({}).fetch);
    const absente = await ecouter(vide, await courseAcceptee(vide), 20_000);
    expect(absente === 'tenue' ? absente : { status: absente.status, json: absente.json }).toEqual({ status: 404, json: { ok: false, reason: 'not_found' } });
  }, 90_000);

  it('a media door that answers in 9 s is waited for: the note plays', async () => {
    const mf = spawn(porteMedia({ apresMs: 9_000 }).fetch);
    const issue = await ecouter(mf, await courseAcceptee(mf), 45_000);
    expect(issue).not.toBe('tenue');
    if (issue === 'tenue') return;
    expect({ status: issue.status, json: issue.json }).toEqual({ status: 200, json: SON.byteLength });
    expect(issue.ms).toBeGreaterThanOrEqual(8_500);
  }, 90_000);
});
