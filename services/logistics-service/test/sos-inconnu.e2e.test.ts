import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { httpSosSender, resolveSosSender, type SosRefus } from '../../../apps/rider-app/src/net/sos-wire';
import { flush, restore, type OutboxStore } from '../../../apps/rider-app/src/offline/outbox';
import { appendSosRaise } from '../../../apps/rider-app/src/offline/sos';
import { phoneIdOf } from '../../../apps/rider-app/src/offline/phoneId';

/**
 * ═══ AN SOS WITH NO NAME — asked of the REAL board ═══
 *
 * Founder ruling (2026-11-30): « It leaves the phone with no name. One open
 * alert per phone, at most 20 unnamed open at once; past that the sheet says
 * to call Séra. »
 *
 * A rider with no code in memory still holds the SOS disc. His alert reaches
 * the real logistics Worker through a door that needs no key, under the
 * phone's own id, and is recorded with NO rider named. Every outcome here is
 * read back from `GET /ops/sos` — the board Séra watches — never from the
 * raise's own answer.
 */

const OPS = 'test-ops-sos-inconnu';
const INTAKE = 'test-intake-sos-inconnu';
const VERIFY = 'test-verify-sos-inconnu';

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose()));
  live = [];
});

function spawn(): Miniflare {
  const mf = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'sos-inconnu-')),
    bindings: { SERA_OPS_SECRET: OPS, SERA_INTAKE_SECRET: INTAKE, SERA_RIDER_VERIFY_SECRET: VERIFY },
  });
  live.push(mf);
  return mf;
}

async function ops(mf: Miniflare, path: string, body: unknown): Promise<Record<string, unknown>> {
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${OPS}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return (await res.json()) as Record<string, unknown>;
}

async function riderWithCode(mf: Miniflare, riderId: string): Promise<string> {
  await ops(mf, '/ops/riders', { riderId, displayName: riderId, phoneAlias: `alias-${riderId}` });
  return (await ops(mf, '/ops/rider-code/mint', { riderId }))['code'] as string;
}

function memStore(): OutboxStore {
  let held: string | null = null;
  return {
    async read() {
      return held;
    },
    async write(s) {
      held = s;
    },
    async keepAside() {},
  };
}

/**
 * One phone, as the app holds it: its durable outbox, the file its own id is
 * minted into, the code in memory (or none), and the app's OWN sender pointed
 * at the real Worker exactly as `App.tsx` points it.
 */
interface Phone {
  readonly outbox: OutboxStore;
  readonly idFile: OutboxStore;
  readonly refus: Map<string, SosRefus>;
  readonly signedOut: string[];
  /** The address Cloudflare names this phone by, when the case gives it one. */
  readonly adresse?: string;
}
function phone(adresseIp?: string): Phone {
  return { outbox: memStore(), idFile: memStore(), refus: new Map(), signedOut: [], ...(adresseIp === undefined ? {} : { adresse: adresseIp }) };
}
let adresses = 0;
/** A phone's own address: the door counts three open alerts with no name per
 *  address (sos-adresse.e2e.test.ts), so twenty phones are twenty addresses. */
function adresse(): string {
  adresses += 1;
  return `10.0.${Math.floor(adresses / 250)}.${(adresses % 250) + 1}`;
}
/** The request as the edge hands it on, with the caller's address when it has one. */
function avecAdresse(init: RequestInit | undefined, ip: string | undefined): RequestInit | undefined {
  if (ip === undefined) return init;
  const headers = new Headers(init?.headers);
  headers.set('CF-Connecting-IP', ip);
  return { ...init, headers: Object.fromEntries(headers.entries()) };
}
function senderOf(mf: Miniflare, p: Phone, code: string | null, riderId: string | null) {
  return resolveSosSender({
    base: 'http://logistics',
    code,
    riderId,
    phoneId: () => phoneIdOf(p.idFile),
    onUnauthorized: (c) => p.signedOut.push(c),
    onRefus: (commandId, why) => p.refus.set(commandId, why),
    fetchFn: ((url: string, init?: RequestInit) => mf.dispatchFetch(url, avecAdresse(init, p.adresse) as never)) as never,
  });
}
let seq = 0;
/** The rider holds the disc: the app appends the raise, then drains. As the
 *  app does, a signed-in rider's raise and sender carry his id; with no one
 *  signed in, the raise carries none. */
async function holdSos(mf: Miniflare, p: Phone, code: string | null = null, riderId: string | null = null): Promise<string> {
  seq += 1;
  const commandId = `cmd-sos-${seq}`;
  await appendSosRaise(p.outbox, commandId as never, {
    riderId: riderId ?? '', hours: 'in_hours', onShift: false, activeCourseId: null, raisedAt: '2026-11-30T17:00:00.000Z',
  });
  await flush(p.outbox, senderOf(mf, p, code, riderId));
  return commandId;
}
const owed = async (p: Phone): Promise<number> => (await restore(p.outbox)).length;
const open = (rows: Record<string, unknown>[]) => rows.filter((r) => r['state'] === 'open');

async function board(mf: Miniflare): Promise<Record<string, unknown>[]> {
  const res = await mf.dispatchFetch('http://logistics/ops/sos', { headers: { Authorization: `Bearer ${OPS}` } });
  expect(res.status).toBe(200);
  return ((await res.json()) as { incidents: Record<string, unknown>[] }).incidents;
}

describe('a phone with no code reaches Séra’s board, with no rider named', () => {
  it('the door needs no key; the alert is OPEN on the board, unnamed, and the phone id stays off the board', async () => {
    const mf = spawn();
    const res = await mf.dispatchFetch('http://logistics/sos/inconnu', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        command_id: 'cmd-sans-nom-1',
        phoneId: '0b6f2a52-5d0e-4c1e-9c41-6a1d7a3f0001',
        hours: 'in_hours',
        raisedAt: '2026-11-30T17:00:00.000Z',
      }),
    });
    expect(res.status, 'the door is not there').toBe(200);
    // The phone is told that it arrived, and nothing else.
    expect(await res.json()).toEqual({ ok: true, duplicate: false });

    const rows = await board(mf);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ commandId: 'cmd-sans-nom-1', riderId: null, unnamed: true, state: 'open' });
    expect(Object.keys(rows[0]!), 'the phone id is kept for the limit, never shown').not.toContain('phoneId');
  }, 30_000);
});

/** The keys a named alert has always had on the board — nothing added. */
const NAMED_KEYS = [
  'acknowledgedAt', 'acknowledgedBy', 'ackSeconds', 'activeCourseId', 'commandId', 'hours', 'onShift',
  'raisedAt', 'receivedAt', 'riderId', 'state',
].sort();

describe('the app’s own sender, signed out, against the real board', () => {
  it('one hold with no code: ONE alert with no name on the board, and the phone owes nothing', async () => {
    const mf = spawn();
    const p = phone();
    const id = await holdSos(mf, p);
    expect(await owed(p), 'Séra answered 200: the outbox must settle it').toBe(0);
    const rows = await board(mf);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ commandId: id, riderId: null, unnamed: true, state: 'open', onShift: false, activeCourseId: null });
    expect(Object.keys(rows[0]!)).not.toContain('phoneId');
  }, 30_000);

  it('the same phone again while its alert is open: still ONE alert, and the second press settles as arrived', async () => {
    const mf = spawn();
    const p = phone();
    await holdSos(mf, p);
    await holdSos(mf, p);
    await holdSos(mf, p);
    expect(await owed(p)).toBe(0);
    expect(await board(mf)).toHaveLength(1);
  }, 30_000);

  it('twenty phones: twenty open; the twenty-first is refused by name and NOTHING is written; it stays owed on that phone', async () => {
    const mf = spawn();
    for (let i = 0; i < 20; i += 1) await holdSos(mf, phone(adresse()));
    expect(open(await board(mf))).toHaveLength(20);

    const late = phone(adresse());
    const id = await holdSos(mf, late);
    expect(late.refus.get(id), 'the sheet must be able to say « call Séra now »').toBe('plein');
    expect(await owed(late), 'a refused alert is never dropped from the phone').toBe(1);
    const rows = await board(mf);
    expect(rows, 'the refusal wrote something').toHaveLength(20);
    expect(rows.map((r) => r['commandId'])).not.toContain(id);
  }, 60_000);

  it('the founder answers one: it counts no more — a new phone is heard, and so is the answered phone’s next alert', async () => {
    const mf = spawn();
    const first = phone(adresse());
    const answered = await holdSos(mf, first);
    for (let i = 0; i < 19; i += 1) await holdSos(mf, phone(adresse()));

    const ack = await mf.dispatchFetch('http://logistics/ops/sos/ack', {
      method: 'POST',
      headers: { Authorization: `Bearer ${OPS}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ command_id: answered, by: 'founder' }),
    });
    expect(ack.status).toBe(200);
    const acked = (await ack.json()) as { incident: Record<string, unknown> };
    expect(acked.incident).toMatchObject({ commandId: answered, unnamed: true, state: 'acknowledged' });
    expect(Object.keys(acked.incident), 'the ack answer shows the phone id').not.toContain('phoneId');

    const fresh = phone(adresse());
    await holdSos(mf, fresh);
    expect(await owed(fresh), 'a new phone was refused while only nineteen were open').toBe(0);
    expect(open(await board(mf))).toHaveLength(20);

    // The board is full again; the answered phone's own next alert is a NEW
    // one — its old alert was answered, so it is not a replay.
    await holdSos(mf, first);
    expect(await owed(first)).toBe(1);
    expect(open(await board(mf))).toHaveLength(20);
  }, 60_000);

  it('a code the rider door refuses: the rider is signed out and the SAME alert goes with no name, once', async () => {
    const mf = spawn();
    const code = await riderWithCode(mf, 'rider-issa');
    await ops(mf, '/ops/rider-code/revoke', { riderId: 'rider-issa' });
    const p = phone();
    const id = await holdSos(mf, p, code, 'rider-issa');
    expect(p.signedOut).toEqual([code]);
    expect(await owed(p)).toBe(0);
    const rows = await board(mf);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ commandId: id, riderId: null, unnamed: true });
  }, 30_000);
});

describe('a signed-in rider’s SOS is unchanged beside the alerts with no name', () => {
  it('lands on the rider door under the rider’s own id, and its row is byte-identical before and after the unnamed traffic', async () => {
    const mf = spawn();
    const code = await riderWithCode(mf, 'rider-issa');
    const p = phone();
    const id = await holdSos(mf, p, code, 'rider-issa');
    expect(p.signedOut).toEqual([]);
    expect(await owed(p)).toBe(0);

    const named = (await board(mf)).find((r) => r['commandId'] === id)!;
    expect(named['riderId'], 'the signed-in path did not reach the rider door').toBe('rider-issa');
    expect(Object.keys(named).sort(), 'a named alert gained or lost a field').toEqual(NAMED_KEYS);
    const before = JSON.stringify(named);

    for (let i = 0; i < 21; i += 1) await holdSos(mf, phone(adresse()));
    const rows = await board(mf);
    expect(open(rows).filter((r) => r['unnamed'] === true)).toHaveLength(20);
    expect(JSON.stringify(rows.find((r) => r['commandId'] === id))).toBe(before);

    // The named path that existed before is the same path: the app's bare
    // rider-door sender records the same shape.
    const bare = phone();
    await appendSosRaise(bare.outbox, 'cmd-sos-bare' as never, {
      riderId: 'rider-issa', hours: 'in_hours', onShift: true, activeCourseId: null, raisedAt: '2026-11-30T17:00:00.000Z',
    });
    await flush(bare.outbox, httpSosSender('http://logistics', code, ((url: string, init?: RequestInit) => mf.dispatchFetch(url, init as never)) as never));
    const bareRow = (await board(mf)).find((r) => r['commandId'] === 'cmd-sos-bare')!;
    expect(Object.keys(bareRow).sort()).toEqual(NAMED_KEYS);
    expect(bareRow['riderId']).toBe('rider-issa');
  }, 60_000);
});

describe('the door with no key opens nothing else and holds its bounds', () => {
  const post = (mf: Miniflare, body: unknown, ip?: string) =>
    mf.dispatchFetch('http://logistics/sos/inconnu', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(ip === undefined ? {} : { 'CF-Connecting-IP': ip }) },
      body: JSON.stringify(body),
    });

  it('every field over its bound, missing, or of the wrong type is refused 400 and nothing is written', async () => {
    const mf = spawn();
    const long = 'x'.repeat(257);
    for (const body of [
      { command_id: 'cmd-a', phoneId: long },
      { command_id: long, phoneId: 'phone-a' },
      { command_id: 'cmd-a' },
      { phoneId: 'phone-a' },
      { command_id: 'cmd-a', phoneId: 7 },
      { command_id: ' ', phoneId: 'phone-a' },
      null,
    ]) {
      const res = await post(mf, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await res.json()).toEqual({ ok: false, reason: 'malformed' });
    }
    expect(await board(mf)).toEqual([]);
  }, 30_000);

  it('the answer says only that it arrived: never another alert, never the record', async () => {
    const mf = spawn();
    const a = adresse();
    expect(await (await post(mf, { command_id: 'cmd-a', phoneId: 'phone-a' }, a)).json()).toEqual({ ok: true, duplicate: false });
    expect(await (await post(mf, { command_id: 'cmd-a', phoneId: 'phone-a' }, a)).json()).toEqual({ ok: true, duplicate: true });
    expect(await (await post(mf, { command_id: 'cmd-b', phoneId: 'phone-a' }, a)).json()).toEqual({ ok: true, duplicate: true });
    for (let i = 0; i < 19; i += 1) await post(mf, { command_id: `cmd-f${i}`, phoneId: `phone-f${i}` }, adresse());
    const full = await post(mf, { command_id: 'cmd-z', phoneId: 'phone-z' }, adresse());
    expect(full.status).toBe(429);
    expect(await full.json()).toEqual({ ok: false, reason: 'complet' });
    // A phone whose alert is open is told it arrived even when the board is
    // full — because it has.
    expect(await (await post(mf, { command_id: 'cmd-c', phoneId: 'phone-a' }, a)).json()).toEqual({ ok: true, duplicate: true });
    expect(open(await board(mf))).toHaveLength(20);
  }, 30_000);

  it('the phone id stays off the rider door too: a code that replays an alert with no name is told it arrived, never which phone raised it', async () => {
    const mf = spawn();
    const code = await riderWithCode(mf, 'rider-awa');
    expect((await post(mf, { command_id: 'cmd-r', phoneId: 'phone-r-0b6f2a52' })).status).toBe(200);
    const res = await mf.dispatchFetch('http://logistics/rider/sos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${code}` },
      body: JSON.stringify({ command_id: 'cmd-r', hours: 'in_hours', onShift: false, activeCourseId: null, raisedAt: '2026-11-30T17:00:00.000Z' }),
    });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as { duplicate: boolean; incident: Record<string, unknown> };
    expect(answer.duplicate).toBe(true);
    expect(Object.keys(answer.incident), 'the rider door handed back the phone id').not.toContain('phoneId');
    expect(JSON.stringify(answer)).not.toContain('phone-r-0b6f2a52');
  }, 30_000);

  it('no other act or read is reachable without a key, on this path or beside it', async () => {
    const mf = spawn();
    expect((await mf.dispatchFetch('http://logistics/sos/inconnu')).status).toBe(404);
    expect((await post(mf, { command_id: 'c', phoneId: 'p' })).status).toBe(200);
    for (const path of ['/sos/inconnu/ack', '/sos', '/sos/', '/ops/sos']) {
      const res = await mf.dispatchFetch(`http://logistics${path}`, { method: 'POST', body: '{}' });
      expect([401, 404], path).toContain(res.status);
    }
    const ack = await mf.dispatchFetch('http://logistics/ops/sos/ack', {
      method: 'POST',
      body: JSON.stringify({ command_id: 'c', by: 'someone' }),
    });
    expect(ack.status).toBe(401);
    expect(open(await board(mf))).toHaveLength(1);
  }, 30_000);
});
