import { describe, it, expect } from 'vitest';
import {
  ONE_MORE, ONE_MORE_MAX, ONE_MORE_FIGHT, RESULT_NUDGE, NUDGE_MAX,
} from './oneMoreLines';
import { NEAR_LEFT } from './oneMore';
import { battleCoins } from './battleCoins';
import { gemSources } from './gemSources';
import {
  DAILY_POOL, WEEKLY_POOL, ALL_CLEAR_BONUS, rewardWords,
} from '@/stores/challenges';

// Every line is built from the live pools and tables and measured against its
// slot, so a challenge renamed or retuned is measured here, not just today's.
// The House's voice: no exclamation marks and no capitals for shouting. XP is
// a reward's name ("100 XP"), not a shout.
const houseVoice = (line, label = line) => {
  expect(line, label).toBe(line.trim());
  expect(line, label).not.toMatch(/!/);
  expect(line.replace(/\bXP\b/g, ''), label).not.toMatch(/\b[A-Z]{2,}\b/);
  expect(line, label).not.toMatch(/\p{Extended_Pictographic}/u);
};
const fits = (line, label = line) => {
  expect(line.length, label).toBeLessThanOrEqual(ONE_MORE_MAX);
  houseVoice(line, label);
};

const POOLS = [...DAILY_POOL, ...WEEKLY_POOL];
const rewardOf = (c) => rewardWords(c.reward.type, c.reward.amount);

describe('the one-more lines', () => {
  it('fit their slot for every challenge, whatever is left, in every template', () => {
    for (const c of POOLS) {
      // The count templates for every left a near line can name, and the
      // amount templates up to the whole target too (they have no cap).
      const lefts = [...Array(NEAR_LEFT).keys()].map((i) => i + 1);
      for (const left of [...lefts, c.target]) {
        for (const unit of ['win', 'fight']) {
          fits(ONE_MORE.near({ left, unit, name: c.name, reward: rewardOf(c) }), `${c.id} near ${unit} ${left}`);
        }
        fits(ONE_MORE.damage({ left, name: c.name, reward: rewardOf(c) }), `${c.id} damage ${left}`);
        fits(ONE_MORE.cards({ left, name: c.name, reward: rewardOf(c) }), `${c.id} cards ${left}`);
      }
    }
  });

  it('says one and many the way a player would', () => {
    const [d2] = DAILY_POOL.filter((c) => c.id === 'd2');
    expect(ONE_MORE.near({ left: 1, unit: 'win', name: d2.name, reward: rewardOf(d2) }))
      .toBe(`1 win from ${d2.name}: ${rewardOf(d2)}.`);
    expect(ONE_MORE.near({ left: 2, unit: 'fight', name: d2.name, reward: rewardOf(d2) }))
      .toBe(`2 fights from ${d2.name}: ${rewardOf(d2)}.`);
    expect(ONE_MORE.cards({ left: 1, name: 'X', reward: '1 gem' })).toBe('1 card to go on X: 1 gem.');
    expect(ONE_MORE.cards({ left: 3, name: 'X', reward: '1 gem' })).toBe('3 cards to go on X: 1 gem.');
    expect(ONE_MORE.claim({ n: 1 })).toBe('A challenge reward is waiting in Challenges.');
    expect(ONE_MORE.claim({ n: 2 })).toBe('2 challenge rewards are waiting in Challenges.');
  });

  it('fits the bonus line, built from the bonus table', () => {
    for (const [period, bonus] of Object.entries(ALL_CLEAR_BONUS)) {
      fits(ONE_MORE.bonus({
        period, gems: rewardWords('gems', bonus.gems), coins: rewardWords('coins', bonus.coins),
      }), `${period} bonus`);
    }
  });

  it('fits every claim count a board can hold, and every streak', () => {
    // Four a tab and an all-clear bonus each.
    for (let n = 1; n <= 10; n += 1) fits(ONE_MORE.claim({ n }), `claim ${n}`);
    for (const streak of [1, 2, 9, 99, 999]) {
      fits(ONE_MORE.streak({ win: battleCoins(true, streak + 1), loss: battleCoins(false, 0) }), `streak ${streak}`);
    }
  });

  it('labels the way to a fight in the same voice', () => {
    houseVoice(ONE_MORE_FIGHT);
    expect(ONE_MORE_FIGHT.length).toBeLessThanOrEqual(20);
  });
});

describe('the Shop nudge', () => {
  it('fits its slot in the House voice', () => {
    for (const [kind, line] of Object.entries(RESULT_NUDGE)) {
      expect(line.length, kind).toBeLessThanOrEqual(NUDGE_MAX);
      houseVoice(line, kind);
      // A ladder result prints "The till keeps its hands to itself" (the
      // fight's payout) under the nudge: the nudge must not mean another till.
      expect(line, kind).not.toMatch(/\btill\b/i);
    }
  });

  // The closed till cannot sell gems, so its line must not say the Shop is
  // open for them, and the free gems it points to must be there to list: the
  // closed Buy Gems tab draws them from gemSources.
  it.each([['gemsOpen', 'gemsClosed', 'Chuck says'], ['ladderOpen', 'ladderClosed', 'The deck says']])('does not promise an open till while it is closed, and points at what the closed Shop lists (%s, %s)', (open, closed, teller) => {
    expect(RESULT_NUDGE[closed]).not.toMatch(/open all night|buy/i);
    expect(RESULT_NUDGE[closed]).toMatch(/free/);
    // Only the claim about the Shop changes with the till: the joke stays
    // whole on both.
    const joke = RESULT_NUDGE[open].slice(RESULT_NUDGE[open].indexOf(teller));
    expect(joke).toMatch(new RegExp(`^${teller}`));
    expect(RESULT_NUDGE[closed].endsWith(joke)).toBe(true);
    expect(gemSources({}).map((source) => source.id)).toEqual(['challenges', 'daily', 'pass']);
  });
});
