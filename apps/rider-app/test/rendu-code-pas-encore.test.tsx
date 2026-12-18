import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountRider, wire, wiredEnv, type Route } from './rendu';
import { __resetFiles } from './doubles/expo-file-system';
import { __modeChargement } from './doubles/expo-audio';
import { freshCourse, logistiqueCourse } from './doubles/logistique-course';
import { scelle, trajet } from './doubles/reponses-sera';

/**
 * ═══ RENDU-RÉEL — a code still on its way, DRIVEN ═══
 *
 * The rider presents the right code a moment before custody holds it. The
 * screen must say « not yet » — never « not the right code », never « Séra a
 * refusé » — keep its one action pressable, and make the NEXT tap a fresh
 * act, so that once the code lands the same gesture reaches the next step:
 * « Livré. Merci. » at her door, « En route » at the stall.
 *
 * Only `globalThis.fetch` is faked; the app, its ports, its models and its
 * catalog are the shipped files. This walk says nothing about appearance.
 */

const CODE = 'SR-ABCD-EFGH-JKMN';
const ORDER = 'ord-rendu-pas-encore';
const SEAL = 'SC-4K7M-9PQR';
const PICKUP = 'K7M-9PQ';
const DROP = 'DROP-RENDU-PAS-ENCORE';

type Answer = { status: number; json: Record<string, unknown> };

/**
 * One custody act's door, NO KINDER THAN THE WORKER (custody-do.ts): each
 * answer is logged under its command id; the same id with the same content
 * replays it with `duplicate: true` (`replayOutcome`); the same id with other
 * content is 409 `command_id_reused_with_other_content` (`priorFor`). Before
 * the code is armed the answer is the waiting refusal, logged like any
 * refusal; once armed, the right code is the act and any other is the
 * wrong-code refusal.
 */
function codeDoor(path: string, codeField: string, right: string, answers: { notYet: Answer; ok: Answer; wrong: Answer }) {
  const log = new Map<string, { content: string; answer: Answer }>();
  let armed = false;
  const route: Route = (p, body) => {
    if (p !== path) return null;
    const id = String(body?.['command_id'] ?? '');
    const { command_id: _id, ...rest } = body ?? {};
    const content = JSON.stringify(rest);
    const prior = log.get(id);
    if (prior !== undefined) {
      return prior.content === content
        ? { status: prior.answer.status, json: { ...prior.answer.json, duplicate: true } }
        : { status: 409, json: { ok: false, reason: 'command_id_reused_with_other_content' } };
    }
    const answer = !armed ? answers.notYet : body?.[codeField] === right ? answers.ok : answers.wrong;
    log.set(id, { content, answer });
    return answer;
  };
  return { route, arm: () => { armed = true; } };
}

/** The rest of custody, answering as the Worker does (rendu-course's `custody()`, same fields). */
const custody: Route = (path) => {
  if (path === '/rider/verification') return { status: 200, json: { ok: true, kind: 'accepted', ledgerSeq: 1, chainValid: true } };
  if (path === '/rider/custody/begin') return scelle({ taskId: 'task-1', packageId: 'pkg-1' });
  if (path === '/rider/transit/depart') return trajet('departed');
  if (path === '/rider/transit/arrive') return trajet('arrived');
  if (path === '/rider/delivery/evidence') return { status: 200, json: { ok: true, status: 'evidence_recorded' } };
  if (path === '/rider/delivery/drop') return { status: 200, json: { ok: true, status: 'custody_with_customer' } };
  return null;
};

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

function confirmedCourse() {
  const state = freshCourse();
  state.ramassageConfirmeAt = '2026-12-02T10:00:00.000Z';
  state.codeVerification = PICKUP;
  state.codeScelle = SEAL;
  return state;
}

async function signedIn(routes: readonly Route[]) {
  const w = wire(routes);
  const s = await mountRider();
  await s.type(CODE);
  await s.press('Me connecter');
  return { s, w };
}

async function checked(s: Awaited<ReturnType<typeof signedIn>>['s']) {
  await s.press('Accepter la course');
  await s.press('Oui', 2);
  await s.press('Oui', 1);
  await s.press('Oui', 0);
}

const idsOf = (w: Awaited<ReturnType<typeof signedIn>>['w'], path: string) =>
  w.calls.filter((c) => c.path === path).map((c) => String(c.body?.['command_id']));

describe('a code still on its way, at her door', () => {
  it('her right code before it reaches custody says « not yet », never « wrong »; once it lands, the same code tapped again is a fresh act and the parcel is delivered', async () => {
    const door = codeDoor('/rider/delivery/drop', 'dropCode', DROP, {
      notYet: { status: 409, json: { ok: false, reason: 'drop_code_not_yet' } },
      ok: { status: 200, json: { ok: true, status: 'custody_with_customer' } },
      wrong: { status: 409, json: { ok: false, reason: 'drop_code_refused' } },
    });
    const { s, w } = await signedIn([logistiqueCourse(confirmedCourse(), ORDER), door.route, custody]);
    await checked(s);
    await s.press('Envoyer la vérification');
    await s.press('Confirmer le départ');
    await s.press('Je suis arrivé');
    // Pack R33 « Arrivée chez la cliente », then R35 on a prepaid order.
    await s.press("Continuer l'inspection");
    if (s.canPress('Continuer la remise')) await s.press('Continuer la remise');
    expect(s.shows('Code de remise'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);

    await s.type(DROP);
    await s.press('Valider le code');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(s.shows('Séra n\'a pas encore reçu le code de la cliente.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('Ce n\'est pas le bon code.'), 'a code on its way is never told as wrong').toBe(false);
    expect(s.shows('Séra a refusé.')).toBe(false);
    expect(s.canPress('Valider le code'), 'the send stays reachable').toBe(true);

    door.arm();
    await s.type(DROP);
    await s.press('Valider le code');
    expect(s.shows('Livré. Merci.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    const ids = idsOf(w, '/rider/delivery/drop');
    expect(ids, 'two sends').toHaveLength(2);
    expect(new Set(ids).size, `the second tap is a fresh act: ${JSON.stringify(ids)}`).toBe(2);
    s.unmount();
  });

  it('an armed, wrong code still says « not the right code »', async () => {
    const door = codeDoor('/rider/delivery/drop', 'dropCode', DROP, {
      notYet: { status: 409, json: { ok: false, reason: 'drop_code_not_yet' } },
      ok: { status: 200, json: { ok: true, status: 'custody_with_customer' } },
      wrong: { status: 409, json: { ok: false, reason: 'drop_code_refused' } },
    });
    door.arm();
    const { s } = await signedIn([logistiqueCourse(confirmedCourse(), ORDER), door.route, custody]);
    await checked(s);
    await s.press('Envoyer la vérification');
    await s.press('Confirmer le départ');
    await s.press('Je suis arrivé');
    // Pack R33 « Arrivée chez la cliente », then R35 on a prepaid order.
    await s.press("Continuer l'inspection");
    if (s.canPress('Continuer la remise')) await s.press('Continuer la remise');
    await s.type('FAUX-1');
    await s.press('Valider le code');
    expect(s.shows('Ce n\'est pas le bon code.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('Séra n\'a pas encore reçu le code de la cliente.')).toBe(false);
    s.unmount();
  });
});

describe('a code still on its way, at the stall', () => {
  it('the pickup check before its code reaches custody says « not yet »; once it lands, « Réessayer » is a fresh act and the road opens', async () => {
    const door = codeDoor('/rider/verification', 'presentedPickupCode', PICKUP, {
      notYet: { status: 409, json: { ok: false, kind: 'invalid', reason: 'pickup_code_not_yet', detail: 'secret_unknown' } },
      ok: { status: 200, json: { ok: true, kind: 'accepted', ledgerSeq: 1, chainValid: true } },
      wrong: { status: 409, json: { ok: false, kind: 'invalid', reason: 'pickup_code_refused', detail: 'secret_mismatch' } },
    });
    const { s, w } = await signedIn([logistiqueCourse(confirmedCourse(), ORDER), door.route, custody]);
    await checked(s);
    await s.press('Envoyer la vérification');
    expect(s.texts().length, 'the tree survived the tap').toBeGreaterThan(0);
    expect(s.shows('Séra n\'a pas encore reçu le code de cette course.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.shows('Séra a refusé.'), 'a code on its way is never told as a refusal').toBe(false);
    expect(s.canPress('Confirmer le départ'), 'the road stays closed until the check is accepted').toBe(false);
    expect(s.shows('Vos réponses sont gardées.'), `on screen: ${JSON.stringify(s.texts())}`).toBe(true);
    expect(s.canPress('Réessayer'), 'the send stays reachable').toBe(true);

    door.arm();
    await s.press('Réessayer');
    expect(s.canPress('Confirmer le départ'), `« En route » unreachable. On screen: ${JSON.stringify(s.texts())}`).toBe(true);
    const ids = idsOf(w, '/rider/verification');
    expect(ids, 'two sends').toHaveLength(2);
    expect(new Set(ids).size, `the second tap is a fresh act: ${JSON.stringify(ids)}`).toBe(2);
    expect(w.calls.filter((c) => c.path === '/rider/custody/begin'), 'the seal was registered').toHaveLength(1);
    s.unmount();
  });
});
