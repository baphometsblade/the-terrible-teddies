import { describe, expect, it } from 'vitest';
import { scrubPath, scrubPostHogEvent, scrubStoredAddresses, scrubUrl } from './posthogScrub';

// What posthog-js 1.404 attaches to an event, by the names it uses
// (node_modules/posthog-js/lib/src/utils/event-utils.js, session-props.js,
// page-view.js, posthog-persistence.js), with the codes a shared link and a
// confirmation landing put in the address. Every expected value is written
// out by hand.
const ORIGIN = 'https://teddies.example';
const UUID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const TOKENS = '#access_token=eyJhbGciOi.JWT.SIG&refresh_token=rt_secret&type=signup';
const LANDING = `${ORIGIN}/?friend=inv12345&duel=DUELCODE&utm_source=share&utm_medium=pull&gclid=G1${TOKENS}`;
const UID = '11111111-2222-3333-4444-555555555555';

describe('scrubUrl', () => {
  it.each([
    // The page's own address: its origin, its first path segment, its utm tags.
    [`${ORIGIN}/?friend=inv12345&duel=DUELCODE`, `${ORIGIN}/`],
    [`${ORIGIN}/?pub=PUB12345&replay=rp12345678&slip=${UUID}`, `${ORIGIN}/`],
    [`${ORIGIN}/${TOKENS}`, `${ORIGIN}/`],
    [`${ORIGIN}/?purchase=success&session_id=cs_test_a1b2c3`, `${ORIGIN}/`],
    [`${ORIGIN}/duel/a1b2c3d4e5`, `${ORIGIN}/duel`],
    [`${ORIGIN}/slip/${UUID}/extra?x=1#y`, `${ORIGIN}/slip`],
    [`${ORIGIN}/?friend=inv12345&utm_source=share&utm_medium=pull`, `${ORIGIN}/?utm_source=share&utm_medium=pull`],
    [LANDING, `${ORIGIN}/?utm_source=share&utm_medium=pull`],
    // Anywhere else: the origin and nothing more.
    ['https://www.google.com/search?q=terrible+teddies#top', 'https://www.google.com'],
    ['https://someone:hunter2@elsewhere.example:8443/inbox/42?id=7', 'https://elsewhere.example:8443'],
    ['http://teddies.example/duel/a1b2c3d4e5', 'http://teddies.example'],
  ])('%s leaves as %s', (input, expected) => {
    expect(scrubUrl(input, ORIGIN)).toBe(expected);
  });

  it.each([
    ['not a url'], [''], ['   '], ['/duel/a1b2c3d4e5'], ['duel/a1b2c3d4e5'],
    ['javascript:alert(1)'], ['android-app://com.google.android.gm/'], ['data:text/html,hi'],
    [42], [null], [undefined], [{}], [[`${ORIGIN}/`]],
  ])('drops %j, which is no address it can read', (input) => {
    expect(scrubUrl(input, ORIGIN)).toBeUndefined();
  });

  it('keeps only the origin of every address when it has no page origin to compare with', () => {
    expect(scrubUrl(`${ORIGIN}/duel/a1b2c3d4e5?utm_source=share`)).toBe(ORIGIN);
    expect(scrubUrl(`${ORIGIN}/duel/a1b2c3d4e5`, 'not an origin')).toBe(ORIGIN);
  });
});

describe('scrubPath', () => {
  it.each([
    ['/duel/a1b2c3d4e5', '/duel'],
    [`/slip/${UUID}/extra`, '/slip'],
    ['/', '/'],
    ['/?friend=inv12345', '/'],
  ])('%s leaves as %s', (input, expected) => {
    expect(scrubPath(input)).toBe(expected);
  });

  it.each([[''], ['duel/a1b2c3d4e5'], [42], [null], [undefined]])('drops %j', (input) => {
    expect(scrubPath(input)).toBeUndefined();
  });
});

describe('scrubPostHogEvent', () => {
  it('takes the codes, the tokens and the path code out of a product event', () => {
    const event = {
      uuid: 'e1',
      event: 'practice_start',
      properties: {
        $os: 'Linux',
        $current_url: LANDING,
        $host: 'teddies.example',
        $pathname: '/',
        $referrer: `${ORIGIN}/duel/a1b2c3d4e5`,
        $referring_domain: 'teddies.example',
        utm_source: 'share',
        utm_medium: 'pull',
        utm_campaign: null,
        gclid: 'G1',
        fbclid: null,
        li_fat_id: null,
        gad_source: null,
        mc_cid: null,
        _kx: null,
        $search_engine: 'google',
        ph_keyword: 'terrible teddies',
        $session_entry_url: LANDING,
        $session_entry_referrer: `${ORIGIN}/duel/a1b2c3d4e5`,
        $session_entry_referring_domain: 'teddies.example',
        $session_entry_host: 'teddies.example',
        $session_entry_pathname: '/',
        $session_entry_utm_source: 'share',
        $session_entry_gclid: 'G1',
        $session_entry_ph_keyword: 'terrible teddies',
        $prev_pageview_pathname: `/slip/${UUID}`,
        token: 'phc_test',
        distinct_id: 'anon-1',
        $session_id: 's1',
        first: true,
        via: 'duel',
      },
    };
    expect(scrubPostHogEvent(event, ORIGIN)).toEqual({
      uuid: 'e1',
      event: 'practice_start',
      properties: {
        $os: 'Linux',
        $current_url: `${ORIGIN}/?utm_source=share&utm_medium=pull`,
        $host: 'teddies.example',
        $pathname: '/',
        $referrer: `${ORIGIN}/duel`,
        $referring_domain: 'teddies.example',
        utm_source: 'share',
        utm_medium: 'pull',
        utm_campaign: null,
        $search_engine: 'google',
        $session_entry_url: `${ORIGIN}/?utm_source=share&utm_medium=pull`,
        $session_entry_referrer: `${ORIGIN}/duel`,
        $session_entry_referring_domain: 'teddies.example',
        $session_entry_host: 'teddies.example',
        $session_entry_pathname: '/',
        $session_entry_utm_source: 'share',
        $prev_pageview_pathname: '/slip',
        token: 'phc_test',
        distinct_id: 'anon-1',
        $session_id: 's1',
        first: true,
        via: 'duel',
      },
    });
  });

  // identify() sends the address the device first arrived on, and this
  // session's, as person properties ($set_once) beside the event's own.
  it('scrubs the person properties an identify carries', () => {
    const timestamp = new Date('2026-12-10T12:00:00Z');
    const event = {
      uuid: 'e2',
      event: '$identify',
      properties: {
        $current_url: `${ORIGIN}/`,
        distinct_id: UID,
        $anon_distinct_id: 'anon-1',
        token: 'phc_test',
        $referrer: '$direct',
      },
      $set: {},
      $set_once: {
        $initial_referrer: `${ORIGIN}/duel/a1b2c3d4e5`,
        $initial_referring_domain: 'teddies.example',
        $initial_current_url: `${ORIGIN}/?slip=${UUID}&utm_source=share${TOKENS}`,
        $initial_host: 'teddies.example',
        $initial_pathname: '/',
        $initial_utm_source: 'share',
        $initial_utm_medium: null,
        $initial_gclid: null,
        $initial__kx: null,
        $initial_ph_keyword: 'teddies',
        $referrer: 'https://www.google.com/search?q=teddies',
        $current_url: LANDING,
        $pathname: '/',
        utm_source: 'share',
        gclid: 'G1',
      },
      timestamp,
    };
    const out = scrubPostHogEvent(event, ORIGIN);
    expect(out).toEqual({
      uuid: 'e2',
      event: '$identify',
      properties: {
        $current_url: `${ORIGIN}/`,
        distinct_id: UID,
        $anon_distinct_id: 'anon-1',
        token: 'phc_test',
        $referrer: '$direct',
      },
      $set: {},
      $set_once: {
        $initial_referrer: `${ORIGIN}/duel`,
        $initial_referring_domain: 'teddies.example',
        $initial_current_url: `${ORIGIN}/?utm_source=share`,
        $initial_host: 'teddies.example',
        $initial_pathname: '/',
        $initial_utm_source: 'share',
        $initial_utm_medium: null,
        $referrer: 'https://www.google.com',
        $current_url: `${ORIGIN}/?utm_source=share&utm_medium=pull`,
        $pathname: '/',
        utm_source: 'share',
      },
      timestamp,
    });
    expect(out.timestamp).toBe(timestamp);
  });

  it('scrubs $set and $set_once sent inside the properties, and the stored first visit', () => {
    const event = {
      event: '$set',
      properties: {
        token: 'phc_test',
        $set: { $current_url: LANDING, plan: 'regular' },
        $set_once: { $initial_current_url: LANDING, $initial_referrer: '$direct' },
        $initial_person_info: { r: `${ORIGIN}/duel/a1b2c3d4e5`, u: LANDING },
      },
    };
    expect(scrubPostHogEvent(event, ORIGIN)).toEqual({
      event: '$set',
      properties: {
        token: 'phc_test',
        $set: { $current_url: `${ORIGIN}/?utm_source=share&utm_medium=pull`, plan: 'regular' },
        $set_once: { $initial_current_url: `${ORIGIN}/?utm_source=share&utm_medium=pull`, $initial_referrer: '$direct' },
        $initial_person_info: { r: `${ORIGIN}/duel`, u: `${ORIGIN}/?utm_source=share&utm_medium=pull` },
      },
    });
  });

  // An address one level down, as posthog's own web-vitals capture nests it,
  // and a property named like an address that a later SDK might add.
  it('reads any property named like an address as one, at any depth', () => {
    const event = {
      event: '$web_vitals',
      properties: {
        token: 'phc_test',
        $web_vitals_LCP_event: { name: 'LCP', value: 1200, $current_url: LANDING },
        $exit_url: `${ORIGIN}/duel/a1b2c3d4e5`,
        $exit_pathname: `/slip/${UUID}`,
        $exit_referrer: 'https://www.google.com/search?q=teddies',
      },
    };
    expect(scrubPostHogEvent(event, ORIGIN)).toEqual({
      event: '$web_vitals',
      properties: {
        token: 'phc_test',
        $web_vitals_LCP_event: { name: 'LCP', value: 1200, $current_url: `${ORIGIN}/?utm_source=share&utm_medium=pull` },
        $exit_url: `${ORIGIN}/duel`,
        $exit_pathname: '/slip',
        $exit_referrer: 'https://www.google.com',
      },
    });
  });

  it('drops an address it cannot read rather than send it', () => {
    const event = {
      event: 'x',
      properties: {
        token: 'phc_test',
        $current_url: 'not a url',
        $referrer: 42,
        $pathname: null,
        $initial_person_info: { r: '$direct', u: 'garbage' },
      },
    };
    expect(scrubPostHogEvent(event, ORIGIN)).toEqual({
      event: 'x',
      properties: { token: 'phc_test', $initial_person_info: { r: '$direct' } },
    });
  });

  it('leaves the event it was handed as it was', () => {
    const event = {
      event: '$identify',
      properties: { $current_url: LANDING, token: 'phc_test' },
      $set_once: { $initial_current_url: LANDING },
    };
    const before = structuredClone(event);
    scrubPostHogEvent(event, ORIGIN);
    expect(event).toEqual(before);
  });

  // A throw inside posthog's before_send loses the event and reaches the
  // app's own call. A property that cannot even be read is dropped, and the
  // rest of the event still goes.
  it('never throws, and never sends an address it could not scrub', () => {
    const properties = { token: 'phc_test', first: true };
    Object.defineProperty(properties, '$current_url', {
      enumerable: true,
      get() { throw new Error('unreadable'); },
    });
    let out;
    expect(() => { out = scrubPostHogEvent({ event: 'x', properties }, ORIGIN); }).not.toThrow();
    expect(out).toEqual({ event: 'x', properties: { token: 'phc_test', first: true } });

    for (const odd of [null, undefined, 'x', 7]) {
      expect(scrubPostHogEvent(odd, ORIGIN)).toBe(odd);
    }
    expect(scrubPostHogEvent({ event: 'x', properties: 'odd' }, ORIGIN)).toEqual({ event: 'x', properties: 'odd' });
  });

  it('does not send an event it cannot read at all, and does not throw', () => {
    const unreadable = new Proxy({}, {
      getPrototypeOf() { throw new Error('unreadable'); },
      ownKeys() { throw new Error('unreadable'); },
    });
    let out;
    expect(() => { out = scrubPostHogEvent(unreadable, ORIGIN); }).not.toThrow();
    expect(out).toBeNull();
  });
});

// What the SDK keeps on the device, by the SDK's own accessors. The real SDK
// is held to it in posthogStorage.test.js; this is the part with no SDK in it.
describe('scrubStoredAddresses', () => {
  const clientWith = (kept, session = {}) => {
    const persistence = { props: { ...kept } };
    const sessionPersistence = { props: { ...session } };
    const calls = [];
    const over = (store, set, drop) => ({
      [set]: (values) => { calls.push([set, values]); Object.assign(store.props, values); },
      [drop]: (name) => { calls.push([drop, name]); delete store.props[name]; },
    });
    return {
      calls,
      persistence,
      sessionPersistence,
      ...over(persistence, 'register', 'unregister'),
      ...over(sessionPersistence, 'register_for_session', 'unregister_for_session'),
    };
  };
  const SESSID = [1, 's1', 1];

  it('rewrites the addresses it finds, drops what it cannot keep, and leaves the rest', () => {
    const client = clientWith({
      distinct_id: 'anon-1',
      $sesid: SESSID,
      $initial_person_info: { r: `${ORIGIN}/duel/a1b2c3d4e5`, u: LANDING },
      $client_session_props: { sessionId: 's1', props: { r: '$direct', u: `${ORIGIN}/?slip=${UUID}` } },
    }, {
      utm_source: 'share', utm_medium: null, gclid: 'G1', fbclid: null, ph_keyword: 'teddies', $referrer: `${ORIGIN}/slip/${UUID}`,
    });
    scrubStoredAddresses(client, ORIGIN);
    expect(client.persistence.props).toEqual({
      distinct_id: 'anon-1',
      $sesid: SESSID,
      $initial_person_info: { r: `${ORIGIN}/duel`, u: `${ORIGIN}/?utm_source=share&utm_medium=pull` },
      $client_session_props: { sessionId: 's1', props: { r: '$direct', u: `${ORIGIN}/` } },
    });
    expect(client.sessionPersistence.props).toEqual({ utm_source: 'share', utm_medium: null, $referrer: `${ORIGIN}/slip` });
  });

  // It runs with every event: a write each time would be a write to the
  // device each time.
  it('writes nothing when there is nothing left to clean', () => {
    const client = clientWith(
      { distinct_id: 'anon-1', $sesid: SESSID, $initial_person_info: { r: `${ORIGIN}/duel/a1b2c3d4e5`, u: LANDING }, $stored_person_properties: {} },
      { utm_source: 'share', $referrer: '$direct' },
    );
    scrubStoredAddresses(client, ORIGIN);
    expect(client.calls).toHaveLength(1);
    scrubStoredAddresses(client, ORIGIN);
    expect(client.calls).toHaveLength(1);
  });

  // posthog tells its present shape from an older one by the `r` being there,
  // and reads no address out of the older one.
  it('keeps the place of a session\'s referrer it cannot read', () => {
    const client = clientWith({
      $client_session_props: { sessionId: 's1', props: { r: 'android-app://com.google.android.gm/', u: LANDING } },
    });
    scrubStoredAddresses(client, ORIGIN);
    expect(client.persistence.props.$client_session_props.props).toEqual({
      r: null, u: `${ORIGIN}/?utm_source=share&utm_medium=pull`,
    });
  });

  it('never throws, and cleans what it can', () => {
    for (const odd of [null, undefined, {}, { persistence: null }, { persistence: { props: 'odd' } }]) {
      expect(() => scrubStoredAddresses(odd, ORIGIN)).not.toThrow();
    }
    const client = clientWith({ $exit_url: LANDING, $initial_person_info: { r: '$direct', u: LANDING } }, { $referrer: LANDING });
    const { register } = client;
    client.register = (values) => {
      if ('$exit_url' in values) throw new Error('no room');
      register(values);
    };
    expect(() => scrubStoredAddresses(client, ORIGIN)).not.toThrow();
    const clean = `${ORIGIN}/?utm_source=share&utm_medium=pull`;
    expect(client.persistence.props.$initial_person_info.u).toBe(clean);
    expect(client.sessionPersistence.props.$referrer).toBe(clean);
  });
});
