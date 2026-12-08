/**
 * ═══ RECORDER — what the release before this one stored when a rider sealed an article of a bag before any check ═══
 *
 * Not a test, and never run by CI: vitest collects `*.test.ts` files only. Run by hand, from anywhere:
 *
 *   node services/logistics-service/test/enregistre-sceau-sans-controle-ancien.ts <checkout> [<commit, if the checkout has no .git>]
 *
 * `<checkout>` is a checkout of the base commit below with its dependencies installed, its Worker
 * sources unchanged. This recorder bundles its logistics and custody Workers with the same esbuild
 * options as their `bundle:worker`, wires the two to each other in Miniflare as `banc-deux.ts` does,
 * and plays one bag: two articles of one seller, a course accepted and its stall code confirmed, then
 * the seal sent for the second article before any check at the stall. That release refused the seal
 * by name and still wrote the seller as holder on custody's ledger. It stops there, before any
 * cancel: once no call between the Workers is in flight it stops both and writes every stored row of
 * every object they touched — as the runtime stored them, never edited — to
 * `test/fixtures/sceau-sans-controle-ancien.json`, with the answers the test reads back, the steps,
 * the date, the commit as git reports it, how the checkout was installed and the two bundles' hashes.
 * The test that wakes this release on those rows pins a hash over them.
 */
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deserialize } from 'node:v8';
import { Miniflare } from 'miniflare';

const BASE = '1c370e002e94a5a67a712e853c9ef040f25d8c63';
const RECORDER = 'services/logistics-service/test/enregistre-sceau-sans-controle-ancien.ts';
const FIXTURE = 'sceau-sans-controle-ancien.json';

type Json = Record<string, unknown>;
type Row = [string, string];

/** The secrets `banc-deux.ts` gives its Workers: a row stored under one is read back under the same. */
const LOGISTICS_ENV = {
  SERA_OPS_SECRET: 'test-ops-banc',
  SERA_INTAKE_SECRET: 'test-intake-banc',
  SERA_RIDER_VERIFY_SECRET: 'test-verify-banc',
  SERA_PRODUCE_SECRET: 'test-produce-key-banc',
  SERA_COURSE_LIVREE_SECRET: 'test-course-livree-key-banc',
};
const CUSTODY_ENV = {
  SERA_CUSTODY_OPS_SECRET: 'test-custody-ops-banc',
  SERA_PRODUCE_SECRET: 'test-produce-key-banc',
  SHOP_ARM_SECRET: 'test-shop-arm-key-banc',
  SERA_RIDER_VERIFY_SECRET: 'test-verify-banc',
  SERA_COURSE_LIVREE_SECRET: 'test-course-livree-key-banc',
};

interface Call { from: 'logistics' | 'custody'; path: string; status?: number }

class Bench {
  readonly calls: Call[] = [];
  readonly logistics: Miniflare;
  readonly custody: Miniflare;
  constructor(scripts: { logistics: string; custody: string }, dirL: string, dirC: string) {
    const wire = (from: Call['from'], to: () => Miniflare) => (async (request: Request) => {
      const call: Call = { from, path: new URL(request.url).pathname };
      this.calls.push(call);
      const res = (await to().dispatchFetch(request.url, request as never)) as unknown as Response;
      call.status = res.status;
      return res;
    }) as never;
    this.custody = new Miniflare({
      modules: [{ type: 'ESModule', path: 'custody-worker.mjs', contents: scripts.custody }],
      compatibilityDate: '2025-07-05',
      compatibilityFlags: ['nodejs_compat'],
      durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
      durableObjectsPersist: dirC,
      serviceBindings: { LOGISTICS: wire('custody', () => this.logistics) },
      bindings: CUSTODY_ENV,
    });
    this.logistics = new Miniflare({
      modules: [{ type: 'ESModule', path: 'logistics-worker.mjs', contents: scripts.logistics }],
      durableObjects: { LOGISTICS: 'LogisticsDO' },
      durableObjectsPersist: dirL,
      serviceBindings: { CUSTODY: wire('logistics', () => this.custody) },
      bindings: LOGISTICS_ENV,
    });
  }

  private async send(mf: Miniflare, host: string, key: string, method: string, path: string, body?: unknown): Promise<{ status: number; json: Json }> {
    const res = await mf.dispatchFetch(`http://${host}${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, json: (await res.json()) as Json };
  }
  ops = (path: string, body?: unknown) => this.send(this.logistics, 'logistics', LOGISTICS_ENV.SERA_OPS_SECRET, body === undefined ? 'GET' : 'POST', path, body);
  async intake(path: string, body: unknown): Promise<Json> {
    const r = await this.send(this.logistics, 'logistics', LOGISTICS_ENV.SERA_INTAKE_SECRET, 'POST', path, body);
    must(r.status === 200, `${path} answered ${r.status}: ${JSON.stringify(r.json)}`);
    return r.json;
  }
  rider = (code: string, path: string, body?: unknown) => this.send(this.logistics, 'logistics', code, 'POST', path, body);
  riderCustody = (code: string, path: string, body: unknown) => this.send(this.custody, 'custody', code, 'POST', path, body);
  custodyOps = (path: string) => this.send(this.custody, 'custody', CUSTODY_ENV.SERA_CUSTODY_OPS_SECRET, 'GET', path);
  async moi(code: string): Promise<Json | null> {
    const r = await this.send(this.logistics, 'logistics', code, 'GET', '/rider/moi');
    must(r.status === 200, `/rider/moi answered ${r.status}`);
    return ((r.json['rider'] as Json)['assignment'] as Json | null) ?? null;
  }
  /** Until no call between the Workers, either way, is in flight and none has started for a while. */
  async quiet(): Promise<void> {
    let seen = -1;
    for (let i = 0; i < 80; i += 1) {
      if (this.calls.length === seen && this.calls.every((c) => c.status !== undefined)) return;
      seen = this.calls.length;
      await sleep(400);
    }
    throw new Error('the Workers never went quiet');
  }
}

function must(ok: boolean, why: string): asserts ok {
  if (!ok) throw new Error(why);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<V>(read: () => Promise<V> | V, done: (v: V) => boolean, why: string): Promise<V> {
  let v = await read();
  for (let i = 0; i < 120 && !done(v); i += 1) {
    await sleep(250);
    v = await read();
  }
  must(done(v), `${why} — last: ${JSON.stringify(v)}`);
  return v;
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
  return out.sort();
}

/** Every row of one stored object, keys and values as bytes (base64), in key order. */
function rowsOf(file: string): Row[] {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return (db.prepare('SELECT key, value FROM _cf_KV ORDER BY key').all() as { key: string | Uint8Array; value: Uint8Array }[])
      .map((r) => [Buffer.from(r.key as never).toString('base64'), Buffer.from(r.value).toString('base64')]);
  } finally {
    db.close();
  }
}

// ── the steps, as banc-deux.ts and sac-sceau-refuse.e2e play them ───────────

const T = '2026-12-03T09:00:00.000Z';
const LOC = { zone: 'Zogona, Ouagadougou', landmark: "À l'échangeur", directions: 'Après le rond-point', maskedRelay: '' };
const WIN = { start: T, end: '2026-12-03T16:00:00.000Z' };
const SUPPLIER = 'supplier-banc-1';
const A = 'ord-sceau-ancien-a';
const B = 'ord-sceau-ancien-b';
const R = 'rider-sceau-ancien';
const TAG = 'sa';
const ORDERS = [A, B];

const STEPS = [
  `${R} registered (displayName « Boss ${TAG} »), certified, his code minted, privacy notice and shift`,
  `${A} and ${B} funded (FULL_PREPAY, asOf ${T}) as one package col-${TAG}, each ready from ${SUPPLIER}, composed as one bag (${TAG}-t) with its two articles`,
  `the bag assigned to ${R} (${TAG}-a), accepted on /rider/assignment/ack, the supplier confirms the stall code (${TAG}-ram)`,
  `custody opens both files; his session carries the pickup and seal codes`,
  `the seal for ${B} sent on custody's rider door (${TAG}-b-b) before any check at the stall: refused by name`,
  `custody's ledger and custodian read for ${B} (kept as ledgerB and custodianB); no cancel`,
];

async function play(b: Bench): Promise<Json> {
  must((await b.ops('/ops/riders', { riderId: R, displayName: `Boss ${TAG}`, phoneAlias: TAG })).status === 200, 'roster');
  must((await b.ops('/ops/riders/certify', { riderId: R, certified: true })).status === 200, 'certify');
  const code = (await b.ops('/ops/rider-code/mint', { riderId: R })).json['code'] as string;
  must((await b.rider(code, '/rider/ack-privacy')).status === 200, 'privacy notice refused');
  must((await b.rider(code, '/rider/shift/start')).status === 200, 'shift refused');

  const COLIS = { packageId: `col-${TAG}`, orderIds: ORDERS };
  for (const o of ORDERS) {
    await b.intake('/intake/funding', { orderId: o, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T, package: COLIS });
    await b.intake('/intake/readiness', { orderId: o, ready: true, asOf: T, supplierRef: SUPPLIER });
  }
  const composed = await b.ops('/ops/task', {
    command_id: `${TAG}-t`, orderId: A, location: LOC, window: WIN,
    articles: ORDERS.map((o, i) => ({ orderId: o, libelle: `Article ${i + 1}` })),
  });
  must(composed.status === 200, `compose answered ${composed.status}: ${JSON.stringify(composed.json)}`);
  const taskId = composed.json['taskId'] as string;
  const granted = await b.ops('/ops/assign', { command_id: `${TAG}-a`, taskId, riderId: R });
  must(granted.status === 200, `assign answered ${granted.status}: ${JSON.stringify(granted.json)}`);
  const assignmentId = (granted.json['assignment'] as Json)['assignmentId'] as string;
  must((await b.rider(code, '/rider/assignment/ack', { assignmentId })).status === 200, 'accept refused');
  const lu = await b.moi(code);
  const ramassage = await b.intake('/intake/ramassage/verify', { command_id: `${TAG}-ram`, orderId: A, code: lu?.['codeRamassage'] });
  must(ramassage['verdict'] === 'confirme', JSON.stringify(ramassage));

  for (const o of ORDERS) await until(async () => (await b.custodyOps(`/ops/ledger?orderId=${o}`)).status, (s) => s === 200, `custody chain ${o} never opened`);
  const a = await until(() => b.moi(code), (x) => typeof x?.['codeVerification'] === 'string', 'the rider never held his course codes');
  const codes = { codeVerification: a!['codeVerification'] as string, codeScelle: a!['codeScelle'] as string };

  const sceau = await b.riderCustody(code, '/rider/custody/begin', { orderId: B, command_id: `${TAG}-b-b`, custodySealId: codes.codeScelle, sealPhotoRefs: [] });
  must(sceau.status === 409 && sceau.json['reason'] === 'verification_not_accepted', `the seal before any check: ${sceau.status} ${JSON.stringify(sceau.json)}`);
  const ledgerB = (await b.custodyOps(`/ops/ledger?orderId=${B}`)).json;
  const custodianB = (await b.custodyOps(`/ops/custodian?orderId=${B}`)).json;
  must(ledgerB['currentCustodian'] === `seller:${SUPPLIER}`, `the base release was expected to write the seller as holder: ${JSON.stringify(ledgerB)}`);
  return { code, taskId, assignmentId, ramassage, codes, sceau, ledgerB, custodianB };
}

async function bundle(checkout: string, service: 'logistics-service' | 'custody-service'): Promise<string> {
  const dir = join(checkout, 'services', service);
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
    define: { __SERA_RELEASE__: "'dev'", __SERA_CANON__: "'dev'" },
    ...(service === 'custody-service' ? { external: ['node:crypto'] } : {}),
  });
  return res.outputFiles[0]!.text;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
/** The hash the test pins: over the rows exactly as written below (the same shape as annulation-ancienne.ts reads). */
const rowsSha256 = (logistics: Row[], custody: { class: string; name: string; rows: Row[] }[]) => sha256(JSON.stringify({ logistics, custody }));

async function record(scripts: { logistics: string; custody: string }, header: Json): Promise<void> {
  const dirL = mkdtempSync(join(tmpdir(), 'enregistre-sceau-l-'));
  const dirC = mkdtempSync(join(tmpdir(), 'enregistre-sceau-c-'));
  const b = new Bench(scripts, dirL, dirC);
  try {
    const answers = await play(b);
    await b.quiet();
    // Every custody object these orders touched, named as custody names them: each order, and their one package.
    const custodyNs = await b.custody.getDurableObjectNamespace('CUSTODY');
    const claimNs = await b.custody.getDurableObjectNamespace('PACKAGE_CLAIM');
    const named: { class: string; name: string; file: string }[] = [];
    for (const o of ORDERS) {
      const id = custodyNs.idFromName(o).toString();
      const file = sqliteFiles(dirC).find((f) => f.endsWith(`${id}.sqlite`));
      if (file === undefined) continue;
      named.push({ class: 'CUSTODY', name: o, file });
      const db = new DatabaseSync(file, { readOnly: true, timeout: 2_000 });
      try {
        const chain = (db.prepare('SELECT key, value FROM _cf_KV').all() as { key: string; value: Uint8Array }[]).find((r) => String(r.key) === 'custody:chain:v1');
        const packageId = chain === undefined ? undefined : (deserialize(Buffer.from(chain.value)) as { package_id?: string }).package_id;
        if (packageId !== undefined && !named.some((n) => n.class === 'PACKAGE_CLAIM' && n.name === packageId)) {
          const claimId = claimNs.idFromName(packageId).toString();
          const claim = sqliteFiles(dirC).find((f) => f.endsWith(`${claimId}.sqlite`));
          if (claim !== undefined) named.push({ class: 'PACKAGE_CLAIM', name: packageId, file: claim });
        }
      } finally {
        db.close();
      }
    }
    await b.logistics.dispose();
    await b.custody.dispose();
    const logisticsFiles = sqliteFiles(dirL);
    must(logisticsFiles.length === 1, `one logistics object expected, found ${logisticsFiles.length}`);
    const unnamed = sqliteFiles(dirC).filter((f) => !named.some((n) => n.file === f));
    must(unnamed.length === 0, `a custody object nobody named: ${unnamed.join(', ')}`);
    const logistics = rowsOf(logisticsFiles[0]!);
    const custody = named.map((n) => ({ class: n.class, name: n.name, rows: rowsOf(n.file) }));
    const fixture = {
      header: { ...header, scenario: 'sac-sceau-avant-controle', steps: STEPS },
      answers,
      logistics,
      custody,
      rowsSha256: rowsSha256(logistics, custody),
    };
    const out = join(import.meta.dirname, 'fixtures', FIXTURE);
    writeFileSync(out, `${JSON.stringify(fixture, null, 1)}\n`);
    console.log(`${FIXTURE}: ${logistics.length} logistics rows, ${custody.length} custody objects (${custody.map((c) => `${c.class} ${c.name}`).join(', ')}), rowsSha256 ${fixture.rowsSha256}`);
  } finally {
    await b.logistics.dispose().catch(() => undefined);
    await b.custody.dispose().catch(() => undefined);
    rmSync(dirL, { recursive: true, force: true });
    rmSync(dirC, { recursive: true, force: true });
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

/** The Worker sources the bundles are built from, as the commit has them: nothing changed, nothing added. */
function sourcesPropres(checkout: string): string {
  const paths = ['services/logistics-service/worker', 'services/logistics-service/src', 'services/custody-service/worker', 'services/custody-service/src', 'packages'];
  const changed = execFileSync('git', ['-C', checkout, 'status', '--porcelain', '--', ...paths], { encoding: 'utf8' }).trim();
  must(changed === '', `the checkout's Worker sources differ from its commit:\n${changed}`);
  return `git status --porcelain over ${paths.join(', ')} printed nothing`;
}

async function main(): Promise<void> {
  const [checkout, stated] = process.argv.slice(2);
  must(checkout !== undefined && existsSync(join(checkout, 'services', 'logistics-service', 'worker', 'index.ts')), 'usage: enregistre-sceau-sans-controle-ancien.ts <checkout of the base commit> [<commit, if the checkout has no .git>]');
  let commit: string;
  let verifiedBy: string;
  let sources: string;
  if (existsSync(join(checkout, '.git'))) {
    commit = execFileSync('git', ['-C', checkout, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    verifiedBy = 'git rev-parse HEAD in the checkout';
    sources = sourcesPropres(checkout);
  } else {
    must(stated !== undefined, 'the checkout has no .git: name its commit as the second argument');
    commit = stated;
    verifiedBy = 'stated by the person who ran the recorder (no .git in the checkout)';
    sources = 'not checked (no .git in the checkout)';
  }
  must(commit.startsWith('1c370e0') && BASE.startsWith(commit.slice(0, 7)), `the checkout is at ${commit}, not the base ${BASE}`);
  const scripts = { logistics: await bundle(checkout, 'logistics-service'), custody: await bundle(checkout, 'custody-service') };
  const header = {
    base: BASE,
    commit,
    commitVerifiedBy: verifiedBy,
    sourcesUnchanged: sources,
    installed: installe(checkout),
    recordedAt: new Date().toISOString(),
    recorder: RECORDER,
    command: `node ${RECORDER} <checkout of ${BASE.slice(0, 7)}, dependencies installed>`,
    bundlesSha256: { logistics: sha256(scripts.logistics), custody: sha256(scripts.custody) },
  };
  console.log(`bundles: logistics ${header.bundlesSha256.logistics} · custody ${header.bundlesSha256.custody}`);
  await record(scripts, header);
}

await main();
