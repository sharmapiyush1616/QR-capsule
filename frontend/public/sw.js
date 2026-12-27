const CACHE_NAME = "qr-capsule-v6";
const SHELL = ["/", "/manifest.webmanifest", "/icon.svg"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((keys) =>
    Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
  ));
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const requestUrl = new URL(event.request.url);
  if (
    requestUrl.pathname.startsWith("/api/")
    || requestUrl.pathname.startsWith("/upload")
    || requestUrl.pathname.startsWith("/auth/")
    || requestUrl.pathname.startsWith("/capsules/")
    || requestUrl.pathname.startsWith("/view/")
    || requestUrl.pathname.startsWith("/download/")
    || requestUrl.pathname.startsWith("/files/")
  ) return;
  if (event.request.mode === "navigate") {
    event.respondWith(fetch(event.request).then((response) => {
      const copy = response.clone();
      caches.open(CACHE_NAME).then((cache) => cache.put("/", copy));
      return response;
    }).catch(() => caches.match("/") ));
    return;
  }
  event.respondWith(fetch(event.request).catch(() => caches.match(event.request)));
});
