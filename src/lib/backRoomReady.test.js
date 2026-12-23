import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ACHIEVEMENTS, ALL_CARDS, useGameStore } from '@/stores/gameStore';
import { NAUGHTY_LIST_SEASON } from '@/data/naughtyList';
import { applySeasonSnapshot, resetSeasonSnapshot, visibleSeasons } from './seasons';
import { backRoomReady, openNight } from './backRoomReady';
import { LEVEL_TRACK } from './levelTrack';
import { PLAQUES } from './plaques';
import { STORY_CHAPTERS } from './storyCampaign';
import { SEASON_QUESTS } from './seasonQuests';
import { CRAWL_UNLOCK_BATTLES } from './convenience';

// The list against the store, both ways: what the Back Room is said to owe is
// paid by its claim, in the amount said, and what is not on the list is
// refused. A change to the track, the plaques, the story, the crawl, the
// quests or the catch-up that this list does not follow fails here rather
// than as a badge a player taps for nothing.

const get = () => useGameStore.getState();
const at = (y, m, d, h = 12, min = 0) => new Date(y, m - 1, d, h, min);
const list = () => backRoomReady(get(), new Date(), visibleSeasons());

const CLAIMS = {
  quest: (id) => get().claimSeasonQuest(id),
  crawl: () => get().claimBarCrawl(),
  level: (id) => get().claimLevelReward(id),
  plaque: (id) => get().claimPlaque(id),
  chapter: (id) => get().claimStory(id),
  catchup: () => get().claimCatchUp(),
};

// Everything the room could ever list.
const EVERYTHING = [
  ...SEASON_QUESTS.map((q) => ({ kind: 'quest', id: q.id })),
  { kind: 'crawl', id: 'crawl' },
  ...LEVEL_TRACK.map((row) => ({ kind: 'level', id: row.level })),
  ...PLAQUES.map((row) => ({ kind: 'plaque', id: row.id })),
  ...STORY_CHAPTERS.map((row) => ({ kind: 'chapter', id: row.id })),
  { kind: 'catchup', id: 'catchup' },
];
const key = (thing) => `${thing.kind}:${thing.id}`;

const season = (status) => applySeasonSnapshot({
  serverNow: '2026-12-10T12:00:00.000Z', seasons: [{ ...NAUGHTY_LIST_SEASON, status }], loaded: true, previewId: '',
});

const PLAYERS = {
  'a new save': {},
  'a first week': { level: 3, totalBattles: 4, totalWins: 2, weekBattles: 4, weekWins: 2, weekDamage: 90, weekCards: 14 },
  'the crawl done, the walk still on': {
    level: 1, totalBattles: 9, weekBattles: 9, weekWins: 9, weekDamage: 999, weekCards: 99,
    crawlGateUntil: at(2026, 12, 10, 15).getTime(),
  },
  'a regular, party on': {
    level: 27, totalBattles: 200, totalWins: 120, bestWinStreak: 11, totalDamageDealt: 9000,
    ownedCards: ALL_CARDS.map((c) => c.id), weekBattles: 20, weekWins: 12, weekDamage: 900, weekCards: 120,
    firstSeenDate: at(2026, 8, 1).toDateString(),
    seasonQuest: { seasonId: 'naughty-list', wins: 99, cards: 99, packs: 99, claimed: [] },
    status: 'active',
  },
  'the same regular, before the party opens': {
    level: 27, totalBattles: 200, totalWins: 120,
    seasonQuest: { seasonId: 'naughty-list', wins: 99, cards: 99, packs: 99, claimed: [] },
    status: 'upcoming',
  },
  'some of it already claimed': {
    level: 12, totalBattles: 40, totalWins: 22, totalDamageDealt: 900,
    claimedLevelRewards: LEVEL_TRACK.slice(0, 4).map((row) => row.level),
    claimedPlaques: [PLAQUES[0].id], claimedChapters: [STORY_CHAPTERS[0].id],
  },
};

const seat = ({ status, ...save }) => {
  if (status) season(status);
  // Their achievements are paid already: a claim that lands one pays for it in
  // the same breath, and that is not the room's money.
  useGameStore.setState({ coins: 0, cardPacks: 0, completedAchievements: ACHIEVEMENTS.map((a) => a.id), ...save });
  // As the room does on the way in: a week with no stamp is stamped, and
  // keeps its numbers.
  get().syncPeriods();
};

describe('what the Back Room owes', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at(2026, 12, 10));
    localStorage.clear();
    resetSeasonSnapshot();
    useGameStore.setState(useGameStore.getInitialState(), true);
  });
  afterEach(() => { vi.useRealTimers(); resetSeasonSnapshot(); });

  for (const [who, save] of Object.entries(PLAYERS)) {
    it(`is exactly what the store pays: ${who}`, () => {
      seat(save);
      // Asked one by one, each from the same save: a claim must not be able to
      // hide a mistake in the next one.
      const start = get();
      const listed = new Map(list().map((thing) => [key(thing), thing]));
      for (const thing of EVERYTHING) {
        useGameStore.setState(start, true);
        const before = get();
        const paid = CLAIMS[thing.kind](thing.id);
        const said = listed.get(key(thing));
        expect(Boolean(paid), key(thing)).toBe(Boolean(said));
        if (!said) continue;
        expect(get().coins - before.coins, key(thing)).toBe(said.coins);
        expect(get().cardPacks - before.cardPacks, key(thing)).toBe(said.packs);
      }
      expect([...listed.keys()].every((k) => EVERYTHING.some((thing) => key(thing) === k))).toBe(true);
    });
  }

  it('runs dry when everything on it has been claimed', () => {
    seat(PLAYERS['a regular, party on']);
    const first = list();
    expect(new Set(first.map((thing) => thing.kind))).toEqual(new Set(['quest', 'crawl', 'level', 'plaque', 'chapter', 'catchup']));
    // Closing one chapter opens the next, so a paid-up list can fill again;
    // it has to empty within as many goes as there are chapters.
    for (let round = 0; round < STORY_CHAPTERS.length; round += 1) {
      for (const thing of list()) expect(CLAIMS[thing.kind](thing.id), key(thing)).toBeTruthy();
    }
    expect(list()).toEqual([]);
    expect(get().claimedChapters.length).toBeGreaterThan(1);
  });

  it('is empty for a new save, and does not trip on a missing one', () => {
    seat({});
    expect(list()).toEqual([]);
    expect(backRoomReady(undefined, at(2026, 12, 10))).toEqual([]);
  });

  it('knows the crawl is shut until enough fights', () => {
    seat({ totalBattles: CRAWL_UNLOCK_BATTLES - 1, weekBattles: 9, weekWins: 9, weekDamage: 999, weekCards: 99 });
    expect(list().some((thing) => thing.kind === 'crawl')).toBe(false);
  });
});

describe('the night that is on', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    localStorage.clear();
    resetSeasonSnapshot();
    useGameStore.setState(useGameStore.getInitialState(), true);
  });
  afterEach(() => { vi.useRealTimers(); resetSeasonSnapshot(); });
  const night = () => openNight(get(), new Date(), visibleSeasons());

  // The room's own button is armHouseEvent, and the fight is what spends it.
  it('is open until the player is in, and is not offered again once it is spent', () => {
    vi.setSystemTime(at(2026, 12, 4, 18));
    expect(night().id).toBe('happy_hour');
    expect(get().armHouseEvent().id).toBe('happy_hour');
    expect(night()).toBeNull();
    get().recordBattleResult(true, 10, 0, 30, 1, 0);
    expect(get().eventArmed).toBeNull();
    expect(night()).toBeNull();
    expect(get().armHouseEvent()).toBeNull();
  });

  it('is nothing at an hour with nothing on, as the room has it', () => {
    vi.setSystemTime(at(2026, 12, 2, 12));
    expect(night()).toBeNull();
    expect(get().armHouseEvent()).toBeNull();
  });

  it('is offered at exactly the hours the room will take a yes, all week', () => {
    for (let hour = 0; hour < 24 * 7; hour += 1) {
      vi.setSystemTime(at(2026, 12, 1, hour, 30));
      useGameStore.setState({ eventArmed: null, eventSpent: null });
      const offered = night();
      expect(get().armHouseEvent()?.id ?? null, new Date().toString()).toBe(offered?.id ?? null);
    }
  });
});
