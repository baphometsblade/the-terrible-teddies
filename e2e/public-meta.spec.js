// The public document: what a crawler and a link unfurler read, the front page
// a stranger meets, and the install offer, which waits until a player has
// actually played.
import AxeBuilder from '@axe-core/playwright';
import { test, expect, stubSupabase, seedSignedIn, SLOW } from './helpers/session.js';
import { artifactPath } from './helpers/artifacts.js';

const firePrompt = () => {
  const event = new Event('beforeinstallprompt', { cancelable: true });
  event.prompt = () => {};
  event.userChoice = Promise.resolve({ outcome: 'dismissed' });
  window.dispatchEvent(event);
};

test.describe('the public document', () => {
  test.use({ doorPassed: false });

  test('rates the page adult and points previews at an absolute picture', async ({ page }, testInfo) => {
    await stubSupabase(page);
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Terrible Teddies', level: 1 })).toBeVisible(SLOW);
    const meta = await page.evaluate(() => ({
      title: document.title,
      description: document.querySelector('meta[name="description"]')?.content || '',
      rating: [...document.querySelectorAll('meta[name="rating"]')].map((node) => node.content),
      robots: document.querySelector('meta[name="robots"]')?.content || '',
      canonical: document.querySelector('link[rel="canonical"]')?.href || '',
      ogTitle: document.querySelector('meta[property="og:title"]')?.content || '',
      ogImage: document.querySelector('meta[property="og:image"]')?.content || '',
      ogWidth: document.querySelector('meta[property="og:image:width"]')?.content || '',
      ogHeight: document.querySelector('meta[property="og:image:height"]')?.content || '',
      card: document.querySelector('meta[name="twitter:card"]')?.content || '',
      twitterImage: document.querySelector('meta[name="twitter:image"]')?.content || '',
      twitterUrl: document.querySelector('meta[name="twitter:url"]')?.content || '',
      schema: JSON.parse(document.querySelector('script[type="application/ld+json"]')?.textContent || '{}'),
    }));
    expect(meta.title).toMatch(/18\+/);
    expect(meta.description).toMatch(/18\+/);
    expect(meta.ogTitle).toMatch(/18\+/);
    expect(meta.rating).toEqual(expect.arrayContaining(['adult', 'RTA-5042-1996-1400-1577-RTA']));
    expect(meta.robots).toMatch(/index/);
    expect(meta.robots).not.toMatch(/noindex/);
    expect(meta.canonical).toMatch(/^https:\/\/.+\/$/);
    expect(meta.ogImage).toBe(`${meta.canonical}og-image.jpg`);
    expect(meta.twitterImage).toBe(meta.ogImage);
    expect(meta.twitterUrl).toBe(meta.canonical);
    expect(meta.ogWidth).toBe('1200');
    expect(meta.ogHeight).toBe('630');
    expect(meta.card).toBe('summary_large_image');
    expect(meta.schema['@type']).toBe('VideoGame');
    expect(meta.schema.audience.requiredMinAge).toBe(18);
    const picture = await page.request.get('/og-image.jpg');
    expect(picture.status()).toBe(200);
    expect(picture.headers()['content-type']).toMatch(/image\/jpeg/);
    await page.screenshot({ path: artifactPath(testInfo, 'public-meta', 'landing.png'), fullPage: true });
  });

  test('robots, the sitemap and the manifest describe the public site', async ({ request }) => {
    const robots = await request.get('/robots.txt');
    expect(robots.status()).toBe(200);
    const robotsText = await robots.text();
    expect(robotsText).toMatch(/Sitemap:\s*https:\/\/terribleteddies\.vercel\.app\/sitemap\.xml/);
    expect(robotsText).toMatch(/Disallow:\s*\/cards\//);
    expect(robotsText).toMatch(/Disallow:\s*\/admin/);
    expect(robotsText).not.toMatch(/Disallow:\s*\/\s*$/m);

    const sitemap = await request.get('/sitemap.xml');
    expect(sitemap.status()).toBe(200);
    const locs = [...(await sitemap.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
    expect(locs).toEqual([
      'https://terribleteddies.vercel.app/',
      'https://terribleteddies.vercel.app/terms',
      'https://terribleteddies.vercel.app/privacy',
    ]);

    const manifestRes = await request.get('/manifest.json');
    expect(manifestRes.status()).toBe(200);
    const manifest = await manifestRes.json();
    expect(manifest.display).toBe('standalone');
    expect(manifest.icons.some((icon) => icon.purpose === 'maskable')).toBe(true);
    expect(manifest.screenshots.map((shot) => shot.form_factor).sort()).toEqual(['narrow', 'wide']);
    for (const shot of manifest.screenshots) {
      const file = await request.get(shot.src);
      expect(file.status(), shot.src).toBe(200);
      expect(file.headers()['content-type']).toMatch(/image\/jpeg/);
    }
  });
});

// The front page itself. Its hero is in the entry chunk; the drawn fight and
// everything under it (src/components/landing) are a chunk that comes after.
// What it may claim is pinned in src/components/landing/landing.test.js.
const SIZES = [[320, 568], [360, 640], [390, 844], [768, 1024], [1366, 768]];
const ENTER = "I'm old enough. Check the door.";
const SCENE = '[data-landing-scene]';
const openLanding = async (page, [width, height] = [390, 844]) => {
  await stubSupabase(page);
  await page.setViewportSize({ width, height });
  await page.goto('/');
  await expect(page.locator(SCENE)).toBeVisible(SLOW);
};

test.describe('the front page', () => {
  test.use({ doorPassed: false });

  for (const size of SIZES) {
    test(`sells the game before a finger moves at ${size.join('x')}`, async ({ page }, testInfo) => {
      await openLanding(page, size);
      const [width, height] = size;
      const at = async (locator) => {
        const box = await locator.boundingBox();
        return { ...box, bottom: box.y + box.height, right: box.x + box.width };
      };
      const h1 = await at(page.getByRole('heading', { level: 1 }));
      expect(h1.y).toBeGreaterThanOrEqual(0);
      expect(h1.right).toBeLessThanOrEqual(width);
      const enter = await at(page.getByRole('button', { name: ENTER }));
      expect(enter.bottom).toBeLessThan(height);
      // One line: a wrapped label is a label that outgrew its button.
      const lines = await page.getByRole('button', { name: ENTER }).evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getClientRects().length;
      });
      expect(lines).toBe(1);
      const scene = await at(page.locator(SCENE));
      expect(scene.bottom, 'the whole table is on the first screen').toBeLessThanOrEqual(height);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      await page.screenshot({ path: artifactPath(testInfo, 'landing', `${width}.png`), fullPage: true });
    });
  }

  test('fits its words on the narrowest phone, with every control a fingertip wide', async ({ page }) => {
    await openLanding(page, [320, 568]);
    // Held at the moment each thing is said: a bubble is measured whether or
    // not it is its turn to talk.
    const spills = await page.locator(SCENE).evaluate((scene) => {
      const out = [];
      const inside = (el, box, what) => {
        const r = el.getBoundingClientRect();
        if (r.left < box.left - 1 || r.right > box.right + 1 || r.top < box.top - 1 || r.bottom > box.bottom + 1) out.push(what);
      };
      const table = scene.getBoundingClientRect();
      for (const el of scene.querySelectorAll('.lf-bubble')) {
        if (el.scrollWidth > el.clientWidth) out.push(el.textContent);
        el.style.transform = 'none';
        inside(el, table, el.textContent);
      }
      for (const el of scene.querySelectorAll('.lf-turn > span')) if (el.scrollWidth > el.clientWidth) out.push(el.textContent);
      for (const text of scene.querySelectorAll('svg text')) {
        const box = text.getBBox();
        if (box.x < 3 || box.x + box.width > 117) out.push(text.textContent);
      }
      return out;
    });
    expect(spills).toEqual([]);
    const small = await page.locator('main').evaluate((main) => [...main.querySelectorAll('button, a')]
      .filter((el) => el.offsetParent !== null)
      .map((el) => ({ name: el.textContent, ...el.getBoundingClientRect().toJSON() }))
      .filter((r) => r.width < 44 || r.height < 44)
      .map((r) => r.name));
    expect(small).toEqual([]);
    const clipped = await page.locator('main').evaluate((main) => [...main.querySelectorAll('h2, h3, p, dt, dd, li, button')]
      .filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent));
    expect(clipped).toEqual([]);
  });

  // The game's own text size is on <html> before the page is drawn, and a
  // browser's default size moves the same rem. The name does not wrap, so a
  // name wider than the phone takes the button and the table off it as well.
  for (const width of [320, 360]) {
    test(`keeps its name and its way in on a ${width}px phone set to the larger text`, async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem('terrible-teddies-storage', JSON.stringify({ state: { textSize: 'larger' }, version: 3 })));
      await openLanding(page, [width, 640]);
      await expect(page.locator('html')).toHaveCSS('font-size', '18px');
      const right = () => page.evaluate(() => ['h1', '.btn-brass', '.table-rail'].map((sel) => {
        const range = document.createRange();
        range.selectNodeContents(document.querySelector(sel));
        return Math.max(range.getBoundingClientRect().right, document.querySelector(sel).getBoundingClientRect().right);
      }));
      await page.evaluate(() => document.fonts.ready);
      for (const edge of await right()) expect(edge).toBeLessThanOrEqual(width);
      // And at a browser default of 20px, which no setting of the game's undoes.
      await page.addStyleTag({ content: 'html { font-size: 20px !important }' });
      for (const edge of await right()) expect(edge).toBeLessThanOrEqual(width);
    });
  }

  test('is readable, and nothing on it moves when the drawn half lands', async ({ page }) => {
    let release;
    const held = new Promise((go) => { release = go; });
    await page.route('**/components/landing/LandingTour.js*', async (route) => { await held; await route.continue(); });
    await stubSupabase(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    const enter = page.getByRole('button', { name: ENTER });
    await expect(enter).toBeVisible(SLOW);
    await page.evaluate(() => document.fonts.ready);
    const places = () => page.evaluate(() => ['h1', '.btn-brass', '.table-rail'].map((sel) => {
      const r = document.querySelector(sel).getBoundingClientRect();
      return [sel, Math.round(r.top), Math.round(r.height), Math.round(r.width)];
    }));
    const before = await places();
    // The small print waits its turn below the screen instead of jumping off it.
    expect((await page.locator('footer').boundingBox()).y).toBeGreaterThan(844);
    release();
    await expect(page.locator(SCENE)).toBeVisible(SLOW);
    expect(await places()).toEqual(before);
    const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    expect(axe.violations, axe.violations.map((v) => v.id).join(', ')).toEqual([]);
  });

  // The door is what the button opens, so its code is fetched once the page is
  // finished and idle. Asked for on the press, it put a loading screen over the
  // page for a second or more on a phone.
  test('has the door ready before its button is pressed, and carries no card art and none of the game', async ({ page }) => {
    const asked = [];
    page.on('request', (r) => asked.push(r.url()));
    await openLanding(page);
    await expect.poll(() => asked.some((url) => /TheDoor/.test(url)), SLOW).toBe(true);
    await page.locator('footer').scrollIntoViewIfNeeded();
    await page.waitForLoadState('networkidle');
    expect(asked.filter((url) => /\/cards\/|GameShell|\/App\.jsx|gameStore|supabase-js|\/sounds\//.test(url))).toEqual([]);
    // Every heading the press puts on the page, however briefly.
    await page.evaluate(() => {
      window.headings = [];
      new MutationObserver(() => {
        const now = document.querySelector('#root h1')?.textContent;
        if (window.headings.at(-1) !== now) window.headings.push(now);
      }).observe(document.getElementById('root'), { childList: true, subtree: true });
    });
    await page.getByRole('button', { name: ENTER }).click();
    await expect(page.getByRole('heading', { name: 'ID.', level: 1 })).toBeVisible(SLOW);
    expect(await page.evaluate(() => window.headings)).toEqual(['ID.']);
  });

  // A press that beats the idle moment starts the fetch as the finger lands.
  test('asks for the door as the button is pressed, when the page is not finished yet', async ({ page }) => {
    const asked = [];
    page.on('request', (r) => asked.push(r.url()));
    await page.route('**/components/landing/**', () => {});
    await stubSupabase(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    const enter = page.getByRole('button', { name: ENTER });
    await expect(enter).toBeVisible(SLOW);
    await page.waitForTimeout(500);
    expect(asked.filter((url) => /TheDoor/.test(url))).toEqual([]);
    await enter.hover();
    await page.mouse.down();
    await expect.poll(() => asked.some((url) => /TheDoor/.test(url)), SLOW).toBe(true);
    await expect(enter).toBeVisible();
    await page.mouse.up();
    await expect(page.getByRole('heading', { name: 'ID.', level: 1 })).toBeVisible(SLOW);
  });

  // The connection has just dropped a file twice. A door asked for now would
  // likely go the same way, and a browser that remembers a failed import for as
  // long as the page is open would then have none to show when it is pressed.
  test('still has its way in when the drawn half never comes', async ({ page }) => {
    const asked = [];
    page.on('request', (r) => asked.push(r.url()));
    await page.route('**/components/landing/**', (route) => route.abort());
    await stubSupabase(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    const enter = page.getByRole('button', { name: ENTER });
    await expect(enter).toBeVisible(SLOW);
    // After its second try it gives the kept room back.
    await expect.poll(async () => (await page.locator('footer').boundingBox()).y, SLOW).toBeLessThan(844);
    await expect(page.getByRole('link', { name: 'Privacy' })).toBeVisible();
    await page.waitForTimeout(500);
    expect(asked.filter((url) => /TheDoor/.test(url))).toEqual([]);
    await enter.click();
    await expect(page.getByRole('heading', { name: 'ID.', level: 1 })).toBeVisible(SLOW);
  });

  test('has a second way in at its foot, and the door opens at its top', async ({ page }) => {
    await openLanding(page);
    // By keyboard, in the order it reads: the title has the focus, then the
    // way in, then the one at the foot. No stop at a table that holds still.
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: ENTER })).toBeFocused();
    await page.keyboard.press('Tab');
    const second = page.getByRole('button', { name: 'Sit a hand. Check the door.' });
    await expect(second).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'ID.', level: 1 })).toBeVisible(SLOW);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });

  test('holds the fight still for a device that asked for less motion', async ({ page }) => {
    await openLanding(page);
    expect(await page.locator(SCENE).evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
    await expect(page.getByRole('button', { name: 'Pause the fight' })).toHaveCount(0);
    // The still is a whole picture: Chuck talking, a bear of his, two of yours.
    await expect(page.getByRole('img', { name: /A fight on a card table/ })).toBeVisible();
    await expect(page.locator('.lf-bubble-opener')).toHaveCSS('opacity', '1');
    await expect(page.locator('.lf-hank')).toHaveCSS('opacity', '1');
  });

  test('plays the fight otherwise, until it is told to stop', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await openLanding(page);
    const playing = () => page.locator(SCENE).evaluate((el) => el.getAnimations({ subtree: true })
      .filter((a) => a.effect.getTiming().iterations === Infinity && a.playState === 'running').length);
    expect(await playing()).toBeGreaterThan(5);
    const pause = page.getByRole('button', { name: 'Pause the fight' });
    const box = await pause.boundingBox();
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    await pause.click();
    await expect.poll(playing).toBe(0);
    await page.getByRole('button', { name: 'Carry on fighting' }).click();
    await expect.poll(playing).toBeGreaterThan(5);
    // Lana lands her five about a third of the way round.
    await page.locator(SCENE).evaluate((el) => {
      for (const a of el.getAnimations({ subtree: true })) if (a.effect.getTiming().iterations === Infinity) { a.pause(); a.currentTime = 4400; }
    });
    await expect(page.locator('.lf-chuck-hurt')).toHaveCSS('opacity', '1');
    await expect(page.locator('.lf-chuck-hurt')).toHaveText('31');
    await expect(page.locator('.lf-chuck-full')).toHaveCSS('opacity', '0');
  });
});

test.describe('the front page without JavaScript', () => {
  test.use({ doorPassed: false, javaScriptEnabled: false });

  test('says the same things in light words on a dark page', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Terrible Teddies', level: 1 })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'How a fight goes' })).toBeVisible();
    await expect(page.getByText('Adults only. Contains')).toBeVisible();
    await expect(page.locator('#seo-landing')).toHaveCSS('color', 'rgb(247, 241, 232)');
    await expect(page.locator('#initial-loader')).toBeHidden();
    await expect(page.getByRole('link', { name: 'Terms of use' })).toBeVisible();
  });
});

test.describe('the install offer', () => {
  test.use({ doorPassed: false });

  test('never shows on the landing, even when the browser asks', async ({ page }) => {
    await stubSupabase(page);
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Terrible Teddies', level: 1 })).toBeVisible(SLOW);
    await page.evaluate(firePrompt);
    await expect(page.getByRole('region', { name: 'Add to Home Screen' })).toHaveCount(0);
  });
});

test.describe('an engaged player', () => {
  test('can dismiss the offer, and a first visit does not see it', async ({ page }, testInfo) => {
    await stubSupabase(page);
    await seedSignedIn(page);
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
    await page.evaluate(firePrompt);
    await expect(page.getByRole('region', { name: 'Add to Home Screen' })).toHaveCount(0);

    await page.addInitScript(() => {
      const saved = JSON.parse(localStorage.getItem('terrible-teddies-storage'));
      saved.state.totalBattles = 1;
      localStorage.setItem('terrible-teddies-storage', JSON.stringify(saved));
    });
    await page.reload();
    await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
    await page.evaluate(firePrompt);
    const offer = page.getByRole('region', { name: 'Add to Home Screen' });
    await expect(offer).toBeVisible();
    await expect(offer.getByRole('button', { name: 'Take the bar home' })).toBeVisible();
    await page.screenshot({ path: artifactPath(testInfo, 'install-offer', 'prompt.png') });
    await offer.getByRole('button', { name: 'Not now' }).click();
    await expect(offer).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
    await page.evaluate(firePrompt);
    await expect(page.getByRole('region', { name: 'Add to Home Screen' })).toHaveCount(0);
  });
});

test.describe('an iPhone', () => {
  test.use({
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  });

  test('gets a Share-sheet hint after a fight, and no pretend install button', async ({ page }, testInfo) => {
    await stubSupabase(page);
    await seedSignedIn(page);
    await page.addInitScript(() => {
      const saved = JSON.parse(localStorage.getItem('terrible-teddies-storage') || '{"state":{},"version":3}');
      saved.state = { ...saved.state, totalBattles: 1, tutorialCompleted: true, lastLoginDate: new Date().toDateString(), playerName: 'QA Bear' };
      localStorage.setItem('terrible-teddies-storage', JSON.stringify(saved));
    });
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Battle', exact: true })).toBeVisible(SLOW);
    const offer = page.getByRole('region', { name: 'Add to Home Screen' });
    await expect(offer).toBeVisible();
    await expect(offer.getByText('Tap Share, then Add to Home Screen.')).toBeVisible();
    await expect(offer.getByRole('button', { name: 'Take the bar home' })).toHaveCount(0);
    const dismiss = offer.getByRole('button', { name: 'Not now' });
    const box = await dismiss.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.width).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: artifactPath(testInfo, 'install-offer', 'ios.png') });
  });
});
