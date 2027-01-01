// Warm a lazy chunk without evaluating it. Safari remembers a failed
// import() until the page reloads, so a swallowed warm-up import would make
// the later tap fail even after the network recovered. A fetch puts the
// bytes in the HTTP cache (and the service worker) and leaves the module
// map alone: Battle's own import is then the first evaluation.
//
// The specifier has to be resolved by the caller: import.meta.resolve is
// relative to the module that writes it, and Vite rewrites that call to the
// hashed chunk.
export function prefetchChunk(href) {
  if (!href || typeof fetch !== 'function') return Promise.resolve();
  return fetch(href).then(() => {}, () => {});
}
