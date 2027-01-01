// A request body larger than the handler will ever use is refused before it
// is parsed. Content-Length is checked first when the caller sent one; the
// stream is then read only up to the limit, so a missing or lying header
// cannot make the isolate buffer an unbounded body.

export const BODY_LIMIT = {
  checkout: 4096,
  booth: 8192,
  pvp: 16384,
  replay: 16384,
  house: 65536,
  push: 65536,
  webhook: 65536,
};

/**
 * @param {Request} req
 * @param {number} limit
 * @returns {Promise<{ ok: true, text: string } | { ok: false, reason: 'too_large' | 'unreadable' }>}
 */
export async function readTextBody(req, limit) {
  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    return { ok: false, reason: 'too_large' };
  }
  if (!req.body) return { ok: true, text: '' };
  const reader = req.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        try { await reader.cancel(); } catch { /* the refusal is what matters */ }
        return { ok: false, reason: 'too_large' };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(out) };
}

/**
 * @param {Request} req
 * @param {number} limit
 * @returns {Promise<{ ok: true, value: unknown } | { ok: false, reason: 'too_large' | 'unreadable' | 'bad' }>}
 */
export async function readJsonBody(req, limit) {
  const read = await readTextBody(req, limit);
  if (!read.ok) return read;
  try {
    return { ok: true, value: JSON.parse(read.text) };
  } catch {
    return { ok: false, reason: 'bad' };
  }
}
