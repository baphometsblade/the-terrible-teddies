import { describe, expect, it } from 'vitest';
import { ALL_CARDS } from '@/stores/gameStore';
import {
  THROW_SIT_COINS, cleanThrowCode, parseThrowPost, parseThrowRead, parseThrowSit, throwDeckOf, throwLink,
} from './throwDown';

const TEN = ALL_CARDS.slice(0, 10).map((card) => card.id);
const known = new Set(ALL_CARDS.map((card) => card.id));

describe('deck throw-downs', () => {
  it('files a legal ten and refuses a short one', () => {
    expect(throwDeckOf(TEN, known).ok).toBe(true);
    expect(throwDeckOf(TEN.slice(0, 9), known).ok).toBe(false);
  });

  it('builds a link the door still stands in front of', () => {
    expect(cleanThrowCode('ABCDEF1234')).toBe('abcdef1234');
    expect(throwLink('abcdef1234')).toBe('https://terribleteddies.vercel.app/?throw=abcdef1234');
    expect(throwLink('nope')).toBe('');
  });

  it('reads only a receipt the house could have written', () => {
    const deck = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    expect(parseThrowPost({ ok: true, code: 'abcdef1234', deck })?.code).toBe('abcdef1234');
    expect(parseThrowRead({ ok: true, code: 'abcdef1234', deck, mine: false, host: 'Ada' })?.host).toBe('Ada');
    expect(parseThrowSit({ ok: true, code: 'abcdef1234', deck, coins: THROW_SIT_COINS })?.coins).toBe(40);
    expect(parseThrowSit({ ok: true, code: 'abcdef1234', deck, coins: 0, sit_coins: 40, replay: true })?.sit_coins).toBe(40);
    expect(parseThrowSit({ ok: true, code: 'abcdef1234', deck, coins: 400 })).toBeNull();
  });
});
