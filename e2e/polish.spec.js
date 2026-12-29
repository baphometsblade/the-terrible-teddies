import { test, expect, bootToMainMenu, SLOW } from './helpers/session.js';

// A little past the 400 ms a store ignores a second press for.
const QUIET_MS = 500;

// Writes over the seeded save and reloads. Registered after the boot seed, so
// its fields win (see e2e/meta-screens.spec.js).
const seed = async (page, patch) => {
  await page.addInitScript((p) => {
    const raw = localStorage.getItem('terrible-teddies-storage');
    const stored = raw ? JSON.parse(raw) : { state: {}, version: 5 };
    Object.assign(stored.state, p);
    localStorage.setItem('terrible-teddies-storage', JSON.stringify(stored));
  }, patch);
  await page.reload();
};

test('a new player can sit down and fight from the first tutorial step', async ({ page }) => {
  await bootToMainMenu(page);
  await seed(page, { tutorialCompleted: false, lastLoginDate: new Date().toDateString() });
  const tutorial = page.getByRole('dialog', { name: 'How to play' });
  await expect(tutorial).toBeVisible(SLOW);
  await expect(tutorial.getByText('Step 1 of 9')).toBeVisible();
  await tutorial.getByRole('button', { name: /Sit on Chuck's lap/ }).click();
  await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
  await expect(page.getByRole('dialog', { name: 'How to play' })).toHaveCount(0);
});

test('a coin card back equips, shows on the table, and is still on after a reload', async ({ page }) => {
  await bootToMainMenu(page);
  await page.getByRole('button', { name: 'Wardrobe', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Wardrobe' });
  await dialog.getByRole('button', { name: 'Buy Velvet Rope card back for 400 coins' }).click();
  await expect(dialog.getByRole('button', { name: 'Velvet Rope, wearing' })).toBeVisible();
  await expect(page.getByText("Velvet Rope is what you're wearing.").first()).toBeVisible();
  // The gem confirm every other gem spend uses, over the list, once the quiet
  // window after a buy (StoreTile's REPEAT_BUY_MS) is over.
  await page.waitForTimeout(QUIET_MS);
  await dialog.getByRole('button', { name: 'Buy Firm Hand card back for 30 gems' }).click();
  const confirm = page.getByRole('dialog', { name: 'Buy Firm Hand card back?' });
  await expect(confirm.getByRole('button', { name: 'Buy for 30 gems' })).toBeVisible();
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(confirm).toHaveCount(0);
  await page.keyboard.press('Escape');

  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('terrible-teddies-storage')).state);
  expect(saved.equippedCardBack).toBe('velvet-rope');
  expect(saved.unlockedCosmetics).toContain('velvet-rope');
  expect(saved.unlockedCosmetics).not.toContain('brass-knuckles');

  await page.getByRole('button', { name: 'Battle', exact: true }).click();
  await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
  await expect(page.locator('[data-card-back="velvet-rope"]').first()).toBeVisible();
});

// The list is several phone screens long. A Buy near its foot used to ask, and
// to refuse, at the top of it, out of sight: the button looked dead.
test('on a phone, a look at the foot of the list asks and refuses where the player is', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await bootToMainMenu(page);
  await seed(page, { gems: 60, coins: 100 });
  await page.getByRole('button', { name: 'Wardrobe', exact: true }).click(SLOW);
  const dialog = page.getByRole('dialog', { name: 'Wardrobe' });
  const casino = dialog.getByRole('button', { name: 'Buy The Casino board for 50 gems' });
  await casino.scrollIntoViewIfNeeded();
  await casino.click();
  const confirm = page.getByRole('dialog', { name: 'Buy The Casino board?' });
  await expect(confirm.getByRole('button', { name: 'Buy for 50 gems' })).toBeInViewport({ ratio: 1 });
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(casino).toBeFocused();
  await page.waitForTimeout(QUIET_MS);

  const pit = dialog.getByRole('button', { name: 'Buy Neon Pit board for 1800 coins' });
  await pit.click();
  await expect(page.getByText('Neon Pit is 1,800 coins. You have 100.').first()).toBeInViewport({ ratio: 1 });
});

test('mute, text size and colour-safe rarities persist on this device', async ({ page }) => {
  await bootToMainMenu(page);
  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByRole('switch', { name: 'Mute' }).click();
  await dialog.getByRole('button', { name: 'Larger', exact: true }).click();
  await dialog.getByRole('switch', { name: 'Colour-safe rarities' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-text', 'larger');
  await expect(page.locator('html')).toHaveAttribute('data-cb', 'safe');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('terrible-teddies-storage')).state);
  expect(saved).toMatchObject({ audioMuted: true, textSize: 'larger', colorblindSafe: true });
  await page.keyboard.press('Escape');
});
