// The project's releases on GitHub, where every app looks for a new version of itself. To have yours come from a copy of
// the project, change this.

export const RELEASES = "https://github.com/AStevensTaylor/getitdone/releases/latest";
const LATEST = RELEASES.replace("https://github.com/", "https://api.github.com/repos/");

export interface Release { version: string; url: string; sha256: string }

const newer = (a: string, b: string) => {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number)) as [number[], number[]];
  const i = x.findIndex((n, k) => n !== (y[k] ?? 0));
  return i >= 0 && x[i]! > (y[i] ?? 0);
};

/** The latest release, if it's newer than this version and has this file. */
export async function newerRelease(version: string, asset: string): Promise<Release | null> {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 15_000);
  const res = await fetch(LATEST, { headers: { accept: "application/vnd.github+json" }, signal: stop.signal }).catch(() => null).finally(() => clearTimeout(timer));
  if (!res?.ok) throw new Error("GitHub can't be reached right now. Try again later.");
  const { tag_name, assets } = (await res.json()) as { tag_name: string; assets: Array<{ name: string; browser_download_url: string; digest?: string }> };
  const file = assets.find((a) => a.name === asset), out = tag_name.replace(/^v/, "");
  if (!file || !newer(out, version)) return null;
  return { version: out, url: file.browser_download_url, sha256: /^sha256:([0-9a-f]{64})$/.exec(file.digest ?? "")?.[1] ?? "" };
}
