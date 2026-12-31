// The parts of a task that only some tasks have. They're kept together as JSON, so a new one needs no new column. Each
// has a default, which is also what tasks from before it existed get.

import { z } from "zod";

/** What Health Connect has to have recorded. Exercise and sleep are in minutes. */
export const Goal = z.object({ what: z.enum(["steps", "exercise", "sleep"]), amount: z.number().int().min(1).max(100_000) });
export type Goal = z.infer<typeof Goal>;

/** An NFC tag someone saved. The id is worked out from the tag's own number. */
export interface Tag {
  id: string;
  name: string;
}

/** What a task was finished with, when that isn't a photo or a place. */
export interface Evidence {
  /** In words, such as "8,214 steps". */
  text: string;
  /** Signed by a phone whose key is known to be held in its hardware. */
  verified: boolean;
  at: string;
}

/** The ones a person fills in. Left out: the default for a new task, and no change for one that's edited. */
export const ExtraInput = z.object({
  /** Keep reminding until it's done. */
  persistent: z.boolean().optional(),
  /** Who is told when it's missed, and has to agree to unlock it. */
  partnerId: z.string().nullable().optional(),
  /** Who takes turns at a repeating task, in order. Empty: nobody, it stays with its owner. */
  rotation: z.array(z.string()).max(20).optional(),
  /** For proof "health". */
  goal: Goal.nullable().optional(),
  /** For proof "timer": how long to stay on it. */
  minutes: z.number().int().min(1).max(600).nullable().optional(),
  /** The time of day it can be done from, HH:MM: the last one before it's due, unless `startDays` puts it earlier. */
  startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Pick a start time.").nullable().optional(),
  /** How many days before the day it's due it starts, so that each repeat gets the same. Only counts with a start time. */
  startDays: z.number().int().min(0).max(3650, "That start is too long before it's due.").optional(),
});
export type ExtraInput = z.infer<typeof ExtraInput>;

export interface Extras {
  persistent: boolean;
  partnerId: string | null;
  rotation: string[];
  goal: Goal | null;
  minutes: number | null;
  startTime: string | null;
  startDays: number;
  /** The due time that its start is worked out from: the one that was picked, not one it was put off to. */
  startDue: string | null;
  /** For proof "tag". */
  tag: Tag | null;
  evidence: Evidence | null;
}
export const NO_EXTRAS: Extras = { persistent: false, partnerId: null, rotation: [], goal: null, minutes: null, startTime: null, startDays: 0, startDue: null, tag: null, evidence: null };

/** `from` with the extras in `input` that aren't left out. */
export function withExtras(from: Extras, input: Partial<{ [K in keyof Extras]: Extras[K] | undefined }>): Extras {
  const pick = <K extends keyof Extras>(k: K): Extras[K] => (input[k] === undefined ? from[k] : (input[k] as Extras[K]));
  return { persistent: pick("persistent"), partnerId: pick("partnerId"), rotation: pick("rotation"), goal: pick("goal"), minutes: pick("minutes"), startTime: pick("startTime"), startDays: pick("startDays"), startDue: pick("startDue"), tag: pick("tag"), evidence: pick("evidence") };
}
