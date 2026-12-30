import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { createApp } from "../server/app.ts";
import { Notifier } from "../server/notify.ts";
import { adjust, periodStart, SAVER } from "../server/shop.ts";
import { summarise, type Result, type Saver } from "../server/stats.ts";
import { Store, type User } from "../server/store.ts";
import { clockStore, FakePush, FakeVision, input, newChecker, subscription, tempDir } from "./helpers.ts";

const day = (n: number, time = "12:00") => `2026-03-${String(n).padStart(2, "0")}T${time}:00.000Z`;
const result = (status: Result["status"], due: string, closedAt = due): Result => ({ status, due, closedAt, points: 10, snoozed: 0 });
const done = (...days: number[]) => days.map((n) => result("done", day(n)));
const missed = (...days: number[]) => days.map((n) => result("missed", day(n)));
const reward = (over: object = {}) => ({ id: randomUUID(), name: "An episode", price: 50, every: null, ...over });

test("a streak saver carries the streak over a day that would have ended it", () => {
  const s = (results: Result[], savers: string[], { now = day(10), zone = "UTC", open = [] as string[] } = {}) => {
    const r = summarise(results, open, zone, Date.parse(now), savers.map((boughtAt, n): Saver => ({ id: String(n), boughtAt })));
    return [r.streak, r.bestStreak, r.saved.map((x) => `${x.date} ${x.saver}`)];
  };
  assert.deepEqual(s([...done(6, 7, 9), ...missed(8)], [day(6)]), [3, 3, ["2026-03-08 0"]]);
  // Each covers one day, the oldest first
  assert.deepEqual(s([...done(5, 6, 9), ...missed(7, 8)], [day(5), day(6)]), [3, 3, ["2026-03-07 0", "2026-03-08 1"]]);
  assert.deepEqual(s([...done(5, 6, 9), ...missed(7, 8)], [day(5)]), [1, 2, ["2026-03-07 0"]]);
  // Bought on the day itself is in time. Once it's over, that streak has ended, and the saver is kept for another
  assert.deepEqual(s([...done(6, 7, 9), ...missed(8)], [day(8, "23:59")]), [3, 3, ["2026-03-08 0"]]);
  assert.deepEqual(s([...done(6, 7, 9), ...missed(8)], [day(9, "00:00")]), [1, 2, []]);
  assert.deepEqual(s([...done(3, 5, 7), ...missed(4, 6)], [day(5)]), [2, 2, ["2026-03-06 0"]]);
  // Nothing to save: no streak yet, a day with nothing due, or a day that isn't over
  assert.deepEqual(s([...missed(7), ...done(9)], [day(5)]), [1, 1, []]);
  assert.deepEqual(s(done(6, 9), [day(5)]), [2, 2, []]);
  assert.deepEqual(s(done(9), [day(5)], { open: [day(10)] }), [1, 1, []]);
  // A task that's still open counts too
  assert.deepEqual(s(done(9), [day(5)], { open: [day(10)], now: day(11) }), [1, 1, ["2026-03-10 0"]]);
  // 20:00 on the 8th in London is the 9th in Tokyo, where the 8th was over by then
  const bought = [day(8, "20:00")];
  assert.deepEqual(s([...done(7, 9), ...missed(8)], bought, { zone: "Europe/London" }), [2, 2, ["2026-03-08 0"]]);
  assert.deepEqual(s([...done(7, 9), ...missed(8)], bought, { zone: "Asia/Tokyo" }), [1, 1, []]);
});

test("a lower price or a looser limit waits, and asking again doesn't start the wait over", () => {
  assert.deepEqual(adjust(100, undefined, 120, "b"), { now: 120 });
  assert.deepEqual(adjust(100, undefined, 50, "b"), { now: 100, coming: { to: 50, at: "b" } });
  assert.deepEqual(adjust(100, { to: 50, at: "a" }, 50, "b"), { now: 100, coming: { to: 50, at: "a" } });
  assert.deepEqual(adjust(100, { to: 50, at: "a" }, 70, "b"), { now: 100, coming: { to: 70, at: "a" } });
  assert.deepEqual(adjust(100, { to: 50, at: "a" }, 10, "b"), { now: 100, coming: { to: 10, at: "b" } });
  assert.deepEqual(adjust(100, { to: 50, at: "a" }, 100, "b"), { now: 100 });
});

test("days, weeks and months start where the person is", () => {
  const now = Date.parse("2026-03-29T20:00:00Z"); // A Sunday, the day the clocks change in London
  assert.equal(periodStart("day", "Europe/London", now), "2026-03-29T00:00:00.000Z");
  assert.equal(periodStart("week", "Europe/London", now), "2026-03-23T00:00:00.000Z");
  assert.equal(periodStart("month", "Europe/London", now), "2026-03-01T00:00:00.000Z");
  assert.equal(periodStart("week", "Asia/Tokyo", now), "2026-03-29T15:00:00.000Z");
});

/** A store in which Alice has earned 80 points for each of `days`. */
function rich(t: TestContext, days: number[]) {
  const at = clockStore(t, day(days[0]!));
  for (const n of days) {
    at.set(day(n));
    at.store.finish(at.store.add(input({ size: "huge" })).id, "done");
  }
  return at;
}

test("changes to a reward come in when they should", (t) => {
  const { store, set } = clockStore(t, day(1));
  const { shop } = store;
  const { id } = shop.add(store.me, reward({ price: 100, every: "week" }));
  const edit = (price: number, every: "day" | "week" | "month" | null) => shop.edit(shop.reward(id)!, { name: "Film", price, every });
  const now = () => { const r = shop.reward(id)!; return [r.name, r.price, r.every]; };
  edit(40, "month");
  assert.deepEqual(now(), ["Film", 100, "month"]);
  edit(40, null);
  set(day(2, "11:59"));
  assert.deepEqual(now(), ["Film", 100, "month"]);
  set(day(2));
  assert.deepEqual(now(), ["Film", 40, null]);
  assert.deepEqual(shop.reward(id)!.next, {});
  edit(60, "day");
  assert.deepEqual(now(), ["Film", 60, "day"]);
});

test("spending leaves the total alone, and deleting the task or the reward leaves the balance alone", (t) => {
  const { store } = rich(t, [1, 2]);
  const { shop, me } = store;
  const r = shop.add(me, reward());
  const p = shop.buy(randomUUID(), me, r);
  assert.deepEqual([shop.balance(me), store.stats(me, "UTC").points, store.stats(me, "UTC").streak], [110, 160, 2]);
  for (const task of store.closed(me, 10)) store.remove(task.id);
  shop.edit(r, { name: "Two episodes", price: 90, every: null });
  shop.remove(r.id);
  assert.equal(shop.balance(me), 110);
  assert.deepEqual([shop.purchase(p.id)!.name, shop.purchase(p.id)!.price], ["An episode", 50]);
});

test("limits and returns", (t) => {
  const { store, set } = rich(t, [1, 2, 3]);
  const { shop, me } = store;
  const r = shop.add(me, reward({ every: "day" }));
  const buy = () => shop.whyNot(me, r, r.price, "UTC") ?? shop.buy(randomUUID(), me, r);
  const first = buy();
  assert.ok(typeof first === "object");
  assert.equal(buy(), "You can only get this once a day.");
  set(day(3, "12:10"));
  assert.equal(shop.whyNoReturn(first, "UTC"), null);
  shop.giveBack(first.id);
  assert.equal(shop.balance(me), 240);
  assert.match(shop.whyNoReturn(shop.purchase(first.id)!, "UTC")!, /already/);
  const second = buy();
  assert.ok(typeof second === "object");
  shop.use(second, 0);
  assert.equal(shop.purchase(second.id)!.usedAt, second.boughtAt);
  assert.match(shop.whyNoReturn(shop.purchase(second.id)!, "UTC")!, /used/);
  set(day(4));
  const third = buy();
  assert.ok(typeof third === "object");
  set(day(4, "12:11"));
  assert.match(shop.whyNoReturn(third, "UTC")!, /10 minutes/);
  assert.equal(shop.whyNot(me, { id: "x", price: 141, every: null, ownerId: me }, 141, "UTC"), "You need 1 more point for this.");
});

test("streak savers: one a week, two at a time, and gone once used", (t) => {
  const { store, set } = rich(t, [2, 3, 4, 5, 6, 7, 8, 9]);
  const { shop, me } = store;
  const saver = { ...SAVER, ownerId: me };
  const buy = () => shop.whyNot(me, saver, SAVER.price, "UTC") ?? shop.buy(randomUUID(), me, saver).id;
  const first = buy();
  assert.match(buy(), /once a week/);
  set(day(16));
  buy();
  set(day(23));
  assert.match(buy(), /at most/);
  // The 24th slips, which uses the first. That makes room for another
  store.add(input({ due: day(24) }));
  set(day(25));
  const { saver: held, purchases } = shop.view(me, "UTC");
  assert.equal(held.held, 1);
  assert.equal(purchases.find((p) => p.id === first)!.savedDay, "2026-03-24");
  assert.match(shop.whyNoReturn(shop.purchase(first)!, "UTC")!, /used/);
  assert.equal(store.stats(me, "UTC").streak, 8);
  assert.doesNotMatch(buy(), /at most|once/);
});

async function shopApp(t: TestContext) {
  const store = new Store(tempDir(t));
  const push = new FakePush();
  const vision = new FakeVision();
  const server = createApp({ store, checker: newChecker(store, vision), vision, notifier: new Notifier(store, push), push, maps: { tile: async () => Buffer.from(""), find: async () => [] }, auth: "tailscale" });
  await new Promise<void>((go) => server.listen(0, "127.0.0.1", go));
  t.after(() => { server.closeAllConnections(); server.close(); store.close(); });
  const { port } = server.address() as AddressInfo;
  const person = (name: string) => {
    const user: User = store.signIn(`${name.toLowerCase()}@example.com`, name);
    store.subscribe(user.id, subscription(name));
    // Not fetch, which won't send another Host
    const call = (method: string, path: string, body?: unknown) =>
      new Promise<{ status: number; data: any }>((done, fail) => {
        const headers = { host: "todo.example.ts.net", "x-getitdone": "1", "tailscale-user-login": user.login, "tailscale-user-name": name };
        const req = request({ host: "127.0.0.1", port, method, path: `/api/${path}`, headers, agent: false }, async (res) => done({ status: res.statusCode!, data: JSON.parse((await res.toArray()).join("")) }));
        req.on("error", fail).end(body === undefined ? undefined : JSON.stringify(body));
      });
    return {
      id: user.id, call,
      shop: async () => (await call("GET", "shop?timeZone=UTC")).data,
      earn: () => store.finish(store.add(input({ size: "huge" }), user.id).id, "done"),
      buy: (id: string, price: number, purchase = randomUUID()) => call("POST", `rewards/${id}/buy`, { id: purchase, price, timeZone: "UTC" }),
    };
  };
  return { person, push };
}

test("buying is exact, however often and from wherever it's asked", async (t) => {
  const alice = (await shopApp(t)).person("Alice");
  alice.earn();
  const r = reward();
  assert.equal((await alice.call("POST", "rewards", r)).data.balance, 80);
  const purchase = randomUUID();
  // The same request, sent again
  const same = await Promise.all([1, 2, 3].map(() => alice.buy(r.id, 50, purchase)));
  assert.deepEqual(same.map((x) => [x.status, x.data.balance]), [[200, 30], [200, 30], [200, 30]]);
  assert.equal((await alice.shop()).purchases.length, 1);
  alice.earn();
  // Several devices at once, with points for two
  const many = await Promise.all(Array.from({ length: 6 }, () => alice.buy(r.id, 50)));
  assert.deepEqual(many.map((x) => x.status).sort(), [200, 200, 409, 409, 409, 409]);
  assert.equal((await alice.shop()).balance, 10);
  // They agreed to another price
  alice.earn();
  assert.equal((await alice.buy(r.id, 40)).status, 409);
  assert.equal((await alice.buy(SAVER.id, 1)).status, 409);
  assert.equal((await alice.buy(SAVER.id, SAVER.price)).data.error, "You need 60 more points for this.");
  assert.equal((await alice.call("POST", "rewards", reward({ price: -50 }))).status, 400);
  assert.equal((await alice.call("POST", "rewards", reward({ price: 0.5 }))).status, 400);
  const got = (await alice.shop()).purchases;
  assert.equal((await alice.call("POST", `purchases/${got[0].id}/used`)).status, 200);
  assert.equal((await alice.call("POST", `purchases/${got[0].id}/return`, { timeZone: "UTC" })).status, 409);
  assert.equal((await alice.call("POST", `purchases/${got[1].id}/return`, { timeZone: "UTC" })).data.balance, 140);
  assert.equal((await alice.call("POST", `purchases/${got[1].id}/used`)).status, 409);
});

test("a reward offered to someone else: who may do what", async (t) => {
  const { person, push } = await shopApp(t);
  const [alice, bob, carol] = [person("Alice"), person("Bob"), person("Carol")];
  const r = reward({ forId: bob.id });
  const said = () => push.sent.splice(0).map((m) => `${m.endpoint.split("/").at(-1)}: ${m.message.body}`);
  assert.equal((await alice.call("POST", "rewards", reward({ forId: "nobody" }))).status, 400);
  assert.equal((await alice.call("POST", "rewards", r)).status, 200);
  assert.deepEqual(said(), ["Bob: Alice offers you this for 50 points."]);
  assert.deepEqual([(await alice.shop()).offered.length, (await bob.shop()).rewards.length, (await carol.shop()).rewards.length], [1, 1, 0]);

  // Bob's points pay, not Alice's
  alice.earn();
  assert.equal((await bob.buy(r.id, 50)).status, 409);
  bob.earn();
  assert.equal((await alice.buy(r.id, 50)).status, 403);
  assert.equal((await carol.buy(r.id, 50)).status, 404);
  for (const [who, status] of [[bob, 403], [carol, 404]] as const) {
    assert.equal((await who.call("PUT", `rewards/${r.id}`, { ...r, price: 60 })).status, status);
    assert.equal((await who.call("DELETE", `rewards/${r.id}`)).status, status);
  }
  assert.equal((await alice.call("POST", `rewards/${r.id}/hide`, { hidden: true })).status, 403);
  assert.equal((await bob.call("POST", `rewards/${r.id}/hide`, { hidden: true })).status, 200);
  assert.equal((await bob.shop()).rewards[0].hidden, true);
  assert.equal("hidden" in (await alice.shop()).offered[0], false);

  assert.equal((await bob.buy(r.id, 50)).data.balance, 30);
  assert.deepEqual(said(), ["Alice: Bob bought this for 50 points. It's yours to give."]);
  assert.equal((await alice.call("DELETE", `rewards/${r.id}`)).data.toGive, 1);
  const { toGive } = await alice.shop();
  const path = `purchases/${toGive[0].id}`;
  assert.equal((await bob.call("POST", `${path}/used`)).status, 403);
  assert.equal((await bob.call("POST", `${path}/given`)).status, 403);
  assert.equal((await alice.call("POST", `${path}/return`, { timeZone: "UTC" })).status, 403);
  assert.equal((await carol.call("POST", `${path}/given`)).status, 404);
  assert.equal((await alice.call("POST", `${path}/given`)).data.toGive, 0);
  assert.deepEqual(said(), ["Bob: Alice has given you this."]);
  assert.ok((await bob.shop()).purchases[0].usedAt);
  assert.equal((await bob.call("POST", `${path}/return`, { timeZone: "UTC" })).status, 409);
});

test("a day for something offered is the giver's, whatever time the buyer's phone says", (t) => {
  const { store, set } = rich(t, [1, 2, 3]);
  const { shop, me } = store;
  const r = shop.add(store.signIn("bob@example.com", "Bob").id, reward({ every: "day", forId: me }));
  set(day(4, "09:50"));
  shop.buy(randomUUID(), me, r);
  set(day(4, "10:10"));
  // Midnight was ten minutes ago there
  assert.equal(shop.whyNot(me, r, r.price, "Pacific/Kiritimati"), "You can only get this once a day.");
});

test("a partner sets up someone's shop with them, once they're let in", async (t) => {
  const { person, push } = await shopApp(t);
  const [alice, bob, carol] = [person("Alice"), person("Bob"), person("Carol")];
  const own = reward({ name: "A lie-in", price: 100 });
  await alice.call("POST", "rewards", own);
  const change = { ...own, name: "A long lie-in", price: 120 };
  const add = (who: typeof bob, id = randomUUID()) => who.call("POST", "rewards", reward({ id, name: "A takeaway", price: 300, forId: alice.id, own: true }));
  await alice.call("PUT", "settings", { partnerId: bob.id });
  assert.deepEqual((await bob.shop()).managed, []);
  assert.deepEqual([(await add(bob)).status, (await bob.call("PUT", `rewards/${own.id}`, change)).status], [403, 404]);

  await alice.call("PUT", "settings", { partnerShop: true });
  assert.match(push.sent.at(-1)!.message.body, /^Alice lets you/);
  assert.deepEqual((await bob.shop()).managed.map((m: any) => [m.id, m.rewards.map((r: any) => [r.name, "hidden" in r])]), [[alice.id, [["A lie-in", false]]]]);
  const added = randomUUID();
  assert.equal((await add(bob, added)).status, 200);
  assert.deepEqual([push.sent.at(-1)!.endpoint, push.sent.at(-1)!.message.body], [subscription("Alice").endpoint, "Bob added this to your shop for 300 points."]);
  assert.equal((await bob.call("PUT", `rewards/${own.id}`, change)).status, 200);
  assert.equal((await alice.shop()).rewards.find((r: any) => r.id === own.id).price, 120);
  // It's hers: she can change it, and uses it herself. He can't buy it
  for (let n = 0; n < 4; n++) alice.earn();
  assert.equal((await bob.buy(added, 300)).status, 403);
  assert.equal((await alice.buy(added, 300)).status, 200);
  assert.equal((await alice.shop()).purchases[0].giverId, null);
  assert.equal((await alice.call("DELETE", `rewards/${added}`)).status, 200);

  // Nobody else gets in, and what others offer her stays between them
  assert.deepEqual([(await add(carol)).status, (await carol.call("DELETE", `rewards/${own.id}`)).status], [403, 404]);
  const offer = reward({ name: "A cake", forId: alice.id });
  await carol.call("POST", "rewards", offer);
  assert.equal((await bob.call("PUT", `rewards/${offer.id}`, offer)).status, 404);
  assert.equal((await bob.shop()).managed[0].rewards.length, 1);

  // An older app sends back what was set for the last partner, or leaves it out. Neither lets the new one in
  for (const old of [{ partnerShop: true }, {}]) {
    await alice.call("PUT", "settings", { partnerId: bob.id, partnerShop: true, forPartner: bob.id });
    assert.equal((await bob.shop()).managed.length, 1);
    await alice.call("PUT", "settings", { partnerId: carol.id, ...old });
    assert.deepEqual((await carol.shop()).managed, []);
  }
  await alice.call("PUT", "settings", { partnerId: carol.id, partnerShop: false });
  assert.deepEqual([(await bob.shop()).managed, (await carol.shop()).managed], [[], []]);
  assert.equal((await bob.call("DELETE", `rewards/${own.id}`)).status, 404);
});
