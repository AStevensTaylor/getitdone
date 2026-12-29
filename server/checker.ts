// Works through the photos waiting for a check, one at a time. A photo waits as long as the model is unavailable, so
// the app stays usable while the machine running it is off.

import type { Notifier } from "./notify.ts";
import { isPhotoProof, type Photo, type Store, type Task } from "./store.ts";
import { NoAnswer, VisionUnavailable, type Verdict, type Vision } from "./vision.ts";

/** Missed ones too: a photo taken in time can arrive late, from a device that was offline. */
const isLive = (task: Task) => task.status === "open" || task.status === "missed";

/** A person who has waited this long for a result has probably put their phone away. */
const LONG_WAIT = 45_000;

export class Checker {
  #notifier: Notifier;
  #store: Store;
  #vision: Vision;
  #running: Promise<void> | null = null;
  #again = false;
  /** Why photos are waiting, when the model was unavailable last time. */
  problem: string | null = null;

  constructor(store: Store, vision: Vision, notifier: Notifier) {
    this.#notifier = notifier;
    this.#store = store;
    this.#vision = vision;
  }

  /** Check everything that's waiting. Safe to call at any time: only one run is ever going. */
  run(): Promise<void> {
    if (this.#running) {
      this.#again = true;
      return this.#running;
    }
    this.#running = this.#work()
      .catch((e: unknown) => console.error("Photo check failed:", e))
      .finally(() => (this.#running = null));
    return this.#running;
  }

  async #work(): Promise<void> {
    do {
      this.#again = false;
      for (const photo of this.#store.waitingPhotos()) {
        try {
          await this.#check(photo);
          this.problem = null;
        } catch (e) {
          if (!(e instanceof VisionUnavailable)) throw e;
          this.problem = e.message;
          return;
        }
      }
    } while (this.#again);
  }

  async #check(photo: Photo): Promise<void> {
    const task = this.#store.get(photo.taskId);
    const own = this.#store.photo(photo.id);
    if (!task || !own || !isLive(task)) return;
    const step = task.steps.find((s) => s.id === photo.stepId);
    if (photo.kind === "step" && !step) return;

    let verdict: Verdict;
    try {
      if (photo.kind === "before") verdict = await this.#vision.checkBefore(task, own);
      else if (step) verdict = await this.#vision.checkStep(task, step.title, own, this.#before(task));
      else verdict = await this.#vision.checkAfter(task, own, this.#before(task));
    } catch (e) {
      if (!(e instanceof NoAnswer)) throw e;
      verdict = { pass: false, reason: `${e.message} Check it again, or take another.`, missing: [] };
    }

    // Judging takes a while. If the task changed meanwhile, this verdict answers the wrong question.
    const now = this.#store.get(task.id);
    if (!now || !isLive(now) || !this.#store.hasPhoto(photo.id)) return;
    if (now.title !== task.title || now.notes !== task.notes || now.standard !== task.standard || now.proof !== task.proof) {
      this.#again = true;
      return;
    }
    // A step whose proof changed has a new id
    if (step && !now.steps.some((s) => s.id === step.id && s.needsPhoto)) return;
    this.#store.addCheck(photo.id, { verdict: verdict.pass ? "pass" : "fail", reason: verdict.reason, missing: verdict.missing });
    if (step && verdict.pass) this.#store.tickStep(task.id, step.id, true);
    this.settle(task.id);
    if (Date.now() - Date.parse(photo.createdAt) > LONG_WAIT) void this.#notifier.checked(now, verdict.pass, verdict.reason);
  }

  /** Finish a task once its finished photo and every step that needs one have passed, in whichever order. */
  settle(id: string): void {
    const task = this.#store.get(id);
    if (!task || !isLive(task) || !isPhotoProof(task.proof)) return;
    const { after, steps } = this.#store.view(task);
    if (after?.check?.verdict !== "pass" || steps.some((s) => s.needsPhoto && !s.done)) return;
    // Done when the last photo was taken, however long it waited
    const at = Math.max(...[after, ...steps.map((s) => s.photo)].map((p) => (p ? Date.parse(p.createdAt) : 0)));
    if (this.#store.finish(id, "done", at)) void this.#notifier.done(task);
  }

  /** The photo to compare with. A before photo that was rejected would only confuse the comparison. */
  #before(task: Task) {
    const { before } = this.#store.view(task);
    if (task.proof !== "before_after" || !before || before.check?.verdict === "fail") return null;
    return this.#store.photo(before.id);
  }
}
