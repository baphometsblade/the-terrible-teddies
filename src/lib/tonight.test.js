import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ALL_CARDS, SHOP_ITEMS, useGameStore } from '@/stores/gameStore';
import { evergreenCards } from '@/data/seasonsCatalog';
import { NAUGHTY_LIST_SEASON } from '@/data/naughtyList';
import { ALL_CLEAR_BONUS, challengesReady, getDailyChallenges } from '@/stores/challenges';
import { visibleChallenges } from './questReroll';
import { BATTLE_PASS_REWARDS, countReadyRewards, passOf } from './battlePass';
import { localDateKey, previousLocalDate } from './dailyFight';
import { CHRISTMAS_PARTY, HOUSE_EVENTS } from './houseEvents';
import { LEVEL_TRACK } from './levelTrack';
import { EARNED_OPENS_PER_DAY } from './packEconomy';
import { PLAQUES } from './plaques';
import {
  BACK_ROOM_TITLES, COIN_WORTH, QUIET_LINES, QUIET_MAX, STAR_SET_PAYS, TONIGHT_COPY, TONIGHT_HEADING,
  TONIGHT_QUIP_MAX, TONIGHT_SUB, TONIGHT_TITLE_MAX, menuFacts, msToNextNight, nightKey, nightTerms,
  payWords, tileBadges, tonightAll, tonightList, worthOf,
} from './tonight';
import { getCurrentSeason } from '@/utils/season';

const get = () => useGameStore.getState();
const at = (y, m, d, h = 12, min = 0) => new Date(y, m - 1, d, h, min);
const CARDS = evergreenCards(ALL_CARDS);
const commons = CARDS.filter((card) => card.rarity === 'common');
// The first and the last thing a level pays for, wherever they sit.
const [FIRST_LEVEL, LAST_LEVEL] = [LEVEL_TRACK[0].level, LEVEL_TRACK.at(-1).level];

// A Wednesday at noon: no Stag Do, no Happy Hour, nothing on in the back.
const NOON = at(2026, 12, 2);
const TODAY = NOON.toDateString();
const YESTERDAY = at(2026, 12, 1).toDateString();
const facts = (now = NOON, seasons = []) => menuFacts(get(), { now, seasons, cards: CARDS });
const ids = (now) => tonightList(facts(now)).map((item) => item.id);

// A save with nothing waiting anywhere: the gift taken, the Nightly sat, the
// free tier claimed, the packs open.
const SETTLED = {
  lastLoginDate: TODAY, dailyKey: localDateKey(NOON), dailyResult: 'loss', dailyStreak: 0,
  claimedBattlePassRewards: { free: [1], premium: [] }, seasonXP: 0, hasBattlePassPremium: false,
  cardPacks: 0, premiumPacks: 0, legendaryPacks: 0, level: 1,
};

// A settled save, and then what the test adds to it.
const seat = (save = {}) => {
  useGameStore.setState(useGameStore.getInitialState(), true);
  useGameStore.setState(SETTLED);
  // As the menu does on the way in.
  get().syncPeriods();
  get().syncSeason();
  useGameStore.setState({ ...SETTLED, ...save });
};
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOON);
  localStorage.clear();
  seat();
});
afterEach(() => vi.useRealTimers());

// Every way the strip can have something to say, and the claim or the screen
// behind it. `gone` does what the screen does, by the store, and the item
// has to leave with it.
const tiers = (n) => BATTLE_PASS_REWARDS.slice(0, n).map((r) => r.tier);
const DAILIES = { todayWins: 99, todayBattles: 99, todayDamageDealt: 9999, todayCardsPlayed: 999, dailyStatsDate: TODAY };
const CASES = {
  gift: { save: { lastLoginDate: YESTERDAY }, to: 'daily', gone: () => get().checkDailyLogin() },
  nightstand: { save: { lastBattleDate: YESTERDAY }, to: 'daily', gone: () => get().claimMorningAfter() },
  streak: {
    save: { dailyKey: previousLocalDate(localDateKey(NOON)), dailyResult: 'win', dailyStreak: 4 },
    to: 'nightly', gone: () => useGameStore.setState({ dailyKey: localDateKey(NOON), dailyResult: 'win', dailyStreak: 5 }),
  },
  nightly: {
    save: { dailyKey: null, dailyResult: null }, to: 'nightly',
    gone: () => useGameStore.setState({ dailyKey: localDateKey(NOON), dailyResult: 'loss' }),
  },
  album: {
    save: { ownedCards: commons.map((c) => c.id), claimedSets: [] }, to: 'album',
    gone: () => get().claimCollectionSet('common'),
  },
  backroom: { save: { level: FIRST_LEVEL }, to: 'backroom', gone: () => get().claimLevelReward(FIRST_LEVEL) },
  pass: { save: { claimedBattlePassRewards: { free: [], premium: [] } }, to: 'battlepass', gone: () => get().claimBattlePassTier(1, 'free') },
  challenges: {
    save: { ...DAILIES, claimedChallenges: getDailyChallenges(NOON).map((c) => c.id) }, to: 'challenges',
    gone: () => get().claimChallenge('d_all_bonus'),
  },
  packs: { save: { cardPacks: 1 }, to: 'packs', gone: () => get().openCardPack() },
  short: {
    save: { ownedCards: commons.slice(0, -1).map((c) => c.id) }, to: 'album',
    gone: () => useGameStore.setState({ ownedCards: commons.map((c) => c.id), claimedSets: ['common'] }),
  },
};

describe('what the strip says', () => {
  it('is nothing at all when there is nothing', () => {
    expect(tonightAll(facts())).toEqual([]);
    expect(Object.values(tileBadges(facts())).every((b) => !b?.accent)).toBe(true);
  });

  for (const [id, c] of Object.entries(CASES)) {
    it(`names ${id} while it is there, and drops it once it is done`, () => {
      useGameStore.setState(c.save);
      const said = tonightAll(facts());
      expect(said.map((item) => item.id)).toEqual([id]);
      expect(said[0].to).toBe(c.to);
      expect(said[0].title).toBeTruthy();
      expect(said[0].quip).toBeTruthy();
      c.gone();
      expect(tonightAll(facts()).some((item) => item.id === id)).toBe(false);
    });
  }

  it('names the night that is on, once: not while they are in, and not after', () => {
    const six = at(2026, 12, 2, 18);
    vi.setSystemTime(six);
    expect(tonightAll(facts(six)).map((item) => [item.id, item.to, item.title])).toEqual([['night', 'backroom', 'Happy Hour is on']]);
    expect(tileBadges(facts(six)).backroom).toEqual({ badge: 'On tonight', accent: false });
    get().armHouseEvent();
    expect(tonightAll(facts(six))).toEqual([]);
    expect(tileBadges(facts(six)).backroom).toBeNull();
  });

  it('covers every item it has words for', () => {
    expect(Object.keys({ ...CASES, night: 1 }).sort()).toEqual(Object.keys(TONIGHT_COPY).sort());
  });
});

describe('the order', () => {
  const everything = () => {
    for (const id of ['gift', 'nightstand', 'streak', 'album', 'pass', 'challenges', 'packs']) useGameStore.setState(CASES[id].save);
    useGameStore.setState({ level: FIRST_LEVEL });
  };

  it('is three things at most, however much there is', () => {
    everything();
    expect(tonightAll(facts()).length).toBeGreaterThan(3);
    expect(tonightList(facts())).toEqual(tonightAll(facts()).slice(0, 3));
    expect(tonightList(facts())).toHaveLength(3);
  });

  it('puts what midnight takes first, then what is owed, then what there is to do, then the chase', () => {
    everything();
    const said = tonightAll(facts());
    expect(said.slice(0, 2).map((item) => item.id)).toEqual(['gift', 'streak']);
    const kinds = said.map((item) => item.kind);
    expect([...kinds].sort((a, b) => a - b)).toEqual(kinds);
    expect(said.at(-1).id).toBe('packs');

    seat({ ...CASES.nightly.save, ...CASES.short.save, cardPacks: 2 });
    expect(ids()).toEqual(['nightly', 'packs', 'short']);
  });

  it('puts the bigger claim first', () => {
    // The first level pays less than a finished tier; the whole track, far more.
    useGameStore.setState({ ...CASES.album.save, level: FIRST_LEVEL });
    expect(ids()).toEqual(['album', 'backroom']);
    useGameStore.setState({ level: LAST_LEVEL });
    expect(ids()).toEqual(['backroom', 'album']);
    const said = tonightAll(facts()).filter((item) => item.kind === 1);
    expect(said.map((item) => item.worth)).toEqual([...said.map((item) => item.worth)].sort((a, b) => b - a));
  });

  it('gives Daily Rewards one line, and the room one line', () => {
    useGameStore.setState({ ...CASES.gift.save, ...CASES.nightstand.save });
    expect(ids()).toEqual(['gift']);
    const six = at(2026, 12, 2, 18);
    vi.setSystemTime(six);
    seat({ level: FIRST_LEVEL });
    expect(tonightAll(facts(six)).map((item) => item.id)).toEqual(['backroom']);
  });
});

// Each count is asked of the helper the screen itself uses, so a badge cannot
// say two while the strip says three, nor either say what the screen will not.
describe('agrees with the tiles, and with the screens', () => {
  const TILE_OF = { nightly: 'nightly', challenges: 'challenges', battlepass: 'battlepass', album: 'collection', backroom: 'backroom', packs: 'packs' };

  it('every item but the gifts stands behind a badge on its tile, and an owed one has the trim', () => {
    for (const [id, c] of Object.entries(CASES)) {
      seat(c.save);
      const now = facts();
      const item = tonightAll(now).find((row) => row.id === id);
      if (item.to === 'daily') continue;
      const badge = tileBadges(now)[TILE_OF[item.to]];
      expect(badge?.badge, id).toBeTruthy();
      expect(badge.accent, id).toBe(id !== 'short');
    }
  });

  it('and every tile that is asking for attention is on the list', () => {
    for (const c of Object.values(CASES)) {
      seat(c.save);
      const now = facts();
      const listed = new Set(tonightAll(now).map((item) => TILE_OF[item.to]));
      for (const [tile, badge] of Object.entries(tileBadges(now))) {
        if (badge?.accent) expect(listed.has(tile), tile).toBe(true);
      }
    }
  });

  it('counts the pass and the challenges as those two do', () => {
    useGameStore.setState({ seasonXP: 1e9, hasBattlePassPremium: true, claimedBattlePassRewards: { free: tiers(3), premium: [] }, ...DAILIES });
    const s = get();
    const now = facts();
    expect(now.pass.ready).toBe(countReadyRewards(passOf(s)));
    expect(now.challenges.ready).toBe(challengesReady(visibleChallenges({ questRerolls: s.questRerolls, ...s }), s, s.claimedChallenges));
    expect(tileBadges(now).battlepass.badge).toBe(`${now.pass.ready} ready`);
    expect(tonightAll(now).find((item) => item.id === 'pass').title).toContain(`${now.pass.ready} Battle Pass rewards`);
  });

  it('says what the pass will pay, less anything already owned', () => {
    const card = BATTLE_PASS_REWARDS.find((r) => r.free?.type === 'card' || r.premium?.type === 'card');
    useGameStore.setState({ seasonXP: 1e9, hasBattlePassPremium: true, claimedBattlePassRewards: { free: [], premium: [] } });
    const before = facts().pass.pays;
    expect(before.cards).toBeGreaterThan(0);
    const cardId = [card.free, card.premium].find((r) => r?.type === 'card').cardId;
    useGameStore.setState({ ownedCards: [...get().ownedCards, cardId] });
    expect(facts().pass.pays.cards).toBe(before.cards - 1);
    const exclusive = BATTLE_PASS_REWARDS.flatMap((r) => [r.free, r.premium]).find((r) => r?.type === 'exclusive');
    useGameStore.setState({ unlockedCosmetics: [exclusive.name] });
    expect(facts().pass.pays.cosmetics).toBeLessThan(before.cosmetics);
  });

  it('counts what each finished challenge pays, and the bonus for the lot', () => {
    useGameStore.setState(DAILIES);
    const pays = facts().challenges.pays;
    const each = { coins: 0, gems: 0, xp: 0 };
    for (const c of visibleChallenges({ questRerolls: get().questRerolls, ...get() }).daily) {
      if (c.reward.type in each) each[c.reward.type] += c.reward.amount;
    }
    for (const key of Object.keys(each)) expect(pays[key], key).toBe(each[key] + (ALL_CLEAR_BONUS.daily[key] ?? 0));
  });

  it('claims pay what the strip says they pay', () => {
    const coins = () => get().coins;
    const from = (id) => tonightAll(facts()).find((item) => item.id === id).pays;
    // A gift from the sets book.
    useGameStore.setState(CASES.album.save);
    let was = coins(); let packs = get().cardPacks; let said = from('album');
    get().claimCollectionSet('common');
    expect(said).toBe(payWords({ coins: coins() - was, packs: get().cardPacks - packs }));
    // Hair of the dog.
    seat(CASES.nightstand.save);
    was = coins(); said = from('nightstand');
    get().claimMorningAfter();
    expect(said).toBe(payWords({ coins: coins() - was }));
    // Everything in the back.
    seat({ level: LAST_LEVEL });
    was = coins(); packs = get().cardPacks; said = from('backroom');
    for (const row of LEVEL_TRACK) get().claimLevelReward(row.level);
    for (const plaque of PLAQUES) get().claimPlaque(plaque.id);
    expect(said).toBe(payWords({ coins: coins() - was, packs: get().cardPacks - packs }));
  });

  it('counts a finished tier of stars, which pays too, and what the store pays for it', () => {
    const owned = commons.map((c) => c.id);
    useGameStore.setState({
      ownedCards: owned, claimedSets: ['common'], claimedStarSets: [],
      cardStars: Object.fromEntries(owned.map((id) => [String(id), 1])),
    });
    expect(facts().album.ready).toBe(1);
    expect(tileBadges(facts()).collection).toEqual({ badge: '1 ready', accent: true });
    const before = [get().coins, get().cardPacks];
    expect(get().claimStarSet('common')).toEqual({ ...STAR_SET_PAYS });
    expect([get().coins - before[0], get().cardPacks - before[1]]).toEqual([STAR_SET_PAYS.coins, STAR_SET_PAYS.packs]);
    expect(facts().album.ready).toBe(0);
  });

  // Card Packs refuses an eleventh open in a day: "3 to open" on the tile
  // and in the strip sent the player to a table that would not open one.
  it('does not offer packs the day will not open, and does once it is theirs to', () => {
    useGameStore.setState({ cardPacks: 2, legendaryPacks: 1, earnedOpensToday: EARNED_OPENS_PER_DAY, earnedOpensDay: TODAY });
    expect(get().openCardPack()).toMatchObject({ blocked: 'cap' });
    expect(tonightAll(facts())).toEqual([]);
    expect(tileBadges(facts()).packs).toEqual({ badge: '3 tomorrow', accent: false });
    // Tomorrow, or with Instant open.
    expect(tileBadges(facts(at(2026, 12, 3))).packs).toEqual({ badge: '3 to open', accent: true });
    useGameStore.setState({ instantOpen: true });
    expect(tonightAll(facts()).map((item) => item.title)).toEqual(['3 packs to open']);
    expect(get().openCardPack().blocked).toBeUndefined();
  });

  // One open left and three on the shelf said "3 to open", and the second
  // tap was refused.
  it('counts only the packs the day will still open, down to the last', () => {
    useGameStore.setState({ cardPacks: 3, earnedOpensToday: EARNED_OPENS_PER_DAY - 1, earnedOpensDay: TODAY });
    expect(tileBadges(facts()).packs).toEqual({ badge: '1 to open', accent: true });
    expect(tonightAll(facts()).map((item) => item.title)).toEqual(['1 pack to open']);
    expect(get().openCardPack().blocked).toBeUndefined();
    expect(get().openCardPack()).toMatchObject({ blocked: 'cap' });
    expect(tileBadges(facts()).packs).toMatchObject({ badge: `${get().cardPacks} tomorrow`, accent: false });
    // More held than a whole day will open, from a fresh day.
    useGameStore.setState({ cardPacks: 40, earnedOpensDay: YESTERDAY, earnedOpensToday: 7 });
    expect(facts().packs).toEqual({ held: 40, open: EARNED_OPENS_PER_DAY });
    // And with today's used up, the tile promises what tomorrow will open: it
    // said "40 tomorrow", and "10 to open" in the morning.
    useGameStore.setState({ earnedOpensDay: TODAY, earnedOpensToday: EARNED_OPENS_PER_DAY });
    const tomorrow = facts(at(2026, 12, 3)).packs.open;
    expect(tileBadges(facts()).packs).toEqual({ badge: `${tomorrow} tomorrow`, accent: false });
  });

  it('offers no night the room only previews, and the party while it is on', () => {
    const party = (status) => [{ ...NAUGHTY_LIST_SEASON, status }];
    expect(tonightAll(facts(NOON, party('preview')))).toEqual([]);
    expect(tileBadges(facts(NOON, party('preview'))).backroom).toBeNull();
    expect(tonightAll(facts(NOON, party('active'))).map((item) => item.title)).toEqual([`${CHRISTMAS_PARTY.name} is on`]);
  });

  it('reads an empty state without tripping', () => {
    const now = menuFacts(undefined, { now: NOON });
    expect(tonightList(now).map((item) => item.id)).toEqual(['gift', 'pass', 'nightly']);
    expect(menuFacts({}, { now: NOON })).toEqual(now);
  });
});

describe('what a thing is worth', () => {
  it('is what the Shop asks for it', () => {
    const item = (id) => SHOP_ITEMS.find((row) => row.id === id);
    const bag = item('coins_small');
    expect(COIN_WORTH.packs).toBe(item('pack_1').price);
    expect(COIN_WORTH.gems).toBe(bag.quantity / bag.price);
    expect(COIN_WORTH.legendary).toBe(item('legendary_pack').price * COIN_WORTH.gems);
    expect(worthOf({ coins: 10, packs: 2 })).toBe(10 + 2 * COIN_WORTH.packs);
    expect(worthOf(null)).toBe(0);
  });

  it('is written out plainly, in one order, with the singulars right', () => {
    expect(payWords({ coins: 1, gems: 1, packs: 1, legendary: 1, cards: 1, cosmetics: 1, xp: 5 }))
      .toBe('1 coin, 1 gem, 1 pack, 1 Legendary Pack, 1 card, 1 cosmetic and 5 XP');
    expect(payWords({ coins: 1250, packs: 3 })).toBe('1,250 coins and 3 packs');
    expect(payWords({})).toBe('');
    expect(payWords(null)).toBe('');
  });

  it('says what a night pays in the words its own row uses', () => {
    for (const night of [...HOUSE_EVENTS, CHRISTMAS_PARTY]) {
      expect(nightTerms(night), night.id).toMatch(/^One fight pays .+\.$/);
      expect(night.blurb.endsWith(nightTerms(night)), night.id).toBe(true);
    }
    expect(nightTerms(null)).toBe('One fight pays more.');
  });
});

// The slots: a title is one line of 15px display type and a quip two of 12px
// in 208px, the text column at 320 (e2e/menu.spec.js measures the real thing).
describe('every line fits, and is the House talking', () => {
  const titles = [
    ...[1, 2, 12, 60].flatMap((count) => ['challenges', 'pass', 'album', 'backroom', 'packs'].map((id) => TONIGHT_COPY[id].title({ count }))),
    ...['gift', 'nightstand', 'streak', 'nightly', 'short'].map((id) => TONIGHT_COPY[id].title({})),
    ...[...HOUSE_EVENTS, CHRISTMAS_PARTY].map((night) => TONIGHT_COPY.night.title({ night: night.name })),
    ...Object.values(BACK_ROOM_TITLES).map((title) => title({ id: 100 })),
  ];
  const quips = [
    ...['gift', 'nightstand', 'nightly', 'challenges', 'pass', 'album', 'backroom', 'packs'].map((id) => TONIGHT_COPY[id].quip({})),
    ...[1, 2, 40, 365].map((streak) => TONIGHT_COPY.streak.quip({ streak })),
    ...[...HOUSE_EVENTS, CHRISTMAS_PARTY].map((night) => TONIGHT_COPY.night.quip({ terms: nightTerms(night) })),
  ];
  const chase = CARDS.map((card) => TONIGHT_COPY.short.quip({ card: card.name }));

  it.each([...new Set(titles)].map((t) => [t]))('title: %s', (title) => {
    expect(title.length).toBeLessThanOrEqual(TONIGHT_TITLE_MAX);
    expect(title).not.toMatch(/[.!]$/);
  });
  it.each([...new Set(quips)].map((q) => [q]))('quip: %s', (quip) => {
    expect(quip.length).toBeLessThanOrEqual(TONIGHT_QUIP_MAX);
    expect(quip).toMatch(/\.$/);
  });
  it('the chase, for every card it could name', () => {
    for (const line of chase) expect(line.length, line).toBeLessThanOrEqual(TONIGHT_QUIP_MAX + 8);
  });
  it.each(QUIET_LINES.map((l) => [l]))('quiet: %s', (line) => {
    expect(line.length).toBeLessThanOrEqual(QUIET_MAX);
    expect(line).toMatch(/\.$/);
  });
  it('never shouts, never repeats itself, and has no stray space', () => {
    const all = [...titles, ...quips, ...chase, ...QUIET_LINES, TONIGHT_HEADING, TONIGHT_SUB];
    for (const line of all) {
      expect(line).toBe(line.trim());
      expect(line).not.toMatch(/!|undefined|NaN|\p{Extended_Pictographic}/u);
    }
    expect(new Set(QUIET_LINES).size).toBe(QUIET_LINES.length);
  });
  it('has a title for each kind of thing the room can owe', () => {
    expect(Object.keys(BACK_ROOM_TITLES).sort()).toEqual(['catchup', 'chapter', 'crawl', 'level', 'plaque', 'quest']);
  });
});

describe('the clock', () => {
  it('changes its mind at midnight and at the hour a night starts or ends', () => {
    expect(nightKey(at(2026, 12, 2, 16, 59))).toBe(nightKey(at(2026, 12, 2, 9)));
    expect(nightKey(at(2026, 12, 2, 17))).not.toBe(nightKey(at(2026, 12, 2, 16, 59)));
    expect(nightKey(at(2026, 12, 2, 20))).toBe(nightKey(at(2026, 12, 2, 9)));
    expect(nightKey(at(2026, 12, 3, 0))).not.toBe(nightKey(at(2026, 12, 2, 23, 59)));
  });

  it('is woken exactly then', () => {
    const wake = (now) => new Date(now.getTime() + msToNextNight(now));
    expect(wake(at(2026, 12, 2, 9, 12))).toEqual(at(2026, 12, 2, 17));
    expect(wake(at(2026, 12, 2, 17, 0))).toEqual(at(2026, 12, 2, 20));
    expect(wake(at(2026, 12, 2, 20, 1))).toEqual(at(2026, 12, 3, 0));
    // A Tuesday is Last Orders from midnight to midnight.
    expect(wake(at(2026, 12, 1, 3))).toEqual(at(2026, 12, 2, 0));
    // Never now, whatever the clock says.
    for (let h = 0; h < 48; h += 1) expect(msToNextNight(at(2026, 12, 2, h, 59))).toBeGreaterThanOrEqual(1000);
  });

  // The pass's season turns at midnight UTC, whatever the player's own clock
  // says: ten in the morning in Brisbane, half past five in Kolkata.
  it('wakes for the season, in the middle of the player\'s day', () => {
    const realZone = process.env.TZ;
    try {
      for (const zone of ['Australia/Brisbane', 'Asia/Kolkata', 'America/Los_Angeles']) {
        process.env.TZ = zone;
        const { endDate } = getCurrentSeason(new Date(Date.UTC(2026, 11, 31, 12)));
        const before = new Date(endDate.getTime() - 60_000);
        expect(before.toDateString(), zone).toBe(endDate.toDateString());
        expect(nightKey(endDate), zone).not.toBe(nightKey(before));
        expect(msToNextNight(before), zone).toBe(60_000);
      }
    } finally {
      if (realZone === undefined) delete process.env.TZ;
      else process.env.TZ = realZone;
    }
  });
});
