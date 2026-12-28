import { StrictMode, act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MODIFIERS } from '@/lib/dailyFight';
import { writeHouseRule } from '@/lib/houseRules';
import { deckKey } from '@/lib/fightLog';

// Every way a fight can end leaves one row in the fight log, and only one, with
// what the board knew about it. The rows are what The Slate in Player Stats
// reads (src/lib/fightLog.js).

vi.mock('@/utils/sounds', () => ({ playSound: () => {} }));
const battleBooks = vi.hoisted(() => ({ n: 0 }));
vi.mock('../../utils/supabaseClient', () => ({
  syncBattleResult: () => { battleBooks.n += 1; return Promise.resolve(true); },
  syncPlayerLevel: () => Promise.resolve(),
  fetchPlayerProfile: async () => ({ total_battles: battleBooks.n }),
}));
vi.mock('@/lib/celebrate', () => ({ celebrate: () => {} }));
vi.mock('@/lib/productEvents', () => ({ trackProduct: () => {} }));
vi.mock('@/lib/replay/client', () => ({ saveReplay: () => Promise.resolve(null), openReplay: () => {} }));
const houseDeal = vi.hoisted(() => ({ current: null }));
vi.mock('@/lib/houseClient', () => ({
  requestVerifiedHouseDeal: () => Promise.resolve(houseDeal.current),
  consumeHouseDeal: () => {},
  issueFallbackHouseTicket: () => Promise.resolve(null),
  verifyHouseResult: () => Promise.resolve({ ok: true, replay: false }),
  flushHouseRewards: () => Promise.resolve(),
}));
const crew = vi.hoisted(() => ({ cards: null, hp: null }));
vi.mock('../../utils/opponentDeck', async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    buildOpponentDeck: (...args) => (crew.cards ? { cards: crew.cards, crewName: 'the Test Crew' } : real.buildOpponentDeck(...args)),
    get OPPONENT_HEALTH_MOD_BY_DIFFICULTY() {
      return crew.hp === null
        ? real.OPPONENT_HEALTH_MOD_BY_DIFFICULTY
        : new Proxy({}, { get: () => crew.hp - 30 });
    },
  };
});

// A fight the server dealt, moved on to a table of the test's own.
const midFight = vi.hoisted(() => ({ patch: null }));
vi.mock('@/lib/houseBattle', async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    createHouseFight: (spec) => {
      const fight = real.createHouseFight(spec);
      return midFight.patch ? midFight.patch(fight) : fight;
    },
  };
});

import { HOUSE_MAX_TURNS } from '@/lib/houseBattle';
import GameBoard from './GameBoard';
import { ALL_CARDS, useGameStore } from '../../stores/gameStore';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container;
let root;
const button = (name) => [...container.querySelectorAll('button')].find((b) => b.textContent.trim() === name);
const render = async (props = {}) => {
  await act(async () => {
    root.render(<StrictMode><GameBoard onBackToMenu={() => {}} {...props} /></StrictMode>);
  });
  if (button('Keep hand')) await act(async () => { button('Keep hand').click(); });
};
const unmount = async () => {
  await act(async () => root.unmount());
  root = createRoot(container);
};
const concede = async () => {
  await act(async () => container.querySelector('button[title="Concede"]').click());
  await act(async () => button('Concede — counts as a loss').click());
};
const advance = (ms) => act(async () => { vi.advanceTimersByTime(ms); });
const until = async (done) => {
  for (let waited = 0; !done() && waited < 12000; waited += 100) await advance(100);
  expect(done(), 'the board never got there').toBeTruthy();
};
const log = () => useGameStore.getState().fightLog;
const totals = () => {
  const { totalBattles, totalWins, totalLosses } = useGameStore.getState();
  return { totalBattles, totalWins, totalLosses };
};

const BARRY = 4; // Bar-Fight Barry
const DECK = Array(6).fill(BARRY);
const goon = (id, attack, cost = 1) => ({
  id, name: `Test Goon ${id}`, attack, defense: 1, type: 'action', cost, ability: 'none', rarity: 'common', instanceId: `o-${id}`,
});
const nightly = {
  key: '2026-11-06',
  modifier: MODIFIERS.find((mod) => mod.id === 'open-bar'),
  crewName: 'The Door Staff',
  deck: ALL_CARDS.filter((card) => card.type === 'action').slice(0, 4),
};
const brawl = () => ({
  matchId: 'match-1', rivalName: 'Ada', label: 'Saved deck', cards: crew.cards ?? [goon(991, 0)], faceHp: 1, onSettled: vi.fn(),
});

beforeEach(() => {
  localStorage.clear();
  battleBooks.n = 0;
  houseDeal.current = null;
  midFight.patch = null;
  crew.cards = null;
  crew.hp = null;
  useGameStore.setState(useGameStore.getInitialState(), true);
  useGameStore.setState({ currentDeck: DECK, difficulty: 'hard', firstFightSeen: true });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe('a fight that is given up', () => {
  it.each([
    ['the Concede button', concede],
    ['leaving for the menu', unmount],
    ['closing the page', async () => { await act(async () => { window.dispatchEvent(new Event('pagehide')); }); }],
  ])('is one row, by %s, with the health they still had', async (_how, giveUp) => {
    await render();
    const before = Math.floor(Date.now() / 1000);
    await giveUp();
    expect(log()).toEqual([{
      t: expect.any(Number), w: 0, m: 'house', d: 'hard', n: 1, h: 30, k: deckKey(DECK), q: 1,
    }]);
    expect(log()[0].t).toBeGreaterThanOrEqual(before);
    expect(totals()).toEqual({ totalBattles: 1, totalWins: 0, totalLosses: 1 });
    // Whatever takes the board away after that writes nothing more.
    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    await unmount();
    expect(log()).toHaveLength(1);
  });

  it('is a row of its own for each game, after Play Again', async () => {
    await render();
    await concede();
    await act(async () => useGameStore.setState({ difficulty: 'normal', currentDeck: [...DECK, 1] }));
    await act(async () => button('Play Again').click());
    if (button('Keep hand')) await act(async () => { button('Keep hand').click(); });
    await concede();
    expect(log().map(({ d, k, q }) => ({ d, k, q }))).toEqual([
      { d: 'hard', k: deckKey(DECK), q: 1 },
      { d: 'normal', k: deckKey([...DECK, 1]), q: 1 },
    ]);
  });
});

describe('which fight it was', () => {
  it('names the house rule it was played under, and leaves the standard one out', async () => {
    writeHouseRule('twoDrink');
    await render();
    await concede();
    expect(log()[0]).toMatchObject({ m: 'house', r: 'twoDrink', h: 20 });
  });

  it('files a Nightly as one, at the difficulty it was dealt', async () => {
    writeHouseRule('twoDrink');
    await render({ daily: nightly });
    await concede();
    expect(log()).toHaveLength(1);
    expect(log()[0]).toMatchObject({ m: 'nightly', d: 'hard', q: 1 });
    expect(log()[0]).not.toHaveProperty('r');
  });

  it('files a practice hand as one, and nothing for a hand whose guest signed up under it', async () => {
    await render({ practice: true });
    await concede();
    expect(log().map((row) => row.m)).toEqual(['practice']);
    await unmount();
    await render({ practice: true });
    useGameStore.setState({ ownerUserId: 'new-account' });
    await unmount();
    expect(log()).toHaveLength(1);
    useGameStore.setState({ ownerUserId: null });
  });

  it.each([
    ['conceded', concede],
    ['walked out on', unmount],
  ])('files a ladder fight that is %s, without the totals it has never counted in', async (_how, end) => {
    const spec = brawl();
    await render({ brawl: spec });
    await end();
    expect(spec.onSettled).toHaveBeenCalledTimes(1);
    expect(log()).toHaveLength(1);
    expect(log()[0]).toMatchObject({ w: 0, m: 'ladder', q: 1 });
    // The player does not pick how hard a ladder fight is.
    expect(log()[0]).not.toHaveProperty('d');
    expect(totals()).toEqual({ totalBattles: 0, totalWins: 0, totalLosses: 0 });
  });

  it('files nothing for a brawl that was over before it was dealt', async () => {
    houseDeal.current = { reason: 'match' };
    await render({ brawl: brawl() });
    await unmount();
    expect(log()).toEqual([]);
  });

  it('files nothing in a save that has gone to somebody else', async () => {
    useGameStore.setState({ ownerUserId: 'account-x' });
    await render();
    useGameStore.setState({ ownerUserId: 'account-y' });
    await unmount();
    expect(log()).toEqual([]);
    useGameStore.setState({ ownerUserId: null });
  });

  it('files a fight the server dealt with its own rule and difficulty', async () => {
    const ids = ALL_CARDS.slice(0, 8).map((card) => card.id);
    useGameStore.setState({ currentDeck: ids });
    houseDeal.current = {
      ticket_id: 't-1', seed: 11, kind: 'house',
      deal: { player_ids: ids, opponent_ids: [...ids].reverse(), difficulty: 'normal', rule: 'rough', crew: 'the Proof Crew' },
    };
    await render();
    await concede();
    expect(log()).toEqual([expect.objectContaining({ w: 0, m: 'house', d: 'normal', r: 'rough', k: deckKey(ids), q: 1 })]);
  });
});

describe('a fight that is fought to the end', { timeout: 60_000 }, () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); });

  const swingAndWin = async () => {
    await until(() => button('End Turn'));
    await act(async () => container.querySelector('[aria-label="Play Bar-Fight Barry"]').click());
    await act(async () => button('End Turn').click());
    await until(() => !button('End Turn'));
    await until(() => button('End Turn'));
    await act(async () => container.querySelector('[aria-label="Select Bar-Fight Barry to attack"]').click());
    await act(async () => container.querySelector('[data-field="opponent"]').click());
    await until(() => container.querySelector('[role="dialog"][aria-label="Victory"]'));
  };

  it.each([
    ['house', () => ({}), { d: 'hard' }],
    ['ladder', () => ({ brawl: brawl() }), {}],
  ])('is a win with the turn, the health and the bear that did it (%s)', async (mode, props, extra) => {
    crew.cards = [goon(998, 0), goon(997, 0, 99), goon(996, 0, 99)];
    crew.hp = 1;
    await render(props());
    await swingAndWin();
    // The six-card deck runs dry on the second draw, which costs a point.
    const health = Number(container.querySelector('[aria-label^="Your health"]').getAttribute('aria-label').match(/: (\d+) of/)[1]);
    expect(health).toBe(29);
    expect(log()).toEqual([{ t: expect.any(Number), w: 1, m: mode, ...extra, n: 2, h: health, b: BARRY, k: deckKey(DECK) }]);
    await unmount();
    expect(log()).toHaveLength(1);
  });

  describe('that the server dealt', () => {
    beforeEach(() => {
      const ids = ALL_CARDS.filter((card) => card.type === 'action').slice(0, 8).map((card) => card.id);
      ids[0] = BARRY;
      useGameStore.setState({ currentDeck: ids });
      houseDeal.current = {
        ticket_id: 't-1', seed: 11, kind: 'house',
        deal: { player_ids: ids, opponent_ids: [...ids].reverse(), difficulty: 'normal', rule: 'standard', crew: 'the Proof Crew', engine: 2 },
      };
    });
    const barry = ALL_CARDS.find((card) => card.id === BARRY);

    it('names the bear that did it, as one the board dealt does', async () => {
      midFight.patch = (fight) => ({
        ...fight,
        player: { ...fight.player, hp: 21, field: [{ ...barry, instanceId: 'p-barry', currentHealth: barry.defense }] },
        opponent: { ...fight.opponent, hp: 1, field: [] },
      });
      await render();
      await until(() => button('End Turn'));
      await act(async () => container.querySelector('[aria-label="Select Bar-Fight Barry to attack"]').click());
      await act(async () => container.querySelector('[aria-label="Attack opponent directly"]').click());
      await until(() => container.querySelector('[role="dialog"][aria-label="Victory"]'));
      expect(log()).toHaveLength(1);
      expect(log()[0]).toMatchObject({ w: 1, m: 'house', d: 'normal', n: 1, h: 21, b: BARRY });
    });

    // The house gives a fight that outlasts the bar to Chuck, with both sides
    // still on their feet. Nobody walked out of it.
    it.each([
      ['seen to the end', async () => { await until(() => container.querySelector('[role="dialog"][aria-label="Defeat"]')); }],
      ['left while his last turn is being shown', unmount],
    ])('is a loss, not a fight given up, when the bar shuts on it (%s)', async (_how, end) => {
      const idle = { ...barry, id: 990, instanceId: 'o-idle', cost: 99 };
      midFight.patch = (fight) => ({
        ...fight,
        turn: HOUSE_MAX_TURNS,
        fatigueFromTurn: 999,
        opponent: { ...fight.opponent, field: [], deck: [idle] },
      });
      await render();
      await until(() => button('End Turn'));
      await act(async () => button('End Turn').click());
      await end();
      expect(log()).toHaveLength(1);
      expect(log()[0]).toMatchObject({ w: 0, m: 'house', d: 'normal', h: 30 });
      expect(log()[0]).not.toHaveProperty('q');
    });
  });

  it('is a loss, not a fight given up, when Chuck takes the last of their health', async () => {
    crew.cards = [goon(998, 40), goon(997, 0, 99), goon(996, 0, 99)];
    await render();
    for (let turn = 0; turn < 4 && !container.querySelector('[role="dialog"][aria-label="Defeat"]'); turn += 1) {
      await until(() => button('End Turn'));
      await act(async () => button('End Turn').click());
      await until(() => !button('End Turn'));
      await until(() => button('End Turn') || container.querySelector('[role="dialog"][aria-label="Defeat"]'));
    }
    expect(log()).toHaveLength(1);
    expect(log()[0]).toMatchObject({ w: 0, m: 'house', d: 'hard', h: 0 });
    expect(log()[0]).not.toHaveProperty('q');
  });
});
