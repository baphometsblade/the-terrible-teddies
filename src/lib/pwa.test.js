import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { registerShell, isInstalled, listenForInstall, resetInstallCapture } from './pwa';

const read = (rel) => readFileSync(resolve(process.cwd(), rel), 'utf8');

describe('the installable shell', () => {
  it('registers a worker only in a production build', () => {
    const calls = [];
    const nav = { serviceWorker: { register: (url) => { calls.push(url); return Promise.resolve(); } } };
    const target = { addEventListener: (_event, fn) => fn() };
    registerShell(nav, false, target);
    expect(calls).toEqual([]);
    registerShell(nav, true, target);
    expect(calls).toEqual(['/sw.js']);
  });

  it('treats a standalone display, and iOS standalone, as already installed', () => {
    expect(isInstalled({}, () => ({ matches: true }))).toBe(true);
    expect(isInstalled({ standalone: true }, () => ({ matches: false }))).toBe(true);
    expect(isInstalled({}, () => ({ matches: false }))).toBe(false);
    expect(isInstalled({}, () => { throw new Error('no'); })).toBe(false);
  });

  it('holds one prompt for every listener, and clears every offer once it is used', async () => {
    const listeners = [];
    const target = {
      addEventListener: (_name, fn) => { listeners.push(fn); },
      removeEventListener: (_name, fn) => {
        const at = listeners.indexOf(fn);
        if (at >= 0) listeners.splice(at, 1);
      },
    };
    const seen = { a: [], b: [] };
    const stopA = listenForInstall((offer) => { seen.a.push(offer); }, target);
    const stopB = listenForInstall((offer) => { seen.b.push(offer); }, target);
    expect(listeners).toHaveLength(1);
    expect(seen.a.at(-1)).toBeNull();
    const raw = {
      preventDefault() { raw.defaulted = true; },
      prompt() { raw.prompted = true; },
      userChoice: Promise.resolve({ outcome: 'dismissed' }),
    };
    listeners[0](raw);
    expect(raw.defaulted).toBe(true);
    const offer = seen.a.at(-1);
    expect(offer).toBeTruthy();
    expect(seen.b.at(-1)).toBe(offer);
    expect(await offer.prompt()).toBe('dismissed');
    expect(raw.prompted).toBe(true);
    expect(seen.a.at(-1)).toBeNull();
    expect(seen.b.at(-1)).toBeNull();
    expect(await offer.prompt()).toBe('unavailable');
    stopA();
    listeners[0](raw);
    expect(seen.a.at(-1)).toBeNull();
    expect(seen.b.at(-1)).toBeTruthy();
    stopB();
    resetInstallCapture(target);
    expect(listeners).toHaveLength(0);
  });

  it('caches hashed assets for the next visit, and never the document the age door runs from', () => {
    const sw = read('public/sw.js');
    expect(sw).toContain("request.mode === 'navigate'");
    expect(sw).toContain("fetch(request, { cache: 'reload' })");
    expect(sw).toContain("pathname.indexOf('/assets/') === 0");
    expect(sw).toContain("url.pathname === '/index.html'");
    expect(sw).toContain('Could not reach the bar');
    expect(sw).toContain('status: 200');
    expect(sw).toContain('no-store');
    expect(sw).toContain('noindex');
    expect(sw).not.toContain('status: 503');
    expect(sw).toContain("addEventListener('push'");
    expect(sw).toContain('showNotification');
    expect(sw).toContain("addEventListener('notificationclick'");
    expect(sw).not.toMatch(/cache\.addAll|precache|workbox/i);
    expect(sw).toMatch(/response\.ok/);
    expect(sw).toContain("key.indexOf(CACHE_PREFIX) === 0");
    expect(sw).toContain('CACHE_PREFIX = \'tt-\'');
    expect(Buffer.byteLength(sw)).toBeLessThan(12 * 1024);
    const manifest = JSON.parse(read('public/manifest.json'));
    expect(manifest.display).toBe('standalone');
    expect(manifest.lang).toBe('en');
    expect(manifest.theme_color).toBe('#1a1410');
    expect(manifest.background_color).toBe('#100e0c');
    expect(manifest.categories).toEqual(expect.arrayContaining(['games']));
    expect(manifest.icons.map((icon) => icon.sizes)).toEqual(
      expect.arrayContaining(['192x192', '512x512']),
    );
    expect(manifest.icons.some((icon) => icon.purpose === 'maskable' && icon.sizes === '512x512')).toBe(true);
    const shots = manifest.screenshots.map((shot) => `${shot.form_factor}:${shot.sizes}`);
    expect(shots).toEqual(expect.arrayContaining(['wide:1280x720', 'narrow:720x1280']));
    const html = read('index.html');
    expect(html).toContain('rel="manifest"');
    expect(html).toContain('apple-mobile-web-app-title');
  });
});
