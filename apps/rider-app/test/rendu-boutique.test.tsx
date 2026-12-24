import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route, type Screen, type Wire } from './rendu';
import { Linking } from './doubles/react-native';
import { LIEU, accepte, affectation, moi, type Lieu } from './doubles/reponses-sera';

/**
 * ═══ RENDU-RÉEL — WHERE THE SUPPLIER'S SHOP IS, AND THE PHONE THERE ═══
 *
 * The founder, 2026-12-24 (« Yes, before the first customer »): the rider sees
 * the supplier's landmark, map point and phone with the course. Walked on the
 * REAL app with the REAL controls: the shop's area on the offer; the whole
 * place, its own itinerary and the call once he accepted; the call on the
 * code page at the stall. The road home of a return shows the same shop:
 * walked in `rendu-retour.test.tsx`, where the whole road is.
 *
 * ⚠ THE STAND-IN is logistics' `riderView` as `affectation()` writes it, each
 * answer judged against the door's recording by the harness; the shop's rule
 * itself is proven on the real Worker by `ramassage-lieu.e2e.test.ts`. The
 * Linking double RECORDS what the app asked the phone to open: whether a
 * dialler or a map opens is the phone's answer. Nothing here about appearance.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const ORDER = 'ord-boutique-1';
const BOUTIQUE = {
  location: { landmark: 'Kiosque orange', directions: 'Deuxième porte à gauche', zone: 'Zogona, Ouagadougou', pin: { lat: 12.3801, lng: -1.4902 } },
  telephone: '+226 70 00-11.22',
};
const { pin: _pin, ...SANS_PIN } = BOUTIQUE.location;
const ITINERAIRE = 'https://www.google.com/maps/dir/?api=1&destination=12.3801,-1.4902';
const APPEL = 'tel:+22670001122';
const LIEU_ABSENT = "Le lieu de la boutique n'est pas encore indiqué. Demandez-le à Séra avant de partir.";

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  const disk = await import('./doubles/expo-file-system');
  disk.__resetFiles();
  wiredEnv();
});
afterEach(() => {
  vi.useRealTimers();
});

interface Monde {
  status: 'active_unacknowledged' | 'acknowledged';
  boutique: { location: Lieu; telephone: string } | null;
  /** Her place, when a test needs its map point too. */
  cliente?: Lieu;
}

function logistics(m: Monde): Route {
  return (path) => {
    if (path === '/rider/moi') {
      return moi({
        assignment: affectation({
          assignmentId: 'as-boutique-1', taskId: 'task-boutique-1', orderId: ORDER, status: m.status,
          codeRamassage: 'ABC-DEF',
          ramassage: m.boutique,
          ...(m.cliente === undefined ? {} : { location: m.cliente }),
        }),
      });
    }
    if (path === '/rider/assignment/ack') {
      const duplicate = m.status === 'acknowledged';
      m.status = 'acknowledged';
      return accepte({ duplicate });
    }
    return null;
  };
}

async function ouvrir(m: Monde): Promise<{ s: Screen; w: Wire }> {
  const w = wire([logistics(m)]);
  const s = await mountRider();
  await s.type(CODE);
  await s.press('Me connecter');
  return { s, w };
}
const ecran = (s: Screen): string => JSON.stringify(s.texts());
/** What the app asked the phone to open while `f` ran, and nothing sent to Séra by it. */
async function ouvertPar(w: Wire, f: () => Promise<void>): Promise<string[]> {
  const avant = Linking.opened.length;
  const envois = w.calls.length;
  await f();
  expect(w.calls.length, 'a map or a call is not an act on Séra').toBe(envois);
  return Linking.opened.slice(avant);
}

/** Her place and her point, distinct from the shop's. */
const CLIENTE: Lieu = { ...LIEU, pin: { lat: 12.3611, lng: -1.5402 } };

describe('before he accepts: the shop’s area alone', () => {
  it('the offer names the area of the pickup and of the delivery, and offers neither a map nor a call', async () => {
    // What Séra sends on an offer (the area alone) is proven on the real
    // Worker, not here: this stand-in already holds to it.
    const { s } = await ouvrir({ status: 'active_unacknowledged', boutique: BOUTIQUE });
    expect(s.shows('Nouvelle course'), ecran(s)).toBe(true);
    expect(s.shows('Ramassage à Zogona, Ouagadougou'), ecran(s)).toBe(true);
    expect(s.shows('Livraison à Gounghin, Ouagadougou'), ecran(s)).toBe(true);
    expect(s.canPress('Appeler la boutique')).toBe(false);
    expect(s.canPress('Itinéraire vers la boutique')).toBe(false);
    expect(s.canPress('Accepter la course')).toBe(true);
    s.unmount();
  });

  it('no place sent: the offer says nothing of an area, and is answered all the same', async () => {
    const { s } = await ouvrir({ status: 'active_unacknowledged', boutique: null });
    expect(s.shows('Nouvelle course'), ecran(s)).toBe(true);
    expect(s.shows('Ramassage à'), ecran(s)).toBe(false);
    expect(s.shows('Ramassage chez le fournisseur, puis livraison.'), ecran(s)).toBe(true);
    await s.press('Accepter la course');
    expect(s.shows('Aller au ramassage'), ecran(s)).toBe(true);
    s.unmount();
  });
});

describe('once he accepted: the shop’s place, its map and the call', () => {
  it('« Aller au ramassage »: the shop first with its own itinerary, the number in words and the call; then her place; the pickup page keeps the call', async () => {
    const { s, w } = await ouvrir({ status: 'active_unacknowledged', boutique: BOUTIQUE });
    await s.press('Accepter la course');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(s.shows('Aller au ramassage'), ecran(s)).toBe(true);
    // The shop leads, her place follows it.
    const lus = s.texts();
    expect(lus, ecran(s)).toEqual(expect.arrayContaining(['Repère de la boutique', 'Kiosque orange', 'Deuxième porte à gauche', 'Zogona, Ouagadougou', 'La pharmacie du marché']));
    expect(lus.indexOf('Kiosque orange'), ecran(s)).toBeLessThan(lus.indexOf('Ensuite, la livraison ici :'));
    expect(lus.indexOf('Ensuite, la livraison ici :'), ecran(s)).toBeLessThan(lus.indexOf('La pharmacie du marché'));
    expect(s.shows('Le GPS mène au point exact de la boutique. Le repère reste votre guide.'), ecran(s)).toBe(true);
    expect(s.shows(LIEU_ABSENT)).toBe(false);
    // The number is on screen too: a phone that cannot dial still shows it.
    expect(s.shows('Téléphone de la boutique : +226\u00a070\u00a000-11.22'), ecran(s)).toBe(true);

    expect(await ouvertPar(w, () => s.press('Itinéraire vers la boutique'))).toEqual([ITINERAIRE]);
    expect(await ouvertPar(w, () => s.press('Appeler la boutique'))).toEqual([APPEL]);

    await s.press('Continuer le ramassage');
    expect(s.shows('Code de ramassage'), ecran(s)).toBe(true);
    expect(s.shows('ABC-DEF'), ecran(s)).toBe(true);
    expect(s.shows('Téléphone de la boutique : +226\u00a070\u00a000-11.22'), ecran(s)).toBe(true);
    expect(await ouvertPar(w, () => s.press('Appeler la boutique'))).toEqual([APPEL]);
    expect(s.canPress('Actualiser'), 'the page’s own act stays').toBe(true);
    s.unmount();
  });

  it('opened early, before the supplier confirms: the waiting page has no way back, so it carries the place and its map itself', async () => {
    const { s, w } = await ouvrir({ status: 'acknowledged', boutique: BOUTIQUE });
    await s.press('Continuer le ramassage');
    expect(s.canPress('Retour à la course'), ecran(s)).toBe(true);
    expect(s.shows('Kiosque orange'), 'the place is one press back').toBe(false);

    await s.press('Actualiser');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows('Ramassage en attente'), ecran(s)).toBe(true);
    expect(s.canPress('Retour à la course'), ecran(s)).toBe(false);
    expect(s.shows('Kiosque orange'), ecran(s)).toBe(true);
    expect(await ouvertPar(w, () => s.press('Itinéraire vers la boutique'))).toEqual([ITINERAIRE]);
    expect(await ouvertPar(w, () => s.press('Appeler la boutique'))).toEqual([APPEL]);
    expect(s.canPress('Actualiser'), 'the page’s own act stays').toBe(true);
    s.unmount();
  });

  it('no phone on the card: the place and its map, no call and no empty number anywhere', async () => {
    const { s } = await ouvrir({ status: 'acknowledged', boutique: { ...BOUTIQUE, telephone: '' } });
    expect(s.shows('Kiosque orange'), ecran(s)).toBe(true);
    expect(s.canPress('Itinéraire vers la boutique'), ecran(s)).toBe(true);
    expect(s.canPress('Appeler la boutique')).toBe(false);
    expect(s.shows('Téléphone de la boutique')).toBe(false);
    await s.press('Continuer le ramassage');
    expect(s.shows('Code de ramassage'), ecran(s)).toBe(true);
    expect(s.canPress('Appeler la boutique')).toBe(false);
    s.unmount();
  });

  it('two places on the map, two itineraries: the shop’s row leads to the shop, hers to her', async () => {
    const { s, w } = await ouvrir({ status: 'active_unacknowledged', boutique: BOUTIQUE, cliente: CLIENTE });
    await s.press('Accepter la course');
    expect(await ouvertPar(w, () => s.press('Itinéraire vers la boutique'))).toEqual([ITINERAIRE]);
    expect(await ouvertPar(w, () => s.press('Itinéraire — ouvrir le GPS'))).toEqual(['https://www.google.com/maps/dir/?api=1&destination=12.3611,-1.5402']);
    s.unmount();
  });

  it('no point on the map: the words and the call, no itinerary row for the shop', async () => {
    const { s, w } = await ouvrir({ status: 'acknowledged', boutique: { ...BOUTIQUE, location: SANS_PIN } });
    expect(s.shows('Kiosque orange'), ecran(s)).toBe(true);
    expect(s.canPress('Itinéraire vers la boutique')).toBe(false);
    expect(s.shows('Le GPS mène au point exact de la boutique.')).toBe(false);
    expect(await ouvertPar(w, () => s.press('Appeler la boutique'))).toEqual([APPEL]);
    s.unmount();
  });

  it('no place sent at all: said in plain words, and the pickup is never blocked by it', async () => {
    const { s } = await ouvrir({ status: 'acknowledged', boutique: null });
    expect(s.shows(LIEU_ABSENT), ecran(s)).toBe(true);
    expect(s.shows('Repère de la boutique')).toBe(false);
    expect(s.canPress('Appeler la boutique')).toBe(false);
    await s.press('Continuer le ramassage');
    expect(s.shows('Code de ramassage'), ecran(s)).toBe(true);
    s.unmount();
  });
});
