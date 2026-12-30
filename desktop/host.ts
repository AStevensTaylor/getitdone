// The native code's other half: what's known from the start, and the files the app keeps.

import Native from "./NativeHost";
import { fromBase64, toBase64, utf8 } from "./bytes";

export interface Info {
  version: string;
  /** Where the app keeps its files, without a slash at the end. */
  folder: string;
  timeZone: string;
  /** 8 KB from the system's random numbers, in base64. */
  random: string;
  /** The ways to capture the screen here. "screen": all of it. "pick": the person picks a window or a part. */
  captures: Array<"screen" | "pick">;
  /** null: this build can't do that. */
  startsAtLogin: boolean | null;
  /** How updates come. "install": by themselves. "open": from the web page. "none": the system brings them. */
  updates: "install" | "open" | "none";
  /** This system's file among those of a release. */
  asset: string;
}
export interface Picture { width: number; height: number; name: string; type: string }

export let info: Info;
export { Native };

let kept: Record<string, string> = {};
const file = () => `${info.folder}/app.json`;

/** Before anything else of the app loads, as much of it reads what's kept straight away. */
export async function start(): Promise<void> {
  info = JSON.parse(await Native.start()) as Info;
  const text = await Native.read(file());
  if (text !== null) kept = JSON.parse(utf8.decode(fromBase64(text))) as Record<string, string>;
}

let writing: Promise<void> | null = null, again = false;
/** Keep it on disk, one write after the other. What changes meanwhile goes with the next. */
function save() {
  if (writing) return void (again = true);
  writing = Native.write(file(), toBase64(utf8.encode(JSON.stringify(kept))))
    .catch((e: unknown) => console.error("Saving:", e))
    .finally(() => {
      writing = null;
      if (again) {
        again = false;
        save();
      }
    });
}
export const store = {
  get: (key: string): string | null => kept[key] ?? null,
  set(key: string, value: string) {
    if (kept[key] === value) return;
    kept[key] = value;
    save();
  },
  remove(key: string) {
    if (!(key in kept)) return;
    delete kept[key];
    save();
  },
};

const path = (uri: string) => decodeURIComponent(uri.replace(/^file:\/\/(?=\/[A-Za-z]:)\/|^file:\/\//, ""));
/** Windows' own paths work with these slashes too. */
export const uriOf = (p: string) => `file://${/^[A-Za-z]:/.test(p) ? "/" : ""}${p.replaceAll("\\", "/").split("/").map((x) => (/^[A-Za-z]:$/.test(x) ? x : encodeURIComponent(x))).join("/")}`;
export const files = {
  read: async (uri: string): Promise<string> => {
    const text = await Native.read(path(uri));
    if (text === null) throw new Error("The file is gone.");
    return text;
  },
  write: (uri: string, base64: string) => Native.write(path(uri), base64),
  remove: (uri: string) => Native.remove(path(uri)),
};

/** Pictures that were just taken, until they're sent or not wanted. Listed, as one may be left over when the app closes. */
export const shots = {
  list: () => JSON.parse(store.get("shots") ?? "[]") as Array<{ uri: string; at: number }>,
  add(name: string): string {
    const path = `${info.folder}/shots/${name}.jpg`;
    store.set("shots", JSON.stringify([...shots.list(), { uri: uriOf(path), at: Date.now() }]));
    return path;
  },
  remove(...uris: string[]) {
    if (!uris.length) return;
    store.set("shots", JSON.stringify(shots.list().filter((s) => !uris.includes(s.uri))));
    for (const uri of uris) void files.remove(uri).catch((e: unknown) => console.warn("Deleting:", e));
  },
  /** Those that nothing can need any more. */
  sweep: (before: number) => shots.remove(...shots.list().filter((s) => s.at < before).map((s) => s.uri)),
};

let pool: Uint8Array | null = null, used = 0;
/** Random bytes at once, where asking the system takes a moment. */
export function randomBytes(n: number): Uint8Array {
  pool ??= fromBase64(info.random);
  if (used + n > pool.length) throw new Error("Out of random numbers. Restart the app.");
  used += n;
  if (used > pool.length / 2) void refill();
  return pool.slice(used - n, used);
}
let filling = false;
async function refill() {
  if (filling) return;
  filling = true;
  try {
    pool = fromBase64((JSON.parse(await Native.start()) as Info).random);
    used = 0;
  } finally {
    filling = false;
  }
}
