import { tapOpensRoom } from './notificationTap';

const ORIGIN = 'https://game.example';
const menu = { origin: ORIGIN, screen: undefined };
const tap = (url, page = menu) => tapOpensRoom({ type: 'open-url', url }, page);

describe('tapOpensRoom: the room a notification points at', () => {
  it('opens for the address the push payloads carry', () => {
    expect(tap('/?social=room')).toBe(true);
    expect(tap(`${ORIGIN}/?social=room`)).toBe(true);
    expect(tap('/?social=room&utm_source=push')).toBe(true);
  });

  // Anything else a launch address can do is not a notification's to do.
  it('opens nothing else a launch address can open', () => {
    expect(tap('/')).toBe(false);
    expect(tap('/?action=battle')).toBe(false);
    expect(tap('/?action=shop')).toBe(false);
    expect(tap('/?action=rewards')).toBe(false);
    expect(tap('/?duel=ABCD')).toBe(false);
    expect(tap('/?nightly')).toBe(false);
    expect(tap('/?social=feed')).toBe(false);
    expect(tap('/?social=Room')).toBe(false);
    expect(tap('/?social')).toBe(false);
  });

  it('opens only the room when the address also asks for the board', () => {
    // The answer is whether to open the room; there is no way to ask it for
    // a battle, which is what ?action=battle would be.
    expect(tap('/?social=room&action=battle')).toBe(true);
    expect(tap('/?action=battle&social=feed')).toBe(false);
  });

  it('never opens another site\'s address', () => {
    expect(tap('https://evil.example/?social=room')).toBe(false);
    expect(tap('//evil.example/?social=room')).toBe(false);
    expect(tap('https://game.example.evil.example/?social=room')).toBe(false);
    expect(tap('http://game.example/?social=room')).toBe(false);
    expect(tap('javascript:void(0)//?social=room')).toBe(false);
    expect(tap('data:text/html,?social=room')).toBe(false);
  });

  it('leaves a live battle alone, and is otherwise the same on every other screen', () => {
    expect(tap('/?social=room', { origin: ORIGIN, screen: 'battle' })).toBe(false);
    // A deck being built is not lost by a dialog over it: nothing navigates.
    expect(tap('/?social=room', { origin: ORIGIN, screen: 'deck' })).toBe(true);
    expect(tap('/?social=room', { origin: ORIGIN })).toBe(true);
  });

  // The match's clock runs on underneath, and a fight picked in the room over
  // it would have walked out on the match.
  it('leaves a live Pub Brawl alone', () => {
    expect(tap('/?social=room', { ...menu, inMatch: true })).toBe(false);
    expect(tap('/?social=room', { ...menu, inMatch: false })).toBe(true);
  });

  it('ignores a message that is not the worker asking to open an address', () => {
    expect(tapOpensRoom(undefined, menu)).toBe(false);
    expect(tapOpensRoom(null, menu)).toBe(false);
    expect(tapOpensRoom('/?social=room', menu)).toBe(false);
    expect(tapOpensRoom(7, menu)).toBe(false);
    expect(tapOpensRoom([], menu)).toBe(false);
    expect(tapOpensRoom({}, menu)).toBe(false);
    expect(tapOpensRoom({ type: 'deeplink', url: '/?social=room' }, menu)).toBe(false);
    expect(tapOpensRoom({ url: '/?social=room' }, menu)).toBe(false);
    expect(tapOpensRoom({ type: 'open-url' }, menu)).toBe(false);
    expect(tapOpensRoom({ type: 'open-url', url: 5 }, menu)).toBe(false);
    expect(tapOpensRoom({ type: 'open-url', url: { href: '/?social=room' } }, menu)).toBe(false);
    expect(tapOpensRoom({ type: 'open-url', url: ['/?social=room'] }, menu)).toBe(false);
  });

  it('says no, and does not throw, to a string that is not an address', () => {
    expect(tap('http://')).toBe(false);
    expect(tap('https://[')).toBe(false);
    expect(tap('')).toBe(false);
    // A page whose origin is opaque (a sandboxed frame, file://) cannot resolve a relative address.
    expect(tap('/?social=room', { origin: 'null' })).toBe(false);
  });
});
