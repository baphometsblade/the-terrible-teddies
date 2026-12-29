import AxeBuilder from '@axe-core/playwright';
import { expect, test, seedSignedIn, stubSupabase, SLOW } from './helpers/session.js';
import { cardsFor } from '../src/lib/pvp/decks.js';
import { packHouseLog, packLog } from '../src/lib/replay/codec.js';
import { createMatch, applyIntent } from '../src/lib/combat/engine.js';
import { HOUSE_ENGINE_VERSION } from '../src/lib/houseEngine.js';
import { createHouseFight } from '../src/lib/houseBattle.js';
import { rewardCatalog } from '../src/lib/houseCards.js';
import { fuzzFight } from '../src/lib/houseFuzz.js';

const ids = [1, 2, 3, 4, 5, 6, 30, 40, 41, 42];

function sampleLog() {
  const deckA = cardsFor(ids);
  const deckB = cardsFor(ids);
  const rules = { id: 'standard', hp: 0, energy: 0, damage: 0 };
  let state = createMatch({ seed: 4, deckA, deckB, nameA: 'Ada', nameB: 'Bea', rules, first: 'a' });
  const actions = [];
  const push = (seat, intent) => {
    const next = applyIntent(state, { seat, intent });
    state = next.state;
    actions.push({ seat, intent });
  };
  push('a', { type: 'mulligan', toss: [] });
  push('b', { type: 'mulligan', toss: [] });
  push('a', { type: 'end' });
  push('b', { type: 'end' });
  return packLog({ seed: 4, deckA, deckB, rules, names: ['Ada', 'Bea'], kind: 'pvp', actions });
}

test('replay controls step, scrub, and change speed', async ({ page }) => {
  const log = sampleLog();
  await stubSupabase(page);
  await seedSignedIn(page);
  await page.addInitScript((tape) => {
    sessionStorage.setItem('tt-replay', JSON.stringify(tape));
  }, log);
  await page.goto('/');
  await expect(page.getByRole('dialog', { name: 'Watch it back' })).toBeVisible(SLOW);
  const root = page.locator('[data-replay-root]');
  await expect(root).toHaveAttribute('data-frame', '0');
  await page.getByRole('button', { name: 'On a beat' }).click();
  await expect(root).toHaveAttribute('data-frame', '1');
  await page.getByRole('button', { name: 'Back a beat' }).click();
  await expect(root).toHaveAttribute('data-frame', '0');
  await page.locator('#replay-scrub').fill('3');
  await expect(root).toHaveAttribute('data-frame', '3');
  await page.getByRole('button', { name: '2x' }).click();
  await page.getByRole('button', { name: 'Play the night' }).click();
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('dialog', { name: 'Watch it back' })).toHaveCount(0);
});

// A deal in which Chuck has something down by his second turn, and swings it.
const DECK = [1, 3, 5, 9, 10, 17, 40, 41, 44, 30];
const CREW = [101, 102, 103, 104, 105, 106, 108, 2];
const DEAL = {
  player_ids: DECK, opponent_ids: CREW, difficulty: 'hard', rule: 'standard', modifier: null,
};

function houseLog() {
  return packHouseLog({
    seed: 26,
    engine: HOUSE_ENGINE_VERSION,
    deal: DEAL,
    names: ['Ada', 'Chuck'],
    kind: 'house',
    actions: [{ t: 'mulligan', toss: [] }, { t: 'end' }, { t: 'end' }, { t: 'concede' }],
  });
}

test('a house night the server dealt plays back beat by beat', async ({ page }) => {
  const log = houseLog();
  expect(log?.walk).toBe('house');
  await stubSupabase(page);
  await seedSignedIn(page);
  await page.addInitScript((tape) => {
    sessionStorage.setItem('tt-replay', JSON.stringify(tape));
  }, log);
  await page.goto('/');
  const dialog = page.getByRole('dialog', { name: 'Watch it back' });
  await expect(dialog).toBeVisible(SLOW);
  await expect(page.getByRole('heading', { name: 'Watch the house night' })).toBeVisible();
  const root = page.locator('[data-replay-root]');
  const caption = root.locator('[data-caption]');
  await expect(root).toHaveAttribute('data-frame', '0');
  await expect(caption).toHaveText('');
  await page.getByRole('button', { name: 'On a beat' }).click();
  await expect(root).toHaveAttribute('data-frame', '1');
  await expect(caption).toHaveText('Ada keeps the hand.');
  await expect(page.locator('#replay-scrub')).toHaveAttribute('aria-valuetext', /^Beat 2 of \d+$/);
  await expect(page.getByText(/left in the deck/)).toBeVisible();
  await page.getByRole('button', { name: 'Last beat' }).click();
  await expect(root).toHaveAttribute('data-frame', await page.locator('#replay-scrub').getAttribute('max'));
  await page.getByRole('button', { name: 'First beat' }).click();
  await expect(root).toHaveAttribute('data-frame', '0');
  await page.getByRole('button', { name: 'Back a beat' }).click();
  await expect(root).toHaveAttribute('data-frame', '0');

  // End Turn is one press on the board. Watched back, what Chuck did with his
  // turn is there to see, a beat at a time.
  const last = Number(await page.locator('#replay-scrub').getAttribute('max'));
  const said = [];
  for (let beat = 1; beat <= last; beat += 1) {
    await page.keyboard.press('ArrowRight');
    await expect(root).toHaveAttribute('data-frame', String(beat));
    said.push(await caption.textContent());
  }
  expect(said).toContain("Chuck's turn.");
  expect(said.filter((line) => /^Chuck plays /.test(line)).length, said.join('\n')).toBeGreaterThan(0);
  expect(said.filter((line) => / hits Ada for \d+\.$/.test(line)).length, said.join('\n')).toBeGreaterThan(0);
  expect(said.at(-1)).toBe('Ada concedes. That is a loss.');

  // From the last beat, Play starts the night over.
  await page.getByRole('button', { name: 'Play the night' }).click();
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
  await expect.poll(async () => Number(await root.getAttribute('data-frame'))).toBeLessThan(last);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

// A whole fight, played by somebody who takes any legal move: full tables on
// both sides, hands that come and go, and every kind of line under them.
function longNight(seed = 5) {
  const cards = (ids) => ids.map((id) => rewardCatalog().find((card) => card.id === id));
  const { state } = fuzzFight(seed, {
    engine: HOUSE_ENGINE_VERSION,
    deal: () => createHouseFight({
      seed, engine: HOUSE_ENGINE_VERSION, playerCards: cards(DECK), opponentCards: cards(CREW),
      difficulty: DEAL.difficulty, ruleId: DEAL.rule, nightly: null,
    }),
  });
  return packHouseLog({
    seed, engine: HOUSE_ENGINE_VERSION, deal: DEAL, names: ['Unprintable Nigel', 'Chuck'], kind: 'house', actions: state.actions,
  });
}

// Watching is the point, so nothing has to be scrolled to while a night plays:
// Chuck's row, the line and the player's row stay over the controls, and the
// controls stay where the finger is, whatever a beat deals or clears.
for (const [width, height] of [[390, 844], [390, 664], [320, 568], [1280, 720]]) {
  test(`both sides of the table and the controls fit the screen on every beat, at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await stubSupabase(page);
    await seedSignedIn(page);
    await page.addInitScript((tape) => {
      sessionStorage.setItem('tt-replay', JSON.stringify(tape));
    }, longNight());
    await page.goto('/');
    const root = page.locator('[data-replay-root]');
    await expect(root).toBeVisible(SLOW);
    const scrub = page.locator('#replay-scrub');
    const last = Number(await scrub.getAttribute('max'));
    expect(last).toBeGreaterThan(20);
    const seen = [];
    for (let beat = 0; beat <= last; beat += 1) {
      await scrub.fill(String(beat));
      await expect(root).toHaveAttribute('data-frame', String(beat));
      seen.push(await page.evaluate(() => {
        const box = (selector) => document.querySelector(`[data-replay-root] ${selector}`).getBoundingClientRect();
        const play = box('[data-play]');
        return {
          theirs: box('[data-row="b"]').top,
          line: box('[data-caption]').bottom,
          mine: box('[data-row="a"]').bottom,
          bar: box('[data-transport]').top,
          play: `${Math.round(play.left)},${Math.round(play.top)}`,
          foot: box('#replay-scrub').bottom,
          wide: document.documentElement.scrollWidth,
        };
      }));
    }
    for (const [beat, at] of seen.entries()) {
      const where = `beat ${beat}: ${JSON.stringify(at)}`;
      expect(at.theirs, where).toBeGreaterThanOrEqual(0);
      expect(at.line, where).toBeLessThanOrEqual(at.bar);
      expect(at.mine, where).toBeLessThanOrEqual(at.bar);
      expect(at.foot, where).toBeLessThanOrEqual(height);
      expect(at.wide, where).toBeLessThanOrEqual(width);
    }
    expect([...new Set(seen.map((at) => at.play))]).toHaveLength(1);
  });
}

// The star and the shares are under the controls, and a refusal is answered
// there: over the table it was off the top of a phone.
for (const [width, height] of [[390, 664], [320, 568]]) {
  test(`a refused star is answered where it was pressed, at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await stubSupabase(page);
    await page.route('**testproject.supabase.co/functions/v1/replay', (route) => route.fulfill({
      json: route.request().postDataJSON()?.op === 'open'
        ? { ok: true, id: '22222222-2222-4222-8222-222222222222', kind: 'house', privacy: 'public', starred: false, mine: true, share_code: 'abc', log: longNight() }
        : { ok: false, error: 'full' },
    }));
    await seedSignedIn(page);
    await page.goto('/?replay=abc');
    const dialog = page.getByRole('dialog', { name: 'Watch it back' });
    await dialog.locator('#replay-scrub').fill('18', SLOW);
    await dialog.getByRole('button', { name: 'Star it' }).click();
    const word = dialog.getByText('The bar will not keep any more nights for you.');
    await expect(word).toBeInViewport({ ratio: 1 });
    for (const control of await dialog.getByRole('button').all()) {
      const box = await control.boundingBox();
      expect(Math.min(box.width, box.height), await control.textContent()).toBeGreaterThanOrEqual(43.9);
    }
    const results = await new AxeBuilder({ page }).include('[role="dialog"]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
  });
}

// The board's own way in: a dealt fight, given up, and the slip's button. It
// is the player's hundredth, so an achievement's toast is up over the dialog.
for (const [width, height] of [[390, 844], [320, 568]]) {
  test(`a fight just played is watched back from the page, its Close clear of a toast, at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await stubSupabase(page);
    await page.route('**testproject.supabase.co/functions/v1/verify-house-reward', async (route) => {
      const body = route.request().postDataJSON();
      await route.fulfill({
        json: body?.op === 'issue'
          ? {
            // Of the fight that was asked for, or the board deals its own.
            ok: true, ticket_id: '11111111-1111-4111-8111-111111111111', seed: 26, kind: 'house',
            deal: {
              ...DEAL, player_ids: body.player_ids, difficulty: body.difficulty, rule: body.rule,
              nightly: null, crew: 'the Proof Crew', engine: HOUSE_ENGINE_VERSION,
            },
          }
          : { ok: true, won: false, counted: true, replay: false, coins: 5, xp: 20 },
      });
    });
    // The bar keeps the night and then stops answering: the tape is in the page.
    await page.route('**testproject.supabase.co/functions/v1/replay', async (route) => {
      if (route.request().postDataJSON()?.op === 'save') await route.fulfill({ json: { ok: true, id: '22222222-2222-4222-8222-222222222222' } });
      else await route.abort();
    });
    await seedSignedIn(page);
    await page.addInitScript(() => {
      const save = JSON.parse(localStorage.getItem('terrible-teddies-storage'));
      save.state.totalBattles = 99;
      localStorage.setItem('terrible-teddies-storage', JSON.stringify(save));
    });
    await page.goto('/');
    await page.getByRole('button', { name: 'Battle', exact: true }).click();
    await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
    await page.getByRole('button', { name: 'Concede', exact: true }).click();
    await page.getByRole('button', { name: 'Concede — counts as a loss' }).click();

    const watch = page.getByRole('button', { name: 'Watch it back' });
    await expect(watch).toBeVisible(SLOW);
    // One brass button on the result, and it is Play Again.
    await expect(page.getByRole('dialog', { name: 'Defeat' }).locator('button.btn-brass')).toHaveText(['Play Again']);
    await watch.click();
    const dialog = page.getByRole('dialog', { name: 'Watch it back' });
    await expect(dialog).toBeVisible(SLOW);
    await expect(dialog.locator('.felt-table')).toBeVisible();
    await expect(dialog.getByText('Could not reach the bar')).toHaveCount(0);

    const toast = page.locator('.toast-viewport > li').first();
    await expect(toast).toBeVisible(SLOW);
    const close = dialog.getByRole('button', { name: 'Close' });
    await expect.poll(async () => {
      const [over, under] = [await toast.boundingBox(), await close.boundingBox()];
      return Boolean(over && under) && (over.x + over.width <= under.x || over.y + over.height <= under.y);
    }).toBe(true);
    await close.click();
    await expect(dialog).toHaveCount(0);
  });
}

test('replay dialog is modal, marks active speed with aria-pressed, and closes on Escape', async ({ page }) => {
  const log = sampleLog();
  await stubSupabase(page);
  await seedSignedIn(page);
  await page.addInitScript((tape) => {
    sessionStorage.setItem('tt-replay', JSON.stringify(tape));
  }, log);
  await page.goto('/');
  const dialog = page.getByRole('dialog', { name: 'Watch it back' });
  await expect(dialog).toBeVisible(SLOW);
  await expect(dialog).toHaveAttribute('aria-modal', 'true');
  await expect(page.getByRole('button', { name: '1x' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: '2x' })).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: '2x' }).click();
  await expect(page.getByRole('button', { name: '2x' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: '1x' })).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});
