import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { request } from "node:http";
import { test, type TestContext } from "node:test";
import { createApp } from "../server/app.ts";
import { Notifier } from "../server/notify.ts";
import { partnerChange } from "../server/partners.ts";
import { Store } from "../server/store.ts";
import { clockStore, FakePush, FakeVision, input, newChecker, tempDir } from "./helpers.ts";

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
  const person = async (name: string) => {
    const call = send({ host: "todo.example.ts.net", "x-getitdone": "1", "tailscale-user-login": `${name}@example.com`, "tailscale-user-name": name });
    return { call, id: (await call("GET", "tasks")).data.me as string, state: async () => (await call("GET", "tasks")).data };
  };
  const trust = (from: { call: ReturnType<typeof send> }, id: string) => from.call("PUT", "settings", { partnerId: id, partnerTrusted: true, forPartner: id });
  return { store, person, trust, agent: (token: string) => send({ authorization: `Bearer ${token}` }) };
}

test("a trusted partner sees someone's tasks and progress, and nobody else does", async (t) => {
  const { person, trust } = await app(t);
  const [alice, bob, cat] = [await person("alice"), await person("bob"), await person("cat")];
  await alice.call("POST", "tasks", input({ title: "Call the bank", notes: "Account trouble", steps: [{ title: "Find the number", needsPhoto: false }] }));
  await alice.call("PUT", "settings", { partnerId: bob.id });
  assert.equal((await bob.call("GET", `partners/${alice.id}`)).status, 404);
  assert.equal((await trust(alice, bob.id)).data.settings.partnerTrusted, true);
  assert.deepEqual((await bob.state()).trustedBy, [alice.id]);
  assert.ok((await bob.state()).news.some((n: any) => n.body.includes("alice trusts you")));
  const { data } = await bob.call("GET", `partners/${alice.id}`);
  assert.deepEqual([data.open[0].title, data.open[0].steps, data.stats.days.length], ["Call the bank", { done: 0, total: 1 }, 30]);
  assert.ok(!JSON.stringify(data).includes("Account trouble") && !JSON.stringify(data).includes("Find the number"));
  assert.equal((await cat.call("GET", `partners/${alice.id}`)).status, 404);
  assert.equal((await alice.call("GET", `partners/${bob.id}`)).status, 404);
});

test("someone can only drop a partner they trust when that partner agrees", async (t) => {
  const { person, trust } = await app(t);
  const [alice, bob, cat] = [await person("alice"), await person("bob"), await person("cat")];
  await trust(alice, bob.id);
  // By any way of asking, with everything else saved
  for (const change of [{ partnerId: null, forPartner: null }, { partnerTrusted: false, forPartner: bob.id }, { partnerId: cat.id, partnerTrusted: true, forPartner: cat.id }]) {
    const { settings } = (await alice.call("PUT", "settings", { ...change, remindBefore: 15 })).data;
    assert.deepEqual([settings.partnerId, settings.partnerTrusted, settings.remindBefore], [bob.id, true, 15]);
  }
  const asked = (await alice.state()).partnerAsked;
  // An older app sends back what it knew, which isn't asking for anything
  assert.equal((await alice.call("PUT", "settings", { partnerId: null, partnerTrusted: false })).data.settings.partnerId, bob.id);
  assert.deepEqual([asked.toId, asked.trusted], [cat.id, true]);
  // Asking for the same again, or saving something else, leaves the question as it was
  await alice.call("PUT", "settings", { partnerId: cat.id, partnerTrusted: true, forPartner: cat.id });
  await alice.call("PUT", "settings", { partnerId: bob.id, partnerTrusted: true, lockNew: true });
  assert.deepEqual((await bob.state()).partnerAsks, [asked]);
  // Only the partner can answer, and only this question
  assert.equal((await cat.call("POST", `partners/${alice.id}/agree`, { asked: asked.askedAt })).status, 409);
  assert.equal((await alice.call("POST", `partners/${alice.id}/agree`, { asked: asked.askedAt })).status, 409);
  assert.equal((await alice.call("POST", `partners/${alice.id}/stepdown`)).status, 409);
  assert.equal((await bob.call("POST", `partners/${alice.id}/agree`, { asked: "earlier" })).status, 409);
  await bob.call("POST", `partners/${alice.id}/decline`, { asked: asked.askedAt });
  assert.deepEqual([(await alice.state()).settings.partnerId, (await alice.state()).partnerAsked], [bob.id, null]);

  await alice.call("PUT", "settings", { partnerId: cat.id, partnerTrusted: true, forPartner: cat.id });
  await bob.call("POST", `partners/${alice.id}/agree`, { asked: (await alice.state()).partnerAsked.askedAt });
  const { settings, partnerAsked } = await alice.state();
  assert.deepEqual([settings.partnerId, settings.partnerTrusted, settings.lockNew, partnerAsked], [cat.id, true, true, null]);
  assert.deepEqual([(await bob.state()).trustedBy, (await cat.state()).trustedBy], [[], [alice.id]]);
});

test("a request can be withdrawn, and a partner can step down", async (t) => {
  const { person, trust } = await app(t);
  const [alice, bob] = [await person("alice"), await person("bob")];
  await trust(alice, bob.id);
  await alice.call("PUT", "settings", { partnerTrusted: false, forPartner: bob.id });
  assert.equal((await bob.state()).partnerAsks.length, 1);
  await alice.call("POST", `partners/${bob.id}/withdraw`);
  assert.deepEqual((await bob.state()).partnerAsks, []);
  await alice.call("PUT", "settings", { partnerTrusted: false, forPartner: bob.id });
  await bob.call("POST", `partners/${alice.id}/stepdown`);
  const { settings, partnerAsked, news } = await alice.state();
  assert.deepEqual([settings.partnerId, settings.partnerTrusted, partnerAsked, news.at(-1).body], [null, false, null, "bob is no longer your partner for new tasks."]);
  // A form that was opened before that doesn't bring them back
  assert.equal((await alice.call("PUT", "settings", { partnerShop: true, forPartner: bob.id })).status, 409);
  assert.equal((await alice.call("PUT", "settings", { partnerId: "", partnerTrusted: true, forPartner: "" })).status, 400);
});

test("taking the partner away in the settings doesn't free a locked task", async (t) => {
  const { person } = await app(t);
  const [alice, bob] = [await person("alice"), await person("bob")];
  await alice.call("PUT", "settings", { partnerId: bob.id });
  const { id } = (await alice.call("POST", "tasks", input())).data.open[0];
  await alice.call("POST", `tasks/${id}/lock`);
  await alice.call("PUT", "settings", { partnerId: null });
  assert.equal((await alice.call("PUT", `tasks/${id}`, input({ partnerId: null }))).status, 409);
  const [task] = (await alice.call("POST", `tasks/${id}/unlock`)).data.open;
  assert.deepEqual([task.partnerId, task.locked, task.unlockAt, typeof task.unlockAsked], [bob.id, true, null, "string"]);
});

test("an agent that someone trusts can't be disconnected as a way round it", async (t) => {
  const { person, trust, agent } = await app(t);
  const alice = await person("alice");
  const { data: own } = await alice.call("POST", "agents", { name: "Coach", as: "itself" });
  await trust(alice, own.id);
  assert.equal((await alice.call("DELETE", `agents/${own.id}`)).status, 409);
  // A token that got out can still be replaced
  const { data: renewed } = await alice.call("POST", `agents/${own.id}/token`);
  assert.equal((await agent(own.token)("GET", "tasks")).status, 401);
  const coach = agent(renewed.token);
  assert.deepEqual((await coach("GET", `partners/${alice.id}`)).data.open, []);
  assert.equal((await coach("POST", `agents/${own.id}/token`)).status, 403);
  await alice.call("PUT", "settings", { partnerId: null, forPartner: null });
  await coach("POST", `partners/${alice.id}/agree`, { asked: (await alice.state()).partnerAsked.askedAt });
  assert.equal((await alice.call("DELETE", `agents/${own.id}`)).status, 200);
});

test("trust and the shop are for the partner they were meant for", () => {
  const nobody = { partnerId: null, partnerTrusted: false, partnerShop: false };
  const bob = { partnerId: "bob", partnerTrusted: false, partnerShop: true }, trusted = { ...bob, partnerTrusted: true };
  // An older app sends back what was set for the last one, and a form may be older than the partner stepping down
  assert.deepEqual(partnerChange(bob, { ...trusted, partnerId: "cat" }, undefined), { now: { ...nobody, partnerId: "cat" }, ask: null });
  assert.deepEqual(partnerChange(nobody, trusted, undefined).now, { ...nobody, partnerId: "bob" });
  assert.deepEqual(partnerChange(bob, trusted, undefined).now, bob);
  assert.deepEqual(partnerChange(bob, trusted, "bob").now, trusted);
  // The shop can be closed to someone who's trusted
  assert.deepEqual(partnerChange(trusted, { ...trusted, partnerShop: false }, undefined), { now: { ...trusted, partnerShop: false }, ask: null });
  assert.deepEqual(partnerChange(trusted, { ...nobody, partnerShop: true }, null), { now: trusted, ask: nobody });
});

test("a start time goes by the due time that was picked, not one it was put off to", (t) => {
  const { store } = clockStore(t, "2026-03-02T08:00:00Z");
  const { id } = store.add(input({ due: "2026-03-02T18:00:00.000Z", startTime: "09:00" }));
  store.snooze(id, "2026-03-04T18:00:00.000Z", store.me);
  const edited = store.edit(id, input({ due: "2026-03-10T18:00:00.000Z", startTime: "09:00" }))!;
  assert.equal(edited.opensAt, "2026-03-10T09:00:00.000Z");
  // It was put off before that, so its first due time says nothing any more
  assert.equal(store.edit(id, input({ due: edited.due, startTime: "10:00" }))!.opensAt, "2026-03-10T10:00:00.000Z");
  store.snooze(id, "2026-03-11T18:00:00.000Z", store.me);
  assert.equal(store.edit(id, input({ due: "2026-03-11T18:00:00.000Z", startTime: "11:00" }))!.opensAt, "2026-03-10T11:00:00.000Z");
  // It's put off, and still opens when it did once it repeats
  assert.equal(store.edit(id, input({ due: "2026-03-11T18:00:00.000Z", startTime: "11:00", repeat: "daily" }))!.opensAt, "2026-03-10T11:00:00.000Z");
});
