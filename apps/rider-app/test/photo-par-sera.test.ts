import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { httpEvidenceCapture, resolveEvidenceCapture, type PhotoSource } from '../src/net/evidence-capture';
import { createManualConnectivity } from '../src/offline/connectivity';

/**
 * ═══ THE PICKUP PHOTO GOES THROUGH SÉRA, ON THE RIDER'S OWN CODE ═══
 *
 * Founder's choice (2026-12-21): the photo a rider takes at the stall goes to
 * Séra's own door, `POST /rider/photo` on the logistics address, with his own
 * code as Bearer. Séra hands the bytes to the media service and sends its
 * answer back as it came. No upload key travels with the app any more.
 *
 * Held here on the app's own port, built as the app builds it — from the
 * build's addresses (`resolveEvidenceCapture`):
 *  · the request: POST to that door, the camera's bytes as they are, his code
 *    as Bearer — the code given for THIS photo, so a code Séra replaced
 *    between two photos is the new one — with no upload key and no declared
 *    type, in a build whose environment still carries the old key;
 *  · each answer of the door, as the screen needs it: stored (201) → the ref,
 *    the type the store derived and the hash of the very bytes sent; refused
 *    by the store (400) → its reason; his code refused (401) → unauthorized,
 *    no ref; the store out of reach (502) or without storage (503), a dropped
 *    connection, no answer in time → unreachable;
 *  · no network → offline; no logistics address, or no code to send → this
 *    build cannot store a photo, and the camera stays closed;
 *  · a 201 that does not name the ref AND the type the store derived — the
 *    door never gives one, something between the phone and Séra can — is not
 *    a stored photo: unreachable, never a ref for the ledger.
 */

const LOGISTIQUE = 'https://logistics.test';
const PORTE = `POST ${LOGISTIQUE}/rider/photo`;
const CODE = 'SR-ABCD-EFGH-JKMN';
const NOUVEAU_CODE = 'SR-PQRS-TVWX-YZ23';
const REF = 'media/3f2b8c1d-9e4a-4c7b-8d2e-1a2b3c4d5e6f';
/** What the camera hands over. The door below never looks at it. */
const PHOTO = Uint8Array.from([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x43, 0x00, 0x08, 0x06, 0x06, 0xff, 0xd9]);

type Forme = { readonly status: number; readonly json: Record<string, unknown> };
/** A dropped connection (the phone's fetch throws), or a door that never answers. */
type Reponse = Forme | 'coupe' | 'silence';

/**
 * ═══ SÉRA'S PHOTO DOOR, STOOD IN — ITS BOUNDS ═══
 *
 * · It answers ONLY `POST https://logistics.test/rider/photo`, and only with
 *   the forms that door gives (it relays the media service's answer as it
 *   came): 201 { ref, contentType, width, height, byteLength, thumbToken } ·
 *   400 { error: 'rejected', reason } with reason ∈ empty · unsupported_type ·
 *   too_large · bad_dimensions · metadata_present · 401 { error:
 *   'unauthorized' } · 502 { error: 'media_indisponible' } · 503 { service:
 *   'media-service', status: 'unavailable', reason: 'storage_unbound' }. Each
 *   test queues the ones it gives; the door never looks at the bytes.
 * · It can drop the connection (a throw, as a phone's fetch does) or stay
 *   silent until the request's own signal aborts it (as a real fetch does).
 * · Any other address — or a call no test queued an answer for — is recorded
 *   and answered 404, which no test expects.
 * · It records every request: method and address, headers, body.
 * · It does NOT prove the real door gives that answer for those bytes, nor
 *   when: that is the delivery service's own suite's to prove.
 */
interface Porte {
  readonly requetes: { readonly adresse: string; readonly entetes: Headers; readonly corps: unknown }[];
}

function brancher(reponses: Reponse[]): Porte {
  const porte: Porte = { requetes: [] };
  (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    const adresse = `${init?.method ?? 'GET'} ${input}`;
    porte.requetes.push({ adresse, entetes: new Headers(init?.headers), corps: init?.body });
    const r = adresse === PORTE ? reponses.shift() : undefined;
    if (r === undefined) return Response.json({ error: 'not_found' }, { status: 404 });
    if (r === 'coupe') throw new TypeError('Network request failed');
    if (r === 'silence') {
      return new Promise<Response>((_, rejeter) => {
        init?.signal?.addEventListener('abort', () => rejeter(new DOMException('The operation was aborted.', 'AbortError')));
      });
    }
    return Response.json(r.json, { status: r.status });
  };
  return porte;
}

const stockee = (): Forme => ({
  status: 201,
  json: { ref: REF, contentType: 'image/jpeg', width: 1024, height: 768, byteLength: PHOTO.length, thumbToken: 'tt-1' },
});

/** The camera: the same bytes at every shot, and how often it was opened. */
function appareil(): { source: PhotoSource; ouvertures: () => number } {
  let n = 0;
  return {
    source: {
      async capture() {
        n += 1;
        return PHOTO;
      },
    },
    ouvertures: () => n,
  };
}

const enLigne = () => createManualConnectivity('online');
const adresses = (p: Porte): string[] => p.requetes.map((r) => r.adresse);

let fetchAvant: unknown;
beforeEach(() => {
  fetchAvant = globalThis.fetch;
  // The build's addresses: Séra's, and the media address the supplier's
  // photos are still shown from.
  process.env['EXPO_PUBLIC_SERA_LOGISTICS_BASE'] = LOGISTIQUE;
  process.env['EXPO_PUBLIC_SERA_MEDIA_BASE'] = 'https://media.test';
  // A build whose environment still carries the old upload key: nothing may
  // read it, and it must never leave the phone.
  process.env['EXPO_PUBLIC_SERA_MEDIA_WRITE_KEY'] = 'cle-ecriture-ancienne';
});
afterEach(() => {
  (globalThis as { fetch: unknown }).fetch = fetchAvant;
  vi.useRealTimers();
  for (const k of ['EXPO_PUBLIC_SERA_LOGISTICS_BASE', 'EXPO_PUBLIC_SERA_MEDIA_BASE', 'EXPO_PUBLIC_SERA_MEDIA_WRITE_KEY']) delete process.env[k];
});

describe('the photo goes to Séra’s door, on the code given for it', () => {
  it('POST to the logistics address’s /rider/photo, the camera’s bytes as they are, his code as Bearer — no upload key, no declared type', async () => {
    const porte = brancher([stockee()]);
    await resolveEvidenceCapture(appareil().source, enLigne()).captureAndUpload(CODE);

    expect(adresses(porte), 'one request, at Séra’s photo door').toEqual([PORTE]);
    const r = porte.requetes[0]!;
    expect(r.entetes.get('Authorization'), 'his own code').toBe(`Bearer ${CODE}`);
    expect(r.entetes.has('X-Write-Key'), 'an upload key left the phone').toBe(false);
    expect(r.entetes.has('Content-Type'), 'no declared type: the store reads the bytes').toBe(false);
    expect(r.corps instanceof Uint8Array && Buffer.from(r.corps).equals(Buffer.from(PHOTO)), 'the camera’s bytes, as they are').toBe(true);
  });

  it('a code Séra replaced between two photos: each photo carries the code given for it, the second the new one', async () => {
    const porte = brancher([stockee(), stockee()]);
    const port = resolveEvidenceCapture(appareil().source, enLigne());
    await port.captureAndUpload(CODE);
    await port.captureAndUpload(NOUVEAU_CODE);

    expect(porte.requetes.map((r) => [r.adresse, r.entetes.get('Authorization')])).toEqual([
      [PORTE, `Bearer ${CODE}`],
      [PORTE, `Bearer ${NOUVEAU_CODE}`],
    ]);
  });

  it('with no code to send, nothing is asked of the camera or of Séra: this build cannot store a photo', async () => {
    const porte = brancher([]);
    const camera = appareil();
    const outcome = await resolveEvidenceCapture(camera.source, enLigne()).captureAndUpload(null);

    expect(outcome).toEqual({ ok: false, reason: 'unconfigured' });
    expect(camera.ouvertures(), 'the camera stayed closed').toBe(0);
    expect(adresses(porte), 'nothing was sent').toEqual([]);
  });

  it('with no logistics address, the media address and the old key are no way around Séra: unconfigured, the camera stays closed', async () => {
    delete process.env['EXPO_PUBLIC_SERA_LOGISTICS_BASE'];
    const porte = brancher([]);
    const camera = appareil();
    const outcome = await resolveEvidenceCapture(camera.source, enLigne()).captureAndUpload(CODE);

    expect(outcome).toEqual({ ok: false, reason: 'unconfigured' });
    expect(camera.ouvertures(), 'the camera stayed closed').toBe(0);
    expect(adresses(porte), 'nothing was sent').toEqual([]);
  });
});

describe('each answer of the door, as the screen needs it', () => {
  it('201 — stored: the ref Séra’s store gave, the type it derived, and the hash of the very bytes sent', async () => {
    const porte = brancher([stockee()]);
    const outcome = await resolveEvidenceCapture(appareil().source, enLigne()).captureAndUpload(CODE);

    expect(adresses(porte)).toEqual([PORTE]);
    expect(outcome).toEqual({ ok: true, ref: REF, sha256: createHash('sha256').update(PHOTO).digest('hex'), mimeType: 'image/jpeg' });
  });

  it('400 — refused by the store: its reason, for each reason it gives', async () => {
    const raisons = ['empty', 'unsupported_type', 'too_large', 'bad_dimensions', 'metadata_present'];
    const porte = brancher(raisons.map((reason) => ({ status: 400, json: { error: 'rejected', reason } })));
    const port = resolveEvidenceCapture(appareil().source, enLigne());
    const issues: unknown[] = [];
    for (let i = 0; i < raisons.length; i += 1) issues.push(await port.captureAndUpload(CODE));

    expect(adresses(porte)).toEqual(raisons.map(() => PORTE));
    expect(issues).toEqual(raisons.map((detail) => ({ ok: false, reason: 'rejected', detail })));
  });

  it('401 — his code refused: unauthorized, and no ref', async () => {
    const porte = brancher([{ status: 401, json: { error: 'unauthorized' } }]);
    const outcome = await resolveEvidenceCapture(appareil().source, enLigne()).captureAndUpload(CODE);

    expect(adresses(porte)).toEqual([PORTE]);
    expect(outcome).toEqual({ ok: false, reason: 'unauthorized' });
  });

  it('502 and 503 — Séra could not reach the store, or the store has no storage: unreachable, his tap may try again', async () => {
    const porte = brancher([
      { status: 502, json: { error: 'media_indisponible' } },
      { status: 503, json: { service: 'media-service', status: 'unavailable', reason: 'storage_unbound' } },
    ]);
    const port = resolveEvidenceCapture(appareil().source, enLigne());
    const issues = [await port.captureAndUpload(CODE), await port.captureAndUpload(CODE)];

    expect(adresses(porte)).toEqual([PORTE, PORTE]);
    expect(issues).toEqual([
      { ok: false, reason: 'unreachable' },
      { ok: false, reason: 'unreachable' },
    ]);
  });

  it('a dropped connection: unreachable', async () => {
    const porte = brancher(['coupe']);
    const outcome = await resolveEvidenceCapture(appareil().source, enLigne()).captureAndUpload(CODE);

    expect(adresses(porte)).toEqual([PORTE]);
    expect(outcome).toEqual({ ok: false, reason: 'unreachable' });
  });

  it('a door that never answers: the port stops waiting within a minute, unreachable', async () => {
    vi.useFakeTimers();
    const porte = brancher(['silence']);
    const enCours = resolveEvidenceCapture(appareil().source, enLigne()).captureAndUpload(CODE);
    await vi.advanceTimersByTimeAsync(60_000);
    const outcome = await enCours;

    expect(adresses(porte)).toEqual([PORTE]);
    expect(outcome).toEqual({ ok: false, reason: 'unreachable' });
  });

  it('no network: offline, and nothing is sent', async () => {
    const porte = brancher([]);
    const outcome = await resolveEvidenceCapture(appareil().source, createManualConnectivity('offline')).captureAndUpload(CODE);

    expect(outcome).toEqual({ ok: false, reason: 'offline' });
    expect(adresses(porte), 'nothing was sent').toEqual([]);
  });
});

describe('a 201 that does not name what was stored', () => {
  // Not a form of Séra's door: its 201 always names the ref and the type the
  // store derived. These answers come from something between the phone and
  // Séra, handed straight to the port's own fetch; the door stand-in above is
  // not used, and its bounds stay as written.
  it('without the store’s ref, or without the type it derived, a 201 is not a stored photo: unreachable, never a ref for the ledger', async () => {
    const corps: (Record<string, unknown> | string)[] = [
      { ref: REF },
      { ref: REF, contentType: '' },
      { contentType: 'image/jpeg' },
      { ref: '   ', contentType: 'image/jpeg' },
      '<html>Bienvenue</html>',
    ];
    const lues: string[] = [];
    const port = httpEvidenceCapture(LOGISTIQUE, appareil().source, enLigne(), async (input, init) => {
      lues.push(`${init?.method ?? 'GET'} ${input}`);
      const c = corps[lues.length - 1]!;
      return typeof c === 'string' ? new Response(c, { status: 201, headers: { 'Content-Type': 'text/html' } }) : Response.json(c, { status: 201 });
    });
    const issues: unknown[] = [];
    for (let i = 0; i < corps.length; i += 1) issues.push(await port.captureAndUpload(CODE));

    expect(lues, 'each answer was asked of the door and read').toEqual(corps.map(() => PORTE));
    expect(issues).toEqual(corps.map(() => ({ ok: false, reason: 'unreachable' })));
  });
});
