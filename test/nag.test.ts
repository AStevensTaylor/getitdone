import assert from "node:assert/strict";
import { test } from "node:test";
import { hourIn, nagTimes } from "../server/nag.ts";
import { dueIn, Notifier } from "../server/notify.ts";
import { clockStore, FakePush, input, JPEG, subscription } from "./helpers.ts";

// Not a plain import, as the types there are checked by the app's own settings
const { nagTimes: onPhone } = (await import(new URL("../mobile/src/nag.ts", import.meta.url).href)) as Pick<typeof import("../server/nag.ts"), "nagTimes">;
const london = hourIn("Europe/London");
const clock = (times: number[]) => times.map((t) => new Date(t).toISOString().slice(8, 16).replace("T", " "));

test("often in the first hour, then hourly, quiet at night, and over after two days", () => {
  const times = clock(nagTimes({ due: "2026-12-01T18:00:00.000Z", repeat: null, opensAt: null }, 0, london));
  assert.deepEqual(times.slice(0, 13), ["01 15:00", "01 17:00", "01 18:00", "01 18:15", "01 18:30", "01 18:45", "01 19:00", "01 20:00", "01 21:00", "02 08:00", "02 09:00", "02 10:00", "02 11:00"]);
  assert.equal(times.at(-1), "03 18:00");
});

test("nights are where the person is", () => {
  const times = clock(nagTimes({ due: "2026-12-01T18:00:00.000Z", repeat: null, opensAt: null }, 0, hourIn("America/New_York")));
  assert.ok(times.includes("02 02:00"));
  assert.ok(!times.includes("02 03:00"));
});

test("a task due at night reminds then, but not all night", () => {
  assert.deepEqual(clock(nagTimes({ due: "2026-12-01T23:00:00.000Z", repeat: null, opensAt: null }, 0, london)).slice(0, 8), ["01 20:00", "01 22:00", "01 23:00", "01 23:15", "01 23:30", "01 23:45", "02 00:00", "02 08:00"]);
  // Due in the morning, it doesn't wake anyone before
  assert.equal(clock(nagTimes({ due: "2026-12-01T08:30:00.000Z", repeat: null, opensAt: null }, 0, london))[0], "01 08:30");
});

test("nothing before it can be done", () => {
  assert.deepEqual(clock(nagTimes({ due: "2026-12-01T18:00:00.000Z", repeat: null, opensAt: "2026-12-01T16:00:00.000Z" }, 4 * 3_600_000, london)).slice(0, 3), ["01 16:00", "01 17:00", "01 18:00"]);
});

test("the phone keeps the same times as the server", () => {
  for (const zone of ["Europe/London", "Asia/Kolkata"]) {
    for (const repeat of [null, "daily", "weekdays", "weekly", "fortnightly", "monthly"] as const) {
      for (let h = 0; h < 24; h++) {
        for (const opensAt of [null, new Date(Date.UTC(2026, 9, 24, h - 2)).toISOString()]) {
          const task = { due: new Date(Date.UTC(2026, 9, 24, h, 10)).toISOString(), repeat, opensAt };
          assert.deepEqual(onPhone(task, 900_000, hourIn(zone)), nagTimes(task, 900_000, hourIn(zone)));
        }
      }
    }
  }
});

test("what a reminder says", () => {
  const minute = 60_000;
  assert.deepEqual([180, 179, 90, 60, 0, -1, -15, -60, -180].map((m) => dueIn(m * minute)), ["It's due in 3 hours.", "It's due in 3 hours.", "It's due in 1 hour 30 minutes.", "It's due in 60 minutes.", "It's due now.", "It's due now.", "It was due 15 minutes ago.", "It was due an hour ago.", "It was due 3 hours ago."]);
});

/** A task that keeps reminding, and how many times it did between two moments, minute by minute. */
function nagging(t: Parameters<typeof clockStore>[0], over = {}) {
  const { store, set } = clockStore(t, "2026-12-01T17:30:00Z");
  store.setTimeZone(store.me, "Europe/London");
  const task = store.add(input({ due: "2026-12-01T18:00:00.000Z", persistent: true, ...over }));
  const count = (from: string, to: string) => {
    let n = 0;
    for (let at = Date.parse(from); at < Date.parse(to); at += 60_000) {
      set(new Date(at).toISOString());
      n += store.takeDue().length;
    }
    return n;
  };
  return { store, set, task, count };
}

test("the server keeps reminding until it's done", (t) => {
  const { store, task, count } = nagging(t);
  assert.equal(count("2026-12-01T17:30:20Z", "2026-12-01T18:00:00Z"), 0, "the times before it was added don't count");
  assert.equal(count("2026-12-01T18:00:20Z", "2026-12-01T19:05:00Z"), 5);
  assert.equal(count("2026-12-01T19:05:20Z", "2026-12-02T07:59:00Z"), 2);
  store.finish(task.id, "done");
  assert.equal(count("2026-12-02T08:00:20Z", "2026-12-02T12:00:00Z"), 0);
});

test("putting it off starts it over, and it ends by itself", (t) => {
  const { store, task, count } = nagging(t);
  count("2026-12-01T18:00:20Z", "2026-12-01T18:20:00Z");
  store.snooze(task.id, "2026-12-01T20:00:00.000Z", store.me);
  assert.equal(count("2026-12-01T18:20:20Z", "2026-12-01T18:59:00Z"), 0);
  assert.equal(count("2026-12-01T18:59:20Z", "2026-12-01T20:05:00Z"), 2);
  count("2026-12-01T20:05:20Z", "2026-12-03T20:05:00Z");
  assert.equal(count("2026-12-03T20:05:20Z", "2026-12-04T20:00:00Z"), 0);
});

test("a photo that's being checked holds it", (t) => {
  const { store, task, count } = nagging(t, { proof: "photo" });
  const photo = store.addPhoto(task.id, "after", "image/jpeg", JPEG);
  assert.equal(count("2026-12-01T18:00:20Z", "2026-12-01T18:20:00Z"), 0);
  store.addCheck(photo.id, { verdict: "fail", reason: "Dirty.", missing: [] });
  assert.equal(count("2026-12-01T18:30:20Z", "2026-12-01T18:50:00Z"), 2);
});

test("times that went by while the server was off aren't made up for", (t) => {
  const { count } = nagging(t);
  assert.equal(count("2026-12-02T03:00:20Z", "2026-12-02T03:10:00Z"), 0);
});

test("new tasks follow the setting unless they say", (t) => {
  const { store } = clockStore(t, "2026-12-01T10:00:00Z");
  const keep = (persist: "none" | "locked" | "all", lockNew: boolean, persistent?: boolean) => {
    store.saveSettings(store.me, { ...store.settings(store.me), persist, lockNew });
    return store.add(input({ persistent })).persistent;
  };
  assert.deepEqual([keep("none", true), keep("locked", false), keep("locked", true), keep("all", false)], [false, false, true, true]);
  assert.deepEqual([keep("all", false, false), keep("none", false, true)], [false, true]);
});

test("the weekly review is announced once, on Sunday evening where the person is, unless it's off", async (t) => {
  const { store, set } = clockStore(t, "2026-12-06T17:59:00Z");
  const push = new FakePush();
  const notifier = new Notifier(store, push);
  store.subscribe(store.me, subscription("phone"));
  store.setTimeZone(store.me, "Europe/London");
  await notifier.review();
  assert.equal(push.sent.length, 0);
  set("2026-12-06T18:00:20Z");
  await notifier.review();
  await notifier.review();
  assert.deepEqual(push.sent.map((s) => s.message.tag), ["review"]);
  store.saveSettings(store.me, { ...store.settings(store.me), weeklyReview: false });
  set("2026-12-13T18:00:20Z");
  await notifier.review();
  assert.equal(push.sent.length, 1);
});
