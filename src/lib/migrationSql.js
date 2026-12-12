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
//
// It also reads what runs the functions (the triggers, the game's and the edge
// functions' own code, the scheduler's SQL), for the tests that hold a promise
// of the form "this is sent" to something that really sends it.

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

// A trigger's header runs from CREATE to the EXECUTE that names its function,
// with no semicolon between: `CREATE TRIGGER <name> AFTER INSERT OR UPDATE OF
// status ON public.<table> FOR EACH ROW EXECUTE FUNCTION public.<fn>()`.
const TRIGGER_CREATE = /CREATE\s+(?:OR\s+REPLACE\s+)?TRIGGER\s+(\w+)\b[^;]*?\bON\s+(?:public\.)?(\w+)\b[^;]*?\bEXECUTE\s+(?:FUNCTION|PROCEDURE)\s+(?:public\.)?(\w+)\s*\(/gi;
const TRIGGER_DROP = /DROP\s+TRIGGER\s+(?:IF\s+EXISTS\s+)?(\w+)\s+ON\s+(?:public\.)?(\w+)/gi;

/**
 * The triggers a run of SQL files leaves in place, a Map of `<table>.<name>` to
 * { name, table, fn }. A DROP removes one, and a later CREATE puts it back.
 */
export const triggersIn = (sqlFiles) => {
  const live = new Map();
  for (const sql of sqlFiles) {
    const clean = withoutComments(sql);
    const statements = [
      ...[...clean.matchAll(TRIGGER_DROP)].map((m) => ({ at: m.index, drop: true, name: m[1], table: m[2] })),
      ...[...clean.matchAll(TRIGGER_CREATE)].map((m) => ({ at: m.index, name: m[1], table: m[2], fn: m[3] })),
    ].sort((a, b) => a.at - b.at);
    for (const { drop, name, table, fn } of statements) {
      const key = `${table}.${name}`.toLowerCase();
      if (drop) live.delete(key);
      else live.set(key, { name: name.toLowerCase(), table: table.toLowerCase(), fn: fn.toLowerCase() });
    }
  }
  return live;
};

/** The triggers the migrations leave in place. */
export const triggers = () => triggersIn(migrations().map(({ sql }) => sql));

const CODE_FILE = /\.(?:js|jsx|ts|tsx)$/;
const TEST_FILE = /\.(?:test|spec)\./;

// Every source file under a folder that is not a test or a probe, as text.
// vitest.config.js leaves out `src/__*__/` the same way.
const codeUnder = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const path = join(dir, entry.name);
  if (entry.isDirectory()) {
    return entry.name === 'node_modules' || /^__.*__$/.test(entry.name) ? [] : codeUnder(path);
  }
  return CODE_FILE.test(entry.name) && !TEST_FILE.test(entry.name) ? [readFileSync(path, 'utf8')] : [];
});

let code = null;

/** The game's own code and the edge functions', tests left out, as one text. */
export const appCode = () => {
  if (code === null) code = [...codeUnder(join(ROOT, 'src')), ...codeUnder(join(ROOT, 'supabase', 'functions'))].join('\n');
  return code;
};

/** What the scheduler runs (supabase/ops), without its comments. */
export const opsSql = () => readdirSync(join(ROOT, 'supabase', 'ops'))
  .filter((name) => name.endsWith('.sql'))
  .map((name) => withoutComments(readFileSync(join(ROOT, 'supabase', 'ops', name), 'utf8')))
  .join('\n');

// Block comments, and a line comment that starts a line or follows a space (the
// `//` of an address follows a colon). A name quoted in a comment is a remark
// about a function, not a call to it.
const withoutJsComments = (text) => text
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|\s)\/\/[^\n]*/gm, '$1');

/** Every word the code puts in quotes: `'report_presence'`, "report_presence" or a template of it. */
export const quotedIn = (text) => new Set(
  [...withoutJsComments(text).matchAll(/(['"`])([A-Za-z_][A-Za-z0-9_]*)\1/g)].map((match) => match[2].toLowerCase()),
);

/**
 * The functions something really runs, by name. A function is wired when
 *  - the game or an edge function names it (`supabase.rpc('report_presence')`,
 *    `call('respond_friend')`: a quoted name, in code that is not a comment),
 *    or the scheduler's SQL calls it;
 *  - a wired function calls it (`public.<name>(` in the body);
 *  - it is the function of a trigger on a table some wired function writes
 *    (an INSERT INTO, UPDATE or DELETE FROM that table).
 * Everything else is defined and never run: a migration may define it, and a
 * test of "is this sent" must not count it.
 *
 * The inputs default to what is on disk; a test of this function hands it a
 * small schema of its own.
 */
export const wiredFunctions = ({
  functions = latestFunctions(),
  live = triggers(),
  source = appCode(),
  ops = opsSql(),
} = {}) => {
  const named = quotedIn(source);
  const called = callsIn(ops);
  const wired = new Set([...functions.keys()].filter((name) => named.has(name) || called.has(name)));
  const writes = (table) => [...wired].some((name) => new RegExp(
    `\\b(?:INSERT\\s+INTO|UPDATE|DELETE\\s+FROM)\\s+public\\.${table}\\b`,
    'i',
  ).test(functions.get(name).body));
  let grew = true;
  while (grew) {
    grew = false;
    const found = [
      ...[...wired].flatMap((name) => [...callsIn(functions.get(name).body)]),
      ...[...live.values()].filter(({ table }) => writes(table)).map(({ fn }) => fn),
    ];
    for (const name of found) {
      if (functions.has(name) && !wired.has(name)) {
        wired.add(name);
        grew = true;
      }
    }
  }
  return wired;
};
