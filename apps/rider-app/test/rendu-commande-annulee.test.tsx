import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route, type Screen } from './rendu';
import { __resetFiles } from './doubles/expo-file-system';
import { __modeChargement } from './doubles/expo-audio';
import { affectation, moi } from './doubles/reponses-sera';

/**
 * ═══ RENDU — AT THE DOOR, AN ORDER CANCELLED AFTER THE SEAL IS NOT HANDED OVER ═══
 *
 * Founder card 2026-12-08: when a cancel meets a parcel already sealed, Séra
 * refuses the hand-over at the door for that order and asks no door payment;
 * the parcel goes back to the seller. Custody answers the drop — and, on a
 * pay-at-door course, the buyer's accord — with `409 order_cancelled`, before
 * anything is written. The rider is told, in the founder's words: « Cette
 * commande est annulée. Ne remettez pas le colis. Gardez-le et appelez Séra. »
 * The parcel stays his; nothing says « livré ».
 *
 * These walks mount the REAL app and press the REAL controls; only
 * `globalThis.fetch` and the native doubles are faked. The stand-ins are
 * `rendu-course-fermee.test.tsx`'s, certified there (as copied into
 * `rendu-course-remplacee.test.tsx`); custody's `order_cancelled` answer is
 * the one `logistics-service/test/commande-annulee-porte.e2e.test.ts` reads
 * from the real custody Worker behind the real logistics Worker.
 *
 * Its bound, like every double here: nothing about appearance.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const RIDER = 'rider-annulee';
const DROP = 'DROP-RENDU-ANNULEE';
const ANNULEE = 'Cette commande est annulée. Ne remettez pas le colis. Gardez-le et appelez Séra.';
const LIVREE = 'Livré. Merci.';

interface Course {
  orderId: string;
  assignmentId: string;
  taskId: string;
  packageId: string;
  pickup: string;
  seal: string;
}
const course = (n: number): Course => ({
  orderId: `ord-annulee-${n}`, assignmentId: `as-annulee-${n}`, taskId: `task-annulee-${n}`, packageId: `pkg-annulee-${n}`,
  // Séra's code alphabet has no 0, 1, I, L, O or U: the phone drops a code written outside it.
  pickup: `K7M-9P${'23456789'[n]}`, seal: `SC-4K7M-9PQ${'23456789'[n]}`,
});

type Answer = { status: number; json: Record<string, unknown> };
const ACCEPTEE = { ok: true, kind: 'accepted', ledgerSeq: 1, chainValid: true };

type Mode = 'FULL_PREPAY' | 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR';

interface Monde {
  course: Course | null;
  mode: Mode;
  /** Shop+ cancelled the order after the seal: custody refuses the door's two acts for it. */
  annulee: boolean;
  verifiees: Set<string>;
  /** Custody's custodian fact, per order. */
  gardien: Map<string, string>;
  partie: boolean;
  arrivee: boolean;
  preuve: boolean;
  readonly vus: Map<string, Answer>;
}
const monde = (c: Course, mode: Mode): Monde => ({ course: c, mode, annulee: false, verifiees: new Set(), gardien: new Map(), partie: false, arrivee: false, preuve: false, vus: new Map() });

function logistics(m: Monde): Route {
  return (path) => {
    if (path === '/rider/moi') {
      const c = m.course;
      const tenu = c !== null && m.gardien.get(c.orderId) === `courier:${RIDER}`;
      const stops = c === null
        ? []
        : tenu
          ? [{ stopId: `livraison-${c.assignmentId}`, kind: 'livraison', assignmentId: c.assignmentId, taskId: c.taskId, orderId: c.orderId }]
          : [
              { stopId: `ramassage-${c.assignmentId}`, kind: 'ramassage', assignmentId: c.assignmentId, taskId: c.taskId, orderId: c.orderId },
              { stopId: `livraison-${c.assignmentId}`, kind: 'livraison', assignmentId: c.assignmentId, taskId: c.taskId, orderId: c.orderId },
            ];
      const inventaire = tenu && c !== null ? [c.packageId] : [];
      return moi({
        riderId: RIDER,
        manifest: {
              id: `man-${RIDER}`, riderId: RIDER, version: tenu ? 2 : 1,
              status: stops.length === 0 && inventaire.length === 0 ? 'closed' : 'active',
              orderedStops: stops.map((s) => s.stopId),
              custodyInventory: inventaire,
              stops,
              currentStop: stops[0] ?? null,
              custodyReadings: c === null ? [] : [{ orderId: c.orderId, reading: m.gardien.get(c.orderId) === undefined ? 'inconnue' : tenu ? 'coursier' : 'ailleurs', asOf: '2026-12-03T09:00:00.000Z' }],
            },
        finDeServiceAutorisee: false,
        assignment: c === null ? null : affectation({
          assignmentId: c.assignmentId,
          taskId: c.taskId,
          orderId: c.orderId,
          status: 'acknowledged',
          codeRamassage: 'ABC-DEF',
          ramassageConfirmeAt: '2026-12-03T08:00:00.000Z',
          codeVerification: c.pickup,
          codeScelle: c.seal,
          paymentMode: m.mode,
          chaine: { taskId: c.taskId, packageId: c.packageId },
        }),
      });
    }
    if (path === '/rider/assignment/ack') return { status: 200, json: { ok: true, status: 'acknowledged', pending: false, anchored: true, duplicate: true } };
    if (path === '/rider/shift/end') return { status: 200, json: { ok: true, state: { status: 'off_shift' }, pending: false } };
    return null;
  };
}

function custody(m: Monde): Route {
  return (path, body) => {
    if (!path.startsWith('/rider/') || path === '/rider/moi' || path.startsWith('/rider/shift') || path === '/rider/assignment/ack') return null;
    const id = String(body?.['command_id']);
    const prior = m.vus.get(id);
    if (prior !== undefined) return { status: prior.status, json: { ...prior.json, duplicate: true } };
    const commit = (a: Answer): Answer => {
      m.vus.set(id, a);
      return a;
    };
    const c = m.course;
    const o = String(body?.['orderId']);
    if (c === null || o !== c.orderId) return commit({ status: 403, json: { ok: false, reason: 'rider_not_assigned' } });
    if (path === '/rider/verification') {
      if (m.verifiees.has(o) || body?.['presentedPickupCode'] !== c.pickup) {
        return commit({ status: 409, json: { ok: false, kind: 'invalid', reason: 'pickup_code_refused', detail: 'secret_already_used' } });
      }
      m.verifiees.add(o);
      return commit({ status: 200, json: ACCEPTEE });
    }
    if (path === '/rider/custody/begin') {
      if (!m.verifiees.has(o)) return commit({ status: 409, json: { ok: false, reason: 'verification_not_accepted' } });
      if (m.gardien.has(o)) return commit({ status: 409, json: { ok: false, reason: 'seal_already_used' } });
      m.gardien.set(o, `courier:${RIDER}`);
      return commit({ status: 200, json: { ok: true, status: 'custody_with_courier', riderId: RIDER, chain: { task_id: c.taskId, package_id: c.packageId } } });
    }
    if (path === '/rider/transit/depart') {
      if (m.gardien.get(o) !== `courier:${RIDER}`) return { status: 409, json: { ok: false, reason: 'custody_not_with_courier' } };
      m.partie = true;
      return { status: 200, json: { ok: true, status: 'departed', at: '2026-12-03T09:10:00.000Z' } };
    }
    if (path === '/rider/transit/arrive') {
      if (!m.partie) return { status: 409, json: { ok: false, reason: 'not_departed' } };
      m.arrivee = true;
      return { status: 200, json: { ok: true, status: 'arrived', at: '2026-12-03T09:30:00.000Z' } };
    }
    if (path === '/rider/delivery/evidence') {
      if (!m.arrivee) return { status: 409, json: { ok: false, reason: 'not_arrived' } };
      if (m.preuve) return commit({ status: 409, json: { ok: false, reason: 'evidence_already_submitted' } });
      m.preuve = true;
      return commit({ status: 200, json: { ok: true, status: 'evidence_recorded' } });
    }
    // custody-do.ts, before the object: nothing is written for a cancelled order.
    if (m.annulee && (path === '/rider/door/inspection' || path === '/rider/delivery/drop')) {
      return commit({ status: 409, json: { ok: false, reason: 'order_cancelled' } });
    }
    if (path === '/rider/door/inspection') {
      if (!m.preuve) return commit({ status: 409, json: { ok: false, reason: 'validation_before_evidence' } });
      return commit({ status: 200, json: { ok: true, kind: 'accepted' } });
    }
    if (path === '/rider/delivery/drop') {
      if (body?.['dropCode'] !== DROP) return commit({ status: 409, json: { ok: false, reason: 'drop_code_refused' } });
      m.gardien.set(o, 'customer');
      return commit({ status: 200, json: { ok: true, status: 'custody_with_customer' } });
    }
    return null;
  };
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  __resetFiles();
  __modeChargement(null);
  wiredEnv();
});
afterEach(() => {
  vi.useRealTimers();
});

const ecran = (s: Screen): string => JSON.stringify(s.texts());

/** What the four-stage strip announces (its accessibility label — no appearance). */
const etape = (s: Screen): string | null => {
  const n = s.tree.root.findAll((x) => typeof x.props['accessibilityLabel'] === 'string' && String(x.props['accessibilityLabel']).startsWith('Étape en cours :'));
  return n.length === 0 ? null : String(n[0]!.props['accessibilityLabel']);
};

/** `panne`: the next read of these paths meets the door's 503 (Séra does not answer). */
async function aLaPorte(m: Monde, panne: Set<string> = new Set()) {
  const w = wire([(path) => (panne.delete(path) ? { status: 503, json: { ok: false } } : null), logistics(m), custody(m)]);
  const s = await mountRider();
  await s.type(CODE);
  await s.press('Me connecter');
  await s.press('Oui', 2);
  await s.press('Oui', 1);
  await s.press('Oui', 0);
  await s.press('Envoyer la vérification');
  await s.press('Confirmer le départ');
  await s.press('Je suis arrivé');
  // Pack R33 « Arrivée chez la cliente », then R35 on a prepaid order.
  await s.press("Continuer l'inspection");
  if (s.canPress('Continuer la remise')) await s.press('Continuer la remise');
  expect(m.preuve, `at the door: ${ecran(s)}`).toBe(true);
  return { s, w };
}

describe('at the door, an order Shop+ cancelled after the seal', () => {
  it('prepaid: « Valider le code » is refused by name; the founder\'s words; nothing says « livré »; the parcel stays his', async () => {
    const c = course(1);
    const m = monde(c, 'FULL_PREPAY');
    const { s, w } = await aLaPorte(m);
    expect(s.shows('Code de remise'), ecran(s)).toBe(true);

    m.annulee = true;
    if (s.canPress('Continuer la course')) await s.press('Continuer la course');
    await s.type(DROP);
    await s.press('Valider le code');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(w.calls.filter((x) => x.path === '/rider/delivery/drop'), 'the act reached custody once').toHaveLength(1);
    expect(s.shows(ANNULEE), `the rider is told: ${ecran(s)}`).toBe(true);
    expect(s.shows(LIVREE), 'nothing says delivered').toBe(false);
    expect(m.gardien.get(c.orderId), 'the parcel stays his').toBe(`courier:${RIDER}`);
    expect(s.canPress('SOS'), 'SOS stays pressable').toBe(true);
    expect(s.texts(), ecran(s)).toContain('Commande annulée après scellé');
    expect(etape(s)).toBe('Étape en cours : Remise');
    s.unmount();
  });

  it('pay at the door: « La cliente est d\'accord » is refused by name; no door payment is asked; the founder\'s words', async () => {
    const c = course(2);
    const m = monde(c, 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR');
    const { s, w } = await aLaPorte(m);
    expect(s.canPress('Enregistrer son accord'), ecran(s)).toBe(true);

    m.annulee = true;
    await s.press('Enregistrer son accord');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(w.calls.filter((x) => x.path === '/rider/door/inspection'), 'the act reached custody once').toHaveLength(1);
    expect(s.shows(ANNULEE), `the rider is told: ${ecran(s)}`).toBe(true);
    expect(s.shows('Code de remise'), 'no door payment and no hand-over is asked').toBe(false);
    expect(m.gardien.get(c.orderId), 'the parcel stays his').toBe(`courier:${RIDER}`);
    expect(s.canPress('SOS'), 'SOS stays pressable').toBe(true);
    // Pack R68: the same page as after her code — no payment asked, Séra's word awaited.
    expect(s.texts(), ecran(s)).toContain('Commande annulée après scellé');
    expect(s.shows('Ne demandez aucun paiement pour cette commande.')).toBe(true);
    expect(s.canPress('Actualiser la course')).toBe(true);
    s.unmount();
  });

  it('pack R68 « Commande annulée après scellé »: the founder\'s words, no payment asked, the strip stays « Remise »; « Actualiser la course » re-reads and sends no act; a read that fails says nothing; nothing new is said as such', async () => {
    const c = course(3);
    const m = monde(c, 'FULL_PREPAY');
    const panne = new Set<string>();
    const { s, w } = await aLaPorte(m, panne);
    m.annulee = true;
    if (s.canPress('Continuer la course')) await s.press('Continuer la course');
    await s.type(DROP);
    await s.press('Valider le code');

    expect(s.texts(), ecran(s)).toContain('Commande annulée après scellé');
    expect(etape(s), 'the stage is still her door').toBe('Étape en cours : Remise');
    expect(s.shows(ANNULEE)).toBe(true);
    expect(s.shows('Ne demandez aucun paiement pour cette commande. Séra vous dira où porter le colis.')).toBe(true);
    expect(s.texts().indexOf('Garde confirmée : vous'), 'the parcel is his, said first').toBeGreaterThanOrEqual(0);
    expect(s.texts().indexOf('Garde confirmée : vous')).toBeLessThan(s.texts().indexOf(ANNULEE));
    expect(s.shows('Code de remise'), 'her code is not asked again').toBe(false);
    expect(s.tree.root.findAllByType('TextInput' as never), 'no field left to type a code in').toHaveLength(0);
    expect(s.shows('Retour chez le vendeur'), 'no return road before Séra decides one').toBe(false);
    expect(s.canPress('SOS')).toBe(true);

    const actes = w.calls.filter((x) => x.path !== '/rider/moi').length;
    const lectures = (): number => w.calls.filter((x) => x.path === '/rider/moi').length;
    const avant = lectures();
    panne.add('/rider/moi');
    await s.press('Actualiser la course');
    expect(lectures(), 'the course is read again').toBe(avant + 1);
    expect(s.shows('Pas encore de nouvelle de Séra.'), 'a read that failed never says « nothing new »').toBe(false);
    expect(s.texts()).toContain('Commande annulée après scellé');
    await s.press('Actualiser la course');
    expect(lectures()).toBe(avant + 2);
    expect(s.shows('Pas encore de nouvelle de Séra. Gardez le colis avec vous.'), ecran(s)).toBe(true);
    expect(s.texts()).toContain('Commande annulée après scellé');
    // The line is about THAT read: a later one that fails takes it back.
    panne.add('/rider/moi');
    await s.press('Actualiser la course');
    expect(s.shows('Pas encore de nouvelle de Séra.'), 'an old « nothing new » never outlives a failed read').toBe(false);
    expect(w.calls.filter((x) => x.path !== '/rider/moi').length, 'reading sends no act').toBe(actes);
    expect(m.gardien.get(c.orderId)).toBe(`courier:${RIDER}`);
    s.unmount();
  });
});
