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
