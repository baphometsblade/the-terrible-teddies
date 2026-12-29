// @vitest-environment node
/**
 * The scripts that gate and ship a merge, run against stand-ins for the
 * network and the toolchain.
 *
 * Two of them reported success they had not earned, and a third handed a
 * production token to code that did not need it:
 *
 *   deploy-supabase.sh  curl prints 000 and exits non-zero when a request never
 *                       connects; `|| true` swallowed the exit and `[ 000 -ge 300 ]`
 *                       is false, so the migration counted as applied, the loop went
 *                       on to later files, the previous file's response was printed
 *                       as this one's answer, and the migrate job ended green.
 *   ci-local.sh         every step runs inside `if invoke_step`, where bash ignores
 *                       `set -e`, so a failed `npm run build` was followed by a
 *                       passing smoke run against whatever dist/ was lying about and
 *                       the step was recorded as passed.
 *   deploy-supabase.yml the access token sat in the workflow's own `env:`, in the
 *                       environment of the checkout and of an unpinned third-party
 *                       action.
 *
 * check-bootstrap.sh is the fourth: it needs a Postgres to do its work (that is
 * the migrations step's job), so what is held here is its own flow, against a
 * psql that only logs: where it reads the scaffold from, where it connects,
 * that it drops what it created however it ends, and how ci-local.sh calls it.
 *
 * Each script is copied into a scratch tree beside stand-ins for curl, npm,
 * npx, docker and psql that log what they were asked and answer from a script,
 * so no test touches a network, a registry, a container or a browser.
 *
 * The workflow's own trigger is the fifth, and the last block holds it. The
 * deployed functions bundle about thirty files out of src/ (the match engine,
 * the Pub Brawl views, the replay codec, the daily reward table), and a merge
 * that touched only those started no deploy: Vercel shipped the client, the
 * functions stayed on the old copy. That block needs no stand-ins. It reads the
 * workflow's push filter and the functions' source as they are, walks the
 * imports, and fails, naming each file, when the filter does not cover one.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const has = (command) => spawnSync(command, ['--version'], { stdio: 'ignore' }).status === 0;
const toolsPresent = process.platform !== 'win32' && has('bash') && has('jq');

const scratch = [];
afterEach(() => {
  while (scratch.length) rmSync(scratch.pop(), { recursive: true, force: true });
});

// A scratch repo root holding a copy of one script, a bin/ of stubs to put on
// PATH, and a state/ the stubs write to and read their instructions from.
function sandbox(script, files = {}) {
  const root = mkdtempSync(join(tmpdir(), 'tt-scripts-'));
  scratch.push(root);
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'bin'));
  mkdirSync(join(root, 'state'));
  copyFileSync(join(ROOT, 'scripts', script), join(root, 'scripts', script));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  const stub = (name, body) => {
    writeFileSync(join(root, 'bin', name), `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(join(root, 'bin', name), 0o755);
  };
  const run = (args, env = {}) => {
    const result = spawnSync('bash', [join(root, 'scripts', script), ...args], {
      cwd: root,
      encoding: 'utf8',
      timeout: 20000,
      env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, STATE: join(root, 'state'), ...env },
    });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  };
  const state = (name) => {
    const path = join(root, 'state', name);
    return existsSync(path) ? readFileSync(path, 'utf8') : '';
  };
  return { root, stub, run, state };
}

describe.skipIf(!toolsPresent)('deploy-supabase.sh against a Management API that does and does not answer', () => {
  // The stub answers the migration history with an empty list, and each POST
  // from the next line of state/plan: "<status> <body>". 000 is what curl
  // prints when nothing came back: it writes no body, says why on stderr and
  // exits 7.
  const migrations = {
    'supabase/migrations/20261212000001_probe_one.sql': 'SELECT 1;\n',
    'supabase/migrations/20261212000002_probe_two.sql': 'SELECT 2;\n',
    'supabase/migrations/20261212000003_probe_three.sql': 'SELECT 3;\n',
    // At or before BASELINE: never sent.
    'supabase/migrations/20240101000000_probe_old.sql': 'SELECT 0;\n',
  };
  // Written without a brace after a dollar sign, which a template literal
  // would read as its own.
  const CURL = String.raw`
out=""; method=GET; url=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift ;;
    -X) method="$2"; shift ;;
    -w|-H|-d) shift ;;
    -*) ;;
    *) url="$1" ;;
  esac
  shift
done
echo "$method $url" >> "$STATE/calls"
if [ "$method" = POST ]; then
  n=$(cat "$STATE/posts" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$STATE/posts"
  line=$(sed -n "$n"p "$STATE/plan")
else
  line="$STUB_GET"; [ -n "$line" ] || line='200 []'
fi
code=$(printf '%s' "$line" | cut -d' ' -f1)
body=$(printf '%s' "$line" | cut -d' ' -f2-)
if [ "$code" = 000 ]; then echo "curl: (7) Failed to connect to the stub" >&2; printf 000; exit 7; fi
printf '%s' "$body" > "$out"
printf '%s' "$code"
`;

  const deploy = (plan, { get } = {}) => {
    const box = sandbox('deploy-supabase.sh', { ...migrations, 'state/plan': plan.join('\n') + '\n' });
    box.stub('curl', CURL);
    const env = { SUPABASE_ACCESS_TOKEN: 'test-token-not-real', SUPABASE_PROJECT_REF: 'testref' };
    if (get) env.STUB_GET = get;
    return { ...box, result: box.run(['--no-functions'], env) };
  };

  it('applies every pending file past BASELINE, in order, and reports them', () => {
    const { result, state } = deploy(['200 {"ok":"one"}', '201 {"ok":"two"}', '200 {"ok":"three"}']);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Applied 3 migration(s).');
    expect(state('calls').trim().split('\n')).toEqual([
      expect.stringMatching(/^GET /),
      expect.stringMatching(/^POST /),
      expect.stringMatching(/^POST /),
      expect.stringMatching(/^POST /),
    ]);
    expect(result.stdout).not.toContain('probe_old');
  });

  it('stops at a file whose request never connected, and shows no stale answer for it', () => {
    const { result, state } = deploy(['200 {"ok":"first"}', '000 -', '200 {"ok":"third"}']);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/20261212000002_probe_two failed with HTTP 000/);
    expect(result.stdout).not.toMatch(/Applied \d+ migration/);
    // The first file's answer is printed once, for the first file, and not
    // again under the second.
    expect(result.stdout.match(/"ok":"first"/g)).toHaveLength(1);
    // The third file is never sent past the one that did not land.
    expect(state('calls').match(/^POST /gm)).toHaveLength(2);
  });

  it('stops on an error status, as before', () => {
    const { result, state } = deploy(['200 {"ok":"one"}', '500 {"message":"boom"}']);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/probe_two failed with HTTP 500/);
    expect(state('calls').match(/^POST /gm)).toHaveLength(2);
  });

  it('does not take a redirect or an informational status for an applied file', () => {
    const { result } = deploy(['302 {}']);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/probe_one failed with HTTP 302/);
  });

  it('refuses to start when the migration history cannot be read at all', () => {
    const { result, state } = deploy(['200 {}'], { get: '000 -' });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/GET .* failed with HTTP 000/);
    expect(state('calls').match(/^POST /gm)).toBeNull();
  });

  it('leaves no response or history file behind', () => {
    const { root } = deploy(['200 {"ok":"one"}', '000 -']);
    for (const name of ['resp.json', 'applied.json', 'applied.txt']) expect(existsSync(join(root, name))).toBe(false);
  });
});

describe.skipIf(!toolsPresent)('ci-local.sh records a step as passed only when every command in it did', () => {
  // npm, npx and docker log what they were asked and succeed, except where a
  // test tells one to fail. A step that goes on past a failed command shows as
  // the next command it ran.
  const NPM = String.raw`
echo "npm $*" >> "$STATE/calls"
case "$*" in
  "run build"*)
    if [ -n "$STUB_BUILD_FAILS" ]; then echo "build exploded" >&2; exit 1; fi
    mkdir -p dist/assets
    printf '%s' "$VITE_VERCEL_GIT_COMMIT_MESSAGE" > "$STATE/message"
    printf '%s' "$VITE_SENTRY_DSN" > "$STATE/dsn"
    : > dist/assets/index-Ab12.js
    if [ -n "$STUB_INLINES_ENV" ]; then
      printf 'const env = {"VITE_VERCEL_GIT_COMMIT_MESSAGE":"%s"};' "$VITE_VERCEL_GIT_COMMIT_MESSAGE" > dist/assets/index-Ab12.js
    fi ;;
esac
`;
  const NPX = String.raw`
echo "npx $*" >> "$STATE/calls"
case "$*" in
  *lhci*) if [ -n "$STUB_LHCI_FAILS" ]; then echo "budget missed" >&2; exit 1; fi ;;
esac
`;
  const DOCKER = String.raw`
echo "docker $*" >> "$STATE/calls"
case "$1" in
  run) if [ -n "$STUB_DOCKER_RUN_FAILS" ]; then echo "pull access denied" >&2; exit 125; fi; echo cid0123 ;;
  port) echo "0.0.0.0:55555" ;;
esac
`;
  // A stand-in for one of the two replay scripts: it logs the database it was
  // given and fails when the variable it is told to watch is set.
  const checkScript = (name, failsWhen) => `#!/usr/bin/env bash
echo "${name} $DATABASE_URL" >> "$STATE/calls"
if [ -n "$${failsWhen}" ]; then echo "${name} failed" >&2; exit 1; fi
`;

  const ci = (step, env = {}) => {
    const box = sandbox('ci-local.sh');
    mkdirSync(join(box.root, 'node_modules'));
    box.stub('npm', NPM);
    box.stub('npx', NPX);
    box.stub('curl', 'exit 0');
    return { ...box, result: box.run(['--step', step, '--no-install'], env) };
  };
  // DATABASE_URL is emptied so the step starts its own container, whatever
  // the machine running the test has exported.
  const migrations = (env = {}) => {
    const box = sandbox('ci-local.sh', {
      'scripts/check-migrations.sh': checkScript('check-migrations', 'STUB_MIGRATIONS_FAIL'),
      'scripts/check-bootstrap.sh': checkScript('check-bootstrap', 'STUB_BOOTSTRAP_FAIL'),
    });
    for (const name of ['check-migrations.sh', 'check-bootstrap.sh']) chmodSync(join(box.root, 'scripts', name), 0o755);
    box.stub('psql', 'exit 0');
    box.stub('docker', DOCKER);
    return { ...box, result: box.run(['--step', 'migrations', '--no-install'], { DATABASE_URL: '', ...env }) };
  };

  it('builds as Vercel does: the longest commit message it passes, and a crash reporter to talk to', () => {
    const { result, state } = ci('build');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('[pass] build');
    expect(state('message')).toMatch(/^[A-Za-z0-9+/]{2048}$/);
    expect(state('dsn')).toMatch(/^https:\/\/[0-9a-f]+@[\w.-]+\/\d+$/);
  });

  it('fails the build when a file it made carries the commit message, and names the file', () => {
    const { result } = ci('build', { STUB_INLINES_ENV: '1' });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('[fail] build');
    expect(result.stderr).toContain('dist/assets/index-Ab12.js');
  });

  it('fails the build step when the build itself does', () => {
    const { result } = ci('build', { STUB_BUILD_FAILS: '1' });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('[fail] build');
  });

  it('passes e2e-prod when the build and the smoke run both succeed', () => {
    const { result, state } = ci('e2e-prod');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('[pass] e2e-prod');
    expect(state('calls')).toMatch(/npx playwright test smoke\.spec\.js/);
  });

  it('fails e2e-prod when the build fails, and never runs the smoke spec on a stale dist', () => {
    const { result, state } = ci('e2e-prod', { STUB_BUILD_FAILS: '1' });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('[fail] e2e-prod');
    expect(result.stdout).not.toContain('[pass] e2e-prod');
    expect(state('calls')).not.toMatch(/playwright test/);
  });

  it('passes lighthouse when the build, the preview and the audit all succeed', () => {
    const { result, state } = ci('lighthouse');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('[pass] lighthouse');
    expect(state('calls')).toMatch(/npx --yes @lhci\/cli@0\.14\.0 autorun/);
  });

  it('fails lighthouse when the build fails, and never audits what is left in dist/', () => {
    const { result, state } = ci('lighthouse', { STUB_BUILD_FAILS: '1' });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('[fail] lighthouse');
    expect(state('calls')).not.toMatch(/lhci|vite preview/);
  });

  it('fails lighthouse when the audit does', () => {
    const { result } = ci('lighthouse', { STUB_LHCI_FAILS: '1' });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('[fail] lighthouse');
  });

  it('fails a step when node_modules is missing and may not be installed', () => {
    const box = sandbox('ci-local.sh');
    box.stub('npm', NPM);
    box.stub('npx', NPX);
    const result = box.run(['--step', 'lint', '--no-install']);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('[fail] lint');
    expect(result.stderr).toContain('node_modules is missing');
    expect(box.state('calls')).not.toMatch(/run lint/);
  });

  it('replays the migrations and then bootstrap.sql against the container it started', () => {
    const { result, state } = migrations();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('[pass] migrations');
    const url = 'postgres://postgres:postgres@127.0.0.1:55555/postgres';
    expect(state('calls').trim().split('\n').filter((line) => line.startsWith('check-'))).toEqual([
      `check-migrations ${url}`,
      `check-bootstrap ${url}`,
    ]);
  });

  it('uses the database it was given, and starts no container', () => {
    const { result, state } = migrations({ DATABASE_URL: 'postgres://u:p@db.example/scratch' });
    expect(result.status).toBe(0);
    expect(state('calls')).not.toMatch(/docker run/);
    expect(state('calls')).toMatch(/check-bootstrap postgres:\/\/u:p@db\.example\/scratch/);
  });

  it('fails migrations when bootstrap.sql no longer matches what they build', () => {
    const { result } = migrations({ STUB_BOOTSTRAP_FAIL: '1' });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('[fail] migrations');
  });

  it('does not look at bootstrap.sql once the migrations themselves fail', () => {
    const { result, state } = migrations({ STUB_MIGRATIONS_FAIL: '1' });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('[fail] migrations');
    expect(state('calls')).not.toMatch(/check-bootstrap/);
  });

  it('fails migrations when the container never started, and checks nothing against no database', () => {
    const { result, state } = migrations({ STUB_DOCKER_RUN_FAILS: '1' });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('[fail] migrations');
    expect(state('calls')).not.toMatch(/check-migrations/);
  });
});

describe.skipIf(!toolsPresent)('check-bootstrap.sh around a Postgres that is not there', () => {
  // psql logs what it was asked, prints a name for current_database(), keeps a
  // copy of the scaffold it is handed, fails on the file a test names, and
  // refuses bootstrap.sql on a boot database once a later migration has been
  // put on it, as the file's own guard does. What is under test is the
  // script's own flow (what it reads, where it connects, what it cleans up),
  // not Postgres: the real run is `scripts/ci-local.sh --step migrations`.
  const PSQL = String.raw`
echo "psql $*" >> "$STATE/calls"
case "$*" in
  *_boot*"-f supabase/bootstrap.sql"*)
    if grep -q '_boot.*probe_new' "$STATE/calls"; then
      echo "ERROR: bootstrap.sql is for an empty project, or one built only from it." >&2
      exit 3
    fi ;;
esac
for arg in "$@"; do
  case "$arg" in
    *current_database*) echo scratch; exit 0 ;;
    */scaffold.sql) cp "$arg" "$STATE/scaffold.sql" ;;
  esac
  if [ -n "$STUB_PSQL_FAILS_ON" ] && [ "$(basename "$arg")" = "$STUB_PSQL_FAILS_ON" ]; then
    echo "psql: stub failure" >&2
    exit 3
  fi
done
`;
  const GIVEN = 'postgres://u:p@db.example:5432/base?sslmode=disable';
  const OLD = 'supabase/migrations/20260101000000_probe_old.sql';
  const NEW = 'supabase/migrations/20261212000001_probe_new.sql';
  const real = (name) => readFileSync(join(ROOT, 'scripts', name), 'utf8');

  const bootstrap = ({ migrations = [OLD, NEW], files = {}, env = {} } = {}) => {
    const box = sandbox('check-bootstrap.sh', {
      'scripts/check-migrations.sh': real('check-migrations.sh'),
      'scripts/deploy-supabase.sh': real('deploy-supabase.sh'),
      'supabase/bootstrap.sql': 'SELECT 1;\n',
      ...Object.fromEntries(migrations.map((path) => [path, 'SELECT 1;\n'])),
      ...files,
    });
    box.stub('psql', PSQL);
    const calls = () => box.state('calls').trim().split('\n').filter(Boolean);
    return { ...box, calls, result: box.run([], { DATABASE_URL: GIVEN, ...env }) };
  };

  it('does its work on two databases beside the one it was given, and uses that one only to make and drop them', () => {
    const { result, calls } = bootstrap();
    expect(result.status).toBe(0);
    const toGiven = calls().filter((line) => line.startsWith(`psql ${GIVEN} `));
    const toScratch = calls().filter((line) => !line.startsWith(`psql ${GIVEN} `));
    for (const line of toGiven) expect(line).toMatch(/ -c (SELECT current_database|CREATE DATABASE|DROP DATABASE)/);
    expect(toScratch.length).toBeGreaterThan(8);
    for (const line of toScratch) {
      expect(line).toMatch(/^psql postgres:\/\/u:p@db\.example:5432\/scratch_bs_\d+_(chain|boot)\?sslmode=disable /);
    }
  });

  it('drops both databases when it is done', () => {
    const { result, calls } = bootstrap();
    expect(result.status).toBe(0);
    for (const which of ['chain', 'boot']) {
      expect(calls().filter((line) => /DROP DATABASE IF EXISTS "scratch_bs_\d+_/.test(line) && line.includes(`_${which}"`))).toHaveLength(1);
    }
  });

  it('drops them when a check fails part-way', () => {
    const { result, calls } = bootstrap({ env: { STUB_PSQL_FAILS_ON: 'bootstrap.sql' } });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('did not apply to an empty project');
    expect(calls().filter((line) => line.includes('DROP DATABASE IF EXISTS'))).toHaveLength(2);
  });

  it('builds the reference from the migrations through BASELINE and puts the later ones on both', () => {
    const { calls } = bootstrap();
    const applied = (path) => calls().filter((line) => line.includes('--single-transaction') && line.endsWith(path));
    expect(applied(OLD)).toHaveLength(1);
    expect(applied(OLD)[0]).toMatch(/_chain\?/);
    expect(applied(NEW)).toHaveLength(2);
  });

  it('reads the scaffold out of check-migrations.sh as it stands', () => {
    const { result, state } = bootstrap();
    expect(result.status).toBe(0);
    const scaffold = state('scaffold.sql');
    for (const part of ['CREATE ROLE anon', 'CREATE SCHEMA IF NOT EXISTS auth', 'realtime.messages', 'public.players']) {
      expect(scaffold, `the scaffold has lost ${part}`).toContain(part);
    }
    expect(scaffold).not.toContain('Scaffolding Supabase-shaped');
  });

  it('stops before creating anything when check-migrations.sh has no scaffold to read', () => {
    const { result, calls } = bootstrap({ files: { 'scripts/check-migrations.sh': '#!/usr/bin/env bash\necho nothing to see\n' } });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Could not read the scaffold');
    expect(calls().filter((line) => line.includes('CREATE DATABASE'))).toEqual([]);
  });

  it('stops after the first two checks when nothing is later than BASELINE', () => {
    const { result, calls } = bootstrap({ migrations: [OLD] });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('No migration after BASELINE');
    expect(calls().filter((line) => line.endsWith(NEW))).toEqual([]);
  });

  it('reads BASELINE from the deploy script, so there is one place to move it', () => {
    const { result } = bootstrap({
      files: { 'scripts/deploy-supabase.sh': real('deploy-supabase.sh').replace(/^BASELINE="\d{14}"/m, 'BASELINE="20270101000000"') },
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('through BASELINE 20270101000000');
    // Both probe migrations are now at or before it: nothing is left to apply on top.
    expect(result.stdout).toContain('No migration after BASELINE');
  });
});

describe('deploy-supabase.yml hands the production token to the deploy steps and nothing else', () => {
  const workflow = readFileSync(join(ROOT, '.github', 'workflows', 'deploy-supabase.yml'), 'utf8');
  const lines = workflow.split('\n');

  // The text between a top-level key and the next one.
  const topLevel = (key) => {
    const start = lines.findIndex((line) => line.startsWith(`${key}:`));
    if (start === -1) return null;
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((line) => /^\S/.test(line));
    return (end === -1 ? rest : rest.slice(0, end)).join('\n');
  };
  // Every `- ` list item at step depth: its own lines to the next item.
  const steps = () => {
    const found = [];
    let current = null;
    for (const line of lines) {
      if (/^ {6}- /.test(line)) {
        current = [line];
        found.push(current);
      } else if (current && (/^ {7,}\S/.test(line) || line.trim() === '')) {
        current.push(line);
      } else {
        current = null;
      }
    }
    return found.map((step) => step.join('\n'));
  };

  it('has no workflow-level environment', () => {
    expect(topLevel('env'), 'a workflow-level env: reaches every step of every job').toBeNull();
    expect(workflow).not.toMatch(/^ {4}env:/m);
  });

  it('gives the token and project to the two steps that run the deploy script, and to no other', () => {
    const withToken = steps().filter((step) => step.includes('SUPABASE_ACCESS_TOKEN'));
    expect(withToken).toHaveLength(2);
    for (const step of withToken) {
      expect(step).toContain('scripts/deploy-supabase.sh');
      expect(step).toContain('SUPABASE_PROJECT_REF');
      expect(step, 'the token must not reach an action').not.toMatch(/^\s*- uses:|^\s+uses:/m);
    }
    const thirdParty = steps().filter((step) => /uses:\s*(?!actions\/)/.test(step));
    expect(thirdParty.length).toBeGreaterThan(0);
    for (const step of thirdParty) expect(step).not.toMatch(/secrets\./);
  });
});

// The push filter, held against what the deployed functions bundle.
//
// The functions import code from src/: the match engine and the card tables it
// deals from, the Pub Brawl views and lines, the replay codec, the daily reward
// table, the login streak. Vercel ships the client the moment a merge lands;
// the functions ship only when deploy-supabase.yml runs, and it ran only for a
// change under supabase/. A merge that touched src/ alone (a retuned reward
// table, an engine fix) left the deployed functions on the old copy: an engine
// that disagrees with the client's is a PvP desync, and the ownership bound,
// which is computed from the reward table, goes stale with the table. So the
// filter has to name those files, and these tests hold it to the imports.

const FUNCTIONS_DIR = join('supabase', 'functions');
const CODE_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
// A test imports the code it tests and is not bundled, so the walk does not
// start from one: it would ask the filter for every helper a test happens to
// pull in.
const TEST_FILE = /[._](?:test|spec)\.[cm]?[jt]sx?$/;

// The specifiers a source file names: import ... from, export ... from, a bare
// import 'x', and import('x') with a literal. A regex, not a parser, and built
// to over-approximate: this is a net for the files that must not be missed, so
// an import written inside a block comment or a string is followed too (a file
// it names costs the filter one line; a file missed leaves a function stale),
// and so is a type-only import, which a bundler erases. Whole-line comments
// are dropped first, because a commented-out import is the likeliest false
// alarm and no line of code starts with // or *. Checked, when it was written,
// against esbuild's own import records for every code file in the repo: they
// agree apart from those type-only imports.
const SPECIFIER_FORMS = [
  // import a from 'x'    import { a, b as c } from 'x'    import * as a from 'x'
  // import type { A } from 'x'    export { a } from 'x'    export * from 'x'
  // What stands between the keyword and `from` may run over lines and hold
  // comments, but never a quote, a parenthesis or a semicolon: that is another
  // statement already. The lookbehind keeps obj.import(...) out.
  // A comment in the gap is matched one way only (a line comment to the end of
  // its line, a block comment to its first */), because the loop is lazy and
  // retries: with comments that could end anywhere, six trailing comments in
  // the gap of a commented `export default {` object took two seconds, and
  // fourteen would not have finished.
  /(?<![.$\w])(?:import|export)\b(?:[^'"`;()/]|\/\/[^\n]*(?=\n|$)|\/\*(?:[^*]|\*(?!\/))*\*\/)*?\bfrom\s*(['"])([^'"\n]+)\1/g,
  // import 'x'
  /(?<![.$\w])import\s*(['"])([^'"\n]+)\1/g,
  // import('x')
  /(?<![.$\w])import\s*\(\s*(['"`])([^'"`\n]+)\1/g,
];

function importSpecifiers(source) {
  const code = source.replace(/^[ \t]*(?:\/\/|\*).*$/gm, '');
  const found = SPECIFIER_FORMS.flatMap((form) => Array.from(code.matchAll(form), (match) => match[2]));
  return [...new Set(found)];
}

// Every code file under a directory.
const codeFilesUnder = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : codeFilesUnder(path);
    return CODE_FILE.test(entry.name) ? [path] : [];
  });

// Every file the deployed functions bundle, as sorted repo-relative paths: each
// non-test code file under supabase/functions, and whatever those import by a
// relative path, transitively. A bare name and a node:, npm:, jsr: or https:
// specifier name a package, not a file of ours; a path above the repo, or one
// that names nothing on disk, is not bundled from here. Static imports only: a
// file read at run time (new URL(x, import.meta.url)) would go unseen, and so
// would an import map that aliased a bare name to a file, of which
// supabase/functions has none.
function bundledFiles(root) {
  const reached = new Set();
  const visit = (file) => {
    if (reached.has(file)) return;
    reached.add(file);
    if (!CODE_FILE.test(file)) return;
    for (const specifier of importSpecifiers(readFileSync(file, 'utf8'))) {
      if (!/^\.\.?\//.test(specifier)) continue;
      const target = resolve(dirname(file), specifier);
      if (/^\.\.(?:[\\/]|$)/.test(relative(root, target))) continue;
      if (existsSync(target) && statSync(target).isFile()) visit(target);
    }
  };
  for (const file of codeFilesUnder(join(root, FUNCTIONS_DIR))) if (!TEST_FILE.test(file)) visit(file);
  return [...reached].map((file) => relative(root, file).split(sep).join('/')).sort();
}

// The list under on.push.paths, read from the workflow's own text without a
// YAML library: this file's block style (a key, its children one level in, a
// list of plain, 'single' or "double" quoted entries, # comments) and nothing
// else. Anything it does not recognise throws, so rewriting the workflow in
// another style breaks this test loudly instead of the guard reading too little.
function readPushPaths(yaml) {
  const live = yaml.split(/\r?\n/).filter((line) => line.trim() !== '' && !line.trimStart().startsWith('#'));
  const depth = (line) => line.length - line.trimStart().length;
  // The lines nested under `key:`, which must be one of the block's own children.
  const under = (block, key) => {
    if (!block?.length) return null;
    const own = depth(block[0]);
    const at = block.findIndex((line) => depth(line) === own && new RegExp(`^${key}:\\s*(?:#.*)?$`).test(line.trim()));
    if (at === -1) return null;
    const nested = [];
    for (const line of block.slice(at + 1)) {
      if (depth(line) <= own) break;
      nested.push(line);
    }
    return nested;
  };
  const list = under(under(under(live, 'on'), 'push'), 'paths');
  if (!list?.length) throw new Error('on.push.paths is not a block list in this workflow');
  const entry = /^-\s+(?:"([^"]*)"|'([^']*)'|([^\s"'#][^#]*?))(?:\s+#.*)?$/;
  return list.map((line) => {
    const match = entry.exec(line.trim());
    if (!match || depth(line) !== depth(list[0])) throw new Error(`cannot read this entry of on.push.paths: ${line.trim()}`);
    return match[1] ?? match[2] ?? match[3];
  });
}

// GitHub's path filter, as far as the workflow uses it:
//   *    any run of characters except "/"
//   **   any run of characters, "/" included; "**/" may also match nothing, so
//        docs/**/x.md matches docs/x.md
//   !    leading: a match takes the path out again, and a later pattern can put
//        it back, since the patterns are read in order
// Everything else is literal, "." included, and a pattern must match the whole
// path. GitHub also gives ? + [ ] regex-like meanings, which are not modelled
// here, so a pattern holding one throws rather than being matched wrongly.
function globToRegExp(glob) {
  if (/[?+[\]]/.test(glob)) throw new Error(`"${glob}" uses ? + [ or ], which this test does not model: list the files instead`);
  let source = '';
  for (let at = 0; at < glob.length; at += 1) {
    if (glob.startsWith('**/', at)) {
      source += '(?:.*/)?';
      at += 2;
    } else if (glob.startsWith('**', at)) {
      source += '.*';
      at += 1;
    } else if (glob[at] === '*') {
      source += '[^/]*';
    } else {
      source += glob[at].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${source}$`);
}

const pathFilterMatches = (patterns, path) =>
  patterns.reduce((matched, pattern) => {
    const negated = pattern.startsWith('!');
    return globToRegExp(negated ? pattern.slice(1) : pattern).test(path) ? !negated : matched;
  }, false);

const uncovered = (patterns, files) => files.filter((file) => !pathFilterMatches(patterns, file));

// A scratch repo under <tmp>/repo, from { path: text }. A key that climbs out
// with ../ lands beside it in <tmp>, which goes with it.
function tree(files) {
  const outer = mkdtempSync(join(tmpdir(), 'tt-bundle-'));
  scratch.push(outer);
  const root = join(outer, 'repo');
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

describe('deploy-supabase.yml starts the deploy when a file the functions bundle changes', () => {
  const workflow = () => readFileSync(join(ROOT, '.github', 'workflows', 'deploy-supabase.yml'), 'utf8');

  it('names, in its push filter, every file the deployed functions bundle', () => {
    const bundled = bundledFiles(ROOT);
    // A walk that saw nothing would pass for the wrong reason.
    expect(bundled, 'the walk no longer reaches the match engine from the functions').toContain('src/lib/combat/engine.js');
    const missing = uncovered(readPushPaths(workflow()), bundled);
    expect(
      missing,
      `${missing.length} file(s) the edge functions bundle would not start .github/workflows/deploy-supabase.yml ` +
        'when they change, so a merge touching only them leaves the deployed functions on the old copy. ' +
        `Add to on.push.paths:\n${missing.map((file) => `      - "${file}"`).join('\n')}`,
    ).toEqual([]);
  });

  it('leaves the interface out, so a change to a screen redeploys nothing', () => {
    const filter = readPushPaths(workflow());
    // The engine imports turn.js, so that one is listed; the board's component
    // beside it never is, and no catch-all stands in for the list.
    for (const file of ['src/App.jsx', 'src/main.jsx', 'src/index.css', 'src/components/Shop.jsx', 'src/components/GameBoard/GameBoard.jsx']) {
      expect(pathFilterMatches(filter, file), `${file} would start a production deploy`).toBe(false);
    }
  });

  it('fails, naming the file, when the entry covering one is taken out', () => {
    const filter = readPushPaths(workflow());
    const bundled = bundledFiles(ROOT);
    const engine = 'src/lib/combat/engine.js';
    const covering = filter.filter((pattern) => pathFilterMatches([pattern], engine));
    expect(covering.length, 'nothing in the filter covers the match engine').toBeGreaterThan(0);
    expect(uncovered(filter, bundled)).not.toContain(engine);
    expect(uncovered(filter.filter((pattern) => !covering.includes(pattern)), bundled)).toContain(engine);
  });

  it('fails, naming the file, when a copy of the functions gains an import of a src file the filter lacks', () => {
    const real = bundledFiles(ROOT);
    const copy = Object.fromEntries(real.map((file) => [file, readFileSync(join(ROOT, file), 'utf8')]));
    const root = tree({
      ...copy,
      // One new import straight from a function, and one in the engine, further
      // down the chain.
      'supabase/functions/replay/index.ts': `${copy['supabase/functions/replay/index.ts']}\nimport { fresh } from "../../../src/lib/freshTable.js";\n`,
      'src/lib/freshTable.js': 'export const fresh = 1;\n',
      'src/lib/combat/engine.js': `${copy['src/lib/combat/engine.js']}\nimport './newRule.js';\n`,
      'src/lib/combat/newRule.js': 'export const rule = 1;\n',
    });
    const added = ['src/lib/combat/newRule.js', 'src/lib/freshTable.js'];
    const walked = bundledFiles(root);
    // The copy is walked as the real tree is, wherever it sits, and gains
    // exactly the two files it was given...
    expect(walked).toEqual([...real, ...added].sort());
    // ...and a filter that names only the functions' own directory fails to
    // cover both. The filter is made here, not read from the workflow, so this
    // proves what the walk finds and does not pin the shape of the real list
    // (exact files today; a directory glob would be as good).
    expect(uncovered(['supabase/functions/**'], walked).filter((file) => added.includes(file))).toEqual(added);
  });

  // bundledFiles follows relative specifiers only. An import map that aliased a
  // bare name to a file, or a static_files entry in a function's config, would
  // have the functions bundle src files the walk cannot reach, and the guard
  // above would stay green. None exists today; this fails the day one does, so
  // the claim in bundledFiles' comment is a test and not only a sentence.
  it('has no import map or static files, which the walk would not see', () => {
    const isMap = (name) => /^(?:deno\.jsonc?|import_map[^/]*\.json)$/i.test(name);
    const under = (dir) =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : under(path);
        return isMap(entry.name) ? [relative(ROOT, path).split(sep).join('/')] : [];
      });
    const config = readFileSync(join(ROOT, 'supabase', 'config.toml'), 'utf8');
    const found = [
      ...under(join(ROOT, FUNCTIONS_DIR)),
      ...(/^\s*(?:import_map|static_files)\s*=/m.test(config) ? ['supabase/config.toml (import_map or static_files)'] : []),
    ];
    expect(
      found,
      'the functions would bundle files through an import map or static files, which bundledFiles does not read: ' +
        'teach it to read them, and add what they reach to on.push.paths, before removing this assertion',
    ).toEqual([]);
  });

  describe('the walk', () => {
    it('follows relative imports through shared and src modules, and stops at what is not bundled', () => {
      const root = tree({
        'supabase/functions/_shared/pvp.ts': [
          'import { go } from "../../../src/lib/engine.js";',
          'import { serve } from "https://deno.land/std@0.168.0/http/server.ts";',
          'import webpush from "npm:web-push@3.6.7";',
          'import type { Claims } from "jsr:@panva/jose@6.2.17";',
          'import { hooks } from "node:async_hooks";',
          'import { left } from "left-pad";',
          '',
        ].join('\n'),
        'supabase/functions/demo/index.ts': [
          'import "../_shared/pvp.ts";',
          'export * from "./local.js";',
          'const lazy = () => import("../../../src/lib/lazy.js");',
          'import "../../../../outside.js";',
          'import "./missing.js";',
          '',
        ].join('\n'),
        'supabase/functions/demo/local.js': 'import data from "./table.json";\nexport const local = data;\n',
        // Reached, and so asked of the filter, but a data file is not read for
        // imports, even when it holds text that looks like one.
        'supabase/functions/demo/table.json': '{ "note": "import \'../../../src/lib/never.js\'" }',
        // Neither is shipped, and neither is somewhere to start from.
        'supabase/functions/demo/local.test.js': 'import "../../../src/lib/only-a-test-needs-this.js";\n',
        'supabase/functions/demo/index_test.ts': 'import "../../../src/lib/only-a-deno-test-needs-this.js";\n',
        // A cycle, and a file imported twice.
        'src/lib/engine.js': 'import { rng } from "./rng.js";\nimport "./rng.js";\nexport const go = rng;\n',
        'src/lib/rng.js': 'import { go } from "./engine.js";\nexport const rng = 1;\nexport const back = go;\n',
        'src/lib/lazy.js': 'export const lazy = 1;\n',
        'src/lib/never.js': 'export const never = 1;\n',
        'src/lib/only-a-test-needs-this.js': 'export const a = 1;\n',
        'src/lib/only-a-deno-test-needs-this.js': 'export const b = 1;\n',
        '../outside.js': 'export const outside = 1;\n',
      });
      expect(bundledFiles(root)).toEqual([
        'src/lib/engine.js',
        'src/lib/lazy.js',
        'src/lib/rng.js',
        'supabase/functions/_shared/pvp.ts',
        'supabase/functions/demo/index.ts',
        'supabase/functions/demo/local.js',
        'supabase/functions/demo/table.json',
      ]);
    });

    it('reads the specifier out of every form of import and re-export', () => {
      const source = [
        "import a from './default.js';",
        'import { b, c as d } from "./named.js";',
        "import * as e from './namespace.js';",
        "import f, { g } from './mixed.js';",
        "import type { H } from './type.ts';",
        'import {',
        "  i, // the 'i' (see \"docs\")",
        '  j, /* and the j */',
        '} from',
        "  './multi-line.js';",
        "import './side-effect.js';",
        "export { k } from './reexport.js';",
        "export * from './star.js';",
        "export * as l from './star-as.js';",
        "const m = await import('./dynamic.js');",
        "import data from './data.json' with { type: 'json' };",
        "import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';",
        'import { n } from "../../../src/lib/up.js"',
        'export const after = 1',
      ].join('\n');
      expect(importSpecifiers(source).sort()).toEqual(
        [
          './default.js',
          './named.js',
          './namespace.js',
          './mixed.js',
          './type.ts',
          './multi-line.js',
          './side-effect.js',
          './reexport.js',
          './star.js',
          './star-as.js',
          './dynamic.js',
          './data.json',
          'https://deno.land/std@0.168.0/http/server.ts',
          '../../../src/lib/up.js',
        ].sort(),
      );
    });

    it('does not take a commented-out line, a method call or a stray `from` for an import', () => {
      const source = [
        "// import { a } from './commented-out.js';",
        '/**',
        " * import { b } from './in-a-doc-comment.js';",
        ' */',
        "obj.import('./a-method.js');",
        "const note = 'from \"./not-an-import.js\"';",
        "export default { from: './a-value.js', import: './another-value.js' };",
        'export function f(from) { return from; }',
        // A regex literal holding both kinds of quote and a backtick, the shape
        // that throws a quote-tracking reader out of step. This one keeps no
        // state to lose, and the import after it is read.
        "const header = /^[!#$%&'*+.^_`|~0-9a-z-]+$/;",
        "const real = () => import('./after-the-regex.js');",
      ].join('\n');
      expect(importSpecifiers(source)).toEqual(['./after-the-regex.js']);
    });

    it('reads a gap full of trailing comments in linear time', () => {
      const lines = ['export default {'];
      for (let i = 0; i < 40; i += 1) lines.push(`  key${i}: ${i}, // ${'note '.repeat(6)}`);
      lines.push('};', "import './after.js';");
      // A runaway pattern would hang the whole run; under a timeout it fails.
      const scan = () => runInNewContext('importSpecifiers(source)', { importSpecifiers, source: lines.join('\n') }, { timeout: 2000 });
      expect(scan()).toEqual(['./after.js']);
    });

    it('follows an import written inside a block comment or a string, on purpose', () => {
      const source = ['/* import "./in-a-block-comment.js"; */', "const code = \"import x from './in-a-string.js'\";"].join('\n');
      expect(importSpecifiers(source).sort()).toEqual(['./in-a-block-comment.js', './in-a-string.js']);
    });
  });

  describe('the filter reader', () => {
    const workflowText = [
      '# a comment before anything',
      'name: Demo',
      '',
      'on:',
      '  push:',
      '    branches: [ "main" ]',
      '    paths:',
      '      - "double/**"       # a trailing comment',
      "      - 'single/*.js'",
      '      - plain/file.js',
      '      # a comment between entries',
      '',
      '      - "!double/skip.js"',
      '    paths-ignore:',
      '      - "not/this"',
      '  workflow_dispatch:',
      'jobs:',
      '  paths:',
      '    - "nor/this"',
      '',
    ].join('\n');

    it('reads the entries under on.push.paths and nothing near them', () => {
      const expected = ['double/**', 'single/*.js', 'plain/file.js', '!double/skip.js'];
      expect(readPushPaths(workflowText)).toEqual(expected);
      expect(readPushPaths(workflowText.replace(/\n/g, '\r\n'))).toEqual(expected);
    });

    it('throws on a workflow it cannot read, rather than reading too little', () => {
      const without = workflowText.replace('    paths:\n', '    pathz:\n');
      expect(() => readPushPaths(without)).toThrow(/on\.push\.paths is not a block list/);
      const flow = workflowText.replace('    paths:\n', '    paths: [ "a", "b" ]\n');
      expect(() => readPushPaths(flow)).toThrow(/on\.push\.paths is not a block list/);
      const trailing = workflowText.replace("      - 'single/*.js'", "      - 'single/*.js' extra");
      expect(() => readPushPaths(trailing)).toThrow(/cannot read this entry of on\.push\.paths: - 'single\/\*\.js' extra/);
      const nested = workflowText.replace('      - plain/file.js', '      - plain/file.js\n          continued: here');
      expect(() => readPushPaths(nested)).toThrow(/cannot read this entry of on\.push\.paths: continued: here/);
    });
  });

  describe('the glob reader', () => {
    it('matches a path the way the workflow filter does', () => {
      const matches = (pattern, path) => pathFilterMatches([pattern], path);
      // * stays inside a directory; ** does not.
      expect(matches('src/*.js', 'src/a.js')).toBe(true);
      expect(matches('src/*.js', 'src/lib/a.js')).toBe(false);
      expect(matches('src/**', 'src/lib/deep/a.js')).toBe(true);
      expect(matches('**.js', 'src/js/app.js')).toBe(true);
      // **/ may stand for no directory at all.
      expect(matches('src/**/a.js', 'src/a.js')).toBe(true);
      expect(matches('src/**/a.js', 'src/x/y/a.js')).toBe(true);
      expect(matches('**/a.js', 'a.js')).toBe(true);
      // A plain path is the whole path, a dot is a dot, and the case counts.
      expect(matches('src/lib/a.js', 'src/lib/a.js')).toBe(true);
      expect(matches('src/lib/a.js', 'src/lib/aXjs')).toBe(false);
      expect(matches('src/lib/a.js', 'src/lib/a.jsx')).toBe(false);
      expect(matches('src/lib/a.js', 'x/src/lib/a.js')).toBe(false);
      expect(matches('src/lib/a.js', 'src/lib/A.js')).toBe(false);
    });

    it('reads a leading ! as taking the path out, and a later pattern as putting it back', () => {
      const filter = ['src/**', '!src/**/*.test.js'];
      expect(pathFilterMatches(filter, 'src/lib/a.js')).toBe(true);
      expect(pathFilterMatches(filter, 'src/lib/a.test.js')).toBe(false);
      expect(pathFilterMatches([...filter, 'src/lib/a.test.js'], 'src/lib/a.test.js')).toBe(true);
      expect(pathFilterMatches(['!src/**/*.test.js', 'src/**'], 'src/lib/a.test.js')).toBe(true);
      expect(pathFilterMatches(filter, 'docs/a.md')).toBe(false);
    });

    it('throws on the characters it does not model', () => {
      for (const pattern of ['src/lib/[ab].js', 'src/lib/a?.js', 'src/lib/a+.js']) {
        expect(() => pathFilterMatches([pattern], 'src/lib/a.js'), pattern).toThrow(/does not model/);
      }
    });
  });
});
