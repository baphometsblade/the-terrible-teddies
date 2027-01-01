/* Terrible Teddies shell.
   Navigations stay network-first: a cached document after a deploy is a
   stale game, and the age door has to run from that fresh document. Hashed
   /assets/ files are cache-first, because a new build writes new names.
   Card art, sounds, fonts and icons are served from the cache and refreshed
   in the background. HTML, sw.js and API calls are never stored. A 404 is
   never stored either, or a missing chunk would stay missing. */
var CACHE = 'tt-static-v1';
var CACHE_PREFIX = 'tt-';
// Three builds of hashed files, roughly. One production build already writes
// more than a hundred names under /assets/; a lower cap would throw away the
// visit the cache is for. Older names stay reachable on the host for a while.
var HASHED_KEEP = 384;

self.addEventListener('install', function () {
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil((async function () {
    var keys = await caches.keys();
    await Promise.all(keys.filter(function (key) {
      return key.indexOf(CACHE_PREFIX) === 0 && key !== CACHE;
    }).map(function (key) {
      return caches.delete(key);
    }));
    await self.clients.claim();
  })());
});

// Drawn at the address the player asked for, so it reloads that address: a
// friend's link, or a dare, is still in the bar when the connection returns.
// A browser with a weak signal, or a Wi-Fi with nothing behind it, never thinks
// it is offline and so never says it is back: the page asks the site every five
// seconds as well.
var OFFLINE = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">'
  + '<meta name="viewport" content="width=device-width, initial-scale=1">'
  + '<meta name="robots" content="noindex">'
  + '<title>Terrible Teddies</title>'
  + '<style>body{margin:0;box-sizing:border-box;min-height:100vh;display:grid;place-items:center;background:#100e0c;color:#f7f1e8;font-family:system-ui,sans-serif;text-align:center;padding:24px}'
  + 'h1{font-size:1.4rem;margin:0 0 8px}p{color:#cbb59a;margin:0 0 16px}'
  + 'button,a{box-sizing:border-box;display:inline-flex;align-items:center;min-height:44px;padding:0 20px;border:0;border-radius:12px;background:#fbbf24;color:#100e0c;font:inherit;font-weight:700;text-decoration:none;cursor:pointer}'
  + 'button:focus-visible,a:focus-visible{outline:2px solid #fbbf24;outline-offset:3px}</style>'
  + '</head><body><div><p>18+</p><h1>Could not reach the bar</h1>'
  + '<p>Check your connection, then reload. This page also reloads by itself when the connection comes back.</p>'
  + '<button type="button">Reload</button>'
  + '<noscript><style>button{display:none}</style><a href="">Reload</a></noscript></div>'
  + '<script>var ask,look=setInterval(function(){if(ask)ask.abort();if(document.hidden)return;ask=new AbortController();'
  + 'fetch("/",{method:"HEAD",cache:"no-store",signal:ask.signal}).then(function(r){if(r.ok)again()},function(){})},5000);'
  + 'function again(){clearInterval(look);location.reload()}'
  + 'document.querySelector("button").addEventListener("click",again);addEventListener("online",again)</script>'
  + '</body></html>';

function offlinePage() {
  return new Response(OFFLINE, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function cacheable(response) {
  // 'basic' is a same-origin browser response. Node's Response is 'default',
  // which the unit tests use. Opaque and error responses stay out.
  return response && response.ok && (response.type === 'basic' || response.type === 'default');
}

function hashedAsset(pathname) {
  return pathname.indexOf('/assets/') === 0;
}

function revisitable(pathname) {
  return pathname.indexOf('/cards/') === 0
    || pathname.indexOf('/sounds/') === 0
    || /\.(?:png|jpe?g|webp|avif|woff2?|ico)$/.test(pathname);
}

function keepAlive(event, work) {
  if (event && typeof event.waitUntil === 'function') {
    event.waitUntil(Promise.resolve(work).catch(function () {}));
  }
}

async function trimHashed(cache) {
  var keys = await cache.keys();
  var hashed = [];
  var i;
  for (i = 0; i < keys.length; i += 1) {
    try {
      if (new URL(keys[i].url).pathname.indexOf('/assets/') === 0) hashed.push(keys[i]);
    } catch (_e) { /* a key that is not a URL is left alone */ }
  }
  var extra = hashed.length - HASHED_KEEP;
  for (i = 0; i < extra; i += 1) await cache.delete(hashed[i]);
}

async function putSafe(request, response, event) {
  var copy = response.clone();
  var work = caches.open(CACHE).then(function (cache) {
    return cache.put(request, copy).then(function () { return trimHashed(cache); });
  }).catch(function () {});
  keepAlive(event, work);
  await work;
}

async function cacheFirst(request, event) {
  try {
    var cache = await caches.open(CACHE);
    var hit = await cache.match(request);
    if (hit) return hit;
  } catch (_e) {
    return fetch(request);
  }
  var response = await fetch(request);
  if (cacheable(response)) await putSafe(request, response, event);
  return response;
}

// One refresh per URL. Two tabs that ask while a deploy is replacing a
// picture would otherwise race, and the older answer could land last.
var refreshing = Object.create(null);

function refresh(request, event) {
  var key = request.url;
  if (!refreshing[key]) {
    var work = fetch(request).then(function (response) {
      if (cacheable(response)) {
        return putSafe(request, response, event).then(function () { return response; });
      }
      return response;
    }).catch(function () { return null; }).then(function (response) {
      delete refreshing[key];
      return response;
    });
    refreshing[key] = work;
    keepAlive(event, work);
  }
  // Each waiter needs its own body: two tabs sharing one Response would
  // leave the second with "body already read".
  return refreshing[key].then(function (response) {
    return response ? response.clone() : null;
  });
}

async function staleWhileRevalidate(request, event) {
  var hit;
  try {
    var cache = await caches.open(CACHE);
    hit = await cache.match(request);
  } catch (_e) {
    return fetch(request);
  }
  var fresh = refresh(request, event);
  if (hit) return hit;
  var response = await fresh;
  if (response) return response;
  throw new TypeError('Failed to fetch');
}

self.addEventListener('push', function (event) {
  var data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (_e) {
    data = {};
  }
  var title = data.title || 'Terrible Teddies';
  var body = data.body || '';
  event.waitUntil(self.registration.showNotification(title, {
    body: body,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    data: { url: data.url || '/' },
  }));
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var url = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    var i;
    for (i = 0; i < list.length; i += 1) {
      if (list[i].focus) {
        // Focusing leaves the window on whatever it was showing, and the
        // address in the payload would be dropped: tell the page where the
        // notification pointed, and let it open that itself (App). Not
        // client.navigate(): that reloads the page, and a reload in the
        // middle of a battle books a loss. A page that does not listen (an
        // older build) just takes the focus, as it always did.
        if (list[i].postMessage) list[i].postMessage({ type: 'open-url', url: url });
        return list[i].focus();
      }
    }
    if (self.clients.openWindow) return self.clients.openWindow(url);
    return undefined;
  }));
});

self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.method !== 'GET') return;
  var url;
  try {
    url = new URL(request.url);
  } catch (_e) {
    return;
  }
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    // cache: 'reload' so a cached index.html cannot answer a dead network and
    // leave the loader up. The document is never stored: the age door and the
    // chunk names both live in it, and a stale copy would trap a deploy.
    event.respondWith(fetch(request, { cache: 'reload' }).catch(offlinePage));
    return;
  }

  if (url.pathname === '/sw.js' || url.pathname === '/' || url.pathname === '/index.html') return;

  if (hashedAsset(url.pathname)) {
    event.respondWith(cacheFirst(request, event));
    return;
  }
  if (revisitable(url.pathname) || url.pathname === '/manifest.json') {
    event.respondWith(staleWhileRevalidate(request, event));
  }
});
