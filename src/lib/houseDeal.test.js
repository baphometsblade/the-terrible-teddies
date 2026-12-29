import { describe, expect, it } from 'vitest';
import { dailyFightFor } from './dailyFight.js';
import { isWhatWasAsked, prepareHouseDeal } from './houseDeal.js';
import { rewardCatalog } from './houseCards.js';
import { prepareLadderDeal } from './ladderDeal.js';

describe('isWhatWasAsked', () => {
  const ask = { kind: 'house', player_ids: [1, 'lg-2', 30], difficulty: 'easy', rule: 'rough', nightly: null };
  const deal = { player_ids: [1, 'lg-2', 30], difficulty: 'easy', rule: 'rough', nightly: null, opponent_ids: [101] };

  it('knows a deal of the fight that was asked for', () => {
    expect(isWhatWasAsked(deal, ask)).toBe(true);
    expect(isWhatWasAsked({ ...deal, nightly: undefined }, ask)).toBe(true);
  });

  it.each([
    ['another difficulty', { difficulty: 'hard' }],
    ['another house rule', { rule: 'standard' }],
    ['a Nightly', { nightly: '2026-12-29' }],
    ['another deck', { player_ids: [1, 'lg-2', 31] }],
    ['a shorter deck', { player_ids: [1, 'lg-2'] }],
    // The seed shuffles the deck in the order it was sent.
    ['the same deck in another order', { player_ids: ['lg-2', 1, 30] }],
    ['no deck at all', { player_ids: undefined }],
  ])('turns away a deal of %s', (_what, over) => {
    expect(isWhatWasAsked({ ...deal, ...over }, ask)).toBe(false);
  });

  // prepareHouseDeal locks a Nightly on the plain rule, whatever is chalked up.
  it('asks nothing of the house rule on a Nightly, only that it is tonight\'s', () => {
    const tonight = { ...ask, nightly: '2026-12-29' };
    expect(isWhatWasAsked({ ...deal, rule: 'standard', nightly: '2026-12-29' }, tonight)).toBe(true);
    expect(isWhatWasAsked({ ...deal, rule: 'standard', nightly: '2026-12-28' }, tonight)).toBe(false);
    expect(isWhatWasAsked({ ...deal, rule: 'standard' }, tonight)).toBe(false);
  });

  // The server files the id in lower case.
  it('knows a brawl by its match', () => {
    const brawl = { kind: 'ladder', player_ids: [1], match_id: 'AB-1' };
    expect(isWhatWasAsked({ player_ids: [1], match_id: 'ab-1', difficulty: 'normal' }, brawl)).toBe(true);
    expect(isWhatWasAsked({ player_ids: [1], match_id: 'ab-2', difficulty: 'normal' }, brawl)).toBe(false);
    expect(isWhatWasAsked({ player_ids: [2], match_id: 'ab-1', difficulty: 'normal' }, brawl)).toBe(false);
  });

  // What the function locks for an ask has to pass for it, or no fight of that
  // sort would ever be played on the server's deal.
  it('knows every sort of deal the server makes for what was asked', () => {
    const player_ids = [1, 6, 30, 40, 9, 8, 7, 41, 13, 11];
    const now = new Date(2026, 11, 29, 12);
    for (const asked of [
      { ...ask, player_ids, difficulty: 'hard', rule: 'boss' },
      { ...ask, player_ids, nightly: dailyFightFor(now).key },
    ]) {
      const { deal: locked } = prepareHouseDeal({
        seed: 7, playerIds: player_ids, difficulty: asked.difficulty, rule: asked.rule,
        nightlyKey: asked.nightly, catalog: rewardCatalog(), now,
      });
      expect(isWhatWasAsked(JSON.parse(JSON.stringify(locked)), asked)).toBe(true);
    }
    const match_id = '11111111-1111-4111-8111-1111111111AB';
    const { deal: ghost } = prepareLadderDeal({
      matchId: match_id, playerIds: player_ids, ghostDeck: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], catalog: rewardCatalog(),
    });
    expect(isWhatWasAsked(JSON.parse(JSON.stringify(ghost)), { kind: 'ladder', player_ids, match_id })).toBe(true);
  });
});
