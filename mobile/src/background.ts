// Android runs this now and then while the app is closed, when there's a connection, so that changes don't wait for
// the app to be opened.

import * as BackgroundTask from "expo-background-task";
import * as TaskManager from "expo-task-manager";
import { snapshot, sync } from "./data";
import { updateQuietly } from "./updates";

const NAME = "sync";
TaskManager.defineTask(NAME, async () => {
  await sync();
  if (!snapshot().offline) await updateQuietly().catch((e: unknown) => console.warn("Update:", e));
  return snapshot().offline ? BackgroundTask.BackgroundTaskResult.Failed : BackgroundTask.BackgroundTaskResult.Success;
});
export const startBackgroundSync = () => BackgroundTask.registerTaskAsync(NAME, { minimumInterval: 15 });
