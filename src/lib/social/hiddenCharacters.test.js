import { readdirSync, readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it } from 'vitest';

// social_clean_name strips what a name can hide behind: bidirectional
// overrides, zero-width characters, fillers. The migration that does it writes
// every one of them as a Unicode escape. Written raw, nobody reading the file
// can tell what is stripped, GitHub flags the file for hidden bidirectional
// text (an override in a source file reorders the text around it on screen),
// and any editor or formatter that normalises or removes invisible characters
// changes what the function does without anything looking wrong. The set
// itself is pinned in scripts/check-migrations.sh, one code point at a time;
// this pins that the files that carry it stay readable.
const ROOT = resolve(__dirname, '../../..');
const MIGRATIONS = resolve(ROOT, 'supabase/migrations');
const HARNESS = resolve(ROOT, 'scripts/check-migrations.sh');

// Control characters, format characters (the bidirectional controls, the
// zero-width characters, the byte order mark, the tag characters), line and
// paragraph separators, every space that is not a plain one, combining marks
// (the joiner, the variation selectors) and the fillers that draw as nothing
// (Hangul, Braille). A file is made of the plain space, the tab, the newline
// and the return. The fillers are built from their code points so that this
// file holds none.
const FILLERS = [0x115F, 0x1160, 0x3164, 0xFFA0, 0x2800].map((code) => String.fromCodePoint(code)).join('');
const HIDDEN = new RegExp(String.raw`[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Zs}\p{M}${FILLERS}]`, 'gu');
const FILE_WHITESPACE = new Set([' ', '\t', '\n', '\r']);

const hiddenIn = (text) => {
  const found = [];
  text.split('\n').forEach((line, index) => {
    for (const match of line.matchAll(HIDDEN)) {
      if (!FILE_WHITESPACE.has(match[0])) {
        const code = match[0].codePointAt(0).toString(16).toUpperCase().padStart(4, '0');
        found.push(`line ${index + 1}: U+${code}`);
      }
    }
  });
  return found;
};

const cleaners = () => readdirSync(MIGRATIONS)
  .filter((name) => name.endsWith('.sql'))
  .filter((name) => readFileSync(resolve(MIGRATIONS, name), 'utf8').includes('social_clean_name'));

// The characters are built from their code points, so this file holds none.
const char = (code) => String.fromCodePoint(code);

describe('the files that strip invisible characters from a name', () => {
  it('can tell a hidden character from a visible one', () => {
    const hidden = `Alice${char(0x202E)}e, b${char(0x200B)}c, d${char(0xA0)}e, f${char(0xFEFF)}g, h${char(0x2028)}i`
      + `, j${char(0x034F)}k, l${char(0xFE0F)}m, n${char(0x3164)}o, p${char(0x2800)}q, r${char(0xE0041)}s`;
    expect(hiddenIn(hidden)).toEqual([
      'line 1: U+202E',
      'line 1: U+200B',
      'line 1: U+00A0',
      'line 1: U+FEFF',
      'line 1: U+2028',
      'line 1: U+034F',
      'line 1: U+FE0F',
      'line 1: U+3164',
      'line 1: U+2800',
      'line 1: U+E0041',
    ]);
    const visible = `plain ${char(0x2013)} text\twith\r\nan em dash ${char(0x2014)} and ${char(0xE9)} accents\n`;
    expect(hiddenIn(visible)).toEqual([]);
  });

  it('are found, so this checks something', () => {
    expect(cleaners().length).toBeGreaterThan(0);
  });

  it('hold no hidden character, and write each one they strip as an escape', () => {
    for (const name of cleaners()) {
      expect(hiddenIn(readFileSync(resolve(MIGRATIONS, name), 'utf8')), name).toEqual([]);
    }
  });

  it('are asserted by a harness that holds none either', () => {
    expect(hiddenIn(readFileSync(HARNESS, 'utf8')), 'scripts/check-migrations.sh').toEqual([]);
  });
});
