// Where the enlarged card (GameBoard's CardPreview) sits on the felt, and how
// big it is drawn.
//
// The rule that matters: it never covers the row of the card it is about —
// the card a keyboard player has focused, the card under the mouse, the card
// under the finger. It used to sit over the middle of the felt at every phone
// width, so tabbing to "Select Coupon Carl to attack" put a 2x card on top of
// Coupon Carl (WCAG 2.4.11) and most of both rows.
//
// Every figure is CSS px in the felt's own box (origin at its top-left
// corner), at layout size: the felt itself is not zoomed, its rows are.

export const CARD_W = 96;
export const CARD_H = 144;
export const MAX_PREVIEW_ZOOM = 2;
// A card drawn this big (two fifths bigger than in the hand) reads well enough
// that its caption need not give way for it: the size the rows need to be
// worth a place beside them (SIDE_MIN_ZOOM, below).
export const COMFORT_ZOOM = 1.4;
// And from this it still reads: about as big as it is in the hand.
export const READABLE_ZOOM = 0.85;
// Full size. A smaller one is no bigger than the card on the table it enlarges,
// so the clear half is only worth keeping to from here.
export const FULL_ZOOM = 0.99;
// The joke keeps its room beside any card that still reads.
export const FLAVOR_ZOOM = READABLE_ZOOM;
// Beside the rows only from this size; smaller, the card reads better over
// the half of the table it does not hide.
export const SIDE_MIN_ZOOM = 1.4;
// The caption (the ability's rules, the card's flavor line, the keyboard's
// keys): under the card, at least CAPTION_W wide; beside it, CAPTION_ROW_W wide,
// where it may run a line longer since it has the card's height to fill.
export const CAPTION_W = 160;
export const CAPTION_ROW_W = 140;
// What a caption was assumed to be tall before it carried words of its own: the
// rules of the longest ability, in four lines. A caption given as `true` still
// is this tall.
export const CAPTION_H = 96;
const GAP = 8;
// The centre line's turn plaque and targeting prompt are centred on the
// felt, and neither reaches further than this either side of the middle.
export const CENTRE_CLEAR = 140;
// The preview's Close is 44px each way, in its box's top-right corner and
// CLOSE_OUT past it, on the felt's own padding. A caption beside the card runs
// out to that corner, so the two are set CLOSE_ROOM further in; the button's
// last 8px stand on the caption's padding.
export const CLOSE_OUT = 12;
export const CLOSE_ROOM = 44 - CLOSE_OUT - 8;
// Room between a row's last card and the preview: the target crosshair
// stands 10px proud of a card's corner.
const ROW_CLEAR = 16;

const floor2 = (n) => Math.floor(n * 100) / 100;

// What a caption is tall, from its words. A caption is a panel (px-3 py-2)
// holding up to four blocks, in this order, set apart by a hairline: the
// ability (its name in bold, then its rules, run on in one paragraph at 12px),
// the bear's own move (the same, with its kind's picture before the name), the
// card's flavor line (11px italic, quoted) and, when a keyboard opened the
// preview, the keys that drive it (11px). The page cannot be asked how many lines a line of text
// takes before the preview is placed, so the lines are counted here, wrapping
// whole words at an average glyph width: wider than a phone's own font, so it
// counts a line too many rather than one too few (previewPlacement.test.js
// checks the model against every card, and e2e/board.spec.js against the
// rendered preview).
const CAPTION_PAD_X = 24;
const CAPTION_PAD_Y = 16;
const RULES_GLYPH = 6.6;
const RULES_LINE = 16.5;
// What the bold name a paragraph opens with adds to its first line.
const NAME_RISE = 1.5;
// What the picture before a move's name takes, in characters.
const MOVE_ICON = '··';
const FLAVOR_GLYPH = 6.2;
const FLAVOR_LINE = 15;
const KEYS_LINE = 16;
// The gap between the two rows the key hints wrap onto (gap-y-1).
const KEYS_GAP = 4;
// The hairline between two blocks, with its margin and padding.
const DIVIDER = 13;
// The two key hints ("I next card", "Esc close") fit on one line from here.
const KEYS_ONE_ROW = 150;

// How long each word of a line is, kept: placing one preview tries the same few
// lines at dozens of widths.
const measured = new Map();
const wordLengths = (text) => {
  let lengths = measured.get(text);
  if (!lengths) {
    lengths = text.split(/\s+/).filter(Boolean).map((word) => word.length);
    measured.set(text, lengths);
  }
  return lengths;
};

// How many lines `text` takes at `perLine` characters a line, whole words.
const lineCount = (text, perLine) => {
  let lines = 1;
  let used = 0;
  for (const length of wordLengths(text)) {
    if (length > perLine) {
      lines += Math.ceil(length / perLine) - (used === 0 ? 1 : 0);
      used = length % perLine;
    } else if (used === 0) {
      used = length;
    } else if (used + 1 + length > perLine) {
      lines += 1;
      used = length;
    } else {
      used += 1 + length;
    }
  }
  return lines;
};

/**
 * The height of a caption `width` wide. `caption` is false (none), true (the
 * fixed CAPTION_H, for a caller with no words to give) or
 * `{ label, rules, move, flavor, keys }`: the ability's name, its rules and the
 * card's flavor line as text ('' for none), the bear's own move as
 * `{ name, text }` (null for none), and whether the key hints are on.
 */
export function captionHeight(caption, width) {
  if (!caption) return 0;
  if (caption === true) return CAPTION_H;
  const inner = Math.max(40, width - CAPTION_PAD_X);
  let height = CAPTION_PAD_Y;
  let blocks = 0;
  const paragraph = (text) => {
    height += (blocks ? DIVIDER : 0) + NAME_RISE + lineCount(text, Math.floor(inner / RULES_GLYPH)) * RULES_LINE;
    blocks += 1;
  };
  if (caption.rules) paragraph(`${caption.label || ''} ${caption.rules}`);
  if (caption.move) paragraph(`${MOVE_ICON}${caption.move.name} ${caption.move.text}`);
  if (caption.flavor) {
    height += (blocks ? DIVIDER : 0)
      + lineCount(`“${caption.flavor}”`, Math.floor(inner / FLAVOR_GLYPH)) * FLAVOR_LINE;
    blocks += 1;
  }
  if (caption.keys) {
    const rows = inner >= KEYS_ONE_ROW ? 1 : 2;
    height += (blocks ? DIVIDER : 0) + rows * KEYS_LINE + (rows - 1) * KEYS_GAP;
  }
  return Math.ceil(height);
}

// The caption's width when it sits under a card drawn at `zoom`.
const underWidth = (zoom) => Math.max(CAPTION_W, Math.round(CARD_W * zoom));

/**
 * The largest zoom at which the card (and its caption, if any) fits a w x h
 * box: the caption under the card ('column') or beside it ('row'), whichever
 * lets the card be bigger. A short, wide box — half a phone's felt — takes
 * the caption beside the card; under it, the card would barely beat the size
 * it already is on the table. A caption taller than the box cannot sit beside
 * the card at all (it would run out of the box), and under the card it is
 * reckoned at its narrowest, so a tall box is never promised more than it has.
 */
export function fitPreview(w, h, caption) {
  if (!(w > 0 && h > 0)) return { zoom: 0, layout: 'column', captionW: 0 };
  const under = caption ? captionHeight(caption, CAPTION_W) : 0;
  const column = caption && w < CAPTION_W
    ? 0
    : Math.min(MAX_PREVIEW_ZOOM, (h - (caption ? under + GAP : 0)) / CARD_H, w / CARD_W);
  // Beside the card, the caption is at least CAPTION_ROW_W. A short wide box
  // (the half of a phone's felt above the turn plaque) cannot hold a long
  // flavor at that width, so the caption may grow wider — and shorter — until
  // it fits, as long as the card stays the larger of the two.
  let row = -Infinity;
  let rowCaptionW = CAPTION_ROW_W;
  if (caption) {
    // A caption with the joke in it is only worth its width while the card is
    // still readable: below that, dropping the flavor (placePreview) draws a
    // bigger card. One without it has nothing left to give, so on the shortest
    // phones the card goes as small as it must to stand beside its words. Under
    // them it was drawn at a tenth of its size.
    const least = caption.flavor ? FLAVOR_ZOOM : 0;
    const room = w - GAP - CLOSE_ROOM;
    const widest = Math.max(CAPTION_ROW_W, room - CARD_W * (least || 0.4));
    for (let cw = CAPTION_ROW_W; cw <= widest + 0.5; cw += 10) {
      if (captionHeight(caption, cw) > h) continue;
      const zoom = Math.min(MAX_PREVIEW_ZOOM, h / CARD_H, (room - cw) / CARD_W);
      if (zoom >= least && zoom > row) {
        row = zoom;
        rowCaptionW = cw;
      }
    }
  }
  return row > column
    ? { zoom: Math.max(0, floor2(row)), layout: 'row', captionW: rowCaptionW }
    : { zoom: Math.max(0, floor2(column)), layout: 'column', captionW: caption ? underWidth(Math.max(0, column)) : 0 };
}

/**
 * The preview's outer size at a zoom and layout: the card, and the caption
 * under it (as wide as the card, never under CAPTION_W) or beside it.
 */
export function previewSize(zoom, layout, caption, captionW = 0) {
  const card = { w: CARD_W * zoom, h: CARD_H * zoom };
  if (!caption) return card;
  const besideW = captionW || CAPTION_ROW_W;
  return layout === 'row'
    ? { w: card.w + GAP + besideW, h: Math.max(card.h, captionHeight(caption, besideW)) }
    : { w: Math.max(card.w, CAPTION_W), h: card.h + GAP + captionHeight(caption, captionW || underWidth(zoom)) };
}

/**
 * Where the preview goes.
 *
 * `geom` is the felt as GameBoard's fitField measures it: its `width` and
 * `height`, its padding `pad` ({ top, right, bottom, left }), the grid's
 * `gap`, the centre line's `centre` ({ top, bottom }), and a field row's
 * height `rowH` and the widest row's width `rowW`, both at the rows' zoom.
 * The rows are centred in the two equal tracks either side of the centre
 * line, which is how their position follows from these.
 *
 * `anchor` is the row to keep clear: 'opponent' or 'player' for a table
 * card, 'hand' for a hand card (the hand is below the felt, so nothing on
 * the felt needs keeping clear for it).
 *
 * `caption` is what goes with the card (see captionHeight). Where the whole
 * caption would leave the card small, parts of it go: the flavor line first,
 * where the card beside it would no longer read (a joke, and the Collection
 * has it), then the key hints (Escape closes the preview whether or not it says
 * so), until what is left lets the card be drawn comfortably (COMFORT_ZOOM or
 * more) or no more than a quarter of a unit smaller than it could be. The ability's rules and the bear's own move stay
 * together while a caption with both leaves the card READABLE_ZOOM. On a felt too
 * short for that the move stays alone, since the ability is one of fifteen the
 * player meets every fight and has an icon on the card; and only then neither,
 * because a caption too tall for a small felt would otherwise hide the preview
 * altogether.
 *
 * Beside the rows wins where there is room for it at SIDE_MIN_ZOOM: there it
 * covers no card at all. The beside-the-rows boxes are the two halves above
 * and below the centre line, and the full height kept clear of the centre
 * line's plaque and prompt. Failing that, the half of the felt away from the
 * anchor's row, cut off at the centre band so the turn plaque stays visible.
 * A hand card takes whichever of those two halves draws it larger (the upper
 * one on a tie — the hand itself is below the felt). On a short felt the
 * clear half cannot hold a full-size card, so the far half is used, over the
 * centre line, and the board's plaque steps aside while the card is up
 * (`overCentre`): painted above it, it stood on the words. Where neither half
 * holds a readable card, a hand card has the whole felt.
 *
 * Returns { place, x, y, w, h, zoom, layout, overCentre, kept }: the box to
 * centre the preview in, how to draw it there, whether it stands on the centre
 * line's plaque, and which parts of the caption it kept, { rules, move, flavor,
 * keys }, each true only if it was given and fits.
 */
export function placePreview(geom, anchor, caption) {
  const placed = chooseCaption(geom, anchor, caption);
  const drawn = previewSize(placed.zoom, placed.layout, placed.drawnCaption, placed.captionW);
  const { drawnCaption, ...rest } = placed;
  const { width, pad, centre } = geom;
  const midX = (pad.left + width - pad.right) / 2;
  const shift = placed.layout === 'row' ? CLOSE_ROOM / 2 : 0;
  const x = placed.x + (placed.w - drawn.w) / 2 - shift;
  const y = placed.y + (placed.h - drawn.h) / 2;
  return {
    ...rest,
    overCentre: placed.zoom > 0
      && x < midX + CENTRE_CLEAR && midX - CENTRE_CLEAR < x + drawn.w
      && y < centre.bottom && centre.top < y + drawn.h,
  };
}

function chooseCaption(geom, anchor, caption) {
  if (!caption || caption === true) {
    return { ...placeCaption(geom, anchor, caption), drawnCaption: caption, kept: { rules: Boolean(caption), move: false, flavor: false, keys: false } };
  }
  const { label = '', rules = '', move = null, flavor = '', keys = false } = caption;
  const words = (step) => (step.rules || step.move || step.flavor || step.keys ? { label, ...step } : false);
  const place = (step) => ({
    ...placeCaption(geom, anchor, words(step)),
    drawnCaption: words(step),
    kept: { rules: Boolean(step.rules), move: Boolean(step.move), flavor: Boolean(step.flavor), keys: Boolean(step.keys) },
  });
  // What the caption says of the game, most of it first. For each, the joke goes
  // first and the key hints next.
  const wording = [{ rules, move }, ...(rules && move ? [{ rules: '', move }] : [])];
  let small = null;
  for (const said of wording) {
    const placed = [{ flavor, keys }, { flavor: '', keys }, { flavor: '', keys: false }]
      .filter((step, i, all) => i === 0 || step.flavor !== all[i - 1].flavor || step.keys !== all[i - 1].keys)
      .map((step) => place({ ...said, ...step }));
    const best = Math.max(...placed.map((p) => p.zoom));
    // The words are one size whatever the card is drawn at, so the joke stays
    // wherever the picture beside it still reads.
    const shown = placed.find((p) => (p.kept.flavor
      ? p.zoom >= FLAVOR_ZOOM
      : p.zoom > 0 && (p.zoom >= COMFORT_ZOOM || p.zoom >= best - 0.25)));
    if (shown && best >= READABLE_ZOOM) return shown;
    // Too short for a readable card whatever is said: the move by itself, if that
    // draws a plainly bigger card than the two together.
    if (shown && shown.zoom > (small ? small.zoom + 0.1 : 0)) small = shown;
  }
  return small ?? place({ rules: '', move: null, flavor: '', keys: false });
}

function placeCaption(geom, anchor, caption) {
  const { width, height, pad, centre, rowW } = geom;
  const left = pad.left;
  const right = width - pad.right;
  const top = pad.top;
  const bottom = height - pad.bottom;
  const midX = (left + right) / 2;
  const rows = rowExtents(geom);
  const opponentRowBottom = rows.opponent.bottom;
  const playerRowTop = rows.player.top;
  const sideLeft = midX + rowW / 2 + ROW_CLEAR;
  const clearLeft = Math.max(sideLeft, midX + CENTRE_CLEAR);
  // `top` / `bottom` are the halves away from the anchor's row (they may run
  // through the centre band). `clearTop` / `clearBottom` stop at that band,
  // so the turn plaque stays in the open. A short felt cannot hold a readable
  // card in the clear half; it keeps the far half (see placePreview).
  const clearTopH = Math.max(0, Math.min(playerRowTop, centre.top) - GAP - top);
  const clearBottomY = Math.max(opponentRowBottom + GAP, centre.bottom + GAP);
  const boxes = {
    sideTop: { x: sideLeft, y: top, w: right - sideLeft, h: centre.top - GAP - top },
    sideBottom: { x: sideLeft, y: centre.bottom + GAP, w: right - sideLeft, h: bottom - centre.bottom - GAP },
    side: { x: clearLeft, y: top, w: right - clearLeft, h: bottom - top },
    top: { x: left, y: top, w: right - left, h: Math.max(0, playerRowTop - GAP - top) },
    bottom: { x: left, y: opponentRowBottom + GAP, w: right - left, h: Math.max(0, bottom - opponentRowBottom - GAP) },
    clearTop: { x: left, y: top, w: right - left, h: clearTopH },
    clearBottom: { x: left, y: clearBottomY, w: right - left, h: Math.max(0, bottom - clearBottomY) },
    full: { x: left, y: top, w: right - left, h: bottom - top },
  };
  const fitted = (place) => ({ place, ...boxes[place], ...fitPreview(boxes[place].w, boxes[place].h, caption) });
  // Largest first; on a tie the halves (listed first, and sort is stable)
  // win over the full height, since they leave the centre line alone.
  const beside = ['sideTop', 'sideBottom', 'side']
    .map(fitted)
    .filter((b) => b.zoom >= SIDE_MIN_ZOOM)
    .sort((a, b) => b.zoom - a.zoom)[0];
  if (beside) return beside;
  // A full-size card (FULL_ZOOM) that also leaves the plaque clear wins. The place
  // name stays top/bottom: callers and tests key on which half, not on the cut.
  const prefer = (clearName, farName) => {
    const clear = fitted(clearName);
    if (clear.zoom >= FULL_ZOOM) return { ...clear, place: farName };
    return fitted(farName);
  };
  if (anchor === 'opponent') return prefer('clearBottom', 'bottom');
  if (anchor === 'player') return prefer('clearTop', 'top');
  const upper = prefer('clearTop', 'top');
  const lower = prefer('clearBottom', 'bottom');
  const half = lower.zoom > upper.zoom ? lower : upper;
  if (half.zoom >= READABLE_ZOOM) return half;
  const full = fitted('full');
  return full.zoom > half.zoom ? full : half;
}

/**
 * The vertical extent of each field row: each is centred in its track, the
 * felt's padding to the centre line on Chuck's side, the centre line to the
 * padding on the player's.
 */
export function rowExtents(geom) {
  const { height, pad, gap, centre, rowH } = geom;
  const top = pad.top;
  const bottom = height - pad.bottom;
  const oppTop = (top + centre.top - gap) / 2 - rowH / 2;
  const playerTop = (centre.bottom + gap + bottom) / 2 - rowH / 2;
  return {
    opponent: { top: oppTop, bottom: oppTop + rowH },
    player: { top: playerTop, bottom: playerTop + rowH },
  };
}
