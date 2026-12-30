// @ts-check
// Putting a task off. One that's been put off twice already gets a question first, and an offer that fits the answer.
// Everything here works without a connection except breaking a task down, which isn't offered then.

/** Put off this often, it's asked why. */
const ASK_AFTER = 2;

/** Each reason, what may help, and what to offer for it. The same as in mobile/src/Snooze.tsx. */
export const REASONS = {
  too_big: { label: "Too big", tip: "Smaller pieces are easier to start.", offers: ["breakDown", "smaller"] },
  no_start: { label: "Don't know where to start", tip: "A list of steps gives you a first one.", offers: ["breakDown"] },
  no_time: { label: "Not enough time", tip: "Part of it may fit in the time you have.", offers: ["smaller", "breakDown"] },
  no_mood: { label: "Don't feel like it", tip: "One small step is often enough to get going.", offers: ["breakDown", "smaller"] },
  waiting: { label: "Waiting for someone", tip: "", offers: [] },
  pointless: { label: "It doesn't matter any more", tip: "Then it needn't be on your list.", offers: ["drop", "handBack"] },
};
const OFFERS = { breakDown: "Break it down", smaller: "Make it smaller", drop: "Drop it", handBack: "Hand it back" };

const dialog = /** @type {HTMLDialogElement} */ (document.querySelector("#snooze"));
const title = /** @type {HTMLElement} */ (dialog.querySelector("h2"));
const note = /** @type {HTMLElement} */ (dialog.querySelector("p"));
const choices = /** @type {HTMLElement} */ (dialog.querySelector(".choices"));
/** @type {HTMLElement} */ (dialog.querySelector(".cancel")).onclick = () => dialog.close();

/** @param {Array<[label: string, onclick: () => void]>} buttons */
function show(heading, text, buttons) {
  title.textContent = heading;
  note.textContent = text;
  note.hidden = !text;
  choices.replaceChildren(...buttons.map(([textContent, onclick]) => Object.assign(document.createElement("button"), { type: "button", textContent, onclick })));
  if (!dialog.open) dialog.showModal();
  // The button that had it is gone. This also has a screen reader say what the dialog asks now
  title.focus();
}

/**
 * @param {{ snoozed?: number }} task
 * @param {Array<{ label: string, until: string }>} times
 * @param {Partial<Record<keyof typeof OFFERS, () => void>>} can What can be done instead. Left out: not possible.
 * @param {(until: string, reason?: string) => void} put
 */
export function putOff(task, times, can, put) {
  /** @param {string} [reason] */
  const pick = (reason) => show("Put it off until", "", times.map(({ label, until }) => [label, () => (dialog.close(), put(until, reason))]));
  if ((task.snoozed ?? 0) < ASK_AFTER) return pick();
  show("What's in the way?", `This has been put off ${task.snoozed === 2 ? "twice" : `${task.snoozed} times`}.`, Object.entries(REASONS).map(([reason, { label, tip, offers }]) => [label, () => {
    const possible = offers.filter((o) => can[o]);
    if (!possible.length) return pick(reason);
    show(label, tip, [
      ...possible.map((o) => /** @type {[string, () => void]} */ ([OFFERS[o], () => (dialog.close(), can[o]())])),
      ["Put it off anyway", () => pick(reason)],
    ]);
  }]));
}
