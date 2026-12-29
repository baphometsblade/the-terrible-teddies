// What a list row calls a night: the two names in its log. The log is the
// player's own text, so the list takes what is a name and leaves the rest.

export function nightTitle(names) {
  const list = Array.isArray(names) ? names.filter((name) => typeof name === 'string' && name) : [];
  return list.slice(0, 2).join(' · ') || 'A night';
}

const KIND_LABEL = { house: 'House', ghost: 'Ladder', pvp: 'Pub Brawl' };

/** Player Stats lists a night by who fought, what kind, and when. */
export function nightCaption(row) {
  const title = nightTitle(row?.names);
  const kind = KIND_LABEL[row?.kind] || '';
  const when = typeof row?.created_at === 'string' && row.created_at
    ? new Date(row.created_at)
    : null;
  const date = when && !Number.isNaN(when.getTime())
    ? when.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    : '';
  return [title, kind, date].filter(Boolean).join(' · ');
}
