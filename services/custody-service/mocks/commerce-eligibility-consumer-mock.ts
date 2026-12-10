import { setTimeout as sleep } from 'node:timers/promises';
import { DeliveryValidatedEventSchema, PlatformEventSchema, type PlatformEvent } from '@platform/contracts';
import {
  DOMAIN_PAYLOAD_SCHEMAS,
  MockTimeoutError,
  type DeliveredEvent,
  type EmissionControls,
  type EmissionResult,
  type MockAdapter,
  type ProjectionRead,
  type TransitionAttempt,
} from '@platform/certification';
import { checkProducerActor } from '../src/actor-provenance.js';

/**
 * COMMERCE-CORE ELIGIBILITY-CONSUMER MOCK (WO-1.3 §6) — the downstream
 * counterparty that consumes Séra's settlement-eligibility signal and (on
 * its own side, by copying the Quote) creates obligations. Implements the
 * pinned MockAdapter for the 'eligibility' domain, certified 8/8 by the
 * shared §3 suite. Its consumer side accepts ONLY a `validated` signal,
 * refuses amount-bearing payloads (SE-I09: Séra never sends proceeds),
 * and absorbs duplicates — the spine's exactly-once claim is tested
 * against THIS consumer under all eight behaviors. NODE TOOLING ONLY.
 */

const AT = '2026-07-10T12:00:00.000Z';

function eligibilitySequence(seed: string) {
  // MESSAGES-PARTAGES-1 (canon v3.30.0): the ONE event that carries this
  // payload is Séra's own `delivery.validated.v1`, supplier included — the
  // canon reference adapter's world: the signal for three seeded orders.
  const payload = (n: number) => ({
    order_id: `order_${seed}_${n}`,
    task_id: `task_${seed}_${n}`,
    validation_id: `val_${seed}_${n}`,
    result: 'validated' as const,
    settlement_eligibility: true as const,
    supplier_ref: `sup-${seed}`,
  });
  return [
    { name: 'delivery.validated.v1' as const, payload: payload(1) },
    { name: 'delivery.validated.v1' as const, payload: payload(2) },
    { name: 'delivery.validated.v1' as const, payload: payload(3) },
  ];
}

export class CommerceEligibilityConsumerMock implements MockAdapter {
  readonly domain = 'eligibility' as const;
  readonly producerSchema = DOMAIN_PAYLOAD_SCHEMAS.eligibility;

  private readonly consumedCommandIds = new Set<string>();
  private readonly eligibleOrders = new Set<string>();
  /** Shop+'s order book as its door sees it: the orders it knows, by correlation. */
  private readonly commandes = new Map<string, { correlationId: string; rembourse: boolean; vus: Set<string> }>();

  async emit(seed: string, controls: EmissionControls): Promise<EmissionResult> {
    if (controls.timeout) {
      await sleep(1);
      throw new MockTimeoutError(`commerce-eligibility-consumer: simulated timeout for seed ${seed}`);
    }
    let events: PlatformEvent[] = eligibilitySequence(seed).map((entry, index) =>
      PlatformEventSchema.parse({
        name: entry.name,
        envelope: {
          command_id: `cmd_eligibility_${seed}_${index + 1}`,
          correlation_id: `corr_${seed}`,
          aggregateVersion: index + 1,
          actor: 'mock:commerce-eligibility-consumer',
          serverTime: new Date().toISOString(),
          version: 'v1',
        },
        payload: entry.payload,
      }),
    );
    if (controls.duplicate) {
      events = [...events.slice(0, 2), events[1]!, ...events.slice(2)];
    }
    if (controls.outOfOrder) {
      events = [...events.slice(0, -2), events.at(-1)!, events.at(-2)!];
    }
    if (controls.delayMs !== undefined && controls.delayMs > 0) {
      await sleep(controls.delayMs);
    }
    if (controls.partialFailure) {
      const delivered: DeliveredEvent[] = [{ event: events[0]!, deliveredAt: Date.now() }];
      return { delivered, failure: { afterCount: 1, reason: 'commerce-eligibility-consumer: mid-sequence failure' } };
    }
    return { delivered: events.map((event) => ({ event, deliveredAt: Date.now() })) };
  }

  async readProjection(seed: string, options: { stale: boolean }): Promise<ProjectionRead> {
    if (options.stale) {
      return { version: 1, asOf: '2026-07-09T00:00:00.000Z', value: { orderId: `order_${seed}`, obligationState: 'Pending', stale: true } };
    }
    return { version: 2, asOf: new Date().toISOString(), value: { orderId: `order_${seed}`, obligationState: 'Eligible' } };
  }

  attemptInvalidTransition(): TransitionAttempt {
    return {
      from: 'Paid',
      to: 'Eligible',
      accepted: false,
      reason: 'a paid settlement obligation can never regress to eligible',
    };
  }

  /**
   * Consumer side: accepts ONLY Séra's `validated` eligibility signal —
   * held/rejected release nothing; a payload carrying any amount is refused
   * (Séra never sends proceeds); duplicates absorb on command_id.
   */
  consumeEligibilitySignal(raw: unknown): { accepted: boolean; duplicate?: boolean; reason?: string } {
    const parsed = PlatformEventSchema.safeParse(raw);
    if (!parsed.success) return { accepted: false, reason: 'not_a_platform_event' };
    const event = parsed.data;
    if (event.name !== 'delivery.validated.v1') return { accepted: false, reason: 'not_an_eligibility_signal' };
    // WO-2.7 item 1: eligibility-relevant provenance — only Séra's custody
    // class produces the eligibility signal (in-process layer; E3 adds
    // transport authenticity). Wrong actor → refused closed.
    const provenance = checkProducerActor(event.name, event.envelope.actor);
    if (!provenance.ok) return { accepted: false, reason: 'producer_actor_mismatch' };
    const p = event.payload as Record<string, unknown>;
    if (p['result'] !== 'validated' || p['settlement_eligibility'] !== true) {
      return { accepted: false, reason: 'not_validated' };
    }
    for (const key of Object.keys(p)) {
      if (/amount|fcfa|net|fee|payout/i.test(key)) return { accepted: false, reason: 'amount_bearing_signal_refused' };
    }
    // Then Shop+'s own door, in its two stages: what it reads first, then the canon shape.
    if (champsDeLaPorte(p) !== null || !DeliveryValidatedEventSchema.safeParse(raw).success) {
      return { accepted: false, reason: 'event_not_canonical' };
    }
    if (this.consumedCommandIds.has(event.envelope.command_id)) {
      return { accepted: true, duplicate: true };
    }
    this.consumedCommandIds.add(event.envelope.command_id);
    this.eligibleOrders.add(String(p['order_id']));
    return { accepted: true, duplicate: false };
  }

  eligibleCount(orderId: string): number {
    return this.eligibleOrders.has(orderId) ? 1 : 0;
  }

  /** An order Shop+ holds, under its own correlation. */
  connaitre(orderId: string, correlationId: string): void {
    this.commandes.set(orderId, { correlationId, rembourse: false, vus: new Set() });
  }

  /** The buyer was refunded on Shop+'s side. */
  rembourser(orderId: string): void {
    const commande = this.commandes.get(orderId);
    if (commande === undefined) throw new Error(`stand-in: ${orderId} is not a known order`);
    commande.rembourse = true;
  }

  /**
   * Shop+'s POST /fulfillment/progress for Séra's delivery mark, in the real
   * door's order: who writes (401, 403), the fields the door reads (400), the
   * canon shape (400 naming the field), then the order: unknown (404), another
   * correlation (409), the same command or an order already recorded (200
   * duplicate — the ledger replays), refunded (409), else recorded with the
   * two lines copied from the quote. The door's other events (Boutik+'s
   * preparation facts, Séra's refusal and lost-parcel marks) go to other
   * entries this stand-in does not hold; sending one here is a test's mistake.
   */
  porte(raw: unknown, writer: 'sera' | 'boutik' | null): { status: number; json: Record<string, unknown> } {
    if (writer === null) return { status: 401, json: { error: 'unauthorized' } };
    const event = PlatformEventSchema.safeParse(raw);
    if (event.success && AILLEURS.has(event.data.name)) {
      throw new Error(`stand-in: ${event.data.name} goes to another entry of Shop+'s door`);
    }
    if (!event.success || event.data.name !== 'delivery.validated.v1') {
      return { status: 400, json: { ok: false, reason: 'event_not_canonical' } };
    }
    if (writer === 'boutik') return { status: 403, json: { ok: false, reason: 'wrong_writer' } };
    const p = event.data.payload as Record<string, unknown>;
    if (champsDeLaPorte(p) !== null) return { status: 400, json: { ok: false, reason: 'event_not_canonical' } };
    const canon = DeliveryValidatedEventSchema.safeParse(raw);
    if (!canon.success) {
      return { status: 400, json: { ok: false, reason: 'event_not_canonical', field: champRefuse(canon.error.issues) } };
    }
    const orderId = p['order_id'] as string;
    const commande = this.commandes.get(orderId);
    if (commande === undefined) return { status: 404, json: { ok: false, reason: 'unknown_order' } };
    if (event.data.envelope.correlation_id !== commande.correlationId) {
      return { status: 409, json: { ok: false, reason: 'wrong_correlation' } };
    }
    if (commande.vus.has(event.data.envelope.command_id) || this.eligibleOrders.has(orderId)) {
      return { status: 200, json: { ok: true, status: 'duplicate' } };
    }
    if (commande.rembourse) return { status: 409, json: { ok: false, reason: 'eligibility_after_refund' } };
    commande.vus.add(event.data.envelope.command_id);
    this.eligibleOrders.add(orderId);
    return { status: 200, json: { ok: true, status: 'recorded', obligations: 2 } };
  }
}

const AILLEURS = new Set(['fulfillment.accepted.v1', 'fulfillment.ready.v1', 'fulfillment.rejected.v1', 'delivery.refused.v1', 'package.lost.v1']);

/** The fields Shop+'s door reads before the canon shape: a refusal names none of them. */
function champsDeLaPorte(p: Record<string, unknown>): 'refuse' | null {
  const orderId = p['order_id'];
  if (typeof orderId !== 'string' || orderId === '' || orderId.length > 256) return 'refuse';
  if (p['result'] !== 'validated' || p['settlement_eligibility'] !== true) return 'refuse';
  if (typeof p['supplier_ref'] !== 'string' || p['supplier_ref'] === '') return 'refuse';
  return null;
}

/**
 * The field Shop+'s door names when the canon shape refuses: a key the shape
 * does not know, by its full path, else the first field found wrong, a union
 * read through its closest form (Shop+'s own rule, copied).
 */
interface Ecart {
  readonly code: string;
  readonly path: readonly PropertyKey[];
  readonly keys?: readonly string[];
  readonly errors?: readonly (readonly Ecart[])[];
}
function cheminRefuse(ecarts: readonly Ecart[], base: readonly PropertyKey[]): readonly PropertyKey[] {
  const inconnu = ecarts.find((e) => e.code === 'unrecognized_keys' && e.keys !== undefined && e.keys.length > 0);
  if (inconnu !== undefined) return [...base, ...inconnu.path, inconnu.keys![0]!];
  const premier = ecarts[0];
  if (premier === undefined) return base;
  const formes = premier.errors ?? [];
  if (formes.length > 0) {
    const proche = formes.reduce((a, b) => (b.length < a.length ? b : a));
    return cheminRefuse(proche, [...base, ...premier.path]);
  }
  return [...base, ...premier.path];
}
const champRefuse = (ecarts: readonly Ecart[]): string => cheminRefuse(ecarts, []).map(String).join('.');
