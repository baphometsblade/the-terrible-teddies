import {
  placePreview, fitPreview, previewSize, rowExtents, captionHeight, CENTRE_CLEAR, SIDE_MIN_ZOOM, COMFORT_ZOOM, READABLE_ZOOM, FULL_ZOOM, CAPTION_H, CLOSE_OUT, CLOSE_ROOM,
} from './previewPlacement';
import { ALL_CARDS } from '@/stores/gameStore';
import { abilityLabel, abilityRules } from '@/lib/abilities';
import { moveCaption } from '@/lib/moveWords';

// Felts as fitField measured them in the running app (Chromium, a practice hand
// with the coach's bar up), with the rows' zoom at each size. A row is 96px a
// slot plus 12px between, at zoom. Measure them again when anything above or
// below the table changes height: the hero rails took up to 85px off them, and
// this table went on testing the ones before. 'dealing' is the opening hand,
// before the turn's line is under the table. With a touch screen the board does
// not hold the desktop 640px minimum, so the felt is shorter. The shorter touch
// viewports (320x480, 360x500) are left out: e2e/board.spec.js holds a real
// board of that size.
const FELTS = {
  '320x640': { width: 290, height: 237, pad: { top: 12, right: 14, bottom: 12, left: 14 }, gap: 12, centre: { top: 86, bottom: 152 }, zoom: 0.45 },
  '375x553': { width: 345, height: 275, pad: { top: 12, right: 14, bottom: 12, left: 14 }, gap: 12, centre: { top: 104, bottom: 170 }, zoom: 0.55 },
  'touch 320x568': { width: 290, height: 191, pad: { top: 12, right: 14, bottom: 12, left: 14 }, gap: 12, centre: { top: 62, bottom: 128 }, zoom: 0.45 },
  '390x664': { width: 360, height: 273, pad: { top: 12, right: 14, bottom: 12, left: 14 }, gap: 12, centre: { top: 104, bottom: 170 }, zoom: 0.55 },
  'touch 375x553': { width: 345, height: 188, pad: { top: 12, right: 14, bottom: 12, left: 14 }, gap: 12, centre: { top: 61, bottom: 127 }, zoom: 0.45 },
  'touch 375x667': { width: 345, height: 276, pad: { top: 12, right: 14, bottom: 12, left: 14 }, gap: 12, centre: { top: 105, bottom: 171 }, zoom: 0.56 },
  'touch 390x844': { width: 360, height: 360, pad: { top: 12, right: 14, bottom: 12, left: 14 }, gap: 12, centre: { top: 147, bottom: 213 }, zoom: 0.85 },
  'touch 390x844 dealing': { width: 360, height: 394, pad: { top: 12, right: 14, bottom: 12, left: 14 }, gap: 12, centre: { top: 164, bottom: 230 }, zoom: 0.97 },
  'touch 430x932': { width: 400, height: 448, pad: { top: 12, right: 14, bottom: 12, left: 14 }, gap: 12, centre: { top: 191, bottom: 257 }, zoom: 1.15 },
  'touch 430x932 dealing': { width: 400, height: 482, pad: { top: 12, right: 14, bottom: 12, left: 14 }, gap: 12, centre: { top: 208, bottom: 274 }, zoom: 1.19 },
  '768x1024': { width: 482, height: 564, pad: { top: 16, right: 16, bottom: 16, left: 16 }, gap: 12, centre: { top: 247, bottom: 317 }, zoom: 1.44 },
  '1024x768': { width: 722, height: 340, pad: { top: 16, right: 16, bottom: 16, left: 16 }, gap: 12, centre: { top: 137, bottom: 203 }, zoom: 0.75 },
  '1280x800': { width: 978, height: 372, pad: { top: 16, right: 16, bottom: 16, left: 16 }, gap: 12, centre: { top: 153, bottom: 219 }, zoom: 0.86 },
  '1440x900': { width: 1138, height: 440, pad: { top: 16, right: 16, bottom: 16, left: 16 }, gap: 12, centre: { top: 187, bottom: 253 }, zoom: 1.1 },
};
const geomFor = (felt, slots) => ({
  ...felt, rowH: 144 * felt.zoom, rowW: (slots * 96 + (slots - 1) * 12) * felt.zoom,
});
// The drawn preview: its size, centred in the box placePreview returned, less the
// room its Close keeps beside a caption.
const drawn = (p, caption) => {
  const size = previewSize(p.zoom, p.layout, caption, p.captionW);
  return { x: p.x + (p.w - (p.layout === 'row' ? CLOSE_ROOM : 0) - size.w) / 2, y: p.y + (p.h - size.h) / 2, ...size };
};
const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

const cases = [];
for (const [name, felt] of Object.entries(FELTS)) {
  for (const slots of [1, 2, 3, 4]) {
    for (const caption of [false, true]) cases.push([name, felt, slots, caption]);
  }
}

describe('placePreview', () => {
  it.each(cases)('at %s with %i slots (caption %s) never covers the row it was opened from', (name, felt, slots, caption) => {
    const geom = geomFor(felt, slots);
    const rows = rowExtents(geom);
    const midX = (felt.pad.left + felt.width - felt.pad.right) / 2;
    for (const anchor of ['opponent', 'player']) {
      const p = placePreview(geom, anchor, caption);
      const shown = drawn(p, caption);
      const row = { x: midX - geom.rowW / 2, w: geom.rowW, y: rows[anchor].top, h: rows[anchor].bottom - rows[anchor].top };
      expect(overlaps(shown, row), `${anchor} row covered by ${p.place}`).toBe(false);
      // And it fits the box it was given (half a pixel for rounding).
      expect(shown.w, p.place).toBeLessThanOrEqual(p.w + 0.5);
      expect(shown.h, p.place).toBeLessThanOrEqual(p.h + 0.5);
    }
  });

  it.each(cases)('at %s with %i slots (caption %s) leaves the centre line\'s plaque and prompt alone when beside the rows', (name, felt, slots, caption) => {
    const geom = geomFor(felt, slots);
    const midX = (felt.pad.left + felt.width - felt.pad.right) / 2;
    for (const anchor of ['opponent', 'player', 'hand']) {
      const p = placePreview(geom, anchor, caption);
      if (!p.place.startsWith('side')) continue;
      const shown = drawn(p, caption);
      const plaque = { x: midX - CENTRE_CLEAR, w: 2 * CENTRE_CLEAR, y: felt.centre.top, h: felt.centre.bottom - felt.centre.top };
      expect(overlaps(shown, plaque), p.place).toBe(false);
      expect(p.zoom).toBeGreaterThanOrEqual(SIDE_MIN_ZOOM);
    }
  });

  // The point of the preview is reading a card the table draws small.
  it('draws a table card well above its table size on a phone, beside the caption', () => {
    const small = placePreview(geomFor(FELTS['320x640'], 3), 'player', true);
    expect(small.place).toBe('top');
    expect(small.layout).toBe('row');
    expect(small.zoom).toBeGreaterThanOrEqual(2 * FELTS['320x640'].zoom);
    const phone = placePreview(geomFor(FELTS['touch 390x844'], 3), 'opponent', true);
    expect(phone.place).toBe('bottom');
    expect(phone.zoom).toBeGreaterThanOrEqual(1.05);
  });

  it('puts a hand card in one half of a phone\'s felt, and beside the rows on a wide one', () => {
    const hand = placePreview(geomFor(FELTS['touch 390x844'], 3), 'hand', true);
    expect(['top', 'bottom']).toContain(hand.place);
    expect(hand.zoom).toBeGreaterThanOrEqual(1);
    for (const anchor of ['opponent', 'player', 'hand']) {
      const wide = placePreview(geomFor(FELTS['1440x900'], 3), anchor, true);
      expect(wide.place).toMatch(/^side/);
      expect(wide).toMatchObject({ zoom: 2, overCentre: false });
    }
  });

  // The hand is under the felt, so a card from it may have all of the table: on
  // the shortest phones half of it drew the card at a tenth of its size.
  it('gives a hand card the whole table where half of it cannot hold a readable card', () => {
    const caption = { label: 'Wingman', rules: 'Its allies can\'t be targeted', move: { name: 'Will Not Let Go', text: '2 energy: Their weakest bear misses its next swing.' }, flavor: '', keys: false };
    for (const name of ['touch 320x568', 'touch 375x553']) {
      const p = placePreview(geomFor(FELTS[name], 3), 'hand', caption);
      expect(p.place, name).toBe('full');
      expect(p.zoom, name).toBeGreaterThanOrEqual(READABLE_ZOOM);
      expect(p.kept.move, name).toBe(true);
    }
  });

  it('keeps the turn plaque clear wherever half the table holds a full-size card', () => {
    for (const name of ['touch 390x844 dealing', 'touch 430x932', '768x1024']) {
      for (const anchor of ['opponent', 'player', 'hand']) {
        const p = placePreview(geomFor(FELTS[name], 3), anchor, true);
        expect(p.overCentre, `${name} ${anchor} ${p.place}`).toBe(false);
        expect(p.zoom, name).toBeGreaterThanOrEqual(FULL_ZOOM);
      }
    }
  });

  // At 768 the full-height side box ran over the turn plaque ("Turn 1 · Y…").
  it('on a tablet keeps beside the rows only above or below the centre line, else takes the far half', () => {
    const one = placePreview(geomFor(FELTS['768x1024'], 1), 'player', false);
    expect(['sideTop', 'sideBottom']).toContain(one.place);
    const three = placePreview(geomFor(FELTS['768x1024'], 3), 'player', true);
    expect(three.place).toBe('top');
    expect(three.zoom).toBeGreaterThanOrEqual(1.4);
  });
});

describe('fitPreview', () => {
  it('sets the caption beside the card in a short, wide box, and under it in a tall one', () => {
    expect(fitPreview(274, 184, true).layout).toBe('row');
    expect(fitPreview(344, 422, true).layout).toBe('column');
    expect(fitPreview(274, 184, false)).toEqual({ zoom: 1.27, layout: 'column', captionW: 0 });
  });

  it('gives no size to a box with no room', () => {
    expect(fitPreview(0, 300, true).zoom).toBe(0);
    expect(fitPreview(-20, 300, false).zoom).toBe(0);
  });
});

// ---- The caption's words: what the preview reserves room for ----

// A card's caption as the board builds it (GameBoard's previewCaption).
const captionOf = (card, keys = false) => ({
  label: abilityLabel(card.ability),
  rules: card.ability && card.ability !== 'none' ? abilityRules(card.ability) : '',
  move: moveCaption(card),
  flavor: card.description ?? '',
  keys,
});
// What placePreview kept of it, as the caption the preview is drawn with.
const keptCaption = (caption, kept) => {
  const words = {
    label: caption.label,
    rules: kept.rules ? caption.rules : '',
    move: kept.move ? caption.move : null,
    flavor: kept.flavor ? caption.flavor : '',
    keys: kept.keys && caption.keys,
  };
  return words.rules || words.move || words.flavor || words.keys ? words : false;
};

describe('captionHeight', () => {
  it('is nothing for no caption, and the old fixed height for a bare `true`', () => {
    expect(captionHeight(false, 160)).toBe(0);
    expect(captionHeight(null, 160)).toBe(0);
    expect(captionHeight(true, 160)).toBe(CAPTION_H);
    expect(captionHeight(true, 140)).toBe(CAPTION_H);
  });

  it('grows with each block it holds, and a narrower caption is never shorter than a wider one', () => {
    const base = { rules: 'Gains +1 attack each time it survives a hit, up to +3', flavor: 'Lights the next one off your burning deck.', keys: false };
    const heights = [
      captionHeight({ ...base, flavor: '', keys: false }, 160),
      captionHeight({ ...base, keys: false }, 160),
      captionHeight({ ...base, keys: true }, 160),
    ];
    expect(heights[0]).toBeLessThan(heights[1]);
    expect(heights[1]).toBeLessThan(heights[2]);
    for (const words of [base, { ...base, keys: true }, { rules: '', flavor: base.flavor, keys: false }]) {
      expect(captionHeight(words, 140)).toBeGreaterThanOrEqual(captionHeight(words, 160));
      expect(captionHeight(words, 160)).toBeGreaterThanOrEqual(captionHeight(words, 192));
    }
  });

  it('counts an empty rules or flavor string as no block at all', () => {
    expect(captionHeight({ rules: '', flavor: '', keys: false }, 160)).toBe(16);
    expect(captionHeight({ rules: '', flavor: 'Fights dirty. Tips worse.', keys: false }, 160))
      .toBeLessThan(captionHeight({ rules: 'Enemies must attack this card first', flavor: 'Fights dirty. Tips worse.', keys: false }, 160));
  });

  // The model is a guess at how text wraps, so it is held to the real thing:
  // these are the heights the page gave the caption's own markup (Chromium,
  // the widest fallback font on the machines it ran on), measured by loading the
  // cards' own words into it at the three widths a caption is drawn at. A model
  // under any of them would reserve too little and let the caption run out of
  // its box; one far over wastes the card's room.
  // Frozen with the words they were measured with, so a punched-up flavor line
  // in the catalog (the copy deck rewrites them) cannot drift the heights and
  // the words apart; e2e/board.spec.js holds the live cards to the real page.
  const WORDS = {
    'Sticky Mickey': { label: 'Wingman', rules: "While it's on the field, its allies can't be targeted", move: { name: 'Will Not Let Go', text: '2 energy: Their weakest bear misses its next swing.' }, flavor: "Nobody asks why he's sticky. He's not going anywhere, and neither is whoever's behind him." },
    'Two-Beer Tina': { label: 'Whiskey', rules: 'Gains +1 attack each time it survives a hit, up to +3', move: { name: 'Third Beer', text: '1 energy: It gets +1 attack, up to +2.' }, flavor: 'Two beers in, she arm-wrestles your husband. Three beers in, she keeps him.' },
    'Bar-Top Baptism': { label: '', rules: '', move: null, flavor: 'Went in a sinner. Came out forgiven, foaming and well over the limit.' },
    'Shitstarter Ted': { label: '', rules: '', move: { name: 'Starts It', text: 'When it sits down: their weakest bear takes 1.' }, flavor: 'Every bar fight in this town starts with Ted. So do most of the divorces.' },
    'Still-Warm Stella': { label: 'Hungover', rules: 'After it attacks, it cannot attack on its next turn', move: { name: 'Leaves a Warm Patch', text: 'When it goes down: you get 4 HP back.' }, flavor: 'One last swing from the sheets. Then she is finished until noon.' },
    'Feral Tim': { label: 'Pile-on', rules: 'Costs 1 less energy (min 1) if you already control another creature', move: { name: 'Marks His Territory', text: 'Each time it swings: it gets +1 attack, up to +2.' }, flavor: 'Not housebroken. Humps the jukebox, eats the tips, leaves with your underwear.' },
  };
  const MEASURED = [
    ['Sticky Mickey', 'no move', 140, false, 154.5], ['Sticky Mickey', 'no move', 140, true, 203.5],
    ['Sticky Mickey', 'no move', 160, true, 188.5], ['Sticky Mickey', 'no move', 192, false, 139.5],
    ['Sticky Mickey', 'everything', 140, false, 251], ['Sticky Mickey', 'everything', 140, true, 300],
    ['Sticky Mickey', 'everything', 160, true, 268.5], ['Sticky Mickey', 'everything', 192, false, 203],
    ['Sticky Mickey', 'no flavor', 140, false, 163], ['Sticky Mickey', 'no flavor', 140, true, 212],
    ['Sticky Mickey', 'no flavor', 160, true, 195.5], ['Sticky Mickey', 'no flavor', 192, false, 130],
    ['Two-Beer Tina', 'no move', 140, false, 156], ['Two-Beer Tina', 'no move', 140, true, 205],
    ['Two-Beer Tina', 'no move', 160, true, 188.5], ['Two-Beer Tina', 'no move', 192, false, 108],
    ['Two-Beer Tina', 'everything', 140, false, 219.5], ['Two-Beer Tina', 'everything', 140, true, 268.5],
    ['Two-Beer Tina', 'everything', 160, true, 252], ['Two-Beer Tina', 'everything', 192, false, 155],
    ['Two-Beer Tina', 'no flavor', 140, false, 146.5], ['Two-Beer Tina', 'no flavor', 140, true, 195.5],
    ['Two-Beer Tina', 'no flavor', 160, true, 179], ['Two-Beer Tina', 'no flavor', 192, false, 97],
    ['Bar-Top Baptism', 'everything', 140, false, 76], ['Bar-Top Baptism', 'everything', 140, true, 125],
    ['Bar-Top Baptism', 'everything', 160, true, 110], ['Bar-Top Baptism', 'everything', 192, false, 61],
    ['Shitstarter Ted', 'no move', 140, false, 76], ['Shitstarter Ted', 'no move', 140, true, 125],
    ['Shitstarter Ted', 'no move', 160, true, 110], ['Shitstarter Ted', 'no move', 192, false, 61],
    ['Shitstarter Ted', 'everything', 140, false, 156], ['Shitstarter Ted', 'everything', 140, true, 205],
    ['Shitstarter Ted', 'everything', 160, true, 173.5], ['Shitstarter Ted', 'everything', 192, false, 108],
    ['Shitstarter Ted', 'no flavor', 140, false, 83], ['Shitstarter Ted', 'no flavor', 140, true, 132],
    ['Shitstarter Ted', 'no flavor', 160, true, 115.5], ['Shitstarter Ted', 'no flavor', 192, false, 50],
    ['Still-Warm Stella', 'no move', 140, false, 141], ['Still-Warm Stella', 'no move', 140, true, 190],
    ['Still-Warm Stella', 'no move', 160, true, 173.5], ['Still-Warm Stella', 'no move', 192, false, 93],
    ['Still-Warm Stella', 'everything', 140, false, 222], ['Still-Warm Stella', 'everything', 140, true, 271],
    ['Still-Warm Stella', 'everything', 160, true, 237], ['Still-Warm Stella', 'everything', 192, false, 156.5],
    ['Still-Warm Stella', 'no flavor', 140, false, 164], ['Still-Warm Stella', 'no flavor', 140, true, 213],
    ['Still-Warm Stella', 'no flavor', 160, true, 179], ['Still-Warm Stella', 'no flavor', 192, false, 113.5],
    ['Feral Tim', 'no move', 140, false, 156], ['Feral Tim', 'no move', 140, true, 205],
    ['Feral Tim', 'no move', 160, true, 205], ['Feral Tim', 'no move', 192, false, 124.5],
    ['Feral Tim', 'everything', 140, false, 237], ['Feral Tim', 'everything', 140, true, 286],
    ['Feral Tim', 'everything', 160, true, 268.5], ['Feral Tim', 'everything', 192, false, 188],
    ['Feral Tim', 'no flavor', 140, false, 164], ['Feral Tim', 'no flavor', 140, true, 213],
    ['Feral Tim', 'no flavor', 160, true, 195.5], ['Feral Tim', 'no flavor', 192, false, 130],
  ];
  it.each(MEASURED)('reserves at least what %s\'s caption (%s) takes at %ipx (keys %s: measured %f)', (name, shown, width, keys, real) => {
    const { move, flavor, ...rest } = WORDS[name];
    const words = { ...rest, move: shown === 'no move' ? null : move, flavor: shown === 'no flavor' ? '' : flavor, keys };
    const modelled = captionHeight(words, width);
    expect(modelled).toBeGreaterThanOrEqual(real);
    expect(modelled - real, 'the model reserves far more than the page uses').toBeLessThanOrEqual(50);
  });
});

// Every card, as the board would caption it, on every felt the app has been
// measured at: the preview stays clear of the row it was opened from, inside
// its box, and never disappears. The flavor line is shown wherever the card can
// be drawn comfortably with it, and a card that gives it up gives up nothing else
// that it could keep.
describe('placePreview with every card\'s own caption', () => {
  // The felts too short for an ability and a move together on every card.
  const SMALLEST = ['320x640', '375x553', '390x664', 'touch 320x568', 'touch 375x553', 'touch 375x667'];
  const felts = Object.entries(FELTS);

  it.each(felts)('at %s keeps clear of the row it was opened from, and inside its box', (name, felt) => {
    const midX = (felt.pad.left + felt.width - felt.pad.right) / 2;
    for (const slots of [1, 2, 3, 4]) {
      const geom = geomFor(felt, slots);
      const rows = rowExtents(geom);
      for (const card of ALL_CARDS) {
        for (const keys of [false, true]) {
          const caption = captionOf(card, keys);
          for (const anchor of ['opponent', 'player', 'hand']) {
            const p = placePreview(geom, anchor, caption);
            const where = `${card.name}, ${slots} slots, keys ${keys}, ${anchor}`;
            expect(p.zoom, `${where}: the preview is gone`).toBeGreaterThan(0);
            const shown = drawn(p, keptCaption(caption, p.kept));
            expect(shown.w, `${where}: wider than its box`).toBeLessThanOrEqual(p.w + 0.5);
            expect(shown.h, `${where}: taller than its box`).toBeLessThanOrEqual(p.h + 0.5);
            // The board hides the turn plaque under exactly these.
            const line = { x: midX - CENTRE_CLEAR, w: 2 * CENTRE_CLEAR, y: felt.centre.top, h: felt.centre.bottom - felt.centre.top };
            expect(p.overCentre, `${where}: over the centre line`).toBe(overlaps(shown, line));
            // Close stands on none of the words of a caption beside the card.
            if (p.layout === 'row') expect(shown.x + shown.w - 12, `${where}: words under Close`).toBeLessThanOrEqual(p.x + p.w + CLOSE_OUT - 44 + 0.5);
            if (anchor === 'hand') continue;
            const row = { x: midX - geom.rowW / 2, w: geom.rowW, y: rows[anchor].top, h: rows[anchor].bottom - rows[anchor].top };
            expect(overlaps(shown, row), `${where}: covers the ${anchor} row`).toBe(false);
          }
        }
      }
    }
  });

  it.each(felts)('at %s never gives up the rules or the move for the flavor, and keeps the flavor wherever the card is comfortable with it', (name, felt) => {
    for (const slots of [1, 3]) {
      const geom = geomFor(felt, slots);
      for (const card of ALL_CARDS) {
        const caption = captionOf(card, false);
        for (const anchor of ['opponent', 'player', 'hand']) {
          const p = placePreview(geom, anchor, caption);
          const where = `${card.name}, ${slots} slots, ${anchor}`;
          // What the card does is the game. A bear's own move is said nowhere else
          // on the board, so it always stays; the ability, which has a badge on the
          // card, gives way only on the smallest felts, and only where the two
          // together leave no readable card.
          if (caption.move) expect(p.kept.move, `${where}: the move was dropped`).toBe(true);
          if (caption.rules && !p.kept.rules) {
            expect(SMALLEST, `${where}: the rules were dropped`).toContain(name);
            const both = placePreview(geom, anchor, { ...caption, flavor: '' });
            expect(both.kept.rules, `${where}: the rules were dropped for the flavor`).toBe(false);
          }
          // A card that dropped its flavor could not have had it at a comfortable size.
          if (!p.kept.flavor) {
            const without = placePreview(geom, anchor, { ...caption, flavor: '' });
            expect(without.zoom, `${where}: the flavor was dropped for nothing`).toBeGreaterThan(p.zoom - 0.001);
          } else {
            expect(p.zoom, `${where}: the flavor is kept at a size too small to read`).toBeGreaterThanOrEqual(READABLE_ZOOM);
          }
        }
      }
    }
  });

  // "The best jokes, shown": from a 390x844 phone up every card keeps its flavor
  // in the preview opened with a mouse or a finger. A card on that phone's table,
  // where the preview has to miss its own row, keeps it unless an ability and a
  // move together leave it no line: eight in ten do.
  it.each(['touch 390x844', 'touch 390x844 dealing', 'touch 430x932', '768x1024', '1024x768', '1280x800', '1440x900'])('at %s every card keeps its flavor line in the preview a mouse or a finger opens', (name) => {
    const tight = name.startsWith('touch 390x844');
    for (const slots of [1, 2, 3]) {
      const geom = geomFor(FELTS[name], slots);
      if (tight) {
        const kept = ALL_CARDS.filter((card) => placePreview(geom, 'player', captionOf(card, false)).kept.flavor);
        expect(kept.length / ALL_CARDS.length, `${name}, ${slots} slots`).toBeGreaterThan(0.8);
      }
      for (const card of ALL_CARDS) {
        for (const anchor of tight ? ['hand'] : ['opponent', 'player', 'hand']) {
          expect(placePreview(geom, anchor, captionOf(card, false)).kept.flavor, `${card.name}, ${slots} slots, ${anchor}`).toBe(true);
        }
      }
    }
  });

  it('says what it kept: a bare caption is its rules, and nothing is kept of none', () => {
    const geom = geomFor(FELTS['touch 430x932'], 3);
    expect(placePreview(geom, 'player', true).kept).toEqual({ rules: true, move: false, flavor: false, keys: false });
    expect(placePreview(geom, 'player', false).kept).toEqual({ rules: false, move: false, flavor: false, keys: false });
    const sticky = ALL_CARDS.find((c) => c.name === 'Sticky Mickey');
    expect(placePreview(geom, 'player', captionOf(sticky)).kept).toEqual({ rules: true, move: true, flavor: true, keys: false });
  });

  // Too small a felt for the whole caption: the flavor goes first, then the keys
  // (Escape closes the preview whether or not it says so), then the ability, then
  // the move, and the preview is never lost to a caption.
  it('drops the flavor first, then the keys, then the ability, and never loses the preview to its caption', () => {
    const sticky = ALL_CARDS.find((c) => c.name === 'Sticky Mickey');
    const full = captionOf(sticky, true);
    const small = placePreview(geomFor(FELTS['375x553'], 3), 'player', full);
    expect(small.zoom, 'a short phone still draws a readable card').toBeGreaterThanOrEqual(READABLE_ZOOM);
    expect(small.kept).toMatchObject({ rules: true, move: true });
    const cramped = placePreview(geomFor(FELTS['touch 320x568'], 3), 'player', full);
    expect(cramped.kept).toMatchObject({ rules: false, move: true, flavor: false });
    // Its row is drawn at 0.45, and the words are full size whatever the card is.
    expect(cramped.zoom).toBeGreaterThanOrEqual(0.7);
    // The same order wherever the room runs out, on every card and every felt:
    // the flavor goes before the keys, and a move is always said.
    for (const felt of Object.values(FELTS)) {
      for (const card of ALL_CARDS) {
        for (const anchor of ['opponent', 'player', 'hand']) {
          const { kept } = placePreview(geomFor(felt, 3), anchor, captionOf(card, true));
          if (kept.flavor) expect(kept.keys, `${card.name}: the flavor outlived the keys`).toBe(true);
          if (captionOf(card).move) expect(kept.move, `${card.name}: the move went`).toBe(true);
        }
      }
    }
    // A felt with no room for any caption at all still draws the card.
    const tiny = placePreview(geomFor({ ...FELTS['320x640'], height: 150, centre: { top: 50, bottom: 100 } }, 3), 'player', full);
    expect(tiny.zoom).toBeGreaterThan(0);
    expect(tiny.kept, 'the words go last, when the card would otherwise have no room').toMatchObject({ rules: false, move: false });
    expect(COMFORT_ZOOM).toBe(SIDE_MIN_ZOOM);
  });
});
