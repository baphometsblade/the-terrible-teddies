import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioEngine, DUCK_GAIN, MAX_VOICES, resetAudioEngine } from './audioEngine';
import { SOUND_SPECS } from './audioCatalog';

class FakeParam {
  constructor(value = 1) { this.value = value; }
  setValueAtTime(v) { this.value = v; }
  cancelScheduledValues() {}
  linearRampToValueAtTime(v) { this.value = v; }
}

class FakeNode {
  constructor() {
    this.gain = new FakeParam(1);
    this.playbackRate = { value: 1 };
    this.loop = false;
    this.buffer = null;
    this.started = false;
    this.stopped = false;
    this.onended = null;
  }
  connect() { return this; }
  start() { this.started = true; }
  stop() { this.stopped = true; this.onended?.(); }
}

class FakeCtx {
  constructor() {
    this.state = 'running';
    this.currentTime = 0;
    this.destination = {};
    this.sources = [];
  }
  createGain() { return new FakeNode(); }
  createBufferSource() {
    const node = new FakeNode();
    this.sources.push(node);
    return node;
  }
  decodeAudioData(raw) {
    return Promise.resolve({ duration: 0.1, byteLength: raw.byteLength });
  }
  resume() { this.state = 'running'; return Promise.resolve(); }
  suspend() { this.state = 'suspended'; return Promise.resolve(); }
  close() { this.state = 'closed'; return Promise.resolve(); }
}

const fakeFetch = (ok = true) => vi.fn(async () => ({
  ok,
  arrayBuffer: async () => new ArrayBuffer(8),
}));

describe('audio engine', () => {
  let engine;
  let fetchImpl;

  beforeEach(() => {
    fetchImpl = fakeFetch();
    engine = new AudioEngine({ Ctx: FakeCtx, fetchImpl, rng: () => 0.5 });
  });

  afterEach(() => {
    engine.stop();
    resetAudioEngine();
  });

  it('builds no context and fetches nothing until a gesture unlocks it', () => {
    expect(engine.ctx).toBeNull();
    expect(engine.play('tap')).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('unlocks on a gesture and then plays a catalogued clip', async () => {
    expect(engine.unlock()).toBe(true);
    expect(engine.play('tap')).toBe(true);
    await vi.waitFor(() => expect(engine.buffers.has('tap')).toBe(true));
    await vi.waitFor(() => expect(engine.ctx.sources.some((node) => node.started)).toBe(true));
    expect(fetchImpl).toHaveBeenCalled();
    expect(SOUND_SPECS.tap.src[0]).toMatch(/^\/sounds\/.+\.ogg$/);
  });

  it('does not fetch a clip the mixer has silenced', () => {
    engine.unlock();
    engine.setMix({ sfxVolume: 0 });
    expect(engine.play('tap')).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('reuses a decoded buffer instead of fetching again', async () => {
    engine.unlock();
    engine.play('tap');
    await vi.waitFor(() => expect(engine.buffers.has('tap')).toBe(true));
    fetchImpl.mockClear();
    expect(engine.play('tap')).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('varies pitch so repeats are not identical', () => {
    const spec = SOUND_SPECS.tap;
    engine.rng = () => 0;
    const low = engine.vary(spec);
    engine.rng = () => 1;
    const high = engine.vary(spec);
    expect(low.rate).toBeLessThan(1);
    expect(high.rate).toBeGreaterThan(1);
  });

  it('ducks music while a sound effect is playing', async () => {
    engine.unlock();
    engine.setMix({ musicVolume: 1, sfxVolume: 1, masterVolume: 1 });
    engine.play('hitLight');
    await vi.waitFor(() => expect(engine.ctx.sources.length).toBeGreaterThan(0));
    expect(engine.duckUntil).toBeGreaterThan(0);
    expect(DUCK_GAIN).toBeLessThan(1);
  });

  it('suspends while the tab is hidden and stays silent', () => {
    engine.unlock();
    engine.setHidden(true);
    expect(engine.ctx.state).toBe('suspended');
    expect(engine.play('tap')).toBe(false);
    engine.setHidden(false);
    expect(engine.ctx.state).toBe('running');
  });

  it('caps live voices so a mash cannot pile up', async () => {
    engine.unlock();
    engine.play('tap');
    await vi.waitFor(() => expect(engine.buffers.has('tap')).toBe(true));
    for (let i = 0; i < MAX_VOICES + 3; i += 1) engine.play('tap');
    expect(engine.voices.length).toBeLessThanOrEqual(MAX_VOICES);
  });

  it('retries a clip whose first load failed', async () => {
    let calls = 0;
    fetchImpl = vi.fn(async () => {
      calls += 1;
      if (calls <= 2) return { ok: false, arrayBuffer: async () => new ArrayBuffer(0) };
      return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) };
    });
    engine = new AudioEngine({ Ctx: FakeCtx, fetchImpl, rng: () => 0.5 });
    engine.unlock();
    expect(await engine.load('tap')).toBeNull();
    expect(await engine.load('tap')).toBeTruthy();
  });

  it('returns false for an unknown name', () => {
    engine.unlock();
    expect(engine.play('no-such-sound')).toBe(false);
  });

  it('falls back to the next source when the first will not decode', async () => {
    fetchImpl = vi.fn(async (src) => ({
      ok: src.endsWith('.mp3'),
      arrayBuffer: async () => new ArrayBuffer(8),
    }));
    engine = new AudioEngine({ Ctx: FakeCtx, fetchImpl, rng: () => 0.5 });
    engine.unlock();
    const buffer = await engine.load('tap');
    expect(buffer).toBeTruthy();
    expect(fetchImpl.mock.calls.map((call) => call[0])).toEqual(SOUND_SPECS.tap.src);
  });
});
