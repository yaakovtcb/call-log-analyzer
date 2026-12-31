// Lets the installed app open without a connection.
// Network first: online you always get the latest page; the cache is only the offline fallback.
const CACHE = "call-log-v2"; // bump when FILES changes
const FILES = ["cdr_analyzer.html", "manifest.webmanifest", "icon-192.png", "icon-512.png",
  "fonts/heebo-hebrew.woff2", "fonts/heebo-latin.woff2", "fonts/plexmono-400-latin.woff2", "fonts/plexmono-500-latin.woff2"];
const SHARE_CACHE = "call-log-share"; // files shared from Android, until the page picks them up (same name in cdr_analyzer.html)

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    // only our own old versions: other apps on yaakovtcb.github.io (timer144) share this cache storage
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith("call-log-") && k !== CACHE && k !== SHARE_CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Android "Share" posts the files here (manifest share_target). Keep them, then open the page, which reads and deletes them.
async function receiveShare(req) {
  try {
    const form = await req.formData();
    const cache = await caches.open(SHARE_CACHE);
    for (const old of await cache.keys()) await cache.delete(old);
    let i = 0;
    for (const f of form.getAll("calls")) {
      if (typeof f === "string") continue;
      await cache.put(new Request(new URL(`shared/${i++}`, self.registration.scope)),
        new Response(f, { headers: { "X-File-Name": encodeURIComponent(f.name || "shared.xml") } }));
    }
  } catch { /* the page reports that no file arrived */ }
  return Response.redirect(new URL("cdr_analyzer.html?shared=1", self.registration.scope).href, 303);
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method === "POST" && new URL(req.url).pathname.endsWith("/share-target")) { e.respondWith(receiveShare(req)); return; }
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return; // other sites are left to the browser
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
        return res;
      })
      .catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => hit || Promise.reject(new Error("offline")))));
});
