import { describe, expect, it } from 'vitest';
import { rememberedWithSession } from '../src/net/act-model';

/**
 * The session's word on custody as a floor under the phone's memory: a stop
 * that logistics names « livraison » or « retour » for THIS order means custody
 * places the package with the rider. The floor is 'custody_taken' and never
 * more — the session carries custody, not the road — and a memory already
 * higher is never lowered.
 */
const ORDER = 'ord-plancher';

describe('rememberedWithSession', () => {
  it('« livraison » on this order: the package is his, the floor is « custody taken »', () => {
    expect(rememberedWithSession('none', { kind: 'livraison', orderId: ORDER }, ORDER)).toBe('custody_taken');
  });

  it('« retour » on this order: the package is his, the floor is « custody taken »', () => {
    expect(rememberedWithSession('none', { kind: 'retour', orderId: ORDER }, ORDER)).toBe('custody_taken');
  });

  it('« ramassage »: nothing is his yet, memory alone decides', () => {
    expect(rememberedWithSession('none', { kind: 'ramassage', orderId: ORDER }, ORDER)).toBe('none');
    expect(rememberedWithSession('verification_accepted', { kind: 'ramassage', orderId: ORDER }, ORDER)).toBe('verification_accepted');
  });

  it('a stop on another order says nothing about this one', () => {
    expect(rememberedWithSession('none', { kind: 'livraison', orderId: 'ord-autre' }, ORDER)).toBe('none');
  });

  it('no stop, or no course: memory alone decides', () => {
    expect(rememberedWithSession('none', null, ORDER)).toBe('none');
    expect(rememberedWithSession('none', { kind: 'livraison', orderId: ORDER }, null)).toBe('none');
  });

  it('a verification remembered below the floor is raised to it', () => {
    expect(rememberedWithSession('verification_accepted', { kind: 'livraison', orderId: ORDER }, ORDER)).toBe('custody_taken');
  });

  it('a memory above the floor is never lowered — the road and the return stay where the ledger put them', () => {
    for (const stage of ['departed', 'arrived', 'valid_rejection', 'refused_final', 'reschedule', 'return_open'] as const) {
      expect(rememberedWithSession(stage, { kind: 'livraison', orderId: ORDER }, ORDER)).toBe(stage);
      expect(rememberedWithSession(stage, { kind: 'retour', orderId: ORDER }, ORDER)).toBe(stage);
    }
  });
});
