import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { annulationAncienne, empreinte, ouvrirSousLesMemesNoms, remettre, type AnnulationAncienne } from './annulation-ancienne';

/**
 * ═══ « RETIRER » AND THE RIDER'S CHECK AT THE STALL, AT THE SAME MOMENT — BOTH REAL WORKERS ═══
 *
 * « Retirer » asks custody, before an order on an accepted course leaves the
 * board, whether its goods were checked or sealed; custody's answer travels
 * back over the network. If the rider checks the goods while that answer is
 * on its way, the order left the board with a check custody had just
 * accepted: goods checked at the stall on no course, which no door could
 * then close. It ends as « Reprendre » ends the same race (founder ruling on
 * « Reprendre » and the seal): the order is marked first, so custody hears it
 * is not accepted and refuses the check, then custody is asked again; a check
 * that landed before the mark refuses « Retirer » by name, the course kept.
 *
 * Which course: the release before this one stored Shop+'s cancel on a course
 * still live (this release ends such a course at the cancel), so « Retirer »
 * meets those — and their rider can still check the goods, since the course
 * is his and accepted. That state is never written by hand: its rows, recorded
 * by that release's own bundles (annulation-ancienne.ts, scenario
 * « retirer-course-acceptee »), are put back and this release wakes on them.
 *
 * The bindings are reprise-et-scelle.e2e's: they only HOLD one answer on its
 * way back, never change it. Outcomes are read from custody's ledger and
 * logistics' board.
 */

const OPS = 'test-ops-retirer-controle';
const VERIFY = 'test-verify-retirer-controle';
const CUSTODY_OPS = 'test-custody-ops-retirer-controle';
const PRODUCE_KEY = 'test-produce-key-retirer-controle';
const LIVREE_KEY = 'test-course-livree-key-retirer-controle';
const CUSTODY_SCRIPT = join(import.meta.dirname, '..', '..', 'custody-service', 'dist-worker', 'worker.mjs');
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };

type Json = Record<string, unknown>;

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose().catch(() => undefined)));
  live = [];
});

type Question = (path: string, corps: string, search: string) => boolean;

/**
 * One binding's road, passed through untouched — except that `retenir` holds
 * the NEXT answer matching its question until `lacher` (the other side has
 * already acted, its answer is late), and `retenirDemande` holds the NEXT
 * request before it reaches the other side (the message is late), as a slow
 * network does, and `couper` drops the next one. Nothing is ever changed.
 */
function route(cible: () => Miniflare) {
  const tenue = (match: Question, quoi: string) => {
    let lacher = (): void => undefined;
    const lache = new Promise<void>((r) => (lacher = r));
    let arrive = (): void => undefined;
    const arrivee = new Promise<void>((r) => (arrive = r));
    return {
      match,
      arrive: () => arrive(),
      lache,
      handle: {
        arrivee: () => Promise.race([arrivee, new Promise<never>((_, non) => setTimeout(() => non(new Error(`the held ${quoi} never came`)), 10_000))]),
        lacher: () => lacher(),
      },
    };
  };
  let reponseTenue: ReturnType<typeof tenue> | undefined;
  let demandeTenue: ReturnType<typeof tenue> | undefined;
  let coupee: Question | undefined;
  const passer = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const corps = request.method === 'GET' ? '' : await request.clone().text();
    if (coupee?.(url.pathname, corps, url.search) === true) {
      coupee = undefined;
      throw new Error('network cut');
    }
    const avant = demandeTenue;
    if (avant?.match(url.pathname, corps, url.search) === true) {
      demandeTenue = undefined;
      avant.arrive();
      await avant.lache;
    }
    const reponse = (await cible().dispatchFetch(request.url, request as never)) as unknown as Response;
    const apres = reponseTenue;
    if (apres?.match(url.pathname, corps, url.search) !== true) return reponse;
    reponseTenue = undefined;
    const texte = await reponse.text();
    apres.arrive();
    await apres.lache;
    return new Response(texte, { status: reponse.status, headers: { 'Content-Type': 'application/json' } });
  };
  const retenir = (match: Question) => {
    reponseTenue = tenue(match, 'answer');
    return reponseTenue.handle;
  };
  const retenirDemande = (match: Question) => {
    demandeTenue = tenue(match, 'request');
    return demandeTenue.handle;
  };
  /** The next request matching the question never arrives: the network fails. */
  const couper = (match: Question) => {
    coupee = match;
  };
  return { passer, retenir, retenirDemande, couper };
}

interface Banc {
  logistics: Miniflare;
  custody: Miniflare;
  /** logistics → custody */
  versCustody: ReturnType<typeof route>;
  /** custody → logistics */
  versLogistique: ReturnType<typeof route>;
}

/** Both shipped Workers on the folders named, each behind the other's held road. */
function bancSur(dirL: string, dirC: string): Banc {
  const hold: { logistics?: Miniflare; custody?: Miniflare } = {};
  const versCustody = route(() => hold.custody!);
  const versLogistique = route(() => hold.logistics!);
  hold.custody = new Miniflare({
    modules: [{ type: 'ESModule', path: 'custody-worker.mjs', contents: readFileSync(CUSTODY_SCRIPT, 'utf8') }],
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: dirC,
    serviceBindings: { LOGISTICS: versLogistique.passer as never },
    bindings: { SERA_CUSTODY_OPS_SECRET: CUSTODY_OPS, SERA_PRODUCE_SECRET: PRODUCE_KEY, SERA_RIDER_VERIFY_SECRET: VERIFY, SERA_COURSE_LIVREE_SECRET: LIVREE_KEY },
  });
  live.push(hold.custody);
  hold.logistics = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: dirL,
    serviceBindings: { CUSTODY: versCustody.passer as never },
    bindings: { SERA_OPS_SECRET: OPS, SERA_INTAKE_SECRET: 'test-intake-retirer-controle', SERA_RIDER_VERIFY_SECRET: VERIFY, SERA_PRODUCE_SECRET: PRODUCE_KEY, SERA_COURSE_LIVREE_SECRET: LIVREE_KEY },
  });
  live.push(hold.logistics);
  return { logistics: hold.logistics, custody: hold.custody, versCustody, versLogistique };
}

/** The recorded rows put back under fresh objects; this release wakes on them. */
async function reveille(): Promise<{ b: Banc; f: AnnulationAncienne }> {
  const f = annulationAncienne('retirer-course-acceptee');
  const dirL = mkdtempSync(join(tmpdir(), 'retirer-controle-logistics-'));
  const dirC = mkdtempSync(join(tmpdir(), 'retirer-controle-custody-'));
  const premier = bancSur(dirL, dirC);
  const ouverts = await ouvrirSousLesMemesNoms(f, premier.logistics, dirL, OPS, premier.custody, dirC);
  await premier.logistics.dispose();
  await premier.custody.dispose();
  live = live.filter((m) => m !== premier.logistics && m !== premier.custody);
  remettre(f, ouverts);
  return { b: bancSur(dirL, dirC), f };
}

async function appel(mf: Miniflare, host: string, key: string, path: string, body?: unknown): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://${host}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

const ops = (b: Banc, path: string, body?: unknown) => appel(b.logistics, 'logistics', OPS, path, body);
const tableau = async (b: Banc) => (await ops(b, '/ops/board')).json['board'] as { assignments: Json[] };
const ledger = async (b: Banc, orderId: string) => JSON.stringify((await appel(b.custody, 'custody', CUSTODY_OPS, `/ops/ledger?orderId=${orderId}`)).json);
/** The rider's check at custody's real rider door, with his own code. */
const verifier = (b: Banc, code: string, orderId: string, pickup: string, tag: string) =>
  appel(b.custody, 'custody', code, '/rider/verification', { orderId, command_id: `v-${tag}`, presentedPickupCode: pickup, checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${tag}` });
const NON_ACCEPTEE = { status: 403, json: { ok: false, reason: 'rider_not_assigned' } };

/** Logistics' n-th custody read of this order since the hold was set. */
const lectureDe = (orderId: string, n: number) => {
  let lus = 0;
  return (path: string, _c: string, search: string) => path === '/produce/custodian' && search.includes(orderId) && (lus += 1) === n;
};

const A = 'ord-essai-a';
/** The pickup code that release armed at custody for A's course (its recorded outbox row). */
const PICKUP = 'K9H-8WD';

describe('« Retirer » while the rider checks the goods: never a check left on no course', () => {
  it('custody’s last answer before the order leaves is late; a check tried meanwhile is refused at custody’s door with nothing written → the order leaves, and custody holds no check for it', async () => {
    const { b, f } = await reveille();
    expect(empreinte(f), 'the rows as the base release wrote them').toBe('048507b998c656b5a34fe01d2f018c5a439cc199588392f406d2d5b5f53a5da4');
    const { code, assignmentId } = f.answers as { code: string; assignmentId: string };
    const derniere = b.versCustody.retenir(lectureDe(A, 2));
    const retrait = ops(b, '/ops/order/retirer', { command_id: 'ret-rc1', orderId: A });
    await derniere.arrivee();
    const avant = await ledger(b, A);
    expect(await verifier(b, code, A, PICKUP, 'rc1'), 'a check while « Retirer » decides').toEqual(NON_ACCEPTEE);
    expect(await ledger(b, A), 'nothing written for it').toBe(avant);
    derniere.lacher();

    expect((await retrait).json).toMatchObject({ ok: true, status: 'retire' });
    expect((await tableau(b)).assignments.find((a) => a['assignmentId'] === assignmentId), 'the course left the board').toBeUndefined();
    expect(await ledger(b, A), 'custody holds no check of goods that left the board').not.toContain('ev-rc1');
  }, 60_000);

  it('a check that lands while custody’s first answer travels refuses « Retirer » by name; the course stays his', async () => {
    const { b, f } = await reveille();
    const { code, assignmentId } = f.answers as { code: string; assignmentId: string };
    const premiere = b.versCustody.retenir(lectureDe(A, 1));
    const retrait = ops(b, '/ops/order/retirer', { command_id: 'ret-rc2', orderId: A });
    await premiere.arrivee();
    const check = await verifier(b, code, A, PICKUP, 'rc2');
    expect(check.json, JSON.stringify(check.json)).toMatchObject({ kind: 'accepted' });
    premiere.lacher();
    expect(await retrait).toEqual({ status: 409, json: { ok: false, reason: 'pickup_verified_not_sealed', orderIds: [A] } });
    expect((await tableau(b)).assignments.find((a) => a['assignmentId'] === assignmentId)).toMatchObject({ riderId: 'rider-boss', status: 'acknowledged' });
  }, 60_000);

  it('« Reprendre » marks the course while « Retirer »\'s first answer travels: « Retirer » answers « ask again » and touches nothing; « Reprendre » keeps its mark and ends as it would alone', async () => {
    const { b, f } = await reveille();
    const { code, assignmentId } = f.answers as { code: string; assignmentId: string };
    const premiere = b.versCustody.retenir(lectureDe(A, 1));
    const retrait = ops(b, '/ops/order/retirer', { command_id: 'ret-rc3', orderId: A });
    await premiere.arrivee();
    // « Reprendre » reads custody, marks the course, and reads again under its mark: that answer is late.
    const sousSaMarque = b.versCustody.retenir(lectureDe(A, 2));
    const reprise = ops(b, '/ops/assignment/take-back', { command_id: 'rep-rc3', assignmentId, custodyNotBegun: true });
    try {
      await sousSaMarque.arrivee();

      premiere.lacher();
      expect(await retrait, '« Retirer » met another act\'s mark').toEqual({ status: 503, json: { ok: false, reason: 'custody_unverifiable' } });
      expect((await tableau(b)).assignments.find((a) => a['assignmentId'] === assignmentId), 'the course is untouched').toMatchObject({ riderId: 'rider-boss', status: 'acknowledged' });
      const avant = await ledger(b, A);
      expect(await verifier(b, code, A, PICKUP, 'rc3'), '« Reprendre »\'s mark still holds').toEqual(NON_ACCEPTEE);
      expect(await ledger(b, A), 'nothing written for it').toBe(avant);
    } finally {
      // Both held answers are let go and both acts awaited whatever happened above: nothing is left in flight.
      premiere.lacher();
      sousSaMarque.lacher();
      await Promise.allSettled([retrait, reprise]);
    }
    const repris = await reprise;
    expect(repris.status, JSON.stringify(repris.json)).toBe(200);
    expect((repris.json['assignment'] as Json)['status']).toBe('taken_back_by_dispatch');
    expect((await tableau(b)).assignments.find((a) => a['assignmentId'] === assignmentId), 'the book, asked: « Reprendre » took the course back').toBeUndefined();
  }, 60_000);
});
