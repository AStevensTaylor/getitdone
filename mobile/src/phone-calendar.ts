// The events in this phone's own calendars, read only. What they're about never leaves the phone: the server only gets
// when each one starts and ends, and only while a task is being planned.

import { Availability, EventStatus, getCalendars, listEvents } from "expo-calendar";
import kv from "expo-sqlite/kv-store";
import { useSyncExternalStore } from "react";
import { PermissionsAndroid } from "react-native";

const KEY = "phoneCalendar";
const listeners = new Set<() => void>();
const isOn = () => kv.getItemSync(KEY) === "1";
/** Whether the person wants this phone's calendar used. */
export const usePhoneCalendar = () => useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), isOn);

/** Turn it on, asking for permission, or off. */
export async function setPhoneCalendar(on: boolean): Promise<void> {
  // Asked for here rather than through expo-calendar, which would want to change the calendar too
  if (on && (await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.READ_CALENDAR!)) !== "granted") {
    throw new Error("Allow the calendar for this app in Android's settings, then try again.");
  }
  kv.setItemSync(KEY, on ? "1" : "0");
  for (const l of listeners) l();
}

export interface PhoneEvent { id: string; title: string; start: number; end: number; allDay: boolean; free: boolean }

/** An all-day event is stored from midnight to midnight in UTC, but means the days here. */
const localDay = (ms: number) => {
  const d = new Date(ms);
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()).getTime();
};

/** The events between two times, or none when the calendar isn't to be used. */
export async function phoneEvents(from: Date, to: Date): Promise<PhoneEvent[]> {
  if (!isOn()) return [];
  if (!(await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.READ_CALENDAR!))) throw new Error("This app isn't allowed to see your calendar any more.");
  const calendars = await getCalendars();
  if (!calendars.length) return [];
  const events = await listEvents(calendars, from, to);
  return events
    .filter((e) => e.status !== EventStatus.CANCELED)
    .map((e) => {
      const start = new Date(e.startDate).getTime(), end = new Date(e.endDate).getTime();
      return { id: `${e.id} ${start}`, title: e.title || "Busy", start: e.allDay ? localDay(start) : start, end: e.allDay ? localDay(end) : end, allDay: e.allDay, free: e.availability === Availability.FREE };
    })
    .sort((a, b) => a.start - b.start);
}

/** When they're busy over the next 14 days, to plan a task around. All-day events, such as birthdays, don't count. */
export async function busyTimes(): Promise<Array<{ start: string; end: string }>> {
  const now = Date.now(), last = now + 14 * 24 * 3_600_000;
  const busy: Array<{ start: number; end: number }> = [];
  // Planning works without it
  for (const e of await phoneEvents(new Date(now), new Date(last)).catch(() => [])) {
    if (e.allDay || e.free) continue;
    const start = Math.max(e.start, now), end = Math.min(e.end, last), before = busy.at(-1);
    if (before && start <= before.end) before.end = Math.max(before.end, end);
    else if (end > start) busy.push({ start, end });
  }
  return busy.slice(0, 500).map((b) => ({ start: new Date(b.start).toISOString(), end: new Date(b.end).toISOString() }));
}
