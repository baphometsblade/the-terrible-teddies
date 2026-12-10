import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import BackRoom from './BackRoom';
import { useGameStore } from '@/stores/gameStore';
import { useToast, resetToasts } from '@/components/ui/use-toast';
import { REPEAT_BUY_MS } from './StoreTile';
import { CRAWL_SKIPS_PER_DAY, CRAWL_SKIP_REFUSED, skipGemPrice } from '@/lib/convenience';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const HOUR = 60 * 60 * 1000;

// The walk between bar-crawl stops can be skipped for gems. Gems are bought
// with real money and a spend cannot be undone, so the skip spends from the
// store's gem confirm, as the Shortcuts and a paid reroll do: a press only
// asks, and only the confirm's own button spends. It used to spend on the
// press, and a held Enter could press it again.
describe('skipping the walk in the back room', () => {
  const WALK_LEFT = 2.5 * HOUR;
  const PRICE = skipGemPrice(WALK_LEFT);
  const get = () => useGameStore.getState();
  let host;
  let root;
  let probeRoot;
  let toasts;

  const skip = () => [...host.querySelectorAll('button')].find((b) => b.textContent.startsWith('Skip the walk'));
  const confirm = () => [...host.querySelectorAll('[role="dialog"]')]
    .find((d) => d.getAttribute('aria-label') !== 'The back room') ?? null;
  const confirmButton = () => confirm().querySelector(`button[aria-label="Skip for ${PRICE} gems"]`);
  const cancelButton = () => [...confirm().querySelectorAll('button')].find((b) => b.textContent === 'Cancel');
  const armed = () => act(() => { vi.advanceTimersByTime(REPEAT_BUY_MS + 1); });
  const said = () => (toasts.at(-1) ?? []).map((t) => t.description);
  const keydown = (el, init) => {
    const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    act(() => { el.dispatchEvent(e); });
    return e;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    useGameStore.setState(useGameStore.getInitialState(), true);
    // Past the crawl's door, one stop met, and the walk to the next one on.
    useGameStore.setState({
      gems: 100, totalBattles: 5, weekBattles: 1,
      crawlTimer: true, crawlGateUntil: Date.now() + WALK_LEFT, crawlGatedStop: 'door',
    });
    toasts = [];
    const Probe = () => { toasts.push(useToast().toasts); return null; };
    probeRoot = createRoot(document.createElement('div'));
    act(() => probeRoot.render(<Probe />));
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(<BackRoom onClose={() => {}} />));
  });

  afterEach(() => {
    act(() => root.unmount());
    act(() => probeRoot.unmount());
    host.remove();
    act(() => resetToasts());
    vi.useRealTimers();
  });

  it('only asks on the press, with the price, and spends nothing', () => {
    expect(skip().textContent).toBe(`Skip the walk · ${PRICE} gems`);
    act(() => skip().click());
    expect(get().gems).toBe(100);
    expect(get().crawlGateUntil).toBeGreaterThan(Date.now());
    expect(confirm().textContent).toContain('Skip the walk?');
    expect(confirm().textContent).toContain(`You have 100 gems · ${100 - PRICE} after`);
    expect(confirmButton()).not.toBeNull();
    // A second press while it is up does not open another.
    act(() => skip().click());
    expect(host.querySelectorAll('[role="dialog"]')).toHaveLength(2);
  });

  it('spends once, from the confirm', () => {
    act(() => skip().click());
    armed();
    const button = confirmButton();
    act(() => button.click());
    act(() => button.click());
    expect(get().gems).toBe(100 - PRICE);
    expect(get().skipsToday).toBe(1);
    expect(get().crawlGateUntil).toBe(0);
    expect(confirm()).toBeNull();
    expect(skip()).toBeUndefined();
    expect(host.querySelector('[role="status"]').textContent).toBe(`Walk skipped. ${PRICE} gems. The stops did not get easier.`);
  });

  it('spends nothing on Cancel', () => {
    act(() => skip().click());
    armed();
    act(() => cancelButton().click());
    expect(confirm()).toBeNull();
    expect(get().gems).toBe(100);
    expect(get().skipsToday).toBe(0);
    expect(get().crawlGateUntil).toBeGreaterThan(Date.now());
  });

  it("ignores a held key's auto-repeat, on the skip and on the confirm", () => {
    expect(keydown(skip(), { key: 'Enter', repeat: true }).defaultPrevented).toBe(true);
    expect(keydown(skip(), { key: ' ', repeat: true }).defaultPrevented).toBe(true);
    expect(keydown(skip(), { key: 'Enter' }).defaultPrevented).toBe(false);
    act(() => skip().click());
    armed();
    expect(keydown(confirmButton(), { key: 'Enter', repeat: true }).defaultPrevented).toBe(true);
    expect(get().gems).toBe(100);
  });

  it('says "Not enough gems" at once, with no confirm, when the balance is short', () => {
    act(() => useGameStore.setState({ gems: PRICE - 1 }));
    act(() => skip().click());
    expect(confirm()).toBeNull();
    expect(get().gems).toBe(PRICE - 1);
    expect(get().crawlGateUntil).toBeGreaterThan(Date.now());
    expect(said()).toContain(CRAWL_SKIP_REFUSED.short);
  });

  it("says so at once, with no confirm, once the day's skips are used", () => {
    act(() => useGameStore.setState({ skipDay: new Date().toDateString(), skipsToday: CRAWL_SKIPS_PER_DAY }));
    act(() => skip().click());
    expect(confirm()).toBeNull();
    expect(get().gems).toBe(100);
    expect(said()).toContain(CRAWL_SKIP_REFUSED.cap);
  });

  it('says so, and spends nothing, when the store refuses a confirmed one', () => {
    act(() => skip().click());
    // Another tab used the day's skips while this confirm was up.
    act(() => useGameStore.setState({ skipDay: new Date().toDateString(), skipsToday: CRAWL_SKIPS_PER_DAY }));
    armed();
    act(() => confirmButton().click());
    expect(get().gems).toBe(100);
    expect(said()).toContain(CRAWL_SKIP_REFUSED.cap);
  });
});
