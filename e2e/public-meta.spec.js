// The public document: what a crawler and a link unfurler read, and the
// install offer, which waits until a player has actually played.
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
