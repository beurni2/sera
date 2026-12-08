import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route, type Screen } from './rendu';
import { __modeChargement } from './doubles/expo-audio';

/**
 * ═══ RENDU — A STAGE THE PHONE COULD NOT KEEP STAYS SAID UNTIL IT IS KEPT ═══
 *
 * The phone keeps, on its own disk, which stage of the course the rider has
 * reached, so a killed app comes back to the right step. When the disk
 * refuses that save, the rider is told plainly — « Le téléphone n'a pas gardé
 * l'étape de cette course. Gardez l'application ouverte. » — with « Réessayer »
 * beside it (founder's words, 2026-12-08). The warning is about THIS save:
 * the network coming back, the outbox emptying or the next read of the
 * session say nothing about it, so none of them may take it away. Only a
 * save that lands does — and then the stage is on the disk.
 *
 * These walks mount the REAL app and press the REAL controls; only
 * `globalThis.fetch` and the native doubles are faked. The stand-ins are
 * `rendu-course-fermee.test.tsx`'s, certified there (as copied into
 * `rendu-course-remplacee.test.tsx`). The disk double refuses writes as a
 * full disk does (`__refuseWrites`).
 *
 * Its bound, like every double here: nothing about appearance.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const RIDER = 'rider-etape';
const DROP = 'DROP-RENDU-ETAPE';
const ETAPE = "Le téléphone n'a pas gardé l'étape de cette course. Gardez l'application ouverte.";
const ACT_MEMORY = 'sera-act-memory.json';

interface Course {
  orderId: string;
  assignmentId: string;
  taskId: string;
  packageId: string;
  pickup: string;
  seal: string;
}
const course = (n: number): Course => ({
  orderId: `ord-etape-${n}`, assignmentId: `as-etape-${n}`, taskId: `task-etape-${n}`, packageId: `pkg-etape-${n}`,
  // Séra's code alphabet has no 0, 1, I, L, O or U: the phone drops a code written outside it.
  pickup: `K7M-9P${'23456789'[n]}`, seal: `SC-4K7M-9PQ${'23456789'[n]}`,
});

type Answer = { status: number; json: Record<string, unknown> };
const ACCEPTEE = { ok: true, kind: 'accepted', ledgerSeq: 1, chainValid: true };

interface Monde {
  course: Course | null;
  verifiees: Set<string>;
  /** Custody's custodian fact, per order. */
  gardien: Map<string, string>;
  partie: boolean;
  arrivee: boolean;
  preuve: boolean;
  readonly vus: Map<string, Answer>;
}
const monde = (c: Course): Monde => ({ course: c, verifiees: new Set(), gardien: new Map(), partie: false, arrivee: false, preuve: false, vus: new Map() });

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
      return {
        status: 200,
        json: {
          ok: true,
          rider: {
            riderId: RIDER, displayName: 'Boss', certified: true, privacyAckOk: true,
            shift: { status: 'on_shift' },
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
            assignment: c === null
              ? null
              : {
                  assignmentId: c.assignmentId, taskId: c.taskId, orderId: c.orderId, status: 'acknowledged',
                  ackDeadline: null,
                  location: { landmark: 'La pharmacie du marché', directions: 'Après le carrefour', zone: 'Gounghin, Ouagadougou' },
                  preuvePhotoRefs: [], repereAudioRef: null,
                  codeRamassage: 'ABC-DEF',
                  ramassageConfirmeAt: '2026-12-03T08:00:00.000Z',
                  codeVerification: c.pickup,
                  codeScelle: c.seal,
                  codeScelleRetour: null,
                  paymentMode: 'FULL_PREPAY',
                  codeRetour: null, retourConfirmeAt: null, codeRetourFournisseur: null,
                  passage: 1, window: null,
                  chaine: { taskId: c.taskId, packageId: c.packageId },
                  retourDecideAt: null,
                },
          },
        },
      };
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
    if (path === '/rider/delivery/drop') {
      if (body?.['dropCode'] !== DROP) return commit({ status: 409, json: { ok: false, reason: 'drop_code_refused' } });
      m.gardien.set(o, 'customer');
      return commit({ status: 200, json: { ok: true, status: 'custody_with_customer' } });
    }
    return null;
  };
}

let disk: typeof import('./doubles/expo-file-system');
let reseau: typeof import('./doubles/expo-network');
beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  disk = await import('./doubles/expo-file-system');
  disk.__resetFiles();
  reseau = await import('./doubles/expo-network');
  __modeChargement(null);
  wiredEnv();
});
afterEach(() => {
  vi.useRealTimers();
});

const ecran = (s: Screen): string => JSON.stringify(s.texts());

describe('a stage the phone could not keep', () => {
  it('the disk refuses the stage after the check and the seal: the warning and « Réessayer »; the network back and the next read leave it; a save that lands clears it', async () => {
    const c = course(1);
    const m = monde(c);
    wire([logistics(m), custody(m)]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Entrer');
    expect(s.shows('Vérifier le colis'), ecran(s)).toBe(true);

    disk.__refuseWrites('sera-act-memory');
    await s.press('Oui', 2);
    await s.press('Oui', 1);
    await s.press('Oui', 0);
    await s.press('Envoyer la vérification');
    expect(m.gardien.get(c.orderId), `sealed: ${ecran(s)}`).toBe(`courier:${RIDER}`);
    expect(disk.__files()[ACT_MEMORY] ?? '', 'the disk kept nothing').not.toContain(c.orderId);

    expect(s.shows(ETAPE), `the rider is told the stage was not kept: ${ecran(s)}`).toBe(true);
    expect(s.canPress('Réessayer'), ecran(s)).toBe(true);
    expect(s.canPress('En route'), 'the course goes on meanwhile').toBe(true);

    await act(async () => reseau.__couper());
    await act(async () => reseau.__retablir());
    for (let i = 0; i < 6; i += 1) await s.settle();
    await s.poll();
    expect(s.texts().length, 'the tree survived').toBeGreaterThan(0);
    expect(s.shows(ETAPE), `the network back and a read do not unsay it: ${ecran(s)}`).toBe(true);

    await s.press('Réessayer');
    expect(s.shows(ETAPE), 'a retry the disk still refuses keeps it').toBe(true);

    disk.__refuseWrites(null);
    await s.press('Réessayer');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(s.shows(ETAPE), `kept now: ${ecran(s)}`).toBe(false);
    expect(disk.__files()[ACT_MEMORY] ?? '', 'the stage is on the disk').toContain(c.orderId);
    expect(s.canPress('En route'), ecran(s)).toBe(true);
    s.unmount();
  });
});
