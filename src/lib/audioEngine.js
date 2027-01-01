// A small Web Audio mixer. One context, two buses (sfx, music), decoded
// buffers cached after the first play, and a handful of live voices so a
// mash of taps cannot pile up. Nothing is fetched until a clip is asked for,
// and nothing is heard until a user gesture has unlocked the context.
//
// Safari will not start a context built outside a gesture, so unlock() is
// the only place the context is created.

import { SOUND_SPECS } from './audioCatalog';

export const MAX_VOICES = 8;
export const DUCK_GAIN = 0.42;
export const DUCK_MS = 180;

const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

const pickSource = (spec) => (Array.isArray(spec.src) ? spec.src : [spec.src]);

export class AudioEngine {
  constructor({
    Ctx = globalThis.AudioContext || globalThis.webkitAudioContext,
    fetchImpl = globalThis.fetch?.bind(globalThis),
    rng = Math.random,
  } = {}) {
    this.Ctx = Ctx;
    this.fetchImpl = fetchImpl;
    this.rng = rng;
    this.ctx = null;
    this.sfxGain = null;
    this.musicGain = null;
    this.masterGain = null;
    this.unlocked = false;
    this.hidden = false;
    this.sfxVolume = 1;
    this.musicVolume = 0;
    this.masterVolume = 1;
    this.buffers = new Map();
    this.loading = new Map();
    this.voices = [];
    this.musicVoice = null;
    this.duckUntil = 0;
    this.musicStarting = null;
  }

  /** Create and resume the context. Call from a user gesture. */
  unlock() {
    if (!this.Ctx) return false;
    if (!this.ctx) {
      try {
        this.ctx = new this.Ctx();
      } catch {
        this.Ctx = null;
        return false;
      }
      this.masterGain = this.ctx.createGain();
      this.sfxGain = this.ctx.createGain();
      this.musicGain = this.ctx.createGain();
      this.sfxGain.connect(this.masterGain);
      this.musicGain.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);
      this.applyGains();
    }
    this.unlocked = true;
    if (this.ctx.state === 'suspended' && !this.hidden) {
      try { this.ctx.resume(); } catch { /* a closed context stays quiet */ }
    }
    return true;
  }

  setMix({ masterVolume, sfxVolume, musicVolume } = {}) {
    if (masterVolume !== undefined) this.masterVolume = masterVolume;
    if (sfxVolume !== undefined) this.sfxVolume = sfxVolume;
    if (musicVolume !== undefined) this.musicVolume = musicVolume;
    this.applyGains();
    if (!(this.musicVolume > 0) || !(this.masterVolume > 0)) this.stopMusic();
  }

  applyGains() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const master = this.hidden ? 0 : this.masterVolume;
    this.masterGain.gain.setValueAtTime(master, t);
    this.sfxGain.gain.setValueAtTime(this.sfxVolume, t);
    const ducked = nowMs() < this.duckUntil ? DUCK_GAIN : 1;
    this.musicGain.gain.setValueAtTime(this.musicVolume * ducked, t);
  }

  setHidden(hidden) {
    this.hidden = !!hidden;
    this.applyGains();
    if (!this.ctx) return;
    if (this.hidden) {
      try { this.ctx.suspend(); } catch { /* ignore */ }
    } else if (this.unlocked) {
      try { this.ctx.resume(); } catch { /* ignore */ }
    }
  }

  async load(name) {
    const spec = SOUND_SPECS[name];
    if (!spec || !this.ctx || !this.fetchImpl) return null;
    if (this.buffers.has(name)) return this.buffers.get(name);
    if (this.loading.has(name)) return this.loading.get(name);
    const job = (async () => {
      for (const src of pickSource(spec)) {
        try {
          const res = await this.fetchImpl(src);
          if (!res?.ok) continue;
          const raw = await res.arrayBuffer();
          const buffer = await this.ctx.decodeAudioData(raw.slice(0));
          this.buffers.set(name, buffer);
          return buffer;
        } catch {
          // Try the fallback format. A miss is silence, never a throw.
        }
      }
      return null;
    })();
    this.loading.set(name, job);
    try {
      return await job;
    } finally {
      this.loading.delete(name);
    }
  }

  vary(spec) {
    const spread = spec.vary || 0;
    if (!(spread > 0)) return { rate: 1, gain: 1 };
    const rate = 1 + (this.rng() * 2 - 1) * spread;
    const gain = 1 + (this.rng() * 2 - 1) * spread * 0.6;
    return { rate, gain };
  }

  duck() {
    if (!this.ctx || !(this.musicVolume > 0)) return;
    this.duckUntil = nowMs() + DUCK_MS;
    const t = this.ctx.currentTime;
    this.musicGain.gain.cancelScheduledValues(t);
    this.musicGain.gain.setValueAtTime(this.musicVolume * DUCK_GAIN, t);
    this.musicGain.gain.linearRampToValueAtTime(this.musicVolume, t + DUCK_MS / 1000);
  }

  pruneVoices() {
    this.voices = this.voices.filter((voice) => voice.live);
    while (this.voices.length >= MAX_VOICES) {
      const oldest = this.voices.shift();
      try { oldest.node.stop(); } catch { /* already stopped */ }
    }
  }

  /**
   * Play a catalogued clip. Returns whether a voice was started or queued
   * on a load already in flight. Unknown names, a locked context, mute, and
   * a hidden tab all return false and fetch nothing.
   */
  play(name) {
    const spec = SOUND_SPECS[name];
    if (!spec || spec.bus === 'music') return false;
    if (!this.unlocked || this.hidden) return false;
    if (!(this.masterVolume > 0) || !(this.sfxVolume > 0)) return false;
    if (!this.unlock()) return false;
    const start = (buffer) => {
      if (!buffer || !this.ctx || this.hidden) return false;
      if (!(this.masterVolume > 0) || !(this.sfxVolume > 0)) return false;
      this.pruneVoices();
      const node = this.ctx.createBufferSource();
      const gain = this.ctx.createGain();
      const { rate, gain: wobble } = this.vary(spec);
      node.buffer = buffer;
      node.playbackRate.value = rate;
      gain.gain.value = spec.volume * wobble;
      node.connect(gain);
      gain.connect(this.sfxGain);
      const voice = { node, live: true };
      node.onended = () => { voice.live = false; };
      this.voices.push(voice);
      try { node.start(); } catch { return false; }
      this.duck();
      return true;
    };
    const cached = this.buffers.get(name);
    if (cached) return start(cached);
    this.load(name).then(start);
    return true;
  }

  async startMusic(name = 'pubLoop') {
    const spec = SOUND_SPECS[name];
    if (!spec?.loop) return false;
    if (!this.unlocked || this.hidden) return false;
    if (!(this.masterVolume > 0) || !(this.musicVolume > 0)) {
      this.stopMusic();
      return false;
    }
    if (!this.unlock()) return false;
    if (this.musicVoice?.live) return true;
    if (this.musicStarting) return this.musicStarting;
    this.musicStarting = (async () => {
      const buffer = await this.load(name);
      if (!buffer || !this.ctx || this.hidden || !(this.masterVolume > 0) || !(this.musicVolume > 0)) return false;
      if (this.musicVoice?.live) return true;
      this.stopMusic();
      const node = this.ctx.createBufferSource();
      const gain = this.ctx.createGain();
      node.buffer = buffer;
      node.loop = true;
      gain.gain.value = spec.volume;
      node.connect(gain);
      gain.connect(this.musicGain);
      const voice = { node, live: true };
      node.onended = () => { voice.live = false; };
      this.musicVoice = voice;
      try { node.start(); } catch { return false; }
      this.applyGains();
      return true;
    })().finally(() => { this.musicStarting = null; });
    return this.musicStarting;
  }

  stopMusic() {
    if (!this.musicVoice) return;
    try { this.musicVoice.node.stop(); } catch { /* already stopped */ }
    this.musicVoice.live = false;
    this.musicVoice = null;
  }

  stop() {
    this.stopMusic();
    for (const voice of this.voices) {
      try { voice.node.stop(); } catch { /* ignore */ }
    }
    this.voices = [];
    const ctx = this.ctx;
    this.ctx = null;
    this.sfxGain = null;
    this.musicGain = null;
    this.masterGain = null;
    this.unlocked = false;
    if (ctx && typeof ctx.close === 'function') {
      try { ctx.close(); } catch { /* ignore */ }
    }
  }
}

let shared = null;

export const getAudioEngine = () => {
  if (!shared) shared = new AudioEngine();
  return shared;
};

export const resetAudioEngine = () => {
  shared?.stop();
  shared = null;
};
