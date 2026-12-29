// What the three pictures a player can send have in common: the ladder card,
// the pull and the Nightly. They are what a stranger sees of the game, so they
// are drawn with its own things: the felt under its lamp, the brass rim, the
// wordmark in Baloo 2, and one of the front page's drawn bears. Never a card's
// picture, which stays behind the age door.
//
// Relative imports only and no JSX: e2e imports nightlyShare.js under node.
// The bear is asked for when there is something to draw (shareInk), and a
// picture without one carries the mark from the back of a card.

import { RARITY_METAL } from '../rarity.js';

export const SHARE_W = 720;
export const SHARE_H = 960;
export const WORDMARK = 'Terrible Teddies';
export const ADULTS = '18+';

// A canvas reads no classes: these are tailwind.config.js's night, felt, plush
// and brass, and index.css's .text-brass-gradient and .felt-table
// (shareFrame.test.js holds them to both files).
export const INK = Object.freeze({
  night: '#100e0c', wood: '#1a1410', felt: '#163423', cream: '#f7f1e8', plush: '#e7d9c8', soft: '#cbb59a', brass: '#fbbf24',
});
export const BRASS_TEXT = Object.freeze([[0, '#fef3c7'], [0.48, '#fbbf24'], [1, '#d97706']]);
export const FELT_LIGHT = Object.freeze({ lamp: '255, 154, 44', cloth: '52, 140, 92' });

/** A tier's frame metal (lib/rarity.js) as the stops of a canvas gradient. */
export const metalOf = (rarity) => [...RARITY_METAL[rarity].matchAll(/(#[0-9a-f]{6}) (\d+)%/g)]
  .map(([, colour, at]) => [Number(at) / 100, colour]);

// A flat colour where a context has no gradients (a test's stand-in).
export const metalPaint = (ctx, [x0, y0, x1, y1], stops) => {
  if (typeof ctx.createLinearGradient !== 'function') return stops[Math.floor(stops.length / 2)][1];
  const paint = ctx.createLinearGradient(x0, y0, x1, y1);
  for (const [at, colour] of stops) paint.addColorStop(at, colour);
  return paint;
};
const light = (ctx, x, y, from, to, stops) => {
  if (typeof ctx.createRadialGradient !== 'function') return;
  const paint = ctx.createRadialGradient(x, y, from, x, y, to);
  for (const [at, colour] of stops) paint.addColorStop(at, colour);
  ctx.fillStyle = paint;
  ctx.fillRect(0, 0, SHARE_W, SHARE_H);
};

// iOS 15 has no roundRect (it arrived in 16). A plain rect still reads as a
// plaque.
export const plaque = (ctx, x, y, w, h, r) => {
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, w, h, r);
  else ctx.rect(x, y, w, h);
};

const face = (size, weight) => `${weight} ${size}px "Baloo 2", ui-rounded, system-ui, sans-serif`;

/**
 * One centred line on its baseline, set smaller until it fits `max`, and
 * squeezed into it if it is still too long at `min`. No text, no line.
 */
export function setLine(ctx, text, {
  x = SHARE_W / 2, y, size, min = 18, max = 560, weight = 600, ink = INK.cream, brass = false,
}) {
  if (!text) return;
  let px = size;
  ctx.font = face(px, weight);
  if (typeof ctx.measureText === 'function') {
    while (px > min && ctx.measureText(text).width > max) {
      px -= 2;
      ctx.font = face(px, weight);
    }
  }
  ctx.fillStyle = brass ? metalPaint(ctx, [0, y - px * 0.72, 0, y + px * 0.06], BRASS_TEXT) : ink;
  ctx.fillText(text, x, y, max);
}

const disc = (ctx, x, y, r, paint) => {
  if (typeof ctx.arc !== 'function') return;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = paint;
  ctx.fill();
};

const shadow = (ctx, colour, blur, dy) => {
  ctx.shadowColor = colour;
  ctx.shadowBlur = blur;
  ctx.shadowOffsetY = dy;
};
const noShadow = (ctx) => shadow(ctx, 'rgba(0, 0, 0, 0)', 0, 0);

// The bear in his brass ring, with the house's mark on it: the age on the door.
function portrait(ctx, bear, mark, y, r) {
  const x = SHARE_W / 2;
  shadow(ctx, 'rgba(0, 0, 0, 0.6)', 28, 12);
  disc(ctx, x, y, r + 11, metalPaint(ctx, [x - r, y - r, x + r, y + r], metalOf('legendary')));
  noShadow(ctx);
  disc(ctx, x, y, r, INK.wood);
  if (bear && typeof ctx.clip === 'function') {
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(bear, x - r, y - r, r * 2, r * 2);
    ctx.restore();
  } else {
    // The bear on the back of every card.
    for (const [dx, dy, size] of [[-0.42, -0.36, 0.24], [0.42, -0.36, 0.24], [0, 0.08, 0.6]]) {
      disc(ctx, x + dx * r, y + dy * r, size * r, INK.brass);
    }
    disc(ctx, x, y + 0.28 * r, 0.22 * r, INK.wood);
  }
  const [sx, sy] = [x + r * 0.8, y + r * 0.72];
  shadow(ctx, 'rgba(0, 0, 0, 0.55)', 10, 4);
  disc(ctx, sx, sy, 40, metalPaint(ctx, [sx - 40, sy - 40, sx + 40, sy + 40], metalOf('legendary')));
  noShadow(ctx);
  disc(ctx, sx, sy, 34, INK.night);
  setLine(ctx, mark, { x: sx, y: sy + 9, size: 28, weight: 800, max: 60, ink: INK.brass });
}

/**
 * The card without its news: table, rim, wordmark, bear and the footer. `at`
 * is where the bear sits and how big he is.
 */
export function drawFrame(ctx, spec, bear, at) {
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = INK.night;
  ctx.fillRect(0, 0, SHARE_W, SHARE_H);
  ctx.fillStyle = INK.felt;
  ctx.fillRect(28, 28, SHARE_W - 56, SHARE_H - 56);
  light(ctx, SHARE_W / 2, SHARE_H * 0.42, 0, 560, [[0, `rgba(${FELT_LIGHT.cloth}, 0.55)`], [1, `rgba(${FELT_LIGHT.cloth}, 0)`]]);
  light(ctx, SHARE_W / 2, 0, 0, 460, [[0, `rgba(${FELT_LIGHT.lamp}, 0.3)`], [1, `rgba(${FELT_LIGHT.lamp}, 0)`]]);
  light(ctx, SHARE_W / 2, SHARE_H / 2, 300, 660, [[0, 'rgba(0, 0, 0, 0)'], [1, 'rgba(0, 0, 0, 0.62)']]);
  // The rail: wood, the brass on it, and a hairline where the cloth starts.
  ctx.lineJoin = 'round';
  ctx.strokeStyle = INK.wood;
  ctx.lineWidth = 36;
  ctx.strokeRect(18, 18, SHARE_W - 36, SHARE_H - 36);
  ctx.strokeStyle = metalPaint(ctx, [0, 0, SHARE_W, SHARE_H], metalOf('legendary'));
  ctx.lineWidth = 8;
  ctx.strokeRect(28, 28, SHARE_W - 56, SHARE_H - 56);
  ctx.strokeStyle = 'rgba(253, 230, 138, 0.28)';
  ctx.lineWidth = 2;
  ctx.strokeRect(44, 44, SHARE_W - 88, SHARE_H - 88);

  shadow(ctx, 'rgba(0, 0, 0, 0.7)', 14, 6);
  setLine(ctx, spec.kicker, { y: 116, size: 66, weight: 800, brass: true });
  noShadow(ctx);
  portrait(ctx, bear, spec.mark, at.y, at.r);
  setLine(ctx, spec.footer, { y: 884, size: 24, ink: INK.soft });
}

// Nobody waits on a picture for longer than this: it is drawn without what has
// not come.
const WAIT_MS = 3000;
const orNothing = (work) => Promise.race([
  Promise.resolve(work).catch(() => null),
  new Promise((resolve) => { setTimeout(() => resolve(null), WAIT_MS); }),
]);

const bears = new Map();
const bearFor = (bear) => {
  // jsdom shows no pictures, so there is none to wait for.
  if (typeof HTMLImageElement === 'undefined' || !('decode' in HTMLImageElement.prototype)) return null;
  const key = `${bear.who}${bear.down ? '-down' : ''}`;
  if (!bears.has(key)) {
    const work = import('./shareBear.jsx').then((module) => module.bearPicture(bear));
    // A dropped request is asked for again by the next card.
    work.catch(() => bears.delete(key));
    bears.set(key, work);
  }
  return bears.get(key);
};

// A canvas does not ask for a face the page has not used yet: it draws the
// next one in the list, at once and for good.
const faces = () => (typeof document !== 'undefined' && document.fonts?.load
  ? Promise.all([600, 800].map((weight) => document.fonts.load(face(24, weight), WORDMARK)))
  : null);

/** The type and the bear a card needs, before it is drawn. The bear, or null. */
export async function shareInk(spec) {
  const [bear] = await Promise.all([spec?.bear ? orNothing(bearFor(spec.bear)) : null, orNothing(faces())]);
  return bear;
}
