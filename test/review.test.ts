import assert from "node:assert/strict";
import { test } from "node:test";
import { review, type Ended, type PutOff } from "../server/review.ts";
import { clockStore, input } from "./helpers.ts";

const ended = (status: Ended["status"], over: Partial<Ended> = {}): Ended => ({ status, title: "Walk", seriesId: null, due: null, closedAt: "2026-12-01T18:00:00.000Z", ...over });
const suggestion = (week: Ended[], putOff: PutOff[] = []) => review(week, putOff, [], "2026-12-01").suggestion;

test("one suggestion, about what stands out most", () => {
  const stuck: PutOff = { id: "1", title: "Tax return", snoozed: 4, due: null, reason: null };
  assert.match(suggestion([], [stuck]), /^Decide about "Tax return"/);
  assert.match(suggestion([], [{ ...stuck, reason: "pointless" }]), /drop it/);
  assert.match(suggestion([], [{ ...stuck, snoozed: 1 }]), /^Pick one small task/);
  assert.match(suggestion([ended("missed", { seriesId: "s" }), ended("missed", { seriesId: "s" }), ended("done")]), /^"Walk" was missed 2 times/);
  assert.match(suggestion([ended("missed")]), /^More was missed/);
  assert.match(suggestion(Array.from({ length: 3 }, () => ended("done", { due: "2026-12-01T12:00:00.000Z" }))), /done late/);
  assert.match(suggestion([ended("done")]), /working/);
});

test("the review covers seven days, today included", (t) => {
  const { store, set } = clockStore(t, "2026-12-01T10:00:00Z");
  for (const [title, day] of [["Too long ago", "01"], ["First day", "02"], ["Today", "08"]] as const) {
    set(`2026-12-${day}T10:00:00Z`);
    store.finish(store.add(input({ title })).id, "done");
  }
  const r = store.review(store.me, "Europe/London");
  assert.equal(r.from, "2026-12-02");
  assert.deepEqual(r.done, { count: 2, titles: [{ title: "Today", count: 1 }, { title: "First day", count: 1 }] });
  assert.deepEqual(r.missed, { count: 0, titles: [] });
});
