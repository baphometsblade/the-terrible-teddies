import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/seasons', async (importOriginal) => ({
  ...(await importOriginal()),
  isCardAvailable: () => true,
  refreshPackSeasons: () => Promise.resolve(),
}));
vi.mock('@/utils/supabaseClient', () => ({
  supabase: {
    auth: { getSession: () => Promise.resolve({ data: { session: net.signedIn ? { user: { id: 'me' } } : null } }) },
    channel: () => ({ on: () => ({ subscribe: () => ({}) }), unsubscribe: () => {} }),
    removeChannel: () => {},
  },
}));
vi.mock('@/stores/gameStore', async (importOriginal) => ({
  ALL_CARDS: (await importOriginal()).ALL_CARDS,
  useGameStore: (sel) => sel({
    playerName: 'Fresh Meat',
    ownedCards: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    currentDeck: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    savedDecks: [],
    recordLiveBrawl: net.record,
  }),
}));

const net = vi.hoisted(() => ({
  ghost: null, signedIn: false, answer: null, sent: [], push: null, social: null, copied: true, record: null, left: false,
}));
vi.mock('@/lib/pvp/client', async (importOriginal) => ({
  ...(await importOriginal()),
  pvpPost: async (fn, body) => {
    net.sent.push({ fn, ...body });
    const own = net.answer?.(fn, body);
    if (own) return own;
    if (body.op === 'leave') net.left = true;
    if (body.op === 'join') net.left = false;
    if (body.op === 'leave') return { ok: true };
    return net.left ? { ok: true, status: 'left' } : { ok: true, status: 'waiting', offerGhost: true, rating: 1000 };
  },
  watchViews: (user, onView, onLive) => {
    net.push = onView;
    onLive(true);
    return () => { net.push = null; };
  },
}));
vi.mock('@/lib/social/client', async (importOriginal) => ({
  ...(await importOriginal()),
  drawGhost: async () => net.ghost,
  loadSocial: async () => net.social || { ok: false, reason: 'auth' },
}));
vi.mock('@/lib/social/victoryCard', async (importOriginal) => ({
  ...(await importOriginal()),
  copyText: async () => net.copied,
}));

// Whether the save may take the match is pub/pubBook.test.js.
vi.mock('./pub/pubBook', () => ({ takeMatch: () => true }));

import { cardsFor } from '@/lib/pvp/decks';
import { GIVE_UP_MS } from '@/lib/pvp/client';
import { applyIntent, createMatch, matchRules, projectFor } from '@/lib/combat/engine';
import PubBrawl from './PubBrawl';
import { INVITE_TTL_MS } from '@/lib/pvp/timing';
import { INVITE, QUEUE_LOST, QUEUE_STUCK, TABLE } from './pub/pubLines';

const DECK = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const CODE = '0a1b2c3d4e';

/** A real match, seen from the first seat, as the functions send it. */
const table = ({ id = 'm-1', kept = true, deal = {} } = {}) => {
  let state = createMatch({
    seed: 9, deckA: cardsFor(DECK), deckB: cardsFor(DECK), nameA: 'Fresh Meat', nameB: 'DreadBear',
    rules: { id: 'standard', hp: 0, energy: 0, damage: 0 }, first: 'a', ...deal,
  });
  const move = (seat, intent) => {
    const next = applyIntent(state, { seat, intent });
    if (next.ok) state = next.state;
    return next;
  };
  if (kept) for (const seat of ['a', 'b']) move(seat, { type: 'mulligan', toss: [] });
  return {
    move,
    view: (more, seat = 'a') => ({
      ...projectFor(state, seat), matchId: id, kind: 'ladder', night: null, servedAt: Date.now(),
      deadline: new Date(Date.now() + 60_000).toISOString(), opponentAway: false, yourRating: 1000, opponentRating: 1040,
      yourDelta: state.phase === 'over' ? (state.winner === 'a' ? 12 : -22) : null, ...more,
    }),
  };
};

describe('PubBrawl layout', () => {
  let host;
  let root;

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Object.assign(net, {
      ghost: null, signedIn: false, answer: null, sent: [], push: null, social: null, copied: true, record: vi.fn(() => null), left: false,
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
  });

  // It was a column of 36rem on every screen. The lobby and the end use the
  // width of a desktop now; the table lays itself over the window.
  it('centres the lobby across a desktop', async () => {
    await act(async () => {
      root.render(<PubBrawl onLeave={() => {}} onGhost={() => {}} />);
    });
    const screen = host.querySelector('[data-screen="pub"]');
    expect(screen).not.toBeNull();
    const classes = screen.className.split(/\s+/);
    expect(classes).toContain('mx-auto');
    expect(classes).toContain('w-full');
    expect(classes).toContain('max-w-5xl');
    expect(host.querySelector('h1')?.textContent).toBe('Pub Brawl');
  });

  // The board plays these when the server will not lock the deal. Without them
  // the player fought a house crew under the rival's name.
  it('takes the ghost\'s own cards to the board with the ticket', async () => {
    const deck = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    net.ghost = {
      ok: true, match_id: 'm-1', rival_name: 'DreadBear', label: 'Saved deck', deck,
      rival_rating: 1050, your_rating: 1000, kind: 'ghost',
    };
    const onGhost = vi.fn();
    await act(async () => { root.render(<PubBrawl onLeave={() => {}} onGhost={onGhost} />); });
    const press = (label) => act(async () => {
      [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === label).click();
    });
    await press('Take a stool');
    await press('Nobody human. Fight a ghost.');
    expect(onGhost).toHaveBeenCalledTimes(1);
    const [ticket] = onGhost.mock.calls[0];
    expect(ticket).toMatchObject({ matchId: 'm-1', rivalName: 'DreadBear' });
    expect(ticket.cards.map((card) => card.id)).toEqual(deck);
    for (const card of ticket.cards) expect(card.name, `card ${card.id}`).toBeTruthy();
  });

  const draw = (props) => act(async () => {
    root.render(<PubBrawl onLeave={() => {}} onGhost={() => {}} {...props} />);
  });
  const named = (name) => [...document.querySelectorAll('button, [role="button"], a')]
    .find((node) => (node.getAttribute('aria-label') || node.textContent).trim() === name);
  const press = (name) => act(async () => {
    const node = named(name);
    if (!node) throw new Error(`no control called ${name}`);
    node.click();
  });
  const stage = () => host.querySelector('[data-pub-stage]').dataset.pubStage;
  const type = (label, value) => act(async () => {
    const field = [...host.querySelectorAll('label')].find((node) => node.textContent.trim().startsWith(label)).querySelector('input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  /** Signed in, with `game` already on the server, and the first answer read. */
  const seated = async (game, props) => {
    net.signedIn = true;
    net.answer = (fn, body) => (fn === 'pvp-queue' && body.op === 'status' ? { ok: true, view: game.view(), matchId: 'm-1', status: 'active' } : null);
    await draw(props);
  };

  it('takes a match up again after a reload, without the introduction', async () => {
    await seated(table());
    expect(stage()).toBe('table');
    expect(host.querySelector('[data-pub-table]').getAttribute('aria-label')).toBe('Match against DreadBear');
  });

  it('keeps a place in the queue across a reload', async () => {
    net.signedIn = true;
    net.answer = (fn, { op }) => (op === 'status' ? { ok: true, status: 'waiting', offerGhost: false, rating: 1100, waitMs: 61_000 } : null);
    await draw();
    expect(stage()).toBe('queue');
    expect(host.querySelector('[data-pub-wait]').textContent).toContain('1:01');
  });

  // The queue's row goes on naming the last match, so its end was a screen a
  // player could be shown, and paid for, a second time.
  it('leaves a finished match alone', async () => {
    const game = table();
    game.move('a', { type: 'forfeit' });
    await seated(game);
    expect(stage()).toBe('lobby');
    expect(net.record).not.toHaveBeenCalled();
    await act(async () => { net.push(game.view()); });
    expect(stage()).toBe('lobby');
    expect(net.record).not.toHaveBeenCalled();
  });

  it('introduces a new match once, however many times it is pushed', async () => {
    net.signedIn = true;
    net.answer = (fn, { op }) => (op === 'status' ? { ok: true, status: 'empty' } : null);
    await draw();
    const game = table({ kept: false });
    await act(async () => { net.push(game.view()); });
    expect(stage()).toBe('reveal');
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 2100); }); });
    expect(stage()).toBe('table');
    game.move('b', { type: 'mulligan', toss: [] });
    await act(async () => { net.push(game.view()); });
    expect(stage()).toBe('table');
  });

  it('books a finished match once and shows what it did to the rating', async () => {
    const game = table();
    await seated(game);
    game.move('b', { type: 'forfeit' });
    net.social = { ok: true, rating: 1012 };
    const over = game.view();
    await act(async () => { net.push(over); });
    await act(async () => { net.push({ ...over, yourDelta: null }); });
    expect(stage()).toBe('over');
    expect(net.record).toHaveBeenCalledTimes(1);
    expect(net.record.mock.calls[0][0]).toMatchObject({ won: true });
    expect(host.textContent).toContain('+12');
    expect(host.querySelector('[data-pub-rating]').textContent).toContain('1012');
  });

  it('ignores a view older than the one on the table', async () => {
    const game = table();
    await seated(game);
    const old = game.view();
    game.move('a', { type: 'end' });
    await act(async () => { net.push(game.view()); });
    expect(host.querySelector('[data-turn]').dataset.turn).toBe('theirs');
    await act(async () => { net.push(old); });
    expect(host.querySelector('[data-turn]').dataset.turn).toBe('theirs');
  });

  it('asks before a forfeit, and Keep your stool sends nothing', async () => {
    await seated(table());
    await press('Forfeit');
    expect(document.querySelector('[role="dialog"]').textContent).toContain('10 ladder points');
    await press('Keep your stool');
    expect(document.querySelector('[role="dialog"]')).toBe(null);
    expect(net.sent.some((row) => row.intent?.type === 'forfeit')).toBe(false);
  });

  // App reads both: a fight taken on the ladder, or the ladder itself opened
  // over the queue, would drop the match with nothing said.
  it('says when a match is in play, and tells the app the moment one starts', async () => {
    const onMatch = vi.fn();
    const handle = { current: null };
    await draw({ onMatch, ref: handle });
    expect(handle.current.inMatch()).toBe(false);
    expect(onMatch).not.toHaveBeenCalled();
    await act(async () => { root.unmount(); });
    root = createRoot(host);
    await seated(table(), { onMatch, ref: handle });
    expect(handle.current.inMatch()).toBe(true);
    expect(onMatch).toHaveBeenCalledTimes(1);
  });

  // "← Menu" used to forfeit on the spot, and the loss it caused was never put
  // on this device's record.
  it('asks before leaving a live match, then books the loss and goes', async () => {
    const game = table();
    const onLeave = vi.fn();
    const handle = { current: null };
    await seated(game, { onLeave, ref: handle });
    await act(async () => { handle.current.requestLeave(); });
    expect(onLeave).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]').textContent).toContain('Leave the match?');
    net.answer = (fn, { intent }) => {
      if (intent?.type !== 'forfeit') return null;
      game.move('a', { type: 'forfeit' });
      return { ok: true, view: game.view() };
    };
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 450); }); });
    await press('Forfeit. That is a loss');
    expect(onLeave).toHaveBeenCalledTimes(1);
    expect(net.record).toHaveBeenCalledTimes(1);
    expect(net.record.mock.calls[0][0]).toMatchObject({ won: false });
  });

  // The question covers the table's own line, so a forfeit that drags has to
  // say so on the question itself.
  it('says a slow forfeit is still on its way', async () => {
    const game = table();
    await seated(game);
    await press('Forfeit');
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 450); }); });
    vi.useFakeTimers();
    try {
      net.answer = (fn, body) => (body.op === 'act' ? new Promise(() => {}) : null);
      await press('Forfeit. That is a loss');
      const asked = () => host.querySelector('[role="dialog"]').textContent;
      expect(asked()).not.toContain(TABLE.asking);
      await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
      expect(asked()).toContain(TABLE.asking);
      await act(async () => { await vi.advanceTimersByTimeAsync(13_000); });
      expect(asked()).toContain(TABLE.unsent);
    } finally {
      vi.useRealTimers();
    }
  });

  // The first bear in this deck with a move to press is Fluffy, the third card.
  it('asks the bar for a bear\'s own move, and says itself why one is shut', async () => {
    const game = table({ deal: { rules: matchRules({ id: 'standard', hp: 0, energy: 6, damage: 0 }), preserveOrder: true } });
    game.move('a', { type: 'play', instanceId: 'a-3' });
    game.move('a', { type: 'end' });
    game.move('b', { type: 'play', instanceId: 'b-1' });
    game.move('b', { type: 'end' });
    await seated(game);
    net.answer = (fn, { op, intent }) => {
      if (op !== 'act') return null;
      expect(game.move('a', intent).ok).toBe(true);
      return { ok: true, view: game.view() };
    };
    await act(async () => { host.querySelector('[data-pub-card="a-3"] [role="button"]').click(); });
    const button = () => host.querySelector('[data-move-button]');
    await act(async () => { button().click(); });
    expect(net.sent.filter((row) => row.op === 'act').map((row) => row.intent)).toEqual([{ type: 'move', instanceId: 'a-3' }]);
    expect(host.querySelector('[role="log"]').textContent).toContain('Double or Nothing');
    expect(host.querySelector('[data-pub-table]').textContent).not.toContain('Done for this turn.');
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 450); }); });
    await act(async () => { button().click(); });
    expect(host.querySelector('[data-pub-table]').textContent).toContain('Done for this turn.');
    expect(net.sent.filter((row) => row.op === 'act')).toHaveLength(1);
  });

  it('gives up a place in the queue on the way out, without a question', async () => {
    const onLeave = vi.fn();
    const handle = { current: null };
    await draw({ onLeave, ref: handle });
    await press('Take a stool');
    await act(async () => { handle.current.requestLeave(); });
    await act(async () => {});
    expect(onLeave).toHaveBeenCalledTimes(1);
    expect(net.sent.at(-1)).toMatchObject({ fn: 'pvp-queue', op: 'leave', giveUp: true });
  });

  it('stays in the pub when Back cannot confirm the stool was given up', async () => {
    net.answer = (fn, body) => {
      if (body.op === 'leave') return { ok: true, status: 'claimed' };
      if (body.op === 'status' && net.sent.some((row) => row.op === 'leave')) {
        return { ok: false, error: 'unreachable' };
      }
      if (body.op === 'join') return { ok: true, status: 'waiting', waitMs: 0, rating: 1000, enqueued_at: '2027-01-01T00:00:00Z' };
      return null;
    };
    const onLeave = vi.fn();
    const handle = { current: null };
    await draw({ onLeave, ref: handle });
    await press('Take a stool');
    await act(async () => { handle.current.requestLeave(); });
    await act(async () => {});
    expect(onLeave).not.toHaveBeenCalled();
    expect(stage()).toBe('queue');
    expect(host.textContent).toContain(QUEUE_STUCK);
  });

  it('cancels a claimed stool when the player leaves the queue', async () => {
    await draw();
    await press('Take a stool');
    expect(stage()).toBe('queue');
    await press('Leave the queue');
    expect(net.sent.at(-1)).toMatchObject({ fn: 'pvp-queue', op: 'leave', giveUp: true });
    expect(stage()).toBe('lobby');
  });

  it('stays on the stool when a cancel finds it claimed', async () => {
    net.answer = (fn, body) => {
      if (body.op === 'leave') return { ok: true, status: 'claimed' };
      if (body.op === 'status') return { ok: true, status: 'claimed', waitMs: 0, rating: 1000 };
      if (body.op === 'join') return { ok: true, status: 'waiting', waitMs: 0, rating: 1000, enqueued_at: '2027-01-01T00:00:00Z' };
      return null;
    };
    await draw();
    await press('Take a stool');
    expect(stage()).toBe('queue');
    await press('Leave the queue');
    expect(stage()).toBe('queue');
    expect(host.textContent).toContain(QUEUE_STUCK);
  });

  it('stays on the stool when the look after a claimed cancel fails', async () => {
    net.answer = (fn, body) => {
      if (body.op === 'leave') return { ok: true, status: 'claimed' };
      if (body.op === 'status' && net.sent.filter((row) => row.op === 'leave').length) {
        return { ok: false, error: 'unreachable' };
      }
      if (body.op === 'join') return { ok: true, status: 'waiting', waitMs: 0, rating: 1000, enqueued_at: '2027-01-01T00:00:00Z' };
      return null;
    };
    await draw();
    await press('Take a stool');
    expect(stage()).toBe('queue');
    await press('Leave the queue');
    expect(stage()).toBe('queue');
    expect(host.textContent).toContain(QUEUE_STUCK);
  });

  it('keeps looking for an invite even while the socket is up', async () => {
    vi.useFakeTimers();
    try {
      net.signedIn = true;
      net.answer = (fn, { op }) => (op === 'create' ? { ok: true, code: CODE, kind: 'friend' } : { ok: true, status: 'empty' });
      await draw();
      await act(async () => { await vi.advanceTimersByTimeAsync(10); });
      await press('Friend challenge');
      const before = net.sent.filter((row) => row.op === 'status').length;
      await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
      expect(net.sent.filter((row) => row.op === 'status').length).toBeGreaterThan(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says why a move was refused and looks at the table again', async () => {
    const game = table();
    await seated(game);
    let looked = 0;
    net.answer = (fn, body) => {
      if (body.op === 'sync') { looked += 1; return { ok: true, view: game.view() }; }
      return body.intent?.type === 'end' ? { ok: false, error: 'stale' } : null;
    };
    await press('End turn');
    expect(host.querySelector('[data-pub-table]').textContent).toContain(TABLE.stale);
    expect(looked).toBe(1);
    net.answer = () => ({ ok: false, error: 'unreachable' });
    await press('End turn');
    expect(host.querySelector('[data-pub-table]').textContent).toContain(TABLE.unsent);
    expect(stage()).toBe('table');
  });

  it('sends one move at a time', async () => {
    const game = table();
    await seated(game);
    let land;
    net.answer = (fn, body) => (body.op === 'act' ? new Promise((resolve) => { land = resolve; }) : null);
    await press('End turn');
    await press('End turn');
    expect(net.sent.filter((row) => row.intent?.type === 'end')).toHaveLength(1);
    game.move('a', { type: 'end' });
    await act(async () => { land({ ok: true, view: game.view() }); });
    expect(host.querySelector('[data-turn]').dataset.turn).toBe('theirs');
  });

  it('says when the line has dropped or they have stepped out, and stops when it is over', async () => {
    vi.useFakeTimers();
    try {
      const game = table();
      net.signedIn = true;
      let up = false;
      net.answer = (fn, { op }) => {
        if (op === 'sync') return up ? { ok: true, view: game.view({ opponentAway: true }) } : { ok: false, error: 'unreachable' };
        if (op === 'act') return { ok: false, error: 'unreachable' };
        return op === 'status' ? { ok: true, view: game.view(), status: 'active' } : null;
      };
      await draw();
      await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
      const felt = () => host.querySelector('[data-pub-table]').textContent;
      expect(felt()).toContain(TABLE.offline);
      up = true;
      await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
      expect(felt()).not.toContain(TABLE.offline);
      expect(felt()).toContain(TABLE.away);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says when the place in the queue is gone', async () => {
    vi.useFakeTimers();
    try {
      net.signedIn = true;
      let state = 'empty';
      net.answer = (fn, { op }) => {
        if (op === 'join') { state = 'waiting'; return { ok: true, status: 'waiting', rating: 1000 }; }
        return op === 'status' ? { ok: true, status: state } : null;
      };
      await draw();
      await act(async () => { await vi.advanceTimersByTimeAsync(10); });
      await press('Take a stool');
      expect(stage()).toBe('queue');
      state = 'empty';
      await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
      expect(stage()).toBe('lobby');
      expect(host.textContent).toContain(QUEUE_LOST);
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens an invite with a link to copy, and says so when it cannot', async () => {
    net.answer = (fn, { op }) => (op === 'create' ? { ok: true, code: CODE, kind: 'friend' } : null);
    await draw();
    await press('Friend challenge');
    expect(net.sent.at(-1)).toMatchObject({ fn: 'pvp-invite', op: 'create', kind: 'friend', rule: 'standard', deck: DECK });
    expect(host.querySelector('[data-pub-invite] input').value).toMatch(new RegExp(`/\\?pub=${CODE}$`));
    // The invite keeps the rule it was made with, whatever is picked after it.
    const terms = host.querySelector('[data-pub-terms]').textContent;
    expect(terms).toBe('House rule: House. Your deck: The one you fight with.');
    await act(async () => { host.querySelectorAll('input[type="radio"]')[1].click(); });
    expect(host.querySelector('[data-pub-terms]').textContent).toBe(terms);
    await press('Copy link');
    expect(host.textContent).toContain(INVITE.copied);
    net.copied = false;
    await press('Copy link');
    expect(host.textContent).toContain(INVITE.shown);
  });

  it('takes an invite down when its half hour is up', async () => {
    vi.useFakeTimers();
    try {
      net.answer = (fn, { op }) => (op === 'create' ? { ok: true, code: CODE, kind: 'friend' } : { ok: true, status: 'empty' });
      await draw();
      await press('Friend challenge');
      expect(host.querySelector('[data-pub-invite]')).not.toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(INVITE_TTL_MS); });
      expect(host.querySelector('[data-pub-invite]')).toBeNull();
      expect(host.textContent).toContain(INVITE.expired);
    } finally {
      vi.useRealTimers();
    }
  });

  it('takes a whole link in the code box, says whose table it is and sits down', async () => {
    net.signedIn = true;
    net.answer = (fn, { op }) => {
      if (op === 'status') return { ok: true, status: 'empty' };
      if (op === 'preview') return { ok: true, code: CODE, name: 'DreadBear', rules: { id: 'rough' } };
      return op === 'accept' ? { ok: false, error: 'taken' } : null;
    };
    await draw();
    await type('Invite code', `https://terribleteddies.vercel.app/?pub=${CODE}`);
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 400); }); });
    expect(host.querySelector('[data-pub-host]').textContent).toContain('DreadBear is waiting');
    await press('Sit at their table');
    expect(net.sent.at(-1)).toMatchObject({ fn: 'pvp-invite', op: 'accept', code: CODE });
    expect(host.textContent).toContain('Somebody else got to that stool first.');
  });

  const pause = (ms) => act(async () => { await new Promise((resolve) => { setTimeout(resolve, ms); }); });
  /** Both sides played on until this seat has a bear that can swing, on its own turn. */
  const untilSwing = (game) => {
    for (let turn = 0; turn < 12; turn += 1) {
      const view = game.view();
      if (view.turn === 'a' && view.legal.attackers.length) return view;
      const seat = view.turn;
      for (let next = game.view(null, seat); next.legal.play.length; next = game.view(null, seat)) {
        game.move(seat, { type: 'play', instanceId: next.legal.play[0] });
      }
      game.move(seat, { type: 'end' });
    }
    throw new Error('nobody could swing in twelve turns');
  };

  // The socket brings every move a second time, and the clear was tied to the
  // first: the numbers stayed on the cards, and the next hit drew nothing new.
  it('takes the numbers off the cards again, however often a view is sent', async () => {
    const game = table();
    const before = untilSwing(game);
    await seated(game);
    const [swing] = before.legal.attackers;
    game.move('a', { type: 'attack', attackerId: swing.id, targetId: swing.targets[0] });
    await act(async () => { net.push(game.view()); });
    expect(host.querySelectorAll('.fx-float').length).toBeGreaterThan(0);
    await act(async () => { net.push(game.view()); });
    await pause(1400);
    expect(host.querySelectorAll('.fx-float')).toHaveLength(0);
  });

  // Six taunts in thirty seconds is allowed, and each one put the bear down.
  it('keeps a bear aimed while the other side is only talking', async () => {
    const game = table();
    const before = untilSwing(game);
    await seated(game);
    const aimed = before.self.field.find((card) => card.instanceId === before.legal.attackers[0].id);
    const name = `Swing with ${aimed.name}`;
    await press(name);
    expect(named(name).getAttribute('aria-pressed')).toBe('true');
    expect(game.move('b', { type: 'emote', tauntId: 1 }).ok).toBe(true);
    await act(async () => { net.push(game.view()); });
    expect(named(name).getAttribute('aria-pressed')).toBe('true');
  });

  // On a phone the enlarged card lies over the player's own row, so the second
  // tap of a double tap hid the bears that had still to swing.
  it('does not take a double tap on a target for a wish to read it', async () => {
    const game = table();
    let before = untilSwing(game);
    const survivor = (view) => {
      for (const { id, targets } of view.legal.attackers) {
        const swing = view.self.field.find((card) => card.instanceId === id);
        const left = view.opponent.field.find((card) => targets.includes(card.instanceId) && card.currentHp > swing.attack);
        if (left) return { swing, left };
      }
      return null;
    };
    for (let i = 0; i < 6 && !survivor(before); i += 1) {
      game.move('a', { type: 'end' });
      before = untilSwing(game);
    }
    const { swing, left } = survivor(before);
    await seated(game);
    net.answer = (fn, { intent }) => {
      if (!intent || intent.type === 'heartbeat') return null;
      game.move('a', intent);
      return { ok: true, view: game.view() };
    };
    await press(`Swing with ${swing.name}`);
    const card = () => host.querySelector(`[data-pub-card="${left.instanceId}"]`);
    await act(async () => { card().querySelector('[data-lit="target"]').click(); });
    await act(async () => { card().click(); });
    expect(game.view().self.field.find((bear) => bear.instanceId === swing.instanceId)?.hasAttacked ?? true).toBe(true);
    expect(host.querySelector('[data-pub-look]')).toBeNull();
    await pause(450);
    await act(async () => { card().click(); });
    expect(host.querySelector('[data-pub-look]').textContent).toContain(left.name);
  });

  it('leaves the keyboard on the table after a card is played', async () => {
    const game = table();
    for (let i = 0; i < 8 && !(game.view().turn === 'a' && game.view().legal.play.length > 0); i += 1) game.move(game.view().turn, { type: 'end' });
    await seated(game);
    net.answer = (fn, { intent }) => {
      if (!intent || intent.type === 'heartbeat') return null;
      game.move('a', intent);
      return { ok: true, view: game.view() };
    };
    const card = host.querySelector('[data-hand-press]');
    await act(async () => {
      card.focus();
      card.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(net.sent.filter((row) => row.intent?.type === 'play')).toHaveLength(1);
    await pause(600);
    expect(card.isConnected).toBe(false);
    expect(document.activeElement).not.toBe(document.body);
    expect(host.querySelector('[data-pub-table]').contains(document.activeElement)).toBe(true);
  });

  it('books a match that ended before the player got out of it', async () => {
    const game = table();
    const onLeave = vi.fn();
    const handle = { current: null };
    await seated(game, { onLeave: () => { onLeave(); root.render(<p>menu</p>); }, ref: handle });
    await act(async () => { handle.current.requestLeave(); });
    await pause(450);
    game.move('b', { type: 'forfeit' });
    net.answer = (fn, body) => {
      if (body.op === 'act') return { ok: false, error: 'closed' };
      return body.op === 'sync' ? { ok: true, view: game.view() } : null;
    };
    await press('Forfeit. That is a loss');
    expect(onLeave).toHaveBeenCalledTimes(1);
    expect(net.record).toHaveBeenCalledTimes(1);
    expect(net.record.mock.calls[0][0]).toMatchObject({ won: true });
  });

  it('sits down when the bar had already found somebody as they left the queue', async () => {
    vi.useFakeTimers();
    try {
      net.signedIn = true;
      const game = table();
      let land;
      let calls = 0;
      net.answer = (fn, { op }) => {
        if (op === 'join') return { ok: true, status: 'waiting', rating: 1000 };
        if (op !== 'status') return null;
        calls += 1;
        return calls === 1 ? { ok: true, status: 'empty' } : new Promise((resolve) => { land = resolve; });
      };
      await draw();
      await act(async () => { await vi.advanceTimersByTimeAsync(10); });
      await press('Take a stool');
      await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
      expect(land).toBeTruthy();
      await press('Leave the queue');
      await act(async () => { land({ ok: true, status: 'active', view: game.view() }); });
      expect(stage()).toBe('table');
    } finally {
      vi.useRealTimers();
    }
  });

  it('finds the match it left even when a press got in first', async () => {
    net.signedIn = true;
    const game = table();
    let land;
    net.answer = (fn, { op }) => {
      if (op === 'status') return new Promise((resolve) => { land = resolve; });
      return op === 'create' ? { ok: false, error: 'busy' } : null;
    };
    let made;
    await draw();
    net.answer = (fn, { op }) => (op === 'create' ? new Promise((resolve) => { made = resolve; }) : null);
    await press('Friend challenge');
    await act(async () => { land({ ok: true, view: game.view(), matchId: 'm-1', status: 'active' }); });
    await act(async () => { made({ ok: false, error: 'busy' }); });
    expect(stage()).toBe('table');
  });

  it('finds the match that was being dealt as the page came back', async () => {
    vi.useFakeTimers();
    try {
      net.signedIn = true;
      const game = table();
      let answer = { ok: true, status: 'claimed', offerGhost: false, waitMs: 9_000 };
      net.answer = (fn, { op }) => (op === 'status' ? answer : null);
      await draw();
      await act(async () => { await vi.advanceTimersByTimeAsync(10); });
      answer = { ok: true, status: 'active', view: game.view() };
      await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
      expect(stage()).toBe('table');
    } finally {
      vi.useRealTimers();
    }
  });

  it('says nothing about a lost place while the ghost is being fetched', async () => {
    vi.useFakeTimers();
    try {
      net.signedIn = true;
      let left = false;
      net.answer = (fn, { op }) => {
        if (op === 'leave') { left = true; return new Promise(() => {}); }
        return op === 'status' ? { ok: true, status: left ? 'left' : 'waiting', offerGhost: true, rating: 1000 } : null;
      };
      await draw();
      await act(async () => { await vi.advanceTimersByTimeAsync(10); });
      expect(stage()).toBe('queue');
      await press('Nobody human. Fight a ghost.');
      await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
      expect(host.textContent).not.toContain(QUEUE_LOST);
      expect(stage()).toBe('queue');
    } finally {
      vi.useRealTimers();
    }
  });

  // The ladder can be open over the queue, and a fight taken there leaves the
  // pub: App asks for the stool back first (startBrawl).
  describe('a fight taken on the ladder over the queue', () => {
    const queued = async () => {
      const handle = { current: null };
      await draw({ ref: handle });
      expect(handle.current.seated()).toBe(false);
      await press('Take a stool');
      expect(handle.current.seated()).toBe(true);
      return handle;
    };
    const stand = async (handle) => {
      let up;
      await act(async () => { up = await handle.current.standUp(); });
      return up;
    };

    it('gives the stool up, once', async () => {
      const handle = await queued();
      expect(await stand(handle)).toBe(true);
      expect(net.sent.filter((row) => row.op === 'leave')).toHaveLength(1);
      expect(handle.current.seated()).toBe(false);
    });

    it('is off while the bar may still be holding the stool, and says so', async () => {
      net.answer = (fn, { op }) => (op === 'leave' ? { ok: false, error: 'unreachable' } : null);
      const handle = await queued();
      expect(await stand(handle)).toBe(false);
      expect(handle.current.seated()).toBe(true);
      expect(stage()).toBe('queue');
      expect(host.textContent).toContain(QUEUE_STUCK);
    });

    it('is off when a rival sat down before the stool was given up', async () => {
      net.signedIn = true;
      net.answer = (fn, { op }) => {
        if (op === 'status') return { ok: true, status: 'empty' };
        if (op === 'leave') net.push(table().view());
        return null;
      };
      const handle = await queued();
      expect(await stand(handle)).toBe(false);
      expect(handle.current.inMatch()).toBe(true);
    });

    // The bar answers ok to a leave that changed nothing: it only lets go of a
    // stool that is still waiting (pvp_leave_queue).
    it('is off when the bar had a rival for the stool already, and shows the match', async () => {
      net.answer = (fn, { op }) => (op === 'status' ? { ok: true, status: 'matched', view: table().view() } : null);
      const handle = await queued();
      expect(await stand(handle)).toBe(false);
      expect(handle.current.inMatch()).toBe(true);
    });

    it('is off while a rival is sitting down', async () => {
      net.answer = (fn, { op }) => (op === 'status' ? { ok: true, status: 'claimed', waitMs: 9_000 } : null);
      const handle = await queued();
      expect(await stand(handle)).toBe(false);
      expect(stage()).toBe('queue');
      expect(handle.current.seated()).toBe(true);
    });

    // The answer lands on the server whether or not the player is still here.
    it('waits for a stool still being asked for, then gives it up', async () => {
      let land;
      net.answer = (fn, { op }) => (op === 'join' ? new Promise((resolve) => { land = resolve; }) : null);
      const handle = { current: null };
      await draw({ ref: handle });
      await press('Take a stool');
      expect(handle.current.seated()).toBe(true);
      let up;
      await act(async () => { handle.current.standUp().then((free) => { up = free; }); });
      expect(net.sent.some((row) => row.op === 'leave')).toBe(false);
      await act(async () => { land({ ok: true, status: 'waiting', offerGhost: true, rating: 1000 }); });
      expect(net.sent.filter((row) => row.op === 'leave')).toHaveLength(1);
      expect(up).toBe(true);
    });

    it('is off for a player who has walked away from the queue since', async () => {
      let land;
      const handle = await queued();
      net.answer = (fn, { op }) => (op === 'leave' ? new Promise((resolve) => { land ||= resolve; }) : null);
      let up;
      await act(async () => { handle.current.standUp().then((free) => { up = free; }); });
      await press('Leave the queue');
      expect(stage()).toBe('lobby');
      net.left = true;
      await act(async () => { land({ ok: true }); });
      expect(up).toBe(false);
    });
  });

  // "← Menu" with the stool still being asked for left it held, with nobody at it.
  it('gives up a stool that was still being asked for when the player went to the menu', async () => {
    let land;
    net.answer = (fn, { op }) => (op === 'join' ? new Promise((resolve) => { land = resolve; }) : null);
    const handle = { current: null };
    await draw({ ref: handle });
    await press('Take a stool');
    await act(async () => { handle.current.requestLeave(); });
    expect(net.sent.some((row) => row.op === 'leave')).toBe(false);
    await act(async () => { land({ ok: true, status: 'waiting', offerGhost: true, rating: 1000 }); });
    expect(net.sent.at(-1)).toMatchObject({ fn: 'pvp-queue', op: 'leave' });
  });

  describe('while a ghost is being fetched', () => {
    const GHOST = {
      ok: true, match_id: 'm-9', rival_name: 'DreadBear', label: 'Saved deck', deck: DECK,
      rival_rating: 1050, your_rating: 1000, kind: 'ghost',
    };
    const fetching = async (props) => {
      let land;
      net.ghost = new Promise((resolve) => { land = resolve; });
      await draw(props);
      await press('Take a stool');
      await press('Nobody human. Fight a ghost.');
      return land;
    };

    // The fight is on the ladder, and leaving it is a loss.
    it('starts no fight for a player who has left the queue since', async () => {
      const onGhost = vi.fn();
      const land = await fetching({ onGhost });
      await press('Leave the queue');
      expect(stage()).toBe('lobby');
      await act(async () => { land(GHOST); });
      expect(onGhost).not.toHaveBeenCalled();
      expect(stage()).toBe('lobby');
    });

    it('starts no fight for a player who has gone back to the menu', async () => {
      const onGhost = vi.fn();
      const handle = { current: null };
      const land = await fetching({ onGhost, ref: handle, onLeave: () => { root.render(<p>menu</p>); } });
      await act(async () => { handle.current.requestLeave(); });
      await act(async () => { land(GHOST); });
      expect(onGhost).not.toHaveBeenCalled();
    });

    // A rival could sit down to the stool while the player fought the ghost.
    it('draws none while the bar may still be holding the stool', async () => {
      const onGhost = vi.fn();
      net.answer = (fn, { op }) => (op === 'leave' ? { ok: false, error: 'unreachable' } : null);
      const land = await fetching({ onGhost });
      await act(async () => { land(GHOST); });
      expect(onGhost).not.toHaveBeenCalled();
      expect(stage()).toBe('queue');
      expect(host.textContent).toContain(QUEUE_STUCK);
    });

    it('gives up on one that never comes, and the lobby works again', async () => {
      vi.useFakeTimers();
      try {
        await fetching();
        await act(async () => { await vi.advanceTimersByTimeAsync(GIVE_UP_MS + 100); });
        expect(stage()).toBe('lobby');
        await press('Take a stool');
        expect(stage()).toBe('queue');
      } finally {
        vi.useRealTimers();
      }
    });
  });

  // The lobby is back before the bar has heard of it, and a join sent past the
  // leave was undone by it.
  it('takes a new stool only once the old one is given up', async () => {
    let gone;
    net.answer = (fn, { op }) => (op === 'leave' ? new Promise((resolve) => { gone = resolve; }) : null);
    const joins = () => net.sent.filter((row) => row.op === 'join').length;
    await draw();
    await press('Take a stool');
    await press('Leave the queue');
    await press('Take a stool');
    expect(joins()).toBe(1);
    await act(async () => { gone({ ok: true }); });
    expect(joins()).toBe(2);
    expect(stage()).toBe('queue');
  });

  it('gives the place up again on the way out when the bar never heard the first time', async () => {
    const handle = { current: null };
    net.answer = (fn, { op }) => (op === 'leave' ? { ok: false, error: 'unreachable' } : null);
    await draw({ ref: handle });
    await press('Take a stool');
    await press('Leave the queue');
    expect(host.textContent).toContain(QUEUE_STUCK);
    await act(async () => { handle.current.requestLeave(); });
    expect(net.sent.filter((row) => row.op === 'leave')).toHaveLength(2);
  });

  // Told that nothing had arrived, the player walked out of the pub, and the
  // place the bar had given them was dealt a rated match they never saw.
  describe('when no answer comes back about a stool', () => {
    const unanswered = async (state, props) => {
      net.signedIn = true;
      net.answer = (fn, { op }) => {
        if (op === 'join') return new Promise(() => {});
        return op === 'status' ? state() : null;
      };
      await draw(props);
      await act(async () => { await vi.advanceTimersByTimeAsync(10); });
      await press('Take a stool');
      await act(async () => { await vi.advanceTimersByTimeAsync(GIVE_UP_MS + 100); });
      expect(host.textContent).toContain(TABLE.unsent);
    };
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('gives the place up on the way out', async () => {
      const handle = { current: null };
      await unanswered(() => ({ ok: false, error: 'unreachable' }), { ref: handle });
      await act(async () => { handle.current.requestLeave(); });
      expect(net.sent.at(-1)).toMatchObject({ fn: 'pvp-queue', op: 'leave' });
    });

    it('looks for the place, and shows the queue when it is there', async () => {
      let asked = false;
      await unanswered(() => ({ ok: true, status: asked ? 'waiting' : 'empty', waitMs: 20_000 }));
      asked = true;
      await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
      expect(stage()).toBe('queue');
      expect(host.textContent).not.toContain(TABLE.unsent);
    });

    // 'claimed' is a stool with a match being dealt to it, for a moment.
    it('stays for a match that is being dealt as it looks', async () => {
      const game = table();
      let answer = { ok: true, status: 'empty' };
      await unanswered(() => answer);
      answer = { ok: true, status: 'claimed', offerGhost: false };
      await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
      answer = { ok: true, status: 'active', view: game.view() };
      await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
      expect(stage()).toBe('table');
    });

    it('stops looking once the bar has said there is none', async () => {
      await unanswered(() => ({ ok: true, status: 'empty' }));
      await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
      const looked = net.sent.filter((row) => row.op === 'status').length;
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
      expect(net.sent.filter((row) => row.op === 'status')).toHaveLength(looked);
      expect(stage()).toBe('lobby');
    });
  });

  it('reads out a new line once, and never the last one again with it', async () => {
    const game = table();
    await seated(game);
    game.move('b', { type: 'emote', tauntId: 1 });
    await act(async () => { net.push(game.view()); });
    const log = host.querySelector('[role="log"]');
    const old = log.textContent;
    expect(old).toContain('says something');
    const heard = [];
    const watcher = new MutationObserver((records) => {
      for (const { addedNodes } of records) addedNodes.forEach((node) => heard.push(node.textContent));
    });
    watcher.observe(log, { childList: true, subtree: true });
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
    game.move('a', { type: 'end' });
    net.push(game.view());
    await new Promise((resolve) => { setTimeout(resolve, 100); });
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    watcher.disconnect();
    expect(log.textContent).not.toBe(old);
    expect(heard).not.toContain(old);
  });

  it('holds the result until the player asks for another stool', async () => {
    const game = table();
    await seated(game);
    game.move('a', { type: 'forfeit' });
    await act(async () => { net.push(game.view()); });
    expect(stage()).toBe('over');
    const other = table({ id: 'm-2' });
    await act(async () => { net.push(other.view()); });
    expect(stage()).toBe('over');
    expect(host.querySelector('[data-pub-over]')).toBeTruthy();
  });
});
