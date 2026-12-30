// Gathers what one desktop build is made of, in its folder app/: the Android app's screens from mobile/src, the desktop's
// own versions of some of them from overlay/, and what stands in for Expo's packages.
// Usage: node desktop/prepare.js linux|macos|windows

import { cpSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, parse } from "node:path";

const here = import.meta.dirname, target = process.argv[2] ?? "";
if (!["linux", "macos", "windows"].includes(target)) throw new Error("Which one? linux, macos or windows");
const app = join(here, target, "app");
rmSync(app, { recursive: true, force: true });
cpSync(join(here, "../mobile/src"), join(app, "src"), { recursive: true });
for (const file of readdirSync(join(here, "overlay/src"))) {
  // The desktop's may have another extension
  for (const old of readdirSync(join(app, "src"))) if (parse(old).name === parse(file).name) rmSync(join(app, "src", old));
}
cpSync(join(here, "overlay"), app, { recursive: true });
for (const name of ["shims", "NativeHost.ts", "host.ts", "bytes.ts", "dates.ts", "main.tsx", "metro.js"]) cpSync(join(here, name), join(app, name), { recursive: true });
if (target === "linux") {
  // A Flatpak is built from this folder alone
  cpSync(join(here, "NativeHost.ts"), join(here, "linux/packages/host/src/NativeHost.ts"));
  cpSync(join(here, "../assets/icon.svg"), join(app, "icon.svg"));
}

// One version for all of them, from desktop/package.json
const { version } = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
for (const name of ["package.json", ...(target === "linux" ? ["app.json"] : [])]) {
  const file = join(here, target, name), text = readFileSync(file, "utf8"), set = text.replace(/"version": "[^"]*"/, `"version": "${version}"`);
  if (set !== text) writeFileSync(file, set);
}
