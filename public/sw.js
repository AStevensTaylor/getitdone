// The service worker: opens the app without a connection, sends waiting changes when there's one again, and shows
// notifications.

importScripts("/outbox.js");

const SHELL = "shell";
const PHOTOS = "photos";
const FILES = ["/", "/app.js", "/outbox.js", "/rewards.js", "/style.css", "/manifest.webmanifest", "/icon.svg", "/icon-192.png", "/icon-notification.png", "/people.js", "/choose.js", "/now.js", "/calendar.js", "/snooze.js", "/review.js", "/links.js", "/proofs.js"];

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES)));
});
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

/** The app's own files: the server's copy when it answers quickly, else the one kept here. */
function shell(event, path) {
  const fresh = (async () => {
    const res = await fetch(event.request);
    if (!res.ok) throw new Error(`Status ${res.status}`);
    await (await caches.open(SHELL)).put(path, res.clone());
    return res;
  })();
  // An answer that comes too late for this visit is still kept for the next one
  event.waitUntil(fresh.catch(() => {}));
  const kept = async () => (await caches.open(SHELL)).match(path);
  const slow = new Promise((done) => setTimeout(done, 1000)).then(kept);
  return Promise.race([fresh, slow.then((res) => res ?? fresh)]).catch(async (e) => {
    const res = await kept();
    if (res) return res;
    throw e;
  });
}

/** A photo never changes, so one that's here needn't be fetched again. The page removes those no longer listed. */
async function photo(request) {
  const cache = await caches.open(PHOTOS);
  const kept = await cache.match(request);
  if (kept) return kept;
  const res = await fetch(request);
  if (res.ok) await cache.put(request, res.clone());
  return res;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== location.origin) return;
  if (url.pathname.startsWith("/api/photos/")) event.respondWith(photo(request));
  else if (FILES.includes(url.pathname)) event.respondWith(shell(event, url.pathname));
});

const tellPages = async () => {
  for (const page of await self.clients.matchAll({ type: "window" })) page.postMessage("synced");
};

// The browser runs this when a connection is back, even with the app closed. Failing makes it try again later.
self.addEventListener("sync", (event) => {
  event.waitUntil(
    Outbox.flush().then(async (sent) => {
      await tellPages();
      if (!sent) throw new Error("Still offline");
    }),
  );
});

self.addEventListener("push", (event) => {
  const { title, body, tag } = event.data.json();
  event.waitUntil(Promise.all([self.registration.showNotification(title, { body, tag, renotify: true, icon: "/icon-192.png", badge: "/icon-notification.png" }), tellPages()]));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const review = event.notification.tag === "review";
  event.waitUntil(
    self.clients.matchAll({ type: "window" }).then((pages) => {
      if (!pages[0]) return self.clients.openWindow(review ? "/#review" : "/");
      if (review) pages[0].postMessage("review");
      return pages[0].focus();
    }),
  );
});
