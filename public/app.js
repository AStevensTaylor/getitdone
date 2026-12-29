// @ts-check
// The whole client. The server answers every change with the full list, and the page is redrawn from it.

const $ = (/** @type {string} */ s, root = document) => /** @type {any} */ (root.querySelector(s));

/** Build an element. Text always goes in as text, never as HTML. */
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

const REPEAT_TEXT = { daily: "every day", weekdays: "every weekday", weekly: "every week", fortnightly: "every two weeks", monthly: "every month" };
const STATUS_TEXT = { done: "Done", missed: "Missed", skipped: "Skipped" };

let state = { open: [], closed: [], problem: null };
/** What each task is waiting for, by task id: a photo on its way up, or steps from the model. */
const busy = new Map();
/** The last error per task id, shown on its card. */
const errors = new Map();
let pollTimer = 0;

async function api(method, path, body) {
  const isBlob = body instanceof Blob;
  let res;
  try {
    res = await fetch(`/api/${path}`, {
      method,
      headers: { ...(method === "GET" ? {} : { "x-getitdone": "1" }), ...(body ? { "content-type": isBlob ? body.type : "application/json" } : {}) },
      body: body ? (isBlob ? body : JSON.stringify(body)) : undefined,
    });
  } catch {
    throw new Error("Can't reach the server.");
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== "login") showLogin();
  if (!res.ok) throw new Error(data.error ?? `The server returned an error (${res.status}).`);
  return data;
}

function show(next) {
  state = next;
  $("#login").hidden = true;
  $("#new").hidden = false;
  render();
}

/** Send a change for one task, and show what went wrong on its card if it fails. */
async function change(task, method, path, body) {
  errors.delete(task.id);
  try {
    show(await api(method, path, body));
  } catch (e) {
    errors.set(task.id, e.message);
    render();
  }
}

async function refresh() {
  try {
    show(await api("GET", "tasks"));
    banner(null);
  } catch (e) {
    if ($("#login").hidden) banner(e.message);
  }
}

function banner(message) {
  $("#banner").hidden = !message;
  $("#banner").textContent = message ?? "";
}

function showLogin() {
  $("#login").hidden = false;
  $("#new").hidden = true;
  $("#main").replaceChildren();
  banner(null);
}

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
/** A date as the value of a datetime-local field. */
const localValue = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

// ---- Drawing ----

const waiting = (task) => (task.proof !== "none" && [task.before, task.after].some((p) => p && !p.check)) || task.steps.some((s) => s.photo && !s.photo.check);
/** Steps that hold up finishing the task: they need a photo, and none is in or being checked. */
const unproved = (task) => task.steps.filter((s) => s.needsPhoto && !s.done && (!s.photo || s.photo.check));

function render() {
  // Keep closed tasks the person has opened as they were
  const expanded = new Set([...document.querySelectorAll("details[open]")].map((d) => /** @type {HTMLElement} */ (d).dataset.id));
  const now = Date.now();
  const late = [], today = [], later = [], anytime = [];
  for (const t of state.open) {
    if (!t.due) anytime.push(t);
    else if (Date.parse(t.due) < now) late.push(t);
    else if (Date.parse(t.due) < startOfDay(1)) today.push(t);
    else later.push(t);
  }
  const group = (title, tasks, draw = card) => (tasks.length ? el("section", {}, el("h2", { textContent: title }), tasks.map(draw)) : null);
  $("#main").replaceChildren(
    ...[
      state.open.length ? null : el("p", { className: "empty", textContent: "Nothing to do. Add a task to get started." }),
      group("Overdue", late),
      group("Today", today),
      group("Any time", anytime),
      group("Coming up", later),
      group("Finished", state.closed, (t) => closedRow(t, expanded.has(t.id))),
    ].filter((n) => n !== null),
  );
  clearTimeout(pollTimer);
  const delay = state.open.some(waiting) ? (state.problem ? 30_000 : 3_000) : 60_000;
  pollTimer = window.setTimeout(() => (document.hidden ? null : refresh()), delay);
}

function meta(task) {
  const late = task.status === "open" && task.due && Date.parse(task.due) < Date.now();
  const parts = [];
  if (task.due) parts.push(el("span", { className: late ? "late" : "", textContent: `Due ${when(task.due)}` }));
  if (task.repeat) parts.push(el("span", { textContent: `${parts.length ? ", " : ""}${REPEAT_TEXT[task.repeat]}` }));
  return parts.length ? el("p", { className: "meta" }, parts) : null;
}

function photos(task) {
  const figure = (label, photo) => {
    if (!photo) return null;
    const src = `/api/photos/${photo.id}`;
    const img = el("img", { src, alt: `${label} photo of ${task.title}`, loading: "lazy" });
    return el("figure", {}, el("button", { className: "plain", type: "button", onclick: () => view(src, img.alt) }, img), el("figcaption", { textContent: label }));
  };
  return task.before || task.after ? el("div", { className: "photos" }, figure("Before", task.before), figure("After", task.after)) : null;
}

/** What the photo check said, or that it's still to come. */
function result(task) {
  const photo = task.after ?? task.before;
  if (!photo || task.proof === "none") return null;
  return verdict(task, photo, photo === task.before ? ["Before photo saved.", "That before photo won't work."] : undefined);
}

function verdict(task, photo, [passed, failed] = ["Passed.", "Not done yet."]) {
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

function steps(task) {
  if (!task.steps.length) return null;
  const done = task.steps.filter((s) => s.done).length;
  return el("div", { className: "steps" },
    el("p", { className: "soft", textContent: `Steps: ${done} of ${task.steps.length} done` }),
    el("ul", {}, task.steps.map((s) => {
      const box = el("input", { type: "checkbox", checked: s.done, disabled: s.needsPhoto || task.status !== "open" || busy.has(task.id) });
      box.onchange = () => change(task, "POST", `tasks/${task.id}/steps/${s.id}`, { done: box.checked });
      return el("li", {}, el("label", {}, box, el("span", { textContent: s.title })), s.needsPhoto && stepProof(task, s));
    })),
  );
}

/** A step's own photo, what the check said about it, and the button to take one. */
function stepProof(task, step) {
  const canTake = task.status === "open" && !step.done && !tooEarly(task) && (!step.photo || step.photo.check) && (task.proof !== "before_after" || task.before);
  const alt = `Photo of ${step.title}`;
  const src = step.photo && `/api/photos/${step.photo.id}`;
  return el("div", { className: "proof" },
    src && el("button", { type: "button", className: "plain", onclick: () => view(src, alt) }, el("img", { src, alt, loading: "lazy" })),
    el("div", {},
      step.photo && verdict(task, step.photo),
      !step.photo && !step.done && !canTake && el("p", { className: "soft", textContent: "Needs a photo" }),
      canTake && el("button", { type: "button", disabled: busy.has(task.id), textContent: step.photo ? "Retake step photo" : "Take step photo", onclick: () => take(task, `steps/${step.id}/photo`) }),
    ),
  );
}

const tooEarly = (task) => task.opensAt && Date.parse(task.opensAt) > Date.now();

async function breakDown(task) {
  const left = task.steps.filter((s) => !s.done).length;
  if (left && !confirm("Replace the steps you haven't ticked with new ones?")) return;
  await during(task, "Working out the steps…", () => api("POST", `tasks/${task.id}/breakdown`));
}

/** Do something slow for one task, saying so on its card. */
async function during(task, message, work) {
  busy.set(task.id, message);
  errors.delete(task.id);
  render();
  let next = null;
  try {
    next = await work();
  } catch (e) {
    errors.set(task.id, e.message);
  }
  busy.delete(task.id);
  if ($("#login").hidden) show(next ?? state);
}

function card(task) {
  const early = tooEarly(task);
  const blocked = unproved(task).length > 0;
  const button = (textContent, onclick, className = "") => el("button", { type: "button", textContent, onclick, className, disabled: busy.has(task.id) });
  const buttons = [];
  if (busy.has(task.id)) buttons.push(el("span", { className: "soft", role: "status", textContent: busy.get(task.id) }));
  else if (early) buttons.push(el("span", { className: "soft", textContent: `Opens ${when(task.opensAt)}` }));
  else if (task.proof === "none" && task.steps.some((s) => s.needsPhoto && !s.done)) buttons.push(el("span", { className: "soft", textContent: "Steps still need a photo" }));
  else if (task.proof === "none") buttons.push(button("Done", () => change(task, "POST", `tasks/${task.id}/done`), "primary"));
  else {
    const needsBefore = task.proof === "before_after" && !task.after && (!task.before || task.before.check?.verdict === "fail");
    if (needsBefore) buttons.push(button(task.before ? "Retake before photo" : "Take before photo", () => take(task, "photos/before"), "primary"));
    else if (blocked) buttons.push(el("span", { className: "soft", textContent: "Steps still need a photo" }));
    else if (!task.after) buttons.push(button(task.proof === "photo" ? "Take photo" : "Take after photo", () => take(task, "photos/after"), "primary"));
    else if (task.after.check) {
      buttons.push(button("Take another", () => take(task, "photos/after"), "primary"));
      buttons.push(button("Check again", () => change(task, "POST", `tasks/${task.id}/recheck`)));
    }
  }
  if (!busy.has(task.id) && !early && (!task.after || task.after.check)) buttons.push(button(task.steps.length ? "Redo steps" : "Break it down", () => breakDown(task)));
  const more = [];
  if (task.repeat) more.push(button("Skip", () => confirm(`Skip "${task.title}" this time?`) && change(task, "POST", `tasks/${task.id}/skip`), "quiet"));
  more.push(button("Edit", () => edit(task), "quiet"));
  more.push(button("Delete", () => remove(task), "quiet"));

  return el("article", { className: "task" },
    el("h3", { textContent: task.title }),
    meta(task),
    task.notes && el("p", { textContent: task.notes }),
    task.proof !== "none" && task.standard && el("p", { className: "soft", textContent: `Photo must show: ${task.standard}` }),
    photos(task),
    result(task),
    steps(task),
    errors.has(task.id) && el("p", { className: "error", role: "alert", textContent: errors.get(task.id) }),
    el("div", { className: "buttons" }, buttons, el("span", { className: "more" }, more)),
  );
}

function closedRow(task, open) {
  const row = el("details", { className: "closed", open },
    el("summary", {}, el("span", { textContent: task.title }), el("span", { className: "soft", textContent: `${STATUS_TEXT[task.status]} ${when(task.closedAt)}` })),
    meta(task),
    task.notes && el("p", { textContent: task.notes }),
    photos(task),
    result(task),
    steps(task),
    el("div", { className: "buttons" }, el("button", { type: "button", className: "quiet", textContent: "Delete", onclick: () => remove(task) })),
  );
  row.dataset.id = task.id;
  return row;
}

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

// ---- Photos ----

/** Shrink a photo to what the model needs. Redrawing it also drops the location and other details phones store. */
async function shrink(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new Error("This browser can't open that photo. Try a JPEG or PNG.");
  }
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = el("canvas", { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise((done) => canvas.toBlob(done, "image/jpeg", 0.88));
  if (!blob) throw new Error("That photo couldn't be prepared. Try another.");
  return blob;
}

function take(task, path) {
  const input = $("#camera");
  input.value = "";
  input.onchange = () => {
    const file = input.files[0];
    if (file) void during(task, "Sending photo…", async () => api("POST", `tasks/${task.id}/${path}`, await shrink(file)));
  };
  input.click();
}

// ---- Adding and editing ----

const editor = $("#editor");
const form = $("#editor form");
const field = (name) => form.elements.namedItem(name);
const editorError = (message = "") => ($(".error", form).textContent = message);
const syncStandard = () => ($("#standard").hidden = field("proof").value === "none");
let editing = null;

function edit(task) {
  editing = task;
  form.reset();
  editorError();
  $("#editor-title").textContent = task ? "Edit task" : "Add task";
  if (task) {
    for (const name of ["title", "notes", "proof", "standard"]) field(name).value = task[name];
    field("repeat").value = task.repeat ?? "";
    field("due").value = task.due ? localValue(new Date(task.due)) : "";
  }
  syncStandard();
  $("#step-rows").replaceChildren(...(task?.steps ?? []).map(stepRow));
  editor.showModal();
}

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
  if (step) row.dataset.id = step.id;
  return row;
}
$("#add-step").onclick = () => {
  const row = stepRow(null);
  $("#step-rows").append(row);
  $(".title", row).focus();
};

form.addEventListener("change", syncStandard);
$("#cancel").onclick = () => editor.close();
$("#new").onclick = () => edit(null);

form.onsubmit = async (event) => {
  event.preventDefault();
  const dueField = field("due").value;
  const repeat = field("repeat").value || null;
  if (repeat && !dueField) return editorError("Pick when it's first due, so it can repeat from then.");
  // An untouched due time keeps its seconds, so saving other changes doesn't restart the repeats
  const untouched = editing?.due && dueField === localValue(new Date(editing.due));
  const body = {
    title: field("title").value,
    notes: field("notes").value,
    due: untouched ? editing.due : dueField ? new Date(dueField).toISOString() : null,
    repeat,
    proof: field("proof").value,
    standard: field("standard").value,
    steps: [...$("#step-rows").children]
      .map((row) => ({ id: row.dataset.id, title: $(".title", row).value.trim(), needsPhoto: $("[type=checkbox]", row).checked }))
      .filter((s) => s.title),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
  $("#save").disabled = true;
  try {
    const next = await api(editing ? "PUT" : "POST", editing ? `tasks/${editing.id}` : "tasks", body);
    if (editing) errors.delete(editing.id);
    editor.close();
    show(next);
  } catch (e) {
    editorError(e.message);
  }
  $("#save").disabled = false;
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

$("#login").onsubmit = async (event) => {
  event.preventDefault();
  const login = $("#login");
  $(".error", login).textContent = "";
  try {
    await api("POST", "login", { password: login.elements.password.value });
    login.reset();
    await refresh();
  } catch (e) {
    $(".error", login).textContent = e.message;
  }
};

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && $("#login").hidden) void refresh();
});
void refresh();
