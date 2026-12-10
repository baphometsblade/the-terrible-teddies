import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const tracked = vi.hoisted(() => []);
vi.mock('@/lib/productEvents', () => ({
  trackProduct: (name, props) => { tracked.push([name, props]); },
}));

const auth = vi.hoisted(() => ({ signUp: null, signInWithPassword: null }));
vi.mock('@/utils/supabaseClient', async (importOriginal) => ({
  ...(await importOriginal()),
  supabase: {
    auth: {
      signUp: (...args) => auth.signUp(...args),
      signInWithPassword: (...args) => auth.signInWithPassword(...args),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
  },
}));

import Auth from './Auth';
import { useGameStore } from '@/stores/gameStore';
import { SIGN_UP_SENT } from '@/lib/signUpCopy';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const ADDRESS = 'returning@example.com';
const PASSWORD = 'honeypot-9';

// Supabase's answers to a sign-up, as supabase-js hands them back: the auth
// server's JSON, every stamp from the server's own clock. While it wants
// addresses confirmed none has a session, and there are three:
// - a new address: the account just made, with its email identity, its link
//   stamped (confirmation_sent_at) milliseconds after the account was made
//   (created_at);
// - an address whose account was never confirmed: that account again, made
//   at its first sign-up, with its identity, and a fresh link stamped now;
// - an address with a confirmed account: no email, and a stand-in (a random
//   id, every stamp now, no identities), so that the answer cannot tell
//   anyone the address is registered.
// With confirmations off a new address is signed straight in: a session, and
// no link at all.
const SENT = '2026-12-10T15:33:46.818716123Z';
const ID = '6f1d2c3b-8a4e-4f60-9b1a-2c7d5e8f9a01';
const account = ({ made, ...stamps }) => ({
  id: ID, aud: 'authenticated', role: 'authenticated', email: ADDRESS, phone: '',
  app_metadata: { provider: 'email', providers: ['email'] },
  user_metadata: { email: ADDRESS, email_verified: false, phone_verified: false, sub: ID },
  identities: [{
    identity_id: '0c9e8d7f-1a2b-4c3d-8e4f-5a6b7c8d9e0f', id: ID, user_id: ID, provider: 'email', email: ADDRESS,
    identity_data: { email: ADDRESS, email_verified: false, phone_verified: false, sub: ID },
    last_sign_in_at: made, created_at: made, updated_at: made,
  }],
  created_at: made,
  updated_at: '2026-12-10T15:33:46.819204Z',
  is_anonymous: false,
  ...stamps,
});
const NEW_ADDRESS = { user: account({ made: '2026-12-10T15:33:46.806402Z', confirmation_sent_at: SENT }), session: null };
// Signed up four minutes before, and never confirmed.
const UNCONFIRMED = { user: account({ made: '2026-12-10T15:29:41.250733Z', confirmation_sent_at: SENT }), session: null };
const CONFIRMED = {
  user: {
    id: '9d4b7e2a-5c1f-4a8e-b3d6-7f0e1a2b3c4d', aud: 'authenticated', role: '', email: ADDRESS, phone: '',
    confirmation_sent_at: SENT, app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: {},
    identities: [], created_at: SENT, updated_at: SENT, is_anonymous: false,
  },
  session: null,
};
const signedIn = account({
  made: '2026-12-10T15:33:46.806402Z',
  email_confirmed_at: '2026-12-10T15:33:46.811207933Z',
  confirmed_at: '2026-12-10T15:33:46.811207933Z',
  last_sign_in_at: '2026-12-10T15:33:46.824671Z',
});
const CONFIRMATIONS_OFF = {
  user: signedIn,
  session: {
    access_token: 'eyJhbGciOiJIUzI1NiJ9.e30.c2ln', token_type: 'bearer', expires_in: 3600,
    expires_at: 1796920426, refresh_token: 'v7k2m9q4x1', user: signedIn,
  },
};
const answer = (data) => async () => ({ data, error: null });

let host;
let root;
const mount = async () => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(<Auth onPractice={() => {}} />));
};
const unmount = async () => {
  await act(async () => root.unmount());
  host.remove();
};

beforeEach(async () => {
  tracked.length = 0;
  auth.signUp = vi.fn(answer(CONFIRMED));
  auth.signInWithPassword = vi.fn(async () => ({ data: {}, error: null }));
  // A device a hand was played on, whose save nobody owns: Sign Up leads,
  // and Enter signs up.
  useGameStore.setState({ ownerUserId: null, totalBattles: 1 });
  await mount();
});

afterEach(unmount);

const setValue = (input, value) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
};
const email = () => host.querySelector('#auth-email');
const password = () => host.querySelector('#auth-password');
const button = (name) => [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === name);
const signUps = () => tracked.filter(([name]) => name === 'signup');
const panelText = () => host.querySelector('h2').nextElementSibling.textContent.replace(/\s+/g, ' ').trim();

// The fields filled and Enter pressed, which after a hand is Sign Up.
const signUp = async () => {
  await act(async () => {
    setValue(email(), ADDRESS);
    setValue(password(), PASSWORD);
  });
  await act(async () => { host.querySelector('form').requestSubmit(); });
  // The count goes through a module loaded on demand.
  await act(async () => { await vi.dynamicImportSettled(); });
};
// The same on a fresh screen, the server answering with `data`.
const signUpAnswered = async (data) => {
  await unmount();
  await mount();
  auth.signUp = vi.fn(answer(data));
  await signUp();
};
// The new address's answer without one of its fields.
const without = (field) => {
  const { [field]: _, ...rest } = NEW_ADDRESS.user;
  return { user: rest, session: null };
};

describe('a sign-up the server wants confirmed', () => {
  it('is counted once for a new address: this sign-up made the account', async () => {
    await signUpAnswered(NEW_ADDRESS);
    expect(auth.signUp).toHaveBeenCalledTimes(1);
    expect(host.querySelector('h2')?.textContent).toBe('Check your email');
    expect(signUps()).toEqual([['signup', expect.objectContaining({ after_practice: true })]]);
  });

  // Supabase answers another sign-up for an address whose account was never
  // confirmed with that account, its identity and a fresh link. Counted, one
  // player would be two sign-ups in practice-first's funnel. Only the
  // account's age tells it from a new one, read off the server's stamps: the
  // soonest the server sends an address another link is a minute after the
  // last one, so the soonest repeat is on an account a minute old.
  it('is not counted again for an address whose account was never confirmed', async () => {
    const soonest = { user: { ...UNCONFIRMED.user, created_at: '2026-12-10T15:32:46.818716Z' }, session: null };
    for (const data of [UNCONFIRMED, soonest]) {
      await signUpAnswered(data);
      expect(host.querySelector('h2')?.textContent).toBe('Check your email');
    }
    expect(signUps()).toEqual([]);
  });

  it('is not counted for an address with a confirmed account: the answer is a stand-in, and nothing was made', async () => {
    await signUp();
    expect(auth.signUp).toHaveBeenCalledTimes(1);
    expect(host.querySelector('h2')?.textContent).toBe('Check your email');
    expect(signUps()).toEqual([]);
  });

  // No link and no stamp for one: the session says the account was made.
  it('is counted when confirmations are off and the answer signs the player straight in', async () => {
    await signUpAnswered(CONFIRMATIONS_OFF);
    expect(signUps()).toEqual([['signup', expect.objectContaining({ after_practice: true })]]);
  });

  // An answer missing either stamp, or with one that does not read as a
  // time, cannot tell a new account from an old one. It is not counted,
  // rather than count one player twice. The panel still comes up.
  it('is not counted when the answer cannot say how old the account is', async () => {
    const unreadable = (stamps) => ({ user: { ...NEW_ADDRESS.user, ...stamps }, session: null });
    for (const data of [
      without('created_at'), without('confirmation_sent_at'), unreadable({ confirmation_sent_at: null }),
      unreadable({ created_at: 'yesterday' }), unreadable({ confirmation_sent_at: '' }),
    ]) {
      await signUpAnswered(data);
      expect(host.querySelector('h2')?.textContent).toBe('Check your email');
    }
    expect(signUps()).toEqual([]);
  });

  // The three answers differ, and the panel must not: a screen that told
  // them apart would tell anyone who typed an address whether it is
  // registered here.
  it('says the same whatever the answer: a new or unconfirmed address has a link, a confirmed account gets no email and signs in', async () => {
    const words = [];
    for (const data of [NEW_ADDRESS, UNCONFIRMED, CONFIRMED]) {
      await signUpAnswered(data);
      expect(host.querySelector('h2')?.textContent).toBe('Check your email');
      words.push(panelText());
    }
    expect(words).toEqual(Array(3).fill(`${SIGN_UP_SENT.lead} ${ADDRESS} ${SIGN_UP_SENT.sent} ${SIGN_UP_SENT.taken}`));
  });

  it('goes back to Sign In for the same address, ready for its password', async () => {
    await signUp();
    await act(async () => { button('Back to sign in').click(); });
    expect(email().value).toBe(ADDRESS);
    const signIn = button('Sign In');
    expect(signIn.type).toBe('submit');
    expect(signIn.className).toMatch(/\bbtn-brass\b/);
    expect(document.activeElement).toBe(password());
    // Enter from there signs in to that address, and does not sign up again.
    await act(async () => { host.querySelector('form').requestSubmit(); });
    expect(auth.signInWithPassword).toHaveBeenCalledWith({ email: ADDRESS, password: PASSWORD });
    expect(auth.signUp).toHaveBeenCalledTimes(1);
  });
});
