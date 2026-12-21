import { CORRELATION_HEADER, correlationIdFrom, createLogger } from '@sera/observability';
import { admis, refusLimite, type Limiteur } from './limite.js';
import { LOGISTICS_BOOK_NAME, LogisticsDO, nomErreur, timingSafeEqual } from './logistics-do.js';
import { cheminRestauration, porteRestauration } from './restauration.js';

export { LogisticsDO };

/**
 * logistics-service Worker entry (SE-LIVE-1) — the three doors in front of
 * THE one durable logistics authority (LogisticsDO, idFromName
 * ('logistique')):
 *
 *   · OPS door  (`SERA_OPS_SECRET`, the founder's alone): /ops/* — riders,
 *     personal-code mint/revoke/inventory, the dispatch board, /ops/assign,
 *     the expire-due sweep — plus the preserved raw authority command route
 *     POST /authority/dispatch (AssignmentLeaseDO's exact contract, now
 *     gated: SE-I01's singular authority was never meant to answer strangers).
 *   · INTAKE door (`SERA_INTAKE_SECRET`, split per producer by
 *     CLES-PRODUCTEURS-1 — see `intakeAuthorized`): /intake/* — task_ready events, the
 *     funding/readiness facts (SE-LIVE-2 wires the real Shop+/Boutik+
 *     producers to it; until then NOTHING admits — fail-closed projections),
 *     and the ramassage VERDICT door (`/intake/ramassage/verify`, asked by
 *     Boutik+'s offer-service for its supplier — founder, 2026-08-09).
 *   · RIDER door (personal codes): /rider/* — resolved INSIDE the DO where
 *     the code hashes live; one uniform 401 for every rejection.
 *   · SOS door with no key: POST /sos/inconnu — an alert from a phone with
 *     no code (founder ruling, 2026-11-30). It reaches the SOS book only.
 *
 * Secrets are wrangler SECRETS, never [vars] (this repo is PUBLIC). The auth
 * primitive mirrors @boutik/service-auth exactly (HMAC-keyed constant-time
 * compare, unconditional, one identical 401) — same rationale as the
 * protection-service Worker: the package is a boutik workspace and cannot be
 * consumed here.
 *
 * CORS: exact-origin allowlist (`SERA_CONSOLE_ORIGIN`, comma-separated var —
 * origins are public), mirroring the standing storefront-service ruling: no
 * wildcard ever; echo the ONE requesting origin iff listed; unset ⇒ no CORS.
 */

// SERVICE-PROVENANCE (the F9 lesson): the deploy workflow stamps the bundle,
// /health answers with it, the post-deploy assertion polls until the live
// Worker IS this build. esbuild --define; 'dev' outside the workflow.
declare const __SERA_RELEASE__: string;
declare const __SERA_CANON__: string;

export interface Env {
  readonly LOGISTICS: DurableObjectNamespace;
  readonly SERA_OPS_SECRET?: string;
  readonly SERA_INTAKE_SECRET?: string;
  /**
   * CLES-PRODUCTEURS-1 (AUDIT-B+2 F-40) — each producer's OWN intake key.
   * One shared key meant Boutik+'s Worker could assert a FUNDING fact
   * (payment truth, Shop+'s domain) and Shop+'s could assert READINESS or ask
   * for handover verdicts (Boutik+'s) — Build-Spec §5.2 « no app writes
   * another domain's truth ». Shop+'s value opens /intake/funding only;
   * Boutik+'s opens readiness and both handover verdicts; /intake/task-ready
   * opens to neither (see `intakeAuthorized`). The shared SERA_INTAKE_SECRET
   * above keeps opening every door until the founder deletes it: that is the
   * changeover window, so no fact is refused while he swaps the values on
   * the two producers. `wrangler secret put`, the founder's alone.
   */
  readonly SERA_INTAKE_SHOP_SECRET?: string;
  readonly SERA_INTAKE_BOUTIK_SECRET?: string;
  /** SE-LIVE-4b-ii — the custody Worker's key to `/verify/`. Its own door. */
  readonly SERA_RIDER_VERIFY_SECRET?: string;
  readonly SERA_CONSOLE_ORIGIN?: string;
  /**
   * VRAI-ROUTE (founder, 2026-08-10) — the custody Worker over a service
   * binding, and the key to ITS `/produce/*` door. Read by LogisticsDO (the
   * DO shares this env): at dispatch it opens the custody chain and arms the
   * machine-carried pickup code, at-least-once. Binding is transport; the
   * secret is `wrangler secret put`, the founder's alone.
   */
  readonly CUSTODY?: { fetch(request: Request): Promise<Response> };
  readonly SERA_PRODUCE_SECRET?: string;
  /**
   * COURSE-LIVRÉE (founder, 2026-08-13) — the CUSTODY Worker's key to THIS
   * Worker's `/produce/` door (the drop-confirmation wire that closes a
   * course as `delivered` and frees the rider). Its own named secret, its own
   * door — the `/verify/` discipline exactly: not the ops key (custody is not
   * the founder), not the intake key (custody is not those producers), and
   * NEVER a rider code (a carrier must never validate their own delivery).
   * Set on BOTH Workers via `wrangler secret put`, the founder's alone;
   * unset ⇒ this door refuses everything with the one uniform 401.
   */
  readonly SERA_COURSE_LIVREE_SECRET?: string;
  /**
   * Each checked key's next value, set only while that key changes, so a
   * sender can move to the new value before the old one is dropped and no
   * request is refused in between. Opens exactly the doors its key opens.
   * The shared SERA_INTAKE_SECRET has none: it is being retired, not changed.
   */
  readonly SERA_OPS_SECRET_NEXT?: string;
  readonly SERA_INTAKE_SHOP_SECRET_NEXT?: string;
  readonly SERA_INTAKE_BOUTIK_SECRET_NEXT?: string;
  readonly SERA_RIDER_VERIFY_SECRET_NEXT?: string;
  readonly SERA_COURSE_LIVREE_SECRET_NEXT?: string;
  /**
   * RESTAURATION — the key to `POST /ops/restauration`, put on this Worker by
   * the restauration workflow for ONE run and always taken off at its end;
   * unset, the door refuses everything with the one 401. It has no `_NEXT`
   * twin, unlike the keys above: it is never rotated, so a twin could only
   * ever be a standing door someone forgot to take off.
   */
  readonly RESTAURATION_CLE?: string;
  /**
   * PORTE-TABLEAU-1 — the rider door's ceiling per address (worker/limite.ts),
   * Cloudflare's Rate Limiting binding from wrangler.toml. Absent, the door
   * stays open.
   */
  readonly LIMITE_PORTE_LIVREUR?: Limiteur;
  /**
   * The media Worker's rider photo door (`PreuveCoursier`), reachable only
   * through this binding: the rider's photo goes through his own code, here,
   * never through a key shipped inside the app (`photoCoursier`). Unbound,
   * that door answers 502 `media_indisponible`.
   */
  readonly MEDIA_PREUVE?: { fetch(request: Request): Promise<Response> };
}

const BEARER_PREFIX = 'Bearer ';

/** The one 401 — IDENTICAL for every rejection, so it can never leak. */
function unauthorized(): Response {
  return Response.json({ error: 'unauthorized' }, { status: 401 });
}

/**
 * `next` is the key's next value while it changes — required, so every door
 * says which next value it accepts (or `undefined`, for none).
 */
async function authorized(request: Request, secret: string | undefined, next: string | undefined): Promise<boolean> {
  const configured = secret ?? '';
  const configuredNext = next ?? '';
  const header = request.headers.get('Authorization') ?? '';
  const provided = header.startsWith(BEARER_PREFIX) ? header.slice(BEARER_PREFIX.length) : '';
  // Both compares run unconditionally, and both finish before either result
  // is read, so timing reveals neither whether a value exists nor which one
  // matched; each length guard keeps its own value fail-closed.
  const [match, matchNext] = await Promise.all([
    timingSafeEqual(provided, configured),
    timingSafeEqual(provided, configuredNext),
  ]);
  return (configured.length > 0 && match) || (configuredNext.length > 0 && matchNext);
}

/**
 * CLES-PRODUCTEURS-1 — an intake door opens to the key of the producer that
 * owns its fact, or to the shared key while it still exists. Both compares
 * always run, so timing reveals neither which key exists nor which one
 * missed; each is fail-closed on its own (unset or empty never matches).
 */
async function intakeAuthorized(request: Request, env: Env, pathname: string): Promise<boolean> {
  // /intake/task-ready belongs to NO producer: it can still create two open
  // tasks for one order and must close before any producer is wired to it
  // (JOURNAL, SE-LIVE-2c's named prerequisite). Only the shared key opens it,
  // and only until the founder deletes that key.
  // A producer's next value is chosen in the same branch as its key, so it
  // can never open the other producer's doors.
  const [own, ownNext] =
    pathname === '/intake/funding'
      ? [env.SERA_INTAKE_SHOP_SECRET, env.SERA_INTAKE_SHOP_SECRET_NEXT]
      : pathname === '/intake/task-ready'
        ? [undefined, undefined]
        : [env.SERA_INTAKE_BOUTIK_SECRET, env.SERA_INTAKE_BOUTIK_SECRET_NEXT];
  const [byOwner, byShared] = await Promise.all([
    authorized(request, own, ownNext),
    // The shared key is being retired: it gets no next value.
    authorized(request, env.SERA_INTAKE_SECRET, undefined),
  ]);
  return byOwner || byShared;
}

function corsHeaders(request: Request, env: Env): Record<string, string> {
  const allowed = (env.SERA_CONSOLE_ORIGIN ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter((o) => o.length > 0);
  if (allowed.length === 0) return {};
  const requesting = request.headers.get('Origin') ?? '';
  // Echo the ONE requesting origin iff allowlisted — never a wildcard, never
  // a different origin than the one asking, never a list on the wire.
  if (!allowed.includes(requesting)) return { Vary: 'Origin' };
  return {
    'Access-Control-Allow-Origin': requesting,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    Vary: 'Origin',
  };
}

function withCors(response: Response, request: Request, env: Env): Response {
  const headers = corsHeaders(request, env);
  if (Object.keys(headers).length === 0) return response;
  const out = new Response(response.body, response);
  for (const [k, v] of Object.entries(headers)) out.headers.set(k, v);
  return out;
}

/* ═══ THE SERVICE'S LOG — one line per request, never an id, never a person's data ═══ */

const SERVICE_NAME = 'logistics-service';
/** The Shop+ logger's own cap, kept here so a caller's header cannot fill a line. */
const CORRELATION_ID_MAX = 64;

/** Every path the book answers. A line names one of these, never the path as it came in. */
const ROUTES: ReadonlySet<string> = new Set([
  '/health',
  '/authority/dispatch',
  '/intake/funding', '/intake/ramassage/etat', '/intake/ramassage/verify', '/intake/readiness', '/intake/retour/verify', '/intake/task-ready',
  '/ops/a-preparer', '/ops/alertes', '/ops/alertes/ack', '/ops/assign', '/ops/assignment/take-back', '/ops/board',
  '/ops/colis/perdu', '/ops/course/coursier-absent', '/ops/expire-due', '/ops/flotte', '/ops/flotte/cout', '/ops/flotte/hypotheses', '/ops/flotte/moto',
  '/ops/flotte/moto/confier', '/ops/flotte/moto/entree', '/ops/order/retirer', '/ops/remise/debloquer', '/ops/reprogrammer', '/ops/restauration',
  '/ops/retour/decider', '/ops/rider-code/mint', '/ops/rider-code/reveal', '/ops/rider-code/revoke', '/ops/rider-codes',
  '/ops/riders', '/ops/riders/certify', '/ops/riders/exclusions', '/ops/riders/remove', '/ops/shift/exception', '/ops/shift/exceptions', '/ops/sos',
  '/ops/sos/ack', '/ops/sos/fausse-alerte', '/ops/stockage', '/ops/task',
  '/produce/alerte', '/produce/course-livree', '/produce/course-retournee', '/produce/reprogrammation', '/produce/retour-ouvert',
  '/rider/ack-privacy', '/rider/assignment/ack', '/rider/assignment/decline', '/rider/moi', '/rider/photo', '/rider/repere-audio',
  '/rider/shift/end', '/rider/shift/start', '/rider/sos',
  '/sos/inconnu',
  '/verify/rider-code',
]);

const routeDe = (pathname: string): string => (ROUTES.has(pathname) ? pathname : 'unmatched');

/**
 * The two SOS doors read a BOUNDED body, before the object: the keyless one
 * (anyone on the internet may knock) and the rider's, which reads its body
 * before it knows the code is wrong. Boutik+'s offer service keeps the same
 * rule (`lireBorne` and `CORPS_MAX`, copied rather than imported), as does
 * custody's 64 KiB command bound: a declared length over the cap is refused
 * at once, an undeclared one is counted as it streams and refused the byte
 * it crosses. An SOS carries a few hundred bytes.
 */
const CORPS_MAX = 64 * 1024;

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

/** The same request, its body now the bytes read under the bound. */
async function borne(request: Request): Promise<Request | null> {
  const bytes = await lireBorne(request, CORPS_MAX);
  if (bytes === null) return null;
  const headers = new Headers(request.headers);
  headers.delete('Content-Length');
  return new Request(request.url, { method: request.method, headers, body: bytes });
}
const tropGros = (): Response => Response.json({ ok: false, reason: 'body_too_large' }, { status: 413 });

/** The media Worker's own image ceiling (exactly 5 MiB passes). */
const PHOTO_MAX = 5 * 1024 * 1024;
/** The media door's time to answer a photo; past it, nothing is known to be stored. */
const MEDIA_PREUVE_MS = 25_000;
/** The media door's own answers, passed on as they came; any other means nothing was stored. */
const REPONSES_MEDIA: ReadonlySet<number> = new Set([201, 400, 503]);

/**
 * THE RIDER'S PHOTO GOES THROUGH HIS OWN CODE (founder, 2026-12-21, « Yes,
 * in this batch »), never through a key shipped inside the app. In order:
 *   · his code, asked of the object with no body: a refused or absent code
 *     is the object's one uniform 401, before a byte past the headers is
 *     read and before anything reaches the media Worker;
 *   · the bytes, read under the media Worker's own ceiling: past it, the
 *     media door's own refusal, and nothing is relayed;
 *   · the bytes alone to `POST /media` on `MEDIA_PREUVE` — no key, no name,
 *     none of his headers — and the media door's 201, 400 or 503 back as it
 *     came.
 * No binding, a throw, 25 s without the whole answer, another status, or a
 * body that is not a JSON object: 502 `media_indisponible`, and one warn line
 * that names the status or the error's class, never him, his bytes or a ref.
 * A 401 from there must never reach his phone as « your code is refused ».
 *
 * Here and not in the object: the photo is held whole before it is relayed,
 * and the one object holds the book of every rider, the founder and both
 * producers.
 */
async function photoCoursier(request: Request, env: Env, livre: { fetch(request: Request): Promise<Response> }): Promise<Response> {
  const qui = await livre.fetch(new Request(request.url, { method: 'POST', headers: { Authorization: request.headers.get('Authorization') ?? '' } }));
  if (!qui.ok) return qui;
  const octets = await lireBorne(request, PHOTO_MAX);
  if (octets === null) return Response.json({ error: 'rejected', reason: 'too_large' }, { status: 400 });
  const indisponible = (): Response => Response.json({ error: 'media_indisponible' }, { status: 502 });
  const journal = createLogger({ service: SERVICE_NAME, correlationId: correlationIdFrom(request).slice(0, CORRELATION_ID_MAX) });
  const media = env.MEDIA_PREUVE;
  if (media === undefined) {
    journal.warn('media_write_failed', { reason: 'not_configured' });
    return indisponible();
  }
  // Aborted past the bound; the answer is a few fields, read whole within it.
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), MEDIA_PREUVE_MS);
  try {
    const reponse = await media.fetch(new Request('https://media/media', { method: 'POST', body: octets, signal: ctl.signal }));
    const corps: unknown = REPONSES_MEDIA.has(reponse.status) ? await reponse.json().catch(() => null) : null;
    if (corps === null || typeof corps !== 'object' || Array.isArray(corps)) {
      journal.warn('media_write_failed', { status: reponse.status });
      return indisponible();
    }
    return Response.json(corps, { status: reponse.status });
  } catch (e) {
    journal.warn('media_write_failed', { error: nomErreur(e) });
    return indisponible();
  } finally {
    clearTimeout(timer);
  }
}
/**
 * Every answer of this service but the liveness probe (GET /health) is
 * private: no cache — a browser's, a proxy's, the phone's own — may keep it.
 * Stamped here, once, so a door added later cannot forget it.
 */
function nePasGarder(res: Response, route: string, method: string): Response {
  if (route === '/health' && method === 'GET') return res;
  const garde = new Response(res.body, res);
  garde.headers.set('Cache-Control', 'private, no-store');
  return garde;
}
/** The restauration door's class, act and fingerprint — machine words from fixed lists and a hash, never the object's name. */
const acteJournal = (r: { classe?: string; action?: string; empreinte?: string }): { classe: string; action: string; empreinte: string } | Record<string, never> =>
  r.classe !== undefined && r.action !== undefined && r.empreinte !== undefined ? { classe: r.classe, action: r.action, empreinte: r.empreinte } : {};
const METHODES = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
/** A refused key, a refused act, a body too big, a ceiling reached: worth a look, not a fault. */
const STATUTS_AVERTIS = new Set([401, 403, 413, 429]);

export default {
  // THE SERVICE'S LOG — every request writes ONE line; the answer leaves untouched.
  async fetch(request: Request, env: Env): Promise<Response> {
    const debut = Date.now();
    const route = routeDe(new URL(request.url).pathname);
    const method = METHODES.has(request.method) ? request.method : 'OTHER';
    // The restauration door's class, act and fingerprint, once its body has passed.
    const resolu: { classe?: string; action?: string; empreinte?: string } = {};
    let res: Response;
    try {
      res = nePasGarder(await repondre(request, env, resolu), route, request.method);
    } catch (e) {
      // Said once, then thrown on unchanged: the caller gets the runtime's own answer.
      createLogger({ service: SERVICE_NAME, correlationId: correlationIdFrom(request).slice(0, CORRELATION_ID_MAX) }).error('request', {
        route,
        method,
        status: 500,
        durationMs: Date.now() - debut,
        ...acteJournal(resolu),
        error: nomErreur(e),
      });
      throw e;
    }
    const correlationId = (res.headers.get(CORRELATION_HEADER) ?? correlationIdFrom(request)).slice(0, CORRELATION_ID_MAX);
    const niveau = res.status >= 500 ? 'error' : STATUTS_AVERTIS.has(res.status) ? 'warn' : 'info';
    createLogger({ service: SERVICE_NAME, correlationId })[niveau]('request', {
      route,
      method,
      status: res.status,
      durationMs: Date.now() - debut,
      ...acteJournal(resolu),
    });
    return res;
  },
};

// The Worker's routes, unchanged; kept at their former indentation so the
// move into this function is the only change to them.
async function repondre(request: Request, env: Env, resolu: { classe?: string; action?: string; empreinte?: string }): Promise<Response> {
    const url = new URL(request.url);

    // RESTAURATION — the object side is reached through the door below and
    // nothing else. No door here strips its prefix today; one added later
    // must still not open a way in, so a path holding the object's prefix
    // anywhere is closed before any key, preflight or route.
    if (cheminRestauration(url.pathname)) {
      return Response.json({ ok: false, reason: 'not_found' }, { status: 404 });
    }
    const stub = () => env.LOGISTICS.get(env.LOGISTICS.idFromName(LOGISTICS_BOOK_NAME));

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }
    if (request.method === 'GET' && url.pathname === '/health') {
      // Unauthenticated liveness for the post-deploy provenance probe — no
      // queue data, no rider data, nothing enumerable.
      // `intakeSplit` tells the founder his intake key swap is finished: each
      // producer holds its own key and the shared one is gone. Presence only,
      // of the keys themselves (never a next value) — an empty key opens
      // nothing, so it counts as absent. Never a value, a length, or which one.
      const pose = (v: string | undefined): boolean => (v ?? '').length > 0;
      return withCors(
        Response.json({
          ok: true,
          service: 'logistics-service',
          release: __SERA_RELEASE__,
          canon: __SERA_CANON__,
          intakeSplit: pose(env.SERA_INTAKE_SHOP_SECRET) && pose(env.SERA_INTAKE_BOUTIK_SECRET) && !pose(env.SERA_INTAKE_SECRET),
        }),
        request,
        env,
      );
    }

    if (url.pathname === '/ops/restauration') {
      // ONE key and no next value: see `RESTAURATION_CLE`.
      if (!(await authorized(request, env.RESTAURATION_CLE, undefined))) return withCors(unauthorized(), request, env);
      if (request.method !== 'POST') return withCors(Response.json({ ok: false, reason: 'not_found' }, { status: 404 }), request, env);
      return withCors(await porteRestauration(request, env, resolu), request, env);
    }

    if (url.pathname === '/authority/dispatch' || url.pathname.startsWith('/ops/')) {
      if (!(await authorized(request, env.SERA_OPS_SECRET, env.SERA_OPS_SECRET_NEXT))) {
        return withCors(unauthorized(), request, env);
      }
      // Preserved authority-route discipline: non-POST never reaches the object.
      if (url.pathname === '/authority/dispatch' && request.method !== 'POST') {
        return withCors(Response.json({ ok: false, reason: 'not_found' }, { status: 404 }), request, env);
      }
      return withCors(await stub().fetch(request), request, env);
    }

    /**
     * SE-LIVE-4b-ii — the custody Worker's door into this book, and ITS OWN
     * KEY. Not the ops secret (that is the founder's, and custody is not the
     * founder), not the intake secret (that is the producers'). Each caller
     * holds exactly the door it needs — the discipline `/intake/` already set.
     *
     * Reached over a Cloudflare SERVICE BINDING, but the binding is transport,
     * not authentication: this Worker is publicly addressable, so the route is
     * gated like every other. Fail-closed — deployed before the secret is set,
     * it refuses everything with the one uniform 401.
     */
    if (url.pathname.startsWith('/verify/')) {
      if (!(await authorized(request, env.SERA_RIDER_VERIFY_SECRET, env.SERA_RIDER_VERIFY_SECRET_NEXT))) {
        return withCors(unauthorized(), request, env);
      }
      return withCors(await stub().fetch(request), request, env);
    }

    /**
     * COURSE-LIVRÉE — custody's SECOND door into this book, mirroring
     * `/verify/` above byte for byte: its own key, gated here, transport by
     * service binding but authenticated like any public route. This is the
     * at-least-once wire the custody file drives from its provider-truth drop
     * commit; the DO route behind it answers every settled condition 200 by
     * name so the sender can stop. Fail-closed: unset secret ⇒ the one 401.
     */
    if (url.pathname.startsWith('/produce/')) {
      if (!(await authorized(request, env.SERA_COURSE_LIVREE_SECRET, env.SERA_COURSE_LIVREE_SECRET_NEXT))) {
        return withCors(unauthorized(), request, env);
      }
      return withCors(await stub().fetch(request), request, env);
    }

    if (url.pathname.startsWith('/intake/')) {
      // The intake door is ITS OWN key — the ops secret does not open it and
      // it does not open ops: producers hold exactly the door they need, and
      // since CLES-PRODUCTEURS-1 each producer holds only its own doors.
      if (!(await intakeAuthorized(request, env, url.pathname))) {
        return withCors(unauthorized(), request, env);
      }
      return withCors(await stub().fetch(request), request, env);
    }

    // A rider in danger must not have to sign in first: this one path needs no
    // key, and the object answers it from the SOS book alone.
    if (url.pathname === '/sos/inconnu') {
      if (request.method !== 'POST') return withCors(Response.json({ ok: false, reason: 'not_found' }, { status: 404 }), request, env);
      const bornee = await borne(request);
      if (bornee === null) return withCors(tropGros(), request, env);
      return withCors(await stub().fetch(bornee), request, env);
    }

    if (url.pathname.startsWith('/rider/')) {
      // PORTE-TABLEAU-1 — the ceiling per address is asked before the book
      // hashes the code, so a knock past it costs the book nothing. The SOS
      // act stays outside it: a rider in danger is never told to wait.
      const sos = request.method === 'POST' && url.pathname === '/rider/sos';
      if (!sos && !(await admis(env.LIMITE_PORTE_LIVREUR, request))) return withCors(refusLimite(), request, env);
      if (sos) {
        const bornee = await borne(request);
        if (bornee === null) return withCors(tropGros(), request, env);
        return withCors(await stub().fetch(bornee), request, env);
      }
      if (request.method === 'POST' && url.pathname === '/rider/photo') return withCors(await photoCoursier(request, env, stub()), request, env);
      // Personal codes are resolved inside the DO (the hashes live there);
      // its refusal is the same uniform 401 this router speaks.
      return withCors(await stub().fetch(request), request, env);
    }

    return withCors(Response.json({ ok: false, reason: 'not_found' }, { status: 404 }), request, env);
}
