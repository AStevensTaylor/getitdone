import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { createApp } from "./app.ts";
import { Checker } from "./checker.ts";
import type { AuthMode } from "./identity.ts";
import { WebMaps } from "./map.ts";
import { Notifier, WebPush } from "./notify.ts";
import { Store } from "./store.ts";
import { LocalVision } from "./vision.ts";

const env = process.env;
const host = env.HOST || "127.0.0.1";
const port = Number(env.PORT || 4100);
const dataDir = resolve(env.DATA_DIR || "data");
const auth = (env.AUTH || "local") as AuthMode;

if (auth !== "local" && auth !== "tailscale") {
  console.error("AUTH must be local or tailscale.");
  process.exit(1);
}
// Anyone who can reach the port directly could claim to be anybody, so only Tailscale Serve, on this machine, may
if (!["127.0.0.1", "localhost", "::1"].includes(host)) {
  console.error("HOST must be this machine only. To reach the app from other devices, use Tailscale Serve (see the README).");
  process.exit(1);
}

mkdirSync(dataDir, { recursive: true, mode: 0o700 });
const store = new Store(dataDir);
const vision = new LocalVision({
  url: env.VISION_URL || "http://localhost:11434/v1",
  model: env.VISION_MODEL || "qwen4:35b-a3b",
  effort: env.VISION_EFFORT ?? "low",
  ...(env.VISION_API_KEY ? { apiKey: env.VISION_API_KEY } : {}),
});
const push = new WebPush(dataDir, env.PUSH_CONTACT || "mailto:admin@example.com");
const notifier = new Notifier(store, push);
const checker = new Checker(store, vision, notifier);
const maps = new WebMaps({
  tileUrl: env.MAP_TILE_URL || "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
  searchUrl: env.MAP_SEARCH_URL || "https://nominatim.openstreetmap.org/search",
  cacheDir: join(dataDir, "map"),
});
const server = createApp({ store, checker, vision, notifier, push, maps, auth, appCert: env.ANDROID_APP_CERT?.replaceAll(":", "").toLowerCase() || undefined, apk: env.ANDROID_APP || join(dataDir, "getitdone.apk") });

// Every minute: close repeats that ran out of time, send reminders, and retry photos that waited for the model
const tick = () => {
  // One that fails doesn't stop the others, or the server
  for (const job of [() => store.sweep(), () => notifier.due(), () => notifier.review(), () => checker.run()]) {
    void (async () => job())().catch((e: unknown) => console.error("Every minute:", e));
  }
};
tick();
for (const task of store.timed()) notifier.timer(task);
setInterval(tick, 60_000);

server.listen(port, host, () => console.log(`GetItDone is on http://${host}:${port}`));
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close();
    store.close();
    process.exit(0);
  });
}
