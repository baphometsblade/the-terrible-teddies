import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// What the ladder says when the bar refuses, end to end: the real client over
// a Supabase that answers as the migrations do, so the line on screen is the
// one a player would read. The server's 'capped' is the ladder's own cap in
// three places here (a stranger drawn, a dare by code, a pal's deck) and two
// different caps at that, so where the dialog asked has to reach the words;
// SocialHouse.test.jsx keeps the rest of the dialog and mocks the client.
vi.mock('@/lib/supabase', () => ({ supabase: { rpc: vi.fn() } }));
vi.mock('@/lib/replay/client', () => ({ openReplay: vi.fn(), replayForMatch: vi.fn() }));
// The room has its own server calls and its own tests.
vi.mock('@/components/SocialRoom', () => ({ default: () => null }));
vi.mock('@/lib/productEvents', () => ({ trackProduct: vi.fn() }));

import SocialHouse from './SocialHouse';
import { supabase } from '@/lib/supabase';
import { SOCIAL_CONTEXT_REASONS, SOCIAL_REASONS } from '@/lib/social/client';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const standing = {
  ok: true, username: 'QA Bear', rating: 1100, peak_rating: 1100, tier: 'Getting Handsy',
  wins: 4, losses: 1, week_wins: 2, week_losses: 1, week_delta: 20, day_room: 60,
  code: 'abcdef1234', label: 'Saved deck', open_match: null,
};
const pal = { user_id: 'pal-1', username: 'Ada', tier: 'Getting Handsy' };
const weekRow = {
  place: 1, username: 'Ada', rating: 1200, tier: 'Getting Handsy', week_delta: 12, code: 'fedcba9876', is_me: false,
};
const card = {
  username: 'Ada', tier: 'Getting Handsy', rating: 1200, wins: 9, losses: 3, week_wins: 4, week_losses: 1, is_me: false,
};

// What the server answers, by function. A function nobody listed is a missing
// one (404), which is how a server without the migration answers.
let answers;
const rpc = async (name) => {
  if (!(name in answers)) return { data: null, error: { code: 'PGRST202', message: 'missing' }, status: 404 };
  const data = typeof answers[name] === 'function' ? answers[name]() : answers[name];
  return { data, error: null };
};

let host;
let root;

beforeEach(() => {
  answers = {
    my_social: standing,
    weekly_board: [],
    friends_board: [],
    friend_ghosts: [],
  };
  supabase.rpc.mockImplementation(rpc);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  supabase.rpc.mockReset();
});

const flush = async () => {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });
  }
};
const open = async (initialTab) => {
  await act(async () => {
    root.render(<SocialHouse onClose={() => {}} onStartBrawl={() => {}} initialTab={initialTab} />);
  });
  await flush();
};
const press = async (label) => {
  const button = [...host.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(label));
  expect(button, label).toBeTruthy();
  await act(async () => { button.click(); });
  await flush();
};
const type = async (id, value) => {
  const input = host.querySelector(`#${id}`);
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  await act(async () => {
    set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const status = () => host.querySelector('[role="status"]')?.textContent;

describe('what the ladder says when the bar refuses', () => {
  it('words a stranger already fought three times as that pair\'s weekly cap', async () => {
    answers.draw_ghost = { ok: false, reason: 'capped' };
    await open('brawl');
    await press('A stranger');
    expect(supabase.rpc).toHaveBeenCalledWith('draw_ghost', undefined);
    expect(status()).toBe(SOCIAL_CONTEXT_REASONS['ladder-queue'].capped);
    expect(status()).toMatch(/this week/);
  });

  it('words a dare the pair has had eight of today as the daily one', async () => {
    answers.open_challenge = { ok: false, reason: 'capped' };
    await open('brawl');
    await type('challenge-code', 'FEDCBA9876');
    await press('Take this code');
    expect(supabase.rpc).toHaveBeenCalledWith('open_challenge', { p_code: 'fedcba9876' });
    expect(status()).toBe(SOCIAL_CONTEXT_REASONS['ladder-challenge'].capped);
    expect(status()).toMatch(/in a day/);
  });

  it('words a pal\'s deck refused the same way, and a rival\'s', async () => {
    answers.friend_ghosts = [pal];
    answers.challenge_friend = { ok: false, reason: 'capped' };
    await open('brawl');
    await press('Ada');
    expect(supabase.rpc).toHaveBeenCalledWith('challenge_friend', { p_friend: 'pal-1', p_mode: 'ghost' });
    expect(status()).toBe(SOCIAL_CONTEXT_REASONS['ladder-challenge'].capped);

    // The week's board: a row opens that player's card, and "Have a go" is a dare by their code.
    answers.weekly_board = [weekRow];
    answers.public_card = [card];
    answers.open_challenge = { ok: false, reason: 'capped' };
    await act(async () => { root.unmount(); });
    root = createRoot(host);
    await open('week');
    await press('1');
    expect(supabase.rpc).toHaveBeenCalledWith('public_card', { p_code: 'fedcba9876' });
    await press('Have a go');
    expect(supabase.rpc).toHaveBeenCalledWith('open_challenge', { p_code: 'fedcba9876' });
    expect(status()).toBe(SOCIAL_CONTEXT_REASONS['ladder-challenge'].capped);
  });

  it('does not tell a player who walked away from nothing that a challenge is missing', async () => {
    answers.my_social = { ...standing, open_match: { match_id: 'm-1', rival_name: 'Ada' } };
    answers.forfeit_open_match = { ok: false, reason: 'missing' };
    await open('brawl');
    await press('Call it a loss');
    expect(status()).toBe(SOCIAL_CONTEXT_REASONS.forfeit.missing);
    expect(status()).not.toBe(SOCIAL_REASONS.missing);
  });

  it('keeps the shared line for a refusal the place has nothing narrower to say about', async () => {
    answers.open_challenge = { ok: false, reason: 'missing' };
    await open('brawl');
    await type('challenge-code', 'fedcba9876');
    await press('Take this code');
    expect(status()).toBe(SOCIAL_REASONS.missing);
  });

  it('says the ladder is not open, whatever was asked, when the server answers nothing', async () => {
    answers.draw_ghost = null;
    await open('brawl');
    await press('A stranger');
    expect(status()).toBe(SOCIAL_REASONS.unavailable);
  });
});
