// Short buzzes for a sit-down, a purchase, a hit, a KO, and a reward.
// iOS Safari has no vibration API; pulse returns false and changes nothing.
// prefers-reduced-motion (and the Animations switch, via data-motion) keep
// the phone still.

export const HAPTIC_PATTERNS = Object.freeze({
  fight: [12, 30, 18],
  buy: [16, 40, 16],
  tap: [10],
  hit: [10],
  ko: [16, 28, 22],
  reward: [12, 24, 12],
});

export const motionPrefersQuiet = () => {
  if (typeof document !== 'undefined' && document.documentElement?.dataset?.motion === 'off') return true;
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return true;
  return false;
};

/**
 * Buzz `kind` when haptics are on and the device can. Returns whether a
 * vibration was requested.
 */
export const pulse = (kind, enabled, vibrate = globalThis.navigator?.vibrate?.bind(globalThis.navigator)) => {
  const pattern = HAPTIC_PATTERNS[kind];
  if (!enabled || !pattern || typeof vibrate !== 'function') return false;
  if (motionPrefersQuiet()) return false;
  try {
    return vibrate(pattern) !== false;
  } catch {
    return false;
  }
};
