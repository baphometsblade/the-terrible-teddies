// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { ENTRY_GZIP_BUDGET, entryOverBudget, entryScriptFromHtml, gzipLength } from './entryBudget';
import { modulePreloadDeps } from '../../vite.config.js';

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
