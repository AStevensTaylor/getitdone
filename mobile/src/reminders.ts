// Reminders are set on the phone itself, so they come on time without a connection.

import * as Notifications from "expo-notifications";
import { timerEnds } from "./amounts";
import type { State } from "./model";

const CHANNEL = "due";
/** Android limits how many can be set at once. */
const MOST = 50;

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
});

let last = "";
/** Set the reminders for what's on the list now. */
export async function remind(state: State): Promise<void> {
  const ahead = state.settings.remindBefore * 60_000;
  const wanted = state.open
    .filter((t) => t.due && Date.parse(t.due) - ahead > Date.now() && !t.after)
    .slice(0, MOST)
    .map((t) => ({ id: t.id, title: t.title, at: Date.parse(t.due!) - ahead }));
  const timers = state.open.map((t) => ({ id: `timer-${t.id}`, title: t.title, at: timerEnds(t) ?? 0 })).filter((t) => t.at > Date.now());
  const key = JSON.stringify([wanted, ahead, timers]);
  if (key === last) return;
  if ((wanted.length || timers.length) && !(await allowed())) return;
  await Notifications.setNotificationChannelAsync(CHANNEL, { name: "Tasks that are due", importance: Notifications.AndroidImportance.HIGH });
  await Notifications.cancelAllScheduledNotificationsAsync();
  for (const w of wanted) {
    await Notifications.scheduleNotificationAsync({
      identifier: w.id,
      content: { title: w.title, body: ahead ? `It's due in ${ahead < 3_600_000 ? `${ahead / 60_000} minutes` : ahead === 3_600_000 ? "an hour" : `${ahead / 3_600_000} hours`}.` : "It's due now." },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: w.at, channelId: CHANNEL },
    });
  }
  for (const t of timers) {
    await Notifications.scheduleNotificationAsync({
      identifier: t.id,
      content: { title: t.title, body: "Time's up. Finish it in the app." },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: t.at, channelId: CHANNEL },
    });
  }
  last = key;
}

async function allowed() {
  const { granted, canAskAgain } = await Notifications.getPermissionsAsync();
  return granted || (canAskAgain && (await Notifications.requestPermissionsAsync()).granted);
}
