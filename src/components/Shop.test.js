import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'framer-motion';
import Shop from './Shop';
import { useGameStore, DAILY_REWARDS } from '@/stores/gameStore';
import { gemSources } from '@/lib/gemSources';
import { TILL_KEY, readTill, tillNews, resetPickSendsForTests } from '@/lib/tillWatch';
import { NAUGHTY_LIST_SEASON } from '@/data/naughtyList';
import { applySeasonSnapshot, resetSeasonSnapshot, seasonsForPacks, setSeasonPreview } from '@/lib/seasons';
import { peekLine } from '@/lib/seasonDoorCopy';
import { closesLine, floorPacks, floorProgress, weightLine } from '@/lib/seasonFloorCopy';
import { pityProgressLine } from '@/lib/pityCopy';
import { PATREON_COPY, patreonHref } from '@/lib/patreon';
import { convenienceById } from '@/lib/convenience';
import { WEEKLY_POOL, getDailyChallenges, getWeeklyChallenges, weekKeyOf } from '@/stores/challenges';
import { FOCUS_OUTLINE } from '@/lib/focus';
import { useToast, resetToasts } from '@/components/ui/use-toast';
import { REPEAT_BUY_MS } from './StoreTile';
import { CONSENT_KEY, consentRecord } from '@/lib/consent';
import analytics from '@/utils/analytics';

// A route to gems (the Battle Pass confirm when the balance is short, the
// empty Card Packs table) opens the Shop on its gems tab, not on Card Packs.

let host;
let root;
const render = (props) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  MotionGlobalConfig.skipAnimations = true;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(createElement(Shop, { onClose() {}, ...props })));
};
const pressed = () => [...host.querySelectorAll('button[aria-pressed="true"]')].map((b) => b.textContent);

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  MotionGlobalConfig.skipAnimations = false;
});

describe('the pity line on Card Packs', () => {
  afterEach(() => useGameStore.setState(useGameStore.getInitialState(), true));

  it('says how close this wallet is to a guaranteed rare', () => {
    useGameStore.setState({ packPity: 7 });
    render({});
    expect(host.querySelector('[data-pity]').textContent).toBe(pityProgressLine(7));
    expect(host.querySelector('[data-pity]').textContent).not.toMatch(/epic|legendary|!/i);
  });
});

describe('Shop initialTab', () => {
  it('opens on the tab it is sent to', () => {
    render({ initialTab: 'gems' });
    expect(pressed()).toEqual(['Buy Gems']);
    expect(host.textContent).toContain('Get More Gems');
  });

  it('opens on Card Packs by default, and for a tab it does not have', () => {
    render({});
    expect(pressed()).toEqual(['Card Packs']);
    act(() => root.unmount());
    render({ initialTab: 'nope' });
    expect(pressed()).toEqual(['Card Packs']);
  });
});

// The gems a bundle brings pay any gems owed after a reversed payment first,
// so the balance rises by less than the bundle. The tab says so before the
// buyer pays, rather than the counter seeming short after.
// Each gem tier carries a caption (the order ladder, small to mega). It is the
// tile's description, spoken after BEST VALUE / bonus / total; the tile's name
// and price are untouched.
describe('gem tier captions', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('every tile has a caption within its 24-character slot, wired as a description', () => {
    vi.stubEnv('VITE_PAYMENT_PROVIDER', 'stripe');
    render({ initialTab: 'gems' });
    const tiles = [...host.querySelectorAll('[aria-describedby]')].filter((t) => /^Buy \d+ gems/.test(t.getAttribute('aria-label') || ''));
    expect(tiles).toHaveLength(5);
    const captions = tiles.map((t) => {
      const ids = t.getAttribute('aria-describedby').split(' ');
      const el = host.querySelector(`[id="${ids.find((i) => i.endsWith('-caption'))}"]`);
      expect(el).not.toBeNull();
      return el.textContent;
    });
    expect(captions).toEqual(['A quick one.', 'A shot, no chaser.', 'A round for the table.', 'Bottle service.', 'Buy the bar.']);
    captions.forEach((c) => expect(c.length).toBeLessThanOrEqual(24));
  });
});

describe('the Buy Gems tab with gems owed', () => {
  afterEach(() => useGameStore.setState(useGameStore.getInitialState(), true));

  it('says what is owed and that new gems pay it first, only while something is', () => {
    useGameStore.setState({ gems: 0, gemDebt: 540 });
    render({ initialTab: 'gems' });
    expect(host.querySelector('[data-gems-owed]').textContent)
      .toBe('You owe 540 gems after a reversed payment. The next gems you get, bought or earned, pay that first.');
    act(() => root.unmount());
    useGameStore.setState({ gems: 300, gemDebt: 0 });
    render({ initialTab: 'gems' });
    expect(host.querySelector('[data-gems-owed]')).toBeNull();
  });
});

// Every count on screen takes a thousands separator. The gem bundles printed
// "1400 total" under "1,200" and "+750 BONUS" beside wallet chips reading
// "1,234".
describe('Shop gem bundles', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('write their bonus and total with thousands separators', () => {
    vi.stubEnv('VITE_PAYMENT_PROVIDER', 'ccbill');
    render({ initialTab: 'gems' });
    const lines = [...host.querySelectorAll('[id$="-bonus"], [id$="-total"]')].map((el) => el.textContent.trim());
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).toMatch(/^\+?\d{1,3}(?:,\d{3})* (?:BONUS|total)$/);
    // The largest bundle does pass a thousand, so the separator is seen.
    expect(lines.some((line) => line.includes(','))).toBe(true);
  });

  // The bag picked while the till was closed is marked once it opens, as part
  // of the tile's description, never its name (the buy stays "Buy N gems").
  it('mark the bag this device picked while the till was closed, and only that one', () => {
    localStorage.setItem(TILL_KEY, JSON.stringify({ v: 1, closedSeen: true, wanted: 'gems_large' }));
    try {
      vi.stubEnv('VITE_PAYMENT_PROVIDER', 'ccbill');
      render({ initialTab: 'gems' });
      const marks = [...host.querySelectorAll('[data-gem-picked]')];
      expect(marks).toHaveLength(1);
      expect(marks[0].textContent).toBe('Your pick');
      const tile = host.querySelector('[aria-label="Buy 500 gems for $9.99"]');
      expect(tile.getAttribute('aria-describedby').split(' ')).toContain(marks[0].id);
      act(() => root.unmount());
      localStorage.setItem(TILL_KEY, JSON.stringify({ v: 1, closedSeen: true, wanted: 'none' }));
      render({ initialTab: 'gems' });
      expect(host.querySelectorAll('[data-gem-picked]')).toHaveLength(0);
    } finally {
      localStorage.removeItem(TILL_KEY);
    }
  });
});

describe('the Naughty List peek', () => {
  afterEach(() => {
    resetSeasonSnapshot();
    setSeasonPreview('');
    const fresh = useGameStore.getInitialState();
    useGameStore.setState({ ownedCards: [...fresh.ownedCards], coins: fresh.coins, cardPacks: fresh.cardPacks, seasonQuest: { ...fresh.seasonQuest } });
  });

  const load = (status) => applySeasonSnapshot({
    serverNow: '2026-11-27T00:00:00.000Z',
    seasons: [{ ...NAUGHTY_LIST_SEASON, status }],
    loaded: true,
    previewId: '',
  });

  it('lists who is coming and does not put them in packs', () => {
    load('upcoming');
    render({ initialTab: 'season' });
    expect(pressed()).toContain('Naughty List');
    const panel = host.querySelector('[data-season-state="upcoming"]');
    expect(panel).not.toBeNull();
    expect(panel.textContent).toContain(peekLine(10));
    expect(panel.textContent).toContain('Sleazy Santa');
    expect(panel.textContent).not.toContain('In every pack while the party is on');
    expect(panel.querySelector('button')).toBeNull();
    expect(seasonsForPacks()).toEqual([]);
  });

  it('says the party is in every pack only once the server has opened it', () => {
    useGameStore.setState({ ownedCards: ['xm-santa', 'xm-desk'] });
    load('active');
    render({ initialTab: 'season' });
    const panel = host.querySelector('[data-season-state="active"]');
    expect(panel.textContent).toContain(floorPacks(NAUGHTY_LIST_SEASON.pack_weight_boost));
    expect(panel.textContent).toContain(weightLine(3));
    expect(panel.textContent).not.toMatch(/\d+(\.\d+)?%/);
    expect(panel.textContent).toContain(floorProgress(2, 10));
    expect(panel.textContent).toContain(closesLine(NAUGHTY_LIST_SEASON.ends_at));
    expect(panel.textContent).toContain('Sleazy Santa');
    expect(panel.textContent).toContain('On your list');
    expect(panel.textContent).toContain('Not yet');
    expect(panel.textContent).not.toContain(peekLine(10));
    expect(panel.querySelector('[data-season-weight]')).not.toBeNull();
    expect(panel.querySelector('img')).not.toBeNull();
  });

  it('pays a quest from the list once it is ready, and not twice', () => {
    load('active');
    useGameStore.setState({
      coins: 100,
      cardPacks: 0,
      seasonQuest: { seasonId: 'naughty-list', wins: 1, cards: 0, packs: 0, claimed: [] },
    });
    render({ initialTab: 'season' });
    const take = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Take Stay for the speech');
    expect(take).toBeTruthy();
    act(() => take.click());
    expect(useGameStore.getState().coins).toBe(180);
    expect(useGameStore.getState().seasonQuest.claimed).toContain('nl-stay');
    act(() => take.click());
    expect(useGameStore.getState().coins).toBe(180);
  });
});

describe('the gem shop while payments are closed', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('says the shop is opening soon and offers no card-payment button', () => {
    vi.stubEnv('VITE_PAYMENT_PROVIDER', '');
    render({ initialTab: 'gems' });
    expect(host.textContent).toContain('Gem shop opening soon');
    expect(host.querySelector('[data-gem-shop="closed"]')).not.toBeNull();
    expect([...host.querySelectorAll('[role="button"], button')].some((el) => /Buy \d+ gems|Buy Now|^\$\d/.test(el.getAttribute('aria-label') || el.textContent))).toBe(false);
  });
});

// Every "Get gems" route lands on this tab, so while card payments are closed
// it names where gems still come from, with the number each still holds and a
// way there, rather than ending at "opening soon".
describe('the closed gem shop routes a short player to free gems', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    useGameStore.setState(useGameStore.getInitialState(), true);
    localStorage.removeItem(TILL_KEY);
  });

  it('lists each source with the line gemSources reads off the tables', () => {
    vi.stubEnv('VITE_PAYMENT_PROVIDER', '');
    render({ initialTab: 'gems', onChallenges() {}, onDailyRewards() {}, onBattlePass() {} });
    const state = useGameStore.getState();
    const expected = gemSources(state, { dailyRewards: DAILY_REWARDS });
    const rows = [...host.querySelectorAll('[data-gem-source]')];
    expect(rows.map((r) => r.dataset.gemSource)).toEqual(expected.map((s) => s.id));
    rows.forEach((row, i) => {
      expect(row.textContent).toContain(expected[i].title);
      expect(row.textContent).toContain(expected[i].line);
      expect(row.textContent).not.toMatch(/!/);
    });
  });

  // The quests a reroll put on the board are the ones the line counts.
  it('counts the challenge board the player sees, rerolls and all', () => {
    vi.stubEnv('VITE_PAYMENT_PROVIDER', '');
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const night = new Date(2026, 11, 8, 20, 0, 0);
      vi.setSystemTime(night);
      const weekly = getWeeklyChallenges(night);
      const out = weekly.find((c) => c.reward.type !== 'gems');
      const into = WEEKLY_POOL.find((c) => c.reward.type === 'gems' && !weekly.includes(c));
      const rotation = [...getDailyChallenges(night), ...weekly];
      useGameStore.setState({
        claimedChallenges: rotation.filter((c) => c.id !== out.id).map((c) => c.id),
        questRerolls: {
          dailyKey: null, weeklyKey: weekKeyOf(night), dailyUsed: 0, weeklyUsed: 1,
          dailySwap: null, weeklySwap: { from: out.id, to: into.id },
        },
      });
      render({ initialTab: 'gems' });
      const row = host.querySelector('[data-gem-source="challenges"]');
      const expected = gemSources(useGameStore.getState(), { dailyRewards: DAILY_REWARDS, date: night })[0];
      expect(expected.gems).toBe(into.reward.amount);
      expect(row.textContent).toContain(expected.line);
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens each source through its own route', () => {
    vi.stubEnv('VITE_PAYMENT_PROVIDER', '');
    const called = [];
    render({
      initialTab: 'gems',
      onChallenges: () => called.push('challenges'),
      onDailyRewards: () => called.push('daily'),
      onBattlePass: () => called.push('pass'),
    });
    for (const name of ['Open Challenges', 'Open Daily Rewards', 'Open the Battle Pass']) {
      const button = [...host.querySelectorAll('button')].find((b) => b.textContent === name);
      expect(button, name).toBeTruthy();
      act(() => button.click());
    }
    expect(called).toEqual(['challenges', 'daily', 'pass']);
  });

  it('names the sources without buttons when no route is given', () => {
    vi.stubEnv('VITE_PAYMENT_PROVIDER', '');
    render({ initialTab: 'gems' });
    expect(host.querySelectorAll('[data-gem-source]')).toHaveLength(3);
    expect([...host.querySelectorAll('[data-gem-sources] button')]).toHaveLength(0);
  });

  // The demand question: one pick per bundle the checkout would sell, at the
  // price it would charge, plus "None of these". It is a toggle, never a buy.
  it('asks which bag a player would buy, keeps the pick, and takes no payment', () => {
    vi.stubEnv('VITE_PAYMENT_PROVIDER', '');
    render({ initialTab: 'gems' });
    const poll = host.querySelector('[data-gem-poll]');
    expect(poll.textContent).toContain('Picking one takes no payment.');
    const picks = [...poll.querySelectorAll('button[data-gem-pick]')];
    expect(picks.map((b) => b.dataset.gemPick)).toEqual(['gems_small', 'gems_medium', 'gems_large', 'gems_huge', 'gems_mega', 'none']);
    expect(picks.map((b) => b.getAttribute('aria-label'))).toEqual([
      '50 gems, $0.99', '150 gems, $2.99', '500 gems, $9.99', '1,200 gems, $19.99', '3,000 gems, $49.99', 'None of these',
    ]);
    for (const b of picks) expect(b.getAttribute('aria-label')).not.toMatch(/^Buy|^\$/);
    expect(poll.querySelector('[data-gem-poll-noted]').textContent).toBe('');

    const large = picks[2];
    act(() => large.click());
    expect(large.getAttribute('aria-pressed')).toBe('true');
    expect(readTill().wanted).toBe('gems_large');
    expect(poll.querySelector('[data-gem-poll-noted]').textContent).toBe('Noted: 500 gems at $9.99. This device hears when the till opens.');
    expect(useGameStore.getState().gems).toBe(useGameStore.getInitialState().gems);

    act(() => picks[5].click());
    expect(large.getAttribute('aria-pressed')).toBe('false');
    expect(readTill().wanted).toBe('none');

    // A returning player sees the pick they made.
    act(() => root.unmount());
    render({ initialTab: 'gems' });
    expect(host.querySelector('button[data-gem-pick="none"]').getAttribute('aria-pressed')).toBe('true');
  });

  it('notes the closed shop for opening night, and the open Shop ends the news', () => {
    vi.stubEnv('VITE_PAYMENT_PROVIDER', '');
    render({ initialTab: 'gems' });
    expect(readTill().closedSeen).toBe(true);
    expect(tillNews(true)).toBe(true);
    act(() => root.unmount());
    vi.stubEnv('VITE_PAYMENT_PROVIDER', 'ccbill');
    render({});
    expect(host.querySelector('[data-gem-sources]')).toBeNull();
    expect(tillNews(true)).toBe(false);
  });
});

// While the till is closed, the developer's Patreon is the one way to pay
// anyone, offered after the poll. Once a provider is set the closed till is
// not drawn, and the link goes with it: it is never offered beside the game's
// own gems. (The link itself, and Settings' copy of it, are pinned in
// PatreonLink.test.jsx.)
describe('the developer\'s Patreon in the Shop', () => {
  const patreonLinks = () => [...host.querySelectorAll('a[href^="https://www.patreon.com/"]')];
  afterEach(() => {
    vi.unstubAllEnvs();
    localStorage.removeItem(TILL_KEY);
  });

  it('follows the poll in the closed till, with its heading, its facts and one link out tagged shop', () => {
    vi.stubEnv('VITE_PAYMENT_PROVIDER', '');
    render({ initialTab: 'gems' });
    const closed = host.querySelector('[data-gem-shop="closed"]');
    const panel = closed.querySelector('[data-patreon="shop"]');
    expect(panel).not.toBeNull();
    const poll = closed.querySelector('[data-gem-poll]');
    expect(poll.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const heading = panel.querySelector('h4');
    expect(heading.textContent).toBe(PATREON_COPY.shopHeading);
    expect(panel.getAttribute('aria-labelledby')).toBe(heading.id);
    expect(panel.querySelector('[data-patreon-facts]').textContent).toBe(PATREON_COPY.facts);
    const links = patreonLinks();
    expect(links).toHaveLength(1);
    expect(panel.contains(links[0])).toBe(true);
    expect(links[0].getAttribute('href')).toBe(patreonHref('shop'));
    expect(links[0].getAttribute('target')).toBe('_blank');
    expect(links[0].getAttribute('rel')).toBe('noopener');
  });

  it('is not drawn once a payment provider is set, on any tab', () => {
    for (const provider of ['stripe', 'ccbill']) {
      vi.stubEnv('VITE_PAYMENT_PROVIDER', provider);
      for (const tab of ['gems', 'special', 'packs']) {
        render({ initialTab: tab });
        expect(pressed()).toHaveLength(1);
        expect(host.querySelector('[data-gem-shop="closed"]'), `${provider}, ${tab}`).toBeNull();
        expect(host.querySelector('[data-patreon]'), `${provider}, ${tab}`).toBeNull();
        expect(patreonLinks(), `${provider}, ${tab}`).toEqual([]);
        act(() => root.unmount());
        host.remove();
      }
    }
    // The open till's gem tab is the bundles, so the check above was of a
    // tab that drew something.
    render({ initialTab: 'gems' });
    expect(host.querySelectorAll('[aria-label^="Buy "]').length).toBeGreaterThan(0);
  });
});

// A gem shortcut spends gems, which are bought with real money, so a press
// only asks: the store's own gem confirm (the one the tiles use) spends, with
// its guards on a double-click and a held key. They used to buy on one click.
describe('the gem shortcuts under Card Packs', () => {
  const instant = convenienceById('instant_open');
  const shortcut = (name) => [...host.querySelectorAll('button')].find((b) => b.textContent.startsWith(name));
  const ask = () => [...host.querySelectorAll('[role="dialog"]')].find((d) => d.getAttribute('aria-label') !== 'Shop') ?? null;
  const buyButton = () => ask().querySelector(`button[aria-label="Buy for ${instant.gems} gems"]`);
  beforeEach(() => {
    vi.useFakeTimers();
    useGameStore.setState(useGameStore.getInitialState(), true);
    useGameStore.setState({ gems: 200 });
  });
  afterEach(() => {
    vi.useRealTimers();
    useGameStore.setState(useGameStore.getInitialState(), true);
    act(() => resetToasts());
  });

  it('asks on the press, and only the confirm spends', () => {
    render({});
    act(() => shortcut(instant.name).click());
    expect(useGameStore.getState().gems).toBe(200);
    expect(useGameStore.getState().instantOpen).toBe(false);
    expect(ask().textContent).toContain(`Buy ${instant.name}?`);
    expect(ask().textContent).toContain(instant.blurb);
    expect(ask().textContent).toContain(`You have 200 gems · ${200 - instant.gems} after`);
    // The second click of the double-click that opened it lands on Buy.
    act(() => buyButton().click());
    expect(useGameStore.getState().gems).toBe(200);

    act(() => { vi.advanceTimersByTime(REPEAT_BUY_MS + 1); });
    act(() => buyButton().click());
    expect(useGameStore.getState().gems).toBe(200 - instant.gems);
    expect(useGameStore.getState().instantOpen).toBe(true);
    expect(ask()).toBeNull();
  });

  it('spends nothing on Cancel', () => {
    render({});
    act(() => shortcut(instant.name).click());
    act(() => { vi.advanceTimersByTime(REPEAT_BUY_MS + 1); });
    act(() => [...ask().querySelectorAll('button')].find((b) => b.textContent === 'Cancel').click());
    expect(ask()).toBeNull();
    expect(useGameStore.getState().gems).toBe(200);
    expect(useGameStore.getState().instantOpen).toBe(false);
  });

  it('ignores a held key’s auto-repeat, and wears the glass and the focus outline', () => {
    render({});
    const button = shortcut(instant.name);
    const held = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
    act(() => { button.dispatchEvent(held); });
    expect(held.defaultPrevented).toBe(true);
    for (const cls of ['btn-glass', 'min-h-11', ...FOCUS_OUTLINE.split(' ')]) expect(button.classList).toContain(cls);
  });

  it('says so, and spends nothing, when the store refuses a confirmed one', () => {
    const toasts = [];
    const Probe = () => { toasts.push(useToast().toasts); return null; };
    const probeHost = document.createElement('div');
    const probeRoot = createRoot(probeHost);
    act(() => probeRoot.render(createElement(Probe)));
    render({});
    act(() => shortcut(instant.name).click());
    // Another tab bought it while this confirm was up.
    act(() => useGameStore.setState({ instantOpen: true }));
    act(() => { vi.advanceTimersByTime(REPEAT_BUY_MS + 1); });
    act(() => buyButton().click());
    expect(useGameStore.getState().gems).toBe(200);
    expect(toasts.at(-1).map((t) => t.description)).toContain('Already yours. No gems spent.');
    act(() => probeRoot.unmount());
  });

  it('answers "Not enough gems" at once when the balance is short, with no confirm', () => {
    useGameStore.setState({ gems: instant.gems - 1 });
    const toasts = [];
    const Probe = () => { toasts.push(useToast().toasts); return null; };
    const probeHost = document.createElement('div');
    const probeRoot = createRoot(probeHost);
    act(() => probeRoot.render(createElement(Probe)));
    render({});
    act(() => shortcut(instant.name).click());
    expect(ask()).toBeNull();
    expect(useGameStore.getState().gems).toBe(instant.gems - 1);
    expect(useGameStore.getState().instantOpen).toBe(false);
    expect(toasts.at(-1).map((t) => t.description)).toContain('Not enough gems');
    act(() => probeRoot.unmount());
  });
});

// The poll's line says a pick is counted only once PostHog has it. A pick
// made before analytics was allowed used to be dropped, and once analytics
// was allowed the line claimed it counted while nothing had been sent, and
// tapping it again sent nothing. Then it said so of a pick only queued for an
// SDK that had not loaded, and might never.
describe('the closed till\'s poll and the count', () => {
  const COUNTED = 'Your pick is counted';
  const allow = () => localStorage.setItem(CONSENT_KEY, consentRecord('granted', 0));
  const picksSent = (spy) => spy.mock.calls.filter(([name]) => name === 'gem_interest').map(([, props]) => props.bundle);
  const noted = () => host.querySelector('[data-gem-poll-noted]').textContent;
  const reopen = () => {
    act(() => root.unmount());
    host.remove();
    render({ initialTab: 'gems' });
  };
  // analytics.trackEvent as a loaded SDK answers it: the event is taken, and
  // its onSent runs at once.
  const delivering = () => vi.spyOn(analytics, 'trackEvent').mockImplementation((_name, _props, onSent) => { onSent?.(); });
  // ...and as one still loading: held, its onSent run only when `land` says
  // the SDK has arrived.
  const queueing = () => {
    const held = [];
    const spy = vi.spyOn(analytics, 'trackEvent').mockImplementation((_name, _props, onSent) => { if (onSent) held.push(onSent); });
    return { spy, land: () => { for (const onSent of held.splice(0)) onSent(); } };
  };
  beforeEach(() => {
    vi.stubEnv('VITE_PAYMENT_PROVIDER', '');
    vi.stubEnv('VITE_PRODUCT_ANALYTICS', '1');
    localStorage.removeItem(TILL_KEY);
    localStorage.removeItem(CONSENT_KEY);
    resetPickSendsForTests();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    localStorage.removeItem(TILL_KEY);
    localStorage.removeItem(CONSENT_KEY);
  });

  it('sends a pick made before analytics was allowed once it is, and only then says counted', () => {
    const spy = delivering();
    render({ initialTab: 'gems' });
    const large = () => host.querySelector('button[data-gem-pick="gems_large"]');
    act(() => large().click());
    expect(picksSent(spy)).toEqual([]);
    expect(noted()).not.toContain(COUNTED);

    // Allowed while the Shop is still up: nothing has been sent, so nothing is claimed.
    allow();
    act(() => root.render(createElement(Shop, { onClose() {}, initialTab: 'gems' })));
    expect(noted()).not.toContain(COUNTED);
    expect(picksSent(spy)).toEqual([]);

    // The next time the Shop opens, the kept pick goes, once.
    reopen();
    expect(picksSent(spy)).toEqual(['gems_large']);
    expect(noted()).toContain(COUNTED);
    reopen();
    act(() => large().click());
    expect(picksSent(spy)).toEqual(['gems_large']);
    expect(noted()).toContain(COUNTED);
  });

  it('sends a pick made with analytics allowed at once, and says so, and never twice', () => {
    allow();
    const spy = delivering();
    render({ initialTab: 'gems' });
    act(() => host.querySelector('button[data-gem-pick="gems_small"]').click());
    expect(picksSent(spy)).toEqual(['gems_small']);
    expect(noted()).toContain(COUNTED);
    act(() => host.querySelector('button[data-gem-pick="gems_small"]').click());
    reopen();
    expect(picksSent(spy)).toEqual(['gems_small']);
    expect(noted()).toContain(COUNTED);
    // A changed pick is counted again.
    act(() => host.querySelector('button[data-gem-pick="none"]').click());
    expect(picksSent(spy)).toEqual(['gems_small', 'none']);
  });

  it('sends the kept pick whichever tab the Shop opens on', () => {
    const spy = delivering();
    render({ initialTab: 'gems' });
    act(() => host.querySelector('button[data-gem-pick="gems_medium"]').click());
    act(() => root.unmount());
    host.remove();
    allow();
    render({});
    expect(pressed()).toEqual(['Card Packs']);
    expect(picksSent(spy)).toEqual(['gems_medium']);
    act(() => root.unmount());
    host.remove();
    render({ initialTab: 'gems' });
    expect(picksSent(spy)).toEqual(['gems_medium']);
    expect(noted()).toContain(COUNTED);
  });

  it('tapping a pick that was never sent, once analytics is allowed, sends it', () => {
    const spy = delivering();
    render({ initialTab: 'gems' });
    act(() => host.querySelector('button[data-gem-pick="gems_huge"]').click());
    allow();
    act(() => host.querySelector('button[data-gem-pick="gems_huge"]').click());
    expect(picksSent(spy)).toEqual(['gems_huge']);
    expect(noted()).toContain(COUNTED);
  });

  it('says a pick is counted only once PostHog has it, and says so then', () => {
    allow();
    const { spy, land } = queueing();
    render({ initialTab: 'gems' });
    act(() => host.querySelector('button[data-gem-pick="gems_large"]').click());
    expect(picksSent(spy)).toEqual(['gems_large']);
    expect(noted()).not.toContain(COUNTED);
    expect(readTill()).toMatchObject({ wanted: 'gems_large', counted: false });

    act(() => land());
    expect(noted()).toContain(COUNTED);
    expect(readTill()).toMatchObject({ wanted: 'gems_large', counted: true });
  });

  // The poll's mount and the Shop's both send a kept pick not yet counted.
  it('sends a pick still on its way once, however often the Shop opens, and the poll then up hears when it lands', () => {
    allow();
    const { spy, land } = queueing();
    render({ initialTab: 'gems' });
    act(() => host.querySelector('button[data-gem-pick="gems_medium"]').click());
    reopen();
    reopen();
    expect(picksSent(spy)).toEqual(['gems_medium']);
    expect(noted()).not.toContain(COUNTED);

    act(() => land());
    expect(noted()).toContain(COUNTED);
  });

  it('lets a pick land after the Shop has closed, keeping the count without touching the closed poll', () => {
    allow();
    const { spy, land } = queueing();
    render({ initialTab: 'gems' });
    act(() => host.querySelector('button[data-gem-pick="none"]').click());
    act(() => root.unmount());
    host.remove();
    const errors = vi.spyOn(console, 'error');
    land();
    expect(errors).not.toHaveBeenCalled();
    expect(readTill()).toMatchObject({ wanted: 'none', counted: true });

    render({ initialTab: 'gems' });
    expect(picksSent(spy)).toEqual(['none']);
    expect(noted()).toContain(COUNTED);
  });

  it('never says counted of a pick PostHog never got', () => {
    allow();
    const { spy } = queueing();
    render({ initialTab: 'gems' });
    act(() => host.querySelector('button[data-gem-pick="gems_mega"]').click());
    reopen();
    expect(picksSent(spy)).toEqual(['gems_mega']);
    expect(noted()).not.toContain(COUNTED);
    expect(readTill().counted).toBe(false);
  });

  // The poll's mount and the Shop's both send a kept pick the record does
  // not call counted. With a storage that reads but will not keep the count,
  // that was the pick sent twice on every open, swelling the poll.
  it('sends a kept pick once a page load when the storage will not keep the count', () => {
    allow();
    localStorage.setItem(TILL_KEY, JSON.stringify({ v: 1, closedSeen: true, wanted: 'gems_large' }));
    const write = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function keepNoTill(key, value) {
      if (key !== TILL_KEY) write.call(this, key, value);
    });
    const spy = delivering();
    render({ initialTab: 'gems' });
    expect(picksSent(spy)).toEqual(['gems_large']);
    expect(noted()).toContain(COUNTED);
    reopen();
    reopen();
    expect(picksSent(spy)).toEqual(['gems_large']);
    expect(noted()).toContain(COUNTED);
    expect(readTill()).toMatchObject({ wanted: 'gems_large', counted: false });
  });
});
