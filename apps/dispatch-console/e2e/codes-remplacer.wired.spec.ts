import { expect, test } from '@playwright/test';

/**
 * ═══ « Codes coursiers »: a live code is replaced only on a second word, DRIVEN in a real browser ═══
 *
 * A new code replaces the rider's own at once — the old one stops opening
 * Séra for him. So « Donner un code » on a row that
 * says « Code actif » first asks, in that row, with « Oui, remplacer » and
 * « Annuler », and nothing is minted until « Oui, remplacer ». A row with no
 * live code has nothing to lose: it mints at once, as before.
 *
 * The REAL built page (logistics base a same-origin path); only the wire is
 * answered here, in the shapes the logistics doors answer — `GET /ops/riders`,
 * `GET /ops/rider-codes` (`riderId`, `mintedAt`, `revelable`), and
 * `POST /ops/rider-code/mint` (`{ ok, code, riderId, mintedAt }`). The Worker
 * half — the mint itself, and the code opening the rider door — is proven in
 * `services/logistics-service/test/rider-codes.e2e.test.ts`, which drives this
 * console's own port against the real Worker; this stand-in proves nothing
 * about it.
 *
 * The four questions: did the tree survive each tap · are « Donner un code »,
 * « Oui, remplacer » and « Annuler » present AND pressable AND wired (every
 * mint request that left the page is counted) · does the act leave a way out
 * (« Annuler » gives the row back; nothing can be pressed twice while the mint
 * runs) · does he reach the next step (the new code on screen).
 *
 * ⚠ BOUND: nothing here claims anything about appearance.
 */

const BASE = '/sera-logistique';
const KEY = 'la-cle-du-fondateur';
const AVIS = "Attention : ce coursier a déjà un code. Le nouveau remplace l'ancien tout de suite.";

test('« Donner un code » on a rider whose code is live asks first, in his row; « Annuler » mints nothing and gives the row back; « Oui, remplacer » sends ONE mint, locked while it runs, and the new code shows — a rider with no code still gets his in one tap', async ({ page }) => {
  const codes = new Map<string, string>([['rider-issa', '2026-12-01T08:00:00.000Z']]);
  const mints: string[] = [];
  let tenir = false;
  let relacher: () => void = () => {};
  await page.route(`**${BASE}/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.slice(BASE.length);
    if (request.headers()['authorization'] !== `Bearer ${KEY}`) return route.fulfill({ status: 401, json: { error: 'unauthorized' } });
    if (path === '/ops/riders' && request.method() === 'GET') {
      return route.fulfill({
        json: {
          ok: true,
          riders: [
            { riderId: 'rider-awa', displayName: 'Awa', certified: true },
            { riderId: 'rider-issa', displayName: 'Issa', certified: true },
          ],
        },
      });
    }
    if (path === '/ops/rider-codes') {
      return route.fulfill({ json: { ok: true, codes: [...codes].map(([riderId, mintedAt]) => ({ riderId, mintedAt, revelable: true })) } });
    }
    if (path === '/ops/rider-code/mint' && request.method() === 'POST') {
      const riderId = String((request.postDataJSON() as { riderId?: unknown }).riderId);
      mints.push(riderId);
      // Held on demand, so the test can look at the desk while the mint is on the wire.
      if (tenir) await new Promise<void>((resolve) => { relacher = resolve; });
      const mintedAt = '2026-12-21T09:00:00.000Z';
      codes.set(riderId, mintedAt);
      return route.fulfill({ json: { ok: true, code: riderId === 'rider-issa' ? 'SR-ISSA-NOUV-CODE' : 'SR-AWAA-PREM-CODE', riderId, mintedAt } });
    }
    return route.fulfill({ status: 404, json: { ok: false, reason: 'not_found' } });
  });

  await page.goto('/');
  const desk = page.locator('.codes-desk');
  await page.locator('.codes-key').fill(KEY);
  await page.locator('button.codes-key-open').click();
  await expect(desk.locator('.codes-row')).toHaveCount(2);
  const awa = desk.locator('.codes-row', { hasText: 'Awa' });
  const issa = desk.locator('.codes-row', { hasText: 'Issa' });

  // No live code, nothing to lose: one tap mints, as before.
  await awa.getByRole('button', { name: 'Donner un code' }).click();
  await expect(desk.locator('.codes-nouveau-code')).toHaveText('SR-AWAA-PREM-CODE');
  expect(mints).toEqual(['rider-awa']);
  await expect(desk.getByText(AVIS)).toHaveCount(0);
  await desk.getByRole('button', { name: "C'est noté" }).click();

  // A live code: the row asks first, in one line, and nothing leaves.
  await expect(issa).toContainText('Code actif');
  await issa.getByRole('button', { name: 'Donner un code' }).click();
  await expect(issa.getByText(AVIS), 'a live code is never replaced on one tap: the row asks first').toBeVisible();
  await expect(desk.getByText(AVIS)).toHaveCount(1);
  const oui = issa.getByRole('button', { name: 'Oui, remplacer' });
  const annuler = issa.getByRole('button', { name: 'Annuler' });
  await expect(oui).toBeEnabled();
  await expect(annuler).toBeEnabled();
  // While he is asked, the question is the only thing on the desk that acts:
  // a mint started elsewhere would be taken for its answer.
  await expect(awa.getByRole('button', { name: 'Donner un code' }), 'the other rows wait for his answer').toBeDisabled();
  await expect(desk.getByRole('button', { name: 'Inscrire', exact: true }), 'and so does the sign-up form').toBeDisabled();
  expect(mints, 'the question sent nothing').toEqual(['rider-awa']);

  // « Annuler »: nothing minted, the row as it was.
  await annuler.click();
  await expect(desk.getByText(AVIS)).toHaveCount(0);
  await expect(desk.getByRole('button', { name: 'Oui, remplacer' })).toHaveCount(0);
  await expect(issa).toContainText('Code actif');
  await expect(issa.getByRole('button', { name: 'Donner un code' })).toBeEnabled();
  await expect(issa.getByRole('button', { name: 'Retirer le code' })).toBeEnabled();
  await expect(desk.locator('.codes-nouveau-code')).toHaveCount(0);

  // Asked again, and this time « Oui, remplacer »: the one mint leaves.
  await issa.getByRole('button', { name: 'Donner un code' }).click();
  await expect(issa.getByText(AVIS)).toBeVisible();
  expect(mints, '« Annuler » minted nothing').toEqual(['rider-awa']);
  tenir = true;
  await issa.getByRole('button', { name: 'Oui, remplacer' }).click();
  await expect.poll(() => mints).toEqual(['rider-awa', 'rider-issa']);
  // While it runs, nothing on the desk can start a second one or call it back.
  await expect(issa.getByRole('button', { name: 'Oui, remplacer', exact: true }), 'the question stays in his row, locked, while its mint runs').toBeDisabled();
  await expect(issa.getByRole('button', { name: 'Annuler', exact: true })).toBeDisabled();
  await expect(desk.locator('button:enabled', { hasText: /^Oui, remplacer$/ })).toHaveCount(0);
  await expect(desk.locator('button:enabled', { hasText: /^Annuler$/ })).toHaveCount(0);
  await expect(desk.locator('button:enabled', { hasText: /^Donner un code$/ })).toHaveCount(0);
  relacher();

  // The next step: the new code, once.
  await expect(desk.locator('.codes-nouveau-code')).toHaveText('SR-ISSA-NOUV-CODE');
  await expect(desk.getByText(AVIS)).toHaveCount(0);
  expect(mints, 'exactly one mint for the replace').toEqual(['rider-awa', 'rider-issa']);
  // The tree survived every tap.
  await expect(page.getByRole('heading', { name: 'Codes coursiers' })).toBeVisible();
});
