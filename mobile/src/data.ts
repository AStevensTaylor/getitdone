// The phone's copy of everything: the last list from the server, and the changes it hasn't had yet. All changes go
// through the queue here, online or not, and are sent in order.

import * as Crypto from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import { FileSystemUploadType, uploadAsync } from "expo-file-system/legacy";
import kv from "expo-sqlite/kv-store";
import { useSyncExternalStore } from "react";
import DeviceKey from "../modules/device-key";
import { withChanges, type Op, type Problem, type Source, type State, type Task } from "./model";
import { tellNews } from "./news";
import { computer } from "./platform";
import { remind } from "./reminders";
import { timeZone } from "./when";
import { showOnWidget } from "./widget";

const load = <T>(key: string, fallback: T): T => {
  const text = kv.getItemSync(key);
  return text === null ? fallback : (JSON.parse(text) as T);
};
const save = (key: string, value: unknown) => kv.setItemSync(key, JSON.stringify(value));

export interface Snapshot {
  server: string;
  state: State | null;
  /** What to show: the list with the waiting changes made. */
  view: State | null;
  waiting: number;
  problems: Problem[];
  offline: boolean;
  /** Something other than being offline. */
  error: string | null;
}

let ops = load<Op[]>("ops", []);
let now: Snapshot = make({ server: load("server", ""), state: load("state", null), problems: load("problems", []), offline: false, error: null });
const listeners = new Set<() => void>();
showOnWidget(now.view);

function make(s: Omit<Snapshot, "view" | "waiting">): Snapshot {
  const mine = ops.filter((o) => o.me === s.state?.me);
  return { ...s, waiting: mine.length, view: s.state && withChanges(s.state, mine) };
}
function update(part: Partial<Omit<Snapshot, "view" | "waiting">>) {
  now = make({ ...now, ...part });
  for (const key of ["server", "state", "problems"] as const) if (key in part) save(key, part[key]);
  for (const l of listeners) l();
  showOnWidget(now.view);
}
export const snapshot = () => now;
export const useData = () => useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), snapshot);
export const dismissProblems = () => update({ problems: [] });

export class ApiError extends Error {
  /** 0: the server couldn't be reached. */
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const QUICK = 8_000;
const SLOW = 180_000;

/** Ask the server something directly. Only for what can't wait in the queue. */
export async function api<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  let res: Response, data: unknown;
  const slow = path === "plan" || path.endsWith("breakdown");
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), slow ? SLOW : path === "now" ? 25_000 : QUICK);
  try {
    res = await fetch(`${now.server}/api/${path}`, {
      method,
      headers: { "x-getitdone": "1", "x-time-zone": timeZone(), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: stop.signal,
    });
    data = await res.json();
  } catch {
    throw new ApiError(0, "This needs a connection to your server. Is Tailscale on?");
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? "Something went wrong.");
  return data as T;
}

async function send(op: Op): Promise<State> {
  const headers = { "x-op": op.id, "x-me": op.me, "x-at": String(op.at) };
  if (!op.photo) return api(op.method, op.path, op.body, headers);
  const { uri, source, device, signature } = op.photo;
  let res;
  try {
    res = await uploadAsync(`${now.server}/api/${op.path}`, uri, {
      httpMethod: "POST",
      uploadType: FileSystemUploadType.BINARY_CONTENT,
      headers: { ...headers, "x-getitdone": "1", "content-type": "image/jpeg", "x-source": source, "x-device": device, "x-signature": signature },
    });
  } catch {
    throw new ApiError(0, "The photo couldn't be sent.");
  }
  let data: { error?: string };
  try {
    data = JSON.parse(res.body) as { error?: string };
  } catch {
    throw new ApiError(503, "The server isn't answering.");
  }
  if (res.status >= 300) throw new ApiError(res.status, data.error ?? "Something went wrong.");
  return data as State;
}

/** Worth trying again later, as it says nothing about the change itself. */
const isTemporary = (status: number) => status === 0 || status === 401 || status === 408 || status === 429 || status >= 500;

let syncing: Promise<void> | null = null;
let again = false;
/** Send what's waiting, then fetch the current list. */
export function sync(): Promise<void> {
  if (!now.server) return Promise.resolve();
  if (syncing) again = true;
  syncing ??= run().finally(() => (syncing = null));
  return syncing;
}
async function run() {
  do {
    again = false;
    try {
      // Also finds out quickly whether the server is there, before a photo is given minutes to go
      const list = await api<State>("GET", "tasks");
      if (now.state && list.me !== now.state.me) update({ state: list });
      for (const op of ops.filter((o) => o.me === list.me)) {
        let state: State | null = null;
        try {
          state = await send(op);
        } catch (e) {
          if (!(e instanceof ApiError) || isTemporary(e.status)) throw e;
          // Once one change to a task is refused, those after it usually are too: the first says why
          if (!now.problems.some((p) => p.taskId === op.taskId)) update({ problems: [...now.problems, { taskId: op.taskId, title: op.title, message: e.message }] });
        }
        ops = ops.filter((o) => o.id !== op.id);
        save("ops", ops);
        if (op.photo) forget(op.photo.uri);
        update(state ? { state } : {});
      }
      update({ state: await api<State>("GET", "tasks"), offline: false, error: null });
      if (!computer) void verify();
    } catch (e) {
      const offline = !(e instanceof ApiError) || e.status === 0;
      update({ offline, error: offline ? null : (e as Error).message });
    }
    if (now.state) await tellNews(now.state).catch((e: unknown) => console.warn("News:", e));
    if (now.view) await remind(now.view).catch((e: unknown) => console.warn("Reminders:", e));
  } while (again);
}

function forget(uri: string) {
  try {
    new File(uri).delete();
  } catch {
    // Gone already
  }
}

type Change = Pick<Op, "method" | "path" | "body">;
type About = { id: string; title: string };

function queue(task: About, change: Change & Partial<Op>) {
  const op: Op = { id: Crypto.randomUUID(), me: now.state!.me, at: Date.now(), taskId: task.id, title: task.title, ...change };
  ops = [...ops, op];
  save("ops", ops);
  update({});
  void sync();
}
export const change = (task: About, method: Op["method"], path: string, body?: unknown) => queue(task, { method, path, body });

export interface Shot {
  uri: string;
  source: Source;
  at: number;
}
/** Queue a photo for a task: `slot` says what for, such as "photos/after". */
export async function sendPhoto(task: About, slot: string, shot: Shot): Promise<void> {
  const path = `tasks/${task.id}/${slot}`;
  const folder = new Directory(Paths.document, "outbox");
  if (!folder.exists) folder.create({ intermediates: true });
  // Out of the cache, which Android may clear before there's a connection
  const file = new File(folder, `${Crypto.randomUUID()}.jpg`);
  await new File(shot.uri).copy(file);
  const signed = await DeviceKey.signPhoto(file.uri, shot.source, String(shot.at), path);
  queue(task, { method: "POST", path, at: shot.at, photo: { uri: file.uri, source: shot.source, ...signed } });
  // No cache there that's cleared by itself
  if (computer) new File(shot.uri).delete();
}

/** Finish a task with proof that isn't a photo, signed by this phone. See server/proof.ts. */
export async function prove(task: About, kind: string, value: string): Promise<void> {
  const at = Date.now(), path = `tasks/${task.id}/prove`;
  const signed = await DeviceKey.signProof(kind, value, String(at), path);
  queue(task, { method: "POST", path, at, body: { kind, value, ...signed } });
}

/** Show the server that this phone's key is held in its hardware. Once is enough. */
async function verify() {
  const done = load<string>("verified", "");
  if (done === now.server || load("verifyAfter", 0) > Date.now()) return;
  save("verifyAfter", Date.now() + 24 * 3_600_000);
  try {
    // A new key would leave photos that are waiting signed by the old one, which is fine: each carries its own
    const { challenge } = await api<{ challenge: string }>("POST", "challenge");
    await api("POST", "device", { chain: await DeviceKey.attest(challenge) });
    save("verified", now.server);
    save("verifyProblem", null);
  } catch (e) {
    save("verifyProblem", (e as Error).message);
  }
}
export const verification = () => (load("verified", "") === now.server ? { ok: true, why: null } : { ok: false, why: load<string | null>("verifyProblem", null) });

/** Connect to a server. Fails when it isn't one, or doesn't know who this is. */
export async function connect(address: string): Promise<void> {
  const typed = address.trim().replace(/\/+$/, "");
  const server = /^https?:\/\//.test(typed) ? typed : `https://${typed}`;
  const before = now.server;
  update({ server });
  try {
    update({ state: await api<State>("GET", "tasks"), offline: false, error: null });
    void sync();
  } catch (e) {
    update({ server: before });
    throw e;
  }
}
export const setState = (state: State) => update({ state });
/** This person's changes that the server hasn't had yet. */
export const waitingOps = () => ops.filter((o) => o.me === now.state?.me);
export const isMine = (t: Task) => t.ownerId === now.state?.me;
export const isManaged = (t: Task) => t.creatorId === now.state?.me;
export const personName = (id: string) => (id === now.state?.me ? "you" : ([...(now.state?.people ?? []), ...(now.state?.former ?? [])].find((p) => p.id === id)?.name ?? "someone"));
