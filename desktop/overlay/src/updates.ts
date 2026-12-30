// Looks for a new version among the project's releases. Windows and Mac install it themselves; on Linux, the page to get
// it from opens.

import { useSyncExternalStore } from "react";
import { Linking } from "react-native";
import { info, Native } from "../host";

const RELEASES = "https://github.com/AStevensTaylor/getitdone/releases/latest";
const LATEST = "https://api.github.com/repos/AStevensTaylor/getitdone/releases/latest";
const CHECK_EVERY = 6 * 3_600_000;

export const version = info.version;
export const updatesText = info.updates === "none" ? "Updates come with your system's packages." : info.updates === "open" ? "New versions are on GitHub. The app looks for them, and tells you." : "New versions come from GitHub. The app looks for them, and asks before it installs one.";

interface Ready { version: string; url: string; sha256: string }
let ready: Ready | null = null, checked = 0;
const listeners = new Set<() => void>();
export const useUpdate = () => useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => ready);

const newer = (a: string, b: string) => {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number)) as [number[], number[]];
  const i = x.findIndex((n, k) => n !== (y[k] ?? 0));
  return i >= 0 && x[i]! > (y[i] ?? 0);
};

export async function checkForUpdate(byHand = false): Promise<void> {
  if (info.updates === "none") {
    if (byHand) throw new Error("This one is updated by your system.");
    return;
  }
  if (!byHand && Date.now() - checked < CHECK_EVERY) return;
  checked = Date.now();
  const res = await fetch(LATEST, { headers: { accept: "application/vnd.github+json" } }).catch(() => null);
  if (!res?.ok) throw new Error("GitHub can't be reached right now. Try again later.");
  const { tag_name, assets } = (await res.json()) as { tag_name: string; assets: Array<{ name: string; browser_download_url: string; digest?: string }> };
  const file = assets.find((a) => a.name === info.asset), out = tag_name.replace(/^v/, "");
  if (!file || !newer(out, info.version)) return;
  ready = { version: out, url: file.browser_download_url, sha256: /^sha256:([0-9a-f]{64})$/.exec(file.digest ?? "")?.[1] ?? "" };
  for (const l of listeners) l();
}

/** Install it, which closes the app. */
export async function install(): Promise<void> {
  if (info.updates === "install" && ready?.sha256) return Native.update(ready.url, ready.sha256);
  await Linking.openURL(RELEASES);
}
