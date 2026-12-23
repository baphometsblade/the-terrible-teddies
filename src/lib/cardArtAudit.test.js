import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { ALL_CARDS } from '@/stores/gameStore';
import { OPPONENT_GOONS } from '@/utils/opponentDeck';
import { BOSS_CARD } from '@/lib/houseRules';
import { cardArtId, fullArtUrl, thumbUrl } from './preloadArt';
import { PICTURES_OUT, PICTURE_TAKES, pictureIsOut, pictureTake } from '@/data/picturesOut';
import { isPlushCard } from '../../scripts/bear-bibles.mjs';

// Every card the game can put on screen, including modules that export a
// *Cards array (the lo- / hd- / ma- sets land that way) and the goons and
// the boss, which are not in ALL_CARDS. A new id with no file and no
// manifest row fails here.
const modules = import.meta.glob('../data/**/*Cards.js', { eager: true });

const fromModules = Object.values(modules).flatMap((mod) =>
  Object.values(mod).filter((value) => Array.isArray(value) && value.some((card) => card && card.id != null && card.name))
).flat();

const registered = (() => {
  const byId = new Map();
  for (const card of [...ALL_CARDS, ...fromModules, ...OPPONENT_GOONS, BOSS_CARD]) {
    byId.set(String(card.id), card);
  }
  return [...byId.values()];
})();
// The ones whose picture is on the wall. A card whose picture is away being
// redrawn (src/data/picturesOut.js) is held to the opposite, below.
const hung = registered.filter((card) => !pictureIsOut(card.id));

const root = process.cwd();
const readManifest = (file) => {
  const data = JSON.parse(readFileSync(file, 'utf8'));
  return Array.isArray(data) ? data : data.cards;
};

const manifestFiles = () => {
  const main = resolve(root, 'art/fooocus-manifest.json');
  const dir = resolve(root, 'art/fooocus-manifest.d');
  const extra = existsSync(dir)
    ? readdirSync(dir).filter((name) => name.endsWith('.json')).map((name) => join(dir, name))
    : [];
  return [main, ...extra];
};

const mainDoc = JSON.parse(readFileSync(resolve(root, 'art/fooocus-manifest.json'), 'utf8'));
const manifest = manifestFiles().flatMap(readManifest).map((entry) => ({
  ...entry,
  path: entry.path || entry.target,
  aspect_ratio: entry.aspect_ratio || entry.aspect,
  negative_prompt: entry.negative_prompt || mainDoc.negative_prompt,
}));
const byId = new Map(manifest.map((entry) => [String(entry.id), entry]));

const BANNED = /\b(child|children|kid|kids|cubs?|minor|minors|school|teen|teens|underage|loli|shota|toddler|infant|preteen|jailbait)\b/i;
// "no children" is a refusal, not a request. Strip those before the check.
const NEGATED = /\bno\s+(?:child(?:ren)?|kids?|cubs?|minors?|teens?)\b/gi;
const ASPECT = /^\d+\*\d+$/;

const isWebp = (file) => {
  const buf = readFileSync(file);
  return buf.length > 100 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
};

describe('every registered card resolves to same-origin art', () => {
  it('finds the catalog, the goons and the boss', () => {
    expect(registered.length).toBeGreaterThan(80);
    expect(registered.some((card) => card.id === 109)).toBe(true);
    expect(registered.some((card) => card.id === 101)).toBe(true);
  });

  it.each(hung.map((card) => [String(card.id), card]))('%s has a safe same-origin path', (id) => {
    expect(cardArtId(id)).toBe(id);
    expect(thumbUrl(id)).toBe(`/cards/thumbs/${id}.webp${pictureTake(id)}`);
    expect(fullArtUrl(id)).toBe(`/cards/${id}.webp${pictureTake(id)}`);
    expect(thumbUrl(id).startsWith('/cards/')).toBe(true);
    expect(fullArtUrl(id).includes('..')).toBe(false);
  });
});

describe('the Fooocus manifest covers the raster set', () => {
  it('lists every registered card, once', () => {
    const missing = registered.filter((card) => !byId.has(String(card.id))).map((card) => card.id);
    expect(missing, `add these ids to art/fooocus-manifest.json or art/fooocus-manifest.d\n${missing.join(', ')}`).toEqual([]);
  });

  it('gives every entry a path, an aspect and a prompt', () => {
    expect(manifest.length).toBeGreaterThan(registered.length);
    for (const entry of manifest) {
      expect(entry.id, 'id').toBeTruthy();
      expect(entry.type, entry.id).toBeTruthy();
      expect(entry.path, entry.id).toMatch(/^public\/.+\.(webp|png|jpe?g|ico)$/);
      expect(entry.path.includes('..'), entry.id).toBe(false);
      expect(entry.aspect_ratio, entry.id).toMatch(ASPECT);
      expect(entry.prompt.length, entry.id).toBeGreaterThan(40);
      expect(entry.negative_prompt.length, entry.id).toBeGreaterThan(20);
      expect(entry.prompt.replace(NEGATED, ''), entry.id).not.toMatch(BANNED);
      expect(entry.prompt, entry.id).not.toMatch(/https?:\/\//);
    }
  });

  it('asks for adult bears on character cards', () => {
    // An empty prefix is a prompt composed from a signature. Pure battle cards
    // have one too, and no bear in them.
    for (const entry of manifest.filter((row) => row.type === 'card' && (row.prefix === 'bear' || (row.prefix === '' && isPlushCard(row.id))))) {
      expect(entry.prompt.toLowerCase(), entry.id).toContain('adult');
      expect(entry.aspect_ratio, entry.id).toBe('896*1152');
      expect(entry.path, entry.id).toBe(`public/cards/${entry.id}.webp`);
      expect(entry.outputs.some((out) => out.path === `public/cards/thumbs/${entry.id}.webp` && out.width === 192 && out.height === 256)).toBe(true);
    }
  });

  it('reads extra manifests from art/fooocus-manifest.d', () => {
    const dir = resolve(root, 'art/fooocus-manifest.d');
    expect(existsSync(dir)).toBe(true);
    for (const file of manifestFiles().slice(1)) {
      expect(readManifest(file).length).toBeGreaterThan(0);
    }
  });
});

describe('a picture that is away being redrawn', () => {
  const { cards: record } = JSON.parse(readFileSync(resolve(root, 'art/held/pictures-out.json'), 'utf8'));
  // Every picture that has ever come down. A row stays when its redraw goes up.
  const EVER_OUT = ['8', '19', '27', '65', '78', '89', '90', '91', '96', 'ck-rita', 'hd-honour', 'hd-lap', 'lo-last-pour', 'lg-stiff'];

  it('is a card in the game, with its reason on file', () => {
    const onFile = record.map((row) => row.id);
    for (const id of [...EVER_OUT, ...PICTURES_OUT]) expect(onFile, `${id} has no row in art/held/pictures-out.json`).toContain(id);
    for (const { id, name, take, saw, needs } of record) {
      expect(registered.find((card) => String(card.id) === id)?.name, id).toBe(name);
      expect(Number.isInteger(take) && take >= 1, `${id}: take ${take}`).toBe(true);
      expect(saw, id).toBeTruthy();
      expect(needs, id).toBeTruthy();
    }
    expect(new Set(record.map((row) => `${row.id} take ${row.take}`)).size).toBe(record.length);
  });

  it('comes back under a new address', () => {
    // A browser may hold the old file for eight days. A redraw at the same
    // address would show those players the picture that was taken down.
    for (const id of new Set(record.map((row) => row.id))) {
      const last = Math.max(...record.filter((row) => row.id === id).map((row) => row.take));
      const now = PICTURE_TAKES[id] || 1;
      if (pictureIsOut(id)) expect(now, `${id}: its last row should name take ${now}, the picture that came down`).toBe(last);
      else expect(now, `${id}: take ${last} came down, so give it ${last + 1} in PICTURE_TAKES`).toBeGreaterThan(last);
    }
  });

  it('is not served, at any size, and is never asked for', () => {
    for (const id of PICTURES_OUT) {
      for (const file of ['%.webp', 'thumbs/%.webp', 'thumbs/%.avif', 'mid/%.webp', 'mid/%.avif']) {
        expect(existsSync(resolve(root, 'public/cards', file.replace('%', id))), `${id} still ships ${file}`).toBe(false);
      }
      expect(thumbUrl(id), id).toBeNull();
      expect(fullArtUrl(id), id).toBeNull();
    }
  });
});

describe('a picture on its second take or later', () => {
  it('is a card in the game, on a whole number above one', () => {
    for (const [id, take] of Object.entries(PICTURE_TAKES)) {
      expect(registered.some((card) => String(card.id) === id), id).toBe(true);
      expect(Number.isInteger(take) && take > 1, `${id}: ${take}`).toBe(true);
    }
  });
});

describe('every card ships real art, including in the build output', () => {
  const dist = resolve(root, 'dist/cards');
  const built = existsSync(dist);

  it('checks the files that are already on disk', () => {
    for (const card of hung) {
      const id = String(card.id);
      const full = resolve(root, 'public/cards', `${id}.webp`);
      const thumb = resolve(root, 'public/cards/thumbs', `${id}.webp`);
      // Every card in the catalog ships its plate and every served size. A
      // manifest row alone is not art: five Chuck specials once 404'd that way.
      expect(byId.has(id), `${id} is not in the Fooocus manifest`).toBe(true);
      expect(existsSync(full), `${id} has no plate: render it (npm run art:fooocus -- --only ${id})`).toBe(true);
      for (const variant of ['thumbs/%.avif', 'mid/%.webp', 'mid/%.avif']) {
        const file = resolve(root, 'public/cards', variant.replace('%', id));
        expect(existsSync(file), `${id} ${variant} (npm run art:thumbs)`).toBe(true);
      }
      expect(isWebp(full), id).toBe(true);
      expect(existsSync(thumb), `${id} thumb`).toBe(true);
      expect(isWebp(thumb), `${id} thumb`).toBe(true);
      if (built) {
        for (const name of [`${id}.webp`, `thumbs/${id}.webp`]) {
          const file = resolve(dist, name);
          expect(existsSync(file), `dist/cards/${name} is missing: dist/ is older than public/, run npm run build`).toBe(true);
          expect(statSync(file).size, `${name} in dist`).toBeGreaterThan(100);
        }
      }
    }
  });
});

describe('the Fooocus script', () => {
  const source = readFileSync(resolve(root, 'scripts/generate-card-art-fooocus.py'), 'utf8');

  it('calls Fooocus-API and resizes with sharp, and does not pull another image library', () => {
    expect(source).toContain("import requests");
    expect(source).toContain('/v1/generation/text-to-image');
    expect(source).toContain('http://127.0.0.1:8888');
    expect(source).toContain("require('sharp')");
    expect(source).not.toContain('pillow');
    expect(source).not.toContain('from PIL');
    expect(source).toContain('fooocus-manifest.d');
    expect(source).toContain('manifest-dir');
  });
});
