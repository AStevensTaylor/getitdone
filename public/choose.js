// @ts-check
// Which task to do now, by simple rules: for when there's no connection, and for the server when the model doesn't
// answer. mobile/src/choose.ts is the same thing for the Android app, and a test checks that the two agree.

const HOUR = 3_600_000;
const MINUTES = { tiny: 5, small: 20, medium: 60, large: 180, huge: 480 };

/**
 * @typedef {{ title: string, needsPhoto: boolean, done: boolean, photo?: { check?: unknown } | null }} Step
 * @typedef {{ id: string, status: string, due: string | null, opensAt: string | null, size: keyof typeof MINUTES, proof: string,
 *   minutes?: number | null, snoozed: number, place: { name: string } | null, steps: Step[],
 *   before: { check?: { verdict: string } | null } | null, after: { check?: { verdict: string } | null } | null }} Task
 * @typedef {{ minutes: number | null, energy: "tired" | "normal" | "full" | null }} Situation
 * @typedef {{ id: string, why: string, first: string }} Choice
 */

/** Whether there's something to do on it now: it has opened, and isn't only waiting for its photo to be checked. */
export function canStart(/** @type {Task} */ task, now = Date.now()) {
  if (task.status !== "open" || (task.opensAt && Date.parse(task.opensAt) > now)) return false;
  const sent = (task.proof === "photo" || task.proof === "before_after") && task.after && task.after.check?.verdict !== "fail";
  return !sent || task.steps.some((s) => s.needsPhoto && !s.done && (!s.photo || Boolean(s.photo.check)));
}

/** Roughly how long is left to do. */
export function minutesLeft(/** @type {Task} */ task) {
  const whole = (task.proof === "timer" && task.minutes) || MINUTES[task.size];
  const left = task.steps.filter((s) => !s.done).length;
  return left ? Math.ceil((whole * left) / task.steps.length) : whole;
}

/** What to begin with: what the app asks for first, then the task's own next step, then `idea`. */
export function firstStep(/** @type {Task} */ task, idea = "") {
  const next = task.steps.find((s) => !s.done)?.title ?? idea;
  if (task.proof === "before_after" && !task.after && (!task.before || task.before.check?.verdict === "fail")) return next ? `Take the before photo. Then: ${next}` : "Take the before photo.";
  if (next) return next;
  return task.proof === "place" && task.place ? `Set off for ${task.place.name}.` : "Give it just two minutes to begin with.";
}

function score(/** @type {Task} */ task, /** @type {Situation} */ { minutes, energy }, /** @type {number} */ now) {
  const hours = task.due ? (Date.parse(task.due) - now) / HOUR : Infinity;
  const needs = minutesLeft(task);
  let points = hours < 0 ? 50 : hours < 3 ? 45 : hours < 24 ? 30 : hours < 72 ? 15 : hours < 168 ? 8 : 4;
  if (minutes !== null) points += needs <= minutes ? 20 : task.steps.length ? 0 : needs <= 2 * minutes ? -5 : -15;
  if (energy === "tired") points += needs <= 5 ? 15 : needs <= 20 ? 10 : needs <= 60 ? 0 : -20;
  if (energy === "full") points += needs <= 5 ? 0 : needs <= 20 ? 2 : needs <= 60 ? 8 : 12;
  return points + Math.min(4 * task.snoozed, 12);
}

function reason(/** @type {Task} */ task, /** @type {Situation} */ { minutes, energy }, /** @type {number} */ now) {
  const hours = task.due ? (Date.parse(task.due) - now) / HOUR : Infinity;
  const needs = minutesLeft(task);
  const parts = [
    hours < 0 ? "it's past its due time" : hours < 3 ? "it's due soon" : hours < 24 ? "it's due within a day" : hours < 72 ? "it's due in the next few days" : task.snoozed > 1 ? "it's been waiting a while" : "",
    minutes === null ? (needs <= 20 ? "it's quick" : "") : needs <= minutes ? "it fits the time you have" : "you can make a start in the time you have",
    energy === "tired" && needs <= 20 ? "it doesn't take much" : "",
  ].filter(Boolean);
  const text = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : (parts[0] ?? "it's the best fit on your list");
  return `${text[0]?.toUpperCase()}${text.slice(1)}.`;
}

/** The ones to consider, best first. @type {<T extends Task>(tasks: T[], situation: Situation, now?: number) => T[]} */
export const rank = (tasks, situation, now = Date.now()) =>
  tasks.filter((t) => canStart(t, now)).map((task) => ({ task, points: score(task, situation, now) })).sort((a, b) => b.points - a.points).map((r) => r.task);

/** @returns {Choice | null} */
export function choose(/** @type {Task[]} */ tasks, /** @type {Situation} */ situation, now = Date.now()) {
  const [best] = rank(tasks, situation, now);
  return best ? { id: best.id, why: reason(best, situation, now), first: firstStep(best) } : null;
}
