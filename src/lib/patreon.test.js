import { describe, it, expect } from 'vitest';
import {
  PATREON_URL, PATREON_SOURCE, PATREON_MEDIUM, PATREON_SURFACES, patreonHref, PATREON_COPY,
  PATREON_HEADING_MAX, PATREON_FACTS_MAX, PATREON_LINK_MAX,
} from './patreon';

// The House's voice: deadpan, no exclamation marks, no capitals for shouting,
// no emoji (Chuck owns the caps, and he is not on this panel).
const houseVoice = (line, label) => {
  expect(line, label).toBe(line.trim());
  expect(line, label).not.toMatch(/!/);
  expect(line, label).not.toMatch(/\b[A-Z]{2,}\b/);
  expect(line, label).not.toMatch(/\p{Extended_Pictographic}/u);
  expect(line, label).not.toMatch(/\bChuck\b/);
};

describe('the Patreon link', () => {
  it('tags the page with the screen it was followed from', () => {
    expect(PATREON_SURFACES).toEqual(['shop', 'settings']);
    for (const surface of PATREON_SURFACES) {
      const href = patreonHref(surface);
      expect(href).toBe(`https://www.patreon.com/matrixmonster?utm_source=terribleteddies&utm_medium=game&utm_campaign=${surface}`);
      const url = new URL(href);
      expect(url.origin + url.pathname).toBe(PATREON_URL);
      expect(url.protocol).toBe('https:');
      expect(Object.fromEntries(url.searchParams)).toEqual({
        utm_source: PATREON_SOURCE, utm_medium: PATREON_MEDIUM, utm_campaign: surface,
      });
    }
  });

  // Like arrival.js's shareLink: a surface nobody named gets the plain page,
  // which still works, rather than a campaign nothing reads, a throw in the
  // middle of a render, or whatever the caller passed spliced into the query.
  it('gives an unknown surface the untagged page, and never splices one in', () => {
    for (const bad of ['menu', 'Shop', 'settings ', '', 'shop&utm_campaign=x', 'constructor', 'toString', undefined, null, 42, {}]) {
      expect(patreonHref(bad), String(bad)).toBe(PATREON_URL);
    }
    expect(new URL(PATREON_URL).search).toBe('');
  });

  it('keeps its table and its surfaces frozen', () => {
    expect(Object.isFrozen(PATREON_COPY)).toBe(true);
    expect(Object.isFrozen(PATREON_SURFACES)).toBe(true);
    // Module code is strict: a write to a frozen table throws, so a screen
    // cannot quietly rewrite the copy for everyone else.
    expect(() => { PATREON_COPY.facts = 'Exclusive cards for backers.'; }).toThrow(TypeError);
    expect(() => { PATREON_SURFACES.push('menu'); }).toThrow(TypeError);
    expect(patreonHref('menu')).toBe(PATREON_URL);
  });
});

describe('the Patreon copy', () => {
  it('fits each line to its slot, in the House voice', () => {
    for (const key of ['shopHeading', 'settingsHeading']) {
      expect(PATREON_COPY[key].length, key).toBeLessThanOrEqual(PATREON_HEADING_MAX);
    }
    expect(PATREON_COPY.facts.length).toBeLessThanOrEqual(PATREON_FACTS_MAX);
    expect(PATREON_COPY.link.length).toBeLessThanOrEqual(PATREON_LINK_MAX);
    for (const [key, line] of Object.entries(PATREON_COPY)) houseVoice(line, key);
  });

  it('says plainly whose page it is, and that backing it unlocks nothing here and buys no gems', () => {
    const { facts, link, newTab } = PATREON_COPY;
    expect(facts).toMatch(/\bdeveloper\b/);
    expect(facts).toMatch(/\bPatreon\b/);
    expect(facts).toMatch(/devlogs and early builds/);
    expect(facts).toMatch(/unlocks nothing in this game/);
    expect(facts).toMatch(/buys no gems/);
    // The name a screen reader hears: what it is, and that it leaves the game.
    expect(link).toMatch(/\bdeveloper.s Patreon\b/);
    expect(newTab).toBe('opens in a new tab');
  });

  // Prices, tiers and what they include live on Patreon and change there. A
  // number, a currency, a tier or a perk written here would go stale without
  // anyone seeing it, and it is not a charity.
  it('names no price, tier or perk, and calls it no donation', () => {
    for (const [key, line] of Object.entries(PATREON_COPY)) {
      expect(line, key).not.toMatch(/\d|[$€£%]/);
      expect(line, key).not.toMatch(/\b(tiers?|perks?|rewards?|exclusive|early access|members?|monthly|per month|subscri\w*)\b/i);
      expect(line, key).not.toMatch(/donat|charit|tip jar/i);
    }
  });

  // supportCopy.test.js reads copy that mentions support as a promise of
  // customer service, which must come with the way to reach it. This panel
  // promises none, so it never says the word.
  it('never says support', () => {
    for (const [key, line] of Object.entries(PATREON_COPY)) {
      expect(line, key).not.toMatch(/support/i);
    }
  });
});
