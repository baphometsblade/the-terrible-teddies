// The pack reveal and the two storefronts, end to end.
//
// Every test here pins something the audit found broken on a phone: a card
// left alone on its own row and cut off at the bottom (320px), the last three
// of a Legendary pack turning below the fold (390px), the guaranteed card
// spent on the first flip, a reveal the player could only watch, and a
// storefront whose unaffordable tiles went dead. None of it depends on what a
// pack happens to pull: the assertions hold for any roll.
import { test, expect, bootToMainMenu, SLOW } from './helpers/session.js';
import { shareLink } from '../src/lib/arrival.js';
import { EARNED_OPENS_PER_DAY } from '../src/lib/packEconomy.js';
import { INSTANT_OPEN_GEMS } from '../src/lib/convenience.js';
import { getTimeUntilReset } from '../src/lib/resetTimer.js';
import {
  OPENS_CAP_TITLE, opensCapRule, opensCapBack, opensCapSkip, opensCapAfter,
} from '../src/lib/packLines.js';

const RANK = ['common', 'uncommon', 'rare', 'epic', 'legendary'];

test.beforeEach(async ({ page }) => {
  await bootToMainMenu(page);
});

// Patch the seeded save (after bootToMainMenu's own seed, which runs first on
// every load) and reload into it.
async function seed(page, patch) {
  await page.addInitScript((p) => {
    const raw = localStorage.getItem('terrible-teddies-storage');
    const stored = raw ? JSON.parse(raw) : { state: {}, version: 3 };
    Object.assign(stored.state, p);
    localStorage.setItem('terrible-teddies-storage', JSON.stringify(stored));
    // Legendary packs no longer guarantee a legendary. The reveal tests that
    // watch the gold card get a scripted pull, which the store consumes once.
    if ((p.legendaryPacks || 0) > 0) {
      window.__TEDDIES_PACK_SCRIPT = [1, 2, 3, 4, 5, 6, 7, 8, 9, 20];
    }
  }, patch);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
}

async function openCardPacks(page) {
  await page.getByRole('button', { name: 'Card Packs', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Card packs' });
  await expect(dialog).toBeVisible(SLOW);
  return dialog;
}

const turnButton = (dialog, n) => dialog.getByRole('button', { name: new RegExp(`^Turn over card ${n}(,|$)`) });

// Taps card n if it is still face down. The idle fallback may turn it first
// (that is its job), so a vanished button is not a failure — just bounded.
async function tap(dialog, n) {
  const button = turnButton(dialog, n);
  if (await button.count()) await button.click({ timeout: 2_000 }).catch(() => {});
}

// The table's rows, as card counts, read from the layout itself.
const tableRows = (page) => page.locator('[data-reveal-table]').evaluate(
  (t) => [...t.children].map((row) => row.querySelectorAll('[data-reveal-card]').length)
);

// Turns every face-down card on the table by tapping it, asserting each one
// is wholly on screen at the moment it turns. Returns their rarities.
async function turnWave(page, dialog, first, last, viewport) {
  const rarities = [];
  for (let n = first; n <= last; n++) {
    await tap(dialog, n);
    const card = page.locator('[data-reveal-card]').nth(n - first);
    await expect(card).toHaveAttribute('data-reveal-card', 'up', SLOW);
    const box = await card.boundingBox();
    expect(box, `card ${n} has no box`).not.toBeNull();
    expect(box.y, `card ${n} turned above the fold`).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height, `card ${n} turned below the fold`).toBeLessThanOrEqual(viewport.height);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
  }
  const captions = await page.locator('[data-reveal-card]').evaluateAll(
    (cards) => cards.map((c) => c.parentElement.querySelector(':scope > .label-caps')?.textContent?.trim())
  );
  rarities.push(...captions);
  return rarities;
}

for (const viewport of [{ width: 320, height: 640 }, { width: 390, height: 844 }]) {
  test.describe(`at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test('a five-card pack deals in balanced rows and every card turns on screen', async ({ page }) => {
      await seed(page, { cardPacks: 1, premiumPacks: 0, legendaryPacks: 0 });
      const dialog = await openCardPacks(page);
      await dialog.getByRole('button', { name: /^Open Pack/ }).click();
      await expect(turnButton(dialog, 1)).toBeVisible(SLOW);

      const rows = await tableRows(page);
      expect(rows.reduce((a, b) => a + b, 0)).toBe(5);
      expect(rows.every((n) => n > 1), `a card was left alone on a row: ${rows.join(' + ')}`).toBe(true);

      const rarities = await turnWave(page, dialog, 1, 5, viewport);
      // The best card turns last: the display order never steps down.
      const ranks = rarities.map((r) => RANK.indexOf(r));
      expect(ranks, rarities.join(', ')).toEqual([...ranks].sort((a, b) => a - b));

      // The way on is on screen when it is over.
      const done = dialog.getByRole('button', { name: 'Done' });
      await expect(done).toBeVisible(SLOW);
      await expect.poll(async () => {
        const b = await done.boundingBox();
        return b && b.y + b.height <= viewport.height;
      }, SLOW).toBe(true);
    });

    test('a Legendary pack deals two waves of five and turns the legendary last', async ({ page }) => {
      await seed(page, { cardPacks: 0, premiumPacks: 0, legendaryPacks: 1 });
      const dialog = await openCardPacks(page);
      await dialog.getByRole('button', { name: /^Open Legendary Pack/ }).click();
      await expect(turnButton(dialog, 1)).toBeVisible(SLOW);

      expect(await tableRows(page)).toEqual([3, 2]);
      const first = await turnWave(page, dialog, 1, 5, viewport);

      const next = dialog.getByRole('button', { name: 'Next 5' });
      await expect(next).toBeVisible(SLOW);
      await next.click();
      await expect(turnButton(dialog, 6)).toBeVisible(SLOW);
      expect(await tableRows(page)).toEqual([3, 2]);
      const second = await turnWave(page, dialog, 6, 10, viewport);

      const all = [...first, ...second];
      expect(all).toHaveLength(10);
      expect(all[9]).toBe('legendary');
      const ranks = all.map((r) => RANK.indexOf(r));
      expect(ranks, all.join(', ')).toEqual([...ranks].sort((a, b) => a - b));
    });
  });
}

test('a face-down card turns on a key, and focus walks on to the next', async ({ page }) => {
  await seed(page, { cardPacks: 1, premiumPacks: 0, legendaryPacks: 0 });
  const dialog = await openCardPacks(page);
  await dialog.getByRole('button', { name: /^Open Pack/ }).click();
  const first = turnButton(dialog, 1);
  await expect(first).toBeFocused(SLOW);

  // Nothing about a card is in the DOM before it turns: no art, no name.
  const down = page.locator('[data-reveal-card="down"]');
  await expect(down).toHaveCount(5);
  await expect(down.locator('img')).toHaveCount(0);
  await expect(down.locator('[title]')).toHaveCount(0);

  await page.keyboard.press('Enter');
  await expect(page.locator('[data-reveal-card]').first()).toHaveAttribute('data-reveal-card', 'up');
  await expect(turnButton(dialog, 2)).toBeFocused(SLOW);
  await page.keyboard.press(' ');
  await expect(page.locator('[data-reveal-card]').nth(1)).toHaveAttribute('data-reveal-card', 'up');
});

// The idle fallback turns a card every 900ms. It used to pull focus back to
// the next face-down card whenever focus was anywhere on the table, so a
// keyboard player could only reach Reveal all by out-typing the timer.
test('the idle fallback leaves focus where the player put it', async ({ page }) => {
  await seed(page, { cardPacks: 1, premiumPacks: 0, legendaryPacks: 0 });
  const dialog = await openCardPacks(page);
  await dialog.getByRole('button', { name: /^Open Pack/ }).click();
  await expect(turnButton(dialog, 1)).toBeFocused(SLOW);

  const revealAll = dialog.getByRole('button', { name: 'Reveal all' });
  const isFocused = () => revealAll.evaluate((el) => el === document.activeElement);
  for (let k = 0; k < 8 && !(await isFocused()); k++) await page.keyboard.press('Tab');
  await expect(revealAll).toBeFocused();

  // Long enough for the idle fallback to turn cards meanwhile...
  const up = page.locator('[data-reveal-card="up"]');
  const before = await up.count();
  await expect.poll(() => up.count(), SLOW).toBeGreaterThan(before);
  await page.waitForTimeout(1_000);
  // ...without taking Reveal all away.
  await expect(revealAll).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-reveal-card="down"]')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Done' })).toBeFocused(SLOW);
});

test('Reveal all turns the rest at once, and both waves can be looked at after', async ({ page }) => {
  await seed(page, { cardPacks: 0, premiumPacks: 0, legendaryPacks: 1 });
  const dialog = await openCardPacks(page);
  await dialog.getByRole('button', { name: /^Open Legendary Pack/ }).click();
  await expect(turnButton(dialog, 1)).toBeVisible(SLOW);

  await dialog.getByRole('button', { name: 'Reveal all' }).click();
  await expect(dialog.getByRole('button', { name: 'Done' })).toBeVisible(SLOW);
  await expect(page.locator('[data-reveal-card="down"]')).toHaveCount(0);
  await expect(page.locator('[data-reveal-card="up"]')).toHaveCount(5);
  const captions = await page.locator('[data-reveal-card]').evaluateAll(
    (cards) => cards.map((c) => c.parentElement.querySelector(':scope > .label-caps')?.textContent?.trim())
  );
  expect(captions[captions.length - 1]).toBe('legendary');

  const firstFive = dialog.getByRole('button', { name: 'Cards 1–5' });
  await firstFive.click();
  await expect(firstFive).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-reveal-card="up"]')).toHaveCount(5);
});

// The flavor line of the card turned last sits under the table: the card's
// joke, in the Collection's own style, where the card is met. What a card says
// is read from the live table by the id the caption carries, so a rewrite of
// the copy cannot make these vacuous, and whatever the pack rolls they hold.
// The line takes room under the table, so the controls are checked where the
// smallest phones put them: at 320x568 Reveal all stays on screen.
const cardById = (page, id) => page.evaluate(async (cardId) => {
  const { ALL_CARDS } = await import('/src/stores/gameStore.js');
  const wanted = /^\d+$/.test(String(cardId)) ? Number(cardId) : cardId;
  const { name, description, rarity } = ALL_CARDS.find((c) => c.id === wanted);
  return { name, description, rarity };
}, id);
const flavorLine = (page) => page.locator('[data-reveal-flavor] p');

for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }]) {
  test.describe(`the flavor line under the table at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test('shows the turned card\'s line as the data has it, between the table and the way on', async ({ page }) => {
      await seed(page, { cardPacks: 1, premiumPacks: 0, legendaryPacks: 0 });
      const dialog = await openCardPacks(page);
      await dialog.getByRole('button', { name: /^Open Pack/ }).click();
      await expect(dialog.getByRole('button', { name: 'Reveal all' })).toBeVisible(SLOW);
      // The table in its two rows (it is one until the field has been measured).
      await expect.poll(async () => (await tableRows(page)).length, SLOW).toBe(2);

      // Dealt, nothing turned yet: the room for the line is already held, and
      // Reveal all is on screen even on the shortest phone. Counted now rather
      // than polled for: polled, it would pass once the idle fallback turned a
      // card, whether or not the room was held before.
      expect(await page.locator('[data-reveal-flavor]').count(), 'the line\'s room is not held from the deal').toBe(1);
      const revealAll = await dialog.getByRole('button', { name: 'Reveal all' }).boundingBox();
      expect(revealAll.y + revealAll.height, 'Reveal all is below the fold').toBeLessThanOrEqual(viewport.height);

      await tap(dialog, 1);
      await expect(flavorLine(page)).toBeVisible(SLOW);
      const id = await flavorLine(page).getAttribute('data-flavor-of');
      const card = await cardById(page, id);
      await expect(flavorLine(page)).toHaveText(card.description);
      // It is a card that is face up on the table.
      await expect(page.locator('[data-reveal-card="up"]').filter({ hasText: card.name }), `${card.name} is not face up`).not.toHaveCount(0, SLOW);

      // Under the table, above the way on, inside the dialog.
      const line = await flavorLine(page).boundingBox();
      const table = await page.locator('[data-reveal-table]').boundingBox();
      const actions = await dialog.getByRole('button', { name: /^(Reveal all|Done)$/ }).first().boundingBox();
      expect(line.y, 'the line starts above the end of the table').toBeGreaterThanOrEqual(table.y + table.height - 1);
      expect(line.y + line.height, 'the line runs into the buttons').toBeLessThanOrEqual(actions.y + 1);
      expect(line.x).toBeGreaterThanOrEqual(0);
      expect(line.x + line.width).toBeLessThanOrEqual(viewport.width);

      // However long the line: the longest of all the cards, put in the
      // caption, still leaves the way on on screen (the room holds two lines
      // and a long one grows it by a third, which the shortest phone must
      // absorb). Layout only, so the text is swapped in place.
      if (viewport.height <= 620) {
        const way = dialog.getByRole('button', { name: /^(Reveal all|Done)$/ }).first();
        const longestBottom = await page.evaluate(async () => {
          const { ALL_CARDS } = await import('/src/stores/gameStore.js');
          const longest = [...ALL_CARDS].sort((a, b) => b.description.length - a.description.length)[0].description;
          document.querySelector('[data-reveal-flavor] p').textContent = longest;
          const dlg = document.querySelector('[role="dialog"][aria-label="Card packs"]');
          const button = [...dlg.querySelectorAll('button')].find((b) => /^(Reveal all|Done)$/.test(b.textContent.trim()));
          return button.getBoundingClientRect().bottom;
        });
        expect(longestBottom, 'the longest line pushes the way on off the screen').toBeLessThanOrEqual(viewport.height);
        await expect(way).toBeVisible();
      }
    });

    test('ends on the best card\'s line, with the way on in reach', async ({ page }) => {
      await seed(page, { cardPacks: 1, premiumPacks: 0, legendaryPacks: 0 });
      const dialog = await openCardPacks(page);
      await dialog.getByRole('button', { name: /^Open Pack/ }).click();
      await expect(dialog.getByRole('button', { name: 'Reveal all' })).toBeVisible(SLOW);
      await dialog.getByRole('button', { name: 'Reveal all' }).click();
      const done = dialog.getByRole('button', { name: 'Done' });
      await expect(done).toBeVisible(SLOW);

      // The best card is the one the table turned last: the display order
      // never steps down in rarity, so the line is the rarest card's.
      const id = await flavorLine(page).getAttribute('data-flavor-of');
      const card = await cardById(page, id);
      await expect(flavorLine(page)).toHaveText(card.description);
      const captions = await page.locator('[data-reveal-card]').evaluateAll(
        (cards) => cards.map((c) => c.parentElement.querySelector(':scope > .label-caps')?.textContent?.trim())
      );
      const best = captions.reduce((top, r) => (RANK.indexOf(r) > RANK.indexOf(top) ? r : top), captions[0]);
      expect(card.rarity, 'the line is not the best card\'s').toBe(best);

      await expect.poll(async () => {
        const b = await done.boundingBox();
        return b && b.y + b.height <= viewport.height;
      }, SLOW).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth), 'the page scrolls sideways').toBeLessThanOrEqual(viewport.width);
    });
  });
}

// A ten-card pack is two waves; put back on the table, each shows the line of
// its own best card.
test('the line follows the wave put back on the table', async ({ page }) => {
  await seed(page, { cardPacks: 0, premiumPacks: 0, legendaryPacks: 1 });
  const dialog = await openCardPacks(page);
  await dialog.getByRole('button', { name: /^Open Legendary Pack/ }).click();
  await expect(dialog.getByRole('button', { name: 'Reveal all' })).toBeVisible(SLOW);
  await dialog.getByRole('button', { name: 'Reveal all' }).click();
  await expect(dialog.getByRole('button', { name: 'Done' })).toBeVisible(SLOW);

  // Everything turned at once: the pack's best, the legendary, is the line.
  const last = await cardById(page, await flavorLine(page).getAttribute('data-flavor-of'));
  expect(last.rarity).toBe('legendary');
  await expect(flavorLine(page)).toHaveText(last.description);

  await dialog.getByRole('button', { name: 'Cards 1–5' }).click();
  await expect(flavorLine(page)).not.toHaveText(last.description);
  const first = await cardById(page, await flavorLine(page).getAttribute('data-flavor-of'));
  await expect(flavorLine(page)).toHaveText(first.description);
  // The table changes waves a moment after the line does (its exit plays first).
  await expect(page.locator('[data-reveal-card="up"]').filter({ hasText: first.name }), `${first.name} is not on the table`).not.toHaveCount(0, SLOW);

  await dialog.getByRole('button', { name: 'Cards 6–10' }).click();
  await expect(flavorLine(page)).toHaveText(last.description);
});

// With Animations off the cards are face up at once, and so is the line.
test('with Animations off the line is there with the cards', async ({ page }) => {
  await seed(page, { cardPacks: 1, premiumPacks: 0, legendaryPacks: 0, animationsEnabled: false });
  const dialog = await openCardPacks(page);
  await dialog.getByRole('button', { name: /^Open Pack/ }).click();
  await expect(dialog.getByRole('button', { name: 'Done' })).toBeFocused({ timeout: 1_500 });
  const card = await cardById(page, await flavorLine(page).getAttribute('data-flavor-of'));
  await expect(flavorLine(page)).toHaveText(card.description);
  // Nothing moves it in: no fade, no transform.
  expect(await flavorLine(page).evaluate((p) => getComputedStyle(p).animationName)).toBe('none');
});

// The open button counts the tier it opens, not every tier ("Open Legendary
// Pack (3)" over one legendary and two others), and the way on after a reveal
// names the pack it opens next: "Open Another" did not say it was a Premium.
test('the open buttons name the pack they open and count only its tier', async ({ page }) => {
  await seed(page, { cardPacks: 0, premiumPacks: 2, legendaryPacks: 1 });
  const dialog = await openCardPacks(page);
  await dialog.getByRole('button', { name: 'Open Legendary Pack', exact: true }).click();
  await expect(turnButton(dialog, 1)).toBeVisible(SLOW);
  await dialog.getByRole('button', { name: 'Reveal all' }).click();
  await expect(dialog.getByRole('button', { name: 'Done' })).toBeVisible(SLOW);
  const next = dialog.getByRole('button', { name: 'Open Premium Pack (2)', exact: true });
  await expect(next).toBeVisible();
  await next.click();
  await expect(turnButton(dialog, 1)).toBeVisible(SLOW);
  await dialog.getByRole('button', { name: 'Reveal all' }).click();
  await expect(dialog.getByRole('button', { name: 'Open Premium Pack', exact: true })).toBeVisible(SLOW);
});

test('an epic or legendary holds a beat before it turns', async ({ page }) => {
  await seed(page, { cardPacks: 0, premiumPacks: 0, legendaryPacks: 1 });
  const dialog = await openCardPacks(page);
  await dialog.getByRole('button', { name: /^Open Legendary Pack/ }).click();
  await expect(turnButton(dialog, 1)).toBeVisible(SLOW);
  await turnWave(page, dialog, 1, 5, page.viewportSize());
  await dialog.getByRole('button', { name: 'Next 5' }).click();
  await expect(turnButton(dialog, 6)).toBeVisible(SLOW);
  for (let n = 6; n <= 9; n++) await tap(dialog, n);
  // Card 9 may be an epic in its own beat: let it land first.
  await expect(page.locator('[data-reveal-card="down"]')).toHaveCount(1, SLOW);

  // The legendary, named by its light for a screen reader.
  const legend = dialog.getByRole('button', { name: 'Turn over card 10, glowing gold' });
  await expect(legend).toBeVisible(SLOW);
  await legend.click();
  // Held: still face down, its light charged, its control spent.
  await expect(page.locator('[data-tease="legendary"]')).toHaveAttribute('data-charged', '');
  await expect(legend).toHaveAttribute('aria-disabled', 'true');
  await expect(page.locator('[data-reveal-card]').last()).toHaveAttribute('data-reveal-card', 'down');
  // ...and then it turns.
  await expect(page.locator('[data-reveal-card]').last()).toHaveAttribute('data-reveal-card', 'up', SLOW);
});

test('with Animations off a pack opens straight to its cards, and nothing pulses', async ({ page }) => {
  await seed(page, { cardPacks: 0, premiumPacks: 0, legendaryPacks: 1, animationsEnabled: false });
  const dialog = await openCardPacks(page);
  await dialog.getByRole('button', { name: /^Open Legendary Pack/ }).click();
  // No tear, no deal, no turning: the next thing to do is already focused.
  await expect(dialog.getByRole('button', { name: 'Done' })).toBeFocused({ timeout: 1_500 });
  await expect(page.locator('[data-reveal-card="up"]')).toHaveCount(5);
  await expect(page.locator('button[data-turn]')).toHaveCount(0);
  await expect(page.locator('.reveal-tease')).toHaveCount(0);
});

// Emulated through contextOptions on purpose: `use.reducedMotion` (which
// playwright.config.js sets) is not a Playwright Test option, so it does not
// reach the browser — matchMedia reports no preference unless it is passed
// as a context option, as here.
test.describe('with motion allowed', () => {
  test.use({ contextOptions: { reducedMotion: 'no-preference' } });

  test('a face-down rare-or-better breathes in its tier light', async ({ page }) => {
    await seed(page, { cardPacks: 0, premiumPacks: 0, legendaryPacks: 1 });
    const dialog = await openCardPacks(page);
    await dialog.getByRole('button', { name: /^Open Legendary Pack/ }).click();
    await expect(turnButton(dialog, 1)).toBeVisible(SLOW);
    for (let n = 1; n <= 5; n++) await tap(dialog, n);
    await dialog.getByRole('button', { name: 'Next 5' }).click();
    const light = page.locator('[data-tease="legendary"]');
    await expect(light).toHaveCount(1, SLOW);
    expect(await light.evaluate((el) => getComputedStyle(el).animationName)).toBe('reveal-tease');
  });
});

test.describe('with reduced motion', () => {
  test.use({ contextOptions: { reducedMotion: 'reduce' } });

  test('the tier light holds still', async ({ page }) => {
    expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
    await seed(page, { cardPacks: 0, premiumPacks: 0, legendaryPacks: 1 });
    const dialog = await openCardPacks(page);
    await dialog.getByRole('button', { name: /^Open Legendary Pack/ }).click();
    await expect(turnButton(dialog, 1)).toBeVisible(SLOW);
    for (let n = 1; n <= 5; n++) await tap(dialog, n);
    await dialog.getByRole('button', { name: 'Next 5' }).click();
    const light = page.locator('[data-tease="legendary"]');
    await expect(light).toHaveCount(1, SLOW);
    expect(await light.evaluate((el) => getComputedStyle(el).animationName)).toBe('none');
    // Still lit, just not breathing.
    expect(Number(await light.evaluate((el) => getComputedStyle(el).opacity))).toBeGreaterThan(0);
  });
});

test("the pull's art is fetched before the first card turns, and faces load eagerly", async ({ page }) => {
  const requested = new Set();
  page.on('request', (r) => {
    const m = r.url().match(/\/cards\/thumbs\/([A-Za-z0-9-]+)\.(?:webp|avif)/);
    if (m) requested.add(m[1]);
  });
  await seed(page, { cardPacks: 0, premiumPacks: 0, legendaryPacks: 1 });
  const dialog = await openCardPacks(page);
  await dialog.getByRole('button', { name: /^Open Legendary Pack/ }).click();
  await expect(turnButton(dialog, 1)).toBeVisible(SLOW);
  const beforeFirstTurn = new Set(requested);
  await expect(page.locator('[data-reveal-card="up"]')).toHaveCount(0);

  await dialog.getByRole('button', { name: 'Reveal all' }).click();
  await expect(dialog.getByRole('button', { name: 'Done' })).toBeVisible(SLOW);
  // A plate that is not on disk yet falls back to the emoji, so a card in
  // the wave may have no img. Every img that did render was eager, and its
  // thumb was asked for before the first card turned.
  const faces = async () => page.locator('[data-reveal-card]').evaluateAll(
    (cards) => cards.map((card) => {
      const img = card.querySelector('img');
      return img ? { src: img.getAttribute('src'), loading: img.getAttribute('loading') } : null;
    })
  );
  // A card whose plate is not in the repo yet falls back off the <img>
  // (emoji, or a drawn stand-in). The photos that did load were still
  // asked for before the first turn, numeric ids and expansion slugs alike.
  const shown = [...await faces()];
  await dialog.getByRole('button', { name: 'Cards 1–5' }).click();
  shown.push(...await faces());
  expect(shown.filter(Boolean).length).toBeGreaterThan(0);
  for (const face of shown) {
    if (!face) continue;
    expect(face.loading).toBe('eager');
    const id = face.src.match(/\/cards\/thumbs\/([A-Za-z0-9-]+)\.webp/)?.[1];
    expect(id, `face art ${face.src} is not a thumb`).toBeTruthy();
    expect(beforeFirstTurn.has(id), `card ${id}'s art was not fetched before the first turn`).toBe(true);
  }
});

test('an unaffordable Card Packs tile stays live, says the gap, and answers with a toast', async ({ page }) => {
  await seed(page, { coins: 50, gems: 0, cardPacks: 0, premiumPacks: 0, legendaryPacks: 0 });
  const dialog = await openCardPacks(page);
  const tile = dialog.getByRole('button', { name: 'Buy Card Pack for 200 coins' });
  await expect(tile).toBeEnabled();
  await expect(tile).toContainText(/Need 150( more)?/);
  await tile.click();
  await expect(page.getByText('Not enough coins').first()).toBeVisible(SLOW);
});

test("the Shop's odds open in their own dialog, and Escape closes only that", async ({ page }) => {
  await page.getByRole('button', { name: 'Shop', exact: true }).click();
  const shop = page.getByRole('dialog', { name: 'Shop' });
  await expect(shop).toBeVisible(SLOW);
  const viewOdds = shop.getByRole('button', { name: 'View odds' });
  await viewOdds.click();
  const odds = page.getByRole('dialog', { name: 'Pack odds' });
  await expect(odds).toBeVisible(SLOW);
  for (const tier of ['Card Pack', 'Premium Pack', 'Legendary Pack']) {
    await expect(odds.getByRole('region', { name: tier })).toBeVisible();
  }
  await expect(odds.getByRole('region', { name: 'Premium Pack' })).toContainText('Every card');
  await expect(odds).toContainText('same odds');
  await page.keyboard.press('Escape');
  await expect(odds).toHaveCount(0);
  await expect(shop).toBeVisible();
  await expect(viewOdds).toBeFocused();
});

// At a zero balance every tile shows its widest shortfall ("Need 1,600
// more"). It used to run out of the tile: past the padding and under the
// rounded edge at 320 in the Shop, out of the 3-across and 4-across tiles at
// 640. The Large Coin Bag's coins spilled under the tile's edge on phones.
async function spills(dialog) {
  return dialog.evaluate((d) => {
    const out = [];
    for (const tile of d.querySelectorAll('button[aria-label^="Buy "]')) {
      const name = tile.getAttribute('aria-label');
      const t = tile.getBoundingClientRect();
      const cs = getComputedStyle(tile);
      const inner = [t.left + parseFloat(cs.paddingLeft), t.right - parseFloat(cs.paddingRight)];
      const edge = [t.left + tile.clientLeft, t.left + tile.clientLeft + tile.clientWidth];
      const pill = tile.querySelector('[data-price-pill]');
      if (!pill) { out.push(`${name}: no price pill`); continue; }
      const p = pill.getBoundingClientRect();
      if (p.left < inner[0] - 0.5 || p.right > inner[1] + 0.5) {
        out.push(`${name}: "${pill.textContent}" spans ${Math.round(p.left)}-${Math.round(p.right)}, tile content ${Math.round(inner[0])}-${Math.round(inner[1])}`);
      }
      for (const el of tile.querySelectorAll('[data-tile-art] *')) {
        const r = el.getBoundingClientRect();
        if (r.width && (r.left < edge[0] - 0.5 || r.right > edge[1] + 0.5)) {
          out.push(`${name}: art spans ${Math.round(r.left)}-${Math.round(r.right)}, tile ${Math.round(edge[0])}-${Math.round(edge[1])}`);
          break;
        }
      }
    }
    return out;
  });
}

for (const viewport of [{ width: 320, height: 640 }, { width: 640, height: 800 }, { width: 768, height: 1024 }]) {
  test(`at ${viewport.width}px every store tile holds its price and its art`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await seed(page, { coins: 0, gems: 0, cardPacks: 0, premiumPacks: 0, legendaryPacks: 0 });
    // The seven tiles SHOP_ITEMS sells (the Shop's "Buy Gems" tab is not one).
    const tiles = 'button[aria-label^="Buy "]';
    const packs = await openCardPacks(page);
    await expect(packs.locator(tiles)).toHaveCount(7);
    expect(await spills(packs), 'Card Packs').toEqual([]);
    await packs.getByRole('button', { name: 'Close card packs' }).click();

    await page.getByRole('button', { name: 'Shop', exact: true }).click();
    const shop = page.getByRole('dialog', { name: 'Shop' });
    await expect(shop.locator(tiles)).toHaveCount(7, SLOW);
    expect(await spills(shop), 'Shop').toEqual([]);
    // And "View odds" keeps to one line beside its heading: at 320 it broke
    // in two. Counted from its words' line boxes, not its height: the button
    // is a 44px target now, far taller than its one line of text.
    const lines = await shop.getByRole('button', { name: 'View odds' }).evaluate((b) => {
      const range = document.createRange();
      range.selectNodeContents(b);
      // Midpoints within a few pixels are one line: the icon sits a pixel
      // off the words, and rounding those apart is not the label wrapping.
      const mids = [...range.getClientRects()].filter((r) => r.width > 0)
        .map((r) => r.top + r.height / 2)
        .sort((a, b) => a - b);
      let lines = 0;
      let last = -Infinity;
      for (const y of mids) {
        if (y - last > 4) lines += 1;
        last = y;
      }
      return lines;
    });
    expect(lines).toBe(1);
  });
}

// The finished pull can be shown to someone who has not passed the door.
// The sheet gets a rarity tally and the public site. The card's name does not.
test('shares a finished pull as a tally and the front door', async ({ page }) => {
  await seed(page, { cardPacks: 1, premiumPacks: 0, legendaryPacks: 0, animationsEnabled: false });
  await page.evaluate(() => {
    window.__shared = null;
    navigator.share = (data) => {
      window.__shared = data;
      return Promise.resolve();
    };
    navigator.canShare = () => false;
  });
  const dialog = await openCardPacks(page);
  await dialog.getByRole('button', { name: /^Open Pack/ }).click();
  const share = dialog.getByRole('button', { name: /Share this pull/ });
  await expect(share).toBeVisible(SLOW);
  const shown = (await dialog.locator('[data-flavor-name]').innerText()).trim();
  await share.click();
  await expect.poll(() => page.evaluate(() => window.__shared && window.__shared.url)).toBe(shareLink('pull'));
  const payload = await page.evaluate(() => window.__shared);
  expect(payload.text).toMatch(/18\+/);
  expect(payload.text).not.toContain(shown);
  expect(payload.title).toBe('Terrible Teddies');
  await expect(dialog.getByRole('status').filter({ hasText: 'They meet the door first' })).toBeVisible();
});

// Ten free opens a local day. Past them the Open button stayed and a press
// tore the pack and put it back, with nothing said but to a screen reader.
// The clock is fixed so the countdown is known; the day stamps are written
// from the same moment, so Daily Rewards cannot open over the table.
test.describe("the day's open limit", () => {
  const NIGHT = new Date(2026, 11, 8, 21, 0);
  const DAY = NIGHT.toDateString();
  const resetIn = getTimeUntilReset(false, NIGHT);

  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime(NIGHT);
  });

  test('at the limit the table says so, and when opens come back, on a narrow phone', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await seed(page, {
      cardPacks: 2, premiumPacks: 0, legendaryPacks: 0,
      earnedOpensToday: EARNED_OPENS_PER_DAY, earnedOpensDay: DAY, lastLoginDate: DAY,
    });
    const dialog = await openCardPacks(page);
    await expect(dialog.getByRole('button', { name: /^Open Pack/ })).toHaveCount(0);
    const panel = dialog.locator('[data-opens-cap]');
    await expect(panel.getByRole('heading', { name: OPENS_CAP_TITLE })).toBeVisible(SLOW);
    await expect(panel).toContainText(opensCapRule());
    await expect(panel).toContainText(opensCapBack(resetIn));
    await expect(panel).toContainText(opensCapSkip(INSTANT_OPEN_GEMS));
    await expect(panel.getByRole('button')).toHaveCount(0);
    const box = await panel.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(320);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test("the day's last open ends on the limit, not on Open Another", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await seed(page, {
      cardPacks: 2, premiumPacks: 0, legendaryPacks: 0, animationsEnabled: false,
      earnedOpensToday: EARNED_OPENS_PER_DAY - 1, earnedOpensDay: DAY, lastLoginDate: DAY,
    });
    const dialog = await openCardPacks(page);
    await dialog.getByRole('button', { name: /^Open Pack/ }).click();
    const done = dialog.getByRole('button', { name: 'Done' });
    await expect(done).toBeFocused({ timeout: 1_500 });
    await expect(dialog.getByRole('button', { name: /^Open Pack/ })).toHaveCount(0);
    const line = dialog.locator('[data-opens-cap-line]');
    await expect(line).toHaveText(opensCapAfter(resetIn));
    // Done and the line both in view.
    await expect.poll(async () => {
      const [d, l] = await Promise.all([done.boundingBox(), line.boundingBox()]);
      return d.y + d.height <= 640 && l.y + l.height <= 640;
    }).toBe(true);
    await done.click();
    const again = await openCardPacks(page);
    await expect(again.locator('[data-opens-cap]')).toBeVisible(SLOW);
  });
});
