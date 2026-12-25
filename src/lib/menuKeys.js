// Arrow keys across the main menu's tiles. Tab still visits every tile; the
// arrows are the extra step a grid owes, and they stop at the edge rather
// than wrapping (wrapping hides the boundary from a keyboard).
//
// The menu is three grids, not one: two of four tiles and a row of three,
// stacked on a phone and, from md, the first two side by side. So the arrows
// go by the rows as they are drawn.

/**
 * The rows the menu is drawing, each a list of tile indexes left to right.
 * `half` groups stand side by side in pairs when there is room (`wide`).
 * @param {{ count: number, columns: number, half: boolean }[]} groups
 * @param {boolean} wide
 * @returns {number[][]}
 */
export function menuRows(groups, wide) {
  /** @type {number[][]} */
  const rows = [];
  let next = 0;
  let beside = -1;
  for (const { count, columns, half } of groups) {
    /** @type {number[][]} */
    const own = [];
    for (let at = 0; at < count; at += columns) {
      own.push(Array.from({ length: Math.min(columns, count - at) }, (_, i) => next + at + i));
    }
    next += count;
    if (wide && half && beside >= 0) {
      const start = beside;
      own.forEach((row, i) => { rows[start + i] = [...(rows[start + i] ?? []), ...row]; });
      beside = -1;
    } else {
      beside = wide && half ? rows.length : -1;
      rows.push(...own);
    }
  }
  return rows;
}

/**
 * The tile an arrow leaves `index` for, or null when the arrow leaves the
 * menu. Between rows of different lengths it goes to the tile that is under
 * (or over) the one it left.
 * @param {number[][]} rows
 * @param {number} index
 * @param {string} key
 * @returns {number | null}
 */
export function neighborInRows(rows, index, key) {
  const r = rows.findIndex((row) => row.includes(index));
  if (r < 0) return null;
  const row = rows[r];
  const c = row.indexOf(index);
  if (key === 'ArrowRight') return row[c + 1] ?? null;
  if (key === 'ArrowLeft') return row[c - 1] ?? null;
  if (key !== 'ArrowDown' && key !== 'ArrowUp') return null;
  const to = rows[r + (key === 'ArrowDown' ? 1 : -1)];
  if (!to) return null;
  return to[Math.floor(((c + 0.5) * to.length) / row.length)];
}
