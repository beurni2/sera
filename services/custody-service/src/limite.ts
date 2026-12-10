/**
 * ═══ PORTE-FICHIER-1 — A CEILING ON THE RIDER DOOR, PER ADDRESS ═══
 *
 * Every knock on custody's rider door asks logistics' one book who the code
 * belongs to before anything else is judged. This bounds how many knocks one
 * address can make in a minute, with Cloudflare's Rate Limiting binding
 * (`[[ratelimits]]` in wrangler.toml): a per-colo count keyed by the caller's
 * address, nothing stored by us. It is asked FIRST, before logistics, so a
 * knock past the ceiling costs logistics nothing.
 *
 * The house pattern (Shop+'s storefront `src/limite.ts`), copied rather than
 * imported: the three apps never share runtime code across repositories.
 *
 * Many riders sit behind ONE carrier address in Ouagadougou, so the ceiling is
 * a ceiling per neighbourhood; wrangler.toml carries the arithmetic.
 *
 * FAIL OPEN, BY LAW: no binding, or a binding that throws, leaves the door
 * open — a platform hiccup must never stop a rider handing over a parcel.
 */

/** The binding's shape (workers-types `RateLimit`), as this module uses it. */
export interface Limiteur {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/** The caller as Cloudflare names it — set by the edge, never by the client. */
export const CLE_SANS_ADRESSE = 'sans-adresse';
export function cleAppelant(request: Request): string {
  const adresse = request.headers.get('CF-Connecting-IP');
  return adresse === null ? CLE_SANS_ADRESSE : cleAdresse(adresse);
}

/**
 * An IPv6 client can take a new address inside his network's block at will,
 * so keyed on the full address a deliberate caller would never meet the
 * ceiling; keyed on its first 48 bits it is one caller (founder's card
 * 2026-12-09, as logistics' SOS count). IPv4 — every Burkina mobile network
 * today, behind carrier NAT — is the address itself.
 */
export function cleAdresse(adresse: string): string {
  if (!adresse.includes(':') || adresse.includes('.')) return adresse;
  const [tete = '', queue = ''] = adresse.split('::');
  const gauche = tete === '' ? [] : tete.split(':');
  const droite = queue === '' ? [] : queue.split(':');
  const zeros = Array.from({ length: Math.max(8 - gauche.length - droite.length, 0) }, () => '0');
  return [...gauche, ...zeros, ...droite]
    .slice(0, 3)
    .map((g) => g.toLowerCase().replace(/^0+(?=.)/, ''))
    .join(':') + '::/48';
}

/** Is this request within the ceiling? Open when no ceiling exists or it cannot be asked. */
export async function admis(limiteur: Limiteur | undefined, request: Request): Promise<boolean> {
  if (limiteur === undefined) return true;
  try {
    return (await limiteur.limit({ key: cleAppelant(request) })).success;
  } catch {
    return true;
  }
}

export const RETRY_AFTER_S = 60;

/** The refusal in the rider door's own `{ ok, reason }` shape — the rider app
 *  reads a 429 as « Séra ne répond pas, réessayez », never as a wrong code. */
export function refusLimite(): Response {
  return Response.json({ ok: false, reason: 'too_many_requests' }, { status: 429, headers: { 'Retry-After': String(RETRY_AFTER_S) } });
}
