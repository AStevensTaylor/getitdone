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

const teeth = input({ title: "Brush teeth", due: "2026-12-02T09:00:00.000Z", repeat: "daily", startTime: "06:00" });
const opens = (task: { opensAt: string | null } | null | undefined) => task?.opensAt?.slice(8, 16);

test("a start time holds for every run, and putting one off doesn't move it", (t) => {
  const { store, set } = clockStore(t, "2026-12-01T20:00:00Z");
  const first = store.add(teeth);
  assert.equal(opens(first), "02T06:00");
  set("2026-12-02T07:00:00Z");
  store.snooze(first.id, "2026-12-02T12:00:00.000Z", store.me);
  assert.equal(opens(store.get(first.id)), "02T06:00");
  store.finish(first.id, "done");
  assert.equal(opens(store.open()[0]), "03T06:00");
  assert.equal(store.open()[0]!.startTime, "06:00");
});

test("changing a start time, the due time or neither", (t) => {
  const { store } = clockStore(t, "2026-12-02T07:00:00Z");
  store.finish(store.add(teeth).id, "done");
  const { id, due } = store.open()[0]!;
  const edit = (over: object) => opens(store.edit(id, { ...teeth, due, ...over }));
  assert.equal(edit({ startTime: "07:30" }), "03T07:30");
  // An app from before start times leaves it out
  assert.equal(edit({ startTime: undefined, title: "Teeth" }), "03T07:30");
  // Without one, it's back to the last run's due time
  assert.equal(edit({ startTime: null }), "02T09:00");
  assert.equal(edit({ startTime: "06:00", due: "2026-12-03T10:00:00.000Z" }), "03T06:00");
  assert.equal(edit({ due: null, repeat: null }), undefined);
  assert.equal(store.get(id)!.startTime, null);
});

test("nobody is reminded before a task can be done", (t) => {
  const { store, set } = clockStore(t, "2026-12-01T20:00:00Z");
  store.saveSettings(store.me, { ...store.settings(store.me), remindBefore: 24 * 60 });
  store.add(teeth);
  set("2026-12-02T05:59:00Z");
  assert.equal(store.takeDue().length, 0);
  set("2026-12-02T06:00:00Z");
  assert.equal(store.takeDue().length, 1);
});

test("a changed start time goes by the task's own time zone, and by when it was due before it was put off", (t) => {
  const { store } = clockStore(t, "2026-12-02T07:00:00Z");
  const { id } = store.add(teeth);
  assert.equal(opens(store.edit(id, { ...teeth, startTime: "06:30", timeZone: "America/New_York" })), "02T06:30");
  store.snooze(id, "2026-12-03T08:00:00.000Z", store.me);
  assert.equal(opens(store.edit(id, { ...teeth, due: "2026-12-03T08:00:00.000Z", startTime: "05:00" })), "02T05:00");
});

test("a start date holds for every run, moves with the due time, and goes when the start does", (t) => {
  const { store, set } = clockStore(t, "2026-12-01T08:00:00Z");
  const report = input({ title: "Report", due: "2026-12-04T17:00:00.000Z", repeat: "weekly", startTime: "09:00", startDays: 2 });
  const first = store.add(report);
  assert.equal(opens(first), "02T09:00");
  set("2026-12-03T10:00:00Z");
  store.finish(first.id, "done");
  const { id, due } = store.open()[0]!;
  const edit = (over: object) => store.edit(id, { ...report, due, ...over })!;
  assert.deepEqual([opens(store.get(id)), store.get(id)!.startDays], ["09T09:00", 2]);
  assert.equal(opens(edit({ startDays: 3 })), "08T09:00");
  // An app from before start dates leaves it out
  assert.equal(opens(edit({ startDays: undefined, title: "The report" })), "08T09:00");
  assert.equal(opens(edit({ startDays: undefined, due: "2026-12-12T17:00:00.000Z" })), "09T09:00");
  assert.equal(edit({ startTime: null }).startDays, 0);
});
