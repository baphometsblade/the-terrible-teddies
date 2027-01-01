import { test, expect, bootToMainMenu, SLOW, slowOpener } from './helpers/session.js';
import { foeLine, slipLine } from '../src/lib/turnSlip.js';

test.beforeEach(async ({ page }) => {
  await bootToMainMenu(page);
});

test('the turn slip is on the board, and a swing says what it will do', async ({ page }) => {
  await page.addInitScript(() => {
    const raw = localStorage.getItem('terrible-teddies-storage');
    const stored = raw ? JSON.parse(raw) : { state: {}, version: 3 };
    stored.state.currentDeck = [1, 2, 3, 4, 5, 6];
    localStorage.setItem('terrible-teddies-storage', JSON.stringify(stored));
  });
  await slowOpener(page); // the bear played has to be there on turn 2 to swing
  await page.reload();
  await page.getByRole('button', { name: 'Battle', exact: true }).click();

  const slip = page.locator('[data-turn-slip]');
  await expect(slip).toBeVisible(SLOW);
  await expect(slip).toContainText('Your round');

  await page.getByRole('button', { name: /^Play / }).first().click();
  await expect(slip).toContainText('played 1');

  const endTurn = page.getByRole('button', { name: 'End Turn' });
  await endTurn.click();
  await expect(page.locator('[role="log"]')).toContainText(/Your round: played/);
  await expect(page.getByText(/Turn 2/)).toBeVisible(SLOW);

  await page.getByRole('button', { name: /^Select .+ to attack$/ }).first().click();
  const preview = page.locator('[data-strike-preview]');
  await expect(preview).toBeVisible();
  await expect(preview).toContainText(/Pick a victim/);
  await expect(preview).toContainText(/dmg|Chuck|trap|creatures|back/i);
});

// The slip is one short line under the felt on a phone, and sits in the 224px
// log column from md up, where it was cut at "dropped...": the half that says
// what fell.
test('every line the turn slip can say is whole beside the table, in the same room', async ({ page }) => {
  const figures = [0, 1, 8, 12, 30];
  const lines = new Set();
  for (const damage of figures) for (const face of figures) for (const healed of figures) {
    for (const [played, kills, holds, traps] of [[0, 0, 0, 0], [1, 1, 0, 0], [10, 3, 0, 0], [0, 0, 3, 2], [2, 1, 1, 0], [0, 0, 1, 1]]) {
      const slip = { played, damage, kills, face, healed, swings: 1, holds, traps };
      lines.add(slipLine(slip)).add(foeLine(slip)).add(foeLine(slip, 'Sir Reginald Fluffington'));
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: 'Battle', exact: true }).click();
  await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
  const { cut, heights } = await page.locator('[data-turn-slip]').evaluate((el, said) => {
    const short = [];
    const tall = new Set();
    for (const line of said) {
      el.textContent = line;
      tall.add(el.getBoundingClientRect().height);
      if (el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight) short.push(line);
    }
    return { cut: short, heights: [...tall] };
  }, [...lines]);
  expect(Math.max(...[...lines].map((line) => line.length))).toBeGreaterThan(75);
  expect(cut, 'cut off beside the table').toEqual([]);
  // Room that came and went with the words would resize the log above them.
  expect(heights, 'the slip changes height with what it says').toHaveLength(1);
});

// The callout is centred on the felt and so is the turn plaque, which stands
// above it: the ability's name was behind "Turn 2 · Your move".
for (const [width, height] of [[390, 844], [360, 740], [1440, 900]]) {
  test(`at ${width}x${height} the ability callout can be read from its first line`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.setViewportSize({ width, height });
    await page.addInitScript(() => {
      const raw = localStorage.getItem('terrible-teddies-storage');
      const stored = raw ? JSON.parse(raw) : { state: {}, version: 3 };
      stored.state.currentDeck = [6, 6, 6, 6, 6, 6]; // Shit-Talk Sally, a Taunt
      stored.state.firstFightSeen = true;
      localStorage.setItem('terrible-teddies-storage', JSON.stringify(stored));
    });
    await slowOpener(page);
    await page.reload();
    await page.getByRole('button', { name: 'Battle', exact: true }).click();
    await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
    // The opening banner takes the same spot, and hides the plaque itself.
    await expect(page.locator('[data-banner]')).toHaveCount(0, SLOW);
    await page.getByRole('button', { name: 'Play Shit-Talk Sally' }).first().click();
    const callout = page.locator('[data-ability-callout]');
    // The word on the card, not the engine's name for it.
    await expect(callout).toContainText('Catcall');
    // Once it has landed: the lines of it the plaque stands on.
    const covered = await page.waitForFunction(() => {
      const panel = document.querySelector('[data-ability-callout]')?.firstElementChild;
      if (!panel || getComputedStyle(panel).opacity !== '1') return null;
      const plaque = document.querySelector('[data-turn-plaque]');
      const p = plaque.getBoundingClientRect();
      const shown = getComputedStyle(plaque).visibility !== 'hidden';
      return {
        lines: [...panel.children].filter((line) => {
          const r = line.getBoundingClientRect();
          return shown && r.left < p.right && r.right > p.left && r.top < p.bottom && r.bottom > p.top;
        }).map((line) => line.textContent),
      };
    }, null, { polling: 'raf' }).then((handle) => handle.jsonValue());
    expect(covered.lines, 'behind the turn plaque').toEqual([]);
    // And the plaque is back once it has been read.
    await expect(callout).toHaveCount(0);
    // The hand closed up under the mouse, which opens the next card's preview: on
    // a phone that is read over the plaque, which waits until it is put down.
    await page.mouse.move(2, 2);
    await expect(page.locator('[data-turn-plaque]')).toBeVisible();
  });
}

test('a Quickie can be sent the turn it sits down', async ({ page }) => {
  await page.addInitScript(() => {
    const raw = localStorage.getItem('terrible-teddies-storage');
    const stored = raw ? JSON.parse(raw) : { state: {}, version: 3 };
    stored.state.currentDeck = [96, 96, 96, 96, 96, 96];
    stored.state.firstFightSeen = true;
    localStorage.setItem('terrible-teddies-storage', JSON.stringify(stored));
  });
  await page.reload();
  await page.getByRole('button', { name: 'Battle', exact: true }).click();
  await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
  await page.getByRole('button', { name: 'Play Quickie Quinn' }).first().click();
  const swing = page.getByRole('button', { name: 'Select Quickie Quinn to attack' });
  await expect(swing).toBeVisible();
  await swing.click();
  await expect(page.locator('[data-strike-preview]')).toContainText('Pick a victim for Quickie Quinn');
});

test('a killing shake does not run when the player asks for less motion', async ({ page }) => {
  await page.getByRole('button', { name: 'Battle', exact: true }).click();
  await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
  const felt = page.locator('.felt-table');
  await felt.evaluate((el) => { el.dataset.shake = 'lg'; });
  await expect.poll(() => felt.evaluate((el) => getComputedStyle(el).animationName)).toBe('none');

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => { document.documentElement.dataset.motion = 'on'; });
  await expect.poll(() => felt.evaluate((el) => getComputedStyle(el).animationName)).toBe('board-shake-lg');
});
