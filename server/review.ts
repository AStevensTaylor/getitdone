// The weekly review: how the last seven days went, what keeps being put off and why, and one thing to try.

import { z } from "zod";

export const REASONS = ["too_big", "no_start", "no_time", "no_mood", "waiting", "pointless"] as const;
export type Reason = (typeof REASONS)[number];
/** Why a task was put off. One this server doesn't know counts as none, as it mustn't hold up putting the task off. */
export const ReasonField = z.enum(REASONS).optional().catch(undefined);

/** A task that ended this week. Its title is gone if it was deleted since. */
export interface Ended {
  status: "done" | "missed";
  title: string | null;
  seriesId: string | null;
  due: string | null;
  closedAt: string;
}
export interface PutOff {
  id: string;
  title: string;
  snoozed: number;
  due: string | null;
  /** The reason given most often. */
  reason: Reason | null;
}
export interface Review {
  /** The first of the seven days, as YYYY-MM-DD. */
  from: string;
  done: { count: number; titles: Titles };
  missed: { count: number; titles: Titles };
  /** Open tasks put off most, most first. */
  putOff: PutOff[];
  /** Over the last 30 days, most common first. */
  reasons: Array<{ reason: Reason; count: number }>;
  suggestion: string;
}
type Titles = Array<{ title: string; count: number }>;

/** The first moment of the day that was `days` ago. */
export function daysAgo(days: number, timeZone: string, now: number): number {
  return Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(timeZone).toPlainDate().subtract({ days }).toZonedDateTime(timeZone).epochMilliseconds;
}

/** `week`: what ended in the last seven days. */
export function review(week: Ended[], putOff: PutOff[], reasons: Review["reasons"], from: string): Review {
  const ended = (status: Ended["status"]) => {
    const those = week.filter((e) => e.status === status);
    const titles = new Map<string, number>();
    for (const { title } of those) if (title) titles.set(title, (titles.get(title) ?? 0) + 1);
    return { count: those.length, titles: [...titles].map(([title, count]) => ({ title, count })) };
  };
  return { from, done: ended("done"), missed: ended("missed"), putOff, reasons, suggestion: suggest(week, putOff) };
}

const TRY: Record<Reason, (title: string) => string> = {
  too_big: (t) => `Break "${t}" down, and do only the first step this week.`,
  no_start: (t) => `Break "${t}" down, so that the first step is easy to see.`,
  no_time: (t) => `Make "${t}" small enough for the time you have, or pick a day with more room.`,
  no_mood: (t) => `Do five minutes of "${t}", then decide whether to carry on.`,
  waiting: (t) => `Ask the person you're waiting for about "${t}".`,
  pointless: (t) => `If "${t}" doesn't matter any more, drop it.`,
};

/** The first of these that fits: the more specific, the earlier. */
function suggest(week: Ended[], putOff: PutOff[]): string {
  const worst = putOff[0];
  if (worst && worst.snoozed >= 2) return worst.reason ? TRY[worst.reason](worst.title) : `Decide about "${worst.title}": do it next, make it smaller, or drop it.`;

  const missed = week.filter((e) => e.status === "missed"), done = week.filter((e) => e.status === "done");
  const runs = Map.groupBy(missed.filter((e) => e.seriesId && e.title), (e) => e.seriesId);
  const often = [...runs.values()].sort((a, b) => b.length - a.length)[0];
  if (often && often.length >= 2) return `"${often[0]!.title}" was missed ${often.length} times. Try another time of day, or make it less often.`;

  if (missed.length > done.length) return "More was missed than done. Plan less for next week, and pick what matters most.";
  if (!done.length) return "Pick one small task and do it today.";
  if (done.length >= 3 && done.filter((e) => e.due && e.closedAt > e.due).length > done.length / 2) return "Most tasks were done late. Set a reminder further ahead, or give yourself more time.";
  return "This is working. Carry on as you are.";
}

/** The day, if it's Sunday evening there: when the review is announced. */
export function reviewDay(timeZone: string, now: number): string | null {
  const at = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(timeZone);
  return at.dayOfWeek === 7 && at.hour >= 18 && at.hour < 21 ? at.toPlainDate().toString() : null;
}
