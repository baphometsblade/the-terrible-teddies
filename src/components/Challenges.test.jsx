import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

// jsdom has no canvas to throw confetti on.
vi.mock('@/lib/celebrate', () => ({ celebrate: vi.fn() }));

import Challenges, { REWARD_LOOK, RewardChip, rewardLabel } from './Challenges';
import { useGameStore } from '@/stores/gameStore';
import { DAILY_POOL, WEEKLY_POOL, ALL_CLEAR_BONUS, getDailyChallenges, rewardWords } from '@/stores/challenges';
import { ONE_MORE_FIGHT } from '@/lib/oneMoreLines';
import { useToast } from '@/components/ui/use-toast';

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
    expect(host.querySelector('button[aria-label^="Reroll"]')).toBeNull();
    expect(host.textContent).toContain('Tonight’s reroll already went home.');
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
