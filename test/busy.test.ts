import assert from "node:assert/strict";
import { test } from "node:test";
import { aroundBusy, namesTime } from "../server/busy.ts";
import type { Repeat } from "../server/schedule.ts";

const NOW = Date.parse("2026-07-01T10:00:00Z"); // a Wednesday
const busy = (...times: string[]) => times.map((t) => ({ start: Date.parse(`2026-07-${t.split("/")[0]}:00Z`), end: Date.parse(`2026-07-${t.split("/")[1]}:00Z`) }));
const move = (due: string, times: string[], repeat: Repeat | null = null, zone = "UTC") => aroundBusy(`2026-07-${due}:00.000Z`, busy(...times), zone, repeat, NOW).slice(8, 16);

test("a due time in a busy stretch moves to half an hour after it", () => {
  assert.equal(move("02T18:00", ["02T17:30/02T19:00"]), "02T19:30");
  assert.equal(move("02T18:00", ["02T16:00/02T18:00", "03T17:00/03T19:00"]), "02T18:00");
  assert.equal(move("02T18:00", ["02T17:30/02T19:00", "02T19:20/02T20:00"]), "02T20:30");
});
test("late in the day it moves to before, but never to the past or another day", () => {
  assert.equal(move("02T18:00", ["02T17:00/02T21:45"]), "02T17:00");
  assert.equal(move("02T18:00", ["02T00:00/03T00:00"]), "02T18:00");
  assert.equal(move("01T18:00", ["01T09:00/01T23:00"]), "01T18:00");
});
test("a repeating task gets a time that's free every time", () => {
  assert.equal(move("02T18:00", ["09T17:30/09T20:00"], "daily"), "02T20:30");
  assert.equal(move("02T18:00", ["08T17:30/08T20:00"], "weekly"), "02T18:00");
});
test("days and times are the person's own", () => {
  assert.equal(move("02T17:00", ["02T16:30/02T18:00"], null, "Europe/London"), "02T18:30");
  assert.equal(move("02T01:00", ["02T00:30/02T01:30"], null, "America/New_York"), "02T02:00");
});
test("knows a time of day when it's written", () => {
  for (const text of ["bins out at 7am", "ring mum at lunchtime", "bins tonight", "gym at 6", "by 17:30", "at half five", "10 o'clock"]) assert.equal(namesTime(text), true, text);
  for (const text of ["call the dentist tomorrow", "report by Friday", "passport by 10 July", "passport by the 10th", "buy 6 eggs on Saturday"]) assert.equal(namesTime(text), false, text);
});
