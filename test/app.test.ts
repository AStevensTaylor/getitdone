import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createApp } from "../server/app.ts";
import { Checker } from "../server/checker.ts";
import type { AuthMode } from "../server/identity.ts";
import { Notifier } from "../server/notify.ts";
import { Store } from "../server/store.ts";
import { FakePush, FakeVision, input, JPEG, subscription, tempDir } from "./helpers.ts";

async function app(t: TestContext, auth: AuthMode = "local", apk?: string) {
  const dataDir = tempDir(t);
  const store = new Store(dataDir);
  const vision = new FakeVision();
  const push = new FakePush();
  const notifier = new Notifier(store, push);
  const checker = new Checker(store, vision, notifier);
  const server = createApp({ store, checker, vision, notifier, push, maps: { tile: async () => Buffer.from("png"), find: async (q) => [{ name: q, lat: 1, lon: 2 }] }, auth, apk });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(async () => { server.closeAllConnections(); server.close(); await checker.run(); store.close(); });
  const port = (server.address() as AddressInfo).port;
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method, headers: { "x-getitdone": "1", ...headers },
      ...(body === undefined ? {} : { body: Buffer.isBuffer(body) ? new Uint8Array(body) : JSON.stringify(body) }),
    });
    const type = res.headers.get("content-type") ?? "";
    return { status: res.status, headers: res.headers, data: (type.includes("json") ? await res.json() : await res.text()) as any };
  };
  return { call, checker, store, vision, push, notifier, port };
}

test("before and after, end to end", async (t) => {
  const { call, checker } = await app(t);
  const added = await call("POST", "/api/tasks", input({ proof: "before_after", standard: "Spotless" }));
  const id = added.data.open[0].id;
  assert.equal((await call("POST", `/api/tasks/${id}/done`)).status, 409);
  assert.equal((await call("POST", `/api/tasks/${id}/photos/after`, JPEG)).status, 409);
  assert.equal((await call("POST", `/api/tasks/${id}/photos/before`, Buffer.from("not a photo"))).status, 415);
  assert.equal((await call("POST", `/api/tasks/${id}/photos/before`, JPEG)).status, 200);
  assert.equal((await call("POST", `/api/tasks/${id}/photos/after`, JPEG)).status, 200);
  await checker.run();
  const { data } = await call("GET", "/api/tasks");
  assert.equal(data.open.length, 0);
  assert.equal(data.closed[0].status, "done");
  const photo = await call("GET", `/api/photos/${data.closed[0].after.id}`);
  assert.equal(photo.headers.get("content-type"), "image/jpeg");
});

test("the next run of a repeat can't be done early", async (t) => {
  const { call } = await app(t);
  const due = new Date(Date.now() + 3_600_000).toISOString();
  const { data } = await call("POST", "/api/tasks", input({ due, repeat: "daily" }));
  const done = await call("POST", `/api/tasks/${data.open[0].id}/done`);
  assert.equal(done.data.closed.length, 1);
  assert.equal((await call("POST", `/api/tasks/${done.data.open[0].id}/done`)).status, 409);
});

test("bad input is refused", async (t) => {
  const { call } = await app(t);
  assert.equal((await call("POST", "/api/tasks", input({ title: "  " }))).status, 400);
  assert.equal((await call("POST", "/api/tasks", input({ repeat: "daily" }))).status, 400);
  assert.equal((await call("POST", "/api/tasks", input({ timeZone: "Nowhere/Here" }))).status, 400);
  assert.equal((await call("GET", "/api/photos/..%2F..%2Fsecret")).status, 404);
  assert.equal((await call("GET", "/data/secret")).status, 404);
});

test("changes need the app's header", async (t) => {
  const { call } = await app(t);
  assert.equal((await call("POST", "/api/tasks", input(), { "x-getitdone": "" })).status, 403);
});

test("in local mode, only this machine's own names work", async (t) => {
  const { port } = await app(t);
  const status = await new Promise((done, fail) => request({ port, host: "127.0.0.1", path: "/api/tasks", headers: { host: "evil.example" } }, (r) => { r.resume(); done(r.statusCode); }).on("error", fail).end());
  assert.equal(status, 401);
});

test("breaking a task down uses the photo that shows what's left", async (t) => {
  const { call, checker, vision } = await app(t);
  const add = await call("POST", "/api/tasks", input({ proof: "before_after" }));
  const id = add.data.open[0].id;
  const breakDown = async () => (await call("POST", `/api/tasks/${id}/breakdown`)).data.open[0].steps;
  assert.equal((await breakDown())[0].fromPhoto, false);
  await call("POST", `/api/tasks/${id}/photos/before`, JPEG);
  await checker.run();
  const steps = await breakDown();
  assert.deepEqual(steps.map((s: any) => [s.title, s.fromPhoto]), [["Stack the plates", true], ["Wipe the hob", true]]);
  const ticked = await call("POST", `/api/tasks/${id}/steps/${steps[0].id}`, { done: true });
  assert.equal(ticked.data.open[0].steps[0].done, true);
  assert.equal((await breakDown()).length, 3);
  assert.deepEqual(vision.calls.filter((c) => c.kind.startsWith("steps")).map((c) => [c.kind, c.hasBefore]), [["steps after []", false], ["steps after []", true], ["steps after [Stack the plates]", true]]);
  assert.equal((await call("POST", `/api/tasks/${id}/steps/nope`, { done: true })).status, 404);
});

test("steps that need a photo hold up finishing, and can't be ticked by hand", async (t) => {
  const { call, checker } = await app(t);
  const add = await call("POST", "/api/tasks", input({ steps: [{ title: "A", needsPhoto: true }] }));
  const { id, steps } = add.data.open[0];
  const step = `/api/tasks/${id}/steps/${steps[0].id}`;
  assert.equal((await call("POST", step, { done: true })).status, 409);
  assert.equal((await call("POST", `/api/tasks/${id}/done`)).status, 409);
  assert.equal((await call("POST", `${step}/photo`, JPEG)).status, 200);
  await checker.run();
  const proved = await call("GET", "/api/tasks");
  assert.equal(proved.data.open[0].steps[0].photo.check.verdict, "pass");
  assert.equal((await call("POST", `${step}/photo`, JPEG)).status, 409);
  assert.equal((await call("POST", `/api/tasks/${id}/done`)).status, 200);
});

test("with a before and after task, steps wait for the before photo and the after photo waits for steps", async (t) => {
  const { call } = await app(t);
  const add = await call("POST", "/api/tasks", input({ proof: "before_after", steps: [{ title: "A", needsPhoto: true }] }));
  const { id, steps } = add.data.open[0];
  const photo = (path: string) => call("POST", `/api/tasks/${id}/${path}`, JPEG).then((r) => r.status);
  assert.equal(await photo(`steps/${steps[0].id}/photo`), 409);
  assert.equal(await photo("photos/before"), 200);
  assert.equal(await photo("photos/after"), 409);
  assert.equal(await photo(`steps/${steps[0].id}/photo`), 200);
  assert.equal(await photo("photos/after"), 200);
});

// ---- Several people, through Tailscale ----

type App = Awaited<ReturnType<typeof app>>;
/** Calls as this person, the way Tailscale Serve passes them on. */
const as = ({ port }: App, login: string, name = login) => (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  new Promise<{ status: number; data: any }>((done, fail) => {
    const req = request({ port, host: "127.0.0.1", method, path, headers: { host: "todo.example.ts.net", "x-getitdone": "1", "tailscale-user-login": login, "tailscale-user-name": name, ...headers } }, async (res) => {
      const chunks: Buffer[] = [];
      for await (const c of res) chunks.push(c);
      const text = Buffer.concat(chunks).toString();
      done({ status: res.statusCode!, data: res.headers["content-type"]?.includes("json") ? JSON.parse(text) : text });
    }).on("error", fail);
    req.end(body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body));
  });

test("tailscale mode needs Tailscale's headers, at a tailnet address", async (t) => {
  const a = await app(t, "tailscale");
  assert.equal((await a.call("GET", "/api/tasks")).status, 401);
  assert.equal((await as(a, "alice@example.com")("GET", "/api/tasks", undefined, { host: "evil.example" })).status, 401);
  assert.equal((await as(a, "")("GET", "/api/tasks")).status, 401);
  const ok = await as(a, "Alice@example.com", "=?utf-8?q?Zo=C3=AB_A?=")("GET", "/api/tasks");
  assert.equal(ok.data.people[0].name, "Zoë A");
  await as(a, "alice@example.com", "Zoë")("GET", "/api/tasks");
  assert.equal(a.store.users().length, 1);
});

test("people can't see or touch each other's tasks and photos", async (t) => {
  const a = await app(t, "tailscale");
  const [alice, bob] = [as(a, "alice@example.com"), as(a, "bob@example.com")];
  const id = (await alice("POST", "/api/tasks", input({ proof: "photo" }))).data.open[0].id;
  await alice("POST", `/api/tasks/${id}/photos/after`, JPEG);
  await a.checker.run();
  const photo = `/api/photos/${(await alice("GET", "/api/tasks")).data.closed[0].after.id}`;
  assert.equal((await alice("GET", photo)).status, 200);
  assert.equal((await bob("GET", photo)).status, 404);
  const { data } = await bob("GET", "/api/tasks");
  assert.deepEqual([data.open, data.given, data.closed], [[], [], []]);
  const own = (await alice("POST", "/api/tasks", input({ repeat: "daily", due: new Date(Date.now() + 1e6).toISOString() }))).data.open[0].id;
  for (const [method, path, body] of [["PUT", "", input()], ["DELETE", ""], ["POST", "/done"], ["POST", "/skip"], ["POST", "/recheck"], ["POST", "/breakdown"], ["POST", "/handback"], ["POST", "/photos/after", JPEG]] as const)
    assert.equal((await bob(method, `/api/tasks/${own}${path}`, body)).status, 404, `${method} ${path}`);
});

test("a given task: one does it, the other decides what it asks for", async (t) => {
  const a = await app(t, "tailscale");
  const [alice, bob] = [as(a, "alice@example.com", "Alice"), as(a, "bob@example.com", "Bob")];
  await alice("GET", "/api/tasks");
  const bobId = (await bob("GET", "/api/tasks")).data.me;
  await bob("POST", "/api/push", subscription("bob"));
  await alice("POST", "/api/push", subscription("alice"));
  const given = await alice("POST", "/api/tasks", input({ title: "Mow the lawn", ownerId: bobId }));
  assert.equal(given.data.open.length, 0);
  const id = given.data.given[0].id;
  assert.equal((await bob("GET", "/api/tasks")).data.open[0].id, id);
  assert.equal((await bob("PUT", `/api/tasks/${id}`, input())).status, 403);
  assert.equal((await bob("DELETE", `/api/tasks/${id}`)).status, 403);
  assert.equal((await alice("POST", `/api/tasks/${id}/done`)).status, 403);
  assert.equal((await bob("POST", `/api/tasks/${id}/done`)).data.closed.length, 1);
  assert.equal((await alice("GET", "/api/tasks")).data.closed.length, 1);
  assert.deepEqual(a.push.sent.map((s) => [s.endpoint.split("/").pop(), s.message.body]), [["bob", "Alice gave you this task."], ["alice", "Bob has done this."]]);
});

test("a given task can be handed back, and doesn't move once it has photos", async (t) => {
  const a = await app(t, "tailscale");
  const [alice, bob] = [as(a, "alice@example.com"), as(a, "bob@example.com")];
  await alice("GET", "/api/tasks");
  const bobId = (await bob("GET", "/api/tasks")).data.me;
  const id = (await alice("POST", "/api/tasks", input({ proof: "before_after", ownerId: bobId }))).data.given[0].id;
  await bob("POST", `/api/tasks/${id}/photos/before`, JPEG);
  assert.equal((await bob("POST", `/api/tasks/${id}/handback`)).data.open.length, 0);
  const back = (await alice("GET", "/api/tasks")).data;
  assert.equal(back.open[0].id, id);
  assert.equal((await alice("PUT", `/api/tasks/${id}`, input({ proof: "before_after", ownerId: bobId }))).status, 409);
  assert.equal((await alice("PUT", `/api/tasks/${id}`, input({ ownerId: "nobody" }))).status, 400);
});

test("only real push services are accepted", async (t) => {
  const { call } = await app(t);
  assert.equal((await call("POST", "/api/push", { ...subscription("x"), endpoint: "https://192.0.2.1/x" })).status, 400);
  assert.equal((await call("POST", "/api/push", { ...subscription("x"), endpoint: "https://fcm.googleapis.com.evil.example/x" })).status, 400);
  assert.equal((await call("POST", "/api/push", subscription("x"))).status, 200);
});

// ---- Work done offline ----

test("a change sent twice counts once", async (t) => {
  const { call } = await app(t);
  await call("POST", "/api/tasks", input(), { "x-op": "op1" });
  const again = await call("POST", "/api/tasks", input(), { "x-op": "op1" });
  assert.equal(again.status, 200);
  assert.equal(again.data.open.length, 1);
});

test("a device can name its tasks and steps, and use them before hearing back", async (t) => {
  const { call } = await app(t);
  const id = crypto.randomUUID(), step = crypto.randomUUID();
  await call("POST", "/api/tasks", { ...input(), id, steps: [{ id: step, title: "A" }] });
  assert.equal((await call("POST", `/api/tasks/${id}/steps/${step}`, { done: true })).data.open[0].steps[0].done, true);
});

test("work done in time counts, even if it arrives after the task was missed", async (t) => {
  const { call, store, checker } = await app(t);
  const hour = 3_600_000;
  const due = new Date(Date.now() - 13 * hour).toISOString();
  const add = async (proof: "none" | "photo") => (await call("POST", "/api/tasks", { ...input({ due, repeat: "daily", proof }), id: crypto.randomUUID() })).data;
  const at = { "x-at": String(Date.now() - 14 * hour) };
  const ticked = (await add("none")).open[0].id;
  store.sweep();
  assert.equal(store.get(ticked)!.status, "missed");
  assert.equal((await call("POST", `/api/tasks/${ticked}/done`)).status, 409);
  const done = await call("POST", `/api/tasks/${ticked}/done`, undefined, at);
  assert.equal(done.data.closed[0].status, "done");
  assert.equal(done.data.open.length, 1);
  const shot = (await add("photo")).open.find((x: any) => x.proof === "photo").id;
  store.sweep();
  assert.equal((await call("POST", `/api/tasks/${shot}/photos/after`, JPEG, at)).status, 200);
  await checker.run();
  assert.equal(store.get(shot)!.status, "done");
});

// ---- Locked tasks ----

test("a locked task can't be changed, skipped or deleted, but can be done", async (t) => {
  const { call } = await app(t);
  const due = new Date(Date.now() + 1e6).toISOString();
  const task = input({ due, repeat: "daily", steps: [{ title: "A", needsPhoto: false }] });
  const { id, steps } = (await call("POST", "/api/tasks", task)).data.open[0];
  assert.equal((await call("POST", `/api/tasks/${id}/lock`)).data.open[0].locked, true);
  assert.equal((await call("PUT", `/api/tasks/${id}`, task)).status, 409);
  assert.equal((await call("DELETE", `/api/tasks/${id}`)).status, 409);
  assert.equal((await call("POST", `/api/tasks/${id}/skip`)).status, 409);
  assert.equal((await call("POST", `/api/tasks/${id}/breakdown`)).status, 409);
  assert.equal((await call("POST", `/api/tasks/${id}/steps/${steps[0].id}`, { done: true })).status, 200);
  const done = await call("POST", `/api/tasks/${id}/done`);
  assert.equal(done.status, 200);
  assert.equal(done.data.open[0].locked, true);
});

test("unlocking takes a day, and asking twice doesn't start it over", async (t) => {
  const { call, store } = await app(t);
  const { id } = (await call("POST", "/api/tasks", input())).data.open[0];
  await call("POST", `/api/tasks/${id}/lock`);
  const asked = (await call("POST", `/api/tasks/${id}/unlock`)).data.open[0];
  assert.equal(asked.locked, true);
  assert.ok(Date.parse(asked.unlockAt) > Date.now() + 23.9 * 3_600_000);
  assert.equal((await call("POST", `/api/tasks/${id}/unlock`)).data.open[0].unlockAt, asked.unlockAt);
  assert.equal((await call("DELETE", `/api/tasks/${id}`)).status, 409);
  store.lock(id, new Date(Date.now() - 1).toISOString());
  assert.equal((await call("DELETE", `/api/tasks/${id}`)).status, 200);
});

// ---- Signed photos ----

const base64url = (b: ArrayBuffer) => Buffer.from(b).toString("base64url");
/** Signs the way the app does in the browser. */
async function sign(path: string, source: string, photo: Buffer) {
  const { privateKey, publicKey } = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const at = String(Date.now() - 1000);
  const hash = Buffer.from(await crypto.subtle.digest("SHA-256", new Uint8Array(photo))).toString("hex");
  const message = new TextEncoder().encode(["getitdone-photo-v1", source, at, path, hash].join("\n"));
  const signature = base64url(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, message));
  return { "x-at": at, "x-source": source, "x-device": base64url(await crypto.subtle.exportKey("raw", publicKey)), "x-signature": signature };
}

test("a photo's source is kept when its signature fits, and refused when anything was changed", async (t) => {
  const { call } = await app(t);
  const { id } = (await call("POST", "/api/tasks", input({ proof: "before_after" }))).data.open[0];
  const path = `tasks/${id}/photos/before`;
  const headers = await sign(path, "screenshot", JPEG);
  const send = (over: Record<string, string>, photo = JPEG) => call("POST", `/api/${path}`, photo, { ...headers, ...over });
  assert.equal((await send({ "x-source": "camera" })).status, 400);
  assert.equal((await send({ "x-at": String(Date.now()) })).status, 400);
  assert.equal((await send({}, Buffer.concat([JPEG, JPEG]))).status, 400);
  assert.equal((await send({ "x-signature": "" })).status, 400);
  assert.equal((await send(await sign(`tasks/${id}/photos/after`, "camera", JPEG))).status, 400);
  assert.equal((await send({})).data.open[0].before.source, "screenshot");
  assert.equal((await call("POST", `/api/${path}`, JPEG)).data.open[0].before.source, null);
});

// ---- Changes that arrive late, twice, or from the wrong person ----

const HOUR = 3_600_000;

test("a change queued by someone else on the same device isn't made as this person", async (t) => {
  const a = await app(t, "tailscale");
  const alice = as(a, "alice@example.com"), bob = as(a, "bob@example.com");
  const me = (await alice("GET", "/api/tasks")).data.me;
  assert.equal((await bob("POST", "/api/tasks", input(), { "x-me": me })).status, 401);
  assert.equal((await bob("GET", "/api/tasks")).data.open.length, 0);
  assert.equal((await alice("POST", "/api/tasks", input(), { "x-me": me })).data.open.length, 1);
});

test("a change is remembered even when the device hangs up before the answer", async (t) => {
  const { store, port } = await app(t);
  await new Promise<void>((done) => {
    const body = JSON.stringify(input());
    const req = request({ port, host: "127.0.0.1", method: "POST", path: "/api/tasks", headers: { "x-getitdone": "1", "x-op": "op1", "content-length": Buffer.byteLength(body) } });
    req.on("error", () => {}).on("close", () => done());
    req.end(body, () => req.destroy());
  });
  await new Promise((done) => setTimeout(done, 100));
  const me = store.users()[0]!.id;
  assert.equal(store.open(me).length, store.hasOp("op1", me) ? 1 : 0);
});

test("a refused change isn't remembered, and leaves nothing behind", async (t) => {
  const { call, store } = await app(t);
  const { me } = (await call("GET", "/api/tasks")).data;
  assert.throws(() => store.once("op1", me, () => { store.add(input(), me); throw new Error("no"); }));
  assert.equal(store.open(me).length, 0);
  assert.equal(store.hasOp("op1", me), false);
});

test("changes made offline to a repeat that has been missed since go to the next run", async (t) => {
  const { call, store } = await app(t);
  const due = new Date(Date.now() - 13 * HOUR).toISOString(), id = crypto.randomUUID(), step = crypto.randomUUID();
  const at = { "x-at": String(Date.now() - 14 * HOUR) };
  const task = { ...input({ due, repeat: "daily" }), id, steps: [{ id: step, title: "A" }] };
  await call("POST", "/api/tasks", task, at);
  store.sweep();
  const next = (await call("GET", "/api/tasks")).data.open[0];
  assert.equal((await call("PUT", `/api/tasks/${id}`, { ...task, title: "Changed" })).status, 409);
  const edited = (await call("PUT", `/api/tasks/${id}`, { ...task, title: "Changed" }, at)).data.open;
  assert.equal(edited.length, 1);
  assert.deepEqual([edited[0].id, edited[0].title, edited[0].due, edited[0].steps[0].id], [next.id, "Changed", next.due, next.steps[0].id]);
  assert.equal((await call("POST", `/api/tasks/${id}/lock`, undefined, at)).data.open[0].locked, true);
  assert.equal((await call("DELETE", `/api/tasks/${id}`, undefined, at)).status, 409);
  store.lock(next.id, new Date(Date.now() - 1).toISOString());
  assert.equal((await call("DELETE", `/api/tasks/${id}`, undefined, at)).data.open.length, 0);
});

test("a task whose step photo fails isn't finished until that step passes", async (t) => {
  const { call, checker, vision } = await app(t);
  const task = (await call("POST", "/api/tasks", input({ proof: "photo", steps: [{ title: "Hob", needsPhoto: true }] }))).data.open[0];
  const stepPath = `/api/tasks/${task.id}/steps/${task.steps[0].id}/photo`;
  assert.equal((await call("POST", `/api/tasks/${task.id}/photos/after`, JPEG)).status, 409);
  let n = 0;
  vision.answer = () => ({ pass: n++ > 0, reason: "", missing: [] });
  await call("POST", stepPath, JPEG);
  assert.equal((await call("POST", `/api/tasks/${task.id}/photos/after`, JPEG)).status, 200);
  await checker.run();
  const open = (await call("GET", "/api/tasks")).data.open[0];
  assert.deepEqual([open.steps[0].photo.check.verdict, open.after.check.verdict], ["fail", "pass"]);
  await call("POST", stepPath, JPEG);
  await checker.run();
  assert.equal((await call("GET", "/api/tasks")).data.closed[0].status, "done");
});

test("whoever did a given task can't delete the giver's record of it", async (t) => {
  const a = await app(t, "tailscale");
  const alice = as(a, "alice@example.com"), bob = as(a, "bob@example.com");
  const bobId = (await bob("GET", "/api/tasks")).data.me;
  const { id } = (await alice("POST", "/api/tasks", input({ ownerId: bobId }))).data.given[0];
  await bob("POST", `/api/tasks/${id}/done`);
  assert.equal((await bob("DELETE", `/api/tasks/${id}`)).status, 403);
  assert.equal((await alice("DELETE", `/api/tasks/${id}`)).status, 200);
});

test("the first person to sign in takes over tasks from before sign-in was on", async (t) => {
  const { store } = await app(t);
  const local = store.signIn("local", "Me");
  store.add(input(), local.id);
  const alice = store.signIn("alice@example.com", "Alice");
  assert.equal(store.open(alice.id).length, 1);
  assert.deepEqual(store.users().map((u) => u.name), ["Alice"]);
  assert.equal(store.open(store.signIn("bob@example.com", "Bob").id).length, 0);
});

// ---- Settings ----

const settings = { lockNew: false, maxSnooze: 24, strictness: "strict", cameraOnly: false, detail: "normal", photos: "normal", remindBefore: 0 };

test("a task keeps the rules it was added with, so loosening the settings is no way out", async (t) => {
  const { call } = await app(t);
  const due = new Date(Date.now() + HOUR).toISOString(), later = (h: number) => new Date(Date.parse(due) + h * HOUR).toISOString();
  assert.equal((await call("PUT", "/api/settings", { ...settings, strictness: "x" })).status, 400);
  await call("PUT", "/api/settings", settings);
  const task = input({ due });
  const { id, strictness } = (await call("POST", "/api/tasks", task)).data.open[0];
  assert.equal(strictness, "strict");
  await call("PUT", "/api/settings", { ...settings, maxSnooze: null });
  const snooze = (until: string) => call("POST", `/api/tasks/${id}/snooze`, { until });
  assert.equal((await snooze(later(20))).data.open[0].due, later(20));
  // The limit counts from the first due time, not from the last snooze
  assert.equal((await snooze(later(30))).status, 409);
  assert.equal((await call("PUT", `/api/tasks/${id}`, { ...task, due: later(30) })).status, 409);
  assert.equal((await call("PUT", `/api/tasks/${id}`, { ...task, due: null })).status, 409);
  assert.equal((await call("PUT", `/api/tasks/${id}`, { ...task, title: "Renamed", due: later(20) })).status, 200);
  assert.equal((await snooze(later(24))).status, 200);
});

test("a locked task can be put off as far as its limit, and not at all without one", async (t) => {
  const { call } = await app(t);
  const due = new Date(Date.now() + HOUR).toISOString();
  const add = async (maxSnooze: number | null, title: string, repeat: "daily" | null = null) => {
    await call("PUT", "/api/settings", { ...settings, lockNew: true, maxSnooze });
    const { open } = (await call("POST", "/api/tasks", { ...input({ due, repeat }), title, timeZone: "UTC" })).data;
    const { id, locked } = open.find((x: any) => x.title === title);
    assert.equal(locked, true);
    return async (h: number) => (await call("POST", `/api/tasks/${id}/snooze`, { until: new Date(Date.parse(due) + h * HOUR).toISOString() })).status;
  };
  const day = await add(24, "A day");
  assert.deepEqual([await day(3), await day(25), await day(24), await day(26)], [200, 409, 200, 409]);
  assert.equal(await (await add(0, "Not at all"))(1), 409);
  assert.equal(await (await add(null, "No limit"))(1), 409);
  // Nor past the next time it's due
  const daily = await add(72, "Daily", "daily");
  assert.deepEqual([await daily(25), await daily(3)], [409, 200]);
});

test("snoozing a repeat moves this run only, and not past the next", async (t) => {
  const { call } = await app(t);
  const due = new Date(Date.now() + HOUR).toISOString();
  const { id } = (await call("POST", "/api/tasks", { ...input({ due, repeat: "daily" }), timeZone: "UTC" })).data.open[0];
  const until = (h: number) => ({ until: new Date(Date.parse(due) + h * HOUR).toISOString() });
  assert.equal((await call("POST", `/api/tasks/${id}/snooze`, until(25))).status, 409);
  assert.equal((await call("POST", `/api/tasks/${id}/snooze`, until(3))).status, 200);
  const next = (await call("POST", `/api/tasks/${id}/done`)).data.open[0];
  assert.equal(next.due, until(24).until);
  assert.equal(next.firstDue, next.due);
});

test("new tasks can be locked from the start, and take photos from the app's camera only", async (t) => {
  const { call } = await app(t);
  await call("PUT", "/api/settings", { ...settings, lockNew: true, cameraOnly: true });
  const { id, locked } = (await call("POST", "/api/tasks", input({ proof: "photo", due: new Date(Date.now() + HOUR).toISOString() }))).data.open[0];
  assert.equal(locked, true);
  assert.equal((await call("POST", `/api/tasks/${id}/snooze`, { until: new Date(Date.now() + 26 * HOUR).toISOString() })).status, 409);
  const path = `tasks/${id}/photos/after`;
  assert.equal((await call("POST", `/api/${path}`, JPEG)).status, 409);
  assert.equal((await call("POST", `/api/${path}`, JPEG, await sign(path, "existing", JPEG))).status, 409);
  assert.equal((await call("POST", `/api/${path}`, JPEG, await sign(path, "camera", JPEG))).status, 200);
});

test("a reason for putting a task off is kept without the task, and never stops it", async (t) => {
  const { call } = await app(t);
  const due = new Date(Date.now() + HOUR).toISOString(), until = (h: number) => new Date(Date.parse(due) + h * HOUR).toISOString();
  const { id } = (await call("POST", "/api/tasks", input({ due }))).data.open[0];
  const review = async () => (await call("GET", "/api/review?timeZone=Europe/London")).data;
  assert.equal((await call("POST", `/api/tasks/${id}/snooze`, { until: until(1) })).status, 200);
  assert.equal((await call("POST", `/api/tasks/${id}/snooze`, { until: until(2), reason: "from a newer app" })).status, 200);
  assert.deepEqual((await review()).reasons, []);
  assert.equal((await call("POST", `/api/tasks/${id}/snooze`, { until: until(3), reason: "too_big" })).status, 200);
  const before = await review();
  assert.deepEqual(before.putOff.map((p: any) => [p.title, p.snoozed, p.reason]), [["Clean the kitchen", 3, "too_big"]]);
  assert.match(before.suggestion, /^Break "Clean the kitchen" down/);
  await call("DELETE", `/api/tasks/${id}`);
  const after = await review();
  assert.deepEqual(after.putOff, []);
  assert.deepEqual(after.reasons, [{ reason: "too_big", count: 1 }]);
  assert.ok(!JSON.stringify(after).includes("kitchen"));
  assert.equal((await call("GET", "/api/review?timeZone=Nowhere/Here")).status, 400);
});

test("a review is about the person's own tasks and reasons", async (t) => {
  const a = await app(t, "tailscale");
  const alice = as(a, "alice@example.com", "Alice"), bob = as(a, "bob@example.com", "Bob");
  const bobId = (await bob("GET", "/api/tasks")).data.me;
  const due = new Date(Date.now() + HOUR).toISOString();
  const { id } = (await alice("POST", "/api/tasks", input({ due, ownerId: bobId, title: "Wash the car" }))).data.given[0];
  await alice("POST", `/api/tasks/${id}/snooze`, { until: new Date(Date.now() + 2 * HOUR).toISOString(), reason: "waiting" });
  const mine = (await bob("GET", "/api/review?timeZone=UTC")).data;
  assert.deepEqual([mine.putOff.length, mine.putOff[0].reason, mine.reasons], [1, null, []]);
  const hers = (await alice("GET", "/api/review?timeZone=UTC")).data;
  assert.deepEqual([hers.putOff, hers.reasons], [[], [{ reason: "waiting", count: 1 }]]);
  await bob("POST", `/api/tasks/${id}/done`);
  assert.deepEqual((await bob("GET", "/api/review?timeZone=UTC")).data.done, { count: 1, titles: [{ title: "Wash the car", count: 1 }] });
  assert.equal((await alice("GET", "/api/review?timeZone=UTC")).data.done.count, 0);
});

test("locking a task later has it keep reminding, when that's what the setting says", async (t) => {
  const { call } = await app(t);
  const lock = async (persist: string) => {
    await call("PUT", "/api/settings", { persist });
    const { data } = await call("POST", "/api/tasks", input({ title: persist }));
    const { id, persistent } = data.open.find((x: any) => x.title === persist);
    assert.equal(persistent, persist === "all");
    return (await call("POST", `/api/tasks/${id}/lock`)).data.open.find((x: any) => x.id === id).persistent;
  };
  assert.equal(await lock("none"), false);
  assert.equal(await lock("locked"), true);
});

test("the server learns where people are from their devices", async (t) => {
  const { call, store } = await app(t);
  const { me } = (await call("GET", "/api/tasks", undefined, { "x-time-zone": "Asia/Kolkata" })).data;
  assert.equal(store.timeZone(me), "Asia/Kolkata");
  await call("GET", "/api/tasks", undefined, { "x-time-zone": "Nowhere/Here" });
  assert.equal(store.timeZone(me), "Asia/Kolkata");
});

// ---- Being somewhere ----

test("checking in finishes a task only when it's close enough, and keeps no coordinates", async (t) => {
  const { call } = await app(t);
  const gym = { name: "Gym", lat: 51.5, lon: -0.12 };
  const { places } = (await call("POST", "/api/places", gym)).data;
  assert.equal((await call("POST", "/api/places", { ...gym, name: "gym" })).status, 409);
  assert.equal((await call("POST", "/api/tasks", { ...input(), proof: "place" })).status, 400);
  const { id } = (await call("POST", "/api/tasks", { ...input(), proof: "place", placeId: places[0].id })).data.open[0];
  // Removing or moving the place doesn't change what the task asks for
  await call("DELETE", `/api/places/${places[0].id}`);
  assert.equal((await call("PUT", `/api/tasks/${id}`, { ...input({ title: "Workout" }), proof: "place", placeId: places[0].id })).status, 200);
  const checkIn = (lat: number, accuracy: number) => call("POST", `/api/tasks/${id}/checkin`, { lat, lon: -0.12, accuracy });
  assert.equal((await call("POST", `/api/tasks/${id}/done`)).status, 409);
  assert.match((await checkIn(51.52, 10)).data.error, /2\.2 km from Gym/);
  assert.equal((await checkIn(51.52, 900)).status, 409);
  assert.equal((await checkIn(51.5, 5000)).status, 409);
  const { data } = await checkIn(51.501, 20);
  assert.equal(data.closed[0].status, "done");
  assert.deepEqual([data.closed[0].checkIn.metres, "lat" in data.closed[0].checkIn], [111, false]);
});

test("whoever is given a task doesn't learn where the giver's place is", async (t) => {
  const a = await app(t, "tailscale");
  const alice = as(a, "alice@example.com"), bob = as(a, "bob@example.com");
  const bobId = (await bob("GET", "/api/tasks")).data.me;
  const { places } = (await alice("POST", "/api/places", { name: "Home", lat: 1, lon: 2 })).data;
  await alice("POST", "/api/tasks", { ...input({ ownerId: bobId }), proof: "place", placeId: places[0].id });
  const { data } = await bob("GET", "/api/tasks");
  assert.deepEqual(data.open[0].place, { id: places[0].id, name: "Home" });
  assert.deepEqual(data.places, []);
});

test("a photo can go along with a description, or stand in for one", async (t) => {
  const { call, vision } = await app(t);
  const plan = (description: string, photo?: string) => call("POST", "/api/plan", { description, timeZone: "UTC", photo });
  assert.equal((await plan("")).status, 400);
  assert.equal((await plan("x", Buffer.from("not a photo").toString("base64"))).status, 415);
  assert.equal((await plan("", JPEG.toString("base64"))).status, 200);
  assert.deepEqual(vision.calls.map((c) => c.hasBefore), [true]);
});

test("the map page the Android app shows is served", async (t) => {
  const { call } = await app(t);
  for (const [path, type] of [["/map.html", "text/html"], ["/map.js", "text/javascript"], ["/map.css", "text/css"]] as const) {
    const answer = await call("GET", path);
    assert.equal(answer.status, 200, path);
    assert.ok(answer.headers.get("content-type")!.startsWith(type), path);
  }
});

test("the Android app can be downloaded once it's there", async (t) => {
  const apk = join(tempDir(t), "app.apk");
  const { call } = await app(t, "local", apk);
  assert.equal((await call("HEAD", "/getitdone.apk")).status, 404);
  writeFileSync(apk, "an app");
  assert.equal((await call("HEAD", "/getitdone.apk")).headers.get("content-length"), "6");
  const version = async () => (await call("HEAD", "/getitdone.apk")).headers.get("etag");
  assert.equal(await version(), `"${createHash("sha256").update("an app").digest("hex")}"`);
  const got = await call("GET", "/getitdone.apk");
  assert.equal(got.headers.get("content-type"), "application/vnd.android.package-archive");
  assert.equal(got.data, "an app");
});

test("only real map tiles are passed on", async (t) => {
  const { call } = await app(t);
  assert.equal((await call("GET", "/api/tiles/2/3/3")).headers.get("content-type"), "image/png");
  for (const bad of ["2/4/0", "20/0/0", "1/a/0", "1/0", "1/-1/0"]) assert.equal((await call("GET", `/api/tiles/${bad}`)).status, 404, bad);
  assert.equal((await call("GET", "/api/find?q=gym")).data.found[0].name, "gym");
  assert.equal((await call("GET", "/api/find")).status, 400);
});

test("a phone's challenge works once, and an unverified phone's photos aren't marked as verified", async (t) => {
  const { call, store } = await app(t);
  const { id } = (await call("POST", "/api/tasks", input({ proof: "photo" }))).data.open[0];
  assert.equal((await call("POST", "/api/challenge")).data.challenge.length, 43);
  assert.equal((await call("POST", "/api/device", { chain: [] })).status, 409);
  const path = `tasks/${id}/photos/after`;
  const signed = await sign(path, "camera", JPEG);
  await call("POST", `/api/${path}`, JPEG, signed);
  assert.equal(store.view(store.get(id)!).after!.verified, false);
  const other = await call("POST", "/api/tasks", input({ proof: "photo" }));
  const id2 = other.data.open.find((x: any) => x.id !== id).id, path2 = `tasks/${id2}/photos/after`;
  const again = await sign(path2, "camera", JPEG);
  store.addDevice(other.data.me, { point: again["x-device"]!, level: "tee" });
  await call("POST", `/api/${path2}`, JPEG, again);
  assert.equal(store.view(store.get(id2)!).after!.verified, true);
});

test("settings an older app leaves out aren't reset", async (t) => {
  const { call } = await app(t);
  await call("PUT", "/api/settings", { persist: "all", strictness: "strict" });
  await call("PUT", "/api/settings", { strictness: "lenient" });
  const { settings } = (await call("GET", "/api/tasks")).data;
  assert.deepEqual([settings.persist, settings.strictness], ["all", "lenient"]);
  assert.equal((await call("PUT", "/api/settings", { strictness: "cruel" })).status, 400);
});
