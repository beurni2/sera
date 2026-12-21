import { DoorReferenceMessageV1Schema, DoorSignalMessageV1Schema, DropCodeArmMessageV1Schema } from '@platform/contracts';
import { CORRELATION_HEADER, correlationIdFrom, createLogger } from '@sera/observability';
import { CustodyDO, PREFIXE_DECISION_AUTO, PREFIXE_REJUGE, idJournal, nomErreur } from './custody-do.js';
import { PackageClaimDO } from './package-claim-do.js';
import { cheminRestauration, porteRestauration } from './restauration.js';
import { admis, refusLimite, type Limiteur } from '../src/limite.js';

export { CustodyDO, PackageClaimDO };

/**
 * custody-service Worker entry (SE-LIVE-3, M4).
 *
 * TWO DOORS, as of SE-LIVE-4b-ii. Everything except GET /health is gated:
 *
 *   · `/ops/*`   — the founder's `SERA_CUSTODY_OPS_SECRET`, opening the
 *                  file's reads, the buyer-code unlock and « Colis perdu »
 *                  only. See OPS_ROUTES below — that allowlist is
 *                  load-bearing too. His acts there are recorded as his.
 *   · `/rider/*` — the rider's OWN personal code, resolved against the
 *                  logistics Worker (the one book that mints and revokes it),
 *                  opening ONLY the two acts SE-I05 gives a rider. See
 *                  RIDER_ROUTES below — that allowlist is load-bearing.
 *
 * Both are wrangler SECRETS, never `[vars]` entries (this repo is PUBLIC).
 * FAIL CLOSED: a Worker deployed before a secret is set refuses that door
 * entirely, with one identical 401.
 *
 * ⚠ HOW THIS GOT HERE — FOUNDER RULING (2026-08-06, option 2). SE-LIVE-3 ran
 * on the founder's key ALONE, because rider identity lives in logistics and
 * building a throwaway rider door was worse than waiting one slice: that slice
 * made the LEDGER live, durable and tamper-evident, and every `riderId` in it
 * was explicitly the founder's word. SE-LIVE-4b-ii is where the rider's own
 * authenticated hand arrives, so the ledger now records WHICH of the two each
 * act was (`attribution`), per act, rather than asserting one label over all
 * of them.
 *
 * SEPARATE WORKER, deliberately: the custody core hashes with node's
 * synchronous `createHash`, which needs `nodejs_compat`. Keeping custody in
 * its own Worker scopes that runtime flag to the code that needs it instead of
 * changing the runtime under the already-verified dispatch Worker, and keeps a
 * custody outage independent of a dispatch outage. The spec separates these
 * services; so does the deploy.
 *
 * ONE OBJECT PER ORDER: `idFromName(orderId)`. A package's custody file is its
 * own serialized world — two acts on one order can never interleave, and two
 * orders can never contend.
 */

// SERVICE-PROVENANCE (the F9 lesson): the deploy workflow stamps the bundle,
// /health answers with it, the post-deploy assertion polls until the live
// Worker IS this build. esbuild --define; 'dev' outside the workflow.
declare const __SERA_RELEASE__: string;
declare const __SERA_CANON__: string;

export interface Env {
  readonly CUSTODY: DurableObjectNamespace;
  /**
   * SE-LIVE-4a — the per-package claim namespace. NO ROUTE ON THIS WORKER
   * ADDRESSES IT: the founder's door resolves an order and hands it to
   * `CUSTODY`, and the custody object alone reaches the claim object, before
   * it writes its chain. That is deliberate — a package's one-file-only rule
   * should not be something an operator can reach around.
   */
  readonly PACKAGE_CLAIM: DurableObjectNamespace;
  readonly SERA_CUSTODY_OPS_SECRET?: string;
  /**
   * SE-LIVE-4b-ii — the logistics Worker, over a service binding. Custody ASKS
   * it who a rider is; custody never stores rider credentials (founder ruling
   * 2026-08-07: one book mints and revokes).
   */
  readonly LOGISTICS?: { fetch: (request: Request) => Promise<Response> };
  /** The key to logistics' `/verify/` door. Custody's own, not the founder's. */
  readonly SERA_RIDER_VERIFY_SECRET?: string;
  /**
   * COURSE-LIVRÉE (founder, 2026-08-13) — the key to logistics' `/produce/`
   * door: the CustodyDO's third outbox wire posts the provider-truth drop
   * confirmation there, which closes the course as `delivered` and frees the
   * rider. Read by the DO (it shares this env), presented over the LOGISTICS
   * binding above. `wrangler secret put` on BOTH Workers, the founder's
   * alone; unset ⇒ the wire rests honestly (`unsendable_no_config`).
   */
  readonly SERA_COURSE_LIVREE_SECRET?: string;
  /**
   * VRAI-ROUTE — the two producer keys (see PRODUCE_ROUTES below). Both are
   * wrangler SECRETS, the founder's alone to set; a Worker deployed before
   * one is set refuses that door entirely, with the same identical 401.
   */
  readonly SERA_PRODUCE_SECRET?: string;
  readonly SHOP_ARM_SECRET?: string;
  /**
   * Each checked key's next value, set only while that key changes, so a
   * sender can move to the new value before the old one is dropped and no
   * request is refused in between. Opens exactly the doors its key opens,
   * under the same allowlist and the same kind check.
   */
  readonly SERA_CUSTODY_OPS_SECRET_NEXT?: string;
  readonly SERA_PRODUCE_SECRET_NEXT?: string;
  readonly SHOP_ARM_SECRET_NEXT?: string;
  /**
   * RESTAURATION — the key to `POST /ops/restauration`, put on this Worker by
   * the restauration workflow for ONE run and always taken off at its end;
   * unset, the door refuses everything with the one 401. It has no `_NEXT`
   * twin, unlike every other checked key here: it is never rotated, so a twin
   * could only ever be a standing door someone forgot to take off.
   */
  readonly RESTAURATION_CLE?: string;
  /** PORTE-FICHIER-1 — the rider door's ceiling per address (wrangler.toml
   *  `[[ratelimits]]`); absent ⇒ open. */
  readonly LIMITE_PORTE_LIVREUR?: Limiteur;
}

const BEARER_PREFIX = 'Bearer ';

/**
 * ═══ WHAT A RIDER'S CODE OPENS — AND NOTHING ELSE ═══
 *
 * ⚠ VERIFIER BLOCKER (4b round 1) — THE RIDER DOOR HAD NO ALLOWLIST. The
 * `/rider/` prefix gated AUTHENTICATION only; the path rewrite below then
 * handed whatever was asked for to the object. So one valid rider code opened
 * ALL NINE of the object's routes, on ANY order id, for EVERY rider in the
 * book — and it did so without ever consulting the founder's key. Measured on
 * the shipped bundle, three separate ways to lose a package:
 *
 *   · `/rider/secrets/arm` — re-arm the pickup code, the custody seal AND the
 *     `buyerDropCode` with values the caller chose, then verify and take
 *     custody. `SecretRegistry.register` REPLACES an unconsumed secret, so the
 *     whole window between the founder arming a code and the assigned rider
 *     arriving was open. The real rider then gets `pickup_code_refused` with
 *     the code she was handed. Breaks SE-I05 and Law 3 (« the four secrets are
 *     never substituted ») — and arms the one secret SE-I11 rests on.
 *   · `/rider/order/open` — claim a package id for a decoy order. The claim is
 *     write-once and nothing releases it, so the honest order is refused
 *     `package_claimed_by_other_order` FOREVER: Séra can never take custody of
 *     those goods.
 *   · `/rider/ledger` · `/attestations` · `/events` — any order's full custody
 *     file, read by any rider.
 *
 * THE FIX IS AN ALLOWLIST, not a denylist: a route added later is closed until
 * someone deliberately opens it, which is the only direction this can safely
 * fail. SE-I05 names exactly two rider acts — « Custody begins only after
 * **rider pickup verification** AND **custody-seal registration** » — so those
 * two are what a rider code opens. Reads are NOT here: the rider app (4c) gets
 * a bounded read when it can say what it needs, and « she might want it » is
 * not a reason to expose every order's custody file today.
 *
 * CHECKED BEFORE THE LOGISTICS HOP, deliberately: an unauthenticated caller
 * must not be able to make this Worker call another service at all. What the
 * allowlist contains is not a secret (this repo is public and the set is right
 * here) — the credential is, and that is still answered by one identical 401.
 */
/**
 * SE-LIVE-5a — the allowlist opens TWO more routes, deliberately, each with
 * its clause: `/delivery/evidence` (SE-I05: delivery requires « evidence » —
 * the rider photographs the handoff moment) and `/delivery/drop` (§63: the
 * buyer enters `buyerDropCode` LAST, on the rider's device). What stays
 * closed matters more: `/delivery/decide` is NOT here — a carrier must never
 * validate their own delivery (evidence supports, never releases). Since
 * CLE-GARDE-1 no door carries it: the object asks for the decision itself,
 * right after the evidence act. `/secrets/arm` and `/order/open` are the
 * producer doors' acts, and the reads are the founder's door's (OPS_ROUTES).
 */
/**
 * VRAI-ROUTE (founder, 2026-08-10) — TWO more rider acts, each with its
 * clause: `/transit/depart` and `/transit/arrive` are the journey facts Build
 * Spec §63 names (« transit … arrival ») — the « En route » and « Je suis
 * arrivé » buttons on the rider's own phone. They are not custody
 * transitions, they carry no secret, and the object refuses each unless the
 * SPINE corroborates it (custody-with-courier; departed). Everything else on
 * the object stays exactly as closed as before.
 */
/**
 * PORTE-CUSTODY part A (founder-approved, 2026-08-14) — ONE more rider act,
 * with its clause: `POST /door/inspection` is the §6.3 doorstep inspection —
 * the rider records the OBSERVABLE session (what the buyer opened, judged
 * and chose) on his own authenticated hand. SE-I11 bans only PAYMENT
 * assertion, and this route asserts none: the door-payment truth arrives
 * provider-actored on `/produce-shop/door-signal`, and the SPINE refuses any
 * signal whose actor is not the payment-provider class. `/delivery/decide`
 * stays closed to riders, as ever.
 */
const RIDER_ROUTES: ReadonlySet<string> = new Set([
  'POST /verification',
  'POST /custody/begin',
  'POST /transit/depart',
  'POST /transit/arrive',
  'POST /delivery/evidence',
  'POST /delivery/drop',
  'POST /door/inspection',
  // STOCK-VENDU-1b — the §6.5 valid-rejection return-open: the rider
  // re-seals the refused package at the door (the seal hashes at the DO's
  // door like every other secret). No payment assertion anywhere in it.
  'POST /return/open',
  // RETOUR-VIVANT-1 — the §6.4 ladder's two rungs (no secret in either) and
  // the §6.5 two-key handover at the supplier (both keys hash at the DO's
  // door). `/return/claim` is deliberately NOT here, and since CLE-GARDE-1
  // no door carries it (OPS_ROUTES does not name it either).
  'POST /door/refusal',
  'POST /door/expire',
  'POST /return/handover',
]);

/**
 * GARDE-ASSIGNEE-1 — the two acts that make a rider custodian. SE-I05: «
 * Pickup also requires assigned session + `pickupVerificationCode` ». A rider
 * code proves who is asking, not that this order is his; logistics, which
 * holds the course, is asked that second question before either act reaches
 * the object.
 */
const PICKUP_ACTS: ReadonlySet<string> = new Set(['POST /verification', 'POST /custody/begin']);

/**
 * PORTE-FICHIER-1 — every rider write is asked the same course question, and
 * a rider logistics does not count on this order's accepted course is
 * refused here, before anything is written. Except the two acts that CLOSE a
 * course: the drop and the return handover. Their closing rider still has to
 * be answered once the course is closed — the lost answer replayed, the
 * re-typed code that revives a stranded message — so those two go on, under
 * the mark below, and the object answers only the rider who closed the file
 * with that act; anyone else gets the same 403 there, with nothing written.
 */
const CLOSING_ACTS: ReadonlySet<string> = new Set(['POST /delivery/drop', 'POST /return/handover']);
/**
 * Founder choice 4: an order Shop+ cancelled after the seal is never handed
 * to the buyer and no door payment is asked for it. Logistics says so on its
 * course answer (`commandeAnnulee`, only when true, only on a live course);
 * these two acts are refused by that name here, before the object, so
 * nothing is written. A logistics one release behind does not say: today's
 * behaviour stays. The return acts stay open: the parcel goes home.
 */
const REFUSES_SI_ANNULEE: ReadonlySet<string> = new Set(['POST /delivery/drop', 'POST /door/inspection']);
/** Set by this router alone, on a request it builds with fresh headers, so
 *  no caller can send it or strip it. */
const COURSE_NOT_ACCEPTED = 'X-Rider-Course-Not-Accepted';

/**
 * ═══ VRAI-ROUTE — THE TWO PRODUCER DOORS, each opening almost nothing ═══
 *
 * The chain used to be opened and armed by the FOUNDER'S key alone, which
 * made every live delivery wait on his hands. The founder's ruling (2026-08-10)
 * moves both acts onto machine roads — and each road gets its OWN key and its
 * OWN allowlist, because the four-secrets law (Build Spec §5.6, « never
 * substituted ») must hold at the door, not by politeness:
 *
 *   · `/produce/*`      — LOGISTICS' key (`SERA_PRODUCE_SECRET`). Opens the
 *     chain at dispatch (`/order/open`) and arms the machine-carried
 *     `pickup_verification_code` it mints at assign. It can NEVER arm the
 *     buyer's drop code: logistics is the carrier's book, and the carrier
 *     must never hold the buyer's secret.
 *   · `/produce-shop/*` — SHOP+'S key (`SHOP_ARM_SECRET`). THREE acts, and
 *     honestly named: it arms the `buyer_drop_code` minted at payment
 *     confirmation, — COLIS-FOURNISSEUR-1 — it declares a package's door
 *     collection reference to each article's file before the charge
 *     (`/door-reference`, no money: it only lets that reference be heard),
 *     and — PORTE-CUSTODY part A (2026-08-14) — it forwards
 *     the provider-actored `payment.door_leg_confirmed.v1` to
 *     `/door-signal`, the Option-B door-payment truth. On that act custody
 *     judges the event's name, its sender class, its order and that it is
 *     funded (held or captured), refuse-closed; the amount is Shop+'s to
 *     judge against its Quote before it forwards — Séra restates no amount
 *     (SE-I09). NOTHING else: not
 *     the pickup code (Shop+ is not the carrier), not `/order/open`
 *     (Shop+ does not know the dispatch chain).
 *
 * Neither door can arm `custody_seal` — the seal is register-at-begin now
 * (the rider's typed seal binds on first use; see custody-spine.ts). Neither
 * door reaches a read, a verification, or any delivery act. The kind check
 * below is the enforcement, not the comment.
 */
// REPROGRAMMATION-2 — logistics' door also carries the DISPATCHER's decision
// on a rescheduled course (`/return/apply`: the founder's console act, relayed
// on his ops key) and the wire reviver it calls on his board read. Neither
// arms a secret, reads a record, or moves custody.
// MANIFESTE-1 — `GET /custodian` is logistics' read of the ledger's current
// custodian (SE3.2 end-shift, SE3.1 manifest): a read, on the same key.
// The buyer's code lock: logistics reads it for the founder's board and
// relays his console unlock. Never a rider's act, never Shop+'s.
const PRODUCE_ROUTES: ReadonlySet<string> = new Set([
  'POST /order/open', 'POST /secrets/arm', 'POST /return/apply', 'POST /wires/reviver', 'GET /custodian',
  'GET /drop-code/lock', 'POST /drop-code/unlock',
  // A parcel lost on the road: the founder's console act, relayed per article.
  'POST /colis/perdu',
  // « Le coursier ne revient pas »: the founder cancels an unsealed pickup
  // check, relayed per article. Never a rider's act, never Shop+'s.
  'POST /pickup/annuler',
  // « Renvoyer au vendeur » for a parcel whose order Shop+ cancelled after
  // the seal: the founder's console act, relayed per article. It opens the
  // return; custody still moves only at the two keys. Never a rider's act.
  'POST /return/annulee',
]);
// COLIS-FOURNISSEUR-1 — a third act: Shop+ declares a package's door
// collection reference to each article's file before the charge. It carries
// no money and pays nothing; the provider's confirmation still must name it.
const PRODUCE_SHOP_ROUTES: ReadonlySet<string> = new Set(['POST /secrets/arm', 'POST /door-signal', 'POST /door-reference']);

/**
 * CLE-GARDE-1 (founder, 2026-12-01, « Reading, unlock, lost only ») — the
 * founder's door: « It keeps reading files; unlocking a code and « Déclaré
 * perdu » still work from your consoles. It can no longer finish a delivery,
 * say a buyer paid at the door, or set codes. » Every other act has its own
 * door and its own hand: the producers arm, Shop+ carries the provider's
 * word, the rider acts on his own code (SE-I05, SE-I09, §5.6).
 */
const OPS_ROUTES: ReadonlySet<string> = new Set([
  'GET /ledger', 'GET /ledger/verify', 'GET /attestations', 'GET /events', 'GET /custodian',
  'GET /drop-code/lock', 'GET /liability-claims',
  'POST /drop-code/unlock', 'POST /colis/perdu',
]);

/**
 * MESSAGES-PARTAGES-1 (canon 3.30.0) — the message Shop+ sends on each of its
 * three routes, in its one strict canon shape. Read here, after the router's
 * own checks (the route, the key, the JSON, the order id, the armable kind),
 * so each of those keeps its answer. It runs before the object is reached, so
 * a body no app sends (one with an unknown field) is now refused by name
 * before the object's own refusals (`order_not_open`, `command_log_tampered`,
 * `order_id_does_not_name_this_object`); a canon body still reaches each of
 * those with its old answer. The object still applies its own bounds to the
 * same verbatim body.
 */
const SHOP_DOOR_MESSAGES = {
  '/secrets/arm': DropCodeArmMessageV1Schema,
  '/door-reference': DoorReferenceMessageV1Schema,
  '/door-signal': DoorSignalMessageV1Schema,
} as const;

/** The field a refused message is refused on: the field of the first problem
 *  the shape reports, which is always a field that is actually wrong. A body
 *  that is not an object has none. */
function champRefuse(issues: readonly { readonly code: string; readonly path: readonly PropertyKey[]; readonly keys?: readonly string[] }[]): string | undefined {
  const premier = issues[0]!;
  const champ = premier.code === 'unrecognized_keys' ? premier.keys?.[0] : premier.path[0];
  return champ === undefined ? undefined : String(champ);
}

/* ═══ THE SERVICE'S LOG — one line per request, never a person's data ═══ */

const SERVICE_NAME = 'custody-service';
/** The Shop+ logger's own cap, kept here so a caller's header cannot fill a line. */
const CORRELATION_ID_MAX = 64;

/** The object's own routes, each named under the founder's door — a line names
 *  the path even where that door refuses it (see OPS_ROUTES). */
const ROUTES_OBJET = [
  '/attestations', '/colis/perdu', '/custodian', '/custody/begin', '/delivery/decide', '/delivery/drop',
  '/delivery/evidence', '/door-reference', '/door-signal', '/door/expire', '/door/inspection', '/door/refusal',
  '/drop-code/lock', '/drop-code/unlock', '/events', '/ledger', '/ledger/verify', '/liability-claims',
  '/order/open', '/pickup/annuler', '/return/annulee', '/return/apply', '/return/claim', '/return/handover', '/return/open', '/secrets/arm',
  '/transit/arrive', '/transit/depart', '/verification', '/wires/reviver',
];
const cheminsDe = (routes: ReadonlySet<string>): string[] => [...routes].map((r) => r.slice(r.indexOf(' ') + 1));
/** Every path a door opens. A line names one of these, never the path as it came in. */
const ROUTES: ReadonlySet<string> = new Set([
  '/health',
  '/ops/restauration',
  ...ROUTES_OBJET.map((r) => `/ops${r}`),
  ...cheminsDe(RIDER_ROUTES).map((r) => `/rider${r}`),
  ...cheminsDe(PRODUCE_ROUTES).map((r) => `/produce${r}`),
  ...cheminsDe(PRODUCE_SHOP_ROUTES).map((r) => `/produce-shop${r}`),
]);

const routeDe = (pathname: string): string => (ROUTES.has(pathname) ? pathname : 'unmatched');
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

async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const keyBytes = crypto.getRandomValues(new Uint8Array(32));
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const [da, db] = await Promise.all([
    crypto.subtle.sign('HMAC', key, enc.encode(a)),
    crypto.subtle.sign('HMAC', key, enc.encode(b)),
  ]);
  const va = new Uint8Array(da);
  const vb = new Uint8Array(db);
  let diff = 0;
  for (let i = 0; i < va.length; i += 1) diff |= (va[i] as number) ^ (vb[i] as number);
  return diff === 0;
}

/** The one 401 — IDENTICAL for every rejection, so it can never leak. */
function unauthorized(): Response {
  return Response.json({ error: 'unauthorized' }, { status: 401 });
}

const directoryUnavailable = (): Response =>
  Response.json({ ok: false, reason: 'rider_directory_unavailable' }, { status: 503 });

// A copy of logistics' bounded read (its worker/index.ts), for the one body this door reads before it knows the caller.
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

const tropGros = (): Response => Response.json({ ok: false, reason: 'body_too_large' }, { status: 413 });

/**
 * Does this rider hold THIS order's accepted course, as logistics says it?
 * `null` is yes; every other answer is the response to send, before anything
 * is written. Only a clear `courseAcceptee` counts: a logistics that is
 * silent, failing, or one release behind (no such field) is « try again »,
 * never a pass. The refusal names no other rider and no other course.
 */
async function courseRefusee(
  logistics: NonNullable<Env['LOGISTICS']>,
  verifySecret: string,
  code: string,
  orderId: string,
  attestedRider: string,
): Promise<Response | null> {
  let resolved: Response;
  try {
    resolved = await logistics.fetch(
      new Request('https://logistics/verify/rider-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `${BEARER_PREFIX}${verifySecret}` },
        body: JSON.stringify({ code, orderId }),
      }),
    );
  } catch {
    return directoryUnavailable();
  }
  if (resolved.status >= 500) return directoryUnavailable();
  if (!resolved.ok) return unauthorized();
  const answer = (await resolved.json().catch(() => null)) as Record<string, unknown> | null;
  const riderId = answer?.['riderId'];
  // The same code must still name the same rider it named a moment ago.
  if (answer?.['ok'] !== true || typeof riderId !== 'string' || riderId.trim() !== attestedRider) {
    return unauthorized();
  }
  const acceptee = answer['courseAcceptee'];
  if (typeof acceptee !== 'boolean') return directoryUnavailable();
  if (!acceptee) return Response.json({ ok: false, reason: 'rider_not_assigned' }, { status: 403 });
  // Founder choice 10: a rider on the founder's list for this order's supplier
  // never takes it. A logistics one release behind does not say: nothing is refused.
  if (answer['fournisseurExclu'] === true) return Response.json({ ok: false, reason: 'rider_excluded_for_supplier' }, { status: 403 });
  return null;
}

/**
 * `next` is the key's next value while it changes — required, so every door
 * says which next value it accepts.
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

/** The order this request concerns — it names the object, so it is required
 *  on every custody route and is never inferred. */
const MAX_ORDER_ID = 256;
/**
 * ⚠ VERIFIER MINOR (round 5) — THE OUTER DOOR BOUNDS IT TOO. The order id is
 * put into a REQUEST HEADER on the way to the object, and header grammar
 * rejects CR/LF/NUL — so `new Request(...)` threw before any of the object's
 * own `MAX_ID` checks could run, and the door answered a raw, uncaught
 * `TypeError` 500 instead of the structured `{ok:false, reason}` it returns
 * everywhere else. Nothing was written and it still failed closed, but a door
 * that can be made to crash is not a door that can be reasoned about.
 */
const isUsableOrderId = (v: string): boolean =>
  v.length <= MAX_ORDER_ID && !/[\u0000-\u001f\u007f]/.test(v);

function orderIdOf(url: URL, body: unknown): string | null {
  const fromQuery = url.searchParams.get('orderId');
  if (fromQuery !== null && fromQuery.trim() !== '') return fromQuery.trim();
  if (body !== null && typeof body === 'object' && !Array.isArray(body)) {
    const v = (body as Record<string, unknown>)['orderId'];
    if (typeof v === 'string' && v.trim() !== '') return v.trim();
  }
  return null;
}

export default {
  // THE SERVICE'S LOG — every request writes ONE line; the answer leaves untouched.
  async fetch(request: Request, env: Env): Promise<Response> {
    const debut = Date.now();
    const route = routeDe(new URL(request.url).pathname);
    const method = METHODES.has(request.method) ? request.method : 'OTHER';
    // The order the door resolved, filled in by the router once and never read again from the request;
    // the restauration door's class, act and fingerprint, once its body has passed.
    const resolu: { orderId?: string; classe?: string; action?: string; empreinte?: string } = {};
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
        ...idJournal(resolu.orderId),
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
      ...idJournal(resolu.orderId),
      ...acteJournal(resolu),
    });
    return res;
  },
};

// The Worker's routes, unchanged; kept at their former indentation so the
// move into this function is the only change to them.
async function repondre(request: Request, env: Env, resolu: { orderId?: string; classe?: string; action?: string; empreinte?: string }): Promise<Response> {
    const url = new URL(request.url);

    // RESTAURATION — the object side is reached through the door below and
    // nothing else: `/ops/*` strips its prefix and forwards the rest, so a
    // path holding the object's prefix anywhere is closed before any key.
    if (cheminRestauration(url.pathname)) {
      return Response.json({ ok: false, reason: 'not_found' }, { status: 404 });
    }

    if (request.method === 'GET' && url.pathname === '/health') {
      // Unauthenticated liveness for the post-deploy provenance probe — no
      // custody data, no ledger, nothing enumerable.
      return Response.json({
        ok: true,
        service: 'custody-service',
        release: __SERA_RELEASE__,
        canon: __SERA_CANON__,
      });
    }

    if (url.pathname === '/ops/restauration') {
      // ONE key and no next value: see `RESTAURATION_CLE`.
      if (!(await authorized(request, env.RESTAURATION_CLE, undefined))) return unauthorized();
      if (request.method !== 'POST') return Response.json({ ok: false, reason: 'not_found' }, { status: 404 });
      return porteRestauration(request, env, resolu);
    }

    /**
     * ═══ SE-LIVE-4b-ii — TWO DOORS, AND THE OBJECT IS TOLD WHICH ONE ═══
     *
     * `/ops/*` is the FOUNDER'S key: whatever rider it names is his
     * ATTESTATION of who acted. `/rider/*` is the RIDER'S OWN personal code,
     * resolved against logistics — the one book that mints and revokes it
     * (founder ruling 2026-08-07). A revoked code stops working here the
     * instant it stops working there, because both read the same hash.
     *
     * ⚠ THE RESOLVED IDENTITY NEVER COMES FROM THE REQUEST. On the rider path
     * the router puts logistics' answer into a FRESH headers object, so a
     * caller cannot supply it and cannot override it — the same discipline
     * `X-Custody-Object` has carried since SE-LIVE-3 round 1. A `riderId` in
     * the body is ignored on this path.
     */
    const riderPath = url.pathname.startsWith('/rider/');
    // `/produce-shop/` does not start with `/produce/` (the next byte is `-`,
    // not `/`), so the two prefixes are disjoint — but they are still tested
    // in this order so a future rename cannot silently shadow the stricter
    // door with the looser one.
    const produceShopPath = url.pathname.startsWith('/produce-shop/');
    const producePath = !produceShopPath && url.pathname.startsWith('/produce/');
    let attestedRider: string | null = null;
    let riderCode = '';
    // The rider door's door acts read the body BEFORE logistics (one course
    // question about THIS order, below); every other door reads it after.
    let corps: string | undefined;
    let horsCourse = false;

    if (riderPath) {
      // PORTE-FICHIER-1 — the ceiling before anything, logistics included.
      if (!(await admis(env.LIMITE_PORTE_LIVREUR, request))) return refusLimite();
      const acte = `${request.method} ${url.pathname.replace(/^\/rider/, '')}`;
      // ⚠ THE ALLOWLIST RUNS FIRST — see RIDER_ROUTES. Answered with the same
      // `not_found` the unknown-path branch below returns, so the rider door
      // never becomes a way to enumerate what the founder's door has.
      if (!RIDER_ROUTES.has(acte)) {
        return Response.json({ ok: false, reason: 'not_found' }, { status: 404 });
      }
      const header = request.headers.get('Authorization') ?? '';
      const code = header.startsWith(BEARER_PREFIX) ? header.slice(BEARER_PREFIX.length) : '';
      if (code === '' || env.LOGISTICS === undefined || (env.SERA_RIDER_VERIFY_SECRET ?? '') === '') {
        // Fail closed, and identically: an unwired custody Worker must not be
        // distinguishable from a wrong code.
        return unauthorized();
      }
      /**
       * PORTE-FICHIER-1 — a door act asks logistics ONE question: who this
       * code is, and whether he holds this order's accepted course. An order
       * the body does not name usably is asked identity only, so a bad code
       * is still the 401 before the 400 below. The two pickup acts keep
       * their own second question (`courseRefusee`).
       */
      const question: { code: string; orderId?: string } = { code };
      if (!PICKUP_ACTS.has(acte)) {
        const octets = await lireBorne(request, CORPS_MAX);
        if (octets === null) return tropGros();
        corps = new TextDecoder().decode(octets);
        let lu: unknown = null;
        try {
          lu = corps === '' ? null : JSON.parse(corps);
        } catch {
          lu = null;
        }
        const ordre = orderIdOf(url, lu);
        if (ordre !== null && isUsableOrderId(ordre)) question.orderId = ordre;
      }
      let resolved: Response;
      try {
        resolved = await env.LOGISTICS.fetch(
          new Request('https://logistics/verify/rider-code', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `${BEARER_PREFIX}${env.SERA_RIDER_VERIFY_SECRET}`,
            },
            body: JSON.stringify(question),
          }),
        );
      } catch {
        // Logistics unreachable is not « bad code » — say so, structured, and
        // never with a stack trace (the round-3 door-crash lesson).
        return Response.json({ ok: false, reason: 'rider_directory_unavailable' }, { status: 503 });
      }
      /**
       * ⚠ « DOWN » AND « WRONG » ARE DIFFERENT ANSWERS, and conflating them is
       * cruel to a rider standing at a door: one means try again, the other
       * means your code is dead. A service binding surfaces a thrown target as
       * a 5xx rather than by throwing at the call site, so the catch above is
       * not enough on its own — my own test caught that by getting a 401 where
       * it expected 503.
       */
      if (resolved.status >= 500) {
        return Response.json({ ok: false, reason: 'rider_directory_unavailable' }, { status: 503 });
      }
      if (!resolved.ok) return unauthorized();
      const answer = (await resolved.json().catch(() => null)) as Record<string, unknown> | null;
      const riderId = answer?.['riderId'];
      // CORROBORATED, NOT COUNTED — `ok:true` is not an identity. A directory
      // that answers without naming a usable rider is a refusal, not a pass.
      if (answer?.['ok'] !== true || typeof riderId !== 'string' || riderId.trim() === '') {
        return unauthorized();
      }
      attestedRider = riderId.trim();
      riderCode = code;
      if (question.orderId !== undefined) {
        // Only a clear `courseAcceptee` counts, as for the pickup acts.
        const acceptee = answer['courseAcceptee'];
        if (typeof acceptee !== 'boolean') return directoryUnavailable();
        if (!acceptee) {
          if (!CLOSING_ACTS.has(acte)) return Response.json({ ok: false, reason: 'rider_not_assigned' }, { status: 403 });
          horsCourse = true;
        }
        if (acceptee && answer['commandeAnnulee'] === true && REFUSES_SI_ANNULEE.has(acte)) {
          return Response.json({ ok: false, reason: 'order_cancelled' }, { status: 409 });
        }
      }
    } else if (produceShopPath || producePath) {
      // The allowlist first, answered as `not_found` — same discipline as the
      // rider door: a producer key must not become a way to enumerate routes.
      const routes = produceShopPath ? PRODUCE_SHOP_ROUTES : PRODUCE_ROUTES;
      const stripped = url.pathname.replace(/^\/produce(-shop)?/, '');
      if (!routes.has(`${request.method} ${stripped}`)) {
        return Response.json({ ok: false, reason: 'not_found' }, { status: 404 });
      }
      // Each door's next value is chosen with its key, so one producer's next
      // value can never open the other producer's door.
      const [key, keyNext] = produceShopPath
        ? [env.SHOP_ARM_SECRET, env.SHOP_ARM_SECRET_NEXT]
        : [env.SERA_PRODUCE_SECRET, env.SERA_PRODUCE_SECRET_NEXT];
      if (!(await authorized(request, key, keyNext))) return unauthorized();
    } else if (!url.pathname.startsWith('/ops/')) {
      return Response.json({ ok: false, reason: 'not_found' }, { status: 404 });
    } else if (!(await authorized(request, env.SERA_CUSTODY_OPS_SECRET, env.SERA_CUSTODY_OPS_SECRET_NEXT))) {
      return unauthorized();
    } else if (!OPS_ROUTES.has(`${request.method} ${url.pathname.replace(/^\/ops/, '')}`)) {
      // After the key, not before: without it every path answers the same
      // 401, so the list is never told to a caller who has no key.
      return Response.json({ ok: false, reason: 'not_found' }, { status: 404 });
    }

    // The body is read ONCE here (a Request body cannot be read twice) and
    // forwarded verbatim to the object, so the DO parses exactly what arrived.
    const raw = corps !== undefined ? corps : request.method === 'GET' ? null : await request.text();
    let parsed: unknown = null;
    if (raw !== null && raw !== '') {
      try {
        parsed = JSON.parse(raw);
      } catch {
        return Response.json({ ok: false, reason: 'malformed' }, { status: 400 });
      }
    }
    const orderId = orderIdOf(url, parsed);
    if (orderId === null) {
      return Response.json({ ok: false, reason: 'order_id_required' }, { status: 400 });
    }
    resolu.orderId = orderId;
    if (!isUsableOrderId(orderId)) {
      return Response.json({ ok: false, reason: 'order_id_not_usable' }, { status: 400 });
    }

    // The object's own two act names (custody-do.ts) are never a caller's: the
    // object reads an id with its spaces trimmed, so this check does too.
    const commandId = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)['command_id']
      : undefined;
    if (typeof commandId === 'string' && [PREFIXE_DECISION_AUTO, PREFIXE_REJUGE].some((p) => commandId.trim().startsWith(p))) {
      return Response.json({ ok: false, reason: 'command_id_reserved' }, { status: 400 });
    }

    // Asked only once the order is named and bounded: the course question is
    // about THIS order, and a malformed request is answered as one first.
    if (attestedRider !== null && PICKUP_ACTS.has(`${request.method} ${url.pathname.replace(/^\/rider/, '')}`)) {
      const refus = await courseRefusee(env.LOGISTICS!, env.SERA_RIDER_VERIFY_SECRET!, riderCode, orderId, attestedRider);
      if (refus !== null) return refus;
    }

    // The payment mode is Shop+'s fact, carried by logistics on every open; a
    // file is never opened under a mode nobody named (SE-I11 rides on it).
    if (producePath && url.pathname === '/produce/order/open') {
      const mode = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)['paymentMode']
        : undefined;
      if (mode === undefined || mode === null) {
        return Response.json({ ok: false, reason: 'payment_mode_required' }, { status: 400 });
      }
    }

    /**
     * ⚠ THE KIND CHECK IS THE FOUR-SECRETS LAW AT THE DOOR. Each producer key
     * arms exactly ONE kind; anything else — including the other door's kind,
     * and the seal, which no door pre-arms any more — is refused here, before
     * the object is ever reached. Enforced at the router because the object
     * cannot know which door a command came through, and « never substituted »
     * (Build Spec §5.6) must not depend on two remote services behaving.
     */
    if ((produceShopPath || producePath) && url.pathname.endsWith('/secrets/arm')) {
      const kind =
        parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)['kind']
          : undefined;
      // RETOUR-VIVANT-1 — LOGISTICS' door also arms the two return-handover
      // keys it mints when a return opens (SE6.2); Shop+'s door still arms
      // the buyer's code and nothing else. The seal stays un-armable at
      // either door.
      const armable: readonly unknown[] = produceShopPath
        ? ['buyer_drop_code']
        : ['pickup_verification_code', 'seller_return_acceptance', 'rider_return_confirmation'];
      if (!armable.includes(kind)) {
        return Response.json({ ok: false, reason: 'kind_not_armable_at_this_door' }, { status: 403 });
      }
    }

    if (produceShopPath) {
      const route = url.pathname.replace(/^\/produce-shop/, '') as keyof typeof SHOP_DOOR_MESSAGES;
      const lu = SHOP_DOOR_MESSAGES[route].safeParse(parsed);
      if (!lu.success) {
        const field = champRefuse(lu.error.issues);
        return Response.json(field === undefined ? { ok: false, reason: 'malformed' } : { ok: false, reason: 'malformed', field }, { status: 400 });
      }
    }

    const stub = env.CUSTODY.get(env.CUSTODY.idFromName(orderId));
    const inner = new Request(`https://custody${url.pathname.replace(/^\/(ops|rider|produce-shop|produce)/, '')}${url.search}`, {
      method: request.method,
      headers: {
        'Content-Type': 'application/json',
        // ⚠ VERIFIER MAJOR (round 1) — THE OBJECT IS TOLD ITS OWN NAME. The
        // router resolves the order from the query OR the body, so a mistyped
        // `?orderId=` opened a custody file whose chain said something else:
        // the record lived at an address nobody would ever look up again.
        // The object now refuses to open under a name that is not its chain.
        'X-Custody-Object': orderId,
        // Present ONLY on the rider path, and only ever logistics' answer.
        // Its presence is what tells the object the act is rider-authenticated
        // rather than founder-attested — so attribution is a property of the
        // door the request came through, never of anything a caller wrote.
        ...(attestedRider !== null ? { 'X-Rider-Authenticated': attestedRider } : {}),
        ...(horsCourse ? { [COURSE_NOT_ACCEPTED]: '1' } : {}),
      },
      ...(raw !== null && raw !== '' ? { body: raw } : {}),
    });
    /**
     * ⚠ VERIFIER MAJOR (round 3) — BELT AND BRACES ON THE OUTER DOOR. The
     * object's own catch-all cannot cover a rejection inside
     * `blockConcurrencyWhile` (that aborts the object first), and workerd
     * CANCELS a block that runs too long — measured at ~30 s, answering « the
     * Durable Object was reset ». Either way the door must answer in the shape
     * every other route answers in. The object is fixed too; this is the layer
     * that cannot be bypassed by whatever the next slice adds inside it.
     */
    try {
      return await stub.fetch(inner);
    } catch {
      return Response.json({ ok: false, reason: 'custody_object_unavailable' }, { status: 503 });
    }
}
