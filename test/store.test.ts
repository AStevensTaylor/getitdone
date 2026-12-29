import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { clockStore, input, JPEG, tempDir, OneUserStore } from "./helpers.ts";

const daily = input({ title: "Water the plants", due: "2026-12-01T18:00:00.000Z", repeat: "daily" });

test("a one-off closes once and leaves nothing behind", (t) => {
  const { store } = clockStore(t, "2026-12-01T10:00:00Z");
  const task = store.add(input());
  assert.equal(store.finish(task.id, "done"), true);
  assert.equal(store.finish(task.id, "done"), false);
  assert.equal(store.open().length, 0);
  assert.equal(store.closed(store.me, 10)[0]!.status, "done");
});

test("an overdue one-off stays open", (t) => {
  const { store, set } = clockStore(t, "2026-12-01T10:00:00Z");
  store.add(input({ due: "2026-12-01T18:00:00.000Z" }));
  set("2026-12-20T10:00:00Z");
  store.sweep();
  assert.equal(store.open().length, 1);
});

test("finishing a repeat adds one next run, open from the last due time", (t) => {
  const { store } = clockStore(t, "2026-12-01T10:00:00Z");
  store.finish(store.add(daily).id, "done");
  const [next, ...rest] = store.open();
  assert.equal(rest.length, 0);
  assert.equal(next!.due, "2026-12-02T18:00:00.000Z");
  assert.equal(next!.opensAt, "2026-12-01T18:00:00.000Z");
  assert.equal(next!.repeat, "daily");
});

test("a repeat is missed after its grace, and missed runs don't pile up", (t) => {
  const { store, set } = clockStore(t, "2026-12-01T10:00:00Z");
  store.add(daily);
  set("2026-12-02T05:59:00Z");
  store.sweep();
  assert.equal(store.closed(store.me, 10).length, 0);
  set("2026-12-02T06:01:00Z");
  store.sweep();
  assert.equal(store.closed(store.me, 10)[0]!.status, "missed");
  assert.equal(store.open()[0]!.due, "2026-12-02T18:00:00.000Z");
  set("2026-12-09T10:00:00Z");
  store.sweep();
  assert.equal(store.closed(store.me, 10).length, 2);
  assert.equal(store.open()[0]!.due, "2026-12-09T18:00:00.000Z");
});

test("a repeat with a photo waiting to be judged isn't missed, and counts from when it was sent", (t) => {
  const { store, set } = clockStore(t, "2026-12-01T17:00:00Z");
  const task = store.add({ ...daily, proof: "photo" });
  store.addPhoto(task.id, "after", "image/jpeg", JPEG);
  const sent = Date.parse("2026-12-01T17:00:00Z");
  set("2026-12-04T10:00:00Z");
  store.sweep();
  assert.equal(store.open()[0]!.id, task.id);
  store.finish(task.id, "done", sent);
  assert.equal(store.closed(store.me, 1)[0]!.closedAt, "2026-12-01T17:00:00.000Z");
  // Not one that had already run out while the photo waited
  assert.equal(store.open()[0]!.due, "2026-12-04T18:00:00.000Z");
});

test("editing the words keeps the rhythm; editing the due time restarts it", (t) => {
  const { store } = clockStore(t, "2026-01-31T10:00:00Z");
  const monthly = input({ due: "2026-01-31T18:00:00.000Z", repeat: "monthly" });
  store.finish(store.add(monthly).id, "done");
  const feb = store.open()[0]!;
  store.edit(feb.id, { ...monthly, title: "Renamed", due: feb.due });
  store.finish(feb.id, "done");
  const mar = store.open()[0]!;
  assert.equal(mar.title, "Renamed");
  assert.equal(mar.due, "2026-03-31T17:00:00.000Z");
  store.edit(mar.id, { ...monthly, due: "2026-04-10T09:00:00.000Z" });
  store.finish(mar.id, "done");
  assert.equal(store.open()[0]!.due, "2026-05-10T09:00:00.000Z");
});

test("a repeat can be turned into a one-off", (t) => {
  const { store } = clockStore(t, "2026-12-01T10:00:00Z");
  const task = store.add(daily);
  store.edit(task.id, { ...daily, repeat: null });
  store.finish(task.id, "done");
  assert.equal(store.open().length, 0);
});

test("deleting a task ends its repeats and deletes its photos from disk", (t) => {
  const dir = tempDir(t);
  const store = new OneUserStore(dir);
  t.after(() => store.close());
  const task = store.add({ ...daily, proof: "photo" });
  const photo = store.addPhoto(task.id, "after", "image/jpeg", JPEG);
  assert.ok(existsSync(`${dir}/photos/${photo.id}`));
  assert.equal(store.remove(task.id), true);
  assert.equal(existsSync(`${dir}/photos/${photo.id}`), false);
  assert.equal(store.open().length, 0);
});

test("extras keep their defaults, pass to the next run, and survive an edit from an app that doesn't know them", (t) => {
  const { store } = clockStore(t, "2026-03-02T08:00:00Z");
  assert.equal(store.add(input()).persistent, false);
  const task = store.add(input({ due: "2026-03-02T18:00:00.000Z", repeat: "daily", persistent: true, goal: { what: "steps", amount: 8000 } }));
  assert.equal(store.edit(task.id, input({ title: "New", due: task.due, repeat: "daily" }))!.persistent, true);
  store.setExtras(task.id, { evidence: { text: "8,214 steps", verified: false, at: "2026-03-02T09:00:00.000Z" } });
  store.finish(task.id, "done");
  const next = store.openRun(task.seriesId!)!;
  assert.deepEqual([next.persistent, next.goal, next.evidence], [true, { what: "steps", amount: 8000 }, null]);
});
