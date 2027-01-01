// scripts/deploy-supabase.sh runs on every push to main that touches
// supabase/, so before the new site and functions are live. A migration that
// has to wait for them says `-- HOLD:`, and the script must leave it alone.
// @vitest-environment node
import { spawnSync } from 'child_process';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { delimiter, join, resolve } from 'path';

const MIGRATIONS = resolve(process.cwd(), 'supabase/migrations');
const BASELINE = '20261107160000';
const isHeld = (file) => /^-- HOLD:/m.test(readFileSync(join(MIGRATIONS, file), 'utf8'));
const pending = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql') && f.slice(0, 14) > BASELINE);
const held = pending.filter(isHeld);

const has = (cmd) => spawnSync(cmd, ['--version']).status === 0;

describe('migrations that wait', () => {
  it('holds the pack rows of the legacy wave', () => {
    expect(held).toContain('20261222140100_legacy_wave_pack_catalog.sql');
    expect(held).toContain('20270101151000_old_client_reward_hold.sql');
  });
});

// The script itself needs both, and says so when one is missing.
describe.skipIf(!has('bash') || !has('jq'))('deploy-supabase.sh --dry-run', () => {
  let bin;

  beforeAll(() => {
    // Stands in for the project: no migration recorded yet, and no network.
    bin = mkdtempSync(join(tmpdir(), 'fake-curl-'));
    writeFileSync(join(bin, 'curl'), '#!/bin/sh\necho "[]" > applied.json\nprintf 200\n');
    chmodSync(join(bin, 'curl'), 0o755);
  });
  afterAll(() => rmSync(bin, { recursive: true, force: true }));

  const dryRun = (...args) => {
    const run = spawnSync('bash', ['scripts/deploy-supabase.sh', '--dry-run', '--no-functions', ...args], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, SUPABASE_ACCESS_TOKEN: 'none' },
    });
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
    return run.stdout.split('\n');
  };
  const named = (lines, verb) => lines
    .filter((line) => line.startsWith(`${verb} `))
    .map((line) => `${line.slice(verb.length + 1).split(' ')[0]}.sql`);

  it('would apply everything but the held files, and names those', () => {
    const lines = dryRun();
    expect(named(lines, 'hold')).toEqual(held);
    expect(named(lines, 'would apply')).toEqual(pending.filter((f) => !held.includes(f)));
  });

  it('applies them too when asked', () => {
    const lines = dryRun('--include-held');
    expect(named(lines, 'hold')).toEqual([]);
    expect(named(lines, 'would apply')).toEqual(pending);
  });
});
