// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ENTRY_GZIP_BUDGET, entryOverBudget, entryScriptFromHtml, gzipLength } from './entryBudget';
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
