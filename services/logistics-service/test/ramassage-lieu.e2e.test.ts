import { afterEach, describe, expect, it } from 'vitest';
import {
  type Banc, type Json, LIVREE_KEY, LOC, SUPPLIER, T, WIN, accepter, appPorts, banc, confier, coursier, intake, moi, ops, prisEnCharge, riderCustody, stockes, tableau,
} from './banc-deux';

/**
 * ═══ THE SHOP'S PLACE RIDES THE COURSE — REAL AGAINST REAL ═══
 *
 * Founder, 2026-12-24 (« Show the rider where the supplier's shop is? » →
 * « Yes, before the first customer »): Boutik+ keeps each supplier's landmark,
 * map point and phone, and sends them with the course. The rider sees them.
 *
 * The rule here is the buyer's own (Séra Build Spec §1, SE4: just-in-time,
 * task-scoped): on an offered course the shop's area alone; the whole place
 * and the phone once he accepted; nothing once the course left him. A place
 * that is malformed is REFUSED, never dropped, and a course composed without
 * one says so honestly (`null`). The supplier's name is never sent.
 *
 * Both shipped Workers, the rider app's own ports; every place and number
 * below is a test value.
 */

let live: Banc[] = [];
afterEach(async () => {
  await Promise.all(live.map((b) => b.fermer()));
  live = [];
});
function spawn(): Banc {
  const b = banc();
  live.push(b);
  return b;
}

const BOUTIQUE = {
  location: { pin: { lat: 12.3657, lng: -1.5339 }, zone: 'Gounghin', landmark: 'Derrière la mosquée verte', directions: '', maskedRelay: '' },
  telephone: '+226 70 00 11 22',
};
/** Its own words, none of which another read may ever carry. */
const SECRETS = ['mosquée verte', '70 00 11 22', '12.3657'];

async function prete(b: Banc, orderId: string): Promise<void> {
  expect((await intake(b, '/intake/funding', { orderId, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T })).status).toBe(200);
  expect((await intake(b, '/intake/readiness', { orderId, ready: true, asOf: T, supplierRef: SUPPLIER })).status).toBe(200);
}

const corps = (orderId: string, ramassage?: unknown, tag = 't'): Json => ({
  command_id: `${orderId}-${tag}`, orderId, location: LOC, window: WIN, ...(ramassage === undefined ? {} : { ramassage }),
});

async function composer(b: Banc, orderId: string, ramassage?: unknown, plus: Json = {}): Promise<string> {
  await prete(b, orderId);
  const r = await ops(b, '/ops/task', { ...corps(orderId, ramassage), ...plus });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return r.json['taskId'] as string;
}

const course = async (b: Banc, code: string): Promise<Json> => (await moi(b, code))['assignment'] as Json;

/** What the rider app's own parser makes of the same read. */
async function surSonTelephone(b: Banc, code: string) {
  const lu = await appPorts(b).session.signIn(code);
  if (!lu.ok) throw new Error('sign-in refused');
  return lu.session.assignment;
}

describe('the shop’s place, on the rider’s own read', () => {
  it('offered → its area alone; accepted → the whole place and the phone; taken back → gone, and the next rider starts from the area again', async () => {
    const b = spawn();
    const code = await coursier(b, 'rider-lieu-1', 'l1');
    const autre = await coursier(b, 'rider-lieu-2', 'l2');
    const O = 'ord-lieu-1';
    const taskId = await composer(b, O, BOUTIQUE);
    const assignmentId = await confier(b, taskId, 'rider-lieu-1', 'l1');

    const offerte = await course(b, code);
    expect(offerte['status']).toBe('active_unacknowledged');
    expect(offerte['ramassage']).toEqual({ location: { zone: 'Gounghin' } });
    for (const mot of SECRETS) expect(JSON.stringify(offerte), mot).not.toContain(mot);
    expect((await surSonTelephone(b, code))?.boutique).toEqual({ location: { zone: 'Gounghin' }, telephone: '' });

    expect((await appPorts(b).acts.accepterCourse(code, assignmentId)).ok).toBe(true);
    expect((await course(b, code))['ramassage']).toEqual(BOUTIQUE);
    expect((await surSonTelephone(b, code))?.boutique).toEqual(BOUTIQUE);

    // Nobody else's read holds it: another rider, the board, the waiting list.
    expect(await course(b, autre)).toBeNull();
    const ailleurs = JSON.stringify([await moi(b, autre), await tableau(b), (await ops(b, '/ops/a-preparer')).json]);
    for (const mot of SECRETS) expect(ailleurs, mot).not.toContain(mot);

    // The desk takes the course back: it leaves his phone with the place.
    const reprise = await ops(b, '/ops/assignment/take-back', { command_id: 'l1-reprise', assignmentId, custodyNotBegun: true });
    expect(reprise.status, JSON.stringify(reprise.json)).toBe(200);
    expect(await course(b, code)).toBeNull();
    // The desk composes it again, the place sent again with it.
    const T2 = (await ops(b, '/ops/task', corps(O, BOUTIQUE, 't2'))).json['taskId'] as string;
    await confier(b, T2, 'rider-lieu-2', 'l1-bis');
    expect((await course(b, autre))['ramassage']).toEqual({ location: { zone: 'Gounghin' } });
  }, 60_000);

  it('no place sent → `null`, never an invented one; no phone or no map point → the rest of the place still rides', async () => {
    const b = spawn();
    const code = await coursier(b, 'rider-lieu-3', 'l3');
    const sans = await confier(b, await composer(b, 'ord-lieu-sans'), 'rider-lieu-3', 'l3');
    expect((await course(b, code))['ramassage']).toBeNull();
    expect((await appPorts(b).acts.accepterCourse(code, sans)).ok).toBe(true);
    expect((await course(b, code))['ramassage']).toBeNull();
    expect((await surSonTelephone(b, code))?.boutique).toBeNull();

    const code2 = await coursier(b, 'rider-lieu-4', 'l4');
    const { pin: _pin, ...sansPoint } = BOUTIQUE.location;
    // Spaces around the words are taken off, as the buyer's place is.
    const nu = { location: { ...sansPoint, zone: ' Gounghin ', landmark: ' Derrière la mosquée verte ' }, telephone: '' };
    const a2 = await confier(b, await composer(b, 'ord-lieu-nu', nu), 'rider-lieu-4', 'l4');
    expect((await appPorts(b).acts.accepterCourse(code2, a2)).ok).toBe(true);
    expect((await course(b, code2))['ramassage']).toEqual({ location: sansPoint, telephone: '' });
  }, 60_000);

  it('two points on the map, hers and the shop’s: each stays with its own place', async () => {
    const b = spawn();
    const code = await coursier(b, 'rider-lieu-7', 'l7');
    const chezElle = { ...LOC, pin: { lat: 12.3841, lng: -1.4968 } };
    const a = await confier(b, await composer(b, 'ord-lieu-deux', BOUTIQUE, { location: chezElle }), 'rider-lieu-7', 'l7');
    expect((await appPorts(b).acts.accepterCourse(code, a)).ok).toBe(true);
    expect(await course(b, code)).toMatchObject({ location: chezElle, ramassage: BOUTIQUE });
  }, 60_000);

  it('the course sealed, then on its way home: the place stays with him, because a return needs it', async () => {
    const b = spawn();
    const code = await coursier(b, 'rider-lieu-5', 'l5');
    const O = 'ord-lieu-retour';
    const assignmentId = await confier(b, await composer(b, O, BOUTIQUE), 'rider-lieu-5', 'l5');
    await accepter(b, code, assignmentId, O, 'l5');
    await prisEnCharge(b, [O], code);
    expect((await course(b, code))['ramassage']).toEqual(BOUTIQUE);
    for (const etape of ['depart', 'arrive'] as const) {
      expect((await riderCustody(b, `/rider/transit/${etape}`, code, { orderId: O, command_id: `${etape}-${O}` })).status).toBe(200);
    }
    // Custody's word that the return opened, on its own wire.
    const res = await b.logistics.dispatchFetch('http://logistics/produce/retour-ouvert', {
      method: 'POST', headers: { Authorization: `Bearer ${LIVREE_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ command_id: `ro-${O}`, orderId: O, at: new Date().toISOString() }),
    });
    expect(res.status, await res.text()).toBe(200);
    const enRetour = await course(b, code);
    expect(enRetour['codeRetour']).toMatch(/^[A-Z0-9]{3}-[A-Z0-9]{3}$/);
    expect(enRetour['ramassage']).toEqual(BOUTIQUE);

    // A course sent without a shop, her voice on it: still `null` once sealed.
    const code2 = await coursier(b, 'rider-lieu-6', 'l6');
    const O2 = 'ord-lieu-scelle-sans';
    const VOIX = 'media/5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
    const a2 = await confier(b, await composer(b, O2, undefined, { repereAudioRef: VOIX }), 'rider-lieu-6', 'l6');
    await accepter(b, code2, a2, O2, 'l6');
    await prisEnCharge(b, [O2], code2);
    expect(await course(b, code2)).toMatchObject({ repereAudioRef: VOIX, ramassage: null });
  }, 90_000);
});

describe('a malformed place ends the compose, by name', () => {
  const L = BOUTIQUE.location;
  const faux: [string, unknown][] = [
    ['null', null],
    ['a text', 'derrière la mosquée'],
    ['a list', [BOUTIQUE]],
    ['no phone key', { location: L }],
    ['no place', { telephone: '' }],
    ['a key nobody agreed', { ...BOUTIQUE, nom: 'Chez Awa' }],
    ['an empty area', { ...BOUTIQUE, location: { ...L, zone: '  ' } }],
    ['an empty landmark', { ...BOUTIQUE, location: { ...L, landmark: '' } }],
    ['no directions', { ...BOUTIQUE, location: { ...L, directions: undefined } }],
    ['a street address', { ...BOUTIQUE, location: { ...L, streetAddress: '12 rue du Commerce' } }],
    ['a null map point', { ...BOUTIQUE, location: { ...L, pin: null } }],
    ['a map point off the globe', { ...BOUTIQUE, location: { ...L, pin: { lat: 91, lng: 0 } } }],
    ['a map point off the globe, sideways', { ...BOUTIQUE, location: { ...L, pin: { lat: 0, lng: -181 } } }],
    ['a map point as text', { ...BOUTIQUE, location: { ...L, pin: { lat: '12', lng: '-1' } } }],
    ['a null phone', { ...BOUTIQUE, telephone: null }],
    ['a phone that is a number', { ...BOUTIQUE, telephone: 70001122 }],
    ['two phones', { ...BOUTIQUE, telephone: '70 00 11 22 / 76 00 11 22' }],
    ['a phone with a name', { ...BOUTIQUE, telephone: 'Awa 70001122' }],
    ['a phone too short', { ...BOUTIQUE, telephone: '70 00' }],
    ['a phone with too few digits', { ...BOUTIQUE, telephone: '70 - - - 0' }],
    ['a phone too long', { ...BOUTIQUE, telephone: '70 00 11 22 70 00 11 22 70 00 11 22' }],
    ['a plus in the middle', { ...BOUTIQUE, telephone: '70+00 11 22' }],
    ['a dialling command', { ...BOUTIQUE, telephone: '*144*70001122#' }],
  ];
  it('each one refused `ramassage_malformed`, nothing composed; the same order then composes with a good one', async () => {
    const b = spawn();
    const O = 'ord-lieu-faux';
    await prete(b, O);
    for (const [quoi, ramassage] of faux) {
      expect(await ops(b, '/ops/task', corps(O, ramassage, quoi)), quoi).toEqual({ status: 400, json: { ok: false, reason: 'ramassage_malformed' } });
    }
    expect((await tableau(b))['queued']).toEqual([]);
    const bonne = await ops(b, '/ops/task', corps(O, BOUTIQUE));
    expect(bonne).toMatchObject({ status: 200, json: { ok: true, duplicate: false } });
    const rangees = stockes(b.dir, 'snap:briefs:v1').get('snap:briefs:v1') as Record<string, Json>;
    expect(rangees[bonne.json['taskId'] as string]?.['ramassage']).toEqual(BOUTIQUE);
  }, 60_000);

  it('every phone a person writes passes', async () => {
    const b = spawn();
    for (const [i, telephone] of ['70001122', '+226 70 00 11 22', '70.00.11.22', '(226) 70-00-11-22', '00226 70001122'].entries()) {
      const O = `ord-lieu-tel-${i}`;
      await prete(b, O);
      const r = await ops(b, '/ops/task', corps(O, { ...BOUTIQUE, telephone }));
      expect(r.status, `${telephone} ${JSON.stringify(r.json)}`).toBe(200);
    }
  }, 60_000);
});
