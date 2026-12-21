import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExifLeakError, jpegCarriesExif, stripJpegMetadata } from '../src/net/jpeg-metadata';
import { expoPhotoSource } from '../src/net/expoPhotoSource';
import { httpEvidenceCapture } from '../src/net/evidence-capture';
import { createManualConnectivity } from '../src/offline/connectivity';
import { armerManipulateur, jpegEnConteneur, octetsBornes, sauvegardesManipulateur, type Conteneur } from './doubles/expo-image-manipulator';
import { armerAppareil } from './doubles/expo-image-picker';

/**
 * ═══ THE POST-CONDITION ON THE PROOF PHOTO'S BYTES CAN FAIL — AND DOES ═══
 *
 * `expoPhotoSource.capture` ends in `assertExifFree` on the exact bytes it
 * returns. The strip before it is our own, so on a phone it never leaves an
 * APP1 or APP13 behind — which is why no other test can see whether the
 * check is still there.
 *
 * THE SEAM (Boutik+'s, `test/exif-post-condition.test.ts`): in this file
 * only, the module mock below replaces ONE export of `src/net/jpeg-metadata.ts`,
 * `stripJpegMetadata`, with a strip that removes nothing. `assertExifFree`
 * and every line of `expoPhotoSource.ts` stay real. The manipulator is the
 * native double, armed to save as a phone writes (Exif with a GPS block,
 * XMP, IPTC). So the bytes reaching the check still carry them, and it must
 * throw. In one case the stand-in strip hands on a plain save with one IPTC
 * segment put back, and nothing else. This is not a walk: no walk ever
 * replaces app code.
 */

const seam = vi.hoisted(() => ({ strip: (bytes: Uint8Array): Uint8Array => bytes }));

vi.mock('../src/net/jpeg-metadata', async (importOriginal) => {
  const reel = await importOriginal<typeof import('../src/net/jpeg-metadata')>();
  return { ...reel, stripJpegMetadata: (bytes: Uint8Array): Uint8Array => seam.strip(bytes) };
});

function armer(conteneur: Conteneur): void {
  armerAppareil({ width: 1024, height: 768 });
  armerManipulateur({ source: { width: 1024, height: 768 }, conteneur });
}

afterEach(() => {
  armerManipulateur(null);
  armerAppareil(null);
  seam.strip = (bytes) => bytes;
});

/** The markers before the scan, in order. */
function enTete(b: Uint8Array): number[] {
  const m: number[] = [];
  let i = 2;
  while (i + 3 < b.length && b[i] === 0xff && b[i + 1] !== 0xda) {
    m.push(b[i + 1]!);
    i += 2 + ((b[i + 2]! << 8) | b[i + 3]!);
  }
  return m;
}

describe('the seam is in place: a strip that leaves the metadata behind', () => {
  it('the bytes it hands on still carry the APP1, so only the post-condition stands in the way', () => {
    const { fichier } = jpegEnConteneur(1024, 768, octetsBornes(1024, 768, 0.6), 'telephone');
    expect(stripJpegMetadata(fichier)).toBe(fichier);
    expect(jpegCarriesExif(stripJpegMetadata(fichier))).toBe(true);
  });
});

describe('the post-condition on the bytes the photo source returns', () => {
  it('refuses a save that still carries Exif, XMP and IPTC: the capture fails as a metadata leak, and nothing is sent', async () => {
    armer('telephone');
    const erreur = await expoPhotoSource.capture().then(() => null, (e: unknown) => e);
    expect(erreur, 'the post-condition must refuse the bytes').toBeInstanceOf(ExifLeakError);
    expect((erreur as ExifLeakError).detail, 'refused as a metadata leak, not as unreadable bytes').toBe('exif_leak');

    armer('telephone');
    const postes: unknown[] = [];
    const port = httpEvidenceCapture('https://logistics.test', expoPhotoSource, createManualConnectivity('online'), async (_url, init) => {
      postes.push(init?.body);
      return Response.json({ ref: 'media/00000000-0000-4000-8000-00000000c0de', contentType: 'image/jpeg' }, { status: 201 });
    });
    await expect(port.captureAndUpload('SR-ABCD-EFGH-JKMN')).rejects.toBeInstanceOf(ExifLeakError);
    expect(postes, 'nothing was sent').toEqual([]);
  });

  it('refuses a save whose only metadata is one APP13 (IPTC), with no APP1 anywhere: the capture still fails as a metadata leak', async () => {
    // « Photoshop 3.0 » and its end byte: 14 bytes, so the segment's length is 16.
    const iptc = [0xff, 0xed, 0x00, 0x10, ...Buffer.from('Photoshop 3.0\0', 'latin1')];
    const vus: Uint8Array[] = [];
    seam.strip = (bytes) => {
      const avec = Uint8Array.from([0xff, 0xd8, ...iptc, ...bytes.subarray(2)]);
      vus.push(avec);
      return avec;
    };
    armer('nu');
    const erreur = await expoPhotoSource.capture().then(() => null, (e: unknown) => e);
    expect(vus.map((b) => enTete(b).filter((m) => m >= 0xe0 && m <= 0xef)), 'one APP13 and no other APP segment reached the check').toEqual([[0xed]]);
    expect(erreur, 'the post-condition must refuse the bytes').toBeInstanceOf(ExifLeakError);
    expect((erreur as ExifLeakError).detail).toBe('exif_leak');
  });

  it('control: a save that carries nothing but the picture passes, and is returned as saved', async () => {
    armer('nu');
    const bytes = await expoPhotoSource.capture();
    expect(bytes).not.toBeNull();
    expect(Buffer.from(bytes!).equals(Buffer.from(sauvegardesManipulateur()[0]!))).toBe(true);
  });
});
