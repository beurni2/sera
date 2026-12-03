import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * ═══ RESTAURATION — the logistics book can be brought back to an earlier moment, behind one key ═══
 *
 * Execution Contract §7.4 asks for « point-in-time recovery · … · Durable
 * Object recovery » and « A backup never restored in a drill does not count »;
 * §8 item 6, « Restore has been tested in a drill ». Cloudflare keeps 30 days
 * of every SQLite-backed object; this is the door to that, and nothing else:
 * it reads a bookmark, asks for a restore on the next start, and restarts the
 * object.
 *
 * All on the real Worker bundle (workerd via Miniflare), the book bound
 * SQLite-backed as production's `new_sqlite_classes` binds it. Nothing is
 * stubbed. Miniflare cannot restore (« The PITR API is not supported in local
 * development »): it answers the zero bookmark and refuses the other two
 * calls, so the honest local answers are 200 with that bookmark and 501. No
 * test here may claim a restore happened.
 *
 * Every door of this Worker forwards the request as it came, prefix and all,
 * so no route of today can hand the object a `/__restauration/` path. The
 * 404 below is answered before any key or route all the same: a door added
 * later that strips its prefix must not open a way in.
 */

type Json = Record<string, unknown>;
interface Reponse {
  status: number;
  json: Json;
}

const CLE = 'test-restauration-cle-logistics';
const OPS = 'test-restauration-ops-logistics';
const VERIFY = 'test-restauration-verify-logistics';
const LIVREE = 'test-restauration-livree-logistics';
const INTAKE = 'test-restauration-intake-logistics';
const ZERO = '00000000-00000000-00000000-00000000000000000000000000000000';
const MARQUE = '0000007b-0000b26e-00001538-0c3e87bb37b3db5cc52eedb93cd3b96b';
const INDISPONIBLE = { ok: false, raison: 'restauration_indisponible' };
const REFUS = { error: 'unauthorized' };
const INTROUVABLE = { ok: false, reason: 'not_found' };
const JOUR = 24 * 60 * 60 * 1000;
const SERVICE = 'logistics-service';
/** The object's fingerprint, as the door must give it: SHA-256 of `<classe>:<nom>` in UTF-8, lowercase hex. */
const empreinte = (classe: string, nom: string): string => createHash('sha256').update(`${classe}:${nom}`, 'utf8').digest('hex');
const LIVRE = 'logistique';
const RIDER = 'rider-restauration-1';

const workers: Miniflare[] = [];
afterAll(async () => {
  await Promise.all(workers.splice(0).map((m) => m.dispose()));
});

function boot(bindings: Record<string, string>, journal?: string[]): Miniflare {
  const mf = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    // Production binds the book SQLite-backed (wrangler.toml `new_sqlite_classes`); so does this.
    durableObjects: { LOGISTICS: { className: 'LogisticsDO', useSQLite: true } },
    // Per-instance dirs ALWAYS (the FONDS SQLITE_BUSY lesson).
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'logistics-restauration-')),
    bindings,
    ...(journal !== undefined
      ? {
          structuredWorkerdLogs: true,
          handleStructuredLogs: ({ message }: { message: string }) => {
            journal.push(message);
          },
        }
      : {}),
  });
  workers.push(mf);
  return mf;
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
async function appel(m: Miniflare, method: string, path: string, cle: string | null, body?: unknown, cid?: string): Promise<Reponse> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (cle !== null) headers['Authorization'] = `Bearer ${cle}`;
  if (cid !== undefined) headers['x-correlation-id'] = cid;
  const res = await m.dispatchFetch(`http://logistics${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  });
  return lire(res);
}

const porte = (m: Miniflare, cle: string | null, body: unknown, cid?: string): Promise<Reponse> =>
  appel(m, 'POST', '/ops/restauration', cle, body, cid);

/**
 * Miniflare's bookmark counts the looks inside one object, and nothing else moves it: a write, a ledger read, a
 * refused call, a refused restore and a restart all leave it where it was (measured on this harness). So a block
 * that reached no object's restore side leaves exactly the one look that reads the count after it.
 */
const marque = (n: number): string => `00000000-${n.toString(16).padStart(8, '0')}-00000000-${'0'.repeat(32)}`;
async function compte(m: Miniflare): Promise<number> {
  const r = await porte(m, CLE, { classe: 'LOGISTICS', nom: LIVRE, action: 'regarder' });
  expect(r.status).toBe(200);
  const n = /^00000000-([0-9a-f]{8})-00000000-0{32}$/.exec(String(r.json['maintenant']));
  expect(n, String(r.json['maintenant'])).not.toBeNull();
  return parseInt(n![1]!, 16);
}

/** The book as its own reads tell it — what « not reached » is asked of. */
async function livre(m: Miniflare): Promise<Reponse[]> {
  return [await appel(m, 'GET', '/ops/riders', OPS), await appel(m, 'GET', '/ops/rider-codes', OPS)];
}

/** The wrangler.toml bindings whose class is SQLite-backed, read from the file the deploy uses. */
function liaisonsSqlite(): string[] {
  const toml = readFileSync('wrangler.toml', 'utf8').replace(/#.*$/gm, '');
  const classes = new Set([...toml.matchAll(/new_sqlite_classes\s*=\s*\[([^\]]*)\]/g)].flatMap((m) => [...m[1]!.matchAll(/"([^"]+)"/g)].map((c) => c[1]!)));
  const liaisons = [...toml.matchAll(/\[\[durable_objects\.bindings\]\]\s*name\s*=\s*"([^"]+)"\s*class_name\s*=\s*"([^"]+)"/g)].map((m) => ({ nom: m[1]!, classe: m[2]! }));
  expect(classes.size, 'wrangler.toml names its SQLite classes').toBeGreaterThan(0);
  expect(liaisons.length, 'wrangler.toml binds its objects').toBeGreaterThan(0);
  for (const c of classes) expect(liaisons.some((l) => l.classe === c), `${c} is bound`).toBe(true);
  return liaisons.filter((l) => classes.has(l.classe)).map((l) => l.nom).sort();
}

let m: Miniflare;
let avant: Reponse[];
beforeAll(async () => {
  m = boot({
    RESTAURATION_CLE: CLE,
    SERA_OPS_SECRET: OPS,
    SERA_RIDER_VERIFY_SECRET: VERIFY,
    SERA_COURSE_LIVREE_SECRET: LIVREE,
    SERA_INTAKE_SECRET: INTAKE,
  });
  expect((await appel(m, 'POST', '/ops/riders', OPS, { riderId: RIDER, displayName: `Rider ${RIDER}`, phoneAlias: `alias-${RIDER}`, certified: true })).status).toBe(200);
  expect((await appel(m, 'POST', '/ops/rider-code/mint', OPS, { riderId: RIDER })).status).toBe(200);
  avant = await livre(m);
  expect(avant.map((r) => r.status)).toEqual([200, 200]);
  expect(JSON.stringify(avant[0]!.json)).toContain(RIDER);
}, 60_000);

describe('the key — one value, for one run; unset, it opens nothing', () => {
  it('set: no header, another value, an empty value and the ops key all get the one 401 — and the book is as it was', async () => {
    const vu = await compte(m);
    for (const cle of [null, 'test-autre-valeur-restauration', '', OPS]) {
      for (const body of [{ classe: 'LOGISTICS', nom: LIVRE, action: 'regarder' }, { classe: 'LOGISTICS', nom: LIVRE, action: 'redemarrer' }]) {
        const res = await porte(m, cle, body);
        expect(res.status, String(cle)).toBe(401);
        expect(res.json).toEqual(REFUS);
      }
    }
    expect(await livre(m)).toEqual(avant);
    // No refused call looked inside the book: only the look that reads the count moved it.
    expect(await compte(m)).toBe(vu + 1);
  }, 60_000);

  it.each([
    { label: 'unset', bindings: {} as Record<string, string> },
    { label: 'empty', bindings: { RESTAURATION_CLE: '' } as Record<string, string> },
  ])('$label: every value, even empty, gets the one 401 — closed, never open', async ({ bindings }) => {
    const ferme = boot({ ...bindings, SERA_OPS_SECRET: OPS });
    for (const cle of [CLE, '', null]) {
      const res = await porte(ferme, cle, { classe: 'LOGISTICS', nom: LIVRE, action: 'regarder' });
      expect(res.status, String(cle)).toBe(401);
      expect(res.json).toEqual(REFUS);
    }
  }, 60_000);

  it('one key, no twin: a RESTAURATION_CLE_NEXT left on the Worker opens nothing', async () => {
    const jumeau = 'test-jumeau-restauration';
    const w = boot({ RESTAURATION_CLE: CLE, RESTAURATION_CLE_NEXT: jumeau, SERA_OPS_SECRET: OPS });
    const refuse = await porte(w, jumeau, { classe: 'LOGISTICS', nom: LIVRE, action: 'regarder' });
    expect(refuse.status).toBe(401);
    expect(refuse.json).toEqual(REFUS);
    expect(await porte(w, CLE, { classe: 'LOGISTICS', nom: LIVRE, action: 'regarder' })).toEqual({ status: 200, json: { ok: true, maintenant: ZERO, empreinte: empreinte('LOGISTICS', LIVRE) } });
  }, 60_000);

  it('only POST: a GET with the key is not the door', async () => {
    expect(await appel(m, 'GET', '/ops/restauration', CLE)).toEqual({ status: 404, json: INTROUVABLE });
  }, 60_000);
});

describe('every field is checked before any object is touched', () => {
  let vu = 0;
  beforeAll(async () => {
    vu = await compte(m);
  }, 60_000);
  const base = { classe: 'LOGISTICS', nom: LIVRE, action: 'regarder' };
  const invalide = (champ: string): Json => ({ ok: false, raison: 'champ_invalide', champ });
  const CORPS = { ok: false, raison: 'corps_invalide' };
  const maintenant = Date.now();
  const iso = (ms: number): string => new Date(ms).toISOString();
  const CAS: { label: string; body: unknown; attendu: Json }[] = [
    { label: 'not JSON', body: 'pas du json', attendu: CORPS },
    { label: 'an array', body: '[]', attendu: CORPS },
    { label: 'null', body: 'null', attendu: CORPS },
    { label: 'a string', body: '"LOGISTICS"', attendu: CORPS },
    { label: 'no body', body: '', attendu: CORPS },
    { label: 'classe missing', body: { nom: LIVRE, action: 'regarder' }, attendu: invalide('classe') },
    { label: 'classe of the other Worker', body: { ...base, classe: 'CUSTODY' }, attendu: invalide('classe') },
    { label: 'classe PACKAGE_CLAIM', body: { ...base, classe: 'PACKAGE_CLAIM' }, attendu: invalide('classe') },
    { label: 'classe unknown', body: { ...base, classe: 'INCONNU' }, attendu: invalide('classe') },
    { label: 'classe naming a key, not an object', body: { ...base, classe: 'SERA_OPS_SECRET' }, attendu: invalide('classe') },
    { label: 'classe naming a service binding', body: { ...base, classe: 'MEDIA_AUDIO' }, attendu: invalide('classe') },
    { label: 'classe lower case', body: { ...base, classe: 'logistics' }, attendu: invalide('classe') },
    { label: 'classe a number', body: { ...base, classe: 42 }, attendu: invalide('classe') },
    { label: 'nom missing', body: { classe: 'LOGISTICS', action: 'regarder' }, attendu: invalide('nom') },
    { label: 'nom empty', body: { ...base, nom: '' }, attendu: invalide('nom') },
    { label: 'nom of 201 characters', body: { ...base, nom: 'n'.repeat(201) }, attendu: invalide('nom') },
    { label: 'nom a number', body: { ...base, nom: 7 }, attendu: invalide('nom') },
    { label: 'action missing', body: { classe: 'LOGISTICS', nom: LIVRE }, attendu: invalide('action') },
    { label: 'action unknown', body: { ...base, action: 'effacer' }, attendu: invalide('action') },
    { label: 'action upper case', body: { ...base, action: 'REGARDER' }, attendu: invalide('action') },
    { label: 'instant with restaurer', body: { ...base, action: 'restaurer', marque: MARQUE, instant: iso(maintenant - JOUR) }, attendu: invalide('instant') },
    { label: 'instant with redemarrer', body: { ...base, action: 'redemarrer', instant: iso(maintenant - JOUR) }, attendu: invalide('instant') },
    { label: 'instant not a date', body: { ...base, instant: 'hier' }, attendu: invalide('instant') },
    { label: 'instant an impossible hour', body: { ...base, instant: '2026-11-28T25:00:00Z' }, attendu: invalide('instant') },
    { label: 'instant on a day that does not exist (30 February)', body: { ...base, instant: '2026-02-30T10:00:00Z' }, attendu: invalide('instant') },
    // Inside the 30 days: a lenient parse reads « yesterday at 24:00 » as today's midnight, a moment nobody typed.
    { label: 'instant yesterday at 24:00, written as no real clock shows it', body: { ...base, instant: `${iso(maintenant - JOUR).slice(0, 10)}T24:00:00Z` }, attendu: invalide('instant') },
    { label: 'instant empty', body: { ...base, instant: '' }, attendu: invalide('instant') },
    { label: 'instant null', body: { ...base, instant: null }, attendu: invalide('instant') },
    { label: 'instant a number', body: { ...base, instant: maintenant }, attendu: invalide('instant') },
    { label: 'instant two minutes ahead', body: { ...base, instant: iso(maintenant + 120_000) }, attendu: invalide('instant') },
    { label: 'instant 30 days and an hour ago', body: { ...base, instant: iso(maintenant - 30 * JOUR - 3_600_000) }, attendu: invalide('instant') },
    { label: 'marque missing with restaurer', body: { ...base, action: 'restaurer' }, attendu: invalide('marque') },
    { label: 'marque malformed', body: { ...base, action: 'restaurer', marque: 'abc' }, attendu: invalide('marque') },
    { label: 'marque upper case', body: { ...base, action: 'restaurer', marque: MARQUE.toUpperCase() }, attendu: invalide('marque') },
    { label: 'marque a number', body: { ...base, action: 'restaurer', marque: 7 }, attendu: invalide('marque') },
    { label: 'marque with regarder', body: { ...base, marque: MARQUE }, attendu: invalide('marque') },
    { label: 'marque with redemarrer', body: { ...base, action: 'redemarrer', marque: MARQUE }, attendu: invalide('marque') },
    { label: 'a field not in the list', body: { ...base, force: true }, attendu: { ok: false, raison: 'champ_inconnu', champ: 'force' } },
    { label: 'a rider id field', body: { ...base, action: 'redemarrer', riderId: RIDER }, attendu: { ok: false, raison: 'champ_inconnu', champ: 'riderId' } },
  ];

  it.each(CAS)('$label → 400', async ({ body, attendu }) => {
    expect(await porte(m, CLE, body)).toEqual({ status: 400, json: attendu });
  }, 60_000);

  it('a name of exactly 200 characters is a name', async () => {
    expect(await porte(m, CLE, { ...base, nom: 'n'.repeat(200) })).toEqual({ status: 200, json: { ok: true, maintenant: ZERO, empreinte: empreinte('LOGISTICS', 'n'.repeat(200)) } });
  }, 60_000);

  it('none of the refused bodies reached the book: it is as it was (asked of its own reads)', async () => {
    expect(await livre(m)).toEqual(avant);
    // And none looked inside it: since the block began, only the look that reads the count.
    expect(await compte(m)).toBe(vu + 1);
  }, 60_000);
});

describe('the door reaches the real object and its real storage API (call sites, not guards)', () => {
  it("regarder with no moment → 200 and miniflare's zero bookmark, for every class the door lists", async () => {
    const { CLASSES_RESTAURATION } = (await import('../worker/restauration.js')) as { CLASSES_RESTAURATION: readonly string[] };
    expect(CLASSES_RESTAURATION.length).toBeGreaterThan(0);
    for (const classe of CLASSES_RESTAURATION) {
      // A name never looked at: the book has been looked at by every count before this.
      expect(await porte(m, CLE, { classe, nom: `${LIVRE}-neuf`, action: 'regarder' }), classe).toEqual({ status: 200, json: { ok: true, maintenant: ZERO, empreinte: empreinte(classe, `${LIVRE}-neuf`) } });
    }
  }, 60_000);

  it.each([
    { label: '29 days ago', decalage: -29 * JOUR },
    { label: 'a minute ago', decalage: -60_000 },
    { label: 'thirty seconds ahead', decalage: 30_000 },
  ])('regarder at a moment $label → 501: miniflare refuses, and the door says so', async ({ decalage }) => {
    const instant = new Date(Date.now() + decalage).toISOString();
    expect(await porte(m, CLE, { classe: 'LOGISTICS', nom: LIVRE, action: 'regarder', instant })).toEqual({ status: 501, json: INDISPONIBLE });
  }, 60_000);

  it('restaurer → 501, never a made-up bookmark, never 200', async () => {
    expect(await porte(m, CLE, { classe: 'LOGISTICS', nom: LIVRE, action: 'restaurer', marque: MARQUE })).toEqual({ status: 501, json: INDISPONIBLE });
    expect(await livre(m)).toEqual(avant);
  }, 60_000);

  it('redemarrer → 202, and the book is still there afterwards — asked of its own reads', async () => {
    const vu = await compte(m);
    expect(await porte(m, CLE, { classe: 'LOGISTICS', nom: LIVRE, action: 'redemarrer' })).toEqual({ status: 202, json: { ok: true, redemarre: true, empreinte: empreinte('LOGISTICS', LIVRE) } });
    expect(await livre(m)).toEqual(avant);
    // The object started again and answers its door. Every inside look moves miniflare's bookmark by one and the
    // restart does not move it, so the first look after the restart reads exactly the next value.
    expect(await porte(m, CLE, { classe: 'LOGISTICS', nom: LIVRE, action: 'regarder' })).toEqual({ status: 200, json: { ok: true, maintenant: marque(vu + 1), empreinte: empreinte('LOGISTICS', LIVRE) } });
  }, 60_000);

  it('under the prefix the object answers only POST and only the three acts — never its own routes, and saves nothing', async () => {
    const ns = await m.getDurableObjectNamespace('LOGISTICS');
    const stub = ns.get(ns.idFromName(LIVRE));
    for (const [method, action] of [['GET', 'regarder'], ['POST', 'effacer'], ['POST', '']] as const) {
      const res = await lire(await stub.fetch(`https://logistics/__restauration/${action}`, {
        method,
        ...(method === 'POST' ? { headers: { 'Content-Type': 'application/json' }, body: '{}' } : {}),
      }));
      expect(res, `${method} ${action}`).toEqual({ status: 404, json: { ok: false, raison: 'introuvable' } });
    }
    expect(await livre(m)).toEqual(avant);
  }, 60_000);
});

describe('no other road reaches the object side — every path holding /__restauration/ is answered 404 before any key is asked', () => {
  let vu = 0;
  beforeAll(async () => {
    vu = await compte(m);
  }, 60_000);
  const restaurer = { marque: MARQUE };
  const PROBES: { label: string; method: string; path: string; cle: string | null; body?: unknown }[] = [
    { label: 'bare, no key', method: 'POST', path: '/__restauration/regarder', cle: null, body: {} },
    { label: 'bare restaurer, the door key', method: 'POST', path: '/__restauration/restaurer', cle: CLE, body: restaurer },
    { label: 'bare, a preflight', method: 'OPTIONS', path: '/__restauration/regarder', cle: null },
    { label: 'ops door, its key, restaurer', method: 'POST', path: '/ops/__restauration/restaurer', cle: OPS, body: restaurer },
    { label: 'ops door, no key', method: 'POST', path: '/ops/__restauration/restaurer', cle: null, body: restaurer },
    { label: 'ops door, a preflight', method: 'OPTIONS', path: '/ops/__restauration/regarder', cle: null },
    { label: 'ops door, the restauration key', method: 'POST', path: '/ops/__restauration/regarder', cle: CLE, body: {} },
    { label: 'under the door itself', method: 'POST', path: '/ops/restauration/__restauration/regarder', cle: CLE, body: {} },
    { label: 'verify door, its key', method: 'POST', path: '/verify/__restauration/regarder', cle: VERIFY, body: {} },
    { label: 'verify door, no key', method: 'POST', path: '/verify/__restauration/regarder', cle: null, body: {} },
    { label: 'produce door, its key', method: 'POST', path: '/produce/__restauration/restaurer', cle: LIVREE, body: restaurer },
    { label: 'produce door, no key', method: 'POST', path: '/produce/__restauration/restaurer', cle: null, body: restaurer },
    { label: 'intake door, its key', method: 'POST', path: '/intake/__restauration/regarder', cle: INTAKE, body: {} },
    { label: 'intake door, no key', method: 'POST', path: '/intake/__restauration/regarder', cle: null, body: {} },
    { label: 'rider door, no code', method: 'POST', path: '/rider/__restauration/regarder', cle: null, body: {} },
    { label: 'rider door, a code', method: 'POST', path: '/rider/__restauration/redemarrer', cle: 'SR-AAAA-BBBB-CCCC', body: {} },
    { label: 'dot segment, no key', method: 'POST', path: '/ops/x/../__restauration/regarder', cle: null, body: {} },
    { label: 'dot segment on the rider door', method: 'POST', path: '/rider/./__restauration/regarder', cle: null, body: {} },
    { label: 'encoded dot segment, no key', method: 'POST', path: '/ops/%2e%2e/rider/__restauration/regarder', cle: null, body: {} },
    { label: 'encoded underscores, no key', method: 'POST', path: '/ops/%5F%5Frestauration/regarder', cle: null, body: {} },
    { label: 'encoded underscores lower case on the rider door', method: 'POST', path: '/rider/%5f%5frestauration/regarder', cle: null, body: {} },
    { label: 'encoded slash, ops key', method: 'POST', path: '/ops/__restauration%2Frestaurer', cle: OPS, body: restaurer },
    { label: 'encoded slash, no key', method: 'POST', path: '/ops/__restauration%2Fregarder', cle: null, body: {} },
  ];

  it.each(PROBES)('$label → 404', async ({ method, path, cle, body }) => {
    expect(await appel(m, method, path, cle, body)).toEqual({ status: 404, json: INTROUVABLE });
  }, 60_000);

  it('the ops key still opens its own door, and the book is as it was (asked of its own reads)', async () => {
    expect(await livre(m)).toEqual(avant);
    // And no probe looked inside it: since the block began, only the look that reads the count.
    expect(await compte(m)).toBe(vu + 1);
  }, 60_000);
});

describe("the door's list is exactly the stored classes", () => {
  it('door list = the SQLite-backed bindings in wrangler.toml', async () => {
    const { CLASSES_RESTAURATION } = (await import('../worker/restauration.js')) as { CLASSES_RESTAURATION: readonly string[] };
    expect([...CLASSES_RESTAURATION].sort()).toEqual(liaisonsSqlite());
    expect([...CLASSES_RESTAURATION]).toEqual(['LOGISTICS']);
  });
});

describe('the log names the route, the class, the act, the fingerprint and the status — never the name, never the key', () => {
  // A name nobody else writes, so any line carrying it can only be the door's.
  const NOM = 'nom-sentinelle-restauration-7c2e';
  const journal: string[] = [];
  let j: Miniflare;
  beforeAll(() => {
    j = boot({ RESTAURATION_CLE: CLE }, journal);
  });

  const lignes = (): Json[] =>
    journal
      .map((t) => {
        try {
          return JSON.parse(t) as Json;
        } catch {
          return {};
        }
      })
      .filter((l) => l['msg'] === 'request');
  async function ligneDe(cid: string): Promise<Json[]> {
    const fin = Date.now() + 8_000;
    while (!lignes().some((l) => l['correlation_id'] === cid) && Date.now() < fin) await new Promise((r) => setTimeout(r, 25));
    await new Promise((r) => setTimeout(r, 250));
    return lignes().filter((l) => l['correlation_id'] === cid);
  }
  const ligne = (cid: string, level: string, status: number, extra: Json = {}): Json => ({
    ts: expect.any(String),
    level,
    correlation_id: cid,
    service: SERVICE,
    msg: 'request',
    route: '/ops/restauration',
    method: 'POST',
    status,
    durationMs: expect.any(Number),
    ...extra,
  });

  it('one line per call: the act, its class and the fingerprint once the body is good, nothing a refused caller chose', async () => {
    const appels: [string, string | null, Json, number, string, Json][] = [
      ['corr-rsl-regarder', CLE, { classe: 'LOGISTICS', nom: NOM, action: 'regarder' }, 200, 'info', { classe: 'LOGISTICS', action: 'regarder', empreinte: empreinte('LOGISTICS', NOM) }],
      ['corr-rsl-restaurer', CLE, { classe: 'LOGISTICS', nom: NOM, action: 'restaurer', marque: MARQUE }, 501, 'error', { classe: 'LOGISTICS', action: 'restaurer', empreinte: empreinte('LOGISTICS', NOM) }],
      ['corr-rsl-redemarrer', CLE, { classe: 'LOGISTICS', nom: NOM, action: 'redemarrer' }, 202, 'info', { classe: 'LOGISTICS', action: 'redemarrer', empreinte: empreinte('LOGISTICS', NOM) }],
      ['corr-rsl-refuse', CLE, { classe: 'CUSTODY', nom: NOM, action: 'regarder' }, 400, 'info', {}],
      ['corr-rsl-cle', 'test-autre-valeur-restauration', { classe: 'LOGISTICS', nom: NOM, action: 'regarder' }, 401, 'warn', {}],
    ];
    for (const [cid, cle, body, status] of appels) expect((await porte(j, cle, body, cid)).status, cid).toBe(status);
    for (const [cid, , , status, level, extra] of appels) expect(await ligneDe(cid), cid).toEqual([ligne(cid, level, status, extra)]);
    for (const brut of journal) {
      expect(brut.includes(NOM), brut).toBe(false);
      expect(brut.includes(CLE), brut).toBe(false);
    }
  }, 60_000);
});
