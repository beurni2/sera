/**
 * ═══ PORTE-TABLEAU-1 — A CEILING ON THE RIDER DOOR, PER ADDRESS ═══
 *
 * Every knock on logistics' rider door makes the one book hash the personal
 * code and look it up before anything else is judged. This bounds how many
 * knocks one address can make the book answer in a minute, with Cloudflare's
 * Rate Limiting binding (`[[ratelimits]]` in wrangler.toml): a per-colo count
 * keyed by the caller's address, nothing stored by us. It is asked FIRST,
 * before the book, so a knock past the ceiling costs the book nothing.
 *
 * Custody's `src/limite.ts` (PORTE-FICHIER-1), copied rather than imported:
 * this Worker does not depend on custody's package.
 *
 * Many riders sit behind ONE carrier address in Ouagadougou, so the ceiling is
 * a ceiling per neighbourhood; wrangler.toml carries the arithmetic.
 *
 * FAIL OPEN, BY LAW: no binding, or a binding that throws, leaves the door
 * open — a platform hiccup must never stop a rider reaching his course.
 */

/** The binding's shape (workers-types `RateLimit`), as this module uses it. */
export interface Limiteur {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/** The caller as Cloudflare names it — set by the edge, never by the client. */
export const CLE_SANS_ADRESSE = 'sans-adresse';
export function cleAppelant(request: Request, groupes = 4): string {
  const adresse = request.headers.get('CF-Connecting-IP');
  return adresse === null ? CLE_SANS_ADRESSE : cleAdresse(adresse, groupes);
}

/**
 * An IPv6 client owns a whole /64, so keyed on the full address a deliberate
 * caller would never meet the ceiling; keyed on the /64 it is one caller.
 * IPv4 — every Burkina mobile network today, behind carrier NAT — is the
 * address itself. The SOS count per address keys IPv6 on its /48 (3 groups,
 * founder choice 2026-12-08); the rider door's ceiling stays on the /64.
 */
export function cleAdresse(adresse: string, groupes = 4): string {
  if (!adresse.includes(':') || adresse.includes('.')) return adresse;
  const [tete = '', queue = ''] = adresse.split('::');
  const gauche = tete === '' ? [] : tete.split(':');
  const droite = queue === '' ? [] : queue.split(':');
  const zeros = Array.from({ length: Math.max(8 - gauche.length - droite.length, 0) }, () => '0');
  return [...gauche, ...zeros, ...droite]
    .slice(0, groupes)
    .map((g) => g.toLowerCase().replace(/^0+(?=.)/, ''))
    .join(':') + `::/${groupes * 16}`;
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
 *  reads a 429 as « réessayez dans un moment », never as a wrong code. */
export function refusLimite(): Response {
  return Response.json({ ok: false, reason: 'too_many_requests' }, { status: 429, headers: { 'Retry-After': String(RETRY_AFTER_S) } });
}
