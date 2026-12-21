import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { createManualConnectivity } from '../../../apps/rider-app/src/offline/connectivity';
import { httpShiftActs } from '../../../apps/rider-app/src/net/shift-acts';
import { PHOTO_MAX, mediaPreuveStandIn, type MediaPreuveStandIn } from './doubles/media-preuve';

/**
 * ═══ THE RIDER'S PHOTO GOES THROUGH HIS OWN CODE, THROUGH SÉRA, TO THE MEDIA WORKER ═══
 *
 * Founder, 2026-12-21 (« Yes, in this batch »): the rider sends his photo
 * to Séra's delivery service with his own code; Séra hands the bytes to the
 * media Worker's `PreuveCoursier` entrypoint, reachable only through the
 * `MEDIA_PREUVE` service binding.
 *
 *   · his code first, like every rider door: a refused or absent code is the
 *     one uniform 401, and nothing reaches the media Worker;
 *   · the bytes read under the media Worker's own image ceiling, 5 MiB: a
 *     photo past it is refused here, `400 { error: 'rejected', reason:
 *     'too_large' }` (the media door's own form), and nothing is relayed;
 *   · `POST /media` with the bytes alone — no key, no name, none of his
 *     headers — and the media door's answer back as it came: 201, each 400
 *     reason, 503.
 *
 * The real logistics Worker bundle under Miniflare; the media door is the
 * certified stand-in of `doubles/media-preuve.ts` (bounds at its top), which
 * records what Séra actually sent. The rider is made on the founder's doors
 * and the rider app's own port. Every line the Worker writes is captured.
 */

const OPS = 'test-ops-photo-coursier';
const R = 'rider-photo-coursier';
const R2 = 'rider-photo-coursier-revoque';
const SIX = ['byteLength', 'contentType', 'height', 'ref', 'thumbToken', 'width'];
const TROP = { status: 400, json: { error: 'rejected', reason: 'too_large' } };

type Json = Record<string, unknown>;

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose().catch(() => undefined)));
  live = [];
});

function spawn(media: MediaPreuveStandIn, journal: string[] = []): Miniflare {
  const mf = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'photo-coursier-')),
    serviceBindings: { MEDIA_PREUVE: media.fetch as never },
    bindings: { SERA_OPS_SECRET: OPS },
    structuredWorkerdLogs: true,
    handleStructuredLogs: ({ message }: { message: string }) => {
      journal.push(message);
    },
  });
  live.push(mf);
  return mf;
}

async function ops(mf: Miniflare, path: string, body?: unknown): Promise<Json> {
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${OPS}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return (await res.json()) as Json;
}

const acts = (mf: Miniflare) =>
  httpShiftActs('http://logistics', createManualConnectivity('online'), ((url: string, init?: RequestInit) => mf.dispatchFetch(url, init as never)) as never);

/** A rider on the founder's doors, his notice read and his shift started on the app's own port. */
async function coursier(mf: Miniflare, riderId: string): Promise<string> {
  await ops(mf, '/ops/riders', { riderId, displayName: riderId, phoneAlias: `alias-${riderId}` });
  await ops(mf, '/ops/riders/certify', { riderId, certified: true });
  const code = (await ops(mf, '/ops/rider-code/mint', { riderId }))['code'] as string;
  await acts(mf).ackPrivacy(code);
  if (!(await acts(mf).startShift(code)).ok) throw new Error('start refused');
  return code;
}

/** `n` bytes that start as the phone's camera starts a photo (a JPEG), with a sentinel inside. */
function photo(n: number, remplissage = 0x21): Uint8Array {
  const b = new Uint8Array(n).fill(remplissage);
  b.set([0xff, 0xd8, 0xff, 0xe0], 0);
  if (n >= 32) b.set(new TextEncoder().encode('QXOCTETS'), 16);
  return b;
}

/** The same bytes with no declared length: sent in pieces, as a stream. */
function enMorceaux(octets: Uint8Array): ReadableStream<Uint8Array> {
  let i = 0;
  return new ReadableStream({
    pull(c) {
      if (i >= octets.length) return c.close();
      c.enqueue(octets.slice(i, i + 65_536));
      i += 65_536;
    },
  });
}

/**
 * A body with no declared length that crosses the bound and then never ends:
 * the Worker must answer at the chunk that crosses it. The rest is never
 * pushed into a socket the Worker stopped reading (sos-corps-borne.e2e).
 */
function sansFin(octets: Uint8Array): ReadableStream<Uint8Array> {
  expect(octets.length, 'the bytes reach past the bound').toBeGreaterThan(PHOTO_MAX);
  let i = 0;
  let finir: () => void = () => undefined;
  return new ReadableStream({
    pull(c) {
      if (i >= octets.length) return new Promise<void>((r) => { finir = r; });
      c.enqueue(octets.slice(i, i + 65_536));
      i += 65_536;
    },
    cancel() {
      finir();
    },
  });
}

/**
 * A body that declares its length, sends the photo's first 16 bytes (the
 * client writes its headers only with a first piece) and then nothing more
 * until it is answered: the rest never comes, so the answer can only come
 * from the headers. It is also how a declared photo past 5 MiB is sent here
 * at all — megabytes written into a socket the Worker already answered meet
 * a reset on the test's own write, whoever is right.
 */
function declare(longueur: number): { corps: ReadableStream<Uint8Array>; entetes: Record<string, string> } {
  let premier = true;
  let finir: () => void = () => undefined;
  return {
    corps: new ReadableStream({
      pull(c) {
        if (!premier) return new Promise<void>((r) => { finir = r; });
        premier = false;
        c.enqueue(photo(16));
      },
      cancel() {
        finir();
      },
    }),
    entetes: { 'Content-Length': String(longueur) },
  };
}

async function envoyer(
  mf: Miniflare, code: string | null, corps: Uint8Array | ReadableStream<Uint8Array>, entetes: Record<string, string> = {},
): Promise<{ status: number; json: Json; cache: string | null }> {
  const res = await mf.dispatchFetch('http://logistics/rider/photo', {
    method: 'POST',
    headers: { ...(code === null ? {} : { Authorization: `Bearer ${code}` }), ...entetes },
    body: corps as never,
    ...(corps instanceof Uint8Array ? {} : { duplex: 'half' }),
  } as never);
  const texte = await res.text();
  let json: Json = {};
  try {
    json = JSON.parse(texte) as Json;
  } catch {
    json = { __brut: texte.slice(0, 120) };
  }
  return { status: res.status, json, cache: res.headers.get('Cache-Control') };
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
/** The lines written since `depuis`, once the router's line for the photo has come. */
async function lignesDuEnvoi(journal: string[], depuis: number): Promise<Json[]> {
  for (let i = 0; i < 80 && !lignes(journal.slice(depuis)).some((l) => l['msg'] === 'request' && l['route'] === '/rider/photo'); i += 1) await pause(25);
  return lignes(journal.slice(depuis));
}

/** One value past the 1 MiB watch, so a save re-dates the founder's storage alert (ecritures-sans-objet.e2e). */
async function dateAlerte(mf: Miniflare): Promise<unknown> {
  return ((await ops(mf, '/ops/stockage'))['alertes'] as Json[]).find((a) => a['key'] === 'snap:registry:v1')?.['at'];
}

describe('his photo, through his own code — the real Worker', () => {
  it('media\'s 201 comes back whole and never kept; media got exactly his bytes at POST /media and none of his headers; the book saved nothing; no line carries him, his bytes or the ref', async () => {
    const m = mediaPreuveStandIn();
    const journal: string[] = [];
    const mf = spawn(m, journal);
    await ops(mf, '/ops/riders', { riderId: 'rider-photo-lourd', displayName: 'y'.repeat(1_200_000), phoneAlias: 'lourd' });
    const code = await coursier(mf, R);
    const avant = await dateAlerte(mf);
    expect(avant, 'one value is past the watch').toEqual(expect.any(String));
    const depuis = journal.length;
    await pause(15);

    const octets = photo(2_000);
    const r = await envoyer(mf, code, octets, { 'Content-Type': 'image/jpeg', 'X-Write-Key': 'qx-pas-la-cle', Cookie: 'qx=QXCOOKIE', Origin: 'https://qx.example' });
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    expect(m.recus, 'media was asked once').toHaveLength(1);
    const recu = m.recus[0]!;
    expect(r.json, 'the six fields, as media gave them').toEqual(recu.reponse.json);
    expect(Object.keys(r.json).sort()).toEqual(SIX);
    expect(r.cache).toBe('private, no-store');
    expect([recu.method, recu.path]).toEqual(['POST', '/media']);
    expect(recu.octets).toEqual(octets);
    // `host` and the body's own length are the runtime's; nothing of his is passed on.
    expect(Object.keys(recu.headers).filter((k) => !['host', 'content-length', 'transfer-encoding'].includes(k)), 'none of his headers reach media').toEqual([]);
    expect(await dateAlerte(mf), 'the book saved nothing').toBe(avant);

    const ecrites = await lignesDuEnvoi(journal, depuis);
    expect(ecrites.some((l) => l['msg'] === 'request' && l['route'] === '/rider/photo'), 'the router\'s line names the photo door').toBe(true);
    const ecrit = JSON.stringify(ecrites);
    for (const sentinelle of [code, R, 'QXOCTETS', 'QXCOOKIE', recu.reponse.json['ref'] as string, recu.reponse.json['thumbToken'] as string]) {
      expect(ecrit.includes(sentinelle), `a line carries ${sentinelle}`).toBe(false);
    }
  }, 60_000);

  it('media\'s refusals come back as they came: each 400 reason it gives a photo Séra lets through, and 503 when it has no storage', async () => {
    const m = mediaPreuveStandIn();
    const mf = spawn(m);
    const code = await coursier(mf, R);
    const cas: [string, Uint8Array, () => void][] = [
      ['empty', new Uint8Array(0), () => undefined],
      ['unsupported_type', new TextEncoder().encode('ceci n’est pas une photo'), () => undefined],
      ['bad_dimensions', photo(1_000), () => { m.refus = 'bad_dimensions'; }],
      ['metadata_present', photo(1_000), () => { m.refus = 'metadata_present'; }],
    ];
    for (const [raison, corps, mode] of cas) {
      mode();
      const r = await envoyer(mf, code, corps);
      expect({ status: r.status, json: r.json }, raison).toEqual({ status: 400, json: { error: 'rejected', reason: raison } });
      expect(m.recus.at(-1)?.reponse, `${raison}: media's own answer`).toEqual({ status: 400, json: { error: 'rejected', reason: raison } });
    }
    m.refus = null;
    m.stockageDelie = true;
    const r = await envoyer(mf, code, photo(1_000));
    expect({ status: r.status, json: r.json }).toEqual({ status: 503, json: { service: 'media-service', status: 'unavailable', reason: 'storage_unbound' } });
    expect(m.recus, 'one ask per photo').toHaveLength(cas.length + 1);
  }, 60_000);

  it('no code, a wrong code, a revoked code — even with a photo past 5 MiB: the one 401, and nothing reaches media; his own code then reaches it once', async () => {
    const m = mediaPreuveStandIn();
    const mf = spawn(m);
    const code = await coursier(mf, R);
    const ancien = await coursier(mf, R2);
    expect(await ops(mf, '/ops/rider-code/revoke', { riderId: R2 })).toMatchObject({ ok: true, status: 'revoked' });
    const lourde = declare(PHOTO_MAX + 1);
    const cas: [string, string | null, Uint8Array | ReadableStream<Uint8Array>, Record<string, string>][] = [
      ['no code', null, photo(1_000), {}],
      ['a wrong code', 'SR-AAAA-BBBB-CCCC', photo(1_000), {}],
      ['a revoked code', ancien, photo(1_000), {}],
      ['a wrong code with a photo declared past 5 MiB, its first bytes alone sent', 'SR-AAAA-BBBB-CCCC', lourde.corps, lourde.entetes],
    ];
    for (const [qui, cle, corps, entetes] of cas) {
      const r = await envoyer(mf, cle, corps, entetes);
      expect({ status: r.status, json: r.json }, qui).toEqual({ status: 401, json: { error: 'unauthorized' } });
    }
    expect(m.recus, 'media received nothing').toEqual([]);
    const r = await envoyer(mf, code, photo(1_000));
    expect(r.status, 'his own code reaches media').toBe(201);
    expect(m.recus).toHaveLength(1);
  }, 60_000);

  it('a photo past 5 MiB is refused at Séra\'s door — declared, streamed, or never ending — and media gets nothing; exactly 5 MiB goes through', async () => {
    const m = mediaPreuveStandIn();
    const mf = spawn(m);
    const code = await coursier(mf, R);
    const declaree = declare(PHOTO_MAX + 1);
    expect(await envoyer(mf, code, declaree.corps, declaree.entetes), 'declared one byte over, its first bytes alone sent').toMatchObject(TROP);
    expect(await envoyer(mf, code, enMorceaux(photo(PHOTO_MAX + 1))), 'streamed one byte over').toMatchObject(TROP);
    expect(await envoyer(mf, code, sansFin(photo(PHOTO_MAX + 65_536))), 'a body that keeps coming is answered at the bound').toMatchObject(TROP);
    expect(m.recus, 'media received nothing').toEqual([]);

    const juste = photo(PHOTO_MAX);
    const r = await envoyer(mf, code, enMorceaux(juste));
    expect(r.status, `exactly 5 MiB: ${JSON.stringify(r.json)}`).toBe(201);
    expect(m.recus).toHaveLength(1);
    expect(m.recus[0]!.octets?.byteLength).toBe(PHOTO_MAX);
    expect(Buffer.compare(Buffer.from(m.recus[0]!.octets!), Buffer.from(juste)), 'the very bytes he sent').toBe(0);
  }, 120_000);
});
