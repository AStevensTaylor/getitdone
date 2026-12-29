// Android runs this now and then while the app is closed, when there's a connection, so that changes don't wait for
// the app to be opened.

import * as BackgroundTask from "expo-background-task";
import * as TaskManager from "expo-task-manager";
import { snapshot, sync } from "./data";

const NAME = "sync";
TaskManager.defineTask(NAME, async () => {
  await sync();
  return snapshot().offline ? BackgroundTask.BackgroundTaskResult.Failed : BackgroundTask.BackgroundTaskResult.Success;
});
export const startBackgroundSync = () => BackgroundTask.registerTaskAsync(NAME, { minimumInterval: 15 });
