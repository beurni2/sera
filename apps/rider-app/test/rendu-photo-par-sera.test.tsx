import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route, type Screen, type Wire } from './rendu';
import { __resetFiles } from './doubles/expo-file-system';
import { __modeChargement } from './doubles/expo-audio';
import { freshCourse, logistiqueCourse } from './doubles/logistique-course';
import { armerManipulateur, sauvegardesManipulateur } from './doubles/expo-image-manipulator';
import { armerAppareil, lancementsAppareil } from './doubles/expo-image-picker';
import { verdictMetadonnees } from './doubles/metadonnees-photo';

/**
 * ═══ RENDU-RÉEL — the pickup photo goes through Séra, on the rider's own code ═══
 *
 * Founder's choice (2026-12-21): the photo a rider takes at the stall after a
 * « Non » goes to Séra's own door, `POST /rider/photo` on the logistics
 * address, with his code as Bearer — the code he holds when he taps — and no
 * upload key travels with the app. On the real screen and the app's real
 * ports:
 *  · the photo is taken, goes to Séra on his code, is stored, and the check it
 *    belongs to goes and carries it; nothing goes to the media address;
 *  · Séra replaced his code: the photo's 401 sends him back to the code field
 *    as every act's 401 does, and nothing is said about the photo or the
 *    pickup; under his new code the photo goes again on his tap and the check
 *    goes on;
 *  · Séra could not reach its store (502): he is told the photo did not go,
 *    nothing goes by itself, and his tap sends it;
 *  · the store refused the photo as too large (400): he is told, and a new
 *    photo goes;
 *  · a build whose environment still carries an upload key never reads it and
 *    never sends it.
 *
 * Only native boundaries are doubled (the camera sheet, the manipulator, each
 * with its bounds at its top) and only `fetch` is faked. Nothing here says
 * anything about how the screen looks.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const NOUVEAU_CODE = 'SR-PQRS-TVWX-YZ23';
const ORDER = 'ord-photo-sera-1';
const LOGISTIQUE = 'http://logistics.test';
const PORTE_PHOTO = `${LOGISTIQUE}/rider/photo`;

/**
 * ═══ SÉRA'S DOORS FOR THESE WALKS — never kinder than Séra ═══
 *
 * Over the routes `wire()` serves, this records every request the app makes
 * (its address, its Bearer, whether an upload key rode with it, its bytes)
 * and stands in for Séra's photo door, `POST /rider/photo`:
 *  · a Bearer that is not the code Séra holds for him is refused at EVERY
 *    rider door with `401 { error: 'unauthorized' }`, as each of them answers
 *    a replaced code;
 *  · the photo door answers, in order, the forms a walk queues: `502 { error:
 *    'media_indisponible' }` (Séra could not reach the store) or `400 { error:
 *    'rejected', reason }` (the store's refusal, relayed as it came);
 *  · otherwise it relays what the media service does with the bytes — the
 *    refusals `rendu-photo-preuve` certifies to Boutik+ `services/media-service`
 *    at 1b4d509, in their order, camera metadata (`metadata_present`) last —
 *    and a stored photo answers `201 { ref, contentType, width, height,
 *    byteLength, thumbToken }`.
 * The harness judges every answer given at a Séra address against the door's
 * recording. Its bound: it proves the rider's way through each answer, not
 * which answer the real door gives for a request, nor when.
 */
interface Requete {
  readonly url: string;
  readonly auth: string | null;
  readonly cle: boolean;
  readonly octets: Uint8Array | null;
}
interface Sera {
  readonly requetes: Requete[];
  readonly prochaines: { status: number; json: Record<string, unknown> }[];
  /** The code Séra holds as his. */
  code: string;
  /** The refs Séra's store gave, in order. */
  readonly refs: string[];
}

function sofDe(bytes: Uint8Array): { width: number; height: number } | null {
  let i = 2;
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) { i += 1; continue; }
    const marker = bytes[i + 1]!;
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) return { height: (bytes[i + 5]! << 8) | bytes[i + 6]!, width: (bytes[i + 7]! << 8) | bytes[i + 8]! };
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
    i += 2 + ((bytes[i + 2]! << 8) | bytes[i + 3]!);
  }
  return null;
}

const reponse = (status: number, json: Record<string, unknown>): Response =>
  new Response(JSON.stringify(json), { status, headers: { 'Content-Type': 'application/json' } });
const refusee = (reason: string): Response => reponse(400, { error: 'rejected', reason });

function brancherSera(): Sera {
  const sera: Sera = { requetes: [], prochaines: [], code: CODE, refs: [] };
  const inner = globalThis.fetch as (input: string, init?: RequestInit) => Promise<Response>;
  (globalThis as { fetch: unknown }).fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input, 'http://sera.test');
    const entetes = new Headers(init?.headers);
    const raw = init?.body as unknown;
    const octets = raw instanceof Uint8Array ? raw : null;
    sera.requetes.push({ url: `${url.origin}${url.pathname}`, auth: entetes.get('Authorization'), cle: entetes.has('X-Write-Key'), octets });
    const aSera = url.origin === LOGISTIQUE || url.origin === 'http://custody.test';
    if (aSera && url.pathname.startsWith('/rider/') && entetes.get('Authorization') !== `Bearer ${sera.code}`) {
      return reponse(401, { error: 'unauthorized' });
    }
    if (`${url.origin}${url.pathname}` !== PORTE_PHOTO || init?.method !== 'POST') return inner(input, init);
    const prevue = sera.prochaines.shift();
    if (prevue !== undefined) return reponse(prevue.status, prevue.json);
    const bytes = octets ?? new Uint8Array(0);
    if (bytes.length === 0) return refusee('empty');
    if (bytes.length > 5 * 1024 * 1024) return refusee('too_large');
    const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    if (!jpeg) return refusee('unsupported_type');
    const dims = sofDe(bytes);
    if (dims === null) return refusee('bad_dimensions');
    if (dims.width > 2048 || dims.height > 2048 || dims.width < 200 || dims.height < 200) return refusee('bad_dimensions');
    const metadonnees = verdictMetadonnees(bytes);
    if (metadonnees === null) return refusee('unsupported_type');
    if (metadonnees === 'metadata') return refusee('metadata_present');
    const ref = `media/7c1e9a2b-5d3f-4e6a-9b8c-${String(sera.refs.length).padStart(12, '0')}`;
    sera.refs.push(ref);
    return reponse(201, { ref, contentType: 'image/jpeg', width: dims.width, height: dims.height, byteLength: bytes.length, thumbToken: `tt-${sera.refs.length}` });
  };
  return sera;
}

/** Custody's answer to the pickup check, as `rendu-photo-preuve` certifies it: a « Non » is a recorded refusal. */
const custody: Route = (path, body) => {
  if (path !== '/rider/verification') return null;
  const checks = body?.['checkResults'] as Record<string, unknown> | undefined;
  const refused = checks === undefined || Object.values(checks).some((v) => v !== true);
  return { status: 200, json: { ok: true, kind: refused ? 'refused' : 'accepted', ledgerSeq: 1, chainValid: true } };
};

/** Real timers, bounded: the upload's SHA-256 completes outside the microtask queue. */
async function jusqua(s: Screen, ok: () => boolean, quoi: string): Promise<void> {
  for (let i = 0; i < 400; i += 1) {
    if (ok()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
  }
  throw new Error(`never reached: ${quoi}. On screen: ${JSON.stringify(s.texts())}`);
}

const ecran = (s: Screen): string => JSON.stringify(s.texts());
const champs = (s: Screen): number => s.tree.root.findAllByType('TextInput' as never).length;
const aLaPorte = (sera: Sera): Requete[] => sera.requetes.filter((r) => r.url === PORTE_PHOTO);
const auMedia = (sera: Sera): Requete[] => sera.requetes.filter((r) => r.url.startsWith('http://media.test'));
/** The photo's answer was heard: the camera button is back, or he is at the code field. */
const entendue = (s: Screen): boolean => champs(s) === 1 || s.canPress('Prendre la photo') || s.canPress('Reprendre la photo');

/** The three checks, the last one « Non »: the camera is offered. */
async function repondre(s: Screen): Promise<void> {
  await s.press('Oui', 2);
  await s.press('Oui', 1);
  await s.press('Non', 0);
  expect(s.shows('Photographiez la différence.'), ecran(s)).toBe(true);
  expect(s.canPress('Prendre la photo')).toBe(true);
}

/** Signed in, course accepted, the check answered with a « Non ». */
async function aLEcart(): Promise<{ s: Screen; w: Wire; sera: Sera }> {
  const state = freshCourse();
  // The supplier has confirmed the pickup: the check can leave the stall.
  state.ramassageConfirmeAt = '2026-11-28T08:00:00.000Z';
  state.codeVerification = 'K7M-9PQ';
  state.codeScelle = 'SC-4K7M-9PQR';
  const w = wire([logistiqueCourse(state, ORDER), custody]);
  const sera = brancherSera();
  const s = await mountRider();
  await s.type(CODE);
  await s.press('Me connecter');
  await s.press('Accepter la course');
  await repondre(s);
  return { s, w, sera };
}

const verifications = (w: Wire): Wire['calls'] => w.calls.filter((c) => c.path === '/rider/verification');

let ecranMonte: Screen | null = null;

beforeEach(() => {
  vi.resetModules();
  __resetFiles();
  __modeChargement(null);
  wiredEnv();
  armerAppareil({ width: 1024, height: 768 });
  armerManipulateur({ source: { width: 1024, height: 768 } });
});
afterEach(() => {
  ecranMonte?.unmount();
  ecranMonte = null;
  armerManipulateur(null);
  armerAppareil(null);
});

describe('RENDU-RÉEL — the pickup photo goes through Séra, on his own code', () => {
  it('his photo goes to Séra’s door on his code, is stored, and the check it belongs to goes and carries it; no upload key leaves the phone and nothing goes to the media address', async () => {
    const { s, w, sera } = await aLEcart();
    ecranMonte = s;
    await s.press('Prendre la photo');
    await jusqua(s, () => entendue(s), 'the photo’s answer');

    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(aLaPorte(sera).map((r) => r.auth), `the photo went to Séra’s door, on his code. On screen: ${ecran(s)}`).toEqual([`Bearer ${CODE}`]);
    expect(sera.requetes.filter((r) => r.cle), 'an upload key left the phone').toEqual([]);
    expect(auMedia(sera), 'something went to the media address').toEqual([]);
    expect(lancementsAppareil(), 'one shot, one camera').toHaveLength(1);
    const octets = aLaPorte(sera)[0]!.octets;
    expect(octets !== null && Buffer.from(octets).equals(Buffer.from(sauvegardesManipulateur()[0]!)), 'the bytes that left are the save the phone made').toBe(true);
    expect(s.shows('Photo envoyée.'), ecran(s)).toBe(true);

    expect(s.canPress('Envoyer la vérification')).toBe(true);
    await s.press('Envoyer la vérification');
    expect(verifications(w).length, 'the next step was reached').toBeGreaterThan(0);
    expect(verifications(w)[0]!.body?.['evidenceBundleId'], 'the check carries the photo Séra stored').toBe(sera.refs[0]);
    await jusqua(s, () => s.shows('Colis refusé. Le fournisseur garde le colis.'), 'the recorded answer');
  }, 20_000);

  it('Séra replaced his code: the photo’s 401 sends him back to the code field as every act’s does, nothing is said about the photo or the pickup; under his new code the photo goes again on his tap and the check goes on', async () => {
    const { s, w, sera } = await aLEcart();
    ecranMonte = s;
    // His code was replaced: every rider door refuses the old one.
    sera.code = NOUVEAU_CODE;
    await s.press('Prendre la photo');
    await jusqua(s, () => entendue(s), 'the photo’s answer');

    expect(s.texts().length, 'the tree survived the 401').toBeGreaterThan(0);
    expect(aLaPorte(sera).map((r) => r.auth), `the photo reached Séra’s door, under his old code. On screen: ${ecran(s)}`).toEqual([`Bearer ${CODE}`]);
    expect(champs(s), `back to the code field: ${ecran(s)}`).toBe(1);
    expect(s.shows('Accès expiré ou révoqué.'), ecran(s)).toBe(true);
    for (const phrase of [
      'Photo envoyée.',
      "La photo n'est pas partie.",
      "Cette photo n'a pas été acceptée.",
      'Cette version ne peut pas enregistrer de photo.',
      'Séra a refusé la photo',
      'Photographiez la différence.',
      'Vérifier le colis',
      'Envoyer la vérification',
      'Colis refusé',
    ]) {
      expect(s.shows(phrase), `nothing is said about the photo or the pickup: « ${phrase} » in ${ecran(s)}`).toBe(false);
    }
    expect(s.canPress('SOS'), ecran(s)).toBe(true);
    expect(verifications(w), 'no check left under the old code').toEqual([]);

    await s.type(NOUVEAU_CODE);
    await s.press('Me reconnecter');
    // The course comes back and its check starts over: the refused try kept nothing.
    await repondre(s);
    await s.press('Prendre la photo');
    await jusqua(s, () => s.shows('Photo envoyée.'), '« Photo envoyée. » under his new code');
    expect(aLaPorte(sera).map((r) => r.auth), 'the photo went again, on his tap, under his new code').toEqual([`Bearer ${CODE}`, `Bearer ${NOUVEAU_CODE}`]);
    expect(lancementsAppareil(), 'two taps, two shots').toHaveLength(2);

    await s.press('Envoyer la vérification');
    expect(verifications(w).length, 'the check went on').toBeGreaterThan(0);
    expect(verifications(w)[0]!.body?.['evidenceBundleId'], 'it carries the one photo Séra stored').toBe(sera.refs[0]);
    expect(sera.requetes.filter((r) => r.url.endsWith('/rider/verification')).map((r) => r.auth), 'the check went under his new code').toEqual([`Bearer ${NOUVEAU_CODE}`]);
    await jusqua(s, () => s.shows('Colis refusé. Le fournisseur garde le colis.'), 'the recorded answer');
  }, 20_000);

  it('Séra could not reach its store (502): he is told the photo did not go, nothing goes by itself, his tap sends it, and the stored photo goes with the check', async () => {
    const { s, w, sera } = await aLEcart();
    ecranMonte = s;
    sera.prochaines.push({ status: 502, json: { error: 'media_indisponible' } });
    await s.press('Prendre la photo');
    await jusqua(s, () => entendue(s), 'the photo’s answer');

    expect(aLaPorte(sera).map((r) => r.auth), `the photo reached Séra’s door, on his code. On screen: ${ecran(s)}`).toEqual([`Bearer ${CODE}`]);
    expect(s.shows("La photo n'est pas partie. Réessayez."), ecran(s)).toBe(true);
    expect(s.shows('Photo envoyée.')).toBe(false);
    expect(s.canPress('Prendre la photo'), 'his tap can send it again').toBe(true);
    expect(s.canPress('Envoyer la vérification'), 'the check never waits on the photo').toBe(true);
    for (let i = 0; i < 20; i += 1) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 5));
      });
    }
    expect(aLaPorte(sera), 'nothing went by itself').toHaveLength(1);

    await s.press('Prendre la photo');
    await jusqua(s, () => s.shows('Photo envoyée.'), '« Photo envoyée. » on his tap');
    expect(aLaPorte(sera)).toHaveLength(2);
    await s.press('Envoyer la vérification');
    expect(verifications(w)[0]!.body?.['evidenceBundleId'], 'the check carries the photo Séra stored').toBe(sera.refs[0]);
  }, 20_000);

  it('the store refused the photo as too large (400): he is told this photo was not accepted, the camera comes back, and a new photo goes', async () => {
    const { s, w, sera } = await aLEcart();
    ecranMonte = s;
    sera.prochaines.push({ status: 400, json: { error: 'rejected', reason: 'too_large' } });
    await s.press('Prendre la photo');
    await jusqua(s, () => entendue(s), 'the photo’s answer');

    expect(aLaPorte(sera).map((r) => r.auth), `the photo reached Séra’s door, on his code. On screen: ${ecran(s)}`).toEqual([`Bearer ${CODE}`]);
    expect(s.shows("Cette photo n'a pas été acceptée. Reprenez-la."), ecran(s)).toBe(true);
    expect(s.shows('Photo envoyée.')).toBe(false);
    expect(s.canPress('Prendre la photo'), 'a new photo can be taken').toBe(true);

    await s.press('Prendre la photo');
    await jusqua(s, () => s.shows('Photo envoyée.'), '« Photo envoyée. » for the new photo');
    expect(lancementsAppareil(), 'two shots').toHaveLength(2);
    await s.press('Envoyer la vérification');
    expect(verifications(w)[0]!.body?.['evidenceBundleId'], 'the check carries the new photo').toBe(sera.refs[0]);
  }, 20_000);
});

describe('RENDU-RÉEL — the app reads no upload key', () => {
  it('a build whose environment still carries an upload key never reads it and never sends it: the photo goes to Séra on his code', async () => {
    const CLE = 'EXPO_PUBLIC_SERA_MEDIA_WRITE_KEY';
    process.env[CLE] = 'cle-ecriture-ancienne';
    const vrai = process.env;
    const lectures: string[] = [];
    process.env = new Proxy(vrai, {
      get(cible, nom) {
        if (nom === CLE) lectures.push(nom);
        return Reflect.get(cible, nom);
      },
    });
    try {
      const { s, sera } = await aLEcart();
      ecranMonte = s;
      await s.press('Prendre la photo');
      await jusqua(s, () => entendue(s), 'the photo’s answer');

      expect(lectures, 'the app read the upload key from its environment').toEqual([]);
      expect(sera.requetes.filter((r) => r.cle), 'an upload key left the phone').toEqual([]);
      expect(auMedia(sera), 'something went to the media address').toEqual([]);
      expect(aLaPorte(sera).map((r) => r.auth), `the photo went to Séra’s door, on his code. On screen: ${ecran(s)}`).toEqual([`Bearer ${CODE}`]);
      expect(s.shows('Photo envoyée.'), ecran(s)).toBe(true);
    } finally {
      process.env = vrai;
      delete process.env[CLE];
    }
  }, 20_000);
});
