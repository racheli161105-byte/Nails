/**
 * Service worker for the two installable apps (customers + owner).
 * Network first, so a change to the site reaches everyone right away;
 * the cached copy is only a fallback when there is no connection.
 * Bookings themselves always go straight to Supabase and are never cached.
 */
const VERSION = "hodaya-v3";
const SHELL = [
  "./", "index.html", "admin.html", "styles.css", "app.js", "admin.js", "api.js", "logic.js", "config.js", "photos.js",
  "favicon.svg", "icon-admin.svg", "font-logo.woff2", "font-montserrat.woff2", "manifest.webmanifest", "admin.webmanifest"
];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith("hodaya-") && k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return; // Supabase, CDN: untouched
  e.respondWith(
    fetch(req)
      .then(res => {
        if (res.ok) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); }
        return res;
      })
      .catch(() => caches.match(req).then(hit => hit || caches.match("index.html")))
  );
});
