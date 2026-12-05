// Production blocked canvas-confetti's blob worker. celebrate() — Rally, a
// win, the confetti emote — builds that worker on the first burst, and with
// no worker-src the strict script-src is the fallback. This serves the
// document under vercel.json's CSP. The dev server adds one inline preamble
// the production HTML does not have; that preamble is allowed by its own
// hash, the same way the loader is, and never by 'unsafe-inline' or blob:.
// worker-src stays the production directive. A missing worker-src shows up
// as a securitypolicyviolation when the emote fires.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test, expect, stubSupabase, SLOW } from './helpers/session.js';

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

test('a practice battle\'s confetti worker is allowed by the production CSP', async ({ page, pageErrors }) => {
  const violations = [];
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (event) => {
      window.__cspViolations.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  page.on('console', (msg) => {
    if (/content security policy|violates the following/i.test(msg.text())) violations.push(msg.text());
  });

  await page.route((url) => url.hostname === '127.0.0.1' || url.hostname === 'localhost', async (route) => {
    if (route.request().resourceType() !== 'document') return route.continue();
    const response = await route.fetch();
    const html = await response.text();
    const policy = withServedInlineHashes(html, csp);
    // The worker allowance is the one that ships. Dev-only hashes may join
    // script-src; blob: may not.
    if (!policy.includes("worker-src 'self' blob:") || /script-src[^;]*blob:/.test(policy)) {
      throw new Error(`CSP drifted: ${policy}`);
    }
    const headers = { ...response.headers(), 'content-security-policy': policy };
    await route.fulfill({ status: response.status(), headers, body: html });
  });

  await stubSupabase(page);
  await page.addInitScript(() => {
    localStorage.setItem('terrible-teddies-storage', JSON.stringify({
      state: {
        unlockedCosmetics: ['Confetti Cannon Emote'],
        animationsEnabled: true,
        ownerUserId: null,
        totalBattles: 0,
        totalWins: 0,
        totalLosses: 0,
        level: 1,
        xp: 0,
        seasonXP: 0,
        coins: 500,
      },
      version: 7,
    }));
  });

  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Play a hand first' })).toBeVisible(SLOW);
  await page.getByRole('button', { name: 'Play a hand first' }).click();
  await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);

  const cannon = page.getByRole('button', { name: 'Premature Confetti emote' });
  await expect(cannon).toBeVisible();
  await cannon.click();
  // The worker is created inside the burst, before reduced motion can skip
  // the drawing. Give that report a moment: an immediate check passes while
  // the violation is still in flight, which is how this used to look green.
  await page.waitForTimeout(1000);
  expect(await page.evaluate(() => window.__cspViolations ?? [])).toEqual([]);
  expect(violations).toEqual([]);
  expect(pageErrors, pageErrors.map((error) => error.message).join('\n')).toEqual([]);
});
