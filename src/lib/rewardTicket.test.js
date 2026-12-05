import { describe, expect, it, vi } from 'vitest';
import { armRewardTicket, createRewardSlot, settleRewardTicket } from './rewardTicket';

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
});
