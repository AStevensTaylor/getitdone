import assert from "node:assert/strict";
import { test } from "node:test";
import { firstDue, nextDue, opensAt, type Repeat, isTimeZone } from "../server/schedule.ts";

const LONDON = "Europe/London";
const next = (start: string, repeat: Parameters<typeof nextDue>[2], after = start) => nextDue(start, LONDON, repeat, Date.parse(after));

test("daily keeps its local time when the clocks change", () => {
  // 18:00 GMT, then 18:00 BST
  assert.equal(next("2026-03-28T18:00:00Z", "daily"), "2026-03-29T17:00:00.000Z");
});
test("weekdays skip the weekend", () => {
  assert.equal(next("2026-12-04T09:00:00Z", "weekdays"), "2026-12-07T09:00:00.000Z");
});
test("weekly and fortnightly", () => {
  assert.equal(next("2026-12-01T09:00:00Z", "weekly"), "2026-12-08T09:00:00.000Z");
  assert.equal(next("2026-12-01T09:00:00Z", "fortnightly"), "2026-12-15T09:00:00.000Z");
});
test("monthly on the 31st uses short months' last day, then goes back to the 31st", () => {
  const start = "2026-01-31T18:00:00Z";
  assert.equal(next(start, "monthly"), "2026-02-28T18:00:00.000Z");
  assert.equal(next(start, "monthly", "2026-02-28T18:00:00Z"), "2026-03-31T17:00:00.000Z");
});
test("runs that went by are skipped", () => {
  assert.equal(next("2026-12-01T09:00:00Z", "daily", "2026-12-10T12:00:00Z"), "2026-12-11T09:00:00.000Z");
});

test("the first due time copes with a missing or past day and time", () => {
  const now = Date.parse("2026-01-07T19:00:00Z"); // a Wednesday
  const due = (date: string, time: string, repeat: Repeat | null = null) => firstDue(date, time, "UTC", repeat, now)?.slice(0, 16) ?? null;
  assert.equal(due("", ""), null);
  assert.equal(due("next week", "late"), null);
  assert.equal(due("2026-01-09", ""), "2026-01-09T18:00");
  assert.equal(due("2026-01-07", ""), "2026-01-07T23:59");
  assert.equal(due("", "20:00"), "2026-01-07T20:00");
  assert.equal(due("", "08:00"), "2026-01-08T08:00");
  assert.equal(due("", "", "daily"), "2026-01-07T23:59");
  assert.equal(due("2026-01-07", "08:00", "weekly"), "2026-01-14T08:00");
});

test("a time zone has to be one that dates can be worked out in", () => {
  assert.deepEqual(["Europe/London", "UTC", "ACT", "SystemV/PST8", "Nowhere", null].map(isTimeZone), [true, true, false, false, false, false]);
});

test("a start time is the last one before it's due, whatever the clocks do", () => {
  const opens = (due: string, start: string | null, after: string | null = null) => opensAt(due, start, 0, "Europe/London", after);
  assert.equal(opens("2026-12-02T09:00:00.000Z", "06:00"), "2026-12-02T06:00:00.000Z");
  assert.equal(opens("2026-07-02T08:00:00.000Z", "06:00"), "2026-07-02T05:00:00.000Z");
  assert.equal(opens("2026-12-02T01:00:00.000Z", "21:00"), "2026-12-01T21:00:00.000Z");
  // The clocks go back at 02:00 on 25 October
  assert.equal(opens("2026-10-25T09:00:00.000Z", "22:00"), "2026-10-24T21:00:00.000Z");
  assert.equal(opens("2026-12-02T09:00:00.000Z", "06:00", "2026-12-02T07:00:00.000Z"), "2026-12-02T07:00:00.000Z");
  assert.equal(opens("2026-12-02T09:00:00.000Z", null), null);
});

test("a start can be days before it's due, at the same time of day whatever the clocks do", () => {
  const opens = (due: string, start: string, days: number, after: string | null = null) => opensAt(due, start, days, "Europe/London", after);
  assert.equal(opens("2026-12-04T17:00:00.000Z", "09:00", 4), "2026-11-30T09:00:00.000Z");
  assert.equal(opens("2026-10-26T09:00:00.000Z", "09:00", 3), "2026-10-23T08:00:00.000Z");
  assert.equal(opens("2026-12-04T17:00:00.000Z", "18:00", 1), "2026-12-03T18:00:00.000Z");
  assert.equal(opens("2026-12-04T17:00:00.000Z", "09:00", 4, "2026-12-03T17:00:00.000Z"), "2026-12-03T17:00:00.000Z");
});
