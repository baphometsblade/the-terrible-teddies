// Production-bundle performance smoke. Runs with house-preview on the
// desktop and mobile projects, against vite preview of dist/. The age door
// still has to be answered: a cached asset must never be a way past it.
import { test, expect, stubSupabase, passTheLanding, SLOW } from './helpers/session.js';

test.describe('performance smoke', () => {
  test.use({ doorPassed: false });

  test('the landing paints, the door still asks, and a repeat visit keeps hashed assets', async ({ page }) => {
    await stubSupabase(page);
    await page.addInitScript(() => {
      window.__lcp = null;
      try {
        new PerformanceObserver((list) => {
          const last = list.getEntries().at(-1);
          if (last) window.__lcp = last.startTime;
        }).observe({ type: 'largest-contentful-paint', buffered: true });
      } catch { /* the timing check below still has the heading */ }
    });

    const first = Date.now();
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Terrible Teddies', level: 1 })).toBeVisible(SLOW);
    expect(Date.now() - first, 'landing heading').toBeLessThan(8_000);

    const lcp = await page.evaluate(() => window.__lcp);
    if (lcp != null) expect(lcp).toBeLessThan(6_000);

    await passTheLanding(page);
    await expect(page.getByRole('heading', { name: 'ID.', level: 1 })).toBeVisible(SLOW);
    await expect(page.getByRole('button', { name: 'Check my age' })).toBeVisible();

    await page.waitForFunction(async () => {
      const reg = await navigator.serviceWorker?.ready;
      return Boolean(reg?.active);
    }, null, { timeout: 20_000 });

    // The first load raced the worker. A reload is the visit the cache is for.
    // The landing stands in front of the door again, because this device has
    // not answered the age check: a cached script is not a pass.
    await page.reload();
    await passTheLanding(page);
    await expect(page.getByRole('heading', { name: 'ID.', level: 1 })).toBeVisible(SLOW);
    await expect(page.getByRole('button', { name: 'Battle', exact: true })).toHaveCount(0);

    const cached = await page.evaluate(async () => {
      const keys = await caches.keys();
      const cache = keys.length ? await caches.open(keys.find((key) => key.startsWith('tt-static-')) || keys[0]) : null;
      const stored = cache ? await cache.keys() : [];
      return {
        keys,
        urls: stored.map((req) => new URL(req.url).pathname),
      };
    });
    expect(cached.keys.some((key) => key.startsWith('tt-static-'))).toBe(true);
    expect(cached.urls.some((path) => path.startsWith('/assets/') && path.endsWith('.js'))).toBe(true);
    expect(cached.urls).not.toContain('/');
    expect(cached.urls).not.toContain('/index.html');
    expect(cached.urls).not.toContain('/sw.js');
  });
});
