// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CHUNK_GZIP_BUDGETS, ENTRY_GZIP_BUDGET, chunkOverBudget, entryOverBudget, entryScriptFromHtml, gzipLength, hashedAsset } from './entryBudget';
import { entryBudgetPlugin, modulePreloadDeps } from '../../vite.config.js';

describe('the age-gate entry budget', () => {
  it('reads the entry script out of a built index.html', () => {
    const html = '<script type="module" crossorigin src="/assets/index-Ab12.js"></script>';
    expect(entryScriptFromHtml(html)).toBe('/assets/index-Ab12.js');
    expect(entryScriptFromHtml('<script src="/assets/App-x.js"></script>')).toBeNull();
  });

  it('fails once the gzipped entry passes 18 kB', () => {
    expect(ENTRY_GZIP_BUDGET).toBe(18 * 1024);
    expect(entryOverBudget(ENTRY_GZIP_BUDGET)).toBe(false);
    expect(entryOverBudget(ENTRY_GZIP_BUDGET + 1)).toBe(true);
    expect(gzipLength('x'.repeat(1000))).toBeLessThan(1000);
  });

  it('holds the menu, the board and the stylesheet to their own gzip budgets', () => {
    expect(CHUNK_GZIP_BUDGETS.App).toBe(72 * 1024);
    expect(CHUNK_GZIP_BUDGETS.GameBoard).toBe(70 * 1024);
    expect(chunkOverBudget(CHUNK_GZIP_BUDGETS.App, CHUNK_GZIP_BUDGETS.App)).toBe(false);
    expect(chunkOverBudget(CHUNK_GZIP_BUDGETS.GameBoard + 1, CHUNK_GZIP_BUDGETS.GameBoard)).toBe(true);
    expect(hashedAsset(['App-D8UnWfYt.js', 'GameBoard-CVDRl072.js'], 'App', 'js')).toBe('App-D8UnWfYt.js');
    expect(hashedAsset(['style-bDkav_96.css'], 'style', 'css')).toBe('style-bDkav_96.css');
  });
});

// Vite writes the list of chunks a lazy import preloads onto the front of the
// entry after generateBundle hooks have run, a few hundred bytes a check there
// never saw. The file on disk is the one a player downloads.
describe('the build check', () => {
  let dir;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'tt-entry-budget-'));
    mkdirSync(join(dir, 'assets'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const FILE = 'assets/index-Ab12.js';
  // Random text, so gzip cannot shrink it under the budget.
  const over = randomBytes(ENTRY_GZIP_BUDGET).toString('base64');
  const check = ({ inMemory, onDisk }) => {
    writeFileSync(join(dir, FILE), onDisk);
    const plugin = entryBudgetPlugin();
    const bundle = { [FILE]: { type: 'chunk', isEntry: true, fileName: FILE, code: inMemory } };
    const context = { error: (message) => { throw new Error(message); } };
    plugin.generateBundle?.call(context, { dir }, bundle);
    plugin.writeBundle?.call(context, { dir }, bundle);
  };

  it('fails a build whose written entry is over, whatever the chunk measured before it was written', () => {
    expect(() => check({ inMemory: 'export {};', onDisk: over })).toThrow(/Entry chunk assets\/index-Ab12\.js is \d+ bytes gzip; the budget is 18432/);
  });

  it('passes one whose written entry fits', () => {
    expect(() => check({ inMemory: 'export {};', onDisk: 'export {};' })).not.toThrow();
  });

  it('fails a real build that lost a budgeted chunk', () => {
    writeFileSync(join(dir, FILE), 'export {};');
    writeFileSync(join(dir, 'assets/App-Ab12.js'), 'export {};');
    const plugin = entryBudgetPlugin();
    const bundle = {
      [FILE]: { type: 'chunk', isEntry: true, fileName: FILE, code: 'export {};' },
      'assets/App-Ab12.js': { type: 'chunk', isEntry: false, fileName: 'assets/App-Ab12.js', code: 'export {};' },
    };
    const context = { error: (message) => { throw new Error(message); } };
    expect(() => plugin.writeBundle.call(context, { dir }, bundle)).toThrow(/chunk budget: the build has no GameBoard-\*\.js/);
  });
});

describe('what the first document preloads', () => {
  const deps = [
    'assets/react-aaa.js',
    'assets/supabase-bbb.js',
    'assets/game-shell-ccc.js',
    'assets/sentry-ddd.js',
    'assets/web-vitals-eee.js',
  ];

  it('keeps React on the landing and leaves the shell until the door asks', () => {
    expect(modulePreloadDeps('index.html', deps, { hostId: 'index.html', hostType: 'html' })).toEqual([
      'assets/react-aaa.js',
    ]);
  });

  it('still lets a later chunk preload its own Supabase client', () => {
    expect(modulePreloadDeps('assets/game-shell-ccc.js', deps, { hostId: 'game-shell', hostType: 'js' })).toEqual([
      'assets/react-aaa.js',
      'assets/supabase-bbb.js',
      'assets/game-shell-ccc.js',
    ]);
  });
});
