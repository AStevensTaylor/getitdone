// Goals and lengths in words. The same as in server/proof.ts.

import type { Task } from "./model";

export function lengthText(minutes: number): string {
  const h = Math.floor(minutes / 60), m = minutes % 60;
  return [h && `${h} ${h === 1 ? "hour" : "hours"}`, (m || !h) && `${m} ${m === 1 ? "minute" : "minutes"}`].filter(Boolean).join(" ");
}
export function goalText({ what, amount }: { what: string; amount: number }): string {
  // Not every phone's JavaScript engine puts the commas in
  return what === "steps" ? `${String(amount).replace(/\B(?=(\d{3})+$)/g, ",")} ${amount === 1 ? "step" : "steps"}` : `${lengthText(amount)} of ${what}`;
}

/** What a task asks for, for its card. */
export function asks(task: Task): string | null {
  if (task.proof === "tag" && task.tag) return `Tap: ${task.tag.name}`;
  if (task.proof === "health" && task.goal) return `Goal: ${goalText(task.goal)}`;
  if (task.proof === "timer" && task.minutes) return `Stay on it for: ${lengthText(task.minutes)}`;
  return null;
}

/** What it was finished with, until the server says. */
export function provenBy(task: Task, value: string): string {
  if (task.proof === "tag") return `Tapped ${task.tag?.name}`;
  if (task.proof === "timer") return `Stayed on it for ${lengthText(task.minutes ?? 0)}`;
  const [what = "", amount] = value.split(":");
  return goalText({ what, amount: Number(amount) });
}

export const timerEnds = (task: Task) => (task.proof === "timer" && task.timerAt && task.minutes ? Date.parse(task.timerAt) + task.minutes * 60_000 : null);
