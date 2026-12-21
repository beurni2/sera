import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route, type Screen, type Wire } from './rendu';
import { __modeChargement } from './doubles/expo-audio';
import { accepte, affectation, LIEU, moi } from './doubles/reponses-sera';

/**
 * ═══ RENDU — A NEW COURSE, FROM THE OFFER TO THE WAY TO THE PICKUP (R13–R17) ═══
 *
 * The rider app's new course screens, walked on the REAL app with the REAL
 * controls: the offer (R13), the accord on its way (R14), a course that left
 * before he held it (R15), and the way to the pickup with the delivery that
 * follows (R16) or with her repère not yet arrived (R17).
 *
 * What each walk asks is the four questions of the screen law: the tree
 * survives the tap, the one primary action is there, pressable and wired,
 * an act that fails leaves a way on, and he reaches the next screen.
 *
 * ⚠ THE STAND-IN: `/rider/moi` and the ack door, answering from the walk's
 * own world in the shapes `affectation()` and `moi()` give — the shapes the
 * real Worker's `riderView` serves, certified by `prise-en-charge.e2e.test.ts`
 * — and every answer judged against the doors' recordings by the harness. The
 * ack door's refusals are its recorded ones (409 `not_active`, 409
 * `rider_not_assignable`); a 503 with no reason is the platform's, not the
 * door's. Its bound, like every double here: nothing about appearance.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const ORDER = 'ord-r4-1';
const VOIX = 'media/11111111-2222-4333-8444-555555555555';
const PIN = { lat: 12.371532, lng: -1.519931 };

let reseau: typeof import('./doubles/expo-network');
beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  const disk = await import('./doubles/expo-file-system');
  disk.__resetFiles();
  reseau = await import('./doubles/expo-network');
  __modeChargement(null);
  wiredEnv();
});
afterEach(() => {
  vi.useRealTimers();
});

type Accord = 'ok' | 'muet_note' | 'muet_perdu' | 'not_active' | 'unknown_assignment' | 'rider_not_assignable';
interface Monde {
  status: 'active_unacknowledged' | 'acknowledged';
  course: boolean;
  /** Séra's answer-by time; `undefined` is a fresh offer's (hours ahead). */
  avant?: string;
  /** Her landmark and words reached Séra (they come with « Accepter »). */
  repere: boolean;
  pin: boolean;
  ramassageConfirmeAt: string | null;
  /** The packages the ledger places with him. */
  inventaire: string[];
  /** The stop the ledger reads for this course; `undefined` is the pickup's. */
  etape?: 'livraison';
  passage: number;
  certifie: boolean;
  accord: Accord;
  /** The next reads of his session fail (the platform's 503, no reason of the door's). */
  lecturesEnPanne: number;
  /** Which course Séra offers: a new number is a new course. */
  numero: number;
}
const monde = (o: Partial<Monde> = {}): Monde => ({
  status: 'active_unacknowledged',
  course: true,
  repere: true,
  pin: false,
  ramassageConfirmeAt: null,
  inventaire: [],
  passage: 1,
  certifie: true,
  accord: 'ok',
  lecturesEnPanne: 0,
  numero: 1,
  ...o,
});

function logistics(m: Monde): Route {
  return (path) => {
    if (path === '/rider/moi') {
      if (m.lecturesEnPanne > 0) {
        m.lecturesEnPanne -= 1;
        return { status: 503, json: { ok: false } };
      }
      if (!m.course) return moi({ assignment: null, certified: m.certifie });
      const acceptee = m.status === 'acknowledged';
      return moi({
        certified: m.certifie,
        assignment: affectation({
          assignmentId: `as-r4-${String(m.numero)}`,
          taskId: `task-r4-${String(m.numero)}`,
          orderId: `${ORDER}-${String(m.numero)}`,
          status: m.status,
          ...(m.avant === undefined ? {} : { ackDeadline: m.avant }),
          location: m.repere ? (m.pin ? { ...LIEU, pin: PIN } : LIEU) : { zone: LIEU.zone ?? '' },
          repereAudioRef: acceptee && m.repere ? VOIX : null,
          codeRamassage: acceptee ? 'ABC-DEF' : null,
          ramassageConfirmeAt: m.ramassageConfirmeAt,
          // Withheld by `affectation()` until he accepted AND the supplier confirmed — the Worker's bound.
          codeVerification: 'K7M-9PQ',
          codeScelle: 'SC-4K7M-9PQR',
          passage: m.passage,
        }),
        // A parcel already his, from another course: this course's stop is still the pickup.
        manifeste: { ...(m.inventaire.length > 0 ? { inventaire: m.inventaire } : {}), ...(m.etape === undefined ? {} : { etape: m.etape }) },
      });
    }
    if (path === '/rider/assignment/ack') {
      switch (m.accord) {
        case 'ok': {
          const duplicate = m.status === 'acknowledged';
          m.status = 'acknowledged';
          return accepte({ duplicate });
        }
        // No readable answer — the book kept the accord, or never had it.
        case 'muet_note':
          m.status = 'acknowledged';
          m.accord = 'ok';
          return { status: 503, json: { ok: false } };
        case 'muet_perdu':
          m.accord = 'ok';
          return { status: 503, json: { ok: false } };
        case 'not_active':
          m.course = false;
          return { status: 409, json: { ok: false, reason: 'not_active', anchored: false } };
        case 'unknown_assignment':
          m.course = false;
          return { status: 404, json: { ok: false, reason: 'unknown_assignment' } };
        // The Worker's ack door: a rider un-certified after the offer does not
        // accept it; the offer stays his until its own lease sends it back.
        case 'rider_not_assignable':
          m.certifie = false;
          return { status: 409, json: { ok: false, reason: 'rider_not_assignable' } };
      }
    }
    return null;
  };
}

/** Holds the ack door's answer until the walk lets it go — the accord in flight.
 *  `envois` counts the accords that left the phone, answered or not. */
function retenirAccord(): { lacher: () => void; envois: () => number } {
  const dessous = globalThis.fetch;
  let lacher!: () => void;
  let n = 0;
  const porte = new Promise<void>((r) => {
    lacher = r;
  });
  (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    if (new URL(input, 'http://sera.test').pathname === '/rider/assignment/ack') {
      n += 1;
      await porte;
    }
    return dessous(input, init);
  };
  return { lacher, envois: () => n };
}

/** Holds his decline in the air for good, and records what left the phone.
 *  The decline door has no recording yet, so no walk may make it answer:
 *  what is asked here is only that the tap left, once, for that door, on his
 *  code. A request never answered is never judged. */
function retenirRefus(): { envois: () => { auth: string | null; corps: unknown }[] } {
  const dessous = globalThis.fetch;
  const envois: { auth: string | null; corps: unknown }[] = [];
  (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    if (new URL(input, 'http://sera.test').pathname === '/rider/assignment/decline') {
      envois.push({
        auth: new Headers(init?.headers).get('Authorization'),
        corps: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
      });
      return new Promise<Response>(() => undefined);
    }
    return dessous(input, init);
  };
  return { envois: () => envois };
}

/** Holds every read of his session while armed — the read after an answer, on a slow road. */
function retenirLectures(): { armer: () => void; lacher: () => void } {
  const dessous = globalThis.fetch;
  let arme = false;
  let lacher: () => void = () => undefined;
  let porte: Promise<void> = Promise.resolve();
  (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    if (arme && new URL(input, 'http://sera.test').pathname === '/rider/moi') await porte;
    return dessous(input, init);
  };
  return {
    armer: () => {
      arme = true;
      porte = new Promise<void>((r) => {
        lacher = () => {
          arme = false;
          r();
        };
      });
    },
    lacher: () => lacher(),
  };
}

async function ouvrir(m: Monde, retenir = false): Promise<{ s: Screen; w: Wire; lacher: () => void; envois: () => number }> {
  const w = wire([logistics(m)]);
  const { lacher, envois } = retenir ? retenirAccord() : { lacher: () => undefined, envois: () => 0 };
  const s = await mountRider();
  await s.type(CODE);
  await s.press('Me connecter');
  return { s, w, lacher, envois };
}

const ecran = (s: Screen): string => JSON.stringify(s.texts());
const accords = (w: Wire): number => w.calls.filter((c) => c.path === '/rider/assignment/ack').length;
const actesDeGarde = (w: Wire): string[] =>
  w.calls.map((c) => c.path).filter((p) => p !== '/rider/moi' && p !== '/rider/assignment/ack');
const ETAPES = ['Ramassage', 'En route', 'Remise', 'Terminée'];
const AIDE = 'Si vous avez encore le colis, gardez-le et appelez Séra.';

describe('the newest read of his session wins', () => {
  it('a slow read that left first and lands last never puts back a course a newer read took away', async () => {
    const m = monde();
    wire([logistics(m)]);
    // The next read of his session is answered at once but reaches the phone
    // only when the walk lets it go: a slow road.
    let retenir = false;
    let lacher: (() => void) | null = null;
    const dessous = globalThis.fetch;
    (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit): Promise<Response> => {
      const res = await dessous(input, init);
      if (retenir && new URL(input, 'http://sera.test').pathname === '/rider/moi') {
        retenir = false;
        await new Promise<void>((r) => {
          lacher = r;
        });
      }
      return res;
    };
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    expect(s.shows('Nouvelle course'), ecran(s)).toBe(true);

    retenir = true;
    await s.poll();
    expect(lacher, 'the slow read is in the air').not.toBeNull();
    m.course = false;
    await s.poll();
    for (let i = 0; i < 3; i += 1) await s.settle();
    expect(s.shows('Nouvelle course'), `the newer read took it away: ${ecran(s)}`).toBe(false);

    await act(async () => (lacher as (() => void) | null)?.());
    for (let i = 0; i < 3; i += 1) await s.settle();
    expect(s.shows('Nouvelle course'), `the older read changes nothing: ${ecran(s)}`).toBe(false);
    expect(s.canPress('Accepter la course')).toBe(false);
    s.unmount();
  });
});

describe('R13 — « Nouvelle course »: the course, where it goes, and Séra’s own answer-by time', () => {
  it('with an answer-by time: the scope, the area labelled as the delivery, the hour and what follows it, and « Accepter » wired', async () => {
    const { s, w } = await ouvrir(monde({ avant: '2099-08-10T14:30:00.000Z' }));
    expect(s.shows('Nouvelle course'), ecran(s)).toBe(true);
    expect(s.shows('Course assignée par Séra'), ecran(s)).toBe(true);
    expect(s.shows('Ramassage chez le fournisseur, puis livraison.'), ecran(s)).toBe(true);
    expect(s.shows('Livraison à Gounghin, Ouagadougou'), ecran(s)).toBe(true);
    expect(s.shows('Vous voyez le quartier. Le lieu exact arrive quand vous acceptez.'), ecran(s)).toBe(true);
    expect(s.shows('Répondez avant 14:30'), `Séra's hour, in Ouagadougou time: ${ecran(s)}`).toBe(true);
    expect(s.shows('Après, la course repart dans la file.'), ecran(s)).toBe(true);
    // Her place and voice come with « Accepter »; the stage strip with the way to the pickup.
    expect(s.shows('La pharmacie du marché'), ecran(s)).toBe(false);
    expect(s.shows('Écouter le repère'), ecran(s)).toBe(false);
    expect(s.shows('Aller au ramassage'), ecran(s)).toBe(false);
    expect(s.shows('Terminée'), `no stage strip before he accepted: ${ecran(s)}`).toBe(false);
    expect(s.canPress('SOS'), ecran(s)).toBe(true);
    expect(s.canPress('Accepter la course'), ecran(s)).toBe(true);
    await s.press('Accepter la course');
    expect(accords(w), 'the tap reached the ack door, once').toBe(1);
    expect(s.shows('Aller au ramassage'), ecran(s)).toBe(true);
    s.unmount();
  });

  // Séra always sends an answer-by time today (`manual-assignment.ts`), and the
  // harness refuses a reply the door never gives: the no-hour branch is walked
  // only through a time the phone cannot read — a string, as the door sends.
  it('an answer-by time that is not a time: no « Répondez avant » line, never « NaN », and the offer is answered all the same', async () => {
    const { s, w } = await ouvrir(monde({ avant: 'bientôt' }));
    expect(s.shows('Nouvelle course'), ecran(s)).toBe(true);
    expect(s.shows('NaN'), `no hour made of nothing: ${ecran(s)}`).toBe(false);
    expect(s.shows('Répondez avant'), `no answer-by line without Séra's hour: ${ecran(s)}`).toBe(false);
    expect(s.canPress('Accepter la course'), ecran(s)).toBe(true);
    await s.press('Accepter la course');
    expect(accords(w), 'the tap reached the ack door, once').toBe(1);
    expect(s.shows('Aller au ramassage'), ecran(s)).toBe(true);
    s.unmount();
  });
});

describe('R14 — « Acceptation en cours »: the accord on its way, never sent twice, and an unknown answer read back', () => {
  it('while the accord travels: the wait is said, there is no second tap, SOS stays; the answer leads to the pickup', async () => {
    const { s, w, lacher, envois } = await ouvrir(monde(), true);
    await s.press('Accepter la course');
    await s.settle();
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(s.shows('Acceptation en cours'), ecran(s)).toBe(true);
    expect(s.shows('Séra reçoit votre accord.'), ecran(s)).toBe(true);
    expect(s.canPress('Accepter la course'), 'no second accord while the first travels').toBe(false);
    expect(s.canPress('Un instant…'), ecran(s)).toBe(false);
    expect(s.canPress('SOS'), ecran(s)).toBe(true);
    expect(envois(), 'one accord left the phone').toBe(1);

    await act(async () => lacher());
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows('Aller au ramassage'), ecran(s)).toBe(true);
    expect(s.shows('Séra reçoit votre accord.'), ecran(s)).toBe(false);
    expect(accords(w), 'one accord, ever').toBe(1);
    s.unmount();
  });

  it('Séra took the accord, but the read after it fails: the screen says Séra has it, never a bare « Accepter » again; the next read opens the pickup', async () => {
    const m = monde();
    const { s, w } = await ouvrir(m);
    m.lecturesEnPanne = 1;
    await s.press('Accepter la course');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows('Séra a reçu votre accord. La course va s\'ouvrir ici.'), ecran(s)).toBe(true);
    // Pack R14: one gesture, one attempt — no second accord under Séra's own word.
    expect(s.canPress('Accepter la course'), ecran(s)).toBe(false);
    await s.poll();
    for (let i = 0; i < 3; i += 1) await s.settle();
    expect(s.shows('Aller au ramassage'), ecran(s)).toBe(true);
    expect(s.shows('Séra a reçu votre accord.'), 'the line leaves once the course is open').toBe(false);
    expect(accords(w), 'one accord').toBe(1);
    s.unmount();
  });

  it('no readable answer, and Séra has the accord: his session is read at once and he goes on to the pickup, with no doubt left on screen', async () => {
    const { s, w } = await ouvrir(monde({ accord: 'muet_note' }));
    const lectures = w.calls.filter((c) => c.path === '/rider/moi').length;
    await s.press('Accepter la course');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(w.calls.filter((c) => c.path === '/rider/moi').length, 'the session was read again').toBeGreaterThan(lectures);
    expect(s.shows('Aller au ramassage'), ecran(s)).toBe(true);
    expect(s.shows("Votre accord n'est pas confirmé."), `the read settled it: ${ecran(s)}`).toBe(false);
    expect(s.shows("Séra n'a pas encore votre accord."), ecran(s)).toBe(false);
    expect(accords(w), 'nothing resent by the phone').toBe(1);
    s.unmount();
  });

  it('no readable answer, and Séra never had it: the read says so, and « Accepter » may go again — once, by his tap', async () => {
    const { s, w } = await ouvrir(monde({ accord: 'muet_perdu' }));
    await s.press('Accepter la course');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows('Nouvelle course'), ecran(s)).toBe(true);
    expect(s.shows("Séra n'a pas encore votre accord. Vous pouvez accepter encore."), ecran(s)).toBe(true);
    expect(s.shows('Séra relit la course.'), ecran(s)).toBe(false);
    expect(accords(w), 'nothing resent by the phone').toBe(1);
    await s.poll();
    expect(accords(w), 'the clock resends nothing').toBe(1);

    await s.press('Accepter la course');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows('Aller au ramassage'), ecran(s)).toBe(true);
    expect(s.shows("Séra n'a pas encore votre accord."), ecran(s)).toBe(false);
    expect(accords(w)).toBe(2);
    s.unmount();
  });

  it('Séra records the accord and the read after it is slow: the wait stays said and « Accepter » stays away until that read lands', async () => {
    const w = wire([logistics(monde())]);
    const lectures = retenirLectures();
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    lectures.armer();
    await s.press('Accepter la course');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(accords(w), 'the door answered').toBe(1);
    expect(s.shows('Acceptation en cours'), ecran(s)).toBe(true);
    expect(s.shows('Séra reçoit votre accord.'), ecran(s)).toBe(true);
    expect(s.canPress('Accepter la course'), `no untouched offer while the read is on its way: ${ecran(s)}`).toBe(false);

    await act(async () => lectures.lacher());
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows('Aller au ramassage'), ecran(s)).toBe(true);
    expect(accords(w)).toBe(1);
    s.unmount();
  });

  it('no readable answer and his read fails too: the doubt stays said, « Accepter » waits, and the clock’s next read settles it', async () => {
    const m = monde({ accord: 'muet_note', lecturesEnPanne: 0 });
    const { s, w } = await ouvrir(m);
    m.lecturesEnPanne = 1;
    await s.press('Accepter la course');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows("Votre accord n'est pas confirmé. Séra relit la course."), ecran(s)).toBe(true);
    expect(s.canPress('Accepter la course'), 'no retry before Séra is read again').toBe(false);
    expect(s.canPress('SOS'), ecran(s)).toBe(true);
    expect(accords(w)).toBe(1);

    await s.poll();
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows('Aller au ramassage'), ecran(s)).toBe(true);
    expect(s.shows("Votre accord n'est pas confirmé."), `the clock's read settled it: ${ecran(s)}`).toBe(false);
    expect(accords(w), 'nothing resent by the phone').toBe(1);
    s.unmount();
  });

  it('no network: nothing leaves the phone, he is told it was not sent, and « Accepter » works once the network is back', async () => {
    const { s, w } = await ouvrir(monde());
    await act(async () => reseau.__couper());
    await s.settle();
    await s.press('Accepter la course');
    await s.settle();
    expect(s.shows("Pas de réseau. Votre accord n'est pas envoyé. Réessayez quand le réseau revient."), ecran(s)).toBe(true);
    expect(accords(w), 'nothing left a phone with no network').toBe(0);
    expect(s.canPress('Accepter la course'), ecran(s)).toBe(true);

    await act(async () => reseau.__retablir());
    await s.settle();
    await s.press('Accepter la course');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows('Aller au ramassage'), ecran(s)).toBe(true);
    expect(s.shows('Pas de réseau.'), ecran(s)).toBe(false);
    expect(accords(w)).toBe(1);
    s.unmount();
  });
});

describe('« Je ne peux pas » — the quiet second answer under « Accepter la course »', () => {
  it('both answers are on the offer and pressable; « Je ne peux pas » sends his answer once, on his code, and nothing says « received » before Séra does', async () => {
    const w = wire([logistics(monde())]);
    const refus = retenirRefus();
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    expect(s.shows('Nouvelle course'), ecran(s)).toBe(true);
    expect(s.canPress('Accepter la course'), ecran(s)).toBe(true);
    expect(s.canPress('Je ne peux pas'), `the second answer is on the offer: ${ecran(s)}`).toBe(true);

    await s.press('Je ne peux pas');
    await s.settle();
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(refus.envois(), 'one answer left the phone, for the decline door, on his code').toEqual([
      { auth: `Bearer ${CODE}`, corps: { assignmentId: 'as-r4-1' } },
    ]);
    expect(s.shows('Séra reçoit votre réponse.'), ecran(s)).toBe(true);
    expect(s.shows('Séra a reçu votre réponse.'), `nothing received before Séra answers: ${ecran(s)}`).toBe(false);
    expect(s.shows('Je ne peux pas'), `no second answer while the first travels: ${ecran(s)}`).toBe(false);
    expect(s.canPress('Accepter la course'), `no accord while his answer travels: ${ecran(s)}`).toBe(false);
    expect(s.canPress('SOS'), ecran(s)).toBe(true);
    expect(accords(w), 'no accord left the phone').toBe(0);
    s.unmount();
  });

  it('while « Accepter » travels, « Je ne peux pas » is not on screen; when the accord does not land, both answers come back', async () => {
    const { s, w, lacher, envois } = await ouvrir(monde({ accord: 'muet_perdu' }), true);
    expect(s.canPress('Je ne peux pas'), `the second answer is on the offer: ${ecran(s)}`).toBe(true);
    await s.press('Accepter la course');
    await s.settle();
    expect(envois(), 'the accord is in the air').toBe(1);
    expect(s.shows('Séra reçoit votre accord.'), ecran(s)).toBe(true);
    expect(s.shows('Je ne peux pas'), `no second answer while the accord travels: ${ecran(s)}`).toBe(false);

    await act(async () => lacher());
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows("Séra n'a pas encore votre accord. Vous pouvez accepter encore."), ecran(s)).toBe(true);
    expect(s.canPress('Accepter la course'), ecran(s)).toBe(true);
    expect(s.canPress('Je ne peux pas'), `the second answer came back with the first: ${ecran(s)}`).toBe(true);
    expect(accords(w), 'one accord').toBe(1);
    s.unmount();
  });
});

describe('R15 — « Course non disponible »: why the course left, what to do with a parcel, and one way on', () => {
  it('Séra’s answer-by time passed while the offer was on screen: « Le temps pour accepter est passé. », and « Actualiser » closes it for good', async () => {
    const m = monde({ avant: new Date(Date.now() + 60_000).toISOString() });
    const { s, w } = await ouvrir(m);
    expect(s.shows('Nouvelle course'), ecran(s)).toBe(true);
    // The hour passes with the offer still read; then Séra's next read no longer carries it.
    await s.poll(4);
    m.course = false;
    await s.poll();
    expect(s.texts().length, 'the tree survived the read').toBeGreaterThan(0);
    expect(s.shows('Course non disponible'), ecran(s)).toBe(true);
    expect(s.shows('Le temps pour accepter est passé.'), ecran(s)).toBe(true);
    expect(s.shows('Séra a repris cette course.'), ecran(s)).toBe(false);
    expect(s.shows(AIDE), ecran(s)).toBe(true);
    expect(s.shows('Vos colis'), 'what Séra places with him stays above the way on').toBe(true);
    expect(s.shows('Accepter la course'), ecran(s)).toBe(false);
    expect(s.shows('Fermer'), ecran(s)).toBe(false);
    expect(s.shows('En ligne'), ecran(s)).toBe(true);
    expect(s.canPress('SOS'), ecran(s)).toBe(true);
    expect(accords(w), 'he never tapped; nothing was sent for him').toBe(0);

    await s.press('Actualiser');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows('Course non disponible'), ecran(s)).toBe(false);
    expect(s.shows("En attente d'une course"), ecran(s)).toBe(true);

    s.unmount();
    wire([logistics(m)]);
    const s2 = await mountRider();
    await s2.type(CODE);
    await s2.press('Me connecter');
    expect(s2.shows("En attente d'une course"), ecran(s2)).toBe(true);
    expect(s2.shows('Course non disponible'), `said once, and closed: ${ecran(s2)}`).toBe(false);
    s2.unmount();
  });

  it('the hour passes and Séra offers another course in the same read: the card above the new offer keeps the first course’s own reason', async () => {
    const m = monde({ avant: new Date(Date.now() + 60_000).toISOString() });
    const { s } = await ouvrir(m);
    await s.poll(4);
    m.numero = 2;
    m.avant = new Date(Date.now() + 10 * 60_000).toISOString();
    await s.poll();
    expect(s.shows('Nouvelle course'), ecran(s)).toBe(true);
    expect(s.shows('Le temps pour accepter est passé.'), `said of the course that left: ${ecran(s)}`).toBe(true);
    expect(s.shows('Séra a repris cette course.'), ecran(s)).toBe(false);
    expect(s.canPress('Accepter la course'), ecran(s)).toBe(true);
    s.unmount();
  });

  it('his accord refused because Séra does not know this course for him: « Cette course n’est plus pour vous. »', async () => {
    const { s, w } = await ouvrir(monde({ accord: 'unknown_assignment' }));
    await s.press('Accepter la course');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows('Course non disponible'), ecran(s)).toBe(true);
    expect(s.shows("Cette course n'est plus pour vous."), ecran(s)).toBe(true);
    expect(s.shows('Séra a repris cette course.') || s.shows('Le temps pour accepter est passé.'), ecran(s)).toBe(false);
    expect(s.canPress('Actualiser'), ecran(s)).toBe(true);
    expect(accords(w)).toBe(1);
    s.unmount();
  });

  it('his accord refused because the course is no longer active, before its hour: « Séra a repris cette course. »', async () => {
    const { s } = await ouvrir(monde({ accord: 'not_active' }));
    await s.press('Accepter la course');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows('Course non disponible'), ecran(s)).toBe(true);
    expect(s.shows('Séra a repris cette course.'), ecran(s)).toBe(true);
    expect(s.shows("Cette course n'est plus pour vous."), ecran(s)).toBe(false);
    s.unmount();
  });

  it('his accord refused because Séra no longer counts him certified: the refusal is said, the certification screen speaks, and no queue is made up', async () => {
    const { s, w } = await ouvrir(monde({ accord: 'rider_not_assignable' }));
    await s.press('Accepter la course');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.texts().length, 'the tree survived the refusal').toBeGreaterThan(0);
    expect(s.shows('Course non disponible'), ecran(s)).toBe(false);
    expect(s.shows('Aller au ramassage'), ecran(s)).toBe(false);
    expect(s.canPress('Accepter la course'), 'the refused accord is not offered again').toBe(false);
    expect(s.shows('Certification requise'), ecran(s)).toBe(true);
    expect(s.shows("Cette course n'est plus pour vous."), `his accord's refusal is said: ${ecran(s)}`).toBe(true);
    expect(s.shows('repartie dans la file'), 'the offer is still his until its own time ends: no queue sentence').toBe(false);
    expect(s.canPress('SOS'), ecran(s)).toBe(true);
    expect(accords(w)).toBe(1);
    s.unmount();
  });

  it('« Actualiser » with no network: the card stays, the cause is named, and « Actualiser » is still there', async () => {
    const m = monde({ status: 'acknowledged' });
    const { s } = await ouvrir(m);
    m.course = false;
    await s.poll();
    expect(s.shows('Séra a repris cette course.'), ecran(s)).toBe(true);
    await act(async () => reseau.__couper());
    await s.settle();
    await s.press('Actualiser');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows('Course non disponible'), ecran(s)).toBe(true);
    expect(s.shows('Pas de réseau. Actualisez quand le réseau revient.'), ecran(s)).toBe(true);
    expect(s.canPress('Actualiser'), ecran(s)).toBe(true);
    s.unmount();
  });
});

describe('R16 — « Aller au ramassage »: the pickup first, then the delivery that follows', () => {
  it('after « Accepter »: the four stages (none pressable), the pickup, her place labelled as the delivery, the GPS on her point, her voice — and « Continuer le ramassage » opens the pickup, sending nothing', async () => {
    const { s, w } = await ouvrir(monde({ pin: true }));
    await s.press('Accepter la course');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(s.shows('Aller au ramassage'), ecran(s)).toBe(true);
    for (const e of ETAPES) {
      expect(s.texts().includes(e), `the stage « ${e} » is drawn: ${ecran(s)}`).toBe(true);
      expect(s.canPress(e), `the stage « ${e} » is a fact, never a button`).toBe(false);
    }
    expect(s.shows('Ramassage chez le fournisseur'), ecran(s)).toBe(true);
    expect(s.shows("Le colis n'est pas encore sous votre garde."), ecran(s)).toBe(true);
    expect(s.shows('Ensuite, la livraison ici :'), ecran(s)).toBe(true);
    expect(s.shows('La pharmacie du marché'), ecran(s)).toBe(true);
    expect(s.shows('Après le carrefour'), ecran(s)).toBe(true);
    expect(s.canPress('Itinéraire — ouvrir le GPS'), ecran(s)).toBe(true);
    // Pack 09's unique spoken names: the route and the voice note.
    const nommes = (nom: string) =>
      s.tree.root.findAll((n) => typeof n.type === 'string' && typeof n.props['onPress'] === 'function' && n.props['accessibilityLabel'] === nom);
    expect(nommes("Ouvrir l'itinéraire"), 'the route control has no spoken name').toHaveLength(1);
    // The voice row's own words are its name (no label over them, pack 09).
    const voix = s.tree.root.findAll(
      (n) =>
        typeof n.type === 'string' &&
        typeof n.props['onPress'] === 'function' &&
        n.props['accessibilityLabel'] === undefined &&
        n.findAll((t) => (t.type as unknown) === 'Text' && t.props['children'] === 'Écouter le repère').length > 0,
    );
    expect(voix, 'the voice note is not named by its own words').toHaveLength(1);
    expect(s.shows('Le GPS mène au point exact de la cliente.'), 'the GPS is said to lead to her, not to the stall').toBe(true);
    expect(s.canPress('Écouter le repère'), ecran(s)).toBe(true);
    expect(s.shows("Regardez les indications à l'arrêt, jamais en roulant."), ecran(s)).toBe(true);
    expect(s.shows('ABC-DEF'), 'the stall code waits for the pickup screen').toBe(false);
    expect(s.canPress('SOS'), ecran(s)).toBe(true);

    const avant = actesDeGarde(w).length;
    await s.press('Continuer le ramassage');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(actesDeGarde(w).length, '« Continuer » records nothing').toBe(avant);
    expect(s.shows('Aller au ramassage'), ecran(s)).toBe(false);
    expect(s.shows('ABC-DEF'), ecran(s)).toBe(true);
    expect(s.shows('Code de ramassage'), ecran(s)).toBe(true);
    expect(s.shows('Le bon produit ?'), 'the check waits for the supplier').toBe(false);
    s.unmount();
  });

  it('with no point from her: no GPS row is drawn, and her words still lead', async () => {
    const { s } = await ouvrir(monde({ pin: false }));
    await s.press('Accepter la course');
    expect(s.shows('Aller au ramassage'), ecran(s)).toBe(true);
    expect(s.shows('La pharmacie du marché'), ecran(s)).toBe(true);
    expect(s.shows('Itinéraire — ouvrir le GPS'), ecran(s)).toBe(false);
    expect(s.canPress('Continuer le ramassage'), ecran(s)).toBe(true);
    s.unmount();
  });

  it('R17 — her repère has not reached Séra: « Indications indisponibles », the area, « Actualiser les indications » reads it, and the pickup is never blocked', async () => {
    const m = monde({ repere: false });
    const { s, w } = await ouvrir(m);
    await s.press('Accepter la course');
    expect(s.shows('Aller au ramassage'), ecran(s)).toBe(true);
    expect(s.shows('Indications indisponibles'), ecran(s)).toBe(true);
    expect(s.shows("Le repère de la livraison n'est pas encore arrivé."), ecran(s)).toBe(true);
    expect(s.shows('Livraison à Gounghin, Ouagadougou'), ecran(s)).toBe(true);
    expect(s.shows('Écouter le repère'), 'no voice is drawn that is not there').toBe(false);
    expect(s.canPress('Continuer le ramassage'), ecran(s)).toBe(true);

    m.repere = true;
    const lectures = w.calls.filter((c) => c.path === '/rider/moi').length;
    await s.press('Actualiser les indications');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(w.calls.filter((c) => c.path === '/rider/moi').length, 'his tap read the session').toBeGreaterThan(lectures);
    expect(s.shows('Indications indisponibles'), ecran(s)).toBe(false);
    expect(s.shows('La pharmacie du marché'), ecran(s)).toBe(true);
    expect(s.canPress('Écouter le repère'), ecran(s)).toBe(true);
    expect(s.canPress('Continuer le ramassage'), ecran(s)).toBe(true);
    s.unmount();
  });

  it('R17 while the read is on its way: the wait is said on the button, which cannot be pressed twice, and the pickup stays open', async () => {
    const m = monde({ repere: false });
    const w = wire([logistics(m)]);
    const lectures = retenirLectures();
    const s = await mountRider();
    await s.type(CODE);
    await s.press('Me connecter');
    await s.press('Accepter la course');
    lectures.armer();
    await s.press('Actualiser les indications');
    await s.settle();
    expect(s.shows('Un instant…'), ecran(s)).toBe(true);
    expect(s.canPress('Un instant…'), 'one read at a time').toBe(false);
    expect(s.canPress('Continuer le ramassage'), ecran(s)).toBe(true);
    m.repere = true;
    await act(async () => lectures.lacher());
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows('La pharmacie du marché'), ecran(s)).toBe(true);
    expect(w.calls.filter((c) => c.path === '/rider/assignment/ack')).toHaveLength(1);
    s.unmount();
  });

  it('R17 with no network: the cause is named, and both ways on stay', async () => {
    const { s } = await ouvrir(monde({ repere: false }));
    await s.press('Accepter la course');
    await act(async () => reseau.__couper());
    await s.settle();
    await s.press('Actualiser les indications');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows('Pas de réseau. Actualisez quand le réseau revient.'), ecran(s)).toBe(true);
    expect(s.canPress('Actualiser les indications'), ecran(s)).toBe(true);
    expect(s.canPress('Continuer le ramassage'), ecran(s)).toBe(true);
    s.unmount();
  });

  it('the supplier already confirmed the pickup: no way-to-the-pickup screen, the pickup itself', async () => {
    const { s } = await ouvrir(monde({ status: 'acknowledged', ramassageConfirmeAt: '2026-12-17T10:00:00.000Z' }));
    expect(s.shows('Aller au ramassage'), ecran(s)).toBe(false);
    expect(s.shows('Le bon produit ?'), ecran(s)).toBe(true);
    s.unmount();
  });

  it('a parcel already his, from another course: no way-to-the-pickup screen — the course screen as before', async () => {
    const { s } = await ouvrir(monde({ status: 'acknowledged', inventaire: ['pkg-r4-1'] }));
    expect(s.texts().length, 'the tree is there').toBeGreaterThan(0);
    // This course's stop is still the pickup: its code, with no way back to a screen that is not there.
    expect(s.shows('Code de ramassage'), ecran(s)).toBe(true);
    expect(s.shows('ABC-DEF'), ecran(s)).toBe(true);
    expect(s.shows('Aller au ramassage'), ecran(s)).toBe(false);
    expect(s.shows('Continuer le ramassage'), ecran(s)).toBe(false);
    expect(s.canPress('Retour à la course'), ecran(s)).toBe(false);
    s.unmount();
  });

  it('a second passage: no way-to-the-pickup screen — the parcel was picked up on the first', async () => {
    // The ledger places the parcel with him: his stop is the delivery.
    const { s } = await ouvrir(
      monde({ status: 'acknowledged', passage: 2, ramassageConfirmeAt: '2026-12-17T10:00:00.000Z', inventaire: ['pkg-r4-1'], etape: 'livraison' }),
    );
    expect(s.texts().length, 'the tree is there').toBeGreaterThan(0);
    expect(s.shows('2e passage'), ecran(s)).toBe(true);
    expect(s.shows('Aller au ramassage'), ecran(s)).toBe(false);
    expect(s.shows('Continuer le ramassage'), ecran(s)).toBe(false);
    expect(s.shows('Code de ramassage'), 'no stall screen on the road').toBe(false);
    expect(s.shows('Le bon produit ?'), 'no check on the road').toBe(false);
    s.unmount();
  });

  it('the phone restarts after « Continuer »: the way to the pickup shows again (Séra has no pickup yet), and « Continuer » leads on', async () => {
    const m = monde({ status: 'acknowledged' });
    const { s } = await ouvrir(m);
    await s.press('Continuer le ramassage');
    expect(s.shows('ABC-DEF'), ecran(s)).toBe(true);
    s.unmount();
    wire([logistics(m)]);
    const s2 = await mountRider();
    await s2.type(CODE);
    await s2.press('Me connecter');
    expect(s2.shows('Aller au ramassage'), ecran(s2)).toBe(true);
    await s2.press('Continuer le ramassage');
    expect(s2.shows('ABC-DEF'), ecran(s2)).toBe(true);
    s2.unmount();
  });
});
