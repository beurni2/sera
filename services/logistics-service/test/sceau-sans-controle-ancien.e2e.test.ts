import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { empreinte, remettre, type AnnulationAncienne, type Ouverts } from './annulation-ancienne';
import {
  ALL_PASS, CUSTODY_OPS, INTAKE, LIVREE_KEY, OPS, PRODUCE_KEY, SUPPLIER, VERIFY, attendre, gardien, livrerArticle, moi, riderCustody, stockes,
  type Banc, type Json,
} from './banc-deux';

/**
 * ═══ A SEAL THE RELEASE BEFORE THIS ONE REFUSED, ON A FILE IT STILL MARKED « WITH THE SELLER » ═══
 *
 * SE-I05 (Sera-Build-Spec.md:37): « Custody begins only after rider pickup
 * verification (objective conformity) AND custody-seal registration. »
 * Founder choice 3: an article of a bag cancelled after « prêt » and before
 * its seal ends « never picked up » (`non_enlevee`), and the rest of the bag
 * goes on.
 *
 * The release before this one refused a seal sent before any check at the
 * stall, yet still wrote the seller as holder on custody's ledger. Those files
 * stay as they are: a ledger is never rewritten. So a cancel on such a file
 * must still read it as an article that never left its stall — no check, no
 * seal, the seller as holder — and end it `non_enlevee`.
 *
 * That state is never written by hand here:
 * `enregistre-sceau-sans-controle-ancien.ts` played the bag on the base
 * release's own bundles and kept every stored row, as the runtime wrote them,
 * in `fixtures/sceau-sans-controle-ancien.json` (its header says the commit,
 * the date, the steps and the bundles' hashes). This test opens fresh objects
 * under the same names, puts those rows back, wakes both Workers of this
 * release on them, and asks the logistics book, the rider's session and
 * custody's ledger for the outcome.
 */

const BASE = '1c370e002e94a5a67a712e853c9ef040f25d8c63';
const LIGNES = '845a103ce82433e3455df8ac7127ac219f1aa7947015c6788e44bb48f28839fa';
const SHOP_ARM_KEY = 'test-shop-arm-key-banc';
const A = 'ord-sceau-ancien-a';
const B = 'ord-sceau-ancien-b';
const R = 'rider-sceau-ancien';
const T2 = '2026-12-03T09:30:00.000Z';
const ICI = import.meta.dirname;
const LOGISTICS_SCRIPT = join(ICI, '..', 'dist-worker', 'worker.mjs');
const CUSTODY_SCRIPT = join(ICI, '..', '..', 'custody-service', 'dist-worker', 'worker.mjs');

const f = JSON.parse(readFileSync(join(ICI, 'fixtures', 'sceau-sans-controle-ancien.json'), 'utf8')) as AnnulationAncienne;

let vivants: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(vivants.map((m) => m.dispose().catch(() => undefined)));
  vivants = [];
});

/** This release's two shipped Workers, wired to each other as banc-deux wires them, on the given stores. */
function paire(dirL: string, dirC: string): Banc {
  const b = { dir: dirL } as { logistics: Miniflare; custody: Miniflare; dir: string };
  b.custody = new Miniflare({
    modules: [{ type: 'ESModule', path: 'custody-worker.mjs', contents: readFileSync(CUSTODY_SCRIPT, 'utf8') }],
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
    durableObjectsPersist: dirC,
    serviceBindings: { LOGISTICS: ((request: Request) => b.logistics.dispatchFetch(request.url, request as never)) as never },
    bindings: {
      SERA_CUSTODY_OPS_SECRET: CUSTODY_OPS,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SHOP_ARM_SECRET: SHOP_ARM_KEY,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
    },
  });
  b.logistics = new Miniflare({
    modules: true,
    scriptPath: LOGISTICS_SCRIPT,
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: dirL,
    serviceBindings: { CUSTODY: ((request: Request) => b.custody.dispatchFetch(request.url, request as never)) as never },
    bindings: {
      SERA_OPS_SECRET: OPS,
      SERA_INTAKE_SECRET: INTAKE,
      SERA_RIDER_VERIFY_SECRET: VERIFY,
      SERA_PRODUCE_SECRET: PRODUCE_KEY,
      SERA_COURSE_LIVREE_SECRET: LIVREE_KEY,
    },
  });
  vivants.push(b.custody, b.logistics);
  return b as unknown as Banc;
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

/**
 * As `ouvrirSousLesMemesNoms` opens them, for a recording of two orders: each
 * custody file opened with its own recorded package (custody names it
 * `pkg-<order>`), since one package claimed by both would be refused. Every
 * row the opening writes is replaced by `remettre`.
 */
async function ouvrir(logistics: Miniflare, dirL: string, custody: Miniflare, dirC: string): Promise<Ouverts> {
  const res = await logistics.dispatchFetch('http://logistics/ops/riders', {
    method: 'POST',
    headers: { Authorization: `Bearer ${OPS}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ riderId: 'ouverture', displayName: 'ouverture', phoneAlias: 'ouverture' }),
  });
  expect(res.status, 'the dispatch object would not open').toBe(200);
  await res.text();
  const lFiles = sqliteFiles(dirL);
  expect(lFiles).toHaveLength(1);
  const out: Ouverts = { logistics: lFiles[0]!, custody: [] };
  for (const o of f.custody) {
    const ns = await custody.getDurableObjectNamespace(o.class);
    const id = ns.idFromName(o.name);
    const [url, headers, body] = o.class === 'CUSTODY'
      ? ['https://custody/order/open', { 'X-Custody-Object': o.name },
        { orderId: o.name, taskId: 'ouverture', packageId: `pkg-${o.name}`, correlationId: 'ouverture', supplierId: 'ouverture' }]
      : ['https://claim/claim', { 'X-Package-Object': o.name }, { packageId: o.name, orderId: o.name.replace(/^pkg-/, ''), at: 'ouverture' }];
    const r = await ns.get(id).fetch(url, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    expect(r.status, `the ${o.class} object ${o.name} would not open: ${await r.clone().text()}`).toBe(200);
    await r.text();
    const file = sqliteFiles(dirC).find((p) => p.endsWith(`${id.toString()}.sqlite`));
    expect(file, `the ${o.class} object ${o.name} was never opened`).toBeDefined();
    out.custody.push({ file: file!, rows: o.rows });
  }
  return out;
}

/** Fresh objects under the recorded names, the recorded rows put back, this release woken on them. */
async function reveille(): Promise<Banc> {
  const dirL = mkdtempSync(join(tmpdir(), 'sceau-ancien-l-'));
  const dirC = mkdtempSync(join(tmpdir(), 'sceau-ancien-c-'));
  const premier = paire(dirL, dirC);
  const ouverts = await ouvrir(premier.logistics, dirL, premier.custody, dirC);
  await premier.logistics.dispose();
  await premier.custody.dispose();
  vivants = [];
  remettre(f, ouverts);
  return paire(dirL, dirC);
}

async function custodyOps(b: Banc, path: string): Promise<Json> {
  const res = await b.custody.dispatchFetch(`http://custody${path}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
  return (await res.json()) as Json;
}
async function intake(b: Banc, path: string, body: unknown): Promise<number> {
  const res = await b.logistics.dispatchFetch(`http://logistics${path}`, {
    method: 'POST', headers: { Authorization: `Bearer ${INTAKE}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  await res.text();
  return res.status;
}
function reglementStocke(b: Banc, assignmentId: string): Record<string, string> {
  const colis = stockes(b.dir, 'snap:colis-courses:v1').get('snap:colis-courses:v1') as Record<string, { reglement: Record<string, string> }> | undefined;
  return colis?.[assignmentId]?.reglement ?? {};
}
async function etats(b: Banc, code: string): Promise<Record<string, unknown>> {
  const a = (await moi(b, code))['assignment'] as Json | null;
  const articles = ((a?.['colis'] as Json | undefined)?.['articles'] ?? []) as Json[];
  return Object.fromEntries(articles.map((x) => [x['orderId'], x['etat']]));
}

describe('a seal the release before this one refused, on a file it marked « with the seller », then cancelled', () => {
  it('the recording is the base release\'s own rows, untouched', () => {
    expect(f.header['base']).toBe(BASE);
    expect(f.header['commit']).toBe(BASE);
    expect(f.header['bundlesSha256']).toEqual({
      logistics: 'fd581632faa56dddd87c932e6be73b83710a13e57efae0bba8a4bbbcf5b42cb0',
      custody: 'd54aa1400e67be87f119dd4d8aabd84b55b289d0c67247e24bfa09a9408616a7',
    });
    expect(f.rowsSha256).toBe(LIGNES);
    expect(empreinte(f), 'a row edited by hand').toBe(LIGNES);
    // What that release answered before the cancel: the seal refused, and still the seller written as holder.
    expect(f.answers['sceau']).toEqual({ status: 409, json: { ok: false, reason: 'verification_not_accepted' } });
    expect((f.answers['custodianB'] as Json)).toMatchObject({ open: true, currentCustodian: `seller:${SUPPLIER}`, pickupVerifiedBy: null, custodyBegun: false });
  });

  it('this release ends it « non_enlevee », no courier ever holds it, and the rest of the bag goes to her door', async () => {
    const b = await reveille();
    const code = f.answers['code'] as string;
    const assignmentId = f.answers['assignmentId'] as string;

    // Woken on the old rows: custody still says what that release wrote.
    const avant = await custodyOps(b, `/ops/ledger?orderId=${B}`);
    expect(avant['currentCustodian']).toBe(`seller:${SUPPLIER}`);
    expect(avant['entries']).toEqual((f.answers['ledgerB'] as Json)['entries']);

    expect(await intake(b, '/intake/funding', { orderId: B, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: T2 })).toBe(200);
    expect(reglementStocke(b, assignmentId), 'the book wrote the ending').toEqual({ [B]: 'non_enlevee' });
    expect(await etats(b, code), 'his session says it stays at the stall').toEqual({ [A]: 'en_cours', [B]: 'non_enlevee' });

    // No courier holds it: the ledger keeps the one old line and gains nothing.
    const apres = await custodyOps(b, `/ops/ledger?orderId=${B}`);
    expect(apres['currentCustodian']).toBe(`seller:${SUPPLIER}`);
    expect(apres['entries']).toEqual((f.answers['ledgerB'] as Json)['entries']);
    expect((await custodyOps(b, `/ops/ledger/verify?orderId=${B}`))['headMatches']).toBe(true);

    // The rest of the bag: A checked, sealed, carried to her door and handed over; the course ends.
    const s = await attendre(async () => (await moi(b, code))['assignment'] as Json | null, (a) => typeof a?.['codeVerification'] === 'string', 'the rider never held his course codes');
    const v = await riderCustody(b, '/rider/verification', code, {
      orderId: A, command_id: 'sa-v-a', presentedPickupCode: s!['codeVerification'], checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: 'ev-sa-v-a',
    });
    expect(v.json['kind'], JSON.stringify(v.json)).toBe('accepted');
    const sceau = await riderCustody(b, '/rider/custody/begin', code, { orderId: A, command_id: 'sa-b-a', custodySealId: s!['codeScelle'], sealPhotoRefs: [] });
    expect(sceau.status, JSON.stringify(sceau.json)).toBe(200);
    expect(await gardien(b, A)).toBe(`courier:${R}`);
    await livrerArticle(b, A, code, sceau.json['chain'] as Json, s!['codeScelle'] as string);
    await attendre(async () => (await moi(b, code))['assignment'], (a) => a === null, 'the course never ended once the kept article was handed over');
    expect(await gardien(b, B), 'B never left its seller').toBe(`seller:${SUPPLIER}`);
  }, 180_000);
});
