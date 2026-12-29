import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';

// The room's server calls, answered here. Every one the component imports is
// listed: vi.mock replaces the module whole.
vi.mock('@/lib/social/client', () => ({
  loadRoom: vi.fn(() => Promise.resolve({ ok: true })),
  loadFollows: vi.fn(() => Promise.resolve({ rows: [] })),
  loadGangs: vi.fn(() => Promise.resolve({ rows: [] })),
  loadCup: vi.fn(() => Promise.resolve({ rows: [] })),
  followPlayer: vi.fn(),
  unfollowPlayer: vi.fn(),
  createGang: vi.fn(),
  joinGang: vi.fn(),
  leaveGang: vi.fn(),
  enterCup: vi.fn(),
  drawCup: vi.fn(),
  setGreeting: vi.fn(),
  matchAside: vi.fn(),
  setRival: vi.fn(),
  clearRival: vi.fn(),
  submitReport: vi.fn(),
  redeemReferral: vi.fn(),
  loadLineup: vi.fn(),
  ticketFrom: vi.fn(() => null),
  reasonText: vi.fn(() => 'unavailable'),
}));
// The friends bar has its own server calls and its own tests.
vi.mock('./FriendsBar', () => ({ default: () => null }));
vi.mock('@/lib/replay/client', () => ({
  feedReplays: vi.fn(),
  openReplay: vi.fn(),
}));

import SocialRoom from './SocialRoom';
import {
  enterCup, drawCup, followPlayer, joinGang, loadRoom, reasonText, redeemReferral, setGreeting, submitReport,
} from '@/lib/social/client';
import { feedReplays, openReplay } from '@/lib/replay/client';
import { TAUNTS } from '@/lib/social/taunts';
import { useGameStore } from '@/stores/gameStore';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let host;
let root;

// The room says what it did through the ladder's own line (SocialHouse, which
// draws it outside the part that scrolls). This is that line.
const Ladder = () => {
  const [notice, setNotice] = useState(null);
  return (
    <>
      {notice && <p role="status">{notice}</p>}
      <SocialRoom onStartBrawl={() => {}} setNotice={setNotice} />
    </>
  );
};

const mount = async (rows) => {
  feedReplays.mockResolvedValue({ ok: true, rows });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(<Ladder />); });
};
const watchButtons = () => [...host.querySelectorAll('button')].filter((b) => b.textContent.endsWith('Watch it back'));
const titles = () => watchButtons().map((b) => b.firstElementChild.textContent);
const press = async (label) => {
  const button = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === label);
  expect(button, label).toBeTruthy();
  await act(async () => { button.click(); });
};
const type = async (id, value) => {
  const input = host.querySelector(`#${id}`);
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  await act(async () => {
    set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const notice = () => host.querySelector('[role="status"]')?.textContent;

beforeEach(() => {
  localStorage.clear();
  useGameStore.setState(useGameStore.getInitialState(), true);
  feedReplays.mockReset();
  openReplay.mockReset();
  for (const call of [enterCup, drawCup, followPlayer, joinGang, reasonText, redeemReferral, setGreeting, submitReport]) call.mockClear();
  loadRoom.mockResolvedValue({ ok: true });
});
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  host = null;
  root = null;
});

// The feed is other players' nights, and a row's `names` is whatever their log
// said. A string's `join` is not a function and an object is not a React
// child, so one such row used to take the whole back room down with it.
describe("the back room's feed of nights", () => {
  it('titles a night by the two names in its log', async () => {
    await mount([{ id: 'r1', names: ['Ada', 'Bea'] }]);
    expect(titles()).toEqual(['Ada · Bea']);
  });

  it('draws every row, whatever the names of a row hold', async () => {
    await mount([
      { id: 'r1', names: 'oops' },
      { id: 'r2', names: 5 },
      { id: 'r3', names: { 0: 'Ada', 1: 'Bea', length: 2 } },
      { id: 'r4', names: [{ x: 1 }, 7] },
      { id: 'r5' },
      { id: 'r6', names: null },
      { id: 'r7', names: [1, 'Cy', {}, 'Di', 'Ed'] },
      { id: 'r8', names: ['Fay', 'Gus'] },
    ]);
    expect(titles()).toEqual([
      'A night', 'A night', 'A night', 'A night', 'A night', 'A night', 'Cy · Di', 'Fay · Gus',
    ]);
  });

  it('still opens the night a poisoned row stands for', async () => {
    await mount([{ id: 'r1', names: 'oops' }]);
    act(() => { watchButtons()[0].click(); });
    expect(openReplay).toHaveBeenCalledWith({ id: 'r1' });
  });

  it('says there is nothing when there is nothing', async () => {
    await mount([]);
    expect(host.textContent).toContain('Nothing they left the door open for.');
    expect(watchButtons()).toEqual([]);
  });
});

// The server answers one reason code in several places ('capped' is a follow
// limit, a full gang and the cup's three dances, among others), so a screen
// says where it asked and the words are the place's (reasonText's table, and
// refusalCopy.test.js, hold the lines themselves).
describe('what a refusal says where the room asked', () => {
  beforeEach(() => {
    reasonText.mockImplementation((result, context) => `${context ?? 'nowhere'}: ${result?.reason}`);
  });
  afterEach(() => {
    reasonText.mockImplementation(() => 'unavailable');
  });

  it('asks as a follow when a follow is refused', async () => {
    followPlayer.mockResolvedValue({ ok: false, reason: 'capped' });
    await mount([]);
    await type('room-code', 'abcdef1234');
    await press('Follow');
    expect(followPlayer).toHaveBeenCalledWith('abcdef1234');
    expect(reasonText).toHaveBeenCalledWith({ ok: false, reason: 'capped' }, 'follow');
    expect(notice()).toBe('follow: capped');
  });

  it('asks as a gang when a join is refused', async () => {
    joinGang.mockResolvedValue({ ok: false, reason: 'capped' });
    await mount([]);
    await type('gang-join', 'abcd');
    await press('Join that tag');
    expect(joinGang).toHaveBeenCalledWith('ABCD');
    expect(reasonText).toHaveBeenCalledWith({ ok: false, reason: 'capped' }, 'gang');
    expect(notice()).toBe('gang: capped');
  });

  it('asks as the cup when the dance is refused, and not when the entry is', async () => {
    enterCup.mockResolvedValue({ ok: true });
    drawCup.mockResolvedValue({ ok: false, reason: 'capped' });
    await mount([]);
    await press('Enter, then dance');
    expect(reasonText).toHaveBeenCalledWith({ ok: false, reason: 'capped' }, 'cup');
    expect(notice()).toBe('cup: capped');

    // Entering is its own answer (a deck to leave out first), worded as ever.
    enterCup.mockResolvedValue({ ok: false, reason: 'deck' });
    drawCup.mockClear();
    reasonText.mockClear();
    await press('Enter, then dance');
    expect(drawCup).not.toHaveBeenCalled();
    expect(reasonText).toHaveBeenCalledWith({ ok: false, reason: 'deck' });
    expect(notice()).toBe('nowhere: deck');
  });
});

// Eight buttons said Sit, Deck, Drink, Eyes... and never what a rival would
// read, so the player picked blind and the joke was lost on the way.
describe('what you say when they sit', () => {
  const lines = () => [...host.querySelectorAll('button[aria-pressed]')];

  it('offers each greeting as the line they will read, with yours marked', async () => {
    loadRoom.mockResolvedValue({ ok: true, greeting: 3 });
    await mount([]);
    expect(lines().map((b) => b.textContent)).toEqual(TAUNTS.map((taunt) => taunt.line));
    expect(lines().filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent))
      .toEqual([TAUNTS[2].line]);
  });

  it('sends the one that was pressed', async () => {
    setGreeting.mockResolvedValue({ ok: true });
    await mount([]);
    await press(TAUNTS[6].line);
    expect(setGreeting).toHaveBeenCalledWith(TAUNTS[6].id);
    expect(notice()).toBe('That is what they hear when they sit down.');
  });
});

// Three buttons under the follow box filed a report on one press, and nothing
// on the screen said that is what they did.
describe('reporting a deck', () => {
  const group = () => [...host.querySelectorAll('[role="group"]')]
    .find((g) => /report/i.test(document.getElementById(g.getAttribute('aria-labelledby'))?.textContent ?? ''));
  const named = (label) => [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === label);

  it('is behind a control that says so, and shut until it is asked for', async () => {
    await mount([]);
    expect(named('Their name is a problem')).toBeUndefined();
    expect(named('Report this deck').getAttribute('aria-expanded')).toBe('false');
    await press('Report this deck');
    expect(named('Report this deck').getAttribute('aria-expanded')).toBe('true');
    expect([...group().querySelectorAll('button')].map((b) => b.textContent.trim())).toEqual([
      'Their name is a problem', 'That finish smelled wrong', 'They will not stop', 'Send the report',
    ]);
  });

  it('files nothing on the reason, and one report on Send', async () => {
    submitReport.mockResolvedValue({ ok: true });
    await mount([]);
    await type('room-code', 'abcdef1234');
    await press('Report this deck');
    expect(named('Send the report').disabled).toBe(true);
    await press('That finish smelled wrong');
    expect(named('That finish smelled wrong').getAttribute('aria-pressed')).toBe('true');
    expect(submitReport).not.toHaveBeenCalled();
    await press('Send the report');
    expect(submitReport.mock.calls).toEqual([['abcdef1234', 'cheat']]);
    expect(notice()).toBe('The bar has it. They do not get a copy.');
    // Filed, so it is shut again and holds no answer for the next code.
    expect(group()).toBeUndefined();
    await press('Report this deck');
    expect(named('Send the report').disabled).toBe(true);
  });

  it('gives the focus back to its own button once filed, unless the player has moved on', async () => {
    submitReport.mockResolvedValue({ ok: true });
    await mount([]);
    await type('room-code', 'abcdef1234');
    const file = async (from) => {
      await press('Report this deck');
      await press('They will not stop');
      from().focus();
      await press('Send the report');
      expect(group()).toBeUndefined();
    };
    await file(() => named('Send the report'));
    expect(document.activeElement).toBe(named('Report this deck'));
    await file(() => host.querySelector('#gang-join'));
    expect(document.activeElement).toBe(host.querySelector('#gang-join'));
  });

  it('stays open, with the reason kept, when the code is not one or the bar refuses', async () => {
    submitReport.mockResolvedValue({ ok: false, reason: 'slow' });
    await mount([]);
    await press('Report this deck');
    await press('They will not stop');
    await press('Send the report');
    expect(submitReport).not.toHaveBeenCalled();
    expect(notice()).toBe('That is not a code.');
    await type('room-code', 'abcdef1234');
    await press('Send the report');
    expect(submitReport).toHaveBeenCalledTimes(1);
    expect(group()).toBeTruthy();
    expect(named('They will not stop').getAttribute('aria-pressed')).toBe('true');
  });
});

// The invite that works is the pals' own (?friend=, FriendsBar). What is left
// here is a code typed by hand, which used to go in the box for dares.
describe('a referral code', () => {
  it('is a section of its own, with the code to give and a box for theirs', async () => {
    loadRoom.mockResolvedValue({ ok: true, referral_code: 'abc1234567' });
    redeemReferral.mockResolvedValue({ ok: true, bonus: 15, theirs: 15 });
    await mount([]);
    const heading = [...host.querySelectorAll('h3')].find((h) => h.textContent === 'Referral codes');
    const section = heading.closest('section');
    expect(section.textContent).toContain('abc1234567');
    expect(section.textContent).toContain('15 rating');
    expect(host.textContent).not.toContain('Bring someone');
    await type('referral-code', 'fedcba9876');
    await press('Cash a referral');
    expect(redeemReferral).toHaveBeenCalledWith('fedcba9876');
    expect(notice()).toBe('The bar slipped you 15 rating. Do not spend it all in one place.');
  });

  it('asks as a referral when it is refused', async () => {
    reasonText.mockImplementation((result, context) => `${context ?? 'nowhere'}: ${result?.reason}`);
    redeemReferral.mockResolvedValue({ ok: false, reason: 'missing' });
    await mount([]);
    await type('referral-code', 'fedcba9876');
    await press('Cash a referral');
    expect(notice()).toBe('referral: missing');
    reasonText.mockImplementation(() => 'unavailable');
  });
});
