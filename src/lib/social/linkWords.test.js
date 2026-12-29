// Every link the game hands out to be sent carries one word of its own
// (?friend=, ?pub=, ?replay=...), and a word nothing reads is a link that does
// nothing when a friend opens it. The ladder's room copied /?refer=CODE for
// months and no line of the game ever read `refer`. So the words are gathered
// from the source, wherever one is written, and each has to be read by name
// somewhere in the app.

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { arrivalFrom } from '../arrival.js';
import { showPublicLanding } from '../publicPaths.js';
import { friendInviteUrl } from './friends.js';

const ROOT = process.cwd();
const isTest = (name) => /\.test\.jsx?$/.test(name);
const walk = (dir) => readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
  const path = join(dir, entry.name);
  if (entry.isDirectory()) return walk(path);
  return /\.(js|jsx|ts)$/.test(entry.name) && !isTest(entry.name) ? [path] : [];
});
const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const CLIENT = walk('src').map((path) => ({ path, text: code(readFileSync(join(ROOT, path), 'utf8')) }));
const SERVER = walk('supabase/functions').map((path) => ({ path, text: code(readFileSync(join(ROOT, path), 'utf8')) }));
const MANIFEST = { path: 'public/manifest.json', text: readFileSync(join(ROOT, 'public/manifest.json'), 'utf8') };

// The front door with a word on it: `/?word=`, and any `&word=` after it.
const written = [...CLIENT, ...SERVER, MANIFEST].flatMap(({ path, text }) => (
  [...text.matchAll(/\/\?([a-z_]+)=[^`'"\s]*/g)].flatMap(([whole]) => (
    [...whole.matchAll(/[?&]([a-z_]+)=/g)].map(([, word]) => ({ word, path }))
  ))
));

// Read by name off the address, or one of the names arrival.js reads in a loop.
const reads = (word) => CLIENT.some(({ text }) => (
  new RegExp(`\\.(?:get|has)\\(\\s*['"]${word}['"]\\s*\\)`).test(text)
)) || arrivalFrom(`?${word}=x`) === word;

// Not a link anybody is sent: the address a login comes back to, in the tab
// that left for it, which kept what it was linking (links.js, PENDING_LINK_KEY).
const RETURN_ADDRESSES = { 'src/lib/social/links.js': ['link'] };

describe('the words on the links the game writes', () => {
  it('finds the links there are', () => {
    const words = new Set(written.map(({ word }) => word));
    for (const word of ['friend', 'pub', 'replay', 'duel', 'action', 'purchase']) expect(words).toContain(word);
  });

  it('are each read by something', () => {
    const dead = written
      .filter(({ word, path }) => !RETURN_ADDRESSES[path]?.includes(word) && !reads(word))
      .map(({ word, path }) => `?${word}= in ${path}`);
    expect(dead).toEqual([]);
  });

  it('leaves one invite, and it is the one that works', () => {
    expect(friendInviteUrl('abcdef123456')).toMatch(/\/\?friend=abcdef123456$/);
    const inviters = CLIENT.filter(({ text }) => />Bring someone</.test(text)).map(({ path }) => path);
    expect(inviters).toEqual(['src/components/FriendsBar.jsx']);
  });

  // The old links are in people's chats. One opens the front door like any
  // other address: not a dare, not an error, and no landing skipped for it.
  it('takes a ?refer= link already sent for the plain front door', () => {
    expect(arrivalFrom('?refer=abc1234567')).toBeNull();
    const landing = (href) => showPublicLanding({ href, storage: null, session: null });
    expect(landing('https://bar.test/')).toBe(true);
    expect(landing('https://bar.test/?refer=abc1234567')).toBe(true);
  });
});
