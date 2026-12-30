// When a task that keeps reminding does so. The same rules as server/nag.ts, which a test holds this to. It imports
// nothing, so that the test can run it.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** How long it goes on after the due time. By then, more of the same won't help. */
const GIVE_UP = 48 * HOUR;
const NIGHT = { from: 22, to: 8 };

/** From the due time: twice as the deadline nears, every quarter of an hour for the first hour, then every hour. */
const AFTER = [-3 * HOUR, -HOUR, 15 * MINUTE, 30 * MINUTE, 45 * MINUTE, ...Array.from({ length: GIVE_UP / HOUR }, (_, n) => (n + 1) * HOUR)];

/**
 * The times to remind of a task, in order. `ahead`: how long before the due time the person asked to be told.
 * Nights are quiet, except within an hour of a task that's due in one.
 */
export function nagTimes(task: { due: string; repeat: string | null; opensAt: string | null }, ahead: number, hourOf = (at: number) => new Date(at).getHours()): number[] {
  const due = Date.parse(task.due);
  const atNight = (at: number) => hourOf(at) >= NIGHT.from || hourOf(at) < NIGHT.to;
  const dueAtNight = atNight(due);
  // A repeating task counts as missed after a while, and the next one takes over
  const end = !task.repeat ? GIVE_UP : task.repeat === "daily" || task.repeat === "weekdays" ? 12 * HOUR : 24 * HOUR;
  const nags = AFTER.filter((ms) => ms <= end && (!atNight(due + ms) || (dueAtNight && Math.abs(ms) <= HOUR))).map((ms) => due + ms);
  // Not before it can be done
  const opens = task.opensAt ? Date.parse(task.opensAt) : -Infinity;
  return [...new Set([Math.max(due - ahead, opens), due, ...nags.filter((at) => at >= opens)])].sort((a, b) => a - b);
}
