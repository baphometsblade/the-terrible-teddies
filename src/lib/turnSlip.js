// One round, in a line. The board keeps a tally while you play and reads it
// back when you pass the bottle. Pure, so the words can be tested without
// mounting the table.

export const emptySlip = () => ({ played: 0, damage: 0, kills: 0, face: 0, healed: 0, swings: 0 });

export const notePlay = (slip) => ({ ...(slip || emptySlip()), played: (slip?.played || 0) + 1 });

export const noteHit = (slip, { damage = 0, killed = false, face = 0, swing = true } = {}) => {
  const base = slip || emptySlip();
  return {
    ...base,
    damage: base.damage + damage,
    kills: base.kills + (killed ? 1 : 0),
    face: base.face + face,
    swings: (base.swings || 0) + (swing ? 1 : 0),
  };
};

/** A swing he thought better of. Not a play and not a hit. */
export const noteHold = (slip) => {
  const base = slip || emptySlip();
  return { ...base, holds: (base.holds || 0) + 1 };
};

/** A face swing that walked into a trap instead of a mouth. */
export const noteTrap = (slip) => {
  const base = slip || emptySlip();
  return { ...base, swings: (base.swings || 0) + 1, traps: (base.traps || 0) + 1 };
};

export const noteHeal = (slip, amount) => {
  const base = slip || emptySlip();
  return { ...base, healed: base.healed + (amount || 0) };
};

const LOG_MAX = 80;

const roundBits = (s) => {
  const bits = [];
  if (s.played) bits.push(`played ${s.played}`);
  if (s.damage) bits.push(`dealt ${s.damage}`);
  if (s.kills) bits.push(`dropped ${s.kills}`);
  if (s.face) bits.push(`${s.face} on the mouth`);
  if (s.healed) bits.push(`patched ${s.healed}`);
  return bits;
};

const hasNews = (s) => roundBits(s).length > 0;

/** One house line for the log and the chip under the controls. */
export const slipLine = (slip) => {
  const s = slip || emptySlip();
  if (!hasNews(s)) return 'Your round: hands stayed in your lap.';
  const line = `Your round: ${roundBits(s).join(', ')}.`;
  if (line.length <= LOG_MAX) return line;
  return `Your round: dealt ${s.damage}, dropped ${s.kills}.`;
};

/**
 * What the other stool did, in the same words. Shown when the turn comes
 * back, until this side actually plays or swings.
 */
const foeBits = (s) => {
  const bits = roundBits(s);
  if (s.holds) bits.push(s.holds === 1 ? 'held a swing' : `held ${s.holds}`);
  if (s.traps) bits.push(s.traps === 1 ? 'walked into a trap' : `walked into ${s.traps} traps`);
  return bits;
};

export const foeLine = (slip, name = 'Chuck') => {
  const s = slip || emptySlip();
  const bits = foeBits(s);
  if (!bits.length) {
    if (s.swings) return `${name}'s round: swung, and it glanced off.`;
    return `${name}'s round: passed the bottle.`;
  }
  if (bits.length === 1 && s.holds === 1 && !hasNews(s) && !s.traps) {
    return `${name}'s round: held the swing.`;
  }
  const line = `${name}'s round: ${bits.join(', ')}.`;
  if (line.length <= LOG_MAX) return line;
  return `${name}'s round: dealt ${s.damage}, dropped ${s.kills}.`;
};

/** His line stays up until this round has something of its own to say. */
export const shownRound = (slip, foeNote) => {
  const s = slip || emptySlip();
  if (hasNews(s)) return slipLine(s);
  return foeNote || slipLine(s);
};
