import { expect, test, type Locator, type Page } from '@playwright/test';

/**
 * ═══ « Codes coursiers »: a double tap does one thing, DRIVEN in a real browser (SECOND-TAP-1) ═══
 *
 * « Oui, remplacer » can open where « Donner un code » was, on a phone and on
 * a computer: the end of a double tap answered it. So what this desk brings up
 * after a tap (a question's two answers, his levers when it closes, the « C'est
 * noté » of a new code) waits a second before it answers. « Retirer le code » cut a rider's access with no question
 * at all: it now asks, in his row, the same way.
 *
 * The REAL built page (logistics base a same-origin path); only the wire is
 * answered here, in the shapes the logistics doors answer. The Worker half is
 * proven in `services/logistics-service/test/rider-codes.e2e.test.ts`. Whether
 * the new button opens exactly under the finger depends on the screen's width,
 * so the second tap here is always sent to where it stands: the worst case.
 *
 * ⚠ BOUND: nothing here claims anything about appearance.
 */

const BASE = '/sera-logistique';
const KEY = 'la-cle-du-fondateur';
const AVIS_RETRAIT = 'Attention : sans code, ce coursier ne peut plus entrer dans Séra. Vous pourrez lui en donner un nouveau.';

const COURSIERS = [['rider-awa', 'Awa'], ['rider-issa', 'Issa']] as const;

async function bureau(page: Page): Promise<{ mints: string[]; retraits: string[] }> {
  // Everyone has a code but Awa.
  const codes = new Map<string, string>(COURSIERS.slice(1).map(([id]) => [id, '2026-12-01T08:00:00.000Z']));
  const actes = { mints: [] as string[], retraits: [] as string[] };
  await page.route(`**${BASE}/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.slice(BASE.length);
    if (request.headers()['authorization'] !== `Bearer ${KEY}`) return route.fulfill({ status: 401, json: { error: 'unauthorized' } });
    if (path === '/ops/riders' && request.method() === 'GET') {
      return route.fulfill({
        json: {
          ok: true,
          riders: COURSIERS.map(([riderId, displayName]) => ({ riderId, displayName, certified: true })),
        },
      });
    }
    if (path === '/ops/rider-codes') {
      return route.fulfill({ json: { ok: true, codes: [...codes].map(([riderId, mintedAt]) => ({ riderId, mintedAt, revelable: true })) } });
    }
    const riderId = String((request.postDataJSON() as { riderId?: unknown } | null)?.riderId);
    if (path === '/ops/rider-code/mint' && request.method() === 'POST') {
      actes.mints.push(riderId);
      codes.set(riderId, '2026-12-21T09:00:00.000Z');
      return route.fulfill({ json: { ok: true, code: 'SR-NOUV-NOUV-NOUV', riderId, mintedAt: '2026-12-21T09:00:00.000Z' } });
    }
    if (path === '/ops/rider-code/revoke' && request.method() === 'POST') {
      actes.retraits.push(riderId);
      codes.delete(riderId);
      return route.fulfill({ json: { ok: true, riderId } });
    }
    return route.fulfill({ status: 404, json: { ok: false, reason: 'not_found' } });
  });
  await page.goto('/');
  await page.locator('.codes-key').fill(KEY);
  await page.locator('button.codes-key-open').click();
  await expect(page.locator('.codes-desk .codes-row')).toHaveCount(COURSIERS.length);
  return actes;
}

for (const { nom, viewport, hasTouch } of [
  { nom: 'on a phone', viewport: { width: 360, height: 740 }, hasTouch: true },
  { nom: 'on a computer', viewport: { width: 1280, height: 800 }, hasTouch: false },
]) {
  test.describe(nom, () => {
    test.use({ viewport, hasTouch });

    const taper = async (page: Page, bouton: Locator): Promise<void> => {
      const b = (await bouton.boundingBox())!;
      const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
      await (hasTouch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
    };
    /** A tap on `premier`, then `ecart` ms later one that does not look, where `second` now stands. */
    const deuxFois = async (page: Page, premier: Locator, second: Locator, ecart: number): Promise<void> => {
      await premier.scrollIntoViewIfNeeded();
      await taper(page, premier);
      await second.waitFor();
      await page.waitForTimeout(ecart);
      await taper(page, second);
    };

    for (const ecart of [120, 600]) {
      test(`two taps ${String(ecart)} ms apart on « Donner un code »: the question stands, unanswered; read, it is answered`, async ({ page }) => {
        const { mints } = await bureau(page);
        const issa = page.locator('.codes-desk .codes-row', { hasText: 'Issa' });
        const oui = issa.getByRole('button', { name: 'Oui, remplacer' });
        await deuxFois(page, issa.getByRole('button', { name: 'Donner un code' }), oui, ecart);
        await expect(oui).toBeEnabled();
        expect(mints, 'his code was not replaced').toEqual([]);
        await oui.click();
        await expect(page.locator('.codes-nouveau-code')).toHaveText('SR-NOUV-NOUV-NOUV');
        expect(mints).toEqual(['rider-issa']);
      });

      test(`two taps ${String(ecart)} ms apart on « Retirer le code »: it asks, his access stands; « Annuler », then « Oui, retirer »`, async ({ page }) => {
        const { retraits } = await bureau(page);
        const issa = page.locator('.codes-desk .codes-row', { hasText: 'Issa' });
        const oui = issa.getByRole('button', { name: 'Oui, retirer' });
        await deuxFois(page, issa.getByRole('button', { name: 'Retirer le code' }), oui, ecart);
        await expect(issa.getByText(AVIS_RETRAIT)).toBeVisible();
        await expect(page.locator('.codes-desk .codes-row', { hasText: 'Awa' }).getByRole('button', { name: 'Donner un code' }), 'one question at a time').toBeDisabled();
        await expect(oui).toBeEnabled();
        expect(retraits, 'his access stands').toEqual([]);

        await issa.getByRole('button', { name: 'Annuler' }).click();
        await expect(issa).toContainText('Code actif');
        await expect(issa.getByRole('button', { name: 'Donner un code' })).toBeEnabled();
        expect(retraits, '« Annuler » sent nothing').toEqual([]);

        await issa.getByRole('button', { name: 'Retirer le code' }).click();
        await issa.getByRole('button', { name: 'Oui, retirer' }).click();
        await expect(issa).toContainText('Pas de code');
        expect(retraits).toEqual(['rider-issa']);
        await expect(page.getByText(AVIS_RETRAIT)).toHaveCount(0);
        await expect(issa.getByRole('button', { name: 'Donner un code' })).toBeEnabled();
      });

      test(`two taps ${String(ecart)} ms apart, the second on « Annuler »: the question stays; « Annuler » twice: it stays closed`, async ({ page }) => {
        const { retraits } = await bureau(page);
        const issa = page.locator('.codes-desk .codes-row', { hasText: 'Issa' });
        const annuler = issa.getByRole('button', { name: 'Annuler' });
        const retirer = issa.getByRole('button', { name: 'Retirer le code' });
        await deuxFois(page, retirer, annuler, ecart);
        await expect(annuler).toBeEnabled();
        await expect(issa.getByText(AVIS_RETRAIT)).toBeVisible();
        await deuxFois(page, annuler, retirer, ecart);
        await expect(retirer).toBeEnabled();
        await expect(page.getByText(AVIS_RETRAIT)).toHaveCount(0);
        expect(retraits).toEqual([]);
      });

      test(`two taps ${String(ecart)} ms apart on « Oui, retirer »: his code is cut, and no new one is made in its place`, async ({ page }) => {
        const { mints, retraits } = await bureau(page);
        const issa = page.locator('.codes-desk .codes-row', { hasText: 'Issa' });
        await issa.getByRole('button', { name: 'Retirer le code' }).click();
        const oui = issa.getByRole('button', { name: 'Oui, retirer' });
        await expect(oui).toBeEnabled();
        await deuxFois(page, oui, issa.getByRole('button', { name: 'Donner un code' }), ecart);
        await expect(issa).toContainText('Pas de code');
        await expect(issa.getByRole('button', { name: 'Donner un code' }), 'a moment later it gives one').toBeEnabled();
        expect(retraits).toEqual(['rider-issa']);
        expect(mints, 'nobody asked for a new code').toEqual([]);
      });

      test(`two taps ${String(ecart)} ms apart for a rider with no code: one code, still on screen until he has noted it`, async ({ page }) => {
        const { mints } = await bureau(page);
        const noter = page.locator('.codes-desk').getByRole('button', { name: "C'est noté" });
        await deuxFois(page, page.locator('.codes-desk .codes-row', { hasText: 'Awa' }).getByRole('button', { name: 'Donner un code' }), noter, ecart);
        await expect(page.locator('.codes-nouveau-code'), 'the code he must write down').toHaveText('SR-NOUV-NOUV-NOUV');
        await noter.click();
        await expect(page.locator('.codes-nouveau-code')).toHaveCount(0);
        expect(mints).toEqual(['rider-awa']);
      });
    }
  });
}
