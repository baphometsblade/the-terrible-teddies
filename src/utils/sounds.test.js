import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync, readFileSync } from 'fs';
import { resolve } from 'path';

vi.mock('@/lib/audioEngine', async () => {
  const actual = await vi.importActual('@/lib/audioEngine');
  return actual;
});

class FakeParam {
  constructor() { this.value = 1; }
  setValueAtTime(v) { this.value = v; }
  cancelScheduledValues() {}
  linearRampToValueAtTime(v) { this.value = v; }
}
class FakeNode {
  constructor() {
    this.gain = new FakeParam();
    this.playbackRate = { value: 1 };
    this.loop = false;
  }
  connect() { return this; }
  start() {}
  stop() {}
}
class FakeCtx {
  constructor() {
    this.state = 'running';
    this.currentTime = 0;
    this.destination = {};
  }
  createGain() { return new FakeNode(); }
  createBufferSource() { return new FakeNode(); }
  decodeAudioData() { return Promise.resolve({ duration: 0.1 }); }
  resume() { this.state = 'running'; return Promise.resolve(); }
  suspend() { this.state = 'suspended'; return Promise.resolve(); }
  close() { this.state = 'closed'; return Promise.resolve(); }
}

async function freshModule() {
  vi.resetModules();
  globalThis.AudioContext = FakeCtx;
  globalThis.fetch = vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }));
  return import('./sounds.js');
}

beforeEach(async () => {
  const { resetAudioEngine } = await import('@/lib/audioEngine');
  resetAudioEngine();
  const { useGameStore } = await import('@/stores/gameStore');
  useGameStore.setState({
    soundEnabled: true, audioMuted: false, sfxVolume: 1, masterVolume: 1, hapticsEnabled: false,
  });
});

afterEach(async () => {
  const { resetAudioEngine } = await import('@/lib/audioEngine');
  resetAudioEngine();
});

describe('sound effects', () => {
  it('lists every clip the game can ask for', async () => {
    const { SOUND_SPECS } = await freshModule();
    expect(Object.keys(SOUND_SPECS).length).toBeGreaterThan(20);
  });

  it('plays nothing when sound is disabled', async () => {
    const { playSound, unlockAudio } = await freshModule();
    unlockAudio();
    expect(playSound('attack', false)).toBe(false);
  });

  it('still buzzes a hit when sound effects are off', async () => {
    const { playSound, unlockAudio } = await freshModule();
    const { useGameStore } = await import('@/stores/gameStore');
    const vibrate = vi.fn(() => true);
    vi.stubGlobal('navigator', { vibrate, userActivation: { isActive: true } });
    useGameStore.setState({ hapticsEnabled: true, soundEnabled: false });
    unlockAudio();
    expect(playSound('hitLight', false)).toBe(false);
    expect(vibrate).toHaveBeenCalled();
    vi.unstubAllGlobals();
    useGameStore.setState({ hapticsEnabled: false, soundEnabled: true });
  });

  it('plays nothing until a gesture has unlocked the mixer', async () => {
    const { playSound } = await freshModule();
    expect(playSound('attack', true)).toBe(false);
  });

  it('returns false for an unknown sound name rather than throwing', async () => {
    const { playSound, unlockAudio } = await freshModule();
    unlockAudio();
    expect(playSound('no-such-sound', true)).toBe(false);
  });

  it('constructs nothing when the mixer is muted, even with sound effects on', async () => {
    const { playSound, unlockAudio } = await freshModule();
    const { useGameStore } = await import('@/stores/gameStore');
    unlockAudio();
    useGameStore.setState({ audioMuted: true });
    expect(playSound('attack', true)).toBe(false);
    useGameStore.setState({ audioMuted: false, sfxVolume: 0.5 });
    expect(playSound('attack', true)).toBe(true);
    useGameStore.setState({ sfxVolume: 1 });
  });

  it('every spec has same-origin sources and a volume between 0 and 1', async () => {
    const { SOUND_SPECS } = await freshModule();
    for (const [name, spec] of Object.entries(SOUND_SPECS)) {
      expect(Array.isArray(spec.src), `${name} needs src list`).toBe(true);
      expect(spec.volume, `${name} volume out of range`).toBeGreaterThan(0);
      expect(spec.volume, `${name} volume out of range`).toBeLessThanOrEqual(1);
      for (const src of spec.src) {
        expect(/^https?:\/\//i.test(src), `${name} points at an external URL (${src})`).toBe(false);
        expect(src.startsWith('/sounds/'), `${name} should live under /sounds/`).toBe(true);
      }
    }
  });

  it('every clip it references actually exists on disk, in both formats', async () => {
    const { SOUND_SPECS } = await freshModule();
    for (const [name, spec] of Object.entries(SOUND_SPECS)) {
      for (const src of spec.src) {
        const file = resolve(process.cwd(), 'public', src.replace(/^\//, ''));
        expect(existsSync(file), `${name} points at ${src}, but public${src} does not exist`).toBe(true);
      }
    }
  });

  it('keeps the battle aliases the board used to speak', async () => {
    const { SOUND_SPECS } = await freshModule();
    expect(SOUND_SPECS.cardPlay.src[1]).toBe('/sounds/card-play.mp3');
    expect(SOUND_SPECS.heal.src[1]).toBe('/sounds/heal.mp3');
    expect(SOUND_SPECS.victory.src[1]).toBe('/sounds/victory.mp3');
    expect(SOUND_SPECS.trap.src[1]).toBe('/sounds/trap.mp3');
    expect(SOUND_SPECS.attack.src[0]).toBe('/sounds/hit-light.ogg');
  });

  it('does not import Howler', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/utils/sounds.js'), 'utf8');
    expect(src).not.toMatch(/howler/);
  });
});
