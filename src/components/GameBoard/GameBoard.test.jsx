import { StrictMode, act, createRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MODIFIERS, NIGHTLY_PARAM, nightlyReturn, nightlyMilestone } from '@/lib/dailyFight';
import { shareLink } from '@/lib/arrival';
import { SHARE_NOTES } from '@/lib/social/victoryCard';
import { ALL_CARDS } from '@/stores/gameStore';
import { useToast, resetToasts } from '@/components/ui/use-toast';
import { OPPONENT_GOONS } from '@/data/opponentRoster';
import { replayHouseFight } from '@/lib/houseBattle';
import { engineFromDeal, HOUSE_ENGINE_VERSION, LEGACY_HOUSE_ENGINE } from '@/lib/houseEngine';

// The board's sound and server sync are side effects this test has no use
// for (jsdom has no audio, and there is no backend). What it would have sent
// the server is kept, for the practice hand, which must send nothing.
vi.mock('@/utils/sounds', () => ({ playSound: () => {} }));
const serverSyncs = vi.hoisted(() => []);
vi.mock('../../utils/supabaseClient', () => ({
  syncPlayerLevel: (...args) => { serverSyncs.push(['syncPlayerLevel', ...args]); return Promise.resolve(); },
}));
// jsdom has no canvas to throw confetti on; the tests only need to know it
// was asked for.
vi.mock('@/lib/celebrate', () => ({ celebrate: vi.fn() }));
// The product count is asserted on; the real one needs consent and a key.
vi.mock('@/lib/productEvents', () => ({ trackProduct: vi.fn() }));
import { trackProduct } from '@/lib/productEvents';
// A finished fight posts its tape. There is no backend here, and the client
// reads a session off supabase, which the store mock above does not export.
// What was posted is kept, for the tests about whose recording a fight sends.
const tapes = vi.hoisted(() => []);
vi.mock('@/lib/replay/client', () => ({
  saveReplay: (log) => { tapes.push(log); return Promise.resolve(null); },
  openReplay: () => {},
}));
// How a fight reaches the account is fightLedger.js's (and its test's). Here
// is what the board tells it: whose fight, what it asked to have dealt, and
// what it handed in. `current` is the server's answer. It is null until a test
// locks a seed, and the board then deals its own.
const ledger = vi.hoisted(() => ({
  current: null, gate: null, asked: [], booked: [], refused: [], forgotten: [], ended: new Set(),
}));
vi.mock('@/lib/fightLedger', () => ({
  openFight: async ({ owner, ask }) => {
    const fight = { owner };
    ledger.asked.push({ owner, ...ask });
    await ledger.gate;
    return { fight, deal: ledger.current };
  },
  refuseDeal: (fight) => { ledger.refused.push(fight); },
  forgetFight: (fight) => { if (fight && !ledger.ended.has(fight)) ledger.forgotten.push(fight); },
  finishFight: (fight, { owner, onAnswered, ...result }) => {
    // A practice hand never opened one.
    if (!fight) return;
    ledger.ended.add(fight);
    ledger.booked.push({ owner: fight.owner ?? owner, ...result });
    if (onAnswered) Promise.resolve({ ok: true, replay: false }).then(onAnswered);
  },
}));
// Chuck's crew is random every fight. A test that needs his damage to be
// countable sets `fixedCrew.cards` to the crew it wants, and gets exactly
// that; with none set, the real builder deals as it always does.
// (and `opponentHp`, Chuck's health for a fight that has to end quickly).
const fixedCrew = vi.hoisted(() => ({ cards: null, opponentHp: null }));
vi.mock('../../utils/opponentDeck', async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    // Every copy on a table has an id of its own, as the real crew's do.
    buildOpponentDeck: (...args) => (fixedCrew.cards
      ? { cards: fixedCrew.cards.map((card, idx) => ({ instanceId: `o-${card.id}-${idx}`, ...card })), crewName: 'the Test Crew' }
      : real.buildOpponentDeck(...args)),
    // The deal adds this to Chuck's 30, whatever the difficulty. Read when
    // the board deals, so a test sets `opponentHp` just before it renders.
    get OPPONENT_HEALTH_MOD_BY_DIFFICULTY() {
      return fixedCrew.opponentHp === null
        ? real.OPPONENT_HEALTH_MOD_BY_DIFFICULTY
        : new Proxy({}, { get: () => fixedCrew.opponentHp - 30 });
    },
  };
});

import GameBoard from './GameBoard';
import { LEAVE_LINE } from './LeaveLine';
import { TAUNTS } from '@/lib/social/taunts';
import { askForCoach, COACH_KEY } from '@/lib/coach';
import { useGameStore, LAST_CALL_HP } from '../../stores/gameStore';
import { celebrate } from '@/lib/celebrate';
import { QUIPS } from '../../utils/teddyTalk';
import { BOOTH } from '@/lib/booth';
import { lastCallLog, RECEIPT_FOOTERS, BOARD_LINES, DEALING, leaveBody } from '@/lib/houseLines';
import { RESULT_TITLES, RESULT_SUBLINES } from '../../utils/resultLines';
import { PRACTICE, practiceResult } from '@/lib/practice';
import {
  DAILY_POOL, WEEKLY_POOL, ALL_CLEAR_BONUS, getDailyChallenges, weekKeyOf, rewardWords,
} from '@/stores/challenges';
import { ONE_MORE, RESULT_NUDGE } from '@/lib/oneMoreLines';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container;
let root;

// Rendered under StrictMode, as the app is in development: effects run,
// unmount and run again, which is what doubled the log's intro.
async function renderBoard(props, options = {}) {
  const ref = createRef();
  await act(async () => {
    root.render(<StrictMode><GameBoard ref={ref} {...props} /></StrictMode>);
  });
  // The opening mulligan sits in front of the draw. The fights these tests
  // are about start once the hand is kept.
  if (options.keep !== false) {
    const keep = [...container.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Keep hand');
    if (keep) await act(async () => { keep.click(); });
  }
  return ref;
}

const leaveTitle = () => document.getElementById('leave-battle-title')?.textContent ?? null;
// Lets a closing dialog finish its exit fade (AnimatePresence keeps it in the
// DOM until then).
const settle = () => act(() => new Promise((resolve) => { setTimeout(resolve, 400); }));
const button = (name) => [...container.querySelectorAll('button')].find((b) => b.textContent.trim() === name);
// Chuck's round is played out in front of the player and is as long as what he
// does in it, so a test waits for the turn to come back, never for a time.
const yourTurnAgain = async (withinMs = 15_000) => {
  const until = Date.now() + withinMs;
  while (!button('End Turn') && !button('Play Again') && Date.now() < until) {
    await act(() => new Promise((resolve) => { setTimeout(resolve, 50); }));
  }
};
const keepHand = async () => {
  const keep = button('Keep hand');
  if (keep) await act(async () => { keep.click(); });
};

beforeEach(() => {
  localStorage.clear();
  serverSyncs.length = 0;
  tapes.length = 0;
  Object.assign(ledger, { current: null, gate: null, asked: [], booked: [], refused: [], forgotten: [], ended: new Set() });
  fixedCrew.opponentHp = null;
  fixedCrew.cards = null;
  const fresh = useGameStore.getInitialState();
  useGameStore.setState({
    difficulty: 'easy',
    firstFightSeen: false,
    currentDeck: fresh.currentDeck,
    dailyKey: null,
    dailyResult: null,
    dailyStreak: 0,
    dailyBest: 0,
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('GameBoard', () => {
  it('opens a game with its intro logged once, even when the deal runs twice', async () => {
    await renderBoard({ onBackToMenu: () => {} });
    const entries = [...container.querySelectorAll('[role="log"] > div')].map((e) => e.textContent);
    expect(entries.filter((e) => e.includes('slams his deck'))).toHaveLength(1);
    expect(entries.filter((e) => e === 'Your turn. Make it hurt.')).toHaveLength(1);
    const booth = entries.filter((e) => e.startsWith('Booth: "'));
    expect(booth).toHaveLength(1);
    const said = booth[0].slice('Booth: "'.length, -1);
    expect(BOOTH.naughty.turn).toContain(said);
  });

  // The turn banner is painted over the centre of the felt. On a phone that
  // centre is already the turn plaque and Chuck's line, so the two stacked
  // and neither could be read for the whole 1.3s the banner is up. They keep
  // their place (the rows must not jump) but go invisible until it leaves.
  it('clears the centre line while the turn banner is up, then brings Chuck back', async () => {
    await renderBoard({ onBackToMenu: () => {} });
    const centreSpeech = () => [...container.querySelectorAll('[data-speech="opponent"]')]
      .find((el) => el.className.includes('lg:hidden'));
    const plaque = () => container.querySelector('[data-turn-plaque]');
    expect(container.querySelector('[data-banner="turn"]')).not.toBeNull();
    expect(centreSpeech().className).toMatch(/\binvisible\b/);
    expect(plaque().className).toMatch(/\binvisible\b/);
    // The bubble in his rail (from lg up) is not under the banner, so it stays.
    const inRail = [...container.querySelectorAll('.hud-opponent [data-speech="opponent"]')];
    expect(inRail).toHaveLength(1);
    expect(inRail[0].className).not.toMatch(/\binvisible\b/);

    await act(() => new Promise((resolve) => { setTimeout(resolve, 1400); }));
    expect(container.querySelector('[data-banner="turn"]')).toBeNull();
    expect(centreSpeech().className).not.toMatch(/\binvisible\b/);
    expect(plaque().className).not.toMatch(/\binvisible\b/);
  });

  // The coach: what it says is src/lib/coach.js's (and its test's). Here, that
  // the board hands it the table it is really showing, for the right fights.
  describe('the coach of the first two fights', () => {
    const coach = () => container.querySelector('[data-coach]');
    const beat = () => coach()?.getAttribute('data-coach') ?? null;
    const meant = () => [...container.querySelectorAll('[data-coach-target]')];
    const away = () => container.querySelector('[aria-label="Send the coach home for good"]');
    const rookie = (over) => useGameStore.setState({ firstFightSeen: false, totalBattles: 0, ...over });
    const kept = () => JSON.parse(localStorage.getItem(COACH_KEY));

    it('opens on the hand, then names a card to play, one ring at a time', async () => {
      rookie({ currentDeck: [4, 4, 4, 4, 4, 4] });
      await renderBoard({ onBackToMenu: () => {} }, { keep: false });
      expect(beat()).toBe('keep');
      expect(meant()).toEqual([button('Keep hand')]);
      await keepHand();
      await act(() => new Promise((resolve) => { setTimeout(resolve, 700); }));
      expect(beat()).toBe('play');
      expect(meant()).toHaveLength(1);
      expect(meant()[0].hasAttribute('data-hand-id')).toBe(true);
      // Said politely, and only the instruction.
      const said = coach().querySelector('[role="status"]');
      expect(said.textContent).toBe('Play Bar-Fight Barry. It costs 1, you have 3.');
      // In the column above the hand, never inside it.
      const hand = container.querySelector('[data-hand-id]').closest('[data-coach-scroll]');
      expect(hand.contains(coach())).toBe(false);
      expect(coach().compareDocumentPosition(hand) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

      // Do as it says until it has nothing left: the board took every play.
      for (let i = 0; i < 6 && beat() === 'play'; i += 1) {
        const before = container.querySelectorAll('[data-field="player"]').length;
        await act(async () => { meant()[0].click(); });
        expect(container.querySelectorAll('[data-field="player"]').length).toBe(before + 1);
      }
      expect(beat()).toBe('sat');
      expect(meant()).toEqual([button('End Turn')]);
      expect(container.querySelectorAll('[data-coach-about]')).toHaveLength(1);
    });

    it('goes for good with one press, and says where it went', async () => {
      rookie();
      await renderBoard({ onBackToMenu: () => {} });
      await act(async () => { away().click(); });
      expect(coach()).toBeNull();
      expect(meant()).toEqual([]);
      expect(kept()).toMatchObject({ off: true });
      expect(useGameStore.getState().firstFightSeen).toBe(true);
      await act(async () => root.unmount());
      root = createRoot(container);
      rookie();
      await renderBoard({ onBackToMenu: () => {} });
      expect(coach()).toBeNull();
    });

    it('counts a fight once it is past the opening hand, and stops after two', async () => {
      rookie();
      await renderBoard({ onBackToMenu: () => {} }, { keep: false });
      expect(kept()).toBeNull();
      await keepHand();
      expect(kept().fights).toBe(1);
      await act(async () => root.unmount());
      // The walk-away booked a loss, and this is the second fight.
      root = createRoot(container);
      useGameStore.setState({ totalBattles: 1, firstFightSeen: true });
      await renderBoard({ onBackToMenu: () => {} });
      expect(coach()).not.toBeNull();
      expect(kept().fights).toBe(2);
      await act(async () => root.unmount());
      root = createRoot(container);
      rookie();
      await renderBoard({ onBackToMenu: () => {} });
      expect(coach()).toBeNull();
    });

    it('stays out of a regular\'s fight until How to play asks for it', async () => {
      useGameStore.setState({ firstFightSeen: true, totalBattles: 61, difficulty: 'hard' });
      await renderBoard({ onBackToMenu: () => {} });
      expect(coach()).toBeNull();
      await act(async () => root.unmount());
      root = createRoot(container);
      askForCoach();
      await renderBoard({ onBackToMenu: () => {} });
      expect(coach()).not.toBeNull();
      expect(kept().next).toBe(false);
    });
  });

  it('swaps the opening cards you pick, once, and a kept hand starts the fight', async () => {
    await renderBoard({ onBackToMenu: () => {} }, { keep: false });
    expect(button('Keep hand')).toBeTruthy();
    expect(button('End Turn')).toBeFalsy();
    expect(container.querySelectorAll('[data-hand-id]')).toHaveLength(5);
    const first = container.querySelector('[data-hand-id]');
    await act(async () => { first.click(); });
    expect(first.getAttribute('aria-pressed')).toBe('true');
    await act(async () => { button('Swap 1').click(); });
    const entries = [...container.querySelectorAll('[role="log"] > div')].map((e) => e.textContent);
    expect(entries.some((line) => line.includes('Threw 1 back. Drew 1.'))).toBe(true);
    expect(button('Keep hand')).toBeFalsy();
    expect(button('Swap 1')).toBeFalsy();
    expect(container.querySelector('[data-mulligan]')).toBeNull();
  });

  it('a nightly short pour starts at 25 and prints the rule', async () => {
    const modifier = MODIFIERS.find((mod) => mod.id === 'short-pour');
    await renderBoard({
      onBackToMenu: () => {},
      daily: {
        key: '2026-11-06',
        modifier,
        crewName: 'The Door Staff',
        deck: ALL_CARDS.filter((card) => card.type === 'action').slice(0, 4),
      },
    }, { keep: false });
    expect(container.querySelector('[data-daily]')?.textContent).toBe('Short Pour');
    const said = [...container.querySelectorAll('[role="log"] > div')].map((e) => e.textContent).join(' ');
    expect(said).toContain(modifier.rules);
    const hp = container.querySelector('[aria-label^="Your health"]')?.getAttribute('aria-label');
    expect(hp).toContain('25 of');
  });

  it('closes a nightly sitting on the result: no rematch, and tomorrow is named', async () => {
    const modifier = MODIFIERS.find((mod) => mod.id === 'open-bar');
    await renderBoard({
      onBackToMenu: () => {},
      daily: {
        key: '2026-11-06',
        modifier,
        crewName: 'The Door Staff',
        deck: ALL_CARDS.filter((card) => card.type === 'action').slice(0, 4),
      },
    });
    await act(async () => container.querySelector('button[title="Concede"]').click());
    await act(async () => button('Concede — counts as a loss').click());
    expect(button('Play Again')).toBeUndefined();
    expect(button('Menu')?.hasAttribute('data-autofocus')).toBe(true);
    expect(container.querySelector('[data-nightly-return]')?.textContent)
      .toBe(nightlyReturn({ dailyKey: '2026-11-06', dailyResult: 'loss', dailyStreak: 0 }, '2026-11-06').line);
    expect(useGameStore.getState().dailyResult).toBe('loss');
    expect(useGameStore.getState().dailyKey).toBe('2026-11-06');
  });

  // A booked sitting can be shown off. What leaves is the date, the result
  // in numbers and the streak, with the front door's link: never the night's
  // name, its rules or the crew across the felt. Menu keeps the focus.
  it('offers a booked nightly sitting to share, without the night\'s rules or crew', async () => {
    const modifier = MODIFIERS.find((mod) => mod.id === 'open-bar');
    await renderBoard({
      onBackToMenu: () => {},
      daily: {
        key: '2026-11-06',
        modifier,
        crewName: 'The Door Staff',
        deck: ALL_CARDS.filter((card) => card.type === 'action').slice(0, 4),
      },
    });
    expect(container.querySelector('[data-share-nightly]')).toBeNull();
    await act(async () => container.querySelector('button[title="Concede"]').click());
    await act(async () => button('Concede — counts as a loss').click());
    const share = container.querySelector('[data-share-nightly]');
    expect(share).toBeTruthy();
    expect(share.textContent.trim()).toBe('Share');
    expect(share.getAttribute('aria-label')).toMatch(/^Share this Nightly\. Tapped out on turn \d+\./);
    expect(button('Menu')?.hasAttribute('data-autofocus')).toBe(true);
    navigator.share = vi.fn(() => Promise.resolve());
    try {
      vi.mocked(trackProduct).mockClear();
      await act(async () => share.click());
      expect(navigator.share).toHaveBeenCalledTimes(1);
      const sent = navigator.share.mock.calls[0][0];
      expect(sent.url).toBe(`${shareLink('nightly')}&${NIGHTLY_PARAM}`);
      expect(sent.text).toMatch(/Tapped out on turn \d+\./);
      for (const secret of [modifier.name, modifier.rules, modifier.flavour, 'The Door Staff']) {
        expect(sent.text).not.toContain(secret);
      }
      expect(container.querySelector('[data-share-note]')?.textContent).toBe(SHARE_NOTES['shared-text']);
      expect(trackProduct).toHaveBeenCalledWith('share', { surface: 'nightly', outcome: 'shared-text' });
    } finally {
      delete navigator.share;
    }
  });

  it('offers no Nightly share on an ordinary battle\'s result, whatever the save holds', async () => {
    useGameStore.setState({ dailyKey: '2026-11-06', dailyResult: 'loss', dailyStreak: 0, dailyBest: 3 });
    await renderBoard({ onBackToMenu: () => {} });
    await act(async () => container.querySelector('button[title="Concede"]').click());
    await act(async () => button('Concede — counts as a loss').click());
    expect(button('Play Again')).toBeTruthy();
    expect(container.querySelector('[data-share-nightly]')).toBeNull();
  });

  // Booked as a win by the store, lost on the board: the card would carry
  // this game's numbers under another result, so there is nothing to share.
  it('offers nothing to share when the night was booked with another result', async () => {
    const real = useGameStore.getState().recordDailyResult;
    useGameStore.setState({
      recordDailyResult: (won, bookedKey) => {
        const patch = { dailyKey: bookedKey, dailyResult: 'win', dailyStreak: 2, dailyBest: 2 };
        useGameStore.setState(patch);
        return { ...patch, paid: null };
      },
    });
    try {
      await renderBoard({
        onBackToMenu: () => {},
        daily: {
          key: '2026-11-06',
          modifier: MODIFIERS.find((mod) => mod.id === 'open-bar'),
          crewName: 'The Door Staff',
          deck: ALL_CARDS.filter((card) => card.type === 'action').slice(0, 4),
        },
      });
      await act(async () => container.querySelector('button[title="Concede"]').click());
      await act(async () => button('Concede — counts as a loss').click());
      expect(button('Menu')).toBeTruthy();
      expect(container.querySelector('[data-share-nightly]')).toBeNull();
    } finally {
      useGameStore.setState({ recordDailyResult: real });
    }
  });

  // The packs a win paid are named from what the store returned, never from
  // the streak. The win itself cannot be forced here, so the store's booking
  // is stood in for. Two of the cases tell the sources apart: a paying night
  // the store did not pay, and a payout on a night the streak alone would not
  // name. Either would read differently if the line were worked out from the
  // streak.
  it.each([
    ['a third straight win that paid a pack', 3, { night: 3, packs: 1 }],
    ['a paying night the store did not pay', 3, null],
    ['a payout the streak alone would not name', 4, { night: 4, packs: 2 }],
  ])('names the packs the store says a nightly win paid: %s', async (_, dailyStreak, paid) => {
    const key = '2026-11-06';
    const real = useGameStore.getState().recordDailyResult;
    useGameStore.setState({
      recordDailyResult: (won, bookedKey) => {
        const patch = { dailyKey: bookedKey, dailyResult: 'win', dailyStreak, dailyBest: dailyStreak };
        useGameStore.setState(patch);
        return { ...patch, paid };
      },
    });
    try {
      await renderBoard({
        onBackToMenu: () => {},
        daily: {
          key,
          modifier: MODIFIERS.find((mod) => mod.id === 'open-bar'),
          crewName: 'The Door Staff',
          deck: ALL_CARDS.filter((card) => card.type === 'action').slice(0, 4),
        },
      });
      await act(async () => container.querySelector('button[title="Concede"]').click());
      await act(async () => button('Concede — counts as a loss').click());
      const record = { dailyKey: key, dailyResult: 'win', dailyStreak };
      const line = container.querySelector('[data-nightly-return]')?.textContent;
      expect(line).toBe(nightlyReturn(record, key, { paid }).line);
      expect(line).not.toBe(nightlyReturn(record, key, { paid: paid ? null : nightlyMilestone(dailyStreak) }).line);
      if (paid?.packs === 1) expect(line).toBe('Streak 3. The house sends a card pack.');
      const rows = [...container.querySelectorAll('[data-bar-tab] dt')].map((dt) => dt.textContent);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.filter((label) => /pack/i.test(label))).toEqual([]);
    } finally {
      useGameStore.setState({ recordDailyResult: real });
    }
  });

  // Giving up a Nightly ends its streak, the one the menu put on the line
  // and the one that pays packs, so the question names it, beside the win
  // streak when there is one.
  it('names the live nightly streak when a Nightly is given up', async () => {
    const key = '2026-11-06';
    const body = () => document.getElementById('leave-battle-body')?.textContent ?? null;
    const said = (options) => leaveBody(options).map((part) => part.text).join('');
    useGameStore.setState({
      dailyKey: '2026-11-05', dailyResult: 'win', dailyStreak: 6, dailyBest: 6, currentWinStreak: 0,
    });
    await renderBoard({
      onBackToMenu: () => {},
      daily: {
        key,
        modifier: MODIFIERS.find((mod) => mod.id === 'open-bar'),
        crewName: 'The Door Staff',
        deck: ALL_CARDS.filter((card) => card.type === 'action').slice(0, 4),
      },
    });
    await act(async () => container.querySelector('button[title="Concede"]').click());
    expect(body()).toBe(said({ nightlyStreak: 6 }));
    expect(body()).toContain('6-night Nightly streak');
    await act(async () => button('Keep playing').click());
    await settle();

    await act(async () => { useGameStore.setState({ currentWinStreak: 4 }); });
    await act(async () => container.querySelector('button[title="Concede"]').click());
    expect(body()).toBe(said({ winStreak: 4, nightlyStreak: 6 }));
    await act(async () => button('Concede — counts as a loss').click());
    expect(useGameStore.getState()).toMatchObject({ dailyKey: key, dailyResult: 'loss', dailyStreak: 0 });
  });

  it('leaves the nightly streak out of a fight that cannot end it', async () => {
    const body = () => document.getElementById('leave-battle-body')?.textContent ?? null;
    const daily = {
      key: '2026-11-06',
      modifier: MODIFIERS.find((mod) => mod.id === 'open-bar'),
      crewName: 'The Door Staff',
      deck: ALL_CARDS.filter((card) => card.type === 'action').slice(0, 4),
    };
    // An ordinary battle, with a nightly streak live in the save.
    useGameStore.setState({ dailyKey: '2026-11-05', dailyResult: 'win', dailyStreak: 6, currentWinStreak: 0 });
    await renderBoard({ onBackToMenu: () => {} });
    await act(async () => container.querySelector('button[title="Concede"]').click());
    expect(body()).toBe('It counts as a loss.');
    await act(async () => root.unmount());
    root = createRoot(container);

    // A Nightly whose night another tab has already booked: this loss books nothing.
    useGameStore.setState({ dailyKey: '2026-11-06', dailyResult: 'win', dailyStreak: 7, currentWinStreak: 0 });
    await renderBoard({ onBackToMenu: () => {}, daily });
    await act(async () => container.querySelector('button[title="Concede"]').click());
    expect(body()).toBe('It counts as a loss.');
  });

  // A ladder brawl is settled on the ladder (settleBrawl), never through
  // recordBattleResult, so a loss there leaves the win streak where it was.
  // The question says what giving up costs, and that is not the streak.
  it('leaves the win streak out of a ladder brawl, whose loss cannot end it', async () => {
    const body = () => document.getElementById('leave-battle-body')?.textContent ?? null;
    const said = (options) => leaveBody(options).map((part) => part.text).join('');
    const onSettled = vi.fn();
    useGameStore.setState({ currentWinStreak: 4 });
    const ref = await renderBoard({
      onBackToMenu: () => {},
      brawl: {
        matchId: 'match-1',
        rivalName: 'Ada',
        label: 'Saved deck',
        cards: ALL_CARDS.filter((card) => card.type !== 'action').slice(0, 8),
        onSettled,
      },
    });
    await act(async () => ref.current.requestLeave());
    expect(body()).toBe(said({ leaving: true }));
    await act(async () => button('Keep playing').click());
    await settle();

    await act(async () => container.querySelector('button[title="Concede"]').click());
    expect(body()).toBe('It counts as a loss.');
    expect(body()).not.toContain('streak');
    await act(async () => button('Concede — counts as a loss').click());
    expect(onSettled).toHaveBeenCalledWith(false);
    expect(useGameStore.getState().currentWinStreak).toBe(4);
  });

  it('charges fatigue when the opening draw finds an empty deck', async () => {
    useGameStore.setState({
      currentDeck: [1, 2, 3, 4, 5],
      difficulty: 'normal',
      firstFightSeen: true,
    });
    await renderBoard({ onBackToMenu: () => {} });
    const entries = [...container.querySelectorAll('[role="log"] > div')].map((e) => e.textContent);
    expect(entries.some((line) => line.includes('Fatigue 1') && line.includes('You take 1'))).toBe(true);
    expect(container.querySelector('[data-fatigue="player"]')?.textContent).toContain('2');
  });

  // Every rehydrate (each focus, each return to the tab) puts a newly parsed
  // currentDeck in the store, and the deal depended on it: one alt-tab
  // re-dealt the game in progress. A game is dealt once, from a snapshot; a
  // new deck or difficulty applies from the next deal.
  it('deals once per game: a store change mid-game reaches the next deal, not this one', async () => {
    useGameStore.setState(useGameStore.getInitialState(), true);
    useGameStore.setState({ difficulty: 'easy' });
    await renderBoard({ onBackToMenu: () => {} });
    const hand = () => [...container.querySelectorAll('[data-hand-id]')].map((el) => el.getAttribute('data-hand-id'));
    const intros = () => [...container.querySelectorAll('[role="log"] > div')]
      .map((e) => e.textContent).filter((e) => e.includes('slams his deck'));
    const dealt = hand();
    expect(intros()).toHaveLength(1);
    expect(intros()[0]).toContain('EASY');

    await act(async () => {
      useGameStore.setState({ currentDeck: [...useGameStore.getState().currentDeck], difficulty: 'hard' });
    });
    expect(hand()).toEqual(dealt);
    expect(intros()).toHaveLength(1);
    expect(intros()[0]).toContain('EASY');

    // Play Again deals at the new difficulty.
    await act(async () => container.querySelector('button[title="Concede"]').click());
    await act(async () => button('Concede — counts as a loss').click());
    await act(async () => button('Play Again').click());
    await keepHand();
    expect(intros()).toHaveLength(1);
    expect(intros()[0]).toContain('HARD');
  });

  it('exposes a stable requestLeave that asks while the game is live', async () => {
    const onBackToMenu = vi.fn();
    const ref = await renderBoard({ onBackToMenu });
    const requestLeave = ref.current.requestLeave;
    expect(typeof requestLeave).toBe('function');

    await act(async () => requestLeave());
    expect(leaveTitle()).toBe('Leave this battle?');
    expect(onBackToMenu).not.toHaveBeenCalled();
    // The same function after the re-render it caused, so a caller can hold it.
    expect(ref.current.requestLeave).toBe(requestLeave);

    await act(async () => button('Keep playing').click());
    await settle();
    expect(leaveTitle()).toBe(null);
    expect(onBackToMenu).not.toHaveBeenCalled();

    // Confirming from the menu path leaves.
    await act(async () => requestLeave());
    await act(async () => button('Concede — counts as a loss').click());
    expect(onBackToMenu).toHaveBeenCalledTimes(1);
  });

  it('leaves at once once the game is over', async () => {
    const onBackToMenu = vi.fn();
    const ref = await renderBoard({ onBackToMenu });
    // Concede asks the same question, then plays the defeat out on the board.
    await act(async () => container.querySelector('button[title="Concede"]').click());
    expect(leaveTitle()).toBe('Concede this battle?');
    await act(async () => button('Concede — counts as a loss').click());
    expect(container.querySelector('[role="dialog"][aria-label="Defeat"]')).not.toBeNull();
    expect(onBackToMenu).not.toHaveBeenCalled();

    await act(async () => ref.current.requestLeave());
    await settle();
    expect(leaveTitle()).toBe(null);
    expect(onBackToMenu).toHaveBeenCalledTimes(1);
  });
});

// The result panel used to show "+20 XP · +5" and nothing else, while a
// level-up quietly paid 100 x the new level in coins and a Battle Pass tier
// opened unannounced.
describe('GameBoard result panel', () => {
  const concede = async () => {
    await act(async () => container.querySelector('button[title="Concede"]').click());
    await act(async () => button('Concede — counts as a loss').click());
    return container.querySelector('[role="dialog"][aria-label="Defeat"]');
  };
  // Stamp the current season first: an unstamped save with season XP outside
  // Season 1 is legacy progress, and the first addXP would wipe it.
  const seed = (state) => {
    useGameStore.getState().syncSeason();
    useGameStore.setState(state);
  };

  beforeEach(() => {
    // A clean store, not resetProgress: a reset keeps gems, packs, the pass and
    // the claim ledgers, which would leak from one test into the next.
    useGameStore.setState(useGameStore.getInitialState(), true);
    celebrate.mockClear();
  });

  it('asks a practice hand to sign up, and does not send them to the shop', async () => {
    useGameStore.setState(useGameStore.getInitialState(), true);
    // Packs of every kind, none of them the starting count: the line adds up
    // the live save's own, so a line that read one kind, or none, fails.
    useGameStore.setState({ cardPacks: 0, premiumPacks: 2, legendaryPacks: 1 });
    const onBackToMenu = vi.fn();
    await renderBoard({ practice: true, onBackToMenu });
    expect(container.querySelector('[data-practice]')?.textContent).toBe('Practice');
    expect(container.querySelector('h1').textContent).toBe('Practice battle against Chuck');
    const panel = await concede();
    expect(button('Sign up to keep the tab')).not.toBeUndefined();
    expect(panel.querySelector('[data-autofocus]')?.textContent).toBe('Sign up to keep the tab');
    expect(panel.querySelector('[data-practice-result]')?.textContent).toBe(practiceResult(3));
    expect(panel.textContent).not.toContain('Visit Shop');
    expect(button('Play Again')).not.toBeUndefined();
    expect(button('← Sign in')).not.toBeUndefined();
    await act(async () => button('Sign up to keep the tab').click());
    expect(onBackToMenu).toHaveBeenCalledTimes(1);
  });

  it('names no pack on a practice hand when the save holds none', async () => {
    useGameStore.setState(useGameStore.getInitialState(), true);
    useGameStore.setState({ cardPacks: 0, premiumPacks: 0, legendaryPacks: 0 });
    await renderBoard({ practice: true, onBackToMenu: vi.fn() });
    const panel = await concede();
    const line = panel.querySelector('[data-practice-result]')?.textContent;
    expect(line).toBe(practiceResult(0));
    expect(line).not.toMatch(/\d|pack/);
  });

  // The guest signed up and the confirmation email is on its way: they have
  // an account, so the result asks them to confirm and sign in.
  it('asks a guest whose sign-up waits on its email to sign in, not to sign up', async () => {
    useGameStore.setState(useGameStore.getInitialState(), true);
    useGameStore.setState({ cardPacks: 2, premiumPacks: 0, legendaryPacks: 0 });
    const onBackToMenu = vi.fn();
    await renderBoard({ practice: true, signUpPending: true, onBackToMenu });
    const panel = await concede();
    expect(panel.querySelector('[data-practice-result]')?.textContent).toBe(practiceResult(2, { pending: true }));
    expect(panel.querySelector('[data-autofocus]')?.textContent).toBe('Sign in to keep the tab');
    expect(panel.textContent).not.toMatch(/sign up/i);
    await act(async () => button('Sign in to keep the tab').click());
    expect(onBackToMenu).toHaveBeenCalledTimes(1);
  });

  it('shows the XP bar, and no level-up when there was none', async () => {
    seed({ level: 1, xp: 10, seasonXP: 10 });
    await renderBoard({ onBackToMenu: () => {} });
    const panel = await concede();
    const bar = panel.querySelector('[role="progressbar"][aria-label^="Level"]');
    expect(bar.getAttribute('aria-label')).toBe('Level 1: 30 of 100 XP');
    expect(bar.getAttribute('aria-valuenow')).toBe('30');
    expect(panel.querySelector('[data-level-up]')).toBeNull();
    expect(panel.querySelector('[data-pass-tier]')).toBeNull();
    // The final figures are there for a screen reader from the start, not
    // the count-up's passing numbers.
    expect(panel.textContent).toContain('20 XP');
    expect(panel.textContent).toContain('5 coins');
  });

  it('announces a level-up with the coins it paid, and takes it off the toast queue', async () => {
    seed({ level: 1, xp: 95, seasonXP: 95 });
    await renderBoard({ onBackToMenu: () => {} });
    const panel = await concede();
    const row = panel.querySelector('[data-level-up]');
    expect(row).not.toBeNull();
    expect(row.textContent).toContain('Level 2');
    expect(row.textContent).toContain('+200');
    expect(panel.querySelector('[role="progressbar"][aria-label^="Level"]').getAttribute('aria-label'))
      .toBe('Level 2: 15 of 150 XP');
    // The panel is the announcement, so App must not toast it as well.
    expect(useGameStore.getState().pendingLevelUps).toEqual([]);
    // Confetti at the beat the bar tops out.
    expect(celebrate).not.toHaveBeenCalled();
    await act(() => new Promise((resolve) => { setTimeout(resolve, 1700); }));
    expect(celebrate).toHaveBeenCalledTimes(1);
  });

  it('names a Battle Pass tier the battle opened', async () => {
    seed({ level: 1, xp: 0, seasonXP: 90 }); // tier 2 opens at 100; a loss pays 20
    await renderBoard({ onBackToMenu: () => {} });
    const panel = await concede();
    expect(panel.querySelector('[data-pass-tier]')?.textContent).toBe('Battle Pass tier 2 unlocked');
  });

  // The rewards are a bar tab now (BarTab.jsx). Its rows are the battle's own
  // account of itself, copied when the game ended, and Chuck's bill is the
  // store's all-time damage, which recordBattleResult has already added this
  // game's to by the time the panel draws.
  it('lets a Quickie swing the turn it arrives, and the slip counts the play', async () => {
    useGameStore.setState({ currentDeck: [96, 96, 96, 96, 96, 96], firstFightSeen: true });
    await renderBoard({ onBackToMenu: () => {} });
    await act(() => new Promise((resolve) => { setTimeout(resolve, 700); }));
    const play = container.querySelector('[aria-label="Play Quickie Quinn"]');
    expect(play).not.toBeNull();
    await act(async () => { play.click(); });
    const swing = container.querySelector('[aria-label="Select Quickie Quinn to attack"]');
    expect(swing).not.toBeNull();
    await act(async () => { swing.click(); });
    const preview = container.querySelector('[data-strike-preview]');
    expect(preview?.textContent).toMatch(/Pick a victim/);
    expect(preview?.textContent).toMatch(/dmg|creatures only/);
    expect(container.querySelector('[data-turn-slip]')?.textContent).toMatch(/played 1/);
  });

  it('prints what the swing will do on the target, and says it in the name', async () => {
    fixedCrew.cards = [{
      id: 201, name: 'Loan-Shark Larry', attack: 2, defense: 1, type: 'action', cost: 2, ability: 'taunt', rarity: 'common',
    }];
    useGameStore.setState({ currentDeck: [96, 96, 96, 96, 96, 96], firstFightSeen: true });
    try {
      await renderBoard({ onBackToMenu: () => {} });
      await act(() => new Promise((resolve) => { setTimeout(resolve, 700); }));
      const play = container.querySelector('[aria-label="Play Quickie Quinn"]');
      expect(play).not.toBeNull();
      await act(async () => { play.click(); });
      const swing = container.querySelector('[aria-label="Select Quickie Quinn to attack"]');
      expect(swing).not.toBeNull();
      await act(async () => { swing.click(); });
      const mark = container.querySelector('[data-strike-outcome="kill"]');
      expect(mark?.textContent).toBe('Kills');
      const target = mark?.closest('[role="button"]');
      expect(target?.getAttribute('aria-label')).toBe('Attack Loan-Shark Larry for 1. Ruins them.');
      expect(container.querySelector('[data-strike-preview]')?.textContent).toMatch(/ruins Larry/);
    } finally {
      fixedCrew.cards = null;
    }
  });

  const holly = (over = {}) => ({
    id: 'ma-1', name: 'Heels-in-Hand Holly', attack: 2, defense: 2, type: 'action',
    cost: 2, ability: 'stealth', rarity: 'common', instanceId: 'holly', ...over,
  });
  const aimQuickie = async () => {
    await act(() => new Promise((resolve) => { setTimeout(resolve, 700); }));
    const play = container.querySelector('[aria-label="Play Quickie Quinn"]');
    expect(play).not.toBeNull();
    await act(async () => { play.click(); });
    const swing = container.querySelector('[aria-label="Select Quickie Quinn to attack"]');
    expect(swing).not.toBeNull();
    await act(async () => { swing.click(); });
  };

  it('badges a revealed Heels-in-Hand Holly, and keeps the badge across a re-render', async () => {
    fixedCrew.cards = [holly()];
    useGameStore.setState({ currentDeck: [96, 96, 96, 96, 96, 96], firstFightSeen: true });
    try {
      await renderBoard({ onBackToMenu: () => {} });
      await aimQuickie();
      const mark = container.querySelector('[data-strike-outcome]');
      expect(mark?.textContent).toBe('−1');
      const target = mark?.closest('[role="button"]');
      expect(target?.getAttribute('aria-label')).toBe('Attack Heels-in-Hand Holly for 1. 1 HP left.');
      expect(target?.getAttribute('aria-label')).not.toBe('Attack Heels-in-Hand Holly');
      await act(async () => { useGameStore.setState({ coins: useGameStore.getState().coins + 1 }); });
      expect(container.querySelector('[data-strike-outcome]')?.textContent).toBe('−1');
    } finally {
      fixedCrew.cards = null;
    }
  });

  it('does not leave a stealthed Holly as a bare Attack label with no outcome', async () => {
    fixedCrew.cards = [holly({ stealthActive: true })];
    useGameStore.setState({ currentDeck: [96, 96, 96, 96, 96, 96], firstFightSeen: true });
    try {
      await renderBoard({ onBackToMenu: () => {} });
      await aimQuickie();
      expect(container.querySelector('[data-strike-outcome]')).toBeNull();
      const button = container.querySelector('[aria-label*="Heels-in-Hand Holly"]');
      expect(button).not.toBeNull();
      expect(button.getAttribute('aria-label')).toBe(
        'Can\u2019t see it, can\u2019t hit it. Heels-in-Hand Holly is in stealth this turn. Try again once it shows itself.',
      );
      expect(button.getAttribute('aria-label')).not.toBe('Attack Heels-in-Hand Holly');
    } finally {
      fixedCrew.cards = null;
    }
  });

  it('puts the face swing\'s damage on an element aria-describedby can reach', async () => {
    fixedCrew.cards = [{
      id: 'ma-8', name: 'Read Receipt', attack: 0, defense: 0, type: 'trap', cost: 2,
      effect: 'damage', amount: 3, rarity: 'common', instanceId: 'trap',
    }];
    useGameStore.setState({ currentDeck: [4, 4, 4, 4, 4, 4], firstFightSeen: true });
    try {
      await renderBoard({ onBackToMenu: () => {} });
      await act(() => new Promise((resolve) => { setTimeout(resolve, 700); }));
      await act(async () => container.querySelector('[aria-label="Play Bar-Fight Barry"]').click());
      await act(async () => button('End Turn').click());
      let swing = null;
      for (let waited = 0; waited < 8000 && !swing; waited += 100) {
        await act(() => new Promise((resolve) => { setTimeout(resolve, 100); }));
        swing = container.querySelector('[aria-label="Select Bar-Fight Barry to attack"]');
      }
      expect(swing).not.toBeNull();
      await act(async () => { swing.click(); });
      const face = container.querySelector('[data-face-attack]');
      expect(face).not.toBeNull();
      const id = face.getAttribute('aria-describedby');
      expect(id).toBe('battle-face-attack-desc');
      const described = container.querySelectorAll(`[id="${id}"]`);
      expect(described).toHaveLength(1);
      expect(described[0].textContent).toBe('Read Receipt bites back for 3.');
      expect(face.contains(described[0])).toBe(true);
    } finally {
      fixedCrew.cards = null;
    }
  });

  it('prints the Tab with this battle\'s figures and Chuck\'s running bill', async () => {
    useGameStore.setState({ currentDeck: [4, 4, 4, 4, 4, 4], totalDamageDealt: 4800 });
    await renderBoard({ onBackToMenu: () => {} });
    await act(() => new Promise((resolve) => { setTimeout(resolve, 700); })); // the draw phase
    await act(async () => container.querySelector('[aria-label="Play Bar-Fight Barry"]').click());
    const panel = await concede();
    const tab = panel.querySelector('[data-bar-tab]');
    expect(tab).not.toBeNull();
    const row = (label) => [...tab.querySelectorAll('dl > div')]
      .find((el) => el.querySelector('dt').textContent === label)?.querySelector('dd').textContent.trim();
    expect(row('Cards played')).toBe('1');
    expect(row('Damage dealt')).toBe('0');
    expect(row('Damage taken')).toBe('0');
    expect(row("CHUCK'S TAB")).toContain('4,800 damage, still open');
    // The header the e2e finds the rewards by, still visible text.
    expect([...tab.querySelectorAll('div')].some((el) => el.textContent === 'Battle Rewards')).toBe(true);
  });

  it('does not carry one game\'s figures into the next', async () => {
    useGameStore.setState({ currentDeck: [4, 4, 4, 4, 4, 4] });
    await renderBoard({ onBackToMenu: () => {} });
    await act(() => new Promise((resolve) => { setTimeout(resolve, 700); }));
    await act(async () => container.querySelector('[aria-label="Play Bar-Fight Barry"]').click());
    let panel = await concede();
    const cardsPlayed = () => [...panel.querySelectorAll('dl > div')]
      .find((el) => el.querySelector('dt').textContent === 'Cards played').querySelector('dd').textContent.trim();
    expect(cardsPlayed()).toBe('1');
    await act(async () => button('Play Again').click());
    await keepHand();
    panel = await concede();
    expect(cardsPlayed()).toBe('0');
  });

  // Picked once when the game ends, and kept: the panel re-renders (the store
  // changes under it, the count-up ticks), and a pick made while rendering
  // would change under the player's eyes. Play Again picks again, and never
  // the line it has just shown.
  describe('what it says', () => {
    let panel;
    const said = () => ({
      title: panel.querySelector('h2').textContent,
      subline: panel.querySelector('h2 + p').textContent,
      footer: panel.querySelector('[data-bar-tab] p:last-of-type').textContent,
    });

    it('is picked from the tables, once, and kept while the panel re-renders', async () => {
      // A source of randomness that never gives the same answer twice running
      // (0.37 apart: a different line of any list each time it is asked), so
      // a pick made again while rendering shows as different words.
      let asked = 0;
      vi.spyOn(Math, 'random').mockImplementation(() => ((asked += 1) * 0.37) % 1);
      await renderBoard({ onBackToMenu: () => {} });
      panel = await concede();
      const first = said();
      expect(RESULT_TITLES.loss).toContain(first.title);
      expect(RESULT_SUBLINES.loss).toContain(first.subline);
      expect(RECEIPT_FOOTERS).toContain(first.footer);

      // The panel re-renders as the store moves under it: the same words each time.
      for (let i = 0; i < 4; i += 1) {
        await act(async () => { useGameStore.setState({ coins: useGameStore.getState().coins + 1 }); });
        await act(() => new Promise((resolve) => { setTimeout(resolve, 50); }));
        expect(said(), `after re-render ${i + 1}`).toEqual(first);
      }
    });

    // Play Again picks again, and never the line it has just shown. With the
    // dice pinned to the first of whatever is left, a board that forgot the
    // last game would answer with the same line every time.
    it('is picked anew, and never the same twice running, across games', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0);
      await renderBoard({ onBackToMenu: () => {} });
      panel = await concede();
      let last = said();
      for (let game = 2; game <= 4; game += 1) {
        await act(async () => button('Play Again').click());
    await keepHand();
        panel = await concede();
        const next = said();
        expect(next.subline, `game ${game}'s line`).not.toBe(last.subline);
        expect(next.footer, `game ${game}'s footer`).not.toBe(last.footer);
        last = next;
      }
    });
  });
});

// The first time either side is down to LAST_CALL_HP the house lights come up,
// once a game, for whoever gets there first. Chuck has to be countable for
// that, so his crew here is one bruiser and nothing else: once he is out of
// summoning sickness he hits the player's face for his attack each round, and
// the player (who does nothing) goes down a round at a time: with an attack of
// 5, 30, 30, 25, 20, 15, 10, 5 and out. The timers are faked so a round is
// instant; the board is the real one, under StrictMode, with the real store.
describe('GameBoard last call', { timeout: 60_000 }, () => {
  // Chuck's whole crew for the next deal: one hitter with this attack.
  const facing = (attack) => {
    fixedCrew.cards = [{
      id: 999, name: 'Test Bruiser', attack, defense: 9, type: 'action', cost: 1,
      ability: 'none', rarity: 'common', instanceId: 'o-999-0',
    }, {
      // Too expensive to play, so it stays in the deck. Two of them: one may
      // be the opener, and the other still keeps the deck from running dry
      // and killing him with fatigue before the scripted hits land.
      id: 997, name: 'Test Spare', attack: 0, defense: 1, type: 'action', cost: 99,
      ability: 'none', rarity: 'common', instanceId: 'o-997-0',
    }, {
      id: 996, name: 'Test Spare', attack: 0, defense: 1, type: 'action', cost: 99,
      ability: 'none', rarity: 'common', instanceId: 'o-996-0',
    }];
  };

  const board = () => container.querySelector('.game-surface');
  const lit = () => board().hasAttribute('data-last-call');
  const logLines = () => [...container.querySelectorAll('[role="log"] > div')].map((e) => e.textContent);
  const lastCallLines = () => logLines().filter((line) => line.startsWith('Last call.'));
  const bannerKind = () => container.querySelector('[data-banner]')?.getAttribute('data-banner') ?? null;
  const health = () => Number(container.querySelector('[aria-label^="Your health"]').getAttribute('aria-label').match(/: (\d+) of/)[1]);

  const advance = (ms) => act(async () => { vi.advanceTimersByTime(ms); });
  // Steps the faked clock in small bites, so React renders (and schedules the
  // next timer) between them as it would in a browser.
  const advanceUntil = async (done, limitMs = 12000) => {
    for (let waited = 0; !done() && waited < limitMs; waited += 100) await advance(100);
    expect(done(), 'the board never got there').toBeTruthy();
  };
  // Waits for the player's turn (a round may have been left mid-way through
  // Chuck's), then ends it.
  const endTurn = async () => {
    await advanceUntil(() => button('End Turn'));
    await act(async () => button('End Turn').click());
  };
  const defeated = () => container.querySelector('[role="dialog"][aria-label="Defeat"]');
  // Deals the game and waits out the draw phase, when End Turn appears.
  const startGame = async () => {
    await renderBoard({ onBackToMenu: () => {} });
    await advanceUntil(() => button('End Turn'));
  };
  // Rounds until the player's health reads `hp`, stopping the moment it does.
  const playUntilHealth = async (hp) => {
    for (let round = 0; round < 20 && health() > hp; round += 1) {
      await endTurn();
      await advanceUntil(() => health() <= hp || (button('End Turn') && health() > hp));
    }
    expect(health()).toBe(hp);
  };

  beforeEach(() => {
    fixedCrew.opponentHp = null;
    useGameStore.setState(useGameStore.getInitialState(), true);
    // A long deck, so the scripted face-hits land on their own. An empty deck
    // would add fatigue and skip the exact HP this is measuring.
    useGameStore.setState({ currentDeck: Array.from({ length: 30 }, () => 4) });
    facing(LAST_CALL_HP);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
    fixedCrew.cards = null;
  });

  it('comes up at exactly LAST_CALL_HP: the room, the log, the banner and Chuck', async () => {
    await startGame();
    expect(container.querySelector('.house-lights'), 'the lights are in the room from the start').not.toBeNull();
    expect(container.querySelector('.felt-table .felt-lamp'), 'and the lamp over the felt').not.toBeNull();

    // Above the line, nothing: at 10 (one hit away) the room is still dark.
    await playUntilHealth(LAST_CALL_HP * 2);
    expect(lit()).toBe(false);
    expect(lastCallLines()).toEqual([]);
    expect(bannerKind()).not.toBe('last-call');

    await playUntilHealth(LAST_CALL_HP);
    expect(lit()).toBe(true);
    expect(lastCallLines()).toEqual([lastCallLog('player', LAST_CALL_HP)]);
    expect(bannerKind()).toBe('last-call');
    expect(container.querySelector('[data-banner="last-call"]').textContent).toBe('Last call');
    // Chuck says a line from his lastCall pool, after the log has said it and
    // after the banner has gone (it sits where his bubble does).
    await advance(1400);
    const lines = logLines();
    const said = lines.find((line) => QUIPS.lastCall.some((q) => line === `🧸 Chuck: "${q}"`));
    expect(said, `Chuck's line is from the lastCall pool: ${lines.join(' | ')}`).toBeTruthy();
    expect(lines.indexOf(said)).toBeGreaterThan(lines.indexOf(lastCallLog('player', LAST_CALL_HP)));
    // Everything drawn is for the eye alone: the log is the record.
    expect(container.querySelector('.house-lights').getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('[data-banner]').closest('[aria-hidden="true"]')).not.toBeNull();
  });

  // The wave that takes the player to 5 is followed half a second later by
  // "Your turn", which used to be alone on the felt. Last call keeps it for
  // its 1.3 s and the turn's banner follows, whole.
  it('keeps its banner for its full time, and the next turn\'s banner follows it', async () => {
    await startGame();
    await playUntilHealth(LAST_CALL_HP);
    expect(bannerKind()).toBe('last-call');
    await advance(700); // the turn has changed hands (500 ms after the wave)
    expect(container.querySelector('[data-banner="last-call"]'), 'Your turn must not cut it short').not.toBeNull();
    await advance(700); // past last call's 1.3 s
    expect(bannerKind()).toBe('turn');
    // The banner's words are one of the House's (picked once per banner).
    expect(BOARD_LINES.bannerPlayer).toContain(container.querySelector('[data-banner="turn"]').textContent);
    await advance(1500);
    expect(bannerKind()).toBeNull();
  });

  // Two whole games on a stepped clock: about five seconds of real work on a
  // quiet machine, so it carries a budget of its own rather than the default.
  it('fires once a game however the health goes on, and again in the next game after Play Again', async () => {
    // 2 a round: the player is in range at 4, and again at 2, and the second
    // visit to the range must not call it a second time. A long deck and a
    // seen lesson, so fatigue and the first-fight coach stay out of the clock.
    useGameStore.setState({
      currentDeck: Array.from({ length: 40 }, () => 4),
      firstFightSeen: true,
    });
    facing(2);
    await startGame();
    const seen = [];
    const watcher = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node.textContent?.startsWith('Last call.')) seen.push(node.textContent);
        }
      }
    });
    watcher.observe(container.querySelector('[role="log"]'), { childList: true, subtree: true });

    await playUntilHealth(LAST_CALL_HP + 1);
    expect(seen).toHaveLength(0);
    await playUntilHealth(LAST_CALL_HP - 1);
    expect(seen).toEqual([lastCallLog('player', LAST_CALL_HP - 1)]);
    await playUntilHealth(LAST_CALL_HP - 3);
    expect(seen, 'in range again, but it is the same game').toHaveLength(1);
    // On to the end: down to 0, game over. No second call for the same game.
    await playUntilHealth(0);
    await advanceUntil(defeated);
    expect(seen).toHaveLength(1);
    // The lights stay up under the result panel.
    expect(lit()).toBe(true);

    // Play Again is a new night: the room goes dark, and the next game's
    // last call lights it again.
    facing(LAST_CALL_HP);
    await act(async () => button('Play Again').click());
    await keepHand();
    await advanceUntil(() => button('End Turn'));
    expect(lit()).toBe(false);
    expect(health()).toBe(30);
    expect(lastCallLines()).toEqual([]);
    await playUntilHealth(LAST_CALL_HP);
    expect(lit()).toBe(true);
    expect(seen).toHaveLength(2);
    watcher.disconnect();
  });

  // Chuck's side of it: he starts on 6 behind one pushover, and the player's
  // first swing tramples him into the range. The log names Chuck, the room
  // lights, and he bluffs from his own pool rather than gloating. The swing
  // is made the instant the player's turn opens, while its "Your turn" banner
  // is still up, so last call has to wait for that banner and not sit on it.
  it('also fires when Chuck is the one down, waits for a turn banner that is up, and he bluffs', async () => {
    fixedCrew.cards = [{
      id: 998, name: 'Test Pushover', attack: 0, defense: 1, type: 'action', cost: 1,
      ability: 'none', rarity: 'common', instanceId: 'o-998-0',
    }, {
      id: 997, name: 'Test Spare', attack: 0, defense: 1, type: 'action', cost: 99,
      ability: 'none', rarity: 'common', instanceId: 'o-997-0',
    }, {
      id: 996, name: 'Test Spare', attack: 0, defense: 1, type: 'action', cost: 99,
      ability: 'none', rarity: 'common', instanceId: 'o-996-0',
    }];
    fixedCrew.opponentHp = 6;
    useGameStore.setState({ currentDeck: [4, 4, 4, 4, 4, 4] });
    await startGame();
    await act(async () => container.querySelector('[aria-label="Play Bar-Fight Barry"]').click());
    await act(async () => button('End Turn').click());
    await advanceUntil(() => !button('End Turn'));
    await advanceUntil(() => button('End Turn'));
    expect(bannerKind(), 'the swing lands inside "Your turn"').toBe('turn');
    await act(async () => container.querySelector('[aria-label="Select Bar-Fight Barry to attack"]').click());
    await act(async () => container.querySelector('[data-field="opponent"]').click());

    expect(lit()).toBe(true);
    const lines = lastCallLines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^Last call\. House lights up — Chuck's down to [1-5] HP\.$/);
    expect(bannerKind(), 'the turn banner is not cut short').toBe('turn');
    await advance(1400);
    expect(bannerKind(), 'last call follows it').toBe('last-call');
    await advance(1400); // he waits for the last-call banner to clear
    const said = logLines().find((line) => QUIPS.lastCallChuckDown.some((q) => line === `🧸 Chuck: "${q}"`));
    expect(said, 'Chuck bluffs from his own pool').toBeTruthy();
    // A bluff is never one of the gloats (see teddyTalk.test.js).
    for (const q of QUIPS.lastCall) expect(said, q).not.toBe(`🧸 Chuck: "${q}"`);
    fixedCrew.opponentHp = null;
  });

  it('does not fire for a side that is down to nothing: a concede is not a last call', async () => {
    await renderBoard({ onBackToMenu: () => {} });
    await act(async () => container.querySelector('button[title="Concede"]').click());
    await act(async () => button('Concede — counts as a loss').click());
    await advanceUntil(defeated);
    expect(lit()).toBe(false);
    expect(lastCallLines()).toEqual([]);
  });
});

// A win draws the same Tab as a loss: Chuck is left with one HP and one
// pushover of a creature, so the player's first swing kills it and tramples
// into his face for the win.
describe('GameBoard victory', () => {
  const advance = (ms) => act(async () => { vi.advanceTimersByTime(ms); });
  const advanceUntil = async (done) => {
    for (let waited = 0; !done() && waited < 8000; waited += 100) await advance(100);
    expect(done(), 'the board never got there').toBeTruthy();
  };

  beforeEach(() => {
    useGameStore.setState(useGameStore.getInitialState(), true);
    useGameStore.setState({ currentDeck: [4, 4, 4, 4, 4, 4], totalDamageDealt: 100 });
    fixedCrew.cards = [{
      id: 998, name: 'Test Pushover', attack: 0, defense: 1, type: 'action', cost: 1,
      ability: 'none', rarity: 'common', instanceId: 'o-998-0',
    }, {
      id: 997, name: 'Test Spare', attack: 0, defense: 1, type: 'action', cost: 99,
      ability: 'none', rarity: 'common', instanceId: 'o-997-1',
    }, {
      id: 996, name: 'Test Spare', attack: 0, defense: 1, type: 'action', cost: 99,
      ability: 'none', rarity: 'common', instanceId: 'o-996-1',
    }];
    fixedCrew.opponentHp = 1;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
    fixedCrew.cards = null;
    fixedCrew.opponentHp = null;
  });

  it('prints the Tab with Victory, the win lines and the battle\'s own figures', async () => {
    await renderBoard({ onBackToMenu: () => {} });
    await advanceUntil(() => button('End Turn'));
    await act(async () => container.querySelector('[aria-label="Play Bar-Fight Barry"]').click());
    await act(async () => button('End Turn').click());
    // Chuck's turn (his pushover is warming up and does nothing), then ours.
    await advanceUntil(() => !button('End Turn'));
    await advanceUntil(() => button('End Turn'));
    await act(async () => container.querySelector('[aria-label="Select Bar-Fight Barry to attack"]').click());
    await act(async () => container.querySelector('[data-field="opponent"]').click());
    await advanceUntil(() => container.querySelector('[role="dialog"][aria-label="Victory"]'));

    const panel = container.querySelector('[role="dialog"][aria-label="Victory"]');
    expect(panel.querySelector('[data-result-outcome]')?.textContent).toBe('You won');
    expect(RESULT_TITLES.win).toContain(panel.querySelector('h2').textContent);
    expect(RESULT_SUBLINES.win).toContain(panel.querySelector('h2 + p').textContent);
    const row = (label) => [...panel.querySelectorAll('dl > div')]
      .find((el) => el.querySelector('dt').textContent === label)?.querySelector('dd').textContent.trim();
    expect(row('Cards played')).toBe('1');
    expect(row('Damage dealt')).toBe('2');
    // The all-time damage already holds this battle's 2.
    expect(row("CHUCK'S TAB")).toContain('102 damage, still open');
    expect(RECEIPT_FOOTERS).toContain(panel.querySelector('[data-bar-tab] p:last-of-type').textContent);
  });

  // Every return to the tab re-reads the save, and another tab may have moved
  // the difficulty switch meanwhile. The Hard achievements count the fight that
  // was dealt, not what the switch says when it ends.
  it.each([
    ['easy', 'hard', 0],
    ['hard', 'easy', 1],
  ])('counts a win dealt on %s as that, with the switch on %s by the end', async (dealt, later, hard) => {
    useGameStore.setState({ difficulty: dealt });
    await renderBoard({ onBackToMenu: () => {} });
    await advanceUntil(() => button('End Turn'));
    await act(async () => container.querySelector('[aria-label="Play Bar-Fight Barry"]').click());
    await act(async () => button('End Turn').click());
    await advanceUntil(() => !button('End Turn'));
    await advanceUntil(() => button('End Turn'));
    await act(async () => { useGameStore.setState({ difficulty: later }); });
    await act(async () => container.querySelector('[aria-label="Select Bar-Fight Barry to attack"]').click());
    await act(async () => container.querySelector('[data-field="opponent"]').click());
    await advanceUntil(() => container.querySelector('[role="dialog"][aria-label="Victory"]'));

    expect(useGameStore.getState().totalWins).toBe(1);
    expect(useGameStore.getState().feats.hard).toBe(hard);
    expect(useGameStore.getState().completedAchievements.includes('hard_1')).toBe(hard === 1);
  });

  it('a ladder win is attested and does not pay the till', async () => {
    const onSettled = vi.fn();
    const before = useGameStore.getState();
    await renderBoard({
      onBackToMenu: () => {},
      brawl: {
        matchId: 'match-1',
        rivalName: 'Ada',
        label: 'Saved deck',
        cards: fixedCrew.cards,
        faceHp: 1,
        onSettled,
      },
    });
    expect(container.querySelector('h1').textContent).toBe('Battle against Ada');
    await advanceUntil(() => button('End Turn'));
    await act(async () => container.querySelector('[aria-label="Play Bar-Fight Barry"]').click());
    await act(async () => button('End Turn').click());
    await advanceUntil(() => !button('End Turn'));
    await advanceUntil(() => button('End Turn'));
    await act(async () => container.querySelector('[aria-label="Select Bar-Fight Barry to attack"]').click());
    await act(async () => container.querySelector('[data-field="opponent"]').click());
    await advanceUntil(() => container.querySelector('[role="dialog"][aria-label="Victory"]'));

    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled).toHaveBeenCalledWith(true);
    expect(useGameStore.getState().totalWins).toBe(before.totalWins);
    expect(useGameStore.getState().coins).toBe(before.coins);
    expect(useGameStore.getState().xp).toBe(before.xp);
    expect(button('Play Again')).toBeUndefined();
    expect(container.textContent).toContain('The ladder takes the finish. The till keeps its hands to itself.');
    expect(container.textContent).toContain('Ada');
  });
});

// Between midnight and five in the morning, by the player's own clock, Chuck
// opens with his late line. The hour is read once, at the deal.
describe('GameBoard opening line', () => {
  const opener = () => {
    const line = [...container.querySelectorAll('[role="log"] > div')]
      .map((e) => e.textContent).find((text) => text.startsWith('🧸 Chuck: "'));
    return line?.slice('🧸 Chuck: "'.length, -1) ?? null;
  };

  beforeEach(() => {
    useGameStore.setState(useGameStore.getInitialState(), true);
    vi.useFakeTimers({ toFake: ['Date'] });
  });
  afterEach(() => vi.useRealTimers());

  it('is a late line at 2:30 in the morning', async () => {
    vi.setSystemTime(new Date(2027, 0, 15, 2, 30));
    await renderBoard({ onBackToMenu: () => {} });
    expect(QUIPS.gameStartLate).toContain(opener());
  });

  it('is the usual line in the afternoon, and at five sharp', async () => {
    vi.setSystemTime(new Date(2027, 0, 15, 14, 0));
    await renderBoard({ onBackToMenu: () => {} });
    expect(QUIPS.gameStart).toContain(opener());
    await act(async () => root.unmount());
    root = createRoot(container);
    vi.setSystemTime(new Date(2027, 0, 15, 5, 0));
    await renderBoard({ onBackToMenu: () => {} });
    expect(QUIPS.gameStart).toContain(opener());
  });
});

describe("Chuck's round on the chip", () => {
  const advance = (ms) => act(async () => { vi.advanceTimersByTime(ms); });
  const advanceUntil = async (done, limitMs = 8000) => {
    for (let waited = 0; !done() && waited < limitMs; waited += 100) await advance(100);
    expect(done(), 'the board never got there').toBeTruthy();
  };

  beforeEach(() => {
    fixedCrew.cards = [
      { id: 999, name: 'Test Bruiser', attack: 1, defense: 9, type: 'action', cost: 99, ability: 'none', rarity: 'common' },
      { id: 997, name: 'Test Spare', attack: 0, defense: 1, type: 'action', cost: 99, ability: 'none', rarity: 'common' },
      { id: 996, name: 'Test Spare', attack: 0, defense: 1, type: 'action', cost: 99, ability: 'none', rarity: 'common' },
    ];
    useGameStore.setState({ currentDeck: [4, 4, 4, 4, 4, 4], firstFightSeen: true, difficulty: 'easy' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
    fixedCrew.cards = null;
  });

  it('moves the prompt onto the bear the keys land on', async () => {
    fixedCrew.cards = [
      { id: 301, name: 'Repo Ted', attack: 2, defense: 3, type: 'action', cost: 1, ability: 'none', rarity: 'common', instanceId: 'o-301' },
      { id: 302, name: 'Whiskey Whiskers', attack: 1, defense: 1, type: 'action', cost: 1, ability: 'none', rarity: 'common', instanceId: 'o-302' },
      { id: 303, name: 'Test Spare', attack: 0, defense: 1, type: 'action', cost: 99, ability: 'none', rarity: 'common', instanceId: 'o-303' },
    ];
    useGameStore.setState({ currentDeck: [4, 4, 4, 4, 4, 4], firstFightSeen: true, difficulty: 'easy' });
    await renderBoard({ onBackToMenu: () => {} });
    await advanceUntil(() => button('End Turn'));
    await act(async () => container.querySelector('[aria-label="Play Bar-Fight Barry"]').click());
    await act(async () => button('End Turn').click());
    await advanceUntil(() => !button('End Turn'));
    await advanceUntil(() => button('End Turn'));
    await act(async () => container.querySelector('[aria-label="Select Bar-Fight Barry to attack"]').click());
    const marks = [...container.querySelectorAll('[data-strike-outcome]')];
    expect(marks).toHaveLength(2);
    const preview = () => container.querySelector('[data-strike-preview]')?.textContent;
    const buttons = marks.map((mark) => mark.closest('[role="button"]'));
    const tail = (label) => (label.match(/Attack (.+?) for/)?.[1] || '').split(' ').pop();
    const tails = buttons.map((el) => tail(el.getAttribute('aria-label')));
    expect(tails.every(Boolean)).toBe(true);
    await act(async () => { buttons[0].focus(); });
    const onFirst = preview();
    await act(async () => { buttons[1].focus(); });
    expect(preview()).not.toBe(onFirst);
    // Which two of the three bears are still hittable depends on the deal.
    // The prompt has to name two different ones as focus moves between them.
    const both = `${onFirst} ${preview()}`;
    expect(both).toMatch(new RegExp(tails[0]));
    expect(both).toMatch(new RegExp(tails[1]));
  });

  it('reads a quiet stool back when the turn returns, in the chip and the log', async () => {
    await renderBoard({ onBackToMenu: () => {} });
    await advanceUntil(() => button('End Turn'));
    await act(async () => button('End Turn').click());
    await advanceUntil(() => !button('End Turn'));
    await advanceUntil(() => button('End Turn'));
    expect(container.querySelector('[data-turn-slip]')?.textContent).toBe("Chuck's round: passed the bottle.");
    const log = [...container.querySelectorAll('[role="log"] > div')].map((e) => e.textContent);
    expect(log).toContain("Chuck's round: passed the bottle.");
  });
});

// After an ordinary fight the panel names the nearest reward one more fight
// earns (src/lib/oneMore.js), picked once as the store books the fight. The
// clock is pinned to a day whose rotation shows "Win Or Walk Of Shame" (d4),
// with one fight sat and everything else claimed, so the concede leaves it one
// fight away.
describe('GameBoard one more', () => {
  const d4 = DAILY_POOL.find((c) => c.id === 'd4');
  const day = [...Array(400).keys()].map((i) => new Date(2027, 0, 1 + i, 12))
    .find((d) => getDailyChallenges(d).includes(d4));
  const everyOther = [...DAILY_POOL, ...WEEKLY_POOL].map((c) => c.id)
    .filter((id) => id !== d4.id)
    .concat([ALL_CLEAR_BONUS.daily.key, ALL_CLEAR_BONUS.weekly.key]);
  const nearLine = ONE_MORE.near({
    left: 1, unit: 'fight', name: d4.name, reward: rewardWords(d4.reward.type, d4.reward.amount),
  });
  const concede = async () => {
    await act(async () => container.querySelector('button[title="Concede"]').click());
    await act(async () => button('Concede — counts as a loss').click());
    return container.querySelector('[role="dialog"][aria-label="Defeat"]');
  };

  beforeEach(() => {
    expect(day, 'no day in range shows d4').toBeTruthy();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(day);
    // The test env has no payment provider; say so rather than inherit one.
    vi.stubEnv('VITE_PAYMENT_PROVIDER', '');
    useGameStore.setState(useGameStore.getInitialState(), true);
    useGameStore.setState({
      todayBattles: d4.target - 2,
      dailyStatsDate: day.toDateString(),
      weeklyStatsDate: weekKeyOf(day),
      claimedChallenges: everyOther,
      gems: 10,
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('names the nearest reward once, in words only, and Play Again keeps the focus', async () => {
    await renderBoard({ onBackToMenu: () => {}, onOpenShop: () => {} });
    const panel = await concede();
    const line = panel.querySelector('[data-one-more]');
    expect(line?.textContent).toBe(nearLine);
    expect(line.getAttribute('data-one-more')).toBe('near');
    expect(line.querySelector('button, a, [tabindex]')).toBeNull();
    expect(button('Play Again').hasAttribute('data-autofocus')).toBe(true);

    // Picked once: the store moving under the panel does not change it.
    await act(async () => { useGameStore.setState({ todayBattles: 9 }); });
    expect(panel.querySelector('[data-one-more]').textContent).toBe(nearLine);
  });

  // The one-more line is judged by whether players take the next fight with
  // it up: Play Again is counted with that, and nothing about the line's text.
  it('counts the result panel once and Play Again, each with whether a one-more line was up', async () => {
    trackProduct.mockClear();
    await renderBoard({ onBackToMenu: () => {}, onOpenShop: () => {} });
    await concede();
    expect(trackProduct.mock.calls.filter(([name]) => name === 'result_shown')).toEqual([
      ['result_shown', { nudged: true, practice: false }],
    ]);
    await act(async () => button('Play Again').click());
    expect(trackProduct).toHaveBeenCalledWith('play_again', { nudged: true, practice: false });
  });

  // The closed gem till's Buy Gems tab lists where free gems still are, so the
  // nudge stays, says the till is not open, and goes to that tab.
  it('keeps the low-gems nudge while the gem till is closed, without promising an open till', async () => {
    const onOpenShop = vi.fn();
    await renderBoard({ onBackToMenu: () => {}, onOpenShop });
    const panel = await concede();
    expect(panel.querySelector('[data-one-more]')?.textContent).toBe(nearLine);
    const nudge = panel.querySelector('[data-shop-nudge]');
    expect(nudge?.getAttribute('data-shop-nudge')).toBe('gems');
    expect(nudge.textContent).toBe(RESULT_NUDGE.gemsClosed);
    expect(panel.textContent).not.toContain(RESULT_NUDGE.gemsOpen);
    await act(async () => button('Visit Shop').click());
    expect(onOpenShop).toHaveBeenCalledTimes(1);
    expect(onOpenShop).toHaveBeenCalledWith('gems');
  });

  it('says the Shop is open all night once a till is open', async () => {
    vi.stubEnv('VITE_PAYMENT_PROVIDER', 'ccbill');
    await renderBoard({ onBackToMenu: () => {}, onOpenShop: () => {} });
    const panel = await concede();
    expect(panel.querySelector('[data-shop-nudge]')?.textContent).toBe(RESULT_NUDGE.gemsOpen);
  });

  it('lets the out-of-packs nudge give way to the line, and brings it back without one', async () => {
    useGameStore.setState({ cardPacks: 0, gems: 100 });
    const onOpenShop = vi.fn();
    await renderBoard({ onBackToMenu: () => {}, onOpenShop });
    let panel = await concede();
    expect(panel.querySelector('[data-one-more]')?.textContent).toBe(nearLine);
    expect(panel.querySelector('[data-shop-nudge]')).toBeNull();

    // Nothing left to name next time: Play Again clears the line, and the
    // nudge is back.
    useGameStore.setState({ claimedChallenges: [...everyOther, d4.id] });
    await act(async () => button('Play Again').click());
    expect(container.querySelector('[data-one-more]')).toBeNull();
    await keepHand();
    panel = await concede();
    expect(panel.querySelector('[data-one-more]')).toBeNull();
    expect(panel.querySelector('[data-shop-nudge]')?.textContent).toBe(RESULT_NUDGE.packs);
    await act(async () => button('Visit Shop').click());
    expect(onOpenShop).toHaveBeenCalledWith('packs');
  });

  it.each([['premiumPacks'], ['legendaryPacks']])('never says out of packs to a player holding %s', async (kind) => {
    // Nothing for the line to name, no coin packs, gems to spare: only the
    // unopened Premium or Legendary pack stands between this and the nudge.
    const everyChallenge = [...DAILY_POOL, ...WEEKLY_POOL].map((c) => c.id);
    useGameStore.setState({
      cardPacks: 0, premiumPacks: 0, legendaryPacks: 0, [kind]: 1, gems: 100, claimedChallenges: everyChallenge,
    });
    await renderBoard({ onBackToMenu: () => {}, onOpenShop: () => {} });
    const panel = await concede();
    expect(panel.querySelector('[data-one-more]')).toBeNull();
    expect(panel.querySelector('[data-shop-nudge]')).toBeNull();
    expect(panel.textContent).not.toContain(RESULT_NUDGE.packs);
  });

  it('names nothing after a practice hand or a Nightly', async () => {
    await renderBoard({ practice: true, onBackToMenu: () => {} });
    let panel = await concede();
    expect(panel).not.toBeNull();
    expect(panel.querySelector('[data-one-more]')).toBeNull();

    await act(async () => root.unmount());
    root = createRoot(container);
    useGameStore.setState({ todayBattles: d4.target - 2, claimedChallenges: everyOther });
    await renderBoard({
      onBackToMenu: () => {},
      daily: {
        key: '2027-01-01',
        modifier: MODIFIERS.find((mod) => mod.id === 'open-bar'),
        crewName: 'The Door Staff',
        deck: ALL_CARDS.filter((card) => card.type === 'action').slice(0, 4),
      },
    });
    panel = await concede();
    expect(panel).not.toBeNull();
    expect(useGameStore.getState().todayBattles).toBe(d4.target - 1);
    expect(panel.querySelector('[data-one-more]')).toBeNull();
  });
});

// A practice hand is a guest's, dealt before an account exists. App draws
// its board only while there is no session, so a session that arrives under
// the hand (the guest confirms their address in another tab, and auth tells
// every tab) takes the board away. The guest did not walk away: nothing is
// booked. A guest who does walk away books what a walk-away books, on this
// device. And nothing a practice hand does reaches an account's row on the
// server, whatever session there is by then.
describe('GameBoard practice hand', () => {
  // App's part, as far as the board can tell: the hand while there is no
  // session and the guest has not left it.
  function Guest({ session }) {
    const [practicing, setPracticing] = useState(true);
    if (session) return <p>Signed in</p>;
    if (!practicing) return <p>Sign in</p>;
    return <GameBoard practice onBackToMenu={() => setPracticing(false)} />;
  }
  const deal = async () => {
    await act(async () => { root.render(<Guest session={null} />); });
    await keepHand();
  };
  const record = () => {
    const { totalBattles, totalLosses, currentWinStreak, coins, xp } = useGameStore.getState();
    return { totalBattles, totalLosses, currentWinStreak, coins, xp };
  };

  beforeEach(() => {
    useGameStore.setState(useGameStore.getInitialState(), true);
    useGameStore.setState({ difficulty: 'easy', firstFightSeen: true, currentWinStreak: 2 });
  });

  it('ends with nothing booked when a session arrives mid-hand', async () => {
    await deal();
    const before = record();
    await act(async () => { root.render(<Guest session={{ user: { id: 'new-account' } }} />); });
    expect(container.textContent).toBe('Signed in');
    expect(record()).toEqual(before);
    expect(serverSyncs).toEqual([]);
  });

  // The hand's way out goes back to the sign-in screen, and the question
  // before it says so: it said "You’ll go back to the menu.", and a guest
  // has no menu.
  it('says leaving goes back to the sign-in screen', async () => {
    await deal();
    await act(async () => button(PRACTICE.leave).click());
    const body = document.getElementById('leave-battle-body')?.textContent;
    expect(body).toBe(leaveBody({ leaving: true, practice: true, winStreak: 2 }).map((part) => part.text).join(''));
    expect(body).toContain('sign-in screen');
    expect(body).not.toContain('menu');
  });

  it.each([
    ['leaves through the board\'s way out', async () => {
      await act(async () => button(PRACTICE.leave).click());
      expect(leaveTitle()).toBe('Leave this battle?');
      await act(async () => button('Concede — counts as a loss').click());
      expect(container.textContent).toBe('Sign in');
    }],
    ['closes the page', async () => {
      await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    }],
  ])('books a walk-away on this device when the guest %s, and sends the server nothing', async (_how, walkAway) => {
    await deal();
    const before = record();
    await walkAway();
    expect(record()).toMatchObject({
      totalBattles: before.totalBattles + 1, totalLosses: before.totalLosses + 1, currentWinStreak: 0,
    });
    expect(serverSyncs).toEqual([]);
  });

  it('sends the server nothing for a hand played to the end', async () => {
    await deal();
    await act(async () => container.querySelector('button[title="Concede"]').click());
    await act(async () => button('Concede — counts as a loss').click());
    expect(container.querySelector('[role="dialog"][aria-label="Defeat"]')).not.toBeNull();
    expect(useGameStore.getState().totalLosses).toBe(1);
    expect(serverSyncs).toEqual([]);
  });
});

// Chuck holds no hand: he plays off the top of his deck, and what he plays
// settles on the spot. A heal, a draw, a buff and On the Tab had no resolver
// for him, so each was laid on his table as a creature with no health: his heal
// never healed, and the card sat in one of his three seats with its rules text
// on it, a target nothing could clear. Specials are spent when they are played;
// only creatures and traps ever sit on his side.
//
// Engine 5 Normal scores the turn and leaves a special that cannot land in the
// deck: a heal into a full bar, a draw, On the Tab. These fights are dealt at
// Normal, so a card he holds is never announced and never takes a seat. The
// resolver itself is still on the board when the play does land: a hurt Chuck
// drinks the heal, and a special whose effect nothing recognises is spent.
describe("GameBoard Chuck's plain specials", { timeout: 60_000 }, () => {
  const advance = (ms) => act(async () => { vi.advanceTimersByTime(ms); });
  const advanceUntil = async (done, limitMs = 12000) => {
    for (let waited = 0; !done() && waited < limitMs; waited += 100) await advance(100);
    expect(done(), 'the board never got there').toBeTruthy();
  };
  const opponentSlots = () => [...container.querySelectorAll('[data-field="opponent"]')];
  // The announcer keeps the last eight entries, and a turn of Chuck's writes
  // more than that, so what he said is kept as it is added.
  let said = [];
  let listening = null;
  const listen = () => {
    said = [];
    listening = new MutationObserver((records) => {
      records.forEach((record) => record.addedNodes.forEach((node) => said.push(node.textContent)));
    });
    listening.observe(container.querySelector('[role="log"]'), { childList: true });
  };
  const chuckHealth = () => {
    const [, now, max] = container.querySelector('[aria-label^="Chuck health"], [aria-label^="Ada health"]')
      .getAttribute('aria-label').match(/(\d+) of (\d+)/);
    return { now: Number(now), max: Number(max) };
  };
  const card = (id) => ALL_CARDS.find((c) => c.id === id);
  // A creature Chuck can never afford, so what is on his table stays put.
  const wall = (n, over = {}) => ({
    id: 990 + n, name: 'Test Wall', attack: 0, defense: 3, type: 'action', cost: 99,
    ability: 'none', rarity: 'common', ...over,
  });
  const night = (deck, modifierId = 'open-bar') => ({
    key: '2026-12-01',
    modifier: MODIFIERS.find((mod) => mod.id === modifierId),
    crewName: 'The Door Staff',
    deck,
  });
  // The deal shuffles with Math.random, and the draws that follow it use real
  // ones. 0.9999 swaps nothing, so the deck is dealt in the order written, and
  // the mock is only held for the deal.
  const dealt = async (props) => {
    const roll = vi.spyOn(Math, 'random').mockReturnValue(0.9999);
    try {
      await renderBoard({ onBackToMenu: () => {}, ...props });
    } finally {
      roll.mockRestore();
    }
    listen();
  };
  const throughChucksTurn = async () => {
    await act(async () => button('End Turn').click());
    await advanceUntil(() => !button('End Turn'));
    await advanceUntil(() => button('End Turn'));
  };

  beforeEach(() => {
    useGameStore.setState(useGameStore.getInitialState(), true);
    useGameStore.setState({ difficulty: 'normal', firstFightSeen: true });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  });
  afterEach(() => {
    listening?.disconnect();
    vi.useRealTimers();
    fixedCrew.cards = null;
  });

  it('holds a heal into a full bar, and leaves his table as it was', async () => {
    await dealt({
      daily: night([wall(0, { name: 'Opener Wall' }), card(40), wall(1), wall(2), wall(3)]),
    });
    expect(opponentSlots()).toHaveLength(1);
    await advanceUntil(() => button('End Turn'));
    await throughChucksTurn();
    expect(opponentSlots()).toHaveLength(1);
    expect(opponentSlots()[0].textContent).toContain('Opener Wall');
    expect(opponentSlots().map((slot) => slot.textContent).join(' ')).not.toContain('Emergency Fluff Job');
    expect(said.join(' ')).not.toContain('Emergency Fluff Job');
  });

  it('puts back what a hurt Chuck is missing, and no more', async () => {
    // Cara's 3 attack kills the 1 HP opener the turn she arrives (Quickie) and
    // tramples the 2 over to his face. His heal is the card he plays in answer.
    fixedCrew.cards = [wall(0, { name: 'Pushover', defense: 1 }), card(40), wall(1), wall(2)];
    useGameStore.setState({ currentDeck: Array(6).fill('ma-4') });
    await dealt({});
    await advanceUntil(() => button('End Turn'));
    const full = chuckHealth();
    expect(full.now).toBe(full.max);
    await act(async () => container.querySelector('[aria-label="Play Cab-of-Shame Cara"]').click());
    await act(async () => container.querySelector('[aria-label="Select Cab-of-Shame Cara to attack"]').click());
    await act(async () => opponentSlots()[0].click());
    expect(chuckHealth().now).toBe(full.max - 2);
    await throughChucksTurn();
    expect(said).toContain('Emergency Fluff Job puts 2 back.');
    expect(chuckHealth().now).toBe(full.max);
    // The pushover's exit is a fade, and the heal never took a seat of its own.
    expect(opponentSlots().map((slot) => slot.textContent).join(' ')).not.toContain('Emergency Fluff Job');
  });

  it('opens on a creature when the shuffle puts a special on top', async () => {
    await dealt({
      daily: night([card(40), wall(0, { name: 'Opener Wall' }), wall(1), wall(2)]),
    });
    expect(opponentSlots()).toHaveLength(1);
    expect(opponentSlots()[0].textContent).toContain('Opener Wall');
    expect(opponentSlots()[0].textContent).not.toContain('Emergency Fluff Job');
  });

  it('opens on an empty table for a deck of nothing but specials, and holds them rather than seating one', async () => {
    await dealt({
      brawl: {
        matchId: 'match-1', rivalName: 'Ada', label: 'Saved deck', cards: [card(40), card(41), card(44)], faceHp: 30, onSettled: () => {},
      },
    });
    expect(opponentSlots()).toHaveLength(0);
    await advanceUntil(() => button('End Turn'));
    await throughChucksTurn();
    expect(opponentSlots()).toHaveLength(0);
    expect(said.join(' ')).not.toContain('Emergency Fluff Job');
    expect(said.join(' ')).not.toContain('Honey on the Rocks');
    expect(said.join(' ')).not.toContain('Profanity Pep Talk');
  });

  it('holds On the Tab, which would deal a handless Chuck no cards and run up no bill', async () => {
    await dealt({
      brawl: {
        matchId: 'match-1',
        rivalName: 'Ada',
        label: 'Saved deck',
        cards: [wall(0, { name: 'Opener Wall' }), card('ck-on-the-tab'), wall(1), wall(2)],
        faceHp: 30,
        onSettled: () => {},
      },
    });
    await advanceUntil(() => button('End Turn'));
    await throughChucksTurn();
    expect(said.join(' ')).not.toContain('On the Tab');
    expect(opponentSlots()).toHaveLength(1);
    expect(opponentSlots()[0].textContent).toContain('Opener Wall');
    // The bill used to come due at the start of his next turn: 2 HP for nothing.
    await throughChucksTurn();
    expect(chuckHealth()).toEqual({ now: 30, max: 30 });
    expect(said.join(' ')).not.toContain('pays the tab');
  });

  it('spends a special whose effect nothing resolves, rather than seating it among the creatures', async () => {
    const mystery = {
      id: 'zz-mystery', name: 'Mystery Round', type: 'special', effect: 'zap', amount: 1, cost: 1,
      attack: 0, defense: 0, rarity: 'common',
    };
    await dealt({ daily: night([wall(0, { name: 'Opener Wall' }), mystery, wall(1), wall(2)]) });
    await advanceUntil(() => button('End Turn'));
    await throughChucksTurn();
    expect(opponentSlots()).toHaveLength(1);
    expect(opponentSlots()[0].textContent).toContain('Opener Wall');
    expect(said).toContain('Mystery Round did nothing the bar recognises.');
  });
});

// The energy rail reads "left/maximum". The maximum read the plain curve and the
// house rule but not the night's opening bonus, so an Open Bar night, which
// deals 4 on turn 1, opened on "4/3" and told a screen reader "4 of 3 energy".
describe('GameBoard energy rail', () => {
  const night = (modifierId) => ({
    key: '2026-12-01',
    modifier: MODIFIERS.find((mod) => mod.id === modifierId),
    crewName: 'The Door Staff',
    deck: ALL_CARDS.filter((card) => card.type === 'action').slice(0, 6),
  });
  const heard = () => [...container.querySelectorAll('.sr-only')]
    .map((el) => el.textContent).find((text) => text.endsWith(' energy'));

  beforeEach(() => {
    useGameStore.setState(useGameStore.getInitialState(), true);
    useGameStore.setState({ difficulty: 'normal', firstFightSeen: true });
  });

  it('counts the night\'s opening bonus in the turn\'s maximum', async () => {
    await renderBoard({ onBackToMenu: () => {}, daily: night('open-bar') });
    await act(() => new Promise((resolve) => { setTimeout(resolve, 700); })); // the draw phase
    expect(container.querySelector('[data-energy]').textContent).toBe('4/4');
    expect(heard()).toBe('4 of 4 energy');
  });

  it('keeps the plain curve on a night with no bonus', async () => {
    await renderBoard({ onBackToMenu: () => {}, daily: night('short-pour') });
    await act(() => new Promise((resolve) => { setTimeout(resolve, 700); }));
    expect(container.querySelector('[data-energy]').textContent).toBe('3/3');
    expect(heard()).toBe('3 of 3 energy');
  });
});

// A Hungover bear sits out the turn after it swings, and Chuck's Eggnog and
// Off-Duty Chuck sit bears out too. Only a ready creature is a button, so the
// keyboard was held to it; a tap on the sitting bear still reached the board,
// which refused a trap, a bear that had just arrived and one that had swung, and
// nothing else, so the pointer opened the prompt and the swing landed.
describe('GameBoard sit-outs', { timeout: 60_000 }, () => {
  const advance = (ms) => act(async () => { vi.advanceTimersByTime(ms); });
  const advanceUntil = async (done, limitMs = 12000) => {
    for (let waited = 0; !done() && waited < limitMs; waited += 100) await advance(100);
    expect(done(), 'the board never got there').toBeTruthy();
  };
  const opponentSlots = () => [...container.querySelectorAll('[data-field="opponent"]')];
  const wall = (n) => ({
    id: 990 + n, name: 'Test Wall', attack: 0, defense: 40, type: 'action', cost: 99,
    ability: 'none', rarity: 'common', instanceId: `o-wall-${n}`,
  });
  // Hank hits for 3 and the wall has 40: what is left says how often he swung.
  // Rounded down, for the 1 his own move gives back each time the wall bumps him.
  const swings = () => Math.floor((40 - Number(opponentSlots()[0].textContent.match(/(\d+) of 40 HP/)[1])) / 3);
  let probeRoot;
  const seen = [];

  beforeEach(async () => {
    useGameStore.setState(useGameStore.getInitialState(), true);
    useGameStore.setState({ difficulty: 'normal', firstFightSeen: true, currentDeck: Array(10).fill(22) });
    fixedCrew.cards = Array.from({ length: 8 }, (_, n) => wall(n));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    // The board shows its toasts through the Toaster, which is not mounted here;
    // this reads the same one-toast-at-a-time line.
    resetToasts();
    seen.length = 0;
    const Probe = () => { seen.push(useToast().toasts); return null; };
    probeRoot = createRoot(document.createElement('div'));
    await act(async () => probeRoot.render(<Probe />));
  });
  afterEach(async () => {
    await act(async () => probeRoot.unmount());
    resetToasts();
    vi.useRealTimers();
    fixedCrew.cards = null;
  });

  // Turn 1 plays Hank, turn 2 swings him, so turn 3 finds him sitting.
  const toTheMorningAfter = async () => {
    await renderBoard({ onBackToMenu: () => {} });
    await advanceUntil(() => button('End Turn'));
    await act(async () => container.querySelector('[aria-label="Play Hungover Hank"]').click());
    await act(async () => button('End Turn').click());
    await advanceUntil(() => !button('End Turn'));
    await advanceUntil(() => button('End Turn'));
    await act(async () => container.querySelector('[aria-label="Select Hungover Hank to attack"]').click());
    await act(async () => opponentSlots()[0].click());
    expect(swings()).toBe(1);
    await act(async () => button('End Turn').click());
    await advanceUntil(() => !button('End Turn'));
    await advanceUntil(() => button('End Turn'));
  };

  it('does not start an attack when a hungover bear is tapped, and says why', async () => {
    await toTheMorningAfter();
    // He is no button, as before. A tap still lands on the slot.
    expect(container.querySelector('[aria-label="Select Hungover Hank to attack"]')).toBeNull();
    await act(async () => container.querySelector('[data-field="player"]').click());
    expect(container.querySelector('[data-strike-preview]')).toBeNull();
    const toast = seen.at(-1)[0];
    expect(toast.title).toBe('Sleeping it off');
    expect(toast.description).toBe('Hungover Hank is hungover. It cannot attack this turn.');
    // And nothing was armed for the next tap to land on.
    await act(async () => opponentSlots()[0].click());
    expect(swings()).toBe(1);
  });

  it('lets him swing again once the morning is over', async () => {
    await toTheMorningAfter();
    await act(async () => button('End Turn').click());
    await advanceUntil(() => !button('End Turn'));
    await advanceUntil(() => button('End Turn'));
    await act(async () => container.querySelector('[aria-label="Select Hungover Hank to attack"]').click());
    await act(async () => opponentSlots()[0].click());
    expect(swings()).toBe(2);
  });
});

// Eggnog's Nice coin takes back the sitting its own pour added, not a hangover
// the bear had earned. A table of nothing but bears that swung last turn leaves
// the pour no one fresh, so it falls back to one that is already sitting out,
// and the coin used to wake it, on either side of the table. The board asks
// resolveArrival to keep that hangover at both of its call sites; the PvP
// engine, which shares the function, does not (arrivals.test.js pins both), so
// dropping the option from the board would put the old result back unnoticed.
describe("GameBoard Eggnog's Nice coin", { timeout: 60_000 }, () => {
  const advance = (ms) => act(async () => { vi.advanceTimersByTime(ms); });
  const advanceUntil = async (done, limitMs = 12000) => {
    for (let waited = 0; !done() && waited < limitMs; waited += 100) await advance(100);
    expect(done(), 'the board never got there').toBeTruthy();
  };
  const opponentSlots = () => [...container.querySelectorAll('[data-field="opponent"]')];
  const playerSlots = () => [...container.querySelectorAll('[data-field="player"]')];
  // The chip is what a player sees on a bear that sits this turn out.
  const sittingOut = (slot) => slot.querySelector('[data-status-chip]')?.textContent === 'Hungover';
  const card = (id) => ALL_CARDS.find((c) => c.id === id);
  // A creature that hurts no one and takes a lot to clear, so what is on a table
  // stays put. `cost` is what keeps Chuck from playing it, or lets him.
  const wall = (n, over = {}) => ({
    id: 990 + n, name: `Test Wall ${n}`, attack: 0, defense: 40, type: 'action', cost: 99,
    ability: 'none', rarity: 'common', ...over,
  });
  // The announcer keeps the last eight entries, and a turn of Chuck's writes
  // more than that, so what was said is kept as it is added.
  let said = [];
  let listening = null;
  const listen = () => {
    said = [];
    listening = new MutationObserver((records) => {
      records.forEach((record) => record.addedNodes.forEach((node) => said.push(node.textContent)));
    });
    listening.observe(container.querySelector('[role="log"]'), { childList: true });
  };
  // The deal shuffles with Math.random; 0.9999 swaps nothing, so Chuck's crew
  // is dealt in the order written.
  const deal = async () => {
    const roll = vi.spyOn(Math, 'random').mockReturnValue(0.9999);
    try {
      await renderBoard({ onBackToMenu: () => {} });
    } finally {
      roll.mockRestore();
    }
    listen();
    await advanceUntil(() => button('End Turn'));
  };
  const endTurn = async () => {
    await act(async () => button('End Turn').click());
    await advanceUntil(() => !button('End Turn'));
    await advanceUntil(() => button('End Turn'));
  };
  // Math.random reading 0 takes the first of a pool and flips Nice, which is
  // the coin the nog needs to come up. Held only for the moves that pour.
  const underNiceCoin = async (move) => {
    const roll = vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      await move();
    } finally {
      roll.mockRestore();
    }
  };

  beforeEach(() => {
    useGameStore.setState(useGameStore.getInitialState(), true);
    useGameStore.setState({ difficulty: 'normal', firstFightSeen: true });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  });
  afterEach(() => {
    listening?.disconnect();
    vi.useRealTimers();
    fixedCrew.cards = null;
  });

  it("keeps the player's bear sitting out when Chuck's Eddie pours for it and the coin comes up Nice", async () => {
    useGameStore.setState({ currentDeck: Array(10).fill(22) });
    // Chuck's three energy go on the filler his first turn, so Eddie is his
    // second turn's play, after the player's Hank has swung.
    fixedCrew.cards = [wall(0), wall(1, { cost: 3 }), card('xm-nog'), wall(2)];
    await deal();
    await act(async () => container.querySelector('[aria-label="Play Hungover Hank"]').click());
    await endTurn();
    await act(async () => container.querySelector('[aria-label="Select Hungover Hank to attack"]').click());
    await act(async () => opponentSlots()[0].click());
    await underNiceCoin(endTurn);
    // Eddie arrived and poured for the only bear on the player's table, the
    // morning after he swung.
    expect(opponentSlots().map((slot) => slot.textContent).join(' ')).toContain('Eggnog Eddie');
    expect(said).toContain('Eggnog Eddie poured for Hungover Hank. It agreed with him. +1 attack.');
    // The coin took back only the sitting the pour added. Hank's own stays.
    expect(sittingOut(playerSlots()[0])).toBe(true);
    expect(container.querySelector('[aria-label="Select Hungover Hank to attack"]')).toBeNull();
  });

  it("keeps Chuck's bear sitting out when the player's Eddie pours for it and the coin comes up Nice", async () => {
    useGameStore.setState({ currentDeck: Array(10).fill('xm-nog') });
    // Hank is his opener: he cannot swing on his first turn, swings on his
    // second and is sitting out through the player's third.
    fixedCrew.cards = [card(22), wall(1), wall(2)];
    await deal();
    await endTurn();
    await endTurn();
    expect(opponentSlots()).toHaveLength(1);
    expect(sittingOut(opponentSlots()[0])).toBe(true);
    await underNiceCoin(async () => {
      await act(async () => container.querySelector('[aria-label="Play Eggnog Eddie"]').click());
    });
    expect(said).toContain('Eggnog Eddie poured for Hungover Hank. It agreed with him. +1 attack.');
    expect(sittingOut(opponentSlots()[0])).toBe(true);
  });
});

describe('seeded house fight', () => {
  const meter = (label) => Number(
    container.querySelector(`[aria-label^="${label}"]`)?.getAttribute('aria-label')?.match(/: (\d+) of/)?.[1],
  );

  it('plays the same seeded game the server replays', async () => {
    const playerIds = [80, 80, 80, 80, 80, 80, 80, 80, 80, 80];
    const opponentIds = [101, 102, 103, 104, 105, 106, 108, 101];
    ledger.current = {
      ticket_id: 'parity-ticket',
      seed: 11,
      deal: {
        player_ids: playerIds,
        opponent_ids: opponentIds,
        difficulty: 'easy',
        rule: 'standard',
        crew: 'the Proof Crew',
        engine: HOUSE_ENGINE_VERSION,
      },
    };
    useGameStore.setState({ firstFightSeen: true, difficulty: 'easy' });
    await renderBoard({ onBackToMenu: () => {} });
    expect(container.querySelector('[role="log"]')?.textContent).toMatch(/the Proof Crew/);
    await act(() => new Promise((resolve) => { setTimeout(resolve, 700); }));

    const play = container.querySelector('[aria-label="Play Nightcap Ned"]');
    expect(play).not.toBeNull();
    await act(async () => { play.click(); });
    expect(container.querySelector('[role="log"]')?.textContent).toMatch(/Played Nightcap Ned/);
    await act(async () => { button('End Turn').click(); });
    await yourTurnAgain();
    expect(container.querySelector('[role="log"]')?.textContent).toMatch(/Chuck/);
    expect(container.querySelector('[role="log"]')?.textContent).toMatch(/Drew /);

    const yours = meter('Your health');
    const chuck = meter('Chuck health');
    expect(yours).toBeGreaterThan(0);
    expect(chuck).toBeGreaterThan(0);

    await act(async () => container.querySelector('button[title="Concede"]').click());
    await act(async () => button('Concede — counts as a loss').click());

    const { actions } = ledger.booked.at(-1);
    expect(actions?.some((action) => action.t === 'end')).toBe(true);
    const known = new Map([...ALL_CARDS, ...OPPONENT_GOONS].map((card) => [String(card.id), card]));
    const replay = replayHouseFight({
      seed: 11,
      playerCards: playerIds.map((id) => known.get(String(id))),
      opponentCards: opponentIds.map((id) => known.get(String(id))),
      difficulty: 'easy',
      ruleId: 'standard',
    }, actions);
    expect(replay.ok).toBe(true);
    expect(replay.winner).toBe('opponent');
    expect(replay.state.player.hp).toBe(yours);
    expect(replay.state.opponent.hp).toBe(chuck);
  });
});

describe('seeded house fight from a deal with no engine field', () => {
  const meter = (label) => Number(
    container.querySelector(`[aria-label^="${label}"]`)?.getAttribute('aria-label')?.match(/: (\d+) of/)?.[1],
  );
  const pause = (ms) => act(() => new Promise((resolve) => { setTimeout(resolve, ms); }));

  // A function deployed before engine versions locks the deal without an
  // `engine` field. That fight was dealt on the old table, so the board must
  // play engine 1, which is what the verifier replays it on.
  it('plays engine 1, the version the old function replays', async () => {
    const playerIds = [80, 80, 80, 80, 80, 80, 80, 80, 80, 80];
    const opponentIds = [101, 102, 103, 104, 105, 106, 108, 101];
    ledger.current = {
      ticket_id: 'legacy-ticket',
      seed: 11,
      deal: {
        player_ids: playerIds,
        opponent_ids: opponentIds,
        difficulty: 'easy',
        rule: 'standard',
        crew: 'the Proof Crew',
      },
    };
    useGameStore.setState({ firstFightSeen: true, difficulty: 'easy' });
    await renderBoard({ onBackToMenu: () => {} });
    expect(container.querySelector('[role="log"]')?.textContent).toMatch(/the Proof Crew/);
    await pause(700);

    const play = container.querySelector('[aria-label="Play Nightcap Ned"]');
    expect(play).not.toBeNull();
    await act(async () => { play.click(); });
    await act(async () => { button('End Turn').click(); });
    await yourTurnAgain();

    const yours = meter('Your health');
    const chuck = meter('Chuck health');
    expect(yours).toBeGreaterThan(0);
    expect(chuck).toBeGreaterThan(0);
    // Chuck's board after his turn is what tells the engines apart:
    // on easy the old table fields more goons than the tuned one.
    const chuckField = [...container.querySelectorAll('[data-field="opponent"]')];
    expect(chuckField.length).toBeGreaterThan(0);

    await act(async () => container.querySelector('button[title="Concede"]').click());
    await act(async () => button('Concede — counts as a loss').click());

    const { actions } = ledger.booked.at(-1);
    expect(actions?.some((action) => action.t === 'end')).toBe(true);
    const known = new Map([...ALL_CARDS, ...OPPONENT_GOONS].map((card) => [String(card.id), card]));
    const setup = (engine) => ({
      seed: 11,
      playerCards: playerIds.map((id) => known.get(String(id))),
      opponentCards: opponentIds.map((id) => known.get(String(id))),
      difficulty: 'easy',
      ruleId: 'standard',
      engine,
    });
    const legacy = replayHouseFight(setup(1), actions);
    const tuned = replayHouseFight(setup(2), actions);
    expect(legacy.ok).toBe(true);
    expect(legacy.state.engine).toBe(1);

    // Chuck's bar on easy: 25 on engine 1, and engine 2 leaves it at 25 too,
    // so tell the versions apart by the energy Chuck gets and his swing cap.
    expect(chuck).toBe(legacy.state.opponent.hp);
    expect(yours).toBe(legacy.state.player.hp);
    expect(chuckField.length).toBe(legacy.state.opponent.field.length);

    // The tuned table gives Chuck 1 energy and one swing on easy, so his
    // replies differ from the old table over the same log.
    const differs = !tuned.ok
      || tuned.state.opponent.hp !== legacy.state.opponent.hp
      || tuned.state.player.hp !== legacy.state.player.hp
      || tuned.state.opponent.field.length !== legacy.state.opponent.field.length;
    expect(tuned.state.opponent.field.length).not.toBe(legacy.state.opponent.field.length);
    expect(differs, 'engine 1 and engine 2 must diverge on this log for the test to discriminate').toBe(true);
  });
});

describe('seeded ladder ghost', () => {
  const meter = (label) => Number(
    container.querySelector(`[aria-label^="${label}"]`)?.getAttribute('aria-label')?.match(/: (\d+) of/)?.[1],
  );
  const maxOf = (label) => Number(
    container.querySelector(`[aria-label^="${label}"]`)?.getAttribute('aria-label')?.match(/of (\d+)/)?.[1],
  );

  // A new ladder deal is stamped with the live engine, which has a row of its
  // own for a ghost. The board and the verifier both read that stamp through
  // engineFromDeal.
  it('plays the locked ghost on the engine it was stamped with, the version the server replays, and does not also attest the result', async () => {
    const onSettled = vi.fn();
    const onVerified = vi.fn();
    const playerIds = [80, 80, 80, 80, 80, 80, 80, 80, 80, 80];
    const opponentIds = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    ledger.current = {
      ticket_id: 'ladder-ticket',
      seed: 11,
      kind: 'ladder',
      deal: {
        player_ids: playerIds,
        opponent_ids: opponentIds,
        match_id: '11111111-1111-4111-8111-111111111111',
        difficulty: 'ladder',
        rule: 'standard',
        ghost_deck: opponentIds,
        engine: HOUSE_ENGINE_VERSION,
      },
    };
    useGameStore.setState({ firstFightSeen: true, difficulty: 'hard', currentWinStreak: 4 });
    await renderBoard({
      onBackToMenu: () => {},
      brawl: {
        matchId: '11111111-1111-4111-8111-111111111111',
        rivalName: 'Ada',
        label: 'Saved deck',
        cards: opponentIds.map((id) => ALL_CARDS.find((card) => card.id === id)).filter(Boolean),
        onSettled,
        onVerified,
      },
    });
    expect(container.querySelector('[role="log"]')?.textContent).toMatch(/Ada/);
    expect(container.querySelector('[role="log"]')?.textContent).not.toMatch(/\bHARD\b/);
    await act(() => new Promise((resolve) => { setTimeout(resolve, 700); }));

    const play = container.querySelector('[aria-label="Play Nightcap Ned"]');
    expect(play).not.toBeNull();
    await act(async () => { play.click(); });
    await act(async () => { button('End Turn').click(); });
    await yourTurnAgain();

    const yours = meter('Your health');
    const chuck = meter('Ada health');
    const chuckMax = maxOf('Ada health');
    expect(yours).toBeGreaterThan(0);
    expect(chuck).toBeGreaterThan(0);

    await act(async () => container.querySelector('button[title="Concede"]').click());
    await act(async () => button('Concede — counts as a loss').click());

    expect(onSettled).not.toHaveBeenCalled();
    expect(useGameStore.getState().currentWinStreak).toBe(4);
    const { actions } = ledger.booked.at(-1);
    expect(actions?.some((action) => action.t === 'end')).toBe(true);
    expect(actions?.some((action) => action.t === 'concede')).toBe(true);
    const known = new Map(ALL_CARDS.map((card) => [String(card.id), card]));
    const setup = (engine) => ({
      seed: 11,
      playerCards: playerIds.map((id) => known.get(String(id))),
      opponentCards: opponentIds.map((id) => known.get(String(id))),
      difficulty: 'ladder',
      ruleId: 'standard',
      engine,
    });
    const tuned = replayHouseFight(setup(engineFromDeal(HOUSE_ENGINE_VERSION)), actions);
    const legacy = replayHouseFight(setup(engineFromDeal(undefined)), actions);
    const before = replayHouseFight(setup(2), actions);
    expect(tuned.ok).toBe(true);
    expect(tuned.state.engine).toBe(HOUSE_ENGINE_VERSION);
    expect(tuned.winner).toBe('opponent');
    expect(tuned.state.player.hp).toBe(yours);
    expect(tuned.state.opponent.hp).toBe(chuck);
    expect(tuned.state.opponent.maxHp).toBe(chuckMax);
    expect(legacy.ok).toBe(true);
    expect(legacy.state.engine).toBe(LEGACY_HOUSE_ENGINE);
    // A mirror match has one bar on both sides. Version 2 gave the ghost
    // Normal's, which is how the board shows it is not on that one.
    expect(chuckMax).toBe(maxOf('Your health'));
    expect(before.state.opponent.maxHp).not.toBe(chuckMax);
    await act(async () => { await Promise.resolve(); });
    expect(onVerified).toHaveBeenCalled();
    expect(serverSyncs).toEqual([]);
  });
});

// A fight the server locked is settled by its ticket, and the ticket is the
// account's the fight was dealt for (GameBoard.twoTabs.test.jsx has the rest
// of that rule). With the save in another account's hands, the result is not
// sent in at all, and no receipt comes back for the newcomer to be shown.
describe('a locked fight whose save another account has taken over', () => {
  const playerIds = Array(10).fill(80);
  const opponentIds = [101, 102, 103, 104, 105, 106, 108, 101];
  const ghostIds = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const matchId = '11111111-1111-4111-8111-111111111111';
  const locked = {
    house: () => ({
      deal: { player_ids: playerIds, opponent_ids: opponentIds, difficulty: 'easy', rule: 'standard', crew: 'the Proof Crew' },
      props: {},
    }),
    ladder: () => ({
      deal: {
        player_ids: playerIds, opponent_ids: ghostIds, match_id: matchId, difficulty: 'normal',
        rule: 'standard', ghost_deck: ghostIds, engine: HOUSE_ENGINE_VERSION,
      },
      props: {
        brawl: {
          matchId, rivalName: 'Ada', label: 'Saved deck',
          cards: ghostIds.map((id) => ALL_CARDS.find((card) => card.id === id)),
          onSettled: vi.fn(), onVerified: vi.fn(),
        },
      },
    }),
  };
  const lose = async () => {
    await act(async () => container.querySelector('button[title="Concede"]').click());
    // With the save in another account's hands, the way out says it is free.
    await act(async () => (button('Concede — counts as a loss') ?? button('Leave — costs nothing')).click());
  };
  const walkOut = async () => {
    await act(async () => root.unmount());
    root = createRoot(container);
  };
  afterEach(() => { useGameStore.setState({ ownerUserId: null }); });

  it.each([
    ['house', 'lost', lose],
    ['house', 'walked out on', walkOut],
    ['ladder', 'lost', lose],
    ['ladder', 'walked out on', walkOut],
  ])('sends in no result for a %s fight that is %s', async (kind, _how, end) => {
    const { deal, props } = locked[kind]();
    ledger.current = { ticket_id: `${kind}-ticket`, seed: 11, kind, deal };
    useGameStore.setState({ firstFightSeen: true, ownerUserId: 'account-x' });
    const onBackToMenu = vi.fn();
    await renderBoard({ onBackToMenu, ...props });

    // The control: a fight still its own account's is sent in, as that
    // account's, which is also the one its deal was asked for.
    await end();
    await act(async () => { await Promise.resolve(); });
    expect(ledger.booked.map(({ owner, won }) => [owner, won])).toEqual([['account-x', false]]);
    expect(ledger.booked[0].actions.at(-1)).toEqual({ t: 'concede' });
    expect(new Set(ledger.asked.map(({ owner }) => owner))).toEqual(new Set(['account-x']));

    ledger.booked.length = 0;
    props.brawl?.onVerified.mockClear();
    await walkOut();
    await renderBoard({ onBackToMenu, ...props });
    useGameStore.setState({ ownerUserId: 'account-y' });
    await end();
    await act(async () => { await Promise.resolve(); });
    expect(ledger.booked).toEqual([]);
    if (props.brawl) {
      expect(props.brawl.onVerified).not.toHaveBeenCalled();
      expect(props.brawl.onSettled).not.toHaveBeenCalled();
    }
    expect(container.querySelector('[role="dialog"][aria-label="Defeat"]')).toBeNull();
  });
});

// A fight the server dealt is walked out of the way the Concede button leaves
// it, so the server's streak breaks with the local one; closing the ticket moved
// only the ticket, and the streak that prices the next win stood.
describe('walking out of a fight the server dealt', () => {
  const ids = ALL_CARDS.slice(0, 8).map((card) => card.id);
  const dealt = (kind = 'house') => ({
    ticket_id: `${kind}-ticket`, seed: 11, kind,
    deal: { player_ids: ids, opponent_ids: ids.slice().reverse(), difficulty: 'easy', rule: 'standard', crew: 'the Proof Crew' },
  });
  const leave = async () => {
    await act(async () => root.unmount());
    root = createRoot(container);
    await act(async () => { await Promise.resolve(); });
  };
  afterEach(() => { useGameStore.setState({ ownerUserId: null }); });

  it('replays the log so far with a concede, which the server counts as a loss', async () => {
    ledger.current = dealt();
    useGameStore.setState({ firstFightSeen: true, ownerUserId: 'account-x' });
    await renderBoard({ onBackToMenu: vi.fn() });
    await leave();
    expect(ledger.booked).toHaveLength(1);
    const { actions } = ledger.booked[0];
    expect(actions[0]).toEqual({ t: 'mulligan', toss: [] });
    expect(actions.at(-1)).toEqual({ t: 'concede' });
    expect(actions.filter((action) => action.t === 'concede')).toHaveLength(1);
  });

  it('books nothing for a hand that was never kept', async () => {
    ledger.current = dealt();
    useGameStore.setState({ firstFightSeen: true, ownerUserId: 'account-x' });
    await renderBoard({ onBackToMenu: vi.fn() }, { keep: false });
    await leave();
    expect(ledger.booked).toEqual([]);
    // Every fight that was opened has been let go of, the live one included.
    expect(ledger.forgotten).toHaveLength(ledger.asked.length);
  });
});

// "Finish it" on a brawl whose result had been waiting to be sent: the deal
// sends that first, which books the match, and is then refused. The board
// dealt a fight of its own all the same, and its result could never count.
describe('a brawl the server will not deal', () => {
  const brawl = () => ({
    matchId: '11111111-1111-4111-8111-111111111111', rivalName: 'Ada', label: 'Saved deck',
    cards: ALL_CARDS.slice(0, 8), onSettled: vi.fn(), onVerified: vi.fn(), onOver: vi.fn(),
  });

  it('is not fought when it is over, and nothing is reported for it', async () => {
    ledger.current = { ok: false, reason: 'match' };
    const spec = brawl();
    await renderBoard({ onBackToMenu: () => {}, brawl: spec }, { keep: false });
    expect(spec.onOver).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[role="log"]')?.textContent ?? '').not.toMatch(/Ada/);
    await act(async () => root.unmount());
    root = createRoot(container);
    expect(spec.onSettled).not.toHaveBeenCalled();
    expect(spec.onVerified).not.toHaveBeenCalled();
  });

  // Any other refusal says nothing about the brawl, which is still to be
  // fought and is reported as one the server did not lock.
  it('is still fought when it is only the deal that failed', async () => {
    ledger.current = { ok: false, reason: 'slow' };
    const spec = brawl();
    await renderBoard({ onBackToMenu: () => {}, brawl: spec });
    expect(spec.onOver).not.toHaveBeenCalled();
    expect(container.querySelector('[role="log"]')?.textContent).toMatch(/Ada/);
    await act(async () => container.querySelector('button[title="Concede"]').click());
    await act(async () => button('Concede — counts as a loss').click());
    expect(spec.onSettled).toHaveBeenCalledWith(false);
  });
});

// The recording is one per page (houseTape.js), started by a fight the board
// deals itself and taken when a fight is finished. A fight the server deals
// starts none. So one that was left unfinished stayed where it was, and the
// next fight the server dealt added its own plays to it and sent it in: a
// replay of another fight, between other decks, filed under this one.
describe('the recording of a fight that was never finished', () => {
  const locked = () => ({
    ticket_id: 'next-ticket',
    seed: 11,
    deal: {
      player_ids: Array(10).fill(80), opponent_ids: [101, 102, 103, 104, 105, 106, 108, 101],
      difficulty: 'easy', rule: 'standard', crew: 'the Proof Crew',
    },
  });
  const ghost = () => ({
    brawl: {
      rivalName: 'Ada', label: 'Saved deck', cards: ALL_CARDS.slice(0, 8), onSettled: vi.fn(), onVerified: vi.fn(),
    },
  });
  const takeAway = async () => {
    await act(async () => root.unmount());
    root = createRoot(container);
  };
  const leave = async (props) => {
    await act(async () => button(props?.practice ? PRACTICE.leave : '← Menu').click());
    await act(async () => button('Concede — counts as a loss')?.click());
    await takeAway();
  };
  const concede = async () => {
    await act(async () => container.querySelector('button[title="Concede"]').click());
    await act(async () => button('Concede — counts as a loss').click());
  };
  const playATurn = async () => {
    await act(() => new Promise((resolve) => { setTimeout(resolve, 700); }));
    await act(async () => { button('End Turn').click(); });
  };
  // A locked deal keeps the house engine's log. A fight the board dealt keeps
  // the tables that were shown, Chuck's regulars included.
  beforeEach(() => {
    fixedCrew.cards = ALL_CARDS.filter((card) => card.type === 'action').slice(0, 8)
      .map((card, idx) => ({ ...card, instanceId: `o-${card.id}-${idx}` }));
  });
  afterEach(() => {
    fixedCrew.cards = null;
    useGameStore.setState({ ownerUserId: null });
  });

  it.each([
    ['left for the menu', {}, async () => { await playATurn(); await leave(); }],
    ['left before the first hand was kept', {}, leave, { keep: false }],
    ['a brawl that was left', ghost(), async () => { await playATurn(); await leave(); }],
    ['a practice hand that was left', { practice: true }, () => leave({ practice: true })],
    ['a practice hand whose guest signed in', { practice: true }, takeAway],
    ['left with the save in another account\'s hands', {}, async () => {
      useGameStore.setState({ ownerUserId: 'account-y' });
      await takeAway();
    }],
  ])('is not sent in as the next fight\'s: %s', async (_what, props, end, options) => {
    useGameStore.setState({ firstFightSeen: true, ownerUserId: 'account-x' });
    await renderBoard({ onBackToMenu: () => {}, ...props }, options);
    await end();
    expect(tapes).toEqual([]);

    ledger.current = locked();
    await renderBoard({ onBackToMenu: () => {} });
    expect(container.querySelector('[role="log"]')?.textContent).toMatch(/the Proof Crew/);
    await concede();
    expect(container.querySelector('[role="dialog"][aria-label="Defeat"]')).not.toBeNull();
    expect(tapes).toHaveLength(1);
    expect(tapes[0].walk).toBe('house');
  });

  it('keeps a house night of a fight the server dealt, walked on the house engine', async () => {
    useGameStore.setState({ firstFightSeen: true, ownerUserId: 'account-x' });
    ledger.current = {
      ...locked(),
      deal: {
        ...locked().deal,
        opponent_ids: ALL_CARDS.filter((card) => card.type === 'action').slice(0, 8).map((card) => card.id),
      },
    };
    await renderBoard({ onBackToMenu: () => {} });
    await concede();
    expect(container.querySelector('[role="dialog"][aria-label="Defeat"]')).not.toBeNull();
    expect(tapes).toHaveLength(1);
    expect(tapes[0].walk).toBe('house');
    expect(tapes[0].actions.some((row) => row.t === 'concede')).toBe(true);
  });

  // pagehide books the walk-away as the page goes into the back/forward
  // cache, and the restored board shows that defeat without taking the
  // recording. Play Again then deals on the same page.
  it('is not sent in by Play Again after the walk-away a restored page shows', async () => {
    useGameStore.setState({ firstFightSeen: true });
    await renderBoard({ onBackToMenu: () => {} });
    await act(async () => { window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })); });
    await act(async () => { window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); });
    ledger.current = locked();
    await act(async () => button('Play Again').click());
    await keepHand();
    await concede();
    expect(tapes).toHaveLength(1);
    expect(tapes[0].walk).toBe('house');
  });

  // The control: a fight that is finished sends its own, once.
  it('leaves the next fight its own', async () => {
    useGameStore.setState({ firstFightSeen: true });
    await renderBoard({ onBackToMenu: () => {} });
    await playATurn();
    await leave();
    await renderBoard({ onBackToMenu: () => {} });
    await concede();
    expect(tapes).toHaveLength(1);
    expect(tapes[0].walk).toBe('house');
    expect(tapes[0].board).toBe(1);
    expect(tapes[0].actions.some((row) => row.t === 'concede' || row.t === 'end')).toBe(true);
  });
});

// The server did not answer with a deal, or with one this copy of the game can
// draw. The board deals its own, and what is left for it to do is to hand the
// result in once, as the right account's. When and on which ticket it is
// reported is fightLedger.test.js's.
describe('a house fight the board dealt itself', () => {
  const concede = async () => {
    await act(async () => container.querySelector('button[title="Concede"]').click());
    await act(async () => button('Concede — counts as a loss').click());
  };
  const levels = () => serverSyncs.filter((row) => row[0] === 'syncPlayerLevel');

  beforeEach(() => { useGameStore.setState({ firstFightSeen: true, ownerUserId: 'anna' }); });
  afterEach(() => { useGameStore.setState({ ownerUserId: null }); });

  it('is handed in once, with what the save was paid, and the level after it', async () => {
    const coins = useGameStore.getState().coins;
    await renderBoard({ onBackToMenu: () => {} });
    await concede();
    expect(ledger.booked).toEqual([expect.objectContaining({
      owner: 'anna', won: false, coins: useGameStore.getState().coins - coins,
    })]);
    expect(levels()).toHaveLength(1);
    // The panel, a page that goes and a board taken away all end it again.
    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    await act(async () => root.unmount());
    root = createRoot(container);
    expect(ledger.booked).toHaveLength(1);
    expect(levels()).toHaveLength(1);
  });

  it('is a fight of its own after Play Again', async () => {
    await renderBoard({ onBackToMenu: () => {} });
    await concede();
    const opened = ledger.asked.length;
    await act(async () => button('Play Again').click());
    expect(ledger.asked.length).toBeGreaterThan(opened);
    await keepHand();
    await concede();
    expect(ledger.booked).toHaveLength(2);
  });

  it('is what a deal of cards this copy does not know becomes', async () => {
    ledger.current = {
      ticket_id: 'house-ticket', seed: 11,
      deal: { player_ids: Array(10).fill(80), opponent_ids: [999_999], difficulty: 'easy', rule: 'standard', crew: 'the Proof Crew' },
    };
    await renderBoard({ onBackToMenu: () => {} });
    expect(container.querySelector('[role="log"]')?.textContent).not.toMatch(/the Proof Crew/);
    expect(ledger.refused).toHaveLength(1);
    await concede();
    expect(ledger.booked).toHaveLength(1);
  });

  it('keeps a night whose health and Chuck regulars match the table', async () => {
    await renderBoard({ onBackToMenu: () => {} });
    await concede();
    expect(tapes).toHaveLength(1);
    expect(tapes[0].walk).toBe('house');
    expect(tapes[0].board).toBe(1);
    const { playLog } = await import('@/lib/replay/codec');
    const played = playLog(tapes[0]);
    expect(played.ok, played.error).toBe(true);
    expect(played.winner).toBe('opponent');
    expect(played.frames[0].seats.b.field.map((card) => card.instanceId))
      .toEqual(tapes[0].open.foeField.map((row) => row.i));
    expect(played.frames[0].seats.b.field.every((card) => card.id != null)).toBe(true);
    expect(played.frames.at(-1).seats.a.health).toBe(0);
  });
});

// The server hands back the ticket it opened in the last 15 seconds, whatever
// was asked for since. The ledger refuses one that is not what was asked, so
// what the board asks has to say all of it.
describe('what the board asks to have dealt', () => {
  const night = {
    key: '2026-12-10', modifier: MODIFIERS[0], crewName: 'The Door Staff',
    deck: ALL_CARDS.filter((card) => card.type === 'action').slice(0, 8),
  };
  const deck = [4, 4, 4, 1, 1, 1];
  afterEach(() => { useGameStore.setState({ ownerUserId: null }); });

  it.each([
    ['a house fight', {}, { kind: 'house', difficulty: 'hard', rule: 'standard', nightly: null }],
    ['a Nightly', { daily: night }, { kind: 'house', difficulty: 'hard', rule: 'standard', nightly: '2026-12-10' }],
    ['a brawl', { brawl: { matchId: 'm-1', rivalName: 'Ada', cards: night.deck, onSettled: () => {} } }, { kind: 'ladder', match_id: 'm-1' }],
  ])('names the deck and the fight: %s', async (_what, props, ask) => {
    useGameStore.setState({ firstFightSeen: true, ownerUserId: 'anna', difficulty: 'hard', currentDeck: deck });
    await renderBoard({ onBackToMenu: () => {}, ...props }, { keep: false });
    expect(ledger.asked.at(-1)).toEqual({ owner: 'anna', player_ids: deck, ...ask });
  });

  it('asks for nothing for a practice hand', async () => {
    await renderBoard({ onBackToMenu: () => {}, practice: true }, { keep: false });
    expect(button('Keep hand')).toBeTruthy();
    expect(ledger.asked).toEqual([]);
  });
});

// The deal can be out for seconds. The board drew the fight that was not there
// yet: "Turn 1, your move" over an empty table, "Deck: 0, next 1", and after
// Play Again the last fight's health.
describe('a board whose deal is still out', () => {
  const dealing = () => container.querySelector('[data-dealing]');
  const slow = () => container.querySelector('[data-dealing-slow]');
  const figures = () => [
    '[data-foe-deck]', '[data-rail-counts]', '[data-turn-slip]', '[aria-label^="Your health"]', '[aria-label^="Chuck health"]',
  ].map((what) => container.querySelector(what));
  let deal;
  beforeEach(() => {
    ledger.gate = new Promise((resolve) => { deal = resolve; });
    useGameStore.setState({ firstFightSeen: true });
  });
  afterEach(() => { vi.useRealTimers(); });

  it('says so, and draws none of the fight\'s figures until there is one', async () => {
    await renderBoard({ onBackToMenu: () => {} }, { keep: false });
    expect(dealing().textContent).toBe(DEALING.plaque);
    expect(dealing().getAttribute('role')).toBe('status');
    expect(container.querySelector('[data-turn-plaque]')).toBeNull();
    expect(figures().every((el) => el.closest('.invisible'))).toBe(true);
    // There is no fight to concede, and the way out is where it always is.
    expect(container.querySelector('button[title="Concede"]')).toBeNull();
    expect(button('End Turn')).toBeFalsy();
    expect(button('← Menu')).toBeTruthy();

    await act(async () => { deal(); });
    expect(button('Keep hand')).toBeTruthy();
    expect(dealing()).toBeNull();
    expect(container.querySelector('[data-turn-plaque]').textContent).toMatch(/^Turn 1/);
    expect(figures().some((el) => el.closest('.invisible'))).toBe(false);
  });

  it('says why after three seconds, in a line a screen reader is already listening to', async () => {
    vi.useFakeTimers();
    await renderBoard({ onBackToMenu: () => {} }, { keep: false });
    expect(slow().getAttribute('role')).toBe('status');
    expect(slow().textContent).toBe('');
    await act(async () => { vi.advanceTimersByTime(2900); });
    expect(slow().textContent).toBe('');
    await act(async () => { vi.advanceTimersByTime(200); });
    expect(slow().textContent).toBe(DEALING.slow);
  });

  it('shows none of the last fight while Play Again\'s is out', async () => {
    deal();
    await renderBoard({ onBackToMenu: () => {} });
    await act(async () => container.querySelector('button[title="Concede"]').click());
    await act(async () => button('Concede — counts as a loss').click());
    ledger.gate = new Promise((resolve) => { deal = resolve; });
    await act(async () => button('Play Again').click());
    expect(dealing()).not.toBeNull();
    expect(figures().every((el) => el.closest('.invisible'))).toBe(true);
  });

  it('is left without a question and without a loss', async () => {
    const onBackToMenu = vi.fn();
    const { totalLosses } = useGameStore.getState();
    await renderBoard({ onBackToMenu }, { keep: false });
    await act(async () => button('← Menu').click());
    expect(leaveTitle()).toBeNull();
    expect(onBackToMenu).toHaveBeenCalledTimes(1);
    await act(async () => root.unmount());
    root = createRoot(container);
    await act(async () => { deal(); });
    expect(useGameStore.getState().totalLosses).toBe(totalLosses);
    expect(ledger.booked).toEqual([]);
    expect(ledger.forgotten).toHaveLength(ledger.asked.length);
  });
});

// The match is locked to a deal this copy of the game cannot draw. The board
// said so in the log of an empty table and stopped there, with nothing to press.
it('a brawl whose locked deal cannot be drawn is a loss with a way on', async () => {
  const onBackToMenu = vi.fn();
  const matchId = '11111111-1111-4111-8111-111111111111';
  const brawl = {
    matchId, rivalName: 'Ada', label: 'Saved deck', cards: ALL_CARDS.slice(0, 8),
    onSettled: vi.fn(), onVerified: vi.fn(),
  };
  ledger.current = {
    ticket_id: 'ladder-ticket', seed: 11, kind: 'ladder',
    deal: {
      player_ids: [999_999], opponent_ids: [999_999], ghost_deck: [999_999], match_id: matchId,
      difficulty: 'normal', rule: 'standard', engine: HOUSE_ENGINE_VERSION,
    },
  };
  await renderBoard({ onBackToMenu, brawl }, { keep: false });
  const panel = container.querySelector('[role="dialog"][aria-label="Defeat"]');
  expect(panel.textContent).toContain(DEALING.unbuilt);
  expect(ledger.booked).toEqual([expect.objectContaining({
    won: false, actions: [{ t: 'mulligan', toss: [] }, { t: 'concede' }],
  })]);
  expect(brawl.onVerified).toHaveBeenCalledTimes(1);
  expect(brawl.onSettled).not.toHaveBeenCalled();
  expect(panel.textContent).toContain(LEAVE_LINE.title);
  // Nobody played it, so there is no tab to print and no bear to name: they
  // pushed the one line that says what happened off the top of a phone.
  expect(panel.textContent).not.toMatch(/Damage dealt|MVP/);
  // It is a loss on the ladder, so the Slate has it: with nothing about a
  // fight that never was, and not as one they walked out of.
  expect(useGameStore.getState().fightLog.at(-1)).toEqual(
    { t: expect.any(Number), w: 0, m: 'ladder', k: expect.any(String) },
  );
  await act(async () => [...panel.querySelectorAll('[data-result-foot] button')].find((b) => /menu/i.test(b.textContent)).click());
  expect(onBackToMenu).toHaveBeenCalledTimes(1);
});

// The line a player leaves was read as the receipt landed, a second after the
// fight, so one picked after that never left the page.
describe('the line left on a ladder fight', () => {
  const matchId = '11111111-1111-4111-8111-111111111111';
  const pickFirst = async () => {
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 850); }); });
    await act(async () => { button(TAUNTS[0].line).click(); });
  };
  const status = () => container.querySelector('[data-leave-line] [role="status"]').textContent;
  const lose = async () => {
    await act(async () => container.querySelector('button[title="Concede"]').click());
    await act(async () => button('Concede — counts as a loss').click());
  };

  it.each([
    ['the board dealt', false], ['the server dealt', true],
  ])('goes to the server when it is picked, on a fight %s', async (_name, locked) => {
    const ids = ALL_CARDS.slice(0, 10).map((card) => card.id);
    if (locked) {
      ledger.current = {
        ticket_id: 'ladder-ticket', seed: 11, kind: 'ladder',
        deal: { player_ids: ids, opponent_ids: ids, ghost_deck: ids, match_id: matchId, difficulty: 'ladder', rule: 'standard', engine: HOUSE_ENGINE_VERSION },
      };
    }
    const onLine = vi.fn(async (id) => ({ ok: true, taunt: id }));
    let booked;
    await renderBoard({
      onBackToMenu: () => {},
      brawl: {
        matchId, rivalName: 'Ada', label: 'Saved deck', cards: ALL_CARDS.slice(0, 10),
        onSettled: vi.fn(() => new Promise((resolve) => { booked = resolve; })), onVerified: vi.fn(), onLine,
      },
    });
    await lose();
    await pickFirst();
    if (!locked) {
      // The server takes a line on a booked fight only.
      expect(onLine).not.toHaveBeenCalled();
      expect(status()).toBe(LEAVE_LINE.going);
      await act(async () => { booked({ ok: true }); });
    }
    expect(onLine.mock.calls).toEqual([[TAUNTS[0].id]]);
    expect(status()).toContain(TAUNTS[0].line);
  });

  it('has nowhere to go when the ladder turned the fight down', async () => {
    const onLine = vi.fn();
    await renderBoard({
      onBackToMenu: () => {},
      brawl: {
        matchId, rivalName: 'Ada', label: 'Saved deck', cards: ALL_CARDS.slice(0, 10),
        onSettled: async () => ({ ok: false, reason: 'closed' }), onVerified: vi.fn(), onLine,
      },
    });
    await lose();
    await pickFirst();
    expect(status()).toBe(LEAVE_LINE.noFight);
    expect(onLine).not.toHaveBeenCalled();
  });
});

describe('felt-table stitched seam clearance', () => {
  it('gives the felt at least 14px horizontal padding on mobile so MomentumMeter and its glow ring stay inside the stitched seam', () => {
    const src = require('fs').readFileSync(require('path').resolve(__dirname, 'GameBoard.jsx'), 'utf8');
    const css = require('fs').readFileSync(require('path').resolve(__dirname, '../../index.css'), 'utf8');
    const stitchMatch = css.match(/\.stitched::before\s*\{[^}]*inset:\s*(\d+)px;[^}]*border:\s*(\d+)px\s+dashed/);
    expect(stitchMatch, '.stitched::before inset/border rule missing').not.toBeNull();
    const seamInnerEdge = Number(stitchMatch[1]) + Number(stitchMatch[2]);
    // MomentumMeter full glow ring extends -inset-1.5 (6px) outward.
    const minPadPx = seamInnerEdge + 6;
    expect(minPadPx).toBe(14);
    const feltMatch = src.match(/className="([^"]*felt-table[^"]*)"/);
    expect(feltMatch, 'felt-table className missing').not.toBeNull();
    const classes = feltMatch[1].split(/\s+/);
    // px-3.5 = 0.875rem = 14px; sm:p-4 = 1rem = 16px
    expect(classes).toContain('px-3.5');
    expect(classes).toContain('sm:p-4');
    expect(classes).not.toContain('px-2');
  });
});
