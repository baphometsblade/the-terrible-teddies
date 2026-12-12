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
 * Each script is copied into a scratch tree beside stubs for curl, npm and npx
 * that log what they were asked and answer from a script, so no test touches a
 * network, a registry or a browser.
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
  const CHECK_MIGRATIONS = '#!/usr/bin/env bash\necho "check-migrations $DATABASE_URL" >> "$STATE/calls"\n';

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
    const box = sandbox('ci-local.sh', { 'scripts/check-migrations.sh': CHECK_MIGRATIONS });
    chmodSync(join(box.root, 'scripts', 'check-migrations.sh'), 0o755);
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

  it('replays the migrations against the container it started', () => {
    const { result, state } = migrations();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('[pass] migrations');
    expect(state('calls')).toMatch(/check-migrations postgres:\/\/postgres:postgres@127\.0\.0\.1:55555\/postgres/);
  });

  it('fails migrations when the container never started, and checks nothing against no database', () => {
    const { result, state } = migrations({ STUB_DOCKER_RUN_FAILS: '1' });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('[fail] migrations');
    expect(state('calls')).not.toMatch(/check-migrations/);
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
