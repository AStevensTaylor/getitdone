// Asking the phone for proof: the tag it's held to, and what Health Connect recorded.

import { Health, Tags } from "../modules/proofs";
import { goalText } from "./amounts";
import type { Task } from "./model";
import { when } from "./when";

const TAG_PROBLEMS = {
  missing: "This phone can't read NFC tags.",
  off: "NFC is off. Turn it on in Android's settings, then try again.",
  changes: "That one can't be used, as its number changes each time. Bank cards and phones do that. Try a plain NFC tag.",
};
/** The id of the tag the phone is held to. Null: it was stopped. */
export async function readTag(): Promise<string | null> {
  const { id, problem } = await Tags.read();
  if (problem) throw new Error(TAG_PROBLEMS[problem]);
  return id ?? null;
}
export const stopReading = () => void Tags.stop();

const NAMES = { steps: "steps", exercise: "exercise", sleep: "sleep" };
/** How far along a task's goal is, from the start of the day it's due. Fails when it isn't reached, saying how far it got. */
export async function goalReached(task: Task): Promise<string> {
  const goal = task.goal!;
  // Due at midnight means the end of the day before
  const day = new Date(task.due ? Date.parse(task.due) - 1 : Date.now());
  const start = new Date(day.getFullYear(), day.getMonth(), day.getDate()), next = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
  if (start.getTime() > Date.now()) throw new Error(`Only the day it's due counts, so this starts ${when(start)}.`);
  // Late steps and exercise still count, unless they'd count for the next time as well. Sleep has to have ended that day.
  const end = goal.what === "sleep" || task.repeat ? Math.min(Date.now(), next.getTime()) : Date.now();
  const { amount = 0, problem } = await Health.count(goal.what, start.getTime(), end);
  if (problem === "unsupported") throw new Error("This phone doesn't have Health Connect.");
  if (problem === "missing") throw new Error("This needs Health Connect. Install or update it from the Play Store, then try again.");
  if (problem) throw new Error(`Let GetItDone read your ${NAMES[goal.what]} in Health Connect's settings, then try again.`);
  if (amount < goal.amount) throw new Error(amount ? `That's ${goalText({ what: goal.what, amount })} so far. The goal is ${goalText(goal)}.` : `Health Connect has no ${NAMES[goal.what]} for that day yet. Anything typed in by hand doesn't count.`);
  return `${goal.what}:${amount}`;
}
