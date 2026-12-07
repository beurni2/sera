import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Miniflare } from 'miniflare';

/**
 * ═══ A CANCEL STORED BY THE RELEASE BEFORE THIS ONE, ON A COURSE STILL LIVE ═══
 *
 * This release ends a course before the stall when Shop+ cancels its order;
 * the one before left it live, so « Retirer » met such courses — and will
 * again, on every one that release stored. That state is never written by
 * hand here: `enregistre-annulation-ancienne.ts` played each test's own steps
 * on the base release's bundles and kept every stored row, as the runtime
 * wrote them, in `fixtures/annulation-ancienne-<scenario>.json` (its header
 * says the commit, the date and the steps). A test opens fresh objects under
 * the same names, puts those rows back, and wakes this release on them — the
 * road `custody-service/test/porte-verite-journal.e2e.test.ts` takes.
 */

type Row = [string, string];
type Json = Record<string, unknown>;

export interface AnnulationAncienne {
  header: Json;
  answers: Json;
  logistics: Row[];
  custody: { class: 'CUSTODY' | 'PACKAGE_CLAIM'; name: string; rows: Row[] }[];
  rowsSha256: string;
}

export function annulationAncienne(scenario: string): AnnulationAncienne {
  return JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', `annulation-ancienne-${scenario}.json`), 'utf8')) as AnnulationAncienne;
}

/** Over the rows as committed: the test pins it, so a row edited by hand shows. */
export function empreinte(f: AnnulationAncienne): string {
  return createHash('sha256').update(JSON.stringify({ logistics: f.logistics, custody: f.custody })).digest('hex');
}

function sqliteFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith('.sqlite') && name !== 'metadata.sqlite') out.push(p);
    }
  };
  walk(dir);
  return out;
}

export interface Ouverts {
  logistics: string;
  custody: { file: string; rows: Row[] }[];
}

/**
 * Fresh objects opened under the recorded names: the one dispatch object, and
 * every custody object the recording named. Each is opened by one small write,
 * because an object only read has no row table yet; `remettre` replaces every
 * row that write left. Answers their files; stop both Workers before `remettre`.
 */
export async function ouvrirSousLesMemesNoms(f: AnnulationAncienne, logistics: Miniflare, dirL: string, opsKey: string, custody: Miniflare, dirC: string): Promise<Ouverts> {
  const res = await logistics.dispatchFetch('http://logistics/ops/riders', {
    method: 'POST',
    headers: { Authorization: `Bearer ${opsKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ riderId: 'ouverture', displayName: 'ouverture', phoneAlias: 'ouverture' }),
  });
  if (res.status !== 200) throw new Error(`the dispatch object would not open: ${res.status} ${await res.text()}`);
  await res.text();
  const lFiles = sqliteFiles(dirL);
  if (lFiles.length !== 1) throw new Error(`one dispatch object expected, found ${lFiles.length}`);
  const out: Ouverts = { logistics: lFiles[0]!, custody: [] };
  const commande = f.custody.find((o) => o.class === 'CUSTODY')?.name ?? 'ouverture';
  const colis = f.custody.find((o) => o.class === 'PACKAGE_CLAIM')?.name ?? 'ouverture';
  for (const o of f.custody) {
    const ns = await custody.getDurableObjectNamespace(o.class);
    const id = ns.idFromName(o.name);
    const [url, headers, body] = o.class === 'CUSTODY'
      ? ['https://custody/order/open', { 'X-Custody-Object': o.name },
        { orderId: o.name, taskId: 'ouverture', packageId: colis, correlationId: 'ouverture', supplierId: 'ouverture' }]
      : ['https://claim/claim', { 'X-Package-Object': o.name }, { packageId: o.name, orderId: commande, at: 'ouverture' }];
    const r = await ns.get(id).fetch(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (r.status !== 200) throw new Error(`the ${o.class} object ${o.name} would not open: ${r.status} ${await r.text()}`);
    await r.text();
    const file = sqliteFiles(dirC).find((p) => p.endsWith(`${id.toString()}.sqlite`));
    if (file === undefined) throw new Error(`the ${o.class} object ${o.name} was never opened`);
    out.custody.push({ file, rows: o.rows });
  }
  return out;
}

/** Every row of one opened object replaced by the recorded ones, keys in the storage class the table declares. */
function remettreLignes(file: string, rows: Row[]): void {
  const db = new DatabaseSync(file);
  try {
    const type = (db.prepare("SELECT type FROM pragma_table_info('_cf_KV') WHERE name = 'key'").get() as { type: string }).type.toUpperCase();
    db.prepare('DELETE FROM _cf_KV').run();
    const insert = db.prepare('INSERT INTO _cf_KV (key, value) VALUES (?, ?)');
    for (const [k, v] of rows) {
      const key = Buffer.from(k, 'base64');
      insert.run(type === 'TEXT' ? key.toString('utf8') : new Uint8Array(key), new Uint8Array(Buffer.from(v, 'base64')));
    }
    const n = (db.prepare('SELECT count(*) AS n FROM _cf_KV').get() as { n: number }).n;
    if (n !== rows.length) throw new Error(`${file}: ${n} rows back, ${rows.length} recorded`);
  } finally {
    db.close();
  }
}

/** With both Workers stopped: the recorded rows back in every opened object. */
export function remettre(f: AnnulationAncienne, ouverts: Ouverts): void {
  remettreLignes(ouverts.logistics, f.logistics);
  for (const o of ouverts.custody) remettreLignes(o.file, o.rows);
}
