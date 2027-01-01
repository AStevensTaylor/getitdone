// Keeps the app up to date from the project's releases on GitHub. A newer one is downloaded when that's free, and
// installed while nobody is using the app, once Android has been told to allow it.

import { File, Paths } from "expo-file-system";
import kv from "expo-sqlite/kv-store";
import { useSyncExternalStore } from "react";
import { AppState } from "react-native";
import Updates from "../modules/updates";
import { newerRelease } from "./releases";

export const version = Updates.version;
export const updatesText = "New versions come from GitHub, over Wi-Fi. Once you've let this app install them, they go in by themselves on Android 12 and later, while you're not using it.";
const CHECK_EVERY = 3_600_000;
/** How long the app has to have been left alone before an update may close it. */
const LEFT_ALONE = 10 * 60_000;

/** A newer version that's been downloaded. */
interface Ready { hash: string; version: string; code: number }
const file = () => new File(Paths.cache, "update.apk");
const path = () => decodeURIComponent(file().uri.replace(/^file:\/\//, ""));

let ready = ((): Ready | null => {
  const kept = JSON.parse(kv.getItemSync("update") ?? "null") as Ready | null;
  // It may be what's running now, and Android clears the cache by itself
  return kept && kept.code > Updates.code && file().exists ? kept : null;
})();
const listeners = new Set<() => void>();
function setReady(next: Ready | null) {
  ready = next;
  kv.setItemSync("update", JSON.stringify(next));
  for (const l of listeners) l();
}
export const useUpdate = () => useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => ready);

// Started in the background, there was nobody using it
let lastUsed = AppState.currentState === "active" ? Date.now() : 0;
AppState.addEventListener("change", () => (lastUsed = Date.now()));

let checking: Promise<void> | null = null;
// Kept, as Android starts the app afresh for each run in the background
const checked = () => Number(kv.getItemSync("updateChecked") ?? 0);
/** See whether there's a newer version, and get it. By hand, it also does so on a connection that may cost money. */
export function checkForUpdate(byHand = false): Promise<void> {
  if (checking || (!byHand && Math.abs(Date.now() - checked()) < CHECK_EVERY)) return checking ?? Promise.resolve();
  return (checking = check(byHand).finally(() => (checking = null)));
}
async function check(byHand: boolean) {
  kv.setItemSync("updateChecked", String(Date.now()));
  const latest = await newerRelease(Updates.version, "GetItDone-android.apk");
  if (!latest) return setReady(null);
  const hash = latest.sha256;
  if (ready?.hash === hash && file().exists) return;
  // Looked at before, and no use to this app
  if (kv.getItemSync("updateNotNewer") === hash) return setReady(null);
  if (!byHand && Updates.metered()) return;
  setReady(null);
  await File.downloadFileAsync(latest.url, file(), { idempotent: true });
  const found = await Updates.inspect(path());
  if (found.hash !== hash) throw new Error("The update didn't arrive in one piece. Try again.");
  if (found.code > Updates.code) return setReady(found);
  kv.setItemSync("updateNotNewer", hash);
  file().delete();
}

/** Install what's ready. It closes the app, so this only comes back if it didn't work. */
export async function install(): Promise<void> {
  if (!Updates.allowed()) return Updates.askAllowed();
  const problem = await Updates.install(path(), false);
  // "asked": it's up to them now, in Android's own window
  if (problem !== "asked") throw new Error(`Android couldn't install the update: ${problem}`);
}

/** Check, and install what's ready if nobody would notice. For when Android runs the app in the background. */
export async function updateQuietly(): Promise<void> {
  await checkForUpdate();
  if (!ready || !Updates.canBeQuiet || !Updates.allowed() || AppState.currentState === "active" || Date.now() - lastUsed < LEFT_ALONE) return;
  // Once for each version: if Android wants to ask after all, the app says it's ready instead
  if (kv.getItemSync("updateTried") === ready.hash) return;
  kv.setItemSync("updateTried", ready.hash);
  const problem = await Updates.install(path(), true);
  // They opened the app meanwhile, so there'll be another time
  if (problem === "in use") kv.removeItemSync("updateTried");
  console.warn("Update:", problem);
}
