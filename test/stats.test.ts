import assert from "node:assert/strict";
import { test } from "node:test";
import { pointsFor, summarise, type Result } from "../server/stats.ts";
import { clockStore, input } from "./helpers.ts";

const result = (status: Result["status"], due: string | null, closedAt = due!, points = 10): Result => ({ status, due, closedAt, points, snoozed: 0 });
const day = (n: number) => `2026-03-${String(n).padStart(2, "0")}T12:00:00.000Z`;

test("proof is worth more, and being late half", () => {
  assert.equal(pointsFor({ size: "large", proof: "none", firstDue: null }, 0), 50);
  assert.equal(pointsFor({ size: "large", proof: "photo", firstDue: day(2) }, Date.parse(day(1))), 75);
  assert.equal(pointsFor({ size: "large", proof: "none", firstDue: day(2) }, Date.parse(day(3))), 25);
});

test("a streak survives days with nothing due, and today until it's over, but not a day let slip", () => {
  const now = Date.parse(day(10));
  const s = (results: Result[], open: string[] = []) => { const r = summarise(results, open, "UTC", now); return [r.streak, r.bestStreak]; };
  assert.deepEqual(s([result("done", day(6)), result("done", day(7)), result("done", day(9))]), [3, 3]);
  assert.deepEqual(s([result("done", day(6)), result("done", day(7)), result("missed", day(8)), result("done", day(9))]), [1, 2]);
  assert.deepEqual(s([result("done", day(7)), result("done", day(9))], [day(8)]), [1, 1]);
  assert.deepEqual(s([result("done", day(9))], [day(10)]), [1, 1]);
  assert.deepEqual(s([result("done", day(7)), result("skipped", day(8)), result("done", day(9))]), [2, 2]);
  assert.deepEqual(s([]), [0, 0]);
});

test("days are the person's own", () => {
  const { days, done } = summarise([result("done", null, "2026-03-09T20:00:00.000Z")], [], "Asia/Tokyo", Date.parse(day(10)));
  assert.equal(days.length, 30);
  assert.deepEqual([days.at(-1), done], [{ date: "2026-03-10", points: 10, done: 1 }, 1]);
});

test("a task earns points once, keeps them when deleted, and counts its run", (t) => {
  const { store, set } = clockStore(t, "2026-01-05T10:00:00Z");
  store.add(input({ due: "2026-01-05T18:00:00.000Z", repeat: "daily", size: "medium" }));
  const first = store.open()[0]!;
  store.finish(first.id, "done");
  set("2026-01-06T10:00:00Z");
  const second = store.open()[0]!;
  assert.equal(second.size, "medium");
  store.finish(second.id, "done");
  assert.equal(store.runOf(first.seriesId!, store.me), 2);
  store.remove(first.id);
  assert.equal(store.stats(store.me, "UTC").points, 60);
  set("2026-01-08T10:00:00Z");
  store.sweep();
  assert.equal(store.runOf(first.seriesId!, store.me), 0);
  assert.equal(store.stats(store.me, "UTC").missed, 1);
});
