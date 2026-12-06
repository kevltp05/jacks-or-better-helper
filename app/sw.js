// Service worker: keeps a copy of the app on the device so it opens with no
// computer and no internet. Nothing here talks to any server except to fetch
// the app's own files.
//
// How updates work: the whole app is saved under one version name. The
// published copy has VERSION replaced by a fingerprint of the app's files
// (scripts/build-site.js), so when any file changes this file changes too. The
// browser notices on the next visit with a connection, saves a complete new
// copy, and switches to it - never a mix of old and new files.
const VERSION = "18d3146af1";
const CACHE = `job-helper-${VERSION}`;

// Everything the app needs to run. Paths are relative to this file.
const FILES = [
  "./",
  "./index.html",
  "./app.css",
  "./app.js",
  "./advice.js",
  "./templates.json",
  "./words.json",
  "./manifest.webmanifest",
  "./icon-192.png",
  "./icon-512.png",
  "./icon-180.png",
  "../src/engine.js",
  "../src/fast.js",
  "../src/vision.js",
  "../src/phase.js",
];

// While developing on this computer, always prefer the newest file so an edit
// shows up on the next reload; the saved copy is only the fallback.
const DEVELOPING = ["localhost", "127.0.0.1", "[::1]"].includes(self.location.hostname);

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: "reload" }))))
      // A new version waits until the app has been closed before taking over,
      // so a running app never gets half of its files from the next version.
      .then(() => (DEVELOPING ? self.skipWaiting() : undefined))
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((name) => name.startsWith("job-helper-") && name !== CACHE).map((name) => caches.delete(name))))
      .then(() => (DEVELOPING ? self.clients.claim() : undefined))
  );
});

const unavailable = () =>
  new Response("Not saved on this device and no connection.", { status: 503, headers: { "Content-Type": "text/plain" } });

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      if (DEVELOPING) {
        try {
          const response = await fetch(request);
          if (response.ok) cache.put(request.url.split("?")[0], response.clone());
          return response;
        } catch {
          return (await cache.match(request, { ignoreSearch: true })) || unavailable();
        }
      }
      // Published copy: the saved file if there is one, the network only for
      // extras that are not part of the saved app.
      const saved = await cache.match(request, { ignoreSearch: true });
      if (saved) return saved;
      try {
        return await fetch(request);
      } catch {
        return unavailable();
      }
    })
  );
});

// The page asks whether every file is saved, to tell the user honestly.
self.addEventListener("message", (event) => {
  if (event.data !== "saved?") return;
  event.waitUntil(
    caches
      .open(CACHE)
      .then(async (cache) => {
        const checks = await Promise.all(FILES.map((file) => cache.match(new Request(file), { ignoreSearch: true })));
        return checks.every(Boolean);
      })
      .then((complete) => event.source.postMessage({ saved: complete, version: VERSION }))
  );
});
