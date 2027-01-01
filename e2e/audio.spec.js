import { test, expect, SLOW, bootToMainMenu } from './helpers/session.js';

test('the game still plays when audio files and Web Audio are blocked', async ({ page }) => {
  await page.addInitScript(() => {
    const blocked = () => {
      throw new Error('audio blocked');
    };
    window.AudioContext = blocked;
    window.webkitAudioContext = blocked;
    if (navigator.vibrate) navigator.vibrate = () => false;
  });
  await page.route('**/sounds/**', (route) => route.abort());

  await bootToMainMenu(page);
  await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);

  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(dialog).toBeVisible(SLOW);
  await expect(dialog.getByRole('switch', { name: 'Sound Effects' })).toBeVisible();
  await expect(dialog.getByRole('slider', { name: 'Master volume' })).toBeVisible();
  await expect(dialog.getByRole('slider', { name: 'Effects volume' })).toBeVisible();
  await expect(dialog.getByRole('slider', { name: 'Music volume' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Close settings' }).click();

  await page.getByRole('button', { name: 'Battle', exact: true }).click();
  await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
  await expect(page.getByText(/Turn 1/)).toBeVisible(SLOW);
});
