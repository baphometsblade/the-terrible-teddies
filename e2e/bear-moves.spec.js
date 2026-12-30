// A bear's own move, where a player meets it: picked up on the board and pressed
// from the row of battle actions, read in the Collection and the Deck Builder, and
// explained in How to play. The rules themselves are held by the unit tests (src/lib/moves.test.js,
// src/components/GameBoard/GameBoard.moves.test.jsx); this is about what fits.
import AxeBuilder from '@axe-core/playwright';
import { test, expect, bootToMainMenu, SLOW, slowOpener } from './helpers/session.js';
import { artifactPath } from './helpers/artifacts.js';
import { BEAR_MOVES } from '../src/data/bearMoves.js';
import { moveRules } from '../src/lib/moveWords.js';

const expectNoAxeViolations = async (page, label) => {
  await page.waitForTimeout(700); // axe composites colours: let what came in settle
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const summary = violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`).join('\n');
  expect(violations, `axe on ${label}:\n${summary}`).toHaveLength(0);
};

const seed = (page, state) => page.addInitScript((extra) => {
  const raw = localStorage.getItem('terrible-teddies-storage');
  const stored = raw ? JSON.parse(raw) : { state: {}, version: 3 };
  Object.assign(stored.state, extra);
  localStorage.setItem('terrible-teddies-storage', JSON.stringify(stored));
}, state);

// Fluffy McFuckface: two energy, and a move that is always worth pressing (his
// own attack, one energy).
const BEAR = 3;
const MOVE = BEAR_MOVES[BEAR];

const boxOf = async (locator) => {
  const box = await locator.boundingBox();
  return { left: box.x, top: box.y, right: box.x + box.width, bottom: box.y + box.height, width: box.width, height: box.height };
};
const overlap = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;

// Turn two, with the bear played on turn one still standing.
const toTurnTwo = async (page) => {
  await bootToMainMenu(page);
  await seed(page, { currentDeck: [BEAR, BEAR, BEAR, BEAR, BEAR, BEAR], totalBattles: 9 });
  await slowOpener(page);
  await page.reload();
  await page.getByRole('button', { name: 'Battle', exact: true }).click();
  await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
  await page.locator('[data-hand-id]').first().focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-field="player"]')).toHaveCount(1, SLOW);
  await page.getByRole('button', { name: 'End Turn' }).click();
  await expect(page.getByText(/Turn 2/)).toBeVisible(SLOW);
};

const picked = (page) => page.getByRole('button', { name: /^Select Fluffy McFuckface/ }).first();
const move = (page) => page.locator('[data-move-button]');

for (const size of [{ width: 320, height: 568 }, { width: 360, height: 640 }, { width: 390, height: 844 }, { width: 1280, height: 800 }]) {
  test.describe(`at ${size.width}x${size.height}`, () => {
    test.use({ viewport: size });

    test('a picked bear has its move beside the other battle actions, and nothing jumps', async ({ page }, testInfo) => {
      await toTurnTwo(page);
      await expect(move(page)).toHaveCount(0);
      // Not the bear itself: a picked one is lifted off the felt on purpose.
      const before = await boxOf(page.locator('.felt-table'));
      const handBefore = await boxOf(page.locator('[data-hand-id]').first());

      await picked(page).click();
      await expect(move(page)).toBeVisible();
      await expect(move(page)).toHaveAttribute('data-ready', '');
      await expect(move(page)).toContainText(MOVE.name);

      const box = await boxOf(move(page));
      expect(box.height, 'the move button is too short for a finger').toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.right).toBeLessThanOrEqual(size.width);
      expect(box.bottom).toBeLessThanOrEqual(size.height);
      const clipped = await move(page).evaluate((el) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1);
      expect(clipped, 'the words of the move do not fit its button').toBe(false);

      for (const other of await page.locator('[role="group"][aria-label="Battle actions"] button, [data-hand-id], [data-field]').all()) {
        if (await other.evaluate((el) => el.hasAttribute('data-move-button'))) continue;
        if (!await other.isVisible()) continue;
        expect(overlap(box, await boxOf(other)), `the move button covers ${await other.evaluate((el) => el.outerHTML.slice(0, 120))}`).toBe(false);
      }
      const after = await boxOf(page.locator('.felt-table'));
      const handAfter = await boxOf(page.locator('[data-hand-id]').first());
      expect(Math.abs(after.top - before.top) + Math.abs(after.bottom - before.bottom), 'the table moved as the button came').toBeLessThanOrEqual(1);
      expect(Math.abs(handAfter.top - handBefore.top), 'the hand moved as the button came').toBeLessThanOrEqual(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

      await page.screenshot({ path: artifactPath(testInfo, 'bear-moves', `move-button-${size.width}.png`) });
      await expectNoAxeViolations(page, 'the board with a bear picked and its move to press');

      const energy = page.locator('[data-energy]');
      const had = Number((await energy.first().textContent()).split('/')[0]);
      await move(page).click();
      await expect(energy.first()).toHaveText(new RegExp(`^${had - MOVE.cost}/`));
      await expect(page.locator('[role="log"]')).toContainText(MOVE.name);
      // Once a turn: it stays where it was, and says why it will not do it again.
      await expect(move(page)).not.toHaveAttribute('data-ready', '');
      await page.screenshot({ path: artifactPath(testInfo, 'bear-moves', `move-pressed-${size.width}.png`) });
      await expectNoAxeViolations(page, 'the board once the move is used');
    });

    test('its card says the move by name in the Collection and the Deck Builder', async ({ page }, testInfo) => {
      await bootToMainMenu(page);
      await seed(page, { currentDeck: [BEAR, 2, 4, 5, 6, 7], totalBattles: 9 });
      await page.reload();
      await page.getByRole('button', { name: 'Collection', exact: true }).click();
      await page.getByRole('searchbox', { name: 'Search cards' }).fill('Fluffy McFuck');
      await page.getByRole('button', { name: /^View Fluffy/ }).first().click();
      const card = page.getByRole('dialog');
      await expect(card).toBeVisible(SLOW);
      await card.getByText(MOVE.name, { exact: true }).first().scrollIntoViewIfNeeded();
      await expect(card.getByText(MOVE.name, { exact: true }).first()).toBeInViewport();
      await expect(card).toContainText(moveRules(MOVE));
      await expect(card).toContainText(MOVE.line);
      await page.screenshot({ path: artifactPath(testInfo, 'bear-moves', `collection-${size.width}.png`) });
      await expectNoAxeViolations(page, 'a card and its move in the Collection');

      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: /Menu$/ }).first().click();
      await page.getByRole('button', { name: /^Deck/ }).first().click();
      const toggle = page.getByRole('button', { name: /^Move and flavor line for Fluffy McFuckface/ });
      await expect(toggle).toBeAttached(SLOW);
      await toggle.scrollIntoViewIfNeeded();
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      const row = page.locator('[data-deck-panel] [data-move-note]');
      await expect(row).toContainText(MOVE.name);
      await expect(row).toContainText(moveRules(MOVE));
      await page.screenshot({ path: artifactPath(testInfo, 'bear-moves', `deck-${size.width}.png`) });
      await expectNoAxeViolations(page, 'a deck row open on its move');
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    });

    test('How to play has a page for it that fits', async ({ page }, testInfo) => {
      await bootToMainMenu(page);
      await page.getByRole('button', { name: 'How to play' }).click();
      const dialog = page.getByRole('dialog', { name: 'How to play' });
      await expect(dialog).toBeVisible(SLOW);
      const heading = dialog.getByRole('heading', { name: 'Signature Moves' });
      for (let step = 2; step < 12 && !await heading.isVisible(); step += 1) {
        await dialog.getByRole('button', { name: /^Next/ }).click();
        await expect(dialog).toContainText(new RegExp(`Step ${step} of`, 'i'));
      }
      await expect(heading).toBeVisible();
      await page.screenshot({ path: artifactPath(testInfo, 'bear-moves', `how-to-play-${size.width}.png`) });
      await expectNoAxeViolations(page, 'the page of How to play on moves');
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    });
  });
}
