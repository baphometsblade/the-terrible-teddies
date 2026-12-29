import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { StrictMode, act } from 'react';
import { createRoot } from 'react-dom/client';

// jsdom has no canvas to throw confetti on; the test only needs to know it
// was asked for.
vi.mock('@/lib/celebrate', () => ({ celebrate: vi.fn() }));
vi.mock('@/lib/coinGrantClient', () => ({
  claimDailyBonus: vi.fn(() => Promise.resolve(null)),
  claimMorningBonus: vi.fn(() => Promise.resolve(null)),
}));

import DailyRewards from './DailyRewards';
import { useGameStore, ALL_CARDS, DAILY_REWARDS } from '@/stores/gameStore';
import { celebrate } from '@/lib/celebrate';
import { getTimeUntilReset } from '@/lib/resetTimer';
import { DAILY_KICKERS, DAILY_PAID_SUBS, DAILY_CLAIM_REFUSED, CARD_DAY_LEAD_IN } from '@/lib/dailyLines';
import { claimDailyBonus, claimMorningBonus } from '@/lib/coinGrantClient';
import { MORNING_AFTER } from '@/lib/morningAfter';
import { DAILY_CARD_SUBSTITUTE, tomorrowLine } from '@/lib/nextStool';
import { weekCoinBonus } from '@/lib/loginStreak';
import { collectiblePool } from '@/lib/seasons';
import { plaqueBonus } from '@/lib/plaques';
import { readFileSync } from 'fs';
import { resolve } from 'path';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const get = () => useGameStore.getState();
let host;
let root;
const render = (onClose = () => {}) => act(() => {
  root.render(<StrictMode><DailyRewards onClose={onClose} /></StrictMode>);
});
const button = (name) => [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === name);
const look = (day) => host.querySelector(`[data-day="${day}"]`)?.getAttribute('data-look');

// 10:00 local on a mid-June day, with yesterday's claim on record: today is
// day 2 of the streak, which grants 75 coins and a card.
const NOW = new Date(2026, 5, 17, 10, 0, 0);
const yesterday = () => { const d = new Date(NOW); d.setDate(d.getDate() - 1); return d.toDateString(); };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  localStorage.clear();
  // A clean store, not resetProgress: a reset keeps gems, packs, the pass and
  // the claim ledgers, which would leak from one test into the next.
  useGameStore.setState(useGameStore.getInitialState(), true);
  useGameStore.setState({
    coins: 0, lastLoginDate: yesterday(), consecutiveLogins: 1,
    ownedCards: ALL_CARDS.slice(0, 10).map((c) => c.id),
    // The card reveal skips its deal with Animations off; jsdom has no layout.
    animationsEnabled: false,
  });
  celebrate.mockClear();
  // jsdom lays nothing out, so it has no scrollIntoView; the panel calls it
  // to keep the button in view as the claim grows the panel.
  Element.prototype.scrollIntoView = vi.fn();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe('Daily Rewards', () => {
  it('waits for the tap: opening the panel grants nothing', () => {
    // It used to claim on mount, so the panel opened on "Claimed!" and the
    // player never pressed anything to collect.
    render();
    expect(get().coins).toBe(0);
    expect(get().lastLoginDate).toBe(yesterday());
    expect(button('Claim')).toBeTruthy();
    expect(look(2)).toBe('today');
    expect(look(1)).toBe('past');
    // The deck's line ("is on the house"): the day is still said.
    expect(host.textContent).toContain('Day 2 is on the house');
  });

  // The House's lines around the plain parts. The kicker follows the bar clock
  // (10:00 is the 'early' band), the streak chip keeps the number and an sr-only
  // prefix, and the card-day lead-in sits above the cards without wrapping one.
  it('says the House lines: a kicker for the hour, the bender chip, a line under "claimed"', async () => {
    render();
    expect(DAILY_KICKERS.early).toContain(host.querySelector('[data-daily-kicker]').textContent);
    const chip = host.querySelector('.sr-only').parentElement;
    expect(chip.textContent).toBe('Login streak: On a 1-day bender');
    expect(host.querySelector('[data-paid-sub]')).toBeNull();
    act(() => button('Claim').click());
    expect(DAILY_PAID_SUBS).toContain(host.querySelector('[data-paid-sub]').textContent);
    expect(host.querySelector('[data-card-lead-in]').textContent).toBe(CARD_DAY_LEAD_IN);
    expect(host.querySelector('[role="status"]').textContent).toContain('Day 2 claimed: 75 coins and 1 card.');
    await act(async () => { await import('./CardPackOpening'); });
  });

  it('calls a lapsed or new streak what it is', () => {
    useGameStore.setState({ lastLoginDate: null, consecutiveLogins: 0 });
    render();
    expect(host.textContent).toContain('Login streak: Between benders');
    expect(host.textContent).toContain('Claim it to start a streak. Habits form fast.');
  });

  it('collects on Claim: stamps today, names the card, and turns the button into Continue', async () => {
    render();
    const claim = button('Claim');
    claim.focus();
    act(() => claim.click());
    expect(get().coins).toBeGreaterThanOrEqual(75);
    expect(get().lastLoginDate).toBe(NOW.toDateString());
    // Under StrictMode, still one grant.
    expect(get().consecutiveLogins).toBe(2);
    expect(look(2)).toBe('stamped');
    expect(look(3)).toBe('tomorrow');
    // The same element, so the focus the tap gave it stays.
    expect(button('Continue')).toBe(claim);
    expect(document.activeElement).toBe(claim);

    const granted = get().ownedCards.filter((id) => !ALL_CARDS.slice(0, 10).some((c) => c.id === id));
    expect(granted).toHaveLength(1);
    const card = ALL_CARDS.find((c) => c.id === granted[0]);
    const status = host.querySelector('[role="status"]').textContent;
    expect(status).toContain('Day 2 claimed: 75 coins and 1 card.');
    expect(status).toContain(`New card: ${card.name}`);
    // And the card itself is on the table, face up with Animations off, once
    // the reveal's module (loaded only on a card day) has arrived.
    await act(async () => { await import('./CardPackOpening'); });
    await act(async () => {});
    expect(host.querySelector(`[data-granted-card="${card.id}"] [data-reveal-card="up"]`)).toBeTruthy();

    act(() => { vi.advanceTimersByTime(300); });
    expect(celebrate).toHaveBeenCalledTimes(1);
    // The claim grew the panel; the button it turned into is brought back
    // into view.
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
    expect(Element.prototype.scrollIntoView.mock.contexts.at(-1)).toBe(claim);
  });

  // Claim turns into Continue on the same element, so a quick double tap's
  // second half landed on Continue and closed the panel before the payout
  // and the card were seen.
  it('holds Continue for a beat after the claim, so a double tap does not close it', () => {
    const onClose = vi.fn();
    render(onClose);
    const claim = button('Claim');
    act(() => claim.click());
    act(() => claim.click());
    expect(onClose).not.toHaveBeenCalled();
    expect(claim.getAttribute('aria-disabled')).toBe('true');
    act(() => { vi.advanceTimersByTime(400); });
    expect(claim.hasAttribute('aria-disabled')).toBe(false);
    act(() => claim.click());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('with motion on, holds until the card has turned, and a tap in the beat turns it at once', async () => {
    useGameStore.setState({ animationsEnabled: true });
    const onClose = vi.fn();
    render(onClose);
    await act(async () => { await import('./CardPackOpening'); });
    const claim = button('Claim');
    act(() => claim.click());
    act(() => { vi.advanceTimersByTime(250); });
    // The second tap: nothing closes, and the card, not yet even dealt, is
    // put on the table face up.
    act(() => claim.click());
    await act(async () => {});
    expect(onClose).not.toHaveBeenCalled();
    expect(host.querySelector('[data-granted-card] [data-reveal-card="up"]')).toBeTruthy();
    // Still held until the turn the timeline planned (1.1s, plus a beat).
    act(() => { vi.advanceTimersByTime(1000); });
    act(() => claim.click());
    expect(onClose).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(300); });
    act(() => claim.click());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('reopens on today stamped and the time to the next reward', () => {
    useGameStore.setState({ lastLoginDate: NOW.toDateString(), consecutiveLogins: 2 });
    render();
    expect(look(2)).toBe('stamped');
    expect(look(3)).toBe('tomorrow');
    expect(button('Continue')).toBeTruthy();
    expect(button('Claim')).toBeUndefined();
    expect(host.textContent).toContain(`Next reward in ${getTimeUntilReset(false, NOW)}`);
    const state = get();
    expect(host.querySelector('[data-tomorrow]').textContent).toBe(tomorrowLine(2, DAILY_REWARDS, {
      streak: state.consecutiveLogins + 1,
      availableCards: collectiblePool(ALL_CARDS).filter((card) => !state.ownedCards.includes(card.id)).length,
      plaqueCoins: plaqueBonus(state.claimedPlaques),
    }));
    expect(get().coins).toBe(0);
  });

  it('quotes the week bonus once the next claim crosses a week, and coins for a card that cannot be dealt', () => {
    useGameStore.setState({ lastLoginDate: NOW.toDateString(), consecutiveLogins: 7, claimedPlaques: [] });
    render();
    const bonus = weekCoinBonus(DAILY_REWARDS[0].coins, 8);
    expect(bonus).toBeGreaterThan(0);
    expect(host.querySelector('[data-tomorrow]').textContent).toBe(`Tomorrow: ${DAILY_REWARDS[0].coins + bonus} coins.`);

    act(() => {
      useGameStore.setState({
        ownedCards: ALL_CARDS.map((card) => card.id),
        lastLoginDate: null,
        consecutiveLogins: 20,
        coins: 0,
        claimedPlaques: [],
      });
    });
    render();
    expect(host.querySelector('[data-tomorrow]')).toBeNull();
    act(() => button('Claim').click());
    expect(get().consecutiveLogins).toBe(1);
    expect(host.querySelector('[data-tomorrow]').textContent)
      .toBe(`Tomorrow: ${DAILY_REWARDS[1].coins + DAILY_REWARDS[1].cards * DAILY_CARD_SUBSTITUTE} coins.`);
  });

  it('turns back into a claim when the panel is left open past midnight', () => {
    vi.setSystemTime(new Date(2026, 5, 17, 23, 59, 50));
    useGameStore.setState({ lastLoginDate: NOW.toDateString(), consecutiveLogins: 2 });
    render();
    expect(button('Continue')).toBeTruthy();
    act(() => { vi.advanceTimersByTime(30000); });
    expect(button('Claim')).toBeTruthy();
    expect(look(3)).toBe('today');
  });

  const signIn = () => {
    localStorage.setItem('sb-testproject-auth-token', JSON.stringify({ access_token: 'test' }));
  };
  const flush = async () => {
    for (let i = 0; i < 8; i += 1) await act(async () => { await Promise.resolve(); });
  };

  it('shows the claimed line at the tap, then fills in the server coins in the same box', async () => {
    signIn();
    const onClose = vi.fn();
    let resolveGrant;
    claimDailyBonus.mockImplementation(() => new Promise((resolve) => { resolveGrant = resolve; }));
    render(onClose);
    await act(async () => { await import('@/lib/coinGrantClient'); });
    const claim = button('Claim');
    act(() => claim.click());
    await flush();
    const sub = host.querySelector('[data-paid-sub]');
    expect(DAILY_PAID_SUBS).toContain(sub.textContent);
    expect(host.querySelector('[data-confirmed-coins]')).toBeNull();
    const slot = host.querySelector('[data-coin-slot]');
    expect(slot.className).toContain('min-w-[6ch]');
    expect(slot.querySelector('.invisible').textContent).toBe('+75');
    expect(host.textContent).toContain('Day 2 claimed');
    expect(look(2)).toBe('stamped');
    expect(button('Continue')).toBe(claim);
    expect(claim.getAttribute('aria-disabled')).toBe('true');
    expect(get().coins).toBe(0);
    expect(get().lastLoginDate).toBe(yesterday());
    expect(host.querySelector('[data-card-lead-in]').textContent).toBe(CARD_DAY_LEAD_IN);
    expect(host.querySelector('[data-granted-card]')).toBeNull();
    act(() => claim.click());
    expect(onClose).not.toHaveBeenCalled();

    resolveGrant({
      ok: true, kind: 'daily', due: true, replay: false,
      period: '2026-06-17', coins: 80, purse: 80, streak: 2,
    });
    await flush();
    expect(host.querySelector('[data-paid-sub]').textContent).toBe(sub.textContent);
    expect(host.querySelector('[data-confirmed-coins]').textContent).toBe('+80');
    expect(host.querySelector('[data-coin-slot]').className).toContain('min-w-[6ch]');
    expect(get().coins).toBe(80);
    expect(get().lastLoginDate).toBe(NOW.toDateString());
    expect(get().consecutiveLogins).toBe(2);
    expect(host.querySelector('[role="status"]').textContent).toContain('Day 2 claimed: 80 coins and 1 card.');
  });

  it('holds the bender note before a quiet server, then confirms the local coins', async () => {
    useGameStore.setState({
      consecutiveLogins: 364, coins: 0,
      // Already on the wall, so this claim is only the day's coins.
      completedAchievements: ['daily_7', 'daily_30'],
    });
    signIn();
    let resolveGrant;
    claimDailyBonus.mockImplementation(() => new Promise((resolve) => { resolveGrant = resolve; }));
    render();
    await act(async () => { await import('@/lib/coinGrantClient'); });
    act(() => button('Claim').click());
    await flush();
    const sub = host.querySelector('[data-paid-sub]').textContent;
    expect(host.textContent).toContain('Week 53 is feeling generous: 50 extra coins.');
    expect(host.querySelector('[data-coin-slot] .invisible').textContent).toBe('+100');
    expect(get().coins).toBe(0);
    resolveGrant(null);
    await flush();
    expect(host.querySelector('[data-paid-sub]').textContent).toBe(sub);
    expect(host.querySelector('[data-confirmed-coins]').getAttribute('data-confirmed-coins')).toBe('100');
    expect(get().coins).toBe(100);
    expect(get().consecutiveLogins).toBe(365);
  });

  it('takes the picture back when the server refuses, and pays nothing', async () => {
    signIn();
    claimDailyBonus.mockResolvedValue({ ok: false, reason: 'slow' });
    render();
    await act(async () => { await import('@/lib/coinGrantClient'); });
    const claim = button('Claim');
    act(() => claim.click());
    await flush();
    expect(button('Claim')).toBe(claim);
    expect(host.querySelector('[data-paid-sub]')).toBeNull();
    expect(host.querySelector('[data-claim-refused]').textContent).toBe(DAILY_CLAIM_REFUSED);
    expect(host.querySelector('[role="status"]').textContent.trim()).toBe(DAILY_CLAIM_REFUSED);
    expect(look(2)).toBe('today');
    expect(get().coins).toBe(0);
    expect(get().lastLoginDate).toBe(yesterday());
    expect(get().consecutiveLogins).toBe(1);
  });

  // The server's day is UTC's. In Brisbane a claim at 8pm and one at 8am the
  // next morning are one day to it, so it answers with last night's grant
  // again; a claim at 8am and one at 8pm the day after are two apart, so it
  // starts the streak over. The panel said "+50" to both, and paid the first
  // nothing.
  it.each([
    ['answers with last night\'s grant', { replay: true, coins: 50, purse: 50, streak: 1 }, 50],
    ['starts the streak over', { replay: false, coins: 50, purse: 100, streak: 1 }, 50],
  ])('pays the day the panel promised when the server %s', async (_, answer, mark) => {
    signIn();
    useGameStore.setState({ consecutiveLogins: 4, coins: 0, lastSyncedGrantCoins: mark, completedAchievements: ['daily_7'] });
    claimDailyBonus.mockResolvedValue({ ok: true, kind: 'daily', due: true, period: '2026-06-16', ...answer });
    render();
    await act(async () => { await import('@/lib/coinGrantClient'); });
    act(() => button('Claim').click());
    await flush();
    expect(host.querySelector('[data-confirmed-coins]').textContent).toBe(`+${DAILY_REWARDS[4].coins}`);
    expect(get().coins).toBe(DAILY_REWARDS[4].coins);
    expect(get().consecutiveLogins).toBe(5);
  });

  // A stalled connection: Continue stayed dead for as long as nobody answered,
  // and nothing was claimed. The day is paid here after the wait, and an answer
  // that turns up later pays nothing twice, whether it knows the day or not. The
  // mark has the day from the moment it is paid here: the server may hold it.
  it.each([
    ['the same day', { replay: false, coins: 75, purse: 75 }, 75, 75],
    ['more than the table', { replay: false, coins: 100, purse: 100 }, 100, 100],
    ['no', { ok: false, reason: 'slow' }, 75, 75],
    ['nothing at all', null, 75, 75],
  ])('pays the day after five seconds, and a late answer of %s once', async (_, answer, coins, mark) => {
    signIn();
    let resolveGrant;
    claimDailyBonus.mockImplementation(() => new Promise((resolve) => { resolveGrant = resolve; }));
    const onClose = vi.fn();
    render(onClose);
    await act(async () => { await import('@/lib/coinGrantClient'); });
    act(() => button('Claim').click());
    await act(async () => { await vi.advanceTimersByTimeAsync(4900); });
    expect(get().coins).toBe(0);
    expect(button('Continue').getAttribute('aria-disabled')).toBe('true');
    await act(async () => { await vi.advanceTimersByTimeAsync(700); });
    expect(get().coins).toBe(75);
    expect(get().lastLoginDate).toBe(NOW.toDateString());
    expect(host.querySelector('[data-confirmed-coins]').textContent).toBe('+75');
    expect(button('Continue').getAttribute('aria-disabled')).toBeNull();

    resolveGrant(answer && { ok: true, kind: 'daily', due: true, period: '2026-06-17', streak: 2, ...answer });
    await flush();
    expect(get().coins).toBe(coins);
    expect(get().lastSyncedGrantCoins).toBe(mark);
    act(() => button('Continue').click());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // The answer never came: the page was closed, or the connection never came
  // back. The next day's purse has both days in it when the server had granted
  // the first after all, and the first was paid here.
  it.each([
    ['had granted the first', 175],
    ['never heard of it', 100],
  ])('pays the next day once when the server %s', async (_, purse) => {
    signIn();
    useGameStore.setState({ completedAchievements: ['daily_3'] });
    claimDailyBonus.mockReturnValueOnce(new Promise(() => {}));
    render();
    await act(async () => { await import('@/lib/coinGrantClient'); });
    act(() => button('Claim').click());
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(get().coins).toBe(75);
    act(() => root.unmount());

    vi.setSystemTime(new Date(NOW.getTime() + 24 * 60 * 60 * 1000));
    claimDailyBonus.mockResolvedValue({
      ok: true, kind: 'daily', due: true, replay: false, period: '2026-06-18', coins: 100, purse, streak: 3,
    });
    root = createRoot(host);
    render();
    act(() => button('Claim').click());
    await flush();
    expect(host.querySelector('[data-confirmed-coins]').textContent).toBe('+100');
    expect(get().coins).toBe(175);
    expect(get().lastSyncedGrantCoins).toBe(Math.max(75, purse));
  });

  it('counts a claim that was lost on the way as one the server may have granted', async () => {
    signIn();
    // Plaques are the save's own: the server's purse never has them.
    useGameStore.setState({ claimedPlaques: ['plaque_10'] });
    const plaques = plaqueBonus(['plaque_10']);
    expect(plaques).toBeGreaterThan(0);
    claimDailyBonus.mockResolvedValue({ unanswered: true });
    render();
    await act(async () => { await import('@/lib/coinGrantClient'); });
    act(() => button('Claim').click());
    await flush();
    expect(get().coins).toBe(75 + plaques);
    expect(get().lastSyncedGrantCoins).toBe(75);

    // With nothing asked (an old server, no function), there is nothing to hold.
    useGameStore.setState({ lastLoginDate: yesterday(), coins: 0, lastSyncedGrantCoins: 0, consecutiveLogins: 1 });
    claimDailyBonus.mockResolvedValue(null);
    act(() => root.unmount());
    root = createRoot(host);
    render();
    act(() => button('Claim').click());
    await flush();
    expect(get().coins).toBe(75 + plaques);
    expect(get().lastSyncedGrantCoins).toBe(0);
  });

  // A server whose streak is a day behind grants its week's bonus a day later.
  it('pays the plaques on top of a grant that is over the row', async () => {
    signIn();
    useGameStore.setState({ claimedPlaques: ['plaque_10'] });
    const plaques = plaqueBonus(['plaque_10']);
    claimDailyBonus.mockResolvedValue({
      ok: true, kind: 'daily', due: true, replay: false, period: '2026-06-17', coins: 300, purse: 300, streak: 7,
    });
    render();
    await act(async () => { await import('@/lib/coinGrantClient'); });
    act(() => button('Claim').click());
    await flush();
    expect(get().coins).toBe(300 + plaques);
    expect(get().lastSyncedGrantCoins).toBe(300);
  });

  it('gives a late answer to nobody else', async () => {
    signIn();
    useGameStore.setState({ ownerUserId: 'user-a' });
    let resolveGrant;
    claimDailyBonus.mockImplementation(() => new Promise((resolve) => { resolveGrant = resolve; }));
    render();
    await act(async () => { await import('@/lib/coinGrantClient'); });
    act(() => button('Claim').click());
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    act(() => { get().bindToUser('user-b'); });
    const theirs = { coins: get().coins, mark: get().lastSyncedGrantCoins };
    resolveGrant({ ok: true, kind: 'daily', due: true, replay: false, period: '2026-06-17', coins: 80, purse: 4000, streak: 2 });
    await flush();
    expect({ coins: get().coins, mark: get().lastSyncedGrantCoins }).toEqual(theirs);
  });

  // The reply lands after the save has gone to someone else (a sign-out and a
  // sign-in on a shared device while claim_daily_bonus was out): the store was
  // wiped for them, and the purse in the reply is the first account's. Nothing
  // of it is theirs to be paid, and the picture of the claim comes down.
  it('pays nobody else when another account signs in while the claim is out', async () => {
    signIn();
    useGameStore.setState({ ownerUserId: 'user-a' });
    let resolveGrant;
    claimDailyBonus.mockImplementation(() => new Promise((resolve) => { resolveGrant = resolve; }));
    render();
    await act(async () => { await import('@/lib/coinGrantClient'); });
    act(() => button('Claim').click());
    await flush();
    expect(host.querySelector('[data-paid-sub]')).not.toBeNull();

    act(() => { get().bindToUser('user-b'); });
    const theirs = { coins: get().coins, mark: get().lastSyncedGrantCoins, last: get().lastLoginDate, owner: get().ownerUserId };
    expect(theirs.owner).toBe('user-b');
    resolveGrant({
      ok: true, kind: 'daily', due: true, replay: false,
      period: '2026-06-17', coins: 80, purse: 4000, streak: 2,
    });
    await flush();
    expect({ coins: get().coins, mark: get().lastSyncedGrantCoins, last: get().lastLoginDate, owner: get().ownerUserId }).toEqual(theirs);
    expect(host.querySelector('[data-paid-sub]')).toBeNull();
    expect(host.querySelector('[data-confirmed-coins]')).toBeNull();
  });

  // A tab that went to the background while the claim was out holds a save
  // older than what the tab in front has written since; it is read again
  // before the claim writes, so the reply lands on what the other tab left.
  it('writes onto what another tab left, not onto its own older save', async () => {
    signIn();
    useGameStore.setState({ ownerUserId: 'user-a', coins: 0 });
    let resolveGrant;
    claimDailyBonus.mockImplementation(() => new Promise((resolve) => { resolveGrant = resolve; }));
    render();
    await act(async () => { await import('@/lib/coinGrantClient'); });
    act(() => button('Claim').click());
    await flush();

    // The tab in front earned 500 coins and persisted them.
    const stored = JSON.parse(localStorage.getItem('terrible-teddies-storage'));
    stored.state.coins = 500;
    localStorage.setItem('terrible-teddies-storage', JSON.stringify(stored));
    resolveGrant({
      ok: true, kind: 'daily', due: true, replay: false,
      period: '2026-06-17', coins: 80, purse: 80, streak: 2,
    });
    await flush();
    expect(get().coins).toBe(580);
  });

  // The day was paid here by then. The answer that comes late has the most time
  // of all for another tab to have played on.
  it('writes a late answer onto what another tab left, too', async () => {
    signIn();
    useGameStore.setState({ ownerUserId: 'user-a', coins: 0 });
    let resolveGrant;
    claimDailyBonus.mockImplementation(() => new Promise((resolve) => { resolveGrant = resolve; }));
    render();
    await act(async () => { await import('@/lib/coinGrantClient'); });
    act(() => button('Claim').click());
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(get().coins).toBe(75);

    const stored = JSON.parse(localStorage.getItem('terrible-teddies-storage'));
    stored.state.coins = 575;
    localStorage.setItem('terrible-teddies-storage', JSON.stringify(stored));
    resolveGrant({
      ok: true, kind: 'daily', due: true, replay: false,
      period: '2026-06-17', coins: 100, purse: 100, streak: 2,
    });
    await flush();
    expect(get().coins).toBe(600);
  });

  // The server keeps its days in UTC, and moves an account's last fight to
  // today when last night's result reaches it this morning. Either way it can
  // say "not due" while the button is up, and the press then did nothing.
  it.each([
    ['the server pays', { ok: true, due: true, replay: false, kind: 'morning', period: '2026-06-17', coins: 40, purse: 40 }],
    ['the server answers with the last one again', { ok: true, due: true, replay: true, kind: 'morning', period: '2026-06-16', coins: 40, purse: 40 }, 40],
    ['the server does not think it due', { ok: true, due: false, replay: false, kind: 'morning', period: '2026-06-17', coins: 0, purse: 0 }],
    ['nobody answers', null],
  ])('pays the morning gift when %s, and takes its button away', async (_, answer, mark = 0) => {
    localStorage.setItem('sb-test-auth-token', JSON.stringify({ access_token: 't' }));
    claimMorningBonus.mockResolvedValue(answer);
    useGameStore.setState({ lastBattleDate: yesterday(), morningAfterDate: null, lastSyncedGrantCoins: mark });
    render();
    await act(async () => { button('Hair of the dog').click(); });
    await act(async () => { await vi.dynamicImportSettled(); });
    expect(claimMorningBonus).toHaveBeenCalled();
    expect(get().coins).toBe(MORNING_AFTER.coins);
    expect(button('Hair of the dog')).toBeUndefined();
  });

  it('pays the morning gift after five seconds when the server never answers', async () => {
    signIn();
    claimMorningBonus.mockReturnValue(new Promise(() => {}));
    useGameStore.setState({ lastBattleDate: yesterday(), morningAfterDate: null });
    render();
    await act(async () => { await import('@/lib/coinGrantClient'); });
    act(() => button('Hair of the dog').click());
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(get().coins).toBe(MORNING_AFTER.coins);
    expect(get().lastSyncedGrantCoins).toBe(MORNING_AFTER.coins);
    expect(button('Hair of the dog')).toBeUndefined();
  });

  it('loads the pack opening only for the cards, never with the panel', () => {
    // A static import of CardPackOpening (for RevealCard) put the whole Card
    // Packs dialog, its shop and the Battle Pass table into every opening of
    // this panel, which auto-opens on the day's first launch.
    const src = readFileSync(resolve(process.cwd(), 'src/components/DailyRewards.jsx'), 'utf8');
    expect(src).not.toMatch(/^import[^;]*from '\.\/CardPackOpening'/m);
    expect(src).toMatch(/import\('\.\/CardPackOpening'\)/);
  });
});
