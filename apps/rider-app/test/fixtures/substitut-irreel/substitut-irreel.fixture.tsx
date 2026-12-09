import { expect, it } from 'vitest';
import { wire, wiredEnv } from '../../rendu';

// Every assertion below PASSES; the walk must still fail, on the stand-in alone.
it('a walk whose custody copy answers a word the real door never says', async () => {
  wiredEnv();
  wire([(path) => (path === '/rider/transit/depart' ? { status: 200, json: { ok: true, invente: 'parti' } } : null)]);
  const res = await globalThis.fetch('http://custody.test/rider/transit/depart', { method: 'POST', body: '{"orderId":"o-1"}' });
  expect(res.status).toBe(200);
});
