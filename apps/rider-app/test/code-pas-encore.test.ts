import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CustodyAnswer } from '../src/net/custody-acts';
import { dropOutcome, verifyOutcome } from '../src/net/act-model';

/**
 * A code custody does not hold yet is a WAITING truth for the rider, never a
 * wrong code: the buyer's code (`drop_code_not_yet`) and the pickup code
 * (`pickup_code_not_yet`) each get their own sentence and the waiting tone —
 * the tone the screen reads to make the next tap a fresh act. A code that is
 * armed and wrong keeps its own sentence.
 */

const ref = (reason: string): CustodyAnswer => ({ kind: 'refused', reason });

const appDir = join(new URL('.', import.meta.url).pathname, '..');
interface CatEntry { key: string; fr: string; register: string; screenClass: string }
const catalog: CatEntry[] = JSON.parse(readFileSync(join(appDir, 'i18n/catalog.json'), 'utf8'));
const byKey = new Map(catalog.map((e) => [e.key, e]));

describe('a code still on its way is told as waiting', () => {
  it('the buyer\'s code custody does not hold yet: its own sentence, waiting', () => {
    expect(dropOutcome(ref('drop_code_not_yet'))).toEqual({ title: 'delivery.code_pas_encore', hint: 'delivery.code_pas_encore_hint', tone: 'waiting' });
  });
  it('the pickup code custody does not hold yet: its own sentence, waiting', () => {
    expect(verifyOutcome(ref('pickup_code_not_yet'))).toEqual({ title: 'verify.code_pas_encore', hint: 'verify.code_pas_encore_hint', tone: 'waiting' });
  });
  it('the four lines are in the catalog, in the neutral register', () => {
    for (const [key, screenClass] of [
      ['delivery.code_pas_encore', 'status'],
      ['delivery.code_pas_encore_hint', 'instruction'],
      ['verify.code_pas_encore', 'status'],
      ['verify.code_pas_encore_hint', 'instruction'],
    ] as const) {
      expect(byKey.get(key), key).toMatchObject({ register: 'neutral', screenClass });
    }
    // The pickup hint names what the rider does again: R25's own button,
    // « Réessayer » (Séra R4 phase 4 — the answer has its own screen now).
    expect(byKey.get('verify.code_pas_encore_hint')?.fr).toContain('réessayez');
    expect(byKey.get('verify.reessayer')?.fr).toBe('Réessayer');
  });
});

describe('the code sentences that stand', () => {
  it('an armed, wrong buyer\'s code is still « not the right code », and a refusal', () => {
    expect(dropOutcome(ref('drop_code_refused'))).toEqual({ title: 'delivery.wrong_code', hint: 'delivery.wrong_code_hint', tone: 'refused' });
  });
  it('an armed, wrong pickup code is still a refusal', () => {
    expect(verifyOutcome(ref('pickup_code_refused'))).toEqual({ title: 'acts.refused', hint: 'acts.refused_hint', tone: 'refused' });
  });
  it('the locked code is still waiting', () => {
    expect(dropOutcome(ref('drop_code_locked'))).toEqual({ title: 'delivery.code_bloque', hint: 'delivery.code_bloque_hint', tone: 'waiting' });
  });
});
