import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { DRAG_SLOP, useCardDrag } from './useCardDrag';
import { rectOf } from './slots';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// jsdom's PointerEvent leaves some of these out, so they are put on by hand.
const pointer = (type, at, more = {}) => {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y, button: 0, buttons: 1, ...more });
  Object.assign(e, { pointerId: 1, isPrimary: true, pointerType: 'mouse', ...more.pointer });
  return e;
};

describe('pulling a card', () => {
  let root;
  let host;
  let on;
  const Card = ({ id }) => {
    const press = useCardDrag(on);
    return <button type="button" data-id={id} onPointerDown={(e) => press({ id }, e.nativeEvent)}>{id}</button>;
  };
  const card = () => host.querySelector('button');
  const send = (target, e) => act(() => { target.dispatchEvent(e); });

  const clicks = () => {
    const heard = vi.fn();
    document.addEventListener('click', heard);
    send(document.body, new MouseEvent('click', { bubbles: true }));
    document.removeEventListener('click', heard);
    return heard.mock.calls.length;
  };

  beforeEach(() => {
    on = { begin: vi.fn(() => true), move: vi.fn(), end: vi.fn() };
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    act(() => root.render(<Card id="a" />));
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); });

  it('is a click until it has travelled, and a drag that ends where it is let go', () => {
    send(card(), pointer('pointerdown', { x: 0, y: 0 }));
    send(document, pointer('pointermove', { x: DRAG_SLOP - 1, y: 0 }));
    expect(on.begin).not.toHaveBeenCalled();
    send(document, pointer('pointermove', { x: 40, y: 0 }));
    expect(on.begin).toHaveBeenCalledTimes(1);
    send(document, pointer('pointerup', { x: 50, y: 5 }, { buttons: 0 }));
    expect(on.end).toHaveBeenCalledTimes(1);
    expect(on.end.mock.calls[0][1]).toMatchObject({ x: 50, y: 5 });
    // The click the browser makes of it is not a press on what is under it.
    expect(clicks()).toBe(0);
    expect(clicks()).toBe(1);
  });

  it('is dropped nowhere when the button came up where the page could not see', () => {
    send(card(), pointer('pointerdown', { x: 0, y: 0 }));
    send(document, pointer('pointermove', { x: 40, y: 0 }));
    send(document, pointer('pointermove', { x: 60, y: 0 }, { buttons: 0 }));
    expect(on.end).toHaveBeenCalledWith({ id: 'a' }, null);
    // And the next click on the page is its own.
    expect(clicks()).toBe(1);
    send(document, pointer('pointerup', { x: 60, y: 0 }, { buttons: 0 }));
    expect(on.end).toHaveBeenCalledTimes(1);
  });

  it('never starts from a press whose release a menu takes, and one left hanging is put back', () => {
    send(card(), pointer('pointerdown', { x: 0, y: 0 }, { ctrlKey: true }));
    send(document, pointer('pointermove', { x: 40, y: 0 }));
    expect(on.begin).not.toHaveBeenCalled();
    send(card(), pointer('pointerdown', { x: 0, y: 0 }));
    send(document, pointer('pointermove', { x: 40, y: 0 }));
    send(card(), pointer('pointerdown', { x: 0, y: 0 }));
    expect(on.end).toHaveBeenCalledWith({ id: 'a' }, null);
  });
});

describe('where a card is, in a browser that answers in zoomed pixels', () => {
  it('counts every zoom above it, and leaves a modern answer alone', () => {
    const row = document.createElement('div');
    const slot = row.appendChild(document.createElement('div'));
    document.body.append(row);
    const real = globalThis.getComputedStyle;
    vi.stubGlobal('getComputedStyle', (el, ...rest) => (el === row ? { zoom: '0.5' } : real(el, ...rest)));
    slot.getBoundingClientRect = () => ({ left: 100, top: 200, right: 180, bottom: 320, width: 80, height: 120 });
    expect(rectOf(slot, true)).toMatchObject({ left: 50, top: 100, right: 90, bottom: 160, width: 40, height: 60 });
    expect(rectOf(slot, false)).toMatchObject({ left: 100, top: 200, width: 80 });
    vi.unstubAllGlobals();
    row.remove();
  });
});
