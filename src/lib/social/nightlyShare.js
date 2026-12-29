// A share of a Nightly sitting. What leaves: the date, the result in numbers
// (the turn it ended on, the health left), the live streak and the best, how
// far the streak is from its next paying night, an 18+ mark and a link to the
// public front door. What never does: the night's rules or their name, the
// crew across the felt, any card, any joke, any art. nightlySpecFor is never
// handed the modifier, the crew or a deck, so none of it can leak by
// construction; nightlyShare.test.js still checks every one of them.
//
// Relative imports only: e2e imports this module under node.

import { shareLink } from '../arrival.js';
import {
  NIGHTLY_PARAM, liveNightlyStreak, nextNightlyMilestone, nightlyMilestone, nightlyNextLine,
} from '../dailyFight.js';
import {
  ADULTS, INK, SHARE_H, SHARE_W, WORDMARK, drawFrame, plaque, setLine,
} from './shareFrame.js';
import { shareOrCopy } from './victoryCard.js';

// House voice: no exclamation marks. The kicker is the same wordmark the pull
// and ladder cards print. "Same crew, same rules", never "same fight": the
// player brings their own deck and it is shuffled at random. Only the rules
// and the crew are keyed on the date (dailyFightFor).
export const NIGHTLY_SHARE = Object.freeze({
  kicker: WORDMARK,
  button: 'Share',
  title: Object.freeze({ win: 'Still standing', loss: 'Tapped out' }),
  streakLabel: 'Streak',
  same: 'Same crew, same rules, for everyone that night.',
  footer: 'The rest of the night stayed inside.',
  brand: 'Terrible Teddies',
  mark: ADULTS,
  shareTitle: 'Terrible Teddies',
  fileName: 'terrible-teddies-nightly.png',
});

export const MONTHS = Object.freeze(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);

export const NIGHTLY_W = SHARE_W;
export const NIGHTLY_H = SHARE_H;
// Budgets in characters for each slot of the card and the sheet.
export const NIGHTLY_TITLE_MAX = 16; // the 54px title
export const NIGHTLY_CARD_LINE_MAX = 30; // the date, the fight line, the best (26-30px)
export const NIGHTLY_SMALL_LINE_MAX = 50; // "same crew", the footer (20-24px, with the shrink loop)
export const NIGHTLY_SHARE_TEXT_MAX = 200; // room for a shortened link under 280
export const NIGHTLY_ARIA_MAX = 120;

const whole = (n) => Math.max(0, Math.floor(Number(n) || 0));
const KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** "Nightly, 8 Dec" for a local date key, or null for anything else. */
export const nightLabel = (key) => {
  const match = KEY.exec(typeof key === 'string' ? key : '');
  if (!match) return null;
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `Nightly, ${day} ${MONTHS[month - 1]}`;
};

/**
 * The squares under the streak: from the last paying night (or 0) to the
 * next one, `filled` of them won. Built from dailyFight.js's table, so
 * filled + nextNightlyMilestone(streak).left is always the span.
 */
export const nightlyPips = (streak) => {
  const n = whole(streak);
  const { night } = nextNightlyMilestone(n);
  let prev = n;
  while (prev > 0 && !nightlyMilestone(prev)) prev -= 1;
  return { span: night - prev, filled: n - prev };
};

/**
 * The public words for a sat night, or null when `key` is not a night this
 * record has a result for. `turn` and `health` are the fight's, when the
 * result panel has them; the briefing does not, and says the result alone.
 */
export function nightlySpecFor(record = {}, key, { turn, health } = {}) {
  const label = nightLabel(key);
  if (!label || record?.dailyKey !== key) return null;
  const result = record?.dailyResult;
  if (result !== 'win' && result !== 'loss') return null;
  const win = result === 'win';
  // The same number the briefing's Streak cell shows.
  const streak = liveNightlyStreak(record, key);
  const best = whole(record?.dailyBest);
  const t = whole(turn);
  const h = whole(health);
  const title = NIGHTLY_SHARE.title[result];
  let line = '';
  let headline = title;
  if (t && win) {
    line = `Turn ${t}, ${h} health left`;
    headline = `Still standing on turn ${t}, ${h} health left`;
  } else if (t) {
    line = `On turn ${t}`;
    headline = `Tapped out on turn ${t}`;
  }
  let streakSentence = '';
  if (win) streakSentence = `Streak ${streak}.${best > streak ? ` Best ${best}.` : ''}`;
  else if (best > 0) streakSentence = `Best ${best}.`;
  const shareText = [
    `${label}.`, `${headline}.`, streakSentence, NIGHTLY_SHARE.same, `${NIGHTLY_SHARE.brand}.`, `${NIGHTLY_SHARE.mark}.`,
  ].filter(Boolean).join(' ');
  return {
    result,
    kicker: NIGHTLY_SHARE.kicker,
    label,
    title,
    line,
    streakLabel: NIGHTLY_SHARE.streakLabel,
    streak: String(streak),
    best: best > 0 ? `Best ${best}` : '',
    pips: nightlyPips(streak),
    next: nightlyNextLine(record, key),
    same: NIGHTLY_SHARE.same,
    mark: NIGHTLY_SHARE.mark,
    footer: NIGHTLY_SHARE.footer,
    shareText,
    shareTitle: NIGHTLY_SHARE.shareTitle,
    // The front door, tagged as a Nightly share (lib/arrival.js), with the
    // flag that opens tonight's briefing for a player already signed in.
    url: `${shareLink('nightly')}&${NIGHTLY_PARAM}`,
    // Starts with the visible label, "Share" (WCAG 2.5.3).
    aria: `Share this Nightly. ${headline}. ${streakSentence}`.trim().concat(' 18 plus.'),
    fileName: NIGHTLY_SHARE.fileName,
    // Chuck, who runs every night: how the player left him.
    bear: { who: 'chuck', down: win },
  };
}

/** Every string the sheet, the image or the clipboard can carry. */
export function nightlyWords(spec) {
  return [
    spec.kicker, spec.label, spec.title, spec.line, spec.streakLabel, spec.streak, spec.best, spec.next,
    spec.same, spec.mark, spec.footer, spec.shareText, spec.shareTitle, spec.url, spec.aria,
  ].filter(Boolean).join('\n');
}

/**
 * Draw the public card: no art, no names. Fixed positions, so a missing font
 * still fits. Returns false when there is nothing to draw on. `bear` is
 * shareInk's (shareFrame.js).
 */
export function drawNightlyCard(ctx, spec, bear = null) {
  if (!ctx || !spec) return false;
  const cx = SHARE_W / 2;
  drawFrame(ctx, spec, bear, { y: 240, r: 92 });
  setLine(ctx, spec.label, { y: 384, size: 28, ink: INK.plush });
  setLine(ctx, spec.title, { y: 440, size: 56, min: 36, weight: 800 });
  setLine(ctx, spec.line, { y: 480, size: 28, ink: INK.plush });

  // The streak, on a plaque let into the cloth.
  plaque(ctx, cx - 160, 504, 320, 178, 24);
  ctx.fillStyle = 'rgba(16, 14, 12, 0.62)';
  ctx.fill();
  setLine(ctx, spec.streakLabel, { y: 540, size: 24, max: 280, ink: INK.soft });
  setLine(ctx, spec.streak, { y: 626, size: 104, min: 40, max: 280, weight: 800, brass: true });
  setLine(ctx, spec.best, { y: 664, size: 24, max: 280, ink: INK.plush });

  // The way to the next paying night: won squares in brass, the rest outlined.
  const { span, filled } = spec.pips;
  const size = 36;
  const gap = 12;
  let x = cx - (span * size + (span - 1) * gap) / 2;
  for (let i = 0; i < span; i += 1) {
    if (i < filled) {
      ctx.fillStyle = INK.brass;
      ctx.fillRect(x, 706, size, size);
    } else {
      ctx.strokeStyle = INK.brass;
      ctx.lineWidth = 3;
      ctx.strokeRect(x + 1.5, 707.5, size - 3, size - 3);
    }
    x += size + gap;
  }
  setLine(ctx, spec.next, { y: 782, size: 26, ink: INK.plush });
  setLine(ctx, spec.same, { y: 822, size: 24, ink: INK.soft });
  return true;
}

/** Share the card, or copy the line and the link without a sheet. */
export const shareNightly = (spec, blob, nav) => shareOrCopy(blob, spec, nav);
