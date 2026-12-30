// Reminders are set on the phone itself, so they come on time without a connection, and with the app closed.

import * as Notifications from "expo-notifications";
import { timerEnds } from "./amounts";
import { photoProof, type State, type Task } from "./model";
import { nagTimes } from "./nag";

const CHANNEL = "due";
const REVIEW = "review";
/** Android limits how many can be set at once. */
const MOST = 50;

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
});

/** Something they've sent may turn out to finish it. */
const beingChecked = (t: Task) => (photoProof(t) && t.after !== null && !t.after.check) || t.steps.some((x) => x.photo && !x.photo.check);

/** Every time to remind of a task, gone by or to come. */
function timesOf(t: Task, ahead: number): number[] {
  if (!t.due) return [];
  if (t.persistent) return beingChecked(t) ? [] : nagTimes({ due: t.due, repeat: t.repeat, opensAt: t.opensAt }, ahead);
  return t.after ? [] : [Math.max(Date.parse(t.due) - ahead, t.opensAt ? Date.parse(t.opensAt) : 0)];
}

function inWords(ms: number): string {
  const minutes = Math.round(ms / 60_000), h = Math.floor(minutes / 60), m = minutes % 60;
  if (minutes === 60) return "an hour";
  return [h && `${h} ${h === 1 ? "hour" : "hours"}`, m && `${m} ${m === 1 ? "minute" : "minutes"}`].filter(Boolean).join(" ");
}
const describe = (sinceDue: number) => (sinceDue === 0 ? "It's due now." : sinceDue < 0 ? `It's due in ${inWords(-sinceDue)}.` : `It was due ${inWords(sinceDue)} ago.`);

/** What's set, by id. Null: not known, as the app has just started. */
let set: Map<string, string> | null = null;
/** Set the reminders for what's on the list now. */
export async function remind(state: State): Promise<void> {
  const ahead = state.settings.remindBefore * 60_000;
  // modules/device-key's ReminderReceiver relies on the task's id coming before the @
  const all = state.open.flatMap((t) => timesOf(t, ahead).map((at) => ({ id: `${t.id}@${at}`, title: t.title, body: describe(at - Date.parse(t.due!)), at })));
  await clearOld(new Set(all.map((w) => w.id)));

  const weekly = state.settings.weeklyReview ?? false;
  // The time is part of the id, as a timer that's started again ends later
  const timers = state.open.flatMap((t) => { const at = timerEnds(t); return at ? [{ id: `timer-${t.id}-${at}`, title: t.title, body: "Time's up. Finish it in the app.", at }] : []; });
  const wanted = [...all, ...timers].filter((w) => w.at > Date.now()).sort((a, b) => a.at - b.at).slice(0, weekly ? MOST - 1 : MOST);
  // The review alone is no reason to ask for permission
  if (!(wanted.length ? await allowed() : (await Notifications.getPermissionsAsync()).granted)) return;
  if (!set) {
    await Notifications.setNotificationChannelAsync(CHANNEL, { name: "Tasks that are due", importance: Notifications.AndroidImportance.HIGH });
    await Notifications.setNotificationChannelAsync(REVIEW, { name: "Weekly review", importance: Notifications.AndroidImportance.DEFAULT });
    await Notifications.cancelAllScheduledNotificationsAsync();
    set = new Map();
  }
  const before = set;
  // Not known again until all of it has worked
  set = null;
  const next = new Map(wanted.map((w) => [w.id, JSON.stringify([w.title, w.body])]));
  if (weekly) next.set(REVIEW, "");
  // All at once, as the app may be closed any moment, and only what's new, as this runs often
  await Promise.all([...before.keys()].filter((id) => !next.has(id)).map((id) => Notifications.cancelScheduledNotificationAsync(id)));
  await Promise.all(
    wanted.filter((w) => before.get(w.id) !== next.get(w.id)).map((w) =>
      Notifications.scheduleNotificationAsync({
        identifier: w.id,
        content: { title: w.title, body: w.body },
        trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: w.at, channelId: CHANNEL },
      }),
    ),
  );
  if (weekly && !before.has(REVIEW)) {
    await Notifications.scheduleNotificationAsync({
      identifier: REVIEW,
      content: { title: "Weekly review", body: "See how your week went, and one thing to try." },
      // Sunday at 18:00
      trigger: { type: Notifications.SchedulableTriggerInputTypes.WEEKLY, weekday: 1, hour: 18, minute: 0, channelId: REVIEW },
    });
  }
  set = next;
}

/** Take away reminders on the screen for what's been done or put off since. */
async function clearOld(current: Set<string>) {
  for (const { request } of await Notifications.getPresentedNotificationsAsync()) {
    if (request.identifier.includes("@") && !current.has(request.identifier)) await Notifications.dismissNotificationAsync(request.identifier);
  }
}

/** Run `open` when the app is opened from the weekly review's notification, even if that's what started it. */
export function onReviewTapped(open: () => void): () => void {
  const check = (r: Notifications.NotificationResponse | null) => {
    if (r?.notification.request.identifier !== REVIEW) return;
    Notifications.clearLastNotificationResponse();
    open();
  };
  check(Notifications.getLastNotificationResponse());
  const sub = Notifications.addNotificationResponseReceivedListener(check);
  return () => sub.remove();
}

export async function allowed() {
  const { granted, canAskAgain } = await Notifications.getPermissionsAsync();
  return granted || (canAskAgain && (await Notifications.requestPermissionsAsync()).granted);
}
