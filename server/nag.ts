// When a task that keeps reminding does so. mobile/src/nag.ts has the same rules, for reminders set on the phone.

import { graceMs, type Repeat } from "./schedule.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** How long it goes on after the due time. By then, more of the same won't help. */
const GIVE_UP = 48 * HOUR;
const NIGHT = { from: 22, to: 8 };

/** From the due time: twice as the deadline nears, every quarter of an hour for the first hour, then every hour. */
const AFTER = [-3 * HOUR, -HOUR, 15 * MINUTE, 30 * MINUTE, 45 * MINUTE, ...Array.from({ length: GIVE_UP / HOUR }, (_, n) => (n + 1) * HOUR)];

/**
 * The times to remind of a task, in order. `ahead`: how long before the due time the person asked to be told.
 * `hourOf` gives the hour of the day where they are. Nights are quiet, except within an hour of a task that's due in one.
 */
export function nagTimes(task: { due: string; repeat: Repeat | null; opensAt: string | null }, ahead: number, hourOf: (at: number) => number): number[] {
  const due = Date.parse(task.due);
  const atNight = (at: number) => hourOf(at) >= NIGHT.from || hourOf(at) < NIGHT.to;
  const dueAtNight = atNight(due);
  // A repeating task counts as missed after a while, and the next one takes over
  const end = task.repeat ? Math.min(graceMs(task.repeat), GIVE_UP) : GIVE_UP;
  const nags = AFTER.filter((ms) => ms <= end && (!atNight(due + ms) || (dueAtNight && Math.abs(ms) <= HOUR))).map((ms) => due + ms);
  // Not before it can be done
  const opens = task.opensAt ? Date.parse(task.opensAt) : -Infinity;
  return [...new Set([Math.max(due - ahead, opens), due, ...nags.filter((at) => at >= opens)])].sort((a, b) => a - b);
}

/** The hour of the day in a time zone. */
export function hourIn(timeZone: string): (at: number) => number {
  const format = new Intl.DateTimeFormat("en", { timeZone, hour: "numeric", hourCycle: "h23" });
  return (at) => Number(format.format(at));
}

/** The latest of those times, if it came after `since` and only just now: one that went by while the server was off is let go. */
export function nagDue(times: number[], since: number, now: number): boolean {
  const last = times.findLast((t) => t <= now);
  return last !== undefined && last > since && now - last < 15 * MINUTE;
}
