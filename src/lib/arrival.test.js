import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ARRIVALS, LINKED_SHARES, SHARE_SOURCE, arrivalFrom, addressBackTo, arrivalVia, noteArrival, settledAddress, shareLink,
} from './arrival';
import { PUBLIC_SITE_ORIGIN } from './publicCopy';
import { SHARE_SURFACES } from './productEvents';

describe('how a visit arrived', () => {
  it('names the shared links by their own parameter', () => {
    expect(arrivalFrom('?replay=abc12345')).toBe('replay');
    expect(arrivalFrom('?slip=0f8fad5b-d9cb-469f-a165-70867728950e')).toBe('slip');
    expect(arrivalFrom('?pub=CODE42')).toBe('pub');
    expect(arrivalFrom('?duel=XYZ')).toBe('duel');
    // An empty value is not a link.
    expect(arrivalFrom('?replay=')).toBeNull();
  });

  it('reads a tagged front door as the share that made it', () => {
    for (const medium of LINKED_SHARES) {
      expect(arrivalFrom(new URL(shareLink(medium)).search)).toBe(medium);
    }
    expect(arrivalFrom(`?utm_source=${SHARE_SOURCE}&utm_medium=carrier-pigeon`)).toBe('link');
    expect(arrivalFrom(`?utm_source=${SHARE_SOURCE}`)).toBe('link');
    // Someone else's campaign is not a player's share.
    expect(arrivalFrom('?utm_source=newsletter&utm_medium=pull')).toBeNull();
  });

  it('is null for the plain door and for anything it cannot read', () => {
    for (const search of ['', '?', '?action=battle', '?purchase=success&session_id=cs_1', undefined, null, 42, {}]) {
      expect(arrivalFrom(search)).toBeNull();
    }
  });

  // PostHog reads the tags off the address when it starts, which can be after
  // App has acted on the rest of it.
  it('leaves the campaign tags on the address, and nothing else', () => {
    const settled = (href) => settledAddress(new URL(href, 'https://example.test'));
    expect(settled('/?utm_source=share&utm_medium=nightly&nightly')).toBe('/?utm_source=share&utm_medium=nightly');
    expect(settled('/?action=shop')).toBe('/');
    expect(settled('/?duel=XYZ&social=room&utm_campaign=a%20b#token')).toBe('/?utm_campaign=a+b');
    expect(settled('/?purchase=cancelled')).toBe('/');
    expect(settled('/')).toBe('/');
  });

  // The reload a screen's failure notice offers has to find that screen again.
  it('puts the words that open a screen back, beside the tags, and no empty ones', () => {
    const back = (words, href) => addressBackTo(words, `https://example.test${href}`);
    expect(back({ duel: 'XYZ', social: '', nightly: false }, '/')).toBe('/?duel=XYZ');
    expect(back({ nightly: '1' }, '/?utm_source=share')).toBe('/?utm_source=share&nightly=1');
    expect(back({ duel: '', social: undefined }, '/?utm_source=share#x')).toBe('/?utm_source=share');
    // And settledAddress takes them off again.
    expect(settledAddress(new URL(back({ purchase: 'success', session_id: 'cs_1' }, '/'), 'https://example.test'))).toBe('/');
  });

  it('only ever answers with a value the product events allow', () => {
    const samples = ['?replay=a', '?slip=a', '?pub=a', '?duel=a', '?utm_source=share&utm_medium=x', '?utm_source=share&utm_medium=pull', ''];
    for (const search of samples) {
      const via = arrivalFrom(search);
      if (via !== null) expect(ARRIVALS).toContain(via);
    }
    // Every front-door share is also a surface the share event counts, so
    // the two readings can be lined up.
    for (const medium of LINKED_SHARES) expect(SHARE_SURFACES).toContain(medium);
  });

  it('builds the front-door link with its tag, and an untagged door for an unknown share', () => {
    expect(shareLink('pull')).toBe(`${PUBLIC_SITE_ORIGIN}/?utm_source=share&utm_medium=pull`);
    expect(shareLink('nightly', 'https://example.test')).toBe('https://example.test/?utm_source=share&utm_medium=nightly');
    expect(shareLink('replay')).toBe(`${PUBLIC_SITE_ORIGIN}/`);
    expect(shareLink(undefined)).toBe(`${PUBLIC_SITE_ORIGIN}/`);
  });

  it('remembers the address it was given, in memory, and nothing else', () => {
    expect(noteArrival('?utm_source=share&utm_medium=ladder')).toBe('ladder');
    expect(arrivalVia()).toBe('ladder');
    expect(noteArrival('')).toBeNull();
    expect(arrivalVia()).toBeNull();
    const source = readFileSync(resolve(process.cwd(), 'src/lib/arrival.js'), 'utf8');
    expect(source).not.toMatch(/localStorage|sessionStorage|document\.cookie/);
  });

  it('is read in the entry module, before App can strip the address', () => {
    const main = readFileSync(resolve(process.cwd(), 'src/main.jsx'), 'utf8');
    const call = main.indexOf('noteArrival(window.location.search)');
    expect(call).toBeGreaterThan(-1);
    expect(call).toBeLessThan(main.indexOf('root.render('));
  });
});
