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

/** How long past its due time a repeating task can still be done before it counts as missed. */
export function graceMs(repeat: Repeat): number {
  return repeat === "daily" || repeat === "weekdays" ? 12 * HOUR : 24 * HOUR;
}

export function isTimeZone(tz: unknown): tz is string {
  if (typeof tz !== "string") return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
