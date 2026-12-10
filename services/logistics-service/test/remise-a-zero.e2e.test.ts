import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * ═══ REMISE À ZÉRO — the fresh start empties the logistics book, behind one key ═══
 *
 * The founder's card, 2026-12-10 (« All three apps and the fund desk »): the
 * test data is erased once — riders, their codes, courses, alerts. The door
 * lives only while the remise-a-zero workflow's one-run key does.
 *
 * All on the real Worker bundle (workerd via Miniflare), the book bound
 * SQLite-backed as wrangler.toml binds it. Nothing is stubbed. The book is
 * written through the founder's own door, and « it is gone » is asked of the
 * book's own reads (its riders and its rider codes), and of a minted code,
 * which stops opening the rider door.
 *
 * Then end to end: the workflow's own driver (scripts/remise-a-zero.mjs) run
 * as a process against this Worker, with Cloudflare's object list played by
 * a local stand-in. THE STAND-IN'S BOUNDS: it answers only the three reads the
 * driver makes, in the shapes Cloudflare documents (`success`, `result`, and
 * `result_info.cursor` for the object list, paged one object a page), and it
 * says the book « holds data » exactly when the book's own riders read lists
 * a rider. It never claims anything about Cloudflare's timing, nor about
 * objects it was not told of.
 */

type Json = Record<string, unknown>;
interface Reponse {
  status: number;
  json: Json;
}

const RACINE = join(process.cwd(), '..', '..');
const DRIVER = join(RACINE, 'scripts', 'remise-a-zero.mjs');
const WORKFLOW = join(RACINE, '.github', 'workflows', 'remise-a-zero.yml');
const LIMITE = 90_000;
const LIVRE = 'logistique';
const RIDER = 'rider-remise-1';

const CLE = 'test-remise-cle-logistics';
const OPS = 'test-remise-ops-logistics';
const INTAKE = 'test-remise-intake-logistics';
const INTAKE_SHOP = 'test-remise-intake-shop-logistics';
const INTAKE_BOUTIK = 'test-remise-intake-boutik-logistics';
const VERIFY = 'test-remise-verify-logistics';
const LIVREE = 'test-remise-livree-logistics';
const PRODUCE = 'test-remise-produce-logistics';
const RESTAURATION = 'test-remise-restauration-logistics';
const AUTRE = 'test-remise-autre-valeur';
const ZERO = '00000000-00000000-00000000-00000000000000000000000000000000';
const REFUS = { error: 'unauthorized' };
const INTROUVABLE = { ok: false, reason: 'not_found' };
/** The object's fingerprint, as the door must give it: SHA-256 of `<classe>:<id>` in UTF-8, lowercase hex. */
const empreinte = (classe: string, id: string): string => createHash('sha256').update(`${classe}:${id}`, 'utf8').digest('hex');

const workers: Miniflare[] = [];
const serveurs: Server[] = [];
afterAll(async () => {
  await Promise.all(workers.splice(0).map((m) => m.dispose()));
  for (const s of serveurs) s.close();
}, LIMITE);

interface Service {
  readonly mf: Miniflare;
  readonly dir: string;
}

function boot(bindings: Record<string, string>): Service {
  const dir = mkdtempSync(join(tmpdir(), 'logistics-remise-'));
  const mf = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    compatibilityDate: '2025-07-05',
    // Production binds the book SQLite-backed (wrangler.toml `new_sqlite_classes`); so does this.
    durableObjects: { LOGISTICS: { className: 'LogisticsDO', useSQLite: true } },
    // Per-instance dirs ALWAYS (the FONDS SQLITE_BUSY lesson).
    durableObjectsPersist: dir,
    bindings,
  });
  workers.push(mf);
  return { mf, dir };
}

/** Every key this Worker knows, each with its own value, and the door's key when given. */
const cles = (cle?: string): Record<string, string> => ({
  SERA_OPS_SECRET: OPS,
  SERA_INTAKE_SECRET: INTAKE,
  SERA_INTAKE_SHOP_SECRET: INTAKE_SHOP,
  SERA_INTAKE_BOUTIK_SECRET: INTAKE_BOUTIK,
  SERA_RIDER_VERIFY_SECRET: VERIFY,
  SERA_COURSE_LIVREE_SECRET: LIVREE,
  SERA_PRODUCE_SECRET: PRODUCE,
  RESTAURATION_CLE: RESTAURATION,
  ...(cle !== undefined ? { REMISE_A_ZERO_CLE: cle } : {}),
});
const AUTRES_CLES = [OPS, INTAKE, INTAKE_SHOP, INTAKE_BOUTIK, VERIFY, LIVREE, PRODUCE, RESTAURATION];

/** Every object file miniflare has written: one per object ever reached. */
function fichiers(dir: string): string[] {
  const out: string[] = [];
  const marcher = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) marcher(join(d, e.name));
      else if (/^[0-9a-f]{64}\.sqlite$/.test(e.name)) out.push(e.name);
    }
  };
  marcher(dir);
  return out.sort();
}

async function lire(res: { status: number; text(): Promise<string> }): Promise<Reponse> {
  const text = await res.text();
  let json: Json = {};
  try {
    json = JSON.parse(text) as Json;
  } catch {
    json = {};
  }
  return { status: res.status, json };
}

/** `body` is JSON-encoded unless it is already a string (the malformed bodies). */
async function appel(s: Service, method: string, path: string, cle: string | null, body?: unknown): Promise<Reponse> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (cle !== null) headers['Authorization'] = `Bearer ${cle}`;
  const res = await s.mf.dispatchFetch(`http://logistics${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  });
  return lire(res);
}

const porte = (s: Service, cle: string | null, body: unknown): Promise<Reponse> => appel(s, 'POST', '/ops/remise-a-zero', cle, body);

/** One certified rider with a personal code, through the founder's door. The code is returned. */
async function inscrire(s: Service, riderId = RIDER): Promise<string> {
  expect((await appel(s, 'POST', '/ops/riders', OPS, { riderId, displayName: `Rider ${riderId}`, phoneAlias: `alias-${riderId}`, certified: true })).status).toBe(200);
  const mint = await appel(s, 'POST', '/ops/rider-code/mint', OPS, { riderId });
  expect(mint.status).toBe(200);
  return mint.json['code'] as string;
}

/** Does the book know any rider or code? Its own two reads say. */
async function tient(s: Service, riderId = RIDER): Promise<boolean> {
  const riders = await appel(s, 'GET', '/ops/riders', OPS);
  const codes = await appel(s, 'GET', '/ops/rider-codes', OPS);
  expect(riders.status).toBe(200);
  expect(codes.status).toBe(200);
  const a = JSON.stringify(riders.json).includes(riderId);
  expect(JSON.stringify(codes.json).includes(riderId), 'riders and codes agree').toBe(a);
  return a;
}

async function idLivre(s: Service): Promise<string> {
  const ns = await s.mf.getDurableObjectNamespace('LOGISTICS');
  return ns.idFromName(LIVRE).toString();
}

/** The wrangler.toml bindings whose class is SQLite-backed, read from the file the deploy uses. */
function liaisonsSqlite(): Record<string, string> {
  const toml = readFileSync('wrangler.toml', 'utf8').replace(/#.*$/gm, '');
  const classes = new Set([...toml.matchAll(/new_sqlite_classes\s*=\s*\[([^\]]*)\]/g)].flatMap((m) => [...m[1]!.matchAll(/"([^"]+)"/g)].map((c) => c[1]!)));
  const liaisons = [...toml.matchAll(/\[\[durable_objects\.bindings\]\]\s*name\s*=\s*"([^"]+)"\s*class_name\s*=\s*"([^"]+)"/g)].map((m) => ({ nom: m[1]!, classe: m[2]! }));
  expect(classes.size, 'wrangler.toml names its SQLite classes').toBeGreaterThan(0);
  for (const c of classes) expect(liaisons.some((l) => l.classe === c), `${c} is bound`).toBe(true);
  return Object.fromEntries(liaisons.filter((l) => classes.has(l.classe)).map((l) => [l.nom, l.classe]));
}

describe('the door opens only with its own key, and reaches nothing otherwise', () => {
  it('no key, a wrong key, an empty one and every other key this Worker knows get the one 401 — and with the key unset or empty nothing opens it', async () => {
    for (const montage of [{ cle: CLE }, {}, { cle: '' }]) {
      const s = boot(cles(montage.cle));
      const id = await idLivre(s);
      for (const cle of [null, AUTRE, '', ...AUTRES_CLES, ...(montage.cle === CLE ? [] : [CLE])]) {
        for (const action of ['effacer', 'redemarrer']) {
          expect(await porte(s, cle, { classe: 'LOGISTICS', id, action }), `${JSON.stringify(montage)} ${String(cle)} ${action}`).toEqual({ status: 401, json: REFUS });
        }
      }
      expect(fichiers(s.dir), 'no object was reached').toEqual([]);
    }
  }, LIMITE);

  it('a rider’s own code and a REMISE_A_ZERO_CLE_NEXT left on the Worker open nothing either', async () => {
    const s = boot({ ...cles(CLE), REMISE_A_ZERO_CLE_NEXT: 'test-jumeau-remise' });
    const code = await inscrire(s);
    const id = await idLivre(s);
    for (const cle of [code, 'test-jumeau-remise']) {
      expect(await porte(s, cle, { classe: 'LOGISTICS', id, action: 'effacer' })).toEqual({ status: 401, json: REFUS });
    }
    expect(await tient(s)).toBe(true);
  }, LIMITE);

  it('from outside, any path holding /__remise-a-zero/ is a 404 before every key — even the ops door, which hands its whole request to the book', async () => {
    const s = boot(cles(CLE));
    const code = await inscrire(s);
    const cas: [string, string | null][] = [
      ['/__remise-a-zero/effacer', null],
      ['/__remise-a-zero/effacer', CLE],
      ['/ops/__remise-a-zero/effacer', OPS],
      ['/ops/__remise-a-zero/redemarrer', OPS],
      ['/ops/__remise-a-zero/effacer', CLE],
      ['/authority/dispatch/__remise-a-zero/effacer', OPS],
      ['/intake/__remise-a-zero/effacer', INTAKE],
      ['/produce/__remise-a-zero/effacer', LIVREE],
      ['/verify/__remise-a-zero/effacer', VERIFY],
      ['/rider/__remise-a-zero/effacer', code],
      ['/sos/__remise-a-zero/effacer', null],
      ['/ops/remise-a-zero/__remise-a-zero/effacer', CLE],
      ['/ops/%5F%5Fremise-a-zero/effacer', OPS],
      ['/ops/x/../__remise-a-zero/effacer', OPS],
    ];
    for (const [path, cle] of cas) {
      expect(await appel(s, 'POST', path, cle, {}), path).toEqual({ status: 404, json: INTROUVABLE });
    }
    expect(await tient(s), 'the book is as it was').toBe(true);
  }, LIMITE);

  it('its key opens nothing of the book, only POST is the door, and each wrong field is a 400 that names it before any object is touched', async () => {
    const s = boot(cles(CLE));
    const id = await idLivre(s);
    expect(await appel(s, 'GET', '/ops/riders', CLE)).toEqual({ status: 401, json: REFUS });
    for (const method of ['GET', 'PUT', 'DELETE']) {
      const res = await s.mf.dispatchFetch('http://logistics/ops/remise-a-zero', { method, headers: { Authorization: `Bearer ${CLE}` } });
      expect(res.status, method).toBe(405);
      expect(res.headers.get('Allow')).toBe('POST');
      expect(await res.json()).toEqual({ ok: false, raison: 'methode_refusee' });
    }
    const invalide = (champ: string): Reponse => ({ status: 400, json: { ok: false, raison: 'champ_invalide', champ } });
    const CORPS: Reponse = { status: 400, json: { ok: false, raison: 'corps_invalide' } };
    for (const body of ['pas du json', '[]', 'null', '"LOGISTICS"', '']) expect(await porte(s, CLE, body), body).toEqual(CORPS);
    expect(await porte(s, CLE, {})).toEqual(invalide('classe'));
    expect(await porte(s, CLE, { classe: 'logistics', id, action: 'effacer' })).toEqual(invalide('classe'));
    expect(await porte(s, CLE, { classe: 'CUSTODY', id, action: 'effacer' })).toEqual(invalide('classe'));
    expect(await porte(s, CLE, { classe: 'SERA_OPS_SECRET', id, action: 'effacer' })).toEqual(invalide('classe'));
    expect(await porte(s, CLE, { classe: 'LOGISTICS', action: 'effacer' })).toEqual(invalide('id'));
    expect(await porte(s, CLE, { classe: 'LOGISTICS', id: id.toUpperCase(), action: 'effacer' })).toEqual(invalide('id'));
    expect(await porte(s, CLE, { classe: 'LOGISTICS', id: LIVRE, action: 'effacer' })).toEqual(invalide('id'));
    // 64 hex that this namespace never made: the runtime refuses the id itself.
    expect(await porte(s, CLE, { classe: 'LOGISTICS', id: 'f'.repeat(64), action: 'effacer' })).toEqual(invalide('id'));
    expect(await porte(s, CLE, { classe: 'LOGISTICS', id, action: 'restaurer' })).toEqual(invalide('action'));
    expect(await porte(s, CLE, { classe: 'LOGISTICS', id, action: 'effacer', nom: LIVRE })).toEqual({
      status: 400,
      json: { ok: false, raison: 'champ_inconnu', champ: 'nom' },
    });
    expect(fichiers(s.dir), 'no refused call reached an object').toEqual([]);
  }, LIMITE);

  it('its classes are exactly the SQLite books wrangler.toml declares, and so is the workflow’s logistics list', async () => {
    const { CLASSES_REMISE } = await import('../worker/remise-a-zero.js');
    const declares = liaisonsSqlite();
    expect([...CLASSES_REMISE].sort()).toEqual(Object.keys(declares).sort());
    const yml = readFileSync(WORKFLOW, 'utf8');
    const m = /WORKER_SCRIPT: logistics-service\n\s+CLASSES: '(\{[^']+\})'/.exec(yml);
    expect(m, 'the workflow names logistics-service’s classes').not.toBeNull();
    expect(JSON.parse(m![1]!)).toEqual(declares);
  }, LIMITE);
});

describe('effacer then redemarrer empties the real book', () => {
  it('riders and codes are gone from the book’s reads, the minted code no longer opens the rider door, and the book takes a new rider as its first', async () => {
    const s = boot(cles(CLE));
    const code = await inscrire(s);
    expect(await tient(s)).toBe(true);
    expect((await appel(s, 'GET', '/rider/moi', code)).status, 'the code opens the rider door').toBe(200);
    const id = await idLivre(s);

    expect(await porte(s, CLE, { classe: 'LOGISTICS', id, action: 'effacer' })).toEqual({
      status: 200,
      // Local storage answers the zero bookmark; Cloudflare's names the moment just before.
      json: { ok: true, efface: true, avant: ZERO, empreinte: empreinte('LOGISTICS', id) },
    });
    expect(await porte(s, CLE, { classe: 'LOGISTICS', id, action: 'redemarrer' })).toEqual({
      status: 202,
      json: { ok: true, redemarre: true, empreinte: empreinte('LOGISTICS', id) },
    });
    expect(await tient(s), 'the book is empty').toBe(false);
    expect(await appel(s, 'GET', '/rider/moi', code)).toEqual({ status: 401, json: REFUS });
    await inscrire(s, 'rider-remise-2');
    expect(await tient(s, 'rider-remise-2')).toBe(true);
    expect(await tient(s), 'the old rider stays gone').toBe(false);
  }, LIMITE);
});

// ── end to end: the workflow's own driver against this Worker ───────────────

interface Stand {
  url: string;
  comptes: number;
  readonly lus: string[];
}

/** Cloudflare's three reads, as the driver makes them (see the bounds above). */
async function standIn(s: Service, ids: string[]): Promise<Stand> {
  const stand: Stand = { url: '', comptes: 1, lus: [] };
  const serveur = createServer((req, res) => {
    void (async () => {
      const u = new URL(req.url ?? '/', 'http://x');
      stand.lus.push(u.pathname);
      const envoyer = (b: unknown, status = 200): void => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(b));
      };
      if (req.headers.authorization !== 'Bearer test-cf-token') return envoyer({ success: false, errors: [{ code: 10000 }] }, 403);
      if (u.pathname === '/accounts') return envoyer({ success: true, result: Array.from({ length: stand.comptes }, (_, i) => ({ id: `acct${i}` })) });
      if (u.pathname === '/accounts/acct0/workers/durable_objects/namespaces') {
        return envoyer({
          success: true,
          result: [
            { id: 'ns-logistics', name: 'logistics-service_LogisticsDO', script: 'logistics-service', class: 'LogisticsDO' },
            // Another Worker with a class of the same name: never this run's.
            { id: 'ns-autre', name: 'copie_LogisticsDO', script: 'logistics-service-exercice', class: 'LogisticsDO' },
          ],
        });
      }
      if (u.pathname === '/accounts/acct0/workers/durable_objects/namespaces/ns-logistics/objects') {
        const plein = await tient(s);
        // Paged one at a time, so the cursor road is walked. Only the book's own object can hold its data.
        const livre = await idLivre(s);
        const a = Number(u.searchParams.get('cursor') ?? '0');
        const page = ids.slice(a, a + 1).map((id) => ({ id, hasStoredData: id === livre && plein }));
        return envoyer({ success: true, result: page, result_info: { count: page.length, cursor: a + 1 < ids.length ? String(a + 1) : '' } });
      }
      return envoyer({ success: false, errors: [{ code: 7003 }] }, 404);
    })();
  });
  serveurs.push(serveur);
  await new Promise<void>((r) => serveur.listen(0, '127.0.0.1', () => r()));
  const addr = serveur.address();
  if (addr === null || typeof addr === 'string') throw new Error('no address');
  stand.url = `http://127.0.0.1:${addr.port}`;
  return stand;
}

function conduire(action: string, env: Record<string, string>): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const enfant = spawn(process.execPath, [DRIVER, action], { env: { PATH: process.env['PATH'] ?? '', ...env } });
    let out = '';
    enfant.stdout.on('data', (c: Buffer) => (out += c.toString()));
    enfant.stderr.on('data', (c: Buffer) => (out += c.toString()));
    enfant.on('close', (code) => resolve({ code: code ?? -1, out }));
  });
}

const CLASSES = '{"LOGISTICS":"LogisticsDO"}';

describe('end to end: the workflow’s driver empties the logistics book through the door', () => {
  it('compter changes nothing; effacer empties the book and counts it empty; a second effacer is safe', async () => {
    const s = boot(cles(CLE));
    await inscrire(s);
    const livre = await idLivre(s);
    // The book, and one more object of the same class that only ever answered empty.
    const ns = await s.mf.getDurableObjectNamespace('LOGISTICS');
    const vide = ns.idFromName('jamais-ecrit').toString();
    const stand = await standIn(s, [livre, vide]);
    const base = (await s.mf.ready).toString().replace(/\/$/, '');
    const env = { CLOUDFLARE_API_TOKEN: 'test-cf-token', CF_API_BASE: stand.url, WORKER_SCRIPT: 'logistics-service', CLASSES };

    const compter = await conduire('compter', env);
    expect(compter.code, compter.out).toBe(0);
    expect(compter.out).toContain('logistics-service · LOGISTICS before: 2 objects, 1 holding data');
    expect(await tient(s), 'compter changed nothing').toBe(true);

    const effacer = await conduire('effacer', { ...env, BASE: base, CLE });
    expect(effacer.code, effacer.out).toBe(0);
    expect(effacer.out).toContain('LOGISTICS: 2 of 2 objects emptied and restarted');
    expect(effacer.out).toContain('LOGISTICS after: 2 objects, 0 holding data');
    expect(effacer.out).toContain('logistics-service: empty.');
    expect(effacer.out, 'no object id is printed').not.toContain(livre);
    // Asked of the book, not of the driver.
    expect(await tient(s)).toBe(false);
    expect(stand.lus.some((p) => p.includes('ns-autre')), 'the other Worker’s objects were never listed').toBe(false);

    const encore = await conduire('effacer', { ...env, BASE: base, CLE });
    expect(encore.code, encore.out).toBe(0);
    expect(await tient(s)).toBe(false);
  }, LIMITE);

  it('a wrong door key, a key that reaches two accounts or a missing book stop the run before anything is emptied', async () => {
    const s = boot(cles(CLE));
    await inscrire(s);
    const stand = await standIn(s, [await idLivre(s)]);
    const base = (await s.mf.ready).toString().replace(/\/$/, '');
    const env = { CLOUDFLARE_API_TOKEN: 'test-cf-token', CF_API_BASE: stand.url, WORKER_SCRIPT: 'logistics-service', CLASSES, BASE: base };

    const mauvaiseCle = await conduire('effacer', { ...env, CLE: OPS, ATTENTE_PORTE_MS: '0' });
    expect(mauvaiseCle.code).toBe(1);
    expect(mauvaiseCle.out).toContain('the door still answers 401');

    stand.comptes = 2;
    const deuxComptes = await conduire('effacer', { ...env, CLE });
    expect(deuxComptes.code).toBe(1);
    expect(deuxComptes.out).toContain('more than one Cloudflare account');
    stand.comptes = 1;

    const absent = await conduire('effacer', { ...env, CLE, WORKER_SCRIPT: 'autre-service' });
    expect(absent.code).toBe(1);
    expect(absent.out).toContain('was found 0 times');

    const sansCle = await conduire('effacer', { ...env, CLE: '' });
    expect(sansCle.code).toBe(1);
    expect(await tient(s), 'nothing was emptied').toBe(true);
  }, LIMITE);
});
