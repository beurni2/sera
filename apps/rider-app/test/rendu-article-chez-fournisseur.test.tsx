import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route, type Screen, type Wire } from './rendu';
import { __resetFiles } from './doubles/expo-file-system';
import { __modeChargement } from './doubles/expo-audio';

/**
 * ═══ RENDU — AN ARTICLE OF THE BAG LEFT AT ITS SUPPLIER ═══
 *
 * A bag of two articles where the session names one « non_enlevee »: it never
 * left its supplier (no courier took it under seal, no check of it was
 * accepted) and is not the rider's to carry. The phone reads that word now,
 * before logistics serves it, so a phone already in a rider's hand understands
 * it the day it comes. The rider checks, seals, carries and hands over only
 * what he carries; nothing is ever sent for the article left at the stall, and
 * he reaches « Livré » and the end of the course. The four questions: the
 * tree survives every tap, each primary action is present and wired, the acts
 * that fire by themselves (the seal, the door proof) leave no article behind,
 * and he reaches the next screen.
 *
 * These walks mount the REAL app and press the REAL controls; only
 * `globalThis.fetch` and the native doubles are faked.
 *
 * ⚠ THE STAND-INS: `/rider/moi` serves the bag in logistics' `colisVue`
 * shape (packageId, articles with orderId, libelle, chaine, etat), the course
 * leaving the session once its last carried article is delivered (logistics
 * closes a bag's course when every article is settled, an article left at
 * its supplier among them). Custody answers per order as `custody-do.ts`
 * does on a pay-at-door order whose payment the provider confirmed: the check
 * accepted, the seal `custody_with_courier`, the door proof recorded, her
 * accord `accepted`, her code `custody_with_customer` once her accord is
 * noted (`inspection_not_accepted` before).
 *
 * Its bound, like every double here: nothing about appearance.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const A = 'ord-four-a';
const B = 'ord-four-b';
const TASK = 'task-four-1';
const PICKUP = 'K7M-9PQ';
const SEAL = 'SC-4K7M-9PQR';
const DROP = '771204';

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

interface Monde { acceptee: boolean; livree: boolean; accords: Set<string> }

function logistics(m: Monde): Route {
  return (path) => {
    if (path === '/rider/moi') {
      const acc = m.acceptee;
      return {
        status: 200,
        json: {
          ok: true,
          rider: {
            riderId: 'rider-four', displayName: 'Boss', certified: true, privacyAckOk: true, shift: { status: 'on_shift' },
            assignment: m.livree ? null : {
              assignmentId: 'as-four-1', taskId: TASK, orderId: A, status: acc ? 'acknowledged' : 'active_unacknowledged', ackDeadline: null,
              location: acc ? { landmark: 'La pharmacie du marché', directions: 'Après le carrefour', zone: 'Gounghin, Ouagadougou' } : { zone: 'Gounghin, Ouagadougou' },
              preuvePhotoRefs: [], repereAudioRef: null,
              codeRamassage: acc ? 'ABC-DEF' : null, ramassageConfirmeAt: '2026-12-06T08:00:00.000Z',
              codeVerification: acc ? PICKUP : null, codeScelle: acc ? SEAL : null, codeScelleRetour: null,
              paymentMode: 'DELIVERY_FEE_PREPAID_PRODUCT_AT_DOOR', codeRetour: null, retourConfirmeAt: null, codeRetourFournisseur: null,
              passage: 1, window: null, chaine: { taskId: TASK, packageId: `pkg-${A}` }, retourDecideAt: null,
              colis: {
                packageId: 'col-four-1',
                articles: [
                  { orderId: A, libelle: 'Le pagne wax', chaine: { taskId: TASK, packageId: `pkg-${A}` }, etat: 'en_cours' },
                  { orderId: B, libelle: 'Les sandales', chaine: { taskId: TASK, packageId: `pkg-${B}` }, etat: 'non_enlevee' },
                ],
              },
            },
          },
        },
      };
    }
    if (path === '/rider/assignment/ack') {
      m.acceptee = true;
      return { status: 200, json: { ok: true, status: 'acknowledged', pending: false, anchored: true } };
    }
    return null;
  };
}

function custody(m: Monde): Route {
  const r = (status: number, json: Record<string, unknown>) => ({ status, json });
  return (path, body) => {
    const o = String(body?.['orderId'] ?? (body?.['bundle'] as Record<string, unknown> | undefined)?.['orderId'] ?? '');
    if (path === '/rider/verification') return r(200, { ok: true, kind: 'accepted', ledgerSeq: 1, chainValid: true });
    if (path === '/rider/custody/begin') return r(200, { ok: true, status: 'custody_with_courier', chain: { task_id: TASK, package_id: `pkg-${o}` } });
    if (path === '/rider/transit/depart') return r(200, { ok: true, status: 'departed' });
    if (path === '/rider/transit/arrive') return r(200, { ok: true, status: 'arrived' });
    if (path === '/rider/delivery/evidence') return r(200, { ok: true, status: 'evidence_recorded' });
    if (path === '/rider/door/inspection') {
      m.accords.add(o);
      return r(200, { ok: true, kind: 'accepted' });
    }
    if (path === '/rider/delivery/drop') {
      if (!m.accords.has(o)) return r(409, { ok: false, reason: 'inspection_not_accepted' });
      if (body?.['dropCode'] !== DROP) return r(409, { ok: false, reason: 'secret_mismatch' });
      m.livree = true;
      return r(200, { ok: true, status: 'custody_with_customer' });
    }
    return null;
  };
}

const RIDER_ACTS = ['/rider/verification', '/rider/custody/begin', '/rider/transit/depart', '/rider/transit/arrive', '/rider/delivery/evidence', '/rider/door/inspection', '/rider/delivery/drop'];
const pourB = (w: Wire) => w.calls.filter((c) => RIDER_ACTS.includes(c.path) && (c.body?.['orderId'] === B || (c.body?.['bundle'] as Record<string, unknown> | undefined)?.['orderId'] === B));
const ecran = (s: Screen): string => JSON.stringify(s.texts());

describe('an article of the bag left at its supplier', () => {
  it('he carries and hands over only what he carries, never acts for the article left at the stall, and reaches « Livré »', async () => {
    const m: Monde = { acceptee: false, livree: false, accords: new Set() };
    const w = wire([logistics(m), custody(m)]);
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Entrer');
    expect(s.shows('Les sandales'), `the article left at its supplier is not shown: ${ecran(s)}`).toBe(false);
    await s.press('Accepter la course');
    for (let i = 2; i >= 0; i -= 1) await s.press('Oui', i);
    await s.press('Envoyer la vérification');
    for (let i = 0; i < 4; i += 1) await s.settle();
    await s.press('En route');
    await s.press('Je suis arrivé');
    for (let i = 0; i < 4; i += 1) await s.settle();

    expect(s.shows('Article 1 sur 1'), ecran(s)).toBe(true);
    expect(s.shows('Le pagne wax'), ecran(s)).toBe(true);
    expect(s.shows('Les sandales'), ecran(s)).toBe(false);
    await s.press('La cliente le garde');
    await s.type(DROP);
    expect(s.canPress('Confirmer la remise'), ecran(s)).toBe(true);
    await s.press('Confirmer la remise');
    expect(s.shows('Livré. Merci.'), ecran(s)).toBe(true);

    for (const p of ['/rider/verification', '/rider/custody/begin', '/rider/door/inspection', '/rider/delivery/drop']) {
      expect(w.calls.filter((c) => c.path === p).map((c) => c.body?.['orderId']), p).toEqual([A]);
    }
    expect(pourB(w), 'nothing is ever sent for the article left at its supplier').toEqual([]);
    await s.poll();
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows('Le pagne wax'), `the course has ended on his screen: ${ecran(s)}`).toBe(false);
    s.unmount();
  }, 30_000);
});
