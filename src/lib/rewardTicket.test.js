import { expect, it, vi } from 'vitest';
import { endsWithin } from './rewardTicket';

it('endsWithin says whether a job was over in time, however it ended', async () => {
  vi.useFakeTimers();
  try {
    await expect(endsWithin(Promise.resolve(), 5)).resolves.toBe(true);
    await expect(endsWithin(Promise.reject(new Error('no')), 5)).resolves.toBe(true);
    const late = endsWithin(new Promise(() => {}), 5);
    await vi.advanceTimersByTimeAsync(5);
    await expect(late).resolves.toBe(false);
  } finally {
    vi.useRealTimers();
  }
});
