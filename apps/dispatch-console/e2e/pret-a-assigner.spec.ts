import { expect, test } from '@playwright/test';

/**
 * ═══ « Prêt à assigner » — the practice course says it is practice, DRIVEN ═══
 *
 * The console's top desk opens on the practice world's one course. Its place
 * and its rider are made-up data, and like every other practice desk
 * (`sandbox-board.ts`, `sandbox-break-glass.ts`, `sandbox-incident.ts`,
 * `sandbox-exceptions.ts`) they carry the « (démo) » mark, so nothing on the
 * founder's screen can pass for a real place or a real rider.
 *
 * The four questions: the tree survives the tap · « Donner la course » is
 * present, pressable and wired · the next step is reached (the honest waiting
 * state). The not-configured build is served; nothing is stubbed.
 *
 * ⚠ BOUND: nothing here claims anything about appearance.
 */

test('the practice course shows its place and its rider marked « (démo) », and « Donner la course » still reaches the waiting state', async ({ page }) => {
  await page.goto('/');

  const card = page.locator('.task-card');
  await expect(card).toHaveCount(1);
  await expect(card.locator('.location-line').nth(0)).toHaveText('Face à la pharmacie du marché (démo)');
  const rider = card.locator('select option[value="rider-issa"]');
  await expect(rider).toHaveText('Issa O. (démo)');

  await card.locator('select').selectOption({ label: 'Issa O. (démo)' });
  await card.locator('button.assign').click();
  await expect(page.locator('#queue-body .status-line')).toHaveText("En attente de l'accord du livreur.");
  await expect(page.locator('.task-card')).toHaveCount(0);
});
