// @vitest-environment node
// vite.config.js pulls esbuild, which refuses jsdom's TextEncoder.
import { readFileSync, readdirSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import config from '../vite.config.js';

// Playwright loads tsconfig.json and stops looking, so a tsconfig without the
// jsconfig path map makes every e2e file that imports `@/…` fail at collection
// (`Cannot find package '@/lib'`). allowJs is what lets that map apply to the
// .js sources the specs import.
describe('the configs the tools actually read', () => {
  const ts = JSON.parse(readFileSync(new URL('../tsconfig.json', import.meta.url), 'utf8'));
  const js = JSON.parse(readFileSync(new URL('../jsconfig.json', import.meta.url), 'utf8'));

  it('keeps the @ alias in tsconfig, which hides jsconfig from Playwright', () => {
    expect(ts.compilerOptions.allowJs).toBe(true);
    expect(ts.compilerOptions.paths['@/*']).toEqual(js.compilerOptions.paths['@/*']);
  });

  it('builds for Safari 15, not Vite’s Safari 16 baseline', () => {
    expect(config.build.target).toBe('safari15');
    expect(config.build.cssTarget).toBe('safari15');
  });

  // Vite never asks twice for a stylesheet that failed, so a lazy screen with
  // one of its own could open on a second try undressed.
  it('keeps every screen\'s styles in the page\'s own stylesheet', () => {
    expect(config.build.cssCodeSplit).toBe(false);
  });
});

// esbuild rewrites syntax for Safari 15 and leaves method calls alone, so one
// of these compiles, passes in every newer browser, and throws on an iPhone
// still on iOS 15.0 to 15.3. It has happened twice: every move of a fight ran
// through structuredClone, and a card's picture address through Object.hasOwn.
describe('nothing shipped calls a method Safari 15.0 lacks', () => {
  const NEWER = [
    [/\bstructuredClone\(/, 'structuredClone (15.4)'],
    [/\bObject\.hasOwn\(/, 'Object.hasOwn (15.4)'],
    [/\bObject\.groupBy\(/, 'Object.groupBy (17.4)'],
    [/\.at\(/, '.at() (15.4)'],
    [/\.findLast(Index)?\(/, '.findLast() (15.4)'],
    [/\.to(Sorted|Reversed|Spliced)\(/, '.toSorted() and kin (16)'],
    [/\bcrypto\.randomUUID\(/, 'crypto.randomUUID (15.4)'],
    [/\bAbortSignal\.(timeout|any)\(/, 'AbortSignal.timeout / any (16, 17.4)'],
    [/\bPromise\.withResolvers\(/, 'Promise.withResolvers (17.4)'],
  ];
  const root = new URL('./', import.meta.url);
  const shipped = readdirSync(root, { recursive: true })
    .map((file) => String(file).replaceAll('\\', '/'))
    .filter((file) => /\.jsx?$/.test(file) && !/\.test\.jsx?$/.test(file) && !/(^|\/)__/.test(file));
  const code = (file) => readFileSync(new URL(file, root), 'utf8')
    .split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');

  it('finds the source it is meant to read', () => {
    expect(shipped).toContain('lib/houseBattle.js');
    expect(shipped).toContain('components/GameBoard/GameBoard.jsx');
  });

  it.each(NEWER)('%s', (pattern, name) => {
    expect(shipped.filter((file) => pattern.test(code(file))), name).toEqual([]);
  });
});
