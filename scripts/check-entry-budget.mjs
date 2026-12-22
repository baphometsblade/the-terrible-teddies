// Fails when the built age-gate entry is over its gzip budget.
// `npm run build` checks the same number. This reads the files the build left.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ENTRY_GZIP_BUDGET, entryOverBudget, entryScriptFromHtml, gzipLength } from '../src/lib/entryBudget.js';

const root = resolve(import.meta.dirname, '..');
const html = readFileSync(resolve(root, 'dist/index.html'), 'utf8');
const src = entryScriptFromHtml(html);
if (!src) {
  console.error('entry budget: dist/index.html has no entry script');
  process.exit(1);
}
const size = gzipLength(readFileSync(resolve(root, 'dist', src.replace(/^\//, ''))));
const line = `entry ${src} ${size} bytes gzip (budget ${ENTRY_GZIP_BUDGET})`;
if (entryOverBudget(size)) {
  console.error(line);
  process.exit(1);
}
console.log(line);
