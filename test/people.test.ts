// Accountability partners and taking turns, over the API and on a clock the test moves.

import assert from "node:assert/strict";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { createApp } from "../server/app.ts";
import { Checker } from "../server/checker.ts";
import { Notifier } from "../server/notify.ts";
import { Store, type TaskInput } from "../server/store.ts";
import { clockStore, FakePush, FakeVision, input, JPEG, subscription, tempDir } from "./helpers.ts";

const HOUR = 3_600_000;
const from = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();
/** When a device that was offline made its change. */
const madeAt = (hours: number) => ({ "x-at": String(Date.now() + hours * HOUR) });

type Call = (method: string, path: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; data: any }>;

/** An app with these people signed in, each with a phone that gets notifications. */
async function app(t: TestContext) {
  const store = new Store(tempDir(t));
  const push = new FakePush(), vision = new FakeVision();
  const notifier = new Notifier(store, push);
  const checker = new Checker(store, vision, notifier);
  const server = createApp({ store, checker, vision, notifier, push, maps: { tile: async () => Buffer.from("png"), find: async () => [] }, auth: "tailscale" });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(async () => { server.closeAllConnections(); server.close(); await checker.run(); store.close(); });
  const { port } = server.address() as AddressInfo;
  const as = (name: string): Call => (method, path, body, headers = {}) =>
    new Promise((done, fail) => {
      const req = request({ port, host: "127.0.0.1", method, path: `/api/${path}`, headers: { host: "todo.example.ts.net", "x-getitdone": "1", "tailscale-user-login": `${name.toLowerCase()}@example.com`, "tailscale-user-name": name, ...headers } }, async (res) => {
        const chunks: Buffer[] = [];
        for await (const c of res) chunks.push(c);
        done({ status: res.statusCode!, data: res.headers["content-type"]?.includes("json") ? JSON.parse(Buffer.concat(chunks).toString()) : null });
      }).on("error", fail);
      req.end(body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body));
    });
  const people = { alice: as("Alice"), bob: as("Bob"), carol: as("Carol") };
  const ids = { alice: "", bob: "", carol: "" };
  for (const name of ["alice", "bob", "carol"] as const) {
    ids[name] = (await people[name]("GET", "tasks")).data.me;
    await people[name]("POST", "push", subscription(name));
  }
  /** What a person's phone has shown. */
  const told = (name: string) => push.sent.filter((s) => s.endpoint.endsWith(`/${name}`)).map((s) => s.message.body);
  const list = async (who: Call) => (await who("GET", "tasks")).data;
  /** Add a task as Alice, and lock it if asked. */
  const add = async (over: Partial<TaskInput>, locked = false) => {
    const id = crypto.randomUUID();
    const added = await people.alice("POST", "tasks", { ...input(over), id });
    assert.equal(added.status, 200, added.data.error);
    // Not over the API, which would first close one that ran out of time
    if (locked) store.lock(id);
    return id;
  };
  return { ...people, ids, store, checker, notifier, told, list, add };
}

// ---- Partners ----

test("unlocking a task with a partner waits for them, not for a day", async (t) => {
  const { alice, bob, carol, ids, store, told, list, add } = await app(t);
  const id = await add({ partnerId: ids.bob }, true);
  const asked = (await alice("POST", `tasks/${id}/unlock`)).data.open[0];
  assert.deepEqual([asked.locked, asked.unlockAt], [true, null]);
  assert.ok(asked.unlockAsked);
  await alice("POST", `tasks/${id}/unlock`);
  assert.deepEqual(told("bob"), ["Alice asks you to agree to unlock this."]);

  const answer = { asked: asked.unlockAsked };
  for (const who of [alice, carol]) assert.equal((await who("POST", `tasks/${id}/agree`, answer)).status, 404);
  assert.equal((await bob("POST", `tasks/${id}/decline`, answer)).status, 200);
  assert.deepEqual([store.get(id)!.locked, store.get(id)!.unlockAsked], [true, null]);
  assert.equal((await bob("POST", `tasks/${id}/agree`, answer)).status, 409);

  const again = (await alice("POST", `tasks/${id}/unlock`)).data.open[0].unlockAsked;
  assert.equal((await bob("POST", `tasks/${id}/agree`, { asked: again })).data.counting[0].locked, false);
  assert.equal((await list(alice)).open[0].locked, false);
  assert.deepEqual(told("alice"), ["Bob didn't agree, so it stays locked.", "Bob agreed, so it's unlocked."]);
});

test("an answer to a request that was withdrawn doesn't count for a later one", async (t) => {
  const { alice, bob, ids, store, add } = await app(t);
  const id = await add({ partnerId: ids.bob }, true);
  const { unlockAsked: asked } = (await alice("POST", `tasks/${id}/unlock`)).data.open[0];
  assert.equal((await alice("POST", `tasks/${id}/lock`)).data.open[0].unlockAsked, null);
  assert.equal((await bob("POST", `tasks/${id}/agree`, { asked })).status, 409);
  await new Promise((done) => setTimeout(done, 5));
  await alice("POST", `tasks/${id}/unlock`);
  assert.equal((await bob("POST", `tasks/${id}/agree`, { asked })).status, 409);
  assert.equal(store.get(id)!.locked, true);
});

test("there's no way round a partner while a task is locked", async (t) => {
  const { alice, ids, store, add } = await app(t);
  const over = { partnerId: ids.bob, due: from(-13), repeat: "daily" } as const;
  const id = await add(over, true);
  const refused = async () => {
    for (const change of [{ partnerId: null }, { partnerId: ids.carol }, { partnerId: ids.alice }, { ownerId: ids.bob }, { ownerId: ids.carol }, { rotation: [ids.alice, ids.bob] }, { repeat: null }])
      assert.ok((await alice("PUT", `tasks/${id}`, input({ ...over, ...change }), madeAt(-14))).status >= 400, JSON.stringify(change));
    assert.equal((await alice("DELETE", `tasks/${id}`, undefined, madeAt(-14))).status, 409);
    assert.equal((await alice("POST", `tasks/${id}/skip`, undefined, madeAt(-14))).status, 409);
    assert.equal((await alice("POST", `tasks/${id}/stepdown`, undefined, madeAt(-14))).status, 404);
    // Claiming to have asked long ago doesn't help either
    assert.equal((await alice("POST", `tasks/${id}/unlock`, undefined, madeAt(-14))).data.open[0].unlockAt, null);
  };
  // The first request closes it as missed, so all of this is about the next run
  await refused();
  const next = store.openRun(store.get(id)!.seriesId!)!;
  assert.notEqual(next.id, id);
  await alice("PUT", "settings", { partnerId: null, lockNew: false });
  assert.deepEqual([store.get(next.id)!.locked, store.get(next.id)!.partnerId], [true, ids.bob]);
  assert.ok(store.get(next.id)!.unlockAsked);
});

test("a request still stands for the next run", async (t) => {
  const { alice, bob, ids, store, add } = await app(t);
  const id = await add({ partnerId: ids.bob, due: from(1), repeat: "daily" }, true);
  const { unlockAsked: asked } = (await alice("POST", `tasks/${id}/unlock`)).data.open[0];
  await alice("POST", `tasks/${id}/done`);
  assert.equal(store.openRun(store.get(id)!.seriesId!)!.unlockAsked, asked);
  assert.equal((await bob("POST", `tasks/${id}/agree`, { asked })).data.counting[0].locked, false);
});

test("a partner is someone else than those who do or manage the task", async (t) => {
  const { alice, ids, store, add } = await app(t);
  const post = async (over: Partial<TaskInput>) => (await alice("POST", "tasks", input(over))).status;
  assert.equal(await post({ partnerId: ids.alice }), 400);
  assert.equal(await post({ partnerId: "nobody" }), 400);
  assert.equal(await post({ ownerId: ids.bob, partnerId: ids.bob }), 400);
  assert.equal(await post({ ownerId: ids.bob, partnerId: ids.alice }), 400);
  assert.equal(await post({ due: from(1), repeat: "daily", rotation: [ids.alice, ids.bob], partnerId: ids.bob }), 400);
  assert.equal(await post({ ownerId: ids.bob, partnerId: ids.carol }), 200);
  // An app that doesn't know about partners gives the task to the one it has
  const id = await add({ partnerId: ids.bob });
  assert.equal((await alice("PUT", `tasks/${id}`, input({ title: "New" }))).status, 200);
  assert.equal(store.get(id)!.partnerId, ids.bob);
  assert.equal((await alice("PUT", `tasks/${id}`, input({ ownerId: ids.bob }))).status, 200);
  assert.equal(store.get(id)!.partnerId, null);
});

test("new tasks get the partner from the settings, unless they say otherwise", async (t) => {
  const { alice, ids, store, add } = await app(t);
  assert.equal((await alice("PUT", "settings", { partnerId: ids.alice })).status, 400);
  assert.equal((await alice("PUT", "settings", { partnerId: "nobody" })).status, 400);
  assert.equal((await alice("PUT", "settings", { partnerId: ids.bob })).status, 200);
  assert.equal(store.get(await add({}))!.partnerId, ids.bob);
  assert.equal(store.get(await add({ partnerId: null }))!.partnerId, null);
  assert.equal(store.get(await add({ ownerId: ids.bob }))!.partnerId, null);
});

test("partners see what they need to and no more", async (t) => {
  const { alice, bob, carol, ids, list, add } = await app(t);
  const id = await add({ title: "Tidy up", notes: "Private", proof: "before_after", partnerId: ids.bob, steps: [{ title: "Secret", needsPhoto: false }] }, true);
  const photo = (await alice("POST", `tasks/${id}/photos/before`, JPEG)).data.open[0].before.id;
  const { counting, open, given, closed } = await list(bob);
  assert.deepEqual(Object.keys(counting[0]).sort(), ["creatorId", "due", "id", "locked", "ownerId", "points", "status", "title", "unlockAsked"]);
  assert.deepEqual([counting[0].title, counting[0].points, counting[0].ownerId], ["Tidy up", 30, ids.alice]);
  assert.deepEqual([open, given, closed, (await list(carol)).counting], [[], [], [], []]);
  assert.equal((await bob("GET", `photos/${photo}`)).status, 404);
  for (const action of ["done", "lock", "unlock", "skip", "handback", "recheck", "breakdown"]) assert.equal((await bob("POST", `tasks/${id}/${action}`)).status, 404, action);
  assert.equal((await bob("PUT", `tasks/${id}`, input())).status, 404);
  assert.equal((await bob("DELETE", `tasks/${id}`)).status, 404);
});

test("when a partner steps down, unlocking takes a day again", async (t) => {
  const { alice, bob, ids, store, told, add } = await app(t);
  const quiet = await add({ partnerId: ids.bob }, true);
  assert.equal((await bob("POST", `tasks/${quiet}/stepdown`)).data.counting.length, 0);
  assert.deepEqual([store.get(quiet)!.partnerId, store.get(quiet)!.locked, store.get(quiet)!.unlockAt], [null, true, null]);
  await alice("POST", `tasks/${quiet}/unlock`);
  assert.ok(Date.parse(store.get(quiet)!.unlockAt!) > Date.now() + 23.9 * HOUR);

  const asked = await add({ partnerId: ids.bob }, true);
  await alice("POST", `tasks/${asked}/unlock`);
  await bob("POST", `tasks/${asked}/stepdown`);
  assert.ok(Date.parse(store.get(asked)!.unlockAt!) > Date.now() + 23.9 * HOUR);
  assert.deepEqual(told("alice"), ["Bob is no longer your partner for this.", "Bob is no longer your partner for this. It unlocks in 24 hours."]);
});

test("a partner is told of a missed run, even if it's deleted straight away", async (t) => {
  const { alice, bob, ids, told, add } = await app(t);
  const id = await add({ partnerId: ids.bob, due: from(-13), repeat: "daily" }, true);
  assert.equal((await alice("DELETE", `tasks/${id}`)).status, 200);
  await bob("GET", "tasks");
  assert.deepEqual(told("bob"), ["Alice missed this."]);
});

test("a partner is told once about a locked one-off, a day after it was due", async (t) => {
  const { store, set } = clockStore(t, "2026-12-01T10:00:00Z");
  const push = new FakePush(), notifier = new Notifier(store, push);
  const bob = store.signIn("bob@example.com", "Bob").id;
  store.subscribe(bob, subscription("bob"));
  const task = store.add(input({ due: "2026-12-01T18:00:00.000Z", partnerId: bob }));
  const free = store.add(input({ due: "2026-12-01T18:00:00.000Z", partnerId: bob }));
  const sent = store.add(input({ due: "2026-12-01T18:00:00.000Z", partnerId: bob, proof: "photo" }));
  store.lock(task.id);
  store.lock(sent.id);
  store.addPhoto(sent.id, "after", "image/jpeg", JPEG);
  set("2026-12-02T17:59:00Z");
  await notifier.due();
  assert.equal(push.sent.length, 0);
  set("2026-12-02T18:00:00Z");
  await notifier.due();
  await notifier.due();
  assert.deepEqual(push.sent.map((s) => s.message), [{ title: task.title, body: "Alice hasn't done this. It was due over a day ago.", tag: `partner-${task.id}` }]);
  assert.equal(store.get(free.id)!.status, "open");
});

// ---- Turns ----

/** The open run of a repeating task, from any of its runs. */
const run = (store: Store, id: string) => store.openRun(store.get(id)!.seriesId!)!;

test("doing it passes the turn on, skipping or missing it doesn't", async (t) => {
  const { store, set } = clockStore(t, "2026-12-01T10:00:00Z");
  const push = new FakePush(), notifier = new Notifier(store, push);
  const [bob, carol] = [store.signIn("bob@example.com", "Bob").id, store.signIn("carol@example.com", "Carol").id];
  store.subscribe(bob, subscription("bob"));
  store.subscribe(carol, subscription("carol"));
  const first = store.add(input({ due: "2026-12-01T18:00:00.000Z", repeat: "daily", rotation: [store.me, bob, carol] }));
  const owner = () => run(store, first.id).ownerId;
  store.finish(first.id, "done");
  assert.equal(owner(), bob);
  store.finish(run(store, first.id).id, "skipped");
  assert.equal(owner(), bob);
  await notifier.news();
  set("2026-12-04T07:00:00Z");
  store.sweep();
  assert.equal(owner(), bob);
  await notifier.news();
  store.finish(run(store, first.id).id, "done");
  assert.equal(owner(), carol);
  store.finish(run(store, first.id).id, "done");
  assert.equal(owner(), store.me);
  await notifier.news();
  assert.deepEqual(push.sent.map((s) => [s.endpoint.split("/").pop(), s.message.body]), [["bob", "The last one wasn't done, so it's still your turn."], ["bob", "The last one wasn't done, so it's still your turn."]]);
  // Each has their own runs in a row
  const series = store.get(first.id)!.seriesId!;
  assert.deepEqual([store.me, bob, carol].map((p) => store.runOf(series, p)), [1, 1, 1]);
  assert.deepEqual([store.stats(bob, "UTC").done, store.stats(bob, "UTC").missed, store.stats(store.me, "UTC").missed], [1, 1, 0]);
});

test("whoever has the next run is told, sees it, and doesn't see the last one's photo", async (t) => {
  const { alice, bob, carol, ids, checker, told, list, add } = await app(t);
  const id = await add({ due: from(1), repeat: "daily", proof: "photo", notes: "Under the sink", rotation: [ids.alice, ids.bob] });
  assert.deepEqual((await list(bob)).turns, [{ id, title: "Clean the kitchen", due: (await list(alice)).open[0].due, ownerId: ids.alice, rotation: [ids.alice, ids.bob] }]);
  assert.equal((await bob("POST", `tasks/${id}/skip`)).status, 404);
  await alice("POST", `tasks/${id}/photos/after`, JPEG);
  await checker.run();
  const { closed, given, turns } = await list(alice);
  assert.equal(given[0].ownerId, ids.bob);
  assert.deepEqual(turns, []);
  assert.deepEqual(told("bob"), ["It's your turn next."]);
  const mine = await list(bob);
  assert.deepEqual([mine.open[0].id, mine.closed, mine.turns], [given[0].id, [], []]);
  assert.equal((await bob("GET", `photos/${closed[0].after.id}`)).status, 404);
  assert.equal((await alice("GET", `photos/${closed[0].after.id}`)).status, 200);
  assert.equal((await alice("POST", `tasks/${given[0].id}/done`)).status, 403);
  assert.deepEqual((await list(carol)).turns, []);
});

test("turns need a repeating task and two or more people, the first of them its owner", async (t) => {
  const { alice, ids } = await app(t);
  const post = async (over: Partial<TaskInput>) => (await alice("POST", "tasks", input({ due: from(1), repeat: "daily", ...over }))).status;
  assert.equal(await post({ rotation: [ids.alice] }), 400);
  assert.equal(await post({ rotation: [ids.alice, ids.alice] }), 400);
  assert.equal(await post({ rotation: [ids.alice, "nobody"] }), 400);
  assert.equal(await post({ rotation: [ids.bob, ids.carol] }), 400);
  assert.equal(await post({ repeat: null, rotation: [ids.alice, ids.bob] }), 400);
  assert.equal(await post({ ownerId: ids.bob, rotation: [ids.alice, ids.bob] }), 200);
});

test("editing keeps the turn, and only the creator can edit", async (t) => {
  const { alice, bob, ids, store, add } = await app(t);
  const over = { due: from(1), repeat: "daily", rotation: [ids.alice, ids.bob, ids.carol] } as const;
  const first = await add({ ...over, rotation: [...over.rotation] });
  await alice("POST", `tasks/${first}/done`);
  const { id, due } = run(store, first);
  const put = async (who: Call, change: Partial<TaskInput>) => (await who("PUT", `tasks/${id}`, input({ due, repeat: "daily", ...change }))).status;
  const now = () => [store.get(id)!.ownerId, store.get(id)!.rotation];
  assert.equal(await put(bob, { title: "Mine" }), 403);
  // An older app sends back the owner it knew
  assert.equal(await put(alice, { title: "New", ownerId: ids.alice }), 200);
  assert.deepEqual(now(), [ids.bob, over.rotation]);
  // A new rhythm keeps it too
  assert.equal(await put(alice, { due: from(30) }), 200);
  assert.deepEqual(now(), [ids.bob, over.rotation]);
  // Someone taken off loses their turn to the next
  assert.equal(await put(alice, { rotation: [ids.alice, ids.carol] }), 200);
  assert.deepEqual(now(), [ids.carol, [ids.alice, ids.carol]]);
  assert.equal(await put(alice, { rotation: [ids.alice, ids.carol], ownerId: ids.alice }), 200);
  assert.equal(now()[0], ids.alice);
  // Without repeats there are no turns
  assert.equal(await put(alice, { repeat: null }), 200);
  assert.deepEqual(now(), [ids.alice, []]);
});

test("a turn with photos stays with who took them", async (t) => {
  const { alice, bob, ids, store, add } = await app(t);
  const over = { due: from(1), repeat: "daily", proof: "before_after" } as const;
  const id = await add({ ...over, ownerId: ids.bob, rotation: [ids.bob, ids.carol] });
  await bob("POST", `tasks/${id}/photos/before`, JPEG);
  assert.equal((await alice("PUT", `tasks/${id}`, input({ ...over, rotation: [ids.alice, ids.carol] }))).status, 409);
  assert.equal((await bob("POST", `tasks/${id}/handback`)).status, 409);
  assert.equal(store.get(id)!.ownerId, ids.bob);
});

test("handing back leaves the turns, and the last one left keeps the task", async (t) => {
  const { alice, bob, ids, store, told, add } = await app(t);
  const id = await add({ due: from(1), repeat: "daily", ownerId: ids.bob, rotation: [ids.alice, ids.bob, ids.carol] });
  assert.equal((await alice("POST", `tasks/${id}/handback`)).status, 403);
  assert.equal((await bob("POST", `tasks/${id}/handback`)).status, 200);
  assert.deepEqual([store.get(id)!.ownerId, store.get(id)!.rotation], [ids.carol, [ids.alice, ids.carol]]);
  assert.deepEqual([told("alice"), told("carol")], [["Bob has stopped taking turns."], ["It's your turn next."]]);
  store.leaveTurns(id, ids.carol);
  assert.deepEqual([store.get(id)!.ownerId, store.get(id)!.rotation], [ids.alice, []]);
});

/** A task that Alice missed a moment ago, and that's hers again. */
async function missed(t: TestContext, over: Partial<TaskInput> = {}) {
  const a = await app(t);
  const id = await a.add({ due: from(-13), repeat: "daily", rotation: [a.ids.alice, a.ids.bob, a.ids.carol], ...over });
  a.store.sweep();
  assert.equal(run(a.store, id).ownerId, a.ids.alice);
  return { ...a, id, next: run(a.store, id) };
}

test("work that arrives late passes the turn on, once", async (t) => {
  const { alice, ids, store, told, id, next } = await missed(t);
  await alice("POST", `tasks/${id}/done`, undefined, { ...madeAt(-14), "x-op": "op1" });
  await alice("POST", `tasks/${id}/done`, undefined, { ...madeAt(-14), "x-op": "op1" });
  assert.equal((await alice("POST", `tasks/${id}/done`, undefined, madeAt(-14))).status, 409);
  assert.deepEqual([run(store, id).id, run(store, id).ownerId], [next.id, ids.bob]);
  assert.deepEqual(told("bob"), ["It's your turn next."]);
});

test("a late photo passes the turn on once it's been checked", async (t) => {
  const { alice, ids, store, checker, id } = await missed(t, { proof: "photo" });
  await alice("POST", `tasks/${id}/photos/after`, JPEG, madeAt(-14));
  await checker.run();
  checker.settle(id);
  assert.equal(store.get(id)!.status, "done");
  assert.equal(run(store, id).ownerId, ids.bob);
});

test("late work doesn't pass on a turn that has moved since", async (t) => {
  const { alice, ids, store, id, next } = await missed(t);
  // Alice, Bob and Carol all do theirs, so it's rightly Alice's again
  for (let n = 0; n < 3; n++) store.finish(run(store, id).id, "done");
  assert.equal(run(store, id).ownerId, ids.alice);
  assert.equal((await alice("POST", `tasks/${id}/done`, undefined, madeAt(-14))).status, 200);
  assert.equal(run(store, id).ownerId, ids.alice);
  assert.equal(store.get(next.id)!.status, "done");
});

test("late work doesn't take away a run they've started on", async (t) => {
  const { alice, ids, store, id, next } = await missed(t, { proof: "before_after" });
  await alice("POST", `tasks/${next.id}/photos/before`, JPEG);
  store.finish(id, "done", Date.now() - 14 * HOUR);
  assert.equal(run(store, id).ownerId, ids.alice);
});

test("a late skip or edit of a missed run leaves the turn alone", async (t) => {
  const { alice, ids, store, id } = await missed(t);
  assert.equal((await alice("POST", `tasks/${id}/skip`, undefined, madeAt(-14))).status, 200);
  assert.equal(run(store, id).ownerId, ids.alice);
  const other = await missed(t);
  await other.alice("POST", `tasks/${other.id}/done`, undefined, madeAt(-14));
  assert.equal((await other.alice("PUT", `tasks/${other.next.id}`, input({ title: "New", due: other.next.due, repeat: "daily", ownerId: other.ids.alice }))).status, 200);
  assert.equal(run(other.store, other.id).ownerId, other.ids.bob);
});

test("the calendar only has someone's own turns", async (t) => {
  const { store } = clockStore(t, "2026-03-02T08:00:00Z");
  const bob = store.signIn("bob@example.com", "Bob").id;
  const task = store.add(input({ due: "2026-03-02T18:00:00.000Z", repeat: "weekly", rotation: [store.me, bob], timeZone: "UTC" }));
  assert.deepEqual(store.upcoming(task), ["2026-03-16T18:00:00.000Z", "2026-03-30T18:00:00.000Z"]);
});

test("news from others waits for the phone, and only its own person sees it", async (t) => {
  const { store } = clockStore(t, "2026-03-02T08:00:00Z");
  const bob = store.signIn("bob@example.com", "Bob").id;
  await new Notifier(store, new FakePush()).given(store.add(input({ title: "Bins", ownerId: bob })));
  assert.deepEqual(store.news(bob).map((n) => [n.title, n.body]), [["Bins", "Alice gave you this task."]]);
  assert.deepEqual(store.news(store.me), []);
});
test("news is only kept for two days", (t) => {
  const { store, set } = clockStore(t, "2026-03-02T08:00:00Z");
  store.addNews(store.me, "Bins", "Bob has done this.");
  set("2026-03-04T09:00:00Z");
  assert.deepEqual(store.news(store.me), []);
});
