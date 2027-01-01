import { test, expect, bootToMainMenu, SLOW } from './helpers/session.js';

test('Challenges shows the House Specials shelf', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await bootToMainMenu(page);
  await page.getByRole('button', { name: 'Challenges', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Challenges' });
  await expect(dialog).toBeVisible(SLOW);
  await expect(dialog.locator('[data-house-specials]')).toBeVisible();
  await expect(dialog.getByText('House Specials', { exact: true })).toBeVisible();
  await expect(dialog.getByText('The house counts the fights it dealt.')).toBeVisible();
});

test('a throw-down link opens the dare dialog', async ({ page }) => {
  await bootToMainMenu(page);
  await page.goto('/?throw=abcdef1234');
  await expect(page.getByRole('dialog', { name: 'Throw-down' })).toBeVisible(SLOW);
  await expect(page.getByText('The house could not read that dare. Try again.')).toBeVisible();
});
