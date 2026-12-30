// @ts-check
// Proof by tapping a tag, by health data and by a timer: what the cards say about them, the timer's buttons, and their
// fields in the editor. Only the Android app can give the first two. See server/proof.ts.

/** The kinds this app can show, for the planner. */
export const PROOFS = ["tag", "health", "timer"];

export function lengthText(minutes) {
  const h = Math.floor(minutes / 60), m = minutes % 60;
  return [h && `${h} ${h === 1 ? "hour" : "hours"}`, (m || !h) && `${m} ${m === 1 ? "minute" : "minutes"}`].filter(Boolean).join(" ");
}
export const goalText = ({ what, amount }) => (what === "steps" ? `${amount.toLocaleString("en-GB")} ${amount === 1 ? "step" : "steps"}` : `${lengthText(amount)} of ${what}`);

/** What the task asks for, for its card. */
export function asks(task) {
  if (task.proof === "tag" && task.tag) return `Tap: ${task.tag.name}`;
  if (task.proof === "health" && task.goal) return `Goal: ${goalText(task.goal)}`;
  if (task.proof === "timer" && task.minutes) return `Stay on it for: ${lengthText(task.minutes)}`;
  return null;
}
/** What it was finished with. */
export const finishedWith = (task) => task.evidence && `Proof: ${task.evidence.text}${task.evidence.verified ? ", verified phone" : ""}`;

/** The timer of a task as this app will have it once the change has gone. */
export function applyTimer(task, op) {
  task.timerAt = op.body.running ? new Date(op.at).toISOString() : null;
}
export function applyProof(task, op) {
  task.evidence = { text: `Stayed on it for ${lengthText(task.minutes)}`, verified: false, at: new Date(op.at).toISOString() };
}

// ---- The timer ----

const endsAt = (task) => Date.parse(task.timerAt) + task.minutes * 60_000;
const clock = (ms) => {
  const s = Math.max(0, Math.ceil(ms / 1000)), two = (n) => String(n).padStart(2, "0");
  return `${s >= 3600 ? `${Math.floor(s / 3600)}:` : ""}${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
};
/** Whether its time is up, so that it can be finished. */
export const timeIsUp = (task) => Boolean(task.timerAt) && Date.now() >= endsAt(task);

/** The buttons of a task that's proved with a timer. `blocked`: some steps still need a photo. */
export function timerButtons(el, button, task, blocked, change) {
  const set = (running) => change(task, "POST", `tasks/${task.id}/timer`, { running });
  if (!task.timerAt) return [button("Start", () => set(true), "primary")];
  if (!timeIsUp(task)) {
    const left = el("span", { className: "timer", role: "timer", textContent: clock(endsAt(task) - Date.now()), ariaLabel: "Time left" });
    left.dataset.ends = String(endsAt(task));
    return [left, button("Stop", () => confirm("Stop the timer? Next time, it starts again from the beginning.") && set(false))];
  }
  const ran = Math.floor((Date.now() - Date.parse(task.timerAt)) / 1000);
  return [
    el("span", { className: "soft", role: "status", textContent: blocked ? "Time's up. Steps still need a photo" : "Time's up" }),
    !blocked && button("Finish", () => change(task, "POST", `tasks/${task.id}/prove`, { kind: "timer", value: String(ran) }), "primary"),
  ].filter(Boolean);
}
/** Count down on the page, and call `over` when one gets to the end. */
export function runTimers(over) {
  setInterval(() => {
    for (const node of document.querySelectorAll(".timer")) {
      const left = Number(/** @type {HTMLElement} */ (node).dataset.ends) - Date.now();
      if (left <= 0) return over();
      node.textContent = clock(left);
    }
  }, 1000);
}

// ---- The editor ----

/** Sleep is easier to think of in hours. */
const perUnit = (what) => (what === "sleep" ? 60 : 1);
const UNITS = { steps: "How many steps?", exercise: "How many minutes?", sleep: "How many hours?" };
const USUAL = { steps: 8000, exercise: 30, sleep: 8 };

export function setUpFields(form) {
  const field = (name) => form.elements.namedItem(name);
  const show = (id, yes) => (form.querySelector(id).hidden = !yes);
  const sync = () => {
    const proof = field("proof").value;
    show("#which-tag", proof === "tag");
    show("#goal", proof === "health");
    show("#length", proof === "timer");
    show("#android-only", proof === "tag" || proof === "health");
    form.querySelector("#goal-unit").textContent = UNITS[field("goalWhat").value];
  };
  // The amount that was there is in another unit
  field("goalWhat").onchange = () => (field("goalAmount").value = USUAL[field("goalWhat").value]);
  return {
    sync,
    /** Fill them in from a task or a plan. A tag that's no longer on the list stays if it's the task's own. */
    fill(task, saved) {
      const tags = [...(saved ?? [])], own = task?.tag?.id ? task.tag : null;
      if (own && !tags.some((t) => t.id === own.id)) tags.push(own);
      field("tagId").replaceChildren(new Option(tags.length ? "Choose…" : "None saved yet", ""), ...tags.map((t) => new Option(t.name, t.id)));
      field("tagId").value = own?.id ?? "";
      const goal = task?.goal ?? { what: "steps", amount: 8000 };
      field("goalWhat").value = goal.what;
      field("goalAmount").value = goal.amount / perUnit(goal.what);
      field("minutes").value = task?.minutes ?? 25;
      sync();
    },
    /** What they come to for the server, or what's missing. */
    read() {
      const proof = field("proof").value, what = field("goalWhat").value;
      const amount = Math.round(Number(field("goalAmount").value) * perUnit(what)), minutes = Math.round(Number(field("minutes").value));
      if (proof === "tag" && !field("tagId").value) return { problem: "Pick a tag to tap. You can save one in the Android app, under Settings." };
      if (proof === "health" && !(amount >= 1 && amount <= 100_000)) return { problem: "Set a goal to reach." };
      if (proof === "timer" && !(minutes >= 1 && minutes <= 600)) return { problem: "Pick how long to stay on it, up to 600 minutes." };
      return { fields: { tagId: proof === "tag" ? field("tagId").value : null, goal: proof === "health" ? { what, amount } : null, minutes: proof === "timer" ? minutes : null } };
    },
  };
}
