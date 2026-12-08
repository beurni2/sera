import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { custodyReelle, custodyReelleSur, PRODUCE_KEY_REEL } from './custody-reelle';
import { annulationAncienne, empreinte, ouvrirSousLesMemesNoms, remettre, type AnnulationAncienne } from './annulation-ancienne';
import { createManualConnectivity } from '../../../apps/rider-app/src/offline/connectivity';
import { httpShiftActs } from '../../../apps/rider-app/src/net/shift-acts';
import { httpRiderSession } from '../../../apps/rider-app/src/net/httpRiderSession';
import { httpCourses } from '../../../apps/dispatch-console/src/courses-port';

/**
 * ═══ PURGE-ESSAI — the founder clears his test courses, REAL against REAL ═══
 *
 * FOUNDER RULING (2026-08-10): « remove all of them … cause i want to use new
 * products again », and for Séra: « BOARD YES, CUSTODY NO ».
 *
 * REQUIRED BY THE NO-LOOP LAW: « a slice that crosses a seam is not done
 * until ONE test crosses that seam end to end. » So this drives the DISPATCH
 * CONSOLE'S OWN PORT against the REAL logistics Worker bundle
 * (`dist-worker/worker.mjs` in miniflare) and the RIDER APP'S OWN PORTS for
 * the rider half — and it asks the BOARD AND THE READS for the outcome, never
 * the retire response. A response that says « retiré » over a course still on
 * the board is exactly the class of lie this file exists to catch.
 *
 * The whole loop: real funding + readiness facts → the founder composes →
 * assigns → the rider ACCEPTS (the lease anchors, the state nothing else can
 * end) → the console retires the order → the board is clear, the rider is free
 * AND CAN BE GIVEN A NEW COURSE (the stranded-lease assertion, SE-I01), the
 * order does NOT resurrect on « à préparer », and a second retire converges on
 * `inconnu`.
 */

const OPS = 'test-ops-retirer';
const INTAKE = 'test-intake-retirer';
const VERIFY = 'test-verify-retirer';

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose()));
  live = [];
});

function spawn(dir: string = mkdtempSync(join(tmpdir(), 'retirer-')), custody: (request: Request) => Promise<Response> = custodyReelle(live)): Miniflare {
  const mf = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: dir,
    // Taking back or clearing an accepted course asks custody first: the real one answers.
    serviceBindings: { CUSTODY: custody as never },
    bindings: { SERA_OPS_SECRET: OPS, SERA_INTAKE_SECRET: INTAKE, SERA_RIDER_VERIFY_SECRET: VERIFY, SERA_PRODUCE_SECRET: PRODUCE_KEY_REEL },
  });
  live.push(mf);
  return mf;
}

type Json = Record<string, unknown>;

/**
 * Shop+'s cancel as the release before this one stored it: on a course still
 * live (this release ends such a course at the cancel). Its rows, recorded by
 * that release's own bundles (see annulation-ancienne.ts), are put back under
 * fresh objects, and this release wakes on them; the answers that release gave
 * before the act come with them.
 */
async function reveille(scenario: string): Promise<{ mf: Miniflare; f: AnnulationAncienne }> {
  const f = annulationAncienne(scenario);
  const dirL = mkdtempSync(join(tmpdir(), 'retirer-ancien-'));
  const dirC = mkdtempSync(join(tmpdir(), 'retirer-ancien-custody-'));
  const c = custodyReelleSur(live, dirC);
  const l = spawn(dirL, c.binding);
  const ouverts = await ouvrirSousLesMemesNoms(f, l, dirL, OPS, c.mf, dirC);
  await l.dispose();
  await c.mf.dispose();
  live = live.filter((m) => m !== l && m !== c.mf);
  remettre(f, ouverts);
  return { mf: spawn(dirL, custodyReelleSur(live, dirC).binding), f };
}

async function ops(mf: Miniflare, path: string, body?: unknown): Promise<Json> {
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${OPS}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return (await res.json()) as Json;
}

async function intake(mf: Miniflare, path: string, body: unknown): Promise<void> {
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${INTAKE}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  expect(res.status, path).toBe(200);
}

function appPorts(mf: Miniflare) {
  const fetchFn = ((url: string, init?: RequestInit) => mf.dispatchFetch(url, init as never)) as never;
  const net = createManualConnectivity('online');
  return {
    acts: httpShiftActs('http://logistics', net, fetchFn),
    session: httpRiderSession('http://logistics', net, fetchFn),
  };
}

/** THE DISPATCH CONSOLE'S OWN PORT, pointed at the Worker exactly as the
 *  browser will point it. No hand-rolled fetch stands in for the screen. */
function desk(mf: Miniflare, key: string = OPS) {
  const fetchFn = ((url: string, init?: RequestInit) => mf.dispatchFetch(url, init as never)) as never;
  return httpCourses('http://logistics', key, fetchFn);
}

const T = '2026-08-10T09:00:00.000Z';
const LOC = { zone: 'Zogona', landmark: "À l'échangeur", directions: '', maskedRelay: '' };
const WIN = { start: T, end: '2026-08-10T16:00:00.000Z' };
const AUDIO = 'media/11111111-2222-4333-8444-555555555555';
const PHOTO = 'media/9f1c2d3e-4b5a-4c6d-8e9f-0a1b2c3d4e5f';

/** Both producers vouch for the order, then the founder composes it — the
 *  SAME admission gate a real Shop+/Boutik+ pair would go through. */
async function composer(mf: Miniflare, orderId: string, prefix: string, brief = false): Promise<string> {
  await intake(mf, '/intake/funding', { orderId, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T });
  await intake(mf, '/intake/readiness', { orderId, ready: true, asOf: T, supplierRef: `supplier-${prefix}` });
  const composed = await ops(mf, '/ops/task', {
    command_id: `${prefix}-t`,
    orderId,
    location: LOC,
    window: WIN,
    ...(brief ? { repereAudioRef: AUDIO, preuvePhotoRefs: [PHOTO] } : {}),
  });
  expect(composed['ok'], JSON.stringify(composed)).toBe(true);
  return composed['taskId'] as string;
}

/** REPRENDRE-1 — a paid order stays until its road ends; these courses leave
 *  because Shop+ cancelled them (the supplier refused), as a test course would. */
async function annulee(mf: Miniflare, orderId: string): Promise<void> {
  await intake(mf, '/intake/funding', { orderId, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: T });
}

async function coursier(mf: Miniflare, riderId: string): Promise<string> {
  await ops(mf, '/ops/riders', { riderId, displayName: riderId, phoneAlias: `alias-${riderId}` });
  await ops(mf, '/ops/riders/certify', { riderId, certified: true });
  const code = (await ops(mf, '/ops/rider-code/mint', { riderId }))['code'] as string;
  const { acts } = appPorts(mf);
  await acts.ackPrivacy(code);
  if (!(await acts.startShift(code)).ok) throw new Error('start refused');
  return code;
}

function board(body: Json): { queued: Json[]; riders: Json[]; assignments: Json[] } {
  return body['board'] as { queued: Json[]; riders: Json[]; assignments: Json[] };
}

describe('the founder retires a test course from the board — console port, real Worker', () => {
  it('accepted course → retire → board clear, rider free AND re-assignable, no resurrection, second retire inconnu', async () => {
    // A and B composed, A assigned to rider-boss and ACCEPTED (acknowledged,
    // lease ANCHORED — the state exempt from every sweep), then Shop+'s cancel
    // stored on it by the release before this one: its recorded rows, woken here.
    const { mf, f } = await reveille('retirer-course-acceptee');
    expect(empreinte(f), 'the rows as the base release wrote them').toBe('048507b998c656b5a34fe01d2f018c5a439cc199588392f406d2d5b5f53a5da4');
    const A = 'ord-essai-a';
    const B = 'ord-vrai-b';
    const { code, assignmentId, taskB } = f.answers as { code: string; assignmentId: string; taskB: string };
    const { session } = appPorts(mf);

    // ── what the console SEES before the act: this release woken on those rows,
    // and that release's own board, both read by the console's own port ──
    const attendu = [
      { orderId: A, etat: 'confiee', riderName: 'rider-boss', reprise: { assignmentId } },
      { orderId: B, etat: 'attente' },
    ];
    const avant = await desk(mf).board();
    expect(avant.kind, JSON.stringify(avant)).toBe('ok');
    expect(avant.kind === 'ok' ? avant.value : []).toEqual(attendu);
    const alors = await httpCourses('http://logistics', OPS, (async () => Response.json(f.answers['boardBefore'])) as never).board();
    expect(alors.kind === 'ok' ? alors.value : [], 'that release showed the same board').toEqual(attendu);
    expect(f.answers['annulation'], 'the cancel that release stored').toEqual({ ok: true, orderId: A, applied: true });

    // ═══ THE ACT ═══
    const retire = await desk(mf).retirer(A);
    expect(retire, JSON.stringify(retire)).toEqual({ kind: 'ok', value: 'retire' });

    // ── THE LEDGER-EQUIVALENT: the board and the reads, never the response ──
    const apres = board(await ops(mf, '/ops/board'));
    expect(apres.assignments, 'no assignment may survive the retire').toEqual([]);
    expect(apres.queued.map((q) => q['orderId']), 'only the untouched order stays queued').toEqual([B]);
    expect(
      apres.riders.find((r) => r['riderId'] === 'rider-boss'),
      'the rider must be assignable again',
    ).toMatchObject({ assignable: true });

    // The rider's own screen clears — asked of the app's port, not of the DO.
    const moi = await session.signIn(code);
    if (!moi.ok) throw new Error('sign-in refused');
    expect(moi.session.assignment, 'the retired course must leave the rider’s screen').toBeNull();

    // NO RESURRECTION. With the funding/readiness facts still stored, the
    // order walks straight back onto the founder's own « à préparer » list as
    // composable, and the purge means nothing.
    const aPreparer = await ops(mf, '/ops/a-preparer');
    expect(JSON.stringify(aPreparer), 'a retired order must not resurface as composable').not.toContain(A);

    // THE STRANDED-LEASE ASSERTION (SE-I01). A purge that dropped the
    // dispatch row but left the lease active would leave this rider reading
    // `assignable: true` on the board and being refused at the door for ever.
    const regranted = await ops(mf, '/ops/assign', { command_id: 'b-assign', taskId: taskB, riderId: 'rider-boss' });
    expect(regranted['ok'], JSON.stringify(regranted)).toBe(true);

    // The console's own read agrees, and a second retire CONVERGES.
    const encore = await desk(mf).retirer(A);
    expect(encore).toEqual({ kind: 'ok', value: 'inconnu' });
    const fin = await desk(mf).board();
    expect(fin.kind === 'ok' ? fin.value.map((c) => c.orderId) : []).toEqual([B]);
  }, 60_000);

  it('the retire touches NOTHING else: the other order, the rider’s registry row, their code, and the SOS all survive', async () => {
    // A and B composed, A offered to rider-boss, his SOS raised before the
    // purge (a safety record must never be collateral damage of a board
    // cleanup), then Shop+'s cancel stored on the live offer by the release
    // before this one: its recorded rows, woken here.
    const { mf, f } = await reveille('retirer-rien-d-autre');
    expect(empreinte(f), 'the rows as the base release wrote them').toBe('d94590e35e444379d7564c00d1196afe873f09dd22773d96ee26a11350b0698e');
    const A = 'ord-essai-a';
    const B = 'ord-vrai-b';
    const { code, taskB } = f.answers as { code: string; taskB: string };
    const sosRes = f.answers['sos'] as { status: number; json: Json };
    expect(sosRes.status, JSON.stringify(sosRes.json)).toBe(200);
    expect(f.answers['annulation'], 'the cancel that release stored').toEqual({ ok: true, orderId: A, applied: true });

    expect(await desk(mf).retirer(A)).toEqual({ kind: 'ok', value: 'retire' });

    // The registry row stands…
    const riders = (await ops(mf, '/ops/riders'))['riders'] as Json[];
    expect(riders.map((r) => r['riderId'])).toEqual(['rider-boss']);
    // …the personal code still opens the rider door…
    const moi = await appPorts(mf).session.signIn(code);
    expect(moi.ok, 'the rider code must survive a board purge').toBe(true);
    // …the code inventory still names it…
    expect(((await ops(mf, '/ops/rider-codes'))['codes'] as Json[]).map((c) => c['riderId'])).toEqual(['rider-boss']);
    // …the SOS is still on the board, unacknowledged…
    const incidents = (await ops(mf, '/ops/sos'))['incidents'] as Json[];
    expect(incidents.length, 'an SOS is never collateral damage').toBe(1);
    // …and the OTHER order is untouched and still assignable.
    const apres = board(await ops(mf, '/ops/board'));
    expect(apres.queued.map((q) => q['orderId'])).toEqual([B]);
    const other = await ops(mf, '/ops/assign', { command_id: 'b-assign', taskId: taskB, riderId: 'rider-boss' });
    expect(other['ok'], JSON.stringify(other)).toBe(true);
  }, 60_000);

  it('the door: an order nobody knew is `inconnu`, a malformed body is 400 by name, and no key is the one uniform 401', async () => {
    const mf = spawn();
    const A = 'ord-essai-a';
    await composer(mf, A, 'a');

    // Never an error: a re-run of the console's sweep must converge.
    const jamais = await desk(mf).retirer('ord-jamais-vue');
    expect(jamais).toEqual({ kind: 'ok', value: 'inconnu' });

    const malformed = await mf.dispatchFetch('http://logistics/ops/order/retirer', {
      method: 'POST',
      headers: { Authorization: `Bearer ${OPS}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ command_id: 'x' }),
    });
    expect(malformed.status).toBe(400);
    expect(((await malformed.json()) as Json)['reason']).toBe('malformed');

    // No key and a wrong key are the SAME uniform 401 — and the console's port
    // says `bad_key`, which escalates the whole desk to the one key door.
    for (const headers of [
      { 'Content-Type': 'application/json' },
      { Authorization: 'Bearer wrong', 'Content-Type': 'application/json' },
    ]) {
      const res = await mf.dispatchFetch('http://logistics/ops/order/retirer', {
        method: 'POST',
        headers,
        body: JSON.stringify({ command_id: 'k', orderId: A }),
      });
      expect(res.status).toBe(401);
    }
    expect(await desk(mf, 'mauvaise-cle').retirer(A)).toEqual({ kind: 'bad_key' });

    // Every refusal above left the course exactly where it was.
    expect(board(await ops(mf, '/ops/board')).queued.map((q) => q['orderId'])).toEqual([A]);
  }, 60_000);

  it('a course that was never assigned retires just as cleanly — the queued row leaves the board', async () => {
    const mf = spawn();
    const A = 'ord-essai-seule';
    await composer(mf, A, 'a', true);
    expect(board(await ops(mf, '/ops/board')).queued.map((q) => q['orderId'])).toEqual([A]);

    await annulee(mf, A);
    // Custody, asked at the cancel, has no file for it: the waiting task already ended there, and « Retirer » finds nothing left.
    expect(await desk(mf).retirer(A)).toEqual({ kind: 'ok', value: 'inconnu' });

    expect(board(await ops(mf, '/ops/board')).queued).toEqual([]);
    expect(JSON.stringify(await ops(mf, '/ops/a-preparer'))).not.toContain(A);
    // …and the console shows the honest empty board rather than a stale row.
    const fin = await desk(mf).board();
    expect(fin).toEqual({ kind: 'ok', value: [] });
  }, 60_000);

  it('the door accounts for EVERY store it emptied — brief, ramassage, machine code, outbox, both facts', async () => {
    /**
     * The board and the reads prove the tasks, the assignments, the lease and
     * the projections. The three per-assignment side stores (the course brief,
     * the ramassage code, the machine pickup code) have NO read left once the
     * assignment is gone, so the door's own accounting is their evidence — and
     * it is asserted exactly, never « at least ».
     */
    // A composed with its brief, assigned and accepted, the supplier confirmed
    // the code the rider says (what the custody codes wait on), then Shop+'s
    // cancel stored on the live course by the release before this one: its
    // recorded rows, woken here.
    const { mf, f } = await reveille('retirer-chaque-magasin');
    expect(empreinte(f), 'the rows as the base release wrote them').toBe('e372465fcdbd5d5e9926da308bcd3ac529d1c4b3b7ee8ce957ec254d13b1958f');
    const A = 'ord-essai-complet';
    // The rider really was carrying all of it before the purge (his session, as that release answered it).
    const carried = f.answers['carried'] as Json;
    expect(carried['repereAudioRef']).toBe(AUDIO);
    expect(carried['preuvePhotoRefs']).toEqual([PHOTO]);
    expect(carried['codeRamassage']).toBe('string');
    expect(carried['codeVerification']).toBe('string');
    expect(f.answers['annulation'], 'the cancel that release stored').toEqual({ ok: true, orderId: A, applied: true });

    const answer = await ops(mf, '/ops/order/retirer', { command_id: 'retirer-1', orderId: A });
    expect(answer).toEqual({
      ok: true,
      status: 'retire',
      removed: {
        tasks: 1,
        assignments: 1,
        leases: 1,
        briefs: 1,
        ramassage: 1,
        codesVerification: 1,
        custodyOutbox: 1,
        funding: 1,
        readiness: 1,
      },
    });
  }, 60_000);
});

/**
 * ═══ COLIS-2 — « Retirer » takes ONE article, not the whole package ═══
 *
 * The founder (2026-09-23): « « Retirer » on your console removes the whole
 * package. » Driven with the CONSOLE'S OWN PORT against the REAL Worker, and
 * the outcome asked of the board, the « à préparer » list and the rider's own
 * screen — never of the retire response.
 */
describe('COLIS-2 — one article of a package leaves the board alone; a bag on the road leaves whole, only when asked so', () => {
  /** Shop+ names the package on each article's funding fact; Boutik+ vouches
   *  for each, from ONE supplier. */
  async function colis(mf: Miniflare, ids: readonly string[], packageId: string): Promise<void> {
    for (const orderId of ids) {
      await intake(mf, '/intake/funding', { orderId, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T, package: { packageId, orderIds: ids } });
      await intake(mf, '/intake/readiness', { orderId, ready: true, asOf: T, supplierRef: 'supplier-colis' });
    }
  }
  const NOMS: Record<string, string> = { 'ord-c-a': 'Pagne wax', 'ord-c-b': 'Sandales', 'ord-c-c': 'Sac en cuir' };
  /** The compose Boutik+'s console sends: every article of ITS package named. */
  async function composerColis(mf: Miniflare, orderId: string, ids: readonly string[], prefix: string): Promise<Json> {
    return ops(mf, '/ops/task', {
      command_id: `${prefix}-t`,
      orderId,
      location: LOC,
      window: WIN,
      articles: ids.map((id) => ({ orderId: id, libelle: NOMS[id] ?? id })),
    });
  }
  const A = 'ord-c-a';
  const B = 'ord-c-b';
  const C = 'ord-c-c';

  it('a waiting package of three: « Retirer » on the middle article takes it alone — the other two stay one bag, survive a restart, and ride together to the rider, briefed with their own names only', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'retirer-colis-'));
    let mf = spawn(dir);
    await colis(mf, [A, B, C], 'col-3');
    const composed = await composerColis(mf, A, [A, B, C], 'c3');
    expect(composed['ok'], JSON.stringify(composed)).toBe(true);

    // What the console SEES: one row per article, each naming its bag.
    const avant = await desk(mf).board();
    expect(avant).toEqual({
      kind: 'ok',
      value: [A, B, C].map((orderId) => ({ orderId, etat: 'attente', colis: [A, B, C] })),
    });

    // ═══ THE ACT — the row's own lever, per article ═══
    await annulee(mf, B);
    expect(await desk(mf).retirer(B)).toEqual({ kind: 'ok', value: 'retire' });

    // The board: the SAME course, one article fewer.
    const apres = board(await ops(mf, '/ops/board'));
    expect(apres.queued.map((q) => [q['taskId'], q['orderId'], q['colis']])).toEqual([[composed['taskId'], A, { orderIds: [A, C] }]]);
    expect(await desk(mf).board()).toEqual({
      kind: 'ok',
      value: [A, C].map((orderId) => ({ orderId, etat: 'attente', colis: [A, C] })),
    });
    // B is gone for good, and nothing else surfaces on « à préparer ».
    expect(await ops(mf, '/ops/a-preparer')).toEqual({ ok: true, attente: [] });

    // The retire is DURABLE: a fresh object over the same storage still
    // carries A and C as one bag without B.
    await mf.dispose();
    live = live.filter((m) => m !== mf);
    mf = spawn(dir);
    expect(board(await ops(mf, '/ops/board')).queued.map((q) => q['colis'])).toEqual([{ orderIds: [A, C] }]);

    // The course still leaves, and the rider is briefed with A and C only.
    const code = await coursier(mf, 'rider-boss');
    const granted = await ops(mf, '/ops/assign', { command_id: 'c3-assign', taskId: composed['taskId'], riderId: 'rider-boss' });
    expect(granted['ok'], JSON.stringify(granted)).toBe(true);
    const moi = await appPorts(mf).session.signIn(code);
    if (!moi.ok) throw new Error('sign-in refused');
    expect(moi.session.assignment?.colis?.articles.map((x) => [x.orderId, x.libelle])).toEqual([
      [A, 'Pagne wax'],
      [C, 'Sac en cuir'],
    ]);
    // And a second tap on the retired article converges.
    expect(await desk(mf).retirer(B)).toEqual({ kind: 'ok', value: 'inconnu' });
  }, 60_000);

  it('retiring the FIRST article of a waiting package: its course goes, the rest come back to « à préparer » as one bag — and Boutik+’s compose, still naming all three, is taken without the retired one', async () => {
    const mf = spawn();
    await colis(mf, [A, B, C], 'col-3');
    expect((await composerColis(mf, A, [A, B, C], 'c3'))['ok']).toBe(true);

    await annulee(mf, A);
    expect(await desk(mf).retirer(A)).toEqual({ kind: 'ok', value: 'retire' });

    expect(board(await ops(mf, '/ops/board')).queued).toEqual([]);
    const attente = (await ops(mf, '/ops/a-preparer'))['attente'] as Json[];
    expect(attente.map((l) => [l['orderId'], l['colis']])).toEqual([[B, { packageId: 'col-3', orderIds: [B, C] }]]);

    // A name that is not in the package at all is still refused by name.
    const etranger = await ops(mf, '/ops/task', {
      command_id: 'bc-x',
      orderId: B,
      location: LOC,
      window: WIN,
      articles: [{ orderId: 'ord-etranger', libelle: 'Autre chose' }],
    });
    expect(etranger).toEqual({ ok: false, reason: 'articles_malformed' });

    // Boutik+ never heard of the retire: it names all three. Séra takes it,
    // and composes the two that travel.
    const recompose = await composerColis(mf, B, [A, B, C], 'bc');
    expect(recompose, JSON.stringify(recompose)).toMatchObject({ ok: true, admitted: true, colis: { orderIds: [B, C] } });
    const code = await coursier(mf, 'rider-boss');
    expect((await ops(mf, '/ops/assign', { command_id: 'bc-assign', taskId: recompose['taskId'], riderId: 'rider-boss' }))['ok']).toBe(true);
    const moi = await appPorts(mf).session.signIn(code);
    if (!moi.ok) throw new Error('sign-in refused');
    expect(moi.session.assignment?.colis?.articles.map((x) => [x.orderId, x.libelle])).toEqual([
      [B, 'Sandales'],
      [C, 'Sac en cuir'],
    ]);
  }, 60_000);

  it('a package a rider CARRIES: one article is refused by name and nothing moves; « Retirer le colis » takes the whole bag, frees the rider, and a re-run converges', async () => {
    const mf = spawn();
    await colis(mf, [A, B], 'col-2');
    const composed = await composerColis(mf, A, [A, B], 'c2');
    const code = await coursier(mf, 'rider-boss');
    const granted = await ops(mf, '/ops/assign', { command_id: 'c2-assign', taskId: composed['taskId'], riderId: 'rider-boss' });
    const assignmentId = (granted['assignment'] as Json)['assignmentId'] as string;
    expect((await appPorts(mf).acts.accepterCourse(code, assignmentId)).ok).toBe(true);

    expect(await desk(mf).board()).toEqual({
      kind: 'ok',
      value: [A, B].map((orderId) => ({ orderId, etat: 'confiee', riderName: 'rider-boss', colis: [A, B], reprise: { assignmentId } })),
    });

    // One article of a bag in his hands: refused by name, and nothing moved.
    expect(await desk(mf).retirer(B)).toEqual({ kind: 'refused', reason: 'colis_en_course' });
    const tenu = board(await ops(mf, '/ops/board'));
    expect(tenu.assignments.map((a) => a['assignmentId'])).toEqual([assignmentId]);
    expect(tenu.riders.find((r) => r['riderId'] === 'rider-boss')).toMatchObject({ assignable: false });
    const moi = await appPorts(mf).session.signIn(code);
    if (!moi.ok) throw new Error('sign-in refused');
    expect(moi.session.assignment?.colis?.articles.map((x) => x.orderId)).toEqual([A, B]);

    // A malformed ask for the whole bag is refused by name, not guessed at.
    const malforme = await mf.dispatchFetch('http://logistics/ops/order/retirer', {
      method: 'POST',
      headers: { Authorization: `Bearer ${OPS}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ command_id: 'x', orderId: B, colisEntier: 'oui' }),
    });
    expect(malforme.status).toBe(400);

    // ═══ THE ACT — « Retirer le colis », from either article ═══
    for (const orderId of [A, B]) await annulee(mf, orderId);
    expect(await desk(mf).retirer(B, true)).toEqual({ kind: 'ok', value: 'retire' });
    const apres = board(await ops(mf, '/ops/board'));
    expect(apres.assignments).toEqual([]);
    expect(apres.queued).toEqual([]);
    expect(apres.riders.find((r) => r['riderId'] === 'rider-boss')).toMatchObject({ assignable: true });
    const libre = await appPorts(mf).session.signIn(code);
    if (!libre.ok) throw new Error('sign-in refused');
    expect(libre.session.assignment).toBeNull();
    const aPreparer = JSON.stringify(await ops(mf, '/ops/a-preparer'));
    expect(aPreparer).not.toContain(A);
    expect(aPreparer).not.toContain(B);
    expect(await desk(mf).retirer(A, true)).toEqual({ kind: 'ok', value: 'inconnu' });
  }, 60_000);
});
