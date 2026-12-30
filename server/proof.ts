// Proving a task by tapping an NFC tag, by what Health Connect recorded, or by staying on it. All three finish it with
// one kind of request: what was done, and usually the phone's signature for it (see signature.ts).

import { z } from "zod";
import type { Evidence, Goal, Tag } from "./extras.ts";

/** The proofs only newer apps know. The Android app is the only one that can give the first two. */
export const APP_PROOFS = ["tag", "health", "timer"] as const;
export type AppProof = (typeof APP_PROOFS)[number];
export const isAppProof = (p: string): p is AppProof => (APP_PROOFS as readonly string[]).includes(p);
export const NEEDS_PHONE: readonly string[] = ["tag", "health"];

export const TagBody = z.object({
  /** The SHA-256 of the tag's own number, in hex. The number itself never leaves the phone. */
  id: z.string().regex(/^[0-9a-f]{64}$/, "That tag can't be read."),
  name: z.string().trim().min(1, "Give the tag a name.").max(60),
});
export const TimerBody = z.object({ running: z.boolean() });
export const ProveBody = z.object({
  kind: z.enum(APP_PROOFS),
  /** "tag": the id of the one that was tapped. "health": such as "steps:8214". "timer": the seconds it ran. */
  value: z.string().max(100),
  device: z.string().max(200).optional(),
  signature: z.string().max(200).optional(),
});

/** What a task needs for its kind of proof, and doesn't have. Null: it's complete. */
export function lacks(t: { proof: string; goal?: Goal | null | undefined; minutes?: number | null | undefined }): string | null {
  if (t.proof === "health" && !t.goal) return "Set a goal to reach.";
  if (t.proof === "timer" && !t.minutes) return "Pick how long to stay on it.";
  return null;
}

/** The start may have been longer on its way than the finish, and a device's clock may be set right in between. */
const SLACK_MS = 5_000;

/** Whether this finishes the task. If it does, what to keep of it, in words. If not, what to tell the person. */
export function judge(task: { proof: string; tag: Tag | null; goal: Goal | null; minutes: number | null; timerAt: string | null }, kind: AppProof, value: string, at: number): { text: string } | { problem: string } {
  if (task.proof !== kind) return { problem: "This task isn't finished that way any more." };
  if (kind === "tag") {
    if (!task.tag) return { problem: "This task has no tag." };
    return value === task.tag.id ? { text: `Tapped ${task.tag.name}` } : { problem: `That's a different tag. Tap ${task.tag.name}.` };
  }
  if (kind === "health") {
    const [what, amount] = value.split(":");
    if (!task.goal || what !== task.goal.what || !/^\d{1,7}$/.test(amount ?? "")) return { problem: "The goal has changed since. Try again." };
    const reached = { what: task.goal.what, amount: Number(amount) };
    return reached.amount >= task.goal.amount ? { text: goalText(reached) } : { problem: `That's ${goalText(reached)} so far. The goal is ${goalText(task.goal)}.` };
  }
  if (!task.minutes || !task.timerAt) return { problem: "The timer isn't running. Start it first." };
  const left = task.minutes * 60_000 - Math.min(at - Date.parse(task.timerAt), Number(value) * 1000 || 0);
  if (left > SLACK_MS) return { problem: `The timer still has ${lengthText(Math.ceil(left / 60_000))} to go.` };
  return { text: `Stayed on it for ${lengthText(task.minutes)}` };
}

export function lengthText(minutes: number): string {
  const h = Math.floor(minutes / 60), m = minutes % 60;
  return [h && `${h} ${h === 1 ? "hour" : "hours"}`, (m || !h) && `${m} ${m === 1 ? "minute" : "minutes"}`].filter(Boolean).join(" ");
}
export function goalText({ what, amount }: Goal): string {
  if (what === "steps") return `${amount.toLocaleString("en-GB")} ${amount === 1 ? "step" : "steps"}`;
  return `${lengthText(amount)} of ${what}`;
}

export const evidenceOf = (text: string, verified: boolean, at: number): Evidence => ({ text, verified, at: new Date(at).toISOString() });
