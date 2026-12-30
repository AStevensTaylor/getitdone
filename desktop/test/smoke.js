// @ts-check
// Tries a built app for real: with a server and one task, it captures the screen as proof, and the server must get a
// screenshot. Usage: node desktop/test/smoke.js terminal|app <program and arguments>
// Only for a computer that's thrown away afterwards: it writes to the app's own folder. On a Mac, first build
// drive.swift as desktop/dist/drive, and allow it to use other apps.

import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const [kind, program, ...rest] = process.argv.slice(2);
if (!program || (kind !== "terminal" && kind !== "app")) throw new Error("smoke.js terminal|app <program>");
const root = join(import.meta.dirname, "../.."), temp = mkdtempSync(join(tmpdir(), "getitdone-")), out = join(root, "desktop/dist/smoke");
mkdirSync(out, { recursive: true });
const PORT = "4466", server = `http://127.0.0.1:${PORT}`;
const env = { ...process.env, AUTH: "local", DATA_DIR: join(temp, "data"), PORT, HOST: "127.0.0.1", VISION_URL: "http://127.0.0.1:9/v1", VISION_MODEL: "none", GETITDONE_CONFIG: join(temp, "terminal") };
const running = [spawn(process.execPath, [join(root, "server/main.ts")], { env, stdio: "inherit" })];

const list = async () => /** @type {any} */ (await (await fetch(`${server}/api/tasks`)).json());
/** @template T @param {string} what @param {() => Promise<T>} check @param {number} [seconds] */
async function until(what, check, seconds = 60) {
  for (const end = Date.now() + seconds * 1000; ;) {
    const got = await check().catch(() => null);
    if (got) return got;
    if (Date.now() > end) throw new Error(`Waited too long for ${what}`);
    await sleep(500);
  }
}
/** What this computer's screen shows, to look at when it goes wrong. @param {string} name */
function look(name) {
  const file = join(out, `${name}.png`);
  try {
    if (process.platform === "darwin") execFileSync("screencapture", ["-x", file]);
    else if (process.platform === "win32") execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(import.meta.dirname, "drive.ps1"), "-Look", file], { stdio: "inherit" });
    else execFileSync("import", ["-window", "root", file]);
  } catch (e) {
    console.warn(`No picture of ${name}:`, /** @type {Error} */ (e).message);
  }
}
/** Press the button with this name in the app. @param {string} name @param {[number, number]} at Where it is on Linux, which has no window manager here */
function press(name, at) {
  if (process.platform === "darwin") execFileSync(join(root, "desktop/dist/drive"), [name], { stdio: "inherit" });
  else if (process.platform === "win32") execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(import.meta.dirname, "drive.ps1"), "-Press", name], { stdio: "inherit" });
  else execFileSync("xdotool", ["mousemove", String(at[0]), String(at[1]), "sleep", "0.2", "click", "1"]);
}

try {
  await until("the server", list);
  const terminal = /** @param {string[]} args */ (...args) => {
    const [file, first] = kind === "terminal" ? [program, rest] : [process.execPath, [join(root, "desktop/cli/getitdone.js")]];
    return execFileSync(file, [...first, ...args], { env, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  };
  console.log(terminal("connect", server));
  console.log(terminal("add", "Send the report", "--proof", "photo"));
  if (kind === "terminal") {
    console.log(terminal("proof", "report", "--screen", "--no-wait"));
  } else {
    const support = { darwin: join(homedir(), "Library/Application Support/GetItDone"), win32: join(process.env.LOCALAPPDATA ?? "", "GetItDone") }[/** @type {string} */ (process.platform)] ?? process.env.GETITDONE_FOLDER ?? join(homedir(), ".local/share/getitdone");
    mkdirSync(support, { recursive: true });
    writeFileSync(join(support, "app.json"), JSON.stringify({ server: JSON.stringify(server), state: JSON.stringify(await list()) }));
    running.push(spawn(program, rest, { stdio: "inherit", detached: process.platform === "linux" }));
    await sleep(20_000);
    look("1-list");
    press("Take photo", [96, 288]);
    await sleep(3000);
    look("2-proof");
    press("Capture the screen", [360, 211]);
    await sleep(6000);
    look("3-captured");
    press("Use screenshot", [625, 819]);
  }
  const photo = await until("the proof", async () => (await list()).open[0]?.after ?? null);
  console.log(photo);
  if (photo.source !== "screenshot") throw new Error(`The server got it as "${photo.source}"`);
  const picture = Buffer.from(await (await fetch(`${server}/api/photos/${photo.id}`)).arrayBuffer());
  writeFileSync(join(out, `${kind}-proof.jpg`), picture);
  console.log(`Works: the server has a screenshot of ${picture.length} bytes.`);
} catch (e) {
  look("failed");
  console.error(e);
  process.exitCode = 1;
} finally {
  // On Linux, what it started too: Flatpak and D-Bus sit in between
  for (const p of running) p.spawnargs[0] === program && process.platform === "linux" ? process.kill(-Number(p.pid)) : p.kill();
}
setTimeout(() => process.exit(), 2000).unref();
