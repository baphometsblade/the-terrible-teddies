// Guards against a migration referencing a table (via foreign key) that no
// migration ever creates. This exact bug shipped once: the oldest migration
// (applied first, before every other migration) referenced tables from an
// abandoned prototype schema that were never created anywhere — `supabase db
// push` would fail on migration #1 and none of the real, hardened migrations
// (players/purchases/user_gems/RLS/rate-limiting) would ever apply.
import { readdirSync, readFileSync } from 'fs';
import { resolve } from 'path';

const MIGRATIONS_DIR = resolve(process.cwd(), 'supabase/migrations');

// Schemas Supabase/Postgres provides out of the box — migrations may
// reference these without ever creating them.
const BUILTIN_SCHEMAS = new Set(['auth', 'storage', 'realtime', 'vault']);

function loadMigrations() {
  return readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort() // filename timestamp prefix == application order
    .map((f) => ({ file: f, sql: readFileSync(resolve(MIGRATIONS_DIR, f), 'utf8') }));
}

function createdTables(sql) {
  const names = new Set();
  const re = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"?(?:public\.)?"?(\w+)"?/gi;
  let m;
  while ((m = re.exec(sql))) names.add(m[1].toLowerCase());
  return names;
}

function rlsEnabledTables(sql) {
  const names = new Set();
  const re = /ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?"?(?:public\.)?"?(\w+)"?\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY/gi;
  let m;
  while ((m = re.exec(sql))) names.add(m[1].toLowerCase());
  return names;
}

function referencedTables(sql) {
  // Matches `REFERENCES table_name` / `REFERENCES public.table_name` /
  // `REFERENCES schema.table_name`, capturing an optional schema qualifier.
  const refs = [];
  const re = /REFERENCES\s+"?(\w+)"?\.?"?(\w*)"?\s*\(/gi;
  let m;
  while ((m = re.exec(sql))) {
    const [, first, second] = m;
    const schema = second ? first.toLowerCase() : 'public';
    const table = (second || first).toLowerCase();
    refs.push({ schema, table });
  }
  return refs;
}

describe('supabase migrations reference only tables that get created', () => {
  it('found a plausible number of migration files', () => {
    expect(loadMigrations().length).toBeGreaterThanOrEqual(5);
  });

  // supabase records a migration by its number alone. Two files that share one
  // are one entry in its history, so the second is skipped or refused.
  it('gives every migration a number of its own', () => {
    const numbers = loadMigrations().map(({ file }) => file.split('_')[0]);
    expect(numbers.filter((n, i) => numbers.indexOf(n) !== i)).toEqual([]);
  });

  it('every foreign-key reference resolves to a table created by some migration (or a builtin schema)', () => {
    const migrations = loadMigrations();
    const allCreated = new Set();
    for (const { sql } of migrations) {
      for (const t of createdTables(sql)) allCreated.add(t);
    }

    const problems = [];
    for (const { file, sql } of migrations) {
      for (const { schema, table } of referencedTables(sql)) {
        if (BUILTIN_SCHEMAS.has(schema)) continue;
        if (!allCreated.has(table)) {
          problems.push(`${file}: REFERENCES ${schema}.${table} — never created by any migration`);
        }
      }
    }

    expect(problems, problems.join('\n')).toEqual([]);
  });

  it('every public table created has RLS enabled somewhere in the migration set', () => {
    // rate_limits shipped once without RLS — the only thing gating the Stripe
    // checkout endpoint against spam was directly readable/writable via
    // PostgREST's default grants, letting a client reset its own rate-limit
    // window through the table instead of the guarded RPC. Every table in
    // this schema follows the same convention (RLS enabled, even if with a
    // deny-all zero-policy set for internal-only tables), so require it
    // uniformly rather than trusting each new migration to remember.
    const migrations = loadMigrations();
    const created = new Set();
    const rlsEnabled = new Set();
    for (const { sql } of migrations) {
      for (const t of createdTables(sql)) created.add(t);
      for (const t of rlsEnabledTables(sql)) rlsEnabled.add(t);
    }

    const missing = [...created].filter((t) => !rlsEnabled.has(t));
    expect(missing, `tables created without RLS ever enabled: ${missing.join(', ')}`).toEqual([]);
  });

  it('every SECURITY DEFINER function granted to authenticated validates the caller with auth.uid()', () => {
    // check_rate_limit shipped as SECURITY DEFINER + GRANT ... TO authenticated
    // with a caller-supplied p_user_id and NO auth.uid() check, so any logged-in
    // user could burn another user's rate limit (a DoS on the checkout path) —
    // the one sibling of upsert_player_profile/sync_battle_result/sync_player_level
    // that the auth-guard migration forgot. Any SECURITY DEFINER function that
    // authenticated clients can invoke and that takes a user id must gate on
    // auth.uid(); the latest CREATE OR REPLACE of each function is what counts.
    const migrations = loadMigrations();

    // Track, per function name, the SQL of its most recent definition and
    // whether it was ever granted to the authenticated role.
    const latestDef = new Map(); // name -> function body sql
    const grantedToAuthenticated = new Set();

    const defRe = /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+(?:public\.)?(\w+)\s*\(([\s\S]*?)\)\s*RETURNS[\s\S]*?\$\$([\s\S]*?)\$\$/gi;
    const grantRe = /GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+(?:public\.)?(\w+)\s*\([^)]*\)\s+TO\s+([^;]+);/gi;

    for (const { sql } of migrations) {
      let m;
      while ((m = defRe.exec(sql))) {
        const [, name, params, body] = m;
        // Later migrations override earlier definitions (application order).
        latestDef.set(name.toLowerCase(), { params, body });
      }
      let g;
      while ((g = grantRe.exec(sql))) {
        const [, name, roles] = g;
        if (/\bauthenticated\b/.test(roles)) grantedToAuthenticated.add(name.toLowerCase());
      }
    }

    const problems = [];
    for (const name of grantedToAuthenticated) {
      const def = latestDef.get(name);
      if (!def) continue; // grant with no CREATE OR REPLACE in-repo — skip
      // Only functions that accept a user-id parameter can be abused cross-user.
      const takesUserId = /\bp_user_id\s+UUID\b/i.test(def.params);
      if (!takesUserId) continue;
      if (!/auth\.uid\(\)/.test(def.body)) {
        problems.push(`${name}: SECURITY DEFINER, granted to authenticated, takes p_user_id, but its latest definition has no auth.uid() check`);
      }
    }

    expect(problems, problems.join('\n')).toEqual([]);
  });

  it('every live SECURITY DEFINER function pins its search_path', () => {
    // A SECURITY DEFINER function with a mutable search_path (Supabase's
    // `function_search_path_mutable` lint) can have its unqualified table/
    // function references redirected by a caller who can create a shadowing
    // object earlier in the resolved path. Every definer function here reads
    // money-/leaderboard-adjacent tables unqualified, so require each to pin its
    // search_path — inline (SET search_path in the CREATE) or via ALTER FUNCTION.
    const migrations = loadMigrations();

    // name -> { isDefiner, hasInlineSearchPath } for the LATEST definition.
    const latestDef = new Map();
    const dropped = new Set();       // DROP FUNCTION name(...)
    const alteredSearchPath = new Set(); // ALTER FUNCTION name(...) SET search_path

    const defRe = /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+(?:public\.)?(\w+)\s*\(([\s\S]*?)\)\s*RETURNS([\s\S]*?)\$\$/gi;
    const dropRe = /DROP\s+FUNCTION\s+(?:IF\s+EXISTS\s+)?(?:public\.)?(\w+)\s*\(/gi;
    const alterRe = /ALTER\s+FUNCTION\s+(?:public\.)?(\w+)\s*\([^)]*\)[\s\S]*?SET\s+search_path/gi;

    for (const { sql } of migrations) {
      let m;
      while ((m = defRe.exec(sql))) {
        const [, name, , header] = m; // header spans RETURNS..$$ (holds SECURITY DEFINER / SET search_path)
        latestDef.set(name.toLowerCase(), {
          isDefiner: /SECURITY\s+DEFINER/i.test(header),
          hasInlineSearchPath: /SET\s+search_path/i.test(header),
        });
      }
      let d;
      while ((d = dropRe.exec(sql))) dropped.add(d[1].toLowerCase());
      let a;
      while ((a = alterRe.exec(sql))) alteredSearchPath.add(a[1].toLowerCase());
    }

    const problems = [];
    for (const [name, def] of latestDef) {
      if (dropped.has(name) || !def.isDefiner) continue;
      if (def.hasInlineSearchPath || alteredSearchPath.has(name)) continue;
      problems.push(`${name}: SECURITY DEFINER but never pins SET search_path (inline or via ALTER FUNCTION)`);
    }

    expect(problems, problems.join('\n')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Money-path RPC exposure.
//
// The bug this exists to prevent: every gem-minting SECURITY DEFINER function
// guarded itself with `IF auth.uid() IS NOT NULL THEN RAISE`, treating "no
// authenticated user" as "must be the service-role webhook". The `anon` role
// also has a NULL auth.uid(), so anon sailed through. The GRANTs did not save
// it either — the revokes named `public` and `authenticated` but never `anon`,
// and Supabase's default privileges give every new function a DIRECT anon
// EXECUTE grant that `REVOKE ... FROM public` does not remove. The anon key is
// public by design (it ships in the client bundle), so this was free gems.
// ---------------------------------------------------------------------------
describe('money-path RPCs are not reachable with the anon key', () => {
  const migrations = loadMigrations();
  const allSql = migrations.map((m) => m.sql).join('\n');

  // Functions that mint, move, or gate paid currency and the checkout limiter.
  const SENSITIVE = [
    'add_user_gems',
    'fulfill_gem_purchase',
    'reverse_gem_purchase',
    'check_rate_limit',
    'cleanup_rate_limits',
  ];

  // Every REVOKE ... FROM <roles> in the whole migration set, as
  // { fn -> Set(roles) }. Roles may be a comma-separated list.
  function revokedRoles(fn) {
    const re = new RegExp(
      `REVOKE\\s+EXECUTE\\s+ON\\s+FUNCTION\\s+(?:public\\.)?${fn}\\s*\\([^)]*\\)\\s*FROM\\s+([^;]+);`,
      'gi'
    );
    const roles = new Set();
    let m;
    while ((m = re.exec(allSql))) {
      for (const r of m[1].split(',')) roles.add(r.trim().toLowerCase());
    }
    return roles;
  }

  it.each(SENSITIVE)('%s explicitly revokes EXECUTE from anon', (fn) => {
    const roles = revokedRoles(fn);
    expect(
      roles.has('anon'),
      `${fn} never appears in a "REVOKE EXECUTE ... FROM anon". Revoking only ` +
        `public is not enough: Supabase's default privileges grant EXECUTE on new ` +
        `functions directly to anon, and a direct grant survives REVOKE FROM public.`
    ).toBe(true);
  });

  // The guard itself must be a positive assertion. `auth.uid() IS NOT NULL` is
  // the exact negative form that let anon through, so the final definition of
  // each server-only function must not still rely on it alone.
  const SERVER_ONLY = ['add_user_gems', 'fulfill_gem_purchase', 'reverse_gem_purchase', 'cleanup_rate_limits'];

  function finalBody(fn) {
    const re = new RegExp(
      `CREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+(?:public\\.)?${fn}\\s*\\([\\s\\S]*?\\$\\$([\\s\\S]*?)\\$\\$;`,
      'gi'
    );
    let last = null;
    let m;
    // Migrations are sorted by filename, so the last match is the live definition.
    while ((m = re.exec(allSql))) last = m[1];
    return last;
  }

  it.each(SERVER_ONLY)('%s asserts the caller IS service_role, not merely "not logged in"', (fn) => {
    const body = finalBody(fn);
    expect(body, `no CREATE OR REPLACE FUNCTION body found for ${fn}`).toBeTruthy();
    expect(
      /is_service_role\s*\(\s*\)/i.test(body),
      `${fn}'s live definition does not call is_service_role(). A negative guard ` +
        `("auth.uid() IS NOT NULL") passes for the anon role, whose auth.uid() is ` +
        `also NULL — that is the hole. Assert the caller IS service_role instead.`
    ).toBe(true);
  });

  it('is_service_role treats anon as a client, not as the server', () => {
    const body = finalBody('is_service_role');
    expect(body, 'is_service_role() is not defined in any migration').toBeTruthy();
    // It must key off the request's role claim, and service_role must be the
    // thing it looks for — not merely the absence of a user.
    expect(/request\.jwt\.claims/i.test(body)).toBe(true);
    expect(/service_role/i.test(body)).toBe(true);
    expect(
      /auth\.uid\s*\(\s*\)/i.test(body),
      'is_service_role must not fall back to auth.uid() — that is the flawed signal it replaces'
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// players is not client-writable.
//
// The bug this exists to prevent: players had an RLS UPDATE policy scoped to
// the caller's own row but not by column, so an authenticated user could PATCH
// their own coins/wins/level and forge their public leaderboard standing. All
// legitimate writes go through SECURITY DEFINER functions (which run as owner),
// so the client needs no direct write grant at all.
// ---------------------------------------------------------------------------
describe('players table is not directly writable by clients', () => {
  const allSql = loadMigrations().map((m) => m.sql).join('\n');

  it('revokes UPDATE on players from the authenticated role', () => {
    // A REVOKE ... ON public.players FROM ...authenticated... covering UPDATE.
    const re = /REVOKE\s+([^;]*?)\s+ON\s+(?:TABLE\s+)?public\.players\s+FROM\s+([^;]+);/gi;
    let locksUpdate = false;
    let m;
    while ((m = re.exec(allSql))) {
      const privs = m[1].toUpperCase();
      const roles = m[2].toLowerCase();
      const coversUpdate = /\bUPDATE\b/.test(privs) || /\bALL\b/.test(privs);
      if (coversUpdate && /\banon\b|\bauthenticated\b/.test(roles)) locksUpdate = true;
    }
    expect(
      locksUpdate,
      'No migration revokes UPDATE on public.players from anon/authenticated. ' +
        'A row-scoped RLS UPDATE policy still lets a client rewrite its own ' +
        'coins/wins/level (leaderboard fraud) — writes must go through the ' +
        'SECURITY DEFINER sync_* functions only.'
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// A migration that cannot actually be applied.
//
// This shipped: 20260806000000 redefined cleanup_rate_limits with
// `RETURNS void` when 20260427000000 had declared it `RETURNS INTEGER`.
// PostgreSQL refuses ("cannot change return type of existing function", 42P13)
// and the CLI runs each migration file in one transaction, so the ENTIRE file
// rolled back — including the REVOKEs that were the whole point of it. The
// security fix silently became a no-op, and push halted there so the next
// migration never applied either.
//
// Nothing caught it: lint, vitest and playwright never execute SQL, and the
// other guards in this file only assert that certain STRINGS appear in the
// text — which they did, in a file Postgres would not accept.
// ---------------------------------------------------------------------------
describe('migrations can actually be applied', () => {
  const migrations = loadMigrations();

  // [{ file, name, returns, dropped }] in application order.
  function functionDefinitions() {
    const defs = [];
    const dropsBefore = new Set();
    const defRe = /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+(?:public\.)?(\w+)\s*\(([\s\S]*?)\)\s*RETURNS\s+(\w+)/gi;
    const dropRe = /DROP\s+FUNCTION\s+(?:IF\s+EXISTS\s+)?(?:public\.)?(\w+)\s*\(/gi;

    for (const { file, sql } of migrations) {
      // Record drops that appear anywhere in this file; a dropped function may
      // legitimately be recreated with a different return type afterwards.
      let d;
      while ((d = dropRe.exec(sql))) dropsBefore.add(d[1].toLowerCase());

      let m;
      while ((m = defRe.exec(sql))) {
        defs.push({
          file,
          name: m[1].toLowerCase(),
          argCount: m[2].trim() ? m[2].split(',').length : 0,
          returns: m[3].toLowerCase(),
          droppedFirst: dropsBefore.has(m[1].toLowerCase()),
        });
      }
    }
    return defs;
  }

  it('never changes a function return type via CREATE OR REPLACE', () => {
    const lastReturn = new Map(); // "name/arity" -> { returns, file }
    const problems = [];

    for (const def of functionDefinitions()) {
      const key = `${def.name}/${def.argCount}`;
      const prev = lastReturn.get(key);
      if (prev && prev.returns !== def.returns && !def.droppedFirst) {
        problems.push(
          `${def.name}(${def.argCount} args) changes RETURNS ${prev.returns} -> ${def.returns} ` +
            `(${prev.file} -> ${def.file}) without a DROP FUNCTION first. PostgreSQL rejects this ` +
            `with "cannot change return type of existing function", and the whole migration file ` +
            `rolls back — so everything else in it silently never applies.`
        );
      }
      lastReturn.set(key, { returns: def.returns, file: def.file });
    }

    expect(problems, problems.join('\n')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// set_player_username — the user-callable rename that reaches the leaderboard.
// It is deliberately NOT service-role-only (a player renames themselves), so it
// has a different grant shape from the money functions: authenticated may call
// it, anon may not.
// ---------------------------------------------------------------------------
describe('set_player_username grants', () => {
  const allSql = loadMigrations().map((m) => m.sql).join('\n');

  it('is defined by a migration', () => {
    expect(/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+(?:public\.)?set_player_username/i.test(allSql)).toBe(true);
  });

  it('is granted to authenticated but explicitly revoked from anon', () => {
    const grantsAuth = /GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+(?:public\.)?set_player_username\s*\([^)]*\)\s+TO\s+[^;]*\bauthenticated\b/i.test(allSql);
    const revokesAnon = /REVOKE\s+EXECUTE\s+ON\s+FUNCTION\s+(?:public\.)?set_player_username\s*\([^)]*\)\s+FROM\s+[^;]*\banon\b/i.test(allSql);
    expect(grantsAuth, 'set_player_username must be GRANTed to authenticated').toBe(true);
    expect(revokesAnon, 'set_player_username must be REVOKEd from anon').toBe(true);
  });

  it('pins search_path (SECURITY DEFINER hardening) and validates length', () => {
    const body = /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+(?:public\.)?set_player_username[\s\S]*?\$\$([\s\S]*?)\$\$;/i.exec(allSql);
    expect(body, 'no function body found').toBeTruthy();
    expect(/SET\s+search_path/i.test(allSql.slice(0, body.index + 400))).toBe(true);
    // It must reject out-of-range names, not just trust the client.
    expect(/length\(/i.test(body[1])).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// check_rate_limit must not let the caller set its own limits.
//
// The bug: it used p_max_requests / p_window_seconds verbatim, so an
// authenticated user could call it from the browser console with
// p_window_seconds:0 and turn the checkout rate limiter into a no-op.
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Leaderboard-integrity hardening.
//
// The earlier money-path pass throttled the `level` column but left three
// ranking vectors open: sync_player_level wrote `experience` (the column the
// leaderboard actually reads) to the raw client value, sync_battle_result had
// no rate limit so a console loop forged unlimited wins, and the username fix
// scrubbed only NEW email-derived names. This asserts the follow-up fixes.
// ---------------------------------------------------------------------------
describe('leaderboard-integrity hardening', () => {
  const allSql = loadMigrations().map((m) => m.sql).join('\n');

  function finalBody(fn) {
    const re = new RegExp(
      `CREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+(?:public\\.)?${fn}\\s*\\([\\s\\S]*?\\$\\$([\\s\\S]*?)\\$\\$;`,
      'gi'
    );
    let last = null, m;
    while ((m = re.exec(allSql))) last = m[1];
    return last;
  }

  it('sync_player_level caps the per-call experience increase (not the raw client value)', () => {
    const body = finalBody('sync_player_level');
    expect(body, 'no sync_player_level body found').toBeTruthy();
    // The write must bound the increase relative to the CURRENT stored value —
    // setting experience straight from p_xp is the fraud (level 101 in one call).
    expect(
      /experience\s*=\s*LEAST\s*\(\s*GREATEST\s*\(\s*COALESCE\s*\(\s*experience/i.test(body),
      "sync_player_level must bound experience to a per-call increase over its " +
        'current value; writing the raw client p_xp lets a fresh account jump to ' +
        'experience 10000 (level 101) in one RPC.'
    ).toBe(true);
    // And still auth-guarded to the caller's own row.
    expect(/auth\.uid\(\)/.test(body)).toBe(true);
  });

  it('sync_battle_result is rate-limited via check_rate_limit', () => {
    const body = finalBody('sync_battle_result');
    expect(body, 'no sync_battle_result body found').toBeTruthy();
    expect(
      /check_rate_limit\s*\(\s*'battle_result'/i.test(body),
      'sync_battle_result increments wins with no throttle — a console loop forges ' +
        'unlimited leaderboard wins. Gate it behind check_rate_limit.'
    ).toBe(true);
    expect(
      /\bp_user_id\b/i.test(body),
      'sync_battle_result must derive the player from auth.uid(), not a client-supplied id'
    ).toBe(false);
  });

  it('sync_player_level is rate-limited too — the experience cap alone is loopable', () => {
    // The +200/call bound only raises the cost of the forged-level fraud from
    // one RPC to a 50-iteration console loop reaching experience=10000 in
    // seconds. The call itself must be throttled like sync_battle_result.
    const body = finalBody('sync_player_level');
    expect(body, 'no sync_player_level body found').toBeTruthy();
    expect(
      /check_rate_limit\s*\(\s*'level_sync'/i.test(body),
      'sync_player_level has no check_rate_limit gate — a rapid loop of capped ' +
        '+200 increases still forges level 101 / ~1010 trophies with zero battles.'
    ).toBe(true);
    expect(
      /\bp_user_id\b/i.test(body),
      'sync_player_level must derive the player from auth.uid(), not a client-supplied id'
    ).toBe(false);
  });

  it('backfills email-derived usernames off the leaderboard — and ONLY those', () => {
    // The forward username fix left already-published email local parts in
    // place; a backfill must scrub them. But the predicate must be targeted:
    // an over-broad "WHERE username IS NOT NULL" also destroys every name a
    // player deliberately set via set_player_username (live before the
    // backfill shipped). Require the UPDATE to match against the email local
    // part. check-migrations.sh proves the behaviour on real Postgres; this is
    // the fast static tripwire.
    const backfill = /UPDATE\s+public\.players(?:\s+\w+)?\s+SET\s+username\s*=[\s\S]{0,400}?split_part\s*\(\s*u?\.?email/i;
    expect(
      backfill.test(allSql),
      'no migration scrubs email-derived usernames with a TARGETED predicate ' +
        '(matching split_part(email, ...)) — either the backfill is missing, or ' +
        'it blankets every non-null username and wipes deliberately-set names'
    ).toBe(true);
  });
});

describe('check_rate_limit derives its window server-side', () => {
  const allSql = loadMigrations().map((m) => m.sql).join('\n');

  function finalBody(fn) {
    const re = new RegExp(
      `CREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+(?:public\\.)?${fn}\\s*\\([\\s\\S]*?\\$\\$([\\s\\S]*?)\\$\\$;`,
      'gi'
    );
    let last = null, m;
    while ((m = re.exec(allSql))) last = m[1];
    return last;
  }

  it('the live definition ignores the client-supplied max/window', () => {
    const body = finalBody('check_rate_limit');
    expect(body, 'no check_rate_limit body found').toBeTruthy();
    // The cutoff must be computed from a server-derived window, never directly
    // from the p_window_seconds argument.
    expect(
      /NOW\(\)\s*-\s*\(\s*p_window_seconds/i.test(body),
      'check_rate_limit computes its cutoff straight from p_window_seconds — a ' +
        'client passing 0 makes the limit a no-op. Derive the window server-side.'
    ).toBe(false);
    expect(
      /v_count\s*>=\s*p_max_requests/i.test(body),
      'check_rate_limit compares against the client-supplied p_max_requests.'
    ).toBe(false);
    // And it must actually key a server-owned limit off the action type.
    expect(/CASE\s+p_action_type/i.test(body)).toBe(true);
  });
});

describe('the social ladder is authenticated and server-scored', () => {
  const sql = loadMigrations()
    .filter((m) => m.file.includes('social_ladder'))
    .map((m) => m.sql)
    .join('\n');

  it('exists', () => {
    expect(sql.length).toBeGreaterThan(0);
  });

  it('rates from auth.uid() and never from a client rating', () => {
    const report = sql.slice(sql.indexOf('FUNCTION public.report_ladder_result'));
    const signature = report.slice(0, report.indexOf('AS $$'));
    expect(signature).toMatch(/p_match_id UUID/);
    expect(signature).toMatch(/p_won BOOLEAN/);
    expect(signature).toMatch(/p_forfeit BOOLEAN/);
    expect(signature).not.toMatch(/p_rating|p_delta|p_user_id/);
    expect(report.slice(0, report.indexOf('$$;'))).toMatch(/auth\.uid\(\)/);
    expect(report.slice(0, report.indexOf('$$;'))).toMatch(/ladder_delta\(/);
    expect(sql).toMatch(/social_rate_limit\('social_result'\)/);
    expect(sql).toMatch(/WHEN 'social_publish'/);
    expect(sql).toMatch(/WHEN 'social_ticket'/);
    expect(sql).toMatch(/WHEN 'social_result'/);
  });

  it('locks the new tables and the anon key out of the writes', () => {
    for (const table of ['ladder_players', 'ghost_decks', 'ladder_matches']) {
      expect(sql).toMatch(new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY`));
      expect(sql).toMatch(new RegExp(`REVOKE ALL ON public\\.${table} FROM PUBLIC, anon, authenticated`));
    }
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.report_ladder_result\(UUID, BOOLEAN, BOOLEAN\) FROM PUBLIC, anon/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.publish_ghost\(INTEGER\[\], TEXT\) FROM PUBLIC, anon/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.social_rate_limit\(TEXT\) FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.challenge_preview\(TEXT\) TO anon, authenticated/);
  });
});

describe('social links keep guild ids, presence, and the live seam on the server', () => {
  const sql = loadMigrations()
    .filter((m) => m.file.includes('social_links'))
    .map((m) => m.sql)
    .join('\n');

  it('exists after the PvP version slot', () => {
    expect(sql.length).toBeGreaterThan(0);
    expect(sql).toMatch(/20261110130000_pvp_matches/);
  });

  it('hashes guild ids and does not store a guild id column', () => {
    expect(sql).not.toMatch(/guild_id\s+TEXT/);
    expect(sql).toMatch(/discord_guilds/);
    expect(sql).toMatch(/guild_hash/);
    expect(sql).toMatch(/social_digest/);
    expect(sql).toMatch(/remember_guilds\(TEXT\[\]\)/);
    expect(sql).toMatch(/CREATE POLICY discord_guilds_none/);
  });

  it('locks the new tables and keeps client writes off them', () => {
    for (const table of [
      'linked_identities', 'discord_guilds', 'friendships', 'friend_requests',
      'player_blocks', 'friend_invites', 'friend_invite_redemptions',
      'presence_prefs', 'friend_challenges', 'social_pepper',
    ]) {
      expect(sql).toMatch(new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY`));
      expect(sql).toMatch(new RegExp(`REVOKE ALL ON public\\.${table} FROM PUBLIC, anon, authenticated`));
    }
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.challenge_friend\(UUID, TEXT\) FROM PUBLIC, anon/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.challenge_friend\(UUID, TEXT\) TO authenticated/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.social_digest\(TEXT\) FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/auth\.uid\(\)/);
  });

  it('routes ghost challenges through the ladder and live ones through friend_challenges', () => {
    const body = sql.slice(sql.indexOf('FUNCTION public.challenge_friend'));
    expect(body).toMatch(/ladder_issue\(p_friend, 'challenge'\)/);
    expect(body).toMatch(/'friend_challenges'/);
    expect(body).toMatch(/mode', 'live'/);
    expect(body).not.toMatch(/p_rating|p_delta/);
    expect(sql).toMatch(/can_see_presence/);
    expect(sql).toMatch(/social_presence_select/);
    expect(sql).toMatch(/to_regclass\('realtime\.messages'\)/);
    expect(sql).not.toMatch(/ALTER TABLE realtime\.messages/);
  });
});

describe('push notifications are opt-in and the turn hook is not a client call', () => {
  const sql = loadMigrations()
    .filter((m) => m.file.includes('push_notifications'))
    .map((m) => m.sql)
    .join('\n');

  it('exists', () => {
    expect(sql.length).toBeGreaterThan(0);
  });

  it('locks the tables and leaves clients a read of their own inbox only', () => {
    for (const table of [
      'notification_prefs', 'push_subscriptions', 'push_outbox', 'push_inbox',
      'push_debounce', 'push_hourly', 'player_focus', 'player_presence',
    ]) {
      expect(sql).toMatch(new RegExp(`ALTER TABLE public\\.${table} ENABLE ROW LEVEL SECURITY`));
      expect(sql).toMatch(new RegExp(`REVOKE ALL ON public\\.${table} FROM PUBLIC, anon, authenticated`));
    }
    expect(sql).toMatch(/GRANT SELECT ON public\.push_inbox TO authenticated/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.push_your_turn\(UUID, UUID, UUID\) FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.push_enqueue\(UUID, TEXT, UUID, TEXT, BOOLEAN\) FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.save_push_subscription\(TEXT, TEXT, TEXT\) TO authenticated/);
  });

  it('names the PvP hook and the debounce', () => {
    expect(sql).toMatch(/push_your_turn/);
    expect(sql).toMatch(/20261110130000_pvp_matches/);
    expect(sql).toMatch(/INTERVAL '4 hours'/);
    expect(sql).toMatch(/INTERVAL '2 minutes'/);
  });
});
