import { expect, test } from '@playwright/test';

/**
 * ═══ « Codes coursiers »: a code change while the rider still carries, DRIVEN in a real browser ═══
 *
 * While a rider has a course or a parcel, logistics refuses to change his code
 * (`POST /ops/rider-code/revoke` and `/mint` answer 409 `rider_carrying`): a
 * new code mid-course would lock him out of his own custody acts. The desk
 * says that reason in words, instead of « Ça n'a pas marché. Réessayez. »,
 * which sent the founder into retries that could never pass. His code is
 * live, so both first ask in his row, and it is « Oui, retirer » or « Oui,
 * remplacer » that reaches the door.
 *
 * The REAL built page (logistics base a same-origin path); only the wire is
 * answered here, as the logistics doors answer. The Worker half is proven in
 * `services/logistics-service/test/rider-codes.e2e.test.ts`, which drives this
 * console's own port against the real Worker.
 *
 * The four questions: did the tree survive the tap · are « Retirer le code »
 * and « Donner un code » present AND pressable AND wired (each tap reaches the
 * door) · does the refusal leave a way out (the buttons work again) · does he
 * reach the next step (once the rider is done, the new code is on screen).
 *
 * ⚠ BOUND: nothing here claims anything about appearance.
 */

const BASE = '/sera-logistique';
const KEY = 'la-cle-du-fondateur';
const PORTE = 'Ce coursier a encore une course ou un colis. Son code ne peut pas changer avant la fin.';

test('a rider who still carries: « Retirer le code » and « Donner un code » say why they cannot, the desk stays usable, and once he is done the new code shows', async ({ page }) => {
  let porte = true;
  const actes: string[] = [];
  await page.route(`**${BASE}/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.slice(BASE.length);
    if (request.headers()['authorization'] !== `Bearer ${KEY}`) {
      await route.fulfill({ status: 401, json: { error: 'unauthorized' } });
      return;
    }
    if (path === '/ops/riders' && request.method() === 'GET') {
      return route.fulfill({ json: { ok: true, riders: [{ riderId: 'rider-issa', displayName: 'Issa', certified: true }] } });
    }
    if (path === '/ops/rider-codes') return route.fulfill({ json: { ok: true, codes: [{ riderId: 'rider-issa', mintedAt: '2026-12-01T08:00:00.000Z' }] } });
    if ((path === '/ops/rider-code/revoke' || path === '/ops/rider-code/mint') && request.method() === 'POST') {
      actes.push(path);
      if (porte) return route.fulfill({ status: 409, json: { ok: false, reason: 'rider_carrying' } });
      if (path === '/ops/rider-code/mint') return route.fulfill({ json: { ok: true, riderId: 'rider-issa', code: 'SR-NOUV-NOUV-NOUV' } });
    }
    return route.fulfill({ status: 404, json: { ok: false, reason: 'not_found' } });
  });

  await page.goto('/');
  const desk = page.locator('.codes-desk');
  await expect(desk.locator('.codes-state')).toHaveText('Votre clé de la console');
  await page.locator('.codes-key').fill(KEY);
  await page.locator('button.codes-key-open').click();
  await expect(desk.locator('.codes-row')).toHaveCount(1);

  const retirer = desk.getByRole('button', { name: 'Retirer le code' });
  await expect(retirer).toBeEnabled();
  await retirer.click();
  expect(actes, 'cutting his access asks first').toEqual([]);
  await desk.getByRole('button', { name: 'Oui, retirer' }).click();
  await expect(desk.locator('.codes-notice')).toHaveText(PORTE);
  expect(actes, 'the tap reached the door').toEqual(['/ops/rider-code/revoke']);
  await expect(desk.getByText("Ça n'a pas marché. Réessayez.")).toHaveCount(0);
  // The way out: the buttons work again.
  await expect(retirer).toBeEnabled();

  const donner = desk.getByRole('button', { name: 'Donner un code' });
  const remplacer = desk.getByRole('button', { name: 'Oui, remplacer' });
  await expect(donner).toBeEnabled();
  await donner.click();
  await expect(remplacer, 'his code is live: the row asks first').toBeVisible();
  expect(actes, 'the question sent nothing').toEqual(['/ops/rider-code/revoke']);
  await remplacer.click();
  await expect(desk.locator('.codes-notice')).toHaveText(PORTE);
  expect(actes).toEqual(['/ops/rider-code/revoke', '/ops/rider-code/mint']);
  await expect(donner).toBeEnabled();

  // He finished his course: the same taps now give the new code.
  porte = false;
  await donner.click();
  await expect(remplacer).toBeVisible();
  await remplacer.click();
  await expect(desk.locator('.codes-nouveau-code')).toHaveText('SR-NOUV-NOUV-NOUV');
  await expect(desk.getByText(PORTE)).toHaveCount(0);
  // The tree survived every tap.
  await expect(page.getByRole('heading', { name: 'Codes coursiers' })).toBeVisible();
});

test('any other refusal still says « Ça n’a pas marché. Réessayez. »', async ({ page }) => {
  await page.route(`**${BASE}/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.slice(BASE.length);
    if (request.headers()['authorization'] !== `Bearer ${KEY}`) {
      await route.fulfill({ status: 401, json: { error: 'unauthorized' } });
      return;
    }
    if (path === '/ops/riders' && request.method() === 'GET') {
      return route.fulfill({ json: { ok: true, riders: [{ riderId: 'rider-issa', displayName: 'Issa', certified: true }] } });
    }
    if (path === '/ops/rider-codes') return route.fulfill({ json: { ok: true, codes: [] } });
    if (path === '/ops/rider-code/mint') return route.fulfill({ status: 409, json: { ok: false, reason: 'unknown_rider' } });
    return route.fulfill({ status: 404, json: { ok: false, reason: 'not_found' } });
  });

  await page.goto('/');
  const desk = page.locator('.codes-desk');
  await page.locator('.codes-key').fill(KEY);
  await page.locator('button.codes-key-open').click();
  await desk.getByRole('button', { name: 'Donner un code' }).click();
  await expect(desk.locator('.codes-notice')).toHaveText("Ça n'a pas marché. Réessayez.");
  await expect(desk.getByText(PORTE)).toHaveCount(0);
  await expect(desk.getByRole('button', { name: 'Donner un code' })).toBeEnabled();
});
