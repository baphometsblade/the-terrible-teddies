// @vitest-environment node
/**
 * supabase/bootstrap.sql against the migrations it claims to equal.
 *
 * bootstrap.sql is the end state of supabase/migrations through the BASELINE
 * that scripts/deploy-supabase.sh names: a new project runs it once, then the
 * deploy script applies every later file. Nothing used to compare the two. It
 * went on claiming to be "the end state of supabase/migrations" while four
 * migrations at or below BASELINE (house titles, the social ladder, the back
 * room, retention marks) were missing from it, so a project built from it had
 * no ladder_players and the first pending migration failed. And it called
 * itself safe to run again, which on a migrated database put older function
 * bodies and policies back over newer ones.
 *
 * These are the checks that need no database. The ones that do (a catalog
 * digest of bootstrap.sql plus the pending files against the full chain, a
 * second run, the refusal on a migrated database) are scripts/check-bootstrap.sh.
 *
 * Only migrations at or below BASELINE are compared: later files are meant to
 * be missing from bootstrap.sql, and must stay missing.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (path) => readFileSync(join(ROOT, path), 'utf8');

// The top-level statements of a SQL file, comments removed. Quotes, dollar
// quotes and comments are honoured, so a semicolon inside a function body or a
// string never splits a statement, and a CREATE inside a body never counts as
// one the file makes.
function statements(sql) {
  const out = [];
  let current = '';
  let i = 0;
  const flush = () => {
    const text = current.trim();
    if (text) out.push(text);
    current = '';
  };
  while (i < sql.length) {
    const ch = sql[i];
    const two = sql.slice(i, i + 2);
    if (two === '--') {
      const end = sql.indexOf('\n', i);
      i = end === -1 ? sql.length : end;
      continue;
    }
    if (two === '/*') {
      const end = sql.indexOf('*/', i + 2);
      i = end === -1 ? sql.length : end + 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === ch) {
          if (sql[j + 1] !== ch) break;
          j += 1;
        }
        j += 1;
      }
      current += sql.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (ch === '$') {
      const tag = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i, i + 80));
      if (tag) {
        const end = sql.indexOf(tag[0], i + tag[0].length);
        const stop = end === -1 ? sql.length : end + tag[0].length;
        current += sql.slice(i, stop);
        i = stop;
        continue;
      }
    }
    if (ch === ';') {
      flush();
      i += 1;
      continue;
    }
    current += ch;
    i += 1;
  }
  flush();
  return out;
}

// A name in the public schema: bare, public.-qualified, quoted or not. A name
// in another schema (auth.users, realtime.messages) is not ours to carry.
const IDENT = String.raw`(?:"?public"?\.)?"?([A-Za-z_][A-Za-z0-9_]*)"?`;
const CREATE_TABLE = new RegExp(String.raw`^CREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?${IDENT}(?![\w."])`, 'i');
const CREATE_FUNCTION = new RegExp(String.raw`^CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+${IDENT}\s*\(`, 'i');
const DROP_TABLE = /^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([\s\S]*?)(?:\s+(?:CASCADE|RESTRICT))?$/i;
const DROP_FUNCTION = /^DROP\s+FUNCTION\s+(?:IF\s+EXISTS\s+)?([\s\S]*)$/i;

const bareName = (text) => /^(?:"?public"?\.)?"?([A-Za-z_][A-Za-z0-9_]*)"?$/.exec(text.trim())?.[1];

// What a set of files makes, and what it drops. A name dropped anywhere in the
// set is left out of "made": a table created and dropped, or a function whose
// old overload was dropped, is not something the end state is owed.
function objectsOf(sqlFiles) {
  const tables = new Set();
  const functions = new Set();
  const droppedTables = new Set();
  const droppedFunctions = new Set();
  for (const sql of sqlFiles) {
    for (const statement of statements(sql)) {
      const table = CREATE_TABLE.exec(statement);
      if (table) tables.add(table[1].toLowerCase());
      const fn = CREATE_FUNCTION.exec(statement);
      if (fn) functions.add(fn[1].toLowerCase());
      const dropTable = DROP_TABLE.exec(statement);
      if (dropTable) {
        for (const item of dropTable[1].split(',')) {
          const name = bareName(item);
          if (name) droppedTables.add(name.toLowerCase());
        }
      }
      const dropFunction = DROP_FUNCTION.exec(statement);
      if (dropFunction) {
        for (const item of dropFunction[1].matchAll(/(?:"?public"?\.)?"?([A-Za-z_][A-Za-z0-9_]*)"?\s*\(/g)) {
          droppedFunctions.add(item[1].toLowerCase());
        }
      }
    }
  }
  return {
    tables: new Set([...tables].filter((name) => !droppedTables.has(name))),
    functions: new Set([...functions].filter((name) => !droppedFunctions.has(name))),
    allTables: tables,
    allFunctions: functions,
  };
}

const BASELINE = /^BASELINE="(\d{14})"/m.exec(read('scripts/deploy-supabase.sh'))?.[1];
const migrations = readdirSync(join(ROOT, 'supabase', 'migrations'))
  .filter((file) => /^\d{14}_.+\.sql$/.test(file))
  .sort()
  .map((file) => ({ file, version: file.slice(0, 14), sql: read(`supabase/migrations/${file}`) }));
const upToBaseline = migrations.filter((m) => m.version <= BASELINE);
const afterBaseline = migrations.filter((m) => m.version > BASELINE);

const bootstrapSql = read('supabase/bootstrap.sql');
const bootstrapStatements = statements(bootstrapSql);
const chain = objectsOf(upToBaseline.map((m) => m.sql));
const later = objectsOf(afterBaseline.map((m) => m.sql));
const boot = objectsOf([bootstrapSql]);

describe('the statement scanner the checks below stand on', () => {
  it('splits only at top-level semicolons and ignores what sits in a body, a string or a comment', () => {
    const sql = [
      '-- CREATE TABLE public.in_a_line_comment (x int);',
      '/* CREATE TABLE public.in_a_block_comment (x int); */',
      "CREATE TABLE IF NOT EXISTS public.real_one (note text DEFAULT 'a; CREATE TABLE public.in_a_string (x int)');",
      'CREATE OR REPLACE FUNCTION public.f() RETURNS void LANGUAGE plpgsql AS $body$',
      'BEGIN CREATE TABLE public.in_a_body (x int); END;',
      '$body$;',
      'DROP TABLE IF EXISTS public.gone, "public"."also_gone" CASCADE;',
      'CREATE TABLE auth.not_ours (x int);',
    ].join('\n');
    expect(statements(sql)).toHaveLength(4);
    const found = objectsOf([sql]);
    expect([...found.allTables]).toEqual(['real_one']);
    expect([...found.allFunctions]).toEqual(['f']);
  });

  it('read the chain: parsed tables and functions, not nothing', () => {
    expect(BASELINE, 'BASELINE not found in scripts/deploy-supabase.sh').toMatch(/^\d{14}$/);
    expect(upToBaseline.length).toBeGreaterThan(20);
    expect(afterBaseline.length).toBeGreaterThan(0);
    expect(chain.tables.size, 'parsed no tables from the migrations — scanner drift?').toBeGreaterThan(15);
    expect(chain.functions.size, 'parsed no functions from the migrations — scanner drift?').toBeGreaterThan(50);
    expect(boot.tables.size, 'parsed almost no tables from bootstrap.sql — scanner drift?').toBeGreaterThan(5);
  });
});

describe('bootstrap.sql carries what the migrations make through BASELINE', () => {
  it('creates every table', () => {
    const missing = [...chain.tables].filter((name) => !boot.allTables.has(name)).sort();
    expect(missing, `tables a migration at or below ${BASELINE} makes, that bootstrap.sql does not`).toEqual([]);
  });

  it('creates every function', () => {
    const missing = [...chain.functions].filter((name) => !boot.allFunctions.has(name)).sort();
    expect(missing, `functions a migration at or below ${BASELINE} makes, that bootstrap.sql does not`).toEqual([]);
  });

  it('carries nothing that only a later migration makes', () => {
    const tables = [...boot.allTables].filter((name) => later.allTables.has(name) && !chain.allTables.has(name)).sort();
    const functions = [...boot.allFunctions].filter((name) => later.allFunctions.has(name) && !chain.allFunctions.has(name)).sort();
    expect(tables, `bootstrap.sql makes tables from migrations after ${BASELINE}`).toEqual([]);
    expect(functions, `bootstrap.sql makes functions from migrations after ${BASELINE}`).toEqual([]);
  });
});

describe('bootstrap.sql refuses a database that is already past it', () => {
  const [first, second] = bootstrapStatements;
  const last = bootstrapStatements.at(-1);

  it('is one transaction: BEGIN, the guard, the schema, COMMIT', () => {
    expect(first).toMatch(/^BEGIN$/i);
    expect(second).toMatch(/^DO\s+\$/i);
    expect(last).toMatch(/^COMMIT$/i);
    const control = bootstrapStatements.filter((s) => /^(?:BEGIN|START\s+TRANSACTION|COMMIT|ROLLBACK|END|SAVEPOINT)\b/i.test(s));
    expect(control, 'the file must open and close one transaction and nothing else').toHaveLength(2);
    // What Postgres refuses to run inside a transaction block would fail the whole file.
    const refused = /^(?:(?:CREATE|DROP)\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY|VACUUM|ALTER\s+SYSTEM|CREATE\s+DATABASE|DROP\s+DATABASE|CREATE\s+TABLESPACE)\b/i;
    expect(bootstrapStatements.filter((s) => refused.test(s))).toEqual([]);
  });

  it('refuses on a relation that only a later migration creates', () => {
    const sentinel = /to_regclass\('public\.([a-z_][a-z0-9_]*)'\)/i.exec(second)?.[1];
    expect(sentinel, 'the guard must look for a sentinel relation').toBeTruthy();
    expect(second).toMatch(/RAISE\s+EXCEPTION/i);
    expect(later.allTables.has(sentinel), `${sentinel} is not created by any migration after ${BASELINE}`).toBe(true);
    expect(chain.allTables.has(sentinel), `${sentinel} is created at or below ${BASELINE}, so a correct build holds it`).toBe(false);
    expect(boot.allTables.has(sentinel), `bootstrap.sql creates its own sentinel ${sentinel}`).toBe(false);
  });

  it('says in its header which migration it equals', () => {
    const header = bootstrapSql.split('\n').slice(0, 40).filter((line) => line.startsWith('--')).join('\n');
    expect(header, 'the header must name BASELINE').toContain(BASELINE);
    expect(header).toMatch(/empty project/i);
  });
});
