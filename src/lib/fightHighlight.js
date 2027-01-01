// A share of how a fight ended. What leaves: win or loss, the turn, the
// health left, an 18+ mark and the front door. What never does: a card, a
// joke, a name from the recap, the crew, the rules. The Nightly already has
// its own card; this is every other sitting.
//
// Relative imports only: e2e can import this under node.

import { shareLink } from './arrival.js';

export const HIGHLIGHT_SHARE = Object.freeze({
  button: 'Share',
  win: 'Still standing',
  loss: 'Tapped out',
  brand: 'Terrible Teddies',
  mark: '18+',
  footer: 'The rest of the night stayed inside.',
});

const whole = (n) => Math.max(0, Math.floor(Number(n) || 0));

export function highlightSpec({ won = false, turn = 0, health = 0 } = {}) {
  const title = won ? HIGHLIGHT_SHARE.win : HIGHLIGHT_SHARE.loss;
  const turns = whole(turn);
  const hp = won ? whole(health) : 0;
  const line = won
    ? `Turn ${turns}. ${hp} health left.`
    : `Turn ${turns}.`;
  const shareText = [
    `${title}.`,
    line,
    HIGHLIGHT_SHARE.footer,
    `${HIGHLIGHT_SHARE.brand}.`,
    `${HIGHLIGHT_SHARE.mark}.`,
  ].join(' ');
  return Object.freeze({
    title,
    line,
    shareText,
    shareTitle: HIGHLIGHT_SHARE.brand,
    url: shareLink('recap'),
    aria: `Share this fight. ${title}. ${line} 18 plus.`,
    fileName: 'terrible-teddies-fight.png',
  });
}

/** Every string a share of this fight can carry. */
export function highlightWords(spec) {
  return [spec.title, spec.line, spec.shareText, spec.shareTitle, spec.url, spec.aria]
    .filter(Boolean)
    .join('\n');
}
