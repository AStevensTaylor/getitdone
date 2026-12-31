#!/usr/bin/env node
// @ts-check
// GetItDone in a terminal: see, add and finish tasks, and send photos or a picture of the screen as proof.
// One file, and nothing but Node, so that it runs on any computer.

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { serverAddress } from "../address.js";

const HELP = `GetItDone in your terminal

  getitdone connect <address>        Use this server, such as https://todo.example.ts.net
  getitdone list [--json]            What there is to do (or just: getitdone)
  getitdone show <task>              Everything about one task
  getitdone plan "<your words>"      Turn words into a task, and add it once you agree
  getitdone add "<title>"            Add a task as it is
      --due <when>  --repeat daily|weekdays|weekly|fortnightly|monthly
      --start <when>                 It can't be done before this. Needs --due
      --notes <text>  --proof photo|before_after  --standard <what the photo must show>
  getitdone done <task>              Finish a task that needs no proof
  getitdone tick <task> <step>       Tick a step, by its number (--undo to untick)
  getitdone proof <task> [photo]     Send a photo as proof, or a picture of the screen:
      --screen                       Capture the whole screen (on a Mac, the main one)
      --select                       Pick a part of the screen, or a window where the system offers that
      --before                       It's the before photo (chosen by itself if that's missing or didn't pass)
      --step <number>                It's for this step
      --no-wait                      Don't wait for the check
  getitdone snooze <task> <when>     Put it off
  getitdone skip <task>              Skip this run of a repeating task

<task> is the short code that "list" shows, or a part of the title that only one task has.
<when> is 18:30, "tomorrow 9:00", 2h, 3d, or a date like 2026-03-02T18:30.

GETITDONE_URL sets the server, and GETITDONE_TOKEN an access token, for a script or an agent.
Without a token, Tailscale tells the server who you are.
`;

/** Something the person can put right. Shown without the details of where it happened. */
class Problem extends Error {}

const configDir = process.env.GETITDONE_CONFIG || join(process.platform === "win32" ? process.env.APPDATA || homedir() : process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "getitdone-cli");
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
// What Node says when it can't tell
const timeZone = !zone || zone === "Etc/Unknown" ? "UTC" : zone;

function saved(/** @type {string} */ name) {
  try {
    return readFileSync(join(configDir, name), "utf8").trim();
  } catch {
    return "";
  }
}
function save(/** @type {string} */ name, /** @type {string} */ value) {
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(configDir, name), value, { mode: 0o600 });
}

// ---- The server ----

function server() {
  const typed = process.env.GETITDONE_URL || saved("server");
  if (!typed) throw new Problem("Which server? Run: getitdone connect https://todo.example.ts.net");
  return asProblem(() => serverAddress(typed));
}
/** @template T @param {() => T} work */
function asProblem(work) {
  try {
    return work();
  } catch (e) {
    throw new Problem(/** @type {Error} */ (e).message);
  }
}

/**
 * @param {string} method
 * @param {string} path
 * @param {unknown} [body] A photo, or anything else as JSON
 * @param {Record<string, string>} [headers]
 */
async function api(method, path, body, headers = {}) {
  const token = process.env.GETITDONE_TOKEN;
  const isPhoto = body instanceof Uint8Array;
  const address = server();
  let res;
  try {
    res = await fetch(`${address}/api/${path}`, {
      method,
      // It carries who you are, so it goes nowhere else
      redirect: "error",
      signal: AbortSignal.timeout(isPhoto || path === "plan" ? 180_000 : 30_000),
      headers: {
        "x-getitdone": "1", "x-time-zone": timeZone, ...(method === "GET" ? {} : { "x-op": randomUUID() }),
        ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body && !isPhoto ? { "content-type": "application/json" } : {}), ...headers,
      },
      ...(body ? { body: isPhoto ? /** @type {any} */ (body) : JSON.stringify(body) } : {}),
    });
  } catch {
    throw new Problem(`${address} can't be reached. Is this computer on your tailnet?`);
  }
  const data = /** @type {any} */ (await res.json().catch(() => null));
  if (!data) throw new Problem(`${address} answers, but not as GetItDone.`);
  if (!res.ok) throw new Problem(data.error ?? `The server says ${res.status}.`);
  return data;
}

// ---- Tasks ----

/** Text from others can't be allowed to move the cursor about or change colours. */
const plain = (/** @type {string} */ s) => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
const print = (/** @type {string} */ s = "") => console.log(plain(s));
const when = (/** @type {string} */ iso) => {
  const d = new Date(iso);
  const days = Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86_400_000);
  const day = days === 0 ? "today" : days === 1 ? "tomorrow" : days === -1 ? "yesterday" : d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  return `${day} ${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
};
const later = (/** @type {any} */ t) => t.opensAt && Date.parse(t.opensAt) > Date.now();
const isPhotoProof = (/** @type {any} */ t) => t.proof === "photo" || t.proof === "before_after";
const NEEDS = { none: "", photo: "photo", before_after: "before and after photos", place: "check-in", tag: "NFC tag", health: "health goal", timer: "timer" };

/** The start of each id, as long as it takes to tell them apart. */
function codes(/** @type {any[]} */ tasks) {
  let length = 4;
  while (new Set(tasks.map((t) => t.id.slice(0, length))).size < tasks.length) length++;
  return (/** @type {any} */ t) => t.id.slice(0, length);
}

function find(/** @type {any[]} */ tasks, /** @type {string | undefined} */ words) {
  if (!words) throw new Problem("Which task? Give its code from: getitdone list");
  const low = words.toLowerCase();
  const byCode = /^[0-9a-f-]{4,}$/.test(low) ? tasks.filter((t) => t.id.startsWith(low)) : [];
  const exact = tasks.filter((t) => t.title.toLowerCase() === low);
  const found = byCode.length ? byCode : exact.length ? exact : tasks.filter((t) => t.title.toLowerCase().includes(low));
  if (found.length === 1) return found[0];
  const code = codes(tasks);
  throw new Problem(found.length ? `More than one task fits:\n${found.map((t) => `  ${code(t)}  ${t.title}`).join("\n")}` : `No open task fits "${words}".`);
}

function showList(/** @type {any} */ data) {
  const code = codes(data.open);
  const line = (/** @type {any} */ t) => {
    const steps = t.steps.length ? `${t.steps.filter((/** @type {any} */ s) => s.done).length}/${t.steps.length} steps` : "";
    const waiting = t.after && !t.after.check ? "photo being checked" : "";
    const late = t.due && Date.parse(t.due) < Date.now() ? "overdue" : "";
    const time = later(t) ? `from ${when(t.opensAt)}` : t.due ? `due ${when(t.due)}` : "";
    return print(`  ${code(t)}  ${t.title}${[time, late, NEEDS[t.proof], steps, waiting, t.locked ? "locked" : ""].filter(Boolean).map((x) => `  · ${x}`).join("")}`);
  };
  const now = data.open.filter((/** @type {any} */ t) => !later(t)), next = data.open.filter(later);
  if (now.length) print("To do"), now.forEach(line);
  else print("Nothing to do now.");
  if (next.length) print("\nComing up"), next.forEach(line);
  if (data.problem) print(`\nPhotos aren't being checked: ${data.problem}`);
}

const photoLine = (/** @type {any} */ p) => (p ? (p.check ? `${p.check.verdict === "pass" ? "passed" : "failed"}. ${p.check.reason}` : "being checked") : "none yet");

function showTask(/** @type {any} */ t) {
  print(t.title);
  if (t.notes) print(t.notes);
  print();
  if (t.due) print(`Due: ${when(t.due)}${t.repeat ? `, ${t.repeat}` : ""}`);
  if (later(t)) print(`Can be done from: ${when(t.opensAt)}`);
  // A plan only has what it's worked out from
  else if (t.startTime && !("opensAt" in t)) print(`Can be done from: ${t.startTime}${t.startDays ? `, ${t.startDays} ${t.startDays === 1 ? "day" : "days"} before` : ""}`);
  if (NEEDS[t.proof]) print(`Needs: ${NEEDS[t.proof]}`);
  if (t.standard) print(`The photo must show: ${t.standard}`);
  if (t.cameraOnly) print("Only takes photos taken in the app, so not from here.");
  if (t.proof === "before_after") print(`Before: ${photoLine(t.before)}`);
  if (isPhotoProof(t)) print(`${t.proof === "photo" ? "Photo" : "After"}: ${photoLine(t.after)}`);
  if (t.locked) print(`Locked: it can only be done${t.due && t.maxSnooze ? ", or put off as far as its limit" : ""}.`);
  t.steps.forEach((/** @type {any} */ s, /** @type {number} */ i) => print(`  ${i + 1}. [${s.done ? "x" : " "}] ${s.title}${s.needsPhoto ? ` (photo${"photo" in s ? `: ${photoLine(s.photo)}` : ""})` : ""}`));
}

/** "2h", "18:30", "tomorrow 9:00" or a date, as a time. A time of day that's over means tomorrow. */
function time(/** @type {string | undefined} */ words, now = new Date()) {
  const text = words?.trim().toLowerCase() ?? "";
  const ahead = /^(\d{1,4}) ?(m|min|h|d|w)$/.exec(text);
  if (ahead) {
    const [, n, unit] = ahead, d = new Date(now);
    // By the calendar, so that it's the same time of day when the clocks change
    if (unit === "d" || unit === "w") d.setDate(d.getDate() + Number(n) * (unit === "w" ? 7 : 1));
    else d.setTime(d.getTime() + Number(n) * (unit === "h" ? 3_600_000 : 60_000));
    return d;
  }
  const clock = /^(?:(today|tomorrow) )?(\d{1,2}):(\d{2})$/.exec(text);
  if (clock && Number(clock[2]) < 24 && Number(clock[3]) < 60) {
    const d = new Date(now);
    d.setHours(Number(clock[2]), Number(clock[3]), 0, 0);
    if (clock[1] === "tomorrow" || (!clock[1] && d <= now)) d.setDate(d.getDate() + 1);
    return d;
  }
  const date = /^\d{4}-\d{2}-\d{2}[t ]\d{1,2}:\d{2}/.test(text) ? new Date(/** @type {string} */ (words).trim()) : null;
  if (!date || Number.isNaN(date.getTime())) throw new Problem(`When is "${words ?? ""}"? Try 18:30, "tomorrow 9:00", 2h, 3d or 2026-03-02T18:30.`);
  return date;
}

function stepOf(/** @type {any} */ task, /** @type {string | undefined} */ number) {
  const step = /^\d+$/.test(number ?? "") ? task.steps[Number(number) - 1] : undefined;
  if (!step) throw new Problem(task.steps.length ? `Which step? It has 1 to ${task.steps.length}. See: getitdone show ${task.id.slice(0, 8)}` : "That task has no steps.");
  return step;
}

// ---- Photos ----

const has = (/** @type {string} */ command) => (process.env.PATH ?? "").split(":").some((dir) => {
  try {
    return dir && statSync(join(dir, command)).isFile();
  } catch {
    // Not there, or not for us to see
    return false;
  }
});

/** For Windows, which has no command for it. Aware of scaling, or it would get only a part of a scaled screen. */
const WINDOWS = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -Name Dpi -Namespace GetItDone -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();'
[void][GetItDone.Dpi]::SetProcessDPIAware()
$b = [System.Windows.Forms.SystemInformation]::VirtualScreen
$i = New-Object System.Drawing.Bitmap $b.Width, $b.Height
[System.Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
$i.Save($env:GETITDONE_SHOT, [System.Drawing.Imaging.ImageFormat]::Png)
`;

/**
 * The commands that can capture the screen here, best first.
 * @param {boolean} select Let the person pick a part
 * @param {string} file
 * @returns {string[][]}
 */
function captures(select, file) {
  if (process.platform === "darwin") return [["screencapture", ...(select ? ["-i"] : ["-x"]), file]];
  if (process.platform === "win32") {
    if (select) throw new Problem("Picking a part of the screen isn't possible from the terminal on Windows. Use --screen, or press Win+Shift+S, save it and send the file.");
    return [["powershell.exe", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(WINDOWS, "utf16le").toString("base64")]];
  }
  const { WAYLAND_DISPLAY, DISPLAY } = process.env;
  if (!WAYLAND_DISPLAY && !DISPLAY) throw new Problem("There's no screen here to capture: this terminal isn't on a desktop. Send a file instead.");
  // Tools for X11 see only a part of a Wayland desktop, or nothing
  const all = WAYLAND_DISPLAY
    ? select
      ? [["sh", "-c", 'area=$(slurp) && exec grim -g "$area" "$1"', "sh", file], ["spectacle", "-b", "-n", "-r", "-o", file], ["gnome-screenshot", "-a", "-f", file]]
      : [["spectacle", "-b", "-n", "-f", "-o", file], ["gnome-screenshot", "-f", file], ["grim", file]]
    : select
      ? [["maim", "-s", file], ["scrot", "-s", file], ["spectacle", "-b", "-n", "-r", "-o", file], ["gnome-screenshot", "-a", "-f", file], ["import", file]]
      : [["maim", file], ["scrot", file], ["spectacle", "-b", "-n", "-f", "-o", file], ["gnome-screenshot", "-f", file], ["import", "-window", "root", file]];
  const found = all.filter(([command]) => (command === "sh" ? has("slurp") && has("grim") : has(/** @type {string} */ (command))));
  if (!found.length) throw new Problem(`Capturing the screen needs one of these to be installed: ${WAYLAND_DISPLAY ? `spectacle (KDE), gnome-screenshot (GNOME) or grim${select ? " with slurp" : ""} (Sway, Hyprland, niri and others)` : "maim, scrot, spectacle, gnome-screenshot or ImageMagick"}. The desktop app needs none of them.`);
  return found;
}

function captureScreen(/** @type {boolean} */ select) {
  const dir = mkdtempSync(join(tmpdir(), "getitdone-"));
  const file = join(dir, "screenshot.png");
  try {
    let why = "";
    for (const [command, ...args] of captures(select, file)) {
      const began = Date.now();
      const { error, status, stderr } = spawnSync(/** @type {string} */ (command), args, { env: { ...process.env, GETITDONE_SHOT: file }, stdio: ["ignore", "ignore", "pipe"], timeout: 120_000, windowsHide: true });
      if (statSync(file, { throwIfNoEntry: false })?.size) return readFileSync(file);
      // They closed it, and another would only ask again. One that doesn't work here fails at once
      if (select && !error && Date.now() - began > 500) break;
      why ||= error?.message ?? (String(stderr ?? "").trim().split("\n")[0] || (status ? `${command} failed` : ""));
    }
    throw new Problem(select ? "Nothing was picked." : `The screen couldn't be captured${why ? `: ${why}` : ""}.${process.platform === "darwin" ? " Allow your terminal under Screen Recording in System Settings." : ""}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Sign a photo with where it came from, when, and what it's for, as the other apps do. server/signature.ts checks it. */
function signed(/** @type {Uint8Array} */ photo, /** @type {string} */ source, /** @type {string} */ path) {
  let pem = saved("key.pem");
  if (!pem) {
    pem = String(generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }));
    save("key.pem", pem);
  }
  const key = createPrivateKey(pem);
  const { x, y } = createPublicKey(key).export({ format: "jwk" });
  const at = String(Date.now());
  const message = ["getitdone-photo-v1", source, at, path, createHash("sha256").update(photo).digest("hex")].join("\n");
  return {
    "x-at": at, "x-source": source,
    "x-device": Buffer.concat([Buffer.from([4]), Buffer.from(String(x), "base64url"), Buffer.from(String(y), "base64url")]).toString("base64url"),
    "x-signature": sign("sha256", Buffer.from(message), { key, dsaEncoding: "ieee-p1363" }).toString("base64url"),
  };
}

/** @param {string} words @param {string | undefined} file @param {any} options */
async function prove(words, file, { screen, select, before, step: number, "no-wait": leave }) {
  const capture = screen || select;
  if (capture ? file : !file) throw new Problem(file ? "Send either a file or the screen, not both." : "Which photo? Give a file, or --screen to capture the screen.");
  const task = find((await api("GET", "tasks")).open, words);
  const step = number === undefined ? null : stepOf(task, number);
  if (step ? !step.needsPhoto : !isPhotoProof(task)) throw new Problem(step ? "That step doesn't need a photo." : `That task doesn't need a photo.${task.steps.some((/** @type {any} */ s) => s.needsPhoto && !s.done) ? " Its steps do: add --step <number>." : ""}`);
  if (task.cameraOnly) throw new Problem("This task only takes photos taken in the app.");
  const kind = before || (!step && task.proof === "before_after" && !task.after && (!task.before || task.before.check?.verdict === "fail")) ? "before" : "after";
  let photo;
  if (capture) photo = captureScreen(select);
  else {
    try {
      photo = readFileSync(/** @type {string} */ (file));
    } catch {
      throw new Problem(`${file} can't be read.`);
    }
  }
  if (photo.length > 12 * 1024 * 1024) throw new Problem(`That picture is over 12 MB.${!screen ? "" : process.platform === "win32" ? " Press Win+Shift+S to save a part of the screen, and send that file." : " Try --select."}`);
  const path = `tasks/${task.id}/${step ? `steps/${step.id}/photo` : `photos/${kind}`}`;
  const source = capture || /screen.?shot|screen.?capture/i.test(basename(/** @type {string} */ (file))) ? "screenshot" : "existing";
  const what = `${step ? "Photo for the step" : kind === "before" ? "Before photo" : "Finished photo"} sent${source === "screenshot" ? ", as a screenshot" : ""}.`;
  const at = signed(photo, source, path);
  let data = await api("POST", path, photo, at);
  print(what);
  if (leave) return;
  for (const until = Date.now() + 180_000; ; data = await api("GET", "tasks")) {
    const now = [...data.open, ...data.closed].find((t) => t.id === task.id);
    const sent = step ? now?.steps.find((/** @type {any} */ s) => s.id === step.id)?.photo : now?.[kind];
    if (sent?.check) {
      print(`${sent.check.verdict === "pass" ? "Passed." : "Not yet."} ${sent.check.reason}`);
      sent.check.missing.forEach((/** @type {string} */ m) => print(`  - ${m}`));
      if (now.status === "done") print(`"${now.title}" is done.`);
      if (sent.check.verdict !== "pass") process.exitCode = 1;
      return;
    }
    if (data.problem || Date.now() > until) return print(`${data.problem ? `It can't be checked now: ${data.problem}` : "It's still being checked."} It will be, without you having to wait. See: getitdone list`);
    await new Promise((done) => setTimeout(done, 1500));
  }
}

// ---- Commands ----

async function yes(/** @type {string} */ question) {
  if (!process.stdin.isTTY) throw new Problem("Add --yes to agree without being asked.");
  const ask = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await ask.question(`${question} [y/N] `);
  ask.close();
  return /^y(es)?$/i.test(answer.trim());
}

/** Filled in when the one file is made (see package.json). */
const version = process.env.GETITDONE_VERSION;

/** A start as the server keeps it: a time of day, and how many days before the day it's due. */
function startOf(/** @type {Date} */ start, /** @type {Date} */ due) {
  if (start >= due) throw new Problem("--start has to be before --due.");
  const day = (/** @type {Date} */ d) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  return { startTime: [start.getHours(), start.getMinutes()].map((n) => String(n).padStart(2, "0")).join(":"), startDays: Math.round((day(due) - day(start)) / 86_400_000) };
}

async function main() {
  const { values: o, positionals: [command = "list", ...args] } = asProblem(() =>
    parseArgs({
      allowPositionals: true,
      options: {
        help: { type: "boolean", short: "h" }, version: { type: "boolean" }, json: { type: "boolean" }, yes: { type: "boolean", short: "y" }, undo: { type: "boolean" },
        due: { type: "string" }, start: { type: "string" }, repeat: { type: "string" }, notes: { type: "string" }, proof: { type: "string" }, standard: { type: "string" },
        screen: { type: "boolean" }, select: { type: "boolean" }, before: { type: "boolean" }, step: { type: "string" }, "no-wait": { type: "boolean" },
      },
    }));
  if (o.version) return print(version ?? "not built");
  if (o.help || command === "help") return void process.stdout.write(HELP);
  const [first, second] = args;
  const open = async () => find((await api("GET", "tasks")).open, first);
  switch (command) {
    case "connect": {
      if (!first) throw new Problem("Which address? It looks like https://todo.example.ts.net.");
      const address = asProblem(() => serverAddress(first));
      process.env.GETITDONE_URL = address;
      const { me, people } = await api("GET", "tasks");
      save("server", address);
      return print(`Connected as ${people.find((/** @type {any} */ p) => p.id === me)?.name ?? "you"}.`);
    }
    case "list": {
      const data = await api("GET", "tasks");
      return o.json ? console.log(JSON.stringify(data, null, 2)) : showList(data);
    }
    case "show": {
      const task = await open();
      return o.json ? console.log(JSON.stringify(task, null, 2)) : showTask(task);
    }
    case "add": {
      if (!first) throw new Problem("What needs doing?");
      if (o.repeat && !o.due) throw new Problem("A repeating task needs --due.");
      if (o.start && !o.due) throw new Problem("--start needs --due.");
      const due = o.due ? time(o.due) : null;
      const id = randomUUID();
      await api("POST", "tasks", { id, title: args.join(" "), timeZone, due: due?.toISOString() ?? null, ...(due && o.start ? startOf(time(o.start), due) : {}), ...(o.repeat ? { repeat: o.repeat } : {}), ...(o.notes ? { notes: o.notes } : {}), ...(o.proof ? { proof: o.proof } : {}), ...(o.standard ? { standard: o.standard } : {}) });
      return print(`Added as ${id.slice(0, 4)}.`);
    }
    case "plan": {
      if (!first) throw new Problem("Say what needs doing, in your own words.");
      print("Thinking…");
      const plan = await api("POST", "plan", { description: args.join(" "), timeZone });
      print();
      showTask({ ...plan, steps: plan.steps ?? [] });
      print();
      if (!o.yes && !(await yes("Add this task?"))) return print("Not added.");
      const id = randomUUID();
      await api("POST", "tasks", { ...plan, id, timeZone });
      return print(`Added as ${id.slice(0, 4)}.`);
    }
    case "done": {
      const task = await open();
      if (isPhotoProof(task)) throw new Problem(`This one needs a photo: getitdone proof ${task.id.slice(0, 8)} <photo>, or --screen.`);
      await api("POST", `tasks/${task.id}/done`);
      return print(`"${task.title}" is done.`);
    }
    case "tick": {
      const task = await open();
      const step = stepOf(task, second);
      if (step.needsPhoto) throw new Problem(`That step needs a photo: getitdone proof ${task.id.slice(0, 8)} --step ${second} <photo>, or --screen.`);
      await api("POST", `tasks/${task.id}/steps/${step.id}`, { done: !o.undo });
      return print(`${o.undo ? "Unticked" : "Ticked"}: ${step.title}`);
    }
    case "proof":
      return prove(/** @type {string} */ (first), second, o);
    case "snooze": {
      const until = time(args.slice(1).join(" "));
      const task = await open();
      await api("POST", `tasks/${task.id}/snooze`, { until: until.toISOString() });
      return print(`"${task.title}" is put off until ${when(until.toISOString())}.`);
    }
    case "skip": {
      const task = await open();
      await api("POST", `tasks/${task.id}/skip`);
      return print(`"${task.title}" is skipped this time.`);
    }
    default:
      throw new Problem(`There's no "${command}". See: getitdone --help`);
  }
}

main().catch((e) => {
  console.error(e instanceof Problem ? plain(e.message) : e);
  process.exitCode = 1;
});
