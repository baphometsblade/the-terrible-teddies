// The two card screens — the Collection and the Deck Builder — at the sizes
// people use them: phones, where the cover sheet used to push every card below
// the fold and the deck sat under a nested scroller, and desktops, where both
// grids drew thumbnails.
import AxeBuilder from '@axe-core/playwright';
import { test, expect, bootToMainMenu, SLOW } from './helpers/session.js';
// The rules tables the detail view reads, so these tests expect what the
// tables say rather than restating it (both modules are dependency-free).
import { abilityLabel, abilityRules } from '../src/lib/abilities.js';
import { effectRules } from '../src/lib/effects.js';
import { NAUGHTY_LIST_SEASON } from '../src/data/naughtyList.js';

// Seeds the store for the next reload, after the shared boot's own seed (init
// scripts run in registration order), then reloads to the main menu.
async function reseed(page, patch) {
  await page.addInitScript((p) => {
    const raw = localStorage.getItem('terrible-teddies-storage');
    const stored = raw ? JSON.parse(raw) : { state: {}, version: 3 };
    Object.assign(stored.state, p);
    localStorage.setItem('terrible-teddies-storage', JSON.stringify(stored));
  }, patch);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
}

async function openCollection(page) {
  await page.getByRole('button', { name: 'Collection', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Card Collection' })).toBeVisible(SLOW);
  // The tiles stagger in; measure them where they come to rest.
  await expect(page.getByRole('button', { name: /^View / }).first()).toBeVisible(SLOW);
}

const ids = (n) => Array.from({ length: n }, (_, i) => i + 1);

test.beforeEach(async ({ page }) => {
  await bootToMainMenu(page);
});

for (const viewport of [{ width: 320, height: 640 }, { width: 390, height: 844 }]) {
  test.describe(`collection on a ${viewport.width}x${viewport.height} phone`, () => {
    test.use({ viewport });

    test('lets a phone search the album by name', async ({ page }) => {
      await openCollection(page);
      const search = page.getByRole('searchbox', { name: 'Search cards' });
      await expect(search).toBeVisible();
      const box = await search.boundingBox();
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
      await search.fill('Shitstarter');
      await expect(page.getByRole('button', { name: 'View Shitstarter Ted' })).toBeVisible();
      await expect(page.getByRole('button', { name: /^View / })).toHaveCount(1);
    });

    test('opens on at least one full row of cards', async ({ page }) => {
      await openCollection(page);
      const tiles = page.getByRole('button', { name: /^View / });
      const first = await tiles.first().boundingBox();
      // A full row: the first row's cards end above the bottom of the screen.
      // The tally, the tiers and three rows of filters used to take the whole
      // of a 320x640 screen, so the album opened on no card at all.
      expect(first.y + first.height, 'first row of cards ends below the fold').toBeLessThanOrEqual(viewport.height);
    });

    test('opens on at least one full row of cards at the larger text size', async ({ page }) => {
      await reseed(page, { textSize: 'larger' });
      await openCollection(page);
      await expect(page.locator('html')).toHaveCSS('font-size', '18px');
      const row = await page.getByRole('button', { name: /^View / }).evaluateAll((tiles) => {
        const first = tiles[0].getBoundingClientRect();
        return tiles
          .map((el) => el.getBoundingClientRect())
          .filter((box) => Math.abs(box.top - first.top) < 2)
          .map((box) => box.bottom);
      });
      expect(row.length, 'the first row is a single card').toBeGreaterThan(1);
      expect(Math.max(...row), 'first row of cards ends below the fold at larger text').toBeLessThanOrEqual(viewport.height);
    });

    test('shows every filter chip whole once the row is scrolled, and says that it scrolls', async ({ page }) => {
      await openCollection(page);
      const strip = page.locator('[data-collection-filters]');
      const row = strip.locator('[data-filter-row]');
      const keys = row.getByRole('button');
      const count = await keys.count();
      expect(count).toBe(2 + 4 + 6); // Show, Type, Rarity
      const clipped = await row.evaluate((el) => {
        const s = el.getBoundingClientRect();
        return [...el.querySelectorAll('button')].filter((button) => {
          const r = button.getBoundingClientRect();
          return r.width < 44 || r.height < 44 || r.left < s.left - 1 || r.right > s.right + 1;
        }).map((button) => button.textContent.trim());
      });
      if (clipped.length) await expect(strip.getByRole('button', { name: 'More filters' })).toBeVisible();
      // A chip or a group label cut by the row's right edge (the "TYPE"
      // sliver beside More filters) fades out before the edge on a phone.
      if (clipped.length && viewport.width < 640) {
        const mask = await row.evaluate((el) => getComputedStyle(el).maskImage || getComputedStyle(el).webkitMaskImage);
        expect(mask, 'the cut edge of the filter row does not fade').toContain('gradient');
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, 'the filters push the page sideways').toBeLessThanOrEqual(1);

      // Tab from the first key to the last and back: each one takes the focus
      // and the row scrolls it wholly into view.
      const offStrip = async () => row.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const k = document.activeElement.getBoundingClientRect();
        return k.left < r.left - 1 || k.right > r.right + 1 ? document.activeElement.textContent : null;
      });
      await keys.first().focus();
      const missed = [];
      for (let i = 1; i < count; i++) {
        await page.keyboard.press('Tab');
        await expect(keys.nth(i)).toBeFocused();
        const off = await offStrip();
        if (off) missed.push(off);
      }
      for (let i = count - 2; i >= 0; i--) {
        await page.keyboard.press('Shift+Tab');
        await expect(keys.nth(i)).toBeFocused();
        const off = await offStrip();
        if (off) missed.push(off);
      }
      expect(missed, 'focused filter keys not wholly shown').toEqual([]);
      const last = keys.nth(count - 1);
      await expect(last).toHaveText(/common/i);
      await last.focus();
      await page.keyboard.press('Enter');
      await expect(last).toHaveAttribute('aria-pressed', 'true');
    });
  });
}

test.describe('collection filters on a long album', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('stay in reach at the top of the screen while the album scrolls', async ({ page }) => {
    await reseed(page, { ownedCards: ids(40) });
    await openCollection(page);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const strip = page.locator('[data-collection-filters]');
    await expect.poll(async () => (await strip.boundingBox()).y).toBeLessThanOrEqual(1);
    // On top of the cards, not just positioned there: the key under its
    // centre is the one that gets the tap.
    const missing = strip.getByRole('button', { name: /^Missing/ });
    const b = await missing.boundingBox();
    const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('button')?.textContent, [b.x + b.width / 2, b.y + b.height / 2]);
    expect(hit).toMatch(/^Missing/);
  });

  test('tabbing into the stuck strip leaves the album where it is', async ({ page }) => {
    await reseed(page, { ownedCards: ids(40) });
    await openCollection(page);
    await page.evaluate(() => window.scrollTo(0, 900));
    const at = await page.evaluate(() => window.scrollY);
    expect(at).toBeGreaterThan(300);
    const keys = page.locator('[data-collection-filters]').getByRole('button');
    // Scroll-padding on the page, to keep focused cards below the strip, once
    // applied to the strip's own keys too: tabbing into them scrolled the
    // album back to its top.
    await keys.first().focus();
    for (let i = 1; i < await keys.count(); i++) await page.keyboard.press('Tab');
    expect(await page.evaluate(() => window.scrollY)).toBe(at);
  });

  test('a card focused from the keyboard scrolls into view below the strip, not under it', async ({ page }) => {
    await reseed(page, { ownedCards: ids(40) });
    await openCollection(page);
    const strip = page.locator('[data-collection-filters]');
    const tiles = page.getByRole('button', { name: /^View / });
    // Park card 12 under the stuck strip, then Shift+Tab onto it from card 13.
    await tiles.nth(13).focus();
    const top = await tiles.nth(12).evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
    await page.evaluate((y) => window.scrollTo(0, y - 20), top);
    await page.keyboard.press('Shift+Tab');
    await expect(tiles.nth(12)).toBeFocused();
    await expect.poll(async () => {
      const t = await tiles.nth(12).boundingBox();
      const s = await strip.boundingBox();
      return t.y - (s.y + s.height);
    }, { message: 'focused card is (partly) under the filter strip' }).toBeGreaterThanOrEqual(0);
  });
});

// The album is 153 cards long and a phone shows three across, so the phone is
// where a player needs to type a name; the box used to be drawn from 640px up.
for (const viewport of [{ width: 320, height: 640 }, { width: 390, height: 844 }]) {
  test(`the album can be searched on a ${viewport.width}px phone`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await reseed(page, { ownedCards: ids(40) });
    await openCollection(page);
    const search = page.getByRole('searchbox', { name: 'Search cards' });
    await expect(search).toBeVisible();
    const box = await search.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(44);
    // A line of its own: the keys' row scrolls sideways, and a box inside it
    // would scroll away with them.
    expect(box.width).toBeGreaterThan(viewport.width * 0.7);
    const tiles = page.getByRole('button', { name: /^View / });
    const all = await tiles.count();
    await search.fill('godfluffer');
    await expect(tiles).toHaveCount(1);
    await expect(tiles).toHaveAccessibleName('View The Godfluffer');
    await search.fill('');
    await expect(tiles).toHaveCount(all);
  });
}

// The strip sticks, so its height is taken off every screenful of the album.
// Measured with a party's cards in the album, when it has the most to hold.
for (const width of [1280, 1440]) {
  test(`the filters are one level row at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await reseed(page, { ownedCards: [...ids(40), NAUGHTY_LIST_SEASON.card_ids[0]] });
    await openCollection(page);
    const strip = page.locator('[data-collection-filters]');
    await expect(strip.getByRole('group', { name: 'Party' })).toBeVisible();
    expect((await strip.boundingBox()).height, 'height of the filter strip').toBeLessThan(110);
    // The search box and every group stand on one line.
    const bottoms = await strip.evaluate((el) => [el.querySelector('[data-search]'), ...el.querySelectorAll('[role="group"]')]
      .map((k) => Math.round(k.getBoundingClientRect().bottom)));
    expect(bottoms).toHaveLength(5);
    expect(new Set(bottoms).size, `bottoms: ${bottoms.join(', ')}`).toBe(1);
    // Rarity is its metals here. Each still says its name, and the one that is
    // on is written out over them.
    const rarity = strip.getByRole('group', { name: 'Rarity', exact: true });
    await rarity.getByRole('button', { name: 'legendary', exact: true }).click();
    await expect(strip.locator('[data-rarity-on]')).toHaveText(/legendary/i);
  });
}

test('the rows of filters share a left edge on a tablet', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 1180 });
  await reseed(page, { ownedCards: [...ids(40), NAUGHTY_LIST_SEASON.card_ids[0]] });
  await openCollection(page);
  const rows = await page.locator('[data-collection-filters]').evaluate((el) => {
    const first = new Map();
    for (const k of [el.querySelector('[data-search]'), ...el.querySelectorAll('[data-filter-row] > div')]) {
      const r = k.getBoundingClientRect();
      const row = Math.round(r.top + r.height / 2);
      first.set(row, Math.min(first.get(row) ?? Infinity, Math.round(r.left)));
    }
    return [...first.values()];
  });
  expect(rows.length).toBeGreaterThan(1);
  expect(new Set(rows).size, `left edges: ${rows.join(', ')}`).toBe(1);
});

test.describe('collection filters at the narrowest tablet width', () => {
  test.use({ viewport: { width: 640, height: 900 } });

  test('stay inside their strip', async ({ page }) => {
    await openCollection(page);
    const strip = page.locator('[data-collection-filters]');
    const s = await strip.boundingBox();
    // From sm the groups wrap instead of scrolling; the six rarity keys were
    // wider than the strip from 640 to 649px and ran out past both its edges.
    const groups = await strip.locator('[data-filter-row] > div').evaluateAll((els) =>
      els.map((el) => { const r = el.getBoundingClientRect(); return [r.left, r.right]; }));
    expect(groups.length).toBe(3);
    for (const [left, right] of groups) {
      expect(left).toBeGreaterThanOrEqual(s.x);
      expect(right).toBeLessThanOrEqual(s.x + s.width);
    }
  });
});

test.describe('card grids on a desktop', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('draw the cards larger than hand size, with art that is not an upscaled thumbnail', async ({ page }) => {
    await openCollection(page);
    const tile = page.getByRole('button', { name: /^View / }).first();
    const box = await tile.boundingBox();
    // Hand size is 96px; .card-zoom draws it at 1.5x from lg.
    expect(box.width).toBeGreaterThanOrEqual(140);
    const srcset = await tile.locator('img').first().getAttribute('srcset');
    expect(srcset, 'zoomed card art offers the original').toContain('768w');

    await page.getByRole('button', { name: '← Menu' }).click();
    await page.getByRole('button', { name: 'Deck Builder', exact: true }).click();
    const add = page.getByRole('button', { name: /^Add .+ to deck$/ }).first();
    await expect(add).toBeVisible(SLOW);
    expect((await add.boundingBox()).width).toBeGreaterThanOrEqual(140);
    expect(await add.locator('img').first().getAttribute('srcset')).toContain('768w');
  });
});

test.describe('card grids on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('keep hand-size cards on the thumbnail alone', async ({ page }) => {
    await openCollection(page);
    const tile = page.getByRole('button', { name: /^View / }).first();
    expect(Math.round((await tile.boundingBox()).width)).toBe(96);
    // Asked responsively here, a 2x phone would fetch every 768px original.
    const img = tile.locator('img').first();
    await expect(img).toHaveAttribute('src', /\/cards\/thumbs\//);
    expect(await img.getAttribute('srcset')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Card detail
// ---------------------------------------------------------------------------

const detail = (page) => page.getByRole('dialog', { name: /details$/ });

// A stat in the detail view ("Ability", "Effect"): its value, and the line of
// rules text under it.
async function statParts(dialog, label) {
  const stat = dialog.locator('dt', { hasText: new RegExp(`^${label}$`, 'i') }).locator('..');
  const value = (await stat.locator('dd > span').first().innerText()).trim();
  const note = (await stat.locator('dd > p').innerText()).trim();
  return { value, note };
}

test.describe('card detail', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('shows the card as it is played, and says what its ability and effect do', async ({ page }) => {
    await openCollection(page);
    await page.getByRole('button', { name: 'View Shit-Talk Sally' }).click();
    const d = detail(page);
    await expect(d).toBeVisible(SLOW);

    // The real card at size: its frame, name, cost and stats, not bare art.
    const hero = d.locator('[data-card-hero]');
    await expect(hero).toContainText('Shit-Talk Sally');
    expect((await hero.boundingBox()).width).toBeGreaterThan(150);

    // Its flavor line, as the data has it: the line the pack reveal and the
    // Deck Builder draw too, in this style (FlavorLine). Read from the live
    // table, so a rewrite of the copy cannot make this vacuous.
    const flavor = await page.evaluate(async () => (await import('/src/stores/gameStore.js')).ALL_CARDS.find((c) => c.name === 'Shit-Talk Sally').description);
    await expect(d.locator('p', { hasText: flavor })).toHaveText(flavor);

    // The gallery label under the picture: the card's caption, no wider than
    // the card it belongs to.
    const caption = await page.evaluate(async () => {
      const { ALL_CARDS } = await import('/src/stores/gameStore.js');
      const { pictureCaption } = await import('/src/data/pictureCaptions.js');
      return pictureCaption(ALL_CARDS.find((c) => c.name === 'Shit-Talk Sally'));
    });
    const label = d.locator('[data-picture-caption]');
    await expect(label).toHaveText(caption);
    expect((await label.boundingBox()).width).toBeLessThanOrEqual((await hero.boundingBox()).width + 1);

    // The blue stat is HP, as the card's own badge names it (and the
    // tutorial and the battle log); the stat sheet called it Defense.
    const hp = d.locator('dt', { hasText: /^HP$/ }).locator('..').locator('dd > span').first();
    await expect(hp).toHaveText(await hero.locator('[title="HP"]').innerText());
    await expect(d.locator('dt', { hasText: /Defense/i })).toHaveCount(0);

    // The ability by the name the card prints, with its rules text.
    const ability = await statParts(d, 'Ability');
    expect(ability.value).toBe(abilityLabel('taunt'));
    expect(ability.note).toBe(abilityRules('taunt'));

    // A trap's effect in words, with the amount its label states.
    await page.keyboard.press('Escape');
    await expect(d).toHaveCount(0, SLOW);
    await page.getByRole('button', { name: 'View Honey Trap' }).click();
    await expect(d).toBeVisible(SLOW);
    const effect = await statParts(d, 'Effect');
    const amount = Number(effect.value.match(/\d+/)[0]);
    expect(effect.note).toBe(effectRules({ type: 'trap', amount }));
  });

  test('pages through the album as it is filtered, by button and by arrow key', async ({ page }) => {
    await openCollection(page);
    // Traps only: paging follows the grid's visible order, not the catalog's.
    await page.locator('[data-collection-filters]').getByRole('button', { name: 'Trap', exact: true }).click();
    const tiles = page.getByRole('button', { name: /^View / });
    const names = (await tiles.evaluateAll((els) => els.map((el) => el.getAttribute('aria-label'))))
      .map((n) => n.replace(/^View /, ''));
    expect(names.length).toBeGreaterThan(1);

    await tiles.first().click();
    const d = detail(page);
    const heading = d.getByRole('heading', { level: 2 });
    await expect(heading).toHaveText(names[0]);
    await expect(d.locator('[data-card-position]')).toHaveText(`1 / ${names.length}`);

    await d.getByRole('button', { name: 'Next card' }).click();
    await expect(heading).toHaveText(names[1]);
    // The focus stays on the control that turned the page.
    await expect(d.getByRole('button', { name: 'Next card' })).toBeFocused();

    await page.keyboard.press('ArrowLeft');
    await expect(heading).toHaveText(names[0]);
    // Wraps: back from the first card is the last.
    await page.keyboard.press('ArrowLeft');
    await expect(heading).toHaveText(names[names.length - 1]);
    await page.keyboard.press('ArrowRight');
    await expect(heading).toHaveText(names[0]);
    await d.getByRole('button', { name: 'Previous card' }).click();
    await expect(heading).toHaveText(names[names.length - 1]);

    // Still heard after a click on the card's text, which is not a control:
    // the focus used to drop to <body> there, out of the panel's hearing.
    await d.locator('dl').click();
    await page.keyboard.press('ArrowRight');
    await expect(heading).toHaveText(names[0]);
  });

  test('shows the cached thumbnail at once and sharpens to the full art when it arrives', async ({ page }) => {
    // Hold the full-size originals back, as a slow phone network would.
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    await page.route(/\/cards\/\d+\.webp$/, async (route) => {
      await held;
      await route.continue();
    });
    await openCollection(page);
    await page.getByRole('button', { name: 'View Shit-Talk Sally' }).click();
    const img = detail(page).locator('[data-card-hero] img');
    // Never an empty frame: the grid's thumbnail is there, loaded, while the
    // original is still on its way.
    await expect(img).toHaveAttribute('src', /\/cards\/thumbs\/\d+\.webp$/);
    // Decoding the cached thumb can take a frame or two on a loaded machine;
    // the full-size art is still held back here, so whatever this sees
    // loaded is the thumb.
    await expect.poll(() => img.evaluate((el) => el.complete && el.naturalWidth > 0), { timeout: 3000 }).toBe(true);
    await expect(img).toHaveAttribute('src', /\/cards\/thumbs\/\d+\.webp$/);

    release();
    await expect(img).toHaveAttribute('src', /\/cards\/\d+\.webp$/, SLOW);
    await expect.poll(() => img.evaluate((el) => el.complete && el.naturalWidth > 0)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Deck Builder
// ---------------------------------------------------------------------------

async function openDeckBuilder(page) {
  await page.getByRole('button', { name: 'Deck Builder', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Deck Builder' })).toBeVisible(SLOW);
  await expect(page.getByRole('button', { name: /^Add .+ to deck$/ }).first()).toBeVisible(SLOW);
}

const storedDeck = (page) => page.evaluate(() =>
  JSON.parse(localStorage.getItem('terrible-teddies-storage')).state.currentDeck);

const deckCount = (page) => page.locator('[data-deck-panel] h2');

// The pool tiles that can still take a copy.
const addable = (page) => page.getByRole('button', { name: /^Add .+ to deck$/ });

// Removes the deck's first card through its row's X. Rows that have just left
// (a deck loaded over another) are drawn until they have played themselves out,
// and their X does nothing, so it waits for the rows to be the deck's own.
async function removeFirstCard(page) {
  const rows = page.locator('[data-deck-panel]').getByRole('button', { name: /^Remove .+ from deck$/ });
  await expect.poll(async () => `(${await rows.count()}/10)`).toBe((await deckCount(page).textContent()).replace(/^Deck\s*/, ''));
  await rows.first().click();
}

// Whether any element under `selector` scrolls on its own (a nested scroller).
const innerScrollers = (page, selector) => page.locator(selector).evaluate((root) =>
  [root, ...root.querySelectorAll('*')].filter((el) => {
    const oy = getComputedStyle(el).overflowY;
    return (oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight + 1;
  }).length);

// The Deck Builder has no card page, so a card in the deck opens its flavor
// line under its row (FlavorLine: the same line the Collection's detail and the
// pack reveal draw). A card's words are read from the live table by name, so a
// rewrite of the copy cannot make these vacuous.
for (const viewport of [{ width: 320, height: 640 }, { width: 1280, height: 800 }]) {
  test.describe(`a deck card's flavor line at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    const firstToggle = (page) => page.locator('[data-deck-panel] [data-flavor-toggle]').first();
    const flavorOf = async (page, toggle) => {
      const name = (await toggle.getAttribute('aria-label')).replace(/^.*?lavor line for /, '');
      const description = await page.evaluate(async (n) => (await import('/src/stores/gameStore.js')).ALL_CARDS.find((c) => c.name === n).description, name);
      return { name, description };
    };

    test('opens under its row as the data has it, inside the panel, and closes by the same control', async ({ page }) => {
      await openDeckBuilder(page);
      const panel = page.locator('[data-deck-panel]');
      const toggle = firstToggle(page);
      const { name, description } = await flavorOf(page, toggle);
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(panel.locator('[data-flavor-panel]')).toHaveCount(0);
      // The collapsed row is the row it always was: 48px, a 44px control.
      const row = toggle.locator('xpath=ancestor::div[contains(@class, "overflow-hidden")][1]');
      expect(Math.round((await row.boundingBox()).height)).toBe(48);
      const closed = await toggle.boundingBox();
      expect(closed.height).toBeGreaterThanOrEqual(44);
      expect(closed.width).toBeGreaterThanOrEqual(44);

      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      const line = panel.locator('[data-flavor-panel] p').first();
      await expect(line).toHaveText(description);
      // Under the row's own line of controls, within the row, inside the page.
      // Measured together, after the click: the page scrolls the panel into
      // view on a phone, which moves every box taken before it.
      const controls = await toggle.boundingBox();
      const open = await row.boundingBox();
      const text = await line.boundingBox();
      expect(text.y, `${name}'s line is above its row's controls`).toBeGreaterThanOrEqual(controls.y + controls.height - 1);
      expect(text.y + text.height, `${name}'s line runs out of its row`).toBeLessThanOrEqual(open.y + open.height + 1);
      expect(text.x).toBeGreaterThanOrEqual(open.x);
      expect(text.x + text.width).toBeLessThanOrEqual(open.x + open.width + 1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth), 'the page scrolls sideways').toBeLessThanOrEqual(viewport.width);

      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(panel.locator('[data-flavor-panel]')).toHaveCount(0);
    });

    test('is reached from the keyboard, which keeps the focus where it was', async ({ page }) => {
      await openDeckBuilder(page);
      const panel = page.locator('[data-deck-panel]');
      const toggle = firstToggle(page);
      const { description } = await flavorOf(page, toggle);
      await toggle.focus();
      await page.keyboard.press('Enter');
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      await expect(toggle).toBeFocused();
      await expect(panel.locator('[data-flavor-panel] p').first()).toHaveText(description);
      await page.keyboard.press(' ');
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(toggle).toBeFocused();
      // Next on the Tab is the row's own X, not a stop inside the line.
      await page.keyboard.press('Tab');
      await expect(panel.getByRole('button', { name: /^Remove .+ from deck$/ }).first()).toBeFocused();
    });

    test('goes with its card when the card is taken out, and changes nothing about the deck', async ({ page }) => {
      await openDeckBuilder(page);
      const before = await storedDeck(page);
      await firstToggle(page).click();
      await expect(page.locator('[data-deck-panel] [data-flavor-panel]')).toHaveCount(1);
      // Opening a line is not an edit.
      await expect(page.locator('[data-unsaved], [data-unset]')).toHaveCount(0);
      expect(await storedDeck(page)).toEqual(before);
      await removeFirstCard(page);
      await expect(page.locator('[data-deck-panel] [data-flavor-panel]')).toHaveCount(0);
      await expect(deckCount(page)).toContainText('9/10');
    });
  });
}

// Three card tracks and their gaps. At 375 the row used to miss by three
// pixels, and the two commonest small phones got two columns between empty
// margins and a shelf half as long again.
for (const width of [360, 375, 390]) {
  test(`the deck builder stands three cards abreast at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 740 });
    await reseed(page, { ownedCards: ids(40) });
    await openDeckBuilder(page);
    const cells = page.locator('[data-pool-cell]');
    const row = await Promise.all([0, 1, 2, 3].map((i) => cells.nth(i).boundingBox()));
    expect(row.slice(0, 3).map((b) => Math.round(b.y))).toEqual(Array(3).fill(Math.round(row[0].y)));
    expect(row[3].y).toBeGreaterThan(row[0].y + 1);
    for (const [i, box] of row.slice(0, 3).entries()) {
      expect(box.x, 'a card is off the side').toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      if (i > 0) expect(box.x, 'cards touch').toBeGreaterThanOrEqual(row[i - 1].x + row[i - 1].width + 4);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'the page scrolls sideways').toBeLessThanOrEqual(width);
  });
}

// A new player's deck is full, so the first card out of their first pack is
// turned away. What says so also says the way on, and the way on is there.
for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }]) {
  test.describe(`a card for a full deck at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test('is let in from the bar with one card out for it', async ({ page }) => {
      // The starting deck and the longest name there is, for the line it has
      // to fit.
      await reseed(page, { ownedCards: [1, 2, 3, 4, 5, 6, 30, 31, 40, 41, 42, 64] });
      await openDeckBuilder(page);
      const name = await page.evaluate(async () => {
        const { ALL_CARDS } = await import('/src/stores/gameStore.js');
        return ALL_CARDS.find((c) => c.id === 64).name;
      });
      const bar = page.locator('[data-deck-bar]');
      const panelAt = () => page.locator('[data-deck-panel]').evaluate((el) => Math.round(el.getBoundingClientRect().top + window.scrollY));
      const resting = await panelAt();
      await page.getByRole('button', { name: `Add ${name} to deck` }).click();
      await expect(page.locator('.toast-viewport > li').first()).toContainText('Take one out first.', SLOW);
      const strip = bar.locator('[data-deck-strip]');
      await expect(strip).toContainText(`Take one out for ${name}.`);
      expect(await panelAt(), 'the line on the bar moved the page').toBe(resting);

      await strip.getByRole('button', { name: 'Open deck' }).click();
      const panel = page.locator('[data-deck-panel]');
      await expect(panel.locator('h2')).toBeFocused();
      await expect(page.locator('.toast-viewport > li'), 'the refusal lies over the panel').toHaveCount(0, { timeout: 2000 });
      const out = panel.getByRole('button', { name: `out for ${name}` });
      await expect(out).toHaveCount(10);
      const short = await panel.getByRole('button').evaluateAll((els) => els
        .map((el) => [el.getAttribute('aria-label') || el.textContent.trim(), el.getBoundingClientRect()])
        .filter(([, r]) => Math.round(r.width) < 44 || Math.round(r.height) < 44)
        .map(([label, r]) => `${label} ${Math.round(r.width)}x${Math.round(r.height)}`));
      expect(short, 'controls under 44px').toEqual([]);
      const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' ')}`)).toEqual([]);
      await out.first().click();
      await expect(panel.locator('[data-deck-note]')).toHaveText(`${name} in, one out.`);
      await expect.poll(() => deckNames(page).then((n) => n.length)).toBe(10);
      expect(await deckNames(page)).toContain(name);
      await panel.getByRole('button', { name: 'Set as Current Deck' }).click();
      await expect.poll(() => storedDeck(page)).toContain(64);
      expect((await storedDeck(page)).length).toBe(10);
    });
  });
}

test.describe('deck builder on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('scrolls the pool with the page and keeps the deck bar on screen', async ({ page }) => {
    await reseed(page, { ownedCards: ids(40) });
    await openDeckBuilder(page);
    // The pool used to be a 500px box scrolling inside the page; the deck
    // list another one inside the deck panel.
    expect(await innerScrollers(page, '[data-deck-panel]')).toBe(0);
    const poolScrollers = await page.locator('section').first().evaluate((root) =>
      [...root.querySelectorAll('*')].filter((el) => ['auto', 'scroll'].includes(getComputedStyle(el).overflowY)).length);
    expect(poolScrollers).toBe(0);

    const bar = page.locator('[data-deck-bar]');
    await expect(bar).toBeVisible();
    await expect(bar).toContainText('10/10');
    // On the screen from the start, and still there halfway down the pool.
    for (const y of [0, 1200]) {
      await page.evaluate((to) => window.scrollTo(0, to), y);
      await expect.poll(async () => {
        const b = await bar.boundingBox();
        return b.y >= 0 && b.y + b.height <= 844;
      }, { message: `deck bar off screen at scrollY ${y}` }).toBe(true);
    }
  });

  test('a pool card focused from the keyboard is never under the bar', async ({ page }) => {
    await reseed(page, { ownedCards: ids(40) });
    await openDeckBuilder(page);
    const tiles = addable(page);
    const n = await tiles.count();
    await tiles.first().focus();
    const under = [];
    for (let i = 1; i < n; i++) {
      await page.keyboard.press('Tab');
      await expect(tiles.nth(i)).toBeFocused();
      // The card and its copy pips, against the bar where it is now.
      const hit = await page.evaluate(() => {
        const cell = document.activeElement.closest('[data-pool-cell]').getBoundingClientRect();
        const bar = document.querySelector('[data-deck-bar]').getBoundingClientRect();
        return cell.bottom > bar.top && cell.top < bar.bottom ? document.activeElement.getAttribute('aria-label') : null;
      });
      if (hit) under.push(hit);
    }
    expect(under, 'focused cards behind the deck bar').toEqual([]);

    // The bar's own controls are not moved for: focusing them leaves the
    // page where it is (scroll-padding on the page would have scrolled it).
    const at = await page.evaluate(() => window.scrollY);
    await page.keyboard.press('Tab');
    await expect(page.locator('[data-deck-bar]').getByRole('button', { name: /^View deck/ })).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBe(at);
  });

  test('the bar takes the player to the full deck list', async ({ page }) => {
    await openDeckBuilder(page);
    await page.locator('[data-deck-bar]').getByRole('button', { name: /^View deck/ }).click();
    const panel = page.locator('[data-deck-panel]');
    await expect.poll(async () => Math.round((await panel.boundingBox()).y)).toBeLessThanOrEqual(20);
    // Keyboard and screen-reader users carry on from the deck, not the pool.
    await expect(panel.locator('h2')).toBeFocused();
  });

  test('an added card lights its slot on the bar, once, and only with motion on', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await openDeckBuilder(page);
    await removeFirstCard(page);
    const bar = page.locator('[data-deck-bar]');
    await expect(bar).toContainText('9/10');
    await addable(page).first().click();
    await expect(bar).toContainText('10/10');
    const slot = bar.locator('[data-slot-new]');
    await expect(slot).toHaveCount(1);
    // It is the tenth slot: the one the add filled.
    expect(await slot.evaluate((el) => [...el.parentElement.children].indexOf(el))).toBe(9);
    const glowing = () => page.evaluate(() =>
      document.getAnimations().filter((a) => a.animationName === 'deck-slot-new').length);
    await expect.poll(glowing).toBeGreaterThan(0);

    // Reduced motion: the slot is still lit, but nothing plays.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await removeFirstCard(page);
    await addable(page).first().click();
    await expect(bar).toContainText('10/10');
    expect(await glowing()).toBe(0);

    // And the in-game Animations switch (mirrored onto <html data-motion>).
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(() => { document.documentElement.dataset.motion = 'off'; });
    await removeFirstCard(page);
    await addable(page).first().click();
    await expect(bar).toContainText('10/10');
    expect(await glowing()).toBe(0);
  });

  test('the slot does not glow again when the deck refills without an add', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await reseed(page, { savedDecks: [{ name: 'Traps', cards: [30, 30, 40, 40, 41, 41, 42, 42, 1, 1] }] });
    await openDeckBuilder(page);
    await removeFirstCard(page);
    await addable(page).first().click();
    const bar = page.locator('[data-deck-bar]');
    await expect(bar.locator('[data-slot-new]')).toHaveCount(1);
    // Down to nine, then back to ten by loading a saved deck: no card was
    // added, so nothing may light up as if one had been.
    await removeFirstCard(page);
    await expect(bar).toContainText('9/10');
    await page.getByRole('button', { name: 'Traps', exact: true }).click();
    await expect(bar).toContainText('10/10');
    await expect(page.locator('[data-slot-new]')).toHaveCount(0);
    expect(await page.evaluate(() =>
      document.getAnimations().filter((a) => a.animationName === 'deck-slot-new').length)).toBe(0);
  });

  test("the bar's Set as Current Deck sets the battle deck", async ({ page }) => {
    await openDeckBuilder(page);
    const before = await storedDeck(page);
    await removeFirstCard(page);
    await addable(page).last().click();
    const bar = page.locator('[data-deck-bar]');
    await bar.getByRole('button', { name: 'Set as Current Deck' }).click();
    await expect.poll(() => storedDeck(page)).not.toEqual(before);
    await expect(page.locator('[data-unsaved]')).toHaveCount(0);
  });

  // The bar's compact copy of the button, from the keyboard: it keeps the
  // focus once it has set the deck, rather than dropping it to the page.
  test("the bar's Set as Current Deck keeps the focus once pressed", async ({ page }) => {
    await openDeckBuilder(page);
    await removeFirstCard(page);
    await addable(page).last().click();
    const set = page.locator('[data-deck-bar] [data-deck-primary]');
    await set.focus();
    await page.keyboard.press('Enter');
    await expect(set).toHaveText('Battle deck');
    await expect(set).toBeFocused();
  });
});

test.describe('deck builder toasts between sm and lg', () => {
  test.use({ viewport: { width: 768, height: 1024 } });

  test('sit clear of the deck bar', async ({ page }) => {
    await openDeckBuilder(page);
    // The seeded deck is full, so an add raises "Fire code violation".
    await addable(page).first().click();
    const toast = page.locator('.toast-viewport > li').first();
    await expect(toast).toBeVisible(SLOW);
    const t = await toast.boundingBox();
    const b = await page.locator('[data-deck-bar]').boundingBox();
    expect(t.y + t.height, 'toast covers the deck bar').toBeLessThanOrEqual(b.y);
  });
});

test.describe('deck builder on a desktop', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  // Located by data-deck-primary, not by its words: on an untouched deck it
  // reads "Battle deck" now (it is lit only when there is a deck to set).
  test('has no deck bar, so each deck control exists once', async ({ page }) => {
    await openDeckBuilder(page);
    await expect(page.locator('[data-deck-bar]')).toBeHidden();
    await expect(page.locator('[data-deck-primary]:visible')).toHaveCount(1);
  });

  // The screen's one brass action is lit only when there is something to
  // set. On the deck already fought with it asked to set it again, and the
  // press toasted "Stories straight" for a change that had not happened.
  test('lights Set as Current Deck only for a deck that is not the battle deck', async ({ page }) => {
    await openDeckBuilder(page);
    const primary = page.locator('[data-deck-primary]:visible');
    await expect(primary).toHaveText('Battle deck');
    await expect(primary).toBeDisabled();
    await expect(primary).not.toHaveClass(/\bbtn-brass\b/);
    await removeFirstCard(page);
    await expect(primary).toHaveText('Need 1 more');
    await addable(page).last().click();
    await expect(primary).toHaveText('Set as Current Deck');
    await expect(primary).toBeEnabled();
    await expect(primary).toHaveClass(/\bbtn-brass\b/);
    await primary.click();
    await expect(primary).toHaveText('Battle deck');
    await expect(primary).toBeDisabled();
  });

  // Setting the deck turns the button off under the press. Natively disabled,
  // it dropped the keyboard focus to the page; it keeps it now, and a second
  // press does nothing (no second "Stories straight").
  test('keeps the focus on Set as Current Deck once it has set the deck', async ({ page }) => {
    await openDeckBuilder(page);
    const before = await storedDeck(page);
    await removeFirstCard(page);
    await addable(page).last().click();
    const primary = page.locator('[data-deck-primary]:visible');
    await primary.focus();
    await page.keyboard.press('Enter');
    await expect(primary).toHaveText('Battle deck');
    await expect(primary).toBeFocused();
    await expect.poll(() => storedDeck(page)).not.toEqual(before);
    // One toast shows at a time, a new one replacing the last, so mark the
    // one up: a second "Stories straight" would be a new element.
    const toast = page.locator('.toast-viewport > li');
    await expect(toast).toHaveCount(1);
    await expect(toast).toContainText('Stories straight');
    await toast.evaluate((el) => { el.dataset.first = ''; });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    await expect(page.locator('.toast-viewport > li[data-first]')).toHaveCount(1);
    await expect(toast).toHaveCount(1);
    await expect(primary).toBeFocused();
  });

  test('keeps the whole deck panel on screen while a long pool scrolls past it', async ({ page }) => {
    const deck = [1, 2, 3, 4, 5, 6, 30, 40, 41, 42];
    await reseed(page, {
      ownedCards: ids(40),
      savedDecks: ['Starter', 'Aggro', 'Control', 'Traps', 'Memes'].map((name) => ({ name, cards: deck })),
    });
    await openDeckBuilder(page);
    // The pool no longer has a scroller of its own, so the page is long; a
    // sidebar taller than the window kept its foot out of sight until the end.
    await page.evaluate(() => window.scrollTo(0, 900));
    const panel = page.locator('[data-deck-panel]');
    // Stuck (lg:top-4), or already being carried up by the end of the row.
    await expect.poll(async () => Math.round((await panel.boundingBox()).y)).toBeLessThanOrEqual(16);
    const p = await panel.boundingBox();
    expect(p.y + p.height, 'deck panel runs off the bottom of the screen').toBeLessThanOrEqual(800);
    const set = await page.locator('[data-deck-primary]:visible').boundingBox();
    expect(set.y + set.height).toBeLessThanOrEqual(800);
  });
});

// The X that was pressed goes with its row, and took the focus to the top of
// the page with it.
test('taking cards out from the keyboard stays in the deck', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openDeckBuilder(page);
  const xs = page.locator('[data-deck-panel]').getByRole('button', { name: /^Remove .+ from deck$/ });
  const third = await xs.nth(2).getAttribute('aria-label');
  await xs.nth(1).focus();
  await page.keyboard.press('Enter');
  await expect(deckCount(page)).toContainText('9/10');
  // Once the row has played itself out, too.
  await expect(xs).toHaveCount(9);
  await expect(page.getByRole('button', { name: third }).first()).toBeFocused();
});

test.describe('unsaved deck edits', () => {
  test('are marked, and "← Menu" asks before dropping them', async ({ page }) => {
    await openDeckBuilder(page);
    const before = await storedDeck(page);
    await expect(page.locator('[data-unsaved]')).toHaveCount(0);
    await removeFirstCard(page);
    await expect(page.locator('[data-unsaved]')).toHaveText(/Unsaved changes/i);

    await page.getByRole('button', { name: '← Menu' }).click();
    const ask = page.getByRole('dialog', { name: 'Leave without saving?' });
    await expect(ask).toBeVisible(SLOW);
    // The safe answer takes the focus, and Escape means it too.
    await expect(ask.getByRole('button', { name: 'Keep editing' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(ask).toHaveCount(0, SLOW);
    await expect(deckCount(page)).toContainText('9/10');

    await page.getByRole('button', { name: '← Menu' }).click();
    await ask.getByRole('button', { name: 'Discard changes' }).click();
    await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
    expect(await storedDeck(page)).toEqual(before);
  });

  test('can be set as the battle deck on the way out, once there are ten', async ({ page }) => {
    await openDeckBuilder(page);
    const before = await storedDeck(page);
    await removeFirstCard(page);
    await addable(page).last().click();
    await page.getByRole('button', { name: '← Menu' }).click();
    const ask = page.getByRole('dialog', { name: 'Leave without saving?' });
    await expect(ask.getByRole('button', { name: 'Keep editing' })).toBeFocused(SLOW);
    await ask.getByRole('button', { name: 'Set as battle deck' }).click();
    await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
    await expect.poll(() => storedDeck(page)).not.toEqual(before);
  });

  test('"← Menu" with nothing changed just leaves', async ({ page }) => {
    await openDeckBuilder(page);
    // A card taken out and put back is not a change (order does not count):
    // the deck's first row and the pool's first tile are both card 1.
    const first = page.locator('[data-deck-panel]').getByRole('button', { name: /^Remove .+ from deck$/ }).first();
    const name = (await first.getAttribute('aria-label')).replace(/^Remove (.+) from deck$/, '$1');
    await first.click();
    await expect(page.locator('[data-unsaved]')).toHaveCount(1);
    await page.getByRole('button', { name: `Add ${name} to deck` }).click();
    await expect(page.locator('[data-unsaved]')).toHaveCount(0);
    await page.getByRole('button', { name: '← Menu' }).click();
    await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('are cleared by setting the deck', async ({ page }) => {
    await openDeckBuilder(page);
    await removeFirstCard(page);
    await addable(page).last().click();
    await expect(page.locator('[data-unsaved]')).toHaveCount(1);
    await page.getByRole('button', { name: 'Set as Current Deck' }).click();
    await expect(page.locator('[data-unsaved]')).toHaveCount(0);
    await page.getByRole('button', { name: '← Menu' }).click();
    await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
  });

  test('survive the window losing and regaining focus', async ({ page }) => {
    await openDeckBuilder(page);
    await removeFirstCard(page);
    await expect(deckCount(page)).toContainText('9/10');
    // Coming back to the window re-reads the save (useRehydrateOnFocus),
    // which used to reset the editor to the stored deck.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForTimeout(300);
    await expect(deckCount(page)).toContainText('9/10');
    await expect(page.locator('[data-unsaved]')).toHaveCount(1);
  });

  test('loading a saved deck says it is not the battle deck until it is set', async ({ page }) => {
    await reseed(page, {
      savedDecks: [
        { name: 'Traps', cards: [30, 30, 40, 40, 41, 41, 42, 42, 1, 1] },
        { name: 'Starter', cards: [42, 41, 40, 30, 6, 5, 4, 3, 2, 1] },
      ],
    });
    await openDeckBuilder(page);
    await page.getByRole('button', { name: 'Traps', exact: true }).click();
    await expect(page.locator('.toast-viewport')).toContainText("isn't your battle deck yet");
    // Not the battle deck, but not unsaved either: it is still on the shelf.
    await expect(page.locator('[data-unset]')).toHaveText(/Not your battle deck yet/i);
    await expect(page.locator('[data-unsaved]')).toHaveCount(0);
    // The battle deck, in another order: already set, and nothing to say.
    await page.getByRole('button', { name: 'Starter', exact: true }).click();
    await expect(page.locator('.toast-viewport')).toContainText("already your battle deck");
    await expect(page.locator('[data-unsaved], [data-unset]')).toHaveCount(0);
  });

  test('"← Menu" with a saved deck loaded just leaves, since it loses nothing', async ({ page }) => {
    await reseed(page, { savedDecks: [{ name: 'Traps', cards: [30, 30, 40, 40, 41, 41, 42, 42, 1, 1] }] });
    await openDeckBuilder(page);
    const before = await storedDeck(page);
    await page.getByRole('button', { name: 'Traps', exact: true }).click();
    await expect(page.locator('[data-unset]')).toHaveCount(1);
    // "Leave now and they're lost" was untrue here: Traps is still saved.
    await page.getByRole('button', { name: '← Menu' }).click();
    await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await storedDeck(page)).toEqual(before);

    // Edited after loading, it is unsaved again, and leaving asks.
    await openDeckBuilder(page);
    await page.getByRole('button', { name: 'Traps', exact: true }).click();
    await removeFirstCard(page);
    await expect(page.locator('[data-unsaved]')).toHaveText(/Unsaved changes/i);
    await page.getByRole('button', { name: '← Menu' }).click();
    await expect(page.getByRole('dialog', { name: 'Leave without saving?' })).toBeVisible(SLOW);
  });
});

// ---------------------------------------------------------------------------
// The Deck Builder's tools: the dealer, Undo, the shape, codes and the sort.
// What the dealer picks and how a code is written are pinned by the unit tests
// beside src/lib/deckTools.js and src/lib/deckCode.js; these are the player's
// way through them.
// ---------------------------------------------------------------------------

const TOOL_DIALOGS = [['Deal me a deck', 'Deal me a deck'], ['Deck code', 'Deck code']];
const openTool = async (page, name) => {
  await page.getByRole('button', { name, exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name, exact: true });
  await expect(dialog).toBeVisible(SLOW);
  return dialog;
};
// The names in the editor's deck. Polled where it follows a change: a row that
// leaves plays itself out first.
const deckNames = (page) => page.locator('[data-deck-panel]')
  .getByRole('button', { name: /^Remove .+ from deck$/ })
  .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label').replace(/^Remove (.+) from deck$/, '$1')));
const cardNames = (page, cardIds) => page.evaluate(async (list) => {
  const { ALL_CARDS } = await import('/src/stores/gameStore.js');
  return list.map((id) => ALL_CARDS.find((c) => c.id === id).name);
}, cardIds);
const codeFor = (page, cardIds) => page.evaluate(async (list) =>
  (await import('/src/lib/deckCode.js')).deckCode(list), cardIds);
const sorted = (list) => [...list].sort();

test.describe('deck tools on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('a dealt deck goes in the builder, comes back out with Undo, and is only the battle deck once set', async ({ page }) => {
    await reseed(page, { ownedCards: ids(40) });
    await openDeckBuilder(page);
    const before = await storedDeck(page);
    const start = await deckNames(page);

    const dealer = await openTool(page, 'Deal me a deck');
    await expect(dealer.locator('[data-style]')).toHaveCount(3);
    await expect(dealer.locator('[data-style]').first()).toBeFocused();
    await dealer.locator('[data-style="steady"]').click();
    await expect(dealer).toHaveCount(0, SLOW);

    const bar = page.locator('[data-deck-bar]');
    await expect(bar).toContainText('10/10');
    await expect(bar.locator('[data-deck-strip]')).toContainText('Dinner First, dealt.');
    expect(await storedDeck(page), 'dealing set the battle deck by itself').toEqual(before);

    // It is an edit like any other: leaving asks.
    await expect(page.locator('[data-unsaved]')).toHaveCount(1);
    await page.getByRole('button', { name: '← Menu' }).click();
    await page.getByRole('dialog', { name: 'Leave without saving?' }).getByRole('button', { name: 'Keep editing' }).click();

    await bar.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(() => deckNames(page).then(sorted)).toEqual(sorted(start));
    await expect(page.locator('[data-unsaved], [data-unset]')).toHaveCount(0);

    await openTool(page, 'Deal me a deck');
    await page.locator('[data-style="steady"]').click();
    await expect(bar.getByRole('button', { name: 'Set as Current Deck' })).toBeVisible();
    await expect.poll(() => deckNames(page).then((n) => n.length)).toBe(10);
    const dealt = await deckNames(page);
    await bar.getByRole('button', { name: 'Set as Current Deck' }).click();
    await expect.poll(() => storedDeck(page)).not.toEqual(before);
    const stored = await storedDeck(page);
    expect(sorted(await cardNames(page, stored))).toEqual(sorted(dealt));
    for (const id of stored) expect(stored.filter((other) => other === id).length).toBeLessThanOrEqual(2);
    await page.getByRole('button', { name: '← Menu' }).click();
    await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
  });

  test('Fill the gaps on the bar keeps every card the player picked', async ({ page }) => {
    await reseed(page, { ownedCards: ids(40) });
    await openDeckBuilder(page);
    for (let left = 9; left >= 7; left -= 1) {
      await removeFirstCard(page);
      await expect(deckCount(page)).toContainText(`${left}/10`);
    }
    await expect.poll(() => deckNames(page).then((n) => n.length)).toBe(7);
    const picked = await deckNames(page);
    const bar = page.locator('[data-deck-bar]');
    await bar.getByRole('button', { name: 'Fill the gaps' }).click();
    await expect(bar).toContainText('10/10');
    await expect(bar.locator('[data-deck-strip]')).toContainText('3 gaps filled');
    const now = await deckNames(page);
    expect(now).toHaveLength(10);
    for (const name of picked) expect(now).toContain(name);
    await bar.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(() => deckNames(page).then(sorted)).toEqual(sorted(picked));
  });

  // The bar is above the deck panel in the page, and its note comes and goes
  // with what the player presses in the panel. Given room of its own it moved
  // the panel 57px each time, and three taps on Undo took back one step.
  test("the bar's note does not move the deck panel under a finger", async ({ page }) => {
    await reseed(page, {
      ownedCards: ids(40),
      savedDecks: [{ name: 'Shelf', cards: [7, 8, 9, 10, 11, 12, 13, 14, 15, 16] }],
    });
    await openDeckBuilder(page);
    const panel = page.locator('[data-deck-panel]');
    const undo = panel.locator('[data-undo]');
    const strip = page.locator('[data-deck-strip]');
    for (let left = 9; left >= 7; left -= 1) {
      await removeFirstCard(page);
      await expect(deckCount(page)).toContainText(`${left}/10`);
    }
    await panel.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 160));
    const spot = await undo.boundingBox();
    await expect(strip).toHaveCount(0);
    for (let count = 8; count <= 10; count += 1) {
      await page.mouse.click(spot.x + spot.width / 2, spot.y + 8);
      await expect(deckCount(page)).toContainText(`${count}/10`);
      await expect(strip).toHaveCount(1);
      expect((await undo.boundingBox()).y).toBeCloseTo(spot.y, 0);
    }

    // ...nor when it goes: a deck off the shelf puts one up, and taking a card
    // out takes it down.
    await panel.getByRole('button', { name: 'Shelf', exact: true }).click();
    await expect(strip).toHaveCount(1);
    await expect.poll(() => deckNames(page).then((n) => n.length)).toBe(10);
    const top = () => panel.evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
    const before = await top();
    await removeFirstCard(page);
    await expect(strip).toHaveCount(0);
    expect(await top()).toBeCloseTo(before, 0);
  });

  test("a friend's code says which cards are missing, and fills round them only when asked", async ({ page }) => {
    await reseed(page, { ownedCards: ids(20) });
    await openDeckBuilder(page);
    const start = await deckNames(page);
    const code = await codeFor(page, [1, 1, 2, 2, 3, 3, 4, 30, 30, 31]);
    const lost = await cardNames(page, [30, 31]);

    const dialog = await openTool(page, 'Deck code');
    const box = dialog.getByRole('textbox');
    // As it comes out of a chat: words round it, lower case, a line break in it.
    await box.fill(`try this one\n${code.toLowerCase().replace('-', '-\n')} it bites`);
    const answer = dialog.locator('[data-code-answer]');
    await expect(answer).toContainText('You are short 3 of the 10');
    await expect(answer.locator('[data-missing] li')).toHaveText([`${lost[0]} x2`, lost[1]]);
    expect(await deckNames(page), 'reading a code changed the deck').toEqual(start);

    await dialog.getByRole('button', { name: 'Load the 7 I own' }).click();
    await expect(dialog).toHaveCount(0, SLOW);
    await expect(deckCount(page)).toContainText('7/10');
    await expect.poll(() => deckNames(page).then(sorted)).toEqual(sorted(await cardNames(page, [1, 1, 2, 2, 3, 3, 4])));

    const again = await openTool(page, 'Deck code');
    await again.getByRole('textbox').fill(code);
    await again.getByRole('button', { name: 'Load 7 and fill the gaps' }).click();
    await expect(deckCount(page)).toContainText('10/10');
    // Both are steps Undo walks back over, to the deck the player came with.
    const undo = page.locator('[data-deck-bar]').getByRole('button', { name: 'Undo' });
    await undo.click();
    await undo.click();
    await expect.poll(() => deckNames(page).then(sorted)).toEqual(sorted(start));
  });

  test('a code that is not one is refused in words, and nothing changes', async ({ page }) => {
    await openDeckBuilder(page);
    const start = await deckNames(page);
    const good = await codeFor(page, ids(6));
    const dialog = await openTool(page, 'Deck code');
    const box = dialog.getByRole('textbox');
    for (const [text, words] of [
      ['meet me at the bar', 'No deck code in that.'],
      [good.slice(0, 10), 'cut short'],
      [good.replace(/.$/, (c) => (c === '0' ? '1' : '0')), 'a letter wrong'],
    ]) {
      await box.fill(text);
      await dialog.getByRole('button', { name: 'Read it' }).click();
      await expect(dialog.locator('[data-code-answer]')).toContainText(words);
      await expect(box).toHaveAttribute('aria-invalid', 'true');
      await expect(dialog.getByRole('button', { name: /^Load/ })).toHaveCount(0);
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0, SLOW);
    expect(await deckNames(page)).toEqual(start);
    await expect(page.locator('[data-unsaved]')).toHaveCount(0);
  });

  test('Copy code puts the code on the clipboard, and it reads back as the same deck', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await openDeckBuilder(page);
    const dialog = await openTool(page, 'Deck code');
    const copy = dialog.getByRole('button', { name: 'Copy code' });
    await expect(copy).toBeFocused();
    await copy.click();
    await expect(dialog.getByRole('button', { name: 'Copied' })).toBeVisible();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toBe((await dialog.locator('[data-deck-code]').textContent()).trim());
    await dialog.getByRole('textbox').fill(copied);
    await expect(dialog.locator('[data-code-answer]')).toContainText('the deck you have out now');
  });
});

test('Deal me a deck and Deck code stay on a 320px phone at a 20px root', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await openDeckBuilder(page);
  await page.addStyleTag({ content: 'html { font-size: 20px !important }' });
  await page.evaluate(() => document.fonts.ready);
  for (const name of ['Deal me a deck', 'Deck code']) {
    const box = await page.getByRole('button', { name, exact: true }).boundingBox();
    expect(box.x, `${name} starts off the screen`).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, `${name} runs off the screen`).toBeLessThanOrEqual(320);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test.describe('deck tools on the narrowest phone', () => {
  test.use({ viewport: { width: 320, height: 568 } });

  // Undo went in beside Clear, and the row ran over the panel's padding on a
  // 360px phone; at Larger it left the page, which then scrolled sideways.
  for (const textSize of ['default', 'larger']) {
    test(`Undo and Clear stay in the panel, where they were, at the ${textSize} text size`, async ({ page }) => {
      await reseed(page, { ownedCards: ids(40), textSize });
      await openDeckBuilder(page);
      const panel = page.locator('[data-deck-panel]');
      const undo = panel.locator('[data-undo]');
      const clear = panel.getByRole('button', { name: 'Clear', exact: true });
      const drop = async () => (await undo.boundingBox()).y - (await panel.boundingBox()).y;
      for (const width of [320, 340, 360, 375, 390, 412]) {
        await page.setViewportSize({ width, height: 568 });
        await removeFirstCard(page);
        await expect(deckCount(page)).toContainText('9/10');
        const nine = await drop();
        await undo.click();
        await expect(deckCount(page)).toContainText('10/10');
        expect(await drop(), `Undo at ${width}`).toBeCloseTo(nine, 0);
        const inner = await panel.evaluate((el) => el.getBoundingClientRect().right - parseFloat(getComputedStyle(el).paddingRight));
        const box = await clear.boundingBox();
        expect(box.x + box.width, `Clear at ${width}`).toBeLessThanOrEqual(inner + 0.5);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `page at ${width}`).toBeLessThanOrEqual(0);
      }
    });
  }

  // The box can take twenty letters with no space among them.
  test("a saved deck's one-word name breaks in the note, clear of Undo", async ({ page }) => {
    const name = 'ANGERMANAGEMENTGUSSY';
    await reseed(page, {
      ownedCards: ids(40),
      savedDecks: [{ name, cards: [7, 8, 9, 10, 11, 12, 13, 14, 15, 16] }],
    });
    await openDeckBuilder(page);
    await page.getByRole('button', { name, exact: true }).click();
    for (const line of ['[data-deck-strip] p', '[data-deck-note]']) {
      const note = page.locator(line);
      await expect(note).toContainText(name);
      // The ink, not the box: words that run on leave their box behind.
      const over = await note.evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(over, line).toBeLessThanOrEqual(0);
    }
  });
});

for (const viewport of [{ width: 320, height: 568 }, { width: 768, height: 1024 }]) {
  test.describe(`deck tools at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    for (const [button, name] of TOOL_DIALOGS) {
      test(`${name} fits, passes axe, takes a finger, and gives the focus back`, async ({ page }) => {
        await reseed(page, { ownedCards: ids(40) });
        await openDeckBuilder(page);
        // A part-built deck, so the dealer has its choice of keeping it.
        await removeFirstCard(page);
        const opener = page.getByRole('button', { name: button, exact: true }).first();
        const dialog = await openTool(page, name);
        if (name === 'Deck code') {
          await dialog.getByRole('textbox').fill(await codeFor(page, [1, 1, 2, 2, 'xm-santa', 'xm-santa', 'lg-lord', 'hd-lap', 5, 6]));
          await expect(dialog.locator('[data-missing] li')).toHaveCount(3);
        }
        await page.waitForTimeout(900);
        expect(await page.evaluate(() => document.documentElement.scrollWidth), 'the page scrolls sideways').toBeLessThanOrEqual(viewport.width);
        const box = await dialog.boundingBox();
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
        const short = await dialog.evaluate((el) => [...el.querySelectorAll('button, textarea')]
          .map((c) => ({ name: (c.getAttribute('aria-label') || c.textContent).trim().slice(0, 30), r: c.getBoundingClientRect() }))
          .filter(({ r }) => r.width < 44 || r.height < 44)
          .map(({ name: n, r }) => `${n} ${Math.round(r.width)}x${Math.round(r.height)}`));
        expect(short, 'controls under 44px').toEqual([]);
        const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
        expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' ')}`)).toEqual([]);
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0, SLOW);
        await expect(opener).toBeFocused();
      });
    }
  });
}

test.describe('deck tools between sm and lg', () => {
  test.use({ viewport: { width: 768, height: 1024 } });

  // The bar is a line taller while it says what just happened, and Undo is in
  // that line: a toast raised by the same press used to sit on it.
  test("a toast stays clear of the bar's Undo", async ({ page }) => {
    // Enough cards that the bar rides the bottom of the screen over them.
    await reseed(page, {
      ownedCards: ids(40),
      savedDecks: [{ name: 'Traps', cards: [30, 30, 40, 40, 41, 41, 42, 42, 1, 1] }],
    });
    await openDeckBuilder(page);
    await page.locator('[data-deck-panel]').getByRole('button', { name: 'Traps', exact: true }).click();
    await page.evaluate(() => window.scrollTo(0, 0));
    const toast = page.locator('.toast-viewport > li').first();
    await expect(toast).toBeVisible(SLOW);
    const bar = page.locator('[data-deck-bar]');
    await expect(bar.locator('[data-deck-strip]')).toBeVisible();
    await expect.poll(async () => {
      const t = await toast.boundingBox();
      const b = await bar.boundingBox();
      return b.y + b.height <= 1024 && t.y + t.height <= b.y;
    }, { message: 'toast covers the deck bar' }).toBe(true);
  });
});

test.describe('deck shape and sort on a desktop', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('the shape is in words for a screen reader, follows the deck, and warns only of what is so', async ({ page }) => {
    await reseed(page, { savedDecks: [{ name: 'Traps', cards: [30, 30, 40, 40, 41, 41, 42, 42, 1, 1] }] });
    await openDeckBuilder(page);
    const words = page.locator('[data-deck-shape] p.sr-only').first();
    const kinds = await page.evaluate(async () => {
      const { ALL_CARDS } = await import('/src/stores/gameStore.js');
      const deck = JSON.parse(localStorage.getItem('terrible-teddies-storage')).state.currentDeck;
      const n = { action: 0, trap: 0, special: 0 };
      for (const id of deck) n[ALL_CARDS.find((c) => c.id === id).type] += 1;
      return n;
    });
    const s = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
    await expect(words).toContainText(`${s(kinds.action, 'bear')}, ${s(kinds.trap, 'trap')}, ${s(kinds.special, 'special')}.`);
    await expect(page.locator('[data-deck-shape] [data-brick]')).toHaveCount(10);
    await expect(page.locator('[data-deck-warnings]')).toHaveCount(0);

    await removeFirstCard(page);
    await expect(page.locator('[data-deck-shape] [data-brick]')).toHaveCount(9);
    await expect(words).not.toContainText(`${s(kinds.action, 'bear')}, ${s(kinds.trap, 'trap')}, ${s(kinds.special, 'special')}.`);

    await page.locator('[data-deck-panel]').getByRole('button', { name: 'Traps', exact: true }).click();
    await expect(page.locator('[data-warning="fewBears"]')).toHaveText("Only 2 bears. Traps and specials can't attack.");
    await page.locator('[data-deck-panel]').getByRole('button', { name: 'Clear', exact: true }).click();
    await expect(words).toHaveText('No cards in the deck yet.');
    await expect(page.locator('[data-deck-warnings]')).toHaveCount(0);
  });

  test('the pool sorts, and this device remembers how', async ({ page }) => {
    await reseed(page, { ownedCards: ids(40) });
    await openDeckBuilder(page);
    const shown = () => page.locator('[data-pool-cell] [role="button"]').evaluateAll((els) =>
      els.map((el) => el.getAttribute('aria-label').replace(/^Add (.+) to deck$/, '$1')));
    const costs = async () => {
      const list = await shown();
      return page.evaluate(async (names) => {
        const { ALL_CARDS } = await import('/src/stores/gameStore.js');
        return names.map((n) => ALL_CARDS.find((c) => c.name === n).cost);
      }, list);
    };
    const house = await shown();
    const select = page.getByRole('combobox', { name: 'Sort cards' });
    await select.selectOption({ label: 'Cheapest first' });
    const cheap = await costs();
    expect(cheap).toEqual([...cheap].sort((a, b) => a - b));
    await select.selectOption({ label: 'A to Z' });
    const named = await shown();
    expect(named).toEqual([...named].sort((a, b) => a.localeCompare(b, 'en')));
    expect(sorted(named)).toEqual(sorted(house));

    await page.getByRole('button', { name: '← Menu' }).click();
    await openDeckBuilder(page);
    await expect(select).toHaveValue('name');
    expect(await shown()).toEqual(named);
  });
});
