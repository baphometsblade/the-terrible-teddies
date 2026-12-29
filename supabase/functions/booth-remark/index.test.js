// @vitest-environment node
// The handler as written, with `serve` handing it over and the token check
// replaced, as in verify-house-reward. What the model may say is
// boothGuard.test.js; this is what the page is told when nobody can ask it.
import {
  afterEach, beforeAll, beforeEach, describe, expect, it, vi,
} from 'vitest';

const fake = vi.hoisted(() => {
  globalThis.Deno = { env: { get: (name) => (name === 'ALLOWED_ORIGIN' ? 'https://bar.test' : undefined) } };
  return { handler: null, user: null };
});

vi.mock('https://deno.land/std@0.168.0/http/server.ts', () => ({ serve: (handler) => { fake.handler = handler; } }));
vi.mock('../_shared/jwt.ts', () => ({ userIdFromAuth: async () => fake.user() }));

const post = async () => {
  const res = await fake.handler(new Request('http://edge/booth-remark', {
    method: 'POST',
    headers: { Authorization: 'Bearer any', Origin: 'https://bar.test' },
    body: '{}',
  }));
  return { status: res.status, body: await res.json(), origin: res.headers.get('Access-Control-Allow-Origin') };
};

beforeAll(async () => { await import('./index.ts'); });
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => vi.restoreAllMocks());

describe('who is asking', () => {
  // The page takes two answers it cannot read in a row for a function that is
  // not there, and asks for nothing more until it is loaded again.
  it('leaves the turn to the canned booth when the token cannot be checked', async () => {
    fake.user = () => { throw new Error('auth server gave no answer (503)'); };
    expect(await post()).toEqual({ status: 200, body: { line: null }, origin: 'https://bar.test' });
    expect(console.error).toHaveBeenCalledWith('booth-remark: auth server gave no answer (503)');
  });

  it('still turns away a caller who is nobody', async () => {
    fake.user = () => null;
    expect(await post()).toEqual({ status: 401, body: { line: null }, origin: 'https://bar.test' });
  });
});
