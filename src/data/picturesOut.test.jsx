import { describe, it, expect, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';

// What taking a picture off the wall does, whichever cards are away today
// (cardArtAudit.test.js checks the real list against the files). The list is
// stood in for, so these hold on the day it is empty too.
vi.mock('./picturesOut', () => ({
  PICTURES_OUT: ['2', 'ck-chuck'],
  pictureIsOut: (id) => ['2', 'ck-chuck'].includes(String(id)),
  PICTURE_OUT_CAPTION: 'away',
  pictureTake: (id) => (['5', 'ck-rita'].includes(String(id)) ? '?take=2' : ''),
}));

const { ALL_CARDS, useGameStore } = await import('@/stores/gameStore');
const { default: TeddyCard, ArtOrEmoji } = await import('@/components/TeddyCard');
const { cardArtSources, fullArtUrl, preloadCardThumbs, responsiveThumb, thumbUrl } = await import('@/lib/preloadArt');
const { default: MainMenu } = await import('@/components/MainMenu');
const { pictureCaption } = await import('./pictureCaptions');

const card = (id) => ALL_CARDS.find((c) => String(c.id) === String(id));

describe('a card whose picture is away', () => {
  it('shows the card back, at every size, and asks for no file', () => {
    // ck-chuck spells its paths out on the card, 2 is found by its id.
    for (const id of [2, 'ck-chuck']) {
      for (const variant of ['thumb', 'responsive', 'full']) {
        const html = renderToStaticMarkup(<ArtOrEmoji teddy={card(id)} variant={variant} />);
        expect(html, `${id} ${variant}`).toContain('data-art-frame="out"');
        expect(html, `${id} ${variant}`).not.toContain('<img');
        expect(html, `${id} ${variant}`).not.toContain('/cards/');
      }
    }
  });

  it('is still a whole card: name, stats and cost', () => {
    const html = renderToStaticMarkup(<TeddyCard teddy={card(2)} />);
    expect(html).toContain(card(2).name);
    expect(html).toContain('data-art-frame="out"');
  });

  it('keeps the emoji while the age gate is shut, like every other card', () => {
    document.documentElement.dataset.content = 'sfw';
    try {
      expect(renderToStaticMarkup(<ArtOrEmoji teddy={card(2)} />)).toMatch(/🧸|🐻/);
    } finally {
      delete document.documentElement.dataset.content;
    }
  });

  it('is left out of every script-made request', () => {
    expect([thumbUrl(2), fullArtUrl(2), cardArtSources(2), thumbUrl('2')]).toEqual([null, null, null, null]);
    expect(responsiveThumb('ck-chuck', '/cards/thumbs/ck-chuck.webp')).toBeNull();
    expect(preloadCardThumbs([1, 2, 'ck-chuck', 3], null)).toEqual(['/cards/thumbs/1.webp', '/cards/thumbs/3.webp']);
  });

  it('says so where the caption goes, and leaves the others alone', () => {
    expect(pictureCaption(card(2))).toBe('away');
    expect(pictureCaption(card(1))).not.toBe('away');
    expect(pictureCaption({ id: 'nobody' })).toBe('');
  });

  it('stands behind the cards with pictures in the menu\'s fan', () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const backs = (ownedCards) => {
      useGameStore.setState({ ownedCards });
      const host = document.createElement('div');
      const root = createRoot(host);
      act(() => root.render(<MainMenu />));
      const n = host.querySelectorAll('[data-art-frame="out"]').length;
      act(() => root.unmount());
      return n;
    };
    // By rarity then catalogue order card 2 would be in the fan both times.
    expect(ALL_CARDS.slice(0, 5).every((c) => c.rarity === card(2).rarity)).toBe(true);
    expect(backs([1, 2, 3, 4])).toBe(0);
    // With nothing to take its place it still has one.
    expect(backs([1, 2, 3])).toBe(1);
  });
});

describe('a card on its second picture', () => {
  it('asks for every file at a new address, whether or not it spells its paths out', () => {
    for (const id of ['5', 'ck-rita']) {
      const sources = cardArtSources(id);
      const urls = [...Object.values(sources.thumb), ...Object.values(sources.mid), sources.full.webp, thumbUrl(id), fullArtUrl(id)];
      for (const url of urls) expect(url).toMatch(/\?take=2$/);
      for (const variant of ['thumb', 'responsive', 'full']) {
        const html = renderToStaticMarkup(<ArtOrEmoji teddy={card(id)} variant={variant} />);
        const asked = html.match(/\/cards\/[^\s",]+/g);
        expect(asked.length, `${id} ${variant}`).toBeGreaterThan(0);
        for (const url of asked) expect(url, `${id} ${variant}`).toMatch(/\?take=2$/);
        // Still the house's own files, so still the AVIF ones.
        if (variant !== 'full') expect(html).toContain('type="image/avif"');
      }
      expect(responsiveThumb(id, card(id).artThumb).avifSrcSet).toContain(`/cards/thumbs/${id}.avif?take=2 192w`);
    }
  });

  it('leaves every other address as it was', () => {
    expect(thumbUrl(1)).toBe('/cards/thumbs/1.webp');
    expect(fullArtUrl(1)).toBe('/cards/1.webp');
  });
});
