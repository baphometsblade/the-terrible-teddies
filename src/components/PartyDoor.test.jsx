import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import PartyDoor from './PartyDoor';
import { PARTY_BUTTON, PARTY_DOOR_COINS, parsePartyDoor } from '@/lib/partyDoor';

const door = parsePartyDoor({
  ok: true,
  open: true,
  season_id: 'naughty-list',
  door_date: '2026-12-05',
  night: 5,
  nights: 37,
  coins: PARTY_DOOR_COINS,
  purse: PARTY_DOOR_COINS,
  opened: ['2026-12-03'],
});

describe('the party door panel', () => {
  it('offers tonight and says which nights around it are shut', () => {
    const html = renderToStaticMarkup(createElement(PartyDoor, { door, pending: false, said: '', onClaim: vi.fn() }));
    expect(html).toContain('Night 5 of 37.');
    expect(html).toContain(`${PARTY_DOOR_COINS} coins. Once.`);
    expect(html).toContain(PARTY_BUTTON);
    expect(html).toContain('Night 3, opened');
    expect(html).toContain('Night 4, missed');
    expect(html).toContain('Night 5, ready');
    expect(html).toContain('Night 6, later');
  });

  it('hides the button once the server lists today', () => {
    const claimed = parsePartyDoor({
      ok: true,
      open: true,
      season_id: 'naughty-list',
      door_date: '2026-12-05',
      night: 5,
      nights: 37,
      coins: PARTY_DOOR_COINS,
      purse: PARTY_DOOR_COINS * 2,
      opened: ['2026-12-03', '2026-12-05'],
    });
    const html = renderToStaticMarkup(createElement(PartyDoor, { door: claimed, pending: false, said: '', onClaim: vi.fn() }));
    expect(html).toContain('The next one is not decent until tomorrow.');
    expect(html).not.toContain(PARTY_BUTTON);
  });

  it('draws nothing when the house has no door', () => {
    const html = renderToStaticMarkup(createElement(PartyDoor, { door: null, pending: false, said: '', onClaim: vi.fn() }));
    expect(html).toBe('');
  });
});
