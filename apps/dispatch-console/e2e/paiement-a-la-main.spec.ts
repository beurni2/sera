import { expect, test } from '@playwright/test';

/**
 * ═══ The hand-checked payment card speaks of the check, not of « l'opérateur », DRIVEN in a real browser ═══
 *
 * The card shows a payment the network did not confirm in time, checked by
 * hand. It used to name « l'opérateur » three times — a word that means
 * nothing to the person reading it. It now says what is happening: the
 * payment is checked by hand, and the go-ahead comes from the person who
 * checks payments, never from this screen.
 *
 * The REAL built page. The four questions: did the tree survive the tap · is
 * « Je confirme la remise sur place » present AND pressable AND wired (the
 * ground line appears) · the card fires nothing by itself · the next step is
 * named on the card (the go-ahead is given elsewhere, and that stays said).
 *
 * ⚠ BOUND: nothing here claims anything about appearance.
 */

test('the hand-checked payment card names the check and who gives the go-ahead, before and after the ground tap', async ({ page }) => {
  await page.goto('/');
  const carte = page.locator('section.break-glass');
  await expect(carte.locator('.bg-step.current')).toHaveText('→ Vérification du paiement à la main');
  await expect(carte.locator('.bg-reason')).toContainText("Le réseau n'a pas confirmé à temps. Le paiement est vérifié à la main.");
  await expect(carte.locator('.bg-maker-checker')).toHaveText("L'autorisation est donnée par la personne qui vérifie les paiements, jamais ici.");
  await expect(page.getByText(/opérateur/)).toHaveCount(0);

  const sol = page.getByRole('button', { name: 'Je confirme la remise sur place' });
  await expect(sol).toBeEnabled();
  await sol.click();
  await expect(carte.locator('.bg-ground-done')).toHaveText('Remise vérifiée sur place.');
  // The ground half never advances the check, and the go-ahead is still said to be elsewhere.
  await expect(carte.locator('.bg-step.current')).toHaveText('→ Vérification du paiement à la main');
  await expect(carte.locator('.bg-maker-checker')).toHaveText("L'autorisation est donnée par la personne qui vérifie les paiements, jamais ici.");
  await expect(page.getByText(/opérateur/)).toHaveCount(0);
  await expect(page.locator('h1')).toHaveText('Séra');
});
