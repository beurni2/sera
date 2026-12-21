import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route, type Screen, type Wire } from './rendu';
import { __resetFiles } from './doubles/expo-file-system';
import { __modeChargement } from './doubles/expo-audio';
import { freshCourse, logistiqueCourse } from './doubles/logistique-course';
import { armerManipulateur, imagesManipulateur } from './doubles/expo-image-manipulator';
import { armerAppareil, lancementsAppareil } from './doubles/expo-image-picker';
import { verdictMetadonnees } from './doubles/metadonnees-photo';

/**
 * ═══ RENDU-RÉEL — the proof photo leaves the stall without camera metadata ═══
 *
 * The rider photographs the difference at the stall. What the phone saves can
 * carry a GPS position (Exif, XMP), IPTC, an ICC profile, comments and bytes
 * after the image — the manipulator double is armed to save it that way. On
 * the real screen and the app's real ports:
 *  · the photo still goes, « Photo envoyée. » shows, and what the media
 *    service received is the picture alone, byte for byte;
 *  · the verification send is reached and carries the photo's ref;
 *  · a save that cannot be read to its end is never sent: the screen says the
 *    photo did not go, the camera is offered again, and the next good shot
 *    goes and is carried by the send.
 *
 * Only native boundaries are doubled (the camera sheet, the manipulator, each
 * with its bounds at its top) and only `fetch` is faked. Nothing here says
 * anything about how the screen looks.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const ORDER = 'ord-photo-nette-1';
const SOS = 0xda;
const EOI = 0xd9;

/**
 * ═══ SÉRA'S PHOTO DOOR'S STAND-IN — never kinder than the door ═══
 *
 * The same stand-in `rendu-photo-preuve` certifies: `POST /rider/photo` on the
 * logistics address answers 401 to a Bearer that is not the rider's code, and
 * otherwise hands back the answer of Boutik+ `services/media-service` at
 * 1b4d509 as it came: an empty body, a body over 5 MiB, bytes that are not
 * JPEG or PNG by their magic, a JPEG whose frame size cannot be read, a side
 * over 2048 or under 200, and a JPEG carrying camera metadata anywhere
 * (`metadata_present`; one its walk cannot read is `unsupported_type` —
 * `doubles/metadonnees-photo.ts`) are each `400 { error: 'rejected', reason
 * }`; a stored photo answers `201 { ref, contentType, width, height,
 * byteLength, thumbToken }`. Like the service, it reads a frame size past an
 * Exif block, and then refuses the photo for carrying it.
 */
interface Media {
  readonly bodies: Uint8Array[];
  readonly refs: string[];
}

function sofDe(bytes: Uint8Array): { width: number; height: number } | null {
  let i = 2;
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) { i += 1; continue; }
    const marker = bytes[i + 1]!;
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) return { height: (bytes[i + 5]! << 8) | bytes[i + 6]!, width: (bytes[i + 7]! << 8) | bytes[i + 8]! };
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
    i += 2 + ((bytes[i + 2]! << 8) | bytes[i + 3]!);
  }
  return null;
}

function refusee(reason: string): Response {
  return new Response(JSON.stringify({ error: 'rejected', reason }), { status: 400, headers: { 'Content-Type': 'application/json' } });
}

function brancherPorte(): Media {
  const m: Media = { bodies: [], refs: [] };
  const inner = globalThis.fetch as (input: string, init?: RequestInit) => Promise<Response>;
  (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input);
    if (url.host !== 'logistics.test' || url.pathname !== '/rider/photo' || init?.method !== 'POST') return inner(input, init);
    const raw = init.body as unknown;
    const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(0);
    m.bodies.push(bytes);
    if (new Headers(init.headers).get('Authorization') !== `Bearer ${CODE}`) {
      return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 });
    }
    if (bytes.length === 0) return refusee('empty');
    if (bytes.length > 5 * 1024 * 1024) return refusee('too_large');
    const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    if (!jpeg) return refusee('unsupported_type');
    const dims = sofDe(bytes);
    if (dims === null) return refusee('bad_dimensions');
    if (dims.width > 2048 || dims.height > 2048 || dims.width < 200 || dims.height < 200) return refusee('bad_dimensions');
    const metadonnees = verdictMetadonnees(bytes);
    if (metadonnees === null) return refusee('unsupported_type');
    if (metadonnees === 'metadata') return refusee('metadata_present');
    const ref = `media/0b6f2c1e-3d4a-4b5c-8d9e-${String(m.refs.length).padStart(12, '0')}`;
    m.refs.push(ref);
    return new Response(
      JSON.stringify({ ref, contentType: 'image/jpeg', width: dims.width, height: dims.height, byteLength: bytes.length, thumbToken: `tt-${m.refs.length}` }),
      { status: 201, headers: { 'Content-Type': 'application/json' } },
    );
  };
  return m;
}

/** Custody's answer to the pickup check, as `rendu-photo-preuve` certifies it: a « Non » is a recorded refusal. */
const custody: Route = (path, body) => {
  if (path !== '/rider/verification') return null;
  const checks = body?.['checkResults'] as Record<string, unknown> | undefined;
  const refused = checks === undefined || Object.values(checks).some((v) => v !== true);
  return { status: 200, json: { ok: true, kind: refused ? 'refused' : 'accepted', ledgerSeq: 1, chainValid: true } };
};

/** Real timers, bounded: the upload's SHA-256 completes outside the microtask queue. */
async function jusqua(s: Screen, ok: () => boolean, quoi: string): Promise<void> {
  for (let i = 0; i < 400; i += 1) {
    if (ok()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
  }
  throw new Error(`never reached: ${quoi}. On screen: ${JSON.stringify(s.texts())}`);
}

/** Signed in, course accepted, the three checks answered — the first « Non »: the camera is offered. */
async function aLEcart(): Promise<{ s: Screen; w: Wire; m: Media }> {
  const state = freshCourse();
  state.ramassageConfirmeAt = '2026-11-28T08:00:00.000Z';
  state.codeVerification = 'K7M-9PQ';
  state.codeScelle = 'SC-4K7M-9PQR';
  const w = wire([logistiqueCourse(state, ORDER), custody]);
  const m = brancherPorte();
  const s = await mountRider();
  await s.type(CODE);
  await s.press('Me connecter');
  await s.press('Accepter la course');
  await s.press('Oui', 2);
  await s.press('Oui', 1);
  await s.press('Non', 0);
  expect(s.shows('Photographiez la différence.'), JSON.stringify(s.texts())).toBe(true);
  expect(s.canPress('Prendre la photo')).toBe(true);
  return { s, w, m };
}

/** The markers of a JPEG's segments, scans' data skipped, and how many bytes follow EOI. */
function segmentsDe(b: Uint8Array): { readonly marqueurs: readonly number[]; readonly apresFin: number } {
  expect([b[0], b[1]], 'starts with SOI').toEqual([0xff, 0xd8]);
  const marqueurs: number[] = [];
  let i = 2;
  while (i + 1 < b.length) {
    expect(b[i], `a marker at ${i}`).toBe(0xff);
    const marker = b[i + 1]!;
    if (marker === EOI) return { marqueurs, apresFin: b.length - (i + 2) };
    marqueurs.push(marker);
    i += 2 + ((b[i + 2]! << 8) | b[i + 3]!);
    if (marker === SOS) {
      while (i + 1 < b.length && !(b[i] === 0xff && b[i + 1] !== 0x00 && !(b[i + 1]! >= 0xd0 && b[i + 1]! <= 0xd7))) i += 1;
    }
  }
  throw new Error('no EOI');
}

/** The body the media service received is the picture alone: no APP1, no APP13, no other container segment, nothing after EOI. */
function nette(body: Uint8Array, image: Uint8Array): void {
  const { marqueurs, apresFin } = segmentsDe(body);
  expect(marqueurs.filter((x) => x === 0xe1 || x === 0xed), 'APP1 (Exif, XMP) or APP13 (IPTC) reached the media service').toEqual([]);
  expect(marqueurs, 'only the picture’s own segments').toEqual([0xdb, 0xc2, 0xc4, SOS, 0xc4, SOS]);
  expect(apresFin, 'bytes after the end of the image').toBe(0);
  expect(Buffer.from(body).equals(Buffer.from(image)), 'byte for byte, the picture the phone encoded').toBe(true);
}

let ecran: Screen | null = null;

beforeEach(() => {
  vi.resetModules();
  __resetFiles();
  __modeChargement(null);
  wiredEnv();
});
afterEach(() => {
  ecran?.unmount();
  ecran = null;
  armerManipulateur(null);
  armerAppareil(null);
});

describe('RENDU-RÉEL — the proof photo leaves the stall without camera metadata', () => {
  it('saved as a phone writes it, the photo goes, the media service receives the picture alone, and the send carries it', async () => {
    armerAppareil({ width: 1024, height: 768 });
    armerManipulateur({ source: { width: 1024, height: 768 }, conteneur: 'telephone' });
    const { s, w, m } = await aLEcart();
    ecran = s;
    await s.press('Prendre la photo');
    await jusqua(s, () => s.shows('Photo envoyée.'), '« Photo envoyée. »');

    expect(m.bodies, 'one upload').toHaveLength(1);
    nette(m.bodies[0]!, imagesManipulateur()[0]!);
    expect(m.refs, 'the media service stored it').toHaveLength(1);

    expect(s.canPress('Envoyer la vérification')).toBe(true);
    await s.press('Envoyer la vérification');
    const verif = w.calls.filter((c) => c.path === '/rider/verification');
    expect(verif.length, 'the next step was reached').toBeGreaterThan(0);
    expect(verif[0]!.body?.['evidenceBundleId'], 'the act carries the photo the media service stored').toBe(m.refs[0]);
    await jusqua(s, () => s.shows('Colis refusé. Le fournisseur garde le colis.'), 'the recorded answer');
  }, 20_000);

  it('a save that cannot be read to its end never leaves: the screen says so, the camera is offered again, and the next good shot goes and is carried by the send', async () => {
    armerAppareil({ width: 1024, height: 768 });
    armerManipulateur({ source: { width: 1024, height: 768 }, conteneur: 'illisible' });
    const { s, w, m } = await aLEcart();
    ecran = s;
    await s.press('Prendre la photo');
    await jusqua(s, () => s.shows("La photo n'est pas partie. Réessayez."), 'the failure sentence');

    expect(m.bodies, 'nothing reached the media service').toEqual([]);
    expect(s.shows('Photo envoyée.')).toBe(false);
    expect(s.shows('Un instant…'), 'the wait is over').toBe(false);
    expect(s.canPress('Prendre la photo'), 'the camera is offered again').toBe(true);

    armerManipulateur({ source: { width: 1024, height: 768 }, conteneur: 'telephone' });
    await s.press('Prendre la photo');
    await jusqua(s, () => s.shows('Photo envoyée.'), '« Photo envoyée. » on the second shot');
    expect(lancementsAppareil(), 'two shots, two cameras').toHaveLength(2);
    expect(m.bodies, 'one upload, the second shot').toHaveLength(1);
    nette(m.bodies[0]!, imagesManipulateur()[0]!);

    await s.press('Envoyer la vérification');
    const verif = w.calls.filter((c) => c.path === '/rider/verification');
    expect(verif.length, 'the next step was reached').toBeGreaterThan(0);
    expect(verif[0]!.body?.['evidenceBundleId'], 'the act carries the second shot').toBe(m.refs[0]);
    await jusqua(s, () => s.shows('Colis refusé. Le fournisseur garde le colis.'), 'the recorded answer');
  }, 20_000);
});
