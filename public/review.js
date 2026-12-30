// @ts-check
// The weekly review: what was done and missed, what keeps being put off and why, and one thing to try.

import { REASONS } from "./snooze.js";

const dialog = /** @type {HTMLDialogElement} */ (document.querySelector("#review"));
const $ = (s) => /** @type {HTMLElement} */ (dialog.querySelector(s));
$(".cancel").onclick = () => dialog.close();

const MOST = 8;
const times = (n) => (n === 1 ? "once" : n === 2 ? "twice" : `${n} times`);

/** Fill a list, or leave it out with its heading when there's nothing in it. */
function list(name, lines) {
  const ul = $(`.${name}`);
  ul.replaceChildren(...lines.map((textContent) => Object.assign(document.createElement("li"), { textContent })));
  ul.hidden = /** @type {HTMLElement} */ (ul.previousElementSibling).hidden = lines.length === 0;
}

/** The tasks by name, then how many aren't named. */
function ended({ count, titles }) {
  const lines = titles.slice(0, MOST).map((t) => (t.count > 1 ? `${t.title}, ${times(t.count)}` : t.title));
  const rest = count - titles.slice(0, MOST).reduce((sum, t) => sum + t.count, 0);
  return rest ? [...lines, lines.length ? `${rest} more` : `${rest} since deleted`] : lines;
}

export function showReview(r) {
  const day = new Date(`${r.from}T12:00`).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
  $(".since").textContent = `Since ${day}: ${r.done.count} done, ${r.missed.count} missed.`;
  $(".suggestion").textContent = r.suggestion;
  list("done", ended(r.done));
  list("missed", ended(r.missed));
  list("put-off", r.putOff.map((t) => `${t.title}, ${times(t.snoozed)}${t.reason ? `: ${REASONS[t.reason].label.toLowerCase()}` : ""}`));
  list("why", r.reasons.map((x) => `${REASONS[x.reason].label}, ${times(x.count)}`));
  dialog.showModal();
  dialog.scrollTop = 0;
}
