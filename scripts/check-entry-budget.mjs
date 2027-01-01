// Fails when the built age-gate entry is over its gzip budget.
// `npm run build` checks the same number. This reads the files the build left.
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CHUNK_GZIP_BUDGETS, ENTRY_GZIP_BUDGET, chunkOverBudget, entryOverBudget, entryScriptFromHtml, gzipLength, hashedAsset } from '../src/lib/entryBudget.js';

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
const assets = readdirSync(resolve(root, 'dist/assets'));
for (const [stem, budget] of Object.entries(CHUNK_GZIP_BUDGETS)) {
  const ext = stem === 'style' ? 'css' : 'js';
  const file = hashedAsset(assets, stem, ext);
  if (!file) {
    console.error(`chunk budget: dist/assets has no ${stem}-*.${ext}`);
    process.exit(1);
  }
  const gzip = gzipLength(readFileSync(resolve(root, 'dist/assets', file)));
  const row = `${stem} ${file} ${gzip} bytes gzip (budget ${budget})`;
  if (chunkOverBudget(gzip, budget)) {
    console.error(row);
    process.exit(1);
  }
  console.log(row);
}
const appFile = hashedAsset(assets, 'App', 'js');
const boardFile = hashedAsset(assets, 'GameBoard', 'js');
const appCode = readFileSync(resolve(root, 'dist/assets', appFile), 'utf8');
if (appCode.includes('import.meta.resolve')) {
  console.error('board prefetch: App still calls import.meta.resolve');
  process.exit(1);
}
if (!appCode.includes(boardFile)) {
  console.error(`board prefetch: App does not name ${boardFile}`);
  process.exit(1);
}
console.log(`board prefetch ${boardFile}`);
