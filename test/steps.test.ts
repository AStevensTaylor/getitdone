import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Store } from "../server/store.ts";
import { Checker } from "../server/checker.ts";
import { clockStore, FakeVision, input, JPEG, tempDir } from "./helpers.ts";

const plain = (...names: string[]) => names.map((title) => ({ title, needsPhoto: false }));
const titles = (s: Array<{ title: string }>) => s.map((x) => x.title);

test("editing the steps keeps the ticks of those that stay", (t) => {
  const { store } = clockStore(t, "2026-12-01T10:00:00Z");
  const task = store.add(input({ steps: plain("A", "B") }));
  store.tickStep(task.id, task.steps[1]!.id, true);
  assert.deepEqual(store.edit(task.id, input({ steps: [{ ...task.steps[1]!, title: "B2" }, ...plain("C")] }))!.steps.map((s) => [s.title, s.done]), [["B2", true], ["C", false]]);
  assert.deepEqual(titles(store.edit(task.id, input())!.steps), ["B2", "C"]);
});

test("new steps replace the ones still to do, and keep the ticked ones", (t) => {
  const { store } = clockStore(t, "2026-12-01T10:00:00Z");
  const task = store.add(input({ steps: plain("A", "B") }));
  store.tickStep(task.id, task.steps[0]!.id, true);
  store.planSteps(task.id, plain("C", "D"), true);
  assert.deepEqual(titles(store.get(task.id)!.steps), ["A", "C", "D"]);
});

test("the next run gets the general steps, unticked, but not those from a photo", (t) => {
  const { store } = clockStore(t, "2026-12-01T10:00:00Z");
  const task = store.add(input({ steps: plain("A"), due: "2026-12-01T18:00:00.000Z", repeat: "daily" }));
  store.tickStep(task.id, task.steps[0]!.id, true);
  store.planSteps(task.id, plain("Move the red mug"), true);
  store.finish(task.id, "done");
  assert.deepEqual(store.open()[0]!.steps.map((s) => [s.title, s.done]), [["A", false]]);
  assert.equal(store.tickStep(task.id, task.steps[0]!.id, false), false);
});

test("a database from before steps still opens", (t) => {
  const dir = tempDir(t);
  const first = new Store(dir);
  const { id } = first.add(input());
  first.close();
  const db = new DatabaseSync(`${dir}/getitdone.db`);
  db.exec("ALTER TABLE tasks DROP COLUMN steps");
  db.exec("ALTER TABLE photos DROP COLUMN stepId");
  db.close();
  const store = new Store(dir);
  t.after(() => store.close());
  assert.deepEqual(store.get(id)!.steps, []);
});

test("a step's photo ticks it when it passes, and the task stays open", async (t) => {
  const { store } = clockStore(t, "2026-12-01T10:00:00Z");
  const vision = new FakeVision();
  const checker = new Checker(store, vision);
  const task = store.add(input({ steps: [{ title: "A", needsPhoto: true }, { title: "B", needsPhoto: true }] }));
  const [a, b] = task.steps;
  vision.answer = () => ({ pass: false, reason: "No.", missing: [] });
  store.addPhoto(task.id, "step", "image/jpeg", JPEG, a!.id);
  await checker.run();
  assert.equal(store.get(task.id)!.steps[0]!.done, false);
  vision.answer = () => ({ pass: true, reason: "Yes.", missing: [] });
  store.addPhoto(task.id, "step", "image/jpeg", JPEG, a!.id);
  store.addPhoto(task.id, "step", "image/jpeg", JPEG, b!.id);
  assert.equal(store.waitingPhotos().length, 2);
  await checker.run();
  assert.deepEqual(store.get(task.id)!.steps.map((s) => s.done), [true, true]);
  assert.equal(store.get(task.id)!.status, "open");
  assert.deepEqual(vision.calls.map((c) => c.kind), ["step: A", "step: A", "step: B"]);
});

test("a proved step that's reworded has to be proved again", (t) => {
  const { store } = clockStore(t, "2026-12-01T10:00:00Z");
  const task = store.add(input({ steps: [{ title: "A", needsPhoto: true }] }));
  store.tickStep(task.id, task.steps[0]!.id, true);
  const same = store.edit(task.id, input({ title: "New", steps: task.steps }))!;
  assert.equal(same.steps[0]!.done, true);
  const reworded = store.edit(task.id, input({ steps: [{ ...task.steps[0]!, title: "A, spotless" }] }))!;
  assert.equal(reworded.steps[0]!.done, false);
});

test("a step's photo is dropped if the step is removed while it's being checked", async (t) => {
  const { store } = clockStore(t, "2026-12-01T10:00:00Z");
  const vision = new FakeVision();
  const task = store.add(input({ steps: [{ title: "A", needsPhoto: true }] }));
  store.addPhoto(task.id, "step", "image/jpeg", JPEG, task.steps[0]!.id);
  vision.answer = () => { store.edit(task.id, input({ steps: [] })); return { pass: true, reason: "", missing: [] }; };
  await new Checker(store, vision).run();
  assert.equal(store.waitingPhotos().length, 0);
  assert.equal(store.get(task.id)!.status, "open");
});
