import { describe, expect, it } from 'vitest';
import { riderManifestFromBody } from '../src/net/rider-session';

/**
 * Séra R4 (R12): the custody line on the waiting screen reads what logistics
 * says it could and could not check. A read Séra could not make — a package
 * marked « inconnue », or a manifest that did not arrive whole — is never
 * « Aucun colis sous votre garde. ». The door always sends a manifest with
 * its readings (`riderView` in the logistics service); anything less is a
 * read that failed, not an empty hand.
 */

const manifest = (readings: unknown, inventory: unknown = []): Record<string, unknown> => ({
  manifest: { id: 'man-r', riderId: 'r', version: 1, status: 'active', orderedStops: [], stops: [], currentStop: null, custodyInventory: inventory, custodyReadings: readings },
});

describe('custody read on the session (R12)', () => {
  it('a whole manifest with nothing unknown is a real « none »', () => {
    expect(riderManifestFromBody(manifest([])).custodyInconnue).toBe(false);
    expect(riderManifestFromBody(manifest([{ orderId: 'o', reading: 'coursier', asOf: null }], ['p'])).custodyInconnue).toBe(false);
  });

  it('a package Séra could not place is unknown', () => {
    expect(riderManifestFromBody(manifest([{ orderId: 'o', reading: 'inconnue', asOf: null }])).custodyInconnue).toBe(true);
  });

  it('a manifest that did not arrive, or arrived without its readings, is unknown — never zero', () => {
    expect(riderManifestFromBody({}).custodyInconnue).toBe(true);
    expect(riderManifestFromBody({ manifest: null }).custodyInconnue).toBe(true);
    expect(riderManifestFromBody({ manifest: 'x' }).custodyInconnue).toBe(true);
    expect(riderManifestFromBody(manifest(undefined)).custodyInconnue).toBe(true);
    expect(riderManifestFromBody(manifest([], 'x')).custodyInconnue).toBe(true);
  });
});
