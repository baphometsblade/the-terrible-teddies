import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { resolve } from 'path';

// Card art used to fall through to Vercel's default (max-age=0,
// must-revalidate), so every session paid a round trip per image — and the
// pack reveal, the money moment, showed blank faces while they came in.
const vercel = JSON.parse(readFileSync(resolve(process.cwd(), 'vercel.json'), 'utf8'));
const cacheControlFor = (source) => vercel.headers
  .find((h) => h.source === source)?.headers.find((x) => x.key.toLowerCase() === 'cache-control')?.value;

describe('card art is cached', () => {
  const value = cacheControlFor('/cards/(.*)');

  it('for a day, then served stale while it revalidates', () => {
    expect(value, 'no Cache-Control for /cards/*').toBeTruthy();
    expect(Number(value.match(/max-age=(\d+)/)?.[1])).toBeGreaterThanOrEqual(86400);
    expect(value).toMatch(/stale-while-revalidate=\d+/);
  });

  // The art is regenerated under the same names (public/cards/<id>.webp), so
  // "immutable" would pin a stale picture in every browser for a year.
  it('but never as immutable, because the filenames are not content-hashed', () => {
    expect(value).not.toMatch(/immutable/);
    const names = readdirSync(resolve(process.cwd(), 'public/cards')).filter((f) => f.endsWith('.webp'));
    expect(names.length).toBeGreaterThan(0);
    // Numeric ids (1.webp) and slug ids (hd-bree.webp, ma-1.webp, ck-chuck.webp).
    // Not content-hashed, so "immutable" would pin a stale picture.
    expect(names.every((f) => /^[a-z0-9]+(?:-[a-z0-9]+)*\.webp$/.test(f))).toBe(true);
  });

  it('covers the paths the app actually requests art from', () => {
    const teddyCard = readFileSync(resolve(process.cwd(), 'src/components/TeddyCard.jsx'), 'utf8');
    expect(teddyCard).toContain('`/cards/thumbs/${teddy.id}.webp`');
    expect(teddyCard).toContain('`/cards/${teddy.id}.webp`');
  });

  it('leaves the hashed build assets immutable', () => {
    expect(cacheControlFor('/assets/(.*)')).toMatch(/immutable/);
  });

  it('tells crawlers not to index the pictures, which are not content-addressed', () => {
    const robots = vercel.headers
      .find((h) => h.source === '/cards/(.*)')?.headers.find((x) => x.key.toLowerCase() === 'x-robots-tag')?.value;
    expect(robots).toMatch(/noindex/);
    expect(robots).toMatch(/noimageindex/);
  });
});

describe('other static files are cached, and not as if they were hashed', () => {
  it('keeps sounds for a week — the filenames do not change with the build', () => {
    const value = cacheControlFor('/sounds/(.*)');
    expect(Number(value.match(/max-age=(\d+)/)?.[1])).toBeGreaterThanOrEqual(604800);
    expect(value).toMatch(/stale-while-revalidate/);
    expect(value).not.toMatch(/immutable/);
  });

  it('caches the icons and the link-preview image for a day', () => {
    const value = cacheControlFor('/(favicon.ico|favicon.png|apple-touch-icon.png|icon-192.png|icon-512.png|icon-maskable-192.png|icon-maskable-512.png|og-image.jpg|screenshot-wide.jpg|screenshot-narrow.jpg)');
    expect(Number(value.match(/max-age=(\d+)/)?.[1])).toBeGreaterThanOrEqual(86400);
    expect(value).not.toMatch(/immutable/);
  });

  it('revalidates the manifest within five minutes, so an update propagates', () => {
    const value = cacheControlFor('/manifest.json');
    expect(Number(value.match(/max-age=(\d+)/)?.[1])).toBeLessThanOrEqual(300);
    expect(value).toMatch(/must-revalidate/);
    expect(value).not.toMatch(/immutable/);
  });

  it('does not cache the document or the service worker', () => {
    expect(cacheControlFor('/')).toBe('no-cache');
    expect(cacheControlFor('/index.html')).toBe('no-cache');
    expect(cacheControlFor('/sw.js')).toBe('no-cache');
    expect(cacheControlFor('/(.*)')).toBeUndefined();
  });
});

// A header rule matches the address and cannot see the status, so a 404 under
// /assets went out "immutable" for a year. A browser that met one before the
// file existed (an edge a moment behind a deploy, a rollback that brings old
// names back) never asked again, and for the entry script not even the
// loader's Reload helped. Vercel serves a file first and a rewrite only when
// there is none, and a function's own Cache-Control beats the rule's.
describe('a file that is not there is not cached as if it were', () => {
  const missing = vercel.rewrites.at(-1);
  const covers = (path) => new RegExp(`^${missing.source}$`).test(path);

  it('sends every missing file under a long-cached folder to the 404 function, after every page', () => {
    expect(missing.destination).toBe('/api/missing-asset');
    for (const path of ['/assets/index-OLD123.js', '/assets/a/b.css', '/cards/9999.webp', '/cards/thumbs/9999.avif', '/sounds/none.mp3']) {
      expect(covers(path), path).toBe(true);
    }
    for (const path of ['/', '/assets', '/terms', '/duel/abc', '/nope', '/sw.js']) expect(covers(path), path).toBe(false);
    // Every folder with a header rule that lets a browser keep a file.
    const folders = vercel.headers
      .filter((h) => /^\/[a-z]+\/\(\.\*\)$/.test(h.source) && cacheControlFor(h.source))
      .map((h) => h.source.replace('(.*)', 'nope'));
    expect(folders).toHaveLength(3);
    for (const path of folders) expect(covers(path), path).toBe(true);
  });

  it('answers it with a 404 nothing keeps', async () => {
    const { default: handler } = await import('../../api/missing-asset.js');
    const sent = { headers: {} };
    const res = {
      setHeader: (name, value) => { sent.headers[name.toLowerCase()] = value; },
      status: (code) => { sent.status = code; return res; },
      send: (body) => { sent.body = body; return res; },
    };
    await handler({ method: 'GET', url: '/api/missing-asset' }, res);
    expect(sent.status).toBe(404);
    expect(sent.headers['cache-control']).toBe('no-store');
    // Never HTML or JavaScript under the address of a file.
    expect(sent.headers['content-type']).toBe('text/plain; charset=utf-8');
    expect(sent.body).toMatch(/^[^\n]+\n$/);
  });
});
