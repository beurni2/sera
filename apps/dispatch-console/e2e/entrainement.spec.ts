import { expect, test } from '@playwright/test';

/**
 * ═══ The practice part says so: « Entraînement : rien ne part » ═══
 *
 * The top of this console is practice — a made-up rider, a made-up SOS, a
 * course nobody carries. One section holds every practice piece under one
 * heading, « Entraînement : rien ne part », the drill line with them; the live
 * desks stay outside it, and the board's heading says « (aperçu) ».
 *
 * The real built page, with no logistics base: only the practice part is
 * driven here, and nothing in it reaches a service.
 *
 * The four questions: did the tree survive the tap · are the practice levers
 * present and pressable inside it (« Donner la course », the practice SOS) ·
 * nothing here fires by itself · the next step: the practice SOS lands first
 * in the section, under its heading.
 *
 * ⚠ BOUND: nothing here claims anything about appearance.
 */

test('one section headed « Entraînement : rien ne part » opens the page and holds every practice piece — and no live desk', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Entraînement : rien ne part' }), 'the practice part says so').toHaveCount(1);
  // It opens the page, its heading first.
  await expect(page.locator('xpath=//main/*[1]/*[1]')).toHaveText('Entraînement : rien ne part');
  const entrainement = page.locator('xpath=//main/*[1]');

  // Every practice piece is inside it…
  for (const titre of ['Prêt à assigner', 'Tableau (aperçu)', 'Bureau des exceptions', 'Remise exceptionnelle', 'Suivi des colis']) {
    await expect(entrainement.getByRole('heading', { name: titre, exact: true }), `« ${titre} » is practice`).toHaveCount(1);
  }
  for (const piece of ['.sos-alert', '#queue-body', '.board', '.exceptions-desk', '.break-glass', '.follow-card', 'button.sos-raise', 'button.sos-raise-queued', '.drill-status']) {
    await expect(entrainement.locator(piece), `${piece} sits in the practice part`).toHaveCount(1);
  }
  await expect(entrainement.getByRole('button', { name: 'Donner la course' })).toHaveCount(1);
  await expect(entrainement.locator('.drill-status')).toHaveText('Exercice de réponse SOS : à faire avant le pilote.');

  // …and no live desk is.
  for (const desk of ['.manifeste-desk', '.reprog-desk', '.remise-desk', '.courses-desk', '.flotte-desk', '.codes-desk']) {
    await expect(page.locator(desk), `${desk} is on the page`).toHaveCount(1);
    await expect(entrainement.locator(desk), `${desk} is live, never practice`).toHaveCount(0);
  }

  // The practice SOS lands first in it, right under its heading.
  await entrainement.locator('button.sos-raise').click();
  await expect(page.locator('.sos-alert')).toBeVisible();
  await expect(page.locator('xpath=//main/*[1]/*[2]')).toHaveClass(/sos-alert/);
  // The tree survived the tap.
  await expect(page.getByRole('heading', { name: 'Codes coursiers' })).toBeVisible();
});
