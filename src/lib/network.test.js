import { describe, it, expect } from 'vitest';
import {
  isTransportFailure,
  playerFacingError,
  readOnline,
  noticeForTransition,
  OFFLINE_NOTICE,
  ONLINE_NOTICE,
} from './network';

describe('transport failures', () => {
  it('recognises the browser’s fetch failures and a retryable auth error', () => {
    expect(isTransportFailure(new TypeError('Failed to fetch'))).toBe(true);
    expect(isTransportFailure({ name: 'TypeError', message: 'Load failed' })).toBe(true);
    expect(isTransportFailure({ name: 'AuthRetryableFetchError', message: 'offline' })).toBe(true);
    expect(isTransportFailure({ message: 'NetworkError when attempting to fetch resource.' })).toBe(true);
    // A database call that ran out of time (restDeadline.js), as postgrest-js
    // hands it over.
    expect(isTransportFailure({ code: '', message: 'AbortError: The request timed out.' })).toBe(true);
  });

  it('leaves timeouts, server sentences and programming errors alone', () => {
    expect(isTransportFailure({ name: 'AbortError', message: 'The operation was aborted.' })).toBe(false);
    expect(isTransportFailure({ name: 'Error', message: 'You already have the Starter pack', status: 409 })).toBe(false);
    expect(isTransportFailure(new TypeError('cards.find is not a function'))).toBe(false);
    expect(isTransportFailure(null)).toBe(false);
    expect(isTransportFailure('Failed to fetch')).toBe(false);
    // The database gave up on the statement: it answered, and nothing landed.
    expect(isTransportFailure({ code: '57014', message: 'canceling statement due to statement timeout' })).toBe(false);
  });

  it('rewrites a transport failure, and keeps what the game itself said', () => {
    expect(playerFacingError(new TypeError('Failed to fetch'), 'Please try again.')).toBe(
      'Couldn’t reach the server. Nothing was changed.',
    );
    // What redirectToCheckout throws: its own sentence, or the checkout
    // function's, with the status and the function's code beside it.
    expect(playerFacingError(new Error('Checkout is taking too long to start.'), 'Please try again.')).toBe(
      'Checkout is taking too long to start.',
    );
    const refused = Object.assign(new Error('You already have the Starter pack'), { status: 409, code: 'already_purchased' });
    expect(playerFacingError(refused, 'Please try again.')).toBe('You already have the Starter pack');
    for (const nothing of [{}, null, undefined, 'a string', new Error('')]) {
      expect(playerFacingError(nothing, 'Please try again.')).toBe('Please try again.');
    }
  });
});

// What the player reads is decided on the code. A sentence our own SQL raised
// is theirs; whatever Postgres, PostgREST or the gateway says of itself is not.
describe('what a player is told of a database error', () => {
  const FALLBACK = 'Failed to load leaderboard';
  const ENDED = 'Your session ended. Sign in again.';

  it.each([
    ['57014', 'canceling statement due to statement timeout'],
    ['42501', 'permission denied for function list_friends'],
    ['PGRST002', 'Could not query the database for the schema cache. Retrying.'],
    ['PGRST003', 'Timed out acquiring connection from connection pool.'],
    ['53300', 'remaining connection slots are reserved'],
    ['08006', 'Connection to the server was lost'],
    ['23505', 'duplicate key value violates unique constraint "players_pkey"'],
    ['PGRST116', 'JSON object requested, multiple (or no) rows returned'],
  ])('%s "%s" is not for them, read or write', (code, message) => {
    const error = { code, message, details: null, hint: null };
    expect(playerFacingError(error, FALLBACK)).toBe(FALLBACK);
    expect(playerFacingError(error, FALLBACK, { writes: true })).toBe(FALLBACK);
  });

  it.each([
    ['PGRST301', 'JWT expired'],
    ['PGRST303', 'JWT expired'],
    ['PGRST302', 'Anonymous access is disabled'],
    ['PT401', 'not signed in'],
    ['P0001', 'Unauthorized: must be signed in to set a username'],
  ])('%s "%s" is a session that ended', (code, message) => {
    expect(playerFacingError({ code, message }, FALLBACK)).toBe(ENDED);
  });

  it.each([
    ['P0001', 'That name is spoken for'],
    ['P0001', 'Username must be 2 to 20 characters'],
    ['22023', 'Deck must be 10 cards'],
    ['PT400', 'Gang tag must be 3 or 4 letters'],
  ])('%s "%s" is our own rule, in its own words', (code, message) => {
    expect(playerFacingError({ code, message }, FALLBACK)).toBe(message);
  });

  // Raised for the client to read, or for a caller no player can be.
  it.each([
    ['22023', 'bad nonce'],
    ['PT403', 'already owned'],
    ['P0001', 'Unknown rate limit action: publish'],
    ['P0001', 'Unauthorized: cannot modify another user'],
  ])('%s "%s" is a word between programs', (code, message) => {
    expect(playerFacingError({ code, message }, FALLBACK)).toBe(FALLBACK);
  });

  it('a pace refusal says to wait', () => {
    expect(playerFacingError({ code: 'PT429', message: 'slow down' }, FALLBACK)).toBe('Too many tries. Wait a while, then try again.');
  });

  // The account may be gone and only the answer lost.
  it('a write nobody answered is never told that nothing changed', () => {
    const unheard = 'No answer from the server. Check before you try again.';
    for (const error of [
      new TypeError('Failed to fetch'),
      { code: '', message: 'TypeError: Load failed' },
      { code: '', message: 'AbortError: The request timed out.' },
      { message: 'no Route matched with those values' },
      { message: '<html><head><title>504 Gateway Time-out</title></head></html>' },
    ]) {
      expect(playerFacingError(error, 'Nothing was changed.', { writes: true })).toBe(unheard);
    }
    // A gateway's own words are no better for a read, which has changed nothing.
    expect(playerFacingError({ message: 'no Route matched with those values' }, FALLBACK)).toBe(FALLBACK);
  });
});

describe('connectivity notices', () => {
  it('reads online as the default when the browser has not said otherwise', () => {
    expect(typeof readOnline()).toBe('boolean');
  });

  it('announces offline at boot, and never “back online” for a page that loaded online', () => {
    expect(noticeForTransition(true, false, { boot: true })).toBe(OFFLINE_NOTICE);
    expect(noticeForTransition(true, true, { boot: true })).toBeNull();
  });

  it('announces a real change, and stays quiet when nothing changed', () => {
    expect(noticeForTransition(true, false)).toEqual(OFFLINE_NOTICE);
    expect(noticeForTransition(false, true)).toEqual(ONLINE_NOTICE);
    expect(noticeForTransition(false, false)).toBeNull();
    expect(OFFLINE_NOTICE.lingerMs).toBe(0);
    expect(ONLINE_NOTICE.lingerMs).toBeGreaterThan(0);
  });
});
