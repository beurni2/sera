import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, it } from 'vitest';

/**
 * ═══ BOUTIK+'S « WAS THE PICKUP CODE ACCEPTED? » — WHO MAY ASK, AND IN WHAT SHAPE ═══
 *
 * Canon 3.43.0, message 11: `PickupStateAskV1` — « The ask names the order
 * only — no code, no rider, no command ». Boutik+ asks it, so it opens to the
 * keys that open the stall code check: Boutik+'s own intake key, that key's
 * next value while it changes, and the shared intake key while the founder
 * keeps it (CLES-PRODUCTEURS-1). Shop+'s key is another producer's and the
 * founder's ops key is not an intake key: each gets the one uniform 401.
 *
 * A body that is not the canon ask is refused as the stall code check refuses
 * one: `400 { ok: false, reason: 'malformed' }`, naming the field the shape
 * refuses where there is one. Another method keeps the intake door's answer
 * for a path it does not serve.
 *
 * The real Worker under Miniflare, every intake key set apart, no custody
 * bound: an order the book holds nothing for is answered without custody.
 * Every line the Worker writes is captured, so the request line can be asked
 * for the door's own name.
 */

const OPS = 'test-ops-etat-cles';
const PARTAGEE = 'test-intake-partagee-etat-cles';
const SHOP = 'test-intake-shop-etat-cles';
const SHOP_SUIVANTE = 'test-intake-shop-suivante-etat-cles';
const BOUTIK = 'test-intake-boutik-etat-cles';
const BOUTIK_SUIVANTE = 'test-intake-boutik-suivante-etat-cles';
const INCONNUE = { status: 404, json: { ok: false, reason: 'inconnue' } };
const REFUS = { status: 401, json: { error: 'unauthorized' } };

type Json = Record<string, unknown>;

let live: Miniflare[] = [];
afterEach(async () => {
  await Promise.all(live.map((m) => m.dispose()));
  live = [];
});

function spawn(journal: string[]): Miniflare {
  const mf = new Miniflare({
    modules: true,
    scriptPath: 'dist-worker/worker.mjs',
    durableObjects: { LOGISTICS: 'LogisticsDO' },
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'etat-cles-')),
    bindings: {
      SERA_OPS_SECRET: OPS,
      SERA_INTAKE_SECRET: PARTAGEE,
      SERA_INTAKE_SHOP_SECRET: SHOP,
      SERA_INTAKE_SHOP_SECRET_NEXT: SHOP_SUIVANTE,
      SERA_INTAKE_BOUTIK_SECRET: BOUTIK,
      SERA_INTAKE_BOUTIK_SECRET_NEXT: BOUTIK_SUIVANTE,
    },
    structuredWorkerdLogs: true,
    handleStructuredLogs: ({ message }: { message: string }) => {
      journal.push(message);
    },
  });
  live.push(mf);
  return mf;
}

async function demander(mf: Miniflare, cle: string | null, corps: string | null, method = 'POST'): Promise<{ status: number; json: Json }> {
  const res = await mf.dispatchFetch('http://logistics/intake/ramassage/etat', {
    method,
    headers: { 'Content-Type': 'application/json', ...(cle === null ? {} : { Authorization: `Bearer ${cle}` }) },
    ...(corps === null ? {} : { body: corps }),
  });
  const texte = await res.text();
  let json: Json = {};
  try {
    json = JSON.parse(texte) as Json;
  } catch {
    json = { __brut: texte.slice(0, 120) };
  }
  return { status: res.status, json };
}

const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
function lignes(journal: string[]): Json[] {
  return journal.flatMap((m) => {
    try {
      const v = JSON.parse(m) as unknown;
      return v !== null && typeof v === 'object' && !Array.isArray(v) ? [v as Json] : [];
    } catch {
      return [];
    }
  });
}

describe('the pickup-state door opens to Boutik+\'s keys alone — the real Worker', () => {
  it('Boutik+\'s key, its next value and the shared key reach the door; Shop+\'s key, its next value, the ops key, a wrong key and none get the one 401', async () => {
    const journal: string[] = [];
    const mf = spawn(journal);
    const ask = JSON.stringify({ orderId: 'ord-etat-cles-jamais-vue' });
    for (const [qui, cle] of [['Boutik+', BOUTIK], ['Boutik+ next', BOUTIK_SUIVANTE], ['the shared key', PARTAGEE]] as const) {
      expect(await demander(mf, cle, ask), qui).toEqual(INCONNUE);
    }
    for (const [qui, cle] of [['Shop+', SHOP], ['Shop+ next', SHOP_SUIVANTE], ['the ops key', OPS], ['a wrong key', 'pas-une-cle'], ['no key', null]] as const) {
      expect(await demander(mf, cle, ask), qui).toEqual(REFUS);
    }
    // The service's own line names the door, never the path as it came in.
    const requetes = (): Json[] => lignes(journal).filter((l) => l['msg'] === 'request');
    for (let i = 0; i < 40 && requetes().length < 8; i += 1) await pause(50);
    expect(requetes().map((l) => l['route'])).toEqual(Array.from({ length: 8 }, () => '/intake/ramassage/etat'));
  }, 60_000);

  it('a body that is not the canon ask is refused 400 malformed, naming the field the shape refuses; another method keeps the intake door\'s 404', async () => {
    const mf = spawn([]);
    const MAL = { status: 400, json: { ok: false, reason: 'malformed' } };
    const champ = (field: string) => ({ status: 400, json: { ok: false, reason: 'malformed', field } });
    const cas: [string, string | null, unknown][] = [
      ['no body', null, MAL],
      ['unreadable JSON', '{"orderId":', MAL],
      ['a list', '[]', MAL],
      ['no order', '{}', champ('orderId')],
      ['an empty order', JSON.stringify({ orderId: '' }), champ('orderId')],
      ['an order with spaces around it', JSON.stringify({ orderId: ' ord-etat-cles-1' }), champ('orderId')],
      ['an order that is a number', JSON.stringify({ orderId: 7 }), champ('orderId')],
      ['a code beside the order', JSON.stringify({ orderId: 'ord-etat-cles-1', code: 'ABC-DEF' }), champ('code')],
      ['a command beside the order', JSON.stringify({ orderId: 'ord-etat-cles-1', command_id: 'c-1' }), champ('command_id')],
    ];
    for (const [quoi, corps, attendu] of cas) {
      expect(await demander(mf, BOUTIK, corps), quoi).toEqual(attendu);
    }
    expect(await demander(mf, BOUTIK, null, 'GET'), 'a GET').toEqual({ status: 404, json: { ok: false, reason: 'not_found' } });
  }, 60_000);
});
