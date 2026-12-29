import assert from "node:assert/strict";
import { test } from "node:test";
import { nextDue } from "../server/schedule.ts";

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
