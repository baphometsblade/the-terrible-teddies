import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  chapterToClose, partyOf, payoutWords, roomClaimCount, roomClaims, takeClaim, takenLine,
} from './backRoomClaims';
import { LEVEL_TRACK } from './levelTrack';
import { PLAQUES } from './plaques';
import { CRAWL_REWARD } from './barCrawl';
import { weekKeyOf } from './questReroll';
import { SEASON_QUESTS } from './seasonQuests';
import { applySeasonSnapshot, resetSeasonSnapshot } from './seasons';
import { ACHIEVEMENTS, useGameStore } from '@/stores/gameStore';

const get = () => useGameStore.getState();
const NOW = new Date(2026, 10, 18, 12, 0); // a Wednesday
const party = { id: SEASON_QUESTS[0].seasonId, status: 'active', name: 'The Naughty List', theme: 'christmas-party' };

describe('what is waiting in the back room', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    localStorage.clear();
    useGameStore.setState(useGameStore.getInitialState(), true);
  });
  afterEach(() => { resetSeasonSnapshot(); vi.useRealTimers(); });

  it('is nothing for a new face', () => {
    expect(roomClaims(get(), { now: NOW })).toEqual([]);
    expect(roomClaimCount(get(), { now: NOW })).toBe(0);
    expect(roomClaims()).toEqual([]);
  });

  it('lists every level reached and not taken, and every plaque with its daily', () => {
    const rows = roomClaims({ ...get(), level: 10, claimedLevelRewards: [2, 5] }, { now: NOW });
    expect(rows.map((row) => row.button)).toEqual(['Take level 3', 'Take level 8', 'Take level 9', 'Take level 10', `Nail up ${PLAQUES[0].name}`]);
    expect(rows.at(-1)).toMatchObject({ kind: 'plaque', coins: PLAQUES[0].coins, daily: 10 });
  });

  // The room may only offer what the store will pay, and the store takes a claim
  // held under either of a row's two names (levelTrack.js, plaques.js).
  it('does not offer a level or a plaque the save holds under its other name', () => {
    const moved = LEVEL_TRACK.find((row) => row.mark !== row.level);
    const others = LEVEL_TRACK.filter((row) => row !== moved).map((row) => row.level);
    const held = { ...get(), level: 14, claimedLevelRewards: [...others, moved.mark], claimedPlaques: [], nailedPlaques: PLAQUES.map((row) => row.id) };
    expect(roomClaims(held, { now: NOW })).toEqual([]);
  });

  it('puts what runs out first', () => {
    const state = {
      ...get(), level: 2, firstSeenDate: new Date(2026, 8, 1).toDateString(),
      totalBattles: 9, weekBattles: 3, weekWins: 2, weekDamage: 90, weekCards: 12,
      seasonQuest: { seasonId: party.id, wins: 1, cards: 0, packs: 0, claimed: [] },
    };
    expect(roomClaims(state, { now: NOW, party }).map((row) => row.kind)).toEqual(['catchup', 'crawl', 'quest', 'level']);
    // A party that is only on its way pays nothing yet.
    expect(roomClaims(state, { now: NOW, party: { ...party, status: 'preview' } }).map((row) => row.kind)).toEqual(['catchup', 'crawl', 'level']);
  });

  it('does not offer a crawl that is still walking, already paid or not open', () => {
    const walked = { ...get(), totalBattles: 9, weekBattles: 3, weekWins: 2, weekDamage: 90, weekCards: 12 };
    const kinds = (patch) => roomClaims({ ...walked, ...patch }, { now: NOW }).map((row) => row.kind);
    expect(kinds({})).toEqual(['crawl']);
    expect(kinds({ crawlClaimedWeek: weekKeyOf(NOW) })).toEqual([]);
    expect(kinds({ totalBattles: 2 })).toEqual([]);
    expect(kinds({ crawlTimer: true, crawlGateUntil: NOW.getTime() + 1000, crawlGatedStop: 'door' })).toEqual([]);
  });

  // The list and the store have to agree, or a row is a button that does
  // nothing. Every row it offers is pressed, twice.
  it('offers only what the store pays, says what it pays, and pays once', () => {
    applySeasonSnapshot({ seasons: [party] });
    useGameStore.setState({
      level: 50, coins: 0, cardPacks: 0, completedAchievements: ACHIEVEMENTS.map((a) => a.id),
      firstSeenDate: new Date(2026, 0, 1).toDateString(),
      totalBattles: 9, weekBattles: 3, weekWins: 2, weekDamage: 90, weekCards: 12,
      seasonQuest: { seasonId: party.id, wins: 9, cards: 99, packs: 9, claimed: [] },
    });
    const rows = roomClaims(get(), { now: NOW, party });
    expect(rows.map((row) => row.kind)).toEqual(['catchup', 'crawl', ...SEASON_QUESTS.map(() => 'quest'),
      ...LEVEL_TRACK.map(() => 'level'), ...PLAQUES.map(() => 'plaque')]);
    for (const row of rows) {
      const before = { coins: get().coins, packs: get().cardPacks };
      expect(takeClaim(get(), row), row.key).toEqual({ coins: row.coins, packs: row.packs });
      expect([get().coins - before.coins, get().cardPacks - before.packs], row.key).toEqual([row.coins, row.packs]);
      expect(takeClaim(get(), row), `${row.key} again`).toBeNull();
    }
    expect(roomClaims(get(), { now: NOW, party })).toEqual([]);
    expect(takeClaim(get(), null)).toBeNull();
  });

  it('counts the chapter that can be closed', () => {
    const state = { ...get(), totalWins: 1, totalBattles: 3, ownedCards: Array.from({ length: 15 }, (_, i) => i + 1) };
    expect(chapterToClose(state).id).toBe('story_first_round');
    expect(roomClaimCount(state, { now: NOW })).toBe(1);
    expect(chapterToClose({ ...state, claimedChapters: ['story_first_round'] })).toBeNull();
  });
});

describe('the words round a claim', () => {
  it('says a payout in words', () => {
    expect(payoutWords(CRAWL_REWARD)).toBe('250 coins and 1 card pack');
    expect(payoutWords({ coins: 1200, packs: 0 })).toBe('1,200 coins');
    expect(payoutWords({ coins: 0, packs: 2 })).toBe('2 card packs');
    expect(payoutWords()).toBe('');
  });

  it('says what was taken and what it paid', () => {
    const said = (kind, id, name) => takenLine({ kind, id, name }, { coins: 40, packs: 0 });
    expect(said('level', 2)).toBe('Level 2 taken. 40 coins.');
    expect(said('plaque', 'plaque_10', 'Third Date')).toBe('Third Date is on the wall. 40 coins.');
    expect(said('quest', 'nl-stay', 'Stay for the speech')).toBe('Stay for the speech, paid. 40 coins.');
    expect(said('crawl')).toBe('Crawl finished. 40 coins.');
    expect(said('catchup')).toBe('Catch-up round. 40 coins.');
  });

  it('finds the party that is on or coming', () => {
    expect(partyOf([{ status: 'over' }, party])).toBe(party);
    expect(partyOf(null)).toBeNull();
  });
});
