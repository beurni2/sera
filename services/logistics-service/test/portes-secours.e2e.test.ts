import { afterEach, describe, expect, it } from 'vitest';
import {
  CUSTODY_OPS, PRODUCE_KEY, T, attendre, banc, courseAcceptee, coursier, gardien, intake, moi, ops, prisEnCharge, riderCustody,
  type Banc, type Json,
} from './banc-deux';

/**
 * ═══ THE FOUNDER'S RESCUE DOORS, WHEN CUSTODY CANNOT BE ASKED OR SAYS NO ═══
 *
 * « Débloquer », « Colis perdu » and « Renvoyer au vendeur » each relay the
 * founder's act to custody. Two answers his console reads were never given by
 * the real Worker in any suite, so no stand-in could copy them:
 *
 *   · 503 `custody_non_relie` — this release was started with no custody
 *     binding, or with no key to custody's produce door: nothing is sent;
 *   · 409 `custody_refused` with custody's own word as `detail` — custody was
 *     asked and refused.
 *
 * Both real Workers (`banc-deux.ts`). The 409 comes from the real custody,
 * never a stand-in: a command id custody already holds with other content
 * (its own refusal on every founder door), and, on the send-home, a parcel
 * custody already holds as lost. Each refusal is asked of custody's ledger
 * after: nothing moved.
 */

let b: Banc | undefined;
afterEach(async () => {
  await b?.fermer();
  b = undefined;
});

const plusTard = new Date(Date.parse(T) + 60_000).toISOString();
const NON_RELIE = { status: 503, json: { ok: false, reason: 'custody_non_relie' } };

/** Custody's produce door, asked directly — the founder's earlier word on this file. */
async function perduChezCustody(b: Banc, orderId: string, commandId: string, amount: number): Promise<{ status: number; json: Json }> {
  const res = await b.custody.dispatchFetch('http://custody/produce/colis/perdu', {
    method: 'POST',
    headers: { Authorization: `Bearer ${PRODUCE_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ orderId, command_id: commandId, amount, at: T }),
  });
  return { status: res.status, json: (await res.json()) as Json };
}

async function reclamations(b: Banc, orderId: string): Promise<unknown> {
  const res = await b.custody.dispatchFetch(`http://custody/ops/liability-claims?orderId=${orderId}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
  return ((await res.json()) as Json)['claims'];
}

/** Both releases with a setting missing, then back as it was. */
async function sansReglage(b: Banc, acte: () => Promise<{ status: number; json: Json }>): Promise<void> {
  await b.redemarrer(undefined, { custody: true });
  expect(await acte(), 'no custody binding').toEqual(NON_RELIE);
  await b.redemarrer(undefined, { cleProduce: true });
  expect(await acte(), "no key to custody's produce door").toEqual(NON_RELIE);
  await b.redemarrer();
}

describe("the founder's rescue doors — custody not bound, or refusing — both real Workers", () => {
  it('« Débloquer »: 503 custody_non_relie with a setting missing; 409 custody_refused when custody holds the command id with other content', async () => {
    b = banc();
    const O = 'ord-ps-deb';
    const R = 'rider-ps-deb';
    const code = await coursier(b, R, 'psd');
    await courseAcceptee(b, [O], R, code, 'psd');
    await attendre(async () => {
      const res = await b!.custody.dispatchFetch(`http://custody/ops/ledger?orderId=${O}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
      await res.text();
      return res.status;
    }, (s) => s === 200, `custody file ${O} never opened`);
    // Five wrong pickup codes lock the check at the stall.
    for (let i = 1; i <= 5; i += 1) {
      const v = await riderCustody(b, '/rider/verification', code, {
        orderId: O, command_id: `psd-faux-${i}`, presentedPickupCode: `FAUX-${i}`, evidenceBundleId: `ev-psd-${i}`, dwellSec: 150,
        checkResults: { produit_conforme: true, quantite_complete: true, emballage_intact: true },
      });
      expect(v.json['kind'], JSON.stringify(v.json)).toBe('invalid');
    }

    await sansReglage(b, () => ops(b!, '/ops/remise/debloquer', { command_id: 'psd-1', orderId: O, lock: 'pickup_check' }));

    expect(await ops(b, '/ops/remise/debloquer', { command_id: 'psd-1', orderId: O, lock: 'pickup_check' })).toEqual({ status: 200, json: { ok: true, status: 'debloque' } });
    const avant = await gardien(b, O);
    // The same command id, naming another lock: custody refuses it by its own word.
    expect(await ops(b, '/ops/remise/debloquer', { command_id: 'psd-1', orderId: O })).toEqual({
      status: 409, json: { ok: false, reason: 'custody_refused', detail: 'command_id_reused_with_other_content' },
    });
    expect(await gardien(b, O)).toBe(avant);
  }, 240_000);

  it('« Colis perdu »: 503 custody_non_relie with a setting missing; 409 custody_refused when custody holds the command id with another amount', async () => {
    b = banc();
    const O = 'ord-ps-perdu';
    const R = 'rider-ps-perdu';
    const code = await coursier(b, R, 'psp');
    await courseAcceptee(b, [O], R, code, 'psp');
    await prisEnCharge(b, [O], code);
    expect(await gardien(b, O)).toBe(`courier:${R}`);

    await sansReglage(b, () => ops(b!, '/ops/colis/perdu', { command_id: 'psp-1', orderId: O, montants: [{ orderId: O, amount: 9000 }] }));
    expect(await gardien(b, O), 'nothing was sent').toBe(`courier:${R}`);

    // The same command already reached custody with another amount.
    expect(await perduChezCustody(b, O, 'perdu-psp-1', 1000)).toEqual({ status: 200, json: { ok: true, status: 'declare' } });
    const claims = await reclamations(b, O);
    expect(await ops(b, '/ops/colis/perdu', { command_id: 'psp-1', orderId: O, montants: [{ orderId: O, amount: 9000 }] })).toEqual({
      status: 409, json: { ok: false, reason: 'custody_refused', detail: 'command_id_reused_with_other_content' },
    });
    expect(await gardien(b, O)).toBe('lost:sera');
    expect(await reclamations(b, O), 'the claim custody holds is unchanged').toEqual(claims);
  }, 240_000);

  it('« Renvoyer au vendeur » on a cancelled order: 503 custody_non_relie with a setting missing; 409 custody_refused on a parcel custody holds as lost', async () => {
    b = banc();
    const O = 'ord-ps-renvoi';
    const R = 'rider-ps-renvoi';
    const code = await coursier(b, R, 'psr');
    await courseAcceptee(b, [O], R, code, 'psr');
    await prisEnCharge(b, [O], code);
    expect((await intake(b, '/intake/funding', { orderId: O, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: plusTard })).status).toBe(200);

    await sansReglage(b, () => ops(b!, '/ops/retour/decider', { command_id: 'psr-1', orderId: O }));
    expect(await gardien(b, O), 'nothing was sent').toBe(`courier:${R}`);

    expect(await perduChezCustody(b, O, 'psr-perdu', 9000)).toEqual({ status: 200, json: { ok: true, status: 'declare' } });
    expect(await ops(b, '/ops/retour/decider', { command_id: 'psr-2', orderId: O })).toEqual({
      status: 409, json: { ok: false, reason: 'custody_refused', detail: 'colis_declare_perdu' },
    });
    expect(await gardien(b, O)).toBe('lost:sera');
    expect(((await moi(b, code))['assignment'] as Json | null)?.['retourDecideAt'], 'no send-home was recorded').toBeNull();
  }, 240_000);
});
