// A share card for a ladder result. Canvas, no card art: the pictures behind
// the age gate do not leave with the link. Web Share when the browser can
// take a file (iOS 15 Safari can); without a sheet, a card that carries a
// link copies its line and the link (shareOrCopy), and one that does not
// stays on screen with a download offered. toBlob is the callback form,
// which iOS 15 has.

import { shareLink } from '../arrival.js';
import { challengeUrl, safeName, tierAt } from './ladder.js';
import {
  ADULTS, INK, SHARE_H, SHARE_W, WORDMARK, drawFrame, plaque, setLine, shareInk,
} from './shareFrame.js';

export const CARD_W = SHARE_W;
export const CARD_H = SHARE_H;

const PUBLIC_FOOTER = 'A night out. The messy part stayed in.';

/**
 * The words drawn on the card. Every one of them is safe to share.
 * `won` null is a standing, not a result. `code` is the player's deck on the
 * bar: with one, the card carries the dare (/duel/<code>, whose preview is
 * SFW and leads to the door); without, the front door, tagged as a ladder
 * share (lib/arrival.js).
 */
export function victorySpec({ name, won = null, tier, rating, rivalName, code } = {}) {
  const who = safeName(name, 'A player');
  const rung = tier || tierAt(rating).name;
  const figure = Number.isFinite(Number(rating)) ? String(Math.trunc(Number(rating))) : '1000';
  let title = 'On the ladder';
  let line = '';
  if (won === true) {
    title = 'Still standing';
    line = `Against ${safeName(rivalName, 'a rival')}`;
  } else if (won === false) {
    title = 'Tapped out';
    line = `Against ${safeName(rivalName, 'a rival')}`;
  }
  return {
    kicker: WORDMARK,
    title,
    name: who,
    line,
    tier: rung,
    rating: figure,
    ratingLabel: 'Rating',
    mark: ADULTS,
    footer: PUBLIC_FOOTER,
    // Who is on the picture (landing/bears.jsx): a regular, and what losing
    // looks like on one.
    bear: won === false ? { who: 'walt', down: true } : { who: won ? 'walt' : 'hank' },
    aria: `${who}, ${rung}, rating ${figure}. ${title}.`,
    fileName: 'terrible-teddies-brawl.png',
    url: challengeUrl(code) || shareLink('ladder'),
  };
}

/**
 * Draw into a 2d context. Returns false when there is nothing to draw on
 * (jsdom, an old webview). Positions are fixed so a missing font still fits.
 * `bear` is shareInk's: await that first, or the type is the next face along.
 */
export function drawVictoryCard(ctx, spec, bear = null) {
  if (!ctx || !spec) return false;
  drawFrame(ctx, spec, bear, { y: 276, r: 124 });
  setLine(ctx, spec.title, { y: 474, size: 58, min: 36, weight: 800 });
  setLine(ctx, spec.name, { y: 526, size: 42, min: 24, weight: 800, ink: INK.brass });
  setLine(ctx, spec.line, { y: 566, size: 28, ink: INK.plush });

  // The one figure, large, on a plaque let into the cloth.
  plaque(ctx, 120, 596, 480, 240, 28);
  ctx.fillStyle = 'rgba(16, 14, 12, 0.62)';
  ctx.fill();
  setLine(ctx, spec.tier, { y: 646, size: 34, min: 20, max: 430 });
  setLine(ctx, spec.rating, { y: 768, size: 148, min: 64, max: 430, weight: 800, brass: true });
  setLine(ctx, spec.ratingLabel, { y: 812, size: 24, ink: INK.soft });
  return true;
}

/** PNG blob from a canvas. Callback toBlob, then toDataURL if the blob is empty. */
export function canvasBlob(canvas) {
  return new Promise((resolve) => {
    if (!canvas || typeof canvas.toBlob !== 'function') {
      resolve(null);
      return;
    }
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
        return;
      }
      try {
        const url = canvas.toDataURL('image/png');
        const binary = atob(url.split(',')[1] || '');
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
        resolve(new Blob([bytes], { type: 'image/png' }));
      } catch {
        resolve(null);
      }
    }, 'image/png');
  });
}

/**
 * A card drawn on a canvas of its own, as a PNG, or null where it cannot be:
 * `draw` is one of the three cards' (this one, drawPullCard, drawNightlyCard).
 */
export async function paintedCard(draw, spec) {
  if (!spec || !canPaint()) return null;
  try {
    const bear = await shareInk(spec);
    const canvas = document.createElement('canvas');
    canvas.width = SHARE_W;
    canvas.height = SHARE_H;
    return draw(canvas.getContext('2d'), spec, bear) ? await canvasBlob(canvas) : null;
  } catch {
    return null;
  }
}

// A press can beat its picture by a moment: the bear and the type are fetched
// first. It waits this long and then goes without, because a browser counts a
// tap as the player's for only so long, and refuses the sheet after.
const PRESS_WAIT_MS = 800;

/** What a press sends: the card being painted, or null when it is not in time. */
export const inTime = (work) => Promise.race([
  work,
  new Promise((resolve) => { setTimeout(() => resolve(null), PRESS_WAIT_MS); }),
]);

/**
 * Share the card. Files when the platform accepts them, text otherwise.
 * A cancelled sheet is 'dismissed', not a failure. 'download' means the
 * caller should keep the image on screen and offer a save.
 */
export async function shareCard(blob, spec, nav = typeof navigator === 'undefined' ? undefined : navigator) {
  const text = shareTextOf(spec);
  const title = spec.shareTitle || 'Terrible Teddies';
  // A url is a public page: the front door (a pull, a Nightly, a standing)
  // or a ladder dare, whose preview leads there. The sheet carries a link a
  // mate can open, and every way in still meets the age gate.
  const payload = spec.url ? { text, title, url: spec.url } : { text, title };
  if (!nav || typeof nav.share !== 'function') return 'download';
  try {
    const file = blob && typeof File === 'function'
      ? new File([blob], spec.fileName, { type: 'image/png' })
      : null;
    if (file && typeof nav.canShare === 'function' && nav.canShare({ files: [file] })) {
      await nav.share({ files: [file], ...payload });
      return 'shared';
    }
    await nav.share(payload);
    return 'shared-text';
  } catch (error) {
    if (error && error.name === 'AbortError') return 'dismissed';
    return 'download';
  }
}

/** The line a share sends beside its link. A ladder card writes its own. */
export const shareTextOf = (spec) => spec.shareText
  || `${spec.name} · ${spec.tier} · ${spec.rating}. Terrible Teddies. Your move.`;

/**
 * Web Share when the browser has it. Without one, a card that carries a link
 * copies its line and the link ('copied'), so the link still goes. A
 * cancelled sheet is 'dismissed' and copies nothing; 'download' means
 * nothing went, and the caller keeps the image on screen.
 */
export async function shareOrCopy(blob, spec, nav) {
  const how = await shareCard(blob, spec, nav);
  if (how !== 'download' || !spec.url) return how;
  return (await copyText(`${shareTextOf(spec)} ${spec.url}`)) ? 'copied' : 'download';
}

// What a share control says after the tap, for every way it went.
export const SHARE_NOTES = Object.freeze({
  shared: 'Sent. They meet the door first.',
  'shared-text': 'Sent. They meet the door first.',
  copied: 'Link copied. They meet the door first.',
  download: 'Could not share that. The link is the front door.',
});

// Whether this browser can draw a card at all. jsdom logs "Not implemented"
// from getContext and returns null, so it is asked once and jsdom not at all.
let paint = null;
export const canPaint = () => {
  if (paint !== null) return paint;
  if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent || '')) {
    paint = false;
    return false;
  }
  try {
    const canvas = document.createElement('canvas');
    const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
    paint = Boolean(ctx && typeof ctx.fillRect === 'function');
  } catch {
    paint = false;
  }
  return paint;
};

/** Download fallback. iOS often ignores the download attribute; the on-screen image is the real save. */
export function saveBlob(blob, fileName) {
  if (!blob || typeof document === 'undefined') return false;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

/**
 * Copy text. Clipboard API first, then a selected textarea, which is what
 * iOS 15 does when the async clipboard is refused outside a secure gesture
 * it did not like. Returns whether the copy landed.
 */
export async function copyText(text) {
  const value = String(text ?? '');
  if (!value || typeof document === 'undefined') return false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Fall through to the textarea.
  }
  const area = document.createElement('textarea');
  area.value = value;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '0';
  area.style.left = '-9999px';
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}
