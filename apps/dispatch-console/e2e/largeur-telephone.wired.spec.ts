import { expect, test } from '@playwright/test';

/**
 * ═══ The console on a phone is as wide as the phone, MEASURED in a real browser ═══
 *
 * The two tables of the fleet desk (his figures, the cost of one delivery)
 * have four columns and do not shrink under their fields. They used to widen
 * the whole page to twice a phone's width, so every desk above and below ran
 * off the screen. Each table now slides inside its own frame, and the page
 * stays as wide as the phone.
 *
 * The REAL built page; only the wire is answered here, as the `/ops/flotte*`
 * doors answer (the whole desk is walked in `flotte.wired.spec.ts`).
 *
 * ⚠ BOUND: widths only, and that the far end of each table can be reached.
 * Nothing here claims anything else about appearance.
 */

const BASE = '/sera-logistique';
const KEY = 'la-cle-du-fondateur';

const FRAIS = ['depreciation', 'batteryReserve', 'maintenance', 'tyresBrakes', 'insurance', 'registration', 'theftAccidentReserve', 'riderPhoneData', 'chargingInfra', 'downtime', 'supervision', 'supportReconciliation'];
const HYPOTHESE = {
  riderCostPerShiftFcfa: 8000,
  deliveriesPerShift: 8,
  electricityPerDeliveryFcfa: 100,
  failedAttemptRate: 0.2,
  monthlyFleetOverheadFcfa: Object.fromEntries(FRAIS.map((f) => [f, 10000])),
  monthlyDispatchOverheadFcfa: 60000,
  monthlyDeliveries: 600,
};

for (const width of [320, 360, 412]) {
  test(`${String(width)} px wide: the page is no wider than the phone, and both fleet tables can be read to their last column`, async ({ page }) => {
    await page.setViewportSize({ width, height: 740 });
    await page.route(`**${BASE}/**`, async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname.slice(BASE.length);
      if (request.headers()['authorization'] !== `Bearer ${KEY}`) return route.fulfill({ status: 401, json: { error: 'unauthorized' } });
      if (path === '/ops/riders') return route.fulfill({ json: { ok: true, riders: [] } });
      if (path === '/ops/rider-codes') return route.fulfill({ json: { ok: true, codes: [] } });
      if (path === '/ops/flotte') {
        return route.fulfill({
          json: {
            ok: true, motos: [], entries: [], shifts: [], coursesCount: 0, documentsDus: [],
            hypotheses: { low: HYPOTHESE, base: HYPOTHESE, high: HYPOTHESE },
            utilisation: { windowDays: 14, livrees: 0, retournees: 0, motosActives: 0, livraisonsParMotoParJour: null, tauxEchec: null, parMoto: [] },
          },
        });
      }
      if (path.startsWith('/ops/flotte/cout')) {
        const ligne = { directDeliveryCost: 1375, returnDeliveryCost: 2200, allocatedFleetOverhead: 200, allocatedDispatchOverhead: 100, fullyLoadedDeliveryCost: 1675, deliveryFunding: 1500, deliveryContributionMargin: 125 };
        return route.fulfill({ json: { ok: true, orderId: 'ord-1', deliveryFunding: 1500, couts: { low: ligne, base: ligne, high: ligne } } });
      }
      return route.fulfill({ status: 404, json: { ok: false, reason: 'not_found' } });
    });

    await page.goto('/');
    await page.locator('.codes-key').fill(KEY);
    await page.locator('button.codes-key-open').click();
    const desk = page.locator('.flotte-desk');
    const dernier = desk.locator('.flotte-hyp-champ').last();
    await expect(dernier).toBeVisible();
    await desk.locator('.flotte-cout-order').fill('ord-1');
    await desk.locator('.flotte-cout-d').fill('1500');
    await desk.locator('.flotte-cout-btn').click();
    const cout = desk.locator('.flotte-cout-table td').last();
    await expect(cout).toBeVisible();

    const largeur = (): Promise<number> => page.evaluate(() => document.documentElement.scrollWidth);
    expect(await largeur(), 'the page').toBeLessThanOrEqual(width);
    for (const bout of [dernier, cout]) {
      await bout.scrollIntoViewIfNeeded();
      const b = (await bout.boundingBox())!;
      expect(b.x, 'its left edge').toBeGreaterThanOrEqual(0);
      expect(b.x + b.width, 'its right edge').toBeLessThanOrEqual(width);
    }
    await dernier.fill('600');
    await expect(dernier).toHaveValue('600');
  });
}
