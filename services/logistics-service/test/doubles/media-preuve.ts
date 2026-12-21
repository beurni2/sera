/**
 * ═══ STAND-IN — the media Worker's rider photo door, as Séra's logistics reaches it ═══
 *
 * Bound as `MEDIA_PREUVE` in the seam tests, in place of the Boutik+ media
 * Worker's `PreuveCoursier` entrypoint (reachable only through a service
 * binding: no URL, no key). Certified against that entrypoint as Boutik+
 * shipped it, beurni2/boutik-plus 1b4d5091cb2136dce37a8123c99023c7679bbd5a:
 * `worker/preuve-coursier.ts`, `handlePreuveCoursier` → `handleMediaUpload`
 * in `worker/index.ts`, the validator in `src/media.ts`, and that door's own
 * workerd test `test/preuve-coursier.e2e.test.ts`. The coordinator runs the
 * photo seam once against the real media bundle at integration; this
 * stand-in answers EXACTLY that door's contract, and nothing kinder.
 *
 * ═══ BOUNDS (it may never exceed them) ═══
 * · POST `/media` only. Any other method or path → `404 {"error":"not_found"}`,
 *   answered before the body is read.
 * · No bucket (`stockageDelie`, a mode the test sets) → `503 {"service":
 *   "media-service","status":"unavailable","reason":"storage_unbound"}`,
 *   answered before the body is read, as the real door does.
 * · The body is the raw bytes, read BOUNDED at 5 MiB (5 × 1024 × 1024, the
 *   media Worker's image ceiling; exactly 5 MiB passes): a declared length
 *   over it is refused unread, an undeclared one is counted as it streams and
 *   refused at the byte that crosses it → `400 {"error":"rejected",
 *   "reason":"too_large"}`.
 * · Then, in the real door's order: no bytes → `empty`; neither a JPEG
 *   (FF D8 FF) nor a PNG signature → `unsupported_type`; the test-set `refus`
 *   (`bad_dimensions` or `metadata_present`) → that reason. Each is
 *   `400 {"error":"rejected","reason":…}`: the five reasons the real door
 *   gives, and no other.
 * · Otherwise `201 {ref, contentType, width, height, byteLength, thumbToken}`:
 *   `ref` is `media/<uuid v4>`, fresh each time; `contentType` is `image/png`
 *   for a PNG signature, else `image/jpeg`; `width` and `height` are the
 *   test-set `dimensions`; `byteLength` is the bytes read; `thumbToken` is a
 *   fresh uuid.
 * · No other status, field or header. It reads no `X-Write-Key` and ignores
 *   `Content-Type`: its answer never depends on a header.
 * · It records every request it is handed — method, path, headers, and the
 *   bytes it read (`null` where the real door reads none) — and what it
 *   answered, so a test asks what Séra actually sent and compares what Séra
 *   gave back.
 *
 * ═══ WHAT IT CANNOT PROVE ═══
 * The real format sniffing, dimension measuring and metadata search (it
 * decides by two signatures and the modes above, and answers the dimensions
 * it is told), the real bucket (nothing is stored), and real timing.
 */

export const PHOTO_MAX = 5 * 1024 * 1024;

export type RefusPhoto = 'bad_dimensions' | 'metadata_present';

export interface RecuPreuve {
  readonly method: string;
  readonly path: string;
  readonly headers: Record<string, string>;
  /** The bytes it read: `null` where the real door reads none (another road, no bucket, a body past the bound). */
  readonly octets: Uint8Array | null;
  readonly reponse: { readonly status: number; readonly json: Record<string, unknown> };
}

export interface MediaPreuveStandIn {
  readonly fetch: (request: Request) => Promise<Response>;
  readonly recus: RecuPreuve[];
  stockageDelie: boolean;
  refus: RefusPhoto | null;
  dimensions: { width: number; height: number };
}

const JPEG = [0xff, 0xd8, 0xff];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const commencePar = (b: Uint8Array, sig: readonly number[]): boolean => sig.every((x, i) => b[i] === x);

async function lireBorne(request: Request, max: number): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get('Content-Length') ?? Number.NaN);
  if (Number.isFinite(declared) && declared > max) return null;
  if (request.body === null) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export function mediaPreuveStandIn(): MediaPreuveStandIn {
  const recus: RecuPreuve[] = [];
  const s: MediaPreuveStandIn = {
    recus,
    stockageDelie: false,
    refus: null,
    dimensions: { width: 1280, height: 960 },
    fetch: async (request: Request): Promise<Response> => {
      const url = new URL(request.url);
      const headers: Record<string, string> = {};
      request.headers.forEach((v, k) => {
        headers[k] = v;
      });
      const repondre = (status: number, json: Record<string, unknown>, octets: Uint8Array | null): Response => {
        recus.push({ method: request.method, path: url.pathname, headers, octets, reponse: { status, json } });
        return Response.json(json, { status });
      };
      const refuse = (reason: string, octets: Uint8Array | null): Response => repondre(400, { error: 'rejected', reason }, octets);
      if (request.method !== 'POST' || url.pathname !== '/media') return repondre(404, { error: 'not_found' }, null);
      if (s.stockageDelie) return repondre(503, { service: 'media-service', status: 'unavailable', reason: 'storage_unbound' }, null);
      const octets = await lireBorne(request, PHOTO_MAX);
      if (octets === null) return refuse('too_large', null);
      if (octets.byteLength === 0) return refuse('empty', octets);
      const png = commencePar(octets, PNG);
      if (!png && !commencePar(octets, JPEG)) return refuse('unsupported_type', octets);
      if (s.refus !== null) return refuse(s.refus, octets);
      return repondre(
        201,
        {
          ref: `media/${crypto.randomUUID()}`,
          contentType: png ? 'image/png' : 'image/jpeg',
          width: s.dimensions.width,
          height: s.dimensions.height,
          byteLength: octets.byteLength,
          thumbToken: crypto.randomUUID(),
        },
        octets,
      );
    },
  };
  return s;
}
