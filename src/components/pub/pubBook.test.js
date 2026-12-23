import { beforeEach, describe, expect, it } from 'vitest';
import { useGameStore } from '@/stores/gameStore';
import { takeMatch } from './pubBook';

const STORAGE = 'terrible-teddies-storage';
const state = () => useGameStore.getState();
/** Another tab writing the device's save, unheard here until it is read again. */
const elsewhere = (over) => {
  const saved = JSON.parse(localStorage.getItem(STORAGE));
  localStorage.setItem(STORAGE, JSON.stringify({ ...saved, state: { ...saved.state, ...over } }));
};

beforeEach(() => {
  localStorage.clear();
  useGameStore.setState(useGameStore.getInitialState(), true);
  useGameStore.setState({ ownerUserId: 'ana', coins: 100 });
});

describe('who may write a finished match into the save', () => {
  it('takes a match once, whichever tab asks again', () => {
    expect(takeMatch('m-1', 'ana')).toBe(true);
    expect(takeMatch('m-1', 'ana')).toBe(false);
    expect(takeMatch('m-2', 'ana')).toBe(true);
  });

  it('reads what another tab has earned before anything is written over it', () => {
    elsewhere({ coins: 900 });
    expect(takeMatch('m-1', 'ana')).toBe(true);
    expect(state().coins).toBe(900);
  });

  it('leaves alone a save that has gone to somebody else since', () => {
    elsewhere({ ownerUserId: 'bea' });
    expect(takeMatch('m-1', 'ana')).toBe(false);
    // Both seats of one match can be this device's: hers is still hers to take.
    expect(takeMatch('m-1', 'bea')).toBe(true);
  });

  it('keeps a short list, and starts a new one when it cannot read the old', () => {
    for (let i = 0; i < 40; i += 1) takeMatch(`m-${i}`, 'ana');
    expect(JSON.parse(localStorage.getItem('terrible-teddies-pub-booked'))).toHaveLength(20);
    localStorage.setItem('terrible-teddies-pub-booked', '{not a list');
    expect(takeMatch('m-39', 'ana')).toBe(true);
  });
});
