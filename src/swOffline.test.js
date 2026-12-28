// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { JSDOM, VirtualConsole } from 'jsdom';
import { describe, expect, it } from 'vitest';

// The page public/sw.js answers a navigation with when the network does not.
// It is drawn at the address the player asked for, so a friend's link opened in
// a tunnel is still in the address bar, and coming back must keep it: the page
// linked to "/" once, and the invite was gone. e2e/house-preview.spec.js does
// the same with a real worker.
const source = readFileSync(resolve(process.cwd(), 'public/sw.js'), 'utf8');

async function offlineAnswer() {
  const listeners = {};
  vm.runInNewContext(source, {
    self: { addEventListener: (name, fn) => { listeners[name] = fn; } },
    Response,
    fetch: () => Promise.reject(new TypeError('Failed to fetch')),
  });
  let answer;
  listeners.fetch({ request: { mode: 'navigate' }, respondWith: (promise) => { answer = promise; } });
  return answer;
}

// jsdom does not navigate. It reports each attempt, which is what is counted.
async function open(url, options = {}) {
  const html = await (await offlineAnswer()).text();
  const virtualConsole = new VirtualConsole();
  const left = [];
  virtualConsole.on('jsdomError', (error) => left.push(error.message));
  const { window } = new JSDOM(html, { url, virtualConsole, ...options });
  return { window, document: window.document, html, left };
}

describe('the offline page', () => {
  it('is a page of its own, never stored', async () => {
    const answer = await offlineAnswer();
    expect(answer.status).toBe(200);
    expect(answer.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(answer.headers.get('cache-control')).toBe('no-store');
  });

  it('reloads the address the player asked for, on a press and when the connection returns', async () => {
    const { window, document, html, left } = await open('https://bar.example/?friend=abc', { runScripts: 'dangerously' });
    expect(html).toContain('location.reload()');
    expect(html).not.toMatch(/href="\//);
    document.querySelector('button[type="button"]').click();
    expect(left).toEqual(['Not implemented: navigation (except hash changes)']);
    window.dispatchEvent(new window.Event('online'));
    expect(left).toHaveLength(2);
  });

  it('has a link in place of the button where scripts are off, to the same address', async () => {
    const { document } = await open('https://bar.example/?friend=abc');
    const link = document.querySelector('noscript a');
    expect(link.textContent).toBe('Reload');
    expect(link.href).toBe('https://bar.example/?friend=abc');
  });

  // The door asks a device once and remembers, so a returning player was told
  // about a question nobody was going to ask.
  it('says what happened and what will, and nothing about the door', async () => {
    const { document } = await open('https://bar.example/', { runScripts: 'dangerously' });
    expect(document.querySelector('h1').textContent).toBe('Could not reach the bar');
    expect(document.body.textContent).toContain('Check your connection, then reload. This page also reloads by itself when the connection comes back.');
    expect(document.body.textContent).not.toMatch(/door/i);
  });
});
