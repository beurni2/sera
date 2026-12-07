import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  INTAKE, appPorts, attendre, banc, commande, confier, coursier, moi, prisEnCharge, riderCustody, T,
  type Banc, type Json,
} from './banc-deux';

/**
 * ═══ THE SUPPLIER'S TWO CODE CHECKS — the answer, and how it is reached ═══
 *
 * At the stall the supplier types the code the rider says: the pickup code
 * on the way out, the return code on the way back. A code is confirmed only
 * when it is the code kept for that course; any other code — one letter
 * off, longer, shorter, empty — answers the same « non confirmé ». The
 * comparison runs in constant time, the way the object's own key check
 * does, so the time an answer takes says nothing about how close a guess
 * came.
 */

let ouverts: Banc[] = [];
afterEach(async () => {
  await Promise.all(ouverts.map((b) => b.fermer()));
  ouverts = [];
});

async function verifie(b: Banc, path: string, orderId: string, code: string, id: string): Promise<Json> {
  const res = await b.logistics.dispatchFetch(`http://logistics${path}`, {
    method: 'POST', headers: { Authorization: `Bearer ${INTAKE}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ command_id: id, orderId, code }),
  });
  return (await res.json()) as Json;
}

/** One letter changed, one more, one fewer: never the kept code. */
const proches = (code: string): string[] => {
  const dernier = code.slice(-1);
  return [`${code.slice(0, -1)}${dernier === 'A' ? 'B' : 'A'}`, `${code}A`, code.slice(0, -1)];
};

describe('the supplier\'s code checks', () => {
  it('the pickup code: every near miss is « non confirmé » and confirms nothing; the kept code is « confirmé »', async () => {
    const b = banc();
    ouverts.push(b);
    const O = 'ord-etal-ramassage';
    const R = 'rider-etal-ramassage';
    const code = await coursier(b, R, 'er');
    const assignmentId = await confier(b, await commande(b, [O], 'er'), R, 'er');
    expect((await appPorts(b).acts.accepterCourse(code, assignmentId)).ok).toBe(true);
    const lu = await appPorts(b).session.signIn(code);
    if (!lu.ok) throw new Error('sign-in refused');
    const garde = lu.session.assignment!.codeRamassage as string;
    for (const [i, faux] of proches(garde).entries()) {
      expect(faux).not.toBe(garde);
      expect(await verifie(b, '/intake/ramassage/verify', O, faux, `er-faux-${i}`), faux).toEqual({ ok: true, verdict: 'non_confirme' });
    }
    expect((await moi(b, code))['assignment']).toMatchObject({ ramassageConfirmeAt: null });
    expect(await verifie(b, '/intake/ramassage/verify', O, garde, 'er-vrai')).toEqual({ ok: true, verdict: 'confirme' });
    expect(typeof ((await moi(b, code))['assignment'] as Json)['ramassageConfirmeAt']).toBe('string');
  }, 120_000);

  it('the return code: every near miss is « non confirmé » and releases nothing; the kept code is « confirmé »', async () => {
    const b = banc();
    ouverts.push(b);
    const O = 'ord-etal-retour';
    const R = 'rider-etal-retour';
    const code = await coursier(b, R, 'et');
    const assignmentId = await confier(b, await commande(b, [O], 'et'), R, 'et');
    expect((await appPorts(b).acts.accepterCourse(code, assignmentId)).ok).toBe(true);
    const signe = await appPorts(b).session.signIn(code);
    if (!signe.ok) throw new Error('sign-in refused');
    const a = signe.session.assignment!;
    expect(await verifie(b, '/intake/ramassage/verify', O, a.codeRamassage as string, 'et-ram')).toEqual({ ok: true, verdict: 'confirme' });
    const { codeScelle, chains } = await prisEnCharge(b, [O], code);
    const chain = chains[O]!;
    for (const etape of ['depart', 'arrive'] as const) expect((await riderCustody(b, `/rider/transit/${etape}`, code, { orderId: O, command_id: `${etape}-${O}` })).status).toBe(200);
    expect((await riderCustody(b, '/rider/delivery/evidence', code, {
      orderId: O, command_id: 'et-e', bundle: { taskId: chain['task_id'], packageId: chain['package_id'], custodySealId: codeScelle, artifacts: [], capturedAt: T },
    })).status).toBe(200);
    const rejet = await riderCustody(b, '/rider/door/inspection', code, {
      orderId: O, command_id: 'et-i', inspectionCategory: 'uncategorised_conservative',
      packageOpened: false, manufacturerSealOpened: false, custodySealIntact: false, buyerAccepts: false, refusalColumn: 'valid',
      startedAt: T, completedAt: T, evidenceBundleId: 'eb-et',
    });
    expect(rejet.json, JSON.stringify(rejet.json)).toMatchObject({ ok: true, kind: 'valid_rejection' });
    const signe2 = await appPorts(b).session.signIn(code);
    if (!signe2.ok) throw new Error('sign-in refused');
    const ouvert = await riderCustody(b, '/rider/return/open', code, { orderId: O, command_id: 'et-r', returnSealId: (signe2.session.assignment as unknown as Json)['codeScelleRetour'] });
    expect(ouvert.status, JSON.stringify(ouvert.json)).toBe(200);
    const retour = await attendre(async () => (await moi(b, code))['assignment'] as Json, (x) => typeof x?.['codeRetour'] === 'string', 'the return never reached the rider');
    const garde = retour['codeRetour'] as string;
    for (const [i, faux] of proches(garde).entries()) {
      expect(await verifie(b, '/intake/retour/verify', O, faux, `et-faux-${i}`), faux).toEqual({ ok: true, verdict: 'non_confirme' });
    }
    expect((await moi(b, code))['assignment']).toMatchObject({ retourConfirmeAt: null, codeRetourFournisseur: null });
    const vrai = await verifie(b, '/intake/retour/verify', O, garde, 'et-vrai');
    expect(vrai).toMatchObject({ ok: true, verdict: 'confirme' });
  }, 120_000);

  it('no check compares the code given with plain equality; the two live checks and the replay of a confirmation after the close all use the object\'s one constant-time comparison', () => {
    const ici = join(import.meta.dirname, '..', 'worker');
    const objet = readFileSync(join(ici, 'logistics-do.ts'), 'utf8');
    const routeur = readFileSync(join(ici, 'index.ts'), 'utf8');
    expect(objet).not.toMatch(/donne\s*===\s*normaliseCodeRamassage/);
    expect(objet.match(/await timingSafeEqual\(donne, /g) ?? []).toHaveLength(3);
    expect(objet).toMatch(/^export async function timingSafeEqual\(a: string, b: string\): Promise<boolean> \{$/m);
    // One comparison, not two copies: the router takes it from the object.
    expect(routeur).not.toMatch(/function timingSafeEqual\(/);
    expect(routeur).toMatch(/^import \{[^}]*\btimingSafeEqual\b[^}]*\} from '\.\/logistics-do\.js';$/m);
  });
});
