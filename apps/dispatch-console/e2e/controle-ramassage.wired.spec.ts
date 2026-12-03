import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { banc, coursier, courseAcceptee, OPS, prisEnCharge, tableau, type Banc, type Json } from '../../../services/logistics-service/test/banc-deux';

/**
 * ═══ The pickup check-up time on « Coursiers en course », on BOTH real Workers ═══
 *
 * Founder's card (2026-12-03): « under 2 minutes counts as « Dans la
 * cible ». Only over 4 minutes shows « Hors cible ». » Sera-Build-Spec §6.1:
 * « Target dwell ≈ 2–4 min; over-target is an ops signal »; D20: recorded and
 * console-surfaced only. Custody judges it; the console only says it.
 *
 * The REAL built page (logistics base a same-origin path). The wire is not
 * answered here: every request the page makes is carried, as it is, to the
 * real logistics Worker, whose `CUSTODY` binding reaches the real custody
 * Worker (`services/logistics-service/test/banc-deux.ts`). The check-up times
 * are made the way riders make them — a check at the stall on custody's rider
 * door — and the board is asked for them before the page is.
 *
 * The bench is built from the logistics service's folder: the test moves the
 * working directory there just before `banc()` and moves it back in
 * `afterEach`, because the runtime refuses a script path that climbs out of
 * the working directory.
 *
 * The seeds: 300 s (out of the target), 90 s (within it — a console judging
 * « 2–4 min » itself would say otherwise), and a course accepted but never
 * checked (custody gave no time: none is shown).
 *
 * ⚠ BOUND: nothing here claims anything about appearance.
 */

const BASE = '/sera-logistique';
const LABEL = 'Temps de contrôle au ramassage';
// The bench names the logistics script by its path, and the Workers runtime
// names a module relative to the working directory: from this app's folder
// that name would climb out with « .. », which the runtime refuses.
const LOGISTIQUE = join(import.meta.dirname, '..', '..', '..', 'services', 'logistics-service');

let b: Banc | undefined;
let ici: string | undefined;
test.afterEach(async () => {
  await b?.fermer();
  b = undefined;
  if (ici !== undefined) process.chdir(ici);
  ici = undefined;
});

const lecture = (board: Json, riderId: string, orderId: string): Json | undefined =>
  (((board['manifestes'] as Record<string, Json>)[riderId]?.['custodyReadings'] ?? []) as Json[]).find((r) => r['orderId'] === orderId);

test('each order a rider carries shows the check-up time custody gave, with custody\'s own word; an order never checked shows none; the made-up time is gone', async ({ page }) => {
  test.setTimeout(240_000);
  ici = process.cwd();
  process.chdir(LOGISTIQUE);
  b = banc();
  const w = b;
  const LENT = { rider: 'rider-controle-lent', order: 'ord-controle-lent', tag: 'cl' };
  const VIF = { rider: 'rider-controle-vif', order: 'ord-controle-vif', tag: 'cv' };
  const RIEN = { rider: 'rider-controle-rien', order: 'ord-controle-rien', tag: 'cr' };
  for (const s of [LENT, VIF, RIEN]) {
    const code = await coursier(w, s.rider, s.tag);
    await courseAcceptee(w, [s.order], s.rider, code, s.tag);
    if (s === LENT) await prisEnCharge(w, [s.order], code, { dwellSec: 300 });
    if (s === VIF) await prisEnCharge(w, [s.order], code, { dwellSec: 90 });
  }
  // The board's own word first: what the page must say, and nothing it may invent.
  const board = await tableau(w);
  expect(lecture(board, LENT.rider, LENT.order)).toMatchObject({ controleRamassage: { dwellSec: 300, withinTarget: false } });
  expect(lecture(board, VIF.rider, VIF.order)).toMatchObject({ controleRamassage: { dwellSec: 90, withinTarget: true } });
  expect(lecture(board, RIEN.rider, RIEN.order)).toMatchObject({ orderId: RIEN.order });
  expect(lecture(board, RIEN.rider, RIEN.order)).not.toHaveProperty('controleRamassage');

  await page.route(`**${BASE}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.slice(BASE.length);
    const headers = request.headers();
    const body = request.postData();
    const res = await w.logistics.dispatchFetch(`http://logistics${path}${url.search}`, {
      method: request.method(),
      headers: {
        ...(headers['authorization'] !== undefined ? { Authorization: headers['authorization'] } : {}),
        ...(headers['content-type'] !== undefined ? { 'Content-Type': headers['content-type'] } : {}),
      },
      ...(body !== null && request.method() !== 'GET' ? { body } : {}),
    });
    await route.fulfill({ status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? 'application/json' }, body: await res.text() });
  });

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Coursiers en course' })).toBeVisible();
  await page.locator('.codes-key').fill(OPS);
  await page.locator('button.codes-key-open').click();

  const desk = page.locator('.manifeste-desk');
  const ligne = (tag: string) => desk.locator('.manifeste-row', { hasText: `Boss ${tag}` });
  await expect(ligne(LENT.tag)).toContainText(`${LABEL} · ${LENT.order} : 300 s — Hors cible`);
  await expect(ligne(VIF.tag)).toContainText(`${LABEL} · ${VIF.order} : 90 s — Dans la cible`);
  await expect(ligne(VIF.tag)).not.toContainText('Hors cible');
  await expect(ligne(RIEN.tag)).toBeVisible();
  await expect(ligne(RIEN.tag)).not.toContainText(LABEL);
  // One line per order with a time, and the demo number nowhere.
  await expect(desk.getByText(LABEL)).toHaveCount(2);
  await expect(page.getByText('165 s')).toHaveCount(0);

  // The board's own re-read says the same.
  await desk.locator('button.manifeste-relire').click();
  await expect(ligne(LENT.tag)).toContainText(`${LABEL} · ${LENT.order} : 300 s — Hors cible`);
  await expect(ligne(VIF.tag)).toContainText(`${LABEL} · ${VIF.order} : 90 s — Dans la cible`);
});
