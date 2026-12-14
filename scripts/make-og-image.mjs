/**
 * Renders the pictures a shared link and the install dialog show.
 *
 * public/og-image.jpg is 1200x630. public/screenshot-wide.jpg is 1280x720
 * and public/screenshot-narrow.jpg is 720x1280. They are drawn from the game
 * itself: index.css's bar backdrop and grain, the Baloo 2 brass wordmark,
 * and three shipped card arts with the name plate left off, so a preview
 * that arrives before the age door does not print the joke
 * (scripts/brand/brand.jsx), photographed in Chromium.
 *
 * Usage:
 *   npm run art:og
 *
 * Re-run it when the wordmark, the backdrop or those cards' art change. The
 * link preview stays under 200 kB, which every unfurler accepts; the script
 * fails if it does not. The alt text the build writes for it is in
 * src/lib/siteMeta.js.
 */
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { withBrandPage, ROOT } from './brand/render.mjs';

const MAX_BYTES = 200 * 1024;

const FRAMES = [
  { query: 'kind=og', viewport: { width: 1200, height: 630 }, file: 'public/og-image.jpg', width: 1200, height: 630, max: MAX_BYTES },
  { query: 'kind=shot-wide', viewport: { width: 1280, height: 720 }, file: 'public/screenshot-wide.jpg', width: 1280, height: 720, max: 280 * 1024 },
  { query: 'kind=shot-narrow', viewport: { width: 720, height: 1280 }, file: 'public/screenshot-narrow.jpg', width: 720, height: 1280, max: 280 * 1024 },
];

await withBrandPage(async (shoot) => {
  for (const frame of FRAMES) {
    const png = await shoot(frame.query, frame.viewport, { wordmark: true });
    const jpeg = await sharp(png).jpeg({ quality: 82, progressive: true, mozjpeg: true }).toBuffer();
    const { width, height } = await sharp(jpeg).metadata();
    if (width !== frame.width || height !== frame.height) {
      throw new Error(`${frame.file} is ${width}x${height}, not ${frame.width}x${frame.height}`);
    }
    if (jpeg.length > frame.max) {
      throw new Error(`${frame.file} is ${Math.round(jpeg.length / 1024)} kB, over ${Math.round(frame.max / 1024)} kB`);
    }
    const out = path.join(ROOT, frame.file);
    fs.writeFileSync(out, jpeg);
    console.log(`wrote ${frame.file} (${width}x${height}, ${Math.round(jpeg.length / 1024)} kB)`);
  }
});
