import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  EASY_NEW_PLAYER_SEEDS, STARTER_DECK_IDS, easyNewPlayerWinRate, playHouseFight,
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
  });
});
