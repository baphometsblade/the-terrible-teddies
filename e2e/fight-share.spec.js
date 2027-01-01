import { test, expect, bootToMainMenu, SLOW } from './helpers/session.js';

test('a conceded house fight offers a share that names no card', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await bootToMainMenu(page);
  await page.getByRole('button', { name: 'Battle', exact: true }).click();
  await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
  await page.getByRole('button', { name: 'Concede', exact: true }).click();
  await page.getByRole('button', { name: 'Concede — counts as a loss' }).click();
  const panel = page.getByRole('dialog', { name: 'Defeat' });
  await expect(panel).toBeVisible(SLOW);
  const share = panel.locator('[data-share-fight]');
  await expect(share).toBeVisible();
  await expect(share).toHaveAccessibleName(/^Share this fight\. Tapped out\. Turn \d+\. 18 plus\.$/);
});
