import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import BackRoom from './BackRoom';
import { ACHIEVEMENTS, useGameStore } from '@/stores/gameStore';
import { useToast, resetToasts } from '@/components/ui/use-toast';
import { REPEAT_BUY_MS } from './StoreTile';
import { CRAWL_SKIPS_PER_DAY, CRAWL_SKIP_REFUSED, skipGemPrice } from '@/lib/convenience';
import { LEVEL_TRACK } from '@/lib/levelTrack';
import { weekKeyOf } from '@/lib/questReroll';
import { PLAQUES } from '@/lib/plaques';
import { STORY_CHAPTERS } from '@/lib/storyCampaign';
import { scriptFor } from '@/lib/storyScript';
import { celebrate } from '@/lib/celebrate';
import { claimRetentionMark } from '@/utils/supabaseClient';
import { walkLeft } from './backroom/Tonight';

vi.mock('@/lib/celebrate', () => ({ celebrate: vi.fn() }));
vi.mock('@/utils/supabaseClient', async (importOriginal) => ({ ...await importOriginal(), claimRetentionMark: vi.fn() }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const HOUR = 60 * 60 * 1000;

// The walk between bar-crawl stops can be skipped for gems. Gems are bought
// with real money and a spend cannot be undone, so the skip spends from the
// store's gem confirm, as the Shortcuts and a paid reroll do: a press only
// asks, and only the confirm's own button spends. It used to spend on the
// press, and a held Enter could press it again.
describe('skipping the walk in the back room', () => {
  const WALK_LEFT = 2.5 * HOUR;
  const PRICE = skipGemPrice(WALK_LEFT);
  const get = () => useGameStore.getState();
  let host;
  let root;
  let probeRoot;
  let toasts;

  const skip = () => [...host.querySelectorAll('button')].find((b) => b.textContent.startsWith('Skip the walk'));
  const confirm = () => [...host.querySelectorAll('[role="dialog"]')]
    .find((d) => d.getAttribute('aria-label') !== 'The back room') ?? null;
  const confirmButton = () => confirm().querySelector(`button[aria-label="Skip for ${PRICE} gems"]`);
  const cancelButton = () => [...confirm().querySelectorAll('button')].find((b) => b.textContent === 'Cancel');
  const armed = () => act(() => { vi.advanceTimersByTime(REPEAT_BUY_MS + 1); });
  const said = () => (toasts.at(-1) ?? []).map((t) => t.description);
  const keydown = (el, init) => {
    const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    act(() => { el.dispatchEvent(e); });
    return e;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    useGameStore.setState(useGameStore.getInitialState(), true);
    // Past the crawl's door, one stop met, and the walk to the next one on.
    useGameStore.setState({
      gems: 100, totalBattles: 5, weekBattles: 1,
      crawlTimer: true, crawlGateUntil: Date.now() + WALK_LEFT, crawlGatedStop: 'door',
    });
    toasts = [];
    const Probe = () => { toasts.push(useToast().toasts); return null; };
    probeRoot = createRoot(document.createElement('div'));
    act(() => probeRoot.render(<Probe />));
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(<BackRoom onClose={() => {}} />));
  });

  afterEach(() => {
    act(() => root.unmount());
    act(() => probeRoot.unmount());
    host.remove();
    act(() => resetToasts());
    vi.useRealTimers();
  });

  it('only asks on the press, with the price, and spends nothing', () => {
    expect(skip().textContent).toBe(`Skip the walk · ${PRICE} gems`);
    act(() => skip().click());
    expect(get().gems).toBe(100);
    expect(get().crawlGateUntil).toBeGreaterThan(Date.now());
    expect(confirm().textContent).toContain('Skip the walk?');
    expect(confirm().textContent).toContain(`You have 100 gems · ${100 - PRICE} after`);
    expect(confirmButton()).not.toBeNull();
    // A second press while it is up does not open another.
    act(() => skip().click());
    expect(host.querySelectorAll('[role="dialog"]')).toHaveLength(2);
  });

  it('spends once, from the confirm', () => {
    act(() => { skip().focus(); skip().click(); });
    armed();
    const button = confirmButton();
    act(() => button.click());
    act(() => button.click());
    expect(get().gems).toBe(100 - PRICE);
    expect(get().skipsToday).toBe(1);
    expect(get().crawlGateUntil).toBe(0);
    expect(confirm()).toBeNull();
    expect(skip()).toBeUndefined();
    expect(host.querySelector('[role="status"]').textContent).toBe(`Walk skipped. ${PRICE} gems. The stops did not get easier.`);
    // The skip went with the walk; the focus is on the stop it was at.
    expect(document.activeElement.textContent).toMatch(/, next$/);
  });

  it('spends nothing on Cancel', () => {
    act(() => skip().click());
    armed();
    act(() => cancelButton().click());
    expect(confirm()).toBeNull();
    expect(get().gems).toBe(100);
    expect(get().skipsToday).toBe(0);
    expect(get().crawlGateUntil).toBeGreaterThan(Date.now());
  });

  it("ignores a held key's auto-repeat, on the skip and on the confirm", () => {
    expect(keydown(skip(), { key: 'Enter', repeat: true }).defaultPrevented).toBe(true);
    expect(keydown(skip(), { key: ' ', repeat: true }).defaultPrevented).toBe(true);
    expect(keydown(skip(), { key: 'Enter' }).defaultPrevented).toBe(false);
    act(() => skip().click());
    armed();
    expect(keydown(confirmButton(), { key: 'Enter', repeat: true }).defaultPrevented).toBe(true);
    expect(get().gems).toBe(100);
  });

  it('says "Not enough gems" at once, with no confirm, when the balance is short', () => {
    act(() => useGameStore.setState({ gems: PRICE - 1 }));
    act(() => skip().click());
    expect(confirm()).toBeNull();
    expect(get().gems).toBe(PRICE - 1);
    expect(get().crawlGateUntil).toBeGreaterThan(Date.now());
    expect(said()).toContain(CRAWL_SKIP_REFUSED.short);
  });

  it("says so at once, with no confirm, once the day's skips are used", () => {
    act(() => useGameStore.setState({ skipDay: new Date().toDateString(), skipsToday: CRAWL_SKIPS_PER_DAY }));
    act(() => skip().click());
    expect(confirm()).toBeNull();
    expect(get().gems).toBe(100);
    expect(said()).toContain(CRAWL_SKIP_REFUSED.cap);
  });

  it('says so, and spends nothing, when the store refuses a confirmed one', () => {
    act(() => skip().click());
    // Another tab used the day's skips while this confirm was up.
    act(() => useGameStore.setState({ skipDay: new Date().toDateString(), skipsToday: CRAWL_SKIPS_PER_DAY }));
    armed();
    act(() => confirmButton().click());
    expect(get().gems).toBe(100);
    expect(said()).toContain(CRAWL_SKIP_REFUSED.cap);
  });
});

// The room itself: what is waiting comes first, a claim pays once and says so,
// and the story can be played, closed and read again.
describe('the back room', () => {
  const get = () => useGameStore.getState();
  let host;
  let root;

  const text = (sel) => host.querySelector(sel)?.textContent ?? '';
  const button = (name) => [...host.querySelectorAll('button')]
    .find((b) => (b.getAttribute('aria-label') || b.textContent) === name);
  const press = (name) => {
    const el = button(name);
    expect(el, name).toBeTruthy();
    act(() => { el.focus(); el.click(); });
  };
  const status = () => text('[role="status"]');
  const chapter = () => host.querySelector('[data-chapter]');
  const wall = (n) => host.querySelector(`ol[aria-label="Chapters"] li:nth-child(${n}) button`);
  const open = (patch) => {
    useGameStore.setState(patch);
    act(() => root.render(<BackRoom onClose={() => {}} />));
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 18, 12, 0)); // a Wednesday, and a quiet one
    celebrate.mockClear();
    claimRetentionMark.mockClear();
    localStorage.clear();
    useGameStore.setState(useGameStore.getInitialState(), true);
    // Everything the wall pays is paid, so the coins counted here are the room's.
    useGameStore.setState({ firstSeenDate: new Date().toDateString(), completedAchievements: ACHIEVEMENTS.map((a) => a.id) });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
  });

  const FIRST = { totalWins: 1, totalBattles: 3, ownedCards: Array.from({ length: 15 }, (_, i) => i + 1) };

  it('has no tray, and nothing to celebrate, when nothing is waiting', () => {
    open({});
    expect(host.querySelector('[data-claim-tray]')).toBeNull();
    expect(celebrate).not.toHaveBeenCalled();
  });

  it('puts what is waiting first, and pays each once', () => {
    open({ level: 3, coins: 10, cardPacks: 0 });
    const region = host.querySelector('[role="region"]');
    expect(region.firstElementChild.matches('[data-claim-tray]')).toBe(true);

    press('Take level 2');
    expect(get().coins).toBe(10 + LEVEL_TRACK[0].coins);
    expect(get().claimedLevelRewards).toEqual([2]);
    expect(status()).toBe('Level 2 taken. 40 coins.');
    expect(host.querySelector('[data-claim-tray]').textContent).toContain('Level 2 taken. 40 coins.');
    expect(host.querySelector('[data-payout-float]').textContent).toBe('+40');
    expect(celebrate).toHaveBeenCalledTimes(1);
    expect(claimRetentionMark).toHaveBeenCalledWith('level_2');
    expect(button('Take level 2')).toBeUndefined();

    press('Take level 3');
    expect(get().claimedLevelRewards).toEqual([2, 3]);
    expect(get().cardPacks).toBe(LEVEL_TRACK[1].packs);
    // The number that floats up goes, and the words stay.
    act(() => { vi.advanceTimersByTime(2000); });
    expect(host.querySelector('[data-payout-float]')).toBeNull();
    expect(host.querySelector('[data-claim-tray]').textContent).toContain('Level 3 taken. 1 card pack.');
  });

  // A row takes its button with it. Focus dropped on <body> sends a keyboard
  // or a screen reader back to the top of the page.
  it('keeps the focus in the tray as its rows are taken', () => {
    open({ level: 3 });
    // jsdom lays nothing out, and the room asks which button is on screen.
    const laidOut = vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockReturnValue(host);
    press('Take level 2');
    expect(document.activeElement).toBe(button('Take level 3'));
    press('Take level 3');
    expect(document.activeElement.textContent).toBe('Level 3 taken. 1 card pack.');
    laidOut.mockRestore();
  });

  it('puts the focus on the first row it lays out when the rest are asked for', () => {
    const waiting = LEVEL_TRACK.filter((row) => row.level <= 10).length + PLAQUES.filter((row) => row.level <= 10).length;
    const more = `Show all ${waiting}Show ${waiting - 3} more`;
    open({ level: 10 });
    press(more);
    // jsdom lays nothing out, as a phone does not until it is asked.
    expect(document.activeElement).toBe(button('Take level 2'));
    expect(host.querySelectorAll('[data-take]')).toHaveLength(waiting);
    expect(button(more)).toBeUndefined();
  });

  it('takes the lot in one press, and pays exactly what the rows said', () => {
    open({ level: 10, coins: 0, cardPacks: 0 });
    const due = LEVEL_TRACK.filter((row) => row.level <= 10);
    const coins = due.reduce((sum, row) => sum + row.coins, 0) + PLAQUES[0].coins;
    const packs = due.reduce((sum, row) => sum + row.packs, 0);
    // Folded away, but the total is on the tray before it is asked for.
    const tray = host.querySelector('[data-claim-tray]');
    expect(tray.textContent).toContain(`${coins} coins`);
    press(`Take all ${due.length + 1}`);
    expect([get().coins, get().cardPacks]).toEqual([coins, packs]);
    expect(get().claimedPlaques).toEqual([PLAQUES[0].id]);
    expect(status()).toBe(`The bar is clear. ${coins} coins and ${packs} card packs.`);
    expect(celebrate).toHaveBeenCalledTimes(1);
    // The account hears of each one, not of the bundle.
    expect(claimRetentionMark.mock.calls.map(([mark]) => mark)).toEqual([...due.map((row) => `level_${row.mark}`), PLAQUES[0].id]);
    expect(host.querySelectorAll('[data-take]')).toHaveLength(0);
  });

  it('lights one brass button at a time', () => {
    const lit = () => [...host.querySelectorAll('button.btn-brass')].map((b) => b.getAttribute('aria-label') || b.textContent);
    open({ ...FIRST, level: 3 });
    expect(lit()).toEqual(['Close The First Round']);
    press('Close The First Round');
    expect(lit()).toEqual(['Take all 2']);
    press('Take level 2');
    expect(lit()).toEqual(['Take level 3']);
  });

  it('shows how far every beat has got', () => {
    open({ ...FIRST, totalBattles: 2 });
    expect(chapter().dataset.chapter).toBe('story_first_round');
    expect(text('[data-beat="win"]')).toBe('1 of 1 win');
    expect(text('[data-beat="nights"]')).toBe('2 of 3 fights');
    const bars = [...chapter().querySelectorAll('[role="progressbar"]')];
    expect(bars.map((bar) => bar.getAttribute('aria-label'))).toEqual(['Sit three fights: 2 of 3 fights']);
    // A beat that is met has its line, and one that is not keeps it to itself.
    expect(chapter().textContent).toContain(scriptFor('story_first_round').told.win);
    expect(chapter().textContent).not.toContain(scriptFor('story_first_round').told.nights);
    expect(button('Close The First Round')).toBeUndefined();
  });

  it('closes a chapter, reads out how it ended and opens the next', () => {
    open({ ...FIRST, coins: 0, cardPacks: 0 });
    const [first, second] = STORY_CHAPTERS;
    press('Close The First Round');
    expect([get().coins, get().cardPacks]).toEqual([first.coins, first.packs]);
    expect(get().claimedChapters).toEqual([first.id]);
    expect(claimRetentionMark).toHaveBeenCalledWith(first.id);
    expect(celebrate).toHaveBeenCalledTimes(1);
    expect(status()).toBe('The First Round is closed. 150 coins and 1 card pack.');
    // It stays up, with its ending and the focus on it.
    expect(chapter().dataset.chapter).toBe(first.id);
    expect(document.activeElement.textContent).toBe(first.closing);
    expect(chapter().textContent).toContain(scriptFor(first.id).after);
    expect(wall(1).getAttribute('aria-label')).toBe('Chapter 1, The First Round, closed');
    expect(wall(2).getAttribute('aria-label')).toBe('Chapter 2, The Lock-in, in play');

    // The second click of a double-click lands on Next, which sits it out.
    press(`Next: ${second.name}`);
    expect(chapter().dataset.chapter).toBe(first.id);
    act(() => { vi.advanceTimersByTime(REPEAT_BUY_MS + 1); });
    press(`Next: ${second.name}`);
    expect(chapter().dataset.chapter).toBe(second.id);
    expect(document.activeElement.textContent).toBe(second.name);
  });

  it('reads a closed chapter again from first to last, and pays nothing for it', () => {
    open({ claimedChapters: ['story_first_round'], coins: 5 });
    act(() => wall(1).click());
    const [first] = STORY_CHAPTERS;
    const page = scriptFor(first.id);
    const read = chapter().textContent;
    const order = [first.opening, page.scene, ...Object.values(page.told), first.closing, page.after].map((line) => read.indexOf(line));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(button('Close The First Round')).toBeUndefined();
    expect(get().coins).toBe(5);
  });

  it('teases a shut chapter without giving it away', () => {
    open({});
    act(() => wall(4).click());
    const shut = STORY_CHAPTERS[3];
    const page = scriptFor(shut.id);
    expect(chapter().dataset.chapter).toBe(shut.id);
    expect(chapter().textContent).toContain(page.tease);
    expect(chapter().textContent).toContain(`Opens when you close ${STORY_CHAPTERS[2].name}.`);
    for (const beat of shut.beats) expect(chapter().textContent).toContain(beat.label);
    for (const secret of [page.scene, page.after, shut.opening, shut.closing, 'Stitches']) {
      expect(chapter().textContent).not.toContain(secret);
    }
    expect(wall(4).getAttribute('aria-label')).toBe('Chapter 4, The Missing Belt, shut');
    expect(chapter().querySelector('[role="progressbar"]')).toBeNull();
  });

  // The server's list of marks is the first three. A new chapter's id would be
  // refused there, so the room does not send it.
  it('tells the account only of the chapters it keeps a mark for', () => {
    const claimed = STORY_CHAPTERS.slice(0, 3).map((row) => row.id);
    open({ claimedChapters: claimed, totalWins: 50, packOpens: 10, ownedCards: Array.from({ length: 28 }, (_, i) => i + 1) });
    press('Close The Missing Belt');
    expect(get().claimedChapters).toEqual([...claimed, 'story_missing_belt']);
    expect(claimRetentionMark).not.toHaveBeenCalled();
  });

  // Every stop of the crawl done this week.
  const WALKED = { totalBattles: 9, weekBattles: 3, weekWins: 2, weekDamage: 90, weekCards: 12 };

  // Monday clears the week's counters in the store, not on the clock. Until it
  // did, last week's crawl came back to the bar at midnight, paying nothing.
  it('does not put last week’s crawl back on the bar when the week turns', () => {
    vi.setSystemTime(new Date(2026, 10, 22, 23, 58)); // a Sunday
    get().syncPeriods();
    open({ ...WALKED, crawlClaimedWeek: weekKeyOf(new Date()) });
    expect(host.querySelector('[data-claim-tray]')).toBeNull();
    act(() => { vi.advanceTimersByTime(3 * 60_000); });
    expect(new Date().getDay()).toBe(1);
    expect(host.querySelector('[data-claim-tray]')).toBeNull();
    expect(host.textContent).toContain('0 of 5 stops this week, in order.');
  });

  it('keeps the focus in the crawl when the walk was all that was left of it', () => {
    get().syncPeriods();
    open({ ...WALKED, gems: 50, crawlTimer: true, crawlGateUntil: Date.now() + 2 * HOUR, crawlGatedStop: 'door' });
    press('Skip the walk · 2 gems');
    act(() => { vi.advanceTimersByTime(REPEAT_BUY_MS + 1); });
    press('Skip for 2 gems');
    expect(get().gems).toBe(48);
    expect(document.activeElement.textContent).toBe('Walked. Your round is on the bar, at the top.');
  });

  it('sells no walk that is holding nothing back', () => {
    get().syncPeriods();
    // Set late on Sunday, at a stop nobody has reached yet this week.
    open({ totalBattles: 9, gems: 50, crawlTimer: true, crawlGateUntil: Date.now() + 2 * HOUR, crawlGatedStop: 'door' });
    expect(host.textContent).toContain('0 of 5 stops this week, in order.');
    expect(host.textContent).not.toContain('to walk');
    expect(button('Skip the walk · 2 gems')).toBeUndefined();
    expect(get().skipCrawlTimer()).toEqual({ ok: false, reason: 'clear' });
    // Reached this week with the clock still on, it holds the rest back again.
    act(() => useGameStore.setState({ weekBattles: 1 }));
    expect(button('Skip the walk · 2 gems')).toBeTruthy();
  });

  it('shows one corner at a time below lg, and says which has something waiting', () => {
    open(FIRST);
    const keys = ['Story', 'Tonight', 'The wall'].map((name) => [...host.querySelectorAll('[aria-label="Corners of the room"] button')]
      .find((b) => b.textContent.startsWith(name)));
    expect(keys.map((key) => key.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false']);
    expect(keys[0].textContent).toBe('Story, a chapter to close');
    act(() => keys[2].click());
    expect(keys.map((key) => key.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'true']);
    const story = host.querySelector('[data-corner="story"]');
    expect(story.className).toContain('max-lg:hidden');
    for (const part of host.querySelectorAll('[data-corner="wall"]')) expect(part.className).not.toContain('max-lg:hidden');
    act(() => keys[0].click());
    expect(story.className).not.toContain('max-lg:hidden');
  });
});

describe('what is left of the walk', () => {
  it('is said in hours and minutes, and never as nothing while it is on', () => {
    expect(walkLeft(2.5 * HOUR)).toBe('2h 30m');
    expect(walkLeft(HOUR)).toBe('1h 0m');
    expect(walkLeft(12 * 60_000)).toBe('12m');
    expect(walkLeft(1)).toBe('1m');
  });
});
