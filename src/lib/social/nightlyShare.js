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
import { canvasBlob, shareOrCopy } from './victoryCard.js';

// House voice: no exclamation marks. The kicker is the same wordmark the pull
// and ladder cards print. "Same crew, same rules", never "same fight": the
// player brings their own deck and it is shuffled at random. Only the rules
// and the crew are keyed on the date (dailyFightFor).
export const NIGHTLY_SHARE = Object.freeze({
  kicker: 'TERRIBLE TEDDIES',
  button: 'Share',
  title: Object.freeze({ win: 'Still standing', loss: 'Tapped out' }),
  streakLabel: 'Streak',
  same: 'Same crew, same rules, for everyone that night.',
  footer: 'The rest of the night stayed inside.',
  brand: 'Terrible Teddies',
  mark: '18+',
  shareTitle: 'Terrible Teddies',
  fileName: 'terrible-teddies-nightly.png',
});

export const MONTHS = Object.freeze(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);

export const NIGHTLY_W = 720;
export const NIGHTLY_H = 960;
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
  };
}

/** Every string the sheet, the image or the clipboard can carry. */
export function nightlyWords(spec) {
  return [
    spec.kicker, spec.label, spec.title, spec.line, spec.streakLabel, spec.streak, spec.best, spec.next,
    spec.same, spec.mark, spec.footer, spec.shareText, spec.shareTitle, spec.url, spec.aria,
  ].filter(Boolean).join('\n');
}

const FONT = 'Georgia, "Times New Roman", serif';

// Set the font for `text`, stepping the size down until it fits `max`.
const fitFont = (ctx, text, weight, size, min, max) => {
  let px = size;
  ctx.font = `${weight} ${px}px ${FONT}`;
  if (typeof ctx.measureText === 'function') {
    while (px > min && ctx.measureText(text).width > max) {
      px -= 2;
      ctx.font = `${weight} ${px}px ${FONT}`;
    }
  }
  return px;
};

/**
 * Draw the public card: no art, no names. Fixed positions, so a missing font
 * still fits. Returns false when there is nothing to draw on.
 */
export function drawNightlyCard(ctx, spec, width = NIGHTLY_W, height = NIGHTLY_H) {
  if (!ctx || !spec) return false;
  const cx = width / 2;
  const max = width - 140;
  ctx.fillStyle = '#140e1c';
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = '#fbbf24';
  ctx.lineWidth = 8;
  ctx.strokeRect(28, 28, width - 56, height - 56);
  ctx.fillStyle = '#fbbf24';
  ctx.fillRect(28, 28, width - 56, 10);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const text = (value, y, color, weight, size, min, limit = max) => {
    if (!value) return;
    ctx.fillStyle = color;
    fitFont(ctx, value, weight, size, min, limit);
    ctx.fillText(value, cx, y);
  };
  text(spec.kicker, 88, '#d6b25e', 600, 22, 16);
  text(spec.label, 140, '#e7dcc8', 400, 30, 20);
  text(spec.title, 200, '#f8f1e3', 700, 54, 36);
  text(spec.line, 290, '#e7dcc8', 400, 28, 18);

  // The streak, on a plaque.
  ctx.fillStyle = '#1a1208';
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') ctx.roundRect(cx - 150, 370, 300, 170, 16);
  else ctx.rect(cx - 150, 370, 300, 170);
  ctx.fill();
  text(spec.streakLabel, 392, '#d6b25e', 600, 22, 16, 260);
  text(spec.streak, 428, '#fbbf24', 700, 72, 32, 260);
  text(spec.best, 566, '#e7dcc8', 400, 26, 18);

  // The way to the next paying night: won squares in brass, the rest outlined.
  const { span, filled } = spec.pips;
  const size = 40;
  const gap = 12;
  let x = cx - (span * size + (span - 1) * gap) / 2;
  for (let i = 0; i < span; i += 1) {
    if (i < filled) {
      ctx.fillStyle = '#fbbf24';
      ctx.fillRect(x, 630, size, size);
    } else {
      ctx.strokeStyle = '#d6b25e';
      ctx.lineWidth = 3;
      ctx.strokeRect(x + 1.5, 631.5, size - 3, size - 3);
    }
    x += size + gap;
  }
  text(spec.next, 700, '#e7dcc8', 400, 22, 16);
  text(spec.same, 770, '#cbb59a', 400, 24, 16);
  text(spec.mark, 820, '#fbbf24', 700, 28, 28);
  text(spec.footer, height - 120, '#cbb59a', 400, 20, 14);
  return true;
}

/** Share the card, or copy the line and the link without a sheet. */
export const shareNightly = (spec, blob, nav) => shareOrCopy(blob, spec, nav);

export { canvasBlob };
