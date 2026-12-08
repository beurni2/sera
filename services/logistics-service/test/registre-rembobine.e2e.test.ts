import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CUSTODY_OPS, appPorts, attendre, banc, coursier, courseAcceptee, gardien, intake, livrerArticle, moi, ops, prisEnCharge, tableau, SUPPLIER, T,
  type Banc, type Json,
} from './banc-deux';

/**
 * ═══ THE RIDER BOOK REWOUND ALONE, CUSTODY NOT ═══
 *
 * docs/runbooks/RESTAURATION.md: one book per run; the other books still
 * remember what happened after the moment. Here the logistics book goes back
 * to a moment while custody's files keep everything after it. Miniflare has
 * no point-in-time restore, so the rewind is the only faithful stand-in: the
 * logistics object is stopped, its whole folder copied at the moment, the
 * day goes on, then the folder is put back and the same object started again.
 *
 *  · A parcel sealed after the moment still has a road: custody says the
 *    rider holds it, so his day sheet shows it, he cannot end his shift with
 *    it in his bag, and « Colis perdu » reaches it — all after the founder's
 *    first look at his board.
 *  · A course that ended after the moment does not come back alive for good:
 *    custody's file is closed, and on the founder's first look at his board
 *    custody says so again, so the course ends and the rider is free.
 *  · That look asks custody again only about what the book has not ended:
 *    an article already handed over is never asked about again.
 *
 * Both real Workers, wired to each other; every outcome asked of the book
 * (the board, the rider's own session and shift) and of custody's ledger.
 */

let ouverts: Banc[] = [];
afterEach(async () => {
  await Promise.all(ouverts.map((b) => b.fermer()));
  ouverts = [];
});
function ouvrir(): Banc {
  const b = banc();
  ouverts.push(b);
  return b;
}

/** The moment: the logistics folder copied while its object is stopped. */
async function marquer(b: Banc): Promise<string> {
  const copie = mkdtempSync(join(tmpdir(), 'registre-moment-'));
  await b.redemarrer((dir) => cpSync(dir, copie, { recursive: true }));
  return copie;
}
/** The rewind: the folder put back as it was at the moment, the same object started again. */
async function rembobiner(b: Banc, copie: string): Promise<void> {
  await b.redemarrer((dir) => {
    for (const e of readdirSync(dir)) rmSync(join(dir, e), { recursive: true, force: true });
    cpSync(copie, dir, { recursive: true });
  });
}
const ledger = async (b: Banc, o: string): Promise<Json> =>
  (await (await b.custody.dispatchFetch(`http://custody/ops/ledger?orderId=${o}`, { headers: { Authorization: `Bearer ${CUSTODY_OPS}` } })).json()) as Json;

describe('the rider book rewound alone', () => {
  it('a parcel sealed after the moment: his day sheet shows it, he cannot end his shift with it, and « Colis perdu » reaches it', async () => {
    const b = ouvrir();
    const O = 'ord-rembobine-scelle';
    const R = 'rider-rembobine-scelle';
    const code = await coursier(b, R, 'rs');
    // Paid and ready, the rider on shift — the moment comes before the founder composed the course.
    await intake(b, '/intake/funding', { orderId: O, status: 'funded', paymentMode: 'FULL_PREPAY', asOf: T });
    await intake(b, '/intake/readiness', { orderId: O, ready: true, asOf: T, supplierRef: SUPPLIER });
    const moment = await marquer(b);

    const { taskId } = await courseAcceptee(b, [O], R, code, 'rs');
    expect(taskId).toBeTruthy();
    await prisEnCharge(b, [O], code);
    expect(await gardien(b, O)).toBe(`courier:${R}`);

    await rembobiner(b, moment);
    expect(await gardien(b, O), 'custody still says he holds it').toBe(`courier:${R}`);
    expect(await moi(b, code).then((r) => r['assignment']), 'the rewound book knows no course').toBeNull();

    // The founder looks at his board once.
    const board = await tableau(b);
    const feuille = JSON.stringify((board['manifestes'] as Json | undefined)?.[R] ?? null);
    expect(feuille.includes(O), `his day sheet shows the parcel he holds: ${feuille}`).toBe(true);
    const fin = await appPorts(b).acts.endShift(code);
    expect(fin.ok, `he cannot end his shift with it in his bag: ${JSON.stringify(fin)}`).toBe(false);
    const perdu = await ops(b, '/ops/colis/perdu', { command_id: 'rs-perdu', orderId: O, montants: [{ orderId: O, amount: 5_000 }] });
    expect(perdu, '« Colis perdu » reaches it').toMatchObject({ status: 200, json: { ok: true } });
    expect((await ledger(b, O))['currentCustodian'], 'custody\'s own word after the declaration').toBe('lost:sera');
  }, 180_000);

  it('a course delivered after the moment: on the founder\'s first look custody says so again, the course ends and the rider is free', async () => {
    const b = ouvrir();
    const O = 'ord-rembobine-livre';
    const R = 'rider-rembobine-livre';
    const code = await coursier(b, R, 'rl');
    await courseAcceptee(b, [O], R, code, 'rl');
    const { codeScelle, chains } = await prisEnCharge(b, [O], code);
    const moment = await marquer(b);

    await livrerArticle(b, O, code, chains[O]!, codeScelle);
    await attendre(async () => (await moi(b, code))['assignment'], (a) => a === null, 'the course never ended on custody\'s word');

    await rembobiner(b, moment);
    expect((await ledger(b, O))['currentCustodian'], 'custody: handed to her').toBe('customer');
    expect((await moi(b, code))['assignment'], 'the rewound book holds the course again').not.toBeNull();

    await tableau(b);
    const apres = await attendre(async () => (await moi(b, code))['assignment'], (a) => a === null, 'the delivered course came back alive and stayed', 30_000)
      .catch((e: Error) => e.message);
    expect(apres, 'the course ended again').toBeNull();
    const libre = ((await tableau(b))['riders'] as Json[]).find((r) => r['riderId'] === R)?.['assignable'];
    expect(libre, 'the rider can be given work again').toBe(true);
    expect(JSON.stringify(((await tableau(b))['assignments'] as Json[]) ?? []).includes(O), 'off the founder\'s board').toBe(false);
  }, 180_000);
});

describe('the founder\'s look asks custody again only about what the book still has under way', () => {
  it('a bag with one article handed over and one still carried: custody is asked about the carried one, never about the one the book already ended', async () => {
    const b = ouvrir();
    const [A, B] = ['ord-relance-remis', 'ord-relance-porte'];
    const R = 'rider-relance';
    const code = await coursier(b, R, 'rr');
    await courseAcceptee(b, [A, B], R, code, 'rr');
    const { codeScelle, chains } = await prisEnCharge(b, [A, B], code);
    await livrerArticle(b, A, code, chains[A]!, codeScelle);
    const etat = async (o: string): Promise<unknown> => {
      const a = (await moi(b, code))['assignment'] as Json | null;
      return (((a?.['colis'] as Json | undefined)?.['articles'] ?? []) as Json[]).find((x) => x['orderId'] === o)?.['etat'];
    };
    await attendre(() => etat(A), (e) => e === 'livree', 'the book never ended the article handed over');

    // A fresh start of the book: no article was asked about in the last minute.
    await b.redemarrer();
    const avant = b.appels.length;
    await tableau(b);
    const relances = b.appels.slice(avant).filter((c) => c.path === '/produce/wires/reviver').map((c) => (JSON.parse(c.corps) as Json)['orderId']);
    expect(relances, 'asked about the carried article, never the one handed over').toEqual([B]);
  }, 180_000);
});
