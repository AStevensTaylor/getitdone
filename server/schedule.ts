// When repeating tasks fall due. Dates are worked out in the task's own time zone, so "every day at 18:00" stays at
// 18:00 when the clocks change.

export const REPEATS = ["daily", "weekdays", "weekly", "fortnightly", "monthly"] as const;
export type Repeat = (typeof REPEATS)[number];

const HOUR = 3_600_000;

const STEP: Record<Repeat, (n: number) => Temporal.DurationLike> = {
  daily: (n) => ({ days: n }),
  weekdays: (n) => ({ days: n }),
  weekly: (n) => ({ weeks: n }),
  fortnightly: (n) => ({ weeks: n * 2 }),
  monthly: (n) => ({ months: n }),
};

/**
 * The first occurrence later than `after`. Every occurrence is counted from `start`, never from the one before it, so
 * a task on the 31st returns to the 31st after a short month.
 */
export function nextDue(start: string, timeZone: string, repeat: Repeat, after: number): string {
  const first = Temporal.Instant.from(start).toZonedDateTimeISO(timeZone);
  for (let n = 1; ; n++) {
    const at = first.add(STEP[repeat](n));
    if (repeat === "weekdays" && at.dayOfWeek > 5) continue;
    if (at.epochMilliseconds > after) return new Date(at.epochMilliseconds).toISOString();
  }
}

/** Every occurrence later than `after`, up to `until`. */
export function dueBetween(start: string, timeZone: string, repeat: Repeat, after: number, until: number): string[] {
  const first = Temporal.Instant.from(start).toZonedDateTimeISO(timeZone);
  const found: string[] = [];
  for (let n = 1; ; n++) {
    const at = first.add(STEP[repeat](n));
    if (at.epochMilliseconds > until) return found;
    if (at.epochMilliseconds > after && !(repeat === "weekdays" && at.dayOfWeek > 5)) found.push(new Date(at.epochMilliseconds).toISOString());
  }
}

/**
 * When a task is first due, from a day (YYYY-MM-DD) and time (HH:MM) that may each be missing or nonsense. A day without
 * a time means 18:00, or the end of the day when that has gone. A repeating task always gets one, as it needs it.
 */
export function firstDue(date: string, time: string, timeZone: string, repeat: Repeat | null, now: number): string | null {
  const today = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(timeZone);
  const parse = <T>(fn: () => T): T | null => {
    try {
      return fn();
    } catch {
      return null;
    }
  };
  const day = parse(() => Temporal.PlainDate.from(date));
  const clock = parse(() => Temporal.PlainTime.from(time));
  if (!day && !clock && !repeat) return null;
  const at = (t: string | Temporal.PlainTime) => (day ?? today.toPlainDate()).toZonedDateTime({ timeZone, plainTime: t });
  let due = at(clock ?? "18:00");
  if (due.epochMilliseconds <= now && !clock) due = at("23:59");
  const iso = new Date(due.epochMilliseconds).toISOString();
  if (due.epochMilliseconds > now) return iso;
  if (repeat) return nextDue(iso, timeZone, repeat, now);
  // Only a time, and it's past: they mean tomorrow. With a day, it's what they said.
  return day ? iso : new Date(due.add({ days: 1 }).epochMilliseconds).toISOString();
}

/**
 * When a task can be done from: `startTime` (HH:MM), `startDays` days before the day it's due, or a day earlier if that
 * isn't before it's due. But not before `after`, when the run before it was due. Null: any time.
 */
export function opensAt(due: string | null, startTime: string | null, startDays: number, timeZone: string, after: string | null = null): string | null {
  if (!due || !startTime) return after;
  const end = Temporal.Instant.from(due).toZonedDateTimeISO(timeZone);
  const at = (days: number) => end.subtract({ days }).withPlainTime(startTime);
  const start = at(startDays).epochMilliseconds < end.epochMilliseconds ? at(startDays) : at(startDays + 1);
  return new Date(Math.max(start.epochMilliseconds, after ? Date.parse(after) : 0)).toISOString();
}

/** How long past its due time a repeating task can still be done before it counts as missed. */
export function graceMs(repeat: Repeat): number {
  return repeat === "daily" || repeat === "weekdays" ? 12 * HOUR : 24 * HOUR;
}

export function isTimeZone(tz: unknown): tz is string {
  if (typeof tz !== "string") return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    // This one refuses a few that the other takes, such as "ACT"
    Temporal.Now.zonedDateTimeISO(tz);
    return true;
  } catch {
    return false;
  }
}
