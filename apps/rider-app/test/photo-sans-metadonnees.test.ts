import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { expoPhotoSource } from '../src/net/expoPhotoSource';
import { httpEvidenceCapture, type PhotoSource } from '../src/net/evidence-capture';
import { createManualConnectivity } from '../src/offline/connectivity';
import { armerManipulateur, imagesManipulateur, sauvegardesManipulateur, type Conteneur } from './doubles/expo-image-manipulator';
import { armerAppareil } from './doubles/expo-image-picker';

/**
 * ═══ THE PROOF PHOTO LEAVES THE PHONE WITHOUT CAMERA METADATA ═══
 *
 * A phone's save can carry far more than the picture: an Exif block with a
 * GPS position, an XMP packet (GPS again), IPTC, an ICC profile, comments,
 * and bytes after the end of the image. None of it is the act's to send. The
 * camera is asked for no EXIF, but what the manipulator writes back is the
 * phone's to decide — so what leaves is checked on the bytes themselves.
 *
 * Driven through the app's own capture and its own upload port: the camera
 * and the manipulator are the native doubles, and only the network is faked,
 * as a recorder that stores the body and answers as Séra's photo door relays
 * the media service.
 * The capture is wrapped to RECORD what it returns, never to change it.
 */

const SOS = 0xda;
const EOI = 0xd9;
const CODE = 'SR-ABCD-EFGH-JKMN';

/** A walk of the segments of a JPEG, written for this file alone: markers in order, and what follows EOI. */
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

const texte = (u: Uint8Array): string => Buffer.from(u).toString('latin1');

/** The upload port over the real capture, with a recorder for a network. */
function capturer(): { port: ReturnType<typeof httpEvidenceCapture>; rendus: Uint8Array[]; postes: Uint8Array[] } {
  const rendus: Uint8Array[] = [];
  const postes: Uint8Array[] = [];
  const enregistree: PhotoSource = {
    async capture() {
      const bytes = await expoPhotoSource.capture();
      if (bytes instanceof Uint8Array) rendus.push(bytes);
      return bytes;
    },
  };
  const fetchFn = async (input: string, init?: RequestInit): Promise<Response> => {
    expect(input).toBe('https://logistics.test/rider/photo');
    postes.push(init?.body as unknown as Uint8Array);
    return new Response(JSON.stringify({ ref: 'media/00000000-0000-4000-8000-00000000c0de', contentType: 'image/jpeg' }), { status: 201 });
  };
  return { port: httpEvidenceCapture('https://logistics.test', enregistree, createManualConnectivity('online'), fetchFn), rendus, postes };
}

function armer(conteneur: Conteneur): void {
  armerAppareil({ width: 1024, height: 768 });
  armerManipulateur({ source: { width: 1024, height: 768 }, conteneur });
}

afterEach(() => {
  armerManipulateur(null);
  armerAppareil(null);
});

describe('the proof photo leaves the phone without camera metadata', () => {
  it('saved as a phone writes it, what the capture returns and what is posted is the picture alone: no Exif, no XMP, no IPTC, no ICC, no comment, nothing after its end', async () => {
    armer('telephone');
    const { port, rendus, postes } = capturer();
    const outcome = await port.captureAndUpload(CODE);

    const sauve = sauvegardesManipulateur()[0]!;
    expect(texte(sauve), 'the phone’s save did carry a GPS block').toContain('Exif\0\0');

    expect(outcome.ok, JSON.stringify(outcome)).toBe(true);
    expect(rendus, 'one capture').toHaveLength(1);
    expect(postes, 'one upload').toHaveLength(1);
    const [rendu, poste] = [rendus[0]!, postes[0]!];
    expect(Buffer.from(poste).equals(Buffer.from(rendu)), 'what is posted is what the capture returned').toBe(true);

    const { marqueurs, apresFin } = segmentsDe(poste);
    expect(marqueurs.filter((m) => m === 0xe1 || m === 0xed), 'APP1 (Exif, XMP) or APP13 (IPTC) left the phone').toEqual([]);
    expect(marqueurs, 'only the picture’s own segments, in their order').toEqual([0xdb, 0xc2, 0xc4, SOS, 0xc4, SOS]);
    expect(apresFin, 'bytes after the end of the image').toBe(0);
    for (const trace of ['Exif', 'http://ns.adobe.com', 'Photoshop 3.0', 'ICC_PROFILE', 'commentaire-essai', 'entre-deux-passes', 'octets-apres-fin-essai']) {
      expect(texte(poste), trace).not.toContain(trace);
    }
    expect(Buffer.from(poste).equals(Buffer.from(imagesManipulateur()[0]!)), 'byte for byte, the picture the phone encoded').toBe(true);

    if (!outcome.ok) throw new Error('unreachable');
    expect(outcome.sha256, 'the hash is of the bytes that left').toBe(createHash('sha256').update(poste).digest('hex'));
  });

  it('a save that cannot be walked to its end never leaves: the capture fails and nothing is posted', async () => {
    armer('illisible');
    const { port, postes } = capturer();
    await expect(port.captureAndUpload(CODE)).rejects.toThrow();
    expect(postes, 'nothing was posted').toEqual([]);
  });

  it('a save that carries nothing but the picture leaves byte-identical to it', async () => {
    armer('nu');
    const { port, postes } = capturer();
    const outcome = await port.captureAndUpload(CODE);
    expect(outcome.ok, JSON.stringify(outcome)).toBe(true);
    expect(Buffer.from(postes[0]!).equals(Buffer.from(sauvegardesManipulateur()[0]!))).toBe(true);
  });
});
