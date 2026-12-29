// A share of a pack that just opened. The card names, the jokes and the art
// stay behind the age gate. What leaves is a tally of rarities, an 18+ mark,
// and a link to the public front door — the same page a crawler already
// previews, which still asks the year of birth before the game mounts.

import { shareLink } from '../arrival.js';
import { RARITY_ORDER } from '../rarity.js';
import { ADULTS, INK, SHARE_W, WORDMARK, drawFrame, metalOf, metalPaint, plaque, setLine } from './shareFrame.js';
import { copyText, shareCard } from './victoryCard.js';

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
    kicker: WORDMARK,
    title,
    line,
    mark: ADULTS,
    footer: 'The rest of the night stayed inside.',
    fileName: 'terrible-teddies-pull.png',
    shareText,
    shareTitle: 'Terrible Teddies',
    // The front door, tagged as a pull's share so an arrival through it can
    // be told from the untagged door (lib/arrival.js).
    url: shareLink('pull'),
    aria: `Share this pull. ${line}. 18 plus.`,
    counts,
    bear: { who: 'lana' },
  };
}

/** Every string the sheet, the image or the clipboard can carry. */
export function pullWords(spec) {
  return [spec.kicker, spec.title, spec.line, spec.mark, spec.footer, spec.shareText, spec.url, spec.aria]
    .filter(Boolean)
    .join('\n');
}

/**
 * Draw the public card. No art, no names: one blank card for each tier that
 * came out, in that tier's metal, with how many on it. Returns false when
 * there is nothing to draw on. `bear` is shareInk's (shareFrame.js).
 */
export function drawPullCard(ctx, spec, bear = null) {
  if (!ctx || !spec) return false;
  drawFrame(ctx, spec, bear, { y: 268, r: 116 });
  setLine(ctx, spec.title, { y: 458, size: 54, min: 36, weight: 800 });

  const tiers = RARITY_ORDER.filter((rarity) => spec.counts[rarity] > 0);
  if (tiers.length === 0) {
    setLine(ctx, spec.line, { y: 520, size: 28, ink: INK.plush });
    return true;
  }
  const gap = 20;
  const w = Math.min(150, (580 - gap * (tiers.length - 1)) / tiers.length);
  const h = (w * 4) / 3;
  // The row, with its words under it, in the middle of what the title and the
  // footer leave.
  const y = 500 + (330 - h - 44) / 2;
  let x = SHARE_W / 2 - (tiers.length * w + (tiers.length - 1) * gap) / 2;
  for (const rarity of tiers) {
    plaque(ctx, x, y, w, h, w * 0.12);
    ctx.fillStyle = metalPaint(ctx, [x, y, x + w, y + h], metalOf(rarity));
    ctx.fill();
    plaque(ctx, x + 7, y + 7, w - 14, h - 14, w * 0.08);
    ctx.fillStyle = INK.wood;
    ctx.fill();
    const cx = x + w / 2;
    setLine(ctx, String(spec.counts[rarity]), { x: cx, y: y + h / 2 + w * 0.2, size: Math.round(w * 0.6), min: 24, max: w - 28, weight: 800 });
    setLine(ctx, WORD[rarity][0].toUpperCase() + WORD[rarity].slice(1), { x: cx, y: y + h + 38, size: 26, max: w + gap - 6, ink: INK.plush });
    x += w + gap;
  }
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
