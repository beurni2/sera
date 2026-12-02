import { describe, expect, it } from 'vitest';
import rawCatalog from '../i18n/catalog.json';
import { t } from '../src/i18n';
import { dropOutcome, handoverOutcome, verifyOutcome } from '../src/net/act-model';
import { httpCustodyActs, mintActId, type CustodyAnswer } from '../src/net/custody-acts';
import { createManualConnectivity } from '../src/offline/connectivity';

/**
 * The rider app's half of the two new locks and the door's ceiling, at the
 * port and the act model: what each custody answer becomes, and which
 * sentence it is told with. The walks in `rendu-porte-fichier.test.tsx` drive
 * the same answers through the real screen.
 */

const RIDER = 'SR-ABCD-EFGH-JKMN';
const refused = (reason: string): CustodyAnswer => ({ kind: 'refused', reason });

/** Every act the port sends through the rider door, each once. */
function lesOnzeActes(port: ReturnType<typeof httpCustodyActs>): Promise<CustodyAnswer>[] {
  const orderId = 'ord-1';
  return [
    port.verifyPickup({ commandId: mintActId(), orderId, presentedPickupCode: 'K7M-9PQ', evidenceBundleId: 'ev-1', dwellSec: 150, checkResults: {} }, RIDER),
    port.beginCustody({ commandId: mintActId(), orderId, custodySealId: 'SC-4K7M-9PQR', sealPhotoRefs: ['p.jpg'] }, RIDER),
    port.depart(RIDER, orderId, mintActId()),
    port.arrive(RIDER, orderId, mintActId()),
    port.submitDeliveryEvidence({ commandId: mintActId(), orderId, custodySealId: 'SC-4K7M-9PQR', taskId: 't', packageId: 'p', artifacts: [], capturedAt: '2026-12-02T10:00:00.000Z' }, RIDER),
    port.recordDoorInspection({
      commandId: mintActId(), orderId, inspectionCategory: 'uncategorised_conservative', packageOpened: false, manufacturerSealOpened: false,
      custodySealIntact: true, buyerAccepts: true, startedAt: '2026-12-02T10:00:00.000Z', completedAt: '2026-12-02T10:01:00.000Z', evidenceBundleId: 'ev-2',
    }, RIDER),
    port.confirmDrop({ commandId: mintActId(), orderId, dropCode: 'DROP-1' }, RIDER),
    port.refuseAtDoor({ commandId: mintActId(), orderId, reasonCode: 'honest_absence' }, RIDER),
    port.expireWindow(RIDER, orderId, mintActId()),
    port.openReturn({ commandId: mintActId(), orderId, returnSealId: 'RS-7Q2N-4KPM' }, RIDER),
    port.completeReturn({ commandId: mintActId(), orderId, sellerKey: 'F2N-8QW', riderKey: 'RTR-K7M' }, RIDER),
  ];
}

describe('a 429 from the rider door is « Séra ne répond pas », on every act', () => {
  it('the door\'s own 429 reads as unreachable with its reason — never as a refusal custody recorded', async () => {
    const port = httpCustodyActs('https://custody.dev', createManualConnectivity('online'), async () =>
      new Response(JSON.stringify({ ok: false, reason: 'too_many_requests' }), {
        status: 429,
        headers: { 'Content-Type': 'application/json', 'Retry-After': '60' },
      }),
    );
    const answers = await Promise.all(lesOnzeActes(port));
    expect(answers).toHaveLength(11);
    for (const a of answers) expect(a).toEqual({ kind: 'unreachable', reason: 'too_many_requests' });
  });

  it('a 429 with no body it can read is still a wait, not a refusal', async () => {
    const port = httpCustodyActs('https://custody.dev', createManualConnectivity('online'), async () => new Response('', { status: 429 }));
    for (const a of await Promise.all(lesOnzeActes(port))) expect(a.kind).toBe('unreachable');
  });

  it('the screen says the waiting sentence for it — the held command id is kept, since nothing was written', () => {
    const a: CustodyAnswer = { kind: 'unreachable', reason: 'too_many_requests' };
    for (const o of [dropOutcome(a), verifyOutcome(a), handoverOutcome(a)]) {
      expect(o).toEqual({ title: 'acts.unreachable', hint: 'acts.unreachable_hint', tone: 'waiting' });
    }
  });
});

describe('the two locks are told by name, as a wait the founder ends', () => {
  it('a locked pickup check', () => {
    expect(verifyOutcome(refused('pickup_check_locked'))).toEqual({ title: 'verify.bloque', hint: 'verify.bloque_hint', tone: 'waiting' });
  });

  it('a locked return handover', () => {
    expect(handoverOutcome(refused('return_handover_locked'))).toEqual({ title: 'retour.bloque', hint: 'retour.bloque_hint', tone: 'waiting' });
  });

  it('the four sentences are in the catalog, neutral, with their exact words', () => {
    const lines: Record<string, string> = {
      'verify.bloque': 'La vérification est bloquée.',
      'verify.bloque_hint': 'Cinq essais ont été refusés. Ne prenez pas le colis et appelez Séra. Quand Séra débloque, appuyez encore sur « Envoyer la vérification ».',
      'retour.bloque': 'La remise est bloquée.',
      'retour.bloque_hint': 'Cinq essais ont été refusés. Gardez le colis et appelez Séra. Quand Séra débloque, échangez encore les deux codes.',
    };
    for (const [key, fr] of Object.entries(lines)) {
      expect(t(key), key).toBe(fr);
      const entry = (rawCatalog as { key: string; register: string }[]).find((e) => e.key === key);
      expect(entry?.register, key).toBe('neutral');
    }
  });
});
