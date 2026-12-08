/**
 * ═══ RECORDER — what the release before this one stored when Shop+ cancelled an order on a live course ═══
 *
 * Not a test, and never run by CI: vitest collects `*.test.ts` files only. Run by hand, from anywhere:
 *
 *   node services/logistics-service/test/enregistre-annulation-ancienne.ts <checkout> [<commit, if the checkout has no .git>]
 *
 * `<checkout>` is a checkout of the base commit below with its dependencies installed. This recorder
 * bundles its logistics and custody Workers with the same esbuild options as their `bundle:worker`,
 * wires the two to each other in Miniflare, and for each scenario plays the test's own steps up to and
 * including Shop+'s cancel. Under that release the cancel left the course live; the tests that need
 * that state (« Retirer » on a cancelled order whose course is still live) start from these rows.
 * Once no call between the Workers is in flight it stops both and writes every stored row of every
 * object they touched — as the runtime stored them, never edited — to
 * `test/fixtures/annulation-ancienne-<scenario>.json`, with the answers the tests read back, the steps,
 * the date, the commit as git reports it, how the checkout was installed and the two bundles' hashes.
 * The tests pin a hash over the rows.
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

const BASE = '6642ea3dc4b524b87022a151d81311347b10968d';
const RECORDER = 'services/logistics-service/test/enregistre-annulation-ancienne.ts';

type Json = Record<string, unknown>;
type Row = [string, string];

interface Family {
  logistics: Record<string, string>;
  custody: Record<string, string>;
  /** Custody's own wire back to logistics, as the test file wires it. */
  custodyToLogistics: boolean;
}

/** The secrets each test file gives its Workers: a row stored under one is read back under the same. */
const FAMILIES: Record<'retirer' | 'garde' | 'refus', Family> = {
  retirer: {
    logistics: { SERA_OPS_SECRET: 'test-ops-retirer', SERA_INTAKE_SECRET: 'test-intake-retirer', SERA_RIDER_VERIFY_SECRET: 'test-verify-retirer', SERA_PRODUCE_SECRET: 'test-produce-key-reelle' },
    custody: { SERA_CUSTODY_OPS_SECRET: 'test-custody-ops-reelle', SERA_PRODUCE_SECRET: 'test-produce-key-reelle' },
    custodyToLogistics: false,
  },
  garde: {
    logistics: { SERA_OPS_SECRET: 'test-ops-garde', SERA_INTAKE_SECRET: 'test-intake-garde', SERA_RIDER_VERIFY_SECRET: 'test-verify-garde', SERA_COURSE_LIVREE_SECRET: 'test-course-livree-key-garde', SERA_PRODUCE_SECRET: 'test-produce-key-garde' },
    custody: { SERA_CUSTODY_OPS_SECRET: 'test-custody-ops-garde', SERA_PRODUCE_SECRET: 'test-produce-key-garde', SERA_RIDER_VERIFY_SECRET: 'test-verify-garde', SERA_COURSE_LIVREE_SECRET: 'test-course-livree-key-garde' },
    custodyToLogistics: true,
  },
  refus: {
    logistics: { SERA_OPS_SECRET: 'test-ops-refus-borne', SERA_INTAKE_SECRET: 'test-intake-refus-borne', SERA_RIDER_VERIFY_SECRET: 'test-verify-refus-borne', SERA_COURSE_LIVREE_SECRET: 'test-livree-refus-borne', SERA_PRODUCE_SECRET: 'test-produce-refus-borne' },
    custody: { SERA_CUSTODY_OPS_SECRET: 'test-custody-ops-refus-borne', SERA_PRODUCE_SECRET: 'test-produce-refus-borne', SHOP_ARM_SECRET: 'test-shop-arm-refus-borne', SERA_RIDER_VERIFY_SECRET: 'test-verify-refus-borne', SERA_COURSE_LIVREE_SECRET: 'test-livree-refus-borne' },
    custodyToLogistics: true,
  },
};

interface Call { path: string; body: string; status?: number }

class Bench {
  readonly calls: Call[] = [];
  readonly logistics: Miniflare;
  readonly custody: Miniflare;
  readonly family: Family;
  readonly dirL: string;
  constructor(family: Family, scripts: { logistics: string; custody: string }, dirL: string, dirC: string) {
    this.family = family;
    this.dirL = dirL;
    this.custody = new Miniflare({
      modules: [{ type: 'ESModule', path: 'custody-worker.mjs', contents: scripts.custody }],
      compatibilityDate: '2025-07-05',
      compatibilityFlags: ['nodejs_compat'],
      durableObjects: { CUSTODY: 'CustodyDO', PACKAGE_CLAIM: 'PackageClaimDO' },
      durableObjectsPersist: dirC,
      ...(family.custodyToLogistics
        ? { serviceBindings: { LOGISTICS: ((request: Request) => this.logistics.dispatchFetch(request.url, request as never)) as never } }
        : {}),
      bindings: family.custody,
    });
    this.logistics = new Miniflare({
      modules: [{ type: 'ESModule', path: 'logistics-worker.mjs', contents: scripts.logistics }],
      durableObjects: { LOGISTICS: 'LogisticsDO' },
      durableObjectsPersist: dirL,
      serviceBindings: {
        CUSTODY: (async (request: Request) => {
          const url = new URL(request.url);
          const call: Call = { path: url.pathname, body: request.method === 'POST' ? await request.clone().text() : url.search };
          this.calls.push(call);
          const res = (await this.custody.dispatchFetch(request.url, request as never)) as unknown as Response;
          call.status = res.status;
          return res;
        }) as never,
      },
      bindings: family.logistics,
    });
  }

  private async send(key: string, method: string, path: string, body?: unknown): Promise<{ status: number; json: Json }> {
    const res = await this.logistics.dispatchFetch(`http://logistics${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, json: (await res.json()) as Json };
  }
  ops = (path: string, body?: unknown) => this.send(this.family.logistics['SERA_OPS_SECRET']!, body === undefined ? 'GET' : 'POST', path, body);
  async intake(path: string, body: unknown): Promise<Json> {
    const r = await this.send(this.family.logistics['SERA_INTAKE_SECRET']!, 'POST', path, body);
    must(r.status === 200, `${path} answered ${r.status}: ${JSON.stringify(r.json)}`);
    return r.json;
  }
  rider = (code: string, path: string, body?: unknown) => this.send(code, 'POST', path, body);
  async moi(code: string): Promise<Json | null> {
    const r = await this.send(code, 'GET', '/rider/moi');
    must(r.status === 200, `/rider/moi answered ${r.status}`);
    return ((r.json['rider'] as Json)['assignment'] as Json | null) ?? null;
  }
  async custodyLedger(orderId: string): Promise<{ status: number; json: Json }> {
    const res = await this.custody.dispatchFetch(`http://custody/ops/ledger?orderId=${orderId}`, { headers: { Authorization: `Bearer ${this.family.custody['SERA_CUSTODY_OPS_SECRET']}` } });
    return { status: res.status, json: (await res.json()) as Json };
  }
  /** As the rider app's own ports do: privacy notice, then the shift. */
  async onShift(code: string): Promise<void> {
    must((await this.rider(code, '/rider/ack-privacy')).status === 200, 'privacy notice refused');
    must((await this.rider(code, '/rider/shift/start')).status === 200, 'shift refused');
  }
  armAnswered(commandId: string, orderId: string): Call | undefined {
    return this.calls.find((c) => c.path === '/produce/secrets/arm' && c.status !== undefined
      && (JSON.parse(c.body) as Json)['command_id'] === commandId && (JSON.parse(c.body) as Json)['orderId'] === orderId);
  }
  stored(key: string): unknown {
    for (const file of sqliteFiles(this.dirL)) {
      const db = new DatabaseSync(file, { readOnly: true, timeout: 2_000 });
      try {
        for (const row of db.prepare('SELECT key, value FROM _cf_KV').all() as { key: string; value: Uint8Array }[]) {
          if (String(row.key) === key) return deserialize(Buffer.from(row.value));
        }
      } finally {
        db.close();
      }
    }
    return undefined;
  }
  /** Until no call between the Workers is in flight and none has started for a while. */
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
  for (let i = 0; i < 80 && !done(v); i += 1) {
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

interface Scenario {
  name: string;
  family: keyof typeof FAMILIES;
  /** The orders whose custody objects may exist. */
  orders: string[];
  steps: string[];
  play: (b: Bench) => Promise<Json>;
}

// ── the steps, exactly as each test file plays them ─────────────────────────

const R_T = '2026-08-10T09:00:00.000Z';
const R_LOC = { zone: 'Zogona', landmark: "À l'échangeur", directions: '', maskedRelay: '' };
const R_WIN = { start: R_T, end: '2026-08-10T16:00:00.000Z' };
const AUDIO = 'media/11111111-2222-4333-8444-555555555555';
const PHOTO = 'media/9f1c2d3e-4b5a-4c6d-8e9f-0a1b2c3d4e5f';

async function rComposer(b: Bench, orderId: string, prefix: string, brief = false): Promise<string> {
  await b.intake('/intake/funding', { orderId, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: R_T });
  await b.intake('/intake/readiness', { orderId, ready: true, asOf: R_T, supplierRef: `supplier-${prefix}` });
  const composed = await b.ops('/ops/task', { command_id: `${prefix}-t`, orderId, location: R_LOC, window: R_WIN, ...(brief ? { repereAudioRef: AUDIO, preuvePhotoRefs: [PHOTO] } : {}) });
  must(composed.json['ok'] === true, JSON.stringify(composed.json));
  return composed.json['taskId'] as string;
}
async function rCoursier(b: Bench, riderId: string): Promise<string> {
  await b.ops('/ops/riders', { riderId, displayName: riderId, phoneAlias: `alias-${riderId}` });
  await b.ops('/ops/riders/certify', { riderId, certified: true });
  const code = (await b.ops('/ops/rider-code/mint', { riderId })).json['code'] as string;
  await b.onShift(code);
  return code;
}
const rAnnulee = (b: Bench, orderId: string) => b.intake('/intake/funding', { orderId, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: R_T });
async function rAssigneA(b: Bench, A: string): Promise<{ taskA: string; assignmentId: string; granted: Json }> {
  const board = (await b.ops('/ops/board')).json['board'] as { queued: Json[] };
  const taskA = board.queued.find((q) => q['orderId'] === A)!['taskId'] as string;
  const granted = await b.ops('/ops/assign', { command_id: 'a-assign', taskId: taskA, riderId: 'rider-boss' });
  must(granted.json['ok'] === true, JSON.stringify(granted.json));
  return { taskA, assignmentId: (granted.json['assignment'] as Json)['assignmentId'] as string, granted: granted.json };
}

const G_T = '2026-11-30T09:00:00.000Z';
const G_LOC = { zone: 'Gounghin, Ouagadougou', landmark: 'La pharmacie du marché', directions: '', maskedRelay: '' };
const G_WIN = { start: G_T, end: '2099-01-01T00:00:00.000Z' };
async function gFaits(b: Bench, orderId: string): Promise<void> {
  await b.intake('/intake/funding', { orderId, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: G_T });
  await b.intake('/intake/readiness', { orderId, ready: true, asOf: G_T, supplierRef: 'supplier-garde-1' });
}
async function gCommande(b: Bench, orderId: string): Promise<string> {
  await gFaits(b, orderId);
  const composed = await b.ops('/ops/task', { command_id: `t-${orderId}`, orderId, location: G_LOC, window: G_WIN });
  must(composed.json['ok'] === true, JSON.stringify(composed.json));
  return composed.json['taskId'] as string;
}
async function gRider(b: Bench, riderId: string): Promise<string> {
  await b.ops('/ops/riders', { riderId, displayName: riderId, phoneAlias: riderId });
  await b.ops('/ops/riders/certify', { riderId, certified: true });
  const code = (await b.ops('/ops/rider-code/mint', { riderId })).json['code'] as string;
  await b.onShift(code);
  return code;
}
async function gConfier(b: Bench, taskId: string, riderId: string, commandId: string): Promise<string> {
  const granted = await b.ops('/ops/assign', { command_id: commandId, taskId, riderId });
  must(granted.json['ok'] === true, JSON.stringify(granted.json));
  return (granted.json['assignment'] as Json)['assignmentId'] as string;
}
/** Accept, then the supplier types the code the rider says: the custody codes arrive on his session. */
async function gAccepteEtConfirme(b: Bench, code: string, assignmentId: string, orderId: string, tag: string): Promise<{ pickup: string; scelle: string; ramassage: Json }> {
  must((await b.rider(code, '/rider/assignment/ack', { assignmentId })).status === 200, 'accept refused');
  const avant = await b.moi(code);
  const ramassage = await b.intake('/intake/ramassage/verify', { command_id: `r-${tag}`, orderId, code: avant?.['codeRamassage'] });
  must(ramassage['verdict'] === 'confirme', JSON.stringify(ramassage));
  const apres = await b.moi(code);
  must(typeof apres?.['codeVerification'] === 'string', 'the accepted, confirmed course carries no pickup code');
  return { pickup: apres!['codeVerification'] as string, scelle: apres!['codeScelle'] as string, ramassage };
}
const gAnnulee = (b: Bench, orderId: string) => b.intake('/intake/funding', { orderId, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: G_T });
const gPickupArme = (b: Bench, assignmentId: string, orderId: string) =>
  until(() => b.armAnswered(`arm-pickup-${assignmentId}`, orderId)?.status, (s) => s === 200, 'the pickup code was never armed');
async function gScenarioRetire(b: Bench, O: string, riderId: string, tag: string): Promise<Json> {
  const taskId = await gCommande(b, O);
  const code = await gRider(b, riderId);
  const as = await gConfier(b, taskId, riderId, `a-${tag}`);
  await gPickupArme(b, as, O);
  const { pickup, scelle, ramassage } = await gAccepteEtConfirme(b, code, as, O, tag);
  const annulation = await gAnnulee(b, O);
  return { taskId, code, assignmentId: as, pickup, scelle, ramassage, annulation };
}

const HEURE = 3_600_000;
const F_LOC = { zone: 'Gounghin, Ouagadougou', landmark: 'Face à la pharmacie', directions: '', maskedRelay: '' };
const fenetre = () => ({ start: new Date().toISOString(), end: new Date(Date.now() + 8 * HEURE).toISOString() });
function instants(): [string, string, string, string] {
  const now = Date.now();
  return [new Date(now - 4 * HEURE).toISOString(), new Date(now - 3 * HEURE).toISOString(), new Date(now - 2 * HEURE).toISOString(), new Date(now - HEURE).toISOString()];
}
const finance = (orderId: string, status: 'funded' | 'cancelled', asOf: string) => ({ orderId, status, paymentMode: 'FULL_PREPAY', asOf });
async function fInscrire(b: Bench, riderId: string): Promise<string> {
  must((await b.ops('/ops/riders', { riderId, displayName: riderId, phoneAlias: riderId })).status === 200, 'roster');
  must((await b.ops('/ops/riders/certify', { riderId, certified: true })).status === 200, 'certify');
  const code = (await b.ops('/ops/rider-code/mint', { riderId })).json['code'] as string;
  await b.onShift(code);
  return code;
}
async function fConfiee(b: Bench, orderId: string, riderId: string, tag: string, asOf: string): Promise<{ taskId: string; assignmentId: string }> {
  await b.intake('/intake/funding', finance(orderId, 'funded', asOf));
  await b.intake('/intake/readiness', { orderId, ready: true, asOf, supplierRef: 'sup-refus' });
  const composed = await b.ops('/ops/task', { command_id: `t-${tag}`, orderId, location: F_LOC, window: fenetre() });
  must(composed.status === 200, JSON.stringify(composed.json));
  const taskId = composed.json['taskId'] as string;
  const granted = await b.ops('/ops/assign', { command_id: `a-${tag}`, taskId, riderId });
  must(granted.status === 200, JSON.stringify(granted.json));
  return { taskId, assignmentId: (granted.json['assignment'] as Json)['assignmentId'] as string };
}
const fChaineOuverte = (b: Bench, orderId: string) => until(async () => (await b.custodyLedger(orderId)).status, (s) => s === 200, 'custody never opened the chain');
const fSortie = (b: Bench, orderId: string) => (b.stored('snap:custody-outbox:v1') as Record<string, Json> | undefined)?.[orderId];

const SCENARIOS: Scenario[] = [
  {
    name: 'retirer-course-acceptee',
    family: 'retirer',
    orders: ['ord-essai-a', 'ord-vrai-b'],
    steps: [
      'retirer.e2e « accepted course → retire »: funding and readiness for ord-essai-a (with its brief) and ord-vrai-b, each composed',
      'rider-boss registered, certified, his code minted, privacy notice and shift',
      'ord-essai-a assigned to rider-boss (a-assign) and accepted on /rider/assignment/ack',
      'the board read as the console reads it (kept as boardBefore)',
      'Shop+ cancels ord-essai-a (asOf 2026-08-10T09:00:00.000Z)',
    ],
    play: async (b) => {
      const A = 'ord-essai-a';
      const B = 'ord-vrai-b';
      await rComposer(b, A, 'a', true);
      const taskB = await rComposer(b, B, 'b');
      const code = await rCoursier(b, 'rider-boss');
      const { taskA, assignmentId } = await rAssigneA(b, A);
      const accept = await b.rider(code, '/rider/assignment/ack', { assignmentId });
      must(accept.status === 200 && accept.json['ok'] === true, JSON.stringify(accept.json));
      const boardBefore = (await b.ops('/ops/board')).json;
      const annulation = await rAnnulee(b, A);
      return { code, taskA, taskB, assignmentId, boardBefore, annulation };
    },
  },
  {
    name: 'retirer-rien-d-autre',
    family: 'retirer',
    orders: ['ord-essai-a', 'ord-vrai-b'],
    steps: [
      'retirer.e2e « the retire touches NOTHING else »: ord-essai-a and ord-vrai-b composed',
      'rider-boss registered, certified, code minted, privacy notice and shift',
      'ord-essai-a assigned to rider-boss (a-assign), offered, not accepted',
      'rider-boss raises an SOS (sos-1, accident)',
      'Shop+ cancels ord-essai-a (asOf 2026-08-10T09:00:00.000Z)',
    ],
    play: async (b) => {
      const A = 'ord-essai-a';
      const B = 'ord-vrai-b';
      await rComposer(b, A, 'a');
      const taskB = await rComposer(b, B, 'b');
      const code = await rCoursier(b, 'rider-boss');
      const { taskA } = await rAssigneA(b, A);
      const sos = await b.rider(code, '/rider/sos', { command_id: 'sos-1', kind: 'accident', at: R_T });
      must(sos.status === 200, JSON.stringify(sos.json));
      const annulation = await rAnnulee(b, A);
      return { code, taskA, taskB, sos, annulation };
    },
  },
  {
    name: 'retirer-chaque-magasin',
    family: 'retirer',
    orders: ['ord-essai-complet'],
    steps: [
      'retirer.e2e « the door accounts for EVERY store it emptied »: ord-essai-complet composed with its brief',
      'rider-boss registered, certified, code minted, privacy notice and shift',
      'ord-essai-complet assigned (a-assign) and accepted; the supplier confirms his ramassage code (a-ram)',
      'his session read: brief, ramassage code and pickup code all carried (kept as carried)',
      'Shop+ cancels ord-essai-complet (asOf 2026-08-10T09:00:00.000Z)',
    ],
    play: async (b) => {
      const A = 'ord-essai-complet';
      await rComposer(b, A, 'a', true);
      const code = await rCoursier(b, 'rider-boss');
      const { assignmentId } = await rAssigneA(b, A);
      must((await b.rider(code, '/rider/assignment/ack', { assignmentId })).status === 200, 'accept refused');
      const lu = await b.moi(code);
      await b.intake('/intake/ramassage/verify', { command_id: 'a-ram', orderId: A, code: lu?.['codeRamassage'] });
      const moi = (await b.moi(code))!;
      const carried = { repereAudioRef: moi['repereAudioRef'], preuvePhotoRefs: moi['preuvePhotoRefs'], codeRamassage: typeof moi['codeRamassage'], codeVerification: typeof moi['codeVerification'] };
      await until(() => b.armAnswered(`arm-pickup-${assignmentId}`, A)?.status, (s) => s === 200, 'the pickup code was never armed');
      const annulation = await rAnnulee(b, A);
      return { code, assignmentId, carried, annulation };
    },
  },
  {
    name: 'garde-retire',
    family: 'garde',
    orders: ['ord-garde-retire'],
    steps: [
      'garde-assignee « the founder retires an accepted course after the supplier confirmed »: ord-garde-retire funded, ready, composed',
      'rider-garde-retire registered, certified, code minted, privacy notice and shift',
      'assigned (a-retire); custody answers the first pickup arm 200',
      'accepted; the supplier confirms his ramassage code (r-retire); his session carries the pickup and seal codes',
      'Shop+ cancels ord-garde-retire (asOf 2026-11-30T09:00:00.000Z)',
    ],
    play: (b) => gScenarioRetire(b, 'ord-garde-retire', 'rider-garde-retire', 'retire'),
  },
  {
    name: 'garde-retire-tenu',
    family: 'garde',
    orders: ['ord-garde-retire-tenu'],
    steps: [
      'garde-assignee « « Retirer » while the fresh code is still on its way »: ord-garde-retire-tenu funded, ready, composed',
      'rider-garde-tenu registered, certified, code minted, privacy notice and shift',
      'assigned (a-tenu); custody answers the first pickup arm 200',
      'accepted; the supplier confirms his ramassage code (r-tenu)',
      'Shop+ cancels ord-garde-retire-tenu (asOf 2026-11-30T09:00:00.000Z)',
    ],
    play: (b) => gScenarioRetire(b, 'ord-garde-retire-tenu', 'rider-garde-tenu', 'tenu'),
  },
  {
    name: 'refus-r6-ordinaire',
    family: 'refus',
    orders: ['ord-retire-ordinaire'],
    steps: [
      'refus-borne « R6 — « Retirer » on an order custody does not place with a courier »: rider-retire-ordinaire registered, certified, code minted, privacy notice and shift',
      'ord-retire-ordinaire funded and ready as of t1 (three hours before the recording), composed (t-ro), assigned (a-ro), offered',
      'custody opens the chain; the board is read once and keeps custody\'s word (kept as fact)',
      'Shop+ cancels ord-retire-ordinaire as of t2 (two hours before the recording); the pickup row reaches phase « done »',
    ],
    play: async (b) => {
      const [, t1, t2] = instants();
      const RIDER = 'rider-retire-ordinaire';
      const O = 'ord-retire-ordinaire';
      const code = await fInscrire(b, RIDER);
      await fConfiee(b, O, RIDER, 'ro', t1);
      await fChaineOuverte(b, O);
      must((await b.ops('/ops/board')).status === 200, 'board');
      const fact = (b.stored('snap:custody-facts:v1') as Record<string, Json> | undefined)?.[O];
      must(fact !== undefined && fact['custodian'] !== `courier:${RIDER}`, `custody's word: ${JSON.stringify(fact)}`);
      const annulation = await b.intake('/intake/funding', finance(O, 'cancelled', t2));
      await until(() => fSortie(b, O)?.['phase'], (p) => p === 'done', 'the pickup code never reached custody');
      return { code, t1, t2, fact, annulation };
    },
  },
  {
    name: 'refus-r6-course',
    family: 'refus',
    orders: ['ord-retire-course'],
    steps: [
      'refus-borne « R6 — « Retirer » on an order a courier took while it was asking »: rider-retire-course registered, certified, code minted, privacy notice and shift',
      'ord-retire-course funded and ready as of t1, composed (t-rc), assigned (a-rc), accepted',
      'the supplier confirms his ramassage code (rc-ram); custody opens the chain; his session carries the pickup and seal codes (kept as course)',
      'Shop+ cancels ord-retire-course as of t2',
    ],
    play: async (b) => {
      const [, t1, t2] = instants();
      const RIDER = 'rider-retire-course';
      const O = 'ord-retire-course';
      const code = await fInscrire(b, RIDER);
      const { assignmentId } = await fConfiee(b, O, RIDER, 'rc', t1);
      must((await b.rider(code, '/rider/assignment/ack', { assignmentId })).status === 200, 'accept refused');
      const lu1 = await b.moi(code);
      const ramassage = await b.intake('/intake/ramassage/verify', { command_id: 'rc-ram', orderId: O, code: lu1?.['codeRamassage'] });
      must(ramassage['verdict'] === 'confirme', JSON.stringify(ramassage));
      await fChaineOuverte(b, O);
      const a = (await b.moi(code))!;
      const course = { codeVerification: a['codeVerification'], codeScelle: a['codeScelle'] };
      const annulation = await b.intake('/intake/funding', finance(O, 'cancelled', t2));
      return { code, assignmentId, t1, t2, ramassage, course, annulation };
    },
  },
  {
    name: 'comparaison-retirer',
    family: 'garde',
    orders: ['ord-compare-o', 'ord-compare-b'],
    steps: [
      'the two-ending comparison, « Retirer » side: ord-compare-o funded, ready, composed with its brief (t-ord-compare-o); ord-compare-b funded, ready, composed',
      'rider-compare registered, certified, code minted, privacy notice and shift',
      'ord-compare-o assigned (a-compare); custody answers the first pickup arm 200; accepted; the supplier confirms his ramassage code (r-compare)',
      'rider-compare raises an SOS (sos-compare, accident)',
      'Shop+ cancels ord-compare-o (asOf 2026-11-30T09:00:00.000Z)',
    ],
    play: async (b) => {
      const O = 'ord-compare-o';
      const B = 'ord-compare-b';
      await gFaits(b, O);
      const composed = await b.ops('/ops/task', { command_id: `t-${O}`, orderId: O, location: G_LOC, window: G_WIN, repereAudioRef: AUDIO, preuvePhotoRefs: [PHOTO] });
      must(composed.json['ok'] === true, JSON.stringify(composed.json));
      const taskB = await gCommande(b, B);
      const code = await gRider(b, 'rider-compare');
      const as = await gConfier(b, composed.json['taskId'] as string, 'rider-compare', 'a-compare');
      await gPickupArme(b, as, O);
      const { pickup, scelle, ramassage } = await gAccepteEtConfirme(b, code, as, O, 'compare');
      const sos = await b.rider(code, '/rider/sos', { command_id: 'sos-compare', kind: 'accident', at: G_T });
      must(sos.status === 200, JSON.stringify(sos.json));
      const annulation = await gAnnulee(b, O);
      return { taskO: composed.json['taskId'], taskB, code, assignmentId: as, pickup, scelle, ramassage, annulation };
    },
  },
];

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
/** The hash the tests pin: over the rows exactly as written below. */
const rowsSha256 = (logistics: Row[], custody: { class: string; name: string; rows: Row[] }[]) => sha256(JSON.stringify({ logistics, custody }));

async function record(s: Scenario, scripts: { logistics: string; custody: string }, header: Json): Promise<void> {
  const dirL = mkdtempSync(join(tmpdir(), `enregistre-${s.name}-l-`));
  const dirC = mkdtempSync(join(tmpdir(), `enregistre-${s.name}-c-`));
  const b = new Bench(FAMILIES[s.family], scripts, dirL, dirC);
  try {
    const answers = await s.play(b);
    await b.quiet();
    // Every custody object these orders touched, named as custody names them: the order, and its package.
    const custodyNs = await b.custody.getDurableObjectNamespace('CUSTODY');
    const claimNs = await b.custody.getDurableObjectNamespace('PACKAGE_CLAIM');
    const named: { class: string; name: string; file: string }[] = [];
    for (const o of s.orders) {
      const id = custodyNs.idFromName(o).toString();
      const file = sqliteFiles(dirC).find((f) => f.endsWith(`${id}.sqlite`));
      if (file === undefined) continue;
      named.push({ class: 'CUSTODY', name: o, file });
      const db = new DatabaseSync(file, { readOnly: true, timeout: 2_000 });
      try {
        const chain = (db.prepare('SELECT key, value FROM _cf_KV').all() as { key: string; value: Uint8Array }[]).find((r) => String(r.key) === 'custody:chain:v1');
        const packageId = chain === undefined ? undefined : (deserialize(Buffer.from(chain.value)) as { package_id?: string }).package_id;
        if (packageId !== undefined) {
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
      header: { ...header, scenario: s.name, steps: s.steps },
      answers,
      logistics,
      custody,
      rowsSha256: rowsSha256(logistics, custody),
    };
    const out = join(import.meta.dirname, 'fixtures', `annulation-ancienne-${s.name}.json`);
    writeFileSync(out, `${JSON.stringify(fixture, null, 1)}\n`);
    console.log(`${s.name}: ${logistics.length} logistics rows, ${custody.length} custody objects, rowsSha256 ${fixture.rowsSha256}`);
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

async function main(): Promise<void> {
  const [checkout, stated] = process.argv.slice(2);
  must(checkout !== undefined && existsSync(join(checkout, 'services', 'logistics-service', 'worker', 'index.ts')), 'usage: enregistre-annulation-ancienne.ts <checkout of the base commit> [<commit, if the checkout has no .git>]');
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
  const scripts = { logistics: await bundle(checkout, 'logistics-service'), custody: await bundle(checkout, 'custody-service') };
  const header = {
    base: BASE,
    commit,
    commitVerifiedBy: verifiedBy,
    installed: installe(checkout),
    recordedAt: new Date().toISOString(),
    recorder: RECORDER,
    command: `node ${RECORDER} <checkout of ${BASE.slice(0, 7)}, dependencies installed>`,
    bundlesSha256: { logistics: sha256(scripts.logistics), custody: sha256(scripts.custody) },
  };
  console.log(`bundles: logistics ${header.bundlesSha256.logistics} · custody ${header.bundlesSha256.custody}`);
  const only = process.env['SCENARIO'];
  for (const s of SCENARIOS) if (only === undefined || only === s.name) await record(s, scripts, header);
}

await main();
