/**
 * ═══ PROOF BY HAND — custody-deploy 42 reads every door file this release writes ═══
 *
 * Not a test, and never run by CI: vitest collects `*.test.ts` files only. Run by hand, from anywhere:
 *
 *   node services/custody-service/test/relit-sur-42.ts <checkout of 64836eb> [<commit, if the checkout has no .git>]
 *
 * This release writes door rule 3 on every door act; custody-deploy 42 (64836eb) is the release that
 * taught custody to READ rule 3, and the floor a rollback may go back to. So a file this release
 * writes must wake on 42 exactly as it is.
 *
 * Each road below is played on THIS release (its bundle built here with `bundle:worker`'s options),
 * through the doors `porte-banc.ts` uses, then stopped. The same file is then woken on 42's bundle
 * (built the same way from the checkout, its hash printed), and finally on this release again. Every
 * wake must answer the chain as valid, give the very ledger and events this release built, and leave
 * every row of the chain and of the log as it was written. Together the roads log each of the seven
 * door kinds and the payment judged again at her accord, and every one of those acts carries rule 3.
 *
 * `<checkout>` holds 64836eb's tree, with `services/custody-service/node_modules` resolving
 * `@platform/contracts` to the canon 64836eb pins and `@sera/observability` to its own package, built.
 */
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deserialize } from 'node:v8';
import { Miniflare } from 'miniflare';

const FLOOR = '64836eb1cb8e0914b26df72d2c6a3df2500d2e5a';
const HERE = join(import.meta.dirname, '..', '..', '..');

// porte-banc.ts's test values.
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
const DOOR_KINDS = ['delivery_evidence', 'confirm_drop', 'door_inspection', 'door_signal', 'open_return', 'door_refusal', 'door_expire'];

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
/** Shop+ forwards the provider's word on her door payment; `serverTime` is the provider's own instant of it.
 *  `heardAt` sends it to the object itself, heard at that instant, as the window's end is sent (`delai`). */
function paye(mf: Miniflare, O: string, attempt: number, opts: { status?: string; serverTime?: string; heardAt?: string } = {}): Promise<Answer> {
  const evt = `evt-${O}`;
  const body = {
    orderId: O,
    command_id: `door-signal-${evt}-a${attempt}`,
    event: {
      name: 'payment.door_leg_confirmed.v1',
      envelope: { command_id: evt, correlation_id: `corr-${O}`, aggregateVersion: 1, actor: 'shop:commerce-core', serverTime: opts.serverTime ?? T, version: '1' },
      payload: { provider: 'sandbox-provider', payment_attempt_id: `payatt-${evt}`, collectRef: `collect-${O}`, amount: 11_500, fee: 0, status: opts.status ?? 'captured', order_id: O, redelivery: 0 },
    },
  };
  return opts.heardAt === undefined ? call(mf, 'POST', '/produce-shop/door-signal', SHOP_ARM_KEY, body) : objet(mf, '/door-signal', { ...body, at: opts.heardAt });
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

interface Road {
  name: string;
  orderId: string;
  play: (mf: Miniflare, O: string) => Promise<Record<string, Answer>>;
}

const ROADS: Road[] = [
  {
    // Rule 3: the provider's instant of her payment, inside her window, arriving after its end.
    name: 'paye-dans-la-fenetre-arrive-apres',
    orderId: 'ord-r42-heure',
    play: async (mf, O) => {
      await aLaPorte(mf, O, DOOR);
      const oui = await accord(mf, O);
      const argent = await refus(mf, O, 'r-1', 'insufficient_balance');
      const payeeA = new Date().toISOString();
      const fin = await delai(mf, O, 'x-1');
      const paiement = await paye(mf, O, 1, { serverTime: payeeA });
      const code = await remise(mf, O, 'd-1');
      return { oui, argent, fin, paiement, code };
    },
  },
  {
    // Rule 3: her refusal, then her yes inside card B's window, on a pay-at-door order.
    name: 'oui-apres-son-refus',
    orderId: 'ord-r42-oui',
    play: async (mf, O) => {
      await aLaPorte(mf, O, DOOR);
      const absence = await refus(mf, O, 'r-1', 'honest_absence');
      const avis = await rider(mf, '/door/inspection', inspection(O, 'i-avis', { buyerAccepts: false, refusalColumn: 'buyer_risk' }));
      const oui = await accord(mf, O, 'i-oui');
      const paiement = await paye(mf, O, 1, { serverTime: new Date().toISOString() });
      const code = await remise(mf, O, 'd-1');
      return { absence, avis, oui, paiement, code };
    },
  },
  {
    // Rule 3: the provider's instant of her payment after her window's end, heard after it: the return the end decided opens.
    name: 'paye-apres-la-fin-retour-ouvert',
    orderId: 'ord-r42-fin',
    play: async (mf, O) => {
      await aLaPorte(mf, O, DOOR);
      const oui = await accord(mf, O);
      const argent = await refus(mf, O, 'r-1', 'insufficient_balance');
      const fin = await delai(mf, O, 'x-1');
      const apresLaFin = new Date(Date.now() + 16 * 60_000).toISOString();
      const paiement = await paye(mf, O, 1, { serverTime: apresLaFin, heardAt: apresLaFin });
      const retour = await retourOuvert(mf, O, 'ro-1');
      must(paiement.json['reason'] === 'door_signal_course_settled' && retour.json['kind'] === 'return_opened', `${O}: the road paid inside the window: ${JSON.stringify({ paiement, retour })}`);
      return { oui, argent, fin, paiement, retour };
    },
  },
  {
    name: 'fin-puis-retour-ouvert',
    orderId: 'ord-r42-retour',
    play: async (mf, O) => {
      await aLaPorte(mf, O, DOOR);
      const oui = await accord(mf, O);
      const argent = await refus(mf, O, 'r-1', 'insufficient_balance');
      const fin = await delai(mf, O, 'x-1');
      const retour = await retourOuvert(mf, O, 'ro-1');
      return { oui, argent, fin, retour };
    },
  },
  {
    // The payment before her accord is judged again at her accord.
    name: 'paiement-avant-accord',
    orderId: 'ord-r42-avant',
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
    orderId: 'ord-r42-attente',
    play: async (mf, O) => {
      await aLaPorte(mf, O, DOOR);
      const paiement = await paye(mf, O, 1, { status: 'pending' });
      return { paiement };
    },
  },
  {
    name: 'actes-redits',
    orderId: 'ord-r42-redits',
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

const keyOf = (r: Row): string => Buffer.from(r[0], 'base64').toString();
/** The chain and the log: what a wake replays and what it must never rewrite. */
const written = (r: Row): boolean => keyOf(r) === 'custody:chain:v1' || keyOf(r).startsWith('custody:cmd:');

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

interface Read { verify: Json; ledger: Json; events: unknown }
async function read(mf: Miniflare, O: string): Promise<Read> {
  return {
    verify: (await call(mf, 'GET', `/ops/ledger/verify?orderId=${O}`, OPS)).json,
    ledger: (await call(mf, 'GET', `/ops/ledger?orderId=${O}`, OPS)).json,
    events: (await call(mf, 'GET', `/ops/events?orderId=${O}`, OPS)).json['events'],
  };
}

async function wake(script: string, dir: string, O: string): Promise<Read> {
  const mf = boot(script, dir);
  try {
    return await read(mf, O);
  } finally {
    await mf.dispose();
  }
}

const VALID = JSON.stringify({ ok: true, valid: true, headMatches: true });

async function prove(road: Road, today: string, floor: string): Promise<{ acts: Json[]; held: boolean }> {
  const dir = mkdtempSync(join(tmpdir(), `relit-sur-42-${road.name}-`));
  try {
    const mf = boot(today, dir);
    let built: Read;
    let answers: Record<string, Answer>;
    try {
      answers = await road.play(mf, road.orderId);
      built = await read(mf, road.orderId);
    } finally {
      await mf.dispose();
    }
    must(JSON.stringify(built.verify) === VALID, `${road.name}: this release's own file is not valid: ${JSON.stringify(built.verify)}`);
    const before = rowsOfTheFile(dir);
    const acts = before.filter((r) => keyOf(r).startsWith('custody:cmd:')).map((r) => (deserialize(Buffer.from(r[1], 'base64')) as { cmd: Json }).cmd);

    const on42 = await wake(floor, dir, road.orderId);
    const after42 = rowsOfTheFile(dir);
    const again = await wake(today, dir, road.orderId);
    const afterAgain = rowsOfTheFile(dir);

    const same = (a: Row[], b: Row[]): boolean => JSON.stringify(a.filter(written)) === JSON.stringify(b.filter(written));
    const outcome = {
      road: road.name,
      answers: Object.fromEntries(Object.entries(answers).map(([k, a]) => [k, a.status])),
      doorActs: acts.filter((c) => DOOR_KINDS.includes(c['kind'] as string)).map((c) => `${String(c['kind'])}:${String(c['doorRule'])}${String(c['command_id']).startsWith('rejuge-') ? '(judged again)' : ''}`),
      validOn42: JSON.stringify(on42.verify) === VALID,
      sameLedgerOn42: JSON.stringify(on42.ledger) === JSON.stringify(built.ledger),
      sameEventsOn42: JSON.stringify(on42.events) === JSON.stringify(built.events),
      rowsUntouchedBy42: same(before, after42),
      validBackHere: JSON.stringify(again.verify) === VALID,
      sameLedgerBackHere: JSON.stringify(again.ledger) === JSON.stringify(built.ledger),
      rowsUntouchedBackHere: same(before, afterAgain),
      results: ((built.ledger['entries'] as { kind: string; payload: Json }[]) ?? []).filter((e) => e.kind === 'validation_decision').map((e) => e.payload['result']),
      custodian: built.ledger['currentCustodian'],
    };
    console.log(JSON.stringify(outcome));
    if (!outcome.validOn42) console.log(`  on 42, verify: ${JSON.stringify(on42.verify)}`);
    const held = [outcome.validOn42, outcome.sameLedgerOn42, outcome.sameEventsOn42, outcome.rowsUntouchedBy42, outcome.validBackHere, outcome.sameLedgerBackHere, outcome.rowsUntouchedBackHere].every(Boolean);
    return { acts, held };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const [checkout, stated] = process.argv.slice(2);
  must(checkout !== undefined && existsSync(join(checkout, 'services', 'custody-service', 'worker', 'index.ts')), 'usage: relit-sur-42.ts <checkout of 64836eb> [<commit, if the checkout has no .git>]');
  const commit = existsSync(join(checkout, '.git')) ? execFileSync('git', ['-C', checkout, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() : stated;
  must(commit !== undefined && FLOOR.startsWith(commit) && commit.length >= 7, `the checkout must be 64836eb, not ${String(commit)}`);
  const contracts = join(checkout, 'services', 'custody-service', 'node_modules', '@platform', 'contracts');
  console.log(`floor checkout: ${commit} (${existsSync(join(checkout, '.git')) ? 'git rev-parse HEAD' : 'stated'}); its @platform/contracts ${JSON.parse(readFileSync(join(contracts, 'package.json'), 'utf8')).version} at ${realpathSync(contracts)}`);
  const floor = await bundle(checkout);
  const today = await bundle(HERE);
  const built = readFileSync(join(HERE, 'services', 'custody-service', 'dist-worker', 'worker.mjs'), 'utf8');
  console.log(`bundle custody-deploy 42: ${sha256(floor)}`);
  console.log(`bundle this release:     ${sha256(today)} (dist-worker/worker.mjs ${sha256(built) === sha256(today) ? 'is the same bytes' : 'DIFFERS — run bundle:worker'})`);
  must(sha256(floor) !== sha256(today), 'the two bundles are the same bytes: nothing would be proven');
  const acts: Json[] = [];
  const missed: string[] = [];
  for (const road of ROADS) {
    const r = await prove(road, today, floor);
    acts.push(...r.acts);
    if (!r.held) missed.push(road.name);
  }
  const door = acts.filter((c) => DOOR_KINDS.includes(c['kind'] as string));
  const kinds = [...new Set(door.map((c) => c['kind'] as string))].sort();
  console.log(`door kinds logged: ${kinds.join(', ')}`);
  console.log(`marks: ${JSON.stringify(Object.fromEntries([...new Set(door.map((c) => String(c['doorRule'])))].map((m) => [m, door.filter((c) => String(c['doorRule']) === m).length])))}`);
  console.log(`payment judged again logged: ${door.some((c) => String(c['command_id']).startsWith('rejuge-'))}`);
  must(JSON.stringify(kinds) === JSON.stringify([...DOOR_KINDS].sort()), 'not every door kind was logged');
  must(door.every((c) => c['doorRule'] === 3), 'a door act this release logged does not carry rule 3');
  must(door.some((c) => String(c['command_id']).startsWith('rejuge-')), 'the payment judged again was not logged');
  must(missed.length === 0, `the floor release misread: ${missed.join(', ')}`);
  console.log(`PROVEN — custody-deploy 42 wakes every file of the ${ROADS.length} roads exactly as this release wrote it.`);
}

await main();
