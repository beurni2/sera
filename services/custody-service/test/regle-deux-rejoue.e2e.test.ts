import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deserialize } from 'node:v8';
import { Miniflare } from 'miniflare';
import { afterAll, describe, expect, it } from 'vitest';
import { DOOR, aLaPorte, accord, delai, paye, porte, refus, remise, retourOuvert, type Porte } from './porte-banc';

/**
 * ═══ RULE 3 IS WRITTEN ON EVERY DOOR ACT, AND RULE 2 FILES STILL REPLAY ═══
 *
 * The door rule an act is judged by is stored with the act, and the custody
 * object replays its whole log on every wake. The release before this one
 * taught the object to READ rule 3 (the provider's own payment time; her yes
 * inside card B) while it still wrote rule 2; this release writes rule 3 on
 * every door act. A reader ships before its writer, so the release before
 * this one opens every file this one writes, and a file written under rule 2
 * replays here exactly.
 *
 *   1. Files release 6642ea3 wrote under rule 2 — recorded by its own bundle
 *      (`enregistre-regle-deux.ts`; each fixture's header says the commit,
 *      the date and the steps) and never edited (a hash over the rows is
 *      pinned) — wake on this release to the very ledger and events they
 *      built, every stored row still there as written. Each is a road rule 3
 *      judges differently: her yes after her refusal, a payment after the
 *      window's end, a payment before her accord, and acts sent again.
 *   2. Every door act this release logs carries rule 3: in the source, and in
 *      the rows the object stores.
 *   3. A door act marked 3 is read as rule 3, never as rule 1: a file this
 *      release wrote wakes to the ledger it built; the same file with each
 *      mark set to 1 in the mark's own bytes, and the head's log hash folded
 *      again over it (the fold certified first against the head the object
 *      wrote), is the control that the mark decides how it replays.
 */

const SCRIPT = 'dist-worker/worker.mjs';
/** The release before this one, its lock, and its custody bundle as built from a clean checkout of it. */
const BASE = '6642ea3dc4b524b87022a151d81311347b10968d';
const LOCK_BASE = 'bef53202cecef9c03b9936ebbbfe6f53b32249bab0ba4aa6ccdc7d9a9f981783';
const BUNDLE_CUSTODY_BASE = '43bbc23339d7446bce75d24c01001590809d04bada484a88cf0f17e55a4394b9';
// porte-banc.ts's test values: the fixtures were stored under them.
const OPS = 'test-ops-secret-porte-banc';
const PRODUCE_KEY = 'test-produce-secret-porte-banc';
const SHOP_ARM_KEY = 'test-shop-arm-secret-porte-banc';
const VERIFY_KEY = 'test-rider-verify-secret-porte-banc';
const RIDER = 'rider-porte-banc-1';
const RIDER_CODE = 'SR-PORTE-BANC-PERSONAL-1';

type Json = Record<string, unknown>;
type Answer = { status: number; json: Json };
type Row = [string, string];
type Fixture = { header: Json; orderId: string; answers: Record<string, Answer>; ledger: Json; events: unknown; rows: Row[]; rowsSha256: string };

const dirs: string[] = [];
const ouverts: { fermer: () => Promise<void> }[] = [];
afterAll(async () => {
  await Promise.all(ouverts.map((o) => o.fermer().catch(() => undefined)));
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function boot(dir: string): Miniflare {
  return new Miniflare({
    modules: true,
    scriptPath: SCRIPT,
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: dir,
    serviceBindings: {
      LOGISTICS: async (request: Request) => {
        if (new URL(request.url).pathname !== '/verify/rider-code') return Response.json({ ok: true });
        if (request.headers.get('Authorization') !== `Bearer ${VERIFY_KEY}`) return Response.json({ error: 'unauthorized' }, { status: 401 });
        const body = (await request.json().catch(() => null)) as Json | null;
        if (String(body?.['code'] ?? '') !== RIDER_CODE) return Response.json({ error: 'unauthorized' }, { status: 401 });
        return Response.json(body?.['orderId'] === undefined ? { ok: true, riderId: RIDER } : { ok: true, riderId: RIDER, courseAcceptee: true });
      },
    },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: OPS,
      SERA_RIDER_VERIFY_SECRET: VERIFY_KEY,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SHOP_ARM_SECRET: SHOP_ARM_KEY,
      SERA_COURSE_LIVREE_SECRET: 'test-livree-porte-banc',
    },
  });
}

async function call(mf: Miniflare, method: string, path: string, auth: string, body?: unknown): Promise<Answer> {
  const res = await mf.dispatchFetch(`http://custody${path}`, {
    method,
    headers: { Authorization: `Bearer ${auth}`, 'Content-Type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

function sqliteFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (n.endsWith('.sqlite') && n !== 'metadata.sqlite') out.push(p);
    }
  };
  walk(dir);
  return out;
}

/** The one store of `dir` carrying an order's chain, and its rows as stored (base64). */
function leDossier(dir: string): { file: string; rows: Row[] } {
  const found = sqliteFiles(dir).flatMap((file) => {
    const db = new DatabaseSync(file, { readOnly: true, timeout: 2_000 });
    try {
      const all = db.prepare('SELECT key, value FROM _cf_KV ORDER BY key').all() as unknown as { key: Uint8Array | string; value: Uint8Array }[];
      const rows = all.map((x) => [Buffer.from(x.key as never).toString('base64'), Buffer.from(x.value).toString('base64')] as Row);
      return rows.some(([k]) => Buffer.from(k, 'base64').toString() === 'custody:chain:v1') ? [{ file, rows }] : [];
    } finally {
      db.close();
    }
  });
  expect(found).toHaveLength(1);
  return found[0]!;
}

/** Every row of the file replaced by the fixture's, keys in the storage class the table already uses. */
function remettre(file: string, rows: Row[]): void {
  const db = new DatabaseSync(file);
  try {
    const present = db.prepare('SELECT key FROM _cf_KV LIMIT 1').get() as { key: Uint8Array | string };
    const asText = typeof present.key === 'string';
    db.prepare('DELETE FROM _cf_KV').run();
    const insert = db.prepare('INSERT INTO _cf_KV (key, value) VALUES (?, ?)');
    for (const [k, v] of rows) {
      const key = Buffer.from(k, 'base64');
      insert.run(asText ? key.toString() : new Uint8Array(key), new Uint8Array(Buffer.from(v, 'base64')));
    }
    expect((db.prepare('SELECT count(*) AS n FROM _cf_KV').get() as { n: number }).n).toBe(rows.length);
  } finally {
    db.close();
  }
}

const fixture = (scenario: string): Fixture =>
  JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', `regle-deux-${scenario}.json`), 'utf8')) as Fixture;

/** A fresh object opened under the same order, its rows replaced by the recorded ones, then woken. */
async function reveille(f: Pick<Fixture, 'orderId' | 'rows'>): Promise<{ mf: Miniflare; dir: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'custody-regle-deux-'));
  dirs.push(dir);
  const first = boot(dir);
  const O = f.orderId;
  expect((await call(first, 'POST', '/produce/order/open', PRODUCE_KEY, {
    orderId: O, taskId: `task-${O}`, packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: 'supplier-porte-banc', paymentMode: DOOR,
  })).status).toBe(200);
  await first.dispose();
  remettre(leDossier(dir).file, f.rows);
  const mf = boot(dir);
  ouverts.push({ fermer: () => mf.dispose() });
  return { mf, dir };
}

type Evenement = { name: string; payload: Json };
const garde = (e: Evenement): boolean => e.name === 'reconciliation.alert.v1' && e.payload['scenario'] === 'door_paid_but_course_refused';
const memes = (events: Evenement[]): Evenement[] => events;

const CAS: [string, string, (a: Record<string, Answer>) => void, (events: Evenement[]) => Evenement[]][] = [
  ['oui-apres-son-refus', '6d36e60e32e60a74c3cce24898355b56084c5059fa96a5b8f7a895bdd6ad8602', (a) => {
    expect(a['absence']!.json).toMatchObject({ ok: true, kind: 'window_opened' });
    expect(a['oui'], 'under rule 2 her yes after her refusal was refused').toEqual({ status: 409, json: { ok: false, reason: 'inspection_already_refused_buyer_risk' } });
  }, memes],
  ['paye-apres-la-fin', '73f301f0b1b603aed647815b211a1390707df40aa86ae7140d554468ac5bbfb7', (a) => {
    expect(a['fin']!.json).toMatchObject({ ok: true, kind: 'window_expired' });
    expect(a['paiement'], 'under rule 2 a payment after the window\'s end was refused').toEqual({ status: 409, json: { ok: false, reason: 'door_signal_course_settled' } });
    expect(a['retour']).toEqual({ status: 200, json: { ok: true, kind: 'return_opened' } });
  }, (events) => {
    // The one difference, by design: the founder's « paid, but sent home »
    // alert now says what the window's end decided — the fee is kept — where
    // the release before said it only once the return was opened. The alert
    // it SENT is not rewritten (its stored row is checked below, as written).
    expect(events.filter(garde).map((e) => e.payload['fee_retained']), 'that release said « not kept »').toEqual([false]);
    return events.map((e) => (garde(e) ? { ...e, payload: { ...e.payload, fee_retained: true } } : e));
  }],
  ['paiement-avant-accord', '81b375449c2f9369e1d5b6cec2711e3375e810e744153f639108b7a19e4a6d88', (a) => {
    expect(a['paiement1']).toEqual({ status: 409, json: { ok: false, reason: 'door_signal_not_awaited' } });
    expect(a['paiement2']).toEqual({ status: 409, json: { ok: false, reason: 'door_signal_not_awaited' } });
    expect(a['code'], 'under rule 2 her payment before her accord was not counted').toEqual({ status: 409, json: { ok: false, reason: 'door_payment_not_confirmed' } });
  }, memes],
  ['refus-redits', 'd04c19f5e55bfb2c6021031d9f97020f132df9ae64092b8d16ad8f57c32a2586', (a) => {
    expect(a['preuveEncore']).toEqual({ status: 409, json: { ok: false, reason: 'evidence_already_submitted' } });
    expect(a['codeEncore']).toEqual({ status: 200, json: { ok: true, status: 'deja_livree' } });
  }, memes],
];

/**
 * Where every recorded file came from, as a person can check it again: the
 * commit as git reports it in the checkout the recorder ran on, that checkout
 * installed from its own lock, and the custody bundle built there — the hash
 * an independent build of that commit gives.
 */
describe('each file release 6642ea3 wrote says where it came from, as git and the build report it', () => {
  const fichiers = readdirSync(join(import.meta.dirname, 'fixtures')).filter((n) => /^regle-deux-.*\.json$/.test(n)).sort();
  it('every recorded file is listed', () => {
    expect(fichiers.length).toBeGreaterThanOrEqual(CAS.length);
  });
  for (const nom of fichiers) {
    it(nom, () => {
      const h = (JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', nom), 'utf8')) as Fixture).header;
      expect(h['base']).toBe(BASE);
      expect(h['commit'], 'the commit, as git reports it').toBe(BASE);
      expect(h['commitVerifiedBy']).toBe('git rev-parse HEAD in the checkout');
      expect(h['installed'], 'installed from its own lock').toMatchObject({ lockfileSha256: LOCK_BASE, installedLockfileSha256: LOCK_BASE });
      expect(String((h['installed'] as Json)['how'])).toContain('--frozen-lockfile');
      expect(h['bundleSha256'], 'the custody bundle built from that checkout').toBe(BUNDLE_CUSTODY_BASE);
    });
  }
});

describe('a custody file release 6642ea3 wrote under rule 2 replays here to the ledger it built', () => {
  for (const [scenario, empreinte, reponses, evenements] of CAS) {
    it(`${scenario}: the same ledger and the events it built, every stored row still there as written`, async () => {
      const f = fixture(scenario);
      expect(createHash('sha256').update(JSON.stringify(f.rows)).digest('hex'), 'the rows as the base release wrote them').toBe(empreinte);
      expect(f.header['base']).toBe('6642ea3dc4b524b87022a151d81311347b10968d');
      reponses(f.answers);

      const { mf, dir } = await reveille(f);
      const O = f.orderId;
      expect((await call(mf, 'GET', `/ops/ledger/verify?orderId=${O}`, OPS)).json).toEqual({ ok: true, valid: true, headMatches: true });
      expect((await call(mf, 'GET', `/ops/ledger?orderId=${O}`, OPS)).json).toEqual(f.ledger);
      expect((await call(mf, 'GET', `/ops/events?orderId=${O}`, OPS)).json['events']).toEqual(evenements(f.events as Evenement[]));
      // Nothing old is rewritten or dropped on the way. A send resting for want
      // of its key is woken on every wake, by the release before as by this one
      // (back to pending, then to rest again once tried): its status alone may
      // read either way, every other field as written.
      const now = new Map(leDossier(dir).rows);
      for (const [k, v] of f.rows) {
        const lu = now.get(k);
        if (lu === v) continue;
        const nom = Buffer.from(k, 'base64').toString();
        expect(lu, nom).toBeDefined();
        const [avant, apres] = [v, lu!].map((x) => deserialize(Buffer.from(x, 'base64')) as Json);
        expect(['pending', 'unsendable_no_config'], nom).toContain(avant!['status']);
        expect(['pending', 'unsendable_no_config'], nom).toContain(apres!['status']);
        expect({ ...apres, status: avant!['status'] }, nom).toEqual(avant);
      }
    }, 60_000);
  }
});

describe('a file release 6642ea3 wrote, her accord on it while her payment was refused « not awaited »', () => {
  it('her same accord, sent again, counts that payment once, and her code then hands the parcel over', async () => {
    const f = fixture('paiement-avant-accord');
    expect(createHash('sha256').update(JSON.stringify(f.rows)).digest('hex')).toBe('81b375449c2f9369e1d5b6cec2711e3375e810e744153f639108b7a19e4a6d88');
    const { mf } = await reveille(f);
    const O = f.orderId;
    const paiements = async (): Promise<Json[]> =>
      ((await call(mf, 'GET', `/ops/ledger?orderId=${O}`, OPS)).json['entries'] as Json[])
        .filter((e) => (e['payload'] as Json | undefined)?.['result'] === 'door_payment_confirmed');
    expect(await paiements(), 'that release never counted it').toEqual([]);

    // The phone's outbox delivers the same accord again: its recorded answer, and the payment it was owed.
    expect((await accord(mf, O)).json).toMatchObject({ ...f.answers['oui']!.json, duplicate: true });
    expect(await paiements(), 'counted once').toHaveLength(1);
    expect((await accord(mf, O)).json).toMatchObject({ ...f.answers['oui']!.json, duplicate: true });
    expect(await paiements(), 'still once').toHaveLength(1);
    expect((await remise(mf, O, 'd-2')).json).toMatchObject({ ok: true, status: 'custody_with_customer' });
    expect((await call(mf, 'GET', `/ops/ledger/verify?orderId=${O}`, OPS)).json).toEqual({ ok: true, valid: true, headMatches: true });
  }, 60_000);
});

describe('a file release 6642ea3 wrote, a payment the provider did not say was funded refused « not awaited » before her accord', () => {
  it('her accord, and the same accord again, never count it: her code is refused and the parcel stays with the rider', async () => {
    const f = fixture('en-attente-avant-accord');
    expect(createHash('sha256').update(JSON.stringify(f.rows)).digest('hex'), 'the rows as the base release wrote them').toBe('0ab2edc15efc475890421231d579a1a32ab54ec7edb8cfe04f5a592c6f3c140c');
    expect(f.answers['paiement']).toEqual({ status: 409, json: { ok: false, reason: 'door_signal_not_awaited' } });
    const { mf, dir } = await reveille(f);
    const O = f.orderId;
    const registre = async (): Promise<Json> => (await call(mf, 'GET', `/ops/ledger?orderId=${O}`, OPS)).json;
    const paiements = async (): Promise<Json[]> =>
      ((await registre())['entries'] as Json[]).filter((e) => (e['payload'] as Json | undefined)?.['result'] === 'door_payment_confirmed');

    expect((await accord(mf, O)).json).toEqual({ ok: true, kind: 'accepted' });
    expect(await paiements(), 'her accord does not count it').toEqual([]);
    // The phone's outbox delivers the same accord again.
    expect((await accord(mf, O)).json).toMatchObject({ ok: true, kind: 'accepted', duplicate: true });
    expect(await paiements(), 'nor does her accord sent again').toEqual([]);
    expect((await remise(mf, O, 'd-1')).json).toEqual({ ok: false, reason: 'door_payment_not_confirmed' });
    expect((await registre())['currentCustodian'], 'the parcel stays with the rider').toBe(`courier:${RIDER}`);
    expect((await call(mf, 'GET', `/ops/ledger/verify?orderId=${O}`, OPS)).json).toEqual({ ok: true, valid: true, headMatches: true });

    await mf.dispose();
    const stockes = actes(dir);
    expect(stockes.filter((c) => String(c['command_id']).startsWith('rejuge-')), 'nothing judged it again').toEqual([]);
    expect(stockes.filter((c) => c['kind'] === 'door_signal').map((c) => c['command_id']), 'only the payment as the base release logged it').toEqual([
      'door-signal-evt-ord-regle2-attente-a1',
    ]);
  }, 60_000);
});

describe('a file release 6642ea3 wrote, her payment uncounted after her accord, then a money window opened here', () => {
  it('the window\'s end is refused by name while her payment waits for her accord: nothing written to the ledger or the log, the parcel stays with the rider', async () => {
    const f = fixture('paiement-avant-accord');
    expect(createHash('sha256').update(JSON.stringify(f.rows)).digest('hex'), 'the rows as the base release wrote them').toBe('81b375449c2f9369e1d5b6cec2711e3375e810e744153f639108b7a19e4a6d88');
    const { mf, dir } = await reveille(f);
    const O = f.orderId;
    // Her accord is on the file, so on this release her money reason opens
    // a window — while the payment that release refused « not awaited »
    // still waits to be counted by her accord.
    expect((await refus(mf, O, 'r-argent', 'insufficient_balance')).json).toMatchObject({ ok: true, kind: 'window_opened' });
    const registre = async (): Promise<Json> => (await call(mf, 'GET', `/ops/ledger?orderId=${O}`, OPS)).json;
    const evenementsDe = async (): Promise<unknown> => (await call(mf, 'GET', `/ops/events?orderId=${O}`, OPS)).json['events'];
    const avant = await registre();
    const evenementsAvant = await evenementsDe();
    expect(avant['currentCustodian']).toBe(`courier:${RIDER}`);

    // The window's end, past its fifteen minutes: refused by name, each time.
    for (const id of ['x-1', 'x-2']) {
      const fin = await delai(mf, O, id);
      expect({ status: fin.status, json: fin.json }, id).toEqual({ status: 409, json: { ok: false, reason: 'door_payment_awaits_accord' } });
    }
    expect(await registre(), 'nothing written to the ledger').toEqual(avant);
    expect(await evenementsDe(), 'nothing raised').toEqual(evenementsAvant);
    expect((await registre())['currentCustodian'], 'the parcel stays with the rider').toBe(`courier:${RIDER}`);
    expect((await call(mf, 'GET', `/ops/ledger/verify?orderId=${O}`, OPS)).json).toEqual({ ok: true, valid: true, headMatches: true });

    await mf.dispose();
    const ecrits = f.rows
      .filter(([k]) => texte(k).startsWith('custody:cmd:'))
      .map(([, v]) => String((deserialize(Buffer.from(v, 'base64')) as { cmd: Json }).cmd['command_id']));
    expect(actes(dir).map((c) => String(c['command_id'])).sort(), 'nothing written to the log but her refusal').toEqual([...ecrits, 'r-argent'].sort());
  }, 60_000);
});

/** Every act the object logged in `dir`, as stored. */
function actes(dir: string): Json[] {
  const out: Json[] = [];
  for (const file of sqliteFiles(dir)) {
    const db = new DatabaseSync(file, { readOnly: true, timeout: 2_000 });
    try {
      for (const r of db.prepare('SELECT key, value FROM _cf_KV').all() as unknown as { key: Uint8Array | string; value: Uint8Array }[]) {
        if (!Buffer.from(r.key as never).toString().startsWith('custody:cmd:')) continue;
        out.push((deserialize(Buffer.from(r.value)) as { cmd: Json }).cmd);
      }
    } finally {
      db.close();
    }
  }
  return out;
}

const DOOR_KINDS = ['delivery_evidence', 'confirm_drop', 'door_inspection', 'door_signal', 'open_return', 'door_refusal', 'door_expire'];

describe('this release writes rule 3 on every door act', () => {
  it('in the source: every mark the object writes is 3, and nothing writes 2', () => {
    const src = readFileSync(join(import.meta.dirname, '..', 'worker', 'custody-do.ts'), 'utf8');
    const marques = [...src.matchAll(/doorRule:\s*([^,\n}]+)/g)].map((m) => m[1]!.trim());
    // One is the replay's own read (`doorRule: _rule`, the mark set aside before contents are compared).
    expect(marques.filter((v) => v.startsWith('_'))).toEqual(['_rule']);
    // Every other is a mark written: the seven door acts, and her payment judged again after her accord.
    expect(marques.filter((v) => !v.startsWith('_'))).toEqual(['3', '3', '3', '3', '3', '3', '3', '3']);
    for (const dossier of ['worker', 'src']) {
      for (const n of readdirSync(join(import.meta.dirname, '..', dossier)).filter((x) => x.endsWith('.ts'))) {
        expect(readFileSync(join(import.meta.dirname, '..', dossier, n), 'utf8'), `${dossier}/${n}`).not.toMatch(/doorRule:\s*2/);
      }
    }
  });

  it('in the stored rows: every door act the object logged — each of the seven kinds, and the payment judged again — carries 3', async () => {
    const portes: Porte[] = [];
    try {
      // A payment before her accord (judged again at her accord), then her code.
      const a = porte('regle-ecrite-a');
      portes.push(a);
      await aLaPorte(a.mf, 'ord-ecrite-a', DOOR);
      expect((await paye(a.mf, 'ord-ecrite-a', 1)).json).toEqual({ ok: false, reason: 'door_signal_not_awaited' });
      expect((await accord(a.mf, 'ord-ecrite-a')).status).toBe(200);
      expect((await remise(a.mf, 'ord-ecrite-a', 'd-1')).json).toMatchObject({ ok: true, status: 'custody_with_customer' });
      // Her refusal, the window's end, the return opened.
      const b = porte('regle-ecrite-b');
      portes.push(b);
      await aLaPorte(b.mf, 'ord-ecrite-b', DOOR);
      expect((await accord(b.mf, 'ord-ecrite-b')).status).toBe(200);
      expect((await refus(b.mf, 'ord-ecrite-b', 'r-1', 'insufficient_balance')).status).toBe(200);
      expect((await delai(b.mf, 'ord-ecrite-b', 'x-1')).status).toBe(200);
      expect((await retourOuvert(b.mf, 'ord-ecrite-b', 'ro-1')).status).toBe(200);
      for (const p of portes) await p.fermer();

      const logges = portes.flatMap((p) => actes(p.dir)).filter((c) => DOOR_KINDS.includes(c['kind'] as string));
      expect([...new Set(logges.map((c) => c['kind']))].sort(), 'each door kind was logged').toEqual([...DOOR_KINDS].sort());
      expect(logges.some((c) => String(c['command_id']).startsWith('rejuge-')), 'the payment judged again was logged').toBe(true);
      expect(logges.filter((c) => c['doorRule'] !== 3).map((c) => `${String(c['kind'])}:${String(c['doorRule'])}`)).toEqual([]);
    } finally {
      for (const p of portes) await p.fermer().catch(() => undefined);
    }
  }, 60_000);
});

const texte = (b64: string): string => Buffer.from(b64, 'base64').toString();

/** The log's running hash as the object folds it (`foldLogHash`): each logged
 *  row, in arrival order, as key-sorted JSON. */
function hashDuJournal(rows: Row[]): string {
  const trie = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(trie)
      : v !== null && typeof v === 'object'
        ? Object.fromEntries(Object.entries(v as Json).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, trie(x)]))
        : v;
  let h = '0'.repeat(64);
  for (const [k, v] of rows) {
    if (!texte(k).startsWith('custody:cmd:')) continue;
    h = createHash('sha256').update(h, 'utf8').update(JSON.stringify(trie(deserialize(Buffer.from(v, 'base64')))), 'utf8').digest('hex');
  }
  return h;
}

/** `octets` with the one occurrence of `de` replaced by `vers`, read back to `attendu`. */
function remplace(octets: Buffer, de: Buffer, vers: Buffer, attendu: unknown, nom: string): Buffer {
  const at = octets.indexOf(de);
  expect(at, nom).toBeGreaterThan(-1);
  expect(octets.indexOf(de, at + 1), nom).toBe(-1);
  const neuf = Buffer.concat([octets.subarray(0, at), vers, octets.subarray(at + de.length)]);
  expect(deserialize(neuf), nom).toEqual(attendu);
  return neuf;
}

/**
 * The file as a writer of `rule` would have stored it: each door act's mark
 * set to `rule` in its own bytes (the key `doorRule`, then the small integer
 * 3), and the head's running log hash folded again over the marked rows, as
 * the object folds it — every other byte of every row as stored.
 */
function marquees(rows: Row[], rule: 1): Row[] {
  const cle = [0x22, 0x08, ...Buffer.from('doorRule')];
  let changees = 0;
  const marques = rows.map(([k, v]): Row => {
    if (!texte(k).startsWith('custody:cmd:')) return [k, v];
    const lu = deserialize(Buffer.from(v, 'base64')) as { cmd: Json; outcome: Json };
    if (lu.cmd['doorRule'] === undefined) return [k, v];
    expect(lu.cmd['doorRule']).toBe(3);
    changees += 1;
    const neuf = remplace(Buffer.from(v, 'base64'), Buffer.from([...cle, 0x49, 0x06]), Buffer.from([...cle, 0x49, rule * 2]), { ...lu, cmd: { ...lu.cmd, doorRule: rule } }, String(lu.cmd['command_id']));
    return [k, neuf.toString('base64')];
  });
  expect(changees).toBeGreaterThan(0);
  return marques.map(([k, v]): Row => {
    if (texte(k) !== 'custody:ledger-head:v1') return [k, v];
    const tete = deserialize(Buffer.from(v, 'base64')) as Json;
    // This copy of the fold is the object's own: it gives the head it wrote.
    expect(hashDuJournal(rows), 'the fold, certified on the file as written').toBe(tete['logHash']);
    const nouveau = hashDuJournal(marques);
    const chaine = (h: string): Buffer => Buffer.concat([Buffer.from([0x22, 0x40]), Buffer.from(h)]);
    return [k, remplace(Buffer.from(v, 'base64'), chaine(tete['logHash'] as string), chaine(nouveau), { ...tete, logHash: nouveau }, 'head').toString('base64')];
  });
}

describe('a door act marked 3 is read as rule 3, never as rule 1', () => {
  it('a file whose door acts carry 3 wakes to the ledger it built; the same file read as rule 1 does not', async () => {
    const O = 'ord-regle-lue';
    const p = porte('regle-lue');
    let rows: Row[] = [];
    let attendu: Json = {};
    try {
      await aLaPorte(p.mf, O, DOOR);
      expect((await accord(p.mf, O)).status).toBe(200);
      expect((await paye(p.mf, O, 1)).status).toBe(200);
      // Her payment counted: a money reason after it is refused by name under
      // rules 2 and 3 — under rule 1 it opened a window.
      expect((await refus(p.mf, O, 'r-1', 'insufficient_balance')).json).toEqual({ ok: false, reason: 'door_already_paid' });
      expect((await remise(p.mf, O, 'd-1')).json).toMatchObject({ ok: true, status: 'custody_with_customer' });
      attendu = (await call(p.mf, 'GET', `/ops/ledger?orderId=${O}`, OPS)).json;
      await p.fermer();
      rows = leDossier(p.dir).rows;
    } finally {
      await p.fermer().catch(() => undefined);
    }

    const trois = await reveille({ orderId: O, rows });
    expect((await call(trois.mf, 'GET', `/ops/ledger/verify?orderId=${O}`, OPS)).json).toEqual({ ok: true, valid: true, headMatches: true });
    expect((await call(trois.mf, 'GET', `/ops/ledger?orderId=${O}`, OPS)).json).toEqual(attendu);

    // Control: the mark decides — the same file read as rule 1 replays to another ledger.
    const un = await reveille({ orderId: O, rows: marquees(rows, 1) });
    expect((await call(un.mf, 'GET', `/ops/ledger/verify?orderId=${O}`, OPS)).json).toMatchObject({ headMatches: false, reason: 'replay_diverged' });
  }, 90_000);
});
