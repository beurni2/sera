import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { annulationAncienne } from './annulation-ancienne';

/**
 * ═══ EACH FILE THE RELEASE BEFORE THIS ONE STORED SAYS WHERE IT CAME FROM ═══
 *
 * The rows `enregistre-annulation-ancienne.ts` recorded are what « Retirer »
 * and the cancel tests wake this release on. Their header must let a person
 * check them again: the commit as git reports it in the checkout the recorder
 * ran on, that checkout installed from its own lock, and the two bundles built
 * there — the hashes an independent build of that commit gives.
 */

const BASE = '6642ea3dc4b524b87022a151d81311347b10968d';
const LOCK_BASE = 'bef53202cecef9c03b9936ebbbfe6f53b32249bab0ba4aa6ccdc7d9a9f981783';
const BUNDLES_BASE = {
  logistics: '60f9066b91b84be30611ef2b2328dc1876c2baf241acbdf0a7c5c5ff9ef84df4',
  custody: '43bbc23339d7446bce75d24c01001590809d04bada484a88cf0f17e55a4394b9',
};

const scenarios = readdirSync(join(import.meta.dirname, 'fixtures'))
  .map((n) => /^annulation-ancienne-(.+)\.json$/.exec(n)?.[1])
  .filter((s): s is string => s !== undefined)
  .sort();

describe('each recorded file says where it came from, as git and the build report it', () => {
  it('the eight recorded files are all here', () => {
    expect(scenarios).toHaveLength(8);
  });
  for (const scenario of scenarios) {
    it(scenario, () => {
      const h = annulationAncienne(scenario).header;
      expect(h['base']).toBe(BASE);
      expect(h['commit'], 'the commit, as git reports it').toBe(BASE);
      expect(h['commitVerifiedBy']).toBe('git rev-parse HEAD in the checkout');
      expect(h['installed'], 'installed from its own lock').toMatchObject({ lockfileSha256: LOCK_BASE, installedLockfileSha256: LOCK_BASE });
      expect(String((h['installed'] as Record<string, unknown>)['how'])).toContain('--frozen-lockfile');
      expect(h['bundlesSha256'], 'the two bundles built from that checkout').toEqual(BUNDLES_BASE);
    });
  }
});
