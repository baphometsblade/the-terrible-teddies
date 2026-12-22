// What a list row calls a night: the two names in its log. The log is the
// player's own text, so the list takes what is a name and leaves the rest.

export function nightTitle(names) {
  const list = Array.isArray(names) ? names.filter((name) => typeof name === 'string' && name) : [];
  return list.slice(0, 2).join(' · ') || 'A night';
}
