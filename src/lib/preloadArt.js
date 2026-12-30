// Start the pictures a fight is about to show, the moment the player sits
// down, so the first hand is not a row of empty frames. Thumbs, which is what a
// board draws, or the mid size where it is drawn large on a dense screen
// (GameBoard's artAhead). The full plates are several times the size.

import { pictureIsOut, pictureTake } from '@/data/picturesOut';

// A card id is a positive integer, or an expansion slug such as ma-1.
// Anything else (a path, a blank, a joke string) is not a file we will ask for.
const SLUG = /^[a-z]{2,6}-[a-z0-9-]{1,40}$/;
const THUMB = /^\/cards\/thumbs\/(\d+|[a-z]{2,6}-[a-z0-9-]{1,40})\.(?:webp|avif)(?:\?take=\d+)?$/;

// Every card picture ships as WebP, and its small sizes also as AVIF
// (about a fifth smaller at better fidelity; scripts/lib/card-art-variants.mjs).
// <picture> lets the browser choose for what it draws. A preload made in
// script has no <picture>, so it has to ask for the format the page will
// pick, or the card is downloaded twice: this is that answer, found once by
// decoding a 1x1 AVIF. Until the probe has answered it is WebP, which every
// browser that runs the game decodes.
const AVIF_PROBE =
  'data:image/avif;base64,AAAAHGZ0eXBhdmlmAAAAAG1pZjFhdmlmbWlhZgAAANZtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAACJpbG9jAAAAAERAAAEAAQAAAAAA+gABAAAAAAAAAB0AAAAjaWluZgAAAAAAAQAAABVpbmZlAgAAAAABAABhdjAxAAAAAA5waXRtAAAAAAABAAAAVmlwcnAAAAA4aXBjbwAAAAxhdjFDgSACAAAAABRpc3BlAAAAAAAAAAEAAAABAAAAEHBpeGkAAAAAAwgICAAAABZpcG1hAAAAAAAAAAEAAQOBAgMAAAAlbWRhdBIACgc4AAaQENBpMhAZQmMEwAA0AACQQM6Xt10S';
let avif = null;
let probing = null;

/**
 * Whether this browser decodes AVIF. Resolves once and caches; false
 * without an Image constructor (tests, a server).
 */
export const detectAvif = (Img = globalThis.Image) => {
  if (avif !== null) return Promise.resolve(avif);
  if (probing) return probing;
  if (typeof Img !== 'function') return Promise.resolve(false);
  probing = new Promise((resolve) => {
    const img = new Img();
    const done = (ok) => { avif = ok; probing = null; resolve(ok); };
    img.onload = () => done(img.width > 0);
    img.onerror = () => done(false);
    img.src = AVIF_PROBE;
  });
  return probing;
};

/** The format a script-made request for a small card picture should use. */
export const preferredArtFormat = () => (avif ? 'avif' : 'webp');

/** For tests: forget the probe's answer. */
export const resetArtFormatProbe = () => { avif = null; probing = null; };

/** The id as a filename stem, or null when it is not a card id. */
export const cardArtId = (id) => {
  if (typeof id === 'string' && SLUG.test(id)) return id;
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) return null;
  return String(n);
};

// The stem to ask for, or null when there is no picture to ask for: not a card
// id, or a card whose picture is away being redrawn (src/data/picturesOut.js).
const pictureStem = (id) => (pictureIsOut(id) ? null : cardArtId(id));

/**
 * The thumb URL for a card id, or null when it has no picture. In the
 * format this browser's <picture> would choose, unless one is asked for.
 */
export const thumbUrl = (id, format = preferredArtFormat()) => {
  const safe = pictureStem(id);
  return safe ? `/cards/thumbs/${safe}.${format === 'avif' ? 'avif' : 'webp'}${pictureTake(id)}` : null;
};

/**
 * Every file for a card id, by size then format, or null when it has no
 * picture. The full plate is WebP only (an AVIF of it saved nothing at the
 * same fidelity).
 */
export const cardArtSources = (id) => {
  const safe = pictureStem(id);
  if (!safe) return null;
  const take = pictureTake(id);
  return {
    thumb: { avif: `/cards/thumbs/${safe}.avif${take}`, webp: `/cards/thumbs/${safe}.webp${take}` },
    mid: { avif: `/cards/mid/${safe}.avif${take}`, webp: `/cards/mid/${safe}.webp${take}` },
    full: { webp: `/cards/${safe}.webp${take}` },
  };
};

/**
 * Whether a path a card spells out for itself (art, artThumb) is the house's
 * own file. The sets write the plain path; the house address may carry the
 * take of a redrawn picture, and it is the house address that is asked for.
 */
export const isHouseFile = (path, houseUrl) => !path || path === houseUrl.split('?')[0];

// The pixel widths of each size, for srcset.
export const ART_WIDTHS = { thumb: 192, mid: 480, full: 768 };
export const THUMB_HEIGHT = 256;

/**
 * The thumb a small grid should offer: AVIF where the house files exist,
 * WebP as the fallback, with the file's own pixel size so the slot does not
 * jump. A card that names some other thumb keeps that file and no srcset.
 */
export function responsiveThumb(id, artThumb, sizes = '(min-width: 640px) 140px, 45vw') {
  if (pictureIsOut(id)) return null;
  const house = cardArtSources(id);
  const houseThumb = house?.thumb.webp;
  const useHouse = Boolean(house) && isHouseFile(artThumb, houseThumb);
  const src = useHouse ? houseThumb : (artThumb || houseThumb);
  if (!src) return null;
  return {
    src,
    avifSrcSet: useHouse ? `${house.thumb.avif} ${ART_WIDTHS.thumb}w` : null,
    webpSrcSet: useHouse
      ? `${house.thumb.webp} ${ART_WIDTHS.thumb}w, ${house.mid.webp} ${ART_WIDTHS.mid}w`
      : null,
    sizes,
    width: ART_WIDTHS.thumb,
    height: THUMB_HEIGHT,
  };
}

/** The full-plate URL for a card id, or null when it has no picture. */
export const fullArtUrl = (id) => {
  const safe = pictureStem(id);
  return safe ? `/cards/${safe}.webp${pictureTake(id)}` : null;
};

/**
 * Ask the browser to fetch each thumb, or each `size` 'mid'. Deduped, and a
 * no-op without `document` (tests, a server). Returns the URLs it asked for.
 */
export const preloadCardThumbs = (ids, doc = globalThis.document, size = 'thumb') => {
  // The <picture> on each card waits for the AVIF probe (main.jsx starts it
  // at boot). A preload made before that answer asks for WebP, then the card
  // asks for AVIF, and a slow connection downloads every thumb twice.
  if (avif === null && probing) {
    probing.then(() => preloadCardThumbs(ids, doc, size));
    return [];
  }
  const urls = [];
  const seen = new Set();
  for (const id of ids || []) {
    const url = size === 'mid' ? cardArtSources(id)?.mid[preferredArtFormat()] : thumbUrl(id);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    urls.push(url);
    if (!doc) continue;
    const img = doc.createElement('img');
    img.decoding = 'async';
    img.alt = '';
    img.src = url;
  }
  return urls;
};

export const isThumbUrl = (url) => THUMB.test(url);
