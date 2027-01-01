import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import CardPackOpening, { RevealCard, openPackLabel } from './CardPackOpening';
import { REPEAT_BUY_MS } from './StoreTile';
import { BATTLE_PASS_REWARDS } from '@/lib/battlePass';
import { useGameStore, SHOP_ITEMS, DAILY_REWARDS, ALL_CARDS, dailyClaimDay } from '@/stores/gameStore';
import { comebackFor } from '@/lib/comeback';
import { getCurrentSeason } from '@/utils/season';
import { EARNED_OPENS_PER_DAY } from '@/lib/packEconomy';
import { INSTANT_OPEN_GEMS } from '@/lib/convenience';
import { getTimeUntilReset } from '@/lib/resetTimer';
import {
  OPENS_CAP_TITLE, bonusLine, streakLine, opensCapRule, opensCapBack, opensCapSkip, opensCapAfter, opensPaceLine, nightlySource, DAILY_COMEBACK_LINE,
} from '@/lib/packLines';
import { nextNightlyPack } from '@/lib/packSources';
import { moveFor } from '@/lib/moves';
import { describeMove } from '@/lib/moveWords';
import { NIGHTLY_MILESTONES, localDateKey } from '@/lib/dailyFight';

// The empty table used to say "No packs available. Buy some below!" over a
// shop whose every tile was greyed out, and named no way to earn a pack. It
// now names the real sources with the real numbers, each derived here from
// the table that grants it, and offers the purchase when one is affordable.
const cheapest = SHOP_ITEMS.filter((i) => i.type === 'pack' && i.currency === 'coins')
  .reduce((a, b) => (a.price <= b.price ? a : b));
const firstPassPack = BATTLE_PASS_REWARDS.find((r) => r.free?.type === 'pack');
const firstDailyPack = DAILY_REWARDS.findIndex((r) => r.packs > 0) + 1;

// The timed reveal (Animations on) bursts confetti for a rare card, and jsdom
// has no canvas to draw it on.
vi.mock('@/lib/celebrate', () => ({ celebrate: vi.fn() }));

let host;
let root;
const render = (props = {}) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(createElement(CardPackOpening, { onClose() {}, ...props })));
  return host;
};
const buttonNamed = (name) => [...host.querySelectorAll('button')].find((b) => (name instanceof RegExp ? name.test(b.textContent) : b.textContent === name));
const text = () => host.textContent.replace(/\s+/g, ' ');

beforeEach(() => {
  localStorage.clear();
  // A clean store, not resetProgress: a reset keeps gems, packs, the pass and
  // the claim ledgers, which would leak from one test into the next.
  useGameStore.setState(useGameStore.getInitialState(), true);
  useGameStore.setState({
    cardPacks: 0, premiumPacks: 0, legendaryPacks: 0, gems: 0,
    // A save stamped with this season: the panel rolls an older one over.
    seasonKey: getCurrentSeason().key, seasonXP: 0, claimedBattlePassRewards: { free: [], premium: [] },
    consecutiveLogins: 1, lastLoginDate: new Date().toDateString(),
    // celebrate() skips confetti with Animations off; jsdom has no canvas.
    animationsEnabled: false,
  });
});
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  vi.restoreAllMocks();
});

describe('the empty Card Packs table', () => {
  it('names where the next pack comes from, with real numbers', () => {
    useGameStore.setState({ coins: 50 });
    render();
    expect(text()).not.toContain('No packs available');
    expect(text()).toContain(`${cheapest.name} · ${cheapest.price} coins`);
    expect(text()).toContain(`${cheapest.price - 50} more coins`);
    const bar = host.querySelector('[role="progressbar"]');
    expect(bar.getAttribute('aria-valuenow')).toBe(String(Math.round((50 / cheapest.price) * 100)));
    expect(text()).toContain(`Battle Pass tier ${firstPassPack.tier} · ${firstPassPack.free.amount} pack`);
    expect(text()).toContain(`${firstPassPack.xpRequired} XP to go`);
    // Claimed today on streak day 1: the first pack day is that many days on.
    expect(text()).toContain(`Login streak day ${firstDailyPack}`);
    expect(text()).toContain(`In ${firstDailyPack - 1} days`);
    // Nothing affordable, so no purchase is offered.
    expect([...host.querySelectorAll('button')].some((b) => /^Buy a /.test(b.textContent))).toBe(false);
  });

  it('says a reached Battle Pass pack is waiting', () => {
    useGameStore.setState({ coins: 0, seasonXP: firstPassPack.xpRequired });
    render();
    expect(text()).toContain(`Battle Pass tier ${firstPassPack.tier}`);
    expect(text()).toContain('claim it in the Battle Pass');
  });

  // A returning player's save still holds the ended season's XP and claims.
  // Read straight, the panel said a tier-8 pack was "Reached — claim it",
  // and opening the pass to claim it rolled the season and wiped it.
  //
  // Changed when a season's end started delivering every reached, unclaimed
  // tier: an unclaimed pack tier now arrives as packs (the next test), so
  // this save has claimed its whole free track and the table stays empty.
  it("reads the Battle Pass of this season, not the save's ended one", () => {
    const last = BATTLE_PASS_REWARDS[BATTLE_PASS_REWARDS.length - 1];
    useGameStore.setState({
      coins: 0,
      seasonKey: `season-${getCurrentSeason().number - 1}`,
      seasonXP: last.xpRequired,
      claimedBattlePassRewards: { free: BATTLE_PASS_REWARDS.map((r) => r.tier), premium: [] },
    });
    render();
    expect(useGameStore.getState().seasonKey).toBe(getCurrentSeason().key);
    expect(text()).toContain(`Battle Pass tier ${firstPassPack.tier} · ${firstPassPack.free.amount} pack`);
    expect(text()).toContain(`${firstPassPack.xpRequired} XP to go`);
    expect(text()).not.toContain('claim it in the Battle Pass');
  });

  it('opens on the packs an ended season delivered, rather than calling the table empty', () => {
    useGameStore.setState({
      coins: 0,
      seasonKey: `season-${getCurrentSeason().number - 1}`,
      seasonXP: firstPassPack.xpRequired,
      claimedBattlePassRewards: { free: [], premium: [] },
    });
    render();
    expect(useGameStore.getState().cardPacks).toBe(firstPassPack.free.amount);
    expect(text()).not.toContain('No packs to open');
    // The button's own words (a lone pack is "Open Pack", no count: the
    // count is of the tier it opens, and it shows only past one).
    expect(text()).toContain(openPackLabel('regular', firstPassPack.free.amount));
  });

  it("names the Nightly streak's next payout, from its table", () => {
    render();
    const row = host.querySelector('[data-pack-source="nightly"]');
    const words = nightlySource(nextNightlyPack({}, localDateKey()));
    expect(row.textContent).toContain(words.title);
    expect(row.textContent).toContain(words.detail);
    expect(words.title).toContain(`streak of ${NIGHTLY_MILESTONES[0].night}`);
  });

  it('offers the pack when it is affordable, and buying it fills the table', () => {
    useGameStore.setState({ coins: cheapest.price });
    render();
    const buy = [...host.querySelectorAll('button')].find((b) => b.textContent === `Buy a ${cheapest.name}`);
    expect(buy).toBeTruthy();
    act(() => buy.click());
    expect(useGameStore.getState().cardPacks).toBe(cheapest.quantity);
    expect(useGameStore.getState().coins).toBe(0);
    expect(text()).not.toContain('No packs to open');
  });
});

// The table named where packs come from but could not take the player there.
// Each route is offered only where it leads to a pack.
describe("the empty table's routes", () => {
  const routes = () => ({ onGetGems: vi.fn(), onBattlePass: vi.fn(), onDailyRewards: vi.fn(), onNightly: vi.fn() });
  const cheapestGem = SHOP_ITEMS.filter((i) => ['pack', 'premium', 'legendary'].includes(i.type) && i.currency === 'gems')
    .reduce((a, b) => (a.price <= b.price ? a : b));

  it('sends a player short of gems to get them, and lets one with enough buy the gem pack', () => {
    const r = routes();
    useGameStore.setState({ coins: 0, gems: cheapestGem.price - 1 });
    render(r);
    expect(text()).toContain(`${cheapestGem.name} · ${cheapestGem.price} gems`);
    act(() => buttonNamed('Get gems').click());
    expect(r.onGetGems).toHaveBeenCalledTimes(1);
    act(() => root.unmount());

    useGameStore.setState({ gems: cheapestGem.price });
    render(r);
    expect(buttonNamed('Get gems')).toBeUndefined();
    act(() => buttonNamed(`Buy a ${cheapestGem.name}`).click());
    // Gems are spent from a confirm now (StoreTile's GemSpendConfirm), never
    // from the first press: nothing has gone until its Buy.
    expect(useGameStore.getState().gems).toBe(cheapestGem.price);
    const confirm = host.querySelector('[role="dialog"][aria-labelledby]');
    expect(confirm.textContent).toContain(`Buy ${cheapestGem.name}?`);
    // Its Buy takes no press for the first moment (a double-click's second
    // click lands on it), so this one comes after that.
    const opened = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(opened + REPEAT_BUY_MS);
    act(() => confirm.querySelector(`button[aria-label="Buy for ${cheapestGem.price} gems"]`).click());
    expect(useGameStore.getState().gems).toBe(0);
    expect(text()).not.toContain('No packs to open');
  });

  it('opens the Battle Pass only for a pack tier that is reached', () => {
    const r = routes();
    useGameStore.setState({ coins: 0, seasonXP: firstPassPack.xpRequired - 1 });
    render(r);
    expect(buttonNamed('Open the Battle Pass')).toBeUndefined();
    act(() => root.unmount());

    useGameStore.setState({ seasonXP: firstPassPack.xpRequired });
    render(r);
    act(() => buttonNamed('Open the Battle Pass').click());
    expect(r.onBattlePass).toHaveBeenCalledTimes(1);
  });

  it("opens Daily Rewards only when today's reward is unclaimed and pays packs", () => {
    const r = routes();
    render(r); // claimed today
    expect(buttonNamed('Open Daily Rewards')).toBeUndefined();
    act(() => root.unmount());

    // The streak continues from yesterday onto the first day that pays packs.
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    useGameStore.setState({ consecutiveLogins: firstDailyPack - 1, lastLoginDate: yesterday.toDateString() });
    render(r);
    expect(text()).toContain("Today's daily reward.");
    act(() => buttonNamed('Open Daily Rewards').click());
    expect(r.onDailyRewards).toHaveBeenCalledTimes(1);
  });
});

// The login row quotes the claim waiting tonight, as Daily Rewards will pay
// it: a banked shield holds the streak over one missed night, and a long
// absence ends with the comeback tab's packs.
describe("the empty table's login row", () => {
  const nightsAgo = (n) => {
    const d = new Date();
    d.setDate(d.getDate() - n);
    return d.toDateString();
  };

  it('holds the streak a banked shield covers, as the claim will', () => {
    useGameStore.setState({ consecutiveLogins: 11, lastLoginDate: nightsAgo(2), streakShields: 1 });
    const { day } = dailyClaimDay(useGameStore.getState(), new Date());
    const packs = DAILY_REWARDS[day - 1].packs;
    expect(packs, 'the shielded night lands on a pack day').toBeGreaterThan(0);
    render();
    expect(text()).toContain(`Login streak day ${day} · ${packs} pack`);
    expect(text()).toContain("Today's daily reward.");
  });

  it('counts the comeback tab’s packs after a long absence, and says why', () => {
    useGameStore.setState({ consecutiveLogins: 11, lastLoginDate: nightsAgo(8), streakShields: 0 });
    const packs = DAILY_REWARDS[0].packs + comebackFor(8).packs;
    expect(packs).toBeGreaterThan(0);
    render();
    expect(text()).toContain(`Login streak day 1 · ${packs} pack`);
    expect(text()).toContain(DAILY_COMEBACK_LINE);
  });
});

describe("the empty table's Nightly route", () => {
  it("opens the Nightly only while tonight's seat is open", () => {
    const onNightly = vi.fn();
    render({ onNightly });
    act(() => buttonNamed('Open the Nightly').click());
    expect(onNightly).toHaveBeenCalledTimes(1);
    act(() => root.unmount());

    const booked = { dailyKey: localDateKey(), dailyResult: 'win', dailyStreak: 1 };
    useGameStore.setState(booked);
    render({ onNightly });
    expect(buttonNamed('Open the Nightly')).toBeUndefined();
    const words = nightlySource(nextNightlyPack(booked, localDateKey()));
    expect(words.detail).toContain('tomorrow');
    expect(host.querySelector('[data-pack-source="nightly"]').textContent).toContain(words.detail);
  });
});

// Ten free opens a local day (packEconomy). Past them the Open button used to
// stay, and a press tore the pack and put it back with nothing said but to a
// screen reader. The table says the rule now, and when it lifts.
describe("the day's open limit", () => {
  const NIGHT = new Date(2026, 11, 8, 21, 0);
  const resetIn = getTimeUntilReset(false, NIGHT);
  const panel = () => host.querySelector('[data-opens-cap]');
  const openButton = () => [...host.querySelectorAll('button')].find((b) => /^Open /.test(b.textContent) && b.textContent !== 'Open all');
  const status = () => host.querySelector('p[role="status"]');

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NIGHT);
    useGameStore.setState({ lastLoginDate: NIGHT.toDateString() });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('stands in for the Open button once the day is used, with the rule, the wait and the shortcut', () => {
    useGameStore.setState({ cardPacks: 2, earnedOpensToday: EARNED_OPENS_PER_DAY, earnedOpensDay: NIGHT.toDateString() });
    render();
    expect(openButton()).toBeUndefined();
    expect(panel().textContent).toBe(
      `${OPENS_CAP_TITLE}${opensCapRule()}${opensCapBack(resetIn)}${opensCapSkip(INSTANT_OPEN_GEMS)}`,
    );
    expect(panel().querySelectorAll('button, a')).toHaveLength(0);
    // Claims against reality: the store refuses that open, and keeps the packs.
    expect(useGameStore.getState().openCardPack()).toMatchObject({ blocked: 'cap' });
    expect(useGameStore.getState().cardPacks).toBe(2);
  });

  it('keeps the Open button one short of the limit, for an Instant open, and on a new day', () => {
    useGameStore.setState({ cardPacks: 2, earnedOpensToday: EARNED_OPENS_PER_DAY - 1, earnedOpensDay: NIGHT.toDateString() });
    render();
    expect(openButton()).toBeTruthy();
    expect(panel()).toBeNull();
    act(() => root.unmount());

    useGameStore.setState({ earnedOpensToday: EARNED_OPENS_PER_DAY, instantOpen: true });
    render();
    expect(panel()).toBeNull();
    act(() => root.unmount());

    const yesterday = new Date(NIGHT);
    yesterday.setDate(yesterday.getDate() - 1);
    useGameStore.setState({ instantOpen: false, earnedOpensDay: yesterday.toDateString() });
    render();
    expect(panel()).toBeNull();
    expect(openButton()).toBeTruthy();
  });

  it("ends the day's last open on the limit line, not on Open Another", async () => {
    useGameStore.setState({ cardPacks: 2, earnedOpensToday: EARNED_OPENS_PER_DAY - 1, earnedOpensDay: NIGHT.toDateString() });
    render();
    act(() => openButton().click());
    await act(async () => { await new Promise((resolve) => realSetTimeout(resolve, 5)); });
    expect(useGameStore.getState().earnedOpensToday).toBe(EARNED_OPENS_PER_DAY);
    expect(useGameStore.getState().cardPacks).toBe(1);
    expect(openButton()).toBeUndefined();
    expect(buttonNamed('Done')).toBeTruthy();
    expect(host.querySelector('[data-opens-cap-line]').textContent).toBe(opensCapAfter(resetIn));
    expect(status().textContent).toContain(opensCapAfter(resetIn));
  });

  it('brings the Open button back at midnight, on its own', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const late = new Date(2026, 11, 8, 23, 59, 50);
    vi.setSystemTime(late);
    useGameStore.setState({ cardPacks: 1, earnedOpensToday: EARNED_OPENS_PER_DAY, earnedOpensDay: late.toDateString() });
    render();
    expect(panel()).toBeTruthy();
    act(() => { vi.advanceTimersByTime(30000); });
    expect(panel()).toBeNull();
    expect(openButton()).toBeTruthy();
  });

  it('shows the panel and says the same when the store refuses an open the table allowed', async () => {
    useGameStore.setState({
      cardPacks: 1,
      earnedOpensToday: EARNED_OPENS_PER_DAY - 1,
      earnedOpensDay: NIGHT.toDateString(),
      // Another tab used the last open while this one showed the button.
      openCardPackFromServer: async () => {
        useGameStore.setState({ earnedOpensToday: EARNED_OPENS_PER_DAY });
        return { blocked: 'cap', cards: [], dupeCoins: 0 };
      },
    });
    render();
    act(() => openButton().click());
    await act(async () => { await new Promise((resolve) => realSetTimeout(resolve, 5)); });
    expect(panel()).toBeTruthy();
    expect(status().textContent).toBe(`${opensCapRule()} ${opensCapBack(resetIn)} ${opensCapSkip(INSTANT_OPEN_GEMS)}`);
    expect(document.activeElement).toBe(panel());
    expect(useGameStore.getState().cardPacks).toBe(1);
  });

  it('says the house is busy, and does not sell Instant Open, when the server asks for a slower pace', async () => {
    useGameStore.setState({
      cardPacks: 1,
      earnedOpensToday: 0,
      earnedOpensDay: NIGHT.toDateString(),
      openCardPackFromServer: async () => ({ blocked: 'slow', cards: [], dupeCoins: 0 }),
    });
    render();
    act(() => openButton().click());
    await act(async () => { await new Promise((resolve) => realSetTimeout(resolve, 5)); });
    expect(panel()).toBeNull();
    expect(status().textContent).toBe(opensPaceLine());
    expect(useGameStore.getState().cardPacks).toBe(1);
  });
});

// The open button named one tier and counted all three: two standard, a
// Premium and a Legendary read "Open Legendary Pack (4)", four legendaries.
// It counts its own tier now; the wallet chip beside it has the total.
describe('the open button', () => {
  it('counts the packs of the tier it opens', () => {
    expect(openPackLabel('legendary', 1)).toBe('Open Legendary Pack');
    expect(openPackLabel('premium', 2)).toBe('Open Premium Pack (2)');
    expect(openPackLabel('regular', 3)).toBe('Open Pack (3)');
    expect(openPackLabel('regular', 1)).toBe('Open Pack');
  });

  it('names the next tier over a mixed inventory', () => {
    useGameStore.setState({ cardPacks: 2, premiumPacks: 1, legendaryPacks: 1 });
    render();
    const open = [...host.querySelectorAll('button')].find((b) => /^Open /.test(b.textContent));
    expect(open.textContent).toBe('Open Legendary Pack');
    act(() => root.unmount());
    useGameStore.setState({ cardPacks: 2, premiumPacks: 0, legendaryPacks: 0 });
    render();
    expect(buttonNamed('Open Pack (2)')).toBeTruthy();
  });
});

// The flavor line of the card turned last sits under the table, drawn as the
// Collection draws it (FlavorLine): the card's joke where the card is met. The
// store's pack roll is random, so the pull is stood in for with cards picked by
// id, and every expectation is read from ALL_CARDS by that id.
// The real timer, kept before a test fakes the clock.
const realSetTimeout = globalThis.setTimeout;

describe('the flavor line under the table', () => {
  const card = (id) => ALL_CARDS.find((c) => c.id === id);
  // Four commons and a rare: revealOrder keeps the commons in this order and
  // turns the rare, the best card, last.
  const FIVE = [1, 2, 31, 40, 13];
  const BEST = 13;
  // Ten commons: two waves of five, the best (last) in the second.
  const TEN = [1, 2, 3, 4, 5, 30, 31, 40, 41, 42];

  const stubPack = (ids, packs = 1) => useGameStore.setState({
    cardPacks: packs,
    openCardPack: () => {
      useGameStore.setState((s) => ({ cardPacks: s.cardPacks - 1 }));
      return { cards: ids.map((id, i) => ({ ...card(id), isNew: i === 0 })), dupeCoins: 0 };
    },
  });
  const zone = () => host.querySelector('[data-reveal-flavor]');
  const line = () => zone()?.querySelector('p') ?? null;
  const turnButton = (n) => host.querySelector(`button[aria-label^="Turn over card ${n}"]`);

  // Animations off: a pack opens straight to its cards, face up.
  const openFaceUp = async () => {
    useGameStore.setState({ animationsEnabled: false });
    render();
    act(() => buttonNamed(/^Open /).click());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  };

  describe('with the pack opening face up', () => {
    it("shows the best card's line, exactly as the data has it", async () => {
      stubPack(FIVE);
      await openFaceUp();
      expect(line().textContent).toBe(card(BEST).description);
      expect(line().getAttribute('data-flavor-of')).toBe(String(BEST));
      // Beside the line, for a screen reader: whose it is.
      expect(zone().querySelector('[data-flavor-name]').textContent).toBe(card(BEST).name);
      const share = host.querySelector('[data-share-pull]');
      expect(share.getAttribute('aria-label')).toMatch(/^Share this pull\./);
      expect(share.getAttribute('aria-label')).toMatch(/18 plus/);
      expect(share.getAttribute('aria-label')).not.toContain(card(BEST).name);
      expect(share.textContent).not.toContain(card(BEST).description);
    });

    it('is real content under the table, not a control, a live region or hidden', async () => {
      stubPack(FIVE);
      await openFaceUp();
      expect(line().closest('[aria-hidden="true"]')).toBeNull();
      expect(zone().closest('[aria-live], [role="status"]')).toBeNull();
      expect(zone().querySelector('button, a, [tabindex]')).toBeNull();
      // After the table, before the way on.
      const table = host.querySelector('[data-reveal-table]');
      const done = buttonNamed('Done');
      expect(table.compareDocumentPosition(zone()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(zone().compareDocumentPosition(done) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('follows the wave on the table: the best of it, and back', async () => {
      stubPack(TEN);
      await openFaceUp();
      expect(line().getAttribute('data-flavor-of')).toBe('42');
      act(() => buttonNamed('Cards 1–5').click());
      expect(line().textContent).toBe(card(5).description);
      act(() => buttonNamed('Cards 6–10').click());
      expect(line().textContent).toBe(card(42).description);
    });
  });

  describe('as the cards are turned', () => {
    beforeEach(() => {
      // Only the reveal's timers: framer-motion's frames stay real.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      useGameStore.setState({ animationsEnabled: true });
    });
    afterEach(() => { vi.useRealTimers(); });

    const advance = (ms) => act(async () => { vi.advanceTimersByTime(ms); });
    // Press Open, let the pack tear and the cards be dealt.
    const openAndDeal = async () => {
      act(() => buttonNamed(/^Open /).click());
      await advance(1200);
      await advance(1000);
    };

    it("keeps the line's room from the deal, and shows nothing of a card before it turns", async () => {
      stubPack(FIVE);
      render();
      await openAndDeal();
      expect(turnButton(1)).toBeTruthy();
      // Room reserved, nothing in it: no card's line is on the page face down.
      expect(zone()).not.toBeNull();
      expect(line()).toBeNull();
      for (const id of FIVE) {
        expect(host.textContent, `card ${id}'s line before it turns`).not.toContain(card(id).description);
      }
    });

    it("shows each card's line as it turns, and only the last turned", async () => {
      stubPack(FIVE);
      render();
      await openAndDeal();
      act(() => turnButton(1).click());
      expect(line().textContent).toBe(card(1).description);
      expect(line().getAttribute('data-flavor-of')).toBe('1');
      act(() => turnButton(2).click());
      expect(line().textContent).toBe(card(2).description);
      expect(host.textContent).not.toContain(card(1).description);
    });

    it("shows the best card's line when everything is turned at once", async () => {
      stubPack(FIVE);
      render();
      await openAndDeal();
      act(() => turnButton(1).click());
      act(() => buttonNamed('Reveal all').click());
      expect(line().textContent).toBe(card(BEST).description);
    });

    // Two cards of the best rarity: the line is the one the turns would have
    // ended on, the last, not the first of them.
    it("ends on the last card's line when the best rarity is shared", async () => {
      stubPack([1, 6, 8]);
      render();
      await openAndDeal();
      act(() => buttonNamed('Reveal all').click());
      expect(card(6).rarity).toBe(card(8).rarity);
      expect(line().getAttribute('data-flavor-of')).toBe('8');
      expect(line().textContent).toBe(card(8).description);
    });

    // The table is the new wave's, so a line from the wave just left would
    // caption cards that are not there.
    it('empties the line when the next wave is dealt, until one of its cards turns', async () => {
      stubPack(TEN);
      render();
      await openAndDeal();
      for (let n = 1; n <= 5; n++) act(() => turnButton(n).click());
      expect(line().getAttribute('data-flavor-of')).toBe(String(TEN[4]));
      await advance(100);
      act(() => buttonNamed(/^Next /).click());
      // The old wave leaves and the new one arrives through framer-motion,
      // which runs on real frames: step the fake clock in small beats against
      // real time until the new wave can be turned (the idle turn is 900ms of
      // fake time after that).
      for (let t = 0; t < 120 && !turnButton(1); t++) {
        await advance(10);
        await act(async () => { await new Promise((resolve) => realSetTimeout(resolve, 25)); });
      }
      expect(turnButton(1)).toBeTruthy();
      expect(zone()).not.toBeNull();
      expect(line()).toBeNull();
      act(() => turnButton(1).click());
      // Some card of the second wave (the pull's order is the reveal's, not
      // the table's), never the first wave's.
      expect(TEN.slice(5).map(String)).toContain(line().getAttribute('data-flavor-of'));
    });

    it('starts the next pack with no line, until one of its cards turns', async () => {
      stubPack(FIVE, 2);
      render();
      await openAndDeal();
      act(() => buttonNamed('Reveal all').click());
      // The reveal ends on its own timer; then the way on is Open Another.
      await advance(2000);
      expect(line()).not.toBeNull();
      act(() => buttonNamed(/^Open /).click());
      await advance(1200);
      await advance(1000);
      expect(zone()).not.toBeNull();
      expect(line()).toBeNull();
    });
  });
});

// The chip under the cards used to call every coin a duplicate's: five new
// cards on the day's first pack read "+6 coins for the usuals".
// The face has room for the move's name. What it does is there in words.
describe("a revealed bear's move", () => {
  const show = (card, revealed) => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    act(() => root.render(createElement(RevealCard, {
      card: { ...card, isNew: false }, index: 0, order: 0, revealed, charging: false, ready: !revealed, settled: true, onTurn() {},
    })));
  };
  const bear = ALL_CARDS.find((c) => moveFor(c));

  it('is named on the face and said in full, once the card is up', () => {
    show(bear, true);
    expect(host.querySelector('[data-move-line]').textContent).toBe(moveFor(bear).name);
    const words = host.querySelector('[data-move-words]');
    expect(words.textContent).toBe(describeMove(bear));
    expect(words.closest('[aria-hidden="true"]')).toBeNull();
  });

  it('gives nothing away face down', () => {
    show(bear, false);
    expect(host.querySelector('[data-reveal-card="down"]')).not.toBeNull();
    expect(host.textContent).not.toContain(moveFor(bear).name);
    expect(host.querySelector('[data-move-line], [data-move-words]')).toBeNull();
  });

  it('is not there for a trap or a special, which have none', () => {
    show(ALL_CARDS.find((c) => !moveFor(c)), true);
    expect(host.querySelector('[data-move-line], [data-move-words]')).toBeNull();
  });
});

describe('what the coins were for', () => {
  const open = async (paid) => {
    useGameStore.setState({
      cardPacks: 1, animationsEnabled: false,
      openCardPack: () => {
        useGameStore.setState({ cardPacks: 0 });
        return { cards: [1, 2, 3, 4, 5].map((id) => ({ ...ALL_CARDS.find((c) => c.id === id), isNew: !paid.dupeCoins })), ...paid };
      },
    });
    render();
    act(() => buttonNamed(/^Open /).click());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  };
  const coinLines = () => [...host.querySelectorAll('[data-reveal-coins]')].map((el) => el.textContent);
  const spoken = () => host.querySelector('[role="status"]').textContent;

  it("five new cards on the day's first pack are not called repeats", async () => {
    await open({ dupeCoins: 0, bonusCoins: 0, streakCoins: 6 });
    expect(coinLines()).toEqual([streakLine(6)]);
    expect(spoken()).toContain(streakLine(6));
    expect(spoken()).not.toMatch(/duplicate/);
  });

  it('a sixth pack with repeats in it says both, each with its own coins', async () => {
    await open({ dupeCoins: 45, bonusCoins: 72, streakCoins: 0 });
    expect(coinLines()).toHaveLength(2);
    expect(coinLines()[0]).toMatch(/^\+45 coins/);
    expect(coinLines()[1]).toBe(bonusLine(72));
    expect(spoken()).toContain('+45 coins for duplicate cards.');
    expect(spoken()).toContain(bonusLine(72));
  });

  it('Open all says every coin it brought back, and splits them the same way', async () => {
    const card = ALL_CARDS.find((c) => c.id === 1);
    useGameStore.setState({
      cardPacks: 2, instantOpen: true,
      openAllPacks: async () => [
        { cards: [card], dupeCoins: 15, bonusCoins: 72, streakCoins: 0 },
        { cards: [card], dupeCoins: 15, bonusCoins: 0, streakCoins: 6 },
      ],
    });
    render();
    await act(async () => { buttonNamed('Open all').click(); });
    expect(spoken()).toContain('+108 coins.');
    expect(coinLines()).toHaveLength(3);
    expect(coinLines()[0]).toMatch(/^\+30 coins/);
    expect(coinLines().slice(1)).toEqual([bonusLine(72), streakLine(6)]);
  });
});

describe('Open all', () => {
  it('is busy from the press until the last pack is in, and says so', async () => {
    let finish;
    const openAllPacks = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
    useGameStore.setState({ cardPacks: 3, instantOpen: true, openAllPacks });
    render();
    await act(async () => { buttonNamed('Open all').click(); });
    expect(buttonNamed('Open all')).toBeUndefined();
    expect(buttonNamed(/^Open /)).toBeUndefined();
    expect(host.querySelector('[data-ceremony]')).toBeTruthy();
    expect(host.querySelector('p[role="status"]').textContent).toBe('Opening every pack…');
    // Nothing came out: the table is as it was.
    await act(async () => { finish([]); });
    expect(buttonNamed('Open all')).toBeTruthy();
    expect(host.querySelector('p[role="status"]').textContent).toBe('');

    await act(async () => { buttonNamed('Open all').click(); });
    await act(async () => {
      finish([
        { cards: [{ id: 1, rarity: 'common', name: 'One', isNew: true }], dupeCoins: 5 },
        { cards: [{ id: 2, rarity: 'common', name: 'Two', isNew: true }], dupeCoins: 7 },
      ]);
    });
    expect(openAllPacks).toHaveBeenCalledTimes(2);
    expect(host.querySelector('p[role="status"]').textContent).toMatch(/^Opened 2 packs\. \+12 coins\./);
    expect(document.activeElement?.tagName).toBe('BUTTON');
  });

  it('shares every card that came out, not only the ten on the table', async () => {
    const all = Array.from({ length: 12 }, (_, i) => ({
      id: i + 1,
      rarity: i < 11 ? 'common' : 'legendary',
      name: `Secret ${i}`,
      description: `private joke ${i}`,
    }));
    useGameStore.setState({
      cardPacks: 3,
      instantOpen: true,
      openAllPacks: async () => [{ cards: all, dupeCoins: 0 }],
    });
    render();
    await act(async () => { buttonNamed('Open all').click(); });
    const share = host.querySelector('[data-share-pull]');
    expect(share).toBeTruthy();
    expect(share.getAttribute('aria-label')).toContain('11 common · 1 legendary');
    expect(share.getAttribute('aria-label')).not.toContain('Secret');
    expect(host.querySelectorAll('[data-reveal-card]').length).toBeLessThanOrEqual(10);
  });
});
