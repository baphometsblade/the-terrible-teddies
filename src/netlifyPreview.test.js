// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

// The Netlify deploy preview used to publish the repository. index.html then
// asked for /src/main.jsx, and Netlify answered application/octet-stream, so
// the module never ran. A catch-all rewrite to index.html would be the other
// way to serve HTML under a script address (vercel.json already refuses it).
// This file is the contract that keeps the preview on the Vite build, with the
// same pages and the same CSP.

const ROOT = process.cwd();
const toml = readFileSync(resolve(ROOT, 'netlify.toml'), 'utf8');
const vercel = JSON.parse(readFileSync(resolve(ROOT, 'vercel.json'), 'utf8'));

function blocks(kind) {
  return toml.split(`[[${kind}]]`).slice(1).map((part) => part.split(/\n\[\[/)[0]);
}

function field(block, key) {
  const match = new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`, 'm').exec(block);
  return match ? match[1] : null;
}

const redirects = blocks('redirects').map((block) => ({
  from: field(block, 'from'),
  to: field(block, 'to'),
  status: Number(/^[\s\S]*?status\s*=\s*(\d+)/.exec(block)?.[1]),
  force: /force\s*=\s*true/.test(block),
}));

const headers = blocks('headers').map((block) => {
  const values = {};
  const body = block.split('[headers.values]')[1] || '';
  for (const match of body.matchAll(/^\s*([A-Za-z0-9-]+)\s*=\s*"([^"]*)"\s*$/gm)) {
    values[match[1]] = match[2];
  }
  return { for: field(block, 'for'), values };
});

const headerFor = (path) => headers.find((block) => block.for === path)?.values ?? {};

const vercelHeader = (source, key) => vercel.headers
  .find((block) => block.source === source)?.headers
  .find((item) => item.key === key)?.value;

const SECURITY = [
  'Content-Security-Policy',
  'Strict-Transport-Security',
  'X-Frame-Options',
  'X-Content-Type-Options',
  'Referrer-Policy',
  'Cross-Origin-Opener-Policy',
  'Permissions-Policy',
];

describe('the Netlify preview publishes the build', () => {
  it('builds with npm and publishes dist, on a Node the toolchain accepts', () => {
    expect(toml.startsWith('"$schema" = "https://open-api.netlify.com/netlify.schema.json"')).toBe(true);
    expect(field(toml, 'command')).toBe('npm run build');
    expect(field(toml, 'publish')).toBe('dist');
    expect(field(toml, 'NODE_VERSION')).toBe('22');
    const pkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'));
    expect(pkg.engines.node).toMatch(/22/);
  });

  it('does not publish the source tree, whose module script is not JavaScript', () => {
    const html = readFileSync(resolve(ROOT, 'index.html'), 'utf8');
    expect(html).toContain('src="/src/main.jsx"');
    expect(field(toml, 'publish')).not.toMatch(/^(?:\.|\/|public)$/);
    const vite = readFileSync(resolve(ROOT, 'vite.config.js'), 'utf8');
    expect(vite).not.toMatch(/^\s*base\s*:/m);
  });

  it('leaves the public anon JWT out of secret scanning, and only there', () => {
    expect(field(toml, 'SECRETS_SCAN_OMIT_PATHS')).toBe('.env,dist,dist/**,sourcemaps,sourcemaps/**');
    expect(toml).not.toMatch(/SECRETS_SCAN_ENABLED\s*=\s*"false"/);
    expect(toml).not.toMatch(/SECRETS_SCAN_SMART_DETECTION_ENABLED\s*=\s*"false"/);
  });
});

describe('which addresses are the game on Netlify', () => {
  const toIndex = redirects.filter((rule) => rule.to === '/index.html');

  it('has no catch-all, and no rule that forces a file into index.html', () => {
    expect(existsSync(resolve(ROOT, 'public/_redirects'))).toBe(false);
    expect(existsSync(resolve(ROOT, 'public/_headers'))).toBe(false);
    expect(toIndex.length).toBeGreaterThan(0);
    for (const rule of redirects) {
      expect(rule.force, rule.from).toBe(false);
      expect(rule.from, rule.from).not.toMatch(/\*|:\w+/);
      expect(rule.status).toBe(200);
    }
    for (const path of ['/assets/index-OLD123.js', '/src/main.jsx', '/cards/nope.webp', '/shop', '/duel/ABCD', '/slip/1']) {
      expect(toIndex.some((rule) => rule.from === path), path).toBe(false);
    }
  });

  it('sends the same pages as Vercel to index.html, and nothing else', () => {
    const vercelPages = vercel.rewrites
      .filter((rule) => rule.destination === '/index.html')
      .map((rule) => rule.source);
    expect(toIndex.map((rule) => rule.from).sort()).toEqual([...vercelPages].sort());
  });
});

describe('Netlify headers match Vercel', () => {
  it('copies the security headers onto every response, including the CSP', () => {
    const site = headerFor('/*');
    for (const key of SECURITY) {
      expect(site[key], key).toBe(vercelHeader('/(.*)', key));
    }
    expect(site['Cache-Control']).toBeUndefined();
    expect(site['Content-Type']).toBeUndefined();
    expect(toml).not.toMatch(/Content-Type\s*=/);
  });

  it('caches cards, sounds, icons, the manifest and the worker the same way', () => {
    expect(headerFor('/cards/*')['Cache-Control']).toBe(vercelHeader('/cards/(.*)', 'Cache-Control'));
    expect(headerFor('/cards/*')['X-Robots-Tag']).toBe(vercelHeader('/cards/(.*)', 'X-Robots-Tag'));
    expect(headerFor('/sounds/*')['Cache-Control']).toBe(vercelHeader('/sounds/(.*)', 'Cache-Control'));
    expect(headerFor('/manifest.json')['Cache-Control']).toBe(vercelHeader('/manifest.json', 'Cache-Control'));
    expect(headerFor('/sw.js')['Cache-Control']).toBe(vercelHeader('/sw.js', 'Cache-Control'));
    expect(headerFor('/')['Cache-Control']).toBe(vercelHeader('/', 'Cache-Control'));
    expect(headerFor('/index.html')['Cache-Control']).toBe(vercelHeader('/index.html', 'Cache-Control'));
    expect(headerFor('/')['Cache-Control']).toBe('no-cache');
    const iconSource = vercel.headers.find((block) => block.source.startsWith('/(favicon'))?.source;
    const iconCache = vercelHeader(iconSource, 'Cache-Control');
    const names = [...iconSource.matchAll(/[a-z0-9.-]+\.[a-z]+/gi)].map((match) => match[0]);
    expect(names.length).toBeGreaterThan(3);
    for (const name of names) {
      expect(headerFor(`/${name}`)['Cache-Control'], name).toBe(iconCache);
    }
  });

  // On Netlify a path's headers go out with its 404 too, and there is no
  // function here to answer instead (Vercel has api/missing-asset.js).
  it('keeps nothing for a year: a missing hashed file would be kept with it', () => {
    expect(headerFor('/assets/*')).toEqual({});
    expect(toml).not.toMatch(/^\s*Cache-Control = .*immutable/m);
  });

  it('puts the file caches before the site-wide headers', () => {
    const cardsAt = toml.indexOf('for = "/cards/*"');
    const siteAt = toml.indexOf('for = "/*"');
    expect(cardsAt).toBeGreaterThan(-1);
    expect(siteAt).toBeGreaterThan(cardsAt);
  });
});
