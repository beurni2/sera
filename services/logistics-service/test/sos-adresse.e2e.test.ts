import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';
import { stockes } from './banc-deux';

/**
 * ═══ AN SOS WITH NO NAME — THREE OPEN PER ADDRESS, AND A « FAUSSE ALERTE » THAT FREES THE PLACE ═══
 *
 * Founder ruling (2026-11-30): « It leaves the phone with no name. One open
 * alert per phone, at most 20 unnamed open at once; past that the sheet says
 * to call Séra. » The door needs no key, so one caller inventing phone ids
 * could fill the twenty places alone and leave a real rider with « plein ».
 * Each caller address may hold at most three open alerts with no name; the
 * founder can mark an alert as a false alarm, which frees its place.
 *
 *   · the order of the rules: a phone already heard is told it arrived, then
 *     three per address, then twenty in all;
 *   · the address is the one Cloudflare names: IPv4 as it is, IPv6 by its
 *     /48, and every request with no address shares one count;
 *   · an answered or false-alarm alert frees its place, and an address with
 *     nothing open keeps no count in storage.
 *
 * The real logistics Worker; every outcome is read back from the founder's
 * own board `GET /ops/sos` or from the object's stored state.
 */

const OPS = 'test-ops-sos-adresse';
const INTAKE = 'test-intake-sos-adresse';
const VERIFY = 'test-verify-sos-adresse';
const T = '2026-12-08T09:00:00.000Z';

type Json = Record<string, unknown>;

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose()));
  live = [];
});

function spawn(): { mf: Miniflare; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'sos-adresse-'));
  const mf = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: dir,
    bindings: { SERA_OPS_SECRET: OPS, SERA_INTAKE_SECRET: INTAKE, SERA_RIDER_VERIFY_SECRET: VERIFY },
  });
  live.push(mf);
  return { mf, dir };
}

let seq = 0;
/** One phone with no code presses the disc, from `adresse` (or no address). */
async function sos(mf: Miniflare, adresse: string | null, commandId = `cmd-adr-${(seq += 1)}`, phoneId = `phone-${commandId}`): Promise<{ status: number; json: Json; commandId: string }> {
  const res = await mf.dispatchFetch('http://logistics/sos/inconnu', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(adresse === null ? {} : { 'CF-Connecting-IP': adresse }) },
    body: JSON.stringify({ command_id: commandId, phoneId, hours: 'in_hours', raisedAt: T }),
  });
  return { status: res.status, json: (await res.json()) as Json, commandId };
}

async function opsPost(mf: Miniflare, path: string, body: unknown): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch(`http://logistics${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${OPS}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

/** The whole book: an answered alert leaves the default read (see sos-historique). */
async function tableau(mf: Miniflare): Promise<Json[]> {
  const res = await mf.dispatchFetch('http://logistics/ops/sos?tout=1', { headers: { Authorization: `Bearer ${OPS}` } });
  expect(res.status).toBe(200);
  return ((await res.json()) as { incidents: Json[] }).incidents;
}

const ADMIS = { status: 200, json: { ok: true, duplicate: false } };
const COMPLET = { status: 429, json: { ok: false, reason: 'complet' } };
const sans = (r: { status: number; json: Json }) => ({ status: r.status, json: r.json });

describe('one caller address holds at most three open alerts with no name — the real Worker', () => {
  it('IPv4: three phones are heard, the fourth is told « complet », a repeat is still told it arrived, another address still gets in', async () => {
    const { mf } = spawn();
    const A = '203.0.113.7';
    const premiers = [await sos(mf, A), await sos(mf, A), await sos(mf, A)];
    for (const r of premiers) expect(sans(r)).toEqual(ADMIS);

    const quatrieme = await sos(mf, A);
    expect(sans(quatrieme), 'a fourth phone at the same address').toEqual(COMPLET);
    // The phone already heard is told it arrived, before any count.
    expect(sans(await sos(mf, A, premiers[2]!.commandId, `phone-${premiers[2]!.commandId}`))).toEqual({ status: 200, json: { ok: true, duplicate: true } });
    expect(sans(await sos(mf, '198.51.100.4')), 'another address').toEqual(ADMIS);

    const ouverts = (await tableau(mf)).filter((r) => r['state'] === 'open').map((r) => r['commandId']);
    expect(ouverts).toHaveLength(4);
    expect(ouverts).not.toContain(quatrieme.commandId);
  }, 120_000);

  it('IPv6: one /48 is one address; another /48 is another', async () => {
    const { mf } = spawn();
    for (const a of ['2001:db8:aa:1::1', '2001:db8:aa:2::5', '2001:db8:aa:ffff::9']) expect(sans(await sos(mf, a))).toEqual(ADMIS);
    expect(sans(await sos(mf, '2001:DB8:AA:3:0:0:0:7')), 'the same /48, written another way').toEqual(COMPLET);
    expect(sans(await sos(mf, '2001:db8:bb::1'))).toEqual(ADMIS);
  }, 120_000);

  it('with no address, every request shares ONE count', async () => {
    const { mf } = spawn();
    for (let i = 0; i < 3; i += 1) expect(sans(await sos(mf, null))).toEqual(ADMIS);
    expect(sans(await sos(mf, null))).toEqual(COMPLET);
    expect(sans(await sos(mf, '192.0.2.10')), 'an address is not the shared count').toEqual(ADMIS);
  }, 120_000);

  it('twenty in all still holds, across addresses', async () => {
    const { mf } = spawn();
    const reponses: { status: number; json: Json }[] = [];
    for (let a = 1; a <= 7; a += 1) for (let i = 0; i < 3; i += 1) reponses.push(sans(await sos(mf, `192.0.2.${a}`)));
    expect(reponses.slice(0, 20).every((r) => r.status === 200)).toBe(true);
    expect(reponses[20]).toEqual(COMPLET);
    expect((await tableau(mf)).filter((r) => r['state'] === 'open')).toHaveLength(20);
  }, 120_000);
});

describe('the founder marks a false alarm; an answered alert frees its place; nothing is kept for an empty address', () => {
  it('« fausse alerte » closes the alert as answered, frees its place, and is told once', async () => {
    const { mf, dir } = spawn();
    const A = '203.0.113.20';
    const [a1, a2, a3] = [await sos(mf, A), await sos(mf, A), await sos(mf, A)];
    expect(sans(await sos(mf, A))).toEqual(COMPLET);
    expect([...stockes(dir, 'sos-adresse:v1:').keys()], 'the address holds a count while it has alerts open').toEqual([`sos-adresse:v1:${A}`]);

    const marque = await opsPost(mf, '/ops/sos/fausse-alerte', { command_id: a1!.commandId, by: 'fondateur' });
    expect(marque.status).toBe(200);
    expect(marque.json).toMatchObject({ ok: true, duplicate: false });
    const ligne = (await tableau(mf)).find((r) => r['commandId'] === a1!.commandId);
    expect(ligne, 'marked, answered by the founder, never the phone kept').toMatchObject({ state: 'acknowledged', acknowledgedBy: 'fondateur', fausseAlerte: true });
    expect(Object.keys(ligne!)).not.toContain('phoneId');
    expect(sans(await sos(mf, A)), 'the place it held is free again').toEqual(ADMIS);

    const encore = await opsPost(mf, '/ops/sos/fausse-alerte', { command_id: a1!.commandId, by: 'fondateur' });
    expect(encore.status).toBe(200);
    expect(encore.json).toMatchObject({ ok: true, duplicate: true });
    expect(await opsPost(mf, '/ops/sos/fausse-alerte', { command_id: 'cmd-personne', by: 'fondateur' })).toEqual({ status: 404, json: { ok: false, reason: 'unknown_incident' } });
    expect((await opsPost(mf, '/ops/sos/fausse-alerte', { command_id: a2!.commandId })).status, 'who marks it is said').toBe(400);

    // An answer frees the place as well.
    expect((await opsPost(mf, '/ops/sos/ack', { command_id: a2!.commandId, by: 'fondateur' })).status).toBe(200);
    expect(sans(await sos(mf, A))).toEqual(ADMIS);
  }, 120_000);

  it('an address with nothing open keeps no count', async () => {
    const { mf, dir } = spawn();
    const A = '203.0.113.30';
    const ids = [(await sos(mf, A)).commandId, (await sos(mf, A)).commandId];
    expect(stockes(dir, 'sos-adresse:v1:').size).toBe(1);
    await opsPost(mf, '/ops/sos/ack', { command_id: ids[0], by: 'fondateur' });
    await opsPost(mf, '/ops/sos/fausse-alerte', { command_id: ids[1], by: 'fondateur' });
    expect([...stockes(dir, 'sos-adresse:v1:').keys()]).toEqual([]);
  }, 120_000);
});
