// Looks for a new version among the project's releases. Windows and Mac install it themselves; on Linux, the page to get
// it from opens.

import { useSyncExternalStore } from "react";
import { Linking } from "react-native";
import { info, Native } from "../host";
import { newerRelease, RELEASES, type Release } from "./releases";

const CHECK_EVERY = 6 * 3_600_000;

export const version = info.version;
export const updatesText = info.updates === "none" ? "Updates come with your system's packages." : info.updates === "open" ? "New versions are on GitHub. The app looks for them, and tells you." : "New versions come from GitHub. The app looks for them, and asks before it installs one.";

let ready: Release | null = null, checked = 0;
const listeners = new Set<() => void>();
export const useUpdate = () => useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => ready);

export async function checkForUpdate(byHand = false): Promise<void> {
  if (info.updates === "none") {
    if (byHand) throw new Error("This one is updated by your system.");
    return;
  }
  if (!byHand && Date.now() - checked < CHECK_EVERY) return;
  checked = Date.now();
  const found = await newerRelease(info.version, info.asset);
  if (!found) return;
  ready = found;
  for (const l of listeners) l();
}

/** Install it, which closes the app. */
export async function install(): Promise<void> {
  if (info.updates === "install" && ready?.sha256) return Native.update(ready.url, ready.sha256);
  await Linking.openURL(RELEASES);
}
