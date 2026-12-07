import { describe, expect, it } from 'vitest';
import { deliveryChainOf, evidenceHeld, type CustodyAnswer } from '../src/net/custody-acts';
import {
  absenceWindow,
  buyerRefusalRecorded,
  dropDone,
  dropOutcome,
  evidenceIsHeld,
  evidenceOutcome,
  expireOutcome,
  inspectionIsHeld,
  inspectionOutcome,
  returnOpenOutcome,
} from '../src/net/act-model';
import { subtleSha256Hex } from '../src/net/evidence-capture';

/**
 * RIDER-DELIVERY-SCREEN — the pure halves of the delivery act, executed.
 * The full road (verify → seal → evidence → founder decides → drop → the
 * LEDGER names the customer) runs against the REAL Worker in
 * custody-service/test/rider-path.e2e.test.ts, composing the bundle from the
 * begin answer's chain exactly as the screen does. What is pinned HERE is
 * every sentence the rider can be told, and the hash that signs the photo.
 */

const rec = (body: Record<string, unknown>): CustodyAnswer => ({ kind: 'recorded', duplicate: false, body });
const ref = (reason: string): CustodyAnswer => ({ kind: 'refused', reason });

describe('deliveryChainOf — the begin answer names what the phone now holds', () => {
  it('reads the chain, identifiers only', () => {
    expect(deliveryChainOf(rec({ status: 'custody_with_courier', chain: { task_id: 't-1', package_id: 'p-1' } })))
      .toEqual({ taskId: 't-1', packageId: 'p-1' });
  });
  it('an answer without it is an honest null — an old Worker, a replayed pre-upgrade command, garbage', () => {
    for (const bad of [
      rec({ status: 'custody_with_courier' }),
      rec({ chain: { task_id: '', package_id: 'p' } }),
      rec({ chain: { task_id: 't' } }),
      rec({ chain: 'oui' }),
      ref('custody_already_begun'),
      { kind: 'offline' } as CustodyAnswer,
    ]) {
      expect(deliveryChainOf(bad)).toBeNull();
    }
  });
});

describe('evidenceHeld / evidenceOutcome — the ledger holds the bundle, said once', () => {
  it('the Worker’s own word, and the already-submitted replay, are the same held truth', () => {
    expect(evidenceHeld(rec({ status: 'evidence_recorded' }))).toBe(true);
    expect(evidenceHeld(ref('evidence_already_submitted'))).toBe(true);
    expect(evidenceOutcome(rec({ status: 'evidence_recorded' }))).toEqual({ title: 'delivery.evidence_held', tone: 'ok' });
    expect(evidenceOutcome(ref('evidence_already_submitted'))).toEqual({ title: 'delivery.evidence_held', tone: 'ok' });
    expect(evidenceIsHeld({ kind: 'answered', answer: rec({ status: 'evidence_recorded' }) })).toBe(true);
  });
  it('a named custody refusal shows as a refusal; offline and unreachable keep their standing sentences', () => {
    expect(evidenceHeld(ref('evidence_chain_mismatch'))).toBe(false);
    expect(evidenceOutcome(ref('evidence_chain_mismatch')).tone).toBe('refused');
    expect(evidenceOutcome({ kind: 'offline' }).title).toBe('acts.offline');
    expect(evidenceOutcome({ kind: 'unreachable' }).title).toBe('acts.unreachable');
    expect(evidenceIsHeld({ kind: 'working' })).toBe(false);
  });
});

describe('dropOutcome — the buyer’s code, every answer a true sentence', () => {
  it('delivered (and déjà livrée) is the one OK terminal', () => {
    expect(dropOutcome(rec({ status: 'custody_with_customer' }))).toEqual({ title: 'delivery.done', tone: 'ok' });
    expect(dropOutcome(rec({ status: 'deja_livree' }))).toEqual({ title: 'delivery.done', tone: 'ok' });
    expect(dropDone({ kind: 'answered', answer: rec({ status: 'custody_with_customer' }) })).toBe(true);
  });
  it('a wrong code is NOT burned — « redemandez-le » is honest advice', () => {
    expect(dropOutcome(ref('drop_code_refused'))).toEqual({
      title: 'delivery.wrong_code', hint: 'delivery.wrong_code_hint', tone: 'refused',
    });
  });
  it('a locked code waits for Séra: its own sentence, never « wrong code », and a WAITING tone so the next tap is a fresh command', () => {
    expect(dropOutcome(ref('drop_code_locked'))).toEqual({
      title: 'delivery.code_bloque', hint: 'delivery.code_bloque_hint', tone: 'waiting',
    });
  });
  it('a too-early code waits with dignity — validation is the founder’s act, not an error wall', () => {
    for (const reason of ['not_validated', 'validation_before_evidence']) {
      expect(dropOutcome(ref(reason))).toEqual({
        title: 'delivery.not_validated', hint: 'delivery.not_validated_hint', tone: 'waiting',
      });
    }
  });
  it('anything else custody names is a plain refusal; transport answers keep their words', () => {
    expect(dropOutcome(ref('return_in_flight')).tone).toBe('refused');
    expect(dropOutcome({ kind: 'offline' }).title).toBe('acts.offline');
    expect(dropOutcome({ kind: 'unauthorized' }).title).toBe('signin.bad_code');
  });
  /**
   * PORTE-CUSTODY part C — the §6.3 door stage's two ordered facts, NAMED.
   * Both are WAITING truths (retrying WILL work once the fact lands): the
   * buyer's accord must be recorded first, and the door leg must be
   * provider-confirmed — the rider can never assert the payment (SE-I11).
   */
  it('⚠ the missing accord waits by name — never a generic « Séra a refusé »', () => {
    expect(dropOutcome(ref('inspection_not_accepted'))).toEqual({
      title: 'delivery.inspection_not_accepted', hint: 'delivery.inspection_not_accepted_hint', tone: 'waiting',
    });
  });
  it('⚠ the unconfirmed door payment waits by name — the buyer pays, the code then works', () => {
    expect(dropOutcome(ref('door_payment_not_confirmed'))).toEqual({
      title: 'delivery.door_payment_not_confirmed', hint: 'delivery.door_payment_not_confirmed_hint', tone: 'waiting',
    });
  });
});

describe('PORTE-CUSTODY — inspectionOutcome / inspectionIsHeld, every answer a true sentence', () => {
  it('the ledger’s accepted (and custody naming her recorded accord) is held — the code entry opens; a bare refusal is not', () => {
    expect(inspectionOutcome(rec({ ok: true, kind: 'accepted' }))).toEqual({
      title: 'delivery.inspection_notee', tone: 'ok',
    });
    expect(inspectionOutcome(ref('inspection_already_accepted'))).toEqual({
      title: 'delivery.inspection_notee', hint: 'inspect.deja_accord_hint', tone: 'ok',
    });
    expect(inspectionIsHeld({ kind: 'answered', answer: rec({ ok: true, kind: 'accepted' }) })).toBe(true);
    expect(inspectionIsHeld({ kind: 'answered', answer: ref('inspection_already_accepted') })).toBe(true);
    expect(inspectionIsHeld({ kind: 'answered', answer: ref('inspection_already_recorded') })).toBe(false);
  });
  it('a named custody refusal shows as a refusal; transport answers keep their standing sentences', () => {
    expect(inspectionOutcome(ref('inspection_not_awaited')).tone).toBe('refused');
    expect(inspectionOutcome(rec({ ok: true, kind: 'valid_rejection' })).tone).toBe('refused');
    expect(inspectionOutcome({ kind: 'offline' })).toEqual({
      title: 'acts.offline', hint: 'acts.offline_hint', tone: 'waiting',
    });
    expect(inspectionOutcome({ kind: 'unreachable' })).toEqual({
      title: 'acts.unreachable', hint: 'acts.unreachable_hint', tone: 'waiting',
    });
    expect(inspectionIsHeld({ kind: 'working' })).toBe(false);
    expect(inspectionIsHeld({ kind: 'answered', answer: rec({ ok: true, kind: 'valid_rejection' }) })).toBe(false);
  });
  it('card B — her own refusal recorded on her window says so, and is never her accord', () => {
    const refus = rec({ ok: true, kind: 'invalid_rejection', ladder: { ok: true, outcome: { family: 'retry', reasonCode: 'change_of_mind' } } });
    expect(inspectionOutcome(refus)).toEqual({ title: 'inspect.deja_refus', tone: 'waiting' });
    expect(inspectionIsHeld({ kind: 'answered', answer: refus })).toBe(false);
    expect(buyerRefusalRecorded({ kind: 'answered', answer: refus })).toBe(true);
    expect(buyerRefusalRecorded({ kind: 'answered', answer: rec({ ok: true, kind: 'accepted' }) })).toBe(false);
    expect(buyerRefusalRecorded({ kind: 'working' })).toBe(false);
  });
});

describe('absenceWindow — only a window custody named as opened for her absence', () => {
  const fenetre = (reasonCode: string) => ({ kind: 'answered' as const, answer: rec({ ok: true, kind: 'window_opened', outcome: { family: 'retry', reasonCode } }) });
  it('her absence or an unusable place: yes; money, her change of mind, a window this phone cannot name: no', () => {
    expect(absenceWindow(fenetre('honest_absence'))).toBe(true);
    expect(absenceWindow(fenetre('unusable_location'))).toBe(true);
    for (const reason of ['insufficient_balance', 'provider_failure', 'change_of_mind']) expect(absenceWindow(fenetre(reason)), reason).toBe(false);
    expect(absenceWindow({ kind: 'answered', answer: ref('ladder_already_open') })).toBe(false);
    expect(absenceWindow({ kind: 'idle' })).toBe(false);
  });
});

describe('the window\'s end and the road home wait for his arrival, by name', () => {
  it('not_arrived on the expiry and on opening the return: the arrival line and its way out', () => {
    const pasArrive = { title: 'route.pas_arrive', hint: 'route.pas_arrive_hint', tone: 'waiting' };
    expect(expireOutcome(ref('not_arrived'))).toEqual(pasArrive);
    expect(returnOpenOutcome(ref('not_arrived'))).toEqual(pasArrive);
  });
  it('door_payment_awaits_accord on the expiry: the accord screen is the way on, never a plain refusal', () => {
    expect(expireOutcome(ref('door_payment_awaits_accord'))).toEqual({ title: 'delivery.inspection_not_accepted', tone: 'waiting' });
  });
});

describe('subtleSha256Hex — the artifact’s signature, measured, never invented', () => {
  it('hashes bytes to the known SHA-256 hex (Node’s WebCrypto)', async () => {
    // sha256("abc") — the FIPS 180-2 vector, byte for byte.
    expect(await subtleSha256Hex(new Uint8Array([0x61, 0x62, 0x63]))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});
