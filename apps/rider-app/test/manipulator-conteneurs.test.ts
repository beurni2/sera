import { afterEach, describe, expect, it } from 'vitest';
import {
  ImageManipulator,
  SaveFormat,
  armerManipulateur,
  imagesManipulateur,
  jpegEnConteneur,
  octetsBornes,
  sauvegardesManipulateur,
} from './doubles/expo-image-manipulator';

/**
 * ═══ THE MANIPULATOR DOUBLE'S CONTAINERS, CERTIFIED: each carries what it claims ═══
 *
 * A container that only SAID it held an Exif GPS block, an ICC profile, IPTC,
 * a comment, metadata between progressive scans and bytes after EOI would let
 * a strip look complete while it removed nothing. So each is walked here by a
 * reader written for this file alone (never the app's), and every segment it
 * claims is found, at its place, with its identifier — the GPS block read down
 * to its rationals, all zero. The unreadable save is shown to run past its
 * own end, and the picture alone is shown to be the file minus its container.
 */

type Segment = { readonly marker: number; readonly at: number; readonly longueur: number; readonly corps: Uint8Array };
type Marche = {
  readonly segments: readonly Segment[];
  readonly fin: number | null;
  readonly apresFin: Uint8Array;
  readonly deborde: Segment | null;
};

const SOS = 0xda;
const EOI = 0xd9;

/** Walks a JPEG's segments, scans' data skipped; stops at EOI or at a segment that runs past the end. */
function marcher(b: Uint8Array): Marche {
  expect([b[0], b[1]], 'starts with SOI').toEqual([0xff, 0xd8]);
  const segments: Segment[] = [];
  let i = 2;
  while (i + 1 < b.length) {
    expect(b[i], `a marker at ${i}`).toBe(0xff);
    const marker = b[i + 1]!;
    if (marker === EOI) return { segments, fin: i, apresFin: b.subarray(i + 2), deborde: null };
    const longueur = (b[i + 2]! << 8) | b[i + 3]!;
    const seg = { marker, at: i, longueur, corps: b.subarray(i + 4, Math.min(b.length, i + 2 + longueur)) };
    if (i + 2 + longueur > b.length) return { segments, fin: null, apresFin: new Uint8Array(0), deborde: seg };
    segments.push(seg);
    i += 2 + longueur;
    if (marker === SOS) {
      while (i + 1 < b.length && !(b[i] === 0xff && b[i + 1] !== 0x00 && !(b[i + 1]! >= 0xd0 && b[i + 1]! <= 0xd7))) i += 1;
    }
  }
  return { segments, fin: null, apresFin: new Uint8Array(0), deborde: null };
}

const texte = (u: Uint8Array, n?: number): string => Buffer.from(n === undefined ? u : u.subarray(0, n)).toString('latin1');
const u16 = (u: Uint8Array, at: number): number => u[at]! | (u[at + 1]! << 8);
const u32 = (u: Uint8Array, at: number): number => (u[at]! | (u[at + 1]! << 8) | (u[at + 2]! << 16) | (u[at + 3]! << 24)) >>> 0;

/** The GPS IFD an Exif APP1 body points to: tag → [type, count, the value or its rationals]. */
function gpsDe(corps: Uint8Array): Map<number, readonly number[]> {
  expect(texte(corps, 6)).toBe('Exif\0\0');
  const tiff = corps.subarray(6);
  expect(texte(tiff, 4), 'little-endian TIFF').toBe('II*\0');
  const ifd0 = u32(tiff, 4);
  const entrees = (at: number) => Array.from({ length: u16(tiff, at) }, (_, k) => {
    const e = at + 2 + 12 * k;
    return { tag: u16(tiff, e), type: u16(tiff, e + 2), count: u32(tiff, e + 4), valeur: u32(tiff, e + 8), brut: tiff.subarray(e + 8, e + 12) };
  });
  const pointeur = entrees(ifd0).find((e) => e.tag === 0x8825);
  expect(pointeur, 'IFD0 points to a GPS IFD').toBeDefined();
  const out = new Map<number, readonly number[]>();
  for (const e of entrees(pointeur!.valeur)) {
    if (e.type === 5) out.set(e.tag, Array.from({ length: e.count * 2 }, (_, k) => u32(tiff, e.valeur + 4 * k)));
    else out.set(e.tag, [...e.brut.subarray(0, e.count)]);
  }
  return out;
}

afterEach(() => armerManipulateur(null));

describe('the manipulator double\'s containers carry what they claim', () => {
  const [W, H] = [1024, 768];
  const total = octetsBornes(W, H, 0.6);

  it('bare (unarmed): the priced frame alone, nothing before it, nothing after EOI', () => {
    const { fichier, image } = jpegEnConteneur(W, H, total, 'nu');
    const m = marcher(fichier);
    expect(m.segments.map((s) => s.marker)).toEqual([0xdb, 0xc0, 0xc4, SOS]);
    expect(m.fin).toBe(fichier.length - 2);
    expect(m.apresFin.length).toBe(0);
    expect(Buffer.from(image).equals(Buffer.from(fichier))).toBe(true);
    expect(fichier.length).toBe(total);
  });

  it('as a phone writes it: APP0, Exif with a GPS block of zeros, ICC, IPTC and a comment before a progressive frame, XMP and a comment between its scans, bytes after EOI', () => {
    const { fichier, image } = jpegEnConteneur(W, H, total, 'telephone');
    const m = marcher(fichier);
    expect(m.deborde).toBeNull();
    expect(m.segments.map((s) => s.marker), 'every segment, in its place').toEqual([0xe0, 0xe1, 0xe2, 0xed, 0xfe, 0xdb, 0xc2, 0xc4, SOS, 0xe1, 0xfe, 0xc4, SOS]);
    const [jfif, exif, icc, iptc, com, , sof, , , xmp, com2] = m.segments;
    expect(texte(jfif!.corps, 5)).toBe('JFIF\0');
    const gps = gpsDe(exif!.corps);
    expect([...gps.keys()].sort()).toEqual([1, 2, 3, 4]);
    expect(gps.get(1)).toEqual([0x4e, 0]);
    expect(gps.get(3)).toEqual([0x45, 0]);
    expect(gps.get(2), 'latitude 0/1 0/1 0/1').toEqual([0, 1, 0, 1, 0, 1]);
    expect(gps.get(4), 'longitude 0/1 0/1 0/1').toEqual([0, 1, 0, 1, 0, 1]);
    expect(texte(icc!.corps, 12)).toBe('ICC_PROFILE\0');
    expect(texte(icc!.corps.subarray(14 + 36), 4), 'an ICC profile header').toBe('acsp');
    expect(texte(iptc!.corps, 14)).toBe('Photoshop 3.0\0');
    expect(texte(iptc!.corps.subarray(14), 4)).toBe('8BIM');
    expect([iptc!.corps[18], iptc!.corps[19]], 'the IPTC resource').toEqual([0x04, 0x04]);
    expect(iptc!.corps[26], 'an IPTC record').toBe(0x1c);
    expect(texte(com!.corps)).toBe('commentaire-essai');
    expect(sof!.corps[0], 'progressive (SOF2), 8-bit').toBe(8);
    expect(texte(xmp!.corps, 29)).toBe('http://ns.adobe.com/xap/1.0/\0');
    expect(texte(xmp!.corps)).toContain('GPSLatitude="0,0.0N"');
    expect(texte(com2!.corps)).toBe('entre-deux-passes');
    expect(m.fin).not.toBeNull();
    expect(texte(m.apresFin)).toBe('octets-apres-fin-essai');

    // The picture alone is the file with every container segment and the bytes after EOI taken out.
    const garde = new Set([0xdb, 0xc2, 0xc4, SOS]);
    const morceaux: Uint8Array[] = [fichier.subarray(0, 2)];
    const tous = m.segments;
    for (let k = 0; k < tous.length; k++) {
      if (!garde.has(tous[k]!.marker)) continue;
      const fin = k + 1 < tous.length ? tous[k + 1]!.at : m.fin!;
      morceaux.push(fichier.subarray(tous[k]!.at, tous[k]!.marker === SOS ? fin : tous[k]!.at + 2 + tous[k]!.longueur));
    }
    morceaux.push(fichier.subarray(m.fin!, m.fin! + 2));
    expect(Buffer.concat(morceaux).equals(Buffer.from(image))).toBe(true);
    expect(image.length, 'the price is the picture\'s').toBe(total);
    expect(fichier.length).toBeGreaterThan(total);
  });

  it('unreadable: the picture\'s scans, then an Exif APP1 that runs past the last byte, and no EOI', () => {
    const { fichier, image } = jpegEnConteneur(W, H, total, 'illisible');
    const m = marcher(fichier);
    expect(m.fin, 'no EOI').toBeNull();
    expect(m.segments.map((s) => s.marker)).toEqual([0xe0, 0xdb, 0xc2, 0xc4, SOS, 0xc4, SOS]);
    expect(m.deborde?.marker).toBe(0xe1);
    expect(texte(m.deborde!.corps, 6)).toBe('Exif\0\0');
    expect(m.deborde!.at + 2 + m.deborde!.longueur, 'runs past the end').toBeGreaterThan(fichier.length);
    // Between the APP0 and the overrunning APP1 lies the picture itself, SOI and EOI aside.
    const dedans = fichier.subarray(m.segments[1]!.at, m.deborde!.at);
    expect(Buffer.from(dedans).equals(Buffer.from(image.subarray(2, image.length - 2)))).toBe(true);
    expect([image[image.length - 2], image[image.length - 1]], 'the picture alone does end in EOI').toEqual([0xff, EOI]);
  });

  it('through the double\'s own save: the file comes back as base64, and the picture alone is recorded beside it', async () => {
    for (const conteneur of ['nu', 'telephone', 'illisible'] as const) {
      armerManipulateur({ source: { width: W, height: H }, conteneur });
      const ctx = ImageManipulator.manipulate('file:///essai.jpg');
      const rendu = await ctx.renderAsync();
      const sauve = await rendu.saveAsync({ compress: 0.6, format: SaveFormat.JPEG, base64: true });
      const attendu = jpegEnConteneur(W, H, total, conteneur);
      expect(Buffer.from(sauve.base64!, 'base64').equals(Buffer.from(attendu.fichier)), conteneur).toBe(true);
      expect(Buffer.from(sauvegardesManipulateur()[0]!).equals(Buffer.from(attendu.fichier)), conteneur).toBe(true);
      expect(Buffer.from(imagesManipulateur()[0]!).equals(Buffer.from(attendu.image)), conteneur).toBe(true);
    }
  });
});
