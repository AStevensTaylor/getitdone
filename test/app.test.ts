import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { request } from "node:http";
import { test, type TestContext } from "node:test";
import { createApp } from "../server/app.ts";
import { Checker } from "../server/checker.ts";
import { Store } from "../server/store.ts";
import { FakeVision, input, JPEG, tempDir } from "./helpers.ts";

async function app(t: TestContext, password?: string) {
  const dataDir = tempDir(t);
  const store = new Store(dataDir);
  const vision = new FakeVision();
  const checker = new Checker(store, vision);
  const server = createApp({ store, checker, vision, dataDir, ...(password ? { password } : {}) });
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
  return { call, checker, store, vision, port };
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

test("without a password, only this machine's own names work", async (t) => {
  const { port } = await app(t);
  const status = await new Promise((done, fail) => request({ port, host: "127.0.0.1", path: "/api/tasks", headers: { host: "evil.example" } }, (r) => { r.resume(); done(r.statusCode); }).on("error", fail).end());
  assert.equal(status, 401);
});

test("with a password, you sign in first", async (t) => {
  const { call } = await app(t, "hunter2");
  assert.equal((await call("GET", "/api/tasks")).status, 401);
  assert.equal((await call("POST", "/api/login", { password: "nope" })).status, 401);
  const ok = await call("POST", "/api/login", { password: "hunter2" });
  const cookie = ok.headers.get("set-cookie")!;
  assert.match(cookie, /HttpOnly; SameSite=Strict/);
  assert.equal((await call("GET", "/api/tasks", undefined, { cookie: cookie.split(";")[0]! })).status, 200);
  assert.equal((await call("GET", "/api/tasks", undefined, { cookie: "getitdone=wrong" })).status, 401);
  for (let i = 0; i < 10; i++) await call("POST", "/api/login", { password: "nope" });
  assert.equal((await call("POST", "/api/login", { password: "hunter2" })).status, 429);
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
