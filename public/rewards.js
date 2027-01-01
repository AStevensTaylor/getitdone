// @ts-check
// The Rewards page: things to spend points on. Changes to rewards go through the queue like any other. Buying and
// returning don't, as only the server knows what's left to spend.

import { linked } from "./links.js";

const LIMIT_TEXT = { day: "once a day", week: "once a week", month: "once a month" };
const HAD_TEXT = { day: "You've had this today", week: "You've had this this week", month: "You've had this this month" };
/** Loosest first, as in server/shop.ts. */
const LIMITS = [null, "day", "week", "month"];
const points = (n) => `${n.toLocaleString()} ${n === 1 ? "point" : "points"}`;
const dayName = (date) => new Date(`${date}T12:00`).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });

/** What a value will be after an edit: raised now, or lowered in a day. `rank` puts looser ones lower. */
function adjust(r, key, to, at, rank) {
  const { [key]: coming, ...rest } = r.next;
  if (rank(to) >= rank(r[key])) return Object.assign(r, { [key]: to, next: rest });
  const wait = coming && rank(to) >= rank(coming.to) ? coming.at : new Date(at + 24 * 3_600_000).toISOString();
  r.next = { ...rest, [key]: { to, at: wait } };
}

/** The shop as it will be once the queue has gone. */
function withChanges(shop, ops) {
  const view = structuredClone(shop);
  for (const op of ops) {
    const [what, id, action] = op.path.split("/");
    if (what === "purchases") {
      const p = [...view.purchases, ...view.toGive].find((p) => p.id === id);
      if (p) p.usedAt ??= new Date(op.at).toISOString();
      view.toGive = view.toGive.filter((p) => !p.usedAt);
    }
    if (what !== "rewards") continue;
    if (!id) {
      const { forId, own, ...fields } = op.body;
      const shared = own && view.managed?.find((m) => m.id === forId);
      const reward = { ...fields, ownerId: shared ? forId : shop.me, buyerId: forId, next: {}, hidden: false, reached: false, unsent: true };
      (shared ? shared.rewards : view[forId === shop.me ? "rewards" : "offered"]).push(reward);
      continue;
    }
    const list = [view.rewards, view.offered, ...(view.managed ?? []).map((m) => m.rewards)].find((l) => l.some((r) => r.id === id));
    const r = list?.find((r) => r.id === id);
    if (!r) continue;
    if (op.method === "DELETE") list.splice(list.indexOf(r), 1);
    else if (op.method === "PUT") {
      r.name = op.body.name;
      adjust(r, "price", op.body.price, op.at, (n) => n);
      adjust(r, "every", op.body.every, op.at, (l) => LIMITS.indexOf(l));
    } else if (action === "hide") r.hidden = op.body.hidden;
  }
  return view;
}

/** `now` gives the page's list, its queue and whether it's offline. The rest are the page's own helpers. */
export function setUpRewards({ $, el, api, change, sync, when, person, now }) {
  const page = $("#rewards");
  const form = $("#reward form");
  const field = (name) => form.elements.namedItem(name);
  const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
  let shop = null;
  /** What was asked for and not answered, by reward: asking again with the same id can't pay twice. */
  const asked = new Map();
  let busy = false;
  let noConnection = false;

  const button = (textContent, onclick, className = "", disabled = false) => el("button", { type: "button", textContent, onclick, className, disabled: disabled || busy });
  const say = (message = "") => ($(".error", page).textContent = message);
  const row = (title, notes, ...buttons) =>
    el("li", {}, el("div", {}, el("b", {}, linked(title)), notes.filter(Boolean).map((n) => el("p", { className: "soft", textContent: n }))), el("div", { className: "buttons" }, buttons.flat()));
  const section = (title, rows, ...more) => (rows.length || more.length ? el("section", {}, el("h3", { textContent: title }), rows.length ? el("ul", { className: "rewards" }, rows) : null, more) : null);

  /** Read the shop from the server, or failing that, as it was last time. */
  async function load() {
    try {
      shop = await api("GET", `shop?timeZone=${encodeURIComponent(timeZone())}`);
      await Outbox.set("shop", shop);
      // One of these went through after all
      for (const [reward, id] of asked) if (shop.purchases.some((p) => p.id === id)) asked.delete(reward), say();
      noConnection = false;
    } catch (e) {
      const kept = await Outbox.get("shop");
      shop = kept?.me === now().state.me ? kept : null;
      noConnection = Boolean(e.offline);
      if (!e.offline) say(e.message);
    }
    draw();
  }

  /** Queue a change, show it, and read the shop again once it's gone. */
  async function queue(about, method, path, body) {
    say();
    await change({ id: about.id, title: about.name }, method, path, body);
    draw();
    await sync();
    await load();
  }

  /** Do something only the server can. */
  async function ask(work) {
    if (busy) return;
    busy = true;
    say();
    draw();
    try {
      // Points for work that's still in the queue count too
      if (now().unsent.length) await sync();
      await work();
    } catch (e) {
      say(e.message);
    }
    busy = false;
    await load();
    void sync();
  }

  const buy = (r) => {
    if (!confirm(`Get "${r.name}" for ${points(r.price)}? You'll have ${points(shop.balance - r.price)} left.`)) return;
    return ask(async () => {
      const id = asked.get(r.id) ?? crypto.randomUUID();
      asked.set(r.id, id);
      try {
        await api("POST", `rewards/${r.id}/buy`, { id, price: r.price, timeZone: timeZone() });
      } catch (e) {
        if (e.offline) throw new Error("The server didn't answer. You can try again: you won't pay twice.");
        asked.delete(r.id);
        throw e;
      }
    });
  };

  const cost = (r) => [points(r.price), LIMIT_TEXT[r.every]].filter(Boolean).join(", ");
  /** Changes still to come in. */
  const coming = (r) => [
    r.next.price && `${points(r.next.price.to)} from ${when(r.next.price.at)}`,
    r.next.every && `${LIMIT_TEXT[r.next.every.to]?.replace(/^o/, "O") ?? "No limit"} from ${when(r.next.every.at)}`,
  ];
  const manage = (r) => [button("Edit", () => edit(r), "quiet"), button("Remove", () => confirm(`Remove "${r.name}"?`) && queue(r, "DELETE", `rewards/${r.id}`), "quiet")];

  function shopRow(r) {
    const short = r.price - shop.balance;
    const own = r.ownerId === shop.me;
    return row(r.name, [cost(r), !own && `From ${person(r.ownerId)}`, ...coming(r), r.reached ? HAD_TEXT[r.every] : short > 0 && `${points(short)} to go`],
      button("Get it", () => buy(r), "", r.reached || short > 0 || noConnection || r.unsent),
      own ? manage(r) : button("Hide", () => queue(r, "POST", `rewards/${r.id}/hide`, { hidden: true }), "quiet"));
  }

  function saverRow() {
    const { saver } = shop;
    const short = saver.price - shop.balance;
    const full = saver.held >= saver.most;
    return row(saver.name, [
      `${cost(saver)}, ${saver.most} at most`,
      "If a day would end your streak, one is used by itself and the streak carries on. It can't bring back a streak that has ended.",
      full ? `You have ${saver.held}` : saver.reached ? HAD_TEXT[saver.every] : short > 0 && `${points(short)} to go`,
    ], button("Get it", () => buy(saver), "", full || saver.reached || short > 0 || noConnection));
  }

  function useRow(p) {
    const saver = p.rewardId === shop.saver.id;
    const returnable = Date.now() - Date.parse(p.boughtAt) < shop.returnMs;
    return row(p.name, [`Bought ${when(p.boughtAt)}`, saver ? "Used by itself when you need it" : p.giverId && `Waiting for ${person(p.giverId)} to give it`],
      !saver && !p.giverId && button("Mark as used", () => queue(p, "POST", `purchases/${p.id}/used`)),
      returnable && button("Return", () => confirm(`Return "${p.name}" and get ${points(p.price)} back?`) && ask(() => api("POST", `purchases/${p.id}/return`, { timeZone: timeZone() })), "quiet", noConnection));
  }

  function historyRow(p) {
    const end = p.returnedAt ? "returned" : p.savedDay ? `saved ${dayName(p.savedDay)}` : p.usedAt ? `${p.giverId ? "given" : "used"} ${when(p.usedAt)}` : "not used yet";
    return row(p.name, [`${points(p.price)}, bought ${when(p.boughtAt)}, ${end}`]);
  }

  function draw() {
    if (!page.open) return;
    const open = new Set([...page.querySelectorAll("details[open]")].map((d) => d.dataset.name));
    const fold = (name, rows) => {
      if (!rows.length) return null;
      const d = el("details", { open: open.has(name) }, el("summary", { textContent: `${name} (${rows.length})` }), el("ul", { className: "rewards" }, rows));
      d.dataset.name = name;
      return d;
    };
    $("#rewards-offline").hidden = !noConnection;
    if (!shop) return $("#shop").replaceChildren(el("p", { className: "soft", textContent: noConnection ? "Connect to the server once to see your rewards." : "Loading…" }));
    const view = withChanges(shop, now().unsent.filter((op) => op.me === shop.me));
    const names = new Set(view.rewards.map((r) => r.name.toLowerCase()));
    const ideas = view.ideas.filter((i) => !names.has(i.name.toLowerCase()));
    $("#shop").replaceChildren(...[
      el("p", { className: "balance" }, el("b", { textContent: view.balance.toLocaleString() }), ` ${view.balance === 1 ? "point" : "points"} to spend`),
      section("To give", view.toGive.map((p) => row(p.name, [`${person(p.userId)} bought this ${when(p.boughtAt)}`], button("Mark as given", () => queue(p, "POST", `purchases/${p.id}/given`))))),
      section("Yours to use", view.purchases.filter((p) => !p.usedAt && !p.returnedAt && !p.savedDay).map(useRow)),
      section("Shop", [...view.rewards.filter((r) => !r.hidden).map(shopRow), saverRow()], button("Add a reward", () => edit(null))),
      ideas.length ? section("Ideas", [], el("p", { className: "soft", textContent: "Pick one to change it and add it to your shop." }), el("div", { className: "ideas" }, ideas.map((i) => button(i.name, () => edit(null, i))))) : null,
      section("Offered to others", view.offered.map((r) => row(r.name, [`For ${person(r.buyerId)}`, cost(r), ...coming(r)], manage(r)))),
      ...(view.managed ?? []).map((m) => section(`${person(m.id)}'s shop`, m.rewards.map((r) => row(r.name, [cost(r), ...coming(r)], manage(r))),
        el("p", { className: "soft", textContent: "You set these up together. They buy and use them by themselves." }), button("Add a reward", () => edit(null, null, m.id)))),
      fold("Hidden", view.rewards.filter((r) => r.hidden).map((r) => row(r.name, [cost(r), `From ${person(r.ownerId)}`], button("Show", () => queue(r, "POST", `rewards/${r.id}/hide`, { hidden: false }), "quiet")))),
      fold("History", view.purchases.map(historyRow)),
    ].filter((n) => n !== null));
  }

  // ---- Adding and changing ----

  let editing = null;
  /** Whose shop a new one goes in, when that's someone this person is the partner for. */
  let shopOf = null;
  function edit(reward, idea = null, inShopOf = null) {
    editing = reward;
    shopOf = inShopOf;
    form.reset();
    $(".error", form).textContent = "";
    $("#reward-title").textContent = reward ? "Edit reward" : shopOf ? `Add to ${person(shopOf)}'s shop` : "Add a reward";
    $("#reward-wait").hidden = !reward;
    const from = reward ?? idea;
    if (from) {
      field("name").value = from.name;
      // What was asked for last, or saving another change would call it off
      field("price").value = from.next?.price?.to ?? from.price;
      field("every").value = (from.next?.every ? from.next.every.to : from.every) ?? "";
    }
    const { me, people } = now().state;
    const others = people.filter((p) => p.id !== me);
    field("forId").replaceChildren(new Option("Me", me), ...others.map((p) => new Option(p.name, p.id)));
    $("#reward-for").hidden = Boolean(reward || shopOf) || !others.length;
    $("#reward").showModal();
  }
  form.onsubmit = (event) => {
    event.preventDefault();
    const name = field("name").value.trim();
    if (!name) return ($(".error", form).textContent = "What's the reward?");
    const body = { id: editing?.id ?? crypto.randomUUID(), name, price: Number(field("price").value), every: field("every").value || null, ...(editing ? {} : shopOf ? { forId: shopOf, own: true } : { forId: field("forId").value }) };
    $("#reward").close();
    void queue(body, editing ? "PUT" : "POST", editing ? `rewards/${editing.id}` : "rewards", body);
  };
  $(".cancel", form).onclick = () => $("#reward").close();

  const open = () => {
    say();
    page.showModal();
    draw();
    void load();
  };
  $("#open-rewards").onclick = $("#to-give").onclick = open;
  $("#rewards-close").onclick = () => page.close();

  /** Show what's left to spend, and what's waiting to be given, on the main page. */
  return function header() {
    const { balance, toGive } = now().state;
    const link = $("#open-rewards");
    link.hidden = balance === undefined;
    link.textContent = points(balance ?? 0);
    link.ariaLabel = `Rewards: ${points(balance ?? 0)} to spend`;
    $("#to-give").hidden = !toGive;
    $("#to-give").textContent = toGive === 1 ? "Someone bought a reward from you. See what to give" : `${toGive} rewards were bought from you. See what to give`;
  };
}
