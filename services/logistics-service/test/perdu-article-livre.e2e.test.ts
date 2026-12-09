import { copyFileSync, cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { attendre, banc, coursier, courseAcceptee, gardien, livrerArticle, ops, prisEnCharge, tableau, type Banc, type Json } from './banc-deux';

/**
 * ═══ « COLIS PERDU » NEVER NAMES AN ARTICLE THIS BOOK SAYS HAS ENDED ═══
 *
 * Founder ruling 2026-12-01: « Articles already delivered or already going
 * home keep their road. » The lost-parcel door declares, article by article,
 * what the rider still holds. An article this book already settled on the
 * course (delivered, home, left at the stall) is refused by its name, as the
 * ruling says, before custody is asked anything — so a custody file put back to an
 * earlier moment (a restore) can never turn a delivered article into a lost
 * one. « Renvoyer au vendeur » already keeps settled articles out the same way.
 *
 * Both real Workers (`banc-deux.ts`); the wire counts every custody read. The
 * restore is real: custody is stopped, the delivered article's own files are
 * put back from a copy taken before its drop, and custody starts again on them.
 */

let b: Banc | undefined;
afterEach(async () => {
  await b?.fermer();
  b = undefined;
});

/** Every file under a folder: relative path → bytes. */
function fichiers(dir: string, base = dir, out = new Map<string, Buffer>()): Map<string, Buffer> {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) fichiers(p, base, out);
    else out.set(p.slice(base.length + 1), readFileSync(p));
  }
  return out;
}

describe('a package with one article delivered, its custody file restored: « Colis perdu » — both real Workers', () => {
  it('naming the delivered article is refused before custody is asked; the article still held is declared alone', async () => {
    b = banc();
    const [A, B] = ['ord-pal-a', 'ord-pal-b'];
    const R = 'rider-pal';
    const code = await coursier(b, R, 'pal');
    const { assignmentId } = await courseAcceptee(b, [A, B], R, code, 'pal');
    const { codeScelle, chains } = await prisEnCharge(b, [A, B], code);

    const copie = mkdtempSync(join(tmpdir(), 'pal-avant-depot-'));
    await b.redemarrerCustody((d) => cpSync(d, copie, { recursive: true }));
    await livrerArticle(b, B, code, chains[B]!, codeScelle);
    await attendre(
      async () => (((await tableau(b!))['colisEnCourse'] as Record<string, Json> | undefined)?.[assignmentId]?.['reglement'] as Json | undefined)?.[B],
      (r) => r === 'livree',
      'B was never settled on the course',
    );
    expect(await gardien(b, B)).toBe('customer');

    // B's own custody files go back to before its drop; A's stay as they are.
    const hexB = (await b.custody.getDurableObjectNamespace('CUSTODY')).idFromName(B).toString();
    await b.redemarrerCustody((d) => {
      const avant = fichiers(copie);
      const deB = [...new Set([...avant.keys(), ...fichiers(d).keys()])].filter((k) => k.includes(hexB));
      if (deB.length === 0) throw new Error('no custody file of B was found');
      for (const k of deB) {
        rmSync(join(d, k), { force: true });
        if (avant.has(k)) copyFileSync(join(copie, k), join(d, k));
      }
    });
    rmSync(copie, { recursive: true, force: true });
    expect(await gardien(b, B), 'the restore is real').toBe(`courier:${R}`);

    const avant = b.appels.length;
    expect(await ops(b, '/ops/colis/perdu', { command_id: 'pal-ab', orderId: A, montants: [{ orderId: A, amount: 4_000 }, { orderId: B, amount: 6_000 }] }))
      .toEqual({ status: 409, json: { ok: false, reason: 'pas_chez_le_livreur', orderIds: [B] } });
    expect(b.appels.slice(avant).filter((a) => a.path === '/produce/custodian' || /perdu|lost/.test(a.path)), 'custody is asked nothing').toEqual([]);
    expect(await gardien(b, B), 'a delivered article is never declared lost').toBe(`courier:${R}`);
    expect(await gardien(b, A)).toBe(`courier:${R}`);

    expect((await ops(b, '/ops/colis/perdu', { command_id: 'pal-a', orderId: A, montants: [{ orderId: A, amount: 4_000 }] })).json).toEqual({ ok: true, status: 'declare' });
    expect(await gardien(b, A)).toBe('lost:sera');
    expect(await gardien(b, B)).toBe(`courier:${R}`);
  }, 240_000);
});
