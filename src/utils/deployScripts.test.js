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
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
if [ "$*" = "run build" ] && [ -n "$STUB_BUILD_FAILS" ]; then echo "build exploded" >&2; exit 1; fi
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
