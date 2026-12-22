import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// The paid reroll's server mirror: a stand-in that gives no answer, so the
// store's charge stays pending and the call is seen.
vi.mock('@/lib/packSync', async (importOriginal) => ({
  ...(await importOriginal()),
  syncConvenience: vi.fn(() => Promise.resolve(null)),
}));

import { useGameStore, normalizeSave } from '@/stores/gameStore';
import {
  DAILY_POOL, STAT_TO_STORE_FIELD, getDailyChallenges, getWeeklyChallenges,
} from '@/stores/challenges';
import { normalizeRerolls, visibleChallenges } from './questReroll';
import { REROLL_GEMS, PAID_REROLLS_PER_DAY } from './convenience';
import { cloudPayload, saveHash } from './saveBinding';
import { syncConvenience } from './packSync';

const get = () => useGameStore.getState();
const ids = (list) => list.map((c) => c.id);

// A Wednesday evening. Every board below is this date's rotation.
const NIGHT = new Date(2026, 11, 9, 20, 0, 0);
const TODAY = NIGHT.toDateString();
const shown = (period = 'daily', state = get()) => ids(visibleChallenges(state, new Date())[period]);

const quiet = {
  todayWins: 0, todayBattles: 0, todayDamageDealt: 0, todayCardsPlayed: 0,
  weekWins: 0, weekBestStreak: 0, weekNewCards: 0, weekCoinsEarned: 0, weekPvpWins: 0,
  claimedChallenges: [],
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NIGHT);
  localStorage.clear();
  useGameStore.setState(useGameStore.getInitialState(), true);
  useGameStore.setState({ ...quiet, gems: 100, dailyStatsDate: TODAY });
  vi.mocked(syncConvenience).mockClear();
});
afterEach(() => vi.useRealTimers());

describe('paid quest rerolls', () => {
  it('keep the free swap and every paid one on the board', () => {
    const base = shown();
    const free = get().rerollQuest('daily', base[0]);
    const first = get().buyQuestReroll('daily', base[1]);
    const second = get().buyQuestReroll('daily', base[2]);
    expect(free && first && second).toBeTruthy();

    expect(shown()).toEqual([free.to, first.to, second.to, base[3]]);
    expect(new Set([free.to, first.to, second.to]).size).toBe(3);
    for (const id of [free.to, first.to, second.to]) expect(base).not.toContain(id);
    expect(get().gems).toBe(100 - 2 * REROLL_GEMS);
  });

  it('reroll the quest the free reroll brought in without bringing back the one it dumped', () => {
    const base = shown();
    const free = get().rerollQuest('daily', base[0]);
    const paid = get().buyQuestReroll('daily', free.to);
    expect(paid).toMatchObject({ from: free.to });
    expect(shown()).toEqual([paid.to, base[1], base[2], base[3]]);
    expect(paid.to).not.toBe(base[0]);
  });

  it('never bring a dumped quest back, on any night, whichever quest they take', () => {
    for (let d = 0; d < 28; d += 1) {
      const night = new Date(2026, 11, 1 + d, 20, 0, 0);
      for (const slot of [0, 1, 2, 3]) {
        vi.setSystemTime(night);
        useGameStore.setState({
          ...quiet, gems: 100, dailyStatsDate: night.toDateString(), questRerolls: null,
          paidRerollDay: null, paidRerollsToday: 0,
        });
        const dumped = [];
        const base = shown();
        const free = get().rerollQuest('daily', base[slot]);
        dumped.push(base[slot]);
        // Each paid reroll takes the first quest showing, as a player
        // working down the list would: the free one's arrival first.
        for (let i = 0; i < PAID_REROLLS_PER_DAY; i += 1) {
          const target = shown()[0];
          const paid = get().buyQuestReroll('daily', target);
          expect(paid, `${night.toDateString()} slot ${slot} paid ${i + 1}`).not.toBeNull();
          dumped.push(target);
        }
        const board = shown();
        const tag = `${night.toDateString()} slot ${slot}`;
        expect(new Set(board).size, tag).toBe(4);
        for (const id of dumped) expect(board, tag).not.toContain(id);
        expect(free).not.toBeNull();
        expect(get().gems, tag).toBe(100 - PAID_REROLLS_PER_DAY * REROLL_GEMS);
      }
    }
  });

  it('take nothing while the free reroll is still there', () => {
    const base = shown();
    expect(get().buyQuestReroll('daily', base[0])).toBeNull();
    expect(get().gems).toBe(100);
    expect(get().paidRerollsToday).toBe(0);
    expect(get().pendingGemCharges).toEqual([]);
    expect(shown()).toEqual(base);
    expect(syncConvenience).not.toHaveBeenCalled();
    // The free one is untouched by the refusal.
    expect(get().rerollQuest('daily', base[0])).not.toBeNull();
  });

  it('will not take a finished or a claimed quest, as the free reroll will not', () => {
    const base = getDailyChallenges(NIGHT);
    get().rerollQuest('daily', base[0].id);
    const finished = base[1];
    useGameStore.setState({ [STAT_TO_STORE_FIELD[finished.stat]]: finished.target, claimedChallenges: [base[2].id] });
    expect(get().buyQuestReroll('daily', finished.id)).toBeNull();
    expect(get().buyQuestReroll('daily', base[2].id)).toBeNull();
    expect(get().gems).toBe(100);
    expect(get().paidRerollsToday).toBe(0);
  });

  it('hold the day’s cap across both boards, and a refused one costs nothing', () => {
    const daily = shown('daily');
    const weekly = shown('weekly');
    get().rerollQuest('daily', daily[0]);
    get().rerollQuest('weekly', weekly[0]);
    const targets = [['daily', daily[1]], ['weekly', weekly[1]], ['daily', daily[2]], ['weekly', weekly[2]], ['daily', daily[3]]];
    for (const [period, id] of targets.slice(0, PAID_REROLLS_PER_DAY)) {
      expect(get().buyQuestReroll(period, id), `${period} ${id}`).not.toBeNull();
    }
    const gems = get().gems;
    expect(gems).toBe(100 - PAID_REROLLS_PER_DAY * REROLL_GEMS);
    const [period, id] = targets[PAID_REROLLS_PER_DAY];
    expect(get().buyQuestReroll(period, id)).toBeNull();
    expect(get().gems).toBe(gems);
    expect(get().paidRerollsToday).toBe(PAID_REROLLS_PER_DAY);
  });

  it('charge the server the same reroll, one nonce per paid reroll of the day', () => {
    const base = shown();
    useGameStore.setState({ ownerUserId: 'account-a' });
    get().rerollQuest('daily', base[0]);
    get().buyQuestReroll('daily', base[1]);
    get().buyQuestReroll('daily', base[2]);
    expect(vi.mocked(syncConvenience).mock.calls).toEqual([
      [`reroll-${TODAY}-0`, 'quest_reroll', 'account-a'],
      [`reroll-${TODAY}-1`, 'quest_reroll', 'account-a'],
    ]);
    expect(get().pendingGemCharges).toEqual([REROLL_GEMS, REROLL_GEMS]);
  });

  it('show a save from before they were kept, swap and all, and add to it', () => {
    const base = ids(getDailyChallenges(NIGHT));
    const outside = DAILY_POOL.find((c) => !base.includes(c.id)).id;
    const old = {
      dailyKey: TODAY, weeklyKey: null, dailyUsed: 1, weeklyUsed: 0,
      dailySwap: { from: base[0], to: outside }, weeklySwap: null,
    };
    useGameStore.setState({ questRerolls: old });
    expect(shown()).toEqual([outside, base[1], base[2], base[3]]);
    // The account's copy of the same save goes through normalizeSave.
    const copy = normalizeSave(cloudPayload(get()));
    expect(shown('daily', copy)).toEqual([outside, base[1], base[2], base[3]]);

    const paid = get().buyQuestReroll('daily', base[1]);
    expect(shown()).toEqual([outside, paid.to, base[2], base[3]]);
    expect(paid.to).not.toBe(base[1]);
  });

  // The cloud save fingerprints the store's own copy as it stands and the
  // account's copy after normalizeSave: a record normalizeSave rewrote would
  // read as two different saves, which the cloud save answers by replacing
  // one of them and saying so.
  it('leave a save in step with its own cloud copy, before and after a paid one', () => {
    const base = shown();
    const inStep = () => saveHash(cloudPayload(normalizeSave(cloudPayload(get())))) === saveHash(cloudPayload(get()));
    expect(inStep()).toBe(true);
    get().rerollQuest('daily', base[0]);
    expect(inStep()).toBe(true);
    get().buyQuestReroll('daily', base[1]);
    expect(inStep()).toBe(true);
  });
});

describe('the reroll record', () => {
  it('is left as it was written: an old single swap, or the free swap and the paid ones', () => {
    const old = {
      dailyKey: TODAY, weeklyKey: null, dailyUsed: 1, weeklyUsed: 0,
      dailySwap: { from: 'd1', to: 'd2' }, weeklySwap: null,
    };
    expect(normalizeRerolls(old)).toEqual(old);
    const kept = { ...old, dailyPaid: [{ from: 'd3', to: 'd4' }, { from: 'd2', to: 'd5' }] };
    expect(normalizeRerolls(kept)).toEqual(kept);
  });

  it('drops a paid swap it cannot read, and caps the list at the pool', () => {
    const raw = {
      dailyKey: TODAY, dailyUsed: 1, dailySwap: { from: 'd1', to: 'd2' },
      dailyPaid: [{ from: 'd3', to: 'd4' }, { from: 'd5', to: 'd5' }, null, 'd6', { from: 7, to: 'd8' }],
      weeklyPaid: 'not a list',
    };
    const read = normalizeRerolls(raw);
    expect(read.dailyPaid).toEqual([{ from: 'd3', to: 'd4' }]);
    expect(read).not.toHaveProperty('weeklyPaid');
    const flood = Array.from({ length: 500 }, (_, i) => ({ from: `d${i}`, to: `d${i + 1}` }));
    expect(normalizeRerolls({ ...raw, dailyPaid: flood }).dailyPaid).toHaveLength(DAILY_POOL.length);
  });

  it('applies the swaps in order, and only on the day they were made', () => {
    const base = ids(getDailyChallenges(NIGHT));
    const off = DAILY_POOL.map((c) => c.id).filter((id) => !base.includes(id));
    const record = {
      dailyKey: TODAY, weeklyKey: null, dailyUsed: 1, weeklyUsed: 0,
      dailySwap: { from: base[0], to: off[0] }, weeklySwap: null,
      dailyPaid: [{ from: off[0], to: off[1] }, { from: base[2], to: off[2] }],
    };
    expect(shown('daily', { ...quiet, questRerolls: record })).toEqual([off[1], base[1], off[2], base[3]]);
    const tomorrow = new Date(2026, 11, 10, 20, 0, 0);
    expect(ids(visibleChallenges({ ...quiet, questRerolls: record }, tomorrow).daily)).toEqual(ids(getDailyChallenges(tomorrow)));
    expect(ids(visibleChallenges({ ...quiet, questRerolls: record }, NIGHT).weekly)).toEqual(ids(getWeeklyChallenges(NIGHT)));
  });
});
