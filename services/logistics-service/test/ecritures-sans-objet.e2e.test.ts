import { afterEach, describe, expect, it } from 'vitest';
import { LIVREE_KEY, T, VERIFY, banc, commande, confier, coursier, intake, ops, stockes, tableau, type Banc, type Json } from './banc-deux';

/**
 * ═══ A DOOR THAT CHANGES NOTHING SAVES NOTHING — on the real Worker ═══
 *
 * CLAUDE.md §3 Law 7 « Performance budgets are named at E0 and enforced ».
 * Custody asks the dispatch object who a rider is before every rider act,
 * and the founder's console sweeps it every minute. Neither changes the book
 * when there is nothing to change, so neither may re-save its hot values.
 *
 * HOW A SAVE IS SEEN, from outside: the object watches every value it saves
 * (the 1 MiB bound) and, while one is past it, every save re-dates the
 * founder's storage alert. So with one value past the bound, the alert's
 * date says whether a save ran — read on the founder's own door
 * (`/ops/stockage`), which reads the stored alert.
 *
 * A record the request itself wrote (a waiting offer ended by its order's
 * cancel) is stored by that same request, never left in memory.
 */

let ouverts: Banc[] = [];
afterEach(async () => {
  await Promise.all(ouverts.map((b) => b.fermer()));
  ouverts = [];
});

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function dateAlerte(b: Banc): Promise<unknown> {
  const alertes = (await ops(b, '/ops/stockage')).json['alertes'] as Json[];
  return alertes.find((a) => a['key'] === 'snap:registry:v1')?.['at'];
}

/** A world where one stored value is past the watch, and a rider with his code. */
async function monde(tag: string): Promise<{ b: Banc; code: string; R: string }> {
  const b = banc();
  ouverts.push(b);
  expect((await ops(b, '/ops/riders', { riderId: `rider-lourd-${tag}`, displayName: 'y'.repeat(1_200_000), phoneAlias: tag })).status).toBe(200);
  const R = `rider-${tag}`;
  const code = await coursier(b, R, tag);
  expect(await dateAlerte(b), 'one value is past the watch').toEqual(expect.any(String));
  return { b, code, R };
}

describe('the dispatch object saves only when something changed', () => {
  it('custody\'s rider-code check, asked again and again, saves nothing', async () => {
    const { b, code, R } = await monde('ecr-code');
    const avant = await dateAlerte(b);
    for (let i = 0; i < 5; i += 1) {
      await pause(15);
      const res = await b.logistics.dispatchFetch('http://logistics/verify/rider-code', {
        method: 'POST', headers: { Authorization: `Bearer ${VERIFY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
      });
      expect(await res.json()).toEqual({ ok: true, riderId: R });
    }
    expect(await dateAlerte(b), 'no save ran').toBe(avant);
  }, 60_000);

  it('custody\'s alert, sent and sent again, is stored once on its own and saves nothing else', async () => {
    const { b } = await monde('ecr-alerte');
    const avant = await dateAlerte(b);
    const since = new Date(Date.now() - 5 * 60_000).toISOString();
    const alerte = {
      name: 'reconciliation.alert.v1',
      envelope: { command_id: 'alerte-ecr-1', correlation_id: 'corr-ecr-1', aggregateVersion: 0, actor: 'custody-service:ops-monitor', serverTime: since, version: '1' },
      payload: { scenario: 'message_not_delivered', order_id: 'ord-ecr-alerte', message: 'livraison' },
    };
    const reponses: unknown[] = [];
    for (let i = 0; i < 2; i += 1) {
      await pause(15);
      const res = await b.logistics.dispatchFetch('http://logistics/produce/alerte', {
        method: 'POST', headers: { Authorization: `Bearer ${LIVREE_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify(alerte),
      });
      reponses.push(await res.json());
    }
    expect(reponses).toEqual([{ ok: true, duplicate: false }, { ok: true, duplicate: true }]);
    expect(((await ops(b, '/ops/alertes')).json['alertes'] as Json[]).map((a) => a['orderId']), 'the alert itself is stored').toContain('ord-ecr-alerte');
    expect(await dateAlerte(b), 'no save ran').toBe(avant);
  }, 60_000);

  it('the minute sweep that finds nothing saves nothing; one that gives a course back saves it, and it survives a restart', async () => {
    const { b, R } = await monde('ecr-balai');
    const avant = await dateAlerte(b);
    for (let i = 0; i < 3; i += 1) {
      await pause(15);
      expect((await ops(b, '/ops/expire-due', {})).json).toMatchObject({ ok: true, expiredLeases: [], requeued: [] });
    }
    expect(await dateAlerte(b), 'an empty sweep saves nothing').toBe(avant);

    // Control: an offer nobody accepted, past its five minutes.
    const O = 'ord-ecr-balai';
    const taskId = await commande(b, [O], 'ecr-balai');
    await confier(b, taskId, R, 'ecr-balai');
    const pleine = await ops(b, '/ops/expire-due', { nowIso: new Date(Date.now() + 6 * 60_000).toISOString() });
    expect((pleine.json['requeued'] as Json[]).map((r) => r['taskId'])).toEqual([taskId]);
    await b.redemarrer();
    const board = await tableau(b);
    expect((board['queued'] as Json[]).map((q) => q['taskId']), 'the course given back was saved').toEqual([taskId]);
    expect(board['assignments']).toEqual([]);
  }, 60_000);

  it('a cancel that ends its order\'s waiting offer stores the order\'s record and its 30-day finder in that same request; the sweep after it gives nothing back', async () => {
    const { b, R } = await monde('ecr-fiche');
    const O = 'ord-ecr-fiche';
    const taskId = await commande(b, [O], 'ecr-fiche');
    await confier(b, taskId, R, 'ecr-fiche');
    expect((await intake(b, '/intake/funding', { orderId: O, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: T })).status).toBe(200);
    // Asked of the store straight after that one request: no other request ran since.
    const fiche = stockes(b.dir, `course:v1:${O}`).get(`course:v1:${O}`) as { tasks: [string, Json][] } | undefined;
    expect(fiche?.tasks.map(([id]) => id), 'the order\'s record, stored').toContain(taskId);
    expect([...stockes(b.dir, 'course-efface:v1:').keys()].filter((k) => k.endsWith(`:${O}`)), 'its 30-day finder, stored').toHaveLength(1);
    // The offer ended at the cancel: past its five minutes, the sweep finds nothing of it.
    const balai = await ops(b, '/ops/expire-due', { nowIso: new Date(Date.now() + 6 * 60_000).toISOString() });
    expect((balai.json['requeued'] as Json[]).map((r) => r['taskId'])).toEqual([]);
  }, 60_000);
});
