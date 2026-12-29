import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/utils/supabaseClient', () => ({
  supabase: { rpc: async () => ({ data: null, error: { code: '', message: 'TypeError: Failed to fetch' } }), auth: {} },
}));

import Settings from './Settings';
import { backupKey, cloudPayload, formatSavedAt, readBackups, saveHash, useCloudSave } from '@/lib/cloudSave';
import { useGameStore } from '@/stores/gameStore';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const AT = Date.UTC(2026, 10, 12, 9);

let host;
let root;

// What the cloud save keeps on the device, and what it tells Settings of it.
const keep = (...levels) => {
  const all = levels.map((level, i) => ({
    savedAt: AT - i * 86_400_000, level, cards: 11 + i, save: cloudPayload({ ...useGameStore.getInitialState(), level }),
  }));
  const [newest, ...older] = all;
  localStorage.setItem(backupKey(A), JSON.stringify({ ...newest, older }));
  useCloudSave.setState({
    phase: 'saved',
    backups: all.map(({ save, ...rest }) => ({ id: saveHash(save), ...rest })),
  });
  return all;
};

const open = async () => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(<Settings onClose={() => {}} />); });
};
const switches = () => [...host.querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Switch to this save');
const describedBy = (button) => document.getElementById(button.getAttribute('aria-describedby'))?.textContent;

beforeEach(() => {
  localStorage.clear();
  useGameStore.setState({ ...useGameStore.getInitialState(), ownerUserId: A, level: 20 }, true);
  MotionGlobalConfig.skipAnimations = true;
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
  useCloudSave.setState({ phase: 'off', savedAt: null, backups: [] });
  MotionGlobalConfig.skipAnimations = false;
  vi.useRealTimers();
});

describe('the other saves in Settings', () => {
  it('has nothing to say when there are none', async () => {
    await open();
    expect(host.textContent).not.toContain('Other save');
    expect(switches()).toHaveLength(0);
  });

  it('one: what it is and when it was kept, as before', async () => {
    const [only] = keep(3);
    await open();
    expect(host.textContent).toContain('Other save on this device');
    expect(host.textContent).toContain(`Level 3 · 11 cards · kept ${formatSavedAt(only.savedAt)}`);
    expect(host.textContent).toContain('Your current save becomes the other one, so you can switch back.');
    expect(switches()).toHaveLength(1);
  });

  it('several: each with its own time and its own button, which says which one it is for', async () => {
    const all = keep(3, 7, 5);
    await open();
    expect(host.textContent).toContain('Other saves on this device');
    expect(switches().map(describedBy)).toEqual(all.map((b) => `Level ${b.level} · ${b.cards} cards · kept ${formatSavedAt(b.savedAt)}`));
    expect(host.textContent).toContain('Your current save takes its place here, so you can switch back.');
  });

  it('switches to the one pressed, once: the second click of a double-click is not a second switch', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: AT });
    keep(3, 7, 5);
    await open();
    const button = switches()[1];
    button.focus();
    await act(async () => { button.click(); });
    vi.setSystemTime(AT + 200);
    await act(async () => { button.click(); });
    expect(useGameStore.getState().level).toBe(7);
    expect(readBackups(A).map((b) => b.level)).toEqual([20, 3, 5]);
    expect([...host.querySelectorAll('[role="status"]')].map((p) => p.textContent))
      .toContain('Switched to the Level 7 save. The one you had is listed here now.');
    // The list is drawn again under the finger; the focus stays in it.
    expect(document.activeElement).toBe(button);
    vi.setSystemTime(AT + 1000);
    await act(async () => { switches()[2].click(); });
    expect(useGameStore.getState().level).toBe(5);
  });
});
