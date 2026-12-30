// Notifications while the app runs, with its window open or not. No desktop has them set ahead of time for apps like
// this, so a clock here waits for each.

import { Native } from "../host";

export enum AndroidImportance { DEFAULT = 3, HIGH = 4 }
export enum SchedulableTriggerInputTypes { DATE = "date", WEEKLY = "weekly" }
type Trigger = { type: SchedulableTriggerInputTypes.DATE; date: number; channelId?: string } | { type: SchedulableTriggerInputTypes.WEEKLY; weekday: number; hour: number; minute: number; channelId?: string } | { type?: undefined; channelId?: string };
interface Request { identifier: string; content: { title: string; body: string }; trigger: Trigger }
export interface NotificationResponse { notification: { request: { identifier: string } } }

const waiting = new Map<string, Request & { at: number }>();
const shown = new Set<string>();
/** After a sleep: later than this, a reminder is of no use any more. */
const TOO_LATE = 6 * 3_600_000;

function nextTime(t: Trigger): number {
  if (t.type === SchedulableTriggerInputTypes.DATE) return t.date;
  if (t.type !== SchedulableTriggerInputTypes.WEEKLY) return 0;
  const d = new Date();
  // In Expo, Sunday is 1
  d.setDate(d.getDate() + ((t.weekday - 1 - d.getDay() + 7) % 7));
  d.setHours(t.hour, t.minute, 0, 0);
  if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 7);
  return d.getTime();
}
function show({ identifier, content }: Request) {
  shown.add(identifier);
  Native.notify(identifier, content.title, content.body).catch((e: unknown) => console.warn("Notification:", e));
}
function showDue() {
  const now = Date.now();
  for (const w of [...waiting.values()]) {
    if (w.at > now) continue;
    waiting.delete(w.identifier);
    if (w.at > now - TOO_LATE) show(w);
    if (w.trigger.type === SchedulableTriggerInputTypes.WEEKLY) waiting.set(w.identifier, { ...w, at: nextTime(w.trigger) });
  }
}
// Rather than one long wait for each, which a sleeping computer would stretch
setInterval(showDue, 5_000);

export const setNotificationHandler = (_handler: unknown) => {};
export const setNotificationChannelAsync = async (_id: string, _channel: unknown) => {};
export const getPermissionsAsync = async () => ({ granted: true, canAskAgain: true });
export const requestPermissionsAsync = getPermissionsAsync;
export const cancelAllScheduledNotificationsAsync = async () => {
  showDue();
  waiting.clear();
};
/** The app takes back those whose time has passed, thinking that the system has shown them. So they go first. */
export async function cancelScheduledNotificationAsync(id: string) {
  showDue();
  waiting.delete(id);
}
export const getPresentedNotificationsAsync = async () => [...shown].map((identifier) => ({ request: { identifier } }));
export async function dismissNotificationAsync(id: string) {
  shown.delete(id);
  await Native.dismiss(id);
}
export async function scheduleNotificationAsync(request: Request): Promise<string> {
  if (request.trigger.type === undefined) show(request);
  else waiting.set(request.identifier, { ...request, at: nextTime(request.trigger) });
  return request.identifier;
}

let last: NotificationResponse | null = null;
const listeners = new Set<(r: NotificationResponse) => void>();
export const getLastNotificationResponse = () => last;
export const clearLastNotificationResponse = () => void (last = null);
export function addNotificationResponseReceivedListener(then: (r: NotificationResponse) => void) {
  listeners.add(then);
  return { remove: () => void listeners.delete(then) };
}
void (async () => {
  for (;;) {
    const identifier = await Native.opened();
    shown.delete(identifier);
    last = { notification: { request: { identifier } } };
    for (const l of listeners) l(last);
  }
})().catch((e: unknown) => console.warn("Opened notifications:", e));
