import { afterEach, describe, expect, it } from 'vitest';
import { appPorts, banc, commande, confier, coursier, intake, ops, type Banc, type Json } from './banc-deux';

/**
 * ═══ A CODE TYPED AT THE STALL THAT CHANGES NOTHING SAVES NOTHING — on the real Worker ═══
 *
 * CLAUDE.md §3 Law 7 « Performance budgets are named at E0 and enforced ».
 * The supplier types the rider's codes on his Boutik+ console — the stall
 * code when the rider comes, the return code when a parcel comes home. A
 * wrong code, an order with no course, a code typed again after it was
 * confirmed: none of them changes the book, so none may re-save its hot
 * values. Only a FIRST confirmation writes (its instant), and it is saved.
 *
 * HOW A SAVE IS SEEN, from outside (ecritures-sans-objet.e2e): one stored
 * value is past the 1 MiB watch, so every save re-dates the founder's
 * storage alert, read on his own door `/ops/stockage`.
 */

let ouverts: Banc[] = [];
afterEach(async () => {
  await Promise.all(ouverts.map((b) => b.fermer()));
  ouverts = [];
});

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function dateAlerte(b: Banc): Promise<unknown> {
  const alertes = (await ops(b, '/ops/stockage')).json['alertes'] as Json[];
  return alertes.find((a) => a['key'] === 'snap:registry:v1')?.['at'];
}

/** One value past the watch; a course offered and accepted, its stall code not yet typed. */
async function monde(tag: string): Promise<{ b: Banc; O: string; codeRamassage: string }> {
  const b = banc();
  ouverts.push(b);
  expect((await ops(b, '/ops/riders', { riderId: `rider-lourd-${tag}`, displayName: 'y'.repeat(1_200_000), phoneAlias: tag })).status).toBe(200);
  const R = `rider-${tag}`;
  const code = await coursier(b, R, tag);
  const O = `ord-${tag}`;
  const assignmentId = await confier(b, await commande(b, [O], tag), R, tag);
  expect((await appPorts(b).acts.accepterCourse(code, assignmentId)).ok).toBe(true);
  const lu = await appPorts(b).session.signIn(code);
  if (!lu.ok) throw new Error('sign-in refused');
  expect(await dateAlerte(b), 'one value is past the watch').toEqual(expect.any(String));
  return { b, O, codeRamassage: lu.session.assignment?.codeRamassage as string };
}

describe('the stall and return code doors save only a first confirmation', () => {
  it('a wrong stall code, an order with no course and a code typed again save nothing; the first confirmation saves', async () => {
    const { b, O, codeRamassage } = await monde('cse1');
    const avant = await dateAlerte(b);
    await pause(15);
    expect((await intake(b, '/intake/ramassage/verify', { command_id: 'cse1-faux', orderId: O, code: 'ZZZ-ZZZ' })).json).toEqual({ ok: true, verdict: 'non_confirme' });
    await pause(15);
    expect((await intake(b, '/intake/ramassage/verify', { command_id: 'cse1-inconnu', orderId: 'ord-personne', code: codeRamassage })).json).toEqual({ ok: true, verdict: 'non_confirme' });
    expect(await dateAlerte(b), 'no save for a code that confirms nothing').toBe(avant);

    await pause(15);
    expect((await intake(b, '/intake/ramassage/verify', { command_id: 'cse1-ok', orderId: O, code: codeRamassage })).json).toEqual({ ok: true, verdict: 'confirme' });
    const apres = await dateAlerte(b);
    expect(apres, 'the first confirmation is saved').not.toBe(avant);

    await pause(15);
    expect((await intake(b, '/intake/ramassage/verify', { command_id: 'cse1-encore', orderId: O, code: codeRamassage })).json).toEqual({ ok: true, verdict: 'confirme' });
    expect(await dateAlerte(b), 'typed again: no save').toBe(apres);
  }, 120_000);

  it('a return code for an order with no return open, or with no course, saves nothing', async () => {
    const { b, O } = await monde('cse2');
    const avant = await dateAlerte(b);
    await pause(15);
    expect((await intake(b, '/intake/retour/verify', { command_id: 'cse2-faux', orderId: O, code: 'ZZZ-ZZZ' })).json).toEqual({ ok: true, verdict: 'non_confirme' });
    await pause(15);
    expect((await intake(b, '/intake/retour/verify', { command_id: 'cse2-inconnu', orderId: 'ord-personne', code: 'ZZZ-ZZZ' })).json).toEqual({ ok: true, verdict: 'non_confirme' });
    expect(await dateAlerte(b), 'no save').toBe(avant);
  }, 120_000);
});
