import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const loadReplayMock = vi.hoisted(() => vi.fn());
const starReplayMock = vi.hoisted(() => vi.fn());
const shareReplayMock = vi.hoisted(() => vi.fn());

vi.mock('@/lib/replay/client', () => ({
  loadReplay: (...args) => loadReplayMock(...args),
  starReplay: (...args) => starReplayMock(...args),
  shareReplay: (...args) => shareReplayMock(...args),
}));
// A log that brings its own frames is drawn as it stands; any other is walked.
vi.mock('@/lib/replay/codec', async (importOriginal) => {
  const codec = await importOriginal();
  return { ...codec, playLog: (log) => (log?.frames ? { ok: true, frames: log.frames } : codec.playLog(log)) };
});
vi.mock('@/lib/productEvents', () => ({ trackProduct: vi.fn() }));
vi.mock('@/lib/social/victoryCard', () => ({ copyText: vi.fn(async () => true) }));
vi.mock('@/components/TeddyCard', () => ({
  default: ({ teddy, move, attackDelta = 0 }) => (
    <div data-attack={teddy.attack + attackDelta} data-move={move ? `${move.name}, ${move.kind}, ${move.state || 'at rest'}` : undefined}>
      {teddy.name}
    </div>
  ),
}));

import { BEAR_MOVES } from '@/data/bearMoves';
import { applyIntent, createMatch, legalIntents, matchRules, pvpRules } from '@/lib/combat/engine';
import { createHouseFight } from '@/lib/houseBattle';
import { rewardCatalog } from '@/lib/houseCards';
import { HOUSE_ENGINE_VERSION } from '@/lib/houseEngine';
import { dice, fuzzFight } from '@/lib/houseFuzz';
import { moveFor, moveKind } from '@/lib/moves';
import { moveRules } from '@/lib/moveWords';
import { packHouseLog, packLog, playLog } from '@/lib/replay/codec';
import ReplayPlayer from './ReplayPlayer';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

describe('ReplayPlayer modal accessibility and resilience', () => {
  let host;
  let root;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    loadReplayMock.mockReset();
    starReplayMock.mockReset();
    shareReplayMock.mockReset();
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
  });

  it('sets aria-modal, marks data-dialog, closes on Escape, and exposes aria-pressed on speed buttons', async () => {
    const onClose = vi.fn();
    loadReplayMock.mockResolvedValue({ ok: false, error: 'missing' });

    await act(async () => {
      root.render(<ReplayPlayer target={{ id: 'r1' }} onClose={onClose} />);
    });

    const dialog = host.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.documentElement.hasAttribute('data-dialog')).toBe(true);

    const speed1 = [...host.querySelectorAll('button')].find((b) => b.textContent === '1x');
    const speed2 = [...host.querySelectorAll('button')].find((b) => b.textContent === '2x');
    expect(speed1.getAttribute('aria-pressed')).toBe('true');
    expect(speed2.getAttribute('aria-pressed')).toBe('false');

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows a status notice when loadReplay rejects instead of leaving an unhandled rejection', async () => {
    loadReplayMock.mockRejectedValue(new Error('offline'));

    await act(async () => {
      root.render(<ReplayPlayer target={{ id: 'r-offline' }} onClose={() => {}} />);
    });
    await act(async () => { await Promise.resolve(); });

    expect(host.querySelector('[role="status"]')?.textContent).toContain('Could not reach the bar');
  });

  // The log is kept as the engine wrote it, to whoever poured. Watched back it
  // told the player that the other side's heal was for them.
  it('never says a pour was "for you", whichever seat it was', async () => {
    const seat = (name) => ({ name, health: 20, field: [], hand: [], taunt: null });
    const seats = { a: seat('Fresh Meat'), b: seat('DreadBear') };
    const log = { frames: [
      { log: ['The bar opens.'], seats },
      { log: ['The bar opens.', 'Top-Up tops the table. +2 for you, 2 across the glasses.'], seats },
    ] };
    await act(async () => { root.render(<ReplayPlayer target={{ log }} onClose={() => {}} />); });
    await act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent === 'On a beat').click(); });
    expect(host.querySelector('[role="status"]').textContent).toBe('Top-Up tops the table. +2 HP, 2 across the glasses.');
  });

  it('walks a house night onto the felt with both health totals', async () => {
    const { COMBAT_CATALOG } = await import('@/lib/combat/catalog');
    const { OPPONENT_GOONS } = await import('@/data/opponentRoster');
    const { packHouseLog } = await import('@/lib/replay/codec');
    const { HOUSE_ENGINE_VERSION } = await import('@/lib/houseEngine');
    const playerIds = COMBAT_CATALOG.slice(0, 8).map((card) => card.id);
    const opponentIds = OPPONENT_GOONS.slice(0, 4).map((card) => card.id);
    const log = packHouseLog({
      seed: 11,
      engine: HOUSE_ENGINE_VERSION,
      deal: {
        player_ids: playerIds, opponent_ids: opponentIds, difficulty: 'easy', rule: 'standard', modifier: null,
      },
      names: ['Ada', 'Chuck'],
      actions: [{ t: 'mulligan', toss: [] }, { t: 'concede' }],
    });
    expect(log?.walk).toBe('house');
    await act(async () => {
      root.render(<ReplayPlayer target={{ log }} onClose={() => {}} />);
    });
    expect(host.querySelector('[data-replay-root]')?.getAttribute('data-frame')).toBe('0');
    expect(host.textContent).toMatch(/Ada/);
    expect(host.textContent).toMatch(/Chuck/);
    expect(host.textContent).toMatch(/left in the deck/);
    expect(host.textContent).toMatch(/Beat 1 of /);
    await act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent === 'On a beat').click(); });
    expect(host.querySelector('[data-replay-root]')?.getAttribute('data-frame')).toBe('1');
  });

  it('does not flip Starred state when starReplay rejects', async () => {
    loadReplayMock.mockResolvedValue({ id: 'r2', starred: false, log: null });
    starReplayMock.mockRejectedValue(new Error('network'));

    await act(async () => {
      root.render(<ReplayPlayer target={{ id: 'r2' }} onClose={() => {}} />);
    });
    // Render with valid minimal meta via loadReplay returning log
    loadReplayMock.mockResolvedValue({ id: 'r2', starred: false, log: { v: 1 } });
    await act(async () => {
      root.render(<ReplayPlayer target={{ id: 'r2-retry' }} onClose={() => {}} />);
    });
    await act(async () => { await Promise.resolve(); });

    const starBtn = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Star it');
    expect(starBtn).toBeDefined();
    expect(starBtn.getAttribute('aria-pressed')).toBe('false');

    await act(async () => { starBtn.click(); });
    await act(async () => { await Promise.resolve(); });

    expect(starBtn.textContent).toBe('Star it');
    expect(starBtn.getAttribute('aria-pressed')).toBe('false');
    expect(words()).toContain('Could not update star');
  });

  const button = (label) => [...host.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent) === label);
  const press = (label) => act(async () => { button(label).click(); });
  const key = (name) => act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true })); });
  const open = async (target) => {
    await act(async () => { root.render(<ReplayPlayer target={target} onClose={() => {}} />); });
    await act(async () => { await Promise.resolve(); });
  };
  const frameNow = () => host.querySelector('[data-replay-root]').getAttribute('data-frame');
  const caption = () => host.querySelector('[data-caption]').textContent;
  const words = () => [...host.querySelectorAll('[role="status"]')].map((node) => node.textContent).join(' ');

  // A tape of so many beats, drawn as it stands.
  const seatOf = (name) => ({ name, health: 20, field: [], hand: [], taunt: null });
  const tape = (beats) => ({
    frames: Array.from({ length: beats }, (_, index) => ({
      log: Array.from({ length: index + 1 }, (_row, row) => `Line ${row}.`),
      seats: { a: seatOf('Ada'), b: seatOf('Bea') },
    })),
  });

  // A dealt fight as the board packs it: a card played, a turn ended, a concede.
  const houseNight = async () => {
    const { packHouseLog } = await import('@/lib/replay/codec');
    const { createHouseFight, applyHouseIntent } = await import('@/lib/houseBattle');
    const { rewardCatalog } = await import('@/lib/houseCards');
    const { HOUSE_ENGINE_VERSION: engine } = await import('@/lib/houseEngine');
    const deal = {
      player_ids: [1, 3, 5, 9, 10, 17, 40, 41, 44, 30], opponent_ids: [101, 102, 103, 104, 105, 106, 108, 2],
      difficulty: 'hard', rule: 'standard', modifier: null,
    };
    const cards = (ids) => ids.map((id) => rewardCatalog().find((card) => card.id === id));
    const fight = createHouseFight({
      seed: 26, engine, playerCards: cards(deal.player_ids), opponentCards: cards(deal.opponent_ids),
      difficulty: 'hard', ruleId: 'standard', nightly: null,
    });
    const dealt = applyHouseIntent(fight, { t: 'mulligan', toss: [] }).state;
    const play = dealt.player.hand
      .map((card) => ({ t: 'play', i: card.instanceId }))
      .find((intent) => applyHouseIntent(dealt, intent).ok);
    const log = packHouseLog({
      seed: 26, engine, deal, names: ['Ada', 'Chuck'],
      actions: [{ t: 'mulligan', toss: [] }, play, { t: 'end' }, { t: 'concede' }],
    });
    expect(log?.walk).toBe('house');
    return log;
  };

  it('opens a dealt fight on the deal, with nothing said yet', async () => {
    await open({ log: await houseNight() });
    expect(frameNow()).toBe('0');
    expect(caption()).toBe('');
  });

  it("shows Chuck's turn a beat at a time, each with its words", async () => {
    await open({ log: await houseNight() });
    const said = [];
    for (let i = Number(host.querySelector('#replay-scrub').max); i > 0; i -= 1) {
      await press('On a beat');
      said.push(caption());
    }
    expect(said.some((line) => /^Chuck plays /.test(line))).toBe(true);
    expect(said.at(-1)).toBe('Ada concedes. That is a loss.');
    // More beats than the four moves the player made.
    expect(said.length).toBeGreaterThan(5);
  });

  it('plays the log it was handed at once, and asks the bar only whose it is', async () => {
    let answer;
    loadReplayMock.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    await open({ id: 'r9', log: tape(3) });
    expect(host.querySelector('.felt-table')).not.toBeNull();
    expect(button('Star it')).toBeUndefined();
    await press('On a beat');
    await act(async () => { answer({ ok: true, id: 'r9', mine: true, starred: false, log: tape(5) }); });
    expect(loadReplayMock).toHaveBeenCalledWith({ id: 'r9', code: undefined });
    expect(button('Star it')).toBeDefined();
    // The tape in play is not swapped for the bar's copy of it.
    expect(frameNow()).toBe('1');
    expect(host.querySelector('#replay-scrub').max).toBe('2');
  });

  it('loses only the star and share row when the bar cannot be reached over a tape it already has', async () => {
    loadReplayMock.mockResolvedValue({ ok: false, error: 'unreachable' });
    await open({ id: 'r9', log: tape(3) });
    expect(host.querySelector('.felt-table')).not.toBeNull();
    expect(button('Star it')).toBeUndefined();
    expect(words()).toBe('Line 0.');
  });

  // Watch it back is pressed as the result lands, with the save still out: the
  // tape plays, and the star and the shares come once there is a row for them.
  it('offers the star once a save that was still out has its row, without touching the tape', async () => {
    let save;
    loadReplayMock.mockResolvedValue({ ok: true, id: 'r10', mine: true, starred: false, log: tape(5) });
    await open({ id: null, log: tape(3), saving: new Promise((resolve) => { save = resolve; }) });
    expect(loadReplayMock).not.toHaveBeenCalled();
    await press('On a beat');
    await act(async () => { save('r10'); });
    expect(loadReplayMock).toHaveBeenCalledWith({ id: 'r10' });
    expect(button('Star it')).toBeDefined();
    expect(frameNow()).toBe('1');
    expect(host.querySelector('#replay-scrub').max).toBe('2');
  });

  it('plays on without the star when that save did not take', async () => {
    await open({ id: null, log: tape(3), saving: Promise.resolve(null) });
    expect(loadReplayMock).not.toHaveBeenCalled();
    expect(host.querySelector('.felt-table')).not.toBeNull();
    expect(button('Star it')).toBeUndefined();
    expect(words()).toBe('Line 0.');
  });

  it('asks for nothing when the target is only a log', async () => {
    await open({ log: tape(2) });
    expect(loadReplayMock).not.toHaveBeenCalled();
  });

  it.each([
    ['unreachable', 'Could not reach the bar for that tape. Try again in a moment.'],
    ['server', 'Could not reach the bar for that tape. Try again in a moment.'],
    ['auth', 'Could not reach the bar for that tape. Try again in a moment.'],
    [undefined, 'Could not reach the bar for that tape. Try again in a moment.'],
    ['missing', 'That night is gone, or it is not shared any more.'],
    ['slow', 'The bar is busy. Try that tape again in a moment.'],
    ['private', 'That night is not yours to watch.'],
    ['incompatible', 'This night was dealt by an older engine. It will not play back.'],
  ])('says what went wrong with a tape that would not load: %s', async (error, line) => {
    loadReplayMock.mockResolvedValue({ ok: false, error });
    await open({ id: 'r3' });
    expect(words()).toBe(line);
  });

  it('offers the star and the shares to the player whose night it is, and to nobody else', async () => {
    loadReplayMock.mockResolvedValue({ ok: true, id: 'r4', mine: true, starred: false, log: tape(2) });
    await open({ id: 'r4' });
    for (const label of ['Star it', 'Followers can watch', 'Share the night']) expect(button(label), label).toBeDefined();

    loadReplayMock.mockResolvedValue({ ok: true, id: 'r5', mine: false, starred: true, log: tape(2) });
    await open({ code: 'abc' });
    expect(host.querySelector('.felt-table')).not.toBeNull();
    for (const label of ['Star it', 'Starred', 'Followers can watch', 'Share the night']) expect(button(label), label).toBeUndefined();
  });

  // Until the database says whose night it is (replay_open before 20261228160000),
  // the row is drawn for everybody and the refusal has to say why.
  it.each([
    ['missing', 'Only the player whose night it is can star or share it.'],
    ['auth', 'Sign in to star or share a night.'],
  ])('says plainly why a star or a share was refused: %s', async (error, line) => {
    loadReplayMock.mockResolvedValue({ ok: true, id: 'r6', starred: false, log: tape(2) });
    starReplayMock.mockResolvedValue({ ok: false, error });
    shareReplayMock.mockResolvedValue({ ok: false, error });
    for (const label of ['Star it', 'Followers can watch', 'Share the night']) {
      await open({ id: `r6-${label}` });
      await press(label);
      expect(words(), label).toContain(line);
    }
  });

  it('does not tell the owner the night is somebody else\'s when the bar has let it go', async () => {
    loadReplayMock.mockResolvedValue({ ok: true, id: 'r7', mine: true, starred: false, log: tape(2) });
    starReplayMock.mockResolvedValue({ ok: false, error: 'missing' });
    await open({ id: 'r7' });
    await press('Star it');
    expect(words()).toContain('The bar does not have this night any more.');
  });

  it('starts over when played from the last beat, by the button and by the space bar', async () => {
    await open({ log: tape(3) });
    await press('On a beat');
    await press('On a beat');
    expect(frameNow()).toBe('2');
    await press('Play the night');
    expect(frameNow()).toBe('0');
    expect(button('Pause')).toBeDefined();
    await press('Pause');

    await key('ArrowRight');
    await key('ArrowRight');
    expect(frameNow()).toBe('2');
    await key(' ');
    expect(frameNow()).toBe('0');
    expect(button('Pause')).toBeDefined();
  });

  it('stays on the first beat when the arrows are pressed before the tape is in', async () => {
    let answer;
    loadReplayMock.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    await open({ id: 'r8' });
    await key('ArrowRight');
    expect(frameNow()).toBe('0');
    await act(async () => { answer({ ok: true, id: 'r8', log: tape(3) }); });
    expect(frameNow()).toBe('0');
    expect(host.querySelector('.felt-table')).not.toBeNull();
  });

  // On a phone the heading is off the top by the time the star is in reach.
  it('answers a star or a share beside the control, and a tape that did not load under the heading', async () => {
    const after = (one, two) => Boolean(one.compareDocumentPosition(two) & Node.DOCUMENT_POSITION_FOLLOWING);
    const line = (text) => [...host.querySelectorAll('[role="status"]')].find((node) => node.textContent.startsWith(text));
    loadReplayMock.mockResolvedValue({ ok: true, id: 'r11', mine: true, starred: false, log: tape(2) });
    starReplayMock.mockResolvedValue({ ok: false, error: 'slow' });
    await open({ id: 'r11' });
    await press('Star it');
    expect(after(host.querySelector('#replay-scrub'), line('The bar needs a minute.'))).toBe(true);
    loadReplayMock.mockResolvedValue({ ok: false, error: 'missing' });
    await open({ id: 'r12' });
    expect(after(line('That night is gone'), button('Play the night'))).toBe(true);
  });

  // Every beat deals or clears something, and a row that wrapped moved the
  // controls under the finger.
  it('keeps each side to one row, and says every card by name', async () => {
    const card = (n) => ({ instanceId: `c${n}`, id: n, name: `Bear ${n}`, type: 'action', attack: 2, defense: 3, currentHp: 1, ability: null });
    const seats = { a: { ...seatOf('Ada'), hand: Array.from({ length: 10 }, (_, n) => card(n + 1)), field: [card(20)] }, b: seatOf('Bea') };
    await open({ log: { frames: [{ log: ['Line 0.'], seats }] } });
    const hand = host.querySelector('[data-row="hand"]');
    expect(hand.className).not.toMatch(/flex-wrap/);
    expect(hand.children).toHaveLength(10);
    expect(host.querySelector('[data-row="a"] .sr-only').textContent).toBe('Bear 20. 2 attack, 1 of 3 HP.');
    expect(host.querySelector('[data-row="a"] [aria-hidden]')).not.toBeNull();
  });

  // Every bear has a move of its own, in the nights dealt since and in no other.
  describe('the moves', () => {
    const CARDS = rewardCatalog();
    const saysAMove = (line) => Object.values(BEAR_MOVES).some(({ name }) => line.includes(`: ${name}. `));

    /** Every beat of a tape: its line, and each card with its words and its face. */
    const watch = async (log) => {
      await open({ log });
      const beats = [];
      const look = () => beats.push({
        line: caption(),
        size: host.querySelector('[data-caption]').className,
        cards: [...host.querySelectorAll('[data-row] li')].map((item) => ({
          words: item.querySelector('.sr-only').textContent,
          name: item.querySelector('[data-attack]').textContent,
          face: item.querySelector('[data-attack]').dataset.move,
        })),
      });
      look();
      for (let left = Number(host.querySelector('#replay-scrub').max); left > 0; left -= 1) {
        await press('On a beat');
        look();
      }
      return beats;
    };

    /** A house fight to its end, on a table of rules, by whoever takes any legal move. */
    const night = (engine, seed) => {
      const { pick } = dice(seed);
      const ids = (size) => Array.from({ length: size }, () => pick(CARDS.filter((card) => card.type === 'action')).id);
      const deal = { player_ids: ids(10), opponent_ids: ids(8), difficulty: 'normal', rule: 'standard', modifier: null };
      const cards = (list) => list.map((id) => CARDS.find((card) => card.id === id));
      const { state } = fuzzFight(seed, {
        engine,
        deal: () => createHouseFight({
          seed, engine, playerCards: cards(deal.player_ids), opponentCards: cards(deal.opponent_ids),
          difficulty: 'normal', ruleId: 'standard', nightly: null,
        }),
      });
      return packHouseLog({ seed, engine, deal, names: ['Ada', 'Chuck'], kind: 'house', actions: state.actions });
    };

    /** A Pub Brawl the same way. */
    const brawl = (rules, seed) => {
      const { pick } = dice(seed);
      const deck = () => Array.from({ length: 10 }, () => pick(CARDS.filter((card) => card.type === 'action' && Number.isInteger(card.id) && card.id < 60)));
      const setup = { seed, deckA: deck(), deckB: deck(), rules, first: 'a' };
      let state = createMatch({ ...setup, nameA: 'Ada', nameB: 'Bea' });
      const actions = [];
      while (state.phase !== 'over' && actions.length < 200) {
        const seat = state.phase === 'mulligan' ? (state.mulligan.a ? 'b' : 'a') : state.turn;
        const legal = legalIntents(state, seat);
        const intent = legal.mulligan ? { type: 'mulligan', toss: [] } : pick([
          { type: 'end' },
          ...legal.play.map((instanceId) => ({ type: 'play', instanceId })),
          ...legal.moves.map((instanceId) => ({ type: 'move', instanceId })),
          ...legal.attackers.flatMap(({ id, targets }) => targets.map((targetId) => ({ type: 'attack', attackerId: id, targetId }))),
        ]);
        state = applyIntent(state, { seat, intent }).state;
        actions.push({ seat, intent });
      }
      return packLog({ ...setup, names: ['Ada', 'Bea'], actions });
    };

    const noMoves = (beats) => {
      for (const { line, cards } of beats) {
        expect(saysAMove(line), line).toBe(false);
        for (const { words: said, face } of cards) {
          expect(face).toBeUndefined();
          expect(said).not.toMatch(/\((Passive|Conditional|Activated)/);
        }
      }
    };

    it('are on every bear of a house night dealt with them, and told as they go off', async () => {
      const beats = await watch(night(HOUSE_ENGINE_VERSION, 8));
      const told = beats.filter(({ line }) => saysAMove(line));
      expect(told.length).toBeGreaterThan(5);
      for (const { line } of told) expect(line).toMatch(/^[^:]+: .+\. .+\.$/);
      const shown = beats.flatMap(({ cards }) => cards);
      for (const { name, words: said, face } of shown) {
        const move = moveFor(CARDS.find((card) => card.name === name));
        expect(face, name).toContain(`${move.name}, ${moveKind(move)}`);
        expect(said, name).toContain(moveRules(move));
      }
      // One that has been pressed rests until its next turn.
      expect(shown.some(({ face }) => face.endsWith('spent'))).toBe(true);
      expect(shown.some(({ face }) => face.endsWith('at rest'))).toBe(true);
    });

    it('are nowhere in a house night dealt before there were any', async () => {
      const beats = await watch(night(3, 8));
      expect(beats.length).toBeGreaterThan(20);
      noMoves(beats);
    });

    it('get a beat each in a Pub Brawl, after the swing or the card that set them off', async () => {
      const log = brawl(matchRules(null), 4);
      const { frames } = playLog(log);
      const beats = await watch(log);
      const told = beats.filter(({ line }) => saysAMove(line));
      expect(told.length).toBeGreaterThan(5);
      expect(beats.length).toBeGreaterThan(frames.length);
      // Every swing at a bear is still said, though what it set off came after it.
      // The blow that ends the night is the winner's line, as it always was.
      const swings = frames.slice(1, -1).flatMap((frame, at) => frame.log.filter((line) => (
        / (hits|unstuffs) /.test(line) && !frames[at].log.includes(line)
      )));
      expect(swings.length).toBeGreaterThan(5);
      const lines = beats.map(({ line }) => line);
      for (const swing of swings) expect(lines).toContain(swing);
      const answered = beats.findIndex(({ line }, at) => at > 0 && saysAMove(line) && / (hits|unstuffs) /.test(lines[at - 1]));
      expect(answered).toBeGreaterThan(0);
    });

    it('leave a Pub Brawl from before them as it was, a beat for every press', async () => {
      const log = brawl(pvpRules(null), 4);
      const beats = await watch(log);
      expect(beats).toHaveLength(playLog(log).frames.length);
      noMoves(beats);
    });

    it('count on the badge of a bear on the table, by name, and not on a card in the hand', async () => {
      const lender = Object.entries(BEAR_MOVES).find(([, move]) => move.might && move.if === 'low');
      const bear = { instanceId: 'c1', id: lender[0], name: 'Lender', type: 'action', attack: 2, defense: 3, currentHp: 3, ability: 'none', move: lender[0] };
      const seats = { a: { ...seatOf('Ada'), health: 5, field: [bear], hand: [{ ...bear, instanceId: 'c2' }] }, b: seatOf('Bea') };
      await open({ log: { frames: [{ log: ['Line 0.'], seats }] } });
      const attack = 2 + lender[1].might;
      const card = (row) => host.querySelector(`[data-row="${row}"] li`);
      expect(card('a').querySelector('[data-attack]').dataset.attack).toBe(String(attack));
      expect(card('a').textContent).toContain(`${attack} attack (+${lender[1].might} from its own move), 3 of 3 HP.`);
      expect(card('hand').querySelector('[data-attack]').dataset.attack).toBe('2');
    });

    it('set a long line smaller, in the room a short one has', async () => {
      const line = (length) => ({ frames: [{ log: ['x'.repeat(length)], seats: { a: seatOf('Ada'), b: seatOf('Bea') } }] });
      const sizes = [];
      for (const length of [90, 91, 150, 151]) sizes.push((await watch(line(length)))[0].size);
      expect(sizes[0]).toMatch(/ text-sm$/);
      expect(sizes[1]).toContain('text-xs');
      expect(sizes[2]).toBe(sizes[1]);
      expect(sizes[3]).toContain('text-[0.6875rem]');
      for (const size of sizes) expect(size).toContain('min-h-[3.75rem]');
    });
  });

  it('offers nothing to press while there is no tape to play', async () => {
    loadReplayMock.mockResolvedValue({ ok: false, error: 'unreachable' });
    await open({ id: 'r3' });
    for (const label of ['Play the night', 'Back a beat', 'On a beat']) expect(button(label).disabled, label).toBe(true);
    expect(host.querySelector('#replay-scrub').disabled).toBe(true);
    await key(' ');
    expect(button('Pause')).toBeUndefined();
    await open({ log: tape(2) });
    for (const label of ['Play the night', 'Back a beat', 'On a beat']) expect(button(label).disabled, label).toBe(false);
  });
});
