/**
 * ═══ THE MEDIA SERVICE'S CAMERA-METADATA CHECK, COPIED FOR THE PHOTO DOOR'S STAND-INS ═══
 *
 * Séra's photo door hands back the media service's answer as it came, and
 * Boutik+ `services/media-service` at 1b4d509 asks this of every JPEG
 * (`jpegMetadataVerdict`, `src/media.ts` l.218-245) once its frame size is
 * read (`ProductMediaService.upload`, l.756-758): a file it cannot walk is a
 * 400 `unsupported_type`, camera metadata a 400 `metadata_present`. Copied
 * here line for line, so that no stand-in of the door — the rider walks', and
 * custody's `test/rider-path.e2e.test.ts` — is kinder than the service.
 *
 * Metadata: ANY APP1 (Exif, XMP), ANY APP13 (IPTC), an APP2 « MPF », and ANY
 * byte after the end-of-image marker. Unwalkable: a byte between segments that
 * is not a marker, a marker carrying no length where a segment should stand,
 * a header that ends before any scan.
 *
 * ITS BOUND: the JPEG road only (the phone sends nothing else; the service's
 * PNG check is not copied). It proves a stand-in refuses what this copy of the
 * service refuses — not that the real door relays it (the delivery service's
 * own suite proves that), and not a later change on Boutik+'s side, which is
 * unseen here until this copy is certified again. Nothing about appearance.
 */
const be16 = (b: Uint8Array, at: number): number => (b[at]! << 8) | b[at + 1]!;
const startsWith = (b: Uint8Array, sig: readonly number[], at = 0): boolean => sig.every((byte, i) => b[at + i] === byte);

export function verdictMetadonnees(bytes: Uint8Array): 'clean' | 'metadata' | null {
  const n = bytes.length;
  let i = 2; // after SOI
  let scan = false;
  while (i + 2 <= n) {
    if (bytes[i] !== 0xff) return null;
    const marker = bytes[i + 1]!;
    // End of image: refused before any scan (a header that ends there); after one, nothing may follow.
    if (marker === 0xd9) return !scan ? null : i + 2 === n ? 'clean' : 'metadata';
    if (i + 4 > n) return null;
    if (marker === 0xff || marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) return null;
    if (marker === 0xe1 || marker === 0xed) return 'metadata';
    if (marker === 0xe2 && startsWith(bytes, [0x4d, 0x50, 0x46, 0x00], i + 4)) return 'metadata'; // « MPF\0 »
    i += 2 + be16(bytes, i + 2);
    if (marker !== 0xda) continue;
    scan = true;
    // The scan's data, up to the next marker that is not data.
    while (i < n) {
      if (bytes[i] !== 0xff) { i += 1; continue; }
      const suivant = bytes[i + 1];
      if (suivant === undefined) return 'clean';
      if (suivant === 0x00 || (suivant >= 0xd0 && suivant <= 0xd7) || suivant === 0xff) { i += suivant === 0xff ? 1 : 2; continue; }
      break;
    }
    if (i >= n) return 'clean';
  }
  return null;
}
