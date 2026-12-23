import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { LEVEL_GOALS, LEVEL_TRACK, levelMark, normalizeLevelClaims, rowClaimed, trackRow } from './levelTrack';
import { PLAQUES, nailedUp, plaqueById } from './plaques';
import { HOUSE_RANKS, houseRank } from './houseRank';
import { ACHIEVEMENTS, BATTLE_XP, getXPForLevel, normalizeSave, useGameStore } from '@/stores/gameStore';

// The track, the plaques, the ranks and the level achievements ran to level 50
// on a curve that takes half as much again for every level, so half of them
// could never be had. These hold what replaced them: everything inside a game
// somebody could play, something close at every stage, and nothing taken from,
// or paid twice to, a player who already had it.

// Where each thing hung before the retune, under the id it still has.
const BEFORE = {
  track: [2, 3, 5, 8, 10, 15, 20, 25, 35, 50],
  plaques: { plaque_10: 10, plaque_25: 25, plaque_50: 50 },
  goals: { level_10: 10, level_25: 25, level_50: 50 },
  ranks: [1, 3, 5, 7, 9, 11, 13, 16, 25, 50],
};

const winsToReach = (level) => {
  let xp = 0;
  for (let l = 1; l < level; l += 1) xp += getXPForLevel(l);
  return Math.ceil(xp / BATTLE_XP.win);
};

describe('what the levels pay', () => {
  const last = Math.max(
    ...LEVEL_TRACK.map((row) => row.level),
    ...PLAQUES.map((plaque) => plaque.level),
    ...Object.values(LEVEL_GOALS),
    ...HOUSE_RANKS.map((rank) => rank.min),
  );

  it('ends where somebody who plays for months can get to', () => {
    expect(winsToReach(last)).toBeGreaterThan(500);   // a boast
    expect(winsToReach(last)).toBeLessThan(1000);     // and not a wall
  });

  it('has something new on every level from 2 to the last', () => {
    for (let level = 2; level <= last; level += 1) {
      const here = [
        trackRow(level) && 'a tab',
        PLAQUES.some((plaque) => plaque.level === level) && 'a plaque',
        Object.values(LEVEL_GOALS).includes(level) && 'an achievement',
        HOUSE_RANKS.some((rank) => rank.min === level) && 'a rank',
      ].filter(Boolean);
      expect(here, `level ${level}`).not.toEqual([]);
    }
  });

  it('asks no more of anything than it did before', () => {
    LEVEL_TRACK.forEach((row) => expect(row.level, `the row marked ${row.mark}`).toBeLessThanOrEqual(row.mark));
    PLAQUES.forEach((plaque) => expect(plaque.level, plaque.id).toBeLessThanOrEqual(BEFORE.plaques[plaque.id]));
    Object.entries(LEVEL_GOALS).forEach(([id, level]) => expect(level, id).toBeLessThanOrEqual(BEFORE.goals[id]));
    HOUSE_RANKS.forEach((rank, i) => expect(rank.min, rank.name).toBeLessThanOrEqual(BEFORE.ranks[i]));
  });

  it('keeps every player on the rank they had, or a higher one', () => {
    const before = (level) => BEFORE.ranks.filter((min) => min <= level).length - 1;
    for (let level = 1; level <= 60; level += 1) {
      expect(HOUSE_RANKS.indexOf(houseRank(level)), `level ${level}`).toBeGreaterThanOrEqual(before(level));
    }
  });

  it('writes the level an achievement asks for from the table', () => {
    for (const [id, level] of Object.entries(LEVEL_GOALS)) {
      expect(ACHIEVEMENTS.find((a) => a.id === id).description).toBe(`Reach level ${level}`);
    }
  });
});

describe('the names the account keeps', () => {
  it('still knows every row by the mark it was sold under', () => {
    expect(LEVEL_TRACK.map((row) => row.mark).sort((a, b) => a - b)).toEqual(BEFORE.track);
    const sql = readFileSync(resolve(process.cwd(), 'supabase/migrations/20261107160000_retention_marks.sql'), 'utf8');
    for (const row of LEVEL_TRACK) expect(sql).toContain(`'${levelMark(row.level)}'`);
  });

  it('still knows the plaques by theirs', () => {
    expect(PLAQUES.map((plaque) => plaque.id)).toEqual(Object.keys(BEFORE.plaques));
  });

  // Otherwise a number in the claim ledger could mean two rows, and claiming one
  // would close the other.
  it('puts no row on the level another row is named after', () => {
    for (const row of LEVEL_TRACK) {
      const named = LEVEL_TRACK.find((other) => other.mark === row.level);
      if (named) expect(named, `level ${row.level}`).toBe(row);
    }
  });
});

describe('a claim made before the retune', () => {
  const get = () => useGameStore.getState();
  // A save from the release before, at each level a real player is on, with every
  // row and plaque it was offered claimed.
  const oldSave = (level) => ({
    level, coins: 0, cardPacks: 0,
    claimedLevelRewards: BEFORE.track.filter((at) => at <= level),
    claimedPlaques: Object.entries(BEFORE.plaques).filter(([, at]) => at <= level).map(([id]) => id),
    completedAchievements: Object.entries(BEFORE.goals).filter(([, at]) => at <= level).map(([id]) => id),
  });

  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 16, 25])('is not offered again at level %i, and what is new there is', (level) => {
    const old = oldSave(level);
    useGameStore.setState(normalizeSave(old));
    for (const row of LEVEL_TRACK) {
      const had = old.claimedLevelRewards.includes(row.mark);
      const receipt = get().claimLevelReward(row.level);
      if (had) expect(receipt, `the row marked ${row.mark} a second time`).toBeNull();
      else if (row.level <= level) expect(receipt, `the row at level ${row.level}`).toMatchObject({ level: row.level });
      else expect(receipt, `the row at level ${row.level} early`).toBeNull();
      expect(get().claimLevelReward(row.level)).toBeNull();
    }
    for (const plaque of PLAQUES) {
      const had = old.claimedPlaques.includes(plaque.id);
      const receipt = get().claimPlaque(plaque.id);
      if (had) expect(receipt, `${plaque.name} a second time`).toBeNull();
      else if (plaque.level <= level) expect(receipt?.id).toBe(plaque.id);
      else expect(receipt, `${plaque.name} early`).toBeNull();
      if (had || plaque.level <= level) expect(get().claimedPlaques, 'off the wall').toContain(plaque.id);
    }
  });

  it('is kept under both its numbers, so neither release sells it again', () => {
    const row = LEVEL_TRACK.find((r) => r.level !== r.mark);
    expect(normalizeLevelClaims([row.mark])).toEqual([row.level, row.mark]);
    expect(normalizeLevelClaims([row.level])).toEqual([row.level, row.mark]);
    // What a tab on the older bundle leaves of the list: the numbers it knows.
    const olderKeeps = normalizeLevelClaims([row.level]).filter((n) => BEFORE.track.includes(n));
    expect(rowClaimed(normalizeLevelClaims(olderKeeps), row)).toBe(true);
    expect(normalizeLevelClaims(['x', 7, null, 99])).toEqual([]);
    expect(normalizeLevelClaims(undefined)).toEqual([]);
  });
});

describe('a plaque the account drops from its copy', () => {
  const get = () => useGameStore.getState();

  // economy_take_upload keeps a plaque only from the level in its id.
  it('is still on the wall when that copy comes back, and is not paid for twice', () => {
    const plaque = PLAQUES.find((p) => p.level < Number(p.id.slice('plaque_'.length)));
    useGameStore.setState(normalizeSave({ level: plaque.level, coins: 0 }));
    expect(get().claimPlaque(plaque.id)).toMatchObject({ id: plaque.id });
    const fromAccount = normalizeSave({ ...get(), claimedPlaques: [] });
    expect(fromAccount.claimedPlaques).toEqual([plaque.id]);
    useGameStore.setState({ ...fromAccount, coins: 0 });
    expect(get().claimPlaque(plaque.id)).toBeNull();
    expect(get().coins).toBe(0);
  });

  it('is nothing for a plaque nobody nailed up, or one there is not', () => {
    expect(nailedUp([], undefined, null)).toEqual([]);
    expect(nailedUp(['plaque_1'], ['plaque_10'])).toEqual(['plaque_10']);
    expect(plaqueById('plaque_1')).toBeNull();
  });
});
