import { describe, expect, it } from 'vitest';
import {
  CONVENIENCE, CRAWL_SKIP, CRAWL_SKIP_REFUSED, CRAWL_STOP_WAIT_MS, PAID_REROLLS_PER_DAY, REROLL_GEMS, REROLL_REFUSED,
  convenienceById, paidRerollLine, skipGemPrice,
} from './convenience';

describe('crawl skip price', () => {
  it('charges one gem per hour left, and the full walk is four', () => {
    expect(skipGemPrice(CRAWL_STOP_WAIT_MS)).toBe(4);
    expect(skipGemPrice(2 * 60 * 60 * 1000)).toBe(2);
    expect(skipGemPrice(30 * 60 * 1000)).toBe(1);
    expect(skipGemPrice(0)).toBe(0);
  });
});

// Words on a money path: the price and the cap are the store's own numbers,
// in the House's voice, short enough for the Challenges line at 320px.
describe('the paid reroll’s words', () => {
  it('give the price and the day’s count the store charges and caps', () => {
    for (let left = 1; left <= PAID_REROLLS_PER_DAY; left += 1) {
      const line = paidRerollLine(left);
      expect(line).toContain(`${REROLL_GEMS} gems`);
      expect(line).toContain(`${left} left today`);
      expect(line.length, line).toBeLessThanOrEqual(48);
      expect(line, line).not.toMatch(/!/);
      expect(line, line).not.toMatch(/\b[A-Z]{2,}\b/);
    }
  });

  it('say plainly that a refused one cost nothing', () => {
    expect(REROLL_REFUSED).toMatch(/No gems spent\.$/);
    expect(REROLL_REFUSED.length).toBeLessThanOrEqual(48);
    expect(REROLL_REFUSED).not.toMatch(/!/);
  });

  it('confirm with a blurb that names the same daily cap', () => {
    const words = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six'];
    expect(convenienceById('quest_reroll').blurb).toContain(`${words[PAID_REROLLS_PER_DAY]} a day.`);
  });
});

// The Back Room's walk skip asks in the store's gem confirm, as the
// shortcuts do, and a skip the store refuses says why and that it cost
// nothing. Words on a money path: plain, in the House's voice.
describe('the walk skip’s words', () => {
  const plain = (line, label) => {
    expect(line, label).not.toMatch(/!/);
    expect(line, label).not.toMatch(/\b[A-Z]{2,}\b/);
  };

  it('ask in a plain voice, no longer than a shortcut the same confirm shows', () => {
    expect(`${CRAWL_SKIP.verb} ${CRAWL_SKIP.name}?`).toBe('Skip the walk?');
    const longest = Math.max(...CONVENIENCE.map((item) => item.blurb.length));
    expect(CRAWL_SKIP.blurb.length).toBeLessThanOrEqual(longest);
    plain(CRAWL_SKIP.blurb, 'blurb');
  });

  it('say plainly why a refused one was refused, and that it cost nothing', () => {
    expect(Object.keys(CRAWL_SKIP_REFUSED).sort()).toEqual(['cap', 'clear', 'short']);
    // The Shortcuts' and the paid reroll's words for the same answer.
    expect(CRAWL_SKIP_REFUSED.short).toBe('Not enough gems');
    expect(CRAWL_SKIP_REFUSED.cap).toMatch(/No gems spent\.$/);
    expect(CRAWL_SKIP_REFUSED.clear).toMatch(/No gems spent\.$/);
    for (const [reason, line] of Object.entries(CRAWL_SKIP_REFUSED)) {
      expect(line.length, reason).toBeLessThanOrEqual(48);
      plain(line, reason);
    }
  });
});
