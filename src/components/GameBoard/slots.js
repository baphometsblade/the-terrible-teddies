// A card's slot on the board, by the card's id. Compared rather than built into
// a selector, so that an id can hold anything (jsdom has no CSS.escape).
const find = (root, attr, id) => [...(root?.querySelectorAll(`[${attr}]`) ?? [])].find((el) => el.getAttribute(attr) === String(id)) ?? null;

/** A bear on the table. */
export const bearSlot = (root, id) => find(root, 'data-card-id', id);
/** A card in the hand. */
export const handSlot = (root, id) => find(root, 'data-hand-id', id);

const OLD_RECTS = typeof Element !== 'undefined' && !('currentCSSZoom' in Element.prototype);
/**
 * Where an element is on the screen. The rows and the hand are drawn with a CSS
 * zoom, and a browser from before zoom was a standard (an iPhone a few years
 * old) answers in the zoomed element's own pixels, which are not the ones a
 * finger or anything outside the row is measured in.
 */
export const rectOf = (el, old = OLD_RECTS) => {
  const r = el.getBoundingClientRect();
  if (!old) return r;
  let zoom = 1;
  for (let n = el; n; n = n.parentElement) zoom *= parseFloat(getComputedStyle(n).zoom) || 1;
  return zoom === 1 ? r : {
    left: r.left * zoom, top: r.top * zoom, right: r.right * zoom, bottom: r.bottom * zoom, width: r.width * zoom, height: r.height * zoom,
  };
};
