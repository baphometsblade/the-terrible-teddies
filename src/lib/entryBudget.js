import { gzipSync } from 'node:zlib';
import { Buffer } from 'node:buffer';

// The age-gate entry (the script index.html loads), gzipped. Measured at
// 15.3 kB once the account client was a dynamic import (19.8 kB before).
// 18 kB is under that old entry, so pulling the shell back into it fails,
// and leaves a little room for a helper.
export const ENTRY_GZIP_BUDGET = 18 * 1024;

/** The entry module src from a built index.html, or null. */
export function entryScriptFromHtml(html) {
  const match = String(html ?? '').match(/<script type="module"[^>]*\ssrc="(\/assets\/index-[^"]+\.js)"/);
  return match ? match[1] : null;
}

export function gzipLength(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  return gzipSync(buf).length;
}

export function entryOverBudget(gzipBytes, budget = ENTRY_GZIP_BUDGET) {
  return typeof gzipBytes !== 'number' || !Number.isFinite(gzipBytes) || gzipBytes > budget;
}

// Other files a returning player waits on. Headroom is small on purpose: a
// screen pulled back onto the boot path, or a library parked in App, fails
// the build instead of showing up as a slower phone.
export const CHUNK_GZIP_BUDGETS = {
  App: 72 * 1024,
  GameBoard: 70 * 1024,
  gameStore: 52 * 1024,
  react: 48 * 1024,
  animations: 42 * 1024,
  style: 40 * 1024,
};

export function chunkOverBudget(gzipBytes, budget) {
  return typeof gzipBytes !== 'number' || !Number.isFinite(gzipBytes) || gzipBytes > budget;
}

/** The hashed file a built dist wrote for a chunk stem, or null. */
export function hashedAsset(files, stem, ext) {
  const match = new RegExp(`^${stem}-[\\w-]+\\.${ext}$`);
  return files.find((name) => match.test(name)) || null;
}
