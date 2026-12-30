// Keeps the due times people didn't choose out of what's in their calendar. Only the Android app knows that, and all it
// sends is when each thing starts and ends.

import { z } from "zod";
import { nextDue, type Repeat } from "./schedule.ts";

const Time = z.iso.datetime({ offset: true }).transform((d) => Date.parse(d));
/** Strict, so that an app that sent more than the times, such as a title, would be refused. */
export const Busy = z
  .array(z.strictObject({ start: Time, end: Time }).refine((b) => b.end > b.start, "Something in your calendar ends before it starts."))
  .max(500, "There's too much in your calendar.")
  .default([]);
export type Busy = z.infer<typeof Busy>;

/** Between two things this close together, or straight after one, there's no time to do a task. In minutes. */
const ROOM = 30;
/** Nobody wants a task moved to outside these hours, in minutes after midnight, unless it was due later anyway. */
const EARLIEST = 7 * 60, LATEST = 22 * 60;
const DAYS = 14;

/** Words that give a time of day. The model says whether they gave one too, but it's sometimes wrong. */
const TIME = /\b\d{1,2}([:.]\d{2})?\s*([ap]\.?m\b|o'?clock)|\b\d{1,2}:\d{2}\b|\b(at|by|before|until|around)\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|half|quarter)\b(?!\s*(st|nd|rd|th|january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\b)|\b(noon|midday|midnight|morning|afternoon|evening|tonight|night|lunch\s?time|lunch|breakfast|dinner|tea\s?time|bed\s?time)\b/i;
export const namesTime = (text: string) => TIME.test(text);

/**
 * A due time that's in a busy stretch, moved on the same day: to a while after it, or else to its start. A repeating
 * task keeps one time, so that has to be free each time in the next two weeks. When no time is, it stays.
 */
export function aroundBusy(due: string, busy: Busy, timeZone: string, repeat: Repeat | null, now: number): string {
  const local = (ms: number) => Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(timeZone);
  const minute = (d: Temporal.ZonedDateTime) => d.hour * 60 + d.minute;
  const days = [local(Date.parse(due)).toPlainDate()];
  if (repeat) {
    for (let at = due; ; ) {
      at = nextDue(due, timeZone, repeat, Date.parse(at));
      if (Date.parse(at) > now + DAYS * 86_400_000) break;
      days.push(local(Date.parse(at)).toPlainDate());
    }
  }
  // What's busy on any of those days, in minutes after midnight, with stretches that leave no room between them joined up
  const parts: Array<[number, number]> = [];
  for (const day of days) {
    const from = day.toZonedDateTime(timeZone).epochMilliseconds, to = day.add({ days: 1 }).toZonedDateTime(timeZone).epochMilliseconds;
    for (const b of busy) if (b.start < to && b.end > from) parts.push([b.start <= from ? 0 : minute(local(b.start)), b.end >= to ? 24 * 60 : minute(local(b.end - 1)) + 1]);
  }
  const stretches: Array<[number, number]> = [];
  for (const [start, end] of parts.sort((a, b) => a[0] - b[0])) {
    const last = stretches.at(-1);
    if (last && start - last[1] <= ROOM) last[1] = Math.max(last[1], end);
    else stretches.push([start, end]);
  }

  const was = local(Date.parse(due)), at = minute(was);
  const clash = stretches.find(([start, end]) => at >= start && at < end);
  if (!clash) return due;
  const later = Math.ceil((clash[1] + ROOM) / 5) * 5;
  const to = later <= Math.max(LATEST, at) ? later : clash[0];
  if (to < EARLIEST && to < at) return due;
  const moved = days[0]!.toZonedDateTime({ timeZone, plainTime: Temporal.PlainTime.from({ hour: Math.floor(to / 60), minute: to % 60 }) }).epochMilliseconds;
  // Going back is only any good while there's still time
  return moved > now + ROOM * 60_000 ? new Date(moved).toISOString() : due;
}
