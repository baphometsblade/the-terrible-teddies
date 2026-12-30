// A bear's own move on the board: which bears can be picked for one, the
// button and the M key that press it, what is said when it cannot be pressed,
// and that both kinds of fight do the same (one the board deals on its own
// rules, one the server dealt). What a move does is moves.js's and its test's.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/utils/sounds', () => ({ playSound: () => {} }));
vi.mock('../../utils/supabaseClient', () => ({ syncPlayerLevel: () => Promise.resolve() }));
vi.mock('@/lib/celebrate', () => ({ celebrate: vi.fn() }));
vi.mock('@/lib/productEvents', () => ({ trackProduct: vi.fn() }));
vi.mock('@/lib/replay/client', () => ({ saveReplay: () => Promise.resolve(null), openReplay: () => {} }));
const server = vi.hoisted(() => ({ deal: null, sent: [] }));
vi.mock('@/lib/fightLedger', () => ({
  openFight: async () => ({ fight: {}, deal: server.deal }),
  finishFight: (_fight, result) => { server.sent.push(result); },
  forgetFight: () => {},
  refuseDeal: () => {},
}));
// The board's own fight seats this crew: one bag of sand that can take a
// beating, and nothing else he can afford.
const crew = vi.hoisted(() => ({ cards: [] }));
vi.mock('../../utils/opponentDeck', async (importOriginal) => ({
  ...await importOriginal(),
  buildOpponentDeck: () => ({ cards: crew.cards.map((card, i) => ({ ...card, instanceId: `o-${i}` })), crewName: 'the Test Crew' }),
}));

import GameBoard from './GameBoard';
import { ALL_CARDS, useGameStore } from '../../stores/gameStore';
import { OPPONENT_GOONS } from '@/data/opponentRoster';
import { resetToasts, useToast } from '@/components/ui/use-toast';
import { replayHouseFight } from '@/lib/houseBattle';
import { HOUSE_ENGINE_VERSION } from '@/lib/houseEngine';
import { BEAR_MOVES } from '@/data/bearMoves';
import { moveRules } from '@/lib/moveWords';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const STITCHES = 5; // costs 2, and for 1 energy takes 1 attack off their strongest
const MAMA = 66; // costs 5, and for 2 energy mends everybody hurt
const { name: SNITCH } = BEAR_MOVES[STITCHES];
const BAG = { id: 'bag', name: 'Bag of Sand', type: 'action', ability: 'none', rarity: 'common', attack: 2, defense: 9, cost: 1 };
const DEAR = { ...BAG, name: 'Dear Bag', cost: 10 };

const cardsOf = (ids) => ids.map((id) => [...ALL_CARDS, ...OPPONENT_GOONS].find((card) => card.id === id));

let container;
let root;
let toasts;
const Toasts = () => { toasts = useToast().toasts; return null; };

const button = (name) => [...container.querySelectorAll('button')].find((b) => b.textContent.trim() === name);
const labelled = (label) => container.querySelector(`[aria-label="${label}"]`);
const moveButton = () => container.querySelector('[data-move-button]');
const energy = () => Number(/^\d+/.exec(container.querySelector('[data-energy]').textContent)[0]);
const log = () => [...container.querySelectorAll('[role="log"] > div')].map((entry) => entry.textContent);
const advance = (ms) => act(async () => { vi.advanceTimersByTime(ms); });
const press = (el) => act(async () => { el.click(); });
const key = (el, k) => act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); });
const ownBear = () => container.querySelector('[data-field="player"]:not([data-exiting])');
const mark = () => ownBear().querySelector('[data-move-mark]');

const chucksTurn = async () => {
  await press(button('End Turn'));
  for (let i = 0; i < 60 && !button('End Turn'); i += 1) await advance(500);
  // The banner, and the double tap End Turn guards against.
  await advance(3000);
};

const LOCKED = {
  ticket_id: 'the-ticket',
  seed: 11,
  kind: 'house',
  deal: {
    player_ids: Array(10).fill(STITCHES),
    opponent_ids: Array(8).fill(102),
    difficulty: 'normal',
    rule: 'standard',
    crew: 'the Proof Crew',
    engine: HOUSE_ENGINE_VERSION,
  },
};

const sitDown = async ({ deal = null, deck = Array(6).fill(STITCHES) } = {}) => {
  server.deal = deal;
  useGameStore.setState({ currentDeck: deal ? deal.deal.player_ids : deck });
  await act(async () => { root.render(<><Toasts /><GameBoard onBackToMenu={() => {}} /></>); });
  await press(button('Keep hand'));
  await advance(3000);
};
const playOne = (name) => press(container.querySelector(`[data-hand-id] [aria-label^="Play ${name}"], [data-hand-id][aria-label^="Play ${name}"]`)
  ?? container.querySelector('[data-hand-id]'));

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  resetToasts();
  server.sent.length = 0;
  crew.cards = [BAG, ...Array(7).fill(DEAR)];
  useGameStore.setState({
    ...useGameStore.getInitialState(), difficulty: 'normal', firstFightSeen: true, totalBattles: 40, animationsEnabled: false,
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe.each([['the board deals itself', null], ['the server dealt', LOCKED]])('a move, in a fight %s', (_name, deal) => {
  const ready = async () => {
    await sitDown({ deal });
    await playOne('Stitches the Snitch');
    await chucksTurn();
  };

  it('waits for the bear\'s next turn, and says whose it is', async () => {
    await sitDown({ deal });
    await playOne('Stitches the Snitch');
    expect(mark().getAttribute('data-move-mark')).toBe('activated');
    expect(mark().getAttribute('data-move-state')).toBeNull();
    expect(moveButton()).toBeNull();
    expect(labelled('Select Stitches the Snitch to attack')).toBeNull();
    await chucksTurn();
    expect(mark().getAttribute('data-move-state')).toBe('ready');
    await press(labelled('Select Stitches the Snitch to attack'));
    expect(moveButton().getAttribute('aria-label')).toBe(`${SNITCH}: Stitches the Snitch's move, 1 energy`);
    expect(moveButton().title).not.toBe('');
  });

  it('is pressed once a turn, takes its price, and leaves the bear in hand to swing', async () => {
    await ready();
    await press(labelled('Select Stitches the Snitch to attack'));
    const had = energy();
    await press(moveButton());
    expect(energy()).toBe(had - 1);
    expect(log().some((line) => line.includes(SNITCH))).toBe(true);
    // The word in the middle of the table says which move it was, and what it did.
    const callout = container.querySelector('[data-ability-callout]').textContent;
    expect(callout).toContain(SNITCH);
    expect(callout).toContain(moveRules(BEAR_MOVES[5]));
    expect(mark().getAttribute('data-move-state')).toBe('spent');
    // Still picked: the swing is a different thing.
    expect(button('Cancel')).toBeTruthy();
    expect(container.querySelector('[data-move-prompt]')).toBeNull();
    // And a second press is told why, and costs nothing.
    expect(moveButton().getAttribute('aria-label')).toMatch(/, not now$/);
    await press(moveButton());
    expect(toasts[0].title).toBe('Give it a minute');
    expect(energy()).toBe(had - 1);
  });

  it('can be what a bear is picked for once it has swung, from the keyboard', async () => {
    await ready();
    await press(labelled('Select Stitches the Snitch to attack'));
    await press(container.querySelector('[data-field="opponent"]:not([data-exiting]) [role="button"], [data-field="opponent"]:not([data-exiting])[role="button"]'));
    await advance(1500);
    const bear = labelled(`Select Stitches the Snitch for its move, ${SNITCH}`);
    expect(bear).toBeTruthy();
    bear.focus();
    await key(bear, 'Enter');
    expect(container.querySelector('[data-move-prompt]').textContent).toContain(SNITCH);
    // The one thing left for it to do, so the one brass control.
    expect(moveButton().className).toContain('btn-brass');
    const had = energy();
    await key(document.activeElement, 'm');
    expect(energy()).toBe(had - 1);
    expect(moveButton()).toBeNull();
    expect(container.querySelector('[data-move-prompt]')).toBeNull();
    // The focus was on a bear with nothing left in it: it is somewhere useful.
    await advance(50);
    expect(document.activeElement).not.toBe(document.body);
    expect(container.contains(document.activeElement)).toBe(true);
  });

  it('is let go of with Cancel, and nothing is spent', async () => {
    await ready();
    await press(labelled('Select Stitches the Snitch to attack'));
    const had = energy();
    await press(button('Cancel'));
    expect(moveButton()).toBeNull();
    expect(energy()).toBe(had);
    expect(mark().getAttribute('data-move-state')).toBe('ready');
  });
});

describe('a move that would do nothing', () => {
  it('is refused in words, and costs nothing', async () => {
    // Mama mends the hurt, and nobody is: Chuck's bags are all resting.
    crew.cards = [{ ...BAG, attack: 0 }, ...Array(7).fill({ ...DEAR, attack: 0 })];
    await sitDown({ deck: Array(6).fill(MAMA) });
    for (let i = 0; i < 4; i += 1) await chucksTurn();
    await playOne('Mama Mauls');
    await chucksTurn();
    expect(mark().getAttribute('data-move-state')).toBeNull();
    await press(labelled('Select Mama Mauls to attack'));
    expect(moveButton().getAttribute('aria-label')).toMatch(/, not now$/);
    const had = energy();
    await press(moveButton());
    expect(toasts[0].title).toBe('Nothing there for it');
    expect(energy()).toBe(had);
  });
});

describe('what the server is told', () => {
  it('has the press in the log it replays, and the replay takes it', async () => {
    await sitDown({ deal: LOCKED });
    await playOne('Stitches the Snitch');
    await chucksTurn();
    await press(labelled('Select Stitches the Snitch to attack'));
    await press(moveButton());
    const paid = energy();
    await press(button('Concede'));
    await press([...document.querySelectorAll('button')].find((b) => b.textContent.startsWith('Concede —')));
    await advance(1500);
    expect(server.sent).toHaveLength(1);
    const { actions } = server.sent[0];
    expect(actions.filter((a) => a.t === 'move')).toHaveLength(1);
    const { player_ids: mine, opponent_ids: his, difficulty, engine } = LOCKED.deal;
    const again = replayHouseFight({
      seed: LOCKED.seed, playerCards: cardsOf(mine), opponentCards: cardsOf(his), difficulty, ruleId: 'standard', engine,
    }, actions);
    expect(again).toMatchObject({ ok: true, winner: 'opponent' });
    expect(again.state.player.energy).toBe(paid);
  });
});

describe('a fight dealt before there were moves', () => {
  it('shows none, offers none and presses none', async () => {
    await sitDown({ deal: { ...LOCKED, deal: { ...LOCKED.deal, engine: 3 } } });
    await playOne('Stitches the Snitch');
    await chucksTurn();
    expect(mark()).toBeNull();
    const bear = labelled('Select Stitches the Snitch to attack');
    await press(bear);
    expect(moveButton()).toBeNull();
    const had = energy();
    await key(bear, 'm');
    expect(energy()).toBe(had);
    expect(container.innerHTML).not.toContain(SNITCH);
  });
});
