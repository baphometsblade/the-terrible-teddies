import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PUBLIC_TITLE } from './publicCopy';
import { SCREEN_TITLES, applyPageTitle, pageTitle } from './pageTitle';

describe('the tab title', () => {
  it('names every screen, and the sign-in tab is the public title', () => {
    expect(pageTitle({ signedIn: false, screen: 'menu', practicing: false })).toBe(PUBLIC_TITLE);
    expect(PUBLIC_TITLE).toBe('Terrible Teddies — 18+ Card Battler');
    expect(pageTitle({ signedIn: false, screen: 'menu', practicing: true })).toBe(SCREEN_TITLES.game);
    for (const [screen, title] of Object.entries(SCREEN_TITLES)) {
      expect(pageTitle({ signedIn: true, screen, practicing: false })).toBe(title);
    }
    expect(pageTitle({ signedIn: true, screen: 'nope', practicing: false })).toBe(SCREEN_TITLES.menu);
  });

  it('does not keep the age-gate title just because that was up when the chunk loaded', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/App.jsx'), 'utf8');
    expect(src).not.toMatch(/document\.title/);
    expect(src).toMatch(/applyPageTitle\(/);
    document.title = 'ID, please · Terrible Teddies';
    applyPageTitle({ signedIn: false, screen: 'menu', practicing: false });
    expect(document.title).toBe(PUBLIC_TITLE);
    applyPageTitle({ signedIn: true, screen: 'collection', practicing: false });
    expect(document.title).toBe(SCREEN_TITLES.collection);
    applyPageTitle({ signedIn: false, screen: 'menu', practicing: true });
    expect(document.title).toBe(SCREEN_TITLES.game);
  });
});
