// What each person can set for themselves. Everything has a default, so older databases and apps keep working.

import { z } from "zod";

export const STRICTNESS = ["lenient", "normal", "strict"] as const;
export type Strictness = (typeof STRICTNESS)[number];

export const Settings = z.object({
  /** Lock each new task as it's added. */
  lockNew: z.boolean().default(false),
  /** How many hours past its first due time a task can be put off. 0: not at all. Null: no limit. */
  maxSnooze: z.number().int().min(0).max(24 * 60).nullable().default(null),
  strictness: z.enum(STRICTNESS).default("normal"),
  /** Refuse screenshots and photos from the gallery. */
  cameraOnly: z.boolean().default(false),
  /** How finely the model splits tasks up. */
  detail: z.enum(["none", "few", "normal", "many"]).default("normal"),
  /** How readily the model asks for photos. */
  photos: z.enum(["fewer", "normal", "more"]).default("normal"),
  /** Minutes before the due time to send the reminder. */
  remindBefore: z.number().int().min(0).max(24 * 60).default(0),
  /** Which new tasks keep reminding until they're done. */
  persist: z.enum(["none", "locked", "all"]).default("locked"),
  /** Who new tasks are accountable to: see ExtraInput. */
  partnerId: z.string().nullable().default(null),
  /** Whether that partner can also see, add, change and remove this person's own rewards. */
  partnerShop: z.boolean().default(false),
  /** Whether that partner sees this person's tasks and progress, and has to agree before they're replaced: see partners.ts. */
  partnerTrusted: z.boolean().default(false),
  /** A notification on Sunday evenings that the weekly review is ready. */
  weeklyReview: z.boolean().default(true),
});
export type Settings = z.infer<typeof Settings>;

/** The settings a task keeps from when it was added, so that loosening them later is no way out of it. */
export type TaskRules = Pick<Settings, "maxSnooze" | "strictness" | "cameraOnly">;
