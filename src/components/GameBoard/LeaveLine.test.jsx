import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import LeaveLine, { LEAVE_LINE } from './LeaveLine';
import { TAUNTS } from '@/lib/social/taunts';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container;
let root;
beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const lines = () => [...container.querySelectorAll('button')];
const says = () => container.querySelector('[role="status"]').textContent;
const press = (line) => act(async () => { lines().find((b) => b.textContent === line).click(); });
async function open(onLeave) {
  await act(async () => { root.render(<LeaveLine onLeave={onLeave} />); });
  await act(async () => { vi.advanceTimersByTime(1000); });
}

describe('the line left for a rival', () => {
  // The buttons once printed a short name the table no longer had: eight blanks.
  it('is offered in the words the rival is left with', async () => {
    await open(vi.fn());
    expect(lines().map((b) => b.textContent)).toEqual(TAUNTS.map(({ line }) => line));
  });

  it('is said to be left once the server has it, and not before', async () => {
    let answer;
    const onLeave = vi.fn(() => new Promise((resolve) => { answer = resolve; }));
    await open(onLeave);
    await press(TAUNTS[2].line);
    expect(onLeave.mock.calls).toEqual([[TAUNTS[2].id]]);
    expect(says()).toBe(LEAVE_LINE.going);
    // One a fight: another press while it is on its way is not a second line.
    await press(TAUNTS[4].line);
    expect(onLeave).toHaveBeenCalledTimes(1);
    await act(async () => { answer({ ok: true, taunt: TAUNTS[2].id }); });
    expect(says()).toContain(TAUNTS[2].line);
    expect(lines()).toEqual([]);
    expect(document.activeElement).toBe(container.querySelector('[role="status"]'));
  });

  it.each([
    ['closed', LEAVE_LINE.closed, 0],
    ['fight', LEAVE_LINE.noFight, 0],
    ['server', LEAVE_LINE.lost, TAUNTS.length],
    ['slow', LEAVE_LINE.lost, TAUNTS.length],
  ])('that came back %s says so, and can be picked again only when that could help', async (reason, words, left) => {
    await open(async () => ({ ok: false, reason }));
    await press(TAUNTS[0].line);
    expect(says()).toBe(words);
    expect(lines()).toHaveLength(left);
  });

  it('that never got an answer can be picked again', async () => {
    const onLeave = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ ok: true });
    await open(onLeave);
    await press(TAUNTS[0].line);
    expect(says()).toBe(LEAVE_LINE.lost);
    await press(TAUNTS[0].line);
    expect(says()).toContain(TAUNTS[0].line);
  });

  it('is not picked by the press that ended the fight', async () => {
    const onLeave = vi.fn();
    await act(async () => { root.render(<LeaveLine onLeave={onLeave} />); });
    await press(TAUNTS[0].line);
    expect(onLeave).not.toHaveBeenCalled();
  });
});
