import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { Busy } from "../server/busy.ts";
import { Checker } from "../server/checker.ts";
import { Notifier, type Message, type Push } from "../server/notify.ts";
import { Store, type Subscription, type TaskInput } from "../server/store.ts";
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

/** A store with one person, who everything is for unless a test says otherwise. */
export class OneUserStore extends Store {
  me = this.signIn("alice@example.com", "Alice").id;
  override add(task: TaskInput, creatorId = this.me) {
    return super.add(task, creatorId);
  }
  override open(userId = this.me) {
    return super.open(userId);
  }
}

/** A store on a clock the test moves. */
export function clockStore(t: TestContext, start: string) {
  const clock = { now: Date.parse(start) };
  const store = new OneUserStore(tempDir(t), () => clock.now);
  t.after(() => store.close());
  return { store, set: (iso: string) => (clock.now = Date.parse(iso)) };
}

/** Stands in for the model: tests decide each answer. */
export class FakeVision implements Vision {
  calls: Array<{ kind: string; job: Job; hasBefore: boolean }> = [];
  busy: Busy = [];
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
  async plan(description: string, _timeZone: string, _taste: unknown, _places: unknown = [], photo: Image | null = null, busy: Busy = []) {
    this.busy = busy;
    this.calls.push({ kind: `plan ${description}`, job: { title: "", notes: "", standard: "" }, hasBefore: photo !== null });
    return { title: description, notes: "", due: null, startTime: null, startDays: 0, repeat: null, proof: "photo" as const, standard: "It's done", steps: [{ title: "Start", needsPhoto: true }], placeId: null, size: "medium" as const };
  }
  /** Which task it picks, by its number in the question. */
  now: () => string | Promise<string> = () => "1";
  async chooseNow() {
    return { ref: await this.now(), why: "It suits you.", first: "Stand up" };
  }
  async suggest() {
    return { proof: "before_after" as const, standard: "The sink is empty" };
  }
}

export class FakePush implements Push {
  publicKey = "key";
  sent: Array<{ endpoint: string; message: Message }> = [];
  gone = new Set<string>();
  async send(to: Subscription, message: Message) {
    this.sent.push({ endpoint: to.endpoint, message });
    return !this.gone.has(to.endpoint);
  }
}
export const subscription = (name: string): Subscription => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${name}`, keys: { p256dh: "p", auth: "a" } });
export const newChecker = (store: Store, vision: Vision) => new Checker(store, vision, new Notifier(store, new FakePush()));
