import { afterEach, describe, expect, it, vi } from 'vitest';
import { prefetchChunk } from './prefetchChunk';

describe('prefetchChunk', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('asks for the chunk and swallows a miss, so a later import can try again', async () => {
    const fetchImpl = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')));
    vi.stubGlobal('fetch', fetchImpl);
    await expect(prefetchChunk('/assets/GameBoard-abc.js')).resolves.toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledWith('/assets/GameBoard-abc.js');
  });

  it('does nothing without an address', async () => {
    const fetchImpl = vi.fn();
    vi.stubGlobal('fetch', fetchImpl);
    await prefetchChunk('');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
