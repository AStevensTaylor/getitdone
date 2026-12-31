// What the server sends, and what it will look like once the changes still on this phone have reached it.

import { provenBy } from "./amounts";
import { opensFrom } from "./when";

export type Proof = "none" | "photo" | "before_after" | "place" | "tag" | "health" | "timer";
export type Repeat = "daily" | "weekdays" | "weekly" | "fortnightly" | "monthly";
export type Size = "tiny" | "small" | "medium" | "large" | "huge";
export type Source = "camera" | "screenshot" | "existing";

export interface Check { verdict: "pass" | "fail"; reason: string; missing: string[] }
export interface Photo {
  id: string;
  source: Source | null;
  verified: boolean;
  check: Check | null;
  /** On this phone, not sent yet. */
  uri?: string;
}
export interface Step { id: string; title: string; needsPhoto: boolean; fromPhoto: boolean; done: boolean; photo: Photo | null }
export interface Place { id: string; name: string; lat?: number; lon?: number }
/** What only some tasks have. See server/extras.ts. */
export interface ExtraInput {
  persistent: boolean; partnerId: string | null; rotation: string[]; goal: { what: "steps" | "exercise" | "sleep"; amount: number } | null; minutes: number | null;
  /** The time of day it can be done from, HH:MM. Older servers leave it out. */
  startTime?: string | null;
  /** How many days before the day it's due it starts. Older servers leave it out. */
  startDays?: number;
}
export interface Tag { id: string; name: string }
export interface Extras extends ExtraInput {
  tag: Tag | null; evidence: { text: string; verified: boolean; at: string } | null;
  /** The due time its start goes by. Older servers leave it out. */
  startDue?: string | null;
}
export const NO_EXTRAS: Extras = { persistent: false, partnerId: null, rotation: [], goal: null, minutes: null, startTime: null, startDays: 0, tag: null, evidence: null };
export interface Task extends Extras {
  id: string; title: string; notes: string; due: string | null; firstDue: string | null; latestDue: string | null; repeat: Repeat | null;
  size: Size; proof: Proof; standard: string; place: Place | null; ownerId: string; creatorId: string;
  status: "open" | "done" | "missed" | "skipped"; opensAt: string | null; closedAt: string | null;
  /** When its timer was started. */
  timerAt?: string | null;
  locked: boolean; unlockAt: string | null; unlockAsked?: string | null; maxSnooze: number | null; strictness: string; cameraOnly: boolean;
  steps: Step[]; before: Photo | null; after: Photo | null; points: number; run: number; snoozed: number;
  /** When the next runs of a repeating task are due, over four weeks. */
  upcoming?: string[];
}
export interface Settings {
  lockNew: boolean; maxSnooze: number | null; strictness: string; cameraOnly: boolean; detail: string; photos: string; remindBefore: number;
  persist: "none" | "locked" | "all"; partnerId: string | null; weeklyReview: boolean;
  /** Older servers leave it out. */
  partnerShop?: boolean; partnerTrusted?: boolean;
}
/** What someone asks the partner they trust to agree to: another partner, nobody, or the same one without the trust. */
export interface PartnerAsk { userId: string; partnerId: string; toId: string | null; trusted: boolean; askedAt: string }
/** A task as a trusted partner sees it. */
export interface TrustedTask extends Pick<Task, "id" | "title" | "due" | "repeat" | "locked" | "snoozed" | "status" | "closedAt" | "points"> { steps: { done: number; total: number } }
/** Someone else's task that this person is the partner for. */
export interface PartnerTask extends Pick<Task, "id" | "title" | "due" | "ownerId" | "creatorId" | "locked" | "points"> { unlockAsked: string | null }
/** A task this person takes turns at, when it's someone else's turn. */
export type OthersTurn = Pick<Task, "id" | "title" | "due" | "ownerId" | "rotation">;
export interface State {
  /** Not there in a list kept from before the server sent them. */
  counting?: PartnerTask[]; turns?: OthersTurn[]; news?: Array<{ id: number; title: string; body: string }>;
  /** Who trusts this person as their partner, what they ask, and what this person asked their own. */
  trustedBy?: string[]; partnerAsks?: PartnerAsk[]; partnerAsked?: PartnerAsk | null;
  /** Agents that were disconnected. Only their names are still of use. */
  former?: Array<{ id: string; name: string }>;
  me: string; people: Array<{ id: string; name: string }>; settings: Settings; places: Place[]; tags?: Tag[];
  open: Task[]; given: Task[]; closed: Task[]; problem: string | null;
  /** Points left to spend, and how many rewards others are waiting for. Older servers leave them out. */
  balance?: number; toGive?: number;
}
export interface TaskBody extends Partial<ExtraInput> {
  id: string; title: string; notes: string; due: string | null; repeat: Repeat | null; size: Size; proof: Proof; standard: string;
  placeId: string | null; tagId?: string | null; ownerId?: string; timeZone: string; steps: Array<Pick<Step, "id" | "title" | "needsPhoto" | "fromPhoto">>;
}
/** A change on its way to the server. */
export interface Op {
  id: string; me: string; at: number; taskId: string; title: string; method: "POST" | "PUT" | "DELETE"; path: string;
  body?: unknown;
  photo?: { uri: string; source: Source; device: string; signature: string };
}
export interface Problem { taskId: string; title: string; message: string }

export const photoProof = (t: Pick<Task, "proof">) => t.proof === "photo" || t.proof === "before_after";
/** Whether a new task keeps reminding, when nobody said. */
export const persistNew = (v: Settings) => v.persist === "all" || (v.persist === "locked" && v.lockNew);
/** Whether it can't be done yet. */
export const early = (t: Pick<Task, "opensAt">) => t.opensAt !== null && Date.parse(t.opensAt) > Date.now();
export const time = (iso: string | null) => (iso ? Date.parse(iso) : Infinity);

export function withChanges(state: State, ops: Op[]): State {
  if (!ops.length) return state;
  const view = structuredCopy(state);
  for (const op of ops) apply(view, op);
  view.open.sort((a, b) => time(a.due) - time(b.due));
  view.given.sort((a, b) => time(a.due) - time(b.due));
  return view;
}
const structuredCopy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function apply(view: State, op: Op): void {
  const [what, id, action, sub, last] = op.path.split("/");
  if (what !== "tasks") return;
  const put = (t: Task) => (t.ownerId === view.me ? view.open : view.given).push(t);
  const placeOf = (placeId: string | null, was: Task | null) => (was?.place?.id === placeId ? was.place : (view.places.find((p) => p.id === placeId) ?? null));
  const tagOf = (tagId: string | null | undefined, was: Task | null) => (was?.tag && (tagId === undefined || was.tag.id === tagId) ? was.tag : (view.tags?.find((t) => t.id === tagId) ?? null));
  if (!id) {
    const { steps, timeZone: _, placeId, tagId, ...fields } = op.body as TaskBody;
    const { lockNew, maxSnooze, strictness, cameraOnly } = view.settings;
    put({
      ...NO_EXTRAS, ...fields, ownerId: fields.ownerId ?? view.me, firstDue: fields.due, latestDue: null, place: placeOf(placeId, null), tag: tagOf(tagId, null), timerAt: null, creatorId: view.me, status: "open", opensAt: opensFrom(fields.due, fields.startTime, fields.startDays), closedAt: null,
      locked: lockNew, unlockAt: null, maxSnooze, strictness, cameraOnly, before: null, after: null, points: 0, run: 0, snoozed: 0,
      steps: steps.map((s) => ({ ...s, done: false, photo: null })),
    });
    return;
  }
  if (action === "agree" || action === "decline" || action === "stepdown") {
    view.counting = view.counting?.flatMap((t) => (t.id !== id ? [t] : action === "stepdown" ? [] : [{ ...t, unlockAsked: null, locked: action === "decline" }])) ?? [];
    return;
  }
  const list = [view.open, view.given, view.closed].find((l) => l.some((t) => t.id === id));
  const task = list?.find((t) => t.id === id);
  if (!list || !task) return;
  const leave = () => void list.splice(list.indexOf(task), 1);
  const close = (status: "done" | "skipped") => {
    leave();
    view.closed.unshift({ ...task, status, closedAt: new Date(op.at).toISOString() });
  };
  const local = (): Photo => ({ id: op.id, source: op.photo!.source, verified: false, check: null, uri: op.photo!.uri });
  if (op.method === "DELETE") return leave();
  if (op.method === "PUT") {
    const { steps, timeZone: _, placeId, tagId, ...fields } = op.body as TaskBody;
    leave();
    task.opensAt = opensAfter(task, fields);
    Object.assign(task, fields, { startDue: task.due === fields.due ? startBase(task) : fields.due, upcoming: [], place: placeOf(placeId, task), tag: tagOf(tagId, task), steps: steps.map((s) => ({ done: false, photo: null, ...task.steps.find((was) => was.id === s.id), ...s })) });
    put(task);
    return;
  }
  const step = action === "steps" ? task.steps.find((s) => s.id === sub) : undefined;
  if (action === "photos" && (sub === "before" || sub === "after")) task[sub] = local();
  else if (step && last === "photo") step.photo = local();
  else if (step) step.done = (op.body as { done: boolean }).done;
  else if (action === "done" || action === "checkin") close("done");
  else if (action === "timer") task.timerAt = (op.body as { running: boolean }).running ? new Date(op.at).toISOString() : null;
  else if (action === "prove") {
    task.evidence = { text: provenBy(task, (op.body as { value: string }).value), verified: false, at: new Date(op.at).toISOString() };
    close("done");
  } else if (action === "skip") close("skipped");
  else if (action === "snooze") Object.assign(task, { due: (op.body as { until: string }).until, snoozed: task.snoozed + 1, startDue: startBase(task) });
  else if (action === "handback") leave();
  else if (action === "lock") Object.assign(task, { persistent: task.persistent || (!task.locked && view.settings.persist === "locked"), locked: true, unlockAt: null, unlockAsked: null });
  else if (action === "unlock" && task.partnerId) task.unlockAsked ??= new Date(op.at).toISOString();
  else if (action === "unlock") task.unlockAt ??= new Date(op.at + 24 * 3_600_000).toISOString();
}

/** The due time a task's start goes by: not one it was put off to. */
export const startBase = (t: Pick<Task, "due" | "firstDue" | "snoozed" | "startDue">) => t.startDue ?? (t.snoozed ? t.firstDue : t.due);
/** When a task can be done from after an edit. Putting it off doesn't move that. See edit() in server/store.ts. */
export function opensAfter(task: Pick<Task, "due" | "firstDue" | "repeat" | "snoozed" | "startTime" | "startDays" | "startDue" | "opensAt">, { due, repeat, startTime, startDays }: Pick<Task, "due" | "repeat" | "startTime" | "startDays">): string | null {
  if (task.due !== due) return opensFrom(due, startTime, startDays);
  if (task.repeat !== repeat) return opensFrom(startBase(task), startTime, startDays);
  if ((task.startTime ?? null) === (startTime ?? null) && (task.startDays ?? 0) === (startDays ?? 0)) return task.opensAt;
  const opens = opensFrom(startBase(task), startTime, startDays);
  // It may be waiting for the last run's due time, which only the server knows
  return repeat && task.opensAt && (!opens || opens < task.opensAt) ? task.opensAt : opens;
}

/** The times a task can be put off to. Days keep the time of day it was due. */
export function snoozes(task: Task, now = Date.now()): Date[] {
  if (!task.due) return [];
  const due = new Date(task.due), later = new Date(Math.max(now, due.getTime()));
  const inHours = (n: number) => new Date(later.getTime() + n * 3_600_000);
  const inDays = (n: number) => new Date(later.getFullYear(), later.getMonth(), later.getDate() + n, due.getHours(), due.getMinutes());
  const own = task.maxSnooze === null || !task.firstDue ? Infinity : Date.parse(task.firstDue) + task.maxSnooze * 3_600_000;
  const limit = Math.min(time(task.latestDue), own);
  const times = [inHours(1), inHours(3), inDays(1), inDays(3), inDays(7)].filter((t) => t.getTime() <= limit);
  if (limit < Infinity && limit > later.getTime() + 60_000 && !times.some((t) => t.getTime() === limit)) times.push(new Date(limit));
  return times;
}
