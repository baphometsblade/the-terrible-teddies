import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QUIET_LINES, TONIGHT_COPY, TONIGHT_HEADING } from '@/lib/tonight';
import Tonight from './Tonight';

const item = (id, to = id) => ({ id, to, title: `${id} title`, pays: '', quip: `${id} quip.` });
const THREE = [{ ...item('pass', 'battlepass'), pays: '100 coins' }, item('nightly'), item('packs')];

let host;
let root;
const draw = (items, go = {}) => act(() => root.render(<Tonight items={items} go={go} />));
const slot = (n) => host.querySelector(`[data-tonight-slot="${n}"]`);

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.documentElement.removeAttribute('data-dialog');
});

describe('the Tonight strip', () => {
  it('is a named region, with a button for each thing, called by the plain fact', () => {
    draw(THREE);
    const region = host.querySelector('section');
    expect(document.getElementById(region.getAttribute('aria-labelledby')).textContent).toBe(TONIGHT_HEADING);
    const buttons = [...region.querySelectorAll('button')];
    expect(buttons).toHaveLength(3);
    for (const [i, button] of buttons.entries()) {
      expect(document.getElementById(button.getAttribute('aria-labelledby')).textContent).toBe(THREE[i].title);
      expect(document.getElementById(button.getAttribute('aria-describedby')).textContent)
        .toBe(`${THREE[i].pays ? `${THREE[i].pays}. ` : ''}${THREE[i].quip}`);
      expect(button.className).toContain('btn-glass');
    }
    // Battle is the one brass button on the menu.
    expect(region.querySelector('.btn-brass')).toBeNull();
    expect(region.querySelector('[data-tonight-quiet]')).toBeNull();
  });

  it('takes a press to where it happens', () => {
    const go = { battlepass: vi.fn(), nightly: vi.fn(), packs: vi.fn() };
    draw(THREE, go);
    act(() => slot(1).click());
    expect(go.nightly).toHaveBeenCalledTimes(1);
    expect(go.battlepass).not.toHaveBeenCalled();
    act(() => slot(0).click());
    expect(go.battlepass).toHaveBeenCalledTimes(1);
  });

  it('has an icon for everything it can say', () => {
    for (const id of Object.keys(TONIGHT_COPY)) {
      draw([item(id)]);
      expect(slot(0).querySelector('svg'), id).not.toBeNull();
    }
  });

  it('says one House line, with nothing to press, when there is nothing to do', () => {
    draw([]);
    expect(host.querySelector('button')).toBeNull();
    const line = host.querySelector('[data-tonight-quiet]').textContent;
    expect(QUIET_LINES).toContain(line);
    // Picked once: not a new one with every render.
    for (let i = 0; i < 10; i += 1) draw([]);
    expect(host.querySelector('[data-tonight-quiet]').textContent).toBe(line);
  });
});

// The dialog hands the focus back to the button that opened it. Its claim may
// have taken that button away.
describe('the focus, when a claim shortens the list', () => {
  const settle = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); };
  const dialog = (open) => document.documentElement.toggleAttribute('data-dialog', open);

  it('keeps the button that was pressed while something has moved up into its place', async () => {
    draw(THREE);
    const pressed = slot(0);
    pressed.focus();
    dialog(true);
    draw(THREE.slice(1));
    expect(slot(0)).toBe(pressed);
    dialog(false);
    await settle();
    expect(document.activeElement).toBe(pressed);
    expect(pressed.textContent).toContain('nightly title');
  });

  it('goes to the last thing on the list when the pressed one has gone', async () => {
    draw(THREE);
    slot(2).focus();
    dialog(true);
    draw(THREE.slice(0, 2));
    expect(document.activeElement).toBe(document.body);
    // Not while the dialog is open: it owns the focus.
    await settle();
    expect(document.activeElement).toBe(document.body);
    dialog(false);
    await settle();
    expect(document.activeElement).toBe(slot(1));
  });

  it('goes to the House line when nothing is left', async () => {
    draw([THREE[0]]);
    slot(0).focus();
    dialog(true);
    draw([]);
    dialog(false);
    await settle();
    const quiet = host.querySelector('[data-tonight-quiet]');
    expect(document.activeElement).toBe(quiet);
    expect(quiet.tabIndex).toBe(-1);
  });

  it('never takes it from somewhere else', async () => {
    const other = document.createElement('button');
    document.body.appendChild(other);
    draw(THREE);
    dialog(true);
    draw(THREE.slice(0, 1));
    other.focus();
    dialog(false);
    await settle();
    expect(document.activeElement).toBe(other);
    other.remove();
  });
});
