// With its window closed, the app is still running, so it can simply go on.

import { AppState } from "react-native";
import { sync } from "./data";
import { checkForUpdate } from "./updates";

let going = false;
export async function startBackgroundSync(): Promise<void> {
  if (going) return;
  going = true;
  setInterval(() => {
    // While it's open, the list does it
    if (AppState.currentState !== "active") void sync();
    void checkForUpdate().catch((e: unknown) => console.warn("Update:", e));
  }, 60_000);
}
