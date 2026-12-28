import { describe, expect, it, vi } from 'vitest';
import {
  armFallbackTicket, armRewardTicket, createRewardSlot, FALLBACK_WAIT_MS, SEND_FIRST_MS, settleRewardTicket,
} from './rewardTicket';

describe('reward ticket slot', () => {
  it('redeems the fight that was dealt, then issues the next one', async () => {
    const slot = createRewardSlot();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const issue = vi.fn()
      .mockImplementationOnce(() => gate.then(() => ({ ticket_id: 'a' })))
      .mockImplementationOnce(async () => ({ ticket_id: 'b' }));
    const sync = vi.fn(async (id) => ({ id }));
    const close = vi.fn();

    const first = armRewardTicket(slot, 'house', issue);
    const settled = settleRewardTicket(slot, true, sync, close);
    const second = armRewardTicket(slot, 'house', issue);
    expect(issue).toHaveBeenCalledTimes(1);

    release();
    await first;
    await settled;
    expect(sync).toHaveBeenCalledWith('a');
    expect(close).not.toHaveBeenCalled();

    await second;
    expect(issue).toHaveBeenCalledTimes(2);
    expect(slot.current.takeId()).toBe('b');
  });

  it('settles a fight once, and a loss closes the ticket', async () => {
    const slot = createRewardSlot();
    const issue = vi.fn(async () => ({ ticket_id: 'a' }));
    const sync = vi.fn();
    const close = vi.fn(async (id) => ({ id }));
    await armRewardTicket(slot, 'practice', issue);
    const first = settleRewardTicket(slot, false, sync, close);
    const second = settleRewardTicket(slot, false, sync, close);
    expect(second).toBe(first);
    await first;
    expect(close).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledWith('a');
    expect(sync).not.toHaveBeenCalled();
  });

  // Play Again on a connection that has stalled: the last win was still being
  // sent, and the table stayed empty for as long as that took.
  it('goes without a ticket when the last fight is still being redeemed, and leaves that one be', async () => {
    vi.useFakeTimers();
    try {
      const slot = createRewardSlot();
      const issue = vi.fn(async () => ({ ticket_id: 'a' }));
      await armRewardTicket(slot, 'house', issue);
      settleRewardTicket(slot, true, () => new Promise(() => {}), vi.fn());

      const dealt = vi.fn();
      armRewardTicket(slot, 'house', issue).then(dealt);
      await vi.advanceTimersByTimeAsync(SEND_FIRST_MS - 1);
      expect(dealt).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(dealt).toHaveBeenCalledWith(null);
      expect(issue).toHaveBeenCalledTimes(1);

      const sync = vi.fn();
      await expect(settleRewardTicket(slot, true, sync, vi.fn())).resolves.toBeNull();
      expect(sync).not.toHaveBeenCalled();
      // The next one has nothing to wait for.
      await expect(armRewardTicket(slot, 'house', issue)).resolves.toEqual({ ticket_id: 'a' });
      expect(slot.current.skipped).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('holds a fallback ticket without making the deal wait for it', async () => {
    const slot = createRewardSlot();
    await armRewardTicket(slot, 'house', async () => null);
    let release;
    const pending = armFallbackTicket(slot, () => new Promise((resolve) => { release = resolve; }));
    expect(slot.current.takeId()).toBeNull();
    const sync = vi.fn(async (id) => ({ id }));
    const settled = settleRewardTicket(slot, true, sync, vi.fn());
    await vi.waitFor(() => expect(release).toEqual(expect.any(Function)));
    release({ ticket_id: 'fallback' });
    await pending;
    await settled;
    expect(sync).toHaveBeenCalledWith('fallback');
  });

  it('opens a fallback ticket only after the last result has finished redeeming', async () => {
    vi.useFakeTimers();
    try {
      const slot = createRewardSlot();
      await armRewardTicket(slot, 'house', async () => ({ ticket_id: 'a' }));
      let finish;
      settleRewardTicket(slot, true, () => new Promise((resolve) => { finish = resolve; }), vi.fn());
      const dealt = armRewardTicket(slot, 'house', async () => ({ ticket_id: 'b' }));
      await vi.advanceTimersByTimeAsync(SEND_FIRST_MS);
      await dealt;
      expect(slot.current.skipped).toBe(true);
      const issue = vi.fn(async () => ({ ticket_id: 'fallback' }));
      const fallback = armFallbackTicket(slot, issue);
      await Promise.resolve();
      expect(issue).not.toHaveBeenCalled();
      expect(slot.current.takeId()).toBeNull();
      finish({ ok: true });
      await fallback;
      expect(issue).toHaveBeenCalledTimes(1);
      expect(slot.current.takeId()).toBe('fallback');
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives up on a fallback ticket when the last redeem hangs past the wait', async () => {
    vi.useFakeTimers();
    try {
      const slot = createRewardSlot();
      await armRewardTicket(slot, 'house', async () => ({ ticket_id: 'a' }));
      settleRewardTicket(slot, true, () => new Promise(() => {}), vi.fn());
      const dealt = armRewardTicket(slot, 'house', async () => ({ ticket_id: 'b' }));
      await vi.advanceTimersByTimeAsync(SEND_FIRST_MS);
      await dealt;
      const issue = vi.fn(async () => ({ ticket_id: 'fallback' }));
      const fallback = armFallbackTicket(slot, issue);
      await vi.advanceTimersByTimeAsync(FALLBACK_WAIT_MS);
      await fallback;
      expect(issue).not.toHaveBeenCalled();
      expect(slot.current.takeId()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives each fight its own id', async () => {
    const slot = createRewardSlot();
    await armRewardTicket(slot, 'house', async () => ({ ticket_id: 'a' }));
    const first = slot.current.id;
    await armRewardTicket(slot, 'house', async () => ({ ticket_id: 'b' }));
    expect(first).toEqual(expect.any(String));
    expect(slot.current.id).not.toBe(first);
  });
});
