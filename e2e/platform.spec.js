// The public landing, the cookie notice and the staff desk. The rest of the
// suite seeds a door pass and an analytics choice; these turn those off.
import AxeBuilder from '@axe-core/playwright';
import { test, expect, stubSupabase, seedSignedIn, SLOW } from './helpers/session.js';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

test.describe('the public landing', () => {
  test.use({ doorPassed: false, consentGranted: false });

  test('is what a new device sees, and the door is one press away', async ({ page }) => {
    const requests = [];
    page.on('request', (r) => requests.push(r.url()));
    await stubSupabase(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Terrible Teddies', level: 1 })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'ID.' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Battle', exact: true })).toHaveCount(0);
    await expect(page.locator('#root').getByText('Stuffed animals with late-night habits.')).toBeVisible();
    const enter = page.getByRole('button', { name: "I'm old enough. Check the door." });
    const box = await enter.boundingBox();
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
    expect(overflow).toBe(false);
    expect(requests.some((u) => /\/cards\/.*\.(?:webp|avif)/.test(u))).toBe(false);
    const axe = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
    expect(axe.violations, axe.violations.map((v) => v.id).join(', ')).toEqual([]);
    await enter.click();
    await expect(page.getByRole('heading', { name: 'ID.', level: 1 })).toBeVisible(SLOW);
  });
});

test.describe('the cookie notice', () => {
  test.use({ consentGranted: false });

  test('can be refused, and the refusal sticks', async ({ page }) => {
    await stubSupabase(page);
    await seedSignedIn(page);
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
    const refuse = page.getByRole('button', { name: 'Refuse' });
    await expect(refuse).toBeVisible();
    const box = await refuse.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(44);
    await refuse.click();
    await expect(refuse).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
    await expect(page.getByRole('button', { name: 'Refuse' })).toHaveCount(0);
  });
});

test.describe('the staff desk', () => {
  test('tells a signed-in player who is not staff', async ({ page }) => {
    await stubSupabase(page);
    await seedSignedIn(page);
    await page.goto('/admin');
    await expect(page.getByRole('heading', { name: 'Staff desk' })).toBeVisible(SLOW);
    await expect(page.getByText('This desk is for staff.')).toBeVisible();
    await expect(page.getByText('Counts only. No names, no emails, no saves.')).toBeVisible();
  });
});

// The club's own server not answering, on a device that is online. The line
// that says so sat over the menu's header and "← Menu" on a phone, and took
// their taps. It has its own room now, and a fight is played without it.
const OUT_OF_ORDER = "The club's books aren't answering";

for (const viewport of [
  { width: 320, height: 568 },
  { width: 390, height: 664 },
  { width: 1280, height: 720 },
]) {
  test.describe(`the outage line at ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    // Every control the first view shows that the line sits on, or that
    // something else takes the taps of.
    const outOfReach = (page) => page.evaluate((words) => {
      const line = [...document.querySelectorAll('[role="status"]')].find((el) => el.textContent.includes(words));
      const over = line?.getBoundingClientRect();
      return [...document.querySelectorAll('button, a[href], input, select, [role="button"]')]
        .filter((el) => !line?.contains(el) && !el.disabled && !el.closest('[inert], [aria-hidden="true"]'))
        .map((el) => ({ el, r: el.getBoundingClientRect() }))
        .filter(({ r }) => r.width > 1 && r.height > 1)
        .map(({ el, r }) => ({ el, r, x: r.left + r.width / 2, y: r.top + r.height / 2 }))
        .filter(({ x, y }) => x > 0 && y > 0 && x < window.innerWidth && y < window.innerHeight)
        .filter(({ el, r, x, y }) => {
          const under = over && r.left < over.right && r.right > over.left && r.top < over.bottom && r.bottom > over.top;
          const hit = document.elementFromPoint(x, y);
          return under || !(el.contains(hit) || hit?.contains(el));
        })
        .map(({ el }) => el.getAttribute('aria-label') || el.textContent.trim());
    }, OUT_OF_ORDER);

    const sideways = (page) => page.evaluate(() => (
      document.documentElement.scrollWidth - document.documentElement.clientWidth));

    test('covers no control on the menu, beside "← Menu" or on the table', async ({ page }) => {
      await stubSupabase(page);
      await seedSignedIn(page);
      await page.route(/\/(?:rest|functions)\/v1\//, (r) => r.abort());
      await page.goto('/');
      const battle = page.getByRole('button', { name: 'Battle', exact: true });
      await expect(battle).toBeVisible(SLOW);
      const line = page.getByRole('status').filter({ hasText: OUT_OF_ORDER });
      await expect(line).toBeVisible(SLOW);
      await page.mouse.move(0, 0);
      await page.waitForTimeout(800); // the header's entrance
      expect(await outOfReach(page), 'on the menu').toEqual([]);
      expect(await sideways(page), 'the menu scrolls sideways').toBeLessThanOrEqual(1);

      await page.getByRole('button', { name: 'Collection', exact: true }).click();
      const back = page.getByRole('button', { name: '← Menu' });
      await expect(page.getByRole('heading', { name: 'Card Collection', level: 1 })).toBeVisible(SLOW);
      await page.waitForTimeout(400); // the screen's fade
      await expect(line).toBeVisible();
      expect(await outOfReach(page), 'on the Collection').toEqual([]);
      expect(await sideways(page), 'the Collection scrolls sideways').toBeLessThanOrEqual(1);
      await back.click();

      await battle.click();
      await expect(page.getByRole('button', { name: 'End Turn' })).toBeVisible(SLOW);
      await expect(line).toHaveCount(0);
      expect((await back.boundingBox()).y, '"← Menu" keeps its place on the table').toBeLessThan(16);

      // The night is still out of order when the fight is left, and the room
      // goes with the line when it is sent away.
      await back.click();
      await page.getByRole('dialog').getByRole('button', { name: /Concede|Leave/ }).click();
      await expect(battle).toBeVisible(SLOW);
      await expect(line).toBeVisible();
      const headerTop = () => page.locator('header').evaluate((h) => h.getBoundingClientRect().top + window.scrollY);
      const pushed = await headerTop();
      const tall = (await line.boundingBox()).height;
      await line.getByRole('button', { name: 'Dismiss' }).click();
      await expect(line).toHaveCount(0);
      expect(pushed - await headerTop()).toBeGreaterThanOrEqual(tall - 1);
    });
  });
}

test.describe('the outage line over a new device', () => {
  test.use({ consentGranted: false, viewport: { width: 320, height: 568 } });

  // The cookie bar makes the sign-in form scroll inside its own frame, so
  // there the line does not scroll away with the page.
  test('leaves a field the keyboard reaches in sight', async ({ page }) => {
    await stubSupabase(page);
    await page.route(/\/(?:rest|functions)\/v1\//, (r) => r.abort());
    await page.goto('/?action=battle');
    const line = page.getByRole('status').filter({ hasText: OUT_OF_ORDER });
    await expect(line).toBeVisible(SLOW);
    await expect(page.getByRole('button', { name: 'Refuse' })).toBeVisible();
    const email = page.getByRole('textbox', { name: 'Email' });
    const under = async () => (await line.boundingBox()).y + (await line.boundingBox()).height;
    expect((await page.getByRole('heading', { name: 'Terrible Teddies' }).boundingBox()).y).toBeGreaterThan(await under());
    await page.getByRole('button', { name: 'Forgot password?' }).focus();
    for (let i = 0; i < 8 && !(await email.evaluate((el) => el === document.activeElement)); i += 1) {
      await page.keyboard.press('Shift+Tab');
    }
    await expect(email).toBeFocused();
    expect((await email.boundingBox()).y).toBeGreaterThanOrEqual(await under());
  });
});
