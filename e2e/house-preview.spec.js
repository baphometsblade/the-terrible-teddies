// Production bundle (vite preview). Projects `desktop` (1280×800) and `mobile`
// (390×844) in playwright.config.js are the only ones that run this file.
// Supabase is stubbed. The document is served under vercel.json's CSP.
// Vitest does not collect e2e/ (vitest.config.js).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test, expect, stubSupabase, SLOW, slowOpener } from './helpers/session.js';

const csp = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'))
  .headers.flatMap((group) => group.headers)
  .find((header) => header.key === 'Content-Security-Policy').value;

function withServedInlineHashes(html, policy) {
  const extras = [];
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (!match[2].trim() || /\bsrc\s*=/.test(match[1])) continue;
    const token = `'sha256-${createHash('sha256').update(match[2], 'utf8').digest('base64')}'`;
    if (!policy.includes(token) && !extras.includes(token)) extras.push(token);
  }
  if (!extras.length) return policy;
  return policy.replace('script-src ', `script-src ${extras.join(' ')} `);
}

async function watch(page) {
  const consoleErrors = [];
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (event) => {
      window.__cspViolations.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  await page.route((url) => url.hostname === '127.0.0.1' || url.hostname === 'localhost', async (route) => {
    if (route.request().resourceType() !== 'document') return route.continue();
    let response;
    try {
      response = await route.fetch();
    } catch {
      return route.continue();
    }
    const html = await response.text();
    const policy = withServedInlineHashes(html, csp);
    if (/script-src[^;]*blob:/.test(policy) || /script-src[^;]*unsafe-inline/.test(policy)) {
      throw new Error(`CSP drifted: ${policy}`);
    }
    await route.fulfill({
      status: response.status(),
      headers: { ...response.headers(), 'content-security-policy': policy },
      body: html,
    });
  });
  return {
    consoleErrors,
    async quiet() {
      const fromPage = await page.evaluate(() => window.__cspViolations || []).catch(() => []);
      expect(fromPage, 'CSP violations').toEqual([]);
      expect(consoleErrors, 'console errors').toEqual([]);
    },
  };
}

const BADGE = /^(Kills|0|−\d+)$/;
const BARE_ATTACK = /^Attack [^.]+$/;

async function expectAimBadges(page) {
  const rings = page.locator('[data-field="opponent"] [data-target-ring]');
  await expect(rings.first()).toBeVisible();
  const viewport = page.viewportSize();
  const count = await rings.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i += 1) {
    const ring = rings.nth(i);
    const name = await ring.evaluate((el) => el.closest('[role="button"]')?.getAttribute('aria-label') || '');
    expect(name, 'legal target still has the bare Attack name').not.toMatch(BARE_ATTACK);
    const badge = ring.locator('[data-strike-outcome]');
    if (await badge.count()) {
      await expect(badge).toBeVisible();
      await expect(badge).toHaveText(BADGE);
      expect(name).toMatch(/for \d+|Ruins them|HP left/);
      const box = await badge.boundingBox();
      expect(box).not.toBeNull();
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 1);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
    } else {
      expect(name).toMatch(/picks/);
      await expect(ring.locator('[data-target-mark]')).toBeVisible();
    }
  }
}

test.describe('age gate', () => {
  test.use({ doorPassed: false });

  test('landing, then a 1990 date of birth', async ({ page, pageErrors }) => {
    await stubSupabase(page);
    const noise = await watch(page);
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Terrible Teddies', level: 1 })).toBeVisible(SLOW);
    await page.getByRole('button', { name: /I'm old enough/ }).click();
    await expect(page.locator('form[data-armed="true"]')).toBeVisible();
    await page.locator('#door-dob-year').selectOption('1990');
    await page.locator('#door-dob-month').selectOption('1');
    await page.locator('#door-dob-day').selectOption('1');
    await page.getByRole('button', { name: 'Check my age' }).click();
    await expect(page.getByRole('button', { name: 'Sign In' })).toBeVisible(SLOW);
    await noise.quiet();
    expect(pageErrors).toEqual([]);
  });
});

test('a practice hand plays, ends, and badges every legal target', async ({ page, pageErrors }) => {
  test.setTimeout(120_000);
  await slowOpener(page);
  await page.addInitScript(() => {
    localStorage.setItem('terrible-teddies-storage', JSON.stringify({
      state: {
        currentDeck: [96, 96, 96, 96, 96, 96],
        firstFightSeen: true,
        coins: 500,
        tutorialCompleted: true,
        lastLoginDate: new Date().toDateString(),
      },
      version: 8,
    }));
  });
  await stubSupabase(page);
  const noise = await watch(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Play a hand first' }).click();
  // Keep hand is pressed by the session page fixture (a dispatched click).
  // A second, real click here races that press: the button unmounts mid-click
  // and Playwright retries until the test timeout. That showed up on desktop
  // after the mulligan had already closed ("You kept the hand.").
  await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
  await page.getByRole('button', { name: 'Play Quickie Quinn' }).first().click();
  await expect(page.locator('[data-field="player"]')).toHaveCount(1, SLOW);
  await page.getByRole('button', { name: 'End Turn' }).click();
  const chip = page.locator('[data-turn-slip]');
  await expect(chip).toContainText("Chuck's round", SLOW);
  const swing = page.getByRole('button', { name: 'Select Quickie Quinn to attack' });
  await expect(swing).toBeVisible(SLOW);
  await swing.click();
  await expectAimBadges(page);
  await noise.quiet();
  expect(pageErrors).toEqual([]);
});

test('the offline page is the shell\'s own', async ({ page, pageErrors }) => {
  await stubSupabase(page);
  const noise = await watch(page);
  await page.goto('/');
  // The menu shows both the title and Sign In, so an .or() of the two
  // trips Playwright's strict mode once both have painted. The heading
  // is on the landing and the menu, which is enough to know the shell booted.
  await expect(page.getByRole('heading', { name: 'Terrible Teddies', level: 1 })).toBeVisible(SLOW);
  await page.waitForFunction(async () => {
    const reg = await navigator.serviceWorker?.ready;
    return Boolean(reg?.active && navigator.serviceWorker.controller);
  }, null, { timeout: 20_000 });
  await noise.quiet();
  await page.context().setOffline(true);
  await expect(page.getByRole('status').filter({ hasText: /offline/i })).toBeVisible();
  await page.context().setOffline(false);

  // The page the worker answers with, at the address of a friend's link.
  // setOffline does not reach the worker's own requests, so its fetch is what
  // fails here, as it does with no network. The page's own question to the site
  // goes past the worker, and fails with it.
  const [worker] = page.context().serviceWorkers();
  let down = false;
  await page.route((url) => url.pathname === '/', (route) => (
    down && route.request().method() === 'HEAD' ? route.abort() : route.fallback()
  ));
  const network = (up) => {
    down = !up;
    return worker.evaluate((on) => {
      self.realFetch ??= self.fetch;
      self.fetch = on ? self.realFetch : () => Promise.reject(new TypeError('Failed to fetch'));
    }, up);
  };
  await network(false);
  await page.goto('/?friend=abc123');
  await expect(page.getByRole('heading', { name: 'Could not reach the bar', level: 1 })).toBeVisible();
  await expect(page.getByText('Check your connection, then reload.')).toBeVisible();
  const reload = page.getByRole('button', { name: 'Reload' });
  const box = await reload.boundingBox();
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(box.height).toBeLessThanOrEqual(48);
  expect(await page.evaluate(() => document.documentElement.scrollHeight - document.documentElement.clientHeight)).toBe(0);

  // Still down: the same page, at the same address.
  await reload.click();
  await expect(reload).toBeVisible();
  expect(new URL(page.url()).search).toBe('?friend=abc123');
  // Back up, with nobody told: the browser thought it was online all along, so
  // the page finds out for itself. The game, with the link it was opened by.
  await network(true);
  await expect(page.getByRole('heading', { name: 'Terrible Teddies', level: 1 })).toBeVisible(SLOW);
  expect(new URL(page.url()).search).toBe('?friend=abc123');
  expect(pageErrors).toEqual([]);
});
