import { useGameStore } from '@/stores/gameStore';
import { effectiveSfxVolume } from '@/lib/audioMix';
import { SOUND_SPECS } from '@/lib/audioCatalog';
import { getAudioEngine } from '@/lib/audioEngine';
import { pulse } from '@/lib/haptics';

export { SOUND_SPECS };

const HAPTIC_FOR = {
  hitLight: 'hit',
  hitHeavy: 'hit',
  attack: 'hit',
  damage: 'hit',
  ko: 'ko',
  victory: 'reward',
  coin: 'reward',
  gem: 'reward',
  levelUp: 'reward',
  quest: 'reward',
  matchFound: 'reward',
};

const mixerGain = (enabled) => {
  try {
    return effectiveSfxVolume({ ...useGameStore.getState(), soundEnabled: enabled });
  } catch {
    return enabled ? 1 : 0;
  }
};

const maybeHaptic = (name) => {
  const kind = HAPTIC_FOR[name];
  if (!kind) return;
  try {
    const state = useGameStore.getState();
    pulse(kind, state.hapticsEnabled === true);
  } catch {
    // A store that is not up yet cannot buzz, and does not need to.
  }
};

// Plays `name` if the player has sound enabled and the mixer is up. Returns
// whether it played, so callers (and tests) can tell "muted" apart from
// "unknown sound". The engine stays locked until a gesture; a play before
// that is silence, not a queued noise for later.
export function playSound(name, enabled) {
  const spec = SOUND_SPECS[name];
  if (!spec || spec.bus === 'music') return false;
  maybeHaptic(name);
  const gain = mixerGain(enabled);
  if (!(gain > 0)) return false;
  const engine = getAudioEngine();
  if (!engine.unlocked && globalThis.navigator?.userActivation?.isActive) engine.unlock();
  const state = (() => {
    try { return useGameStore.getState(); } catch { return {}; }
  })();
  engine.setMix({
    masterVolume: state.audioMuted ? 0 : (state.masterVolume ?? 1),
    sfxVolume: enabled === false ? 0 : (state.sfxVolume ?? 1),
    musicVolume: engine.musicVolume,
  });
  return engine.play(name);
}

export function unlockAudio() {
  return getAudioEngine().unlock();
}
