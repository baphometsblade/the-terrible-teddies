import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A fight the server dealt, played on the board. The house engine answers a
// move at once, all of it, and what these tests are about is the showing: that
// the player sees and hears every part of it, and that no part of the showing
// can change the fight that is sent in or the result that is booked.
const sounds = vi.hoisted(() => []);
vi.mock('@/utils/sounds', () => ({ playSound: (name) => { sounds.push(name); } }));
const serverSyncs = vi.hoisted(() => []);
const battleBooks = vi.hoisted(() => ({ n: 0 }));
vi.mock('../../utils/supabaseClient', () => ({
  syncBattleResult: (...args) => { serverSyncs.push(args); battleBooks.n += 1; return Promise.resolve(true); },
  syncPlayerLevel: () => Promise.resolve(),
  fetchPlayerProfile: async () => ({ total_battles: battleBooks.n }),
}));
vi.mock('@/lib/celebrate', () => ({ celebrate: vi.fn() }));
vi.mock('@/lib/productEvents', () => ({ trackProduct: vi.fn() }));
const tapes = vi.hoisted(() => []);
// `saves` answers the saves in order, where a test wants one held or answered.
const saves = vi.hoisted(() => []);
const opened = vi.hoisted(() => []);
vi.mock('@/lib/replay/client', () => ({
  saveReplay: (log) => { tapes.push(log); return saves.shift() || Promise.resolve(null); },
  openReplay: (target) => { opened.push(target); },
}));
const server = vi.hoisted(() => ({ deal: null, sent: [] }));
vi.mock('@/lib/houseClient', () => ({
  requestVerifiedHouseDeal: () => Promise.resolve(server.deal),
  consumeHouseDeal: () => {},
  issueFallbackHouseTicket: () => Promise.resolve(null),
  verifyHouseResult: (...args) => { server.sent.push(args); return Promise.resolve({ ok: true }); },
  flushHouseRewards: () => Promise.resolve(),
}));

import GameBoard from './GameBoard';
import { ALL_CARDS, useGameStore } from '../../stores/gameStore';
import { OPPONENT_GOONS } from '@/data/opponentRoster';
import { BOSS_CARD } from '@/lib/houseRules';
import { applyHouseIntent, createHouseFight, replayHouseFight } from '@/lib/houseBattle';
import { celebrate } from '@/lib/celebrate';
import { BOARD_LINES } from '@/lib/houseLines';
import { DOUBLE_PRESS_MS } from '@/lib/keyRepeat';
import { emptySlip, foeLine } from '@/lib/turnSlip';
import { QUIPS } from '../../utils/teddyTalk';
import { canAttack, canSwingFace, effectiveCost, getValidTargets } from '../../utils/battleUtils';
import { BEAT, STORY_LINES, beatsOf, tableOf, tellAll } from './fightStory';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const KNOWN = new Map([...ALL_CARDS, ...OPPONENT_GOONS, BOSS_CARD].map((card) => [String(card.id), card]));
const cardsOf = (ids) => ids.map((id) => KNOWN.get(String(id)));

let container;
let root;
// The same fight, played beside the board on the same engine: what the board
// should be showing. `events` is what the last move recorded.
let shadow;
let onBackToMenu;

const button = (name) => [...container.querySelectorAll('button')].find((b) => b.textContent.trim() === name);
const hurryButton = () => container.querySelector('[data-hurry]');
const chip = () => container.querySelector('[data-turn-slip]').textContent;
const meter = (side) => Number(container
  .querySelector(`[aria-label^="${side === 'player' ? 'Your' : 'Chuck'} health"]`)
  .getAttribute('aria-label').match(/: (\d+) of/)[1]);
const row = (side) => [...container.querySelectorAll(`[data-field="${side}"]:not([data-exiting])`)]
  .map((slot) => slot.getAttribute('data-card-id'));
const log = () => [...container.querySelectorAll('[role="log"] > div')].map((entry) => entry.textContent);
const advance = (ms) => act(async () => { vi.advanceTimersByTime(ms); });
const press = (el) => act(async () => { el.click(); });

// The lines a move added to the log. The booth's are on a die of their own and
// are dropped; what Chuck said goes to `quips`.
let heard = [];
let quips = [];
const CHUCK_SAID = /^🧸 Chuck: "(.+)"$/;
const newLines = () => {
  const all = log();
  let from = 0;
  for (let keep = Math.min(all.length, heard.length); keep > 0; keep -= 1) {
    if (all.slice(0, keep).join('\n') === heard.slice(-keep).join('\n')) { from = keep; break; }
  }
  heard = all;
  const added = all.slice(from).filter((line) => !line.startsWith('Booth: "'));
  quips = added.map((line) => CHUCK_SAID.exec(line)?.[1]).filter(Boolean);
  return added.filter((line) => !CHUCK_SAID.test(line));
};
// A line off one of the House's lists is any line of that list.
const say = (key) => `<${key}>`;
const template = (line) => new RegExp(`^${line.split(/\{\w+\}/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.+')}$`);
const matches = (line, expected) => {
  const pool = /^<(\w+)>$/.exec(expected)?.[1];
  return pool ? BOARD_LINES[pool].some((entry) => template(entry).test(line)) : line === expected;
};
const expectLines = (actual, expected) => {
  expect(actual, `got:\n${actual.join("\n")}\nexpected:\n${expected.join("\n")}`).toHaveLength(expected.length);
  expected.forEach((line, index) => {
    expect(matches(actual[index], line), `"${actual[index]}" is not "${line}"`).toBe(true);
  });
};

const deal = (over = {}) => ({
  ticket_id: 'the-ticket',
  seed: over.seed ?? 11,
  kind: 'house',
  deal: {
    player_ids: over.player,
    opponent_ids: over.opponent,
    difficulty: over.difficulty ?? 'normal',
    rule: over.rule ?? 'standard',
    crew: 'the Proof Crew',
    engine: 2,
  },
});

const sitDown = async (locked) => {
  server.deal = locked;
  shadow = {
    state: createHouseFight({
      seed: locked.seed,
      playerCards: cardsOf(locked.deal.player_ids),
      opponentCards: cardsOf(locked.deal.opponent_ids),
      difficulty: locked.deal.difficulty,
      ruleId: locked.deal.rule,
      nightly: null,
      engine: locked.deal.engine,
    }),
    events: [],
    slip: emptySlip(),
  };
  onBackToMenu = vi.fn();
  await act(async () => { root.render(<GameBoard onBackToMenu={onBackToMenu} />); });
  await press(button('Keep hand'));
  shadowMove({ t: 'mulligan', toss: [] });
  await advance(600);
  newLines();
  sounds.length = 0;
};

const shadowMove = (intent) => {
  const events = [];
  const before = tableOf(shadow.state);
  const step = applyHouseIntent(shadow.state, intent, events);
  expect(step.ok, JSON.stringify(intent)).toBe(true);
  const told = tellAll(events, { before, slip: shadow.slip, say });
  shadow = { state: step.state, events, before, told, slip: intent.t === 'end' ? emptySlip() : told.slip };
  return shadow;
};

/** Plays every card it can and swings with everything, as a player taps it. */
const playRound = async ({ plays = true, swings = true, each = async () => {} } = {}) => {
  for (;;) {
    const { player, opponent, phase } = shadow.state;
    if (phase === 'over') return;
    const card = plays && player.hand.find((entry) => effectiveCost(entry, player.field) <= player.energy
      && (entry.type === 'special' || player.field.length < 5));
    if (card) {
      await press(container.querySelector(`[data-hand-id="${card.instanceId}"]`));
      shadowMove({ t: 'play', i: card.instanceId });
      await each();
      continue;
    }
    const attacker = swings && player.field.find((entry) => canAttack(entry)
      && (getValidTargets(player.field, opponent.field).length > 0 || canSwingFace(entry, opponent.field)));
    if (!attacker) return;
    await press(container.querySelector(`[data-card-id="${attacker.instanceId}"]`));
    const target = getValidTargets(player.field, opponent.field)[0];
    if (target) {
      await press(container.querySelector(`[data-card-id="${target.instanceId}"]`));
      shadowMove({ t: 'attack', a: attacker.instanceId, g: target.instanceId });
    } else {
      await press(container.querySelector('[aria-label="Attack opponent directly"], [aria-label="Strike (springs trap)"]'));
      shadowMove({ t: 'attack', a: attacker.instanceId, g: 'face' });
    }
    await each();
  }
};

/** End Turn, and what his turn is going to be: its parts, as the board cuts them. */
const endTurn = async (options = {}) => {
  shadowMove({ t: 'end' });
  const own = shadow.events.findIndex((event) => event.kind === 'end') + 1;
  const beats = beatsOf(shadow.events.slice(own), options);
  await press(button('End Turn'));
  return { beats, own: shadow.events.slice(0, own) };
};
const showAll = async (beats) => {
  for (const beat of beats) await advance(beat.wait);
  await advance(500);
};
const expectTable = (table) => {
  expect(meter('player')).toBe(table.playerHp);
  expect(meter('opponent')).toBe(table.opponentHp);
  expect(row('player')).toEqual(table.playerField.map((card) => card.instanceId));
  expect(row('opponent')).toEqual(table.opponentField.map((card) => card.instanceId));
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  localStorage.clear();
  sounds.length = 0;
  serverSyncs.length = 0;
  battleBooks.n = 0;
  tapes.length = 0;
  saves.length = 0;
  opened.length = 0;
  server.sent.length = 0;
  heard = [];
  vi.mocked(celebrate).mockClear();
  useGameStore.setState(useGameStore.getInitialState(), true);
  useGameStore.setState({ difficulty: 'normal', firstFightSeen: true, animationsEnabled: true });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

// Ten cards the player wins with in four rounds, playing whatever fits: it
// has a kill, a trample, plain specials and swings at Chuck's face in it.
const WINNING = deal({ seed: 21, player: [17, 17, 9, 9, 19, 21, 40, 41, 44, 30], opponent: [101, 102, 103, 104, 105, 106, 108, 2], difficulty: 'easy' });
// A player who never moves against the hard table: he puts one down and swings
// twice on his second turn, three times on his third, and ends it on his fourth.
const LOSING = deal({ seed: 26, player: [1, 3, 5, 9, 10, 17, 40, 41, 44, 30], opponent: [101, 102, 103, 104, 105, 106, 108, 2], difficulty: 'hard' });
// Chuck swings into the player's last trap on the fifth and goes down on his own turn.
const TRAPPED = deal({ seed: 11, player: [32, 32, 34, 34, 32, 32, 34, 34, 17, 17], opponent: [105, 105, 105] });

const panel = (name) => container.querySelector(`[role="dialog"][aria-label="${name}"]`);
const floating = () => [...container.querySelectorAll('.fx-float')].map((el) => el.firstChild.textContent);
const answer = (name) => press(button(name));

describe("the player's own moves, in a fight the server dealt", () => {
  it('are in the log, on the cards and in the ear, down to the last blow', async () => {
    await sitDown(WINNING);
    const kinds = new Set();
    for (let round = 0; round < 12 && shadow.state.phase !== 'over'; round += 1) {
      await playRound({
        each: async () => {
          const { told, events, state } = shadow;
          events.forEach((event) => kinds.add(event.kind + (event.kind === 'hit' && !event.survivor ? ' kill' : '')));
          expectLines(newLines(), told.lines);
          // He may have more to say: that he is nearly done has a pool of its own.
          if (told.speak) expect(QUIPS[told.speak]).toContain(quips[0]);
          // The blow that wins it goes straight to the result, as it does on
          // the board's own rules.
          const numbers = state.phase === 'over' ? [] : told.fx.filter((fx) => fx.text).map((fx) => fx.text);
          expect(floating().sort()).toEqual(numbers.sort());
          expect(sounds.splice(0)).toEqual([...told.sounds, ...(state.phase === 'over' ? ['victory'] : [])]);
          expectTable(tableOf(state));
          await advance(1600);
          newLines();
        },
      });
      if (shadow.state.phase === 'over') break;
      const { beats } = await endTurn();
      await showAll(beats);
      sounds.length = 0;
      newLines();
      await advance(1600);
    }
    expect([...kinds]).toEqual(expect.arrayContaining(['play', 'special', 'hit kill', 'face']));

    // The night, booked once and off the engine's own books.
    expect(panel('Victory')).not.toBeNull();
    const { stats, player, actions } = shadow.state;
    const save = useGameStore.getState();
    expect(save.totalWins).toBe(1);
    expect(save.totalBattles).toBe(1);
    expect(save.totalDamageDealt).toBe(stats.damageDealt);
    expect(save.todayCardsPlayed).toBe(stats.cardsPlayed);
    expect(serverSyncs).toHaveLength(1);
    expect(serverSyncs[0].slice(0, 3)).toEqual([true, stats.damageDealt, stats.healingDone]);
    expect(player.hp).toBe(meter('player'));

    // What went in is the fight as it was played, and the server gets the same.
    expect(server.sent).toHaveLength(1);
    expect(server.sent[0].slice(0, 2)).toEqual(['the-ticket', actions]);
    expect(replayHouseFight({
      seed: WINNING.seed,
      playerCards: cardsOf(WINNING.deal.player_ids),
      opponentCards: cardsOf(WINNING.deal.opponent_ids),
      difficulty: 'easy',
      ruleId: 'standard',
      engine: 2,
    }, server.sent[0][1])).toMatchObject({ ok: true, winner: 'player' });
    // The panel has a best bear and a last minute to show, as it has for the
    // board's own fights.
    expect(panel('Victory').textContent).toMatch(/hit Chuck for \d+/);
    expect(tapes).toHaveLength(1);
    expect(tapes[0].walk).toBe('house');
    expect(tapes[0].hash).toBeTruthy();
  });

  it('lets a bear strike and the one it hits shake', async () => {
    await sitDown(WINNING);
    await playRound();
    await showAll((await endTurn()).beats);
    await advance(1600);
    let seen = false;
    await playRound({
      each: async () => {
        const strike = shadow.told.fx.find((fx) => fx.strike);
        if (strike) {
          expect(container.querySelector(`[data-card-id="${strike.card}"] .fx-strike-up`)).not.toBeNull();
          const hit = shadow.told.fx.find((fx) => fx.hit && fx.card);
          // Dead or not: a dying bear stays for its exit, and takes the blow on it.
          expect(container.querySelector(`[data-card-id="${hit.card}"] .fx-flash`)).not.toBeNull();
          seen = true;
        }
        await advance(1600);
      },
    });
    expect(seen).toBe(true);
  });

  it('a rally is told, and costs the gauge', async () => {
    await sitDown(WINNING);
    for (let round = 0; round < 12 && shadow.state.player.momentum < 10; round += 1) {
      await playRound({ swings: round < 1 });
      if (shadow.state.player.momentum >= 10) break;
      await showAll((await endTurn()).beats);
    }
    expect(shadow.state.player.momentum).toBeGreaterThanOrEqual(10);
    await advance(1600);
    newLines();
    vi.mocked(celebrate).mockClear();
    await answer('Rally!');
    shadowMove({ t: 'rally' });
    expectLines(newLines(), shadow.told.lines);
    expect(floating()).toEqual(shadow.told.fx.map(() => '+1'));
    expect(celebrate).toHaveBeenCalledTimes(1);
    expectTable(tableOf(shadow.state));
    expect(button('Rally!')).toBeUndefined();
  });
});

describe("Chuck's turn, in a fight the server dealt", () => {
  it('is shown a card and a swing at a time, with the controls gone until it is over', async () => {
    await sitDown(LOSING);
    await showAll((await endTurn()).beats);
    newLines();
    await advance(1600);
    const { beats, own } = await endTurn();
    // What the player sees at once is their own turn ending.
    expectLines(newLines(), tellAll(own, { before: shadow.before, say }).lines);
    expect(beats.map((beat) => beat.events.map((event) => event.kind))).toEqual([
      ['foe-turn', 'play'], ['face'], ['face', 'settle'], ['turn', 'draw'],
    ]);
    expect(beats.map((beat) => beat.speak)).toEqual(['oppPlays', null, 'oppHitsFace', null]);

    let { table } = tellAll(own, { before: shadow.before, say });
    expectTable(table);
    let slip = emptySlip();
    for (const beat of beats) {
      expect(button('End Turn')).toBeUndefined();
      expect(button('Rally!')).toBeUndefined();
      expect(container.querySelector('[aria-label^="Play "]')).toBeNull();
      expect(hurryButton().textContent).toBe(STORY_LINES.hurry);
      // Not a moment early, and then all of it.
      await advance(beat.wait - 50);
      expect(newLines()).toEqual([]);
      expectTable(table);
      await advance(50);
      const told = tellAll(beat.events, { before: table, slip, say });
      expectLines(newLines(), told.lines);
      expect(quips).toHaveLength(beat.speak ? 1 : 0);
      if (beat.speak) expect(QUIPS[beat.speak]).toContain(quips[0]);
      expect(floating()).toEqual(expect.arrayContaining(told.fx.filter((fx) => fx.text).map((fx) => fx.text)));
      expectTable(told.table);
      // The tally under the table is his round so far, once he has done a thing.
      if (told.slip !== slip) expect(chip()).toBe(foeLine(told.slip));
      ({ table, slip } = told);
    }
    expectTable(tableOf(shadow.state));
    expect(hurryButton()).toBeNull();
    // His round is summed up where the player's was, and the turn is theirs.
    expect(chip()).toBe(foeLine(slip));
    await advance(500);
    expect(button('End Turn')).toBeTruthy();
    expect(container.textContent).toContain('Turn 3');
    expect(container.querySelectorAll('[data-hand-id]')).toHaveLength(shadow.state.player.hand.length);
  });

  it('lands his cards together and his swings together when the player has motion off', async () => {
    document.documentElement.dataset.motion = 'off';
    try {
      await sitDown(LOSING);
      await showAll((await endTurn({ still: true })).beats);
      newLines();
      const { beats } = await endTurn({ still: true });
      newLines();
      expect(beats).toHaveLength(3);
      await advance(BEAT.open);
      expect(newLines()).toHaveLength(2);
      await advance(BEAT.open);
      // Both swings at once, and both of them said.
      expect(newLines().filter((line) => BOARD_LINES.oppFace.some((entry) => template(entry).test(line)))).toHaveLength(2);
      expect(meter('player')).toBe(shadow.state.player.hp);
      await advance(BEAT.close + 500);
      expect(button('End Turn')).toBeTruthy();
    } finally {
      delete document.documentElement.dataset.motion;
    }
  });

  const key = (name) => act(async () => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
  });
  it.each([
    ['a tap on the felt', () => press(container.querySelector('.felt-table'))],
    ['the button', () => press(hurryButton())],
    ['Enter', () => key('Enter')],
    ['Space', () => key(' ')],
  ])('is over at once for %s, with nothing left out', async (_how, hurry) => {
    await sitDown(LOSING);
    await showAll((await endTurn()).beats);
    newLines();
    const { beats } = await endTurn();
    const told = tellAll(beats.flatMap((beat) => beat.events), { before: shadow.before, say });
    newLines();
    // The second tap of a double tap on End Turn is not a hurry.
    await advance(DOUBLE_PRESS_MS - 20);
    await hurry();
    expect(newLines()).toEqual([]);
    expect(hurryButton()).not.toBeNull();
    await advance(20);
    await hurry();
    expectLines(newLines(), told.lines);
    expectTable(tableOf(shadow.state));
    expect(hurryButton()).toBeNull();
    // Nor is the second tap of a hurry an End Turn, where that button was.
    await advance(500);
    const { turn } = shadow.state;
    await answer('End Turn');
    expect(container.textContent).toContain(`Turn ${turn}`);
    expect(hurryButton()).toBeNull();
    await advance(DOUBLE_PRESS_MS);
    // Nothing of the turn that was hurried comes up late.
    expect(newLines()).toEqual([]);
    await endTurn();
    expect(hurryButton()).not.toBeNull();
  });

  it('is one line from the coach, who rings nothing and does not deny the button beside it', async () => {
    useGameStore.setState({ firstFightSeen: false });
    await sitDown(LOSING);
    await showAll((await endTurn()).beats);
    const { beats } = await endTurn();
    for (const beat of beats) {
      expect(hurryButton()).not.toBeNull();
      expect(container.querySelector('[data-coach]').dataset.coach).toBe('chuck');
      expect(container.querySelector('[data-coach-say]').textContent).not.toMatch(/nothing to (press|tap|do)/i);
      expect(container.querySelector('[data-coach-target], [data-coach-about]')).toBeNull();
      await advance(beat.wait);
    }
    await advance(500);
    expect(container.querySelector('[data-coach]').dataset.coach).not.toBe('chuck');
    expect(container.querySelectorAll('[data-coach-target]')).toHaveLength(1);
  });

  it('leaves the keys to a control that has them, and to the question that was asked', async () => {
    await sitDown(LOSING);
    await showAll((await endTurn()).beats);
    await endTurn();
    newLines();
    await advance(DOUBLE_PRESS_MS + 10);
    const menu = [...container.querySelectorAll('button')].find((b) => /Menu/.test(b.textContent));
    await act(async () => menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    expect(newLines()).toEqual([]);
    await press(menu);
    await key('Enter');
    expect(newLines()).toEqual([]);
    expect(hurryButton()).not.toBeNull();
  });
});

describe('a fight that ends while his turn is still being shown', () => {
  const toHisLastTurn = async (locked, options) => {
    await sitDown(locked);
    for (let round = 0; round < 20; round += 1) {
      await playRound(options);
      await advance(1600);
      newLines();
      const { beats } = await endTurn();
      if (shadow.state.phase === 'over') return beats;
      await showAll(beats);
    }
    throw new Error('nobody went down');
  };

  it('shows the last blow before the result, hurried or not', async () => {
    const beats = await toHisLastTurn(LOSING, { plays: false, swings: false });
    expect(beats.length).toBeGreaterThan(3);
    newLines();
    await advance(DOUBLE_PRESS_MS + 10);
    await press(hurryButton());
    expect(meter('player')).toBe(0);
    expect(newLines().length).toBeGreaterThan(beats.length);
    expect(panel('Defeat')).toBeNull();
    expect(useGameStore.getState().totalBattles).toBe(0);
    // Pressing on does not skip the look at it.
    await press(container.querySelector('.felt-table'));
    expect(panel('Defeat')).toBeNull();
    await advance(BEAT.fatal);
    expect(panel('Defeat')).not.toBeNull();
    expect(useGameStore.getState().totalBattles).toBe(1);
    expect(server.sent.map(([, actions]) => actions)).toEqual([shadow.state.actions]);
  });

  it.each([
    ['closed', async () => { await act(async () => { window.dispatchEvent(new Event('pagehide')); }); }],
    ['left by its menu', async () => { await act(async () => root.unmount()); root = createRoot(container); }],
  ])('is the result it was, when the page is %s halfway through', async (_how, go) => {
    // Lost, and the player walks out before the last swing: a loss, not a concession.
    await toHisLastTurn(LOSING, { plays: false, swings: false });
    expect(meter('player')).toBeGreaterThan(0);
    await go();
    expect(server.sent.map(([, actions]) => actions)).toEqual([shadow.state.actions]);
    expect(useGameStore.getState()).toMatchObject({ totalBattles: 1, totalWins: 0 });
  });

  it('is a win to a player who leaves before they have seen it', async () => {
    await toHisLastTurn(TRAPPED);
    expect(shadow.state.winner).toBe('player');
    expect(meter('opponent')).toBeGreaterThan(0);
    await act(async () => root.unmount());
    root = createRoot(container);
    expect(server.sent.map(([, actions]) => actions)).toEqual([shadow.state.actions]);
    expect(useGameStore.getState()).toMatchObject({ totalBattles: 1, totalWins: 1 });
    expect(serverSyncs.map(([won]) => won)).toEqual([true]);
  });

  // The question says what leaving books, and that is no loss here.
  it('is a win in the question too, and is booked as the question said', async () => {
    useGameStore.setState({ currentWinStreak: 4 });
    await toHisLastTurn(TRAPPED);
    await press([...container.querySelectorAll('button')].find((b) => /Menu/.test(b.textContent)));
    const body = container.querySelector('#leave-battle-body');
    expect(body.textContent).toBe('You have already won this one, so it counts as a win. You’ll go back to the menu.');
    expect(body.closest('[role="dialog"]').textContent).not.toMatch(/loss|streak/i);
    await answer('Leave — counts as a win');
    expect(onBackToMenu).toHaveBeenCalledTimes(1);
    await act(async () => root.unmount());
    root = createRoot(container);
    expect(useGameStore.getState()).toMatchObject({ totalBattles: 1, totalWins: 1, currentWinStreak: 5 });
  });

  it('is still the loss it is in the question, when his last turn has lost it', async () => {
    useGameStore.setState({ currentWinStreak: 4 });
    await toHisLastTurn(LOSING, { plays: false, swings: false });
    await press([...container.querySelectorAll('button')].find((b) => /Menu/.test(b.textContent)));
    expect(container.querySelector('#leave-battle-body').textContent)
      .toBe('It counts as a loss, and your 4-win streak ends here. You’ll go back to the menu.');
    expect(button('Concede — counts as a loss')).toBeTruthy();
  });

  it('goes on being shown behind the question, to a player who asks to leave and stays', async () => {
    await toHisLastTurn(TRAPPED);
    // Nothing to concede on his turn: only the way out is there.
    expect(container.querySelector('button[title="Concede"]')).toBeNull();
    await press([...container.querySelectorAll('button')].find((b) => /Menu/.test(b.textContent)));
    await answer('Keep playing');
    for (let i = 0; i < 20 && !panel('Victory'); i += 1) await advance(500);
    expect(panel('Victory')).not.toBeNull();
    expect(useGameStore.getState()).toMatchObject({ totalBattles: 1, totalWins: 1 });
  });
});

describe('walking out in the middle of his turn', () => {
  it('sends the turn that was ended with the concession, whatever had been shown of it', async () => {
    await sitDown(LOSING);
    await showAll((await endTurn()).beats);
    const { beats } = await endTurn();
    await advance(beats[0].wait);
    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    expect(server.sent.map(([, actions]) => actions)).toEqual([[...shadow.state.actions, { t: 'concede' }]]);
    const { stats } = shadow.state;
    expect(serverSyncs.map((args) => args.slice(0, 3))).toEqual([[false, stats.damageDealt, stats.healingDone]]);
    expect(useGameStore.getState().totalBattles).toBe(1);
    // The rest of his turn plays to an empty room, and books nothing more.
    await showAll(beats);
    await act(async () => root.unmount());
    root = createRoot(container);
    expect(server.sent).toHaveLength(1);
    expect(useGameStore.getState().totalBattles).toBe(1);
  });
});

describe('Watch it back on the result', () => {
  const concede = async () => {
    await press(container.querySelector('button[title="Concede"]'));
    await answer('Concede — counts as a loss');
    await advance(1500);
    expect(panel('Defeat')).not.toBeNull();
  };
  const held = () => {
    let answer;
    saves.push(new Promise((resolve) => { answer = resolve; }));
    return (value) => act(async () => { answer(value); });
  };

  it('opens the fight on the slip, whichever save is answered first', async () => {
    const saveOne = held();
    const saveTwo = held();
    await sitDown(LOSING);
    await concede();
    // Dealt while the first fight's save is still out.
    server.deal = WINNING;
    await press(button('Play Again'));
    await press(button('Keep hand'));
    await advance(600);
    await saveOne({ ok: true, id: 'fight-1' });
    await concede();
    expect(tapes).toHaveLength(2);
    await press(button('Watch it back'));
    expect(opened.at(-1).log).toBe(tapes[1]);
    expect(opened.at(-1).id).toBeFalsy();

    // Refused or not, the second save cannot bring the first fight back.
    await saveTwo({ ok: false, error: 'slow' });
    await press(button('Watch it back'));
    expect(opened.at(-1).log).toBe(tapes[1]);
    expect(opened.at(-1).id).toBeFalsy();
  });

  it('leaves the one brass button on the result to Play Again', async () => {
    await sitDown(LOSING);
    await concede();
    expect(button('Watch it back')).toBeDefined();
    expect([...panel('Defeat').querySelectorAll('button.btn-brass')].map((el) => el.textContent.trim())).toEqual(['Play Again']);
  });

  it('hands over the log with the row it was kept in, so nothing has to be fetched to play it', async () => {
    const save = held();
    await sitDown(LOSING);
    await concede();
    await save({ ok: true, id: 'fight-1' });
    await press(button('Watch it back'));
    expect(opened).toEqual([{ id: 'fight-1', log: tapes[0] }]);
  });

  it('hands over the save itself while it is still out, so the row can follow the tape', async () => {
    const save = held();
    await sitDown(LOSING);
    await concede();
    await press(button('Watch it back'));
    expect(opened.at(-1).log).toBe(tapes[0]);
    await save({ ok: true, id: 'fight-1' });
    await expect(opened.at(-1).saving).resolves.toBe('fight-1');
  });
});
