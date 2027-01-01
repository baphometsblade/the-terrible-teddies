// A request body larger than the handler will ever use is refused before it
// is parsed. Content-Length is checked first when the caller sent one; the
// bytes that actually arrive are checked again, because that header can lie
// or be missing.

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
  let buf;
  try {
    buf = await req.arrayBuffer();
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
  if (buf.byteLength > limit) return { ok: false, reason: 'too_large' };
  return { ok: true, text: new TextDecoder().decode(buf) };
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
