// @ts-check
// Makes the command-line app: dist/getitdone.mjs for anyone with Node, and with --program also one that needs nothing,
// for the kind of computer this runs on.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";

const root = join(import.meta.dirname, "..");
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const dist = join(root, "dist");
mkdirSync(dist, { recursive: true });
const options = { entryPoints: [join(root, "cli/getitdone.js")], bundle: true, platform: /** @type {const} */ ("node"), target: "node22", define: { "process.env.GETITDONE_VERSION": JSON.stringify(version) } };
await build({ ...options, format: "esm", outfile: join(dist, "getitdone.mjs") });

if (process.argv.includes("--program")) {
  const script = join(dist, "program.cjs"), config = join(dist, "program.json");
  await build({ ...options, format: "cjs", outfile: script });
  const system = { darwin: "mac", win32: "win" }[/** @type {string} */ (process.platform)] ?? process.platform;
  const output = join(dist, `getitdone-cli-${version}-${system}-${process.arch}${process.platform === "win32" ? ".exe" : ""}`);
  writeFileSync(config, JSON.stringify({ main: script, output, disableExperimentalSEAWarning: true }));
  execFileSync(process.execPath, ["--build-sea", config], { stdio: "inherit" });
  // Macs with Apple chips only run what's signed, if only by itself
  if (process.platform === "darwin") execFileSync("codesign", ["--force", "--sign", "-", output], { stdio: "inherit" });
  rmSync(script);
  rmSync(config);
}
