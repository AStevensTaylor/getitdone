import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { request } from "node:http";
import { test, type TestContext } from "node:test";
import { createApp } from "../server/app.ts";
import { Notifier } from "../server/notify.ts";
import { Store } from "../server/store.ts";
import { FakePush, FakeVision, input, newChecker, tempDir } from "./helpers.ts";

async function app(t: TestContext) {
  const store = new Store(tempDir(t));
  const vision = new FakeVision(), push = new FakePush();
  const server = createApp({ store, checker: newChecker(store, vision), vision, notifier: new Notifier(store, push), push, maps: { tile: async () => Buffer.from(""), find: async () => [] }, auth: "tailscale" });
  await new Promise<void>((go) => server.listen(0, "127.0.0.1", go));
  t.after(() => { server.closeAllConnections(); server.close(); store.close(); });
  const { port } = server.address() as AddressInfo;
  const send = (headers: Record<string, string>) => (method: string, path: string, body?: unknown) =>
    new Promise<{ status: number; data: any }>((done, fail) => {
      const req = request({ host: "127.0.0.1", port, method, path: `/api/${path}`, headers, agent: false }, async (res) => done({ status: res.statusCode!, data: JSON.parse((await res.toArray()).join("")) }));
      req.on("error", fail).end(body === undefined ? undefined : JSON.stringify(body));
    });
  return {
    store,
    port,
    person: (name: string) => send({ host: "todo.example.ts.net", "x-getitdone": "1", "tailscale-user-login": `${name}@example.com`, "tailscale-user-name": name }),
    // From this machine, without going through Tailscale
    agent: (token: string, more = {}) => send({ authorization: `Bearer ${token}`, ...more }),
  };
}

test("an agent is a user of its own, or acts as the person who connected it", async (t) => {
  const { person, agent } = await app(t);
  const alice = person("alice");
  const me = (await alice("GET", "tasks")).data.me;
  const { data: own } = await alice("POST", "agents", { name: "Helper", as: "itself" });
  const { data: mine } = await alice("POST", "agents", { name: "Script", as: "me" });
  const helper = agent(own.token);
  const first = (await helper("GET", "tasks")).data;
  assert.equal(first.me, own.id);
  assert.deepEqual(first.people.map((p: any) => p.name).sort(), ["Helper (agent)", "alice"]);
  // It can give a task, and sees only what it has a part in
  assert.equal((await helper("POST", "tasks", input({ title: "Sign the form", ownerId: me }))).status, 200);
  await alice("POST", "tasks", input({ title: "Private" }));
  assert.deepEqual((await helper("GET", "tasks")).data.given.map((x: any) => x.title), ["Sign the form"]);
  assert.deepEqual((await agent(mine.token)("GET", "tasks")).data.open.map((x: any) => x.title), ["Sign the form", "Private"]);
  // The token decides, whoever's device it comes from
  assert.equal((await agent(own.token, { "tailscale-user-login": "alice@example.com", host: "todo.example.ts.net" })("GET", "tasks")).data.me, own.id);
  assert.equal((await agent("gid_wrong", { "tailscale-user-login": "alice@example.com", host: "todo.example.ts.net" })("GET", "tasks")).status, 401);
});

test("only the person who connected an agent can disconnect it, and never an agent", async (t) => {
  const { person, agent, store } = await app(t);
  const alice = person("alice"), bob = person("bob");
  const { data: mine } = await alice("POST", "agents", { name: "Script", as: "me" });
  for (const [method, path, body] of [["GET", "agents"], ["POST", "agents", { name: "Another", as: "me" }], ["DELETE", `agents/${mine.id}`]] as const) assert.equal((await agent(mine.token)(method, path, body)).status, 403);
  assert.equal((await bob("DELETE", `agents/${mine.id}`)).status, 404);
  assert.deepEqual((await bob("GET", "agents")).data, []);
  const [listed] = (await alice("GET", "agents")).data;
  assert.deepEqual([listed.name, listed.as, typeof listed.usedAt, "token" in listed || "hash" in listed], ["Script", "me", "string", false]);
  await alice("POST", "tasks", input());
  assert.deepEqual((await alice("DELETE", `agents/${mine.id}`)).data, []);
  assert.equal((await agent(mine.token)("GET", "tasks")).status, 401);
  assert.equal(store.users().length, 2);
  assert.equal((await alice("GET", "tasks")).data.open.length, 1);
});

test("disconnecting an agent leaves nobody stuck", async (t) => {
  const { person, agent, store } = await app(t);
  const alice = person("alice");
  const me = (await alice("GET", "tasks")).data.me;
  const { data: own } = await alice("POST", "agents", { name: "Helper", as: "itself" });
  const helper = agent(own.token), due = new Date(Date.now() + 3_600_000).toISOString();
  await alice("PUT", "settings", { partnerId: own.id, partnerShop: true, forPartner: own.id });
  await helper("POST", "tasks", input({ title: "Its own" }));
  await helper("POST", "tasks", input({ title: "Given to her", ownerId: me }));
  await alice("POST", "tasks", input({ title: "Given to it", ownerId: own.id, partnerId: null }));
  await alice("POST", "tasks", input({ title: "In turns", due, repeat: "daily", rotation: [own.id, me], ownerId: own.id, partnerId: null }));
  await alice("POST", "tasks", input({ title: "Locked", partnerId: own.id }));
  const locked = (await alice("GET", "tasks")).data.open.find((x: any) => x.title === "Locked");
  await alice("POST", `tasks/${locked.id}/lock`);
  // Or disconnecting it would be a way round its say in that
  assert.equal((await alice("DELETE", `agents/${own.id}`)).status, 409);
  await helper("POST", `tasks/${locked.id}/stepdown`);
  const reward = { id: randomUUID(), name: "A coffee", price: 10, every: null, forId: me };
  await helper("POST", "rewards", reward);
  await alice("POST", "tasks", input({ title: "Earn", size: "huge" }));
  await alice("POST", `tasks/${(await alice("GET", "tasks")).data.open.find((x: any) => x.title === "Earn").id}/done`);
  assert.equal((await alice("POST", "rewards/" + reward.id + "/buy", { id: randomUUID(), price: 10, timeZone: "Europe/London" })).data.balance, 70);
  await alice("DELETE", `agents/${own.id}`);
  // It can't be picked any more, but is still known by name
  const after = (await alice("GET", "tasks")).data;
  assert.deepEqual([after.balance, after.people.length, after.former], [80, 1, [{ id: own.id, name: "Helper (disconnected)" }]]);
  assert.equal((await alice("POST", "tasks", input({ ownerId: own.id }))).status, 400);
  const { open, given, settings, people } = (await alice("GET", "tasks")).data;
  assert.deepEqual(open.map((x: any) => x.title).sort(), ["Given to her", "Given to it", "In turns", "Locked"]);
  assert.equal(given.length, 0);
  assert.ok(open.every((x: any) => x.ownerId === me && x.creatorId === me && x.partnerId === null && !x.rotation.length));
  assert.deepEqual([settings.partnerId, settings.partnerShop, people.length], [null, false, 1]);
  assert.ok((await alice("POST", `tasks/${locked.id}/unlock`)).data.open.find((x: any) => x.id === locked.id).unlockAt);
  assert.equal(store.open(own.id).length, 0);
});

test("a request that was still coming in when its agent was disconnected does nothing", async (t) => {
  const { person, store, port } = await app(t);
  const alice = person("alice");
  const { data: own } = await alice("POST", "agents", { name: "Helper", as: "itself" });
  const body = JSON.stringify(input({ title: "Too late" }));
  const status = new Promise<number>((done) => {
    const req = request({ host: "127.0.0.1", port, method: "POST", path: "/api/tasks", headers: { authorization: `Bearer ${own.token}` }, agent: false }, (res) => done(res.resume().statusCode!));
    req.write(body.slice(0, 10));
    setTimeout(async () => {
      await alice("DELETE", `agents/${own.id}`);
      req.end(body.slice(10));
    }, 100);
  });
  assert.equal(await status, 401);
  assert.deepEqual(store.users().map((u) => u.name), ["alice"]);
  await new Notifier(store, new FakePush()).trusted(own.id, store.users()[0]!.id);
});

test("only an agent of its own says where it is, and an empty token isn't one", async (t) => {
  const { person, agent, store } = await app(t);
  const alice = person("alice");
  const me = (await alice("GET", "tasks")).data.me;
  store.setTimeZone(me, "Europe/London");
  const { data: mine } = await alice("POST", "agents", { name: "Script", as: "me" });
  const { data: own } = await alice("POST", "agents", { name: "Helper", as: "itself" });
  await agent(mine.token, { "x-time-zone": "Asia/Tokyo" })("GET", "tasks");
  await agent(mine.token)("POST", "tasks", input({ timeZone: "Asia/Tokyo" }));
  await agent(own.token, { "x-time-zone": "Asia/Tokyo" })("GET", "tasks");
  assert.deepEqual([store.timeZone(me), store.timeZone(own.id)], ["Europe/London", "Asia/Tokyo"]);
  assert.equal((await agent(mine.token)("POST", "push", { endpoint: "https://fcm.googleapis.com/fcm/send/x", keys: { p256dh: "p", auth: "a" } })).status, 403);
  assert.equal((await agent("", { "tailscale-user-login": "alice@example.com", host: "todo.example.ts.net" })("GET", "tasks")).status, 401);
});

test("the documentation names every route", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const docs = read("../docs/automation.md");
  const routes = [...read("../server/app.ts").matchAll(/case "((?:GET|POST|PUT|DELETE) [^"]+)"/g)].map((m) => m[1]!);
  assert.ok(routes.length > 40);
  // "POST tasks/:id/photos" is written with what follows it, and "GET stats" with its query
  assert.deepEqual(routes.filter((r) => !docs.includes(`\`${r}\``) && !docs.includes(`\`${r}/`) && !docs.includes(`\`${r}?`)), []);
});
