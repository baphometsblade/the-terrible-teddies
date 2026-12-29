import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The ladder's server calls, answered here. `standings` is what my_social
// says, in turn: the first answer, then each refresh's (the last one repeats).
const standings = vi.hoisted(() => ({ answers: [] }));
vi.mock('@/lib/social/client', () => ({
  loadSocial: vi.fn(() => Promise.resolve(
    standings.answers.length > 1 ? standings.answers.shift() : standings.answers[0],
  )),
  loadWeekly: vi.fn(() => Promise.resolve({ rows: [] })),
  loadFriendsBoard: vi.fn(() => Promise.resolve({ rows: [] })),
  loadFriendGhosts: vi.fn(() => Promise.resolve({ rows: [] })),
  loadCard: vi.fn(() => Promise.resolve({})),
  publishGhost: vi.fn(() => Promise.resolve({ ok: true })),
  unpublishGhost: vi.fn(() => Promise.resolve({ ok: true, removed: true })),
  drawGhost: vi.fn(),
  openChallenge: vi.fn(),
  forfeitOpen: vi.fn(),
  ticketFrom: vi.fn(() => null),
  reasonText: vi.fn((answer) => `reason: ${answer?.reason}`),
  slipUrl: vi.fn(() => ''),
  challengeFriend: vi.fn(),
}));
// The room has its own server calls and its own tests. This one only answers a
// press, as the real one does, through the line the ladder lends it.
vi.mock('@/components/SocialRoom', () => ({
  default: ({ setNotice }) => (
    <button type="button" onClick={() => setNotice('That is not a code.')}>Ask the room</button>
  ),
}));
vi.mock('@/lib/productEvents', () => ({ trackProduct: vi.fn() }));
// The type and the bear a card waits for. A test can keep them waiting.
vi.mock('@/lib/social/shareFrame', async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, shareInk: vi.fn(real.shareInk) };
});

import SocialHouse from './SocialHouse';
import { loadCard, loadWeekly, openChallenge, reasonText, slipUrl, ticketFrom, unpublishGhost } from '@/lib/social/client';
import { challengeUrl } from '@/lib/social/ladder';
import { CARD_W, SHARE_NOTES, victorySpec } from '@/lib/social/victoryCard';
import { shareInk } from '@/lib/social/shareFrame';
import { useGameStore } from '@/stores/gameStore';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const withDare = {
  ok: true, username: 'QA Bear', rating: 1100, peak_rating: 1100, tier: 'Getting Handsy',
  wins: 4, losses: 1, week_wins: 2, week_losses: 1, week_delta: 20, day_room: 60,
  code: 'abcdef1234', label: 'Saved deck', open_match: null,
};
const noDare = { ...withDare, code: null };
// What the card says for a standing, as the dialog builds it.
const specFor = (standing) => victorySpec({
  name: standing.username, tier: standing.tier, rating: standing.rating, code: standing.code,
});

let host;
let root;
const realGetContext = HTMLCanvasElement.prototype.getContext;
const realToBlob = HTMLCanvasElement.prototype.toBlob;
const realCreateObjectURL = URL.createObjectURL;
const realRevokeObjectURL = URL.revokeObjectURL;
const realAnchorClick = HTMLAnchorElement.prototype.click;
let saved;
let shared;

beforeEach(() => {
  standings.answers = [];
  loadCard.mockReset();
  loadCard.mockResolvedValue({});
  saved = [];
  shared = [];
  localStorage.clear();
  useGameStore.setState(useGameStore.getInitialState(), true);
  // jsdom draws nothing. This canvas is a browser's as far as the dialog can
  // tell: a 2d context that keeps the words drawn on its own element, and a
  // toBlob that hands back a picture of exactly those words (none, for a
  // canvas nobody drew on).
  HTMLCanvasElement.prototype.getContext = function getContext() {
    const canvas = this;
    canvas.drawn = canvas.drawn || [];
    return {
      fillRect() {}, strokeRect() {}, beginPath() {}, rect() {}, roundRect() {}, fill() {},
      fillText(text) { canvas.drawn.push(text); },
      measureText: (text) => ({ width: text.length * 10 }),
    };
  };
  HTMLCanvasElement.prototype.toBlob = function toBlob(callback) {
    const words = (this.drawn || []).join('|');
    setTimeout(() => callback(new Blob([words], { type: 'image/png' })), 0);
  };
  // Keep the picture: the file the browser is handed.
  URL.createObjectURL = (blob) => { saved.push(blob); return 'blob:card'; };
  URL.revokeObjectURL = () => {};
  HTMLAnchorElement.prototype.click = () => {};
  // A share sheet that takes files.
  navigator.canShare = () => true;
  navigator.share = (data) => { shared.push(data); return Promise.resolve(); };
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  HTMLCanvasElement.prototype.getContext = realGetContext;
  HTMLCanvasElement.prototype.toBlob = realToBlob;
  URL.createObjectURL = realCreateObjectURL;
  URL.revokeObjectURL = realRevokeObjectURL;
  HTMLAnchorElement.prototype.click = realAnchorClick;
  delete navigator.share;
  delete navigator.canShare;
});

// Lets the loads, the redraws and toBlob's callbacks land.
const flush = async () => {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });
  }
};
const open = async (props = {}) => {
  await act(async () => {
    root.render(<SocialHouse onClose={() => {}} onStartBrawl={() => {}} {...props} />);
  });
  await flush();
};
const selectedTab = () => host.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute('aria-label');
const tab = async (name) => {
  const control = [...host.querySelectorAll('[role="tab"]')].find((b) => b.getAttribute('aria-label') === name);
  await act(async () => { control.click(); });
  await flush();
};
const press = async (name) => {
  const control = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === name);
  expect(control, name).toBeTruthy();
  await act(async () => { control.click(); });
  await flush();
};
const textOf = (blob) => new Promise((resolve) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.readAsText(blob);
});
// What the last press came to is one line above the panel; the receipt of a
// brawl is its own, at the top of the panel.
const status = () => [...host.querySelectorAll('[role="status"]')].map((node) => node.textContent).join('');
// The card on screen, and whether it is drawn with this standing's words.
const card = () => host.querySelector('canvas');
const expectDrawn = (standing) => {
  const spec = specFor(standing);
  expect(card().width).toBe(CARD_W);
  expect(card().getAttribute('aria-label')).toBe(spec.aria);
  expect(card().drawn).toEqual(expect.arrayContaining([spec.title, spec.name, spec.tier, spec.rating, spec.footer]));
};

// The canvas is on the card's tab only, so every trip to another tab drops
// it, and the dialog can open on another tab altogether (a dare link opens
// it on Brawls, an invite in the room). What the card says, the file Share
// sends and the picture on screen must be drawn for the canvas that is there,
// from the standing as it is now.
describe('the ladder subtitle', () => {
  it('keeps "home" with "went", so the last word is not a line of its own', async () => {
    standings.answers = [noDare];
    await open();
    const line = [...host.querySelectorAll('p')].find((p) => p.textContent.includes('Who finished'));
    expect(line.textContent).toBe('Who finished. Who went\u00A0home.');
    expect(line.className).toContain('text-balance');
  });
});

describe('the ladder card', () => {
  it('is drawn again after a trip to another tab, and that is the picture kept', async () => {
    standings.answers = [withDare];
    await open();
    expectDrawn(withDare);

    await tab('This week');
    expect(card()).toBeNull();
    await tab('Your card');
    expectDrawn(withDare);

    await press('Keep the picture');
    expect(saved).toHaveLength(1);
    expect(await textOf(saved[0])).toBe(card().drawn.join('|'));
    expect(status()).toBe('Press and hold the card if it did not save.');
  });

  it('carries the dare once a deck is left on the bar, on the card it shows', async () => {
    standings.answers = [noDare, withDare];
    await open();
    expect(card().getAttribute('aria-label')).toBe(specFor(noDare).aria);

    await tab('Brawls');
    await press('Leave it on the bar');
    expect(status()).toBe('On the bar. Try not to hover.');
    await tab('Your card');
    expectDrawn(withDare);

    await press('Show it off');
    expect(shared).toHaveLength(1);
    expect(shared[0].url).toBe(challengeUrl(withDare.code));
    expect(await textOf(shared[0].files[0])).toBe(card().drawn.join('|'));
    expect(status()).toBe('Sent. Let them squirm.');
  });

  it.each([
    ['a dare link, on Brawls', { initialCode: 'bbbbbbbbbb' }, 'Brawls'],
    ['an invite, in the room', { initialTab: 'room' }, 'The room'],
  ])('is drawn for a ladder opened by %s, once the card is chosen', async (_how, props, first) => {
    standings.answers = [withDare];
    await open(props);
    expect(selectedTab()).toBe(first);
    expect(card()).toBeNull();

    await tab('Your card');
    expectDrawn(withDare);
    await press('Show it off');
    expect(status()).not.toBe('The card could not be drawn.');
    expect(shared).toHaveLength(1);
    expect(shared[0].url).toBe(challengeUrl(withDare.code));
    expect(await textOf(shared[0].files[0])).toBe(card().drawn.join('|'));
  });

  // The press can beat the type and the bear to the table. What goes is the
  // finished card then, not the bare canvas.
  it.each(['Show it off', 'Keep the picture'])('waits for the picture when "%s" is pressed before it is drawn', async (name) => {
    let arrive;
    vi.mocked(shareInk).mockImplementationOnce(() => new Promise((resolve) => { arrive = resolve; }));
    standings.answers = [withDare];
    await open();
    expect(card().drawn).toEqual([]);
    await press(name);
    expect(shared).toHaveLength(0);
    expect(saved).toHaveLength(0);

    await act(async () => { arrive(null); });
    await flush();
    expectDrawn(withDare);
    const sent = name === 'Show it off' ? shared[0].files[0] : saved[0];
    expect(await textOf(sent)).toBe(card().drawn.join('|'));
  });

  // A fight's receipt can come in while the press waits. The card is drawn
  // again for it, and that card is the one that goes.
  it('sends the card as it was drawn again while the press waited', async () => {
    const arrive = [];
    const wait = () => new Promise((resolve) => { arrive.push(resolve); });
    vi.mocked(shareInk).mockImplementationOnce(wait).mockImplementationOnce(wait);
    standings.answers = [withDare];
    await open();
    await press('Show it off');
    expect(shared).toHaveLength(0);

    await open({ receipt: { ok: true, won: true, tier: 'House Trouble', rating: 1131, delta: 31, rival_name: 'DreadBear' } });
    await act(async () => { arrive.forEach((resolve) => resolve(null)); });
    await flush();
    expect(status() ?? '').not.toBe('The card could not be drawn.');
    expect(shared).toHaveLength(1);
    expect(await textOf(shared[0].files[0])).toContain('1131');
    expect(await textOf(shared[0].files[0])).toBe(card().drawn.join('|'));
  });

  // Without a sheet the line and the dare go to the clipboard instead, and
  // the note says which link went.
  it('copies the dare it shows when there is no share sheet', async () => {
    delete navigator.share;
    delete navigator.canShare;
    const copied = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: (text) => { copied.push(text); return Promise.resolve(); } },
    });
    try {
      standings.answers = [noDare, withDare];
      await open();
      await tab('Brawls');
      await press('Leave it on the bar');
      await tab('Your card');
      await press('Show it off');
      expect(copied).toHaveLength(1);
      expect(copied[0].endsWith(` ${challengeUrl(withDare.code)}`)).toBe(true);
      expect(status()).toBe('Dare copied. Send it to someone with terrible judgment.');
      expect(status()).not.toBe(SHARE_NOTES.copied);
    } finally {
      delete navigator.clipboard;
    }
  });
});

// The way off the bar: the dare link dies with the deck, so it takes two
// presses, and a double-click is not the second.
describe('taking the deck off the bar', () => {
  const PULL = 'Take it off the bar';
  const ARMED = 'Press again to pull it';
  const ASK = 'Press again to pull the deck. The dare link goes with it. A fight already started still finishes.';
  const labels = () => [...host.querySelectorAll('button')].map((b) => b.textContent.trim());

  beforeEach(() => {
    vi.mocked(unpublishGhost).mockClear();
    vi.mocked(unpublishGhost).mockImplementation(() => Promise.resolve({ ok: true, removed: true }));
  });
  // Some of these swap the ladder's wording for a stand-in; the describes after
  // this one read it as the file's own mock words it.
  afterEach(() => {
    vi.mocked(reasonText).mockImplementation((answer) => `reason: ${answer?.reason}`);
  });

  it('is not offered while no deck is on the bar', async () => {
    standings.answers = [noDare];
    await open();
    await tab('Brawls');
    expect(labels()).toContain('Leave it on the bar');
    expect(labels()).not.toContain(PULL);
  });

  it('is offered once a deck is on the bar, as a full-height control that has not yet done anything', async () => {
    standings.answers = [withDare];
    await open();
    await tab('Brawls');
    const control = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === PULL);
    expect(control).toBeTruthy();
    expect(control.className).toMatch(/\bh-11\b/);
    expect(unpublishGhost).not.toHaveBeenCalled();
  });

  it('says what it will do on the first press and only does it on the second', async () => {
    standings.answers = [withDare, noDare];
    await open();
    await tab('Brawls');
    const clock = vi.spyOn(Date, 'now');
    try {
      clock.mockReturnValue(1_000_000);
      await press(PULL);
      expect(unpublishGhost).not.toHaveBeenCalled();
      expect(status()).toBe(ASK);
      expect(labels()).toContain(ARMED);

      clock.mockReturnValue(1_000_000 + 500);
      await press(ARMED);
    } finally {
      clock.mockRestore();
    }
    expect(unpublishGhost).toHaveBeenCalledTimes(1);
    expect(status()).toBe('Off the bar. That dare is dead and nobody can pick the deck. Your rating stays on the board.');
    // The deck is gone, so the control is, and the focus is on the control that puts one back.
    expect(labels()).not.toContain(PULL);
    expect(labels()).not.toContain(ARMED);
    expect(document.activeElement?.textContent.trim()).toBe('Leave it on the bar');
  });

  it('does not take the second tap of a double-tap for the answer', async () => {
    standings.answers = [withDare, noDare];
    await open();
    await tab('Brawls');
    const clock = vi.spyOn(Date, 'now');
    try {
      clock.mockReturnValue(2_000_000);
      await press(PULL);
      clock.mockReturnValue(2_000_000 + 120);
      await press(ARMED);
      expect(unpublishGhost).not.toHaveBeenCalled();
      expect(labels()).toContain(ARMED);

      clock.mockReturnValue(2_000_000 + 700);
      await press(ARMED);
    } finally {
      clock.mockRestore();
    }
    expect(unpublishGhost).toHaveBeenCalledTimes(1);
  });

  it('ignores a held key, and gives up on its own if nobody answers', async () => {
    standings.answers = [withDare];
    await open();
    await tab('Brawls');
    const control = () => [...host.querySelectorAll('button')].find((b) => /off the bar|pull it/.test(b.textContent));

    const held = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
    await act(async () => { control().dispatchEvent(held); });
    expect(held.defaultPrevented).toBe(true);
    const first = new KeyboardEvent('keydown', { key: 'Enter', repeat: false, bubbles: true, cancelable: true });
    await act(async () => { control().dispatchEvent(first); });
    expect(first.defaultPrevented).toBe(false);

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await act(async () => { control().click(); });
      expect(control().textContent.trim()).toBe(ARMED);
      expect(status()).toBe(ASK);
      await act(async () => { vi.advanceTimersByTime(6000); });
      expect(control().textContent.trim()).toBe(PULL);
      expect(status()).toBe('');
    } finally {
      vi.useRealTimers();
    }
    expect(unpublishGhost).not.toHaveBeenCalled();
  });

  it('is put back by anything else the player does, warning and all', async () => {
    standings.answers = [withDare];
    await open();
    await tab('Brawls');
    await press(PULL);
    expect(labels()).toContain(ARMED);
    expect(status()).toBe(ASK);

    await press('Copy the dare');
    expect(labels()).toContain(PULL);
    expect(labels()).not.toContain(ARMED);
    expect(status()).not.toBe(ASK);
    expect(unpublishGhost).not.toHaveBeenCalled();
  });

  it('says so when there was nothing to take down, and what the bar said when it could not', async () => {
    standings.answers = [withDare];
    await open();
    await tab('Brawls');
    const clock = vi.spyOn(Date, 'now');
    try {
      vi.mocked(unpublishGhost).mockImplementationOnce(() => Promise.resolve({ ok: true, removed: false }));
      clock.mockReturnValue(3_000_000);
      await press(PULL);
      clock.mockReturnValue(3_000_000 + 500);
      await press(ARMED);
      expect(status()).toBe('Nothing of yours was on the bar.');

      // Any other refusal is the ladder's own line for it (the dialog asks for
      // that line on every render, so the stand-in answers for the whole test).
      vi.mocked(unpublishGhost).mockImplementationOnce(() => Promise.resolve({ ok: false, reason: 'server', message: 'The bar could not do that.' }));
      vi.mocked(reasonText).mockImplementation((result) => result?.message || 'unavailable');
      clock.mockReturnValue(4_000_000);
      await press(PULL);
      clock.mockReturnValue(4_000_000 + 500);
      await press(ARMED);
      expect(status()).toBe('The bar could not do that.');
    } finally {
      clock.mockRestore();
      vi.mocked(reasonText).mockImplementation(() => 'unavailable');
    }
    expect(unpublishGhost).toHaveBeenCalledTimes(2);
    // The deck is still on the bar, so the control that takes it down is still there.
    expect(labels()).toContain(PULL);
  });

  // A server the migration has not reached answers 'unavailable'. The ladder's
  // line for that, "not open on this server yet", would be false here (it is
  // open, and this is a deck on it), so the control says what is true: the deck
  // is still up. The mocked reasonText answers 'unavailable' for it, which is
  // what this must not print.
  it('says the deck is still on the bar when the server cannot take one down yet', async () => {
    standings.answers = [withDare];
    await open();
    await tab('Brawls');
    vi.mocked(unpublishGhost).mockImplementationOnce(() => Promise.resolve({ ok: false, reason: 'unavailable' }));
    const clock = vi.spyOn(Date, 'now');
    try {
      clock.mockReturnValue(5_000_000);
      await press(PULL);
      clock.mockReturnValue(5_000_000 + 500);
      await press(ARMED);
    } finally {
      clock.mockRestore();
    }
    expect(unpublishGhost).toHaveBeenCalledTimes(1);
    expect(status()).toBe('This server cannot take a deck down yet. Yours is still on the bar.');
    // Nothing is claimed as done: the dare and the deck are exactly as they were, and the
    // control is back, ready, for the day the server can.
    expect(status()).not.toMatch(/Off the bar|dead|ladder is not open/i);
    expect(labels()).toContain(PULL);
    expect(labels()).not.toContain(ARMED);
    expect(host.querySelector('button[disabled]')).toBeNull();
  });
});

// The line that answers a press sat at the top of the panel, inside the part
// that scrolls, so a button two screens down answered out of sight and looked
// dead. It is outside that part now, and it is one line for every tab.
describe('the line that answers a press', () => {
  const line = () => [...host.querySelectorAll('[role="status"]')].find((node) => node.textContent);

  it('is outside the part that scrolls, for the ladder and for the room', async () => {
    standings.answers = [noDare];
    await open();
    await press('Show it off');
    expect(line().textContent).toBe('Sent. Let them squirm.');
    expect(line().closest('[role="tabpanel"]')).toBeNull();
    await tab('The room');
    await press('Ask the room');
    expect(line().textContent).toBe('That is not a code.');
    expect(line().closest('[role="tabpanel"]')).toBeNull();
  });

  it('goes with the tab it was said on', async () => {
    standings.answers = [withDare];
    await open();
    await tab('Brawls');
    await press('Take it off the bar');
    expect(status()).not.toBe('');
    await tab('This week');
    expect(status()).toBe('');
    // And the control it had armed is not still armed on the way back.
    await tab('Brawls');
    expect([...host.querySelectorAll('button')].map((b) => b.textContent.trim())).toContain('Take it off the bar');
  });
});

// The server deals a ladder fight, and no night is kept of one: "Watch it back"
// stood on every receipt and did nothing when it was pressed.
describe('the receipt of a ladder fight', () => {
  it('has the slip, and offers no night it cannot show', async () => {
    standings.answers = [withDare];
    vi.mocked(slipUrl).mockReturnValue('https://bar.test/slip/1');
    await open({ receipt: {
      ok: true, won: true, delta: 18, tier: 'Regular', rating: 1218, match_id: '3f6f1d0e-0000-4000-8000-000000000001',
    } });
    expect(status()).toContain('+18 on the ladder.');
    const buttons = [...host.querySelectorAll('button')].map((b) => b.textContent.trim());
    expect(buttons).toContain('Copy the slip');
    expect(buttons).not.toContain('Watch it back');
    vi.mocked(slipUrl).mockReturnValue('');
  });
});

// A dare is somebody. public_card answers a code with their standing (never
// their deck), and Brawls, where a dare opens and a code is pasted, says who.
// The board came back without a fight: the brawl was on the books already.
describe('a brawl that was over before it was dealt', () => {
  it('is said once the counting is done, and is then read', async () => {
    standings.answers = [withDare];
    const receipt = { ok: false, reason: 'closed' };
    const onReceiptShown = vi.fn();
    await open({ receipt, onReceiptShown });
    expect(status()).toBe('reason: closed');
    expect(onReceiptShown).toHaveBeenCalledWith(receipt);
  });
});

describe('the challenger behind a code', () => {
  const DARE = 'bbbbbbbbbb';
  const DREAD = {
    username: 'DreadBear', tier: 'Regular', rating: 1250, peak_rating: 1300,
    wins: 3, losses: 2, week_wins: 1, week_losses: 2, week_delta: -8, label: 'Saved deck', is_me: false,
  };
  const challenger = () => host.querySelector('section[aria-label="The challenger"]');
  const button = (name) => [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === name);
  const field = () => host.querySelector('#challenge-code');
  const type = async (value) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field(), value);
      field().dispatchEvent(new Event('input', { bubbles: true }));
    });
    await flush();
  };
  const before = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  const expectDread = () => {
    expect(challenger().querySelector('h3').textContent).toBe('DreadBear');
    expect(challenger().textContent).toContain('Regular · 1250');
    expect(challenger().textContent).toContain('Nights 3-2. This week 1-2.');
  };

  beforeEach(() => {
    standings.answers = [withDare];
    openChallenge.mockReset();
  });

  it('leads Brawls on a dare link, with the one button that takes the dare', async () => {
    loadCard.mockResolvedValue({ card: DREAD });
    const started = [];
    const ticket = { matchId: 'm1', rivalName: 'DreadBear', label: 'Saved deck', deck: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] };
    openChallenge.mockResolvedValue({ ok: true });
    ticketFrom.mockReturnValueOnce(ticket);
    await open({ initialCode: DARE, onStartBrawl: (spec) => started.push(spec) });
    expect(selectedTab()).toBe('Brawls');
    expectDread();
    expect(before(challenger(), button('Leave it on the bar'))).toBe(true);
    expect(host.querySelectorAll('.btn-brass')).toHaveLength(1);
    expect(button('Have a go').className).toContain('btn-brass');
    expect(button('Have a go').className).toContain('h-11');

    await press('Have a go');
    expect(openChallenge).toHaveBeenCalledWith(DARE);
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ matchId: 'm1', rivalName: 'DreadBear' });
  });

  it('is still there after a look at another tab', async () => {
    loadCard.mockResolvedValue({ card: DREAD });
    await open({ initialCode: DARE });
    await tab('This week');
    expect(challenger()).toBeNull();
    await tab('Brawls');
    expectDread();
  });

  it('is looked up for a pasted code, whole codes only, and stands beside the field', async () => {
    loadCard.mockResolvedValue({ card: DREAD });
    await open();
    await tab('Brawls');
    expect(challenger()).toBeNull();
    await type(DARE.slice(0, 9));
    expect(loadCard).not.toHaveBeenCalled();
    expect(challenger()).toBeNull();

    await type(` ${DARE.toUpperCase()} `);
    expect(loadCard).toHaveBeenCalledTimes(1);
    expect(loadCard).toHaveBeenCalledWith(DARE);
    expectDread();
    expect(before(field(), challenger())).toBe(true);
    expect(before(challenger(), button('Take this code'))).toBe(true);
    // Take this code is right under it; one button for the one thing.
    expect(button('Have a go')).toBeUndefined();

    await type('');
    expect(challenger()).toBeNull();
  });

  it('is never the last code\'s, however late that one answers', async () => {
    let late;
    loadCard.mockReturnValueOnce(new Promise((resolve) => { late = resolve; }));
    loadCard.mockResolvedValueOnce({ card: { ...DREAD, username: 'Velvet' } });
    await open({ initialCode: DARE });
    expect(challenger().textContent).toBe('Asking around about that code.');
    await type('cccccccccc');
    expect(challenger().querySelector('h3').textContent).toBe('Velvet');
    await act(async () => late({ card: DREAD }));
    await flush();
    expect(challenger().querySelector('h3').textContent).toBe('Velvet');
  });

  it.each([
    ['nobody\'s any more', { card: null }, 'reason: missing'],
    ['unreachable', { error: 'Couldn’t reach the server. Nothing was changed.' }, 'Couldn’t reach the server. Nothing was changed.'],
    ['on a server without the ladder\'s cards', { unavailable: true }, 'reason: unavailable'],
  ])('says so when the code is %s', async (_what, answer, words) => {
    loadCard.mockResolvedValue(answer);
    await open({ initialCode: DARE });
    expect(challenger().textContent).toBe(words);
    expect(button('Have a go')).toBeUndefined();
  });

  it('is not a fight with yourself', async () => {
    loadCard.mockResolvedValue({ card: { ...DREAD, username: 'QA Bear', is_me: true } });
    await open({ initialCode: withDare.code });
    expect(challenger().textContent).toContain('reason: self');
    expect(button('Have a go')).toBeUndefined();
  });

  // The server hands back the ticket already open, whoever the code is for,
  // so a button on this card would deal somebody else.
  it('waits for the brawl that is already open', async () => {
    standings.answers = [{ ...withDare, open_match: { match_id: 'm0', rival_name: 'Velvet', deck: [] } }];
    loadCard.mockResolvedValue({ card: DREAD });
    await open({ initialCode: DARE });
    expectDread();
    expect(challenger().textContent).toContain('reason: open');
    expect(button('Have a go')).toBeUndefined();
    expect(button('Finish it')).toBeTruthy();
  });

  it('is asked for once from the week, which draws its own', async () => {
    loadWeekly.mockResolvedValueOnce({ rows: [{ place: 1, username: 'DreadBear', tier: 'Regular', rating: 1250, week_delta: -8, code: DARE }] });
    loadCard.mockResolvedValue({ card: DREAD });
    await open();
    await tab('This week');
    const row = [...host.querySelectorAll('ol button')][0];
    await act(async () => { row.click(); });
    await flush();
    expect(host.querySelector('h3').textContent).toBe('DreadBear');
    expect(button('Have a go')).toBeTruthy();
    expect(loadCard).toHaveBeenCalledTimes(1);
  });
});
