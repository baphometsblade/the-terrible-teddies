import { MAX_FIELD_SIZE } from './turn';

// How large the two rows are drawn: pure, so it can be tested without a page.
//
// A row's footprint at zoom 1 is a card (h-36), and per card a w-24 slot with
// the sm gap between them. The rows used to reserve 24px more under every card
// for its status chip, which on a 320x640 phone held them at 0.59, with names
// at 5.3px.
export const FIELD_ROW_HEIGHT = 144;
const FIELD_SLOT = 96;
const FIELD_GAP = 12;

// Past this a card is drawn from pixels its picture does not have, and the two
// halves stop reading as one table.
export const ROW_ZOOM_MAX = 1.7;
export const ROW_ZOOM_MIN = 0.45;

/**
 * The zoom at which a full table fits the felt. A full one always, whatever is
 * on it now: a row that grew and shrank with the count moved every other card
 * under the player's finger each time a bear was played, killed or aimed at.
 *
 * `width` and `height` are the room for one row across and for both rows down;
 * `text` is Settings' text size over the browser's, since cards are sized in rem.
 */
export function fitRows({ width, height, text = 1 }) {
  const rowH = FIELD_ROW_HEIGHT * text;
  const rowW = (MAX_FIELD_SIZE * FIELD_SLOT + (MAX_FIELD_SIZE - 1) * FIELD_GAP) * text;
  const fit = Math.min(ROW_ZOOM_MAX / text, height / (2 * rowH), width / rowW);
  const zoom = Math.max(ROW_ZOOM_MIN / text, Math.floor(fit * 100) / 100);
  return { zoom, rowH: rowH * zoom, rowW: rowW * zoom };
}

/**
 * The lane printed on the cloth behind a row, as an inline box: the row at full
 * strength and a margin round it, never outside the felt's own padding.
 */
export function laneBox(geom, side) {
  if (!geom) return null;
  const track = (geom.centre.top - geom.gap - geom.pad.top);
  const room = geom.width - geom.pad.left - geom.pad.right;
  const width = Math.min(room, geom.rowW + 28);
  const height = Math.min(track + 8, geom.rowH + 14);
  const middle = side === 'opponent'
    ? geom.pad.top + track / 2
    : geom.centre.bottom + geom.gap + track / 2;
  return {
    left: Math.round((geom.width - width) / 2),
    top: Math.round(middle - height / 2),
    width: Math.round(width),
    height: Math.round(height),
  };
}
