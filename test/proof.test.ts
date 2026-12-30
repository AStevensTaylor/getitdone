import assert from "node:assert/strict";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { createApp } from "../server/app.ts";
import { Checker } from "../server/checker.ts";
import { Notifier } from "../server/notify.ts";
import { goalText, lengthText } from "../server/proof.ts";
import { Store, type TaskInput } from "../server/store.ts";
import { clockStore, FakePush, FakeVision, input, subscription, tempDir } from "./helpers.ts";

async function app(t: TestContext) {
  const store = new Store(tempDir(t)), vision = new FakeVision(), push = new FakePush();
  const notifier = new Notifier(store, push), checker = new Checker(store, vision, notifier);
  const server = createApp({ store, checker, vision, notifier, push, maps: { tile: async () => Buffer.from(""), find: async () => [] }, auth: "tailscale" });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => { server.closeAllConnections(); server.close(); store.close(); });
  const { port } = server.address() as AddressInfo;
  const as = (login: string) => (method: string, path: string, body?: unknown, at = Date.now()) =>
    new Promise<{ status: number; data: any }>((done, fail) => {
      const headers = { host: "todo.example.ts.net", "x-getitdone": "1", "x-at": String(at), "tailscale-user-login": login };
      request({ port, host: "127.0.0.1", method, path: `/api/${path}`, headers }, async (res) => {
        const chunks: Buffer[] = [];
        for await (const c of res) chunks.push(c);
        done({ status: res.statusCode!, data: JSON.parse(Buffer.concat(chunks).toString()) });
      }).on("error", fail).end(body === undefined ? undefined : JSON.stringify(body));
    });
  return { store, push, alice: as("alice@example.com"), bob: as("bob@example.com") };
}
type Call = Awaited<ReturnType<typeof app>>["alice"];

function phone() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = (publicKey as KeyObject).export({ format: "jwk" });
  const device = Buffer.concat([Buffer.of(4), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]).toString("base64url");
  const prove = (id: string, kind: string, value: string, at: number) => ({
    kind, value, device, signature: sign("sha256", Buffer.from(["getitdone-proof-v1", kind, value, at, `tasks/${id}/prove`].join("\n")), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url"),
  });
  const send = (call: Call, id: string, kind: string, value: string, at = Date.now()) => call("POST", `tasks/${id}/prove`, prove(id, kind, value, at), at);
  return { device, prove, send };
}
const add = async (call: Call, over: Partial<TaskInput> & { tagId?: string | null }) => {
  const id = crypto.randomUUID();
  const { status, data } = await call("POST", "tasks", { ...input(), id, ...over });
  assert.equal(status, 200, data.error);
  return id;
};
const kitchen = { id: "a".repeat(64), name: "Kitchen" }, hall = { id: "b".repeat(64), name: "Hall" };
const MINUTE = 60_000;

test("tapping the right tag finishes a task, and the wrong one says so", async (t) => {
  const { alice, store } = await app(t), { device, send } = phone();
  await alice("POST", "tags", kitchen);
  const { data } = await alice("POST", "tags", hall);
  assert.deepEqual(data.tags, [hall, kitchen]);
  assert.match((await alice("POST", "tags", { ...kitchen, name: "Other" })).data.error, /already, as Kitchen/);
  assert.equal((await alice("POST", "tags", { id: "c".repeat(64), name: "kitchen" })).status, 409);
  assert.equal((await alice("POST", "tags", { id: "04a1b2c3", name: "Raw" })).status, 400);
  assert.equal((await alice("POST", "tasks", { ...input(), proof: "tag" })).status, 400);
  assert.equal((await alice("POST", "tasks", { ...input(), proof: "tag", tagId: "d".repeat(64) })).status, 409);
  const id = await add(alice, { proof: "tag", tagId: kitchen.id });
  // Removing the tag doesn't change what the task asks for, and nor does an app that doesn't know about tags
  await alice("DELETE", `tags/${kitchen.id}`);
  assert.equal((await alice("PUT", `tasks/${id}`, { ...input({ title: "Wipe down" }), proof: "tag" })).data.open[0].tag.name, "Kitchen");
  assert.equal((await alice("POST", `tasks/${id}/done`)).status, 409);
  const wrong = await send(alice, id, "tag", hall.id);
  assert.deepEqual([wrong.status, wrong.data.error], [409, "That's a different tag. Tap Kitchen."]);
  store.addDevice(data.me, { point: device, level: "tee" });
  const { evidence, status, points } = (await send(alice, id, "tag", kitchen.id)).data.closed[0];
  assert.deepEqual([status, evidence.text, evidence.verified, points], ["done", "Tapped Kitchen", true, 30]);
});

test("a tag or health proof has to be signed, for this task, value and time", async (t) => {
  const { alice } = await app(t), { prove } = phone();
  const goal = { what: "steps" as const, amount: 100 };
  const id = await add(alice, { proof: "health", goal }), other = await add(alice, { proof: "health", goal });
  const at = Date.now() - 1000, path = `tasks/${id}/prove`, good = prove(id, "health", "steps:150", at);
  assert.match((await alice("POST", path, { kind: "health", value: "steps:150" }, at)).data.error, /Android app/);
  assert.equal((await alice("POST", path, { ...good, value: "steps:151" }, at)).status, 400);
  assert.equal((await alice("POST", path, { ...good, kind: "tag" }, at)).status, 400);
  assert.equal((await alice("POST", path, good, at + 1)).status, 400);
  assert.equal((await alice("POST", `tasks/${other}/prove`, good, at)).status, 400);
  // It fits, but nobody has vouched for this phone
  assert.deepEqual((await alice("POST", path, good, at)).data.closed[0].evidence, { text: "150 steps", verified: false, at: new Date(at).toISOString() });
});

test("someone else's phone doesn't count as verified", async (t) => {
  const { alice, bob, store } = await app(t), { device, send } = phone();
  store.addDevice((await bob("GET", "tasks")).data.me, { point: device, level: "tee" });
  const id = await add(alice, { proof: "health", goal: { what: "sleep", amount: 450 } });
  assert.deepEqual((await send(alice, id, "health", "sleep:465")).data.closed[0].evidence.text, "7 hours 45 minutes of sleep");
  assert.equal(store.get(id)!.evidence!.verified, false);
});

test("a health goal has to be reached", async (t) => {
  const { alice } = await app(t), { send } = phone();
  assert.equal((await alice("POST", "tasks", { ...input(), proof: "health" })).status, 400);
  const id = await add(alice, { proof: "health", goal: { what: "steps", amount: 8000 } });
  // An older app doesn't send the goal along
  assert.equal((await alice("PUT", `tasks/${id}`, { ...input({ title: "Walk" }), proof: "health" })).status, 200);
  assert.equal((await alice("PUT", `tasks/${id}`, { ...input({ title: "Walk" }), proof: "health", goal: null })).status, 400);
  assert.equal((await send(alice, id, "health", "steps:5120")).data.error, "That's 5,120 steps so far. The goal is 8,000 steps.");
  assert.equal((await send(alice, id, "health", "exercise:9000")).status, 409);
  assert.equal((await send(alice, id, "health", "steps:9e9")).status, 409);
  assert.equal((await send(alice, id, "health", "steps:8214")).data.closed[0].evidence.text, "8,214 steps");
});

test("whoever is given a tag task learns only the tag's name, and only they can finish it", async (t) => {
  const { alice, bob } = await app(t), { send } = phone();
  const bobId = (await bob("GET", "tasks")).data.me;
  await alice("POST", "tags", kitchen);
  const id = await add(alice, { proof: "tag", tagId: kitchen.id, ownerId: bobId });
  const { data } = await bob("GET", "tasks");
  assert.deepEqual([data.open[0].tag, data.tags], [{ id: "", name: "Kitchen" }, []]);
  assert.equal((await bob("POST", "tasks", { ...input(), proof: "tag", tagId: kitchen.id })).status, 409);
  await bob("DELETE", `tags/${kitchen.id}`);
  assert.equal((await alice("GET", "tasks")).data.tags.length, 1);
  assert.equal((await send(alice, id, "tag", kitchen.id)).status, 403);
  assert.equal((await send(bob, id, "tag", "")).status, 409);
  assert.equal((await send(bob, id, "tag", kitchen.id)).data.closed[0].tag.id, "");
  assert.equal((await alice("GET", "tasks")).data.closed[0].tag.id, kitchen.id);
});

test("a timer can only be finished once its time is up", async (t) => {
  const { alice, bob } = await app(t);
  assert.equal((await alice("POST", "tasks", { ...input(), proof: "timer" })).status, 400);
  const id = await add(alice, { proof: "timer", minutes: 25 }), now = Date.now();
  const timer = (running: boolean, at: number, call = alice) => call("POST", `tasks/${id}/timer`, { running }, at);
  const finish = (seconds: number, at: number) => alice("POST", `tasks/${id}/prove`, { kind: "timer", value: String(seconds) }, at);
  assert.match((await finish(1500, now)).data.error, /isn't running/);
  assert.equal((await timer(true, now, bob)).status, 404);
  await timer(true, now - 40 * MINUTE);
  assert.match((await finish(1500, now - 30 * MINUTE)).data.error, /15 minutes to go/);
  // What the device says it ran for counts too, but only against it
  assert.equal((await finish(60, now)).status, 409);
  assert.equal((await timer(false, now - 29 * MINUTE)).data.open[0].timerAt, null);
  assert.equal((await finish(1500, now)).status, 409);
  await timer(true, now - 20 * MINUTE);
  assert.match((await finish(1500, now)).data.error, /5 minutes to go/);
  // A clock that's put forward doesn't help: the server doesn't believe in the future
  assert.equal((await finish(1500, now + 10 * MINUTE)).status, 409);
  // Both sent later, by a device that was offline
  await timer(true, now - 60 * MINUTE);
  const { closed } = (await finish(1500, now - 35 * MINUTE)).data;
  assert.deepEqual([closed[0].closedAt, closed[0].evidence.text, closed[0].evidence.verified], [new Date(now - 35 * MINUTE).toISOString(), "Stayed on it for 25 minutes", false]);
});

test("a timer isn't passed on with its task, or to the next run", async (t) => {
  const { alice, bob, store } = await app(t);
  const bobId = (await bob("GET", "tasks")).data.me, now = Date.now();
  const due = new Date(now + 60 * MINUTE).toISOString(), fields = { ...input({ due, repeat: "daily" }), proof: "timer" as const, minutes: 5 };
  const id = await add(alice, fields);
  const start = (call: Call) => call("POST", `tasks/${id}/timer`, { running: true }, now - 6 * MINUTE);
  await start(alice);
  assert.notEqual((await alice("PUT", `tasks/${id}`, { ...fields, title: "Read" })).data.open[0].timerAt, null);
  assert.equal((await alice("PUT", `tasks/${id}`, { ...fields, ownerId: bobId })).data.given[0].timerAt, null);
  await start(bob);
  assert.equal((await bob("POST", `tasks/${id}/handback`)).status, 200);
  assert.equal(store.get(id)!.timerAt, null);
  await start(alice);
  const { data } = await alice("POST", `tasks/${id}/prove`, { kind: "timer", value: "360" });
  assert.deepEqual([data.open[0].timerAt, data.open[0].minutes, data.open[0].evidence], [null, 5, null]);
});

test("steps that need a photo come before every kind of proof", async (t) => {
  const { alice } = await app(t), { send } = phone();
  await alice("POST", "tags", kitchen);
  const steps = [{ title: "Clear the sink", needsPhoto: true }];
  for (const [kind, value, fields] of [["tag", kitchen.id, { tagId: kitchen.id }], ["health", "steps:9", { goal: { what: "steps", amount: 1 } }], ["timer", "60", { minutes: 1 }]] as const) {
    const id = await add(alice, { proof: kind, steps, ...fields });
    if (kind === "timer") await alice("POST", `tasks/${id}/timer`, { running: true }, Date.now() - 2 * MINUTE);
    assert.match((await send(alice, id, kind, value)).data.error, /photo/, kind);
  }
});

test("someone with reminders on is told when their timer is over, unless it was stopped", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const store = new Store(tempDir(t)), push = new FakePush(), notifier = new Notifier(store, push);
  t.after(() => store.close());
  const me = store.signIn("alice@example.com", "Alice").id;
  store.subscribe(me, subscription("phone"));
  const { id } = store.add(input({ proof: "timer", minutes: 5 }), me);
  const set = (at: number | null) => { store.setTimer(id, at); notifier.timer(store.get(id)!); };
  set(Date.now());
  assert.equal(store.timed().length, 1);
  set(null);
  t.mock.timers.tick(6 * MINUTE);
  set(Date.now() - 10 * MINUTE);
  t.mock.timers.tick(6 * MINUTE);
  assert.equal(push.sent.length, 0);
  set(Date.now());
  t.mock.timers.tick(6 * MINUTE);
  assert.deepEqual(push.sent.map((s) => s.message.body), ["Time's up. Finish it in the app."]);
});

test("amounts read naturally", () => {
  assert.deepEqual([1, 25, 60, 61, 125].map(lengthText), ["1 minute", "25 minutes", "1 hour", "1 hour 1 minute", "2 hours 5 minutes"]);
  assert.equal(goalText({ what: "exercise", amount: 30 }), "30 minutes of exercise");
  assert.equal(goalText({ what: "steps", amount: 10000 }), "10,000 steps");
});

test("a run isn't missed while its timer is going", (t) => {
  const { store, set } = clockStore(t, "2026-03-02T17:00:00Z");
  const task = store.add({ ...input({ due: "2026-03-02T18:00:00Z", repeat: "daily" }), proof: "timer", minutes: 60 });
  store.setTimer(task.id, Date.parse("2026-03-03T05:30:00Z"));
  set("2026-03-03T06:35:00Z");
  store.sweep();
  assert.equal(store.get(task.id)!.status, "open");
  set("2026-03-03T07:01:00Z");
  store.sweep();
  assert.equal(store.get(task.id)!.status, "missed");
});
