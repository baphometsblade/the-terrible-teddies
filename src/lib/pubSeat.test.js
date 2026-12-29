import {
  afterEach, beforeEach, describe, expect, it, vi,
} from 'vitest';
import {
  PUB_SEAT_KEY, PUB_SEAT_MS, dropPubSeat, hasPubSeat, holdPubSeat,
} from './pubSeat.js';
import { HEARTBEAT_STALE_MS, RECONNECT_GRACE_MS, TURN_MS } from './pvp/timing.js';

const T = 1_800_000_000_000;

beforeEach(() => window.sessionStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('the match this tab is sitting at', () => {
  it('is there after a reload, for the account that was playing it', () => {
    holdPubSeat('ada', T);
    expect(hasPubSeat('ada', T + 30_000)).toBe(true);
    expect(hasPubSeat('bea', T + 30_000)).toBe(false);
    expect(hasPubSeat(undefined, T + 30_000)).toBe(false);
  });

  it('is gone once the match is over or the pub is left', () => {
    holdPubSeat('ada', T);
    dropPubSeat();
    expect(hasPubSeat('ada', T + 1)).toBe(false);
  });

  it('outlasts anything a match can do without this seat, and then lapses', () => {
    // The turn, its one extension and the sweep's minute.
    expect(PUB_SEAT_MS).toBeGreaterThan(TURN_MS + RECONNECT_GRACE_MS + HEARTBEAT_STALE_MS + 60_000);
    holdPubSeat('ada', T);
    expect(hasPubSeat('ada', T + PUB_SEAT_MS - 1)).toBe(true);
    expect(hasPubSeat('ada', T + PUB_SEAT_MS)).toBe(false);
    // A clock put back is not a seat from the future.
    expect(hasPubSeat('ada', T - 1)).toBe(false);
  });

  it('is not made out of a record it cannot read, or a storage that is shut', () => {
    for (const bad of ['', 'null', '{', '7', '{"uid":"ada"}', '{"uid":"ada","at":"soon"}']) {
      window.sessionStorage.setItem(PUB_SEAT_KEY, bad);
      expect(hasPubSeat('ada', T), bad).toBe(false);
    }
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('shut'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('shut'); });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('shut'); });
    expect(() => { holdPubSeat('ada', T); dropPubSeat(); }).not.toThrow();
    expect(hasPubSeat('ada', T)).toBe(false);
  });
});
