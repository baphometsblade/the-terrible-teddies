// The sign-in frame ends where the cookie bar starts. When that edge falls
// through a control, the first view shows the control cut in half. This
// picks the frame height that ends in the gap above the cut control, or
// null when nothing is cut (or the cut is too near the top to give room up).
// Rects are in viewport coordinates, as getBoundingClientRect gives them,
// with the frame scrolled to its top.
export const AUTH_FIT_GAP = 6;
export const AUTH_FIT_MIN = 160;

export function authFitHeight(frameTop, edge, rects) {
  let cut = null;
  for (const r of rects) {
    if (!(r.bottom > r.top)) continue;
    if (r.top < edge - 1 && r.bottom > edge + 1) cut = cut == null ? r.top : Math.min(cut, r.top);
  }
  if (cut == null) return null;
  const h = Math.floor(cut - frameTop - AUTH_FIT_GAP);
  return h >= AUTH_FIT_MIN ? h : null;
}
