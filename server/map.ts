// Map pictures and address search, fetched here on behalf of the app. The map service sees this server, never the
// person's device or the app's address, and pictures seen before don't need asking for again.

import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

export interface Found {
  name: string;
  lat: number;
  lon: number;
}
export interface Maps {
  tile(z: number, x: number, y: number): Promise<Buffer>;
  find(query: string): Promise<Found[]>;
}
/** The map service can't be reached, or won't answer. */
export class MapUnavailable extends Error {}

const FRESH = 30 * 24 * 3_600_000;
const Results = z.array(z.object({ display_name: z.string(), lat: z.coerce.number(), lon: z.coerce.number() }));

export interface MapOptions {
  /** With {z}, {x} and {y}. */
  tileUrl: string;
  /** A Nominatim search address. */
  searchUrl: string;
  cacheDir: string;
}

export class WebMaps implements Maps {
  #o: MapOptions;
  #lastSearch: Promise<unknown> = Promise.resolve();

  constructor(options: MapOptions) {
    this.#o = options;
  }

  async #get(url: string): Promise<Response> {
    try {
      const res = await fetch(url, { headers: { "user-agent": "GetItDone/0.1 (self-hosted to-do app)" }, signal: AbortSignal.timeout(10_000) });
      if (res.ok) return res;
      console.error(`Map service returned ${res.status}`);
    } catch {
      // The same to the person as an error answer
    }
    throw new MapUnavailable("The map isn't available right now.");
  }

  async tile(z: number, x: number, y: number): Promise<Buffer> {
    const file = join(this.#o.cacheDir, `${z}-${x}-${y}.png`);
    const kept = await stat(file).catch(() => null);
    if (kept && Date.now() - kept.mtimeMs < FRESH) return readFile(file);
    try {
      const res = await this.#get(this.#o.tileUrl.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y)));
      const bytes = Buffer.from(await res.arrayBuffer());
      await mkdir(this.#o.cacheDir, { recursive: true, mode: 0o700 });
      await writeFile(file, bytes, { mode: 0o600 });
      return bytes;
    } catch (e) {
      if (kept) return readFile(file);
      throw e;
    }
  }

  async find(query: string): Promise<Found[]> {
    // OpenStreetMap's search allows one request a second
    const turn = this.#lastSearch;
    this.#lastSearch = turn.then(() => new Promise((done) => setTimeout(done, 1000)));
    await turn;
    const url = new URL(this.#o.searchUrl);
    url.search = new URLSearchParams({ q: query, format: "jsonv2", limit: "5" }).toString();
    const parsed = Results.safeParse(await (await this.#get(url.href)).json().catch(() => null));
    if (!parsed.success) throw new MapUnavailable("The map search sent a reply this app can't read.");
    return parsed.data.map((r) => ({ name: r.display_name, lat: r.lat, lon: r.lon }));
  }
}
