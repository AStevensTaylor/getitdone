import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { Store, type TaskInput } from "../server/store.ts";
import type { Image, Job, Verdict, Vision } from "../server/vision.ts";

export const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

export const input = (over: Partial<TaskInput> = {}): TaskInput => ({
  title: "Clean the kitchen", notes: "", due: null, proof: "none", standard: "", repeat: null, timeZone: "Europe/London", ...over,
});

export function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "getitdone-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A store on a clock the test moves. */
export function clockStore(t: TestContext, start: string) {
  const clock = { now: Date.parse(start) };
  const store = new Store(tempDir(t), () => clock.now);
  t.after(() => store.close());
  return { store, set: (iso: string) => (clock.now = Date.parse(iso)) };
}

/** Stands in for the model: tests decide each answer. */
export class FakeVision implements Vision {
  calls: Array<{ kind: string; job: Job; hasBefore: boolean }> = [];
  answer: () => Verdict | Promise<Verdict> = () => ({ pass: true, reason: "Looks right.", missing: [] });

  async checkBefore(job: Job, _before: Image) {
    this.calls.push({ kind: "before", job, hasBefore: false });
    return this.answer();
  }
  async checkAfter(job: Job, _after: Image, before: Image | null) {
    this.calls.push({ kind: "after", job, hasBefore: before !== null });
    return this.answer();
  }
  async breakDown(job: Job, now: Image | null, done: string[]) {
    this.calls.push({ kind: `steps after [${done}]`, job, hasBefore: now !== null });
    return [{ title: "Stack the plates", needsPhoto: false }, { title: "Wipe the hob", needsPhoto: true }];
  }
  async checkStep(job: Job, step: string, _photo: Image, before: Image | null) {
    this.calls.push({ kind: `step: ${step}`, job, hasBefore: before !== null });
    return this.answer();
  }
  async suggest() {
    return { proof: "before_after" as const, standard: "The sink is empty" };
  }
}
