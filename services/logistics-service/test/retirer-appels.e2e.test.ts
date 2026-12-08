import { afterEach, describe, expect, it } from 'vitest';
import { attendre, banc, CUSTODY_OPS, courseAcceptee, coursier, intake, ops, T, type Banc } from './banc-deux';

/**
 * ═══ « RETIRER LE COLIS » ASKS CUSTODY ONCE PER ARTICLE AND PER STEP, NEVER ONCE PER PAIR ═══
 *
 * A package of up to ten articles (canon PACKAGE_ORDERS_MAX) on an accepted
 * course: « Retirer » asks custody, article by article, whether the goods were
 * checked or sealed. It asked it once per article AND per package-mate — ten
 * articles made a hundred reads, past what one request may make on the
 * platform, so the founder's press died half-way.
 *
 *   · a paid package whose road is still open is refused by name after one
 *     read per article — the read that first refuses goods checked and not
 *     sealed, as « Retirer » always answered them;
 *   · a package that may leave asks custody at most three times per article
 *     (its first read, its read under the mark, its holder after it leaves):
 *     thirty for ten.
 *
 * Both real Workers (`banc-deux.ts`); the wire between them counts every read
 * logistics makes of custody. The outcome is asked of the board as well.
 */

let b: Banc | undefined;
afterEach(async () => {
  await b?.fermer();
  b = undefined;
});

const DIX = Array.from({ length: 10 }, (_, i) => i);
const lectures = (b: Banc, depuis: number) => b.appels.slice(depuis).filter((a) => a.path === '/produce/custodian').length;

/** A package of ten, accepted on one course, every custody file open. */
async function colisDeDix(b: Banc, tag: string): Promise<{ ids: string[]; assignmentId: string }> {
  const ids = DIX.map((i) => `ord-${tag}-${i}`);
  const code = await coursier(b, `rider-${tag}`, tag);
  const { assignmentId } = await courseAcceptee(b, ids, `rider-${tag}`, code, tag);
  for (const o of ids) {
    await attendre(async () => {
      const res = await b.custody.dispatchFetch(`http://custody/ops/ledger?orderId=${o}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } });
      await res.text();
      return res.status;
    }, (s) => s === 200, `custody file ${o} never opened`);
  }
  return { ids, assignmentId };
}

describe('« Retirer le colis » on a package of ten — both real Workers', () => {
  it('paid, its road open: refused by name, with at most one read of custody per article', async () => {
    b = banc();
    const { ids, assignmentId } = await colisDeDix(b, 'rap');
    const avant = b.appels.length;
    const r = await ops(b, '/ops/order/retirer', { command_id: 'rap-ret', orderId: ids[0], colisEntier: true });
    expect(r).toEqual({ status: 409, json: { ok: false, reason: 'commande_payee_en_cours', orderIds: ids } });
    expect(lectures(b, avant), 'custody reads for a paid package of ten').toBeLessThanOrEqual(10);
    const board = (await ops(b, '/ops/board')).json['board'] as { assignments: Record<string, unknown>[] };
    expect(board.assignments.some((a) => a['assignmentId'] === assignmentId), 'the course is untouched').toBe(true);
  }, 240_000);

  it('every article cancelled while the course is accepted: it leaves, with at most thirty reads', async () => {
    b = banc();
    const { ids, assignmentId } = await colisDeDix(b, 'rac');
    const colis = { packageId: 'col-rac', orderIds: ids };
    const plusTard = new Date(Date.parse(T) + 60_000).toISOString();
    for (const o of ids) {
      const c = await intake(b, '/intake/funding', { orderId: o, status: 'cancelled', paymentMode: 'FULL_PREPAY', asOf: plusTard, package: colis });
      expect(c.status, JSON.stringify(c.json)).toBe(200);
    }
    const avant = b.appels.length;
    const r = await ops(b, '/ops/order/retirer', { command_id: 'rac-ret', orderId: ids[0], colisEntier: true });
    const n = lectures(b, avant);
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json).toMatchObject({ ok: true, status: 'retire' });
    expect(n, `custody reads for ten articles: ${n}`).toBeLessThanOrEqual(30);
    const board = (await ops(b, '/ops/board')).json['board'] as { assignments: Record<string, unknown>[] };
    expect(board.assignments.some((a) => a['assignmentId'] === assignmentId), 'the course left the board').toBe(false);
  }, 240_000);
});
