import { expect, test, seedSignedIn, stubSupabase, SLOW } from './helpers/session.js';
import { cardsFor } from '../src/lib/pvp/decks.js';
import { packHouseLog, packLog } from '../src/lib/replay/codec.js';
import { createMatch, applyIntent } from '../src/lib/combat/engine.js';
import { COMBAT_CATALOG } from '../src/lib/combat/catalog.js';
import { OPPONENT_GOONS } from '../src/data/opponentRoster.js';
import { HOUSE_ENGINE_VERSION } from '../src/lib/houseEngine.js';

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

function houseLog() {
  const playerIds = COMBAT_CATALOG.slice(0, 8).map((card) => card.id);
  const opponentIds = OPPONENT_GOONS.slice(0, 4).map((card) => card.id);
  return packHouseLog({
    seed: 11,
    engine: HOUSE_ENGINE_VERSION,
    deal: {
      player_ids: playerIds,
      opponent_ids: opponentIds,
      difficulty: 'easy',
      rule: 'standard',
      modifier: null,
    },
    names: ['Ada', 'Chuck'],
    kind: 'house',
    actions: [{ t: 'mulligan', toss: [] }, { t: 'end' }, { t: 'concede' }],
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
  await expect(root).toHaveAttribute('data-frame', '0');
  await expect(page.getByText(/Beat 1 of /)).toBeVisible();
  await page.getByRole('button', { name: 'On a beat' }).click();
  await expect(root).toHaveAttribute('data-frame', '1');
  await page.getByRole('button', { name: 'Last beat' }).click();
  await expect(root).not.toHaveAttribute('data-frame', '0');
  await page.getByRole('button', { name: 'First beat' }).click();
  await expect(root).toHaveAttribute('data-frame', '0');
  await page.getByRole('button', { name: 'Back a beat' }).click();
  await expect(root).toHaveAttribute('data-frame', '0');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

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
