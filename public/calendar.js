// @ts-check
// The calendar page: a week at a time, with what's due each day.

const WEEKS = 4;
/** The start of a day, counted from today. */
const day = (/** @type {number} */ n) => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
};

/** What's due on one day, in order. Overdue tasks are under today. Runs still to come can't be done yet. */
function dueOn(tasks, n) {
  const from = n === 0 ? -Infinity : day(n).getTime(), to = day(n + 1).getTime();
  const within = (iso) => Date.parse(iso) >= from && Date.parse(iso) < to;
  return tasks
    .flatMap((task) => [
      ...(task.due && within(task.due) ? [{ task, at: task.due, upcoming: Boolean(task.opensAt) && Date.parse(task.opensAt) > Date.now() }] : []),
      ...(task.upcoming ?? []).filter(within).map((at) => ({ task, at, upcoming: true })),
    ])
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** `tasks` gives the open tasks, and `show` goes to a task's card. */
export function setUpCalendar({ $, el, tasks, when, show }) {
  const dialog = $("#calendar");
  let week = 0;
  const go = (task) => {
    dialog.close();
    show(task.id);
  };
  const row = (task, time, className = "") => el("li", {}, el("button", { type: "button", className: "entry", onclick: () => go(task) }, el("span", { className: `at ${className}`, textContent: time }), el("span", { textContent: task.title })));
  const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const entry = ({ task, at, upcoming }) => {
    if (upcoming) return el("li", { className: "entry soft" }, el("span", { className: "at", textContent: clock(at) }), el("span", { textContent: `${task.title} (upcoming)` }));
    const late = Date.parse(at) < Date.now();
    return row(task, late ? `Overdue, ${when(at)}` : clock(at), late ? "late" : "");
  };
  const section = (title, items, id = "") => el("section", {}, el("h3", { id, tabIndex: -1, textContent: title }), items.length ? el("ul", {}, items) : el("p", { className: "soft", textContent: "Nothing due." }));

  function draw() {
    const open = tasks();
    const days = Array.from({ length: 7 }, (_, i) => week * 7 + i).map((n) => ({ n, date: day(n), due: dueOn(open, n) }));
    const name = ({ n, date }) => `${n === 0 ? "Today, " : n === 1 ? "Tomorrow, " : ""}${date.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })}`;
    $(".week", dialog).replaceChildren(...days.map((d) =>
      el("button", {
        type: "button",
        className: d.n === 0 ? "today" : "",
        ariaLabel: `${name(d)}: ${d.due.length || "nothing"} due`,
        onclick: () => {
          const heading = $(`#day-${d.n}`);
          heading.scrollIntoView();
          heading.focus({ preventScroll: true });
        },
      }, el("span", { textContent: d.date.toLocaleDateString([], { weekday: "short" }) }), el("b", { textContent: String(d.date.getDate()) }), el("i", { hidden: !d.due.length })),
    ));
    const later = open.filter((t) => t.due && Date.parse(t.due) >= day(WEEKS * 7).getTime());
    const anytime = open.filter((t) => !t.due);
    $(".agenda", dialog).replaceChildren(
      ...days.map((d) => section(name(d), d.due.map(entry), `day-${d.n}`)),
      ...(week === WEEKS - 1 && later.length ? [section("Later", later.map((t) => row(t, when(t.due))))] : []),
      ...(anytime.length ? [section("No due time", anytime.map((t) => row(t, "")))] : []),
    );
    $(".earlier", dialog).disabled = week === 0;
    $(".later", dialog).disabled = week === WEEKS - 1;
  }
  const move = (by) => {
    week += by;
    draw();
    dialog.scrollTop = 0;
  };
  $(".earlier", dialog).onclick = () => move(-1);
  $(".later", dialog).onclick = () => move(1);
  $(".cancel", dialog).onclick = () => dialog.close();
  $("#open-calendar").onclick = () => {
    week = 0;
    draw();
    dialog.showModal();
    dialog.scrollTop = 0;
  };
}
