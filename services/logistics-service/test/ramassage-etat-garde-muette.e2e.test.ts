import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * ═══ « WAS THE PICKUP CODE ACCEPTED? » — CUSTODY'S FILE IS READ BY ITS OWN FORM; AN ANSWER CUSTODY NEVER GIVES IS SILENCE ═══
 *
 * When the book holds an order but cannot say « confirmé », the door asks
 * custody's own file before any « non confirmé ». That one read decides:
 * read wrongly, it would say « no » for a parcel a courier holds. So only
 * custody's own answer is read as an answer, and everything else — custody's
 * refusal of the key, or an answer custody never gives — is silence:
 * `503 { ok: false, reason: 'custody_unverifiable' }`, never « non_confirme ».
 *
 * One real logistics Worker under Miniflare, its CUSTODY binding the wire
 * below. The book holds the order by Shop+'s payment alone — no task, no
 * course — so neither the book's own yes nor « inconnue » can answer, and
 * custody is asked. Each answer is read with the asks the wire got for it.
 * The real custody Worker's own answers (a seal, a check, no holder yet, its
 * time bound, its absence) are walked in ramassage-etat.e2e.test.ts.
 */

/**
 * ═══ WIRE — custody's custodian read, as logistics reaches it over CUSTODY ═══
 *
 * ═══ BOUNDS (it may never exceed them) ═══
 * · It answers ONLY `GET /produce/custodian`. Any other request is recorded
 *   and throws, as a custody that is not there does: it never answers a
 *   success in custody's place.
 * · It records every ask: its path, the orderId asked, the Authorization it got.
 * · Its two REAL forms, copied from custody-service at this head:
 *   – a wrong produce key, `401 {"error":"unauthorized"}` — `unauthorized()`
 *     in worker/index.ts, answered when the Bearer is not the key the wire
 *     holds, before anything else, as custody's router does;
 *   – no file for the order, `200 {"ok":true,"open":false,"packageId":null,
 *     "currentCustodian":null}` — the `/custodian` read in worker/custody-do.ts.
 * · The answers custody NEVER gives, each set on purpose by the test and
 *   named as such: a 500 with no body; a 200 whose body is not JSON; a 200
 *   `{"ok":false}`; an open file that does not say `custodyBegun` as a
 *   boolean (a custody one deploy behind); an open file that does not say
 *   `pickupVerifiedBy` as a string or null.
 * · No other status, field or header.
 *
 * ═══ WHAT IT CANNOT PROVE ═══
 * Custody's real ledger (who holds the parcel, whether it was checked or
 * sealed), its open-file answers and its timing: the real custody Worker
 * answers those in ramassage-etat.e2e.test.ts.
 */
type Forme = 'sans_fichier' | 'cinq_cents_vide' | 'pas_du_json' | 'ok_faux' | 'sans_scelle' | 'sans_controle';

interface Fil {
  readonly fetch: (request: Request) => Promise<Response>;
  readonly recus: { path: string; orderId: string | null; authorization: string | null }[];
  forme: Forme;
  /** The produce key custody holds; a Bearer that is not it gets custody's own 401. */
  cle: string;
}

function filGarde(cle: string): Fil {
  const fil: Fil = {
    recus: [],
    forme: 'sans_fichier',
    cle,
    fetch: async (request: Request): Promise<Response> => {
      const url = new URL(request.url);
      fil.recus.push({ path: url.pathname, orderId: url.searchParams.get('orderId'), authorization: request.headers.get('Authorization') });
      if (request.method !== 'GET' || url.pathname !== '/produce/custodian') throw new Error('not custody\'s custodian read');
      if (request.headers.get('Authorization') !== `Bearer ${fil.cle}`) return Response.json({ error: 'unauthorized' }, { status: 401 });
      switch (fil.forme) {
        case 'sans_fichier':
          return Response.json({ ok: true, open: false, packageId: null, currentCustodian: null });
        case 'cinq_cents_vide':
          return new Response(null, { status: 500 });
        case 'pas_du_json':
          return new Response('qx pas du json', { status: 200, headers: { 'Content-Type': 'application/json' } });
        case 'ok_faux':
          return Response.json({ ok: false });
        case 'sans_scelle':
          return Response.json({ ok: true, open: true, packageId: 'pkg-garde-muette', currentCustodian: null, pickupVerifiedBy: null });
        case 'sans_controle':
          return Response.json({ ok: true, open: true, packageId: 'pkg-garde-muette', currentCustodian: null, custodyBegun: false });
      }
    },
  };
  return fil;
}

const OPS = 'test-ops-garde-muette';
const INTAKE = 'test-intake-garde-muette';
const PRODUCE = 'test-produce-garde-muette';
const F = 'ord-etat-garde-muette';
const NON_CONFIRME = { status: 200, json: { ok: true, verdict: 'non_confirme' } };
const MUETTE = { status: 503, json: { ok: false, reason: 'custody_unverifiable' } };

type Json = Record<string, unknown>;

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose()));
  live = [];
});

function spawn(fil: Fil): Miniflare {
  const mf = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'etat-garde-muette-')),
    serviceBindings: { CUSTODY: fil.fetch as never },
    bindings: { SERA_OPS_SECRET: OPS, SERA_INTAKE_SECRET: INTAKE, SERA_PRODUCE_SECRET: PRODUCE },
  });
  live.push(mf);
  return mf;
}

async function intake(mf: Miniflare, path: string, body: unknown): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${INTAKE}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

describe('custody\'s answer is read by its own form — the real Worker, custody a wire of real and never-given answers', () => {
  it('no file: non_confirme; custody refusing the key, or answering what it never gives: 503 custody_unverifiable — custody asked once each, with the produce key', async () => {
    const fil = filGarde(PRODUCE);
    const mf = spawn(fil);
    expect((await intake(mf, '/intake/funding', { orderId: F, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: '2026-12-03T09:00:00.000Z' })).status).toBe(200);

    const cas: [string, () => void][] = [
      ['no file — custody\'s own answer', () => undefined],
      ['a wrong produce key — custody\'s own 401', () => { fil.cle = 'test-produce-garde-muette-changee'; }],
      ['a 500 with no body — never given', () => { fil.cle = PRODUCE; fil.forme = 'cinq_cents_vide'; }],
      ['a 200 that is not JSON — never given', () => { fil.forme = 'pas_du_json'; }],
      ['a 200 {ok:false} — never given', () => { fil.forme = 'ok_faux'; }],
      ['an open file without custodyBegun — never given', () => { fil.forme = 'sans_scelle'; }],
      ['an open file without pickupVerifiedBy — never given', () => { fil.forme = 'sans_controle'; }],
    ];
    const vus: { forme: string; reponse: { status: number; json: Json }; asks: Fil['recus'] }[] = [];
    for (const [forme, poser] of cas) {
      poser();
      const avant = fil.recus.length;
      const reponse = await intake(mf, '/intake/ramassage/etat', { orderId: F });
      vus.push({ forme, reponse, asks: fil.recus.slice(avant).filter((a) => a.orderId === F) });
    }
    const uneFois = [{ path: '/produce/custodian', orderId: F, authorization: `Bearer ${PRODUCE}` }];
    expect(vus).toEqual(cas.map(([forme], i) => ({ forme, reponse: i === 0 ? NON_CONFIRME : MUETTE, asks: uneFois })));
    expect(fil.recus.filter((a) => a.path !== '/produce/custodian'), 'logistics asked custody nothing but its custodian read').toEqual([]);
  }, 60_000);
});
