// Points, streaks and the numbers behind them.

import type { Proof, Status } from "./store.ts";

/** How big a job is, and what it's worth before anything else counts. */
export const POINTS = { tiny: 10, small: 20, medium: 30, large: 50, huge: 80 } as const;
export const SIZES = ["tiny", "small", "medium", "large", "huge"] as const;
export type Size = (typeof SIZES)[number];

/** Proof is worth half as much again. After the first due time a task is worth half, so putting it off costs points. */
export function pointsFor(task: { size: Size; proof: Proof; firstDue: string | null }, doneAt: number): number {
  const late = task.firstDue !== null && doneAt > Date.parse(task.firstDue);
  return Math.round(POINTS[task.size] * (task.proof === "none" ? 1 : 1.5) * (late ? 0.5 : 1));
}

/** How one task ended. Kept when the task is deleted, without saying what it was. */
export interface Result {
  status: Exclude<Status, "open">;
  points: number;
  due: string | null;
  closedAt: string;
  snoozed: number;
}

export interface Day {
  date: string;
  points: number;
  done: number;
}
export interface Stats {
  points: number;
  /** Days in a row with something done. A day with nothing due doesn't break it. */
  streak: number;
  bestStreak: number;
  /** The last 30 days, today last. */
  days: Day[];
  /** Over those 30 days. */
  done: number;
  onTime: number;
  missed: number;
  snoozed: number;
  /** The days a streak saver was used for, oldest first, and which one. */
  saved: Array<{ date: string; saver: string }>;
}
/** A streak saver someone bought (see shop.ts). */
export interface Saver {
  id: string;
  boughtAt: string;
}

const DAYS = 30;

/**
 * `openDue`: when tasks that are still open were first due. `savers`: every streak saver bought, oldest first. Which
 * days they were used for is worked out here each time, so work that arrives late from an offline device frees its saver.
 */
export function summarise(results: Result[], openDue: string[], timeZone: string, now: number, savers: Saver[] = []): Stats {
  const format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const dayOf = (iso: string) => format.format(Date.parse(iso));
  const today = Temporal.PlainDate.from(format.format(now));

  const done = results.filter((r) => r.status === "done");
  const byDay = new Map<string, Day>();
  for (const r of done) {
    const date = dayOf(r.closedAt);
    const day = byDay.get(date) ?? { date, points: 0, done: 0 };
    byDay.set(date, { date, points: day.points + r.points, done: day.done + 1 });
  }
  const wasDue = new Set([...results.filter((r) => r.status !== "skipped" && r.due).map((r) => r.due!), ...openDue].map(dayOf));

  let streak = 0, bestStreak = 0;
  const saved: Stats["saved"] = [];
  const first = [...byDay.keys()].sort()[0];
  if (first) {
    for (let d = Temporal.PlainDate.from(first); Temporal.PlainDate.compare(d, today) <= 0; d = d.add({ days: 1 })) {
      const date = d.toString();
      if (byDay.has(date)) bestStreak = Math.max(bestStreak, ++streak);
      // Today isn't over yet
      else if (wasDue.has(date) && !d.equals(today) && streak > 0) {
        // One bought once the day was over comes too late for it: that streak had ended already
        const saver = savers[saved.length];
        if (saver && dayOf(saver.boughtAt) <= date) saved.push({ date, saver: saver.id });
        else streak = 0;
      }
    }
  }

  const days = Array.from({ length: DAYS }, (_, n) => {
    const date = today.subtract({ days: DAYS - 1 - n }).toString();
    return byDay.get(date) ?? { date, points: 0, done: 0 };
  });
  const recent = results.filter((r) => dayOf(r.closedAt) >= days[0]!.date);
  const recentDone = recent.filter((r) => r.status === "done");
  return {
    points: done.reduce((sum, r) => sum + r.points, 0),
    streak,
    bestStreak,
    days,
    done: recentDone.length,
    onTime: recentDone.filter((r) => !r.due || r.closedAt <= r.due).length,
    missed: recent.filter((r) => r.status === "missed").length,
    snoozed: recent.reduce((sum, r) => sum + r.snoozed, 0),
    saved,
  };
}
