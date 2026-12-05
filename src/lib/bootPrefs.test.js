import { describe, expect, it } from 'vitest';
import { applyBootPrefs, readBootPrefs } from './bootPrefs';

const memory = (raw) => ({
  getItem: () => raw,
});

describe('boot preferences', () => {
  it('reads the persist record without the game store', () => {
    const prefs = readBootPrefs(memory(JSON.stringify({
      state: {
        animationsEnabled: false,
        textSize: 'larger',
        colorblindSafe: true,
        equippedBoard: 'velvet',
      },
    })));
    expect(prefs).toEqual({
      animationsEnabled: false,
      textSize: 'larger',
      colorblindSafe: true,
      board: 'velvet',
    });
  });

  it('survives a storage getter that throws', () => {
    const desc = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() { throw new DOMException('denied', 'SecurityError'); },
    });
    try {
      expect(readBootPrefs().animationsEnabled).toBe(true);
    } finally {
      Object.defineProperty(window, 'localStorage', desc);
    }
  });

  it('falls back when the record is missing or junk', () => {
    expect(readBootPrefs(memory(null)).animationsEnabled).toBe(true);
    expect(readBootPrefs(memory('not json')).textSize).toBe('default');
    expect(readBootPrefs(memory(JSON.stringify({ state: { equippedBoard: 'house-board' } }))).board).toBeNull();
  });

  it('writes the same data attributes the store-backed prefs use', () => {
    const root = document.createElement('html');
    applyBootPrefs({
      animationsEnabled: false,
      textSize: 'large',
      colorblindSafe: true,
      board: 'velvet',
    }, root);
    expect(root.dataset.motion).toBe('off');
    expect(root.dataset.text).toBe('large');
    expect(root.dataset.cb).toBe('safe');
    expect(root.dataset.board).toBe('velvet');
    applyBootPrefs({
      animationsEnabled: true,
      textSize: 'default',
      colorblindSafe: false,
      board: null,
    }, root);
    expect(root.dataset.board).toBeUndefined();
  });
});
