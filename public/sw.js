// Service Worker do Fini — PWA seguro
// Cacheia apenas assets públicos estáticos; NUNCA cacheia /api/*
const CACHE_NAME = "fini-static-v3";
const STATIC_ASSETS = [
  "/manifest.json",
  "/favicon.svg",
  "/apple-touch-icon.png",
  "/apple-touch-icon-bento.png",
  "/icon-192.png",
  "/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Dados financeiros e auth SEMPRE vêm da rede (zero cache)
  if (url.pathname.startsWith("/api/")) return;

  // Navegação (HTML): network-first para sempre entregar a versão mais nova
  if (req.mode === "navigate" || url.pathname === "/" || url.pathname === "/index.html") {
    event.respondWith(
      fetch(req).catch(() => caches.match("/index.html"))
    );
    return;
  }

  // Ícones / manifest: network-first para evitar cache obsoleto no iOS/PWA
  if (STATIC_ASSETS.includes(url.pathname)) {
    event.respondWith(
      fetch(req).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return res;
      }).catch(() => caches.match(req))
    );
  }
});
