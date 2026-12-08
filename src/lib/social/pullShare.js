// A share of a pack that just opened. The card names, the jokes and the art
// stay behind the age gate. What leaves is a tally of rarities, an 18+ mark,
// and a link to the public front door — the same page a crawler already
// previews, which still asks the year of birth before the game mounts.

import { shareLink } from '../arrival.js';
import { RARITY_ORDER } from '../rarity.js';
import { canvasBlob, copyText, shareCard } from './victoryCard.js';

export const PULL_W = 720;
export const PULL_H = 960;

const WORD = {
  common: 'common',
  uncommon: 'uncommon',
  rare: 'rare',
  epic: 'epic',
  legendary: 'legendary',
};

const tallyOf = (counts) => RARITY_ORDER
  .filter((rarity) => counts[rarity] > 0)
  .map((rarity) => `${counts[rarity]} ${WORD[rarity]}`)
  .join(' · ');

/**
 * Public words for a pull. `cards` may carry names and jokes; none of them
 * are copied onto the spec.
 */
export function pullSpec(cards = []) {
  const counts = Object.fromEntries(RARITY_ORDER.map((rarity) => [rarity, 0]));
  for (const card of cards) {
    if (counts[card?.rarity] != null) counts[card.rarity] += 1;
  }
  const line = tallyOf(counts) || 'The table is set';
  const best = [...RARITY_ORDER].reverse().find((rarity) => counts[rarity] > 0) || null;
  const title = best === 'legendary'
    ? 'A legendary came out'
    : best === 'epic'
      ? 'An epic came out'
      : 'A pack opened';
  const shareText = `A pack opened. ${line}. Terrible Teddies. 18+.`;
  return {
    kicker: 'TERRIBLE TEDDIES',
    title,
    line,
    mark: '18+',
    footer: 'The rest of the night stayed inside.',
    fileName: 'terrible-teddies-pull.png',
    shareText,
    shareTitle: 'Terrible Teddies',
    // The front door, tagged as a pull's share so an arrival through it can
    // be told from the untagged door (lib/arrival.js).
    url: shareLink('pull'),
    aria: `Share this pull. ${line}. 18 plus.`,
    counts,
  };
}

/** Every string the sheet, the image or the clipboard can carry. */
export function pullWords(spec) {
  return [spec.kicker, spec.title, spec.line, spec.mark, spec.footer, spec.shareText, spec.url, spec.aria]
    .filter(Boolean)
    .join('\n');
}

/**
 * Draw the public card. No art, no names. Returns false when there is
 * nothing to draw on.
 */
export function drawPullCard(ctx, spec, width = PULL_W, height = PULL_H) {
  if (!ctx || !spec) return false;
  ctx.fillStyle = '#140e1c';
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = '#fbbf24';
  ctx.lineWidth = 8;
  ctx.strokeRect(28, 28, width - 56, height - 56);
  ctx.fillStyle = '#fbbf24';
  ctx.fillRect(28, 28, width - 56, 10);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#d6b25e';
  ctx.font = '600 22px Georgia, "Times New Roman", serif';
  ctx.fillText(spec.kicker, width / 2, 88);

  ctx.fillStyle = '#f8f1e3';
  ctx.font = '700 48px Georgia, "Times New Roman", serif';
  ctx.fillText(spec.title, width / 2, 168);

  ctx.fillStyle = '#e7dcc8';
  let size = 28;
  ctx.font = `400 ${size}px Georgia, "Times New Roman", serif`;
  if (typeof ctx.measureText === 'function') {
    while (size > 18 && ctx.measureText(spec.line).width > width - 140) {
      size -= 2;
      ctx.font = `400 ${size}px Georgia, "Times New Roman", serif`;
    }
  }
  ctx.fillText(spec.line, width / 2, 280);

  ctx.fillStyle = '#1a1208';
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') ctx.roundRect(width / 2 - 90, 420, 180, 72, 16);
  else ctx.rect(width / 2 - 90, 420, 180, 72);
  ctx.fill();
  ctx.fillStyle = '#fbbf24';
  ctx.font = '700 32px Georgia, "Times New Roman", serif';
  ctx.fillText(spec.mark, width / 2, 438);

  ctx.fillStyle = '#cbb59a';
  ctx.font = '400 20px Georgia, "Times New Roman", serif';
  ctx.fillText(spec.footer, width / 2, height - 120);
  return true;
}

/**
 * Web Share when the browser has it. Otherwise copy the public line and the
 * front-door link. A cancelled sheet is 'dismissed' and copies nothing.
 */
export async function sharePull(spec, blob, nav) {
  const how = await shareCard(blob, spec, nav);
  if (how !== 'download') return how;
  const copied = await copyText(`${spec.shareText} ${spec.url}`);
  return copied ? 'copied' : 'download';
}

export { canvasBlob };
