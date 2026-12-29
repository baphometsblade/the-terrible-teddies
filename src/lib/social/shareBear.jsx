// One of the front page's drawn bears as a picture a canvas can draw. The bears
// are SVG the page renders, and their paint is a shared set of gradients in an
// element of its own, so the picture is rendered off the page with that paint
// put inside it.
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { BearInk, BearPortrait } from '../../components/landing/bears.jsx';

const SIDE = 512;

/** The bear as a whole SVG document: its own paint, its own size. */
export function bearSvg({ who, down = false }) {
  const host = document.createElement('div');
  const root = createRoot(host);
  flushSync(() => root.render(
    <>
      <BearInk />
      <BearPortrait who={who} down={down} />
    </>,
  ));
  const [ink, portrait] = host.querySelectorAll('svg');
  const svg = portrait.cloneNode(true);
  svg.prepend(ink.querySelector('defs').cloneNode(true));
  svg.setAttribute('width', SIDE);
  svg.setAttribute('height', SIDE);
  root.unmount();
  return new XMLSerializer().serializeToString(svg);
}

/** The same, loaded. Rejects when the browser will not show it. */
export const bearPicture = (bear) => new Promise((resolve, reject) => {
  const image = new Image(SIDE, SIDE);
  image.onload = () => resolve(image);
  image.onerror = () => reject(new Error('the bear did not load'));
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(bearSvg(bear))}`;
});
