// The name strip on an overlapped hand card. The strip is the whole visible
// slice of the card, up to where the next card starts. On a 390px phone that
// slice is about 52px, and at 10px a word like McFuckface is 54px, so the
// type steps down to 8.5px when the slice is narrow.
export const HAND_NAME_NARROW = 60;

export function handNameStripStyle(step) {
  const width = Math.max(44, step);
  return step < HAND_NAME_NARROW
    ? { width, fontSize: 8.5, lineHeight: '10px' }
    : { width, fontSize: 10, lineHeight: '12px' };
}
