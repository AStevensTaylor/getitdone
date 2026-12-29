import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { createApp } from "./app.ts";
import { Checker } from "./checker.ts";
import { Store } from "./store.ts";
import { LocalVision } from "./vision.ts";

const env = process.env;
const host = env.HOST || "127.0.0.1";
const port = Number(env.PORT || 4100);
const dataDir = resolve(env.DATA_DIR || "data");
const password = env.APP_PASSWORD || undefined;

if (!password && !["127.0.0.1", "localhost", "::1"].includes(host)) {
  console.error("Set APP_PASSWORD before opening the app to other devices (HOST is not this machine only).");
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
const checker = new Checker(store, vision);
const server = createApp({ store, checker, vision, dataDir, ...(password ? { password } : {}) });

// Every minute: close repeats that ran out of time, and retry photos that waited for the model
const tick = () => {
  store.sweep();
  void checker.run();
};
tick();
setInterval(tick, 60_000);

server.listen(port, host, () => console.log(`GetItDone is on http://${host}:${port}`));
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close();
    store.close();
    process.exit(0);
  });
}
