import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import HomeScreenOffer from './HomeScreenOffer';
import { INSTALL_DISMISS_KEY } from '@/lib/installOffer';
import { resetInstallCapture } from '@/lib/pwa';
import { useGameStore } from '@/stores/gameStore';

let host;
let root;

const render = () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root.render(createElement(HomeScreenOffer)));
};

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  useGameStore.setState({ totalBattles: 0, consecutiveLogins: 0 });
  localStorage.removeItem(INSTALL_DISMISS_KEY);
  vi.unstubAllGlobals();
});

beforeEach(() => {
  resetInstallCapture();
  useGameStore.setState({ totalBattles: 0, consecutiveLogins: 0 });
  localStorage.removeItem(INSTALL_DISMISS_KEY);
});

const offer = () => {
  const event = new Event('beforeinstallprompt', { cancelable: true });
  event.prompt = vi.fn();
  event.userChoice = Promise.resolve({ outcome: 'accepted' });
  act(() => { window.dispatchEvent(event); });
  return event;
};

describe('the home-screen offer', () => {
  it('stays off until the player has engaged and the browser can install', () => {
    render();
    offer();
    expect(host.querySelector('[data-install-offer]')).toBeNull();

    act(() => root.unmount());
    host.remove();
    useGameStore.setState({ totalBattles: 1 });
    render();
    expect(host.querySelector('[data-install-kind]')?.getAttribute('data-install-kind')).toBe('prompt');
    expect(host.textContent).toMatch(/Take the bar home/);
    expect(host.textContent).toMatch(/The door still asks/);
  });

  it('stays off an engaged menu until the browser offers to install', () => {
    useGameStore.setState({ totalBattles: 1 });
    render();
    expect(host.querySelector('[data-install-offer]')).toBeNull();
  });

  it('leaves once the player accepts, and a dismissal sticks', async () => {
    useGameStore.setState({ consecutiveLogins: 2 });
    render();
    const event = offer();
    const take = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Take the bar home');
    await act(async () => { take.click(); });
    expect(event.prompt).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-install-offer]')).toBeNull();
    act(() => root.unmount());
    host.remove();

    render();
    offer();
    const later = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Not now');
    act(() => { later.click(); });
    expect(host.querySelector('[data-install-offer]')).toBeNull();
    expect(localStorage.getItem(INSTALL_DISMISS_KEY)).toBe('1');

    act(() => root.unmount());
    host.remove();
    render();
    offer();
    expect(host.querySelector('[data-install-offer]')).toBeNull();
  });

  it('tells an engaged iPhone how to add it, with no dead install button', () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)' });
    useGameStore.setState({ totalBattles: 3 });
    render();
    expect(host.querySelector('[data-install-kind]')?.getAttribute('data-install-kind')).toBe('ios');
    expect(host.textContent).toMatch(/Tap Share, then Add to Home Screen/);
    expect(host.textContent).not.toMatch(/Take the bar home/);
    expect(host.querySelectorAll('button')).toHaveLength(1);
  });
});
