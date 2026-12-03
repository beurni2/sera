import { expect, test } from '@playwright/test';

/**
 * ═══ « Codes coursiers » after a failed read: « Relire », DRIVEN in a real browser ═══
 *
 * The roster is read once, when the founder opens the desk with his key. When
 * that read does not arrive, the desk says so — and offers « Relire » (the
 * same word and the same act as the next-passage, locked-codes, manifest and
 * fleet desks), so the way back is on the desk, not in a page reload that
 * would also forget his key.
 *
 * The REAL built page (logistics base a same-origin path); only the wire is
 * answered here, as the logistics doors answer: 401 without the key, a 503
 * while the service is down, then `GET /ops/riders` and `GET /ops/rider-codes`
 * (`rider-codes-port.ts` joins the two; a failure of either is a failed desk).
 * The Worker half is proven in `services/logistics-service/test/rider-codes
 * .e2e.test.ts`, which drives this console's own port against the real Worker.
 *
 * The four questions: did the tree survive the tap · is « Relire » present AND
 * pressable AND wired (a second read leaves the page) · does the failed read
 * leave a way out · does he reach the next step (the roster, his key kept).
 *
 * ⚠ BOUND: nothing here claims anything about appearance.
 */

const BASE = '/sera-logistique';
const KEY = 'la-cle-du-fondateur';

test('the roster read fails → the desk says so and offers « Relire » → the service is back → « Relire » reads again and the roster shows, the key still open', async ({ page }) => {
  let enPanne = true;
  let lectures = 0;
  await page.route(`**${BASE}/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.slice(BASE.length);
    if (request.headers()['authorization'] !== `Bearer ${KEY}`) {
      await route.fulfill({ status: 401, json: { error: 'unauthorized' } });
      return;
    }
    if (path === '/ops/riders' && request.method() === 'GET') {
      lectures += 1;
      if (enPanne) return route.fulfill({ status: 503, json: { ok: false, reason: 'unavailable' } });
      return route.fulfill({ json: { ok: true, riders: [{ riderId: 'rider-boss', displayName: 'Boss', certified: true }] } });
    }
    if (path === '/ops/rider-codes') return route.fulfill({ json: { ok: true, codes: [] } });
    return route.fulfill({ status: 404, json: { ok: false, reason: 'not_found' } });
  });

  await page.goto('/');
  const desk = page.locator('.codes-desk');
  await page.locator('.codes-key').fill(KEY);
  await page.locator('button.codes-key-open').click();

  await expect(desk.locator('.codes-state')).toHaveText("La liste n'est pas arrivée.");
  expect(lectures).toBe(1);
  const relire = desk.getByRole('button', { name: 'Relire' });
  await expect(relire, 'a failed read leaves a way back on the desk').toBeVisible();
  await expect(relire).toBeEnabled();

  enPanne = false;
  await relire.click();
  await expect(desk.locator('.codes-row')).toHaveCount(1);
  await expect(desk.locator('.codes-row')).toContainText('Boss');
  expect(lectures, 'the tap read the roster again').toBe(2);
  await expect(desk.getByRole('button', { name: 'Relire' })).toHaveCount(0);
  // His key is kept: the key door did not come back.
  await expect(desk.locator('.codes-key')).toHaveCount(0);
  // The tree survived the tap.
  await expect(page.getByRole('heading', { name: 'Codes coursiers' })).toBeVisible();
});
