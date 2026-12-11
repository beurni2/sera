import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * ═══ REMISE À ZÉRO — the fresh start empties every custody file and package claim, behind one key ═══
 *
 * The founder's card, 2026-12-10 (« All three apps and the fund desk »): the
 * test data is erased once. For the custody record that is a ONE-TIME
 * exception he approved, for test data only; the door lives only while the
 * remise-a-zero workflow's one-run key does.
 *
 * All on the real Worker bundle (workerd via Miniflare), both classes bound
 * SQLite-backed as wrangler.toml binds them. Nothing is stubbed. Files are
 * written through the service's own producer door, and « it is gone » is
 * asked of the service's own reads (the founder's ledger read, and a second
 * order opening over the same package, which a live claim refuses).
 *
 * Then end to end: the workflow's own driver (scripts/remise-a-zero.mjs) run
 * as a process against this Worker, with Cloudflare's object list played by
 * a local stand-in. THE STAND-IN'S BOUNDS: it answers only the three reads the
 * driver makes, in the shapes Cloudflare documents (`success`, `result`, and
 * `result_info.cursor` for the object list, paged one object a page), and it
 * says an object « holds data » exactly when the service's own read finds its
 * file (CUSTODY: the ledger read answers 200) or its claim (PACKAGE_CLAIM: the
 * claim object's own read answers 200). It never claims anything about
 * Cloudflare's timing, nor about objects it was not told of.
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

const CLE = 'test-remise-cle-custody';
const OPS = 'test-remise-ops-custody';
const PRODUCE = 'test-remise-produce-custody';
const SHOP = 'test-remise-shop-custody';
const RESTAURATION = 'test-remise-restauration-custody';
const VERIFY = 'test-remise-verify-custody';
const LIVREE = 'test-remise-livree-custody';
const PROGRESS = 'test-remise-progress-custody';
const AUTRE = 'test-remise-autre-valeur';
const ZERO = '00000000-00000000-00000000-00000000000000000000000000000000';
const REFUS = { error: 'unauthorized' };
const INTROUVABLE = { ok: false, reason: 'not_found' };
/** The object's fingerprint, as the door must give it: SHA-256 of `<classe>:<id>` in UTF-8, lowercase hex. */
const empreinte = (classe: string, id: string): string => createHash('sha256').update(`${classe}:${id}`, 'utf8').digest('hex');

const chaine = (orderId: string, packageId = `pkg-${orderId}`): Json => ({
  orderId,
  taskId: `task-${orderId}`,
  packageId,
  correlationId: `corr-${orderId}`,
  supplierId: 'supplier-remise',
});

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
  const dir = mkdtempSync(join(tmpdir(), 'custody-remise-'));
  const mf = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    // The custody core hashes with node's synchronous createHash: without the flag the module does not resolve.
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    // Production binds both classes SQLite-backed (wrangler.toml `new_sqlite_classes`); so does this.
    durableObjects: {
      CUSTODY: { className: 'CustodyDO', useSQLite: true },
      PACKAGE_CLAIM: { className: 'PackageClaimDO', useSQLite: true },
    },
    durableObjectsPersist: dir,
    bindings,
  });
  workers.push(mf);
  return { mf, dir };
}

/** Every key this Worker knows, each with its own value, and the door's key when given. */
const cles = (cle?: string): Record<string, string> => ({
  SERA_CUSTODY_OPS_SECRET: OPS,
  SERA_PRODUCE_SECRET: PRODUCE,
  SHOP_ARM_SECRET: SHOP,
  RESTAURATION_CLE: RESTAURATION,
  SERA_RIDER_VERIFY_SECRET: VERIFY,
  SERA_COURSE_LIVREE_SECRET: LIVREE,
  SHOP_PROGRESS_SECRET: PROGRESS,
  ...(cle !== undefined ? { REMISE_A_ZERO_CLE: cle } : {}),
});
const AUTRES_CLES = [OPS, PRODUCE, SHOP, RESTAURATION, VERIFY, LIVREE, PROGRESS];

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
  const res = await s.mf.dispatchFetch(`http://custody${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  });
  return lire(res);
}

const porte = (s: Service, cle: string | null, body: unknown): Promise<Reponse> => appel(s, 'POST', '/ops/remise-a-zero', cle, body);

/** One custody file opened through the producer door: it also wins its package's claim. */
async function ouvrir(s: Service, orderId: string, packageId?: string): Promise<Reponse> {
  return appel(s, 'POST', '/produce/order/open', PRODUCE, chaine(orderId, packageId));
}

async function idDe(s: Service, classe: 'CUSTODY' | 'PACKAGE_CLAIM', nom: string): Promise<string> {
  const ns = await s.mf.getDurableObjectNamespace(classe);
  return ns.idFromName(nom).toString();
}

/** Does the custody file hold anything? The founder's ledger read says. */
async function dossierOuvert(s: Service, orderId: string): Promise<boolean> {
  const r = await appel(s, 'GET', `/ops/ledger?orderId=${orderId}`, OPS);
  if (r.status === 409 && r.json['reason'] === 'order_not_open') return false;
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return true;
}

/** Is the package claimed? The claim object's own read (no door reaches it). */
async function reclame(s: Service, packageId: string): Promise<boolean> {
  const ns = await s.mf.getDurableObjectNamespace('PACKAGE_CLAIM');
  const r = await lire(await ns.get(ns.idFromName(packageId)).fetch('https://package/claim', { method: 'GET', headers: { 'X-Package-Object': packageId } }));
  if (r.status === 404 && r.json['reason'] === 'package_unclaimed') return false;
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return true;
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
      const ids = { CUSTODY: await idDe(s, 'CUSTODY', 'ord-x'), PACKAGE_CLAIM: await idDe(s, 'PACKAGE_CLAIM', 'pkg-ord-x') };
      for (const cle of [null, AUTRE, '', ...AUTRES_CLES, ...(montage.cle === CLE ? [] : [CLE])]) {
        for (const classe of ['CUSTODY', 'PACKAGE_CLAIM'] as const) {
          for (const action of ['effacer', 'redemarrer', 'lire']) {
            expect(await porte(s, cle, { classe, id: ids[classe], action }), `${JSON.stringify(montage)} ${String(cle)} ${classe} ${action}`).toEqual({ status: 401, json: REFUS });
          }
        }
      }
      expect(fichiers(s.dir), 'no object was reached').toEqual([]);
    }
  }, LIMITE);

  it('one key, no twin: a REMISE_A_ZERO_CLE_NEXT left on the Worker opens nothing', async () => {
    const s = boot({ ...cles(CLE), REMISE_A_ZERO_CLE_NEXT: 'test-jumeau-remise' });
    const id = await idDe(s, 'CUSTODY', 'ord-x');
    expect(await porte(s, 'test-jumeau-remise', { classe: 'CUSTODY', id, action: 'effacer' })).toEqual({ status: 401, json: REFUS });
    expect(fichiers(s.dir)).toEqual([]);
  }, LIMITE);

  it('from outside, any path holding /__remise-a-zero/ is a 404 before every key — even the ops and producer doors, which forward their path to the object', async () => {
    const s = boot(cles(CLE));
    expect((await ouvrir(s, 'ord-garde')).status).toBe(200);
    const O = 'ord-garde';
    const cas: [string, string | null][] = [
      ['/__remise-a-zero/effacer', null],
      ['/__remise-a-zero/effacer', CLE],
      [`/ops/__remise-a-zero/effacer?orderId=${O}`, OPS],
      [`/ops/__remise-a-zero/redemarrer?orderId=${O}`, OPS],
      [`/ops/__remise-a-zero/effacer?orderId=${O}`, CLE],
      [`/produce/__remise-a-zero/effacer?orderId=${O}`, PRODUCE],
      [`/produce-shop/__remise-a-zero/effacer?orderId=${O}`, SHOP],
      [`/rider/__remise-a-zero/effacer?orderId=${O}`, 'code-quelconque'],
      ['/ops/remise-a-zero/__remise-a-zero/effacer', CLE],
      [`/ops/%5F%5Fremise-a-zero/effacer?orderId=${O}`, OPS],
      [`/ops/x/../__remise-a-zero/effacer?orderId=${O}`, OPS],
    ];
    for (const [path, cle] of cas) {
      expect(await appel(s, 'POST', path, cle, { orderId: O }), path).toEqual({ status: 404, json: INTROUVABLE });
    }
    expect(await dossierOuvert(s, O), 'the file is still there').toBe(true);
    expect(await reclame(s, `pkg-${O}`)).toBe(true);
  }, LIMITE);

  it('its key opens nothing of the service, only POST is the door, and each wrong field is a 400 that names it before any object is touched', async () => {
    const s = boot(cles(CLE));
    const id = await idDe(s, 'CUSTODY', 'ord-x');
    const claimId = await idDe(s, 'PACKAGE_CLAIM', 'pkg-ord-x');
    expect(await appel(s, 'GET', '/ops/ledger?orderId=ord-x', CLE)).toEqual({ status: 401, json: REFUS });
    expect(await appel(s, 'POST', '/produce/order/open', CLE, chaine('ord-x'))).toEqual({ status: 401, json: REFUS });
    for (const method of ['GET', 'PUT', 'DELETE']) {
      const res = await s.mf.dispatchFetch('http://custody/ops/remise-a-zero', { method, headers: { Authorization: `Bearer ${CLE}` } });
      expect(res.status, method).toBe(405);
      expect(res.headers.get('Allow')).toBe('POST');
      expect(await res.json()).toEqual({ ok: false, raison: 'methode_refusee' });
    }
    const invalide = (champ: string): Reponse => ({ status: 400, json: { ok: false, raison: 'champ_invalide', champ } });
    const CORPS: Reponse = { status: 400, json: { ok: false, raison: 'corps_invalide' } };
    for (const body of ['pas du json', '[]', 'null', '"CUSTODY"', '']) expect(await porte(s, CLE, body), body).toEqual(CORPS);
    expect(await porte(s, CLE, {})).toEqual(invalide('classe'));
    expect(await porte(s, CLE, { classe: 'custody', id, action: 'effacer' })).toEqual(invalide('classe'));
    expect(await porte(s, CLE, { classe: 'LOGISTICS', id, action: 'effacer' })).toEqual(invalide('classe'));
    expect(await porte(s, CLE, { classe: 'SERA_CUSTODY_OPS_SECRET', id, action: 'effacer' })).toEqual(invalide('classe'));
    expect(await porte(s, CLE, { classe: 'CUSTODY', action: 'effacer' })).toEqual(invalide('id'));
    expect(await porte(s, CLE, { classe: 'CUSTODY', id: id.toUpperCase(), action: 'effacer' })).toEqual(invalide('id'));
    expect(await porte(s, CLE, { classe: 'CUSTODY', id: 'ord-x', action: 'effacer' })).toEqual(invalide('id'));
    // 64 hex that this namespace never made, and an id of the OTHER class: the runtime refuses the id itself.
    expect(await porte(s, CLE, { classe: 'CUSTODY', id: 'f'.repeat(64), action: 'effacer' })).toEqual(invalide('id'));
    expect(await porte(s, CLE, { classe: 'CUSTODY', id: claimId, action: 'effacer' })).toEqual(invalide('id'));
    expect(await porte(s, CLE, { classe: 'PACKAGE_CLAIM', id, action: 'effacer' })).toEqual(invalide('id'));
    expect(await porte(s, CLE, { classe: 'CUSTODY', id, action: 'restaurer' })).toEqual(invalide('action'));
    expect(await porte(s, CLE, { classe: 'CUSTODY', id, action: 'EFFACER' })).toEqual(invalide('action'));
    expect(await porte(s, CLE, { classe: 'CUSTODY', id, action: 'effacer', nom: 'ord-x' })).toEqual({
      status: 400,
      json: { ok: false, raison: 'champ_inconnu', champ: 'nom' },
    });
    expect(fichiers(s.dir), 'no refused call reached an object').toEqual([]);
  }, LIMITE);

  it('its classes are exactly the SQLite books wrangler.toml declares, and so is the workflow’s custody list', async () => {
    const { CLASSES_REMISE } = await import('../worker/remise-a-zero.js');
    const declares = liaisonsSqlite();
    expect([...CLASSES_REMISE].sort()).toEqual(Object.keys(declares).sort());
    const yml = readFileSync(WORKFLOW, 'utf8');
    const m = /WORKER_SCRIPT: custody-service\n\s+CLASSES: '(\{[^']+\})'/.exec(yml);
    expect(m, 'the workflow names custody-service’s classes').not.toBeNull();
    expect(JSON.parse(m![1]!)).toEqual(declares);
  }, LIMITE);
});

describe('lire changes nothing and says, as counts only, what a file holds', () => {
  it('a full custody file and its claim answer their entries and stay as they were; once emptied each answers nothing, and the founder’s read of the empty file writes nothing back', async () => {
    const s = boot(cles(CLE));
    const O = 'ord-remise-lire';
    expect((await ouvrir(s, O)).status).toBe(200);
    expect((await appel(s, 'POST', '/produce/secrets/arm', PRODUCE, { orderId: O, command_id: `arm-${O}`, kind: 'pickup_verification_code', secret: 'PICKUP-LIRE-1' })).status).toBe(200);
    const ids = { CUSTODY: await idDe(s, 'CUSTODY', O), PACKAGE_CLAIM: await idDe(s, 'PACKAGE_CLAIM', `pkg-${O}`) };

    for (const classe of ['CUSTODY', 'PACKAGE_CLAIM'] as const) {
      const plein = await porte(s, CLE, { classe, id: ids[classe], action: 'lire' });
      expect(plein.status, JSON.stringify(plein.json)).toBe(200);
      expect(Object.keys(plein.json).sort()).toEqual(['alarme', 'cles', 'empreinte', 'entretien', 'lu', 'ok', 'plus']);
      expect(plein.json).toMatchObject({ ok: true, lu: true, entretien: 0, plus: false, empreinte: empreinte(classe, ids[classe]) });
      expect(typeof plein.json['alarme']).toBe('boolean');
      expect(plein.json['cles'] as number, `${classe} holds entries`).toBeGreaterThan(0);
      // Counts and the fingerprint only: no string in the answer but the one the door makes.
      expect(Object.values(plein.json).filter((v) => typeof v === 'string')).toEqual([empreinte(classe, ids[classe])]);
      // Asked again, the file answers the same counts: the first read added and removed nothing.
      expect(await porte(s, CLE, { classe, id: ids[classe], action: 'lire' })).toEqual(plein);
    }
    expect(await dossierOuvert(s, O), 'lire changed nothing').toBe(true);
    expect(await reclame(s, `pkg-${O}`)).toBe(true);

    for (const classe of ['CUSTODY', 'PACKAGE_CLAIM'] as const) {
      expect((await porte(s, CLE, { classe, id: ids[classe], action: 'effacer' })).status).toBe(200);
      expect((await porte(s, CLE, { classe, id: ids[classe], action: 'redemarrer' })).status).toBe(202);
    }
    // The founder opens the emptied file, and the claim is read: neither read writes anything back.
    expect(await dossierOuvert(s, O)).toBe(false);
    expect(await reclame(s, `pkg-${O}`)).toBe(false);
    for (const classe of ['CUSTODY', 'PACKAGE_CLAIM'] as const) {
      expect(await porte(s, CLE, { classe, id: ids[classe], action: 'lire' })).toEqual({
        status: 200,
        json: { ok: true, lu: true, cles: 0, entretien: 0, plus: false, alarme: false, empreinte: empreinte(classe, ids[classe]) },
      });
    }
  }, LIMITE);
});

describe('effacer then redemarrer empties a real object of each class', () => {
  it('CUSTODY: the file is gone from the founder’s read, its fingerprint is in both answers, and the order opens fresh', async () => {
    const s = boot(cles(CLE));
    const O = 'ord-remise-custody';
    expect((await ouvrir(s, O)).status).toBe(200);
    expect((await appel(s, 'POST', '/produce/secrets/arm', PRODUCE, { orderId: O, command_id: `arm-${O}`, kind: 'pickup_verification_code', secret: 'PICKUP-REMISE-1' })).status).toBe(200);
    expect(await dossierOuvert(s, O)).toBe(true);
    const id = await idDe(s, 'CUSTODY', O);

    expect(await porte(s, CLE, { classe: 'CUSTODY', id, action: 'effacer' })).toEqual({
      status: 200,
      // Local storage answers the zero bookmark; Cloudflare's names the moment just before.
      json: { ok: true, efface: true, avant: ZERO, empreinte: empreinte('CUSTODY', id) },
    });
    expect(await porte(s, CLE, { classe: 'CUSTODY', id, action: 'redemarrer' })).toEqual({
      status: 202,
      json: { ok: true, redemarre: true, empreinte: empreinte('CUSTODY', id) },
    });
    expect(await dossierOuvert(s, O), 'the file is gone').toBe(false);
    // Only the custody file was emptied: its claim still holds the package, so it opens again for the same order only.
    expect(await reclame(s, `pkg-${O}`)).toBe(true);
    expect((await ouvrir(s, O)).status).toBe(200);
    expect(await dossierOuvert(s, O)).toBe(true);
  }, LIMITE);

  it('PACKAGE_CLAIM: the claim is gone, so another order can now open over the same package', async () => {
    const s = boot(cles(CLE));
    const PKG = 'pkg-remise-partage';
    expect((await ouvrir(s, 'ord-remise-a', PKG)).status).toBe(200);
    const pris = await ouvrir(s, 'ord-remise-b', PKG);
    expect(pris.status, 'a live claim refuses a second order').not.toBe(200);
    expect(await reclame(s, PKG)).toBe(true);
    const id = await idDe(s, 'PACKAGE_CLAIM', PKG);

    expect(await porte(s, CLE, { classe: 'PACKAGE_CLAIM', id, action: 'effacer' })).toEqual({
      status: 200,
      json: { ok: true, efface: true, avant: ZERO, empreinte: empreinte('PACKAGE_CLAIM', id) },
    });
    expect(await porte(s, CLE, { classe: 'PACKAGE_CLAIM', id, action: 'redemarrer' })).toEqual({
      status: 202,
      json: { ok: true, redemarre: true, empreinte: empreinte('PACKAGE_CLAIM', id) },
    });
    expect(await reclame(s, PKG), 'the claim is gone').toBe(false);
    expect((await ouvrir(s, 'ord-remise-b', PKG)).status, 'the package is free again').toBe(200);
  }, LIMITE);
});

// ── end to end: the workflow's own driver against this Worker ───────────────

interface Stand {
  url: string;
  comptes: number;
  readonly lus: string[];
}

/** Cloudflare's three reads, as the driver makes them (see the bounds above). */
async function standIn(s: Service, objets: { CUSTODY: Map<string, string>; PACKAGE_CLAIM: Map<string, string> }, figee = false): Promise<Stand> {
  const stand: Stand = { url: '', comptes: 1, lus: [] };
  const espaces: Record<string, 'CUSTODY' | 'PACKAGE_CLAIM'> = { 'ns-custody': 'CUSTODY', 'ns-claim': 'PACKAGE_CLAIM' };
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
            { id: 'ns-custody', name: 'custody-service_CustodyDO', script: 'custody-service', class: 'CustodyDO' },
            { id: 'ns-claim', name: 'custody-service_PackageClaimDO', script: 'custody-service', class: 'PackageClaimDO' },
            // Another Worker with a class of the same name: never this run's.
            { id: 'ns-autre', name: 'copie_CustodyDO', script: 'custody-service-exercice', class: 'CustodyDO' },
          ],
        });
      }
      const m = /^\/accounts\/acct0\/workers\/durable_objects\/namespaces\/([\w-]+)\/objects$/.exec(u.pathname);
      const classe = m === null ? undefined : espaces[m[1]!];
      if (classe !== undefined) {
        const liste = [...objets[classe].entries()];
        // Paged one at a time, so the cursor road is walked.
        const a = Number(u.searchParams.get('cursor') ?? '0');
        const page = await Promise.all(
          // Frozen: as the live list behaved for hours on 2026-12-11, still marking every emptied file.
          liste.slice(a, a + 1).map(async ([id, nom]) => ({ id, hasStoredData: figee || (classe === 'CUSTODY' ? await dossierOuvert(s, nom) : await reclame(s, nom)) })),
        );
        return envoyer({ success: true, result: page, result_info: { count: page.length, cursor: a + 1 < liste.length ? String(a + 1) : '' } });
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

const CLASSES = '{"CUSTODY":"CustodyDO","PACKAGE_CLAIM":"PackageClaimDO"}';

describe('end to end: the workflow’s driver empties every custody file and claim through the door', () => {
  it('compter changes nothing; effacer empties both classes and counts them empty; a second effacer is safe', async () => {
    const s = boot(cles(CLE));
    const ordres = ['ord-e2e-1', 'ord-e2e-2'];
    for (const o of ordres) expect((await ouvrir(s, o)).status).toBe(200);
    const objets = {
      CUSTODY: new Map(await Promise.all([...ordres, 'ord-jamais-ouvert'].map(async (o) => [await idDe(s, 'CUSTODY', o), o] as [string, string]))),
      PACKAGE_CLAIM: new Map(await Promise.all(ordres.map(async (o) => [await idDe(s, 'PACKAGE_CLAIM', `pkg-${o}`), `pkg-${o}`] as [string, string]))),
    };
    const stand = await standIn(s, objets);
    const base = (await s.mf.ready).toString().replace(/\/$/, '');
    const env = { CLOUDFLARE_API_TOKEN: 'test-cf-token', CF_API_BASE: stand.url, WORKER_SCRIPT: 'custody-service', CLASSES };

    const compter = await conduire('compter', env);
    expect(compter.code, compter.out).toBe(0);
    expect(compter.out).toContain('custody-service · CUSTODY before: 3 objects, 2 holding data');
    expect(compter.out).toContain('custody-service · PACKAGE_CLAIM before: 2 objects, 2 holding data');
    expect(await dossierOuvert(s, 'ord-e2e-1'), 'compter changed nothing').toBe(true);

    const effacer = await conduire('effacer', { ...env, BASE: base, CLE });
    expect(effacer.code, effacer.out).toBe(0);
    expect(effacer.out).toContain('CUSTODY: 3 of 3 objects emptied and restarted');
    expect(effacer.out).toContain('PACKAGE_CLAIM: 2 of 2 objects emptied and restarted');
    expect(effacer.out).toContain('CUSTODY after: 3 objects, 0 holding data');
    expect(effacer.out).toContain('PACKAGE_CLAIM after: 2 objects, 0 holding data');
    expect(effacer.out).toContain('custody-service: empty.');
    for (const id of [...objets.CUSTODY.keys(), ...objets.PACKAGE_CLAIM.keys()]) expect(effacer.out, 'no object id is printed').not.toContain(id);
    // Asked of the service, not of the driver.
    for (const o of ordres) {
      expect(await dossierOuvert(s, o)).toBe(false);
      expect(await reclame(s, `pkg-${o}`)).toBe(false);
    }
    expect(stand.lus.some((p) => p.includes('ns-autre')), 'the other Worker’s objects were never listed').toBe(false);

    const encore = await conduire('effacer', { ...env, BASE: base, CLE });
    expect(encore.code, encore.out).toBe(0);
    expect(await dossierOuvert(s, 'ord-e2e-1')).toBe(false);
    // A fresh book takes a new file as its first, over the same package.
    expect((await ouvrir(s, 'ord-e2e-1')).status).toBe(200);
  }, LIMITE);

  it('compter with the run’s key asks every file the list marks: it says which still hold entries and changes nothing; after effacer the same marks read as holding nothing', async () => {
    const s = boot(cles(CLE));
    const ordres = ['ord-lire-1', 'ord-lire-2'];
    for (const o of ordres) expect((await ouvrir(s, o)).status).toBe(200);
    const objets = {
      CUSTODY: new Map(await Promise.all([...ordres, 'ord-lire-jamais'].map(async (o) => [await idDe(s, 'CUSTODY', o), o] as [string, string]))),
      PACKAGE_CLAIM: new Map(await Promise.all(ordres.map(async (o) => [await idDe(s, 'PACKAGE_CLAIM', `pkg-${o}`), `pkg-${o}`] as [string, string]))),
    };
    const stand = await standIn(s, objets, true);
    const base = (await s.mf.ready).toString().replace(/\/$/, '');
    const env = { CLOUDFLARE_API_TOKEN: 'test-cf-token', CF_API_BASE: stand.url, WORKER_SCRIPT: 'custody-service', CLASSES, BASE: base, CLE };

    const plein = await conduire('compter', env);
    expect(plein.code, plein.out).toBe(0);
    expect(plein.out).toMatch(/CUSTODY asked one by one: of 3 marked, 1 hold nothing, 0 hold only their own housekeeping, 2 hold entries \([1-9][0-9]* in all\)/);
    expect(plein.out).toMatch(/PACKAGE_CLAIM asked one by one: of 2 marked, 0 hold nothing, 0 hold only their own housekeeping, 2 hold entries \([1-9][0-9]* in all\)/);
    expect(plein.out).toContain('4 object(s) the list marks still hold entries');
    for (const id of [...objets.CUSTODY.keys(), ...objets.PACKAGE_CLAIM.keys()]) expect(plein.out, 'no object id is printed').not.toContain(id);
    for (const o of ordres) expect(await dossierOuvert(s, o), 'compter changed nothing').toBe(true);

    expect((await conduire('effacer', env)).code).toBe(0);
    const vide = await conduire('compter', env);
    expect(vide.code, vide.out).toBe(0);
    expect(vide.out).toContain('CUSTODY asked one by one: of 3 marked, 3 hold nothing, 0 hold only their own housekeeping, 0 hold entries (0 in all)');
    expect(vide.out).toContain('PACKAGE_CLAIM asked one by one: of 2 marked, 2 hold nothing, 0 hold only their own housekeeping, 0 hold entries (0 in all)');
  }, LIMITE);

  it('a wrong door key, a key that reaches two accounts or a missing book stop the run before anything is emptied', async () => {
    const s = boot(cles(CLE));
    expect((await ouvrir(s, 'ord-e2e-stop')).status).toBe(200);
    const objets = {
      CUSTODY: new Map([[await idDe(s, 'CUSTODY', 'ord-e2e-stop'), 'ord-e2e-stop']]),
      PACKAGE_CLAIM: new Map([[await idDe(s, 'PACKAGE_CLAIM', 'pkg-ord-e2e-stop'), 'pkg-ord-e2e-stop']]),
    };
    const stand = await standIn(s, objets);
    const base = (await s.mf.ready).toString().replace(/\/$/, '');
    const env = { CLOUDFLARE_API_TOKEN: 'test-cf-token', CF_API_BASE: stand.url, WORKER_SCRIPT: 'custody-service', CLASSES, BASE: base };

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
    expect(await dossierOuvert(s, 'ord-e2e-stop'), 'nothing was emptied').toBe(true);
    expect(await reclame(s, 'pkg-ord-e2e-stop')).toBe(true);
  }, LIMITE);
});
