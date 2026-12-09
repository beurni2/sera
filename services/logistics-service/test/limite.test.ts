import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { admis, CLE_SANS_ADRESSE, cleAdresse, cleAppelant, refusLimite, type Limiteur } from '../worker/limite.js';

/**
 * PORTE-TABLEAU-1 — the rider door's ceiling helper on its own: who the
 * caller is, and that the door stays open when the ceiling cannot be asked.
 * The ceiling itself is driven on Miniflare's real binding in
 * porte-livreur-plafond.e2e.
 */

const knock = (ip?: string) =>
  new Request('https://logistics/rider/moi', { method: 'GET', ...(ip !== undefined ? { headers: { 'CF-Connecting-IP': ip } } : {}) });

describe('the rider door\'s ceiling helper', () => {
  it('an IPv6 caller is his first 48 bits, an IPv4 caller is his address, and no address is one shared key', () => {
    expect(cleAdresse('2001:db8:aa:1::1')).toBe('2001:db8:aa::/48');
    expect(cleAdresse('2001:0db8:00aa:0001:ffff:1:2:3')).toBe('2001:db8:aa::/48');
    expect(cleAdresse('2001:db8:aa:2::1'), 'another /64 of the same /48').toBe(cleAdresse('2001:db8:aa:1::1'));
    expect(cleAdresse('2001:db8:ab:1::1'), 'another /48').not.toBe(cleAdresse('2001:db8:aa:1::1'));
    expect(cleAdresse('::1')).toBe('0:0:0::/48');
    expect(cleAdresse('192.0.2.7')).toBe('192.0.2.7');
    expect(cleAdresse('192.0.2.8')).not.toBe(cleAdresse('192.0.2.7'));
    expect(cleAppelant(knock('2001:db8:aa:1::9'))).toBe('2001:db8:aa::/48');
    expect(cleAppelant(knock())).toBe(CLE_SANS_ADRESSE);
  });

  it('the binding\'s answer is the verdict; a binding that throws, or none at all, leaves the door open', async () => {
    const asked: string[] = [];
    const refuse: Limiteur = { limit: async ({ key }) => { asked.push(key); return { success: false }; } };
    const casse: Limiteur = { limit: async () => { throw new Error('binding down'); } };
    expect(await admis(refuse, knock('192.0.2.7'))).toBe(false);
    expect(asked).toEqual(['192.0.2.7']);
    expect(await admis(casse, knock('192.0.2.7'))).toBe(true);
    expect(await admis(undefined, knock('192.0.2.7'))).toBe(true);
  });

  it('the refusal is the rider door\'s own shape, a wait of one minute', async () => {
    const r = refusLimite();
    expect(r.status).toBe(429);
    expect(r.headers.get('Retry-After')).toBe('60');
    expect(await r.json()).toEqual({ ok: false, reason: 'too_many_requests' });
  });

  it('the deploy binds the ceiling under the name the door reads — the name porte-livreur-plafond.e2e drives — at 400 a minute, in Séra\'s own namespace', () => {
    const toml = readFileSync('wrangler.toml', 'utf8').replace(/#.*$/gm, '');
    const blocs = [...toml.matchAll(/\[\[ratelimits\]\]\s*name\s*=\s*"([^"]+)"\s*namespace_id\s*=\s*"([^"]+)"\s*simple\s*=\s*\{\s*limit\s*=\s*(\d+)\s*,\s*period\s*=\s*(\d+)\s*\}/g)]
      .map((m) => ({ name: m[1], namespace: m[2], limit: Number(m[3]), period: Number(m[4]) }));
    expect(blocs).toEqual([{ name: 'LIMITE_PORTE_LIVREUR', namespace: '3002', limit: 400, period: 60 }]);
  });
});
