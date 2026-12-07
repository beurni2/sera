/**
 * ═══ RECORDER — custody files the release before this one wrote under door rule 2 ═══
 *
 * Not a test, and never run by CI: vitest collects `*.test.ts` files only. Run by hand, from anywhere:
 *
 *   node services/custody-service/test/enregistre-regle-deux.ts <checkout> [<commit, if the checkout has no .git>]
 *
 * `<checkout>` is a checkout of the base commit below with its dependencies installed. This recorder
 * bundles its custody Worker with the same esbuild options as its `bundle:worker`, plays each
 * scenario on it through the doors `porte-banc.ts` uses (the same secrets, the same stand-in for
 * logistics' rider-code check), stops it, and writes the order's custody file — every stored row of
 * the one object carrying its chain, as the runtime stored them, never edited — to
 * `test/fixtures/regle-deux-<scenario>.json`, with the answers, the ledger, the events, the steps,
 * the date, the commit as git reports it, how the checkout was installed and the bundle's hash.
 * `regle-deux-rejoue.e2e.test.ts` pins a hash over the
 * rows and wakes this release on them.
 */
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Miniflare } from 'miniflare';

const BASE = '6642ea3dc4b524b87022a151d81311347b10968d';
const RECORDER = 'services/custody-service/test/enregistre-regle-deux.ts';

// porte-banc.ts's test values: a file stored under them is read back under the same.
const OPS = 'test-ops-secret-porte-banc';
const PRODUCE_KEY = 'test-produce-secret-porte-banc';
const SHOP_ARM_KEY = 'test-shop-arm-secret-porte-banc';
const VERIFY_KEY = 'test-rider-verify-secret-porte-banc';
const RIDER = 'rider-porte-banc-1';
const RIDER_CODE = 'SR-PORTE-BANC-PERSONAL-1';
const T = '2026-12-01T09:00:00.000Z';
const DOOR = 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR';
const PREPAID = 'FULL_PREPAY';
const ALL_PASS = { produit_conforme: true, quantite_complete: true, emballage_intact: true };

type Json = Record<string, unknown>;
type Answer = { status: number; json: Json };
type Row = [string, string];

function must(ok: boolean, why: string): asserts ok {
  if (!ok) throw new Error(why);
}

function boot(script: string, dir: string): Miniflare {
  return new Miniflare({
    modules: [{ type: 'ESModule', path: 'custody-worker.mjs', contents: script }],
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

/** The act sent to the object itself, as `objet-custody.ts` sends it: no deployed door reaches the window's end. */
async function objet(mf: Miniflare, path: string, body: Json): Promise<Answer> {
  const orderId = body['orderId'] as string;
  const ns = await mf.getDurableObjectNamespace('CUSTODY');
  const res = await ns.get(ns.idFromName(orderId)).fetch(`https://custody${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Custody-Object': orderId },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

const rider = (mf: Miniflare, path: string, body: Json): Promise<Answer> => call(mf, 'POST', `/rider${path}`, RIDER_CODE, body);
const preuve = (mf: Miniflare, O: string, cmd = `e-${O}`): Promise<Answer> =>
  rider(mf, '/delivery/evidence', { orderId: O, command_id: cmd, bundle: { taskId: `task-${O}`, packageId: `pkg-${O}`, custodySealId: `SEAL-${O}`, artifacts: [], capturedAt: T } });
const inspection = (O: string, cmd: string, over: Json = {}): Json => ({
  orderId: O, command_id: cmd, inspectionCategory: 'uncategorised_conservative',
  packageOpened: false, manufacturerSealOpened: false, custodySealIntact: true, buyerAccepts: true,
  startedAt: T, completedAt: T, evidenceBundleId: `eb-door-${O}`, ...over,
});
const accord = (mf: Miniflare, O: string, cmd = `i-${O}`): Promise<Answer> => rider(mf, '/door/inspection', inspection(O, cmd));
const refus = (mf: Miniflare, O: string, cmd: string, reasonCode: string): Promise<Answer> => rider(mf, '/door/refusal', { orderId: O, command_id: cmd, reasonCode });
const delai = (mf: Miniflare, O: string, cmd: string): Promise<Answer> => objet(mf, '/door/expire', { orderId: O, command_id: cmd, at: new Date(Date.now() + 16 * 60_000).toISOString() });
const retourOuvert = (mf: Miniflare, O: string, cmd: string): Promise<Answer> => rider(mf, '/return/open', { orderId: O, command_id: cmd, returnSealId: `RETSEAL-${O}` });
const remise = (mf: Miniflare, O: string, cmd: string): Promise<Answer> => rider(mf, '/delivery/drop', { orderId: O, command_id: cmd, dropCode: `DROP-${O}` });
function paye(mf: Miniflare, O: string, attempt: number, status = 'captured'): Promise<Answer> {
  const evt = `evt-${O}`;
  return call(mf, 'POST', '/produce-shop/door-signal', SHOP_ARM_KEY, {
    orderId: O,
    command_id: `door-signal-${evt}-a${attempt}`,
    event: {
      name: 'payment.door_leg_confirmed.v1',
      envelope: { command_id: evt, correlation_id: `corr-${O}`, aggregateVersion: 1, actor: 'shop:commerce-core', serverTime: T, version: '1' },
      payload: { provider: 'sandbox-provider', payment_attempt_id: `payatt-${evt}`, collectRef: `collect-${O}`, amount: 11_500, fee: 0, status, order_id: O, redelivery: 0 },
    },
  });
}

/** Opened, both machine codes armed, checked and sealed, on the road, arrived, evidence landed. */
async function aLaPorte(mf: Miniflare, O: string, mode: typeof DOOR | typeof PREPAID): Promise<void> {
  const ok = async (p: Promise<Answer>, what: string): Promise<void> => {
    const r = await p;
    must(r.status === 200, `${what}: ${JSON.stringify(r.json)}`);
  };
  await ok(call(mf, 'POST', '/produce/order/open', PRODUCE_KEY, {
    orderId: O, taskId: `task-${O}`, packageId: `pkg-${O}`, correlationId: `corr-${O}`, supplierId: 'supplier-porte-banc', paymentMode: mode,
  }), 'open');
  await ok(call(mf, 'POST', '/produce/secrets/arm', PRODUCE_KEY, { orderId: O, command_id: `arm-p-${O}`, kind: 'pickup_verification_code', secret: `PICKUP-${O}` }), 'arm pickup');
  await ok(call(mf, 'POST', '/produce-shop/secrets/arm', SHOP_ARM_KEY, { orderId: O, command_id: `arm-d-${O}`, kind: 'buyer_drop_code', secret: `DROP-${O}` }), 'arm drop');
  await ok(rider(mf, '/verification', { orderId: O, command_id: `v-${O}`, presentedPickupCode: `PICKUP-${O}`, checkResults: ALL_PASS, dwellSec: 150, evidenceBundleId: `ev-${O}` }), 'check');
  await ok(rider(mf, '/custody/begin', { orderId: O, command_id: `b-${O}`, custodySealId: `SEAL-${O}`, sealPhotoRefs: [] }), 'seal');
  await ok(rider(mf, '/transit/depart', { orderId: O, command_id: `dep-${O}` }), 'depart');
  await ok(rider(mf, '/transit/arrive', { orderId: O, command_id: `arr-${O}` }), 'arrive');
  await ok(preuve(mf, O), 'evidence');
}

const ARRIVEE = (mode: string) => `opened as ${mode === DOOR ? 'pay-at-door' : 'prepaid'}, pickup and drop codes armed, checked, sealed, departed, arrived, evidence landed (porte-banc « aLaPorte »)`;

interface Scenario {
  name: string;
  orderId: string;
  steps: string[];
  play: (mf: Miniflare, O: string) => Promise<Record<string, Answer>>;
}

const SCENARIOS: Scenario[] = [
  {
    name: 'oui-apres-son-refus',
    orderId: 'ord-regle2-oui',
    steps: [ARRIVEE(DOOR), 'her refusal « honest_absence » (r-1)', 'a buyer-risk inspection refusal (i-avis)', 'her accord (i-oui)'],
    play: async (mf, O) => {
      await aLaPorte(mf, O, DOOR);
      const absence = await refus(mf, O, 'r-1', 'honest_absence');
      const avis = await rider(mf, '/door/inspection', inspection(O, 'i-avis', { buyerAccepts: false, refusalColumn: 'buyer_risk' }));
      const oui = await accord(mf, O, 'i-oui');
      return { absence, avis, oui };
    },
  },
  {
    name: 'paye-apres-la-fin',
    orderId: 'ord-regle2-fin',
    steps: [ARRIVEE(DOOR), 'her accord', 'her refusal « insufficient_balance » (r-1)', 'the window\'s end, sent to the object 16 minutes ahead of the clock (x-1)', 'Shop+ forwards the provider\'s door payment (attempt 1, provider time 2026-12-01T09:00:00.000Z)', 'the rider opens the return (ro-1)'],
    play: async (mf, O) => {
      await aLaPorte(mf, O, DOOR);
      const oui = await accord(mf, O);
      const argent = await refus(mf, O, 'r-1', 'insufficient_balance');
      const fin = await delai(mf, O, 'x-1');
      const paiement = await paye(mf, O, 1);
      const retour = await retourOuvert(mf, O, 'ro-1');
      return { oui, argent, fin, paiement, retour };
    },
  },
  {
    name: 'paiement-avant-accord',
    orderId: 'ord-regle2-avant',
    steps: [ARRIVEE(DOOR), 'Shop+ forwards the provider\'s door payment before her accord (attempts 1 and 2)', 'her accord', 'her code (d-1)'],
    play: async (mf, O) => {
      await aLaPorte(mf, O, DOOR);
      const paiement1 = await paye(mf, O, 1);
      const paiement2 = await paye(mf, O, 2);
      const oui = await accord(mf, O);
      const code = await remise(mf, O, 'd-1');
      return { paiement1, paiement2, oui, code };
    },
  },
  {
    name: 'en-attente-avant-accord',
    orderId: 'ord-regle2-attente',
    steps: [ARRIVEE(DOOR), 'Shop+ forwards the provider\'s word on her door payment, status « pending », before her accord (attempt 1)'],
    play: async (mf, O) => {
      await aLaPorte(mf, O, DOOR);
      const paiement = await paye(mf, O, 1, 'pending');
      return { paiement };
    },
  },
  {
    name: 'refus-redits',
    orderId: 'ord-regle2-redits',
    steps: [ARRIVEE(PREPAID), 'the evidence sent again (e-encore)', 'her code (d-1)', 'her code typed again after delivery (d-encore)'],
    play: async (mf, O) => {
      await aLaPorte(mf, O, PREPAID);
      const preuveEncore = await preuve(mf, O, 'e-encore');
      const code = await remise(mf, O, 'd-1');
      const codeEncore = await remise(mf, O, 'd-encore');
      return { preuveEncore, code, codeEncore };
    },
  },
];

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

/** The rows of the one store carrying the order's chain, key order, base64 as stored. */
function rowsOfTheFile(dir: string): Row[] {
  const files = sqliteFiles(dir).flatMap((f) => {
    const db = new DatabaseSync(f, { readOnly: true });
    try {
      const all = db.prepare('SELECT key, value FROM _cf_KV ORDER BY key').all() as unknown as { key: Uint8Array | string; value: Uint8Array }[];
      const rows = all.map((x) => [Buffer.from(x.key as never).toString('base64'), Buffer.from(x.value).toString('base64')] as Row);
      return rows.some(([k]) => Buffer.from(k, 'base64').toString() === 'custody:chain:v1') ? [rows] : [];
    } finally {
      db.close();
    }
  });
  must(files.length === 1, `one custody file expected, found ${files.length}`);
  return files[0]!;
}

async function bundle(checkout: string): Promise<string> {
  const dir = join(checkout, 'services', 'custody-service');
  const res = await build({
    entryPoints: [join(dir, 'worker', 'index.ts')],
    absWorkingDir: dir,
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    conditions: ['import'],
    write: false,
    outfile: join(dir, 'dist-worker', 'worker.mjs'),
    logLevel: 'error',
    external: ['node:crypto'],
    define: { __SERA_RELEASE__: "'dev'", __SERA_CANON__: "'dev'" },
  });
  return res.outputFiles[0]!.text;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

async function record(s: Scenario, script: string, header: Json): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), `enregistre-regle-deux-${s.name}-`));
  const mf = boot(script, dir);
  try {
    const answers = await s.play(mf, s.orderId);
    const verify = (await call(mf, 'GET', `/ops/ledger/verify?orderId=${s.orderId}`, OPS)).json;
    must(JSON.stringify(verify) === JSON.stringify({ ok: true, valid: true, headMatches: true }), `${s.name}: ${JSON.stringify(verify)}`);
    const ledger = (await call(mf, 'GET', `/ops/ledger?orderId=${s.orderId}`, OPS)).json;
    const events = (await call(mf, 'GET', `/ops/events?orderId=${s.orderId}`, OPS)).json['events'];
    await mf.dispose();
    const rows = rowsOfTheFile(dir);
    const fixture = { header: { ...header, scenario: s.name, steps: s.steps }, orderId: s.orderId, answers, ledger, events, rows, rowsSha256: sha256(JSON.stringify(rows)) };
    writeFileSync(join(import.meta.dirname, 'fixtures', `regle-deux-${s.name}.json`), `${JSON.stringify(fixture, null, 1)}\n`);
    console.log(`${s.name}: ${rows.length} rows, rowsSha256 ${fixture.rowsSha256}`);
  } finally {
    await mf.dispose().catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * How the checkout's dependencies were installed. The two lockfile hashes are
 * proven here: the checkout's own lock and the lock pnpm wrote when it
 * installed must be the same bytes, or nothing is recorded. The command is
 * not provable from the checkout, and the header says who stated it.
 */
function installe(checkout: string): Json {
  const lockfile = join(checkout, 'pnpm-lock.yaml');
  const installedLockfile = join(checkout, 'node_modules', '.pnpm', 'lock.yaml');
  must(existsSync(lockfile) && existsSync(installedLockfile), `the checkout has no pnpm-lock.yaml or was never installed: ${checkout}`);
  const lockfileSha256 = sha256(readFileSync(lockfile, 'utf8'));
  const installedLockfileSha256 = sha256(readFileSync(installedLockfile, 'utf8'));
  must(lockfileSha256 === installedLockfileSha256, `the checkout was not installed from its own lock: ${lockfileSha256} ≠ ${installedLockfileSha256}`);
  return {
    how: 'pnpm install --frozen-lockfile',
    howVerifiedBy: 'stated by the coordinator who prepared the checkout; not proven by the recorder',
    lockfileSha256,
    installedLockfileSha256,
    lockfilesVerifiedBy: 'the recorder hashed pnpm-lock.yaml and node_modules/.pnpm/lock.yaml in the checkout and records nothing when they differ',
  };
}

async function main(): Promise<void> {
  const [checkout, stated] = process.argv.slice(2);
  must(checkout !== undefined && existsSync(join(checkout, 'services', 'custody-service', 'worker', 'index.ts')), 'usage: enregistre-regle-deux.ts <checkout of the base commit> [<commit, if the checkout has no .git>]');
  let commit: string;
  let verifiedBy: string;
  if (existsSync(join(checkout, '.git'))) {
    commit = execFileSync('git', ['-C', checkout, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    verifiedBy = 'git rev-parse HEAD in the checkout';
  } else {
    must(stated !== undefined, 'the checkout has no .git: name its commit as the second argument');
    commit = stated;
    verifiedBy = 'stated by the person who ran the recorder (no .git in the checkout)';
  }
  must(commit.startsWith('6642ea3') && BASE.startsWith(commit.slice(0, 7)), `the checkout is at ${commit}, not the base ${BASE}`);
  const script = await bundle(checkout);
  const header = {
    base: BASE,
    commit,
    commitVerifiedBy: verifiedBy,
    installed: installe(checkout),
    recordedAt: new Date().toISOString(),
    recorder: RECORDER,
    command: `node ${RECORDER} <checkout of ${BASE.slice(0, 7)}, dependencies installed>`,
    bundleSha256: sha256(script),
  };
  console.log(`bundle: custody ${header.bundleSha256}`);
  const only = process.env['SCENARIO'];
  for (const s of SCENARIOS) if (only === undefined || only === s.name) await record(s, script, header);
}

await main();
