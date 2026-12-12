/* eslint-env node */
// What the migrations define, read for the tests that hold a line of copy, a
// switch or a figure to the SQL it describes. Only tests import this: it is no
// part of the game, and it reads the files that are on disk, so a copy that
// drifts from the SQL fails the build rather than a player.
//
// Everything is read in filename order, which is the order the deploy script
// applies them in, so "the newest definition" is the one the live database
// ends up holding. Comments are cut first: a header that names a function, or
// a line saying what a function used to answer, is not a call to it.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// The repository root. __dirname, not import.meta.url: the tests run in jsdom,
// where that is an http address.
const ROOT = join(__dirname, '..', '..');
const DIR = join(ROOT, 'supabase', 'migrations');

/** A file of the repository, by its path from the root, as text. */
export const sourceOf = (path) => readFileSync(join(ROOT, path), 'utf8');

let files = null;

/** Every migration, oldest first: { name, sql }. */
export const migrations = () => {
  if (!files) {
    files = readdirSync(DIR)
      .filter((name) => name.endsWith('.sql'))
      .sort()
      .map((name) => ({ name, sql: readFileSync(join(DIR, name), 'utf8') }));
  }
  return files;
};

/** The SQL without its `--` and block comments. */
export const withoutComments = (sql) => sql
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/--[^\n]*/g, '');

const DEFINITION = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.(\w+)\s*\(/gi;

// Each function a file defines: its name, the text from CREATE to the opening
// $$ (arguments, language, security) and the text between the two $$ marks.
// Every definition in these migrations is quoted with a bare $$.
const definitionsIn = (sql) => {
  const clean = withoutComments(sql);
  const found = [];
  for (const match of clean.matchAll(DEFINITION)) {
    const open = clean.indexOf('$$', match.index);
    const close = open < 0 ? -1 : clean.indexOf('$$', open + 2);
    if (close >= 0) {
      found.push({
        name: match[1].toLowerCase(),
        head: clean.slice(match.index, open),
        body: clean.slice(open + 2, close),
      });
    }
  }
  return found;
};

/**
 * The newest definition of public.<name>: { file, head, body }, or null when no
 * migration defines it. `body` is comment-free.
 */
export const latestFunction = (name) => {
  let latest = null;
  for (const { name: file, sql } of migrations()) {
    for (const definition of definitionsIn(sql)) {
      if (definition.name === name.toLowerCase()) latest = { file, ...definition };
    }
  }
  return latest;
};

/** The newest definition of every function: a Map of name to { file, head, body }. */
export const latestFunctions = () => {
  const all = new Map();
  for (const { name: file, sql } of migrations()) {
    for (const definition of definitionsIn(sql)) all.set(definition.name, { file, ...definition });
  }
  return all;
};

/** The reason codes a function body can answer: every `'reason', '<code>'`. */
export const reasonsIn = (body) => new Set(
  [...body.matchAll(/'reason'\s*,\s*'(\w+)'/g)].map((match) => match[1]),
);

/** The functions a body calls as `public.<name>(`. */
export const callsIn = (body) => new Set(
  [...body.matchAll(/\bpublic\.(\w+)\s*\(/g)].map((match) => match[1].toLowerCase()),
);
