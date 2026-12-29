import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  EASY_NEW_PLAYER_SEEDS, HOUSE_POLICIES, STARTER_DECK_IDS, easyNewPlayerWinRate, playHouseFight, simulateHouseFights,
} from './houseSim.js';

describe('house fight simulation', () => {
  it('plays the deck a new save starts with', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/stores/gameStore.js'), 'utf8');
    const listed = src.match(/currentDeck:\s*\[([^\]]+)\]/)[1]
      .split(',')
      .map((part) => Number(part.trim()));
    expect(listed).toEqual([...STARTER_DECK_IDS]);
  });

  it('repeats a seeded fight exactly', () => {
    const a = playHouseFight({ seed: 7, difficulty: 'normal', policy: 'competent' });
    const b = playHouseFight({ seed: 7, difficulty: 'normal', policy: 'competent' });
    expect(a).toEqual(b);
    expect(a.ok).toBe(true);
    expect(['win', 'fatigue', 'combat', 'time']).toContain(a.reason);
  });

  it('keeps the new-player easy win rate from falling back under 45%', () => {
    const rate = easyNewPlayerWinRate();
    expect(EASY_NEW_PLAYER_SEEDS).toHaveLength(40);
    expect(rate).toBeGreaterThanOrEqual(0.45);
    expect(rate).toBeLessThanOrEqual(0.62);
  });

  // His energy was 1 for the whole fight and most of his crew cost 2, so from
  // about turn 4 he passed with cards in his deck, and looked broken.
  it('keeps Chuck playing on Easy, and the player who knows the game winning it', () => {
    const [fresh, regular] = simulateHouseFights({ fights: 60, difficulties: ['easy'] });
    expect([fresh.policy, regular.policy]).toEqual(HOUSE_POLICIES);
    for (const row of [fresh, regular]) {
      expect(row.foeTurns, row.policy).toBeGreaterThan(200);
      expect(row.passShare, `${row.policy}: turns he passes with cards left`).toBeLessThan(0.25);
    }
    expect(fresh.winRate).toBeGreaterThanOrEqual(0.45);
    expect(fresh.winRate).toBeLessThanOrEqual(0.62);
    expect(regular.winRate).toBeGreaterThan(0.9);
  });

  it('counts a pass as he made it: nothing played, nothing swung, cards still in the deck', () => {
    const [old] = simulateHouseFights({ fights: 60, policies: ['competent'], difficulties: ['easy'], engine: 2 });
    expect(old.passShare).toBeGreaterThan(0.5);
  });
});
