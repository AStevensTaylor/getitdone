// @ts-check
// "What should I do now?": asks the server for one task, or picks one here by the same rules it falls back on.

import { canStart, choose } from "/choose.js";
import { linked } from "./links.js";

/** What has been turned down, and when that last happened. The next sitting starts afresh, even if the page stayed open. */
let turnedDown = { ids: new Set(), at: 0 };
const SITTING = 2 * 3_600_000;

/** `lists` gives the open tasks as shown here and as the server has them, and `show` goes to a task's card. */
export function setUpNow({ $, api, lists, isOffline, show }) {
  const dialog = $("#now"), form = $("form", dialog), answer = $(".answer", dialog);
  let attempt = 0, chosen = null;
  const pages = (page) => {
    form.hidden = page !== form;
    answer.hidden = page !== answer;
  };
  const working = (yes) => {
    for (const b of dialog.querySelectorAll(".ask, .other")) b.disabled = yes;
    $(".ask", dialog).textContent = yes ? "Choosing…" : "Choose for me";
    $(".other", dialog).textContent = yes ? "Choosing…" : "Something else";
  };
  const field = (name) => form.elements.namedItem(name).value;

  async function ask() {
    const mine = ++attempt;
    const situation = { minutes: Number(field("minutes")) || null, energy: field("energy") || null };
    const note = field("note").trim();
    working(true);
    const { here, server } = lists();
    const able = here.filter((t) => canStart(t));
    const tasks = able.filter((t) => !turnedDown.ids.has(t.id));
    let choice = null;
    if (tasks.length && !isOffline()) {
      // Tasks that are finished here, with that still on its way, aren't to be offered either
      const not = server.map((t) => t.id).filter((id) => !tasks.some((t) => t.id === id));
      choice = await api("POST", "now", { ...situation, note, not, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }).catch(() => null);
    }
    // The dialog may have been closed while the model was thinking
    if (mine !== attempt) return;
    if (!tasks.some((t) => t.id === choice?.id)) choice = choose(tasks, situation);
    chosen = tasks.find((t) => t.id === choice?.id) ?? null;
    working(false);
    $("h3", answer).replaceChildren(...linked(chosen?.title ?? (able.length ? "That was everything." : "Nothing can be started right now.")));
    $(".why", answer).textContent = choice?.why ?? (able.length ? "You've been through all the tasks you can start now." : "");
    $(".first", answer).hidden = !choice;
    $(".first span", answer).replaceChildren(...linked(choice?.first ?? ""));
    $(".unread", answer).hidden = !choice || !note || choice.by === "model";
    $(".do", answer).hidden = $(".other", answer).hidden = !chosen;
    $(".again", answer).hidden = Boolean(chosen) || !able.length;
    pages(answer);
    $("h3", answer).focus();
  }

  $("#what-now").onclick = () => {
    if (Date.now() - turnedDown.at > SITTING) turnedDown.ids.clear();
    form.reset();
    working(false);
    pages(form);
    dialog.showModal();
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    void ask();
  };
  $(".other", answer).onclick = () => {
    turnedDown.ids.add(chosen.id);
    turnedDown.at = Date.now();
    void ask();
  };
  $(".again", answer).onclick = () => {
    turnedDown.ids.clear();
    void ask();
  };
  $(".do", answer).onclick = () => {
    dialog.close();
    show(chosen.id);
  };
  for (const b of dialog.querySelectorAll(".cancel")) b.onclick = () => dialog.close();
  dialog.addEventListener("close", () => attempt++);
}
