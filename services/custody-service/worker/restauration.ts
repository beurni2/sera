/**
 * ═══ RESTAURATION — one stored object brought back to an earlier moment ═══
 *
 * Execution Contract §7.4 names « point-in-time recovery · … · Durable Object
 * recovery » and says « A backup never restored in a drill does not count ».
 * Cloudflare keeps 30 days of every SQLite-backed object; this file is the
 * whole of the road to it, in two halves:
 *
 *   · THE OBJECT SIDE (`repondreRestauration`) — every SQLite-backed class here
 *     answers `/__restauration/*` FIRST in its `fetch`, before its own routes,
 *     its load and its integrity check: a file whose ledger no longer checks
 *     out is exactly the file that may need a rewind. It reads a bookmark, asks
 *     for a restore on the next start, or restarts. It writes no custody fact,
 *     no seal, no event.
 *   · THE DOOR (`porteRestauration`) — `POST /ops/restauration` on this Worker,
 *     behind `RESTAURATION_CLE`, checked by the router before it gets here.
 *     Every field is checked before any object is touched. Once they pass, the
 *     object is named by its fingerprint alone (the service's line and every
 *     2xx answer), so a later look can be matched to an earlier rewind.
 *
 * Miniflare cannot restore (« The PITR API is not supported in local
 * development »): its storage answers the zero bookmark and refuses the other
 * two calls, and this answers that refusal 501 — never a made-up bookmark.
 */

export const PREFIXE_RESTAURATION = '/__restauration/';

/**
 * The classes the door opens, by binding name — a constant, never read from
 * env. PACKAGE_CLAIM is SQLite-backed and carries the object side, but no door
 * reaches it: rewinding a package's claim alone could free the package while
 * its custody file still holds it, and let a second order open custody over
 * the same package (SE-I04, Law #3).
 */
export const CLASSES_RESTAURATION = ['CUSTODY'] as const;
type Classe = (typeof CLASSES_RESTAURATION)[number];

const ACTES: readonly string[] = ['regarder', 'restaurer', 'redemarrer'];
const CHAMPS: readonly string[] = ['classe', 'nom', 'action', 'instant', 'marque'];
/** A bookmark as Cloudflare's storage API writes one. */
const FORME_MARQUE = /^[0-9a-f]{8}-[0-9a-f]{8}-[0-9a-f]{8}-[0-9a-f]{32}$/;
/** ISO 8601 in UTC, to the second or the millisecond. */
const FORME_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const NOM_MAX = 200;
const AVANCE_MAX_MS = 60_000;
/** Cloudflare keeps 30 days; a moment older than that has no bookmark. */
const RECUL_MAX_MS = 30 * 24 * 60 * 60 * 1000;

const indisponible = (): Response => Response.json({ ok: false, raison: 'restauration_indisponible' }, { status: 501 });
/** The reason the object gives its own abort: the door reads it back to know the restart was this one. */
const RAISON_REDEMARRAGE = 'restauration';

/** The object side. Its caller is the door below; nothing else can address the prefix. */
export async function repondreRestauration(state: DurableObjectState, request: Request): Promise<Response> {
  const acte = new URL(request.url).pathname.slice(PREFIXE_RESTAURATION.length);
  if (request.method !== 'POST' || !ACTES.includes(acte)) {
    return Response.json({ ok: false, raison: 'introuvable' }, { status: 404 });
  }
  const corps = ((await request.json().catch(() => null)) ?? {}) as { instant?: unknown; marque?: unknown };
  if (acte === 'redemarrer') {
    state.abort(RAISON_REDEMARRAGE);
    // abort() does not return; if it ever did, nothing restarted, and the answer must not say so.
    return Response.json({ ok: false, raison: 'redemarrage_non_fait' }, { status: 500 });
  }
  try {
    if (acte === 'restaurer') {
      // No abort here: the bookmark that undoes this must reach the caller first.
      const retour = await state.storage.onNextSessionRestoreBookmark(corps.marque as string);
      return Response.json({ ok: true, retour });
    }
    const maintenant = await state.storage.getCurrentBookmark();
    if (typeof corps.instant !== 'string') return Response.json({ ok: true, maintenant });
    const aInstant = await state.storage.getBookmarkForTime(new Date(corps.instant));
    return Response.json({ ok: true, maintenant, aInstant });
  } catch {
    return indisponible();
  }
}

/** Every path naming the object side — as it came, or once decoded — is closed before any key or route. */
export function cheminRestauration(pathname: string): boolean {
  if (pathname.includes(PREFIXE_RESTAURATION)) return true;
  try {
    return decodeURIComponent(pathname).includes(PREFIXE_RESTAURATION);
  } catch {
    // Not decodable, so no layer below decodes it either: the raw form was the whole question.
    return false;
  }
}

interface Demande {
  classe: Classe;
  nom: string;
  action: string;
  instant?: string;
  marque?: string;
}

const champInvalide = (champ: string): Response => Response.json({ ok: false, raison: 'champ_invalide', champ }, { status: 400 });

/** SHA-256 of `<classe>:<nom>` in UTF-8, lowercase hex: the same object always gives the same value, and the value never gives the name back. */
export async function empreinteDe(classe: string, nom: string): Promise<string> {
  const octets = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${classe}:${nom}`)));
  return Array.from(octets, (o) => o.toString(16).padStart(2, '0')).join('');
}

/**
 * The stub call failing because the object aborted itself for the rewind, as
 * this runtime hands it to the caller (measured: its reason as the message,
 * and the reset mark). A thrown error has no reset mark; another reset has
 * another reason — neither is a restart this door asked for.
 */
function redemarrageConfirme(e: unknown): boolean {
  return e instanceof Error && e.message === RAISON_REDEMARRAGE && (e as { durableObjectReset?: unknown }).durableObjectReset === true;
}

function instantRecevable(v: unknown, maintenant: number): boolean {
  if (typeof v !== 'string' || !FORME_INSTANT.test(v)) return false;
  const t = Date.parse(v);
  // The round trip refuses a date the parser bends (30 February, 24:00): the door looks up only the moment typed.
  if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 19) !== v.slice(0, 19)) return false;
  return t <= maintenant + AVANCE_MAX_MS && t >= maintenant - RECUL_MAX_MS;
}

async function lireDemande(request: Request): Promise<Demande | Response> {
  let corps: unknown;
  try {
    corps = JSON.parse(await request.text());
  } catch {
    corps = null;
  }
  if (corps === null || typeof corps !== 'object' || Array.isArray(corps)) {
    return Response.json({ ok: false, raison: 'corps_invalide' }, { status: 400 });
  }
  const c = corps as Record<string, unknown>;
  const inconnu = Object.keys(c).find((k) => !CHAMPS.includes(k));
  if (inconnu !== undefined) return Response.json({ ok: false, raison: 'champ_inconnu', champ: inconnu }, { status: 400 });
  const { classe, nom, action, instant, marque } = c;
  if (typeof classe !== 'string' || !(CLASSES_RESTAURATION as readonly string[]).includes(classe)) return champInvalide('classe');
  if (typeof nom !== 'string' || nom === '' || nom.length > NOM_MAX) return champInvalide('nom');
  if (typeof action !== 'string' || !ACTES.includes(action)) return champInvalide('action');
  if ('instant' in c && (action !== 'regarder' || !instantRecevable(instant, Date.now()))) return champInvalide('instant');
  if (action === 'restaurer' ? !(typeof marque === 'string' && FORME_MARQUE.test(marque)) : 'marque' in c) return champInvalide('marque');
  return {
    classe: classe as Classe,
    nom,
    action,
    ...(typeof instant === 'string' ? { instant } : {}),
    ...(typeof marque === 'string' ? { marque } : {}),
  };
}

/**
 * The door, once the router has checked the key and the method. `resolu`
 * learns the class, the act and the fingerprint only once the whole body has
 * passed, so the request line never carries a refused caller's choice — and
 * never the name.
 */
export async function porteRestauration(
  request: Request,
  env: Readonly<Record<Classe, DurableObjectNamespace>>,
  resolu: { classe?: string; action?: string; empreinte?: string },
): Promise<Response> {
  const demande = await lireDemande(request);
  if (demande instanceof Response) return demande;
  const empreinte = await empreinteDe(demande.classe, demande.nom);
  resolu.classe = demande.classe;
  resolu.action = demande.action;
  resolu.empreinte = empreinte;
  const ns = env[demande.classe];
  const stub = ns.get(ns.idFromName(demande.nom));
  const corps =
    demande.action === 'restaurer' ? { marque: demande.marque } : demande.instant !== undefined ? { instant: demande.instant } : {};
  const interne = new Request(`https://restauration${PREFIXE_RESTAURATION}${demande.action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(corps),
  });
  try {
    const res = await stub.fetch(interne);
    if (!res.ok) return res;
    return Response.json({ ...((await res.json()) as Record<string, unknown>), empreinte }, { status: res.status });
  } catch (e) {
    if (demande.action === 'redemarrer') {
      // A restart is the object going away under its own call — only that way, and no other, is the restart's answer.
      if (redemarrageConfirme(e)) return Response.json({ ok: true, redemarre: true, empreinte }, { status: 202 });
      return Response.json({ ok: false, raison: 'redemarrage_non_confirme' }, { status: 503 });
    }
    return Response.json({ ok: false, raison: 'objet_indisponible' }, { status: 503 });
  }
}
