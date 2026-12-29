// @vitest-environment node
/**
 * The tracked .env holds the browser's public keys and nothing else.
 *
 * Vite inlines every VITE_ variable into the bundle, so a file of them is
 * public by construction, and this repo tracks one on purpose: a fresh clone
 * builds, and CI needs no secret. That convention is all that stands between a
 * developer pasting a real credential into .env and its being published. It
 * failed once: a retired project's service-role key and provider API keys sit
 * in this file's history, and nothing in CI said so when they went in.
 * Rotating them is the owner's job; keeping the next one out is this file's.
 *
 * Three rules, over every tracked env file (.env, .env.example, any other):
 *   1. .env holds exactly the keys in PUBLIC_KEYS, each in the shape of the
 *      public key it is: adding a key means adding its shape here, on purpose.
 *   2. No line of any tracked env file, comments included, has the shape of a
 *      credential: a JWT that is not an anon key, or a provider key, a signing
 *      secret or a private key with its body.
 *   3. A variable named for a secret has no value in a tracked file, not even a
 *      placeholder (put the placeholder in a comment).
 *
 * A failure names the file, the line and the rule, never the value: this
 * output goes to CI logs. Everything is a pure function of the file's text,
 * so the self-tests below prove each rule on fixtures built at run time (a
 * literal secret-shaped string in this file would trip every scanner that
 * reads the repo).
 *
 * And one rule over src/: a variable is read by its name. Vite swaps
 * `import.meta.env.VITE_X` for that one value, but `import.meta.env` on its own
 * (a default parameter, a spread) for an object of every VITE_ variable the
 * build machine has. Vercel sets one with the commit message in it, so the
 * bundle carried it, and a long message put the entry over its budget.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

// What .env may hold, and the shape each value must have. A shape is a
// predicate on the value, so a failing check can say which key and what it
// should have been without printing what it was.
function jwtParts(value) {
  const parts = String(value).split('.');
  return parts.length === 3 && parts.every((part) => /^[A-Za-z0-9_-]+$/.test(part)) ? parts : null;
}
function jwtClaims(value) {
  const parts = jwtParts(value);
  if (!parts) return null;
  try {
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return claims && typeof claims === 'object' ? claims : null;
  } catch {
    return null;
  }
}
function isPlainHttpsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.username === '' && url.password === '' && url.search === '';
  } catch {
    return false;
  }
}
const PUBLIC_KEYS = {
  VITE_SUPABASE_URL: {
    shape: 'an https address with no credentials in it',
    test: isPlainHttpsUrl,
  },
  VITE_SUPABASE_ANON_KEY: {
    shape: 'a JWT whose role claim is anon (or a sb_publishable_ key)',
    test: (value) => jwtClaims(value)?.role === 'anon' || /^sb_publishable_[A-Za-z0-9_-]{16,}$/.test(value),
  },
  VITE_POSTHOG_KEY: {
    shape: 'a PostHog project key (phc_..., not the personal phx_ kind)',
    test: (value) => /^phc_[A-Za-z0-9]{20,}$/.test(value),
  },
  VITE_PRODUCT_ANALYTICS: {
    shape: 'a short flag',
    test: (value) => /^[A-Za-z0-9]{1,8}$/.test(value),
  },
};

// `KEY=value` lines only (blank lines, comments and anything else are the
// content scan's business). A value in matching quotes is unquoted.
function parseEnv(text) {
  const entries = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = (raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw).trim();
    if (!line || line.startsWith('#')) return;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/.exec(line);
    if (!match) return;
    let value = match[2];
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.length >= 2 && value.endsWith(quote)) value = value.slice(1, -1);
    entries.push({ key: match[1], value, line: index + 1 });
  });
  return entries;
}

// Credential shapes. Each tail is long enough that the placeholders a template
// shows (sk_live_xxx, whsec_xxx, sk-...) do not match.
const SECRET_SHAPES = [
  ['an OpenAI or Anthropic style key', /\bsk-[A-Za-z0-9_-]{20,}/],
  ['a Stripe secret or restricted key', /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}/],
  ['a Stripe webhook signing secret', /\bwhsec_[A-Za-z0-9]{16,}/],
  ['a Supabase personal access token', /\bsbp_[A-Za-z0-9]{20,}/],
  ['a Supabase secret API key', /\bsb_secret_[A-Za-z0-9_-]{16,}/],
  ['a GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/],
  ['an AWS access key id', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['a private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['a Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['a PostHog personal API key', /\bphx_[A-Za-z0-9]{20,}/],
  ['a Sentry auth token', /\bsntry[su]_[A-Za-z0-9+/=_-]{20,}/],
  ['a Google API key', /\bAIza[0-9A-Za-z_-]{35}/],
];
const JWT_SHAPE = /\beyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g;
// Names a secret goes by. Not KEY, TOKEN or PUBLIC: the public keys above end
// in KEY, and whether a bare token is public depends on the service.
const SECRET_NAME = /SECRET|PASSWORD|PASSWD|PRIVATE|SERVICE_ROLE|ACCESS_TOKEN|AUTH_TOKEN|API_TOKEN/i;

// [{ line, rule }] for a file's text, in line order. Rules, never values.
function findSecrets(text) {
  const found = [];
  text.split(/\r?\n/).forEach((line, index) => {
    for (const [rule, pattern] of SECRET_SHAPES) {
      if (pattern.test(line)) found.push({ line: index + 1, rule: `has the shape of ${rule}` });
    }
    for (const token of line.match(JWT_SHAPE) ?? []) {
      // The anon key ships to every browser; any other signed token (the
      // service-role key above all) must never be in a file anyone can clone.
      if (jwtClaims(token)?.role !== 'anon') {
        found.push({ line: index + 1, rule: 'has the shape of a JWT that is not an anon key (service-role?)' });
      }
    }
  });
  for (const { key, value, line } of parseEnv(text)) {
    if (SECRET_NAME.test(key) && value !== '') {
      found.push({ line, rule: `sets ${key}, which is named for a secret, to a value (leave it empty, or show it in a comment)` });
    }
  }
  return found.sort((a, b) => a.line - b.line);
}

// Problems with .env itself: the keys it holds and the shape of each.
function dotEnvProblems(text) {
  const entries = parseEnv(text);
  const keys = entries.map((entry) => entry.key);
  const problems = [];
  for (const key of new Set(keys.filter((key, index) => keys.indexOf(key) !== index))) {
    problems.push(`${key} is set more than once`);
  }
  for (const key of keys) {
    if (!(key in PUBLIC_KEYS)) problems.push(`${key} is not a key .env may hold (secrets go in .env.local, which is not tracked)`);
  }
  for (const key of Object.keys(PUBLIC_KEYS)) {
    if (!keys.includes(key)) problems.push(`${key} is missing`);
  }
  for (const { key, value } of entries) {
    const rule = PUBLIC_KEYS[key];
    if (rule && !rule.test(value)) problems.push(`${key} is not ${rule.shape}`);
  }
  return problems;
}

function isEnvFile(path) {
  const base = path.split('/').pop();
  return base === '.env' || base.startsWith('.env.') || base.endsWith('.env');
}
function trackedEnvFiles() {
  let listed;
  try {
    listed = execFileSync('git', ['ls-files', '-z'], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 64 * 1024 * 1024,
    }).split('\0').filter(Boolean);
  } catch {
    // Not a checkout (a source archive, a container build): the two files the
    // repo documents.
    listed = ['.env', '.env.example'];
  }
  return listed.filter(isEnvFile).filter((path) => existsSync(join(ROOT, path)));
}

const FILES = trackedEnvFiles();

// The lines of a module that read import.meta.env as anything but one named
// variable. Comments are blanked first, keeping the line numbers; a `//` inside
// a string (an address) is not a comment, so one only counts at the start of a
// line or after a space.
function wholeEnvReads(source) {
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))
    .replace(/(^|\s)\/\/.*$/gm, '$1');
  return code.split('\n').flatMap((line, index) => (
    /\bimport\.meta(?:\.env(?!\??\.[A-Za-z_])|\s*(?:[;,)\]}]|$))/.test(line) ? [index + 1] : []
  ));
}
function sourceFiles(dir = join(ROOT, 'src')) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.jsx?$/.test(entry.name) && !/\.test\.jsx?$/.test(entry.name) ? [path] : [];
  });
}

describe('the tracked env files', () => {
  // A scan that finds nothing to scan would pass for the wrong reason.
  it('include the documented template, so the scan is looking at the right files', () => {
    expect(FILES).toContain('.env.example');
  });

  it('hold no credential, in a value or in a comment', () => {
    const problems = [];
    for (const file of FILES) {
      for (const { line, rule } of findSecrets(readFileSync(join(ROOT, file), 'utf8'))) {
        problems.push(`${file}:${line} ${rule}`);
      }
    }
    expect(problems).toEqual([]);
  });

  // .env is tracked on purpose, so a checkout builds. If it is ever untracked
  // the file no longer reaches anyone, and there is nothing to hold.
  it.skipIf(!FILES.includes('.env'))('keep .env to the browser\'s public keys, each of the right shape', () => {
    expect(dotEnvProblems(readFileSync(join(ROOT, '.env'), 'utf8'))).toEqual([]);
  });
});

describe('the source the bundle is built from', () => {
  it('reads each build variable by name, never the whole of import.meta.env', () => {
    const files = sourceFiles();
    expect(files.length).toBeGreaterThan(200);
    const problems = files.flatMap((file) => wholeEnvReads(readFileSync(file, 'utf8'))
      .map((line) => `${relative(ROOT, file)}:${line}`));
    expect(problems).toEqual([]);
  });

  it('knows a named read from a whole one', () => {
    for (const named of [
      'const key = import.meta.env.VITE_X;',
      "const key = String(import.meta.env?.VITE_X ?? '');",
      '// import.meta.env in a comment',
      'const a = 1; // the whole import.meta.env',
      '/* import.meta.env\n import.meta.env */',
      'const here = new URL("https://a.example", import.meta.url);',
    ]) expect(wholeEnvReads(named), named).toEqual([]);
    for (const whole of [
      'function read(env = import.meta.env) {}',
      'const all = { ...import.meta.env };',
      'const one = import.meta.env[name];',
      'start(import.meta.env, load);',
      'const { env } = import.meta;',
      'const env = import.meta.env',
    ]) expect(wholeEnvReads(whole), whole).toEqual([1]);
    expect(wholeEnvReads('/* a\n b */\nread(import.meta.env);')).toEqual([3]);
  });
});

// Fixtures are built here rather than written out, so no literal in this file
// is a credential's shape.
describe('the checks themselves', () => {
  const b64 = (claims) => Buffer.from(JSON.stringify(claims)).toString('base64url');
  const jwt = (claims) => ['eyJhbGciOiJIUzI1NiJ9', b64(claims), 'c2lnbmF0dXJl'.repeat(2)].join('.');
  const ANON = jwt({ role: 'anon', iss: 'supabase' });
  const SERVICE = jwt({ role: 'service_role', iss: 'supabase' });
  const POSTHOG = `phc_${'a'.repeat(40)}`;
  const GOOD = [
    'VITE_SUPABASE_URL=https://example.supabase.co',
    `VITE_SUPABASE_ANON_KEY=${ANON}`,
    '',
    '# Public by design: it ships in every page load.',
    `VITE_POSTHOG_KEY=${POSTHOG}`,
    'VITE_PRODUCT_ANALYTICS=1',
  ].join('\n');

  const SECRETS = {
    'a service-role JWT': SERVICE,
    'an OpenAI key': ['sk', 'proj', 'a'.repeat(30)].join('-'),
    'a Stripe live key': ['sk', 'live', 'b'.repeat(24)].join('_'),
    'a Stripe restricted key': ['rk', 'test', 'b'.repeat(24)].join('_'),
    'a Stripe webhook secret': ['whsec', 'c'.repeat(24)].join('_'),
    'a Supabase access token': ['sbp', 'd'.repeat(24)].join('_'),
    'a Supabase secret key': ['sb', 'secret', 'e'.repeat(24)].join('_'),
    'a GitHub token': ['ghp', 'f'.repeat(36)].join('_'),
    'an AWS key id': ['AKIA', 'G'.repeat(16)].join(''),
    'a private key header': ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' '),
    'a Slack token': ['xoxb', '1'.repeat(12)].join('-'),
    'a PostHog personal key': ['phx', 'h'.repeat(24)].join('_'),
    'a Sentry token': ['sntrys', 'i'.repeat(24)].join('_'),
    'a Google API key': ['AIza', 'j'.repeat(35)].join(''),
  };

  it('accept the file the repo ships: public keys of the right shape', () => {
    expect(dotEnvProblems(GOOD)).toEqual([]);
    expect(findSecrets(GOOD)).toEqual([]);
  });

  it('accept the new-style publishable Supabase key in place of the anon JWT', () => {
    const text = GOOD.replace(ANON, `sb_publishable_${'k'.repeat(24)}`);
    expect(dotEnvProblems(text)).toEqual([]);
  });

  it.each(Object.entries(SECRETS))('catch %s wherever it sits on a line', (_name, secret) => {
    for (const line of [`SOME_NAME=${secret}`, `# SOME_NAME=${secret}`, `"${secret}"`, `before ${secret} after`]) {
      const found = findSecrets(line);
      expect(found.length, `no rule matched: ${line.replace(secret, '<fixture>')}`).toBeGreaterThan(0);
      // The report names the line and the rule; the value never reaches it.
      expect(JSON.stringify(found).includes(secret)).toBe(false);
    }
  });

  it('let the placeholders a template shows through', () => {
    const template = [
      '# STRIPE_SECRET_KEY=sk_live_xxx (edge function secret, never here)',
      '# STRIPE_WEBHOOK_SECRET=whsec_xxx',
      '# OPENAI_API_KEY=sk-...',
      'VITE_SUPABASE_URL=https://your-project.supabase.co',
      'VITE_SUPABASE_ANON_KEY=your-anon-key',
      'VITE_POSTHOG_KEY=',
      'VITE_SENTRY_DSN=',
    ].join('\n');
    expect(findSecrets(template)).toEqual([]);
  });

  it('let the anon key through and stop any other JWT', () => {
    expect(findSecrets(`VITE_SUPABASE_ANON_KEY=${ANON}`)).toEqual([]);
    expect(findSecrets(`VITE_SUPABASE_ANON_KEY=${SERVICE}`)).toHaveLength(1);
    // A signed token with no role at all is not an anon key either.
    expect(findSecrets(`X=${jwt({ sub: 'someone' })}`)).toHaveLength(1);
  });

  it('refuse a value for a variable named for a secret, but not for a public key', () => {
    expect(findSecrets('STRIPE_SECRET_KEY=abc')).toHaveLength(1);
    expect(findSecrets('SUPABASE_SERVICE_ROLE_KEY=abc')).toHaveLength(1);
    expect(findSecrets('export DB_PASSWORD="abc"')).toHaveLength(1);
    expect(findSecrets('STRIPE_SECRET_KEY=')).toEqual([]);
    expect(findSecrets('# STRIPE_SECRET_KEY=abc')).toEqual([]);
    expect(findSecrets('VITE_VAPID_PUBLIC_KEY=abc')).toEqual([]);
  });

  it('report the line a credential is on', () => {
    const text = ['VITE_PRODUCT_ANALYTICS=1', '', `OPENAI_API_KEY=${SECRETS['an OpenAI key']}`].join('\n');
    expect(findSecrets(text)).toEqual([{ line: 3, rule: 'has the shape of an OpenAI or Anthropic style key' }]);
  });

  describe('.env', () => {
    it('refuses a key that is not public, and says which', () => {
      const text = `${GOOD}\nOPENAI_API_KEY=whatever`;
      expect(dotEnvProblems(text)).toEqual([
        'OPENAI_API_KEY is not a key .env may hold (secrets go in .env.local, which is not tracked)',
      ]);
    });

    it('refuses a missing key', () => {
      const text = GOOD.replace(/^VITE_PRODUCT_ANALYTICS=1$/m, '');
      expect(dotEnvProblems(text)).toEqual(['VITE_PRODUCT_ANALYTICS is missing']);
    });

    it('refuses a duplicated key, which dotenv resolves in favour of the last', () => {
      expect(dotEnvProblems(`${GOOD}\nVITE_PRODUCT_ANALYTICS=0`)).toEqual(['VITE_PRODUCT_ANALYTICS is set more than once']);
    });

    it('refuses the service-role key where the anon key goes', () => {
      expect(dotEnvProblems(GOOD.replace(ANON, SERVICE))).toEqual([
        'VITE_SUPABASE_ANON_KEY is not a JWT whose role claim is anon (or a sb_publishable_ key)',
      ]);
    });

    it('refuses a PostHog personal key where the project key goes', () => {
      const personal = ['phx', 'h'.repeat(40)].join('_');
      expect(dotEnvProblems(GOOD.replace(POSTHOG, personal))).toEqual([
        'VITE_POSTHOG_KEY is not a PostHog project key (phc_..., not the personal phx_ kind)',
      ]);
    });

    it('refuses an address with a password in it, or a plain http one', () => {
      const withPassword = GOOD.replace('https://example', 'https://user:pass@example');
      expect(dotEnvProblems(withPassword)).toEqual(['VITE_SUPABASE_URL is not an https address with no credentials in it']);
      expect(dotEnvProblems(GOOD.replace('https://', 'http://'))).toHaveLength(1);
    });

    it('refuses a flag that is longer than a flag', () => {
      expect(dotEnvProblems(GOOD.replace('VITE_PRODUCT_ANALYTICS=1', `VITE_PRODUCT_ANALYTICS=${'z'.repeat(40)}`))).toEqual([
        'VITE_PRODUCT_ANALYTICS is not a short flag',
      ]);
    });

    it('reads past a byte-order mark before the first key', () => {
      const text = String.fromCharCode(0xfeff) + GOOD;
      expect(parseEnv(text)[0].key).toBe('VITE_SUPABASE_URL');
      expect(dotEnvProblems(text)).toEqual([]);
    });

    it('reads quoted values, an export prefix and CRLF line endings as dotenv does', () => {
      const text = GOOD.replace('VITE_PRODUCT_ANALYTICS=1', 'export VITE_PRODUCT_ANALYTICS="1"').replace(/\n/g, '\r\n');
      expect(parseEnv(text).map((entry) => [entry.key, entry.value]).filter(([key]) => key === 'VITE_PRODUCT_ANALYTICS')).toEqual([
        ['VITE_PRODUCT_ANALYTICS', '1'],
      ]);
      expect(dotEnvProblems(text)).toEqual([]);
    });
  });
});
