import assert from "node:assert/strict";
import { test } from "node:test";
import { Checker } from "../server/checker.ts";
import { NoAnswer, VisionUnavailable } from "../server/vision.ts";
import { clockStore, FakeVision, input, JPEG } from "./helpers.ts";

const setup = (t: Parameters<typeof clockStore>[0]) => {
  const { store, set } = clockStore(t, "2026-12-01T10:00:00Z");
  const vision = new FakeVision();
  const checker = new Checker(store, vision);
  const task = store.add(input({ proof: "before_after", standard: "Spotless" }));
  const send = (kind: "before" | "after") => store.addPhoto(task.id, kind, "image/jpeg", JPEG);
  return { store, set, vision, checker, task, send };
};

test("before, then after: the after photo is compared with the before and closes the task", async (t) => {
  const { store, vision, checker, task, send } = setup(t);
  send("before");
  await checker.run();
  assert.equal(store.get(task.id)!.status, "open");
  send("after");
  await checker.run();
  assert.equal(store.get(task.id)!.status, "done");
  assert.deepEqual(vision.calls.map((c) => [c.kind, c.hasBefore]), [["before", false], ["after", true]]);
});

test("a failed check keeps the task open and says what's missing", async (t) => {
  const { store, vision, checker, task, send } = setup(t);
  send("before");
  await checker.run();
  vision.answer = () => ({ pass: false, reason: "Pans in the sink.", missing: ["Wash the pans"] });
  send("after");
  await checker.run();
  const view = store.view(store.get(task.id)!);
  assert.equal(view.status, "open");
  assert.deepEqual(view.after!.check!.missing, ["Wash the pans"]);
});

test("photos wait while the model is off, and are judged when it's back", async (t) => {
  const { store, set, vision, checker, task, send } = setup(t);
  vision.answer = () => { throw new VisionUnavailable("The vision model isn't running."); };
  send("before");
  send("after");
  await checker.run();
  assert.equal(checker.problem, "The vision model isn't running.");
  assert.equal(store.waitingPhotos().length, 2);
  set("2026-12-02T09:00:00Z");
  vision.answer = () => ({ pass: true, reason: "Clean.", missing: [] });
  await checker.run();
  assert.equal(checker.problem, null);
  assert.equal(store.get(task.id)!.status, "done");
  assert.equal(store.get(task.id)!.closedAt, "2026-12-01T10:00:00.000Z");
});

test("a rejected before photo isn't used for the comparison", async (t) => {
  const { vision, checker, send } = setup(t);
  vision.answer = () => ({ pass: false, reason: "Too dark.", missing: [] });
  send("before");
  send("after");
  await checker.run();
  assert.deepEqual(vision.calls.map((c) => c.hasBefore), [false, false]);
});

test("a photo the model can't answer on fails, and doesn't hold up the rest", async (t) => {
  const { store, vision, checker, task, send } = setup(t);
  vision.answer = () => { throw new NoAnswer("No idea."); };
  send("before");
  await checker.run();
  assert.equal(store.waitingPhotos().length, 0);
  assert.equal(store.view(store.get(task.id)!).before!.check!.verdict, "fail");
});

test("a verdict on a standard that changed meanwhile is thrown away", async (t) => {
  const { store, vision, checker, task, send } = setup(t);
  send("before");
  await checker.run();
  send("after");
  let first = true;
  vision.answer = () => {
    if (!first) return { pass: false, reason: "Not to the new standard.", missing: [] };
    first = false;
    store.edit(task.id, input({ proof: "before_after", standard: "Spotless, floor too" }));
    return { pass: true, reason: "Clean.", missing: [] };
  };
  await checker.run();
  assert.equal(store.get(task.id)!.status, "open");
  assert.equal(vision.calls.at(-1)!.job.standard, "Spotless, floor too");
});

test("a task deleted during its check is fine", async (t) => {
  const { store, vision, checker, task, send } = setup(t);
  send("before");
  vision.answer = () => { store.remove(task.id); return { pass: true, reason: "", missing: [] }; };
  await checker.run();
  assert.equal(store.get(task.id), null);
});
