import { afterEach, describe, it, expect, vi } from 'vitest';
import { Suspense, lazy, act } from 'react';
import { createRoot } from 'react-dom/client';
import DialogErrorBoundary, { isChunkLoadError } from './DialogErrorBoundary';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// What Chromium raises for a chunk the server no longer has.
const gone = () => new TypeError('Failed to fetch dynamically imported module: https://x.test/assets/Shop-abc.js');

// React reports a render that throws to the window as well as to the boundary:
// both are expected here, and neither should print.
const swallow = (e) => e.preventDefault();

let root;
let host;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
  window.removeEventListener('error', swallow);
});

const flush = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const mount = (ui) => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  window.addEventListener('error', swallow);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(ui));
};
const button = (name) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === name);
const press = (key, init = {}) => act(() => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
});

describe('isChunkLoadError', () => {
  it('recognises what each browser says of a chunk that will not load, and nothing else', () => {
    for (const message of [
      'Failed to fetch dynamically imported module: /assets/a.js', // Chromium
      'error loading dynamically imported module: /assets/a.js', // Firefox
      'Importing a module script failed.', // Safari
      'Unable to preload CSS for /assets/a.css', // Vite's preload helper
      'Loading chunk 12 failed.', // webpack-style
      'Loading CSS chunk 12 failed.',
    ]) {
      expect(isChunkLoadError(new Error(message)), message).toBe(true);
    }
    for (const message of ['x is not a function', 'Network request failed', 'Cannot read properties of undefined', '']) {
      expect(isChunkLoadError(new Error(message)), message).toBe(false);
    }
    expect(isChunkLoadError('Importing a module script failed.')).toBe(true);
    expect(isChunkLoadError(undefined)).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });
});

// The reason the notice offers a reload instead of "give it another try": a
// lazy() whose import rejected rejects again, at once, for the life of the
// page, however many times the boundary is reset and whatever the network
// does meanwhile. If React ever stops doing that, this fails, and the Reload
// button can be reconsidered.
describe('a lazy() that rejected', () => {
  it('stays dead for the page: the boundary resets, the same lazy never imports again', async () => {
    let imports = 0;
    let healthy = false;
    const Shop = lazy(() => {
      imports += 1;
      return healthy ? Promise.resolve({ default: () => <p>shop is open</p> }) : Promise.reject(gone());
    });
    const Dialogs = ({ k }) => (
      <DialogErrorBoundary resetKey={k} onDismiss={() => {}}>
        <Suspense fallback={null}><Shop /></Suspense>
      </DialogErrorBoundary>
    );
    mount(<Dialogs k="a" />);
    await flush();
    expect(document.body.textContent).toContain('Couldn\'t open that');
    expect(imports).toBe(1);

    healthy = true; // the network is fine from here on
    act(() => root.render(<Dialogs k="b" />)); // the dialog set changed: the boundary resets
    await flush();
    act(() => root.render(<Dialogs k="c" />));
    await flush();
    expect(document.body.textContent).toContain('Couldn\'t open that');
    expect(document.body.textContent).not.toContain('shop is open');
    expect(imports).toBe(1);
  });
});

describe('the notice for a chunk that would not load', () => {
  const Gone = lazy(() => Promise.reject(gone()));
  const open = (props = {}) => mount(
    <DialogErrorBoundary resetKey="x" onDismiss={() => {}} {...props}>
      <Suspense fallback={null}><Gone /></Suspense>
    </DialogErrorBoundary>,
  );

  it('offers a reload beside OK, with OK still the first stop and the one focus lands on', async () => {
    open();
    await flush();
    expect(button('OK')).toBeTruthy();
    expect(button('Reload game')).toBeTruthy();
    expect(document.activeElement).toBe(button('OK'));
    // OK first in the tab order: Reload comes after it.
    expect(button('OK').compareDocumentPosition(button('Reload game')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('reloads on Reload, and only then: OK dismisses and does not reload', async () => {
    const onReload = vi.fn();
    const onDismiss = vi.fn();
    open({ onReload, onDismiss });
    await flush();

    act(() => button('OK').click());
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onReload).not.toHaveBeenCalled();

    act(() => button('Reload game').click());
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('keeps Tab and Shift+Tab on the two controls, and Escape still dismisses', async () => {
    const onDismiss = vi.fn();
    open({ onDismiss });
    await flush();

    press('Tab');
    expect(document.activeElement).toBe(button('Reload game'));
    press('Tab');
    expect(document.activeElement).toBe(button('OK'));
    press('Tab', { shiftKey: true });
    expect(document.activeElement).toBe(button('Reload game'));
    press('Tab', { shiftKey: true });
    expect(document.activeElement).toBe(button('OK'));

    // From outside the notice (behind the scrim), either direction comes in on OK.
    button('Reload game').focus();
    document.activeElement.blur();
    expect(document.activeElement).toBe(document.body);
    press('Tab', { shiftKey: true });
    expect(document.activeElement).toBe(button('OK'));

    press('Escape');
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('says what is true of it: reload, not "give it another try", which cannot work', async () => {
    open();
    await flush();
    const text = document.querySelector('[role="alertdialog"]').textContent;
    expect(text).toMatch(/Reload to try again/);
    expect(text).toMatch(/your game is saved/);
    expect(text).not.toMatch(/give it another try/i);
    expect(text).not.toMatch(/!/);
  });

  it('is gone, with its Reload button, once the boundary is reset', async () => {
    const App = ({ k, children }) => (
      <DialogErrorBoundary resetKey={k} onDismiss={() => {}}>{children}</DialogErrorBoundary>
    );
    mount(<App k="a"><Suspense fallback={null}><Gone /></Suspense></App>);
    await flush();
    expect(button('Reload game')).toBeTruthy();

    act(() => root.render(<App k="b"><p>menu</p></App>));
    await flush();
    expect(document.body.textContent).toContain('menu');
    expect(button('Reload game')).toBeUndefined();
    expect(button('OK')).toBeUndefined();
  });
});

describe('the notice for any other failure', () => {
  const Bad = () => { throw new Error('x is not a function'); };

  it('has no Reload: a render error is retried by the reset, as it always was', async () => {
    mount(<DialogErrorBoundary resetKey="a" onDismiss={() => {}}><Bad /></DialogErrorBoundary>);
    await flush();
    expect(document.body.textContent).toContain('Couldn\'t open that');
    expect(document.body.textContent).toMatch(/give it another try/);
    expect(button('Reload game')).toBeUndefined();
    expect(button('OK')).toBeTruthy();
    expect(document.activeElement).toBe(button('OK'));
  });

  it('retries on the reset: the dialog mounts again once the fault is gone', async () => {
    const App = ({ k, broken }) => (
      <DialogErrorBoundary resetKey={k} onDismiss={() => {}}>
        {broken ? <Bad /> : <p>dialog is open</p>}
      </DialogErrorBoundary>
    );
    mount(<App k="a" broken />);
    await flush();
    expect(document.body.textContent).toContain('Couldn\'t open that');

    act(() => root.render(<App k="b" broken={false} />));
    await flush();
    expect(document.body.textContent).toContain('dialog is open');
  });
});
