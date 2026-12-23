// Cards whose picture is off the wall until a new one is drawn. The card
// itself plays exactly as before: its art slot shows the night-felt card back
// (ArtOrEmoji), nothing asks for its files (preloadArt.js), and the caption
// line in the Collection says the picture is away.
//
// The files are gone from public/cards as well. The list is still needed: a
// browser keeps a card picture for a day and may show it for a week after
// that (vercel.json), so a deleted file alone would leave the old picture up
// for anyone who had seen it, and cost everyone else three refused requests.
//
// Why each one came down, and what the new picture has to fix, is in
// art/held/pictures-out.json. To put one back: draw it, look at it, run
// npm run art:thumbs, take the id out of this list (its row in that file
// stays), give it its next number in PICTURE_TAKES below, and read its line in
// pictureCaptions.js against the new picture.
export const PICTURES_OUT = Object.freeze([
  '8', '19', '27', '65', '78', '89', '90', '91', '96', 'ck-rita', 'hd-honour', 'hd-lap', 'lo-last-pour',
  'lg-stiff',
]);

const OUT = new Set(PICTURES_OUT);

/** Whether this card's picture is away being redrawn. */
export const pictureIsOut = (id) => OUT.has(String(id));

/** What the caption slot says meanwhile. */
export const PICTURE_OUT_CAPTION = 'This portrait has gone back to the artist. The bear is still working tonight.';

// Which take of a picture is on the wall, for cards on their second or later.
// A new picture goes out under the old file name, and a browser that holds the
// old file would go on showing it for days (vercel.json), so its address has to
// change with it: preloadArt.js puts the take on the end of the URL. A number
// is never lowered or removed, not even when that picture comes down in turn:
// the next one has to be higher than every take a browser may still hold.
export const PICTURE_TAKES = Object.freeze({
});

/** '' for a first picture, '?take=2' for a redrawn one. */
export const pictureTake = (id) => {
  const take = Object.prototype.hasOwnProperty.call(PICTURE_TAKES, String(id)) ? PICTURE_TAKES[String(id)] : 1;
  return take > 1 ? `?take=${take}` : '';
};
