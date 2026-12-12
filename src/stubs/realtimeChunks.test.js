// @vitest-environment node
// vite.config.js pulls esbuild, which refuses jsdom's TextEncoder.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import { manualChunks } from '../../vite.config.js';

// The Realtime stub (src/stubs/supabase-realtime.js) keeps realtime-js's own
// code out of the first paint, but only if nothing it is built on lands in the
// preloaded `supabase` chunk either. realtime-js 2.110 sits on @supabase/phoenix
// (the socket, channel and presence classes), whose path matches the
// `@supabase` catch-all in manualChunks: it shipped ~26 kB (8 kB gzip) of
// websocket client to every visitor, and nothing failed. Measured on a build of
// the entry plus the lazy presence import: the supabase chunk was 154.6 kB
// (40.2 kB gzip) before the exemption and 128.7 kB (32.7 kB gzip) after.
//
// Derived from the installed packages rather than restating a name, so a
// realtime-js upgrade that leans on one more @supabase package fails here
// until vite.config.js exempts it too.
const NODE_MODULES = resolve(process.cwd(), 'node_modules');
const manifest = (pkg) => JSON.parse(readFileSync(resolve(NODE_MODULES, pkg, 'package.json'), 'utf8'));
const supabaseDeps = (pkg) => Object.keys(manifest(pkg).dependencies ?? {}).filter((name) => name.startsWith('@supabase/'));
const modulePath = (pkg) => `${NODE_MODULES}/${pkg}/dist/index.mjs`;

describe('the supabase chunk keeps the lazy Realtime engine out of the first paint', () => {
  const realtimeDeps = supabaseDeps('@supabase/realtime-js');
  const supabaseJsDeps = supabaseDeps('@supabase/supabase-js');
  // What only the lazy engine needs: its @supabase dependencies that the
  // supabase-js facade does not use on its own.
  const lazyOnly = realtimeDeps.filter((name) => !supabaseJsDeps.includes(name));

  it('found the installed packages to check against', () => {
    expect(supabaseJsDeps.length, 'supabase-js lists no @supabase dependencies — layout changed?').toBeGreaterThan(0);
    expect(lazyOnly.length, 'realtime-js lists no @supabase dependency of its own — regex drift?').toBeGreaterThan(0);
  });

  it('leaves realtime-js, and every @supabase package only it needs, with the lazy import', () => {
    for (const pkg of ['@supabase/realtime-js', ...lazyOnly]) {
      expect(manualChunks(modulePath(pkg)), `${pkg} would be grouped into a chunk the entry preloads`).toBeUndefined();
    }
  });

  it('still groups what the entry client does run into the preloaded supabase chunk', () => {
    const entryPackages = supabaseJsDeps.filter((name) => name !== '@supabase/realtime-js');
    expect(entryPackages, 'auth and PostgREST are what the entry client runs').toEqual(
      expect.arrayContaining(['@supabase/auth-js', '@supabase/postgrest-js']),
    );
    for (const pkg of ['@supabase/supabase-js', ...entryPackages]) {
      expect(manualChunks(modulePath(pkg)), `${pkg} left the supabase chunk`).toBe('supabase');
    }
  });
});
