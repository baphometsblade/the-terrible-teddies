import { describe, expect, it } from 'vitest';
import { BODY_LIMIT, readJsonBody, readTextBody } from './readBody.js';

const req = (body, headers = {}) => new Request('https://example.test/', {
  method: 'POST',
  headers,
  body,
});

describe('readBody', () => {
  it('reads a JSON object that fits', async () => {
    const answer = await readJsonBody(req('{"op":"issue"}'), BODY_LIMIT.house);
    expect(answer).toEqual({ ok: true, value: { op: 'issue' } });
  });

  it('refuses a Content-Length over the limit without reading', async () => {
    const request = {
      headers: {
        get: (name) => (name === 'content-length' ? String(BODY_LIMIT.checkout + 1) : null),
      },
      body: {
        getReader() {
          throw new Error('body should not be read');
        },
      },
    };
    const answer = await readTextBody(request, BODY_LIMIT.checkout);
    expect(answer).toEqual({ ok: false, reason: 'too_large' });
  });

  it('refuses a body whose bytes exceed the limit even if the header is missing', async () => {
    const answer = await readJsonBody(req(`{"x":"${'a'.repeat(BODY_LIMIT.booth)}"}`), BODY_LIMIT.booth);
    expect(answer).toEqual({ ok: false, reason: 'too_large' });
  });

  it('answers bad for text that is not JSON', async () => {
    expect(await readJsonBody(req('not-json'), BODY_LIMIT.pvp)).toEqual({ ok: false, reason: 'bad' });
  });
});
