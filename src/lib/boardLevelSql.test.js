import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { latestFunction } from './migrationSql';
import { BATTLE_XP, getXPForLevel, useGameStore } from '@/stores/gameStore';

// players.experience is the board's scale: a hundred to a level. The game's
// curve is not flat. A replayed fight once added its raw XP to the board's
// number, so forty wins read as level 21 beside a player on level 6. The SQL
// is run against these same figures in scripts/check-migrations.sh.

const pay = latestFunction('apply_verified_house_reward').body;
const progress = latestFunction('economy_progress').body;

const boardAfter = (wins) => {
  let xp = wins * BATTLE_XP.win;
  let level = 1;
  while (xp >= getXPForLevel(level)) {
    xp -= getXPForLevel(level);
    level += 1;
  }
  useGameStore.setState({ level, xp });
  return useGameStore.getState().getLeaderboardExperience();
};

describe('the level the board shows', () => {
  it('is never moved by raw fight XP', () => {
    expect(pay).toContain('public.board_experience(');
    expect(pay).not.toMatch(/COALESCE\(experience, 0\)\s*\+\s*v_xp/);
  });

  it('pays the XP the game pays', () => {
    expect([...pay.matchAll(/v_xp := (\d+)/g)].map(([, xp]) => Number(xp))).toEqual([BATTLE_XP.win, BATTLE_XP.loss]);
  });

  it('climbs on the curve the game climbs', () => {
    const [, base, step] = progress.match(/floor\((\d+) \* power\(([\d.]+)::numeric, v_level - 1\)\)/);
    for (let level = 1; level <= 30; level += 1) {
      expect(Math.floor(Number(base) * Number(step) ** (level - 1)), `level ${level}`).toBe(getXPForLevel(level));
    }
  });

  it('is checked against the figures the game sends', () => {
    const harness = readFileSync(resolve(process.cwd(), 'scripts/check-migrations.sh'), 'utf8');
    const rows = harness.match(/INSERT INTO board_fixture VALUES([^;]*);/)?.[1] ?? '';
    const fixture = [...rows.matchAll(/\((\d+), (\d+)\)/g)].map(([, wins, experience]) => [Number(wins), Number(experience)]);
    expect(fixture.length).toBeGreaterThan(5);
    for (const [wins, experience] of fixture) expect(boardAfter(wins), `${wins} wins`).toBe(experience);
  });
});
