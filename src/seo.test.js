import { readFileSync, existsSync } from 'fs';
import { resolve } from 'path';
import { describe, it, expect } from 'vitest';

const read = (rel) => readFileSync(resolve(process.cwd(), rel), 'utf8');

// The age gate is a courtesy in the app. Crawlers do not pass it, so the
// page itself has to say what it is, and the pictures have to be off limits.
describe('age-gate metadata', () => {
  const html = read('index.html');
  const robots = read('public/robots.txt');

  it('keeps a title and a description that say the game is 18+', () => {
    expect(html).toMatch(/<title>[^<]*18\+[^<]*<\/title>/);
    expect(html).toMatch(/<meta name="description" content="[^"]*18\+[^"]*"/);
    expect(html).toMatch(/property="og:title"/);
    expect(html).toMatch(/property="og:description"/);
    expect(html).toMatch(/name="twitter:card" content="summary_large_image"/);
    expect(html).toMatch(/name="twitter:title"/);
    expect(html).toMatch(/rel="manifest"/);
    expect(html).toMatch(/rel="icon"/);
  });

  it('rates the page adult, and still lets it be indexed', () => {
    expect(html).toMatch(/<meta name="rating" content="adult"\s*\/?>/);
    expect(html).toMatch(/<meta name="rating" content="RTA-5042-1996-1400-1577-RTA"\s*\/?>/);
    expect(html).toMatch(/<meta name="robots" content="index, follow/);
    expect(html).not.toMatch(/content="noindex/);
  });

  it('lets crawlers read the page and not the card art', () => {
    expect(robots).toMatch(/Allow:\s*\//);
    expect(robots).toMatch(/Allow:\s*\/terms/);
    expect(robots).toMatch(/Allow:\s*\/privacy/);
    expect(robots).toMatch(/Disallow:\s*\/cards\//);
    expect(robots).toMatch(/Disallow:\s*\/admin/);
    expect(robots).not.toMatch(/Disallow:\s*\/\s*$/m);
    expect(robots).not.toMatch(/Disallow:\s*\/terms/);
    expect(robots).not.toMatch(/Disallow:\s*\/privacy/);
  });

  it('lists only the public pages in the sitemap', () => {
    const locs = [...read('public/sitemap.xml').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    expect(locs).toEqual([
      'https://terribleteddies.vercel.app/',
      'https://terribleteddies.vercel.app/terms',
      'https://terribleteddies.vercel.app/privacy',
    ]);
  });

  it('names the game for search, and marks it 18+ in the structured data', () => {
    expect(html).toMatch(/property="og:locale" content="en_US"/);
    expect(html).toMatch(/name="twitter:card" content="summary_large_image"/);
    const script = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html);
    const data = JSON.parse(script[1]);
    expect(data['@type']).toBe('VideoGame');
    expect(data.audience).toEqual({ '@type': 'PeopleAudience', requiredMinAge: 18 });
    expect(data.contentRating).toMatch(/18\+/);
    expect(data.url).toBe('https://terribleteddies.vercel.app/');
  });
});

const jpegSize = (rel) => {
  const file = resolve(process.cwd(), rel);
  expect(existsSync(file), rel).toBe(true);
  const jpeg = readFileSync(file);
  const sof = jpeg.findIndex((b, i) => b === 0xff && (jpeg[i + 1] === 0xc0 || jpeg[i + 1] === 0xc2));
  return { width: jpeg.readUInt16BE(sof + 7), height: jpeg.readUInt16BE(sof + 5), bytes: jpeg.length };
};

describe('the public pictures', () => {
  it('ships a 1200x630 preview under the unfurler budget', () => {
    const image = jpegSize('public/og-image.jpg');
    expect(image).toMatchObject({ width: 1200, height: 630 });
    expect(image.bytes).toBeLessThanOrEqual(200 * 1024);
  });

  it('ships install screenshots at the sizes the manifest names', () => {
    const manifest = JSON.parse(read('public/manifest.json'));
    for (const shot of manifest.screenshots) {
      const [width, height] = shot.sizes.split('x').map(Number);
      const image = jpegSize(`public${shot.src}`);
      expect(image, shot.src).toMatchObject({ width, height });
      expect(shot.type).toBe('image/jpeg');
    }
  });
});
