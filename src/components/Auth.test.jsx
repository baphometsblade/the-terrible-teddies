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

// What Supabase answers a sign-up while it wants addresses confirmed: no
// session, and the user. For a new address that user has an identity and an
// email is sent. For an address that already has a confirmed account no
// email is sent, and the user is a stand-in whose identities are empty, so
// that the answer cannot tell anyone the address is registered.
const answer = ({ identities = [], session = null } = {}) => async () => ({
  data: { user: { id: 'stand-in', email: ADDRESS, identities }, session },
  error: null,
});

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
  auth.signUp = vi.fn(answer());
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

describe('a sign-up the server wants confirmed', () => {
  it('is not counted as a sign-up when the answer made no account', async () => {
    await signUp();
    expect(auth.signUp).toHaveBeenCalledTimes(1);
    expect(host.querySelector('h2')?.textContent).toBe('Check your email');
    expect(signUps()).toEqual([]);
  });

  it('is counted when the answer made the address an identity', async () => {
    auth.signUp = vi.fn(answer({ identities: [{ provider: 'email' }] }));
    await signUp();
    expect(signUps()).toEqual([['signup', expect.objectContaining({ after_practice: true })]]);
  });

  it('is counted when the answer signed the player straight in', async () => {
    auth.signUp = vi.fn(answer({ session: { access_token: 'token' } }));
    await signUp();
    expect(signUps()).toHaveLength(1);
  });

  // The two answers are alike on purpose: a screen that told them apart
  // would tell anyone who typed an address that it is registered here.
  it('says the same either way: a new or unconfirmed address has a link, a confirmed account gets no email and signs in', async () => {
    await signUp();
    const words = panelText();
    expect(words).toBe(`${SIGN_UP_SENT.lead} ${ADDRESS} ${SIGN_UP_SENT.sent} ${SIGN_UP_SENT.taken}`);

    await unmount();
    await mount();
    auth.signUp = vi.fn(answer({ identities: [{ provider: 'email' }] }));
    await signUp();
    expect(host.querySelector('h2')?.textContent).toBe('Check your email');
    expect(panelText()).toBe(words);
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
