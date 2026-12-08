import { describe, expect, it, vi } from 'vitest';
import { ALL_CARDS } from '@/stores/gameStore';
import { PUBLIC_SITE_ORIGIN } from '../publicCopy.js';
import { shareLink } from '../arrival.js';
import { TIER_ASIDES } from './ladder.js';
import { drawPullCard, pullSpec, pullWords, sharePull } from './pullShare.js';

const EXPLICIT = /\b(fuck|shit|cock|dick|pussy|slut|whore|nude|naked|porn|nipple|orgasm|horny)\b/i;

describe('a shared pull stays on the public side of the door', () => {
  it('counts rarities and never the card, and the link is the front door', () => {
    const cards = ALL_CARDS.slice(0, 12);
    const spec = pullSpec(cards);
    const words = pullWords(spec);
    expect(spec.url).toBe(shareLink('pull'));
    // The front door itself, with only the share's tag on it: no card, no code.
    expect(new URL(spec.url).origin + new URL(spec.url).pathname).toBe(`${PUBLIC_SITE_ORIGIN}/`);
    expect([...new URL(spec.url).searchParams.keys()]).toEqual(['utm_source', 'utm_medium']);
    expect(words).toMatch(/18\+/);
    expect(words).not.toMatch(EXPLICIT);
    const counts = { common: 0, uncommon: 0, rare: 0, epic: 0, legendary: 0 };
    for (const card of cards) if (counts[card.rarity] != null) counts[card.rarity] += 1;
    const line = ['common', 'uncommon', 'rare', 'epic', 'legendary']
      .filter((rarity) => counts[rarity] > 0)
      .map((rarity) => `${counts[rarity]} ${rarity}`)
      .join(' · ');
    expect(spec.line).toBe(line);
    expect(spec.counts).toEqual(counts);
    for (const card of ALL_CARDS) {
      expect(words).not.toContain(card.name);
      if (card.description) expect(words).not.toContain(card.description);
      if (card.flavor) expect(words).not.toContain(card.flavor);
    }
    for (const aside of Object.values(TIER_ASIDES)) expect(words).not.toContain(aside);
  });

  it('names a legendary or an epic when one came out, and an empty pull says nothing filthy', () => {
    expect(pullSpec([{ rarity: 'legendary', name: 'Not For The Sheet' }]).title).toBe('A legendary came out');
    expect(pullSpec([{ rarity: 'epic' }, { rarity: 'rare' }]).title).toBe('An epic came out');
    expect(pullSpec([{ rarity: 'rare' }]).title).toBe('A pack opened');
    expect(pullSpec([
      { rarity: 'common' },
      { rarity: 'rare' },
      { rarity: 'rare' },
      { rarity: 'legendary' },
    ]).line).toBe('1 common · 2 rare · 1 legendary');
    const empty = pullSpec([]);
    expect(empty.line).toBe('The table is set');
    expect(empty.url).toBe(shareLink('pull'));
    expect(pullSpec([{ rarity: 'nope', name: 'Secret Name' }]).line).toBe('The table is set');
    expect(pullWords(pullSpec([{ name: 'Secret Name', description: 'a private joke' }]))).not.toContain('Secret');
  });

  it('paints only the public lines', () => {
    const painted = [];
    const ctx = {
      fillRect() {},
      strokeRect() {},
      fillText(value) { painted.push(value); },
      fill() {},
      beginPath() {},
      rect() {},
      measureText: () => ({ width: 200 }),
    };
    const spec = pullSpec([{ rarity: 'legendary', name: 'Godfluffer' }]);
    expect(drawPullCard(ctx, spec)).toBe(true);
    expect(painted.join(' ')).toContain('A legendary came out');
    expect(painted.join(' ')).toContain('18+');
    expect(painted.join(' ')).not.toContain('Godfluffer');
    expect(drawPullCard(null, spec)).toBe(false);
  });

  it('shares the front door, and copies that link when the sheet is missing', async () => {
    const spec = pullSpec([{ rarity: 'rare' }]);
    const blob = new Blob(['x'], { type: 'image/png' });
    const share = vi.fn(() => Promise.resolve());
    expect(await sharePull(spec, blob, { share, canShare: () => false })).toBe('shared-text');
    expect(share).toHaveBeenCalledWith(expect.objectContaining({
      url: shareLink('pull'),
      title: 'Terrible Teddies',
    }));
    expect(share.mock.calls[0][0].text).toMatch(/18\+/);
    expect(share.mock.calls[0][0].text).not.toMatch(EXPLICIT);

    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    expect(await sharePull(spec, blob, {})).toBe('copied');
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining(shareLink('pull')));

    const cancelled = {
      share: () => Promise.reject(Object.assign(new Error('nope'), { name: 'AbortError' })),
      canShare: () => false,
    };
    expect(await sharePull(spec, blob, cancelled)).toBe('dismissed');
  });
});
