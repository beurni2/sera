import { mkdtempSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deserialize, serialize } from 'node:v8';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { createManualConnectivity } from '../../../apps/rider-app/src/offline/connectivity';
import { httpShiftActs } from '../../../apps/rider-app/src/net/shift-acts';

/**
 * ═══ A BUYER'S EXACT PLACE AND VOICE NOTE LEAVE THE COURSE RECORD 30 DAYS
 *     AFTER THE COURSE ENDS — on the REAL Worker ═══
 *
 * Founder, 2026-12-03: « a buyer's phone, map pin, landmark and voice note
 * are erased everywhere 30 days after delivery or a closed refund. Amounts
 * and order history stay for the books. »
 *
 * In Séra her place and voice note live, once a course ends, in the course's
 * own stored record (`course:v1:<orderId>`): each task's location (pin,
 * zone, landmark, directions, relay) and each brief's voice note reference.
 * Thirty days after the record's close, the dispatch object's own alarm takes
 * out the pin, the landmark, the directions, the relay and the voice note
 * reference — and nothing else: the zone, every id, time, outcome, code,
 * custody fact, proof photo reference and money fact stay.
 *
 * Every answer here is asked of the STORE (the object's SQLite file, read
 * while the runtime runs or between two runtimes), never of a response. Time
 * moves the way this code's tests move it: custody's closing wire carries its
 * own instant, so a course closed « 31 days ago » is one whose wire says so.
 *
 * Every place, name and number below is a test value.
 */

const OPS = 'test-ops-adresse';
const INTAKE = 'test-intake-adresse';
const VERIFY = 'test-verify-adresse';
const LIVREE = 'test-livree-adresse';
const PRODUCE = 'test-produce-adresse';
const LONG = 180_000;
const JOUR = 86_400_000;

type Json = Record<string, unknown>;

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose().catch(() => undefined)));
  live = [];
});

/** The dispatch object on `dir` (a fresh one when absent), custody unbound unless a binding is given. */
function spawn(opts: { dir?: string; custody?: (request: Request) => Promise<Response> } = {}): { mf: Miniflare; dir: string } {
  const dir = opts.dir ?? mkdtempSync(join(tmpdir(), 'adresse-30-jours-'));
  const mf = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: dir,
    ...(opts.custody !== undefined ? { serviceBindings: { CUSTODY: opts.custody as never } } : {}),
    bindings: {
      SERA_OPS_SECRET: OPS,
      SERA_INTAKE_SECRET: INTAKE,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_COURSE_LIVREE_SECRET: LIVREE,
      ...(opts.custody !== undefined ? { SERA_PRODUCE_SECRET: PRODUCE } : {}),
    },
  });
  live.push(mf);
  return { mf, dir };
}

async function arreter(mf: Miniflare): Promise<void> {
  live = live.filter((m) => m !== mf);
  await mf.dispose();
}

/** The object's SQLite files: its stored values, and the platform's own alarm table. */
function fichiers(dir: string): { valeurs: string[]; meta: string[] } {
  const valeurs: string[] = [];
  const meta: string[] = [];
  const walk = (d: string): void => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (f === 'metadata.sqlite') meta.push(p);
      else if (f.endsWith('.sqlite')) valeurs.push(p);
    }
  };
  walk(dir);
  return { valeurs, meta };
}

/** Every stored value of the dispatch object, raw, straight off its SQLite file. */
function lignes(dir: string): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  for (const p of fichiers(dir).valeurs) {
    // The Worker keeps writing this file while the test reads it; without a
    // busy wait a read that lands on a write throws « database is locked ».
    const db = new DatabaseSync(p, { readOnly: true, timeout: 2_000 });
    try {
      for (const row of db.prepare('SELECT key, value FROM _cf_KV').all() as { key: string; value: Uint8Array }[]) {
        out.set(row.key, Buffer.from(row.value));
      }
    } finally {
      db.close();
    }
  }
  return out;
}

function lu<T>(dir: string, key: string): T | undefined {
  const v = lignes(dir).get(key);
  return v === undefined ? undefined : (deserialize(Buffer.from(v)) as T);
}

/** The instant the platform holds the object's alarm for (ms), or null when none is set. */
function alarme(dir: string): number | null {
  for (const p of fichiers(dir).meta) {
    // The Worker keeps writing this file while the test reads it; without a
    // busy wait a read that lands on a write throws « database is locked ».
    const db = new DatabaseSync(p, { readOnly: true, timeout: 2_000 });
    try {
      const q = db.prepare('SELECT scheduled_time FROM _cf_ALARM');
      q.setReadBigInts(true);
      const rows = q.all() as { scheduled_time: bigint | null }[];
      if (rows.length > 0 && rows[0]!.scheduled_time !== null) return Number(rows[0]!.scheduled_time! / 1_000_000n);
    } finally {
      db.close();
    }
  }
  return null;
}

/**
 * The stored book as a release before this one left it: no value under a
 * name this rule writes (« course-efface… »), and no alarm. Done while NO
 * runtime is up; answers how many values it removed.
 */
function commeAvantLaRegle(dir: string): number {
  let n = 0;
  for (const p of fichiers(dir).valeurs) {
    const db = new DatabaseSync(p);
    try {
      n += Number(db.prepare("DELETE FROM _cf_KV WHERE key LIKE 'course-efface%'").run().changes);
      // The object's own record of its alarm (what getAlarm() reads), beside the scheduler's below.
      db.prepare('DELETE FROM _cf_METADATA WHERE key = 1').run();
    } finally {
      db.close();
    }
  }
  for (const p of fichiers(dir).meta) {
    const db = new DatabaseSync(p);
    try {
      db.prepare('DELETE FROM _cf_ALARM').run();
    } finally {
      db.close();
    }
  }
  return n;
}

/** Writes raw stored values back while NO runtime is up (a rewind of those rows). */
function remettre(dir: string, valeurs: Map<string, Uint8Array>): void {
  const [p] = fichiers(dir).valeurs;
  const db = new DatabaseSync(p!);
  try {
    for (const [key, value] of valeurs) db.prepare('INSERT OR REPLACE INTO _cf_KV (key, value) VALUES (?, ?)').run(key, value);
  } finally {
    db.close();
  }
}

/** Rewrites one stored value while NO runtime is up. */
function reecrire(dir: string, key: string, value: unknown): void {
  const [p] = fichiers(dir).valeurs;
  const db = new DatabaseSync(p!);
  try {
    expect(Number(db.prepare('UPDATE _cf_KV SET value = ? WHERE key = ?').run(serialize(value), key).changes), key).toBe(1);
  } finally {
    db.close();
  }
}

function doors(mf: Miniflare) {
  const call = async (key: string, path: string, body?: unknown): Promise<{ status: number; json: Json }> => {
    const res = await mf.dispatchFetch(`http://logistics${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Json };
  };
  const fetchFn = ((url: string, init?: RequestInit) => mf.dispatchFetch(url, init as never)) as never;
  return {
    ops: (path: string, body?: unknown) => call(OPS, path, body),
    intake: (path: string, body: unknown) => call(INTAKE, path, body),
    produce: (path: string, body: unknown) => call(LIVREE, path, body),
    rider: (code: string, path: string, body?: unknown) => call(code, path, body),
    acts: httpShiftActs('http://logistics', createManualConnectivity('online'), fetchFn),
  };
}

type Doors = ReturnType<typeof doors>;

const ilYA = (jours: number, plus = 0): string => new Date(Date.now() - jours * JOUR + plus).toISOString();
const fenetre = () => ({ start: new Date().toISOString(), end: new Date(Date.now() + 8 * 3_600_000).toISOString() });
const hex12 = (n: number): string => n.toString(16).padStart(12, '0');
/** Her place, as the founder's console composes it — every value a test value. */
const lieu = (n: number) => ({ pin: { lat: 0, lng: 0 }, zone: `zone-essai-${n}`, landmark: `repere-essai-${n}`, directions: `chemin-essai-${n}`, maskedRelay: `relais-essai-${n}` });
const voix = (n: number): string => `media/00000000-0000-4000-8000-${hex12(0xa000 + n)}`;
/** The shop's own place and phone, as Boutik+ sends them with the course (founder, 2026-12-24). */
const boutique = (n: number) => ({ location: { pin: { lat: 0, lng: 0 }, zone: `zone-boutique-${n}`, landmark: `repere-boutique-${n}`, directions: '', maskedRelay: '' }, telephone: '000000' });
const photos = (n: number): string[] => [`media/00000000-0000-4000-8000-${hex12(0xb000 + n)}`, `media/00000000-0000-4000-8000-${hex12(0xc000 + n)}`];

async function riderEnService(d: Doors, riderId: string): Promise<string> {
  expect((await d.ops('/ops/riders', { riderId, displayName: 'Coursier essai', phoneAlias: riderId })).status).toBe(200);
  expect((await d.ops('/ops/riders/certify', { riderId, certified: true })).status).toBe(200);
  const code = (await d.ops('/ops/rider-code/mint', { riderId })).json['code'] as string;
  expect((await d.acts.ackPrivacy(code)).ok).toBe(true);
  expect((await d.acts.startShift(code)).ok).toBe(true);
  return code;
}

async function faits(d: Doors, orderId: string, colis?: unknown): Promise<void> {
  const asOf = new Date().toISOString();
  expect((await d.intake('/intake/funding', { orderId, status: 'funded', paymentMode: 'FULL_PREPAY', asOf, ...(colis !== undefined ? { package: colis } : {}) })).status).toBe(200);
  expect((await d.intake('/intake/readiness', { orderId, ready: true, asOf, supplierRef: 'fournisseur-essai' })).status).toBe(200);
}

/** The founder's compose: her place, her voice note, the supplier's proof photos. */
async function composer(d: Doors, orderId: string, n: number, extra: Json = {}): Promise<string> {
  const r = await d.ops('/ops/task', { command_id: `t-${orderId}`, orderId, location: lieu(n), window: fenetre(), repereAudioRef: voix(n), preuvePhotoRefs: photos(n), ...extra });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return r.json['taskId'] as string;
}

async function confier(d: Doors, taskId: string, riderId: string, tag: string): Promise<string> {
  const r = await d.ops('/ops/assign', { command_id: `a-${tag}`, taskId, riderId });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return (r.json['assignment'] as Json)['assignmentId'] as string;
}

async function fermer(d: Doors, wire: 'livree' | 'retournee', orderId: string, at: string): Promise<Json> {
  const r = await d.produce(`/produce/course-${wire}`, { command_id: `${wire}-${orderId}`, orderId, at });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return r.json;
}

/** A whole course through the real doors, the rider's own accept included; closed by custody's wire at `at`. */
async function courseFermee(d: Doors, code: string, riderId: string, orderId: string, n: number, wire: 'livree' | 'retournee', at: string): Promise<{ taskId: string; assignmentId: string }> {
  await faits(d, orderId);
  const taskId = await composer(d, orderId, n);
  const assignmentId = await confier(d, taskId, riderId, orderId);
  expect(await d.acts.accepterCourse(code, assignmentId)).toEqual({ ok: true });
  expect((await fermer(d, wire, orderId, at))['status']).toBe(wire);
  return { taskId, assignmentId };
}

type Fiche = {
  orderId: string;
  closedAt: string;
  tasks: [string, { task: { location: Json } } & Json][];
  briefs: Record<string, Json>;
} & Json;

const CHAMPS_LIEU = ['pin', 'landmark', 'directions', 'maskedRelay'] as const;

/** What of her exact place and voice — and of the shop's place — a stored record still holds, named. */
function ceQuiReste(fiche: Fiche): string[] {
  const reste: string[] = [];
  for (const [taskId, q] of fiche.tasks) for (const c of CHAMPS_LIEU) if (c in q.task.location) reste.push(`${taskId}.location.${c}`);
  for (const [taskId, b] of Object.entries(fiche.briefs)) for (const c of ['repereAudioRef', 'ramassage']) if (c in b) reste.push(`${taskId}.${c}`);
  return reste;
}

/** The record as the rule leaves it: the same record, without those five and the shop's place. */
function sansElle(fiche: Fiche): Fiche {
  const copie = structuredClone(fiche);
  for (const [, q] of copie.tasks) for (const c of CHAMPS_LIEU) delete q.task.location[c];
  for (const b of Object.values(copie.briefs)) {
    delete b['repereAudioRef'];
    delete b['ramassage'];
  }
  return copie;
}

async function attendre(pret: () => boolean, ms = 10_000): Promise<boolean> {
  const fin = Date.now() + ms;
  while (Date.now() < fin) {
    if (pret()) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return pret();
}

/**
 * ONE ALARM RUN, START TO END, with custody unbound: a fresh course is given
 * (the assign sets the alarm for now), its custody row comes to rest
 * « no_config » in that run, and a read door answered after it can only be
 * answered once the run is over (a run that awaits nothing but storage holds
 * the object's input gate).
 */
async function uneAlarmePassee(d: Doors, dir: string, tag: string): Promise<void> {
  const riderId = `rider-temoin-${tag}`;
  const orderId = `ord-temoin-${tag}`;
  await riderEnService(d, riderId);
  await faits(d, orderId);
  const t = await d.ops('/ops/task', { command_id: `t-${orderId}`, orderId, location: { zone: `zone-temoin-${tag}`, landmark: 'repere-temoin', directions: '', maskedRelay: '' }, window: fenetre() });
  await confier(d, t.json['taskId'] as string, riderId, orderId);
  const pose = await attendre(() => (lu<Record<string, Json>>(dir, 'snap:custody-outbox:v1') ?? {})[orderId]?.['rest'] === 'no_config');
  expect(pose, 'the alarm run never came').toBe(true);
  expect((await d.ops('/ops/stockage')).status).toBe(200);
}

/** An act that sets the object's alarm for now, as every assign does: a fresh rider given a fresh course. */
async function uneCourseDonnee(d: Doors, tag: string): Promise<void> {
  const riderId = `rider-relance-${tag}`;
  const orderId = `ord-relance-${tag}`;
  await riderEnService(d, riderId);
  await faits(d, orderId);
  const t = await d.ops('/ops/task', { command_id: `t-${orderId}`, orderId, location: { zone: `zone-relance-${tag}`, landmark: 'repere-relance', directions: '', maskedRelay: '' }, window: fenetre() });
  await confier(d, t.json['taskId'] as string, riderId, orderId);
}

/**
 * Custody behind the binding, unreachable: every call answers 503, as a
 * custody that cannot be reached does, so a course's road into custody stays
 * waiting and the object's own retries keep their pace. One call can be HELD
 * until the test lets it go — an outbound call never holds the object's input
 * gate, so other requests run meanwhile, and alarms never overlap.
 */
function custodyInjoignable() {
  const appels: { path: string; corps: string }[] = [];
  let tenue: { match: (p: string, c: string) => boolean; arrive: () => void; lache: Promise<void> } | undefined;
  const binding = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const corps = request.method === 'POST' ? await request.clone().text() : url.search;
    appels.push({ path: url.pathname, corps });
    if (tenue?.match(url.pathname, corps) === true) {
      const t = tenue;
      tenue = undefined;
      t.arrive();
      await t.lache;
    }
    return Response.json({ ok: false, reason: 'indisponible' }, { status: 503 });
  };
  const retenir = (match: (p: string, c: string) => boolean) => {
    let lacher = (): void => undefined;
    let arrive = (): void => undefined;
    const lache = new Promise<void>((r) => (lacher = r));
    const arrivee = new Promise<void>((r) => (arrive = r));
    tenue = { match, arrive, lache };
    return {
      arrivee: () => Promise.race([arrivee, new Promise<never>((_, non) => setTimeout(() => non(new Error('the held custody call never came')), 15_000))]),
      lacher,
    };
  };
  const appelsPour = (orderId: string): number => appels.filter((a) => a.path === '/produce/order/open' && a.corps.includes(`"${orderId}"`)).length;
  return { binding, appels, retenir, appelsPour };
}

describe('her exact place and voice note leave the course record 30 days after the course ends', () => {
  it('a delivered course, once 30 days closed: the alarm takes the pin, landmark, directions, relay and voice note out of its stored record, keeps every other field as it was, and a second pass changes nothing', async () => {
    const custody = custodyInjoignable();
    const { mf, dir } = spawn({ custody: custody.binding });
    const d = doors(mf);
    // A course whose road into custody waits keeps the object busy: the run that carries the sweep is one this test starts.
    const S = 'ord-e1-attente';
    await riderEnService(d, 'rider-e1-attente');
    await faits(d, S);
    await confier(d, await composer(d, S, 900), 'rider-e1-attente', S);
    expect(await attendre(() => custody.appelsPour(S) >= 1)).toBe(true);

    const RIDER = 'rider-e1';
    const code = await riderEnService(d, RIDER);
    const O = 'ord-e1';
    await faits(d, O);
    const taskId = await composer(d, O, 1, { ramassage: boutique(1) });
    const tenue = custody.retenir((p, c) => p === '/produce/order/open' && c.includes(`"${S}"`));
    const assignmentId = await confier(d, taskId, RIDER, O);
    await tenue.arrivee();
    // While that run waits on custody: the accept, the stall check, and
    // custody's drop, saved 3 s before the course is 30 days closed (a record
    // saved after that day is saved without her place and voice). The run
    // goes on once that day has come.
    const echeance = Date.now() + 3_000;
    expect(await d.acts.accepterCourse(code, assignmentId)).toEqual({ ok: true });
    const lue = (await d.rider(code, '/rider/moi')).json['rider'] as Json;
    expect((await d.intake('/intake/ramassage/verify', { command_id: 'e1-ram', orderId: O, code: (lue['assignment'] as Json)['codeRamassage'] })).status).toBe(200);
    expect((await fermer(d, 'livree', O, new Date(echeance - 30 * JOUR).toISOString()))['status']).toBe('livree');
    expect(Date.now(), 'custody’s drop was saved before the course was 30 days closed').toBeLessThan(echeance);

    const avant = lu<Fiche>(dir, `course:v1:${O}`)!;
    expect(ceQuiReste(avant), 'the record holds her place and voice note, and the shop’s place, when the course closes').toEqual([
      `${taskId}.location.pin`, `${taskId}.location.landmark`, `${taskId}.location.directions`, `${taskId}.location.maskedRelay`, `${taskId}.repereAudioRef`, `${taskId}.ramassage`,
    ]);
    const lignesAvant = new Map([...lignes(dir)].filter(([k]) => k === `course:v1:${O}` || k.startsWith('course-efface')));

    await new Promise((r) => setTimeout(r, Math.max(0, echeance - Date.now())));
    tenue.lacher();
    await attendre(() => ceQuiReste(lu<Fiche>(dir, `course:v1:${O}`)!).length === 0);
    const apres = lu<Fiche>(dir, `course:v1:${O}`)!;
    expect(ceQuiReste(apres), 'what of her place and voice the stored record still holds').toEqual([]);
    // Every other field, as it was: the zone, ids, times, outcome, codes, custody facts, proof photos, money facts.
    expect(apres).toStrictEqual(sansElle(avant));
    expect(apres.tasks[0]![1].task.location).toStrictEqual({ zone: 'zone-essai-1' });
    expect(apres.briefs[taskId]).toStrictEqual({ preuvePhotoRefs: photos(1) });
    expect(apres['funding']).toMatchObject({ status: 'funded', paymentMode: 'FULL_PREPAY' });
    expect(Object.keys(apres['codesVerification'] as Json)).toEqual([assignmentId]);
    // …and nothing in the store still finds it for erasing.
    expect([...lignes(dir).keys()].filter((k) => k.startsWith('course-efface') && k.includes(O))).toEqual([]);

    // A second pass that finds the erased record changes not one byte of it,
    // and leaves nothing behind that would find it again.
    const octets = lignes(dir).get(`course:v1:${O}`)!;
    await arreter(mf);
    remettre(dir, new Map([...lignesAvant].filter(([k]) => k.startsWith('course-efface'))));
    let encore = spawn({ dir, custody: custody.binding });
    await uneCourseDonnee(doors(encore.mf), 'e1-deux');
    await attendre(() => ![...lignes(dir).keys()].some((k) => k.startsWith('course-efface:') && k.includes(O)));
    expect([...lignes(dir).keys()].filter((k) => k.startsWith('course-efface:') && k.includes(O))).toEqual([]);
    expect(Buffer.compare(Buffer.from(lignes(dir).get(`course:v1:${O}`)!), Buffer.from(octets)), 'the erased record after a second pass').toBe(0);

    // A rewind of that record (Cloudflare's own 30-day history) brings back
    // what finds it too: the next run erases it again.
    await arreter(encore.mf);
    remettre(dir, lignesAvant);
    expect(ceQuiReste(lu<Fiche>(dir, `course:v1:${O}`)!).length).toBe(5);
    encore = spawn({ dir, custody: custody.binding });
    await uneCourseDonnee(doors(encore.mf), 'e1-trois');
    await attendre(() => ceQuiReste(lu<Fiche>(dir, `course:v1:${O}`)!).length === 0);
    expect(ceQuiReste(lu<Fiche>(dir, `course:v1:${O}`)!), 'after a rewind').toEqual([]);
  }, LONG);

  it('control: a course closed 29 days ago keeps every field, byte for byte, after an alarm run', async () => {
    const { mf, dir } = spawn();
    const d = doors(mf);
    const RIDER = 'rider-e2';
    const code = await riderEnService(d, RIDER);
    const O = 'ord-e2';
    const { taskId } = await courseFermee(d, code, RIDER, O, 2, 'livree', ilYA(29));
    const octets = lignes(dir).get(`course:v1:${O}`)!;
    expect(ceQuiReste(lu<Fiche>(dir, `course:v1:${O}`)!)).toEqual([
      `${taskId}.location.pin`, `${taskId}.location.landmark`, `${taskId}.location.directions`, `${taskId}.location.maskedRelay`, `${taskId}.repereAudioRef`,
    ]);
    await uneAlarmePassee(d, dir, 'e2');
    expect(Buffer.compare(Buffer.from(lignes(dir).get(`course:v1:${O}`)!), Buffer.from(octets)), 'the 29-day record after an alarm run').toBe(0);
  }, LONG);

  it('a returned course and a package of three articles closed 31 days ago are erased alike: no article\'s record keeps her place or voice note, each keeps its zone, outcome and codes', async () => {
    const { mf, dir } = spawn();
    const d = doors(mf);
    const RIDER = 'rider-e3';
    const code = await riderEnService(d, RIDER);
    const R = 'ord-e3-retour';
    await courseFermee(d, code, RIDER, R, 30, 'retournee', ilYA(31));

    const [A, B, C] = ['ord-e3-a', 'ord-e3-b', 'ord-e3-c'];
    const COLIS = { packageId: 'col-e3', orderIds: [A, B, C] };
    for (const o of [A, B, C]) await faits(d, o, COLIS);
    const taskId = await composer(d, A, 31, { articles: [{ orderId: A, libelle: 'Article 1' }, { orderId: B, libelle: 'Article 2' }, { orderId: C, libelle: 'Article 3' }] });
    const assignmentId = await confier(d, taskId, RIDER, A);
    expect(await d.acts.accepterCourse(code, assignmentId)).toEqual({ ok: true });
    expect((await fermer(d, 'livree', A, ilYA(31)))['status']).toBe('colis_en_cours');
    expect((await fermer(d, 'retournee', B, ilYA(31)))['status']).toBe('colis_en_cours');
    // A package with an article gone home closes as a return.
    const fin = await fermer(d, 'livree', C, ilYA(31));
    expect(fin['status']).toBe('retournee');

    const fiches = () => [R, A, B, C].map((o) => lu<Fiche>(dir, `course:v1:${o}`)!);
    await attendre(() => fiches().every((f) => ceQuiReste(f).length === 0));
    await uneAlarmePassee(d, dir, 'e3');
    expect(Object.fromEntries(fiches().map((f) => [f.orderId, ceQuiReste(f)]))).toEqual({ [R]: [], [A]: [], [B]: [], [C]: [] });
    const [r, a, b, c] = fiches();
    expect(r!.tasks.map(([, q]) => q.task.location)).toEqual([{ zone: 'zone-essai-30' }]);
    expect((r!['assignments'] as Json[]).map((x) => x['status'])).toEqual(['returned']);
    expect(Object.values(r!.briefs)).toEqual([{ preuvePhotoRefs: photos(30) }]);
    expect(a!.tasks.map(([, q]) => q.task.location)).toEqual([{ zone: 'zone-essai-31' }]);
    expect((a!['assignments'] as Json[]).map((x) => x['status'])).toEqual([(fin['assignment'] as Json)['status']]);
    expect(Object.values(a!.briefs)).toEqual([{ preuvePhotoRefs: photos(31), articles: [{ orderId: A, libelle: 'Article 1' }, { orderId: B, libelle: 'Article 2' }, { orderId: C, libelle: 'Article 3' }] }]);
    expect(Object.values(a!['colisCourses'] as Record<string, Json>).map((x) => x['reglement'])).toEqual([{ [A]: 'livree', [B]: 'retournee', [C]: 'livree' }]);
    expect(Object.keys(a!['codesVerification'] as Json)).toEqual([assignmentId]);
    for (const m of [b!, c!]) expect(m).toMatchObject({ tete: A, tasks: [], briefs: {}, funding: { status: 'funded' } });
  }, LONG);

  it('a record stored before this rule existed — nothing written to find it — is erased too once its course is 30 days closed', async () => {
    const premier = spawn();
    const d = doors(premier.mf);
    const RIDER = 'rider-e4';
    const code = await riderEnService(d, RIDER);
    const O = 'ord-e4';
    await courseFermee(d, code, RIDER, O, 4, 'livree', new Date().toISOString());
    await arreter(premier.mf);
    // The book as a release before this rule left it, its course closed 31 days ago.
    const fiche = lu<Fiche>(premier.dir, `course:v1:${O}`)!;
    expect(ceQuiReste(fiche).length).toBe(5);
    reecrire(premier.dir, `course:v1:${O}`, { ...fiche, closedAt: ilYA(31) });
    commeAvantLaRegle(premier.dir);

    const second = spawn({ dir: premier.dir });
    const d2 = doors(second.mf);
    expect((await d2.ops('/ops/stockage')).status).toBe(200);
    expect(await attendre(() => ceQuiReste(lu<Fiche>(premier.dir, `course:v1:${O}`)!).length === 0), 'erased by the run the object sets when it starts').toBe(true);
    await uneAlarmePassee(d2, premier.dir, 'e4');
    const apres = lu<Fiche>(premier.dir, `course:v1:${O}`)!;
    expect(ceQuiReste(apres), 'what the old record still holds').toEqual([]);
    expect(apres).toStrictEqual(sansElle({ ...fiche, closedAt: apres.closedAt }));
  }, LONG);

  describe('more records due than one run takes', () => {
    const COURSES = 70;

    async function soixanteDix(d: Doors, prefix: string, closedAt: string): Promise<string[]> {
      const RIDER = `rider-${prefix}`;
      await riderEnService(d, RIDER);
      const ids: string[] = [];
      for (let k = 0; k < COURSES; k++) {
        const O = `ord-${prefix}-${k}`;
        await faits(d, O);
        await confier(d, await composer(d, O, 5000 + k), RIDER, O);
        expect((await fermer(d, 'livree', O, closedAt))['status']).toBe('livree');
        ids.push(O);
      }
      return ids;
    }

    it(`${COURSES} records due at the same instant, nothing else waiting: every one is erased, run after run`, async () => {
      const { mf, dir } = spawn();
      const d = doors(mf);
      const echeance = Date.now() + 40_000;
      const ids = await soixanteDix(d, 'e5a', new Date(echeance - 30 * JOUR).toISOString());
      expect(Date.now(), 'the setup closed every course before they came due').toBeLessThan(echeance);
      expect(ids.every((o) => ceQuiReste(lu<Fiche>(dir, `course:v1:${o}`)!).length === 5)).toBe(true);
      await new Promise((r) => setTimeout(r, Math.max(0, echeance - Date.now())));
      await attendre(() => ids.every((o) => ceQuiReste(lu<Fiche>(dir, `course:v1:${o}`)!).length === 0), 20_000);
      expect(ids.filter((o) => ceQuiReste(lu<Fiche>(dir, `course:v1:${o}`)!).length > 0), 'records still holding her place').toEqual([]);
      expect([...lignes(dir).keys()].filter((k) => k.startsWith('course-efface:'))).toEqual([]);
    }, LONG);

    it(`${COURSES} records due while a road into custody waits: the custody retry and a full sweep share one run, the sweep takes no more than its bound, the backoff after it is today's, and the rest go in the next run`, async () => {
      const custody = custodyInjoignable();
      const { mf, dir } = spawn({ custody: custody.binding });
      const d = doors(mf);
      const H = 'ord-e5b-attente';
      await riderEnService(d, 'rider-e5b-attente');
      await faits(d, H);
      await confier(d, await composer(d, H, 950), 'rider-e5b-attente', H);
      expect(await attendre(() => custody.appelsPour(H) >= 1)).toBe(true);

      const echeance = Date.now() + 40_000;
      const ids = await soixanteDix(d, 'e5b', new Date(echeance - 30 * JOUR).toISOString());
      expect(Date.now(), 'the setup closed every course before they came due').toBeLessThan(echeance);
      await new Promise((r) => setTimeout(r, Math.max(0, echeance - Date.now()) + 500));
      const restantes = () => ids.filter((o) => ceQuiReste(lu<Fiche>(dir, `course:v1:${o}`)!).length > 0);
      expect(restantes().length, 'no run has come since they came due').toBe(COURSES);

      // The founder's board wakes the waiting road (a read that already happens): one alarm run.
      const tenue = custody.retenir((p, c) => p === '/produce/order/open' && c.includes(`"${H}"`));
      expect((await d.ops('/ops/board')).status).toBe(200);
      await tenue.arrivee();
      // The run is at its custody retry: nothing is erased yet.
      expect(restantes().length).toBe(COURSES);
      const lache = Date.now();
      tenue.lacher();
      await attendre(() => restantes().length < COURSES);
      await new Promise((r) => setTimeout(r, 300));
      const fin = Date.now();
      expect(restantes().length, 'records the run left for the next one').toBe(COURSES - 64);
      // The backoff the run set is today's formula for the waiting count; the sweep did not move it.
      const tentatives = ((lu<Record<string, Json>>(dir, 'snap:custody-outbox:v1') ?? {})[H]?.['attempts'] as number);
      const recul = Math.min(30_000 * 2 ** Math.min(tentatives, 7), 3_600_000);
      const posee = alarme(dir);
      expect(posee).not.toBeNull();
      expect(posee!).toBeGreaterThanOrEqual(lache + recul);
      expect(posee!).toBeLessThanOrEqual(fin + recul);

      // The next run — given by an act that sets it for now — takes the rest.
      await uneCourseDonnee(d, 'e5b');
      await attendre(() => restantes().length === 0);
      expect(restantes()).toEqual([]);
    }, LONG);
  });

  it('the two answers that carry her place and voice note — the founder’s board and the rider’s own read — tell the browser and the phone not to keep them', async () => {
    const { mf } = spawn();
    const d = doors(mf);
    const RIDER = 'rider-cache';
    const code = await riderEnService(d, RIDER);
    // One course accepted by its rider, one still waiting on the board.
    const O = 'ord-cache';
    await faits(d, O);
    const assignmentId = await confier(d, await composer(d, O, 71), RIDER, O);
    expect(await d.acts.accepterCourse(code, assignmentId)).toEqual({ ok: true });
    const W = 'ord-cache-attente';
    await faits(d, W);
    await composer(d, W, 72);

    const lire = async (key: string, path: string): Promise<{ cache: string | null; json: Json }> => {
      const res = await mf.dispatchFetch(`http://logistics${path}`, { headers: { Authorization: `Bearer ${key}` } });
      expect(res.status, path).toBe(200);
      return { cache: res.headers.get('Cache-Control'), json: (await res.json()) as Json };
    };
    const board = await lire(OPS, '/ops/board');
    const enAttente = ((board.json['board'] as Json)['queued'] as Json[]).find((q) => q['orderId'] === W);
    expect(enAttente?.['location'], 'the board carries her place').toEqual(lieu(72));
    expect(board.cache, '/ops/board').toBe('private, no-store');

    const moi = await lire(code, '/rider/moi');
    const course = (moi.json['rider'] as Json)['assignment'] as Json;
    expect(course['location'], 'his accepted course carries her place').toEqual(lieu(71));
    expect(course['repereAudioRef'], 'and her voice note').toBe(voix(71));
    expect(moi.cache, '/rider/moi').toBe('private, no-store');
  }, LONG);

  it('every door that reads a closed course answers the same after the erase, a replay of an earlier command included', async () => {
    const premier = spawn();
    let d = doors(premier.mf);
    const RIDER = 'rider-e6';
    const code = await riderEnService(d, RIDER);
    const asOf = new Date().toISOString();

    // A course with a stall check and a second passage fixed by the founder.
    const O = 'ord-e6';
    await faits(d, O);
    const taskId = await composer(d, O, 6);
    const assignmentId = await confier(d, taskId, RIDER, O);
    expect(await d.acts.accepterCourse(code, assignmentId)).toEqual({ ok: true });
    const lue = (await d.rider(code, '/rider/moi')).json['rider'] as Json;
    expect((await d.intake('/intake/ramassage/verify', { command_id: 'e6-ram', orderId: O, code: (lue['assignment'] as Json)['codeRamassage'] })).status).toBe(200);
    const issue = { taskId, orderId: O, family: 'reschedule', reasonCode: 'honest_absence', humanReasonRef: 'reason.honest_absence', faultClass: 'buyer', attempt: { number: 2, at: asOf } };
    expect((await d.produce('/produce/reprogrammation', { command_id: 'e6-rep', orderId: O, at: asOf, outcome: issue })).status).toBe(200);
    const fen = fenetre();
    expect((await d.ops('/ops/reprogrammer', { command_id: 'e6-rp', orderId: O, fenetre: fen })).status).toBe(200);
    expect((await fermer(d, 'livree', O, asOf))['status']).toBe('livree');

    // A task the producer's wire put in the queue, with her place in it.
    const P = 'ord-e6-producteur';
    await faits(d, P);
    const evenement = (commandId: string) => ({
      name: 'logistics.task_ready.v1',
      envelope: { command_id: commandId, correlation_id: `corr-${P}`, aggregateVersion: 1, actor: 'boutik-plus:offer-service', serverTime: asOf, version: '1' },
      payload: { task: { type: 'delivery', id: `task-${P}`, orderId: P, location: lieu(61), window: fen, status: 'ready' } },
    });
    expect((await d.intake('/intake/task-ready', evenement('e6-prod'))).status).toBe(200);
    const pAssign = await confier(d, `task-${P}`, RIDER, P);
    expect(await d.acts.accepterCourse(code, pAssign)).toEqual({ ok: true });
    expect((await fermer(d, 'livree', P, asOf))['status']).toBe('livree');

    const autre = await riderEnService(d, 'rider-e6-autre');
    const portes = async (dd: Doors) => [
      ['course-livree, again', await dd.produce('/produce/course-livree', { command_id: `livree-${O}`, orderId: O, at: asOf })],
      ['course-retournee on a delivered course', await dd.produce('/produce/course-retournee', { command_id: `retournee-${O}`, orderId: O, at: asOf })],
      ['retour-ouvert', await dd.produce('/produce/retour-ouvert', { command_id: 'e6-ro', orderId: O, at: asOf })],
      ['funding, again', await dd.intake('/intake/funding', { orderId: O, status: 'funded', paymentMode: 'FULL_PREPAY', asOf })],
      ['funding, older', await dd.intake('/intake/funding', { orderId: O, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: '2026-01-01T00:00:00.000Z' })],
      ['readiness, again', await dd.intake('/intake/readiness', { orderId: O, ready: true, asOf, supplierRef: 'fournisseur-essai' })],
      ['ops/task, its own command', await dd.ops('/ops/task', { command_id: `t-${O}`, orderId: O, location: lieu(6), window: fen })],
      ['ops/task, another command', await dd.ops('/ops/task', { command_id: 'e6-t-autre', orderId: O, location: lieu(6), window: fen })],
      ['assign, again', await dd.ops('/ops/assign', { command_id: `a-${O}`, taskId, riderId: RIDER })],
      ['take-back', await dd.ops('/ops/assignment/take-back', { command_id: 'e6-tb', assignmentId, custodyNotBegun: true })],
      ['reprogrammer, its own command', await dd.ops('/ops/reprogrammer', { command_id: 'e6-rp', orderId: O, fenetre: fen })],
      ['colis perdu', await dd.ops('/ops/colis/perdu', { command_id: 'e6-perdu', orderId: O, montants: [{ orderId: O, amount: 1000 }] })],
      ['rider ack', await dd.rider(code, '/rider/assignment/ack', { assignmentId })],
      ['rider decline', await dd.rider(code, '/rider/assignment/decline', { assignmentId })],
      ['another rider ack', await dd.rider(autre, '/rider/assignment/ack', { assignmentId })],
      ['task-ready, its own command', await dd.intake('/intake/task-ready', evenement('e6-prod'))],
      ['task-ready, another command', await dd.intake('/intake/task-ready', evenement('e6-prod-autre'))],
      ['retirer', await dd.ops('/ops/order/retirer', { command_id: 'e6-ret', orderId: O })],
      ['board', await dd.ops('/ops/board')],
      ['a-preparer', await dd.ops('/ops/a-preparer')],
      ['rider moi', await dd.rider(code, '/rider/moi')],
    ] as const;
    // Asked once to settle every door's own first answer, then recorded.
    await portes(d);
    const avant = await portes(d);

    // The two records become 31 days closed, as stored by a release before this rule; then the object starts again.
    await arreter(premier.mf);
    for (const o of [O, P]) {
      const f = lu<Fiche>(premier.dir, `course:v1:${o}`)!;
      expect(ceQuiReste(f).length, o).toBeGreaterThan(0);
      reecrire(premier.dir, `course:v1:${o}`, { ...f, closedAt: ilYA(31) });
    }
    commeAvantLaRegle(premier.dir);
    const second = spawn({ dir: premier.dir });
    d = doors(second.mf);
    expect((await d.ops('/ops/stockage')).status).toBe(200);
    await attendre(() => [O, P].every((o) => ceQuiReste(lu<Fiche>(premier.dir, `course:v1:${o}`)!).length === 0));
    expect([O, P].map((o) => ceQuiReste(lu<Fiche>(premier.dir, `course:v1:${o}`)!)), 'erased before the doors are asked again').toEqual([[], []]);

    const apres = await portes(d);
    for (let i = 0; i < avant.length; i++) expect(apres[i], avant[i]![0]).toEqual(avant[i]);
  }, LONG);
});
