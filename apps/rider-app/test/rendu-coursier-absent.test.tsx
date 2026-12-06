import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route, type Screen } from './rendu';
import { __resetFiles } from './doubles/expo-file-system';
import { __modeChargement } from './doubles/expo-audio';

/**
 * ═══ RENDU — THE SAME ORDER, GIVEN AGAIN AFTER « LE COURSIER NE REVIENT PAS » ═══
 *
 * The rider checked the goods at the stall and left before the seal. The
 * founder pressed « Le coursier ne revient pas »: custody cancelled the check
 * and made a new pickup code, and the course came back to « Prêt à livrer ».
 * Logistics may give that order again to ANY rider — the same one included
 * (`logistics-service/test/coursier-absent.e2e.test.ts`). Given again, it is a
 * NEW course: the phone must start at the stall's checklist with the new code,
 * never on a seal screen remembered from the course that was cancelled (a seal
 * custody refuses, with no button, and the rider stuck there for good).
 *
 * These walks mount the REAL app and press the REAL controls; only
 * `globalThis.fetch` and the native doubles are faked.
 *
 * ⚠ THE STAND-INS ARE CERTIFIED, NEVER KINDER:
 *  · `/rider/moi` gives the course as `rendu-course-fermee` does, each course
 *    under its own assignment id — logistics mints a new one at every assign —
 *    and `assignment: null` while the course is back in « Prêt à livrer ».
 *  · custody answers as `custody-do.ts` does: a check with the pickup code
 *    accepted once; after the cancel (`/produce/pickup/annuler`, which voids
 *    the check and releases the old code) the old code answers `409
 *    pickup_code_refused`, and a seal with no accepted check after the cancel
 *    answers `409 verification_not_accepted`; the new code is checked like the
 *    first. A command already answered is answered again from the record.
 *  · a seal sent while the network is down never reaches custody: the fake
 *    `fetch` rejects, as a phone with no signal does.
 *
 * Its bound, like every double here: nothing about appearance.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const ORDER = 'ord-rendu-absent';
const RIDER = 'rider-absent';
const PICKUP_1 = 'K7M-9PQ';
const PICKUP_2 = 'R4T-2WX';
const SEAL = 'SC-4K7M-9PQR';
const TASK = 'task-absent-1';
const PKG = 'pkg-absent-1';

type Answer = { status: number; json: Record<string, unknown> };

const ACCEPTEE = { ok: true, kind: 'accepted', ledgerSeq: 1, chainValid: true };
const SCELLEE = { ok: true, status: 'custody_with_courier', riderId: RIDER, chain: { task_id: TASK, package_id: PKG } };

interface Monde {
  /** The course the book gives him, by its assignment id; `null` while it waits in « Prêt à livrer ». */
  assignation: string | null;
  /** The pickup code custody holds for this order now. */
  pickup: string;
  verifiee: boolean;
  gardien: string | null;
  /** No signal: a seal never reaches custody. */
  horsReseau: boolean;
  readonly vus: Map<string, Answer>;
}

const monde = (): Monde => ({ assignation: 'as-absent-1', pickup: PICKUP_1, verifiee: false, gardien: null, horsReseau: false, vus: new Map() });

function logistics(m: Monde): Route {
  return (path) => {
    if (path === '/rider/moi') {
      const as = m.assignation;
      const tenu = m.gardien === `courier:${RIDER}`;
      const stops =
        as === null
          ? []
          : tenu
            ? [{ stopId: `livraison-${as}`, kind: 'livraison', assignmentId: as, taskId: TASK, orderId: ORDER }]
            : [
                { stopId: `ramassage-${as}`, kind: 'ramassage', assignmentId: as, taskId: TASK, orderId: ORDER },
                { stopId: `livraison-${as}`, kind: 'livraison', assignmentId: as, taskId: TASK, orderId: ORDER },
              ];
      const inventaire = tenu ? [PKG] : [];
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
              custodyReadings: [{ orderId: ORDER, reading: m.gardien === null ? 'inconnue' : tenu ? 'coursier' : 'ailleurs', asOf: '2026-12-06T09:00:00.000Z' }],
            },
            finDeServiceAutorisee: false,
            assignment:
              as === null
                ? null
                : {
                    assignmentId: as, taskId: TASK, orderId: ORDER, status: 'acknowledged',
                    ackDeadline: null,
                    location: { landmark: 'La pharmacie du marché', directions: 'Après le carrefour', zone: 'Gounghin, Ouagadougou' },
                    preuvePhotoRefs: [], repereAudioRef: null,
                    codeRamassage: 'ABC-DEF',
                    ramassageConfirmeAt: '2026-12-06T08:00:00.000Z',
                    codeVerification: m.pickup,
                    codeScelle: SEAL,
                    codeScelleRetour: null,
                    paymentMode: 'FULL_PREPAY',
                    codeRetour: null, retourConfirmeAt: null, codeRetourFournisseur: null,
                    passage: 1, window: null,
                    chaine: { taskId: TASK, packageId: PKG },
                    retourDecideAt: null,
                  },
          },
        },
      };
    }
    if (path === '/rider/assignment/ack') return { status: 200, json: { ok: true, status: 'acknowledged', pending: false, anchored: true, duplicate: true } };
    return null;
  };
}

function custody(m: Monde): Route {
  return (path, body) => {
    if (!path.startsWith('/rider/') || path === '/rider/moi' || path.startsWith('/rider/shift') || path === '/rider/assignment/ack') return null;
    if (path === '/rider/custody/begin' && m.horsReseau) throw new TypeError('Network request failed');
    const id = String(body?.['command_id']);
    const prior = m.vus.get(id);
    if (prior !== undefined) return { status: prior.status, json: { ...prior.json, duplicate: true } };
    const commit = (a: Answer): Answer => {
      m.vus.set(id, a);
      return a;
    };
    if (path === '/rider/verification') {
      if (m.verifiee || body?.['presentedPickupCode'] !== m.pickup) {
        return commit({ status: 409, json: { ok: false, kind: 'invalid', reason: 'pickup_code_refused', detail: 'secret_already_used' } });
      }
      m.verifiee = true;
      return commit({ status: 200, json: ACCEPTEE });
    }
    if (path === '/rider/custody/begin') {
      if (!m.verifiee) return commit({ status: 409, json: { ok: false, reason: 'verification_not_accepted' } });
      if (m.gardien !== null) return commit({ status: 409, json: { ok: false, reason: 'seal_already_used' } });
      m.gardien = `courier:${RIDER}`;
      return commit({ status: 200, json: SCELLEE });
    }
    return null;
  };
}

/** The founder's « Le coursier ne revient pas »: the check is cancelled, a new code is made, the course goes back to « Prêt à livrer ». */
function coursierAbsent(m: Monde): void {
  m.verifiee = false;
  m.pickup = PICKUP_2;
  m.assignation = null;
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
type Appels = ReturnType<typeof wire>['calls'];
const sceaux = (calls: Appels, depuis: number): number => calls.slice(depuis).filter((c) => c.path === '/rider/custody/begin').length;

/** The stall's check, as a rider does it: three « Oui » and « Envoyer la vérification ». */
async function verifier(s: Screen): Promise<void> {
  await s.press('Oui', 2);
  await s.press('Oui', 1);
  await s.press('Oui', 0);
  await s.press('Envoyer la vérification');
}

describe('the same order, given again after « Le coursier ne revient pas »', () => {
  it('the rider who checked and left is given it again: the checklist with the new code, no seal sent by itself, and the new check seals', async () => {
    const m = monde();
    const w = wire([logistics(m), custody(m)]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Entrer');
    expect(s.shows('Vérifier le colis'), ecran(s)).toBe(true);

    // He checks; the seal never reaches custody; he leaves.
    m.horsReseau = true;
    await verifier(s);
    expect(m.verifiee, 'the check was accepted').toBe(true);
    expect(m.gardien, 'no seal reached custody').toBe(null);

    // The founder cancels his check; the course goes back to « Prêt à livrer ».
    coursierAbsent(m);
    m.horsReseau = false;
    await s.poll();
    expect(s.texts().length, 'the tree survived the poll').toBeGreaterThan(0);

    // The same order is given again — to him, under a new assignment.
    const avant = w.calls.length;
    m.assignation = 'as-absent-2';
    await s.poll();
    expect(s.texts().length, 'the tree survived the poll').toBeGreaterThan(0);
    expect(sceaux(w.calls, avant), `no seal is sent by itself for a check that was cancelled: ${ecran(s)}`).toBe(0);
    expect(s.shows('Vérifier le colis'), `the stall's checklist, for the new course: ${ecran(s)}`).toBe(true);

    // The new check, with the new code, reaches custody and the seal follows.
    await verifier(s);
    const verifs = w.calls.slice(avant).filter((c) => c.path === '/rider/verification');
    expect(verifs.at(-1)?.body?.['presentedPickupCode'], 'the new code is the one sent').toBe(PICKUP_2);
    expect(m.gardien, `sealed: ${ecran(s)}`).toBe(`courier:${RIDER}`);
    expect(s.canPress('En route'), ecran(s)).toBe(true);
    s.unmount();
  });

  it('killed and opened again after the order came back to him: the checklist, never a refused seal', async () => {
    const m = monde();
    wire([logistics(m), custody(m)]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Entrer');
    m.horsReseau = true;
    await verifier(s);
    expect(m.verifiee).toBe(true);

    coursierAbsent(m);
    m.horsReseau = false;
    m.assignation = 'as-absent-2';
    s.unmount();

    const w2 = wire([logistics(m), custody(m)]);
    const s2 = await mountRider();
    await s2.type(CODE);
    await s2.press('Entrer');
    expect(s2.texts().length, 'the tree survived the launch').toBeGreaterThan(0);
    expect(sceaux(w2.calls, 0), `no seal is sent by itself: ${ecran(s2)}`).toBe(0);
    expect(s2.shows('Vérifier le colis'), ecran(s2)).toBe(true);
    await verifier(s2);
    expect(m.gardien, ecran(s2)).toBe(`courier:${RIDER}`);
    expect(s2.canPress('En route'), ecran(s2)).toBe(true);
    s2.unmount();
  });

  it('given again between two polls — the course never seen leaving: the checklist, never a refused seal', async () => {
    const m = monde();
    const w = wire([logistics(m), custody(m)]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Entrer');
    m.horsReseau = true;
    await verifier(s);
    expect(m.verifiee).toBe(true);

    coursierAbsent(m);
    m.horsReseau = false;
    const avant = w.calls.length;
    m.assignation = 'as-absent-2';
    await s.poll();
    expect(s.texts().length, 'the tree survived the poll').toBeGreaterThan(0);
    expect(sceaux(w.calls, avant), `no seal is sent by itself: ${ecran(s)}`).toBe(0);
    expect(s.shows('Vérifier le colis'), ecran(s)).toBe(true);
    await verifier(s);
    expect(m.gardien, ecran(s)).toBe(`courier:${RIDER}`);
    expect(s.canPress('En route'), ecran(s)).toBe(true);
    s.unmount();
  });

  it('control — killed on the same course after the check: the phone still resumes on the seal, and the seal lands', async () => {
    const m = monde();
    wire([logistics(m), custody(m)]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Entrer');
    m.horsReseau = true;
    await verifier(s);
    expect(m.verifiee).toBe(true);
    m.horsReseau = false;
    s.unmount();

    const w2 = wire([logistics(m), custody(m)]);
    const s2 = await mountRider();
    await s2.type(CODE);
    await s2.press('Entrer');
    expect(s2.texts().length, 'the tree survived the launch').toBeGreaterThan(0);
    expect(w2.calls.some((c) => c.path === '/rider/verification'), 'the spent code is never sent again').toBe(false);
    expect(m.gardien, `the remembered check seals: ${ecran(s2)}`).toBe(`courier:${RIDER}`);
    expect(s2.canPress('En route'), ecran(s2)).toBe(true);
    s2.unmount();
  });
});
