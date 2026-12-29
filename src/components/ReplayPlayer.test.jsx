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
vi.mock('@/components/TeddyCard', () => ({ default: ({ teddy }) => <div>{teddy.name}</div> }));

import ReplayPlayer from './ReplayPlayer';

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
