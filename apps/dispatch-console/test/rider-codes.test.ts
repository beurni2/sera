import { beforeEach, describe, expect, it } from 'vitest';
import {
  CODES_IDLE,
  actSettled,
  actStart,
  annulerQuestion,
  codesView,
  demanderRemplace,
  demanderRetrait,
  dismissCode,
  mintAvis,
  mintAvisKey,
  refuseAct,
  type RiderRow,
} from '../src/rider-codes';
import { t } from '../src/i18n';

/**
 * SE-LIVE-4e — the rider code desk's decisions. Pure, so every state is
 * testable without a browser or a server.
 */

const rider = (riderId: string, hasCode: boolean): RiderRow => ({
  riderId,
  displayName: riderId,
  hasCode,
  certified: true,
});

describe('what the desk shows', () => {
  it('has a designed state for every answer, never a blank table', () => {
    expect(codesView({ kind: 'loading' })?.kind).toBe('loading');
    expect(codesView({ kind: 'failed' })?.kind).toBe('failed');
    expect(codesView({ kind: 'ok', riders: [] })?.kind).toBe('empty');
    expect(codesView({ kind: 'ok', riders: [rider('r1', false)] })?.kind).toBe('liste');
  });

  it('⚠ a refused key never renders as a section', () => {
    // One door, one sentence. Rendering a « failed » table under a bad key
    // would tell the founder the service is broken when his key is simply
    // wrong — and he would go looking in the wrong place.
    expect(codesView({ kind: 'bad_key' })).toBeNull();
  });

  it('every message it names is a real catalog string', () => {
    for (const read of [{ kind: 'loading' }, { kind: 'failed' }, { kind: 'ok', riders: [] }] as const) {
      const view = codesView(read);
      const message = view !== null && 'message' in view ? view.message : '';
      expect(t(message), message).not.toBe(message); // resolved, not echoed back
    }
  });
});

describe('⚠ the mint warning, before the tap', () => {
  const roster = [rider('rider-issa', true), rider('rider-awa', false)];

  it('warns that a new code KILLS the one the rider is using', () => {
    // A rider mid-course whose code is replaced is locked out of their own
    // custody acts — they cannot verify a pickup or register a seal.
    expect(mintAvis(roster, 'rider-issa')).toBe('remplace');
    expect(t(mintAvisKey('remplace'))).toContain('remplace');
  });

  it('says an unregistered id is unregistered, instead of letting the server refuse', () => {
    expect(mintAvis(roster, 'rider-typo')).toBe('inconnu');
  });

  it('and the plain case is plain', () => {
    expect(mintAvis(roster, 'rider-awa')).toBe('pret');
  });

  it('ignores stray whitespace, which is what a paste actually carries', () => {
    expect(mintAvis(roster, '  rider-awa  ')).toBe('pret');
  });
});

describe('⚠ a live one-time code blocks every other act', () => {
  it('refuses the next act while the code is still on screen, and says why', () => {
    // The plaintext exists nowhere else — the server hands it over once. A tap
    // that silently destroyed it mid-handover is the finding the Boutik+ desk
    // already paid for.
    const showing = actSettled(
      actStart(CODES_IDLE, 'mint') as never,
      'mint',
      { ok: true, riderId: 'rider-awa', code: 'SR-AAAA-BBBB-CCCC' },
    );
    expect(showing.nouveau?.code).toBe('SR-AAAA-BBBB-CCCC');
    expect(refuseAct(showing)).toBe('codes.notez_dabord');
    expect(actStart(showing, 'revoke:rider-issa')).toBeNull();
    // …and it clears only when the founder says so.
    expect(refuseAct(dismissCode(showing))).toBeNull();
  });

  it('refuses a second act while one is in flight', () => {
    const busy = actStart(CODES_IDLE, 'mint') as never;
    expect(refuseAct(busy)).toBe('codes.un_acte');
    expect(actStart(busy, 'mint')).toBeNull();
  });

  it('⚠ a late answer cannot resurrect a card the founder dismissed', () => {
    const busy = actStart(CODES_IDLE, 'mint') as never;
    const dismissed = dismissCode(actSettled(busy, 'mint', { ok: true, riderId: 'r', code: 'SR-1' }));
    // The same act settling twice (a retried promise) must not put the code back.
    expect(actSettled(dismissed, 'mint', { ok: true, riderId: 'r', code: 'SR-1' }).nouveau).toBeNull();
  });

  it('a revoke shows no card — there is no plaintext to show', () => {
    const busy = actStart(CODES_IDLE, 'revoke:rider-issa') as never;
    const done = actSettled(busy, 'revoke:rider-issa', { ok: true, riderId: 'rider-issa' });
    expect(done.nouveau).toBeNull();
    expect(done.echec).toBeNull();
  });

  it('⚠ a failure names its own act, so the wrong row cannot light up', () => {
    // Namespaced, so a rider literally named « mint » cannot collide.
    const busy = actStart(CODES_IDLE, 'revoke:mint') as never;
    const failed = actSettled(busy, 'revoke:mint', { ok: false });
    expect(failed.echec).toBe('revoke:mint');
    expect(failed.busy).toBeNull();
  });

  it('a code change refused because the rider still carries says so, and only that refusal does', () => {
    const porte = actSettled(actStart(CODES_IDLE, 'revoke:rider-issa') as never, 'revoke:rider-issa', { ok: false, reason: 'rider_carrying' });
    expect(porte.echec).toBe('revoke:rider-issa');
    expect(porte.porte).toBe(true);
    expect(actSettled(actStart(CODES_IDLE, 'mint') as never, 'mint', { ok: false, reason: 'rider_carrying' }).porte).toBe(true);
    expect(t('codes.porte_encore')).toBe('Ce coursier a encore une course ou un colis. Son code ne peut pas changer avant la fin.');
    for (const reason of ['unknown_rider', undefined]) {
      const autre = actSettled(actStart(CODES_IDLE, 'mint') as never, 'mint', { ok: false, reason });
      expect(autre.echec).toBe('mint');
      expect(autre.porte).toBeUndefined();
    }
    // The next act starts clean.
    expect(actStart(porte, 'mint')?.porte).toBeUndefined();
  });
});

describe('⚠ a live code is replaced only on a second word', () => {
  // A new code replaces the rider's own at once — the old one stops opening
  // Séra for him. So the row asks before minting.
  const issa = rider('rider-issa', true);
  const awa = rider('rider-awa', false);

  beforeEach(() => {
    // Asserted, not assumed: a desk without these steps fails on this sentence.
    expect(demanderRemplace, 'the row asks before replacing a live code').toBeTypeOf('function');
    expect(annulerQuestion, 'and the question has its « Annuler »').toBeTypeOf('function');
  });

  it('« Donner un code » on a rider whose code is live opens the question, and nothing starts', () => {
    const question = demanderRemplace(CODES_IDLE, issa);
    expect(question?.remplace).toBe('rider-issa');
    expect(question?.busy, 'nothing is minted until « Oui, remplacer »').toBeNull();
    expect(t('codes.avis_remplace')).toBe("Attention : ce coursier a déjà un code. Le nouveau remplace l'ancien tout de suite.");
    expect(t('codes.remplacer_confirmer')).toBe('Oui, remplacer');
  });

  it('a rider with no live code has nothing to lose: no question, the mint starts at once', () => {
    expect(demanderRemplace(CODES_IDLE, awa)).toBeNull();
  });

  it('« Annuler » mints nothing and gives the row back as it was', () => {
    const question = demanderRemplace(CODES_IDLE, issa);
    expect(question).not.toBeNull();
    expect(annulerQuestion(question as never)).toEqual(CODES_IDLE);
  });

  it('« Oui, remplacer » starts the one mint, and nothing on the desk can act again until it answers', () => {
    const started = actStart(demanderRemplace(CODES_IDLE, issa) as never, 'mint');
    expect(started?.busy).toBe('mint');
    expect(actStart(started as never, 'mint'), 'one mint, never two').toBeNull();
    expect(annulerQuestion(started as never), 'nothing to call back once the mint is on the wire').toEqual(started);
    expect(demanderRemplace(started as never, issa), 'no new question while it runs').toEqual(started);
    const done = actSettled(started as never, 'mint', { ok: true, riderId: 'rider-issa', code: 'SR-ISSA-NOUV-CODE' });
    expect(done.remplace, 'the question closes with the answer').toBeUndefined();
    expect(done.nouveau?.code).toBe('SR-ISSA-NOUV-CODE');
  });

  it('a refused replace closes the question and says why; the row can ask again', () => {
    const started = actStart(demanderRemplace(CODES_IDLE, issa) as never, 'mint');
    const refused = actSettled(started as never, 'mint', { ok: false, reason: 'rider_carrying' });
    expect(refused.remplace).toBeUndefined();
    expect(refused.porte).toBe(true);
    expect(demanderRemplace(refused, issa)?.remplace).toBe('rider-issa');
  });

  it('no question opens over a code still on screen', () => {
    const showing = actSettled(actStart(CODES_IDLE, 'mint') as never, 'mint', { ok: true, riderId: 'rider-awa', code: 'SR-AWAA-PREM-CODE' });
    expect(demanderRemplace(showing, issa)).toEqual(showing);
    expect(demanderRetrait(showing, issa)).toEqual(showing);
  });

  it('SECOND-TAP-1 — « Retirer le code » asks too: nothing starts, « Annuler » gives the row back, « Oui, retirer » starts the one cut and its answer closes the question', () => {
    const question = demanderRetrait(CODES_IDLE, issa);
    expect(question).toEqual({ ...CODES_IDLE, retrait: 'rider-issa' });
    expect(annulerQuestion(question)).toEqual(CODES_IDLE);
    expect(t('codes.avis_retrait')).toBe('Attention : sans code, ce coursier ne peut plus entrer dans Séra. Vous pourrez lui en donner un nouveau.');
    expect(t('codes.retirer_confirmer')).toBe('Oui, retirer');

    const started = actStart(question, 'revoke:rider-issa');
    expect(started, 'the question stays in his row, locked').toEqual({ busy: 'revoke:rider-issa', nouveau: null, echec: null, retrait: 'rider-issa' });
    expect(annulerQuestion(started as never), 'nothing to call back once it is on the wire').toEqual(started);
    expect(demanderRetrait(started as never, awa), 'no new question while it runs').toEqual(started);
    expect(actSettled(started as never, 'revoke:rider-issa', { ok: true, riderId: 'rider-issa' })).toEqual(CODES_IDLE);
    const refused = actSettled(started as never, 'revoke:rider-issa', { ok: false, reason: 'rider_carrying' });
    expect(refused.retrait).toBeUndefined();
    expect(refused.porte).toBe(true);
  });
});
