// Tasks, photos and check results, in one SQLite file with the photos beside it.

import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { graceMs, nextDue, type Repeat } from "./schedule.ts";

export const PROOFS = ["none", "photo", "before_after"] as const;
export type Proof = (typeof PROOFS)[number];
export type Status = "open" | "done" | "missed" | "skipped";
/** "step": proof of one step, named by the photo's stepId. */
export type PhotoKind = "before" | "after" | "step";
export type MediaType = "image/jpeg" | "image/png" | "image/webp";

/** The fields a person fills in. */
export interface TaskInput {
  title: string;
  notes: string;
  due: string | null;
  proof: Proof;
  standard: string;
  repeat: Repeat | null;
  timeZone: string;
  /** Left out: keep the ones the task has. */
  steps?: StepInput[];
}

export interface StepInput {
  /** The step this changes. Left out: a new step. */
  id?: string | undefined;
  title: string;
  /** It's ticked by a photo that passes, not by hand. */
  needsPhoto: boolean;
}

export interface Step {
  id: string;
  title: string;
  needsPhoto: boolean;
  done: boolean;
  /** Worked out from a photo, so it belongs to this time only: the next run of a repeating task doesn't get it. */
  fromPhoto: boolean;
}

export interface Task extends Omit<TaskInput, "timeZone" | "steps"> {
  id: string;
  steps: Step[];
  seriesId: string | null;
  /** A repeating task can't be done before this: the due time of the one before it. */
  opensAt: string | null;
  status: Status;
  createdAt: string;
  closedAt: string | null;
}

export interface Photo {
  id: string;
  taskId: string;
  stepId: string | null;
  kind: PhotoKind;
  mediaType: MediaType;
  createdAt: string;
}

export interface Check {
  verdict: "pass" | "fail";
  reason: string;
  missing: string[];
  createdAt: string;
}

/** A photo with its latest result. No result yet: it's waiting to be checked. */
export type CheckedPhoto = Photo & { check: Check | null };

export interface TaskView extends Omit<Task, "steps"> {
  steps: Array<Step & { photo: CheckedPhoto | null }>;
  before: CheckedPhoto | null;
  after: CheckedPhoto | null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS series (
  id TEXT PRIMARY KEY, repeat TEXT NOT NULL, start TEXT NOT NULL, timeZone TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY, seriesId TEXT REFERENCES series(id) ON DELETE SET NULL,
  title TEXT NOT NULL, notes TEXT NOT NULL, due TEXT, opensAt TEXT, proof TEXT NOT NULL, standard TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open', createdAt TEXT NOT NULL, closedAt TEXT, steps TEXT NOT NULL DEFAULT '[]'
) STRICT;
CREATE INDEX IF NOT EXISTS tasks_status ON tasks(status, closedAt);
-- At most one open occurrence of a repeating task
CREATE UNIQUE INDEX IF NOT EXISTS tasks_one_open ON tasks(seriesId) WHERE status = 'open';
CREATE TABLE IF NOT EXISTS photos (
  id TEXT PRIMARY KEY, taskId TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, mediaType TEXT NOT NULL, createdAt TEXT NOT NULL, stepId TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS photos_task ON photos(taskId, kind);
CREATE TABLE IF NOT EXISTS checks (
  id INTEGER PRIMARY KEY, photoId TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  verdict TEXT NOT NULL, reason TEXT NOT NULL, missing TEXT NOT NULL, createdAt TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS checks_photo ON checks(photoId);
`;

const SELECT_TASK = "SELECT t.*, s.repeat FROM tasks t LEFT JOIN series s ON s.id = t.seriesId";

const asTask = (row: unknown): Task => {
  const r = row as Omit<Task, "steps"> & { steps: string };
  return { ...r, steps: JSON.parse(r.steps) as Step[] };
};
const newStep = ({ title, needsPhoto }: StepInput, fromPhoto = false): Step => ({ id: randomUUID(), title, needsPhoto, done: false, fromPhoto });

/** The steps after an edit. One that now asks for different proof starts again, as its old photo doesn't answer it. */
function editSteps(old: Step[], edited: StepInput[]): Step[] {
  return edited.map((e) => {
    const was = old.find((s) => s.id === e.id);
    if (!was) return newStep(e);
    if (e.needsPhoto && (!was.needsPhoto || was.title !== e.title)) return newStep(e, was.fromPhoto);
    return { ...was, title: e.title, needsPhoto: e.needsPhoto };
  });
}

export class Store {
  #db: DatabaseSync;
  #photoDir: string;
  #now: () => number;

  constructor(dir: string, now: () => number = Date.now) {
    this.#photoDir = join(dir, "photos");
    mkdirSync(this.#photoDir, { recursive: true, mode: 0o700 });
    this.#db = new DatabaseSync(join(dir, "getitdone.db"));
    this.#db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.#db.exec(SCHEMA);
    // Databases from before tasks had steps
    this.#addColumn("tasks", "steps", "TEXT NOT NULL DEFAULT '[]'");
    this.#addColumn("photos", "stepId", "TEXT");
    this.#now = now;
  }

  #addColumn(table: string, name: string, type: string): void {
    if (this.#db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name = ?").get(table, name)) return;
    this.#db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  }

  close(): void {
    this.#db.close();
  }

  #iso(): string {
    return new Date(this.#now()).toISOString();
  }

  #tx<T>(fn: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.#db.exec("COMMIT");
      return out;
    } catch (e) {
      this.#db.exec("ROLLBACK");
      throw e;
    }
  }

  get(id: string): Task | null {
    const row = this.#db.prepare(`${SELECT_TASK} WHERE t.id = ?`).get(id);
    return row ? asTask(row) : null;
  }

  view(task: Task): TaskView {
    const latest = (kind: PhotoKind, stepId: string | null = null) => {
      const photo = this.#latestPhoto(task.id, kind, stepId);
      return photo && { ...photo, check: this.#latestCheck(photo.id) };
    };
    const steps = task.steps.map((s) => ({ ...s, photo: s.needsPhoto ? latest("step", s.id) : null }));
    return { ...task, steps, before: latest("before"), after: latest("after") };
  }

  open(): TaskView[] {
    const rows = this.#db.prepare(`${SELECT_TASK} WHERE t.status = 'open' ORDER BY t.due IS NULL, t.due, t.createdAt`).all();
    return rows.map((r) => this.view(asTask(r)));
  }

  closed(limit: number): TaskView[] {
    const rows = this.#db.prepare(`${SELECT_TASK} WHERE t.status <> 'open' ORDER BY t.closedAt DESC LIMIT ?`).all(limit);
    return rows.map((r) => this.view(asTask(r)));
  }

  add(input: TaskInput): Task {
    return this.#tx(() => {
      const seriesId = input.repeat && input.due ? this.#addSeries(input.repeat, input.due, input.timeZone) : null;
      return this.#insert({ ...input, seriesId, opensAt: null, steps: editSteps([], input.steps ?? []) });
    });
  }

  #addSeries(repeat: Repeat, start: string, timeZone: string): string {
    const id = randomUUID();
    this.#db.prepare("INSERT INTO series (id, repeat, start, timeZone) VALUES (?, ?, ?, ?)").run(id, repeat, start, timeZone);
    return id;
  }

  #insert(t: Pick<Task, "title" | "notes" | "due" | "proof" | "standard" | "seriesId" | "opensAt" | "steps">): Task {
    const id = randomUUID();
    this.#db
      .prepare("INSERT INTO tasks (id, seriesId, title, notes, due, opensAt, proof, standard, createdAt, steps) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, t.seriesId, t.title, t.notes, t.due, t.opensAt, t.proof, t.standard, this.#iso(), JSON.stringify(t.steps));
    return this.get(id)!;
  }

  /** Change an open task. For a repeating one this also changes every later occurrence, which copies it. */
  edit(id: string, input: TaskInput): Task | null {
    return this.#tx(() => {
      const task = this.get(id);
      if (!task || task.status !== "open") return null;
      let { seriesId, opensAt } = task;
      if (task.repeat !== input.repeat || (input.repeat && task.due !== input.due)) {
        // A new rhythm starts from the new due time
        if (seriesId) this.#db.prepare("DELETE FROM series WHERE id = ?").run(seriesId);
        seriesId = input.repeat && input.due ? this.#addSeries(input.repeat, input.due, input.timeZone) : null;
        opensAt = null;
      }
      this.#db
        .prepare("UPDATE tasks SET seriesId = ?, title = ?, notes = ?, due = ?, opensAt = ?, proof = ?, standard = ?, steps = ? WHERE id = ?")
        .run(seriesId, input.title, input.notes, input.due, opensAt, input.proof, input.standard, JSON.stringify(input.steps ? editSteps(task.steps, input.steps) : task.steps), id);
      return this.get(id);
    });
  }

  #saveSteps(id: string, steps: Step[]): void {
    this.#db.prepare("UPDATE tasks SET steps = ? WHERE id = ?").run(JSON.stringify(steps), id);
  }

  /** Tick or untick a step of an open task. */
  tickStep(id: string, stepId: string, done: boolean): boolean {
    return this.#tx(() => {
      const task = this.get(id);
      if (task?.status !== "open" || !task.steps.some((s) => s.id === stepId)) return false;
      this.#saveSteps(id, task.steps.map((s) => (s.id === stepId ? { ...s, done } : s)));
      return true;
    });
  }

  /** Replace the steps still to do with new ones. Ticked steps stay. */
  planSteps(id: string, steps: StepInput[], fromPhoto: boolean): boolean {
    return this.#tx(() => {
      const task = this.get(id);
      if (task?.status !== "open") return false;
      this.#saveSteps(id, [...task.steps.filter((s) => s.done), ...steps.map((s) => newStep(s, fromPhoto))]);
      return true;
    });
  }

  /** Close an open task, and add the next occurrence if it repeats. False if it was closed already. */
  finish(id: string, status: Exclude<Status, "open">, at = this.#now()): boolean {
    return this.#tx(() => {
      const closed = this.#db.prepare("UPDATE tasks SET status = ?, closedAt = ? WHERE id = ? AND status = 'open'").run(status, new Date(at).toISOString(), id);
      if (!closed.changes) return false;
      const task = this.get(id)!;
      if (task.seriesId && task.due) {
        const s = this.#db.prepare("SELECT start, timeZone, repeat FROM series WHERE id = ?").get(task.seriesId) as { start: string; timeZone: string; repeat: Repeat };
        // The next one that can still be done: runs that went by meanwhile are not piled up
        const due = nextDue(s.start, s.timeZone, s.repeat, Math.max(Date.parse(task.due), at, this.#now() - graceMs(s.repeat)));
        this.#insert({ ...task, due, opensAt: task.due, steps: task.steps.filter((s) => !s.fromPhoto).map((s) => newStep(s)) });
      }
      return true;
    });
  }

  /**
   * Close repeating tasks whose time has run out, except those with a photo still waiting to be judged. One-off tasks
   * stay open, overdue, until they're dealt with.
   */
  sweep(): void {
    const rows = this.#db.prepare(`${SELECT_TASK} WHERE t.status = 'open' AND t.seriesId IS NOT NULL AND t.due < ?`).all(this.#iso()) as unknown as Task[];
    const waiting = new Set(this.waitingPhotos().filter((p) => p.kind !== "before").map((p) => p.taskId));
    for (const t of rows) {
      if (!waiting.has(t.id) && this.#now() > Date.parse(t.due!) + graceMs(t.repeat!)) this.finish(t.id, "missed");
    }
  }

  /** Delete a task and its photos. Deleting the open occurrence of a repeating task ends the repeats. */
  remove(id: string): boolean {
    const photos = this.#db.prepare("SELECT id FROM photos WHERE taskId = ?").all(id) as Array<{ id: string }>;
    const removed = this.#tx(() => {
      const task = this.get(id);
      if (!task) return false;
      this.#db.prepare("DELETE FROM tasks WHERE id = ?").run(id);
      if (task.status === "open" && task.seriesId) this.#db.prepare("DELETE FROM series WHERE id = ?").run(task.seriesId);
      return true;
    });
    if (removed) for (const p of photos) rmSync(this.#path(p.id), { force: true });
    return removed;
  }

  #path(photoId: string): string {
    return join(this.#photoDir, photoId);
  }

  addPhoto(taskId: string, kind: PhotoKind, mediaType: MediaType, bytes: Uint8Array, stepId: string | null = null): Photo {
    const photo: Photo = { id: randomUUID(), taskId, stepId, kind, mediaType, createdAt: this.#iso() };
    writeFileSync(this.#path(photo.id), bytes, { mode: 0o600 });
    this.#db.prepare("INSERT INTO photos (id, taskId, stepId, kind, mediaType, createdAt) VALUES (?, ?, ?, ?, ?, ?)").run(photo.id, taskId, stepId, kind, mediaType, photo.createdAt);
    return photo;
  }

  hasPhoto(id: string): boolean {
    return this.#db.prepare("SELECT 1 FROM photos WHERE id = ?").get(id) !== undefined;
  }

  /** Photos to check, oldest first: the latest of each kind that an open task needs and that has no result. */
  waitingPhotos(): Photo[] {
    const rows = this.#db
      .prepare(
        `SELECT p.* FROM photos p JOIN tasks t ON t.id = p.taskId
         WHERE t.status = 'open' AND CASE p.kind
             WHEN 'before' THEN t.proof = 'before_after'
             WHEN 'after' THEN t.proof <> 'none'
             ELSE EXISTS (SELECT 1 FROM json_each(t.steps) s WHERE s.value ->> 'id' = p.stepId AND s.value ->> 'needsPhoto' AND NOT s.value ->> 'done')
           END
           AND p.rowid = (SELECT MAX(q.rowid) FROM photos q WHERE q.taskId = p.taskId AND q.kind = p.kind AND q.stepId IS p.stepId)
           AND NOT EXISTS (SELECT 1 FROM checks c WHERE c.photoId = p.id)
         ORDER BY p.rowid`,
      )
      .all();
    return rows as unknown as Photo[];
  }

  /** Forget a photo's result, so it is checked again. */
  clearChecks(photoId: string): void {
    this.#db.prepare("DELETE FROM checks WHERE photoId = ?").run(photoId);
  }

  photo(id: string): (Photo & { bytes: Buffer }) | null {
    const row = this.#db.prepare("SELECT * FROM photos WHERE id = ?").get(id) as unknown as Photo | undefined;
    return row ? { ...row, bytes: readFileSync(this.#path(row.id)) } : null;
  }

  #latestPhoto(taskId: string, kind: PhotoKind, stepId: string | null): Photo | null {
    return (this.#db.prepare("SELECT * FROM photos WHERE taskId = ? AND kind = ? AND stepId IS ? ORDER BY rowid DESC LIMIT 1").get(taskId, kind, stepId) as unknown as Photo | undefined) ?? null;
  }

  addCheck(photoId: string, check: Omit<Check, "createdAt">): void {
    this.#db.prepare("INSERT INTO checks (photoId, verdict, reason, missing, createdAt) VALUES (?, ?, ?, ?, ?)").run(photoId, check.verdict, check.reason, JSON.stringify(check.missing), this.#iso());
  }

  #latestCheck(photoId: string): Check | null {
    const row = this.#db.prepare("SELECT verdict, reason, missing, createdAt FROM checks WHERE photoId = ? ORDER BY id DESC LIMIT 1").get(photoId) as unknown as (Omit<Check, "missing"> & { missing: string }) | undefined;
    return row ? { ...row, missing: JSON.parse(row.missing) as string[] } : null;
  }
}
