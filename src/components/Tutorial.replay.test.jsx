import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Tutorial from './Tutorial';
import { useGameStore } from '@/stores/gameStore';
import { COACH_KEY, coachDue, readCoach, sendCoachAway } from '@/lib/coach';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container;
let root;
const buttons = () => [...container.querySelectorAll('button')];
const named = (text) => buttons().find((b) => b.textContent.trim() === text);
const seat = () => buttons().find((b) => b.textContent.includes('Chuck'));
const open = async (props = {}) => {
  await act(async () => {
    root.render(<Tutorial onClose={() => {}} onStartGame={() => {}} onReplayLesson={() => {}} {...props} />);
  });
};
const newPlayer = () => useGameStore.setState({ totalBattles: 0, firstFightSeen: false, coachNextFight: false });
const regular = () => useGameStore.setState({ totalBattles: 61, firstFightSeen: true, coachNextFight: false });

beforeEach(() => {
  localStorage.removeItem(COACH_KEY);
  newPlayer();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => { root.unmount(); });
  container.remove();
});

describe('How to play, for a new player', () => {
  it('has a way past the lecture on every page of it, straight to a coached fight', async () => {
    const onStartGame = vi.fn();
    await open({ onStartGame });
    const pages = buttons().filter((b) => b.hasAttribute('data-step-dot')).length;
    for (let i = 1; i < pages; i += 1) {
      expect(seat().textContent, `step ${i}`).toContain('Skip the lecture');
      await act(async () => { named('Next').click(); });
    }
    expect(named('Next')).toBeUndefined();
    expect(named('Start Playing!')).toBeTruthy();
    await act(async () => { buttons().find((b) => b.hasAttribute('data-step-dot')).click(); });
    const skip = seat();
    // What it says to the eye it says to the ear, and what it does.
    for (const line of skip.querySelectorAll('span')) expect(skip.getAttribute('aria-label')).toContain(line.textContent);
    expect(skip.getAttribute('aria-label')).toMatch(/start the fight/i);
    expect(skip.className).toMatch(/h-11/);
    await act(async () => { skip.click(); });
    expect(onStartGame).toHaveBeenCalledTimes(1);
    // The promise on the button: the next deal comes with the coach.
    expect(coachDue({ save: useGameStore.getState() })).toBe(true);
  });

  it('has one brass button to a page, and no second door to the same fight', async () => {
    await open();
    expect(buttons().filter((b) => /\bbtn-brass\b/.test(b.className))).toEqual([seat()]);
    expect(named('Replay the lesson')).toBeUndefined();
  });
});

describe('How to play, for a regular', () => {
  it('promises no coach, and offers the lesson instead', async () => {
    regular();
    const onReplayLesson = vi.fn();
    const onStartGame = vi.fn();
    await open({ onReplayLesson, onStartGame });
    expect(container.textContent).not.toContain('Skip the lecture');
    expect(seat().textContent).toBe("Sit on Chuck's lap");
    expect(seat().getAttribute('aria-label')).toMatch(/start the fight/i);
    await act(async () => { seat().click(); });
    expect(onStartGame).toHaveBeenCalledTimes(1);
    expect(coachDue({ save: useGameStore.getState() })).toBe(false);

    const replay = named('Replay the lesson');
    expect(replay.className).toMatch(/h-11/);
    await act(async () => { replay.click(); });
    expect(onReplayLesson).toHaveBeenCalledTimes(1);
    expect(coachDue({ save: useGameStore.getState() })).toBe(true);
  });

  it('brings back a coach who was sent home, for the one fight', async () => {
    sendCoachAway();
    await open();
    expect(container.textContent).not.toContain('Skip the lecture');
    await act(async () => { named('Replay the lesson').click(); });
    expect(readCoach()).toMatchObject({ off: true, next: true });
  });
});
