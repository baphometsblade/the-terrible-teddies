import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The board's own rules of play, for the fight it deals itself, held to what
// the house engine does with the same table; and what a fight is told in, which
// is the same for both. The engine's own rules are houseBattle.test.js's.
vi.mock('@/utils/sounds', () => ({ playSound: () => {} }));
vi.mock('../../utils/supabaseClient', () => ({
  syncBattleResult: () => Promise.resolve(true),
  syncPlayerLevel: () => Promise.resolve(),
  fetchPlayerProfile: async () => ({ total_battles: 0 }),
}));
vi.mock('@/lib/celebrate', () => ({ celebrate: vi.fn() }));
vi.mock('@/lib/productEvents', () => ({ trackProduct: vi.fn() }));
vi.mock('@/lib/replay/client', () => ({ saveReplay: () => Promise.resolve(null), openReplay: () => {} }));
const server = vi.hoisted(() => ({ deal: null }));
vi.mock('@/lib/houseClient', () => ({
  requestVerifiedHouseDeal: () => Promise.resolve(server.deal),
  consumeHouseDeal: () => {},
  issueFallbackHouseTicket: () => Promise.resolve(null),
  verifyHouseResult: () => Promise.resolve({ ok: true }),
  flushHouseRewards: () => Promise.resolve(),
}));
vi.mock('@/lib/packSync', () => ({
  closeRewardTicket: () => Promise.resolve({ ok: true }),
  syncPackWin: () => Promise.resolve({ ok: true }),
}));
// Chuck's own crew, when a test needs to know it, and his bar.
const crew = vi.hoisted(() => ({ cards: null, hp: 30 }));
vi.mock('../../utils/opponentDeck', async (importOriginal) => {
  const real = await importOriginal();
  return {
    ...real,
    buildOpponentDeck: (...args) => (crew.cards ? { cards: crew.cards, crewName: 'the Test Crew' } : real.buildOpponentDeck(...args)),
    get OPPONENT_HEALTH_MOD_BY_DIFFICULTY() {
      return crew.cards ? new Proxy({}, { get: () => crew.hp - 30 }) : real.OPPONENT_HEALTH_MOD_BY_DIFFICULTY;
    },
  };
});

import GameBoard from './GameBoard';
import { ALL_CARDS, useGameStore } from '../../stores/gameStore';
import { cosmeticLong } from '@/lib/cosmetics';
import { MODIFIERS } from '@/lib/dailyFight';
import { HOUSE_ENGINE_VERSION } from '@/lib/houseEngine';
import { HOUSE_STARTER_IDS, prepareHouseDeal } from '@/lib/houseDeal';
import { prepareLadderDeal } from '@/lib/ladderDeal';
import { QUIPS } from '@/utils/teddyTalk';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container;
let root;
let heard;
let watcher;

const button = (name) => [...container.querySelectorAll('button')].find((b) => b.textContent.trim() === name);
const labelled = (label) => container.querySelector(`[aria-label="${label}"]`);
const press = (el) => act(async () => { el.click(); });
const advance = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const until = async (done, limitMs = 20_000) => {
  for (let waited = 0; !done() && waited < limitMs; waited += 50) await advance(50);
  expect(done(), 'the board never got there').toBeTruthy();
};
const health = (who) => {
  const [, hp, max] = container.querySelector(`[aria-label^="${who} health"]`).getAttribute('aria-label').match(/: (\d+) of (\d+)/);
  return [Number(hp), Number(max)];
};
// Everything the log said, whether or not it is still showing.
const listen = () => {
  heard = [];
  const log = container.querySelector('[role="log"]');
  const take = (nodes) => nodes.forEach((node) => { if (node.textContent) heard.push(node.textContent); });
  take([...log.children]);
  watcher = new MutationObserver((records) => records.forEach((record) => take([...record.addedNodes])));
  watcher.observe(log, { childList: true });
};
const said = (part) => heard.some((line) => line.includes(part));

const sitDown = async (props = {}) => {
  await act(async () => { root.render(<GameBoard onBackToMenu={() => {}} {...props} />); });
  await until(() => button('Keep hand'));
  listen();
  await press(button('Keep hand'));
  await until(() => button('End Turn'));
};
const passTheTurn = async () => {
  await press(button('End Turn'));
  await until(() => !button('End Turn'));
  await until(() => button('End Turn') || container.querySelector('[role="dialog"][aria-label="Defeat"], [role="dialog"][aria-label="Victory"]'));
  await advance(700);
};

const bear = (id, over = {}) => ({
  id, name: `Test Bear ${id}`, attack: 0, defense: 9, type: 'action', cost: 99, ability: 'none', rarity: 'common', instanceId: `t-${id}`, ...over,
});
const night = (over = {}) => ({
  key: '2026-12-29',
  crewName: 'the Test Crew',
  deck: [bear(901), bear(902), bear(903)],
  modifier: { id: 'test-night', name: 'A Test Night', rules: 'Nothing in particular.', startingHealth: 20 },
  ...over,
});
const GHOST = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const cardOf = (id) => ALL_CARDS.find((card) => card.id === id);
const brawl = (over = {}) => ({
  matchId: '11111111-1111-4111-8111-111111111111',
  rivalName: 'Ada',
  label: 'Saved deck',
  cards: GHOST.map((id) => ({ ...cardOf(id), instanceId: `g-${id}` })),
  onSettled: vi.fn(),
  onVerified: vi.fn(),
  ...over,
});
const ladderTicket = () => ({
  ticket_id: 'ladder-ticket',
  seed: 11,
  kind: 'ladder',
  deal: prepareLadderDeal({
    matchId: '11111111-1111-4111-8111-111111111111',
    playerIds: Array(10).fill(80),
    ghostDeck: GHOST,
    catalog: ALL_CARDS,
  }).deal,
});

beforeEach(() => {
  localStorage.clear();
  server.deal = null;
  crew.cards = null;
  crew.hp = 30;
  useGameStore.setState(useGameStore.getInitialState(), true);
  useGameStore.setState({ firstFightSeen: true, totalBattles: 9, difficulty: 'normal' });
  // The deal is not shuffled, a coin lands on Naughty and no line is random.
  vi.spyOn(Math, 'random').mockReturnValue(0.9999);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  watcher?.disconnect();
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('what a turn of Chuck\'s adds up to, on the board\'s own rules', () => {
  // Donna mends him 2 a turn while she is on the table, and with nobody behind
  // her his keg is dry from the first turn. The mend was worked out from the bar
  // he had before the fatigue, and written over it.
  it('takes the fatigue and then lets Donna mend it, turn after turn', async () => {
    localStorage.setItem('terrible-teddies-house-rule', 'boss');
    crew.cards = [];
    await sitDown();
    expect(health('Chuck')).toEqual([40, 40]);
    const bars = [];
    for (let turn = 1; turn <= 4; turn += 1) {
      await passTheTurn();
      bars.push(health('Chuck')[0]);
    }
    // −1 +1 (a full bar has room for one), −2 +2, −3 +2, −4 +2.
    expect(bars).toEqual([40, 40, 39, 37]);
  });

  it('lets a heal he plays mend the fatigue he has just taken', async () => {
    const heal = { ...cardOf(75) };
    await sitDown({
      daily: night({
        deck: [bear(901), ...[1, 2, 3].map((n) => ({ ...heal, instanceId: `h-${n}` }))],
        modifier: { ...night().modifier, startingHealth: 10, fatigueFromTurn: 1 },
      }),
    });
    await passTheTurn();
    expect(said('Fatigue 1')).toBe(true);
    expect(said(heal.name)).toBe(true);
    expect(health('Chuck')).toEqual([10, 10]);
  });

  // Tabitha tops the player up as the turn ends, a second before Chuck's
  // starts. What he then did to the player's face was taken off the bar from
  // before the tip.
  it('keeps the player\'s tip when one of his arrivals hits the face', async () => {
    useGameStore.setState({ currentDeck: Array(10).fill('ck-tabitha') });
    await sitDown({ daily: night({ deck: [bear(901), bear(902, { cost: 1, ability: 'naughty' }), bear(903)] }) });
    expect(health('Your')[0]).toBe(20);
    await press(labelled('Play Tabitha'));
    await passTheTurn();
    expect(said('The tab tops you up. +1 HP.')).toBe(true);
    expect(said('2 to the face')).toBe(true);
    expect(health('Your')[0]).toBe(19);
  });
});

describe('a Blackout bear', () => {
  // "Picks its own legal target. You do not": in a dealt fight a tap anywhere on
  // his side sends her in, and the board's own rules refused the same tap.
  it('swings at a legal target whichever bear is tapped, and says so on each', async () => {
    useGameStore.setState({ currentDeck: Array(10).fill(26) });
    await sitDown({
      daily: night({
        deck: [bear(901, { name: 'The Plain One', defense: 7 }), bear(902, { cost: 1, ability: 'taunt', name: 'The Loud One' }), bear(903)],
      }),
    });
    await press(labelled('Play Blackout Bea'));
    await passTheTurn();
    await press(labelled('Select Blackout Bea to attack'));
    const plain = container.querySelector('[data-field="opponent"]');
    expect(plain.textContent).toContain('7 of 7 HP');
    expect(plain.getAttribute('aria-label')).toMatch(/^Attack a bear\. Blackout Bea picks\./);
    await press(plain);
    expect(heard.some((line) => /Blackout Bea.*The Loud One/.test(line))).toBe(true);
  });
});

// A house deal as the function locks it, on the engine it stamped.
const houseTicket = (engine, over = {}) => ({
  ticket_id: 'house-ticket',
  seed: 11,
  kind: 'house',
  deal: prepareHouseDeal({
    seed: 11, playerIds: HOUSE_STARTER_IDS, difficulty: 'normal', rule: 'standard', catalog: ALL_CARDS, engine, ...over,
  }).deal,
});

describe('what the first lines of the log say', () => {
  it.each([
    ['a fight the server dealt', () => { server.deal = houseTicket(HOUSE_ENGINE_VERSION); }],
    ['the board\'s own', () => {}],
  ])('ends the difficulty with a full stop, in %s', async (_, deal) => {
    deal();
    await sitDown();
    expect(heard[0]).toMatch(/ at his back\. Difficulty: NORMAL\. [A-Z]/);
  });

  // The night's words are the ones the deal is played by. A page only takes a
  // deal that matches its poster (houseClient.js), and a night locked before
  // that is still played as it was dealt.
  const lastCall = MODIFIERS.find((row) => row.id === 'last-call');
  it.each([
    [HOUSE_ENGINE_VERSION, `${lastCall.name}. From turn ${lastCall.fatigueFromTurn}`],
    [2, 'Last Call at Eight. From turn 8'],
  ])('tells Last Call by the turn engine %s starts it on', async (engine, words) => {
    const modifier = lastCall;
    server.deal = houseTicket(engine);
    server.deal.deal = { ...server.deal.deal, modifier: modifier.id };
    await sitDown({ daily: night({ modifier }) });
    expect(said(words)).toBe(true);
  });
});

describe('the table Chuck deals from, on the board\'s own rules', () => {
  // The engine's Easy: one energy on the first turn, two on the second. A crew
  // that costs 2 stood in his keg all night.
  it('gives an Easy Chuck his second energy on his second turn', async () => {
    useGameStore.setState({ difficulty: 'easy' });
    crew.cards = [bear(901), bear(902, { cost: 2, name: 'The Two Dollar One' }), bear(903)];
    await sitDown();
    await passTheTurn();
    expect(container.querySelectorAll('[data-field="opponent"]')).toHaveLength(1);
    await passTheTurn();
    expect(container.querySelectorAll('[data-field="opponent"]')).toHaveLength(2);
    expect(said('The Two Dollar One')).toBe(true);
  });

  // A ladder fight is a mirror match (houseEngine.js), so a ghost the board had
  // to deal itself stands on the bar the server's would.
  it('sits a ghost down on the player\'s own 30, whoever deals', async () => {
    for (const deal of [null, ladderTicket()]) {
      server.deal = deal;
      await sitDown({ brawl: brawl() });
      const bars = [...container.querySelectorAll('[aria-label*=" health: "]')].map((el) => el.getAttribute('aria-label').split(': ')[1]);
      expect(bars, deal ? 'dealt by the server' : 'dealt by the board').toEqual(['30 of 30', '30 of 30']);
      watcher.disconnect();
      await act(async () => root.unmount());
      root = createRoot(container);
    }
  });
});

// One name per fight. Chuck is not in a ladder fight: it is the rival's saved
// deck, and the rail said the rival while the plaque, the log, the meter and
// the result said Chuck.
describe('who a ladder fight is against', () => {
  const everything = () => [
    container.textContent,
    ...[...container.querySelectorAll('[aria-label], [title]')].flatMap((el) => [el.getAttribute('aria-label'), el.getAttribute('title')]),
  ].filter(Boolean).join('\n');
  let sightings;
  let eye;
  const watchForChuck = () => {
    sightings = new Set();
    // In any case: the receipt prints his bill as CHUCK'S TAB.
    const look = () => everything().split('\n').forEach((text) => {
      const at = text.search(/chuck/i);
      if (at >= 0) sightings.add(text.slice(Math.max(0, at - 40), at + 60));
    });
    eye = new MutationObserver(look);
    eye.observe(container, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['aria-label', 'title'] });
  };
  afterEach(() => eye?.disconnect());

  it.each([
    ['the server dealt', () => { server.deal = ladderTicket(); }],
    ['the board dealt itself', () => {}],
  ])('is the rival by name from the first line to the last, in one %s', async (_, deal) => {
    deal();
    // Low on gems, so the result sends them to the Shop as well.
    useGameStore.setState({ currentDeck: Array(10).fill(80), gems: 10, cardPacks: 1 });
    watchForChuck();
    await sitDown({ brawl: brawl() });
    expect(container.querySelector('h1').textContent).toBe('Battle against Ada');
    expect(health('Ada')).toEqual([30, 30]);
    let plaque = '';
    for (let turn = 0; turn < 4 && button('End Turn'); turn += 1) {
      const card = container.querySelector('[aria-label^="Play "]');
      if (card) await press(card);
      const ready = container.querySelector('[aria-label^="Select "]');
      if (ready) {
        await press(ready);
        await press(container.querySelector('[data-target-ring]')?.closest('[role="button"]') || button('Attack Directly') || ready);
      }
      await press(button('End Turn'));
      await advance(50);
      plaque += container.textContent.includes("Ada's turn") ? "Ada's turn" : '';
      await until(() => button('End Turn') || container.querySelector('[role="dialog"]'));
      await advance(700);
    }
    expect(plaque).toContain("Ada's turn");
    expect(heard.some((line) => /^Ada (slammed down|dragged in|threw|wheeled in|sent in|slid in|unzipped) /.test(line))).toBe(true);
    await press(button('Concede'));
    await press([...container.querySelectorAll('[role="dialog"] button')].find((b) => /^(Concede|Leave) — counts/.test(b.textContent)));
    await until(() => container.querySelector('[role="dialog"][aria-label="Defeat"]'));
    await advance(1000);
    expect(container.querySelector('[data-shop-nudge="gems"]')).not.toBeNull();
    expect([...sightings]).toEqual([]);
  });

  // The Trash Talk emote is the player's own mouth, and a quarter of what it
  // knew was said to Chuck by name.
  it('is who the player talks trash to', async () => {
    useGameStore.setState({ unlockedCosmetics: ['Teddy Emote'] });
    watchForChuck();
    await sitDown({ brawl: brawl() });
    const talk = labelled(cosmeticLong('Teddy Emote'));
    const words = QUIPS.playerEmote.length;
    for (let line = 0; line < words; line += 1) {
      Math.random.mockReturnValue((line + 0.5) / words);
      await press(talk);
      await advance(3600);
    }
    expect(heard.filter((line) => line.startsWith('🎭 You: ')).length).toBe(words);
    expect([...sightings]).toEqual([]);
  });
});
