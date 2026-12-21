import { beforeEach, describe, expect, it } from 'vitest';

/**
 * The live desks read the board again when the window comes back to the front
 * — at most once a minute, and never while he is typing in one of their
 * fields. Pure, so the rule is proven without a browser; the browser walk
 * (`e2e/relecture.wired.spec.ts`) proves the screen asks it, desk by desk.
 *
 * The rule is looked up rather than imported by name, so a console without it
 * fails on the sentence below instead of on a missing file.
 */
const regle = await import('../src/relecture').catch(() => null);

const LU = Date.parse('2026-12-21T09:00:00.000Z');
const MINUTE = 60_000;

describe('the window comes back: a desk reads again at most once a minute, never under his typing', () => {
  beforeEach(() => {
    expect(regle?.relireAuRetour, 'the desks have a rule for the window coming back').toBeTypeOf('function');
  });

  it('within a minute of its last read it does not ask again — one return, one read, however many events the browser fires', () => {
    expect(regle!.relireAuRetour(LU, LU, false)).toBe(false);
    expect(regle!.relireAuRetour(LU, LU + MINUTE - 1, false)).toBe(false);
  });

  it('a minute after its last read, it reads again', () => {
    expect(regle!.relireAuRetour(LU, LU + MINUTE, false)).toBe(true);
    expect(regle!.relireAuRetour(LU, LU + 120 * MINUTE, false)).toBe(true);
  });

  it('never while he is typing in one of its fields, however long ago it read', () => {
    expect(regle!.relireAuRetour(LU, LU + MINUTE, true)).toBe(false);
    expect(regle!.relireAuRetour(LU, LU + 120 * MINUTE, true)).toBe(false);
  });
});
