// @vitest-environment node
// Who a function takes the caller for when the keys, or the auth server, cannot
// be read. There is no Deno in CI, so jwt.ts runs here with its two remote
// imports replaced: supabase-js by the installed one, and jose by the few calls
// jwt.ts makes, failing with jose's own error codes. A token is signed by the
// key it names unless its last part says otherwise, and `fetch` is the project.
import {
  afterEach, beforeEach, describe, expect, it, vi,
} from 'vitest';

const jose = vi.hoisted(() => {
  globalThis.Deno = { env: { get: () => undefined } };
  const fail = (code, message = code) => Object.assign(new Error(message), { code });
  const read = (part) => JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')));
  const pick = (keys, kid) => {
    if (!keys.some((key) => key.kid === kid)) throw fail('ERR_JWKS_NO_MATCHING_KEY');
    return kid;
  };
  return {
    decodeProtectedHeader: (token) => read(token.split('.')[0]),
    createLocalJWKSet: ({ keys }) => async ({ kid }) => pick(keys, kid),
    createRemoteJWKSet: (address) => async ({ kid }) => {
      const answer = await fetch(address.href);
      if (answer.status !== 200) {
        throw fail('ERR_JOSE_GENERIC', 'Expected 200 OK from the JSON Web Key Set HTTP response');
      }
      return pick((await answer.json()).keys, kid);
    },
    jwtVerify: async (token, keys) => {
      const [header, body, signature] = token.split('.');
      const kid = await keys(read(header));
      if (signature !== `by-${kid}`) throw fail('ERR_JWS_SIGNATURE_VERIFICATION_FAILED');
      const payload = read(body);
      if (payload.exp * 1000 <= Date.now()) throw fail('ERR_JWT_EXPIRED');
      return { payload };
    },
  };
});

vi.mock('jsr:@panva/jose@6.2.17', () => jose);
vi.mock('https://esm.sh/@supabase/supabase-js@2.104.1', () => import('@supabase/supabase-js'));

const URL_ = 'http://project.test';
const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const part = (value) => btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const token = ({ header, claims, signature = 'by-new' } = {}) => [
  part({ alg: 'ES256', kid: 'new', ...header }),
  part({ sub: USER, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600, ...claims }),
  signature,
].join('.');
const reply = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json' },
});
const dropped = () => { throw new TypeError('error sending request'); };
const user = () => reply({ id: USER, aud: 'authenticated', role: 'authenticated' });

let project;
let asked;
const who = async (bearer) => {
  const { userIdFromAuth } = await import('./jwt.ts');
  return userIdFromAuth(`Bearer ${bearer}`, 'anon', URL_);
};

beforeEach(() => {
  // jwt.ts keeps its key sets and the tokens it has seen for the isolate's life.
  vi.resetModules();
  asked = [];
  project = { keys: () => reply({ keys: [{ kid: 'new' }] }), user };
  vi.stubGlobal('fetch', async (address) => {
    const { pathname } = new URL(address);
    asked.push(pathname);
    if (pathname === '/auth/v1/.well-known/jwks.json') return project.keys();
    if (pathname === '/auth/v1/user') return project.user();
    throw new Error(`nothing answers ${pathname}`);
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('a token whose key has to be looked up', () => {
  it('is settled by the project\'s keys, with no word from the auth server', async () => {
    expect(await who(token())).toBe(USER);
    expect(asked).toEqual(['/auth/v1/.well-known/jwks.json']);
  });

  it.each([
    ['answers 500', () => reply({}, 500)],
    ['drops the connection', dropped],
    ['answers a page', () => new Response('<html>', { status: 200 })],
  ])('is taken to the auth server when the key list %s', async (_name, keys) => {
    project.keys = keys;
    expect(await who(token())).toBe(USER);
    expect(asked).toEqual(['/auth/v1/.well-known/jwks.json', '/auth/v1/user']);
  });

  it.each([
    ['a signature that does not match', { signature: 'by-somebody' }],
    ['a token that has run out', { claims: { exp: 1 } }],
    ['another role', { claims: { role: 'anon' } }],
  ])('%s is a final no, and the auth server is not asked', async (_name, bad) => {
    expect(await who(token(bad))).toBe(null);
    expect(asked).toEqual(['/auth/v1/.well-known/jwks.json']);
  });
});

describe('when only the auth server can say', () => {
  beforeEach(() => { project.keys = () => reply({}, 500); });

  it.each([401, 403])('its %s means signed out', async (status) => {
    project.user = () => reply({ code: status, error_code: 'bad_jwt', msg: 'invalid JWT' }, status);
    expect(await who(token())).toBe(null);
  });

  // Signed out is a verdict. No answer is not one, and the caller says 'server'.
  it.each([
    ['answers 500', () => reply({ msg: 'down' }, 500)],
    ['answers 503', () => reply({ msg: 'down' }, 503)],
    ['is over its limit', () => reply({ msg: 'slow down' }, 429)],
    ['drops the connection', dropped],
  ])('and it %s, the player is not called signed out', async (_name, gone) => {
    project.user = gone;
    await expect(who(token())).rejects.toThrow(/auth/i);
  });

  it('is not asked about a key that carries no player, so a signed-out visitor needs neither', async () => {
    project.user = dropped;
    expect(await who(token({ header: { alg: 'HS256' }, claims: { sub: undefined, role: 'anon' } }))).toBe(null);
    expect(asked).toEqual([]);
  });
});
