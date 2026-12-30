// @ts-check
// Accountability partners and taking turns: what's shown about them, and their fields in the editor.

/** Whose turn it is, and who's next. */
export function turnText({ rotation, ownerId }, me, person) {
  const at = rotation?.indexOf(ownerId) ?? -1;
  if (at === -1) return null;
  return `${ownerId === me ? "Your" : `${person(ownerId)}'s`} turn. Next: ${person(rotation[(at + 1) % rotation.length])}.`;
}

/** Make a partner's change that hasn't been sent yet. True if that's what this was. */
export function applyPartner(view, op) {
  const [, id, action] = op.path.split("/");
  if (!["agree", "decline", "stepdown"].includes(action)) return false;
  const task = view.counting?.find((t) => t.id === id);
  if (task && action === "stepdown") view.counting.splice(view.counting.indexOf(task), 1);
  else if (task) Object.assign(task, { unlockAsked: null, locked: action === "decline" });
  return true;
}

/** The cards for other people's tasks that this person only has a part in. */
export function peopleCards({ el, change, when, person, me }) {
  const due = (task) => {
    const late = task.due && Date.parse(task.due) < Date.now();
    return el("span", { className: late ? "late" : "", textContent: task.due ? `Due ${when(task.due)}` : "No due time" });
  };
  const button = (textContent, onclick, className = "") => el("button", { type: "button", textContent, onclick, className });
  return {
    partner(task) {
      const answer = (action) => change(task, "POST", `tasks/${task.id}/${action}`, { asked: task.unlockAsked });
      return el("article", { className: "task" },
        el("h3", { textContent: task.title }),
        el("p", { className: "meta" }, due(task), `, for ${person(task.ownerId)}${task.locked ? ", locked" : ""}, ${task.points} points`),
        task.unlockAsked && el("p", { textContent: `${person(task.creatorId)} asks to unlock this. Unlocked, it can be changed, put off or deleted.` }),
        el("div", { className: "buttons" },
          task.unlockAsked && [button("Unlock it", () => answer("agree"), "primary"), button("Keep it locked", () => answer("decline"))],
          el("span", { className: "more" }, button("Step down", () => confirm(`Stop being the partner for "${task.title}"? Unlocking it will then take 24 hours.`) && change(task, "POST", `tasks/${task.id}/stepdown`), "quiet")),
        ),
      );
    },
    turn: (task) => el("article", { className: "task" }, el("h3", { textContent: task.title }), el("p", { className: "meta" }, due(task)), el("p", { className: "soft", textContent: turnText(task, me, person) })),
  };
}

const same = (a, b) => a.length === b.length && a.every((id, n) => id === b[n]);

/** The editor's fields for who takes turns and who the partner is. `current` gives the list as it is now. */
export function peopleFields(form, el, current) {
  const field = (name) => form.elements.namedItem(name);
  const turns = form.querySelector("#turns"), partner = form.querySelector("#partner");
  /** Everyone taking turns, in order. Empty, or two or more with the task's own person among them. */
  let order = [];
  let drawnFor = null;

  const repeats = () => Boolean(field("repeat").value);
  const rotation = () => (repeats() ? order : []);
  const nameOf = (id) => (id === current().me ? "you" : current().people.find((p) => p.id === id)?.name ?? "someone");

  /** Bring the fields in line with the rest of the form. */
  function draw() {
    const { me, people } = current(), owner = field("ownerId").value;
    if (order.length && !order.includes(owner)) order = [...order, owner];
    turns.hidden = people.length < 2 || !repeats();
    if (drawnFor !== owner) {
      drawnFor = owner;
      turns.querySelector("div").replaceChildren(...people.filter((p) => p.id !== owner).map((p) => {
        const box = el("input", { type: "checkbox", checked: order.includes(p.id) });
        box.onchange = () => {
          const first = field("ownerId").value;
          order = box.checked ? [...(order.length ? order : [first]), p.id] : order.filter((id) => id !== p.id);
          if (order.length < 2) order = [];
        };
        return el("label", { className: "choice" }, box, el("span", { textContent: p.id === me ? "Me" : p.name }));
      }));
    }
    const at = order.indexOf(owner);
    const line = [...order.slice(at), ...order.slice(0, at)].map(nameOf).join(", then ").replace(/^you,/, "You,");
    turns.querySelector("p").textContent = order.length ? `${line}, and round again. Doing it passes the turn on. Missing or skipping it doesn't.` : "";

    const able = people.filter((p) => p.id !== me && p.id !== owner && !rotation().includes(p.id));
    const chosen = field("partnerId").value;
    field("partnerId").replaceChildren(new Option("Nobody", ""), ...able.map((p) => new Option(p.name, p.id)));
    field("partnerId").value = able.some((p) => p.id === chosen) ? chosen : "";
    partner.hidden = able.length === 0;
    partner.querySelector("p").hidden = !field("partnerId").value;
  }
  return {
    /** To be called whenever the form changes. */
    draw,
    /** Fill them in from a task, or for a new one. The rest of the form comes first. */
    show(task, usual) {
      order = [...(task?.rotation ?? [])];
      drawnFor = null;
      const chosen = (task ? task.partnerId : usual) ?? "";
      field("partnerId").replaceChildren(new Option("", chosen));
      field("partnerId").value = chosen;
      draw();
    },
    /**
     * Put them in a task that's about to be saved. When editing, only what was changed: the turn may have moved, or the
     * partner stepped down, since this device last heard.
     */
    read(body, was) {
      const partnerId = field("partnerId").value || null;
      if (!was) return Object.assign(body, { partnerId, rotation: rotation() });
      if (partnerId !== (was.partnerId ?? null)) body.partnerId = partnerId;
      const before = was.rotation ?? [], after = rotation();
      if (!before.length && !after.length) return body;
      const moved = body.ownerId !== was.ownerId;
      if (moved || !same(before, after)) body.rotation = after;
      if (!moved) delete body.ownerId;
      return body;
    },
  };
}
