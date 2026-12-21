import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { createManualConnectivity } from '../../../apps/rider-app/src/offline/connectivity';
import { httpShiftActs } from '../../../apps/rider-app/src/net/shift-acts';
import { mediaPreuveStandIn } from './doubles/media-preuve';

/**
 * ═══ THE RIDER'S PHOTO: A MEDIA DOOR THAT DOES NOT ANSWER, OR ANSWERS WHAT IT NEVER GIVES, IS « MEDIA INDISPONIBLE » ═══
 *
 * Séra hands his photo to the media Worker's `PreuveCoursier` door and gives
 * it 25 seconds. Past them — or when the binding is missing, throws, or
 * answers anything but the door's own 201, 400 or 503 with a body that reads
 * — Séra answers `502 { error: 'media_indisponible' }` and passes nothing of
 * that answer on: a 401 from there must never reach his phone as « your code
 * is refused », and nothing was stored. One warn line says which, by its
 * status or its error's name only — never his code, his name or his bytes.
 *
 * The real logistics Worker; the media door is the stand-in of
 * `doubles/media-preuve.ts`, made silent, failing or unreadable by the wire
 * in front of it, which never answers a success in its place. Every line the
 * Worker writes is captured.
 */

const OPS = 'test-ops-photo-delai';
const R = 'rider-photo-delai';
const INDISPONIBLE = { error: 'media_indisponible' };
const BASE = ['correlation_id', 'level', 'msg', 'service', 'ts'];

type Json = Record<string, unknown>;
type Mode = 'droit' | 'jamais' | 'injoignable' | { statut: number; json: Json } | { illisible: number };

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose().catch(() => undefined)));
  live = [];
});

/** The certified stand-in behind a wire that can hold its answer for ever, throw, or answer what the door never gives. */
function porteMedia() {
  const vraie = mediaPreuveStandIn();
  let mode: Mode = 'droit';
  let demandes = 0;
  const fetch = async (request: Request): Promise<Response> => {
    demandes += 1;
    if (mode === 'jamais') return new Promise<Response>(() => undefined);
    if (mode === 'injoignable') throw new Error('media is down');
    if (mode === 'droit') return vraie.fetch(request);
    if ('statut' in mode) return Response.json(mode.json, { status: mode.statut });
    return new Response('qx pas du json', { status: mode.illisible, headers: { 'Content-Type': 'application/json' } });
  };
  return { fetch, demandes: () => demandes, mettre: (m: Mode) => { mode = m; } };
}

function spawn(media: ((request: Request) => Promise<Response>) | null, journal: string[] = []): Miniflare {
  const mf = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'photo-delai-')),
    serviceBindings: media === null ? {} : { MEDIA_PREUVE: media as never },
    bindings: { SERA_OPS_SECRET: OPS },
    structuredWorkerdLogs: true,
    handleStructuredLogs: ({ message }: { message: string }) => {
      journal.push(message);
    },
  });
  live.push(mf);
  return mf;
}

async function ops(mf: Miniflare, path: string, body: unknown): Promise<Json> {
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${OPS}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return (await res.json()) as Json;
}

const acts = (mf: Miniflare) =>
  httpShiftActs('http://logistics', createManualConnectivity('online'), ((url: string, init?: RequestInit) => mf.dispatchFetch(url, init as never)) as never);

async function coursier(mf: Miniflare): Promise<string> {
  await ops(mf, '/ops/riders', { riderId: R, displayName: R, phoneAlias: `alias-${R}` });
  await ops(mf, '/ops/riders/certify', { riderId: R, certified: true });
  const code = (await ops(mf, '/ops/rider-code/mint', { riderId: R }))['code'] as string;
  await acts(mf).ackPrivacy(code);
  if (!(await acts(mf).startShift(code)).ok) throw new Error('start refused');
  return code;
}

function photo(n: number): Uint8Array {
  const b = new Uint8Array(n).fill(0x33);
  b.set([0xff, 0xd8, 0xff, 0xe0], 0);
  b.set(new TextEncoder().encode('QXOCTETS'), 16);
  return b;
}

/** His send, with a bound of our own so a held request cannot hang the test. */
async function envoyer(mf: Miniflare, code: string, borneMs: number): Promise<{ status: number; json: unknown; ms: number } | 'tenue'> {
  const t0 = Date.now();
  const reponse = mf.dispatchFetch('http://logistics/rider/photo', { method: 'POST', headers: { Authorization: `Bearer ${code}` }, body: photo(1_000) as never }).then(async (r) => {
    const texte = await r.text();
    let json: unknown;
    try {
      json = JSON.parse(texte);
    } catch {
      json = { __brut: texte.slice(0, 120) };
    }
    return { status: r.status, json, ms: Date.now() - t0 };
  });
  return Promise.race([reponse, new Promise<'tenue'>((r) => setTimeout(() => r('tenue'), borneMs))]);
}

const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
function lignes(journal: readonly string[]): Json[] {
  return journal.flatMap((m) => {
    try {
      const v = JSON.parse(m) as unknown;
      return v !== null && typeof v === 'object' && !Array.isArray(v) ? [v as Json] : [];
    } catch {
      return [];
    }
  });
}
/** The warn lines the door wrote since `depuis` (the router's own request line set apart), once that line has come. */
async function avertissements(journal: string[], depuis: number): Promise<Json[]> {
  for (let i = 0; i < 80 && !lignes(journal.slice(depuis)).some((l) => l['msg'] === 'request' && l['route'] === '/rider/photo'); i += 1) await pause(25);
  return lignes(journal.slice(depuis)).filter((l) => l['level'] === 'warn' && l['msg'] !== 'request');
}
const sesChamps = (l: Json): string[] => Object.keys(l).filter((k) => !BASE.includes(k)).sort();

describe('the photo door gives the media door 25 seconds, and passes on only its own answers — the real Worker', () => {
  it('a media door that never answers: 502 media_indisponible after 25 s, one warn line with its error\'s name; his session read answers meanwhile', async () => {
    const porte = porteMedia();
    porte.mettre('jamais');
    const journal: string[] = [];
    const mf = spawn(porte.fetch, journal);
    const code = await coursier(mf);
    const depuis = journal.length;
    const envoi = envoyer(mf, code, 45_000);
    await pause(1_000);
    const moi = await mf.dispatchFetch('http://logistics/rider/moi', { headers: { Authorization: `Bearer ${code}` } });
    expect(moi.status, 'his session read while the photo is awaited').toBe(200);
    await moi.text();
    const issue = await envoi;
    expect(issue, 'the send ends').not.toBe('tenue');
    if (issue === 'tenue') return;
    expect({ status: issue.status, json: issue.json }).toEqual({ status: 502, json: INDISPONIBLE });
    expect(issue.ms).toBeGreaterThanOrEqual(24_500);
    expect(issue.ms).toBeLessThan(35_000);
    expect(porte.demandes()).toBe(1);
    const avertis = await avertissements(journal, depuis);
    expect(avertis.map(sesChamps), 'one warn line, its error\'s name only').toEqual([['error']]);
    expect(JSON.stringify(lignes(journal.slice(depuis))).includes(code) || JSON.stringify(lignes(journal.slice(depuis))).includes(R)).toBe(false);
  }, 90_000);

  it('no binding, a throw, or what the door never gives — 401, 404, 500, an unreadable 201, 400 or 503: 502 media_indisponible, nothing of it passed on, one warn line each', async () => {
    const sans = spawn(null);
    const seul = await coursier(sans);
    const sansReponse = await envoyer(sans, seul, 20_000);
    expect(sansReponse === 'tenue' ? sansReponse : { status: sansReponse.status, json: sansReponse.json }, 'no binding').toEqual({ status: 502, json: INDISPONIBLE });

    const porte = porteMedia();
    const journal: string[] = [];
    const mf = spawn(porte.fetch, journal);
    const code = await coursier(mf);
    const cas: [string, Mode, number | null][] = [
      ['a throw', 'injoignable', null],
      ['401', { statut: 401, json: { error: 'unauthorized' } }, 401],
      ['404', { statut: 404, json: { error: 'not_found' } }, 404],
      ['500', { statut: 500, json: { error: 'internal' } }, 500],
      ['an unreadable 201', { illisible: 201 }, 201],
      ['an unreadable 400', { illisible: 400 }, 400],
      ['an unreadable 503', { illisible: 503 }, 503],
    ];
    for (const [quoi, mode, statut] of cas) {
      porte.mettre(mode);
      const depuis = journal.length;
      const issue = await envoyer(mf, code, 20_000);
      expect(issue === 'tenue' ? issue : { status: issue.status, json: issue.json }, quoi).toEqual({ status: 502, json: INDISPONIBLE });
      const avertis = await avertissements(journal, depuis);
      if (statut === null) {
        // A binding that throws may reach the Worker as a rejection or as the runtime's own failed answer.
        expect(avertis.map(sesChamps), `${quoi}: one warn line, its error's name or its status only`).toEqual([[expect.stringMatching(/^(error|status)$/)]]);
      } else {
        expect(avertis.map(sesChamps), `${quoi}: one warn line, its status only`).toEqual([['status']]);
        expect(avertis[0]?.['status'], quoi).toBe(statut);
      }
      expect(JSON.stringify(lignes(journal.slice(depuis))).includes(code), `${quoi}: a line carries his code`).toBe(false);
    }
    expect(porte.demandes(), 'one ask per photo').toBe(cas.length);
    // The same door, answering as it does: his photo goes through.
    porte.mettre('droit');
    const passe = await envoyer(mf, code, 20_000);
    expect(passe === 'tenue' ? passe : passe.status).toBe(201);
  }, 90_000);
});
