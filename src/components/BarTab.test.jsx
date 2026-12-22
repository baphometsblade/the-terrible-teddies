import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

// The account's answer to a shortcut is the test's to hold back or give: the
// tile reads the charges the page has sent and not had answered.
vi.mock('@/lib/packSync', async (importOriginal) => ({
  ...(await importOriginal()),
  syncConvenience: vi.fn(() => Promise.resolve(null)),
}));

import {
  Shortcuts, useShortcutBuy, SHORTCUT_REFUSED, BINDER_POOL_LINE, BINDER_POOL_LINE_TILL_CLOSED,
} from './BarTab';
import { useGameStore, BINDER_REFUSED_NOTICE, BINDER_NOT_BOUGHT_NOTICE } from '@/stores/gameStore';
import { syncConvenience } from '@/lib/packSync';
import { useToast, resetToasts } from '@/components/ui/use-toast';
import { REPEAT_BUY_MS } from './StoreTile';
import { convenienceById } from '@/lib/convenience';
import { FOCUS_OUTLINE } from '@/lib/focus';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const storage = convenienceById('storage');
const instant = convenienceById('instant_open');
const decks = convenienceById('deck_slots');
const get = () => useGameStore.getState();

// Binder space is the one shortcut the server enforces, and it takes its price
// from the gems that were bought, which a win's gems never join. With the
// purchased pool short of the price the tile is out of reach and says why,
// where the player is looking, whether or not the till is open.
describe('the Shortcuts tiles and the purchased pool', () => {
  let host;
  let root;
  let probeRoot;
  let toasts;
  let request;

  const Shelf = () => {
    const { requestShortcut, confirmNode } = useShortcutBuy();
    request = requestShortcut;
    return (
      <>
        <Shortcuts onBuy={requestShortcut} />
        {confirmNode}
      </>
    );
  };
  const tile = (item) => [...host.querySelectorAll('button')].find((b) => b.textContent.startsWith(item.name));
  const confirm = () => host.querySelector('[role="dialog"]');
  const said = () => (toasts.at(-1) ?? []).map((t) => t.description);
  const armed = () => act(() => { vi.advanceTimersByTime(REPEAT_BUY_MS + 1); });
  const show = () => act(() => root.render(<Shelf />));

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv('VITE_PAYMENT_PROVIDER', 'ccbill');
    localStorage.clear();
    // The shortcut charges the page has sent and not had answered are module
    // state beside the store, which putting the state back does not forget; a
    // reset does, and it is put back right after.
    get().resetProgress();
    useGameStore.setState(useGameStore.getInitialState(), true);
    vi.mocked(syncConvenience).mockReset();
    vi.mocked(syncConvenience).mockImplementation(() => Promise.resolve(null));
    toasts = [];
    const Probe = () => { toasts.push(useToast().toasts); return null; };
    probeRoot = createRoot(document.createElement('div'));
    act(() => probeRoot.render(<Probe />));
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    act(() => probeRoot.unmount());
    host.remove();
    act(() => resetToasts());
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('draws Binder space out of reach, with its reason, while the pool cannot pay for it', () => {
    useGameStore.setState({ gems: 500, lastSyncedServerGems: 0 });
    show();
    const binder = tile(storage);
    expect(binder.disabled).toBe(true);
    expect(binder.textContent).toContain(BINDER_POOL_LINE);
    expect(binder.textContent).not.toContain(storage.blurb);
    // What it costs and what the wallet holds are still said.
    expect(binder.textContent).toContain(`${storage.gems} gems. You have 500.`);
  });

  it('says it in the plain words the audit asked for', () => {
    expect(BINDER_POOL_LINE).toBe('Binder space is paid for with gems you bought. Wins earn the same room.');
  });

  it('does nothing on a press, and asks for nothing', () => {
    useGameStore.setState({ gems: 500, lastSyncedServerGems: 0 });
    show();
    act(() => tile(storage).click());
    expect(confirm()).toBeNull();
    expect(get().gems).toBe(500);
    expect(get().storageUnlocked).toBe(false);
  });

  it('draws it open the moment the pool covers the price, to the gem', () => {
    useGameStore.setState({ gems: 500, lastSyncedServerGems: storage.gems - 1 });
    show();
    expect(tile(storage).disabled).toBe(true);
    act(() => useGameStore.setState({ lastSyncedServerGems: storage.gems }));
    expect(tile(storage).disabled).toBe(false);
    expect(tile(storage).textContent).toContain(storage.blurb);
    expect(tile(storage).textContent).not.toContain(BINDER_POOL_LINE);
  });

  it('then asks, and only the confirm spends', () => {
    useGameStore.setState({ gems: 500, lastSyncedServerGems: storage.gems });
    show();
    act(() => tile(storage).click());
    expect(confirm().textContent).toContain(`Buy ${storage.name}?`);
    expect(get().gems).toBe(500);
    armed();
    act(() => confirm().querySelector(`button[aria-label="Buy for ${storage.gems} gems"]`).click());
    expect(get().gems).toBe(500 - storage.gems);
    expect(get().storageUnlocked).toBe(true);
    expect(tile(storage).textContent).toContain('Yours.');
    expect(tile(storage).disabled).toBe(true);
  });

  it('does not hold the other shortcuts to the pool: earned gems still buy them', () => {
    useGameStore.setState({ gems: 500, lastSyncedServerGems: 0 });
    show();
    for (const item of [instant, decks]) {
      expect(tile(item).disabled, item.name).toBe(false);
      expect(tile(item).textContent, item.name).toContain(item.blurb);
    }
    act(() => tile(instant).click());
    armed();
    act(() => confirm().querySelector(`button[aria-label="Buy for ${instant.gems} gems"]`).click());
    expect(get().instantOpen).toBe(true);
    expect(get().gems).toBe(500 - instant.gems);
  });

  // Two quick buys. The first one's charge is not in the mark until its
  // receipt lands, so the mark still holds gems the account has spoken for.
  // The tile asks for the pool that is left, as the store does, instead of
  // drawing a press the store would refuse; and it opens again when the
  // receipt shows the pool covers the price.
  it('draws Binder space out of reach while an earlier charge is unanswered, and open once the pool is read to cover it', async () => {
    // A gem short of both prices once the Instant Open charge is out of it.
    useGameStore.setState({ gems: 500, lastSyncedServerGems: storage.gems + instant.gems - 1 });
    let answer;
    vi.mocked(syncConvenience).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    show();
    expect(tile(storage).disabled).toBe(false);

    act(() => tile(instant).click());
    armed();
    act(() => confirm().querySelector(`button[aria-label="Buy for ${instant.gems} gems"]`).click());
    expect(get().instantOpen).toBe(true);
    expect(tile(storage).disabled).toBe(true);
    expect(tile(storage).textContent).toContain(BINDER_POOL_LINE);

    // The receipt moves the mark by what was charged, so the mark carries the
    // charge and the wait on it is over: the pool left is 59, a gem short,
    // and the tile says so from the mark alone. (The balance the receipt names
    // is the whole pool, 21 gems bought in the gap included, but a receipt
    // never reads it: the next reconcile does.)
    await act(async () => {
      answer({ ok: true, replay: false, charged: instant.gems, balance: 80 });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(get().lastSyncedServerGems).toBe(storage.gems - 1);
    expect(tile(storage).disabled).toBe(true);
    expect(tile(storage).textContent).toContain(BINDER_POOL_LINE);

    // Read, the pool is 80, and the tile opens.
    act(() => { get().reconcileServerGems(80); });
    expect(get().lastSyncedServerGems).toBe(80);
    expect(tile(storage).disabled).toBe(false);
    expect(tile(storage).textContent).toContain(storage.blurb);
  });

  it('says Yours, not why it is out of reach, for a Binder the save already holds', () => {
    useGameStore.setState({ gems: 500, lastSyncedServerGems: 0, storageUnlocked: true });
    show();
    expect(tile(storage).disabled).toBe(true);
    expect(tile(storage).textContent).toContain('Yours.');
    expect(tile(storage).textContent).not.toContain(BINDER_POOL_LINE);
  });

  // The gem shop is shut, so there is nothing a player could buy to open the
  // tile yet. It says so rather than leave a tile that does nothing, and it
  // stays the same tile (disabled, the same reason first) in both states.
  it('says the gem shop is not open yet, while the till is closed, and not after', () => {
    useGameStore.setState({ gems: 500, lastSyncedServerGems: 0 });
    vi.stubEnv('VITE_PAYMENT_PROVIDER', '');
    show();
    expect(tile(storage).disabled).toBe(true);
    expect(tile(storage).textContent).toContain(BINDER_POOL_LINE_TILL_CLOSED);
    expect(BINDER_POOL_LINE_TILL_CLOSED).toContain('The gem shop is not open yet.');

    act(() => root.unmount());
    root = createRoot(host);
    vi.stubEnv('VITE_PAYMENT_PROVIDER', 'stripe');
    show();
    expect(tile(storage).textContent).toContain(BINDER_POOL_LINE);
    expect(tile(storage).textContent).not.toContain('not open yet');
  });

  it('keeps both lines to the same first words, the same last, and the House\'s plain voice', () => {
    const [head] = BINDER_POOL_LINE.split(' Wins earn');
    expect(BINDER_POOL_LINE_TILL_CLOSED.startsWith(head)).toBe(true);
    for (const line of [BINDER_POOL_LINE, BINDER_POOL_LINE_TILL_CLOSED]) {
      expect(line.endsWith('Wins earn the same room.')).toBe(true);
      expect(line).not.toMatch(/!/);
      expect(line).not.toMatch(/\b[A-Z]{2,}\b/);
      // A tile at 320px wraps a line to a handful of rows; no more than that.
      expect(line.length).toBeLessThanOrEqual(110);
    }
  });

  it('wears the glass, the 44px floor and the focus outline, like the tiles beside it', () => {
    show();
    for (const item of [instant, decks, storage]) {
      for (const cls of ['btn-glass', 'min-h-11', ...FOCUS_OUTLINE.split(' ')]) {
        expect(tile(item).classList, `${item.name} ${cls}`).toContain(cls);
      }
    }
  });

  describe('the press that reaches the store anyway', () => {
    it('refuses Binder space at once, with no confirm, in the word for it', () => {
      useGameStore.setState({ gems: 500, lastSyncedServerGems: 0 });
      show();
      act(() => request(storage));
      expect(confirm()).toBeNull();
      expect(said()).toContain(SHORTCUT_REFUSED.pool);
      expect(get().gems).toBe(500);
      expect(get().storageUnlocked).toBe(false);
    });

    it('says short before pool: the wallet is the first thing a player can fix', () => {
      useGameStore.setState({ gems: storage.gems - 1, lastSyncedServerGems: 0 });
      show();
      act(() => request(storage));
      expect(said()).toContain(SHORTCUT_REFUSED.short);
      expect(said()).not.toContain(SHORTCUT_REFUSED.pool);
    });

    // The pool can fall while the confirm is up (a chargeback reconciled);
    // the store checks again at the spend, and says so rather than spending.
    it('says so when the pool fell while the confirm was up, and spends nothing', () => {
      useGameStore.setState({ gems: 500, lastSyncedServerGems: storage.gems });
      show();
      act(() => request(storage));
      act(() => useGameStore.setState({ lastSyncedServerGems: 0 }));
      armed();
      act(() => confirm().querySelector(`button[aria-label="Buy for ${storage.gems} gems"]`).click());
      expect(said()).toContain(SHORTCUT_REFUSED.pool);
      expect(get().gems).toBe(500);
      expect(get().storageUnlocked).toBe(false);
    });

    // A toast over a dialog is one line of title and two of description
    // (the budget the walk skip's refusals keep to as well): plain, and no
    // longer than they are.
    it('keeps its words short and plain, and ends on the fact that nothing was spent', () => {
      for (const [reason, line] of Object.entries(SHORTCUT_REFUSED)) {
        expect(line.length, reason).toBeLessThanOrEqual(48);
        expect(line, reason).not.toMatch(/!/);
        expect(line, reason).not.toMatch(/\b[A-Z]{2,}\b/);
      }
      expect(SHORTCUT_REFUSED.pool).toMatch(/No gems spent\.$/);
    });
  });
});

// What the store raises when the account refuses a Binder space it was paid for
// (gameStore's adoptConvenienceReceipt): an announcement over whatever is open,
// so a title on one line and a description in two, in the House's plain voice.
// A rule and a refund, so no joke and no exclamation mark.
describe('the notice that a refused Binder space was taken back', () => {
  it('keeps to the toast budget the till\'s notice keeps to, in the plain voice', () => {
    for (const notice of [BINDER_REFUSED_NOTICE, BINDER_NOT_BOUGHT_NOTICE]) {
      const { title, description } = notice;
      expect(title.length).toBeLessThanOrEqual(24);
      expect(description.length).toBeLessThanOrEqual(48);
      expect(title.startsWith(storage.name)).toBe(true);
      expect(description).toMatch(/Your gems are back\.$/);
      for (const line of [title, description]) {
        expect(line).not.toMatch(/!/);
        expect(line).not.toMatch(/\b[A-Z]{2,}\b/);
      }
    }
  });

  it('names the shortcut as the tile does, and says what the tile and the refusal say about the gems', () => {
    expect(BINDER_REFUSED_NOTICE.title.startsWith(storage.name)).toBe(true);
    for (const line of [BINDER_REFUSED_NOTICE.description, SHORTCUT_REFUSED.pool, BINDER_POOL_LINE]) {
      expect(line).toMatch(/\bbought\b/);
    }
    // And that they are back: the notice comes after the gems were taken, not
    // before like the refusal at the press.
    expect(BINDER_REFUSED_NOTICE.description).toMatch(/back\.$/);
    expect(SHORTCUT_REFUSED.pool).toMatch(/No gems spent\.$/);
  });
});
