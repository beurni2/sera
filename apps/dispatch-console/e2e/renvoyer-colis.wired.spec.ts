import { expect, test, type Page } from '@playwright/test';

/**
 * ═══ « Renvoyer au vendeur » on a PACKAGE, DRIVEN in a real browser ═══
 *
 * Sera-Build-Spec §6.5 (the dispatcher applies the return) on a package of
 * several articles (SE3: « one pickup, one drop, one current stop »): the
 * decision lands on every article still with the rider, and the founder is
 * told what became of each one, in his words. A package already partly going
 * home can only go home: its row offers the lever home alone, and says why.
 *
 * The REAL built page (logistics base a same-origin path); only the wire is
 * answered here, contract-certified to the decider and passage doors as the
 * logistics seam test of this slice drives them on the real Workers: 401 on a
 * wrong key; the package decision's 200 carries `renvoyes` (the articles the
 * decision reached) and `termines` (each article already ended, with how);
 * the board row of a package partly going home carries `retourSeul: true`;
 * `/ops/reprogrammer` on such a package refuses `colis_en_retour`.
 *
 * The four questions: did the tree survive the tap · is the lever present AND
 * pressable AND wired · does a refused act leave a way out · can he reach the
 * next step (the row gone on the board's own re-read, each article reported).
 *
 * ⚠ BOUND: nothing here claims anything about appearance.
 */

const BASE = '/sera-logistique';
const KEY = 'la-cle-du-fondateur';
const DECIDE_AT = '2026-12-01T10:00:00.000Z';

type Json = Record<string, unknown>;

interface Desk {
  aReprogrammer: Json[];
  decisions: Json[];
  fixes: Json[];
  boardReads: number;
}

async function wireDesk(page: Page, desk: Desk, decide: (body: Json) => { status: number; json: Json }): Promise<void> {
  await page.route(`**${BASE}/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.slice(BASE.length);
    if (request.headers()['authorization'] !== `Bearer ${KEY}`) {
      await route.fulfill({ status: 401, json: { error: 'unauthorized' } });
      return;
    }
    if (path === '/ops/riders') return route.fulfill({ json: { ok: true, riders: [{ riderId: 'rider-boss', displayName: 'Boss', certified: true }] } });
    if (path === '/ops/rider-codes') return route.fulfill({ json: { ok: true, codes: [] } });
    if (path === '/ops/board') {
      desk.boardReads += 1;
      return route.fulfill({
        json: {
          ok: true,
          board: {
            queued: [],
            riders: [{ riderId: 'rider-boss', displayName: 'Boss', certified: true, assignable: false }],
            assignments: desk.aReprogrammer.map((r) => ({ assignmentId: r['assignmentId'], taskId: r['taskId'], orderId: r['orderId'], riderId: 'rider-boss', status: 'acknowledged' })),
            aReprogrammer: desk.aReprogrammer,
            enDeuxiemePassage: [],
          },
        },
      });
    }
    if (path === '/ops/retour/decider' && request.method() === 'POST') {
      const body = request.postDataJSON() as Json;
      desk.decisions.push(body);
      const answer = decide(body);
      if (answer.status === 200) desk.aReprogrammer.length = 0;
      return route.fulfill({ status: answer.status, json: answer.json });
    }
    if (path === '/ops/reprogrammer' && request.method() === 'POST') {
      desk.fixes.push(request.postDataJSON() as Json);
      return route.fulfill({ status: 409, json: { ok: false, reason: 'colis_en_retour' } });
    }
    return route.fulfill({ status: 404, json: { ok: false, reason: 'not_found' } });
  });
  await page.goto('/');
  await page.locator('.codes-key').fill(KEY);
  await page.locator('button.codes-key-open').click();
}

test('a package with one article delivered: « Renvoyer au vendeur » confirmed → the report says the decision covers what is still with the rider and names each article’s end → the row leaves on the board’s own re-read', async ({ page }) => {
  const desk: Desk = {
    aReprogrammer: [{ orderId: 'ord-pa', taskId: 'task-p', assignmentId: 'as-p', riderId: 'rider-boss', reasonCode: 'honest_absence', recordedAt: '2026-12-01T09:16:00.000Z' }],
    decisions: [], fixes: [], boardReads: 0,
  };
  await wireDesk(page, desk, () => ({
    status: 200,
    json: { ok: true, status: 'retour_decide', decideAt: DECIDE_AT, outcome: { family: 'return' }, renvoyes: ['ord-pb'], termines: [{ orderId: 'ord-pa', fin: 'livree' }] },
  }));

  const reprog = page.locator('.reprog-desk');
  await expect(reprog.locator('.reprog-row')).toHaveCount(1);
  const row = reprog.locator('.reprog-row');
  // Only delivered so far: the passage can still be fixed, as before.
  await expect(row.locator('button.reprog-fixer')).toHaveCount(1);
  const lever = row.locator('button.reprog-renvoyer');
  await expect(lever).toBeEnabled();
  await lever.click();
  await row.locator('button.reprog-renvoi-confirmer').click();

  await expect(reprog.locator('.reprog-fait')).toHaveText('ord-pa — Retour décidé pour les articles encore chez le coursier.');
  await expect(reprog.locator('.reprog-fait-article')).toHaveText([
    'ord-pb — Part chez le vendeur.',
    'ord-pa — Déjà livré. Il reste chez le client.',
  ]);
  await expect(reprog.locator('.reprog-row')).toHaveCount(0);
  expect(desk.decisions).toHaveLength(1);
  expect(desk.decisions[0]!['orderId']).toBe('ord-pa');
  await expect(page.getByRole('heading', { name: 'Codes coursiers' })).toBeVisible();
});

test('a package partly going home: the row offers only the lever home and says why in one line → confirmed, the decision covers the rest and each article is reported', async ({ page }) => {
  const desk: Desk = {
    aReprogrammer: [{ orderId: 'ord-va', taskId: 'task-v', assignmentId: 'as-v', riderId: 'rider-boss', reasonCode: 'honest_absence', recordedAt: '2026-12-01T09:16:00.000Z', retourSeul: true }],
    decisions: [], fixes: [], boardReads: 0,
  };
  await wireDesk(page, desk, () => ({
    status: 200,
    json: { ok: true, status: 'retour_decide', decideAt: DECIDE_AT, outcome: { family: 'return' }, renvoyes: ['ord-vb'], termines: [{ orderId: 'ord-va', fin: 'en_retour' }] },
  }));

  const reprog = page.locator('.reprog-desk');
  const row = reprog.locator('.reprog-row');
  await expect(row).toHaveCount(1);
  await expect(row.locator('.reprog-row-pourquoi')).toHaveText('Une partie du colis rentre déjà chez le vendeur. Renvoyez aussi le reste.');
  await expect(row.locator('button.reprog-fixer')).toHaveCount(0);
  await expect(row.locator('.reprog-form')).toHaveCount(0);
  const lever = row.locator('button.reprog-renvoyer');
  await expect(lever).toHaveText('Renvoyer au vendeur');
  await expect(lever).toBeEnabled();
  await lever.click();
  await row.locator('button.reprog-renvoi-confirmer').click();

  await expect(reprog.locator('.reprog-fait')).toHaveText('ord-va — Retour décidé pour les articles encore chez le coursier.');
  await expect(reprog.locator('.reprog-fait-article')).toHaveText([
    'ord-vb — Part chez le vendeur.',
    'ord-va — Déjà en route vers le vendeur.',
  ]);
  await expect(reprog.locator('.reprog-row')).toHaveCount(0);
  expect(desk.fixes).toHaveLength(0);
  await expect(page.getByRole('heading', { name: 'Codes coursiers' })).toBeVisible();
});

test('a package whose first article the rider never took from the stall: « Renvoyer au vendeur » confirmed → the report says the carried article goes home and the other stayed with the seller → the row leaves on the board’s own re-read', async ({ page }) => {
  const desk: Desk = {
    aReprogrammer: [{ orderId: 'ord-na', taskId: 'task-n', assignmentId: 'as-n', riderId: 'rider-boss', reasonCode: 'honest_absence', recordedAt: '2026-12-01T09:16:00.000Z' }],
    decisions: [], fixes: [], boardReads: 0,
  };
  await wireDesk(page, desk, () => ({
    status: 200,
    json: { ok: true, status: 'retour_decide', decideAt: DECIDE_AT, outcome: { family: 'return' }, renvoyes: ['ord-nb'], termines: [{ orderId: 'ord-na', fin: 'non_enlevee' }] },
  }));

  const reprog = page.locator('.reprog-desk');
  const row = reprog.locator('.reprog-row');
  await expect(row).toHaveCount(1);
  const lever = row.locator('button.reprog-renvoyer');
  await expect(lever).toBeEnabled();
  await lever.click();
  await row.locator('button.reprog-renvoi-confirmer').click();

  await expect(reprog.locator('.reprog-fait')).toHaveText('ord-na — Retour décidé pour les articles encore chez le coursier.');
  await expect(reprog.locator('.reprog-fait-article')).toHaveText([
    'ord-nb — Part chez le vendeur.',
    'ord-na — Resté chez le vendeur. Le coursier ne l\'a jamais pris.',
  ]);
  await expect(reprog.locator('.reprog-row')).toHaveCount(0);
  expect(desk.decisions).toHaveLength(1);
  expect(desk.decisions[0]!['orderId']).toBe('ord-na');
  await expect(page.getByRole('heading', { name: 'Codes coursiers' })).toBeVisible();
});

test('a stale row still offering « Fixer le passage » on a package partly going home: the door refuses by name, the row says why, and the lever home stays usable', async ({ page }) => {
  const desk: Desk = {
    aReprogrammer: [{ orderId: 'ord-sa', taskId: 'task-s', assignmentId: 'as-s', riderId: 'rider-boss', reasonCode: 'honest_absence', recordedAt: '2026-12-01T09:16:00.000Z' }],
    decisions: [], fixes: [], boardReads: 0,
  };
  await wireDesk(page, desk, () => ({ status: 409, json: { ok: false, reason: 'retour_deja_ouvert' } }));

  const reprog = page.locator('.reprog-desk');
  const row = reprog.locator('.reprog-row');
  await expect(row).toHaveCount(1);
  const demain = new Date(Date.now() + 24 * 3_600_000);
  const jour = `${demain.getFullYear()}-${String(demain.getMonth() + 1).padStart(2, '0')}-${String(demain.getDate()).padStart(2, '0')}`;
  await reprog.getByLabel('Jour').fill(jour);
  await reprog.getByLabel('De').fill('10:00');
  await reprog.getByLabel('À').fill('12:00');
  await row.locator('button.reprog-fixer').click();
  await expect(row.locator('.reprog-notice')).toHaveText('Une partie du colis rentre déjà chez le vendeur. Renvoyez aussi le reste.');
  expect(desk.fixes).toHaveLength(1);
  expect(desk.fixes[0]!['orderId']).toBe('ord-sa');
  await expect(row.locator('button.reprog-renvoyer')).toBeEnabled();
  await expect(page.getByRole('heading', { name: 'Codes coursiers' })).toBeVisible();
});
