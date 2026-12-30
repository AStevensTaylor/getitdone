// What other people did, such as asking to unlock a task. The server keeps it for two days, and the app shows it as
// notifications when it next syncs, which Android lets it do every 15 minutes or so while it's closed.

import * as Notifications from "expo-notifications";
import kv from "expo-sqlite/kv-store";
import type { State } from "./model";
import { allowed } from "./reminders";

const CHANNEL = "people";

export async function tellNews({ me, news = [] }: State): Promise<void> {
  const key = `news:${me}`;
  const seen = kv.getItemSync(key);
  const last = news.at(-1)?.id ?? 0;
  if (seen !== null && last <= Number(seen)) return;
  // First, so that nothing is ever shown twice
  kv.setItemSync(key, String(last));
  // The app was only just connected: they can see how things are
  if (seen === null || !(await allowed())) return;
  await Notifications.setNotificationChannelAsync(CHANNEL, { name: "News from other people", importance: Notifications.AndroidImportance.HIGH });
  for (const n of news.filter((x) => x.id > Number(seen))) {
    await Notifications.scheduleNotificationAsync({ identifier: `news-${n.id}`, content: { title: n.title, body: n.body }, trigger: { channelId: CHANNEL } });
  }
}
