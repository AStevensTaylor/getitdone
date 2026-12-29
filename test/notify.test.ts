import assert from "node:assert/strict";
import { test } from "node:test";
import { Notifier } from "../server/notify.ts";
import { clockStore, FakePush, input, JPEG, subscription } from "./helpers.ts";

test("one reminder when a task comes due, and again if the due time changes", async (t) => {
  const { store, set } = clockStore(t, "2026-12-01T10:00:00Z");
  const push = new FakePush();
  const notifier = new Notifier(store, push);
  store.subscribe(store.me, subscription("phone"));
  const task = store.add(input({ due: "2026-12-01T18:00:00.000Z" }));
  await notifier.due();
  assert.equal(push.sent.length, 0);
  set("2026-12-01T18:00:30Z");
  await notifier.due();
  await notifier.due();
  assert.equal(push.sent.length, 1);
  store.edit(task.id, input({ due: "2026-12-01T18:00:00.000Z", title: "Renamed" }));
  await notifier.due();
  assert.equal(push.sent.length, 1);
  store.edit(task.id, input({ due: "2026-12-01T19:00:00.000Z" }));
  set("2026-12-01T19:00:30Z");
  await notifier.due();
  assert.equal(push.sent.length, 2);
});

test("no reminder for long ago, or when the photo is already in", async (t) => {
  const { store, set } = clockStore(t, "2026-12-01T10:00:00Z");
  store.add(input({ due: "2026-12-01T11:00:00.000Z" }));
  const sent = store.add(input({ due: "2026-12-01T18:00:00.000Z", proof: "photo" }));
  store.addPhoto(sent.id, "after", "image/jpeg", JPEG);
  set("2026-12-01T18:00:30Z");
  assert.deepEqual(store.takeDue(), []);
});

test("a device that unsubscribed is forgotten", async (t) => {
  const { store } = clockStore(t, "2026-12-01T10:00:00Z");
  const push = new FakePush();
  const s = subscription("old");
  store.subscribe(store.me, s);
  push.gone.add(s.endpoint);
  await new Notifier(store, push).checked(store.add(input()), true, "Clean.");
  assert.equal(store.subscriptions(store.me).length, 0);
});
