import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createApp } from "../server/app.ts";
import { Checker } from "../server/checker.ts";
import { Notifier } from "../server/notify.ts";
import { FakePush, FakeVision, input, JPEG, OneUserStore, tempDir } from "./helpers.ts";

const CLI = join(import.meta.dirname, "../desktop/cli/getitdone.js");

/** A server, and the command-line app to use it with. On its PATH is only a stand-in for a screen capture tool. */
async function setUp(t: TestContext) {
  const dir = tempDir(t);
  const store = new OneUserStore(join(dir), Date.now);
  const vision = new FakeVision(), push = new FakePush(), notifier = new Notifier(store, push), checker = new Checker(store, vision, notifier);
  const server = createApp({ store, checker, vision, notifier, push, maps: { tile: async () => Buffer.from(""), find: async () => [] }, auth: "local" });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(async () => { server.closeAllConnections(); server.close(); await checker.run(); store.close(); });
  store.me = store.signIn("local", "Me").id;
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "grim"), `#!${process.execPath}\nrequire("node:fs").writeFileSync(process.argv[2], Buffer.from("${JPEG.toString("base64")}", "base64"));\n`);
  chmodSync(join(bin, "grim"), 0o755);
  const config = join(dir, "config");
  const cli = (args: string[], env: Record<string, string> = {}) =>
    new Promise<{ code: number; out: string; err: string }>((done) => {
      const child = execFile(process.execPath, [CLI, ...args], { env: { PATH: bin, HOME: dir, GETITDONE_CONFIG: config, WAYLAND_DISPLAY: "wayland-1", TZ: "UTC", ...env } }, (e, out, err) => done({ code: e ? Number(e.code) : 0, out, err }));
      child.stdin!.end();
    });
  const connected = await cli(["connect", `http://127.0.0.1:${(server.address() as AddressInfo).port}`]);
  assert.equal(connected.err, "");
  return { store, vision, cli, dir };
}

/** With stand-ins for the programs that capture the screen there. */
const linuxOnly = { skip: process.platform !== "linux" };

test("the terminal app adds, lists and finishes tasks", async (t) => {
  const { store, cli } = await setUp(t);
  assert.match((await cli(["add", "Post the letter", "--due", "2h", "--notes", "By the door"])).out, /^Added as [0-9a-f]{4}\.\n$/);
  const [task] = store.open();
  assert.equal(task!.notes, "By the door");
  assert.ok(Math.abs(Date.parse(task!.due!) - Date.now() - 2 * 3_600_000) < 60_000);
  store.add(input({ title: "Post the parcel" }));
  assert.match((await cli([])).out, new RegExp(`${task!.id.slice(0, 4)}  Post the letter`));
  const both = await cli(["done", "post"]);
  assert.equal(both.code, 1);
  assert.match(both.err, /More than one task fits/);
  assert.equal((await cli(["snooze", "letter", "tomorrow", "9:00"])).code, 0);
  assert.equal(new Date(store.get(task!.id)!.due!).getUTCHours(), 9);
  assert.match((await cli(["done", task!.id.slice(0, 6)])).out, /is done/);
  assert.equal(store.get(task!.id)!.status, "done");
  assert.match((await cli(["add", "Never", "--due", "someday"])).err, /When is "someday"/);
  assert.equal((await cli(["add", "Report", "--due", "2099-03-06T17:00", "--start", "2099-03-02T09:00"])).code, 0);
  const report = store.open().find((x) => x.title === "Report")!;
  assert.deepEqual([report.startTime, report.startDays, report.opensAt], ["09:00", 4, "2099-03-02T09:00:00.000Z"]);
  assert.match((await cli(["add", "Never", "--due", "2099-03-06T17:00", "--start", "2099-03-07T09:00"])).err, /before --due/);
  assert.match((await cli(["add", "Never", "--start", "2h"])).err, /needs --due/);
  assert.match((await cli(["plan", "clean the shed"])).err, /--yes/);
  assert.equal((await cli(["plan", "clean the shed", "--yes"])).code, 0);
  assert.ok(store.open().some((x) => x.title === "clean the shed"));
});

test("the terminal app sends the screen as a signed screenshot, and says how the check went", linuxOnly, async (t) => {
  const { store, vision, cli } = await setUp(t);
  const task = store.add(input({ title: "File the report", proof: "before_after", standard: "It says sent" }));
  assert.match((await cli(["done", "report"])).err, /needs a photo/);
  vision.answer = () => ({ pass: false, reason: "Too dark.", missing: [] });
  assert.match((await cli(["proof", "report", "--screen"])).out, /^Before photo sent, as a screenshot\.\nNot yet\./);
  vision.answer = () => ({ pass: true, reason: "Clear.", missing: [] });
  assert.match((await cli(["proof", "report", "--screen"])).out, /^Before photo sent, as a screenshot\.\nPassed\./);
  assert.equal(store.view(store.get(task.id)!).before!.source, "screenshot");
  vision.answer = () => ({ pass: false, reason: "It isn't sent.", missing: ["Send it"] });
  const failed = await cli(["proof", "report", "--screen"]);
  assert.equal(failed.code, 1);
  assert.match(failed.out, /Not yet\. It isn't sent\.\n {2}- Send it/);
  vision.answer = () => ({ pass: true, reason: "Sent.", missing: [] });
  assert.match((await cli(["proof", "report", "--screen"])).out, /"File the report" is done\./);
});

test("the terminal app labels files by their name, and leaves camera-only tasks alone", async (t) => {
  const { store, cli, dir } = await setUp(t);
  const task = store.add(input({ title: "Tidy up", proof: "photo", steps: [{ title: "Desk", needsPhoto: true, fromPhoto: false }] }));
  const photo = join(dir, "desk.jpg"), shot = join(dir, "Screenshot 1.png");
  writeFileSync(photo, JPEG);
  writeFileSync(shot, JPEG);
  assert.equal((await cli(["proof", "tidy", photo, "--step", "1"])).code, 0);
  assert.equal(store.view(store.get(task.id)!).steps[0]!.photo!.source, "existing");
  assert.match((await cli(["proof", "tidy", shot, "--no-wait"])).out, /as a screenshot/);
  store.saveSettings(store.me, { ...store.settings(store.me), cameraOnly: true });
  store.add(input({ title: "Only live", proof: "photo" }));
  assert.match((await cli(["proof", "only live", "--screen"])).err, /only takes photos taken in the app/);
});

test("the terminal app says what's missing when it can't capture the screen", linuxOnly, async (t) => {
  const { store, cli } = await setUp(t);
  store.add(input({ title: "Tidy up", proof: "photo" }));
  assert.match((await cli(["proof", "tidy", "--screen"], { WAYLAND_DISPLAY: "" })).err, /isn't on a desktop/);
  assert.match((await cli(["proof", "tidy", "--screen"], { WAYLAND_DISPLAY: "", DISPLAY: ":0" })).err, /maim, scrot/);
  assert.match((await cli(["proof", "tidy", "--select"])).err, /with slurp/);
  assert.match((await cli(["connect", "http://todo.example.com"])).err, /https:/);
});

test("closing the terminal app's capture tool doesn't open the next one", linuxOnly, async (t) => {
  const { store, cli, dir } = await setUp(t);
  store.add(input({ title: "Tidy up", proof: "photo" }));
  for (const name of ["maim", "scrot"]) {
    writeFileSync(join(dir, "bin", name), `#!${process.execPath}\nrequire("node:fs").appendFileSync(${JSON.stringify(join(dir, "ran"))}, "${name} ");\nsetTimeout(() => process.exit(1), 800);\n`);
    chmodSync(join(dir, "bin", name), 0o755);
  }
  // A folder that can't be read is passed over
  mkdirSync(join(dir, "closed"), { mode: 0 });
  const closed = await cli(["proof", "tidy", "--select"], { WAYLAND_DISPLAY: "", DISPLAY: ":0", PATH: `${join(dir, "closed")}:${join(dir, "bin")}` });
  chmodSync(join(dir, "closed"), 0o700);
  assert.match(closed.err, /Nothing was picked/);
  assert.equal(readFileSync(join(dir, "ran"), "utf8"), "maim ");
});
