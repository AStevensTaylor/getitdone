// @ts-check
// The page. What it shows is the last list the server sent, with the changes that haven't reached the server yet applied
// on top. Every change goes through the queue in outbox.js, online or not.

import { setUpRewards } from "./rewards.js";
import { applyPartner, askedText, peopleCards, peopleFields, taskLine, turnText } from "/people.js";
import { setUpCalendar } from "/calendar.js";
import { setUpNow } from "/now.js";
import { linked } from "./links.js";
import { showReview } from "./review.js";
import { putOff } from "./snooze.js";
import { applyProof, applyTimer, asks, finishedWith, PROOFS, runTimers, setUpFields, timerButtons } from "./proofs.js";

const $ = (/** @type {string} */ s, root = document) => /** @type {any} */ (root.querySelector(s));

/** Build an element. Text always goes in as text, never as HTML. */
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

const REPEAT_TEXT = { daily: "every day", weekdays: "every weekday", weekly: "every week", fortnightly: "every two weeks", monthly: "every month" };
const STATUS_TEXT = { done: "Done", missed: "Missed", skipped: "Skipped" };

/** The last list from the server. */
let state = { me: null, people: [], open: [], given: [], closed: [], problem: null };
/** Changes the server doesn't have yet. */
let unsent = [];
let offline = false;
/** What each task is waiting for, by task id. Nothing else can be done with it meanwhile. */
const busy = new Map();
/** The last error per task id, shown on its card. */
const errors = new Map();
let pollTimer = 0;

/** Sent along so that the server knows when it's night here, and Sunday evening. */
const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Ask the server something directly. Only for what can't wait in the queue. */
async function api(method, path, body) {
  let res;
  try {
    res = await fetch(`/api/${path}`, {
      method,
      headers: { "x-time-zone": timeZone(), ...(method === "GET" ? {} : { "x-getitdone": "1" }), ...(body ? { "content-type": "application/json" } : {}) },
      body: body && JSON.stringify(body),
      // Only the model is slow
      signal: AbortSignal.timeout(method === "POST" && (path === "plan" || path === "suggest" || path.endsWith("breakdown")) ? 180_000 : path === "now" ? 25_000 : Outbox.ANSWER_MS),
    });
  } catch {
    throw Object.assign(new Error("This needs a connection to the server."), { offline: true });
  }
  const data = await res.json().catch(() => null);
  if (!data) throw Object.assign(new Error("The server isn't answering."), { offline: true });
  if (!res.ok) throw new Error(data.error);
  return data;
}

/** Queue a change, show it straight away, and send it if possible. */
async function change(task, method, path, body, headers) {
  errors.delete(task.id);
  const op = { id: crypto.randomUUID(), me: state.me, at: Date.now(), taskId: task.id, title: task.title, method, path, body, ...headers };
  await Outbox.add(op);
  unsent = [...unsent, op];
  render();
  // Asks the browser to send it later, even if the app is closed by then
  navigator.serviceWorker?.ready.then((r) => /** @type {any} */ (r).sync?.register("outbox")).catch(() => {});
  navigator.storage?.persist?.().catch(() => {});
  void sync();
}

let syncing = null;
let syncAgain = false;
/** Send what's waiting, then fetch the current list. */
function sync() {
  if (syncing) syncAgain = true;
  syncing ??= (async () => {
    do {
      syncAgain = false;
      try {
        await Outbox.flush();
        const next = await api("GET", "tasks");
        // Someone else is signed in on this device now, and may have changes of their own waiting
        if (state.me && next.me !== state.me) syncAgain = true;
        await Outbox.set("state", next);
        offline = false;
        banner(null);
        void forgetPhotos(next);
      } catch (e) {
        offline = Boolean(e.offline);
        banner(offline ? null : e.message);
      }
      await load();
      render();
    } while (syncAgain);
  })().finally(() => (syncing = null));
  return syncing;
}

/** Read the list and the queue from the device. */
async function load() {
  state = (await Outbox.get("state")) ?? state;
  unsent = (await Outbox.all()).filter((op) => op.me === state.me);
  showProblems((await Outbox.get("problems")) ?? []);
}

/** Delete this device's copies of photos that are gone from the list. */
async function forgetPhotos(list) {
  if (!("caches" in window)) return;
  const listed = new Set([...list.open, ...list.given, ...list.closed].flatMap((t) => [t.before, t.after, ...t.steps.map((s) => s.photo)]).map((p) => p && `/api/photos/${p.id}`));
  const cache = await caches.open("photos");
  for (const req of await cache.keys()) if (!listed.has(new URL(req.url).pathname)) await cache.delete(req);
}

function banner(message) {
  $("#banner").hidden = !message;
  $("#banner").textContent = message ?? "";
}

/** Changes the server refused, until the person has seen them. */
function showProblems(problems) {
  $("#problems").hidden = problems.length === 0;
  $("#problems ul").replaceChildren(...problems.map((p) => el("li", { textContent: `${p.title}: ${p.message}` })));
}

// ---- Changes the server doesn't have yet ----

/** Photos in the queue, as addresses the page can show, by change id. */
const localPhotos = new Map();
function localPhoto(op) {
  if (!localPhotos.has(op.id)) localPhotos.set(op.id, URL.createObjectURL(op.body));
  return { id: op.id, src: localPhotos.get(op.id), source: op.headers?.["x-source"] ?? null, check: null, unsent: true };
}

/** The list as it will be once the queue has gone. */
function current() {
  for (const [id, url] of localPhotos) {
    if (unsent.some((op) => op.id === id)) continue;
    URL.revokeObjectURL(url);
    localPhotos.delete(id);
  }
  if (!unsent.length) return state;
  const view = structuredClone(state);
  for (const op of unsent) apply(view, op);
  const byDue = (a, b) => (a.due ? Date.parse(a.due) : Infinity) - (b.due ? Date.parse(b.due) : Infinity);
  view.open.sort(byDue);
  view.given.sort(byDue);
  return view;
}

/** What a new task takes from the settings. */
const placeOf = (view, task, id) => (task?.place?.id === id ? task.place : (view.places?.find((p) => p.id === id) ?? null));
const tagOf = (view, task, id) => (task?.tag?.id === id ? task.tag : (view.tags?.find((t) => t.id === id) ?? null));
const rules = (s) => ({ locked: s?.lockNew ?? false, maxSnooze: s?.maxSnooze ?? null, strictness: s?.strictness ?? "normal", cameraOnly: s?.cameraOnly ?? false });

/** Whether a new task keeps reminding, when nobody said. */
const persistNew = (s) => s?.persist === "all" || (s?.persist === "locked" && s.lockNew);

/** What only some tasks have. See server/extras.ts. */
const NO_EXTRAS = { persistent: false, partnerId: null, rotation: [], goal: null, minutes: null, startTime: null, startDays: 0, startDue: null, tag: null, evidence: null };

function apply(view, op) {
  const [what, id, action, sub, last] = op.path.split("/");
  if (what !== "tasks") return;
  const place = (task) => view[task.ownerId === view.me ? "open" : "given"].push(task);
  if (!id) {
    const { steps, timeZone: _, ...fields } = op.body;
    return place({
      ...NO_EXTRAS, ...fields, ...rules(view.settings), upcoming: [], firstDue: fields.due, latestDue: null, checkIn: null, points: 0, run: 0, snoozed: 0, place: placeOf(view, null, fields.placeId), tag: tagOf(view, null, fields.tagId), timerAt: null, ownerId: fields.ownerId ?? view.me, creatorId: view.me, status: "open", opensAt: opensFrom(fields.due, fields.startTime, fields.startDays), closedAt: null, unlockAt: null, before: null, after: null,
      steps: steps.map((s) => ({ ...s, done: false, photo: null })),
    });
  }
  if (applyPartner(view, op)) return;
  const list = [view.open, view.given, view.closed].find((l) => l.some((t) => t.id === id));
  if (!list) return;
  const task = list.find((t) => t.id === id);
  const leave = () => list.splice(list.indexOf(task), 1);
  const close = (status) => {
    leave();
    view.closed.unshift({ ...task, status, closedAt: new Date(op.at).toISOString() });
  };
  if (op.method === "DELETE") return leave();
  if (op.method === "PUT") {
    const { steps, timeZone: _, ...fields } = op.body;
    leave();
    task.opensAt = opensAfter(task, fields);
    Object.assign(task, fields, { startDue: task.due === fields.due ? startBase(task) : fields.due, upcoming: [], place: placeOf(view, task, fields.placeId), tag: tagOf(view, task, fields.tagId), steps: steps.map((s) => task.steps.find((was) => was.id === s.id && Object.assign(was, s)) ?? { ...s, done: false, photo: null }) });
    return place(task);
  }
  const step = action === "steps" && task.steps.find((s) => s.id === sub);
  if (action === "photos") task[sub] = localPhoto(op);
  else if (step && last === "photo") step.photo = localPhoto(op);
  else if (step) step.done = op.body.done;
  else if (action === "done" || action === "checkin") close("done");
  else if (action === "timer") applyTimer(task, op);
  else if (action === "prove") (applyProof(task, op), close("done"));
  else if (action === "skip") close("skipped");
  else if (action === "snooze") Object.assign(task, { due: op.body.until, snoozed: (task.snoozed ?? 0) + 1, startDue: startBase(task) });
  else if (action === "handback") leave();
  else if (action === "lock") Object.assign(task, { persistent: task.persistent || (!task.locked && view.settings?.persist === "locked"), locked: true, unlockAt: null, unlockAsked: null });
  else if (action === "unlock" && task.partnerId) task.unlockAsked ??= new Date(op.at).toISOString();
  else if (action === "unlock" && !task.unlockAt) Object.assign(task, { unlockAt: new Date(op.at + 24 * 3_600_000).toISOString(), unlockUnsent: true });
}

const person = (id) => (id === state.me ? "you" : ([...state.people, ...(state.former ?? [])].find((p) => p.id === id)?.name ?? "someone"));

// ---- Dates ----

const startOfDay = (offset = 0) => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset).getTime();
};
function when(iso) {
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const t = d.getTime();
  if (t >= startOfDay(-1) && t < startOfDay()) return `yesterday ${time}`;
  if (t >= startOfDay() && t < startOfDay(1)) return `today ${time}`;
  if (t >= startOfDay(1) && t < startOfDay(2)) return `tomorrow ${time}`;
  return `${d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })} ${time}`;
}
/**
 * When a task can be done from: `startTime`, `startDays` days before the day it's due, or a day earlier if that isn't
 * before it's due. The server's `opensAt` has the last word.
 */
function opensFrom(due, startTime, startDays = 0) {
  if (!due || !startTime) return null;
  const end = new Date(due), [hour, minute] = startTime.split(":").map(Number);
  const at = (days) => new Date(end.getFullYear(), end.getMonth(), end.getDate() - days, hour, minute);
  return (at(startDays) < end ? at(startDays) : at(startDays + 1)).toISOString();
}
/** The due time a task's start goes by: not one it was put off to. */
const startBase = (task) => task.startDue ?? (task.snoozed ? task.firstDue : task.due);
/** When a task can be done from after an edit. Putting it off doesn't move that. See edit() in server/store.ts. */
function opensAfter(task, { due, repeat, startTime, startDays }) {
  if (task.due !== due) return opensFrom(due, startTime, startDays);
  if (task.repeat !== repeat) return opensFrom(startBase(task), startTime, startDays);
  if ((task.startTime ?? null) === (startTime ?? null) && (task.startDays ?? 0) === (startDays ?? 0)) return task.opensAt;
  const opens = opensFrom(startBase(task), startTime, startDays);
  // It may be waiting for the last run's due time, which only the server knows
  return repeat && task.opensAt && (!opens || opens < task.opensAt) ? task.opensAt : opens;
}
/** A date as the value of a datetime-local field. */
const localValue = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

// ---- Drawing ----

const photoProof = (task) => task.proof === "photo" || task.proof === "before_after";
/** Whether the server is working on one of its photos. */
const waiting = (task) => (photoProof(task) && [task.before, task.after].some((p) => p && !p.check && !p.unsent)) || task.steps.some((s) => s.photo && !s.photo.check && !s.photo.unsent);
/** Steps that hold up finishing the task: they need a photo, and none is in or being checked. */
const unproved = (task) => task.steps.filter((s) => s.needsPhoto && !s.done && (!s.photo || s.photo.check));

function render() {
  // Keep closed tasks the person has opened as they were
  const expanded = new Set([...document.querySelectorAll("details[open]")].map((d) => /** @type {HTMLElement} */ (d).dataset.id));
  const view = current();
  const now = Date.now();
  const late = [], today = [], later = [], anytime = [];
  for (const t of view.open) {
    if (!t.due) anytime.push(t);
    else if (Date.parse(t.due) < now) late.push(t);
    else if (Date.parse(t.due) < startOfDay(1) && !tooEarly(t)) today.push(t);
    else later.push(t);
  }
  const others = peopleCards({ el, change, manage, see: (id) => void showPerson(id), when, person, me: state.me });
  const asks = state.partnerAsks ?? [];
  const trusting = (state.trustedBy ?? []).map((id) => ({ id, ask: asks.find((a) => a.userId === id) }));
  const group = (title, tasks, draw = card) => (tasks.length ? el("section", {}, el("h2", { textContent: title }), tasks.map(draw)) : null);
  $("#main").replaceChildren(
    ...[
      view.open.length ? null : el("p", { className: "empty", textContent: state.me ? "Nothing to do. Add a task to get started." : "Connect to the server once to get started." }),
      group("Overdue", late),
      group("Today", today),
      group("Any time", anytime),
      group("Coming up", later),
      group("Given to others", view.given),
      group("People counting on you", [...trusting, ...(view.counting ?? [])], (x) => ("title" in x ? others.partner(x) : others.trusting(x))),
      group("Someone else's turn", view.turns ?? [], others.turn),
      group("Finished", view.closed, (t) => closedRow(t, expanded.has(t.id))),
    ].filter((n) => n !== null),
  );
  showBalance();
  $("#new").hidden = !state.me;
  $("#top").hidden = !view.open.length;
  $("#footer").hidden = !state.me;
  $("#me").textContent = state.people.length > 1 ? `Signed in as ${state.people.find((p) => p.id === state.me)?.name}` : "";
  const count = `${unsent.length} ${unsent.length === 1 ? "change is" : "changes are"}`;
  $("#offline").hidden = !offline;
  $("#offline").textContent = unsent.length ? `You're offline. ${count} saved here and will be sent when you're back.` : "You're offline. You can carry on, and it will catch up when you're back.";
  clearTimeout(pollTimer);
  const delay = offline ? 30_000 : [...state.open, ...state.given].some(waiting) ? (state.problem ? 30_000 : 3_000) : 60_000;
  pollTimer = window.setTimeout(() => (document.hidden ? null : sync()), delay);
}

function meta(task) {
  const late = task.status === "open" && task.due && Date.parse(task.due) < Date.now();
  const parts = [];
  if (task.due) parts.push(el("span", { className: late ? "late" : "", textContent: `Due ${when(task.due)}` }));
  if (task.repeat) parts.push(el("span", { textContent: `${parts.length ? ", " : ""}${REPEAT_TEXT[task.repeat]}` }));
  const who = task.ownerId !== state.me ? `For ${person(task.ownerId)}` : task.creatorId !== state.me ? `From ${person(task.creatorId)}` : null;
  const lock = task.status === "open" && task.locked && (task.unlockAsked ? `Waiting for ${person(task.partnerId)} to agree to unlock it` : !task.unlockAt ? "Locked" : task.unlockUnsent && offline ? "Unlocks 24 hours after you're back online" : `Unlocks ${when(task.unlockAt)}`);
  const run = task.run > 1 && `${task.run} in a row`;
  for (const extra of [who, lock, run]) if (extra) parts.push(el("span", { textContent: `${parts.length ? ", " : ""}${parts.length ? extra[0].toLowerCase() + extra.slice(1) : extra}` }));
  return parts.length ? el("p", { className: "meta" }, parts) : null;
}

const SOURCE_TEXT = { camera: "taken in the app", screenshot: "screenshot", existing: "existing photo" };
const photoSrc = (photo) => photo.src ?? `/api/photos/${photo.id}`;

function photos(task) {
  const figure = (label, photo) => {
    if (!photo) return null;
    const src = photoSrc(photo);
    const img = el("img", { src, alt: `${label} photo of ${task.title}`, loading: "lazy" });
    return el("figure", {}, el("button", { className: "plain", type: "button", onclick: () => view(src, img.alt) }, img), el("figcaption", { textContent: `${label}: ${SOURCE_TEXT[photo.source] ?? "unknown source"}${photo.verified ? ", verified phone" : ""}` }));
  };
  return task.before || task.after ? el("div", { className: "photos" }, figure("Before", task.before), figure("After", task.after)) : null;
}

/** What the photo check said, or that it's still to come. */
function result(task) {
  const photo = task.after ?? task.before;
  if (!photo || !photoProof(task)) return null;
  return verdict(task, photo, photo === task.before ? ["Before photo saved.", "That before photo won't work."] : undefined);
}

function verdict(task, photo, [passed, failed] = ["Passed.", "Not done yet."]) {
  if (photo.unsent) return el("p", { className: "result soft", textContent: offline ? "Saved here. It will be sent and checked when you're back online." : "Sending photo…" });
  if (!photo.check) {
    if (task.status !== "open") return null;
    return el("p", { className: "result soft", textContent: state.problem ? `Waiting to be checked. ${state.problem} It will be checked as soon as it can.` : "Checking your photo…" });
  }
  const { reason, missing } = photo.check;
  const pass = photo.check.verdict === "pass";
  const label = pass ? passed : failed;
  return el("div", {},
    el("p", { className: "result" }, el("b", { className: pass ? "pass" : "fail", textContent: label }), ` ${reason}`),
    !pass && missing.length > 0 && el("ul", { className: "missing" }, missing.map((m) => el("li", { textContent: m }))),
  );
}

const isMine = (task) => task.ownerId === state.me;
const isManaged = (task) => task.creatorId === state.me;

function steps(task) {
  if (!task.steps.length) return null;
  const done = task.steps.filter((s) => s.done).length;
  return el("div", { className: "steps" },
    el("p", { className: "soft", textContent: `Steps: ${done} of ${task.steps.length} done` }),
    el("ul", {}, task.steps.map((s) => {
      const box = el("input", { type: "checkbox", checked: s.done, disabled: s.needsPhoto || !isMine(task) || task.status !== "open" || busy.has(task.id) });
      box.onchange = () => change(task, "POST", `tasks/${task.id}/steps/${s.id}`, { done: box.checked });
      return el("li", {}, el("label", {}, box, el("span", {}, linked(s.title))), s.needsPhoto && stepProof(task, s));
    })),
  );
}

/** A step's own photo, what the check said about it, and the button to take one. */
function stepProof(task, step) {
  const canTake = isMine(task) && task.status === "open" && !step.done && !tooEarly(task) && (!step.photo || step.photo.check) && (task.proof !== "before_after" || task.before);
  const alt = `Photo of ${step.title}`;
  const src = step.photo && photoSrc(step.photo);
  return el("div", { className: "proof" },
    src && el("button", { type: "button", className: "plain", onclick: () => view(src, alt) }, el("img", { src, alt, loading: "lazy" })),
    el("div", {},
      step.photo && el("p", { className: "soft", textContent: SOURCE_TEXT[step.photo.source] ? `Photo: ${SOURCE_TEXT[step.photo.source]}` : "Photo from an unknown source" }),
      step.photo && verdict(task, step.photo),
      !step.photo && !step.done && !canTake && el("p", { className: "soft", textContent: "Needs a photo" }),
      canTake && el("button", { type: "button", disabled: busy.has(task.id), textContent: step.photo ? "Retake step photo" : "Take step photo", onclick: () => take(task, `steps/${step.id}/photo`) }),
    ),
  );
}

const tooEarly = (task) => task.opensAt && Date.parse(task.opensAt) > Date.now();

/** Where this device is. */
const position = () =>
  new Promise((done, fail) => {
    if (!navigator.geolocation) return fail(new Error("This browser can't tell where you are."));
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => done({ lat: coords.latitude, lon: coords.longitude, accuracy: coords.accuracy }),
      (e) => fail(new Error(e.code === 1 ? "Allow location for this app in your browser's settings, then try again." : "Your device can't tell where you are right now. Try again near a window or outside.")),
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 0 },
    );
  });

const checkIn = (task) =>
  during(task, "Finding where you are…", async () => {
    const body = await position();
    // With a connection, the server answers straight away whether that's close enough. Without one, that comes later.
    await change(task, "POST", `tasks/${task.id}/checkin`, body);
  });

async function breakDown(task) {
  const left = task.steps.filter((s) => !s.done).length;
  if (left && !confirm("Replace the steps you haven't ticked with new ones?")) return;
  await during(task, "Working out the steps…", async () => {
    // The server needs what's been done so far to work out the rest
    await sync();
    await api("POST", `tasks/${task.id}/breakdown`);
    await sync();
  });
}

/** Do something slow for one task, saying so on its card. */
async function during(task, message, work) {
  busy.set(task.id, message);
  errors.delete(task.id);
  render();
  try {
    await work();
  } catch (e) {
    errors.set(task.id, e.message);
  }
  busy.delete(task.id);
  render();
}

const canBreakDown = (task) => isMine(task) && !busy.has(task.id) && !tooEarly(task) && !((task.locked || !isManaged(task)) && task.steps.some((s) => !s.done)) && (!task.after || task.after.check?.verdict === "fail");

function card(task) {
  const mine = isMine(task);
  const fixed = task.locked || !isManaged(task);
  const early = tooEarly(task);
  const blocked = unproved(task).length > 0;
  const button = (textContent, onclick, className = "") => el("button", { type: "button", textContent, onclick, className, disabled: busy.has(task.id) });
  const buttons = [];
  if (!mine) {
    const sent = task.timerAt || task.before || task.after || task.steps.some((s) => s.done || s.photo);
    buttons.push(el("span", { className: "soft", textContent: sent ? "Started" : "Not started yet" }));
  } else if (busy.has(task.id)) buttons.push(el("span", { className: "soft", role: "status", textContent: busy.get(task.id) }));
  else if (early) buttons.push(el("span", { className: "soft", textContent: `Opens ${when(task.opensAt)}` }));
  else if (task.proof === "timer") buttons.push(...timerButtons(el, button, task, task.steps.some((s) => s.needsPhoto && !s.done), change));
  else if (!photoProof(task) && task.steps.some((s) => s.needsPhoto && !s.done)) buttons.push(el("span", { className: "soft", textContent: "Steps still need a photo" }));
  else if (task.proof === "none") buttons.push(button("Done", () => change(task, "POST", `tasks/${task.id}/done`), "primary"));
  else if (task.proof === "tag" || task.proof === "health") buttons.push(el("span", { className: "soft", textContent: "Finish this one in the Android app" }));
  else if (task.proof === "place") buttons.push(button("I'm here", () => checkIn(task), "primary"));
  else {
    const needsBefore = task.proof === "before_after" && !task.after && (!task.before || task.before.check?.verdict === "fail");
    if (needsBefore) buttons.push(button(task.before ? "Retake before photo" : "Take before photo", () => take(task, "photos/before"), "primary"));
    else if (blocked) buttons.push(el("span", { className: "soft", textContent: "Steps still need a photo" }));
    else if (!task.after) buttons.push(button(task.proof === "photo" ? "Take photo" : "Take after photo", () => take(task, "photos/after"), "primary"));
    else if (task.after.check?.verdict === "pass") buttons.push(el("span", { className: "soft", textContent: "Waiting for the step photos" }));
    else if (task.after.check) {
      buttons.push(button("Take another", () => take(task, "photos/after"), "primary"));
      buttons.push(button("Check again", () => change(task, "POST", `tasks/${task.id}/recheck`)));
    }
  }
  if (canBreakDown(task)) buttons.push(button(task.steps.length ? "Redo steps" : "Break it down", () => breakDown(task)));
  const more = [];
  if (mine && !isManaged(task)) more.push(button(task.rotation?.length ? "Stop taking turns" : "Hand back", () => handBack(task), "quiet"));
  if (isManaged(task)) {
    const partner = task.partnerId && person(task.partnerId);
    if (partner && task.locked) more.push(task.unlockAsked
      ? button("Withdraw request", () => change(task, "POST", `tasks/${task.id}/lock`), "quiet")
      : button("Ask to unlock", () => confirm(`${partner} has to agree to unlock this. Until then the task stays as it is. Ask now?`) && change(task, "POST", `tasks/${task.id}/unlock`), "quiet"));
    else if (task.locked && !task.unlockAt) more.push(button("Unlock", () => confirm("Unlocking takes 24 hours. Until then the task stays as it is. Start now?") && change(task, "POST", `tasks/${task.id}/unlock`), "quiet"));
    else more.push(button(task.locked ? "Keep locked" : "Lock", () => (task.locked || confirm(`Lock "${task.title}"? You won't be able to ${lockStops(task)} it until it's done. ${partner ? `Only ${partner} can agree to unlock it.` : "Unlocking takes 24 hours."}`)) && change(task, "POST", `tasks/${task.id}/lock`), "quiet"));
  }
  if (task.due && (!fixed || task.maxSnooze !== null) && snoozes(task).length) more.push(button("Snooze", () => snooze(task), "quiet"));
  if (task.repeat && !task.locked) more.push(button("Skip", () => confirm(`Skip "${task.title}" this time?`) && change(task, "POST", `tasks/${task.id}/skip`), "quiet"));
  if (!fixed) more.push(button("Edit", () => edit(task), "quiet"));
  more.push(button("Duplicate", () => duplicate(task), "quiet"));
  if (!fixed) more.push(button("Delete", () => remove(task), "quiet"));

  return el("article", { id: `task-${task.id}`, tabIndex: -1, className: "task" },
    el("h3", {}, linked(task.title)),
    meta(task),
    task.rotation?.length > 0 && el("p", { className: "soft", textContent: turnText(task, state.me, person) }),
    task.partnerId && el("p", { className: "soft", textContent: `Accountability partner: ${person(task.partnerId)}` }),
    task.notes && el("p", {}, linked(task.notes)),
    task.proof === "place" && el("p", { className: "soft", textContent: `Be at: ${task.place?.name}` }),
    asks(task) && el("p", { className: "soft", textContent: asks(task) }),
    photoProof(task) && task.standard && el("p", { className: "soft" }, linked(`Photo must show: ${task.standard}`)),
    photos(task),
    result(task),
    steps(task),
    errors.has(task.id) && el("p", { className: "error", role: "alert", textContent: errors.get(task.id) }),
    el("div", { className: "buttons" }, buttons, el("span", { className: "more" }, more)),
  );
}

function closedRow(task, open) {
  const row = el("details", { className: "closed", open },
    el("summary", {}, el("span", {}, linked(task.title)), el("span", { className: "soft", textContent: `${STATUS_TEXT[task.status]}${isMine(task) ? "" : ` by ${person(task.ownerId)}`} ${when(task.closedAt)}${task.points ? `, +${task.points}` : ""}` })),
    meta(task),
    task.notes && el("p", {}, linked(task.notes)),
    task.evidence && el("p", { className: "soft", textContent: finishedWith(task) }),
    photos(task),
    result(task),
    steps(task),
    el("div", { className: "buttons" },
      el("button", { type: "button", className: "quiet", textContent: "Duplicate", onclick: () => duplicate(task) }),
      isManaged(task) && el("button", { type: "button", className: "quiet", textContent: "Delete", onclick: () => remove(task) })),
  );
  row.dataset.id = task.id;
  return row;
}

/** What can't be done to a task once it's locked. One with a limit can still be put off that far. */
const lockStops = (task) => (task.due && !task.maxSnooze ? "change, skip, put off or delete" : "change, skip or delete");

/** The times a task can be put off to. */
function snoozes(task) {
  const now = new Date(), due = new Date(task.due);
  const later = new Date(Math.max(now.getTime(), due.getTime()));
  const inHours = (n) => new Date(later.getTime() + n * 3_600_000);
  // Days keep the time of day it was due
  const inDays = (n) => new Date(later.getFullYear(), later.getMonth(), later.getDate() + n, due.getHours(), due.getMinutes());
  const limit = Math.min(task.latestDue ? Date.parse(task.latestDue) : Infinity, task.maxSnooze === null || !task.firstDue ? Infinity : Date.parse(task.firstDue) + task.maxSnooze * 3_600_000);
  const times = [inHours(1), inHours(3), inDays(1), inDays(3), inDays(7)].filter((t) => t.getTime() <= limit);
  if (limit < Infinity && limit > later.getTime() + 60_000 && !times.some((t) => t.getTime() === limit)) times.push(new Date(limit));
  return times;
}
function snooze(task) {
  const free = isManaged(task) && !task.locked;
  putOff(
    task,
    snoozes(task).map((t) => ({ label: when(t.toISOString()), until: t.toISOString() })),
    {
      ...(canBreakDown(task) && !offline ? { breakDown: () => void breakDown(task) } : {}),
      ...(free ? { smaller: () => edit(task), drop: () => remove(task) } : {}),
      ...(isMine(task) && !isManaged(task) && !task.rotation?.length ? { handBack: () => handBack(task) } : {}),
    },
    (until, reason) => void change(task, "POST", `tasks/${task.id}/snooze`, { until, reason }),
  );
}
const handBack = (task) => confirm(task.rotation?.length ? `Stop taking turns at "${task.title}"? It goes to the next person.` : `Hand "${task.title}" back to ${person(task.creatorId)}?`) && change(task, "POST", `tasks/${task.id}/handback`);

/** Whether deleting a task deletes photos too. */
const hasPhotos = (task) => Boolean(task.before || task.after || task.steps.some((s) => s.photo));

function remove(task) {
  const what = task.status === "open" && task.repeat ? `Delete "${task.title}" and stop it repeating?` : `Delete "${task.title}"${hasPhotos(task) ? " and its photos" : ""}?`;
  if (confirm(what)) void change(task, "DELETE", `tasks/${task.id}`);
}

function view(src, alt) {
  Object.assign($("#viewer img"), { src, alt });
  $("#viewer").showModal();
}
$("#viewer button").onclick = () => $("#viewer").close();
$("#problems button").onclick = async () => {
  await Outbox.set("problems", []);
  showProblems([]);
};

// ---- Photos ----

const LONG_SIDE = 1600;
/** For a whole screen, whose text would be too small to read at that. */
const LONG_SCREEN = 2560;

/** Shrink a picture to what the model needs. Redrawing it also drops the location and other details phones store. */
async function shrink(picture, width, height, longSide = LONG_SIDE) {
  const scale = Math.min(1, longSide / Math.max(width, height));
  const canvas = el("canvas", { width: Math.round(width * scale), height: Math.round(height * scale) });
  canvas.getContext("2d").drawImage(picture, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((done) => canvas.toBlob(done, "image/jpeg", 0.88));
  if (!blob) throw new Error("That photo couldn't be prepared. Try another.");
  return blob;
}

/** Whether a picked file looks like a screenshot: by its name, or a PNG the exact size of this screen. */
function isScreenshot(file, width, height) {
  if (/screen.?shot|screen.?capture/i.test(file.name)) return true;
  const sides = [screen.width, screen.height].map((n) => Math.round(n * devicePixelRatio)).sort((a, b) => a - b);
  const own = [width, height].sort((a, b) => a - b);
  return file.type === "image/png" && own.every((n, i) => Math.abs(n - sides[i]) <= 2);
}

const base64url = (buffer) => new Uint8Array(buffer).toBase64({ alphabet: "base64url", omitPadding: true });

/** This device's keys, made on first use. The browser won't hand out the private one, not even to this page. */
async function deviceKeys() {
  let keys = await Outbox.get("keys");
  if (!keys) {
    keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    await Outbox.set("keys", keys);
  }
  return keys;
}

/** Sign a photo with where it came from, when, and what it's for. server/signature.ts checks it. */
async function sign(blob, source, at, path) {
  const { privateKey, publicKey } = await deviceKeys();
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer())).toHex();
  const message = new TextEncoder().encode(["getitdone-photo-v1", source, at, path, hash].join("\n"));
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, message);
  return { "x-source": source, "x-device": base64url(await crypto.subtle.exportKey("raw", publicKey)), "x-signature": base64url(signature) };
}

/** Phones' browsers can't capture the screen, though some say they can. */
const canCapture = Boolean(navigator.mediaDevices?.getDisplayMedia) && !/Android|iPhone|iPad/.test(navigator.userAgent);
const camera = $("#camera");
const video = $("#camera video");
const still = $("#still");
/** What the open camera is for, and the picture waiting to be used. */
let shot = null;
let facing = "environment";

async function startCamera() {
  stopCamera();
  const forShot = shot;
  $("#camera-error").textContent = "";
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 1920 }, height: { ideal: 1440 } } });
    // The dialog may have been closed while the browser was asking for permission
    if (shot !== forShot || !camera.open) return stream.getTracks().forEach((t) => t.stop());
    video.srcObject = stream;
    await video.play();
  } catch {
    if (shot === forShot) $("#camera-error").textContent = "The camera isn't available. Allow it in your browser's settings" + (shot.task.cameraOnly ? "." : `, or choose a photo${canCapture ? " or capture your screen" : ""} instead.`);
  }
  cameraButtons();
}
function stopCamera() {
  video.srcObject?.getTracks().forEach((t) => t.stop());
  video.srcObject = null;
}

/** Live view: shutter and flip. Picture taken: use it or try again. */
function cameraButtons() {
  const taken = Boolean(shot?.blob);
  video.hidden = taken || !video.srcObject;
  still.hidden = !taken;
  $("#shutter").hidden = $("#flip").hidden = taken || !video.srcObject;
  $("#pick").hidden = taken || shot?.task.cameraOnly;
  $("#capture").hidden = $("#pick").hidden || !canCapture;
  $("#use").hidden = $("#retake").hidden = !taken;
}

function take(task, path) {
  openCamera(task, (photo) => sendPhoto(task, path, photo));
}

/** Queue a photo for a task, signed for the place it goes. */
async function sendPhoto(task, path, { blob, source, at }) {
  const full = `tasks/${task.id}/${path}`;
  try {
    await change(task, "POST", full, blob, { at, headers: await sign(blob, source, at, full) });
  } catch (e) {
    errors.set(task.id, e.message);
    render();
  }
}

function openCamera(task, use) {
  shot = { task, use, blob: null, source: null, at: 0 };
  camera.showModal();
  cameraButtons();
  void startCamera();
}

function hold(blob, source) {
  Object.assign(shot, { blob, source, at: Date.now() });
  URL.revokeObjectURL(still.src);
  still.src = URL.createObjectURL(blob);
  stopCamera();
  cameraButtons();
}

$("#shutter").onclick = async () => {
  const forShot = shot;
  const blob = await shrink(video, video.videoWidth, video.videoHeight);
  if (shot === forShot && camera.open) hold(blob, "camera");
};
$("#flip").onclick = () => {
  facing = facing === "environment" ? "user" : "environment";
  void startCamera();
};
$("#retake").onclick = () => {
  shot.blob = null;
  cameraButtons();
  void startCamera();
};
$("#capture").onclick = async () => {
  const forShot = shot;
  const screen = el("video", { muted: true });
  $("#camera-error").textContent = "";
  $("#capture").disabled = true;
  try {
    // The browser asks what to capture
    screen.srcObject = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    await screen.play();
    // The first picture can come before the screen has settled
    await new Promise((done) => setTimeout(done, 700));
    const blob = await shrink(screen, screen.videoWidth, screen.videoHeight, LONG_SCREEN);
    if (shot === forShot && camera.open) hold(blob, "screenshot");
  } catch (e) {
    // Changing your mind isn't an error, but the browser doesn't tell that from being blocked
    if (shot === forShot) $("#camera-error").textContent = e.name === "NotAllowedError" ? "Nothing was captured. If you weren't asked what to capture, allow screen recording in your computer's settings." : "The screen couldn't be captured. Take a screenshot and choose it instead.";
  } finally {
    screen.srcObject?.getTracks().forEach((t) => t.stop());
    $("#capture").disabled = false;
  }
};
$("#pick").onclick = () => $("#file").click();
$("#file").onchange = async () => {
  const file = $("#file").files[0];
  $("#file").value = "";
  if (!file || !shot) return;
  const forShot = shot;
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const blob = await shrink(bitmap, bitmap.width, bitmap.height);
    if (shot === forShot && camera.open) hold(blob, isScreenshot(file, bitmap.width, bitmap.height) ? "screenshot" : "existing");
    bitmap.close();
  } catch {
    $("#camera-error").textContent = "This browser can't open that photo. Try a JPEG or PNG.";
  }
};
$("#use").onclick = () => {
  const { use, blob, source, at } = shot;
  camera.close();
  void use({ blob, source, at });
};
$("#camera-close").onclick = () => camera.close();
camera.onclose = () => {
  shot = null;
  stopCamera();
  URL.revokeObjectURL(still.src);
  still.removeAttribute("src");
};

// ---- Adding and editing ----

const editor = $("#editor");
const form = $("#editor form");
const field = (name) => form.elements.namedItem(name);
const editorError = (message = "") => form.querySelectorAll(".error").forEach((e) => (e.textContent = message));
/** Show the description box, or the task's own fields. */
const showFields = (yes) => {
  $("#describe").hidden = yes;
  $("#fields").hidden = !yes;
};
const proofFields = setUpFields(form);
const syncStandard = () => {
  const proof = field("proof").value;
  $("#standard").hidden = !photoProof({ proof });
  $("#where").hidden = proof !== "place";
  who.draw();
  proofFields.sync();
  syncStart();
};
/** How many days before it's due the picked start date is. Null: none was picked, so it's the last start time before it's due. */
let startDays = null;
function fillStart(task) {
  field("startTime").value = task?.startTime ?? "";
  startDays = (task?.startTime && task.startDays) || null;
}
/** The due time that the start goes by. */
function startsBy() {
  const due = field("due").value;
  // Put off, it still opens when it did
  if (due && editing?.due && due === localValue(new Date(editing.due))) return new Date(startBase(editing));
  return due ? new Date(due) : null;
}
/** The start as it's filled in: what to save, when it opens the task, and what's wrong with it. */
function readStart() {
  const by = startsBy();
  // A day without a time is all of it
  const startTime = (by && (field("startTime").value || (startDays !== null && "00:00"))) || null;
  if (!startTime) return { startTime: null, startDays: 0 };
  const start = { startTime, startDays: startDays ?? 0 };
  const [hour, minute] = startTime.split(":").map(Number);
  if (startDays !== null && new Date(by.getFullYear(), by.getMonth(), by.getDate() - startDays, hour, minute) >= by) {
    const putOff = localValue(by) !== field("due").value;
    return { ...start, problem: putOff ? `The start has to be before ${when(by)}, when it was due before it was put off.` : "The start has to be before it's due." };
  }
  if (start.startDays > 3650) return { ...start, problem: "That start is too long before it's due." };
  return { ...start, opens: opensFrom(by.toISOString(), startTime, start.startDays) };
}
/** Keep the start date in step with the due time, and say when it makes the task open. */
const syncStart = () => {
  const by = startsBy(), day = field("startDate");
  day.disabled = field("startTime").disabled = !by;
  const { opens } = readStart();
  if (by && startDays !== null) day.value = localValue(new Date(by.getFullYear(), by.getMonth(), by.getDate() - startDays)).slice(0, 10);
  else day.value = opens ? localValue(new Date(opens)).slice(0, 10) : "";
  $("#opens").hidden = !opens;
  if (opens) $("#opens").textContent = `It waits under "Coming up", and can be done from ${when(opens)}.${field("repeat").value ? " Each repeat starts as long before it's due." : ""}`;
};
// Runs before the form's own listener, which draws the rest
field("startDate").addEventListener("change", () => {
  const by = startsBy(), day = field("startDate").value;
  if (!day || !by) return void (startDays = null);
  const [y, m, d] = day.split("-").map(Number);
  startDays = Math.round((Date.UTC(by.getFullYear(), by.getMonth(), by.getDate()) - Date.UTC(y, m - 1, d)) / 86_400_000);
});
const who = peopleFields(form, el, () => state);
/** The places to pick from, with the task's own even if it's no longer on the list. */
function showPlaces(chosen) {
  const places = [...(state.places ?? [])];
  if (chosen && !places.some((p) => p.id === chosen.id)) places.push(chosen);
  field("placeId").replaceChildren(new Option("Choose…", ""), ...places.map((p) => new Option(p.name, p.id)), new Option("Add a place…", "add"));
  field("placeId").value = chosen?.id ?? "";
}
let editing = null;

/** When a copy of a task is due: at the original's time, or if that has passed, the next day it fits. */
function dueAgain(due, repeat) {
  if (!due) return null;
  const was = new Date(due), now = Date.now();
  let next = was;
  for (let n = 1; next.getTime() <= now || (n > 1 && repeat === "weekdays" && next.getDay() % 6 === 0); n++) {
    next = new Date(was);
    if (repeat === "monthly") {
      // The 31st becomes the last day of a shorter month
      next.setDate(1);
      next.setMonth(was.getMonth() + n);
      next.setDate(Math.min(was.getDate(), new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate()));
    } else next.setDate(was.getDate() + n * (repeat === "weekly" || repeat === "fortnightly" ? 7 : 1));
  }
  return next.toISOString();
}

function duplicate(task) {
  // A place that someone else saved can only be used in their tasks
  const place = state.places?.find((p) => p.id === task.place?.id) ?? null;
  // The same goes for a tag
  const tag = state.tags?.find((t) => t.id === task.tag?.id) ?? null;
  edit(null, { ...task, place, tag, due: dueAgain(task.due, task.repeat), steps: task.steps.map(({ title, needsPhoto }) => ({ title, needsPhoto })) });
}

/** Open the editor for a task, or for a new one, filled in from `copy` if there is one. */
function edit(original, copy = null) {
  editing = original;
  const task = original ?? copy;
  form.reset();
  editorError();
  $("#editor-title").textContent = original ? "Edit task" : copy ? "Duplicate task" : "Add task";
  if (task) {
    for (const name of ["title", "notes", "proof", "standard"]) field(name).value = task[name];
    field("size").value = task.size;
    field("repeat").value = task.repeat ?? "";
    field("due").value = task.due ? localValue(new Date(task.due)) : "";
  }
  fillStart(task);
  field("persistent").checked = task ? task.persistent : persistNew(state.settings);
  const people = state.people.filter((p) => p.id !== state.me);
  field("ownerId").replaceChildren(new Option("Me", state.me), ...people.map((p) => new Option(p.name, p.id)));
  field("ownerId").value = task?.ownerId ?? state.me;
  $("#for").hidden = people.length === 0;
  setPlanPhoto(null);
  showPlaces(task?.place);
  who.show(task, state.settings?.partnerId);
  proofFields.fill(task, state.tags);
  syncStandard();
  $("#step-rows").replaceChildren(...(task?.steps ?? []).map(stepRow));
  $("#save").textContent = !original && state.settings?.lockNew ? "Save and lock" : "Save";
  showFields(Boolean(task));
  editor.showModal();
}

$("#by-hand").onclick = () => {
  editorError();
  // What they've written already is a start
  const words = field("description").value.trim();
  field("title").value = words.split("\n")[0].slice(0, 120);
  // What doesn't fit in the title goes in the notes
  if (words.length > 120 || words.includes("\n")) field("notes").value = words.slice(0, 1000);
  showFields(true);
  field("title").focus();
};
/** The photo to plan from, which becomes the task's before photo. */
let planPhoto = null;
function setPlanPhoto(photo) {
  URL.revokeObjectURL($("#plan-photo img").src);
  planPhoto = photo;
  $("#plan-photo").hidden = !photo;
  $("#add-photo").hidden = Boolean(photo);
  if (photo) $("#plan-photo img").src = URL.createObjectURL(photo.blob);
}
$("#add-photo").onclick = () => openCamera(rules(state.settings), setPlanPhoto);
$("#drop-photo").onclick = () => setPlanPhoto(null);

let planning = 0;
$("#plan").onclick = async () => {
  const description = field("description").value.trim();
  if (!description && !planPhoto) return editorError("What needs doing?");
  const button = $("#plan"), attempt = ++planning;
  button.disabled = $("#by-hand").disabled = true;
  button.textContent = "Planning…";
  editorError();
  try {
    const plan = await api("POST", "plan", {
      description,
      proofs: PROOFS,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      photo: planPhoto && new Uint8Array(await planPhoto.blob.arrayBuffer()).toBase64(),
    });
    // The dialog may have been closed while the model was thinking
    if (attempt === planning && editor.open) {
      for (const name of ["title", "notes", "proof", "standard"]) field(name).value = plan[name];
      field("size").value = plan.size;
      field("repeat").value = plan.repeat ?? "";
      field("due").value = plan.due ? localValue(new Date(plan.due)) : "";
      fillStart(plan);
      showPlaces(state.places?.find((p) => p.id === plan.placeId));
      proofFields.fill({ ...plan, tag: state.tags?.find((t) => t.id === plan.tagId) }, state.tags);
      $("#step-rows").replaceChildren(...plan.steps.map(stepRow));
      syncStandard();
      showFields(true);
      editor.scrollTop = 0;
    }
  } catch (e) {
    if (attempt === planning) editorError(e.offline ? "Planning needs a connection. You can fill it in yourself." : e.message);
  }
  if (attempt === planning) planReady();
};
function planReady() {
  $("#plan").disabled = $("#by-hand").disabled = false;
  $("#plan").textContent = "Plan it";
}
editor.addEventListener("close", () => {
  planning++;
  planReady();
});

function stepRow(step) {
  const title = el("input", { className: "title", maxLength: 200, value: step?.title ?? "", ariaLabel: "Step" });
  // Enter adds the next step instead of saving the whole task
  title.onkeydown = (event) => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    const next = stepRow(null);
    row.after(next);
    $(".title", next).focus();
  };
  const row = el("li", {},
    title,
    el("label", { className: "choice" }, el("input", { type: "checkbox", checked: step?.needsPhoto ?? false }), el("span", { textContent: "Photo" })),
    el("button", { type: "button", className: "quiet", textContent: "Remove", onclick: () => row.remove() }),
  );
  if (step?.id) row.dataset.id = step.id;
  if (step?.fromPhoto) row.dataset.fromPhoto = "1";
  return row;
}
$("#add-step").onclick = () => {
  const row = stepRow(null);
  $("#step-rows").append(row);
  $(".title", row).focus();
};

form.addEventListener("change", syncStandard);
for (const button of form.querySelectorAll(".cancel")) button.onclick = () => editor.close();
$("#new").onclick = () => edit(null);

/** A step that now asks for different proof is a new one, as its old photo doesn't answer it. */
function editedStep(was, title, needsPhoto, fromPhoto) {
  const same = was && !(needsPhoto && (!was.needsPhoto || was.title !== title));
  return { id: same ? was.id : crypto.randomUUID(), title, needsPhoto, fromPhoto: was?.fromPhoto ?? fromPhoto };
}

form.onsubmit = async (event) => {
  event.preventDefault();
  const dueField = field("due").value;
  const repeat = field("repeat").value || null;
  if (repeat && !dueField) return editorError("Pick when it's first due, so it can repeat from then.");
  const start = readStart();
  if (start.problem) return editorError(start.problem);
  // An untouched due time keeps its seconds, so saving other changes doesn't restart the repeats
  const untouched = editing?.due && dueField === localValue(new Date(editing.due));
  const title = field("title").value.trim();
  if (!title) return editorError("What needs doing?");
  if (field("proof").value === "place" && !field("placeId").value) return editorError("Pick where to be.");
  const proof = proofFields.read();
  if (proof.problem) return editorError(proof.problem);
  const body = {
    ...proof.fields,
    id: editing?.id ?? crypto.randomUUID(),
    title,
    notes: field("notes").value.trim(),
    ownerId: field("ownerId").value,
    due: untouched ? editing.due : dueField ? new Date(dueField).toISOString() : null,
    startTime: start.startTime,
    startDays: start.startDays,
    repeat,
    size: field("size").value,
    persistent: field("persistent").checked,
    proof: field("proof").value,
    standard: field("standard").value.trim(),
    placeId: field("proof").value === "place" ? field("placeId").value : null,
    steps: [...$("#step-rows").children]
      .map((row) => editedStep(editing?.steps.find((s) => s.id === row.dataset.id), $(".title", row).value.trim(), $("[type=checkbox]", row).checked, Boolean(row.dataset.fromPhoto)))
      .filter((s) => s.title),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
  who.read(body, editing);
  const before = !editing && body.proof === "before_after" ? planPhoto : null;
  editor.close();
  await change(body, editing ? "PUT" : "POST", editing ? `tasks/${editing.id}` : "tasks", body);
  if (before) await sendPhoto(body, "photos/before", before);
};

$("#suggest").onclick = async () => {
  if (!field("title").reportValidity()) return;
  const button = $("#suggest");
  const label = button.textContent;
  const forTask = editing;
  button.disabled = true;
  button.textContent = "Thinking…";
  editorError();
  try {
    const s = await api("POST", "suggest", { title: field("title").value, notes: field("notes").value });
    // The dialog may have been closed or reused for another task while the model was thinking
    if (editor.open && editing === forTask) {
      field("proof").value = s.proof;
      field("standard").value = s.standard;
      syncStandard();
    }
  } catch (e) {
    editorError(e.message);
  }
  button.disabled = false;
  button.textContent = label;
};

// ---- Settings ----

const settingsForm = $("#settings form");
const setting = (name) => settingsForm.elements.namedItem(name);
/** The partner as the form has it. */
const partnerNow = () => {
  const partnerId = setting("partnerId").value || null;
  return { partnerId, partnerTrusted: partnerId !== null && setting("partnerTrusted").checked, partnerShop: partnerId !== null && setting("partnerShop").checked };
};
/** What the form had when it was opened. */
let partnerWas = partnerNow();
function showPartner() {
  $("#partner-shop").hidden = !setting("partnerId").value;
  const ask = state.partnerAsked;
  $("#partner-asked").hidden = !ask;
  if (ask) $("#partner-asked p").textContent = askedText(ask, person);
}
setting("partnerId").onchange = () => {
  // They meant those for the one before
  setting("partnerShop").checked = setting("partnerTrusted").checked = false;
  showPartner();
};
$("#partner-asked button").onclick = async () => {
  try {
    await saveList("POST", `partners/${state.partnerAsked.partnerId}/withdraw`);
    showPartner();
  } catch (e) {
    $(".error", settingsForm).textContent = e.message;
  }
};
/** What a change of partner means, for the person to agree to first. Null: nothing to say. */
function partnerWarning(want) {
  const same = want.partnerId === partnerWas.partnerId;
  if (partnerWas.partnerTrusted && !(same && want.partnerTrusted)) return `${person(partnerWas.partnerId)} has to agree to this, as you trust them. Until then they stay your partner. Ask now?`;
  if (want.partnerTrusted && !(same && partnerWas.partnerTrusted)) return `Trust ${person(want.partnerId)}? They'll see your tasks and progress. You won't be able to change or remove them unless they agree.`;
  return null;
}
$("#open-settings").onclick = () => {
  const people = state.people.filter((p) => p.id !== state.me);
  setting("partnerId").replaceChildren(new Option("Nobody", ""), ...people.map((p) => new Option(p.name, p.id)));
  $("#usual-partner").hidden = people.length === 0;
  for (const [name, value] of Object.entries(state.settings ?? {})) {
    if (!setting(name)) continue;
    if (typeof value === "boolean") setting(name).checked = value;
    else setting(name).value = value ?? "";
  }
  partnerWas = partnerNow();
  showPartner();
  $(".error", settingsForm).textContent = "";
  showPlaceList();
  showTagList();
  void showAgents();
  void showInstall();
  $("#settings").showModal();
};
$(".cancel", settingsForm).onclick = () => $("#settings").close();
settingsForm.onsubmit = async (event) => {
  event.preventDefault();
  const want = partnerNow();
  // Left out when it wasn't touched: the partner may have stepped down since
  const changed = want.partnerId !== partnerWas.partnerId ? want : Object.fromEntries(Object.entries(want).filter(([k, v]) => v !== partnerWas[k]));
  const touched = Object.keys(changed).length > 0;
  const warning = touched && partnerWarning(want);
  if (warning && !confirm(warning)) return;
  try {
    await api("PUT", "settings", {
      lockNew: setting("lockNew").checked,
      maxSnooze: setting("maxSnooze").value === "" ? null : Number(setting("maxSnooze").value),
      strictness: setting("strictness").value,
      cameraOnly: setting("cameraOnly").checked,
      ...(touched ? { ...changed, forPartner: want.partnerId } : {}),
      detail: setting("detail").value,
      photos: setting("photos").value,
      remindBefore: Number(setting("remindBefore").value),
      persist: setting("persist").value,
      weeklyReview: setting("weeklyReview").checked,
    });
    $("#settings").close();
    void sync();
  } catch (e) {
    $(".error", settingsForm).textContent = e.message;
  }
};

// ---- Install ----

// Browsers that can install the app say so with this event, and only then can a button do it
let installPrompt = null;
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  installPrompt = event;
  void showInstall();
});
window.addEventListener("appinstalled", () => {
  installPrompt = null;
  void showInstall();
});

async function showInstall() {
  const installed = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const android = /Android/.test(navigator.userAgent);
  // iPads call themselves Macs, but no Mac has a touch screen
  const apple = /iPhone|iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  // One that whoever runs this server built comes first
  if (android && (await fetch("/getitdone.apk", { method: "HEAD" }).then((r) => r.ok, () => false))) $("#install-apk").href = "/getitdone.apk";
  $("#install-android").hidden = $("#install-apk").hidden = !android;
  $("#install-web").hidden = installed || !installPrompt;
  const how = $("#install-how");
  how.hidden = installed || Boolean(installPrompt) || android;
  how.textContent = apple ? "Tap the Share button, then \"Add to Home Screen\"." : "Open your browser's menu and choose \"Install app\" or \"Add to Home Screen\". If it isn't there, this browser can't install it, or it's installed already.";
  const computer = !android && !apple;
  $("#install-desktop").hidden = $("#get-desktop").hidden = !computer;
  $("#install").hidden = installed && !android && !computer;
}
$("#install-web").onclick = async () => {
  const asked = installPrompt;
  installPrompt = null; // It only works once; the browser sends another if it's turned down
  await asked.prompt();
  void showInstall();
};

// ---- Rewards ----

const showBalance = setUpRewards({ $, el, api, change, sync, when, person, now: () => ({ state, unsent, offline }) });

// ---- Progress ----

$("#stats .cancel").onclick = () => $("#stats").close();
$("#open-stats").onclick = async () => {
  try {
    showStats(await api("GET", `stats?timeZone=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`));
  } catch (e) {
    banner(e.offline ? "Progress needs a connection." : e.message);
  }
};
$("#open-review").onclick = () => {
  $("#stats").close();
  void openReview();
};
async function openReview() {
  try {
    const r = await api("GET", `review?timeZone=${encodeURIComponent(timeZone())}`);
    if (!$("#review").open) showReview(r);
  } catch (e) {
    banner(e.offline ? "The weekly review needs a connection." : e.message);
  }
}
/** `them`: whose they are, with their tasks, when it's someone who trusts this person. */
function showStats(s, them = null) {
  $("#stats-title").textContent = them ? `${person(them.id)}'s progress` : "Progress";
  $("#open-review").hidden = $("#stats .worth").hidden = Boolean(them);
  const lines = (tasks) => tasks.map((t) => el("li", {}, el("b", {}, linked(t.title)), el("span", { textContent: taskLine(t, when, REPEAT_TEXT) })));
  $("#their-tasks").replaceChildren(...(them ? [["To do", them.open], ["Finished", them.closed]] : []).flatMap(([title, tasks]) => [el("h3", { textContent: title }), tasks.length ? el("ul", {}, lines(tasks)) : el("p", { className: "soft", textContent: "Nothing yet." })]));
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const number = (value, label) => el("div", {}, el("b", { textContent: value }), el("span", { textContent: label }));
  $("#stats .numbers").replaceChildren(
    number(s.points.toLocaleString(), "points in all"),
    number(plural(s.streak, "day"), "streak"),
    number(plural(s.bestStreak, "day"), "best streak"),
    number(s.done ? `${Math.round((100 * s.onTime) / s.done)}%` : "None yet", s.done ? `on time, of ${s.done} done` : "done in 30 days"),
    number(String(s.missed), "missed in 30 days"),
    number(String(s.snoozed), "put off in 30 days"),
  );
  const most = Math.max(1, ...s.days.map((d) => d.points));
  const name = (d) => new Date(`${d.date}T12:00`).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
  const saved = s.saved.filter((x) => x.date >= s.days[0].date).map((x) => x.date);
  const describe = (d) => `${name(d)}: ${plural(d.points, "point")}, ${plural(d.done, "task")} done${saved.includes(d.date) ? ", streak saved" : ""}`;
  $("#saved").hidden = !saved.length;
  $("#saved").textContent = `A streak saver kept your streak going on ${saved.map((date) => name({ date })).join(", ")}.`;
  const show = (d, bar) => {
    $("#day").textContent = describe(d);
    for (const b of document.querySelectorAll(".bars .on")) b.classList.remove("on");
    bar.classList.add("on");
  };
  const bars = s.days.map((d) => {
    const fill = el("i");
    // Through the style object, as the page's security policy doesn't allow style attributes
    fill.style.height = `${(100 * d.points) / most}%`;
    const bar = el("button", { type: "button", ariaLabel: describe(d) }, fill);
    bar.onpointerenter = bar.onfocus = bar.onclick = () => show(d, bar);
    return bar;
  });
  $("#stats .bars").replaceChildren(...bars);
  $("#stats .ends span").textContent = name(s.days[0]);
  $("#stats tbody").replaceChildren(...s.days.toReversed().map((d) => el("tr", {}, el("td", { textContent: name(d) }), el("td", { textContent: String(d.done) }), el("td", { textContent: String(d.points) }))));
  $("#stats").showModal();
  show(s.days.at(-1), bars.at(-1));
}

// ---- What now, and the calendar ----

/** What a trusted partner sees of someone. */
async function showPerson(id) {
  try {
    const { stats, open, closed } = await api("GET", `partners/${id}`);
    showStats(stats, { id, open, closed });
  } catch (e) {
    banner(e.offline ? "That needs a connection." : e.message);
  }
}
/** Go to a task's card. */
function show(id) {
  const card = document.getElementById(`task-${id}`);
  card?.scrollIntoView();
  card?.focus({ preventScroll: true });
}
setUpNow({ $, api, lists: () => ({ here: current().open, server: state.open }), isOffline: () => offline, show });
setUpCalendar({ $, el, tasks: () => current().open, when, show });

// ---- Places ----

function showPlaceList() {
  $("#places").replaceChildren(...(state.places ?? []).map((p) => el("li", {}, el("span", { textContent: p.name }), el("button", {
    type: "button",
    className: "quiet",
    textContent: "Remove",
    onclick: () => changePlaces("DELETE", `places/${p.id}`).catch((e) => ($(".error", settingsForm).textContent = e.message)),
  }))));
}
function showTagList() {
  $("#tags").replaceChildren(...(state.tags ?? []).map((t) => el("li", {}, el("span", { textContent: t.name }), el("button", {
    type: "button",
    className: "quiet",
    textContent: "Remove",
    ariaLabel: `Remove ${t.name}`,
    onclick: () => changePlaces("DELETE", `tags/${t.id}`).then(showTagList).catch((e) => ($(".error", settingsForm).textContent = e.message)),
  }))));
}
// ---- Agents ----

const agentForm = $("#agent form");
/** `agents`: what the server just sent, if it did. */
async function showAgents(agents = null) {
  const say = (textContent) => $("#agents").replaceChildren(el("li", { className: "soft", textContent }));
  try {
    agents ??= await api("GET", "agents");
  } catch (e) {
    return say(e.message);
  }
  $("#agents").replaceChildren(...agents.map((a) => el("li", {},
    el("span", { textContent: `${a.name}, ${a.as === "me" ? "acting as you" : "its own user"}, ${a.usedAt ? `last used ${when(a.usedAt)}` : "not used yet"}` }),
    el("button", {
      type: "button",
      className: "quiet",
      textContent: "New token",
      ariaLabel: `New token for ${a.name}`,
      onclick: async () => {
        if (!confirm(`Give "${a.name}" a new token? The one it has stops working.`)) return;
        try {
          showToken((await api("POST", `agents/${a.id}/token`)).token);
        } catch (e) {
          $(".error", settingsForm).textContent = e.message;
        }
      },
    }),
    el("button", {
      type: "button",
      className: "quiet",
      textContent: "Disconnect",
      ariaLabel: `Disconnect ${a.name}`,
      onclick: async () => {
        if (!confirm(`Disconnect "${a.name}"? Its token stops working.${a.as === "me" ? "" : " Its own list and rewards are deleted, and tasks it gave others become theirs."}`)) return;
        try {
          await showAgents(await api("DELETE", `agents/${a.id}`));
          void sync();
        } catch (e) {
          $(".error", settingsForm).textContent = e.message;
        }
      },
    }),
  )));
}
$("#add-agent").onclick = () => {
  $("#agent-title").textContent = "Connect an agent";
  agentForm.reset();
  $("#agent-fields").hidden = false;
  $("#agent-token").hidden = true;
  $(".primary", agentForm).hidden = false;
  $(".cancel", agentForm).textContent = "Cancel";
  $(".error", agentForm).textContent = "";
  $("#agent").showModal();
};
agentForm.onsubmit = async (event) => {
  event.preventDefault();
  const { as } = agentForm.elements;
  const connect = $(".primary", agentForm);
  connect.disabled = true;
  try {
    showToken((await api("POST", "agents", { name: agentForm.elements.namedItem("name").value, as: as.value })).token);
    void showAgents();
    void sync();
  } catch (e) {
    $(".error", agentForm).textContent = e.message;
  }
  connect.disabled = false;
};
/** Show a token, the only time it's known. */
function showToken(token) {
  $("#agent-title").textContent = "Access token";
  $("#agent-fields").hidden = $(".primary", agentForm).hidden = true;
  $("#agent-token").hidden = false;
  $(".cancel", agentForm).textContent = "Close";
  $(".error", agentForm).textContent = "";
  if (!$("#agent").open) $("#agent").showModal();
  agentForm.elements.token.value = token;
  agentForm.elements.token.select();
}
$("#copy-token").onclick = async () => {
  await navigator.clipboard.writeText(agentForm.elements.token.value);
  $("#copy-token").textContent = "Copied";
  setTimeout(() => ($("#copy-token").textContent = "Copy"), 2000);
};
$(".cancel", agentForm).onclick = () => $("#agent").close();
// It isn't left in the page
$("#agent").onclose = () => (agentForm.elements.token.value = "");

/** Make a change that needs a connection, and show the list it leaves. */
async function saveList(method, path, body) {
  const next = await api(method, path, body);
  await Outbox.set("state", next);
  await load();
  render();
}
async function changePlaces(method, path, body) {
  await saveList(method, path, body);
  showPlaceList();
}
/** Answer someone who trusts this person, or step down. */
function manage(path, body = {}) {
  saveList("POST", path, body).catch((e) => banner(e.offline ? "That needs a connection." : e.message));
}
const placeForm = $("#place form");
/** What to do with a place once it's been added. */
let placeAdded = null;
function addPlace(then) {
  placeAdded = then;
  placeForm.reset();
  $("#found").replaceChildren();
  $(".error", placeForm).textContent = "";
  $("#place").showModal();
  void showMap();
}

let map = null, circle = null;
/** Loaded when first needed, as most visits don't. */
async function showMap() {
  if (!map) {
    try {
      const css = el("link", { rel: "stylesheet", href: "/leaflet.css" });
      const script = el("script", { src: "/leaflet.js" });
      const loaded = [css, script].map((n) => new Promise((done, fail) => Object.assign(n, { onload: done, onerror: fail })));
      document.head.append(css, script);
      await Promise.all(loaded);
    } catch {
      $(".error", placeForm).textContent = "The map needs a connection.";
      return;
    }
    const L = /** @type {any} */ (window).L;
    map ??= L.map("map").setView([30, 0], 1);
    L.tileLayer("/api/tiles/{z}/{x}/{y}", { maxZoom: 19, attribution: "© OpenStreetMap contributors" }).addTo(map);
    map.attributionControl.setPrefix(false);
    circle = L.circle(map.getCenter(), { radius: 150, color: "#a84f05", weight: 2, fillOpacity: 0.12, interactive: false }).addTo(map);
    map.on("move", () => circle.setLatLng(map.getCenter()));
  }
  map.invalidateSize();
  // Start near something they know, without asking for their location unprompted
  const near = state.places?.at(-1);
  if (near) map.setView([near.lat, near.lon], 13);
}
const goTo = (at) => map?.setView([at.lat, at.lon], 16);
$("#here").onclick = async () => {
  const error = $(".error", placeForm);
  error.textContent = "";
  $("#here").disabled = true;
  try {
    goTo(await position());
  } catch (e) {
    error.textContent = e.message;
  }
  $("#here").disabled = false;
};
async function findPlace() {
  const error = $(".error", placeForm), query = placeForm.elements.namedItem("search").value.trim();
  if (!query) return;
  error.textContent = "";
  $("#find").disabled = true;
  try {
    const { found } = await api("GET", `find?q=${encodeURIComponent(query)}`);
    $("#found").replaceChildren(...found.map((f) => el("li", {}, el("button", {
      type: "button",
      textContent: f.name,
      onclick: () => {
        $("#found").replaceChildren();
        goTo(f);
      },
    }))));
    if (!found.length) error.textContent = "Nothing found. Try a postcode, or move the map yourself.";
  } catch (e) {
    error.textContent = e.message;
  }
  $("#find").disabled = false;
}
$("#find").onclick = findPlace;
placeForm.elements.namedItem("search").onkeydown = (event) => {
  if (event.key !== "Enter" || event.isComposing) return;
  event.preventDefault();
  void findPlace();
};
$("#add-place").onclick = () => addPlace(null);
field("placeId").onchange = () => {
  if (field("placeId").value !== "add") return;
  field("placeId").value = "";
  addPlace(showPlaces);
};
$(".cancel", placeForm).onclick = () => $("#place").close();
placeForm.onsubmit = async (event) => {
  event.preventDefault();
  const error = $(".error", placeForm), save = $(".primary", placeForm);
  const name = placeForm.elements.namedItem("name").value.trim();
  if (!map || map.getZoom() < 14) return (error.textContent = "Zoom in on the place first, or search for it.");
  error.textContent = "";
  save.disabled = true;
  try {
    const at = map.getCenter().wrap();
    await changePlaces("POST", "places", { name, lat: at.lat, lon: at.lng });
    placeAdded?.(state.places.find((p) => p.name === name));
    $("#place").close();
  } catch (e) {
    error.textContent = e.message;
  }
  save.disabled = false;
};

// ---- Reminders ----

const reminders = $("#reminders");
async function showReminders() {
  // Needs HTTPS and a browser with push messages. On iPhones it only exists once the app is on the home screen.
  if (!("PushManager" in window) || !navigator.serviceWorker) return;
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  reminders.hidden = false;
  reminders.textContent = subscription ? "Turn off reminders" : "Turn on reminders";
  reminders.onclick = async () => {
    reminders.disabled = true;
    try {
      if (subscription) {
        await api("DELETE", "push", { endpoint: subscription.endpoint });
        await subscription.unsubscribe();
      } else {
        const { publicKey } = await api("GET", "push");
        const made = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
        await api("POST", "push", made.toJSON());
      }
    } catch (e) {
      banner(e.name === "NotAllowedError" ? "Notifications are blocked for this app. Allow them in your browser's settings." : e.message);
    }
    reminders.disabled = false;
    void showReminders();
  };
}

// ---- Sharing ----

/**
 * Text shared from another app on the phone comes in the address (see the manifest). It only fills in the dialog, and
 * planning isn't started, as any web page can link here.
 */
async function openShared() {
  const params = new URLSearchParams(location.search);
  const parts = ["title", "text", "url"].map((name) => params.get(name)?.trim() ?? "");
  const words = parts.filter((p, i) => p && !parts.some((other, j) => j !== i && other.includes(p) && (other !== p || j < i))).join("\n");
  if (!words) return;
  // So that reloading doesn't open it again
  history.replaceState(null, "", "/");
  // On a new device, who this is isn't known yet
  if (!state.me) await sync();
  edit(null);
  field("description").value = words.slice(0, 2000).replace(/[\uD800-\uDBFF]$/, "");
  if (words.length > 2000) editorError("That was too long, so only the first 2,000 characters are here.");
}

// ---- Start ----

window.addEventListener("online", () => void sync());
window.addEventListener("offline", () => void sync());
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void sync();
});
navigator.serviceWorker?.addEventListener("message", (event) => void (event.data === "review" ? openReview() : sync()));
navigator.serviceWorker?.register("/sw.js").then(showReminders, (e) => console.error("No offline use:", e));

runTimers(render);
await load();
render();
void sync();
// Opened from the notification about it
if (location.hash === "#review") {
  history.replaceState(null, "", "/");
  void openReview();
}
void openShared();
