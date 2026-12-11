/**
 * ═══ REMISE À ZÉRO — the fresh start: every test custody file erased, once ═══
 *
 * The founder's card, 2026-12-10 (« All three apps and the fund desk »):
 * everything written while the apps were being tested is erased once, so the
 * first real parcel lands in an empty book. Here that is a ONE-TIME,
 * founder-approved exception to the never-erase custody record, for test data
 * only. The door lives only while the remise-a-zero workflow's key does: that
 * key is put for one run, after his tap on `production`, and always taken off.
 *
 * Two halves, built like the restore door beside it (restauration.ts):
 *
 *   · THE OBJECT SIDE (`repondreRemise`) — every SQLite-backed class here
 *     answers `/__remise-a-zero/*` FIRST in its `fetch`, before its load and
 *     its integrity check. `effacer` reads the object's bookmark (the moment
 *     just before), takes off its alarm and erases all of its storage;
 *     `redemarrer` restarts it, so nothing it still holds in memory can be
 *     written back; `lire` changes nothing and says what the object holds
 *     now (its keys and whether a timer is set), because Cloudflare's own
 *     list kept marking emptied files for hours (seen 2026-12-11) and only
 *     the file itself can say it is empty.
 *   · THE DOOR (`porteRemise`) — `POST /ops/remise-a-zero` on this Worker,
 *     behind `REMISE_A_ZERO_CLE`, checked by the router before it gets here.
 *     The object is named by its Cloudflare id (the workflow lists them),
 *     never by a name; every field is checked before any object is touched,
 *     and the line and every 2xx answer carry its fingerprint alone. What
 *     `lire` found leaves the Worker as counts only, never a key's name.
 *
 * It never changes one custody fact: it empties a whole file.
 */

import { empreinteDe } from './restauration.js';

export const PREFIXE_REMISE = '/__remise-a-zero/';

/**
 * The classes the door empties, by binding name — exactly wrangler.toml's
 * SQLite-backed bindings (a test reads the file), never read from env. Unlike
 * the restore door, PACKAGE_CLAIM is here: every custody file is erased with
 * it, so no claim is left pointing at a file that is gone.
 */
export const CLASSES_REMISE = ['CUSTODY', 'PACKAGE_CLAIM'] as const;
type Classe = (typeof CLASSES_REMISE)[number];

const ACTES = ['effacer', 'redemarrer', 'lire'] as const;
/** `lire` reads at most this many keys: enough to tell an empty file from one still holding entries. */
const LIRE_MAX = 1000;
const CHAMPS: readonly string[] = ['classe', 'id', 'action'];
/** A Durable Object id as Cloudflare writes it: 64 lowercase hex. */
const FORME_ID = /^[0-9a-f]{64}$/;
/** The reason the object gives its own abort: the door reads it back to know the restart was this one. */
const RAISON_REDEMARRAGE = 'remise-a-zero';

/** The object side. Its caller is the door below; nothing else can address the prefix. */
export async function repondreRemise(state: DurableObjectState, request: Request): Promise<Response> {
  const acte = new URL(request.url).pathname.slice(PREFIXE_REMISE.length);
  if (request.method !== 'POST' || !(ACTES as readonly string[]).includes(acte)) {
    return Response.json({ ok: false, raison: 'introuvable' }, { status: 404 });
  }
  if (acte === 'redemarrer') {
    state.abort(RAISON_REDEMARRAGE);
    // abort() does not return; if it ever did, nothing restarted, and the answer must not say so.
    return Response.json({ ok: false, raison: 'redemarrage_non_fait' }, { status: 500 });
  }
  if (acte === 'lire') {
    // Read only: nothing here writes. The names go back to the door alone, which answers counts.
    const cles = [...(await state.storage.list({ limit: LIRE_MAX + 1 })).keys()];
    const alarme = (await state.storage.getAlarm()) !== null;
    return Response.json({ ok: true, cles, alarme });
  }
  // The moment just before, for the run's record. Local storage has none to give.
  let avant: string | undefined;
  try {
    avant = await state.storage.getCurrentBookmark();
  } catch {
    avant = undefined;
  }
  await state.storage.deleteAlarm();
  await state.storage.deleteAll();
  return Response.json({ ok: true, efface: true, ...(avant !== undefined ? { avant } : {}) });
}

/** Every path naming the object side — as it came, or once decoded — is closed before any key or route. */
export function cheminRemise(pathname: string): boolean {
  if (pathname.includes(PREFIXE_REMISE)) return true;
  try {
    return decodeURIComponent(pathname).includes(PREFIXE_REMISE);
  } catch {
    // Not decodable, so no layer below decodes it either: the raw form was the whole question.
    return false;
  }
}

/**
 * What `lire` found, as counts: never a key's name. No custody class writes a
 * key by itself on waking, so `entretien` (keys a file writes for its own
 * housekeeping, never a custody fact) is always 0 here; the field keeps the
 * answer the same in every app. Undefined when the object's answer is not one
 * `lire` gives.
 */
function resumerLecture(corps: unknown): { cles: number; entretien: number; plus: boolean; alarme: boolean } | undefined {
  if (typeof corps !== 'object' || corps === null) return undefined;
  const { cles, alarme } = corps as { cles?: unknown; alarme?: unknown };
  if (!Array.isArray(cles) || !cles.every((k) => typeof k === 'string') || typeof alarme !== 'boolean') return undefined;
  return { cles: Math.min(cles.length, LIRE_MAX), entretien: 0, plus: cles.length > LIRE_MAX, alarme };
}

/** The stub call failing because the object aborted itself for this door. */
function redemarrageConfirme(e: unknown): boolean {
  return e instanceof Error && e.message === RAISON_REDEMARRAGE && (e as { durableObjectReset?: unknown }).durableObjectReset === true;
}

const champInvalide = (champ: string): Response => Response.json({ ok: false, raison: 'champ_invalide', champ }, { status: 400 });

/**
 * The door, once the router has checked the key. `resolu` learns the class
 * and the act only once each is found on its fixed list, and the fingerprint
 * only once the whole body has passed — never the id.
 */
export async function porteRemise(
  request: Request,
  env: Readonly<Record<Classe, DurableObjectNamespace>>,
  resolu: { classe?: string; action?: string; empreinte?: string },
): Promise<Response> {
  if (request.method !== 'POST') {
    return Response.json({ ok: false, raison: 'methode_refusee' }, { status: 405, headers: { Allow: 'POST' } });
  }
  const corps: unknown = await request.json().catch(() => undefined);
  if (typeof corps !== 'object' || corps === null || Array.isArray(corps)) {
    return Response.json({ ok: false, raison: 'corps_invalide' }, { status: 400 });
  }
  const c = corps as Record<string, unknown>;
  const { classe, id, action } = c;
  if (typeof classe !== 'string' || !(CLASSES_REMISE as readonly string[]).includes(classe)) return champInvalide('classe');
  resolu.classe = classe;
  if (typeof id !== 'string' || !FORME_ID.test(id)) return champInvalide('id');
  if (typeof action !== 'string' || !(ACTES as readonly string[]).includes(action)) return champInvalide('action');
  resolu.action = action;
  const inconnu = Object.keys(c).find((k) => !CHAMPS.includes(k));
  if (inconnu !== undefined) return Response.json({ ok: false, raison: 'champ_inconnu', champ: inconnu }, { status: 400 });
  const ns = env[classe as Classe];
  let objetId: DurableObjectId;
  try {
    objetId = ns.idFromString(id);
  } catch {
    // An id this class never made: refused before anything is reached.
    return champInvalide('id');
  }
  const empreinte = await empreinteDe(classe, id);
  resolu.empreinte = empreinte;
  // A new request with no body and no header: never the caller's key.
  const interne = new Request(`https://remise${PREFIXE_REMISE}${action}`, { method: 'POST' });
  try {
    const res = await ns.get(objetId).fetch(interne);
    if (!res.ok) return res;
    if (action === 'lire') {
      const resume = resumerLecture(await res.json().catch(() => undefined));
      if (resume === undefined) return Response.json({ ok: false, raison: 'lecture_illisible' }, { status: 502 });
      return Response.json({ ok: true, lu: true, ...resume, empreinte });
    }
    return Response.json({ ...((await res.json()) as Record<string, unknown>), empreinte }, { status: res.status });
  } catch (e) {
    if (action === 'redemarrer') {
      // A restart is the object going away under its own call — only that way, and no other, is the restart's answer.
      if (redemarrageConfirme(e)) return Response.json({ ok: true, redemarre: true, empreinte }, { status: 202 });
      return Response.json({ ok: false, raison: 'redemarrage_non_confirme' }, { status: 503 });
    }
    return Response.json({ ok: false, raison: 'objet_indisponible' }, { status: 503 });
  }
}
