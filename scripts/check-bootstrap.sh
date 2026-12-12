#!/usr/bin/env bash
# Run supabase/bootstrap.sql against a real PostgreSQL and hold it to what it
# claims: that it builds, on an empty project, the schema the migrations up to
# BASELINE (scripts/deploy-supabase.sh) build, so that `npm run deploy:supabase`
# can take the project the rest of the way.
#
# Nothing else executes that file. It is the one the owner reaches for when a
# project has to be rebuilt, the worst moment to learn it does not apply, and
# it once stopped matching the chain without a single gate noticing: four
# migrations short, and its "safe to run again" re-run on a live project put
# check_rate_limit and eight policies back to the earlier definitions.
# src/utils/bootstrapDrift.test.js compares the two by the names they create;
# this compares what they build, function bodies, grants and policies included.
#
# Four checks, each on scratch databases it creates beside the one in
# DATABASE_URL and drops on the way out:
#   1. bootstrap.sql applies to an empty project, twice, with the second run
#      changing nothing (it is the file's own "safe to run again" claim).
#   2. What it builds equals what the migrations through BASELINE build.
#   3. The migrations after BASELINE apply on top of it, and the result equals
#      the full chain's: the path an owner takes after a rebuild.
#   4. Run against a project that already holds a later migration, it refuses
#      and leaves every definition as it was.
#
# Compared as rows: the feature flags the file seeds (the one statement-level
# seed it carries). Not compared: the rest of the data. The chain's backfills
# run over the scaffold's fixture players, which an empty project does not
# have. Compared after
# removing what only the scaffold's stand-in `players` table has or lacks (the
# real one comes from bootstrap.sql): the NOT NULL flags of its columns, and a
# `trophies` column the real table does not have (it keeps board_trophies);
# and the auth.users trigger, which only bootstrap.sql creates.
#
# The scaffold (roles, auth, realtime) is read out of check-migrations.sh, so
# the two scripts cannot disagree about what Supabase provides.
#
# Usage:  DATABASE_URL=postgres://... scripts/check-bootstrap.sh
# DATABASE_URL must name a superuser on a scratch server, as for
# check-migrations.sh, and be a postgres:// URL.
set -euo pipefail

cd "$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"

DB="${DATABASE_URL:?set DATABASE_URL to a scratch PostgreSQL, e.g. postgres://postgres:postgres@localhost:5432/postgres}"
BASELINE="$(sed -nE 's/^BASELINE="([0-9]{14})".*/\1/p' scripts/deploy-supabase.sh | head -n 1)"
if [ -z "$BASELINE" ]; then
  echo "Could not read BASELINE from scripts/deploy-supabase.sh." >&2
  exit 1
fi

# Notices ("already exists, skipping") are the point of an idempotent file and
# would bury a real warning.
export PGOPTIONS="--client-min-messages=warning"

WORK="$(mktemp -d)"
STEM="$(psql "$DB" -X -At -v ON_ERROR_STOP=1 -c 'SELECT current_database()')_bs_$$"
CREATED=""

# The URL of another database on the same server: DATABASE_URL with its path
# segment replaced, its query string kept.
url_for() {
  local base="${DB%%\?*}" query=""
  case "$DB" in *\?*) query="?${DB#*\?}" ;; esac
  printf '%s/%s%s' "${base%/*}" "$1" "$query"
}

cleanup() {
  local name
  for name in $CREATED; do
    psql "$DB" -X -q -c "DROP DATABASE IF EXISTS \"$name\" WITH (FORCE)" >/dev/null 2>&1 || true
  done
  rm -rf "$WORK"
}
trap cleanup EXIT

create_db() {
  psql "$DB" -X -q -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"${STEM}_$1\""
  CREATED="$CREATED ${STEM}_$1"
}

run() { # <name> <psql args...>
  local name="$1"; shift
  psql "$(url_for "${STEM}_$name")" -X -q -v ON_ERROR_STOP=1 "$@"
}

# The SQL check-migrations.sh scaffolds with: from its "Scaffolding" banner to
# the end of the heredoc that follows.
scaffold_sql() {
  awk '
    /^echo "==> Scaffolding Supabase-shaped prerequisites"/ { armed = 1; next }
    armed && !inside && /<<.SQL.$/ { inside = 1; next }
    inside && /^SQL$/ { exit }
    inside { print }
  ' scripts/check-migrations.sh
}
scaffold_sql > "$WORK/scaffold.sql"
if ! grep -q 'CREATE ROLE anon' "$WORK/scaffold.sql" || ! grep -q 'public.players' "$WORK/scaffold.sql"; then
  echo "Could not read the scaffold out of scripts/check-migrations.sh; this script reads its first heredoc." >&2
  exit 1
fi

apply_migrations() { # <name> <older|newer>
  local name="$1" which="$2" f version
  for f in supabase/migrations/*.sql; do
    version="$(basename "$f")"; version="${version%%_*}"
    if [ "$which" = older ] && [ "$version" -gt "$BASELINE" ]; then continue; fi
    if [ "$which" = newer ] && [ "$version" -le "$BASELINE" ]; then continue; fi
    if ! run "$name" --single-transaction -f "$f" >/dev/null 2>"$WORK/err"; then
      echo "    FAIL $(basename "$f") on the $name database" >&2
      cat "$WORK/err" >&2
      exit 1
    fi
  done
}

# One line per catalog fact, sorted, so two databases compare with diff.
# Extension-owned objects (pgcrypto's functions, which a scratch server puts in
# public and Supabase puts in `extensions`) are left out by membership, not by
# name. Both sides of a comparison go through the same normalisation.
digest() { # <name>
  run "$1" -At <<'SQL' | sed -E \
    -e 's/^(COL players\.[^ ]+ type=[^ ]+) notnull=(true|false)/\1 notnull=*/' \
    -e '/^COL players\.trophies /d' \
    -e '/^TRG auth\.users CREATE TRIGGER on_auth_user_created /d'
WITH ext AS (
  SELECT objid FROM pg_depend WHERE deptype = 'e'
)
SELECT l FROM (
  SELECT 'NSP '||n.nspname||' acl='||coalesce(n.nspacl::text,'')||' owner='||pg_get_userbyid(n.nspowner) AS l
    FROM pg_namespace n WHERE n.nspname IN ('public','auth','realtime')
  UNION ALL
  SELECT 'DEFACL '||coalesce(n.nspname,'*')||' '||d.defaclobjtype::text||' '||d.defaclacl::text||' role='||pg_get_userbyid(d.defaclrole)
    FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
  UNION ALL
  SELECT 'REL '||n.nspname||'.'||c.relname||' kind='||c.relkind::text||' rls='||c.relrowsecurity||' force='||c.relforcerowsecurity
         ||' owner='||pg_get_userbyid(c.relowner)||' acl='||coalesce(c.relacl::text,'')||' opts='||coalesce(c.reloptions::text,'')
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','S','f') AND c.oid NOT IN (SELECT objid FROM ext)
  UNION ALL
  SELECT 'COL '||c.relname||'.'||a.attname||' type='||format_type(a.atttypid,a.atttypmod)||' notnull='||a.attnotnull
         ||' def='||coalesce(pg_get_expr(d.adbin,d.adrelid),'')||' gen='||a.attgenerated::text||' ident='||a.attidentity::text
         ||' acl='||coalesce(a.attacl::text,'')
    FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
    WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f') AND a.attnum>0 AND NOT a.attisdropped
  UNION ALL
  SELECT 'CON '||conrelid::regclass||' '||conname||' '||pg_get_constraintdef(oid)
    FROM pg_constraint WHERE connamespace='public'::regnamespace
  UNION ALL
  SELECT 'IDX '||indexdef FROM pg_indexes WHERE schemaname='public'
  UNION ALL
  SELECT 'TRG '||n.nspname||'.'||c.relname||' '||pg_get_triggerdef(t.oid)
    FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname IN ('public','auth') AND NOT t.tgisinternal
  UNION ALL
  SELECT 'RULE '||schemaname||'.'||tablename||' '||rulename||' '||definition
    FROM pg_rules WHERE schemaname='public'
  UNION ALL
  SELECT 'POL '||schemaname||'.'||tablename||'.'||policyname||' '||cmd||' perm='||permissive||' roles='||roles::text
         ||' q='||coalesce(qual,'')||' wc='||coalesce(with_check,'')
    FROM pg_policies WHERE schemaname IN ('public','realtime')
  UNION ALL
  SELECT 'FN '||p.oid::regprocedure||' ret='||pg_get_function_result(p.oid)||' kind='||p.prokind::text||' sec='||p.prosecdef
         ||' cfg='||coalesce(p.proconfig::text,'')||' vol='||p.provolatile::text||' par='||p.proparallel::text||' leak='||p.proleakproof
         ||' strict='||p.proisstrict||' owner='||pg_get_userbyid(p.proowner)||' lang='||l.lanname
         ||' md5='||md5(p.prosrc)||' acl='||coalesce(p.proacl::text,'')
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_language l ON l.oid=p.prolang
    WHERE n.nspname='public' AND p.oid NOT IN (SELECT objid FROM ext)
  UNION ALL
  SELECT 'VIEW '||schemaname||'.'||viewname||' '||md5(definition) FROM pg_views WHERE schemaname='public'
  UNION ALL
  SELECT 'TYPE '||t.typname||' kind='||t.typtype::text||' labels='||coalesce((SELECT string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid=t.oid),'')
    FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
    WHERE n.nspname='public' AND t.typtype IN ('e','d')
  UNION ALL
  SELECT 'EXT '||extname FROM pg_extension WHERE extname NOT IN ('plpgsql','pgcrypto')
  UNION ALL
  SELECT 'PUB '||pubname||' '||schemaname||'.'||tablename FROM pg_publication_tables
  UNION ALL
  SELECT 'DESC '||d.classoid::regclass||' '||d.objsubid||' '||d.description
    FROM pg_description d WHERE d.classoid IN ('pg_class'::regclass,'pg_proc'::regclass)
      AND d.objoid IN (SELECT c.oid FROM pg_class c WHERE c.relnamespace='public'::regnamespace UNION SELECT p.oid FROM pg_proc p WHERE p.pronamespace='public'::regnamespace)
  UNION ALL
  -- The one statement-level seed bootstrap.sql carries (the feature flags the
  -- age door and the consent banner read). Rows, not just definitions: a flag
  -- flipped in the file would otherwise start a rebuilt project with the
  -- landing page or the banner off while every migrated project has them on.
  -- updated_at is left out, it differs from one run to the next.
  SELECT 'ROW feature_flags '||key||' enabled='||enabled::text||' desc='||description FROM public.feature_flags
) x
ORDER BY l;
SQL
}

same() { # <what> <file a> <file b>
  if ! diff -u "$2" "$3" > "$WORK/diff"; then
    echo "    DIFFERENT: $1" >&2
    echo "    (--- the first, +++ the second; one line per definition)" >&2
    head -n 60 "$WORK/diff" >&2
    exit 1
  fi
  echo "    ok   $1 ($(wc -l < "$2" | tr -d ' ') definitions)"
}

echo "==> Reference: the migrations through BASELINE $BASELINE"
create_db chain
run chain -f "$WORK/scaffold.sql" >/dev/null
apply_migrations chain older
digest chain > "$WORK/chain_baseline.txt"

echo "==> bootstrap.sql on an empty project"
create_db boot
run boot -f "$WORK/scaffold.sql" >/dev/null
# bootstrap.sql makes `players` itself, as it does on a project with nothing in
# it; the scaffold's stand-in (made so the chain can run) has to go first.
run boot -c 'DROP TABLE public.players' >/dev/null
if ! run boot -f supabase/bootstrap.sql >/dev/null 2>"$WORK/err"; then
  echo "    FAIL: supabase/bootstrap.sql did not apply to an empty project" >&2
  cat "$WORK/err" >&2
  exit 1
fi
digest boot > "$WORK/boot_once.txt"
if ! run boot -f supabase/bootstrap.sql >/dev/null 2>"$WORK/err"; then
  echo "    FAIL: supabase/bootstrap.sql did not apply a second time" >&2
  cat "$WORK/err" >&2
  exit 1
fi
digest boot > "$WORK/boot_twice.txt"
same "applying it twice changes nothing" "$WORK/boot_once.txt" "$WORK/boot_twice.txt"
same "it builds what the migrations through BASELINE build" "$WORK/chain_baseline.txt" "$WORK/boot_once.txt"

if ! ls supabase/migrations/*.sql | sed -E 's#.*/([0-9]{14})_.*#\1#' | awk -v b="$BASELINE" '$1 > b { found = 1 } END { exit !found }'; then
  echo "==> No migration after BASELINE: nothing to apply on top, and no later migration to refuse for."
  echo "bootstrap.sql matches the chain."
  exit 0
fi

echo "==> The migrations after BASELINE, on top of each"
apply_migrations chain newer
apply_migrations boot newer
digest chain > "$WORK/chain_full.txt"
digest boot > "$WORK/boot_full.txt"
same "bootstrap.sql then the later migrations equals the full chain" "$WORK/chain_full.txt" "$WORK/boot_full.txt"

echo "==> bootstrap.sql against a project that already has them"
if run boot -f supabase/bootstrap.sql >/dev/null 2>"$WORK/err"; then
  echo "    FAIL: supabase/bootstrap.sql ran over a project that holds a later migration" >&2
  exit 1
fi
if ! grep -q 'empty project' "$WORK/err"; then
  echo "    FAIL: it stopped, but not at its own guard:" >&2
  cat "$WORK/err" >&2
  exit 1
fi
digest boot > "$WORK/boot_refused.txt"
same "the refused run left every definition as it was" "$WORK/boot_full.txt" "$WORK/boot_refused.txt"

echo "bootstrap.sql matches the chain."
