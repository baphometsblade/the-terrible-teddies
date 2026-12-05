import { describe, it, expect, afterEach } from 'vitest';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import HomeScreenOffer from './HomeScreenOffer';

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
});

const offer = () => {
  const event = new Event('beforeinstallprompt', { cancelable: true });
  event.prompt = () => {};
  event.userChoice = Promise.resolve({ outcome: 'accepted' });
  act(() => { window.dispatchEvent(event); });
  return event;
};

describe('the home-screen offer', () => {
  it('stays off the menu until the browser actually offers to install', () => {
    render();
    expect(host.querySelector('[data-install-offer]')).toBeNull();
    offer();
    expect(host.querySelector('[data-install-offer]')).toBeTruthy();
    expect(host.textContent).toMatch(/Take the bar home/);
    expect(host.textContent).toMatch(/The door still asks/);
  });

  it('leaves once the player accepts, and can be dismissed', async () => {
    render();
    const event = offer();
    event.prompt = () => {};
    event.userChoice = Promise.resolve({ outcome: 'accepted' });
    const take = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Take the bar home');
    await act(async () => { take.click(); });
    expect(host.querySelector('[data-install-offer]')).toBeNull();
    act(() => root.unmount());
    host.remove();

    render();
    offer();
    const later = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Not now');
    act(() => { later.click(); });
    expect(host.querySelector('[data-install-offer]')).toBeNull();
  });
});
