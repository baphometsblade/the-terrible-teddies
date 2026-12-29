import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement, act, Profiler } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'framer-motion';
import { readFileSync } from 'node:fs';
import { ALL_CARDS, useGameStore } from '@/stores/gameStore';
import { BATTLE_PASS_REWARDS, countReadyRewards } from '@/lib/battlePass';
import { getCurrentSeason } from '@/utils/season';
import { BAR_CLOCK, CLOSED_NOTES } from '@/lib/barClock';
import { HERO_LINES, FOOTER_LINES, MENU_GROUPS, SHIPPED_FOOTER, TILE_LINES, streakLine, resetMenuVisits } from '@/lib/menuLines';
import { houseRank } from '@/lib/houseRank';
import { LEVEL_TRACK } from '@/lib/levelTrack';
import { PLAQUES } from '@/lib/plaques';
import { STORY_CHAPTERS } from '@/lib/storyCampaign';
import { evergreenCards } from '@/data/seasonsCatalog';
import { localDateKey, nightlyReturn, previousLocalDate } from '@/lib/dailyFight';
import { getDailyChallenges, weekKeyOf } from '@/stores/challenges';
import { FIRST_NIGHT_COPY } from '@/lib/firstNight';
import { NAUGHTY_LIST_SEASON } from '@/data/naughtyList';
import { applySeasonSnapshot, resetSeasonSnapshot } from '@/lib/seasons';
import MainMenu from './MainMenu';
import BattlePass from './BattlePass';

// The Battle Pass tile was hard-coded to the brass trim the menu reserves for
// "asking for attention", with no badge, so it stayed lit with every tier
// claimed. It now badges the live count, from the helper the pass uses.

let mounted = [];
const render = (Component, props = {}) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  MotionGlobalConfig.skipAnimations = true;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(createElement(Component, { onClose() {}, ...props })));
  mounted.push({ host, root });
  return host;
};
// What on the screen is made of brass, by name.
const brass = (host) => [...host.querySelectorAll('.btn-brass')].map((el) => el.getAttribute('aria-label') || el.textContent);
const passTile = (host) => [...host.querySelectorAll('[role="button"]')].find((el) => el.textContent.startsWith('Battle Pass'));
const passChip = (host) => [...host.querySelectorAll('span')].find((el) => /^\d+ ready$/.test(el.textContent))?.textContent ?? null;

beforeEach(() => {
  localStorage.clear();
  // Every test is a cold launch unless it says otherwise.
  resetMenuVisits();
  // A clean store, not resetProgress: a reset keeps gems, packs, the pass and
  // the claim ledgers, which would leak from one test into the next.
  useGameStore.setState(useGameStore.getInitialState(), true);
  useGameStore.setState({
    seasonKey: getCurrentSeason().key, seasonXP: 0, claimedBattlePassRewards: { free: [], premium: [] },
    hasBattlePassPremium: false, animationsEnabled: false, lastLoginDate: new Date().toDateString(),
  });
});
afterEach(() => {
  for (const { host, root } of mounted) {
    act(() => root.unmount());
    host.remove();
  }
  mounted = [];
  MotionGlobalConfig.skipAnimations = false;
});

describe('the Battle Pass menu tile', () => {
  const cases = [
    ['nothing reached but tier 1', { seasonXP: 0 }],
    ['a few tiers, free track', { seasonXP: 1400, claimedBattlePassRewards: { free: [1, 2], premium: [] } }],
    ['with the pass', { seasonXP: 1400, hasBattlePassPremium: true, claimedBattlePassRewards: { free: [1], premium: [3] } }],
  ];
  for (const [name, state] of cases) {
    it(`badges the same count the pass does: ${name}`, () => {
      useGameStore.setState(state);
      const s = useGameStore.getState();
      const n = countReadyRewards({ seasonXP: s.seasonXP, claimed: s.claimedBattlePassRewards, hasPremium: s.hasBattlePassPremium });
      expect(n).toBeGreaterThan(0);
      const tile = passTile(render(MainMenu));
      expect(tile.className).toContain('trim-brass');
      expect(document.getElementById(tile.getAttribute('aria-describedby')).textContent).toBe(`${n} ready`);
      expect(passChip(render(BattlePass))).toBe(`${n} ready`);
    });
  }

  it('goes quiet once everything reached is claimed', () => {
    const tiers = BATTLE_PASS_REWARDS.map((r) => r.tier);
    useGameStore.setState({ seasonXP: 1e9, claimedBattlePassRewards: { free: tiers, premium: [] } });
    const tile = passTile(render(MainMenu));
    expect(tile.className).not.toContain('trim-brass');
    expect(tile.hasAttribute('aria-describedby')).toBe(false);
    expect(passChip(render(BattlePass))).toBeNull();
  });

  // A save from an ended season: the menu rolls it over before counting,
  // rather than badging tiers the pass would deliver the moment it opened.
  it('counts this season, not the save’s ended one', () => {
    useGameStore.setState({ seasonKey: `season-${getCurrentSeason().number - 1}`, seasonXP: 1e9 });
    const tile = passTile(render(MainMenu));
    expect(useGameStore.getState().seasonKey).toBe(getCurrentSeason().key);
    expect(document.getElementById(tile.getAttribute('aria-describedby')).textContent).toBe('1 ready');
  });
});

// With gems owed after a reversed payment the balance is 0, and the menu
// said "0" while the stores' wallets said what was owed: to a buyer whose
// purchase had just paid that debt, "0" read as gems that never arrived.
describe('the menu gem balance', () => {
  const gemChip = (host) => [...host.querySelectorAll('header .sr-only')].find((el) => /gems/.test(el.textContent))?.parentElement;

  it('shows gems owed as owed, and the balance otherwise', () => {
    useGameStore.setState({ gems: 0, gemDebt: 540 });
    expect(gemChip(render(MainMenu)).textContent).toBe('−540gems owed after a reversed payment');
    useGameStore.setState({ gems: 1250, gemDebt: 0 });
    expect(gemChip(render(MainMenu)).textContent).toBe('1,250gems');
  });
});

// The bar's clock (src/lib/barClock.js): the sign in the hero and the Battle
// button's line both follow the hour on the player's own clock.
describe('the bar clock on the menu', () => {
  const named = (host) => [...host.querySelectorAll('[role="button"]')].find((el) => el.getAttribute('aria-label') === 'Battle');
  const battleLine = (host) => host.querySelector('#menu-battle-line')?.textContent;
  const sign = (host) => host.querySelector('.neon');
  const setHour = (hour, minute = 30) => vi.setSystemTime(new Date(2026, 9, 31, hour, minute));
  const rowOf = (id) => BAR_CLOCK.find((r) => r.id === id);
  // Only Date is faked: the clock is read through it, and nothing else in the
  // menu's render should be touched.
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  });
  const visibility = (state) => {
    Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  };

  // Read from the table (one row per part of the night), at an hour inside
  // each: the next rewrite of the lines moves one file, not this test.
  const NIGHT = [[10, 'early'], [13, 'afternoon'], [17, 'happyHour'], [22, 'late'], [1, 'lastCall'], [3, 'closed']]
    .map(([hour, id]) => {
      const row = BAR_CLOCK.find((r) => r.id === id);
      return [hour, row.sign, row.tone, row.subtitle];
    });
  it.each(NIGHT)('at %i:30 the sign says %s in %s and the Battle line is "%s"', (hour, text, tone, line) => {
    setHour(hour);
    const host = render(MainMenu);
    expect(sign(host).textContent).toBe(text);
    expect(sign(host).getAttribute('data-tone')).toBe(tone);
    expect(battleLine(host)).toBe(line);
  });

  it('flickers at last call and nowhere else, and tapes a note under the closed sign', () => {
    setHour(1);
    expect(sign(render(MainMenu)).hasAttribute('data-flicker')).toBe(true);
    setHour(3);
    const closed = render(MainMenu);
    expect(sign(closed).hasAttribute('data-flicker')).toBe(false);
    expect(sign(closed).getAttribute('data-lit')).toBe('half');
    // One of the notes management leaves, picked once per visit.
    expect(CLOSED_NOTES).toContain(closed.querySelector('.note-taped').textContent);
    for (const hour of [10, 13, 17, 22]) {
      setHour(hour);
      const host = render(MainMenu);
      expect(sign(host).hasAttribute('data-flicker'), `hour ${hour}`).toBe(false);
      expect(host.querySelector('.note-taped'), `hour ${hour}`).toBeNull();
    }
  });

  // The control is still "Battle" to everything that finds it; the clock's
  // line is its description, so a screen reader hears it too.
  it('keeps the control named Battle, and describes it with the line', () => {
    setHour(22);
    const host = render(MainMenu);
    const control = named(host);
    expect(control).toBeTruthy();
    expect(document.getElementById(control.getAttribute('aria-describedby')).textContent).toBe(rowOf('late').subtitle);
  });

  // The sign is a decoration: nothing about it is read or reached, it is only
  // drawn from md up (the tube alone, and only on a tall screen, below lg,
  // where the title leaves little of the corner free), and it is placed
  // absolutely, so it takes no layout (e2e/responsive.spec.js measures the
  // Battle button staying above the fold).
  it('is decoration: hidden from assistive tech, not a control, and out of the layout', () => {
    setHour(3);
    const host = render(MainMenu);
    const root = sign(host).closest('[aria-hidden="true"]');
    expect(root).not.toBeNull();
    expect(root.contains(host.querySelector('.note-taped'))).toBe(true);
    expect(root.querySelector('button, a[href], input, [tabindex]')).toBeNull();
    const classes = root.className.split(/\s+/);
    expect(classes).toEqual(expect.arrayContaining(['hidden', 'lg:block', 'absolute', 'pointer-events-none']));
    // Changed on purpose: the sign is drawn from lg only (a tube under the gear
    // at tablet width read as a label, not a sign; e2e/responsive.spec.js), so
    // the old md/short-screen rules and the note's own max-lg rule are gone.
    expect(classes).not.toContain('md:block');
    // Inside the hero, which is what it is positioned against.
    expect(root.parentElement.className).toContain('relative');
    expect(root.parentElement.querySelector('h1').textContent).toBe('Terrible Teddies');
  });

  it('reads the clock when the menu opens, and again when the tab comes back, and never on a timer', () => {
    const interval = vi.spyOn(globalThis, 'setInterval');
    setHour(17);
    const host = render(MainMenu);
    expect(battleLine(host)).toBe(rowOf('happyHour').subtitle);

    // Time moves on while the menu sits open: nothing is polling, so nothing
    // changes until the player looks again.
    setHour(22);
    expect(battleLine(host)).toBe(rowOf('happyHour').subtitle);
    expect(sign(host).textContent).toBe(rowOf('happyHour').sign);

    // Coming back to the tab re-reads it, and the sign is drawn afresh.
    const before = sign(host);
    visibility('visible');
    expect(battleLine(host)).toBe(rowOf('late').subtitle);
    expect(sign(host).textContent).toBe(rowOf('late').sign);
    expect(sign(host)).not.toBe(before);
    expect(interval).not.toHaveBeenCalled();
  });

  it('does not re-read while the tab is hidden', () => {
    setHour(17);
    const host = render(MainMenu);
    setHour(22);
    visibility('hidden');
    expect(battleLine(host)).toBe(rowOf('happyHour').subtitle);
  });

  // Back in the same part of the night, nothing is replaced: the sign is not
  // switched on again for nothing.
  it('leaves the sign alone when the tab comes back in the same part of the night', () => {
    setHour(17, 5);
    const host = render(MainMenu);
    const before = sign(host);
    setHour(18, 45);
    visibility('visible');
    expect(sign(host)).toBe(before);
    expect(battleLine(host)).toBe(rowOf('happyHour').subtitle);
  });

  it('stops listening when the menu goes', () => {
    setHour(17);
    const remove = vi.spyOn(document, 'removeEventListener');
    render(MainMenu);
    act(() => { mounted.pop().root.unmount(); });
    expect(remove.mock.calls.some(([type]) => type === 'visibilitychange')).toBe(true);
  });
});

// What the menu says around the button (src/lib/menuLines.js).
describe('the menu\'s lines', () => {
  const hero = (host) => host.querySelector('h1 + p').textContent;
  const footer = (host) => host.querySelector('p.text-plush-400').textContent;
  const chip = (host) => host.querySelector('#menu-player-summary').lastElementChild.textContent;
  const tileLine = (host, dest) => host.querySelector(`[data-dest="${dest}"] .text-plush-300:last-child`)?.textContent;
  const streak = (host) => host.querySelector('.text-orange-300')?.textContent.trim() ?? null;

  it('opens a cold launch on the brand line, and the first footer is the shipped one or a note', () => {
    const host = render(MainMenu);
    expect(hero(host)).toBe(HERO_LINES[0]);
    expect(FOOTER_LINES).toContain(footer(host));
  });

  it('picks another hero line on a later visit, and never the same one twice running', () => {
    render(MainMenu);
    let last = null;
    for (let i = 0; i < 12; i += 1) {
      const line = hero(render(MainMenu));
      expect(HERO_LINES.slice(1)).toContain(line);
      expect(line).not.toBe(last);
      last = line;
    }
  });

  it('keeps the shipped footer while the closed sign\'s own note is up', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(2026, 9, 31, 3, 30));
      for (let i = 0; i < 6; i += 1) expect(footer(render(MainMenu))).toBe(SHIPPED_FOOTER);
    } finally { vi.useRealTimers(); }
  });

  it('draws every destination\'s line from the table', () => {
    useGameStore.setState({ animationsEnabled: false });
    const host = render(MainMenu);
    for (const [dest, line] of Object.entries(TILE_LINES)) expect(tileLine(host, dest), dest).toBe(line);
  });

  it('puts the house rank and the wins in the profile chip, and the login streak is gone', () => {
    useGameStore.setState({ level: 12, totalWins: 17, consecutiveLogins: 9 });
    expect(chip(render(MainMenu))).toBe(`${houseRank(12).name} · 17 wins`);
    useGameStore.setState({ level: 1, totalWins: 1 });
    expect(chip(render(MainMenu))).toBe(`${houseRank(1).name} · 1 win`);
    useGameStore.setState({ level: 26, totalWins: 1234 });
    expect(chip(render(MainMenu))).toBe(`${houseRank(26).name} · ${(1234).toLocaleString()} wins`);
  });

  it('moves between tiles with the arrow keys, and stops at the edge of the grid', () => {
    // jsdom's window is wide enough that matchMedia, where it exists, would
    // report the 4-column layout. Pin the phone grid the assertions count on.
    const original = window.matchMedia;
    window.matchMedia = () => ({
      matches: false, media: '', onchange: null,
      addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false; },
      addListener() {}, removeListener() {},
    });
    try {
      const host = render(MainMenu);
      const tiles = [...host.querySelector('nav[aria-label="Main menu"]').querySelectorAll('[data-dest]')];
      expect(tiles.length).toBeGreaterThan(4);
      const press = (el, key) => act(() => {
        el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      });
      tiles[0].focus();
      press(tiles[0], 'ArrowRight');
      expect(document.activeElement).toBe(tiles[1]);
      press(tiles[1], 'ArrowDown');
      expect(document.activeElement).toBe(tiles[3]);
      // Left from the first tile is the edge: focus stays where it was.
      press(tiles[0], 'ArrowLeft');
      expect(document.activeElement).toBe(tiles[3]);
    } finally {
      window.matchMedia = original;
    }
  });

  it('says the streak in three tiers, with "N-win streak" from two up', () => {
    useGameStore.setState({ currentWinStreak: 0 });
    expect(streak(render(MainMenu))).toBeNull();
    for (const n of [1, 2, 4, 5, 9]) {
      useGameStore.setState({ currentWinStreak: n });
      expect(streak(render(MainMenu))).toBe(streakLine(n));
      if (n >= 2) expect(streakLine(n)).toContain(`${n}-win streak`);
    }
  });
});

const collectionTile = (host) => host.querySelector('[data-dest="collection"]');

describe('the collection tile', () => {
  const commons = () => evergreenCards(ALL_CARDS).filter((card) => card.rarity === 'common');

  it('badges a finished set as ready, and a one-card chase without the brass trim', () => {
    const owned = commons();
    useGameStore.setState({ ownedCards: owned.map((card) => card.id), claimedSets: [] });
    const ready = collectionTile(render(MainMenu));
    expect(ready.className).toContain('trim-brass');
    expect(document.getElementById(ready.getAttribute('aria-describedby')).textContent).toBe('1 ready');

    useGameStore.setState({ ownedCards: owned.slice(0, -1).map((card) => card.id), claimedSets: [] });
    const chase = collectionTile(render(MainMenu));
    expect(chase.className).not.toContain('trim-brass');
    expect(document.getElementById('menu-badge-collection').textContent).toBe('1 away');
  });

  it('stays quiet for a fresh binder and after the set is claimed', () => {
    const quiet = collectionTile(render(MainMenu));
    expect(quiet.hasAttribute('aria-describedby')).toBe(false);
    useGameStore.setState({
      ownedCards: commons().map((card) => card.id),
      claimedSets: ['common'],
    });
    expect(collectionTile(render(MainMenu)).hasAttribute('aria-describedby')).toBe(false);
  });
});

// The all-clear bonus is a Claim behind the Challenges tile like any other,
// and the badge used to leave it out: four dailies claimed one by one left a
// bonus waiting under a quiet tile.
describe('the challenges tile', () => {
  const challengesTile = (host) => host.querySelector('[data-dest="challenges"]');

  it('counts a waiting all-clear bonus, and goes quiet once it is claimed', () => {
    const today = new Date();
    const dailyIds = getDailyChallenges(today).map((c) => c.id);
    useGameStore.setState({
      todayWins: 99, todayBattles: 99, todayDamageDealt: 999, todayCardsPlayed: 999,
      dailyStatsDate: today.toDateString(), weeklyStatsDate: weekKeyOf(today),
      claimedChallenges: dailyIds,
    });
    const waiting = challengesTile(render(MainMenu));
    expect(waiting.className).toContain('trim-brass');
    expect(document.getElementById(waiting.getAttribute('aria-describedby')).textContent).toBe('1 ready');

    useGameStore.setState({ claimedChallenges: [...dailyIds, 'd_all_bonus'] });
    expect(challengesTile(render(MainMenu)).hasAttribute('aria-describedby')).toBe(false);
  });
});

// The Nightly tile says what the result panel says: the streak a win tonight
// carries on while one is live, and "Tomorrow" once tonight is lost (it used
// to say "Sat", which read as a weekday).
describe('the nightly tile', () => {
  afterEach(() => vi.useRealTimers());

  it('badges tonight in the words the result uses', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 7, 21, 0));
    const tonight = localDateKey();
    const yesterday = previousLocalDate(tonight);
    const cases = [
      ['booked win', { dailyKey: tonight, dailyResult: 'win', dailyStreak: 4 }, '4 streak'],
      ['booked loss', { dailyKey: tonight, dailyResult: 'loss', dailyStreak: 0 }, 'Tomorrow'],
      ['open, live streak', { dailyKey: yesterday, dailyResult: 'win', dailyStreak: 2 }, '2 on the line'],
      ['open, dead streak', { dailyKey: previousLocalDate(yesterday), dailyResult: 'win', dailyStreak: 2 }, 'Open'],
    ];
    for (const [name, record, said] of cases) {
      useGameStore.setState(record);
      const host = render(MainMenu);
      expect(nightlyReturn(record, tonight).badge, name).toBe(said);
      expect(host.querySelector('#menu-badge-nightly')?.textContent, name).toBe(said);
      // Brass trim only while tonight is still to be sat.
      const booked = record.dailyKey === tonight;
      expect(host.querySelector('[data-dest="nightly"]').className.includes('trim-brass'), name).toBe(!booked);
    }
  });
});

// Three gradient strips in the corner of a wide window, meant for bottles:
// they read as a drawing fault.
it('has no bottles left standing in the corner', () => {
  for (const file of ['src/components/MainMenu.jsx', 'src/index.css']) {
    expect(readFileSync(file, 'utf8'), file).not.toMatch(/\bbar-(life|bottle|lamp)\b/);
  }
});

describe('the first night', () => {
  it('appears after the tutorial and leaves once this is not night one', () => {
    expect(render(MainMenu).querySelector('[data-first-night]')).toBeNull();
    useGameStore.setState({
      tutorialCompleted: true, totalBattles: 0, packOpens: 0, level: 1, lastLoginDate: null, coins: 500, cardPacks: 0,
    });
    const night = render(MainMenu).querySelector('[data-first-night]');
    expect(night.textContent).toContain(FIRST_NIGHT_COPY.title);
    expect(night.textContent).toContain(FIRST_NIGHT_COPY.line);
    expect(night.textContent).toContain('Sit one fight');
    expect(night.textContent).toContain('Take the stool');
    expect(night.textContent).toContain('Gems do not buy a better card.');
    const pack = [...night.querySelectorAll('button')].find((button) => button.textContent.startsWith('Open one pack'));
    expect(pack.className).toContain('min-h-11');
    // A new account starts with a pack on the shelf: that is the one to open.
    useGameStore.setState({ cardPacks: 1, coins: 50 });
    const held = render(MainMenu).querySelector('[data-first-step="pack"]');
    expect(held.textContent).toContain('You have one.');
    expect(held.textContent).not.toMatch(/coins/);
    useGameStore.setState({ totalBattles: 1, lastLoginDate: 'taken', packOpens: 1 });
    expect(render(MainMenu).querySelector('[data-first-night]')).toBeNull();
  });

  // One panel at a time telling a new player where to go.
  it('stands where the Tonight strip does, never beside it', () => {
    useGameStore.setState({ tutorialCompleted: true, totalBattles: 0, packOpens: 0, level: 1, lastLoginDate: null });
    const first = render(MainMenu);
    expect(first.querySelector('[data-first-night]')).not.toBeNull();
    expect(first.querySelector('[data-tonight]')).toBeNull();
    useGameStore.setState({ totalBattles: 3 });
    const later = render(MainMenu);
    expect(later.querySelector('[data-first-night]')).toBeNull();
    expect(later.querySelector('[data-tonight]')).not.toBeNull();
  });

  // The step is a tick by the time the dialog it was done in closes, and the
  // focus fell to the page: a keyboard player began again from the top.
  it('hands the focus on when a dialog finishes a step, and past the sheet after the last', async () => {
    const settle = () => act(async () => { await new Promise((done) => { setTimeout(done, 20); }); });
    const dialog = (open) => document.documentElement.toggleAttribute('data-dialog', open);
    const step = (host, words) => [...host.querySelectorAll('[data-first-night] button')].find((b) => b.textContent.startsWith(words));
    useGameStore.setState({
      tutorialCompleted: true, totalBattles: 1, packOpens: 0, level: 1, lastLoginDate: null, coins: 500,
    });
    const host = render(MainMenu);
    for (const [words, done, next] of [
      ['Take the stool', { lastLoginDate: new Date().toDateString() }, '[data-first-step="pack"] button'],
      ['Open one pack', { packOpens: 1 }, '[data-tonight-slot="0"], [data-tonight-quiet]'],
    ]) {
      step(host, words).focus();
      dialog(true);
      act(() => useGameStore.setState(done));
      await settle();
      expect(document.activeElement, 'the dialog has it').toBe(document.body);
      dialog(false);
      await settle();
      expect(document.activeElement).toBe(host.querySelector(next));
      expect(document.activeElement).not.toBeNull();
    }
  });
});

describe('the groups of tiles', () => {
  it('stand under a heading each, in the order they are read, and hold every tile', () => {
    const host = render(MainMenu);
    const nav = host.querySelector('nav[aria-label="Main menu"]');
    const groups = [...nav.querySelectorAll('[role="group"]')];
    expect(groups.map((el) => document.getElementById(el.getAttribute('aria-labelledby')).textContent))
      .toEqual(MENU_GROUPS.map((g) => g.heading));
    expect(groups.map((el) => [...el.querySelectorAll('[data-dest]')].map((tile) => tile.dataset.dest)))
      .toEqual(MENU_GROUPS.map((g) => [...g.tiles]));
  });

  it('take a press to the handler App gave them, the Back Room included', () => {
    const props = {
      onNightly: vi.fn(), onPub: vi.fn(), onBackRoom: vi.fn(), onChallenges: vi.fn(), onCardPacks: vi.fn(),
      onCollection: vi.fn(), onAlbum: vi.fn(), onDeckBuilder: vi.fn(), onShop: vi.fn(), onBattlePass: vi.fn(),
      onLeaderboard: vi.fn(), onWardrobe: vi.fn(),
    };
    const host = render(MainMenu, props);
    for (const tile of host.querySelectorAll('nav [data-dest]')) act(() => tile.click());
    const { onAlbum, ...tiles } = props;
    for (const [name, handler] of Object.entries(tiles)) expect(handler, name).toHaveBeenCalledTimes(1);
    // The plain tile opens the cards; only the strip asks for the book.
    expect(onAlbum).not.toHaveBeenCalled();
  });
});

describe('the Back Room tile and the Tonight strip', () => {
  const wednesdayNoon = new Date(2026, 11, 2, 12);
  const settled = {
    dailyKey: localDateKey(wednesdayNoon), dailyResult: 'loss', lastLoginDate: wednesdayNoon.toDateString(),
    tutorialCompleted: true, totalBattles: 5, cardPacks: 0,
    claimedBattlePassRewards: { free: [1], premium: [] }, level: 1,
    claimedPlaques: PLAQUES.map((row) => row.id), claimedChapters: STORY_CHAPTERS.map((row) => row.id),
  };
  const badge = (host, id) => host.querySelector(`#menu-badge-${id}`)?.textContent ?? null;
  const strip = (host) => [...host.querySelectorAll('[data-tonight-item]')].map((el) => el.dataset.tonightItem);
  beforeEach(() => vi.useFakeTimers());
  beforeEach(() => {
    vi.setSystemTime(wednesdayNoon);
    useGameStore.setState({ ...settled, seasonKey: getCurrentSeason().key });
  });
  afterEach(() => {
    vi.useRealTimers();
    resetSeasonSnapshot();
  });

  it('are quiet together', () => {
    const host = render(MainMenu);
    expect(strip(host)).toEqual([]);
    expect(host.querySelector('[data-tonight-quiet]')).not.toBeNull();
    expect(host.querySelector('nav .trim-brass')).toBeNull();
    expect(host.querySelector('header .trim-brass')).toBeNull();
  });

  it('say a claim in the back together, and drop it together once it is taken', () => {
    useGameStore.setState({ level: LEVEL_TRACK[0].level });
    const onBackRoom = vi.fn();
    const host = render(MainMenu, { onBackRoom });
    expect(badge(host, 'backroom')).toBe('1 ready');
    expect(strip(host)).toEqual(['backroom']);
    act(() => host.querySelector('[data-tonight-slot="0"]').click());
    expect(onBackRoom).toHaveBeenCalledTimes(1);
    act(() => { useGameStore.getState().claimLevelReward(LEVEL_TRACK[0].level); });
    expect(badge(host, 'backroom')).toBeNull();
    expect(strip(host)).toEqual([]);
  });

  // Hair of the dog is paid in Daily Rewards, and the button that opens it
  // was dark while it waited there.
  it('light the gift button for a round the morning after, as the strip does', () => {
    useGameStore.setState({ lastBattleDate: new Date(2026, 11, 1).toDateString() });
    const onDailyRewards = vi.fn();
    const host = render(MainMenu, { onDailyRewards });
    expect(strip(host)).toEqual(['nightstand']);
    expect(host.querySelector('header button[aria-label^="Daily rewards"]').className).toContain('trim-brass');
    act(() => host.querySelector('[data-tonight-slot="0"]').click());
    expect(onDailyRewards).toHaveBeenCalledTimes(1);
  });

  it('open the Collection at the sets for a set, and Battle stays the only brass button', () => {
    useGameStore.setState({ ownedCards: evergreenCards(ALL_CARDS).filter((c) => c.rarity === 'common').map((c) => c.id) });
    const props = { onAlbum: vi.fn(), onCollection: vi.fn() };
    const host = render(MainMenu, props);
    expect(strip(host)).toEqual(['album']);
    act(() => host.querySelector('[data-tonight-slot="0"]').click());
    expect(props.onAlbum).toHaveBeenCalledTimes(1);
    expect(props.onCollection).not.toHaveBeenCalled();
    expect(brass(host)).toEqual(['Battle']);
  });

  // Brass is the one thing to press. A party's banner had its own beside
  // Battle, the gift button lit up in it, and the level in the corner wore it
  // without being a button at all.
  it('leave Battle the only brass on the menu with a party on and a gift waiting', () => {
    useGameStore.setState({ lastLoginDate: null, level: LEVEL_TRACK[0].level });
    applySeasonSnapshot({
      serverNow: '2026-12-02T12:00:00.000Z',
      seasons: [{ ...NAUGHTY_LIST_SEASON, status: 'active' }],
      loaded: true,
      previewId: '',
    });
    const host = render(MainMenu, { onSeason: vi.fn() });
    expect(host.querySelector('[data-season-state="active"] button')).not.toBeNull();
    expect(host.querySelector('header button[aria-label^="Daily rewards"]').className).toContain('trim-brass');
    expect(brass(host)).toEqual(['Battle']);
  });

  // A menu left open past five went on saying nothing about Happy Hour, and
  // past eight went on offering it.
  it('follow the clock while the menu is left open: a night starts, ends, and tomorrow comes', () => {
    const host = render(MainMenu);
    const wait = (ms) => act(() => { vi.advanceTimersByTime(ms); });
    const HOUR = 3_600_000;
    wait(5 * HOUR - 1000);
    expect(strip(host)).toEqual([]);
    wait(2000);
    expect(strip(host)).toEqual(['night']);
    expect(badge(host, 'backroom')).toBe('On tonight');
    wait(3 * HOUR);
    expect(strip(host)).toEqual([]);
    expect(badge(host, 'backroom')).toBeNull();
    wait(4 * HOUR);
    // Midnight: a gift, a Nightly, and Thursday is Ladies' Night.
    expect(strip(host)).toEqual(['gift', 'nightly', 'night']);
  });

  // The new day's boards are dealt by the date, and scored on counters only
  // syncPeriods zeroes. It ran after the paint, so a menu open over midnight
  // showed "10 challenge rewards due" for a frame, from yesterday's wins, and
  // the strip grew and shrank around it. What a layout effect puts right is
  // never painted, so by the end of each commit (when Profiler reports it) the
  // day has to be the one the boards were dealt for.
  it('roll the day over before the new boards are painted, on the way in and at midnight', () => {
    const stale = { claimedChallenges: [], todayWins: 40, todayBattles: 40, todayDamageDealt: 4000, todayCardsPlayed: 400 };
    useGameStore.setState({ ...stale, dailyStatsDate: new Date(2026, 11, 1).toDateString() });
    const commits = [];
    const onRender = () => commits.push([new Date().toDateString(), useGameStore.getState().dailyStatsDate]);
    const host = render(() => createElement(Profiler, { id: 'menu', onRender }, createElement(MainMenu)));
    expect(strip(host)).not.toContain('challenges');
    act(() => { useGameStore.setState(stale); });
    expect(strip(host)).toContain('challenges');
    act(() => { vi.advanceTimersByTime(12 * 3_600_000); });
    expect(strip(host)).not.toContain('challenges');
    expect(new Set(commits.map(([day]) => day)).size).toBe(2);
    for (const [day, counted] of commits) expect(counted).toBe(day);
  });

  // The pass turns over at midnight UTC, which is ten in the morning in
  // Brisbane: a menu open through it offered the old season's rewards until
  // the player's own midnight, and the pass behind the line had none of them.
  it('let go of the old season\'s rewards when the season turns, not at midnight', () => {
    const realZone = process.env.TZ;
    process.env.TZ = 'Australia/Brisbane';
    try {
      vi.setSystemTime(new Date(2027, 0, 1, 9, 30));
      useGameStore.setState({
        seasonKey: getCurrentSeason().key, seasonXP: 3000, lastLoginDate: new Date().toDateString(), dailyKey: localDateKey(),
      });
      const host = render(MainMenu);
      expect(strip(host)).toContain('pass');
      act(() => { vi.advanceTimersByTime(31 * 60_000); });
      expect(useGameStore.getState().seasonKey).toBe(getCurrentSeason().key);
      expect(passChip(host)).toBe(`${countReadyRewards({ seasonXP: 0, claimed: { free: [], premium: [] }, hasPremium: false })} ready`);
    } finally {
      if (realZone === undefined) delete process.env.TZ;
      else process.env.TZ = realZone;
    }
  });

  it('look again when the tab comes back, whatever the timers did while it slept', () => {
    const host = render(MainMenu);
    vi.setSystemTime(new Date(2026, 11, 2, 18));
    expect(strip(host)).toEqual([]);
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(strip(host)).toEqual(['night']);
  });
});
