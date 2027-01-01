import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MotionGlobalConfig } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/utils/supabaseClient', () => ({
  supabase: { rpc: vi.fn(), auth: { signOut: vi.fn() } },
}));
vi.mock('@/utils/analytics', () => ({
  default: { reset: vi.fn(), track: vi.fn() },
  dropQueuedAnalytics: vi.fn(),
  initializePostHog: vi.fn(),
}));
vi.mock('@/lib/push/client', () => ({
  browserCanPush: vi.fn(() => true),
  disablePushSubscription: vi.fn(),
  enablePushSubscription: vi.fn(),
  loadNotificationPrefs: vi.fn(async () => ({ ok: false })),
  needsHomeScreen: vi.fn(() => false),
  pushConfigured: vi.fn(() => false),
  releasePushForSignOut: vi.fn(),
  saveNotificationPrefs: vi.fn(),
}));

import Settings from './Settings';
import { HOUSE_RULES, writeHouseRule } from '@/lib/houseRules';
import { useGameStore } from '@/stores/gameStore';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// A setting is looked for by what it does. The jokes are welcome, one line
// down: a player hunting for the music volume cannot be asked to guess that it
// is filed under "In your ear".

let host;
let root;

beforeEach(async () => {
  localStorage.clear();
  MotionGlobalConfig.skipAnimations = true;
  useGameStore.setState({ sfxVolume: 0.55, musicVolume: 0.3, masterVolume: 0.8 });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  MotionGlobalConfig.skipAnimations = false;
});

const open = async () => { await act(async () => { root.render(<Settings onClose={vi.fn()} />); }); };
const press = async (element) => { await act(async () => { element.click(); }); };

const nameOf = (el) => el.getAttribute('aria-label')
  ?? (el.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean)
    .map((id) => host.querySelector(`#${id}`)?.textContent ?? '').join(' ');
const named = (selector, name) => [...host.querySelectorAll(selector)].filter((el) => name.test(nameOf(el)));
const button = (name) => [...host.querySelectorAll('button')].find((el) => name.test(el.textContent.trim()));

describe('a setting is named for what it does', () => {
  it('the music switch, the two volumes and the text size answer to those words', async () => {
    await open();
    expect(named('[role="switch"]', /^music$/i)).toHaveLength(1);
    expect(named('input[type="range"]', /^master volume$/i)).toHaveLength(1);
    expect(named('input[type="range"]', /^effects volume$/i)).toHaveLength(1);
    expect(named('input[type="range"]', /^music volume$/i)).toHaveLength(1);
    const size = named('[role="group"]', /^text size$/i);
    expect(size).toHaveLength(1);
    // The words on the screen, not only the ones a screen reader is given.
    expect(size[0].closest('section').querySelector('h3').textContent).toBe('Text size');
  });

  it('every line under a name says what the setting changes', async () => {
    await open();
    const line = (id) => host.querySelector(`#${id}`)?.textContent ?? '';
    expect(line('setting-music-desc')).toMatch(/band/);
    expect(line('setting-sfx-volume-desc')).toMatch(/slap/);
    expect(line('setting-music-volume-desc')).toMatch(/band/);
    expect(line('setting-text-size-desc')).toMatch(/writing/);
    // Every control that points at a description has one to read.
    for (const el of host.querySelectorAll('[aria-describedby]')) {
      expect(line(el.getAttribute('aria-describedby')), el.outerHTML.slice(0, 80)).not.toBe('');
    }
  });
});

describe('a volume says how loud it is', () => {
  it('prints its percentage and fills its track to it', async () => {
    await open();
    const [effects] = named('input[type="range"]', /^effects volume$/i);
    const [music] = named('input[type="range"]', /^music volume$/i);
    expect(effects.style.getPropertyValue('--fill')).toBe('55%');
    expect(effects.getAttribute('aria-valuetext')).toBe('55%');
    expect(effects.closest('label').textContent).toContain('55%');
    expect(music.style.getPropertyValue('--fill')).toBe('30%');
    expect(music.closest('label').textContent).toContain('30%');
  });

  it('draws the filled part, over a track that can be seen on the panel', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');
    const part = (name) => css.match(new RegExp(`\\.mixer-range::${name}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
    // Chrome and Safari have no filled part of their own, so the track is
    // painted up to --fill; Firefox has one.
    expect(part('-webkit-slider-runnable-track')).toContain('var(--fill');
    expect(part('-moz-range-progress')).toContain('#fbbf24');

    const luminance = (hex) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
        .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a, b) => {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    const track = css.match(/--mixer-track:\s*(#[0-9a-f]{6})/i)[1];
    // The lightest the panel under it gets (the top of .panel-glass), and the
    // brass that fills it.
    expect(ratio(track, '#36281e')).toBeGreaterThanOrEqual(3);
    expect(ratio(track, '#fbbf24')).toBeGreaterThanOrEqual(2.5);
  });
});

describe('a choice shows which answer is in', () => {
  it('lights the chosen analytics answer, and neither before one is made', async () => {
    await open();
    const allow = button(/^Allow$/);
    const refuse = button(/^Refuse$/);
    for (const el of [allow, refuse]) {
      expect(el.getAttribute('aria-pressed')).toBe('false');
      expect(el.classList.contains('seg-on')).toBe(false);
    }
    await press(refuse);
    expect(refuse.getAttribute('aria-pressed')).toBe('true');
    expect(refuse.classList.contains('seg-on')).toBe(true);
    expect(allow.classList.contains('seg-on')).toBe(false);
    await press(allow);
    expect(allow.classList.contains('seg-on')).toBe(true);
    expect(refuse.classList.contains('seg-on')).toBe(false);
  });

  it('marks the house rule in play the way every other choice here is marked', async () => {
    writeHouseRule('rough');
    await open();
    const group = host.querySelector('[role="group"][aria-label="House rules"]');
    const rows = [...group.querySelectorAll('button')];
    expect(rows).toHaveLength(HOUSE_RULES.length);
    const on = rows.filter((row) => row.getAttribute('aria-pressed') === 'true');
    expect(on.map((row) => row.textContent)).toEqual([expect.stringContaining('Rough trade')]);
    expect(on[0].classList.contains('seg-on')).toBe(true);
    // Brass is for the one thing a screen asks for; a choice already made is
    // not asking for anything.
    expect(host.querySelectorAll('.btn-brass')).toHaveLength(0);
  });
});
