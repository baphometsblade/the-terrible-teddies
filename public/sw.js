/* Terrible Teddies shell.
   Installability wants a fetch handler. This one is network-first for
   navigations and does not cache scripts, styles or images: a cached bundle
   after a deploy is a stale game. Nothing else is intercepted, so an image
   or a chunk loads exactly as it would with no worker. */
self.addEventListener('install', function () {
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil(self.clients.claim());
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
  if (event.request.mode !== 'navigate') return;
  // cache: 'reload' so a cached index.html cannot answer a dead network and
  // leave the loader up. The shell does not keep a bundle; a failed navigation
  // is the offline page.
  event.respondWith(fetch(event.request, { cache: 'reload' }).catch(function () {
    // 200, and never stored: a 503 is an error page some browsers replace
    // with their own, and a cached copy of this document would be the game
    // the next time the network is up.
    return new Response(OFFLINE, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }));
});
