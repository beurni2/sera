import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wiredEnv, type Screen } from './rendu';
import { __modeChargement } from './doubles/expo-audio';
import { freshCourse, logistiqueCourse, type CourseState } from './doubles/logistique-course';
import { alerte, moi, scelle } from './doubles/reponses-sera';

/**
 * ═══ RENDU — ONE PHONE, TWO RIDERS: THE FIRST LEAVES NOTHING UNDER THE SECOND ═══
 *
 * A rider's phone can pass to another rider. When the second one signs in,
 * nothing of the first may act or show under him: an alert the first one
 * raised and that is still waiting leaves with no name, never under the
 * second rider's code or with the first one's course; the card about the
 * first one's course is not shown to the second. The first one's alert is
 * never lost: it waits on the phone until Séra takes it.
 *
 * And, on one phone and one rider: after « Non » at the stall and the
 * buyer's refund, her place, the way there and her voice leave his screen
 * once his session no longer carries the course.
 *
 * These walks mount the REAL app and press the REAL controls; only
 * `globalThis.fetch` and the native doubles are faked.
 *
 * ⚠ THE STAND-INS: `/rider/moi` answers by the code in the Authorization
 * header — rider A's course from `logistiqueCourse` (certified by its own
 * e2e), rider B with no course, a code taken back with the Worker's one
 * uniform 401. A cancelled course leaves the session (`assignment: null`), as
 * the real Worker serves it after Shop+'s cancel (`annulation-apres-pret.e2e`,
 * `reprendre.e2e`). Séra's two SOS doors answer as `rendu-sos-inconnu`'s
 * certified stand-ins do; the door with no name can be made to give no answer.
 * Custody's pickup check answers as `custody-do.ts` does: a « Non » is a
 * recorded refusal; a rider whose course logistics does not count yet gets
 * the router's own 403 « rider_not_assigned », and nothing reaches the file.
 * The seal answers as `rendu-course`'s certified stand-in does. A course the
 * founder moves to B keeps its order and comes to him to accept again.
 *
 * Its bound, like every double here: nothing about appearance.
 */

const CODE_A = 'SR-AAAA-AAAA-AAAA';
/** A's new code, once the founder took the first one back: the same rider. */
const CODE_A2 = 'SR-CCCC-CCCC-CCCC';
const CODE_B = 'SR-BBBB-BBBB-BBBB';
const ORDER_A = 'ord-telephone-a';
const HOLD = 'Maintenir pour envoyer';
const REPRISE = 'Séra a repris cette course.';

interface Appel { path: string; auth: string | null; body: Record<string, unknown> | null }
interface Monde {
  course: CourseState;
  /** A's course left his session (Shop+'s cancel landed). */
  annulee: boolean;
  /** Codes the founder took back: their door answers 401. */
  morts: Set<string>;
  /** The door for alerts with no name answers at all. */
  sansNomRepond: boolean;
  /** A's course was moved to B. */
  coursePourB: boolean;
  /** Codes whose course logistics does not count yet at custody's door. */
  nonComptes: Set<string>;
  /** Custody's pickup check gives no answer: the check stays in the air. */
  verificationMuette: boolean;
  appels: Appel[];
}

let reseau: typeof import('./doubles/expo-network');
let disk: typeof import('./doubles/expo-file-system');

function brancher(m: Monde): void {
  const courseA = logistiqueCourse(m.course, ORDER_A);
  const nommees = new Set<string>();
  const sansNom = new Set<string>();
  (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    const path = new URL(input, 'http://sera.test').pathname;
    const auth = ((init?.headers ?? {}) as Record<string, string>)['Authorization'] ?? null;
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    m.appels.push({ path, auth, body });
    const json = (status: number, j: Record<string, unknown>): Response =>
      new Response(JSON.stringify(j), { status, headers: { 'Content-Type': 'application/json' } });
    if (path === '/sos/inconnu') {
      if (!m.sansNomRepond) throw new TypeError('Network request failed');
      const id = String(body?.['command_id'] ?? '');
      const duplicate = sansNom.has(id);
      sansNom.add(id);
      return json(200, { ok: true, duplicate });
    }
    const code = auth?.startsWith('Bearer ') === true ? auth.slice('Bearer '.length) : null;
    if (code === null || m.morts.has(code) || (code !== CODE_A && code !== CODE_A2 && code !== CODE_B)) return json(401, { error: 'unauthorized' });
    if (path === '/rider/sos') {
      const id = String(body?.['command_id'] ?? '');
      const duplicate = nommees.has(id);
      nommees.add(id);
      const a = alerte({ commandId: id, duplicate, riderId: code === CODE_B ? 'rider-b' : 'rider-rendu' });
      return json(a.status, a.json);
    }
    if (path === '/rider/verification') {
      if (m.verificationMuette) throw new TypeError('Network request failed');
      if (m.nonComptes.has(code)) return json(403, { ok: false, reason: 'rider_not_assigned' });
      const checks = body?.['checkResults'] as Record<string, unknown> | undefined;
      const refused = checks === undefined || Object.values(checks).some((v) => v !== true);
      return json(200, { ok: true, kind: refused ? 'refused' : 'accepted', ledgerSeq: 1, chainValid: true });
    }
    if (path === '/rider/custody/begin') {
      const a = scelle({ riderId: code === CODE_B ? 'rider-b' : 'rider-rendu', taskId: 'task-1', packageId: 'pkg-1' });
      return json(a.status, a.json);
    }
    if (code === CODE_B && !m.coursePourB) {
      if (path === '/rider/moi') {
        const a = moi({ riderId: 'rider-b', displayName: 'Boureima', assignment: null });
        return json(a.status, a.json);
      }
      return json(404, { error: 'no_route', path });
    }
    const r = courseA(path, body);
    if (r === null) return json(404, { error: 'no_route', path });
    if (code === CODE_B && path === '/rider/moi') {
      return json(200, { ...r.json, rider: { ...(r.json['rider'] as Record<string, unknown>), riderId: 'rider-b', displayName: 'Boureima' } });
    }
    if (m.annulee && path === '/rider/moi') {
      const rider = r.json['rider'] as Record<string, unknown>;
      const a = moi({ riderId: String(rider['riderId']), displayName: String(rider['displayName']), shift: m.course.shift, assignment: null });
      return json(a.status, a.json);
    }
    return json(r.status, r.json);
  };
}

const textOf = (n: ReactTestInstance): string => n.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join('');
function holdControls(s: Screen): ReactTestInstance[] {
  return s.tree.root.findAll((n) => typeof n.type === 'string' && typeof n.props['onPressIn'] === 'function' && textOf(n).includes(HOLD));
}
async function holdSos(s: Screen): Promise<void> {
  const controls = holdControls(s);
  expect(controls, `exactly one « ${HOLD} » control. On screen: ${JSON.stringify(s.texts())}`).toHaveLength(1);
  await act(async () => {
    (controls[0]!.props['onPressIn'] as () => void)();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(650);
  });
  for (let i = 0; i < 6; i += 1) await s.settle();
}
const ecran = (s: Screen): string => JSON.stringify(s.texts());
const sos = (m: Monde): Appel[] => m.appels.filter((a) => a.path.includes('sos'));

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

const monde = (): Monde => ({ course: freshCourse(), annulee: false, morts: new Set(), sansNomRepond: true, coursePourB: false, nonComptes: new Set(), verificationMuette: false, appels: [] });

describe('one phone, two riders in a row', () => {
  it('A raises an alert with no network and leaves; B signs in: A\'s alert leaves with no name, never under B or with A\'s course, and B\'s own alert is his', async () => {
    const m = monde();
    brancher(m);
    const a = await mountRider();
    await a.type(CODE_A);
    await a.press('Me connecter');
    await a.press('Accepter la course');
    await a.press('Continuer le ramassage');
    expect(a.shows('Code de ramassage'), ecran(a)).toBe(true);
    await act(async () => reseau.__couper());
    await a.settle();
    await a.press('SOS');
    await holdSos(a);
    expect(sos(m), 'nothing leaves a phone with no network').toHaveLength(0);
    a.unmount();

    // B picks the phone up; the door with no name gives no answer yet.
    m.sansNomRepond = false;
    await act(async () => reseau.__retablir());
    const b = await mountRider();
    for (let i = 0; i < 6; i += 1) await b.settle();
    const tentatives = sos(m).filter((x) => x.path === '/sos/inconnu');
    expect(tentatives.length, 'A\'s alert tried the door with no name').toBeGreaterThan(0);
    const alerteA = String(tentatives[0]!.body?.['command_id']);
    await b.type(CODE_B);
    await b.press('Me connecter');
    for (let i = 0; i < 6; i += 1) await b.settle();
    expect(b.texts().length, 'the tree survived his sign-in').toBeGreaterThan(0);

    // Not under B's name, never with A's course.
    const sousB = sos(m).filter((x) => x.path === '/rider/sos');
    expect(sousB.map((x) => ({ auth: x.auth, course: x.body?.['activeCourseId'] })), 'A\'s alert under B\'s code').toEqual([]);

    // The door with no name comes back: A's alert arrives there, once settled, never lost.
    m.sansNomRepond = true;
    await b.poll();
    for (let i = 0; i < 6; i += 1) await b.settle();
    const arrivees = sos(m).filter((x) => x.path === '/sos/inconnu' && x.body?.['command_id'] === alerteA);
    expect(arrivees.length, 'A\'s alert reached Séra with no name').toBeGreaterThan(0);
    expect(arrivees.every((x) => x.auth === null && x.body?.['activeCourseId'] === undefined && x.body?.['riderId'] === undefined)).toBe(true);

    // B's own alert: pressable, and his.
    const avant = m.appels.length;
    await b.press('SOS');
    await holdSos(b);
    const siennes = m.appels.slice(avant).filter((x) => x.path === '/rider/sos');
    expect(siennes.length, `B's alert left: ${ecran(b)}`).toBe(1);
    expect(siennes[0]!.auth).toBe(`Bearer ${CODE_B}`);
    expect(siennes[0]!.body?.['riderId']).toBe('rider-b');
    expect(siennes[0]!.body?.['activeCourseId'] ?? null).toBeNull();
    expect(b.shows("Séra a reçu l'alerte."), ecran(b)).toBe(true);
    b.unmount();
  }, 30_000);

  it('A\'s course is taken back and his code is taken back; B signs in: the card about A\'s course is not B\'s', async () => {
    const m = monde();
    brancher(m);
    const s = await mountRider();
    await s.type(CODE_A);
    await s.press('Me connecter');
    await s.press('Accepter la course');
    m.annulee = true;
    await s.poll();
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows(REPRISE), ecran(s)).toBe(true);

    // The founder takes A's code back: his next read signs him out.
    m.morts.add(CODE_A);
    await s.poll();
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows('Me reconnecter'), `back to the sign-in: ${ecran(s)}`).toBe(true);

    await s.type(CODE_B);
    await s.press('Me reconnecter');
    for (let i = 0; i < 6; i += 1) await s.settle();
    expect(s.shows('En ligne'), `B is in service: ${ecran(s)}`).toBe(true);
    expect(s.shows(REPRISE), `A's card under B: ${ecran(s)}`).toBe(false);
    await s.press('SOS');
    expect(holdControls(s).length, `the SOS is there for B: ${ecran(s)}`).toBe(1);
    s.unmount();
  }, 30_000);
});

/** What the phone keeps about a course: the step it reached and the last course it carried (the alerts' outbox is apart). */
const memoire = (): string => {
  const f = disk.__files();
  return `${f['sera-act-memory.json'] ?? ''} ${f['sera-derniere-course.json'] ?? ''}`;
};

/** A signs in, accepts, checks the parcel and seals it: the parcel is his. */
async function aTientLeColis(m: Monde): Promise<Screen> {
  m.course.ramassageConfirmeAt = '2026-12-08T08:00:00.000Z';
  m.course.codeVerification = 'K7M-9PQ';
  m.course.codeScelle = 'SC-4K7M-9PQR';
  brancher(m);
  const a = await mountRider();
  await a.type(CODE_A);
  await a.press('Me connecter');
  await a.press('Accepter la course');
  await a.press('Oui', 2);
  await a.press('Oui', 1);
  await a.press('Oui', 0);
  await a.press('Envoyer la vérification');
  for (let i = 0; i < 4; i += 1) await a.settle();
  expect(a.canPress('Confirmer le départ'), `A holds his parcel: ${ecran(a)}`).toBe(true);
  expect(memoire(), 'the phone remembers A\'s course').toContain(ORDER_A);
  return a;
}

describe('one phone, two riders: what the phone remembers of a course is its own rider\'s', () => {
  it('A holds his parcel and the phone passes to B: a sign-in that never reached Séra forgets nothing; once B is signed in, the phone keeps nothing of A\'s course and B sees none of it', async () => {
    const m = monde();
    const a = await aTientLeColis(m);
    a.unmount();

    // B picks the phone up where there is no network.
    await act(async () => reseau.__couper());
    const b = await mountRider();
    await b.type(CODE_B);
    await b.press('Me connecter');
    for (let i = 0; i < 4; i += 1) await b.settle();
    expect(b.shows('En ligne'), `B is not signed in yet: ${ecran(b)}`).toBe(false);
    expect(memoire(), 'a sign-in that never reached Séra forgets nothing').toContain(ORDER_A);

    await act(async () => reseau.__retablir());
    await b.settle();
    await b.press('Réessayer');
    for (let i = 0; i < 6; i += 1) await b.settle();
    expect(b.texts().length, 'the tree survived his sign-in').toBeGreaterThan(0);
    expect(b.shows('En ligne'), `B is in service: ${ecran(b)}`).toBe(true);
    for (const mot of ['Confirmer le départ', 'Garde confirmée', 'Vérifier le colis', 'La pharmacie du marché', REPRISE, 'Séra a fermé cette course.']) {
      expect(b.shows(mot), `« ${mot} » under B: ${ecran(b)}`).toBe(false);
    }
    expect(memoire(), 'the phone still keeps A\'s course under B').not.toContain(ORDER_A);
    b.unmount();
  }, 30_000);

  it('A\'s code is taken back and A signs in again with his new code: he picks his course up where he left it, and the phone kept it for him', async () => {
    const m = monde();
    const s = await aTientLeColis(m);
    const scellements = m.appels.filter((x) => x.path === '/rider/custody/begin').length;

    m.morts.add(CODE_A);
    await s.poll();
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows('Me reconnecter'), `back to the sign-in: ${ecran(s)}`).toBe(true);
    await s.type(CODE_A2);
    await s.press('Me reconnecter');
    for (let i = 0; i < 6; i += 1) await s.settle();
    expect(s.canPress('Confirmer le départ'), `his course, where he left it: ${ecran(s)}`).toBe(true);
    expect(m.appels.filter((x) => x.path === '/rider/verification'), 'no second check').toHaveLength(1);
    expect(m.appels.filter((x) => x.path === '/rider/custody/begin').length, 'no second seal').toBe(scellements);
    expect(memoire(), 'the phone kept his course').toContain(ORDER_A);
    s.unmount();
  }, 30_000);
});

/** The steps custody answered, alone (the course's own record is apart). */
const etapes = (): string => disk.__files()['sera-act-memory.json'] ?? '';

describe('one phone, two riders: a course taken back, its page closed', () => {
  it('A sends his check at the stall and no answer comes; his course is taken back and he closes its page; his code is taken back and B signs in: the phone keeps nothing of A\'s course', async () => {
    const m = monde();
    m.course.ramassageConfirmeAt = '2026-12-08T08:00:00.000Z';
    m.course.codeVerification = 'K7M-9PQ';
    m.course.codeScelle = 'SC-4K7M-9PQR';
    m.verificationMuette = true;
    brancher(m);
    const s = await mountRider();
    await s.type(CODE_A);
    await s.press('Me connecter');
    await s.press('Accepter la course');
    await s.press('Oui', 2);
    await s.press('Oui', 1);
    await s.press('Oui', 0);
    await s.press('Envoyer la vérification');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(etapes(), 'the phone keeps the check that may have reached Séra').toContain(ORDER_A);

    // Shop+ cancels: Séra takes the course back, and A closes its page by
    // reading his session again — its one way on.
    m.annulee = true;
    await s.poll();
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows(REPRISE), ecran(s)).toBe(true);
    await s.press('Actualiser');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.texts().length, 'the tree survived the close').toBeGreaterThan(0);
    expect(s.shows(REPRISE), ecran(s)).toBe(false);

    // The founder takes A's code back, and B signs in on the same phone.
    m.morts.add(CODE_A);
    await s.poll();
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows('Me reconnecter'), `back to the sign-in: ${ecran(s)}`).toBe(true);
    await s.type(CODE_B);
    await s.press('Me reconnecter');
    for (let i = 0; i < 6; i += 1) await s.settle();
    expect(s.shows('En ligne'), `B is in service: ${ecran(s)}`).toBe(true);
    expect(s.shows(REPRISE), `A's card under B: ${ecran(s)}`).toBe(false);
    expect(memoire(), 'the phone still keeps A\'s course under B').not.toContain(ORDER_A);
    s.unmount();
  }, 30_000);
});

describe('one phone, A\'s course moved to B', () => {
  it('B\'s pickup check is refused while logistics does not count his course yet: the send stays pressable, and once it counts the same send goes through and the road opens', async () => {
    const m = monde();
    m.course.ramassageConfirmeAt = '2026-12-08T08:00:00.000Z';
    m.course.codeVerification = 'K7M-9PQ';
    m.course.codeScelle = 'SC-4K7M-9PQR';
    brancher(m);
    const s = await mountRider();
    await s.type(CODE_A);
    await s.press('Me connecter');
    await s.press('Accepter la course');
    expect(s.shows('Vérifier le colis'), ecran(s)).toBe(true);

    // The founder takes A's code back and gives his course to B.
    m.morts.add(CODE_A);
    m.coursePourB = true;
    m.course.status = 'active_unacknowledged';
    await s.poll();
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows('Me reconnecter'), `back to the sign-in: ${ecran(s)}`).toBe(true);
    await s.type(CODE_B);
    await s.press('Me reconnecter');
    for (let i = 0; i < 6; i += 1) await s.settle();
    await s.press('Accepter la course');

    // His acceptance has not reached custody's check yet.
    m.nonComptes.add(CODE_B);
    await s.press('Oui', 2);
    await s.press('Oui', 1);
    await s.press('Oui', 0);
    await s.press('Envoyer la vérification');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.texts().length, 'the tree survived the refusal').toBeGreaterThan(0);
    expect(s.shows('Séra a refusé.'), ecran(s)).toBe(true);
    expect(s.canPress('Confirmer le départ'), 'the road stays shut').toBe(false);
    expect(s.canPress('Réessayer'), `a way out: the same send is still there. ${ecran(s)}`).toBe(true);

    // Logistics counts his course: the same send goes through, the seal fires, the road opens.
    m.nonComptes.delete(CODE_B);
    await s.press('Réessayer');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.canPress('Confirmer le départ'), `« En route » unreachable: ${ecran(s)}`).toBe(true);
    const checks = m.appels.filter((x) => x.path === '/rider/verification');
    expect(checks.map((x) => x.auth)).toEqual([`Bearer ${CODE_B}`, `Bearer ${CODE_B}`]);
    const seals = m.appels.filter((x) => x.path === '/rider/custody/begin');
    expect(seals.map((x) => ({ auth: x.auth, scelle: x.body?.['custodySealId'] }))).toEqual([{ auth: `Bearer ${CODE_B}`, scelle: 'SC-4K7M-9PQR' }]);
    s.unmount();
  }, 30_000);
});

describe('one rider: « Non » at the stall, then the buyer is refunded', () => {
  it('her place, the way and her voice leave his screen when the course leaves his session, and he is back in service', async () => {
    const m = monde();
    brancher(m);
    const s = await mountRider();
    await s.type(CODE_A);
    await s.press('Me connecter');
    await s.press('Accepter la course');
    // R16: her place, as the delivery after the pickup.
    expect(s.shows('La pharmacie du marché'), ecran(s)).toBe(true);
    await s.press('Continuer le ramassage');
    // The supplier confirms at the stall; his read brings the check.
    m.course.ramassageConfirmeAt = '2026-12-08T08:00:00.000Z';
    m.course.codeVerification = 'K7M-9PQ';
    m.course.codeScelle = 'SC-4K7M-9PQR';
    await s.press('Actualiser');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows('Vérifier le colis'), ecran(s)).toBe(true);
    await s.press('Oui', 2);
    await s.press('Oui', 1);
    await s.press('Non', 0);
    expect(s.texts().length, 'the tree survived the « Non »').toBeGreaterThan(0);

    // Shop+ refunds her: Séra takes the course back.
    m.annulee = true;
    await s.poll();
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows('La pharmacie du marché'), ecran(s)).toBe(false);
    expect(s.shows('Après le carrefour'), ecran(s)).toBe(false);
    expect(s.shows('Écouter le repère'), ecran(s)).toBe(false);
    expect(s.shows(REPRISE), ecran(s)).toBe(true);
    expect(s.shows('En ligne'), ecran(s)).toBe(true);
    expect(s.canPress('Actualiser'), ecran(s)).toBe(true);
    await s.press('Actualiser');
    for (let i = 0; i < 4; i += 1) await s.settle();
    expect(s.shows(REPRISE), ecran(s)).toBe(false);
    expect(s.shows('En ligne'), ecran(s)).toBe(true);
    s.unmount();
  }, 30_000);
});
