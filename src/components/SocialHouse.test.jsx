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
  reasonText: vi.fn(() => 'unavailable'),
  slipUrl: vi.fn(() => ''),
  challengeFriend: vi.fn(),
}));
vi.mock('@/lib/replay/client', () => ({ openReplay: vi.fn(), replayForMatch: vi.fn() }));
// The room has its own server calls and its own tests.
vi.mock('@/components/SocialRoom', () => ({ default: () => null }));
vi.mock('@/lib/productEvents', () => ({ trackProduct: vi.fn() }));

import SocialHouse from './SocialHouse';
import { reasonText, unpublishGhost } from '@/lib/social/client';
import { challengeUrl } from '@/lib/social/ladder';
import { CARD_W, SHARE_NOTES, victorySpec } from '@/lib/social/victoryCard';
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
const status = () => host.querySelector('[role="status"]')?.textContent;
// The card on screen, and whether it is drawn with this standing's words.
const card = () => host.querySelector('canvas');
const expectDrawn = (standing) => {
  const spec = specFor(standing);
  expect(card().width).toBe(CARD_W);
  expect(card().getAttribute('aria-label')).toBe(spec.aria);
  expect(card().drawn).toEqual(expect.arrayContaining([spec.title, spec.name, spec.line, spec.footer]));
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
