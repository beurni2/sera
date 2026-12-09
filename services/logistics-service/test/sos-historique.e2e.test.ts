import { afterEach, describe, expect, it } from 'vitest';
import { LIVREE_KEY, banc, ops, type Banc, type Json } from './banc-deux';

/**
 * ═══ THE FOUNDER'S SOS AND ALERT READS CARRY WHAT IS OPEN — HISTORY ON ASKING ═══
 *
 * SE7.1 « persistent signal until ack »: an open SOS stays on the board until
 * a human answers it. Answered ones were kept on every read, so each read
 * grew with every SOS ever answered, though the founder's console shows only
 * the open ones. Now:
 *
 *   · `GET /ops/sos` answers the OPEN incidents, newest first, as before;
 *   · `GET /ops/sos?tout=1` answers the whole book as before — open first,
 *     then the answered ones, so the drill can still measure an answer's time;
 *   · `GET /ops/alertes` keeps answering the open alerts only, and stays right
 *     across a restart: what was closed stays closed, what came after shows.
 *
 * The real logistics Worker; every row is read back from the founder's door.
 */

let b: Banc | undefined;
afterEach(async () => {
  await b?.fermer();
  b = undefined;
});

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function sos(b: Banc, commandId: string): Promise<void> {
  const res = await b.logistics.dispatchFetch('http://logistics/sos/inconnu', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': `192.0.2.${commandId.length}` },
    body: JSON.stringify({ command_id: commandId, phoneId: `phone-${commandId}`, hours: 'in_hours', raisedAt: '2026-12-08T09:00:00.000Z' }),
  });
  expect(res.status).toBe(200);
  await res.text();
}

async function alerte(b: Banc, orderId: string): Promise<void> {
  const res = await b.logistics.dispatchFetch('http://logistics/produce/alerte', {
    method: 'POST',
    headers: { Authorization: `Bearer ${LIVREE_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'reconciliation.alert.v1',
      envelope: { command_id: `alerte-${orderId}`, correlation_id: `corr-${orderId}`, aggregateVersion: 0, actor: 'custody-service:ops-monitor', serverTime: new Date(Date.now() - 60_000).toISOString(), version: '1' },
      payload: { scenario: 'message_not_delivered', order_id: orderId, message: 'livraison' },
    }),
  });
  expect(await res.json()).toMatchObject({ ok: true });
}

const commandes = (rows: Json[]) => rows.map((r) => [r['commandId'], r['state']]);
const ouvertes = async (b: Banc) => ((await ops(b, '/ops/alertes')).json['alertes'] as Json[]).map((a) => a['orderId']).sort();

describe('the SOS read carries the open incidents; the whole book on asking — the real Worker', () => {
  it('answered incidents leave the default read and stay in the history, open first', async () => {
    b = banc();
    for (const id of ['sos-h-1', 'sos-h-22', 'sos-h-333']) {
      await sos(b, id);
      await pause(5);
    }
    expect((await ops(b, '/ops/sos/ack', { command_id: 'sos-h-22', by: 'fondateur' })).status).toBe(200);

    const parDefaut = (await ops(b, '/ops/sos')).json['incidents'] as Json[];
    expect(commandes(parDefaut), 'open only, newest first').toEqual([['sos-h-333', 'open'], ['sos-h-1', 'open']]);
    const tout = (await ops(b, '/ops/sos?tout=1')).json['incidents'] as Json[];
    expect(commandes(tout), 'the whole book, open first').toEqual([['sos-h-333', 'open'], ['sos-h-1', 'open'], ['sos-h-22', 'acknowledged']]);
    expect(tout[2], 'its answer time is still measured').toMatchObject({ acknowledgedBy: 'fondateur', ackSeconds: expect.any(Number) });

    // After a restart the same.
    await b.redemarrer();
    expect(commandes((await ops(b, '/ops/sos')).json['incidents'] as Json[])).toEqual([['sos-h-333', 'open'], ['sos-h-1', 'open']]);
    expect(((await ops(b, '/ops/sos?tout=1')).json['incidents'] as Json[]).length).toBe(3);
  }, 120_000);
});

describe('the alerts read stays right across a restart — the real Worker', () => {
  it('closed stays closed, open stays open, and what comes after shows', async () => {
    b = banc();
    for (const o of ['ord-ah-1', 'ord-ah-2', 'ord-ah-3']) await alerte(b, o);
    const ids = ((await ops(b, '/ops/alertes')).json['alertes'] as Json[]).map((a) => a['id'] as string);
    expect(ids).toHaveLength(3);
    expect((await ops(b, '/ops/alertes/ack', { id: ids.find((i) => i.includes('ord-ah-2')), by: 'fondateur' })).status).toBe(200);
    expect(await ouvertes(b)).toEqual(['ord-ah-1', 'ord-ah-3']);

    await b.redemarrer();
    expect(await ouvertes(b), 'after a restart').toEqual(['ord-ah-1', 'ord-ah-3']);
    await alerte(b, 'ord-ah-4');
    await alerte(b, 'ord-ah-2');
    expect(await ouvertes(b), 'a new one shows; the closed one sent again stays closed').toEqual(['ord-ah-1', 'ord-ah-3', 'ord-ah-4']);
    expect((await ops(b, '/ops/alertes/ack', { id: ids.find((i) => i.includes('ord-ah-1')), by: 'fondateur' })).status).toBe(200);
    expect(await ouvertes(b)).toEqual(['ord-ah-3', 'ord-ah-4']);
  }, 120_000);
});
