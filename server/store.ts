// People, tasks, photos and check results, in one SQLite file with the photos beside it.

import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_LOGIN, Agents, AGENTS_SCHEMA, type Agent } from "./agents.ts";
import type { DeviceKey } from "./attestation.ts";
import { NO_EXTRAS, withExtras, type ExtraInput, type Extras, type Tag } from "./extras.ts";
import { hourIn, nagDue, nagTimes } from "./nag.ts";
import type { CheckIn, Place } from "./place.ts";
import { daysAgo, review, reviewDay, type Ended, type PutOff, type Reason, type Review } from "./review.ts";
import type { Signature, Source } from "./signature.ts";
import { Partners, PARTNERS_SCHEMA } from "./partners.ts";
import { nextTurn } from "./people.ts";
import { dueBetween, graceMs, isTimeZone, nextDue, opensAt, type Repeat } from "./schedule.ts";
import { pointsFor, summarise, type Result, type Size, type Stats } from "./stats.ts";
import { Settings, type TaskRules } from "./settings.ts";
import { Shop, SHOP_SCHEMA, type Purchase } from "./shop.ts";

/** The proofs that need the model or nothing. */
export const PHOTO_PROOFS = ["none", "photo", "before_after"] as const;
/** "place": being there. "tag": tapping an NFC tag. "health": what Health Connect recorded. "timer": staying on it. */
export const PROOFS = [...PHOTO_PROOFS, "place", "tag", "health", "timer"] as const;
export type Proof = (typeof PROOFS)[number];
export const isPhotoProof = (p: Proof) => p === "photo" || p === "before_after";
export type Status = "open" | "done" | "missed" | "skipped";
/** "step": proof of one step, named by the photo's stepId. */
export type PhotoKind = "before" | "after" | "step";
export type MediaType = "image/jpeg" | "image/png" | "image/webp";

/** The one user of a server without sign-in. */
export const LOCAL_LOGIN = "local";

export interface User {
  id: string;
  login: string;
  name: string;
}

/** A device that wants notifications, as its browser describes it. */
export interface Subscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** The fields a person fills in. */
export interface TaskInput extends ExtraInput {
  id?: string | undefined;
  title: string;
  notes: string;
  due: string | null;
  proof: Proof;
  standard: string;
  repeat: Repeat | null;
  /** Left out: small, or what it was. */
  size?: Size | undefined;
  timeZone: string;
  /** Where to be, for a task proved that way. */
  place?: Place | null | undefined;
  /** What to tap, for a task proved that way. */
  tag?: Tag | null | undefined;
  /** Who is to do it. Left out: the person adding it, or whoever has it now. */
  ownerId?: string | undefined;
  /** Left out: keep the ones the task has. */
  steps?: StepInput[];
}

export interface StepInput {
  /** The step this changes, or the id for a new one. */
  id?: string | undefined;
  title: string;
  /** It's ticked by a photo that passes, not by hand. */
  needsPhoto: boolean;
  /** For a new step: see Step. */
  fromPhoto?: boolean;
}

export interface Step {
  id: string;
  title: string;
  needsPhoto: boolean;
  done: boolean;
  /** Worked out from a photo, so it belongs to this time only: the next run of a repeating task doesn't get it. */
  fromPhoto: boolean;
}

export interface Task extends Omit<TaskInput, "id" | "timeZone" | "steps" | "ownerId" | "place" | "size" | keyof Extras>, TaskRules, Extras {
  id: string;
  size: Size;
  place: Place | null;
  checkIn: CheckIn | null;
  /** When it was due before it was put off. */
  firstDue: string | null;
  /** How many times it was put off. */
  snoozed: number;
  /** Who does it. */
  ownerId: string;
  /** Who added it, and so decides what it asks for. */
  creatorId: string;
  steps: Step[];
  seriesId: string | null;
  /** It can't be changed, skipped or deleted. */
  locked: boolean;
  /** When a lock that's on its way out ends. */
  unlockAt: string | null;
  /** When its partner was asked to agree to unlock it, if they haven't answered. */
  unlockAsked: string | null;
  /** It can't be done before this: its start time or, for a repeating task, the due time of the one before it if that's later. */
  opensAt: string | null;
  /** When the timer was started, for proof "timer". Null: it isn't running. */
  timerAt: string | null;
  status: Status;
  createdAt: string;
  closedAt: string | null;
}

export interface Photo {
  id: string;
  taskId: string;
  stepId: string | null;
  kind: PhotoKind;
  /** Null: the device didn't sign it, so there's no telling. */
  source: Source | null;
  /** Signed by a key that's known to be held in a phone's hardware by our app. */
  verified: boolean;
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
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, login TEXT NOT NULL UNIQUE, name TEXT NOT NULL, settings TEXT NOT NULL DEFAULT '{}'
) STRICT;
-- Changes already made, so that one sent twice only counts once
CREATE TABLE IF NOT EXISTS ops (
  id TEXT NOT NULL, userId TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (id, userId)
) STRICT;
-- How each task ended, for points and streaks. Outlives the task, so it doesn't say what it was
CREATE TABLE IF NOT EXISTS results (
  taskId TEXT PRIMARY KEY, userId TEXT NOT NULL, seriesId TEXT, status TEXT NOT NULL, points INTEGER NOT NULL,
  due TEXT, closedAt TEXT NOT NULL, snoozed INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS results_user ON results(userId, closedAt);
-- Signing keys held in phones' secure hardware (see attestation.ts)
CREATE TABLE IF NOT EXISTS devices (
  point TEXT PRIMARY KEY, userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, level TEXT NOT NULL, addedAt TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS places (
  id TEXT PRIMARY KEY, userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, lat REAL NOT NULL, lon REAL NOT NULL
) STRICT;
-- NFC tags. The id is a hash of the tag's own number
CREATE TABLE IF NOT EXISTS tags (
  id TEXT NOT NULL, userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, PRIMARY KEY (id, userId)
) STRICT;
-- What people were told about each other, for apps that ask instead of being sent it
CREATE TABLE IF NOT EXISTS news (
  id INTEGER PRIMARY KEY AUTOINCREMENT, userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, at TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS subscriptions (
  endpoint TEXT PRIMARY KEY, userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, p256dh TEXT NOT NULL, auth TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS series (
  id TEXT PRIMARY KEY, repeat TEXT NOT NULL, start TEXT NOT NULL, timeZone TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY, seriesId TEXT REFERENCES series(id) ON DELETE SET NULL,
  title TEXT NOT NULL, notes TEXT NOT NULL, due TEXT, opensAt TEXT, proof TEXT NOT NULL, standard TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open', createdAt TEXT NOT NULL, closedAt TEXT, steps TEXT NOT NULL DEFAULT '[]',
  ownerId TEXT, creatorId TEXT, reminded INTEGER NOT NULL DEFAULT 0,
  locked INTEGER NOT NULL DEFAULT 0, unlockAt TEXT, unlockAsked TEXT, partnerTold TEXT, turnNews TEXT,
  place TEXT, checkIn TEXT, size TEXT NOT NULL DEFAULT 'small', snoozed INTEGER NOT NULL DEFAULT 0,
  firstDue TEXT, maxSnooze INTEGER, strictness TEXT NOT NULL DEFAULT 'normal', cameraOnly INTEGER NOT NULL DEFAULT 0,
  extras TEXT NOT NULL DEFAULT '{}', timerAt TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS tasks_status ON tasks(status, closedAt);
-- At most one open occurrence of a repeating task
CREATE UNIQUE INDEX IF NOT EXISTS tasks_one_open ON tasks(seriesId) WHERE status = 'open';
CREATE TABLE IF NOT EXISTS photos (
  id TEXT PRIMARY KEY, taskId TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, mediaType TEXT NOT NULL, createdAt TEXT NOT NULL, stepId TEXT,
  source TEXT, signature TEXT, verified INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX IF NOT EXISTS photos_task ON photos(taskId, kind);
CREATE TABLE IF NOT EXISTS checks (
  id INTEGER PRIMARY KEY, photoId TEXT NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  verdict TEXT NOT NULL, reason TEXT NOT NULL, missing TEXT NOT NULL, createdAt TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS checks_photo ON checks(photoId);
-- Each time a task was put off, and why. Like results, this outlives the task and doesn't say what it was
CREATE TABLE IF NOT EXISTS snoozes (
  id INTEGER PRIMARY KEY, taskId TEXT NOT NULL, userId TEXT NOT NULL, reason TEXT, at TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS snoozes_user ON snoozes(userId, at);
`;

const SELECT_TASK = "SELECT t.*, s.repeat FROM tasks t LEFT JOIN series s ON s.id = t.seriesId";

const asTask = (row: unknown): Task => {
  const { reminded: _, partnerTold: _p, turnNews: _t, nagged: _n, extras, ...r } = row as Omit<Task, "steps" | "locked" | "cameraOnly" | "place" | "checkIn" | keyof Extras> & { extras: string; steps: string; place: string | null; checkIn: string | null; reminded: number; partnerTold: string | null; turnNews: string | null; nagged: string | null; locked: number; cameraOnly: number };
  return { ...r, ...NO_EXTRAS, ...(JSON.parse(extras) as Partial<Extras>), locked: r.locked === 1, cameraOnly: r.cameraOnly === 1, place: r.place ? (JSON.parse(r.place) as Place) : null, checkIn: r.checkIn ? (JSON.parse(r.checkIn) as CheckIn) : null, steps: JSON.parse(r.steps) as Step[] };
};
const newStep = ({ id, title, needsPhoto }: StepInput, fromPhoto = false): Step => ({ id: id ?? randomUUID(), title, needsPhoto, done: false, fromPhoto });

/** The due time a task's start goes by. Those from before that was kept have only the first one, once put off. */
const startBase = (t: Task): string | null => t.startDue ?? (t.snoozed ? t.firstDue : t.due);

/** The steps after an edit. One that now asks for different proof starts again, as its old photo doesn't answer it. */
function editSteps(old: Step[], edited: StepInput[]): Step[] {
  return edited.map((e) => {
    const was = old.find((s) => s.id === e.id);
    if (!was) return newStep(e, e.fromPhoto);
    if (e.needsPhoto && (!was.needsPhoto || was.title !== e.title)) return newStep({ ...e, id: undefined }, was.fromPhoto);
    return { ...was, title: e.title, needsPhoto: e.needsPhoto };
  });
}

export class Store {
  #db: DatabaseSync;
  #photoDir: string;
  #now: () => number;
  #inTx = false;
  readonly shop: Shop;
  readonly agents: Agents;
  readonly partners: Partners;

  constructor(dir: string, now: () => number = Date.now) {
    this.#photoDir = join(dir, "photos");
    mkdirSync(this.#photoDir, { recursive: true, mode: 0o700 });
    this.#db = new DatabaseSync(join(dir, "getitdone.db"));
    this.#db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.#db.exec(SCHEMA);
    this.#db.exec(SHOP_SCHEMA);
    this.#db.exec(AGENTS_SCHEMA);
    this.#db.exec(PARTNERS_SCHEMA);
    // Databases from before tasks had steps
    this.#addColumn("tasks", "steps", "TEXT NOT NULL DEFAULT '[]'");
    this.#addColumn("photos", "stepId", "TEXT");
    // And from before there were several people: the first to sign in gets the tasks (see signIn)
    this.#addColumn("tasks", "ownerId", "TEXT");
    this.#addColumn("tasks", "creatorId", "TEXT");
    this.#addColumn("tasks", "reminded", "INTEGER NOT NULL DEFAULT 0");
    this.#addColumn("tasks", "locked", "INTEGER NOT NULL DEFAULT 0");
    this.#addColumn("tasks", "unlockAt", "TEXT");
    this.#addColumn("photos", "source", "TEXT");
    this.#addColumn("photos", "signature", "TEXT");
    // And before there were settings
    this.#addColumn("users", "settings", "TEXT NOT NULL DEFAULT '{}'");
    this.#addColumn("tasks", "firstDue", "TEXT");
    this.#addColumn("tasks", "maxSnooze", "INTEGER");
    this.#addColumn("tasks", "strictness", "TEXT NOT NULL DEFAULT 'normal'");
    this.#addColumn("tasks", "cameraOnly", "INTEGER NOT NULL DEFAULT 0");
    this.#addColumn("tasks", "place", "TEXT");
    this.#addColumn("tasks", "checkIn", "TEXT");
    this.#db.exec("UPDATE tasks SET firstDue = due WHERE firstDue IS NULL AND due IS NOT NULL");
    this.#addColumn("photos", "verified", "INTEGER NOT NULL DEFAULT 0");
    this.#addColumn("tasks", "size", "TEXT NOT NULL DEFAULT 'small'");
    this.#addColumn("tasks", "snoozed", "INTEGER NOT NULL DEFAULT 0");
    this.#addColumn("tasks", "extras", "TEXT NOT NULL DEFAULT '{}'");
    this.#addColumn("tasks", "unlockAsked", "TEXT");
    // The due time its partner was told it was missed at, and what to tell whoever has the turn
    this.#addColumn("tasks", "partnerTold", "TEXT");
    this.#addColumn("tasks", "turnNews", "TEXT");
    // When a task that keeps reminding last did, or began to. And what it takes to know when it's night for someone
    this.#addColumn("tasks", "nagged", "TEXT");
    this.#addColumn("users", "timeZone", "TEXT");
    this.#addColumn("users", "reviewed", "TEXT");
    this.#addColumn("tasks", "timerAt", "TEXT");
    this.#now = now;
    this.agents = new Agents(this.#db, now);
    this.partners = new Partners(this.#db, now);
    this.shop = new Shop(this.#db, now, (userId, timeZone) => this.stats(userId, timeZone), (userId) => this.timeZone(userId));
    // Tasks closed before there were points
    for (const row of this.#db.prepare(`${SELECT_TASK} WHERE t.status <> 'open' AND t.ownerId IS NOT NULL AND t.id NOT IN (SELECT taskId FROM results)`).all()) this.#addResult(asTask(row));
  }

  #addResult(task: Task): void {
    const points = task.status === "done" ? pointsFor(task, Date.parse(task.closedAt!)) : 0;
    this.#db
      .prepare("INSERT OR REPLACE INTO results (taskId, userId, seriesId, status, points, due, closedAt, snoozed) SELECT id, ownerId, seriesId, status, ?, firstDue, closedAt, snoozed FROM tasks WHERE id = ?")
      .run(points, task.id);
  }

  stats(userId: string, timeZone: string): Stats {
    const results = this.#db.prepare("SELECT status, points, due, closedAt, snoozed FROM results WHERE userId = ?").all(userId) as unknown as Result[];
    const open = this.#db.prepare("SELECT firstDue FROM tasks WHERE status = 'open' AND ownerId = ? AND firstDue IS NOT NULL").all(userId) as Array<{ firstDue: string }>;
    return summarise(results, open.map((t) => t.firstDue), timeZone, this.#now(), this.shop.savers(userId));
  }

  /** What a finished task earned. */
  pointsOf(taskId: string): number {
    return (this.#db.prepare("SELECT points FROM results WHERE taskId = ?").get(taskId) as { points: number } | undefined)?.points ?? 0;
  }

  /** How many times in a row this person did a repeating task, others' turns aside. Skipping neither counts nor breaks it. */
  runOf(seriesId: string, userId: string): number {
    const rows = this.#db.prepare("SELECT status FROM results WHERE seriesId = ? AND userId = ? AND status <> 'skipped' ORDER BY due DESC").all(seriesId, userId) as Array<{ status: string }>;
    const missed = rows.findIndex((r) => r.status === "missed");
    return missed === -1 ? rows.length : missed;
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

  /** Do all of `fn` or nothing. Inside another transaction it's part of that one. */
  #tx<T>(fn: () => T): T {
    if (this.#inTx) return fn();
    this.#db.exec("BEGIN IMMEDIATE");
    this.#inTx = true;
    try {
      const out = fn();
      this.#db.exec("COMMIT");
      return out;
    } catch (e) {
      this.#db.exec("ROLLBACK");
      throw e;
    } finally {
      this.#inTx = false;
    }
  }

  /** The user with this login, added on their first visit. */
  signIn(login: string, name: string): User {
    const known = this.#db.prepare("SELECT * FROM users WHERE login = ?").get(login) as unknown as User | undefined;
    if (known && known.name === name) return known;
    return this.#tx(() => {
      const users = this.users().filter((u) => !u.login.startsWith(AGENT_LOGIN));
      // The app was used without sign-in until now: this is the same person, so they keep their tasks
      const before = known ?? (users.length === 1 && users[0]!.login === LOCAL_LOGIN ? users[0] : undefined);
      const id = before?.id ?? randomUUID();
      if (before) this.#db.prepare("UPDATE users SET login = ?, name = ? WHERE id = ?").run(login, name, id);
      else {
        this.#db.prepare("INSERT INTO users (id, login, name) VALUES (?, ?, ?)").run(id, login, name);
        this.#db.prepare("UPDATE tasks SET ownerId = ?, creatorId = ? WHERE ownerId IS NULL").run(id, id);
      }
      return { id, login, name };
    });
  }

  user(id: string): User | null {
    return (this.#db.prepare("SELECT * FROM users WHERE id = ?").get(id) as unknown as User | undefined) ?? null;
  }

  users(): User[] {
    return this.#db.prepare("SELECT * FROM users ORDER BY name").all() as unknown as User[];
  }

  /** Everyone's name, with agents that were disconnected apart: they're only known for what they did. */
  names(): { people: Array<Pick<User, "id" | "name">>; former: Array<Pick<User, "id" | "name">> } {
    const rows = this.#db.prepare("SELECT id, name, login LIKE ? || '%' AND id NOT IN (SELECT userId FROM agents) AS gone FROM users ORDER BY name").all(AGENT_LOGIN) as unknown as Array<{ id: string; name: string; gone: number }>;
    const those = (gone: number) => rows.filter((r) => r.gone === gone).map(({ id, name }) => ({ id, name }));
    return { people: those(0), former: those(1) };
  }

  settings(userId: string): Settings {
    const row = this.#db.prepare("SELECT settings FROM users WHERE id = ?").get(userId) as { settings: string } | undefined;
    return Settings.parse(JSON.parse(row?.settings ?? "{}"));
  }

  /** Where someone is, as their device last said. */
  setTimeZone(userId: string, timeZone: string): void {
    this.#db.prepare("UPDATE users SET timeZone = ? WHERE id = ? AND timeZone IS NOT ?").run(timeZone, userId, timeZone);
  }

  timeZone(userId: string): string {
    const { timeZone } = (this.#db.prepare("SELECT timeZone FROM users WHERE id = ?").get(userId) as { timeZone: string | null } | undefined) ?? {};
    return isTimeZone(timeZone) ? timeZone : "UTC";
  }

  addDevice(userId: string, key: DeviceKey): void {
    this.#db.prepare("INSERT OR REPLACE INTO devices (point, userId, level, addedAt) VALUES (?, ?, ?, ?)").run(key.point, userId, key.level, this.#iso());
  }

  hasDevice(userId: string, point: string): boolean {
    return this.#db.prepare("SELECT 1 FROM devices WHERE point = ? AND userId = ?").get(point, userId) !== undefined;
  }

  /**
   * Why an agent can't be disconnected yet, or null. As someone's partner it has a say in what they do, and taking it
   * away would be a way round that. Its token can be replaced at any time.
   */
  whyKeepAgent({ userId, ownerId }: Agent): string | null {
    if (userId === ownerId) return null;
    if (this.partners.trustedBy(userId).length) return "Someone trusts this agent as their partner. It has to agree to a change, or step down, before it can be disconnected.";
    if (this.partnered(userId).some((t) => t.locked)) return "This agent is the partner for a locked task. It has to unlock it or step down, or the task has to be finished, before it can be disconnected.";
    return null;
  }

  /**
   * Disconnect an agent. One that was a user of its own leaves nobody stuck: what it was to do goes back, what it gave
   * others becomes theirs, nobody waits for its turn or for a reward from it. Returns what to tell people.
   */
  removeAgent({ id, userId, ownerId, name }: Agent): { back: Task[]; refunds: Purchase[] } {
    const out = { back: [] as Task[], refunds: [] as Purchase[] };
    const files: string[] = [];
    this.#tx(() => {
      this.agents.remove(id);
      if (userId === ownerId) return;
      const open = this.#db.prepare(`${SELECT_TASK} WHERE t.status = 'open'`).all().map(asTask);
      for (const t of open) {
        if (t.partnerId === userId) this.setExtras(t.id, { partnerId: null });
        const taking = t.rotation.includes(userId);
        if (taking) this.leaveTurns(t.id, userId);
        const { ownerId: now } = this.get(t.id)!;
        // Photos stay between the two people they were taken for, and someone else starts from the beginning
        if (now !== t.ownerId && now !== t.creatorId) files.push(...this.#startOver(t.id));
        if (t.creatorId === userId && now !== userId) this.#db.prepare("UPDATE tasks SET creatorId = ownerId WHERE id = ?").run(t.id);
        else if (t.creatorId === userId) files.push(...(this.#erase(t.id) ?? []));
        else if (now === userId) this.handBack(t.id);
        if (t.ownerId === userId && t.creatorId !== userId && !taking) out.back.push(this.get(t.id)!);
      }
      this.#db.prepare("UPDATE tasks SET creatorId = ownerId WHERE creatorId = ?1 AND ownerId <> ?1").run(userId);
      for (const u of this.users()) {
        const settings = this.settings(u.id);
        if (settings.partnerId === userId) this.saveSettings(u.id, { ...settings, partnerId: null, partnerShop: false, partnerTrusted: false });
      }
      this.partners.withdrawFor(userId);
      this.#db.prepare("DELETE FROM rewards WHERE ownerId = ?1 OR buyerId = ?1").run(userId);
      out.refunds = this.shop.toGive(userId);
      for (const p of out.refunds) this.shop.giveBack(p.id);
      const mentioned = this.#db.prepare("SELECT 1 FROM tasks WHERE ownerId = ?1 OR creatorId = ?1 OR extras LIKE '%' || ?1 || '%' UNION ALL SELECT 1 FROM purchases WHERE userId = ?1 OR giverId = ?1").get(userId);
      // What others did with it still says who it was
      if (mentioned) this.#db.prepare("UPDATE users SET name = ? WHERE id = ?").run(`${name} (disconnected)`, userId);
      else this.#db.prepare("DELETE FROM users WHERE id = ?").run(userId);
    });
    this.#dropFiles(files);
    return out;
  }

  /** Forget how far someone got with a task. Returns the photos whose files can go. */
  #startOver(id: string): string[] {
    const photos = this.#photosOf(id);
    this.#db.prepare("DELETE FROM photos WHERE taskId = ?").run(id);
    this.#saveSteps(id, this.get(id)!.steps.filter((s) => !s.fromPhoto).map((s) => ({ ...s, done: false })));
    return photos;
  }

  places(userId: string): Place[] {
    return this.#db.prepare("SELECT id, name, lat, lon FROM places WHERE userId = ? ORDER BY name").all(userId) as unknown as Place[];
  }

  addPlace(userId: string, p: Omit<Place, "id">): void {
    this.#db.prepare("INSERT INTO places (id, userId, name, lat, lon) VALUES (?, ?, ?, ?, ?)").run(randomUUID(), userId, p.name, p.lat, p.lon);
  }

  removePlace(userId: string, id: string): void {
    this.#db.prepare("DELETE FROM places WHERE id = ? AND userId = ?").run(id, userId);
  }

  tags(userId: string): Tag[] {
    return this.#db.prepare("SELECT id, name FROM tags WHERE userId = ? ORDER BY name").all(userId) as unknown as Tag[];
  }

  addTag(userId: string, tag: Tag): void {
    this.#db.prepare("INSERT INTO tags (id, userId, name) VALUES (?, ?, ?)").run(tag.id, userId, tag.name);
  }

  removeTag(userId: string, id: string): void {
    this.#db.prepare("DELETE FROM tags WHERE id = ? AND userId = ?").run(id, userId);
  }

  /** Start a task's timer, from zero, or stop it. */
  setTimer(id: string, startedAt: number | null): void {
    this.#db.prepare("UPDATE tasks SET timerAt = ? WHERE id = ?").run(startedAt === null ? null : new Date(startedAt).toISOString(), id);
  }

  /** Open tasks whose timer is running. */
  timed(): Task[] {
    return this.#db.prepare(`${SELECT_TASK} WHERE t.status = 'open' AND t.timerAt IS NOT NULL`).all().map(asTask);
  }

  /** Change some of a task's extras. */
  setExtras(id: string, change: Partial<Extras>): void {
    const task = this.get(id);
    if (task) this.#db.prepare("UPDATE tasks SET extras = ? WHERE id = ?").run(JSON.stringify(withExtras(task, change)), id);
    if (task && change.persistent && !task.persistent) this.#startNagging(id);
  }

  setCheckIn(id: string, checkIn: CheckIn): void {
    this.#db.prepare("UPDATE tasks SET checkIn = ? WHERE id = ?").run(JSON.stringify(checkIn), id);
  }

  saveSettings(userId: string, settings: Settings): void {
    this.#db.prepare("UPDATE users SET settings = ? WHERE id = ?").run(JSON.stringify(settings), userId);
  }

  addNews(userId: string, title: string, body: string): void {
    this.#db.prepare("DELETE FROM news WHERE at < ?").run(new Date(this.#now() - 48 * 3_600_000).toISOString());
    this.#db.prepare("INSERT INTO news (userId, at, title, body) VALUES (?, ?, ?, ?)").run(userId, this.#iso(), title, body);
  }

  /** The last things this person was told, oldest first. */
  news(userId: string): Array<{ id: number; title: string; body: string }> {
    return this.#db.prepare("SELECT * FROM (SELECT id, title, body FROM news WHERE userId = ? AND at >= ? ORDER BY id DESC LIMIT 20) ORDER BY id").all(userId, new Date(this.#now() - 48 * 3_600_000).toISOString()) as unknown as Array<{ id: number; title: string; body: string }>;
  }

  subscribe(userId: string, s: Subscription): void {
    // A device belongs to whoever signed in on it last
    this.#db.prepare("INSERT OR REPLACE INTO subscriptions (endpoint, userId, p256dh, auth) VALUES (?, ?, ?, ?)").run(s.endpoint, userId, s.keys.p256dh, s.keys.auth);
  }

  unsubscribe(endpoint: string): void {
    this.#db.prepare("DELETE FROM subscriptions WHERE endpoint = ?").run(endpoint);
  }

  subscriptions(userId: string): Subscription[] {
    const rows = this.#db.prepare("SELECT endpoint, p256dh, auth FROM subscriptions WHERE userId = ?").all(userId) as Array<{ endpoint: string; p256dh: string; auth: string }>;
    return rows.map(({ endpoint, p256dh, auth }) => ({ endpoint, keys: { p256dh, auth } }));
  }

  /**
   * Tasks that have come due, or will within the time their person wants to be told ahead, and that nobody has been
   * told about, each given out once. Leaves out those that came due
   * long ago, while the server was off, and those with a photo already in. Tasks that keep reminding are given out
   * again each time they should.
   */
  takeDue(): Task[] {
    return this.#tx(() => {
      const ahead = new Map(this.users().map((u) => [u.id, this.settings(u.id).remindBefore * 60_000]));
      const rows = this.#db
        .prepare(`${SELECT_TASK} WHERE t.status = 'open' AND t.reminded = 0 AND t.due IS NOT NULL`)
        .all()
        .map(asTask)
        .filter((t) => Math.max(Date.parse(t.due!) - (ahead.get(t.ownerId) ?? 0), Date.parse(t.opensAt ?? t.createdAt)) <= this.#now());
      for (const t of rows) this.#db.prepare("UPDATE tasks SET reminded = 1 WHERE id = ?").run(t.id);
      const sent = new Set(this.waitingPhotos().filter((p) => p.kind === "after").map((p) => p.taskId));
      return [...rows.filter((t) => !t.persistent && t.ownerId && !sent.has(t.id) && this.#now() - Date.parse(t.due!) < 6 * 3_600_000), ...this.#takeNagging(ahead)];
    });
  }

  #takeNagging(ahead: Map<string, number>): Task[] {
    const rows = this.#db.prepare(`${SELECT_TASK} WHERE t.status = 'open' AND t.due IS NOT NULL AND t.ownerId IS NOT NULL AND t.extras ->> 'persistent'`).all() as Array<{ nagged: string | null }>;
    // While a photo is being checked, they may be done
    const waiting = new Set(this.waitingPhotos().filter((p) => p.kind !== "before").map((p) => p.taskId));
    return rows.flatMap((row) => {
      const task = asTask(row);
      if (waiting.has(task.id)) return [];
      const times = nagTimes({ due: task.due!, repeat: task.repeat, opensAt: task.opensAt }, ahead.get(task.ownerId) ?? 0, hourIn(this.timeZone(task.ownerId)));
      if (!nagDue(times, Date.parse(row.nagged ?? task.createdAt), this.#now())) return [];
      this.#startNagging(task.id);
      return [task];
    });
  }

  /** From now on: times to remind that have gone by already don't count. */
  #startNagging(id: string): void {
    this.#db.prepare("UPDATE tasks SET nagged = ? WHERE id = ?").run(this.#iso(), id);
  }

  review(userId: string, timeZone: string): Review {
    const from = daysAgo(6, timeZone, this.#now());
    const ended = this.#db
      .prepare("SELECT r.status, t.title, r.seriesId, r.due, r.closedAt FROM results r LEFT JOIN tasks t ON t.id = r.taskId WHERE r.userId = ? AND r.closedAt >= ? AND r.status <> 'skipped' ORDER BY r.closedAt DESC")
      .all(userId, new Date(from).toISOString()) as unknown as Ended[];
    // Only their own reasons, not those of whoever else put it off
    const putOff = this.#db
      .prepare(
        `SELECT t.id, t.title, t.snoozed, t.due,
           (SELECT s.reason FROM snoozes s WHERE s.taskId = t.id AND s.userId = t.ownerId AND s.reason IS NOT NULL GROUP BY s.reason ORDER BY COUNT(*) DESC, MAX(s.id) DESC LIMIT 1) AS reason
         FROM tasks t WHERE t.status = 'open' AND t.ownerId = ? AND t.snoozed > 0 ORDER BY t.snoozed DESC, t.firstDue LIMIT 5`,
      )
      .all(userId) as unknown as PutOff[];
    const reasons = this.#db
      .prepare("SELECT reason, COUNT(*) AS count FROM snoozes WHERE userId = ? AND reason IS NOT NULL AND at >= ? GROUP BY reason ORDER BY count DESC, MAX(id) DESC LIMIT 3")
      .all(userId, new Date(daysAgo(29, timeZone, this.#now())).toISOString()) as Array<{ reason: Reason; count: number }>;
    return review(ended, putOff, reasons, Temporal.Instant.fromEpochMilliseconds(from).toZonedDateTimeISO(timeZone).toPlainDate().toString());
  }

  /** The people to tell that it's time for the weekly review, each given out once a week. */
  takeReviews(): string[] {
    return this.#tx(() => {
      const rows = this.#db.prepare("SELECT id, timeZone, reviewed FROM users WHERE timeZone IS NOT NULL").all() as Array<{ id: string; timeZone: string; reviewed: string | null }>;
      return rows.flatMap(({ id, timeZone, reviewed }) => {
        const day = reviewDay(isTimeZone(timeZone) ? timeZone : "UTC", this.#now());
        if (!day || day === reviewed || !this.settings(id).weeklyReview) return [];
        this.#db.prepare("UPDATE users SET reviewed = ? WHERE id = ?").run(day, id);
        return [id];
      });
    });
  }

  get(id: string): Task | null {
    const row = this.#db.prepare(`${SELECT_TASK} WHERE t.id = ?`).get(id);
    return row ? asTask(row) : null;
  }

  /** The open run of a repeating task. */
  openRun(seriesId: string): Task | null {
    const row = this.#db.prepare(`${SELECT_TASK} WHERE t.seriesId = ? AND t.status = 'open'`).get(seriesId);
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

  /** Open tasks this person is to do. */
  open(userId: string): TaskView[] {
    const rows = this.#db.prepare(`${SELECT_TASK} WHERE t.status = 'open' AND t.ownerId = ? ORDER BY t.due IS NULL, t.due, t.createdAt`).all(userId);
    return rows.map((r) => this.view(asTask(r)));
  }

  /** Open tasks this person gave to others. */
  given(userId: string): TaskView[] {
    const rows = this.#db.prepare(`${SELECT_TASK} WHERE t.status = 'open' AND t.creatorId = ? AND t.ownerId <> t.creatorId ORDER BY t.due IS NULL, t.due, t.createdAt`).all(userId);
    return rows.map((r) => this.view(asTask(r)));
  }

  /** Closed tasks this person did or gave, latest first. */
  closed(userId: string, limit: number): TaskView[] {
    const rows = this.#db.prepare(`${SELECT_TASK} WHERE t.status <> 'open' AND (t.ownerId = ? OR t.creatorId = ?) ORDER BY t.closedAt DESC LIMIT ?`).all(userId, userId, limit);
    return rows.map((r) => this.view(asTask(r)));
  }

  /** Closed tasks that were this person's to do, latest first. */
  ended(userId: string, limit: number): Task[] {
    return this.#db.prepare(`${SELECT_TASK} WHERE t.status <> 'open' AND t.ownerId = ? ORDER BY t.closedAt DESC LIMIT ?`).all(userId, limit).map(asTask);
  }

  add(input: TaskInput, creatorId: string): Task {
    return this.#tx(() => {
      const { lockNew, maxSnooze, strictness, cameraOnly, persist } = this.settings(creatorId);
      const persistent = input.persistent ?? (persist === "all" || (persist === "locked" && lockNew));
      const seriesId = input.repeat && input.due ? this.#addSeries(input.repeat, input.due, input.timeZone) : null;
      return this.#insert({ ...input, ...withExtras(NO_EXTRAS, { ...input, persistent }), size: input.size ?? "small", place: input.place ?? null, id: input.id ?? randomUUID(), ownerId: input.ownerId ?? creatorId, creatorId, seriesId, opensAt: opensAt(input.due, input.startTime ?? null, input.startDays ?? 0, input.timeZone), locked: lockNew, unlockAt: null, maxSnooze, strictness, cameraOnly, steps: editSteps([], input.steps ?? []) });
    });
  }

  #addSeries(repeat: Repeat, start: string, timeZone: string): string {
    const id = randomUUID();
    this.#db.prepare("INSERT INTO series (id, repeat, start, timeZone) VALUES (?, ?, ?, ?)").run(id, repeat, start, timeZone);
    return id;
  }

  #insert(t: Pick<Task, "id" | "title" | "notes" | "due" | "proof" | "standard" | "seriesId" | "opensAt" | "steps" | "ownerId" | "creatorId" | "locked" | "unlockAt" | "place" | "size" | keyof TaskRules | keyof Extras>): Task {
    const { id } = t;
    this.#db
      .prepare("INSERT INTO tasks (id, seriesId, title, notes, due, opensAt, proof, standard, createdAt, steps, ownerId, creatorId, locked, unlockAt, firstDue, maxSnooze, strictness, cameraOnly, place, size, extras) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, t.seriesId, t.title, t.notes, t.due, t.opensAt, t.proof, t.standard, this.#iso(), JSON.stringify(t.steps), t.ownerId, t.creatorId, t.locked ? 1 : 0, t.unlockAt, t.due, t.maxSnooze, t.strictness, t.cameraOnly ? 1 : 0, t.place && JSON.stringify(t.place), t.size, JSON.stringify({ ...withExtras(NO_EXTRAS, t), startTime: t.due && t.startTime, startDays: t.due && t.startTime ? t.startDays : 0, startDue: t.due }));
    this.#startNagging(id);
    return this.get(id)!;
  }

  /** Change an open task. For a repeating one this also changes every later occurrence, which copies it. */
  edit(id: string, input: TaskInput): Task | null {
    return this.#tx(() => {
      const task = this.get(id);
      if (!task || task.status !== "open") return null;
      let { seriesId } = task;
      const startTime = input.startTime === undefined ? task.startTime : input.startTime;
      const startDays = input.due && startTime ? (input.startDays ?? task.startDays) : 0;
      const newRhythm = task.repeat !== input.repeat || (input.repeat !== null && task.due !== input.due);
      if (newRhythm) {
        // A new rhythm starts from the new due time
        if (seriesId) this.#db.prepare("DELETE FROM series WHERE id = ?").run(seriesId);
        seriesId = input.repeat && input.due ? this.#addSeries(input.repeat, input.due, input.timeZone) : null;
      }
      // Putting it off doesn't move its start: that's still worked out from when it was due before
      const sameDue = task.due === input.due;
      const startDue = sameDue ? startBase(task) : input.due;
      const opens = sameDue && !newRhythm && task.startTime === startTime && task.startDays === startDays ? task.opensAt
        : opensAt(startDue, startTime, startDays, this.#zoneOfSeries(seriesId) ?? input.timeZone, newRhythm ? null : this.#lastDue(seriesId));
      this.#db
        .prepare("UPDATE tasks SET seriesId = ?, title = ?, notes = ?, due = ?, opensAt = ?, proof = ?, standard = ?, steps = ?, ownerId = ?, reminded = reminded AND due IS ?, firstDue = coalesce(firstDue, ?), place = ?, size = ?, extras = ? WHERE id = ?")
        .run(seriesId, input.title, input.notes, input.due, opens, input.proof, input.standard, JSON.stringify(input.steps ? editSteps(task.steps, input.steps) : task.steps), input.ownerId ?? task.ownerId, input.due, input.due, input.place ? JSON.stringify(input.place) : null, input.size ?? task.size, JSON.stringify({ ...withExtras(task, input), startTime: input.due && startTime, startDays, startDue }), id);
      if (task.due !== input.due || (input.persistent && !task.persistent)) this.#startNagging(id);
      // Whoever has it now starts for themselves
      if (task.timerAt && (input.proof !== "timer" || (input.ownerId ?? task.ownerId) !== task.ownerId)) this.setTimer(id, null);
      return this.get(id);
    });
  }

  /** Every run of a repeating task goes by the time zone it was set up in, wherever it's edited. */
  #zoneOfSeries(seriesId: string | null): string | undefined {
    return (this.#db.prepare("SELECT timeZone FROM series WHERE id = ?").get(seriesId) as { timeZone: string } | undefined)?.timeZone;
  }

  /** When the last closed run of a repeating task was due. */
  #lastDue(seriesId: string | null): string | null {
    return (this.#db.prepare("SELECT MAX(due) AS due FROM tasks WHERE seriesId = ? AND status <> 'open'").get(seriesId) as { due: string | null }).due;
  }

  /** The latest a task can be put off to. Null: no limit. */
  latestDue(task: Task): string | null {
    if (!task.firstDue) return null;
    const limits = task.maxSnooze === null ? [] : [Date.parse(task.firstDue) + task.maxSnooze * 3_600_000];
    if (task.seriesId) {
      // Past the next run, there would be two to do at once
      const s = this.#db.prepare("SELECT start, timeZone, repeat FROM series WHERE id = ?").get(task.seriesId) as { start: string; timeZone: string; repeat: Repeat };
      limits.push(Date.parse(nextDue(s.start, s.timeZone, s.repeat, Date.parse(task.firstDue))) - 60_000);
    }
    return limits.length ? new Date(Math.min(...limits)).toISOString() : null;
  }

  /** When the runs after this one are due, over the next four weeks, for the calendar of whoever has it. */
  upcoming(task: Task): string[] {
    if (task.status !== "open" || !task.seriesId || !task.due) return [];
    const s = this.#db.prepare("SELECT start, timeZone, repeat FROM series WHERE id = ?").get(task.seriesId) as { start: string; timeZone: string; repeat: Repeat };
    const runs = dueBetween(s.start, s.timeZone, s.repeat, Math.max(Date.parse(task.due), this.#now()), this.#now() + 29 * 24 * 3_600_000);
    // Only their own turns, if everyone does theirs
    return runs.filter((_, n) => (n + 1) % (task.rotation.length || 1) === 0);
  }

  /** Put an open task off, this time only: a repeating one keeps its rhythm. */
  snooze(id: string, until: string, by: string, reason: Reason | null = null, at = this.#now()): void {
    const task = this.get(id);
    if (task?.status === "open" && !task.startDue) this.setExtras(id, { startDue: startBase(task) });
    this.#db.prepare("UPDATE tasks SET due = ?, reminded = 0, snoozed = snoozed + 1 WHERE id = ? AND status = 'open'").run(until, id);
    this.#db.prepare("INSERT INTO snoozes (taskId, userId, reason, at) VALUES (?, ?, ?, ?)").run(id, by, reason, new Date(at).toISOString());
    this.#startNagging(id);
  }

  /** Lock an open task, for good or until `unlockAt`. */
  lock(id: string, unlockAt: string | null = null): void {
    this.#db.prepare("UPDATE tasks SET locked = 1, unlockAt = ?, unlockAsked = NULL WHERE id = ? AND status = 'open'").run(unlockAt, id);
  }

  /** Note that a locked task's partner was asked to unlock it. */
  askUnlock(id: string): void {
    this.#db.prepare("UPDATE tasks SET unlockAsked = ? WHERE id = ? AND status = 'open'").run(this.#iso(), id);
  }

  unlock(id: string): void {
    this.#db.prepare("UPDATE tasks SET locked = 0, unlockAt = NULL, unlockAsked = NULL WHERE id = ? AND status = 'open'").run(id);
  }

  /** Open tasks this person is the partner for, those with a question for them first. */
  partnered(userId: string): Task[] {
    return this.#db.prepare(`${SELECT_TASK} WHERE t.status = 'open' AND t.extras ->> 'partnerId' = ? ORDER BY t.unlockAsked IS NULL, t.due IS NULL, t.due, t.createdAt`).all(userId).map(asTask);
  }

  /** Open tasks this person takes turns at, when it's someone else's turn. Leaves out those they gave, which they see in full. */
  othersTurns(userId: string): Task[] {
    return this.#db
      .prepare(`${SELECT_TASK} WHERE t.status = 'open' AND t.ownerId <> ?1 AND t.creatorId <> ?1 AND EXISTS (SELECT 1 FROM json_each(t.extras, '$.rotation') r WHERE r.value = ?1) ORDER BY t.due`)
      .all(userId)
      .map(asTask);
  }

  /** Make it someone's turn at an open task, and have them told. */
  #giveTurn(id: string, userId: string): void {
    this.#db.prepare("UPDATE tasks SET ownerId = ?, reminded = 0, nagged = ?, timerAt = NULL, turnNews = 'turn' WHERE id = ?").run(userId, this.#iso(), id);
  }

  /** Take someone out of the turns at a task. Their turn goes to the next person, and the last one left keeps the task. */
  leaveTurns(id: string, userId: string): void {
    this.#tx(() => {
      const task = this.get(id)!;
      const rotation = task.rotation.filter((p) => p !== userId);
      if (task.ownerId === userId) this.#giveTurn(id, nextTurn(task));
      this.setExtras(id, { rotation: rotation.length > 1 ? rotation : [] });
    });
  }

  /**
   * A run that was closed as missed turns out to have been done in time, so the one after it is the next person's. Not
   * when a later one was done, as that has passed the turn on already, or when they've started on this one too.
   */
  #passLate(task: Task): void {
    const run = task.seriesId ? this.openRun(task.seriesId) : null;
    if (!run || run.ownerId !== task.ownerId || nextTurn(run) === run.ownerId) return;
    if (this.#db.prepare("SELECT 1 FROM results WHERE seriesId = ? AND status = 'done' AND due > ?").get(task.seriesId, task.firstDue)) return;
    if (this.hasPhotos(run.id) || run.timerAt || run.steps.some((s) => s.done)) return;
    this.#giveTurn(run.id, nextTurn(run));
  }

  /** People to tell whose turn it is, each given out once. "again": the last run wasn't done, so it's still theirs. */
  takeTurns(): Array<{ task: Task; news: "turn" | "again" }> {
    return this.#tx(() => {
      const rows = this.#db.prepare(`${SELECT_TASK} WHERE t.status = 'open' AND t.turnNews IS NOT NULL`).all();
      this.#db.exec("UPDATE tasks SET turnNews = NULL WHERE turnNews IS NOT NULL");
      return rows.map((r) => ({ task: asTask(r), news: (r as unknown as { turnNews: "turn" | "again" }).turnNews }));
    });
  }

  /**
   * Locked tasks whose partner is to be told they were missed, each given out once: repeating ones closed as missed,
   * and others a day after they were due. A photo that's still to be judged may yet show it was done.
   */
  takeMissed(): Task[] {
    return this.#tx(() => {
      const waiting = new Set(this.waitingPhotos().filter((p) => p.kind !== "before").map((p) => p.taskId));
      const rows = this.#db
        .prepare(`${SELECT_TASK} WHERE t.locked = 1 AND t.extras ->> 'partnerId' IS NOT NULL AND t.partnerTold IS NOT t.due AND (t.status = 'missed' OR (t.status = 'open' AND t.seriesId IS NULL AND t.due <= ?))`)
        .all(new Date(this.#now() - 24 * 3_600_000).toISOString())
        .map(asTask)
        .filter((t) => !waiting.has(t.id));
      for (const t of rows) this.#db.prepare("UPDATE tasks SET partnerTold = due WHERE id = ?").run(t.id);
      return rows;
    });
  }

  /** End the locks whose time has come. */
  #endLocks(): void {
    this.#db.prepare("UPDATE tasks SET locked = 0, unlockAt = NULL WHERE unlockAt <= ?").run(this.#iso());
  }

  /** Give a task back to the person who added it. */
  handBack(id: string): void {
    this.#db.prepare("UPDATE tasks SET ownerId = creatorId, timerAt = NULL WHERE id = ? AND status = 'open'").run(id);
  }

  hasPhotos(taskId: string): boolean {
    return this.#db.prepare("SELECT 1 FROM photos WHERE taskId = ?").get(taskId) !== undefined;
  }

  #saveSteps(id: string, steps: Step[]): void {
    this.#db.prepare("UPDATE tasks SET steps = ? WHERE id = ?").run(JSON.stringify(steps), id);
  }

  /** Tick or untick a step. */
  tickStep(id: string, stepId: string, done: boolean): boolean {
    return this.#tx(() => {
      const task = this.get(id);
      if (!task || (task.status !== "open" && task.status !== "missed") || !task.steps.some((s) => s.id === stepId)) return false;
      this.#saveSteps(id, task.steps.map((s) => (s.id === stepId ? { ...s, done } : s)));
      return true;
    });
  }

  /** Replace the steps still to do with new ones. Ticked steps stay. */
  planSteps(id: string, steps: StepInput[], fromPhoto: boolean): boolean {
    return this.#tx(() => {
      const task = this.get(id);
      if (task?.status !== "open") return false;
      this.#saveSteps(id, [...task.steps.filter((s) => s.done), ...steps.map((s) => newStep({ ...s, id: undefined }, fromPhoto))]);
      return true;
    });
  }

  /**
   * Whether a task was open at that time. A missed one still was until it was closed as missed: the work may only be
   * reaching us now, from a device that was offline.
   */
  wasOpen(task: Task, at: number): boolean {
    return task.status === "open" || (task.status === "missed" && at < Date.parse(task.closedAt!));
  }

  hasOp(id: string, userId: string): boolean {
    return this.#db.prepare("SELECT 1 FROM ops WHERE id = ? AND userId = ?").get(id, userId) !== undefined;
  }

  /** Make a change and remember that it was made, together. Does nothing if it was made before. */
  once(op: string | null, userId: string, fn: () => void): void {
    this.#tx(() => {
      if (op !== null) {
        if (this.hasOp(op, userId)) return;
        this.#db.prepare("INSERT INTO ops (id, userId, at) VALUES (?, ?, ?)").run(op, userId, this.#iso());
        this.#db.prepare("DELETE FROM ops WHERE at < ?").run(new Date(this.#now() - 90 * 24 * 3_600_000).toISOString());
      }
      fn();
    });
  }

  /** Close an open task, and add the next occurrence if it repeats. False if it was closed already. */
  finish(id: string, status: Exclude<Status, "open">, at = this.#now()): boolean {
    return this.#tx(() => {
      const task = this.get(id);
      if (!task || !this.wasOpen(task, at)) return false;
      this.#db.prepare("UPDATE tasks SET status = ?, closedAt = ? WHERE id = ?").run(status, new Date(at).toISOString(), id);
      this.#addResult(this.get(id)!);
      // Closing it as missed already added the next one
      if (task.status === "open" && task.seriesId && task.due) {
        const s = this.#db.prepare("SELECT start, timeZone, repeat FROM series WHERE id = ?").get(task.seriesId) as { start: string; timeZone: string; repeat: Repeat };
        // The next one that can still be done: runs that went by meanwhile are not piled up
        const due = nextDue(s.start, s.timeZone, s.repeat, Math.max(Date.parse(task.due), at, this.#now() - graceMs(s.repeat)));
        const next = this.#insert({ ...task, ownerId: status === "done" ? nextTurn(task) : task.ownerId, id: randomUUID(), due, opensAt: opensAt(due, task.startTime, task.startDays, s.timeZone, task.due), evidence: null, steps: task.steps.filter((s) => !s.fromPhoto).map((s) => newStep({ ...s, id: undefined })) });
        // A question to its partner is still open too
        this.#db.prepare("UPDATE tasks SET unlockAsked = ?, turnNews = ? WHERE id = ?").run(task.unlockAsked, task.rotation.length ? (status === "done" ? "turn" : "again") : null, next.id);
      } else if (task.status === "missed" && status === "done") this.#passLate(task);
      return true;
    });
  }

  /**
   * End locks that are due to, and close repeating tasks whose time has run out, except those with a photo still waiting to be judged
   * or a timer that's still running, with half an hour more to press Finish. One-off tasks stay open, overdue, until
   * they're dealt with.
   */
  sweep(): void {
    this.#endLocks();
    const rows = this.#db.prepare(`${SELECT_TASK} WHERE t.status = 'open' AND t.seriesId IS NOT NULL AND t.due < ?`).all(this.#iso()).map(asTask);
    const waiting = new Set(this.waitingPhotos().filter((p) => p.kind !== "before").map((p) => p.taskId));
    for (const t of rows) {
      const timed = t.timerAt && t.minutes ? Date.parse(t.timerAt) + (t.minutes + 30) * 60_000 : 0;
      if (!waiting.has(t.id) && this.#now() > Math.max(Date.parse(t.due!) + graceMs(t.repeat!), timed)) this.finish(t.id, "missed");
    }
  }

  /** Delete a task and its photos. Deleting the open occurrence of a repeating task ends the repeats. */
  remove(id: string): boolean {
    const photos = this.#tx(() => this.#erase(id));
    this.#dropFiles(photos ?? []);
    return photos !== null;
  }

  /** Delete a task from the database. Its photos' files are left for the caller, once that's sure to have happened. */
  #erase(id: string): string[] | null {
    const task = this.get(id);
    if (!task) return null;
    const photos = this.#photosOf(id);
    this.#db.prepare("DELETE FROM tasks WHERE id = ?").run(id);
    if (task.status === "open" && task.seriesId) this.#db.prepare("DELETE FROM series WHERE id = ?").run(task.seriesId);
    return photos;
  }

  #photosOf(taskId: string): string[] {
    return this.#db.prepare("SELECT id FROM photos WHERE taskId = ?").all(taskId).map((p) => (p as { id: string }).id);
  }

  #dropFiles(photoIds: string[]): void {
    for (const id of photoIds) rmSync(this.#path(id), { force: true });
  }

  #path(photoId: string): string {
    return join(this.#photoDir, photoId);
  }

  addPhoto(taskId: string, kind: PhotoKind, mediaType: MediaType, bytes: Uint8Array, stepId: string | null = null, at = this.#now(), signature: Signature | null = null, verified = false): Photo {
    const photo: Photo = { id: randomUUID(), taskId, stepId, kind, source: signature?.source ?? null, verified, mediaType, createdAt: new Date(at).toISOString() };
    writeFileSync(this.#path(photo.id), bytes, { mode: 0o600 });
    this.#db.prepare("INSERT INTO photos (id, taskId, stepId, kind, source, signature, verified, mediaType, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(photo.id, taskId, stepId, kind, photo.source, signature && JSON.stringify(signature), verified ? 1 : 0, mediaType, photo.createdAt);
    return photo;
  }

  hasPhoto(id: string): boolean {
    return this.#db.prepare("SELECT 1 FROM photos WHERE id = ?").get(id) !== undefined;
  }

  /**
   * Photos to check, oldest first: the latest of each kind that a task needs and that has no result. That includes
   * missed tasks, as a photo taken in time may arrive late.
   */
  waitingPhotos(): Photo[] {
    const rows = this.#db
      .prepare(
        `SELECT p.* FROM photos p JOIN tasks t ON t.id = p.taskId
         WHERE t.status IN ('open', 'missed') AND CASE p.kind
             WHEN 'before' THEN t.proof = 'before_after'
             WHEN 'after' THEN t.proof IN ('photo', 'before_after')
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
    const row = this.#db.prepare("SELECT id, taskId, stepId, kind, source, verified, mediaType, createdAt FROM photos WHERE taskId = ? AND kind = ? AND stepId IS ? ORDER BY rowid DESC LIMIT 1").get(taskId, kind, stepId) as unknown as (Omit<Photo, "verified"> & { verified: number }) | undefined;
    return row ? { ...row, verified: row.verified === 1 } : null;
  }

  addCheck(photoId: string, check: Omit<Check, "createdAt">): void {
    this.#db.prepare("INSERT INTO checks (photoId, verdict, reason, missing, createdAt) VALUES (?, ?, ?, ?, ?)").run(photoId, check.verdict, check.reason, JSON.stringify(check.missing), this.#iso());
  }

  #latestCheck(photoId: string): Check | null {
    const row = this.#db.prepare("SELECT verdict, reason, missing, createdAt FROM checks WHERE photoId = ? ORDER BY id DESC LIMIT 1").get(photoId) as unknown as (Omit<Check, "missing"> & { missing: string }) | undefined;
    return row ? { ...row, missing: JSON.parse(row.missing) as string[] } : null;
  }
}
