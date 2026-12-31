import type { Repeat } from "./model";

export const startOfDay = (offset = 0) => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset).getTime();
};
export function when(value: string | Date): string {
  const d = new Date(value), t = d.getTime();
  const clock = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const day = [-1, 0, 1].find((n) => t >= startOfDay(n) && t < startOfDay(n + 1));
  if (day !== undefined) return `${["yesterday", "today", "tomorrow"][day + 1]} ${clock}`;
  return `${d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })} ${clock}`;
}
export const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** How many days there are from the day of one time to the day of another. */
export const daysBetween = (from: Date, to: Date) => Math.round((Date.UTC(to.getFullYear(), to.getMonth(), to.getDate()) - Date.UTC(from.getFullYear(), from.getMonth(), from.getDate())) / 86_400_000);

/**
 * When a task can be done from: `startTime`, `startDays` days before the day it's due, or a day earlier if that isn't
 * before it's due. The server's `opensAt` has the last word.
 */
export function opensFrom(due: string | null, startTime: string | null | undefined, startDays = 0): string | null {
  if (!due || !startTime) return null;
  const end = new Date(due), [hour, minute] = startTime.split(":").map(Number) as [number, number];
  const at = (days: number) => new Date(end.getFullYear(), end.getMonth(), end.getDate() - days, hour, minute);
  return (at(startDays) < end ? at(startDays) : at(startDays + 1)).toISOString();
}

/** When a copy of a task is due: at the original's time, or if that has passed, the next day it fits. */
export function dueAgain(due: string | null, repeat: Repeat | null): string | null {
  if (!due) return null;
  const was = new Date(due), now = Date.now();
  let next = was;
  for (let n = 1; next.getTime() <= now || (n > 1 && repeat === "weekdays" && next.getDay() % 6 === 0); n++) {
    next = new Date(was);
    if (repeat === "monthly") {
      // The 31st becomes the last day of a shorter month
      next.setDate(1);
      next.setMonth(was.getMonth() + n);
      next.setDate(Math.min(was.getDate(), new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate()));
    } else next.setDate(was.getDate() + n * (repeat === "weekly" || repeat === "fortnightly" ? 7 : 1));
  }
  return next.toISOString();
}
