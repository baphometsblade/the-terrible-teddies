// Title and description for a legal page, kept off the boot path: main.jsx
// imports legalKind from legalRoutes.js, so anything in that file is in the
// entry chunk. LegalPage is lazy and can load this with the page.

const SHARE_TAGS = [
  ['meta[name="description"]', 'content'],
  ['meta[property="og:title"]', 'content'],
  ['meta[property="og:description"]', 'content'],
  ['meta[name="twitter:title"]', 'content'],
  ['meta[name="twitter:description"]', 'content'],
];

/**
 * Gives a legal page its own title and description for search and sharing,
 * still marked 18+. Returns the undo.
 */
export function pointLegalShare({ title, description }, doc = typeof document !== 'undefined' ? document : null) {
  if (!doc || !title || !description) return () => {};
  const before = SHARE_TAGS.map(([selector]) => {
    const node = doc.querySelector(selector);
    return [node, node?.getAttribute('content')];
  });
  const set = (selector, value) => doc.querySelector(selector)?.setAttribute('content', value);
  set('meta[name="description"]', description);
  set('meta[property="og:title"]', title);
  set('meta[property="og:description"]', description);
  set('meta[name="twitter:title"]', title);
  set('meta[name="twitter:description"]', description);
  return () => {
    for (const [node, value] of before) {
      if (node && value != null) node.setAttribute('content', value);
    }
  };
}
