import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act } from 'react';
import { MotionGlobalConfig } from 'framer-motion';
import { createRoot } from 'react-dom/client';

// jsdom has no canvas to throw confetti on.
vi.mock('@/lib/celebrate', () => ({ celebrate: vi.fn() }));

import Challenges, { REWARD_LOOK, RewardChip, rewardLabel } from './Challenges';
import { useGameStore } from '@/stores/gameStore';
import { DAILY_POOL, WEEKLY_POOL, ALL_CLEAR_BONUS, getDailyChallenges, rewardWords } from '@/stores/challenges';
import { ONE_MORE_FIGHT } from '@/lib/oneMoreLines';
import { useToast, resetToasts } from '@/components/ui/use-toast';
import { REROLL_GEMS, PAID_REROLLS_PER_DAY, REROLL_REFUSED, paidRerollLine } from '@/lib/convenience';
import { REPEAT_BUY_MS } from './StoreTile';
import { visibleChallenges } from '@/lib/questReroll';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

describe('reward labels', () => {
  // Every reward a challenge can pay has a name in words. The claim toast
  // printed the type key ("Claimed: 1 legendaryPack", "2 pack", "100 xp"),
  // so a reward type added to the pools without a label fails here.
  it('names every reward type the challenge pools pay', () => {
    const types = [...new Set([...DAILY_POOL, ...WEEKLY_POOL].map((c) => c.reward.type))];
    expect(types.filter((t) => !REWARD_LOOK[t])).toEqual([]);
  });

  // The weekly bonus's 1000 coins printed as "1000", beside wallet chips
  // reading "1,234".
  it('draws a reward chip with a thousands separator', () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    act(() => root.render(<RewardChip type="coins" amount={1000} />));
    expect(host.textContent).toBe('1,000 coins');
    act(() => root.unmount());
  });

  // The battle's result line names rewards from challenges.js's table; the
  // dialog says them the same way, so the two cannot drift.
  it('says every reward in the words the result panel uses', () => {
    for (const type of Object.keys(REWARD_LOOK)) {
      for (const amount of [1, 2, 1000]) expect(rewardLabel(type, amount)).toBe(rewardWords(type, amount));
    }
  });

  it('says the reward the way a player would', () => {
    expect(rewardLabel('legendaryPack', 1)).toBe('1 Legendary Pack');
    expect(rewardLabel('pack', 2)).toBe('2 Card Packs');
    expect(rewardLabel('xp', 100)).toBe('100 XP');
    expect(rewardLabel('coins', 1000)).toBe('1,000 coins');
    expect(rewardLabel('gems', 1)).toBe('1 gem');
  });
});

describe('rerolling a challenge', () => {
  let host;
  let root;
  beforeEach(() => {
    localStorage.clear();
    useGameStore.setState(useGameStore.getInitialState(), true);
    useGameStore.setState({
      todayWins: 0, todayBattles: 0, todayDamageDealt: 0, todayCardsPlayed: 0,
      dailyStatsDate: new Date().toDateString(), claimedChallenges: [],
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('swaps one quest and spends the day’s reroll', () => {
    act(() => root.render(<Challenges onClose={() => {}} />));
    const before = [...host.querySelectorAll('h3')].map((heading) => heading.textContent);
    const button = host.querySelector('button[aria-label^="Reroll"]');
    expect(button).toBeTruthy();
    act(() => button.click());
    const after = [...host.querySelectorAll('h3')].map((heading) => heading.textContent);
    expect(after).not.toEqual(before);
    // The free one is gone; what is left is priced.
    const free = [...host.querySelectorAll('button[aria-label^="Reroll"]')]
      .filter((b) => !/ for \d+ gems$/.test(b.getAttribute('aria-label')));
    expect(free).toEqual([]);
    expect(host.textContent).toContain('Tonight’s reroll already went home.');
  });
});

// Past the free reroll, a reroll costs gems. It is the same control on the
// same card, priced, and it spends from the store's gem confirm: one press
// only asks. It used to be one "Buy reroll" line aimed at the first open
// quest, which after the free reroll was the quest that reroll brought in,
// and buying it put the dumped quest back and took the gems.
describe('a paid reroll', () => {
  let host;
  let root;
  const PAID = new RegExp(`^Reroll (.+) for ${REROLL_GEMS} gems$`);
  const paidButtons = () => [...host.querySelectorAll('button')]
    .filter((b) => PAID.test(b.getAttribute('aria-label') || ''));
  const names = () => [...host.querySelectorAll('h3')].map((heading) => heading.textContent);
  const confirm = () => [...host.querySelectorAll('[role="dialog"]')].find((d) => d.getAttribute('aria-label') !== 'Challenges') ?? null;
  const spendFree = () => act(() => host.querySelector('button[aria-label^="Reroll"]').click());

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    useGameStore.setState(useGameStore.getInitialState(), true);
    useGameStore.setState({
      todayWins: 0, todayBattles: 0, todayDamageDealt: 0, todayCardsPlayed: 0,
      dailyStatsDate: new Date().toDateString(), claimedChallenges: [], gems: 100,
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    // A refusal's toast stays in the shared toast state; the next suite
    // counts toasts from zero.
    act(() => resetToasts());
    vi.useRealTimers();
  });

  it('is offered on every open quest once the free one is spent, and not before', () => {
    act(() => root.render(<Challenges onClose={() => {}} />));
    expect(paidButtons()).toEqual([]);
    spendFree();
    const offered = paidButtons();
    expect(offered.map((b) => b.getAttribute('aria-label').replace(PAID, '$1'))).toEqual(names());
    for (const b of offered) expect(b.className).toContain('h-11');
  });

  it('spends nothing on the press, and the confirm swaps the quest it was pressed on', () => {
    act(() => root.render(<Challenges onClose={() => {}} />));
    spendFree();
    const before = names();
    const target = paidButtons()[2];
    const name = target.getAttribute('aria-label').replace(PAID, '$1');
    act(() => target.click());
    expect(useGameStore.getState().gems).toBe(100);
    expect(names()).toEqual(before);
    expect(confirm().textContent).toContain(`Reroll ${name}?`);
    expect(confirm().textContent).toContain(`You have 100 gems · ${100 - REROLL_GEMS} after`);

    // Past the moment in which a press is the opening double-click's second.
    act(() => { vi.advanceTimersByTime(REPEAT_BUY_MS + 1); });
    act(() => confirm().querySelector(`button[aria-label="Reroll for ${REROLL_GEMS} gems"]`).click());
    expect(useGameStore.getState().gems).toBe(100 - REROLL_GEMS);
    expect(confirm()).toBeNull();
    const after = names();
    expect(after).toHaveLength(before.length);
    expect(after).not.toContain(name);
    expect(after.filter((n, i) => n !== before[i])).toHaveLength(1);
    expect(after.indexOf(before[2])).toBe(-1);
  });

  it("takes no press for its confirm's first moment, and Cancel spends nothing", () => {
    act(() => root.render(<Challenges onClose={() => {}} />));
    spendFree();
    act(() => paidButtons()[0].click());
    const buy = confirm().querySelector(`button[aria-label="Reroll for ${REROLL_GEMS} gems"]`);
    act(() => buy.click());
    expect(useGameStore.getState().gems).toBe(100);
    expect(confirm()).not.toBeNull();
    act(() => [...confirm().querySelectorAll('button')].find((b) => b.textContent === 'Cancel').click());
    expect(confirm()).toBeNull();
    expect(useGameStore.getState().gems).toBe(100);
    expect(useGameStore.getState().paidRerollsToday).toBe(0);
  });

  it("ignores a held key's auto-repeat on the priced reroll", () => {
    act(() => root.render(<Challenges onClose={() => {}} />));
    spendFree();
    const keydown = (el, init) => {
      const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
      act(() => { el.dispatchEvent(e); });
      return e;
    };
    expect(keydown(paidButtons()[0], { key: 'Enter', repeat: true }).defaultPrevented).toBe(true);
    expect(keydown(paidButtons()[0], { key: 'Enter' }).defaultPrevented).toBe(false);
  });

  it('goes straight to "Not enough gems" when the balance is short, with no confirm', () => {
    useGameStore.setState({ gems: REROLL_GEMS - 1 });
    act(() => root.render(<Challenges onClose={() => {}} />));
    spendFree();
    const toasts = [];
    const Probe = () => { toasts.push(useToast().toasts); return null; };
    const probeHost = document.createElement('div');
    const probeRoot = createRoot(probeHost);
    act(() => probeRoot.render(<Probe />));
    const before = names();
    act(() => paidButtons()[0].click());
    expect(confirm()).toBeNull();
    expect(useGameStore.getState().gems).toBe(REROLL_GEMS - 1);
    expect(names()).toEqual(before);
    expect(toasts.at(-1).map((t) => t.description)).toContain('Not enough gems');
    act(() => probeRoot.unmount());
  });

  it('says so, and spends nothing, when the store refuses a confirmed one', () => {
    act(() => root.render(<Challenges onClose={() => {}} />));
    spendFree();
    const toasts = [];
    const Probe = () => { toasts.push(useToast().toasts); return null; };
    const probeHost = document.createElement('div');
    const probeRoot = createRoot(probeHost);
    act(() => probeRoot.render(<Probe />));
    act(() => paidButtons()[0].click());
    // Another tab used the day's paid rerolls while this confirm was up.
    act(() => useGameStore.setState({ paidRerollDay: new Date().toDateString(), paidRerollsToday: PAID_REROLLS_PER_DAY }));
    act(() => { vi.advanceTimersByTime(REPEAT_BUY_MS + 1); });
    act(() => confirm().querySelector(`button[aria-label="Reroll for ${REROLL_GEMS} gems"]`).click());
    expect(useGameStore.getState().gems).toBe(100);
    expect(toasts.at(-1).map((t) => t.description)).toContain(REROLL_REFUSED);
    act(() => probeRoot.unmount());
  });

  it('is not offered once the day’s paid rerolls are used', () => {
    useGameStore.setState({ paidRerollDay: new Date().toDateString(), paidRerollsToday: PAID_REROLLS_PER_DAY });
    act(() => root.render(<Challenges onClose={() => {}} />));
    spendFree();
    expect(paidButtons()).toEqual([]);
    expect(host.querySelector('[data-reroll-line]').textContent).toBe('Tonight’s reroll already went home.');
  });

  it('is not offered once the week has no quest left to swap in', async () => {
    // Real timers: the tab change waits on the daily list's exit frame.
    vi.useRealTimers();
    const store = useGameStore.getState;
    const firstWeekly = () => visibleChallenges(store(), new Date()).weekly[0].id;
    store().rerollQuest('weekly', firstWeekly());
    // Later days of the same week: the day's count starts again, the pool does not.
    let swaps = 1;
    for (;;) {
      useGameStore.setState({ paidRerollsToday: 0 });
      if (!store().buyQuestReroll('weekly', firstWeekly())) break;
      swaps += 1;
    }
    expect(swaps).toBe(WEEKLY_POOL.length - 4);
    useGameStore.setState({ gems: 100, paidRerollsToday: 0 });
    MotionGlobalConfig.skipAnimations = true;
    try {
      act(() => root.render(<Challenges onClose={() => {}} />));
      act(() => [...host.querySelectorAll('button')].find((b) => b.textContent.startsWith('Weekly')).click());
      await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 100); }); });
      // The weekly list is the one drawn, every quest on it still open.
      expect(names()).toEqual(visibleChallenges(store(), new Date()).weekly.map((c) => c.name));
      expect(host.querySelectorAll('[role="progressbar"]').length).toBeGreaterThan(0);
      expect(paidButtons()).toEqual([]);
      expect(host.querySelector('[data-reroll-line]').textContent).toBe('This week’s reroll already went home.');
    } finally {
      MotionGlobalConfig.skipAnimations = false;
    }
  });

  it('says what one costs and how many the day has left', () => {
    act(() => root.render(<Challenges onClose={() => {}} />));
    const line = () => host.querySelector('[data-reroll-line]').textContent;
    expect(line()).toBe('One reroll. Dump a quest you don’t fancy.');
    spendFree();
    expect(line()).toBe(`Tonight’s reroll already went home. ${paidRerollLine(PAID_REROLLS_PER_DAY)}`);
    act(() => paidButtons()[0].click());
    act(() => { vi.advanceTimersByTime(REPEAT_BUY_MS + 1); });
    act(() => confirm().querySelector(`button[aria-label="Reroll for ${REROLL_GEMS} gems"]`).click());
    expect(line()).toBe(`Tonight’s reroll already went home. ${paidRerollLine(PAID_REROLLS_PER_DAY - 1)}`);
  });
});

describe('claiming a challenge', () => {
  let host;
  let root;
  beforeEach(() => {
    localStorage.clear();
    // A clean store, not resetProgress: a reset keeps gems, packs, the pass and
    // the claim ledgers, which would leak from one test into the next.
    useGameStore.setState(useGameStore.getInitialState(), true);
    useGameStore.setState({
      todayWins: 10, todayBattles: 10, todayDamageDealt: 500, todayCardsPlayed: 50,
      dailyStatsDate: new Date().toDateString(), claimedChallenges: [],
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
  });

  it('pays out in place and in words, not in a toast over the dialog', () => {
    vi.useFakeTimers();
    act(() => root.render(<Challenges onClose={() => {}} />));
    const [first] = getDailyChallenges();
    const toasts = [];
    // Anything that still raised a toast would land in the shared toast state.
    const Probe = () => { toasts.push(useToast().toasts.length); return null; };
    const probeHost = document.createElement('div');
    const probeRoot = createRoot(probeHost);
    act(() => probeRoot.render(<Probe />));

    const claim = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Claim');
    act(() => claim.click());

    const status = host.querySelector('[role="status"]');
    expect(status.textContent).toBe(`${first.name} claimed: ${rewardLabel(first.reward.type, first.reward.amount)}.`);
    const float = host.querySelector('[data-claim-float]');
    expect(float?.textContent).toBe(`+${first.reward.amount.toLocaleString()}`);
    expect(float.closest('[aria-hidden="true"]')).toBeTruthy();
    expect(toasts.at(-1)).toBe(0);

    // The float is an event, not a fixture: it goes once it has risen.
    act(() => { vi.advanceTimersByTime(1300); });
    expect(host.querySelector('[data-claim-float]')).toBeNull();
    // The words stay for anyone who reads the region again.
    expect(status.textContent).toContain(first.name);
    act(() => probeRoot.unmount());
  });
});

describe('the foot of the list', () => {
  let host;
  let root;
  beforeEach(() => {
    localStorage.clear();
    useGameStore.setState(useGameStore.getInitialState(), true);
    useGameStore.setState({ dailyStatsDate: new Date().toDateString(), claimedChallenges: [] });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });
  const fight = () => [...host.querySelectorAll('button')].find((b) => b.textContent === ONE_MORE_FIGHT);

  // The bonus shelf reads the table the menu's badge and the result line count.
  it('shows the bonus from the all-clear table', () => {
    act(() => root.render(<Challenges onClose={() => {}} />));
    const shelf = host.querySelector('[data-bonus-line]').parentElement;
    const { gems, coins } = ALL_CLEAR_BONUS.daily;
    expect(shelf.textContent).toContain(`${gems.toLocaleString()} gems`);
    expect(shelf.textContent).toContain(`${coins.toLocaleString()} coins`);
  });

  it('offers a fight at the end of the list, once, and only with somewhere to take it', () => {
    act(() => root.render(<Challenges onClose={() => {}} />));
    expect(fight()).toBeUndefined();

    const onFight = vi.fn();
    act(() => root.render(<Challenges onClose={() => {}} onFight={onFight} />));
    const button = fight();
    expect(button).toBeTruthy();
    // In the scrolling list, after the last card, not in the fixed chrome.
    const list = host.querySelector('[role="region"]');
    expect(list.contains(button)).toBe(true);
    expect(list.lastElementChild).toBe(button);
    expect(button.className).toContain('h-11');
    act(() => button.click());
    expect(onFight).toHaveBeenCalledTimes(1);
  });
});
