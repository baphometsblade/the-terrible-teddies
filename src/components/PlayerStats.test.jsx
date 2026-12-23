import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';

// The nights it lists are not what these tests are about, and the real list
// is a request to an edge function.
vi.mock('@/lib/replay/client', () => ({
  listReplays: vi.fn(() => Promise.resolve({ ok: true, rows: [] })),
  openReplay: vi.fn(),
}));

import PlayerStats from './PlayerStats';
import { useGameStore, ACHIEVEMENTS } from '@/stores/gameStore';
import { HOUSE_RANKS, houseRank, rankLevels } from '@/lib/houseRank';
import { supabase } from '@/utils/supabaseClient';

// The header's house rank: derived from the level, drawn under the name.
let host;
let root;
const render = (props = {}) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(createElement(PlayerStats, { onClose() {}, ...props })));
};
const label = () => host.querySelector('[data-house-rank]');

beforeEach(() => {
  localStorage.clear();
  useGameStore.setState(useGameStore.getInitialState(), true);
  useGameStore.setState({ animationsEnabled: false });
});
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  vi.restoreAllMocks();
});

// From lg the avatar stands on its rung of a height chart. It repeats the rank
// line in a picture, so all of it is kept from a screen reader.
describe("Player Stats' height chart", () => {
  const marks = () => [...host.querySelectorAll('[data-mark]')].map((m) => [m.dataset.mark, m.textContent]);
  const rung = () => Number(host.querySelector('[data-avatar]').style.getPropertyValue('--rung'));

  it('has a mark for every rank, names the ones reached and only the level of the rest', () => {
    const at = 3;
    useGameStore.setState({ level: HOUSE_RANKS[at].min });
    render();
    expect(marks()).toEqual(HOUSE_RANKS.map((row, i) => (
      i < at ? ['passed', row.name] : i === at ? ['mine', row.name] : ['ahead', `Level ${row.min}`])));
    expect(host.querySelector('[data-height-chart]').getAttribute('aria-hidden')).toBe('true');
    expect(host.querySelectorAll('[data-avatar]')).toHaveLength(1);
  });

  it('stands the bear on the mark it has reached, from the floor up', () => {
    const seen = HOUSE_RANKS.map((row) => {
      useGameStore.setState({ level: row.min });
      render();
      const at = rung();
      act(() => root.unmount());
      host.remove();
      return at;
    });
    expect(seen).toEqual(HOUSE_RANKS.map((_row, i) => i / HOUSE_RANKS.length));
  });
});

// What the Slate says is Slate.test.jsx's; here, that the file opens on it and
// that its one button goes where App sends it.
describe("Player Stats' slate", () => {
  const fight = { t: 1_766_000_000, w: 1, m: 'house', d: 'easy', n: 8, h: 12 };

  it('comes first, over the lifetime totals, and leaves with the tab', () => {
    useGameStore.setState({ fightLog: [fight], totalBattles: 1, totalWins: 1 });
    render();
    const board = host.querySelector('[data-slate]');
    const totals = [...host.querySelectorAll('h3')].find((h) => h.textContent === 'Rap Sheet');
    expect(board.compareDocumentPosition(totals) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(totals.parentElement.textContent).toBe('Rap SheetAll time');
    act(() => host.querySelector('[data-tab="achievements"]').click());
    expect(host.querySelector('[data-slate]')).toBeNull();
  });

  // The totals have never counted a ladder fight, and the slate above them does.
  it('says so when the totals leave out fights that are on the slate', () => {
    useGameStore.setState({ fightLog: [{ ...fight, m: 'ladder', d: undefined }] });
    render();
    const totals = () => [...host.querySelectorAll('h3')].find((h) => h.textContent === 'Rap Sheet').parentElement;
    expect(totals().textContent).toBe('Rap SheetAll time, ladder apart');
    expect(host.querySelector('[data-stats-empty]')).toBeNull();
  });

  it('gives a clean slate a way to a fight, when App has given it one', () => {
    const onFight = vi.fn();
    render({ onFight });
    const go = [...host.querySelectorAll('[data-slate="empty"] button')];
    expect(go.map((b) => b.textContent)).toEqual(['Start a fight']);
    act(() => go[0].click());
    expect(onFight).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
    host.remove();
    render();
    expect(host.querySelector('[data-slate="empty"] button')).toBeNull();
  });
});

describe("Player Stats' house rank", () => {
  it.each(HOUSE_RANKS.map((row) => [row.name, row]))('names %s, and the levels it covers, from the first level it holds', (_name, row) => {
    useGameStore.setState({ level: row.min });
    render();
    const line = label();
    expect(line, 'no rank under the name').not.toBeNull();
    // The rank and its levels as the table words them, each on its own span.
    const seen = [...line.children].filter((c) => !c.classList.contains('sr-only')).map((c) => c.textContent);
    expect(seen).toEqual([row.name, rankLevels(row.min).label]);
    // A screen reader gets the rank, then the levels in words.
    expect(line.querySelector('.sr-only').textContent).toBe(`, ${rankLevels(row.min).spoken}`);
    expect(line.querySelector('[aria-hidden="true"]').textContent).toBe(rankLevels(row.min).label);
  });

  it('holds the rank of a level inside a rung, not only its first', () => {
    // The first promoted rung with an inside: some of them are a single level.
    const rung = HOUSE_RANKS.find((row, i) => i > 0 && HOUSE_RANKS[i + 1]?.min > row.min + 1);
    useGameStore.setState({ level: rung.min + 1 });
    render();
    expect(label().firstElementChild.textContent).toBe(rung.name);
  });

  it('sits under the name and above the level and its XP', () => {
    useGameStore.setState({ level: HOUSE_RANKS[1].min });
    render();
    const name = host.querySelector('h2');
    const chip = [...host.querySelectorAll('span')].find((s) => /^Lv\. \d+$/.test(s.textContent));
    expect(chip, 'the level chip').toBeTruthy();
    expect(name.compareDocumentPosition(label()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(label().compareDocumentPosition(chip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('follows the level up the ladder, and writes nothing down', () => {
    const [first, second] = HOUSE_RANKS;
    useGameStore.setState({ level: second.min - 1 });
    render();
    expect(label().firstElementChild.textContent).toBe(first.name);
    act(() => useGameStore.setState({ level: second.min }));
    expect(label().firstElementChild.textContent).toBe(second.name);
    // Derived from the level: not a thing the save holds.
    const saved = localStorage.getItem('terrible-teddies-storage') ?? '';
    for (const row of HOUSE_RANKS) expect(saved).not.toContain(row.name);
    expect(houseRank(useGameStore.getState().level)).toBe(second);
  });

  it('is print, not a control: no tab stop, nothing to press', () => {
    useGameStore.setState({ level: HOUSE_RANKS[2].min });
    render();
    const line = label();
    expect(line.tagName).toBe('P');
    expect(line.closest('button, a')).toBeNull();
    expect(line.hasAttribute('tabindex')).toBe(false);
    expect(line.querySelector('button, a, [tabindex]')).toBeNull();
  });

  // An 11px label: the smallest print the screens set, and the smallest a
  // rank may be drawn (the brief's floor is 8px on screen).
  it('is drawn in the small-caps label style', () => {
    useGameStore.setState({ level: HOUSE_RANKS[1].min });
    render();
    expect(label().classList.contains('label-caps')).toBe(true);
  });
});

// The House keeps a file on the player: headings and empty states that pay them
// off, and a caption under each locked achievement.
describe("Player Stats' file", () => {
  const tab = (name) => act(() => host.querySelector(`[data-tab="${name}"]`).click());

  it('heads the stats tab The Slate / Rap Sheet / Bad Habits / Performance Review, and the book The Little Black Book', () => {
    render();
    const headings = () => [...host.querySelectorAll('h3')].map((h) => h.textContent);
    expect(headings()).toEqual(['The Slate', 'Rap Sheet', 'Bad Habits', 'Performance Review']);
    tab('achievements');
    expect(headings()).toEqual(['The Little Black Book']);
    // The tab's own accessible name stays plain.
    expect(host.querySelector('[data-tab="achievements"]').textContent).toMatch(/^Achievements/);
  });

  it('pays the headings off while the file is empty, and not after', () => {
    render();
    expect(host.querySelector('[data-stats-empty]').textContent).toBe('No priors. Give it a night.');
    act(() => root.unmount());
    host.remove();
    useGameStore.setState({ totalBattles: 1 });
    render();
    expect(host.querySelector('[data-stats-empty]')).toBeNull();
  });

  it('says blank pages with none unlocked, nothing in between, and worried when all are', () => {
    render();
    tab('achievements');
    expect(host.querySelector('[data-book-line]').textContent).toBe('Blank pages. Go make some mistakes.');
    act(() => root.unmount());
    host.remove();
    useGameStore.setState({ completedAchievements: [ACHIEVEMENTS[0].id] });
    render();
    tab('achievements');
    expect(host.querySelector('[data-book-line]')).toBeNull();
    act(() => root.unmount());
    host.remove();
    useGameStore.setState({ completedAchievements: ACHIEVEMENTS.map((a) => a.id) });
    render();
    tab('achievements');
    expect(host.querySelector('[data-book-line]').textContent).toBe('Every page used. We’re worried.');
  });

  it('counts the same login streak on the tile and in the book, and none for a run that has ended', () => {
    const seen = (daysAgo) => {
      const last = new Date();
      last.setDate(last.getDate() - daysAgo);
      useGameStore.setState({ lastLoginDate: last.toDateString(), consecutiveLogins: 25, streakShields: 0 });
      render();
      const tile = [...host.querySelectorAll('.label-caps')].find((el) => el.textContent === 'Login Streak').previousElementSibling.textContent;
      act(() => host.querySelector('[data-tab="achievements"]').click());
      const row = host.querySelector('li[data-achievement="daily_30"] [data-progress]').textContent;
      act(() => root.unmount());
      host.remove();
      return [tile, row];
    };
    expect(seen(1)).toEqual(['25', '25 of 30 days running']);
    expect(seen(4)).toEqual(['0', '0 of 30 days running']);
  });

  it('captions a locked achievement, and only while it is locked', () => {
    useGameStore.setState({ completedAchievements: [ACHIEVEMENTS[0].id] });
    render();
    tab('achievements');
    const captions = [...host.querySelectorAll('[data-locked-caption]')].map((c) => c.textContent);
    // In the wall's own order (AchievementWall), which is not the table's.
    expect(captions.sort()).toEqual(ACHIEVEMENTS.slice(1).map((a) => a.locked).sort());
  });

  it('shows the rank\'s roomy line under the rank', () => {
    useGameStore.setState({ level: HOUSE_RANKS[2].min });
    render();
    expect(host.querySelector('[data-house-rank-line]').textContent).toBe(HOUSE_RANKS[2].promotedLong);
  });
});

// The rename applies the name at once and settles it by what the server says.
// The real setPlayerUsername runs against a stubbed rpc, so what is pinned is
// the answer the server gives (a RAISE EXCEPTION is a P0001 with the
// function's own words) and not a contract the test made up on both sides.
describe("Player Stats' rename", () => {
  const SIGNED_IN = { data: { user: { id: 'user-1' } }, error: null };
  const gone = () => useGameStore.getState().playerName;
  const heading = () => host.querySelector('h2').textContent;
  const alert = () => host.querySelector('[role="alert"]');
  const field = () => host.querySelector('input[aria-label="Player name"]');
  const flush = async () => {
    for (let i = 0; i < 4; i += 1) await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });
  };
  const open = async () => {
    await act(async () => { host.querySelector('button[aria-label="Edit player name"]').click(); });
  };
  const type = async (text) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    await act(async () => {
      set.call(field(), text);
      field().dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const save = async () => {
    const button = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Save');
    await act(async () => { button.click(); });
    await flush();
  };
  const rename = async (text) => { await open(); await type(text); await save(); };
  const deferred = () => {
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    return { promise, resolve };
  };

  beforeEach(async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(supabase.auth, 'getUser').mockResolvedValue(SIGNED_IN);
    useGameStore.setState({ playerName: 'Ada' });
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => { root.render(createElement(PlayerStats, { onClose() {} })); });
    await flush();
  });

  it('takes the name the server stored, and keeps it in the field', async () => {
    const rpc = vi.spyOn(supabase, 'rpc').mockResolvedValue({ data: 'Zed', error: null });
    await rename('zed');
    expect(rpc).toHaveBeenCalledWith('set_player_username', { p_username: 'zed' });
    expect(gone()).toBe('Zed');
    expect(heading()).toBe('Zed');
    expect(alert()).toBeNull();
    await open();
    expect(field().value).toBe('Zed');
  });

  it('keeps a name the server took as it is', async () => {
    vi.spyOn(supabase, 'rpc').mockResolvedValue({ data: 'Bea', error: null });
    await rename('  Bea ');
    expect(gone()).toBe('Bea');
    expect(alert()).toBeNull();
  });

  it('puts the old name back for a reserved one, and says what the server said', async () => {
    vi.spyOn(supabase, 'rpc').mockResolvedValue({
      data: null, error: { code: 'P0001', message: 'That name is spoken for' },
    });
    await rename('Support');
    // Pub Brawl and the replays print the store's name, so the store must not
    // keep a name the server refused.
    expect(gone()).toBe('Ada');
    expect(heading()).toBe('Ada');
    expect(alert().textContent).toBe('That name is spoken for');
    // The field never shows a name the store no longer holds.
    await open();
    expect(field().value).toBe('Ada');
  });

  it('puts the old name back for one of the wrong length, with the server\'s line', async () => {
    vi.spyOn(supabase, 'rpc').mockResolvedValue({
      data: null, error: { code: 'P0001', message: 'Username must be 2 to 20 characters' },
    });
    await rename('x');
    expect(gone()).toBe('Ada');
    expect(alert().textContent).toBe('Username must be 2 to 20 characters');
    await open();
    expect(field().value).toBe('Ada');
  });

  it('keeps the name on this device when the server cannot be reached, and says only that', async () => {
    vi.spyOn(supabase, 'rpc').mockResolvedValue({
      data: null, error: { code: '', message: 'TypeError: Failed to fetch', details: '', hint: '' },
    });
    await rename('Bea');
    expect(gone()).toBe('Bea');
    expect(heading()).toBe('Bea');
    const line = alert().textContent;
    expect(line).toMatch(/saved on this device/i);
    expect(line).toMatch(/has not reached the leaderboard yet/i);
    // What other players see depends on the screen, so the line does not say.
    expect(line).not.toMatch(/other players|everyone|see/i);
    expect(line).not.toContain('!');
    await open();
    expect(field().value).toBe('Bea');
  });

  it('keeps the name on this device when the call itself throws, or there is no session', async () => {
    vi.spyOn(supabase, 'rpc').mockImplementation(() => { throw new TypeError('Failed to fetch'); });
    await rename('Bea');
    expect(gone()).toBe('Bea');
    expect(alert().textContent).toMatch(/not reached the leaderboard yet/i);

    supabase.auth.getUser.mockResolvedValue({ data: { user: null }, error: null });
    await rename('Cy');
    expect(gone()).toBe('Cy');
    expect(alert().textContent).toMatch(/not reached the leaderboard yet/i);
  });

  it('keeps the name when the answer is from the server\'s plumbing and not about the name', async () => {
    vi.spyOn(supabase, 'rpc').mockResolvedValue({
      data: null, error: { code: 'PGRST301', message: 'JWT expired' },
    });
    await rename('Bea');
    expect(gone()).toBe('Bea');
    expect(alert().textContent).toMatch(/not reached the leaderboard yet/i);
    // Not the server's developer text, and not a refusal.
    expect(alert().textContent).not.toMatch(/JWT/);
  });

  it('never says other players still see the old name, whatever happened', async () => {
    const answers = [
      { data: 'Bea', error: null },
      { data: null, error: { code: 'P0001', message: 'That name is spoken for' } },
      { data: null, error: { code: '', message: 'TypeError: Failed to fetch' } },
      { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } },
    ];
    const rpc = vi.spyOn(supabase, 'rpc');
    for (const [i, answer] of answers.entries()) {
      rpc.mockResolvedValueOnce(answer);
      await rename(`Name ${i}`);
      expect(host.textContent, JSON.stringify(answer)).not.toMatch(/other players still see|your old one/i);
    }
  });

  it('clears the last line when the next save starts', async () => {
    const rpc = vi.spyOn(supabase, 'rpc');
    rpc.mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'That name is spoken for' } });
    await rename('Support');
    expect(alert()).not.toBeNull();
    rpc.mockResolvedValueOnce({ data: 'Bea', error: null });
    await rename('Bea');
    expect(alert()).toBeNull();
    expect(gone()).toBe('Bea');
  });

  it('undoes only its own write: a name that has moved on since is left alone', async () => {
    const answer = deferred();
    vi.spyOn(supabase, 'rpc').mockReturnValue(answer.promise);
    await rename('Bea');
    expect(gone()).toBe('Bea');
    // The account's save is taken while the request is out.
    act(() => useGameStore.setState({ playerName: 'Cy' }));
    await act(async () => { answer.resolve({ data: null, error: { code: 'P0001', message: 'That name is spoken for' } }); });
    await flush();
    expect(gone()).toBe('Cy');
    expect(heading()).toBe('Cy');
    expect(alert().textContent).toBe('That name is spoken for');
  });

  // persist serialises the whole save on every write, so a tab whose memory is
  // behind puts its older save over another tab's. The name's answer is a write
  // after an await, which is the case CLAUDE.md names under "Two tabs": the
  // save is re-read before the answer is written.
  describe('while another tab plays on', () => {
    const KEY = 'terrible-teddies-storage';
    // What the tab in front saved while this one waited for the server.
    const otherTabPlays = (changes) => {
      const record = JSON.parse(localStorage.getItem(KEY));
      Object.assign(record.state, changes);
      localStorage.setItem(KEY, JSON.stringify(record));
    };
    const stored = () => JSON.parse(localStorage.getItem(KEY)).state;

    it('keeps what the other tab earned when a refusal puts the old name back', async () => {
      const answer = deferred();
      vi.spyOn(supabase, 'rpc').mockReturnValue(answer.promise);
      await rename('Support');
      expect(gone()).toBe('Support');
      const coins = useGameStore.getState().coins + 900;
      // The other tab holds the optimistic name too: it picked it up from storage.
      otherTabPlays({ coins, totalWins: 7 });
      await act(async () => { answer.resolve({ data: null, error: { code: 'P0001', message: 'That name is spoken for' } }); });
      await flush();
      expect(gone()).toBe('Ada');
      expect(alert().textContent).toBe('That name is spoken for');
      expect(useGameStore.getState().coins).toBe(coins);
      expect(stored().coins).toBe(coins);
      expect(stored().totalWins).toBe(7);
      expect(stored().playerName).toBe('Ada');
    });

    it('keeps what the other tab earned when the server hands back a tidier name', async () => {
      const answer = deferred();
      vi.spyOn(supabase, 'rpc').mockReturnValue(answer.promise);
      await rename('zed');
      const coins = useGameStore.getState().coins + 900;
      otherTabPlays({ coins });
      await act(async () => { answer.resolve({ data: 'Zed', error: null }); });
      await flush();
      expect(gone()).toBe('Zed');
      expect(stored().coins).toBe(coins);
      expect(stored().playerName).toBe('Zed');
    });

    it('leaves a name the other tab has since set where it is, and still says what the server said', async () => {
      const answer = deferred();
      vi.spyOn(supabase, 'rpc').mockReturnValue(answer.promise);
      await rename('Support');
      const coins = useGameStore.getState().coins + 900;
      otherTabPlays({ coins, playerName: 'Cy' });
      await act(async () => { answer.resolve({ data: null, error: { code: 'P0001', message: 'That name is spoken for' } }); });
      await flush();
      expect(gone()).toBe('Cy');
      expect(stored().playerName).toBe('Cy');
      expect(stored().coins).toBe(coins);
      expect(alert().textContent).toBe('That name is spoken for');
    });
  });

  it('brings an open field into step when the name it holds is refused, and leaves one being typed in', async () => {
    const answer = deferred();
    vi.spyOn(supabase, 'rpc').mockReturnValue(answer.promise);
    await rename('Bea');
    // Reopened while the request is out, the field holds the name just applied.
    await open();
    expect(field().value).toBe('Bea');
    await act(async () => { answer.resolve({ data: null, error: { code: 'P0001', message: 'That name is spoken for' } }); });
    await flush();
    expect(gone()).toBe('Ada');
    expect(field().value).toBe('Ada');

    // Typing something else in it is not clobbered by a late answer.
    const late = deferred();
    supabase.rpc.mockReturnValue(late.promise);
    await type('Cy');
    await save();
    await open();
    await type('Dee');
    await act(async () => { late.resolve({ data: null, error: { code: 'P0001', message: 'That name is spoken for' } }); });
    await flush();
    expect(field().value).toBe('Dee');
    expect(gone()).toBe('Ada');
  });

  // A mobile keyboard puts a space after a suggestion, so the text typed is
  // rarely the name that was applied; the field must still come back with what
  // the store holds.
  it.each(['Support ', ' Support', '  Support  '])(
    'puts the old name back in the field for a refused name typed as %j',
    async (typed) => {
      vi.spyOn(supabase, 'rpc').mockResolvedValue({
        data: null, error: { code: 'P0001', message: 'That name is spoken for' },
      });
      await rename(typed);
      expect(gone()).toBe('Ada');
      expect(heading()).toBe('Ada');
      await open();
      expect(field().value).toBe('Ada');
    },
  );

  it('opens the field on the name the store holds now, not the one it was last closed on', async () => {
    await open();
    await type('Half typed');
    // Escape cancels the edit...
    await act(async () => {
      field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    // ...and the account's save is taken while the field is shut.
    act(() => useGameStore.setState({ playerName: 'Cy' }));
    await open();
    expect(field().value).toBe('Cy');
  });

  it('lets one rename settle before the next starts, so no answer lands on the wrong save', async () => {
    const first = deferred();
    const rpc = vi.spyOn(supabase, 'rpc').mockReturnValue(first.promise);
    const saveKey = () => [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Save');
    const pressEnter = async () => {
      await act(async () => {
        field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      });
    };

    await rename('Support');
    expect(gone()).toBe('Support');

    // The pencil still opens the field, on the name just applied, but the key
    // is down: neither a press nor Enter starts a second save, so the second
    // can never take the first's unsettled name for the name before it.
    await open();
    expect(field().value).toBe('Support');
    expect(saveKey().disabled).toBe(true);
    await type('Bea');
    await act(async () => { saveKey().click(); });
    await pressEnter();
    await flush();
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(gone()).toBe('Support');

    // The first is refused: the settled name comes back, the line says why, the
    // key is up again, and what was typed meanwhile is left alone.
    await act(async () => { first.resolve({ data: null, error: { code: 'P0001', message: 'That name is spoken for' } }); });
    await flush();
    expect(gone()).toBe('Ada');
    expect(alert().textContent).toBe('That name is spoken for');
    expect(saveKey().disabled).toBe(false);
    expect(field().value).toBe('Bea');

    // Now the second goes, and clears the first one's line.
    rpc.mockResolvedValueOnce({ data: 'Bea', error: null });
    await save();
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(gone()).toBe('Bea');
    expect(alert()).toBeNull();
  });

  it('is ready for another rename after one whose request threw', async () => {
    const rpc = vi.spyOn(supabase, 'rpc').mockImplementationOnce(() => { throw new TypeError('Failed to fetch'); });
    await rename('Bea');
    expect(alert().textContent).toMatch(/not reached the leaderboard yet/i);
    rpc.mockResolvedValueOnce({ data: 'Cy', error: null });
    await rename('Cy');
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(gone()).toBe('Cy');
    expect(alert()).toBeNull();
  });

  it('asks the server nothing for a name of nothing', async () => {
    const rpc = vi.spyOn(supabase, 'rpc').mockResolvedValue({ data: 'x', error: null });
    await rename('   ');
    expect(rpc).not.toHaveBeenCalled();
    expect(gone()).toBe('Ada');
    expect(alert()).toBeNull();
  });
});
