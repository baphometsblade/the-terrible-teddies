// The star and the share on a night, passed from the night that is open to the
// list it was opened from. Player Stats stays up behind it, and would go on
// saying what the bar said before.
const listeners = new Set();

/** Hears `(id, marks)` for each star or share the bar has taken. Returns its release. */
export function onNightMarked(listener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** `marks` is what changed on the row: `starred`, or `privacy`. */
export function markNight(id, marks) {
  listeners.forEach((listener) => listener(id, marks));
}
