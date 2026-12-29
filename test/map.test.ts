import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { MapUnavailable, WebMaps } from "../server/map.ts";
import { tempDir } from "./helpers.ts";

async function service(t: TestContext, answer: () => string | number) {
  const asked: Array<{ url: string; agent: string | undefined; referer: string | undefined }> = [];
  const server = createServer((req, res) => {
    asked.push({ url: req.url!, agent: req.headers["user-agent"], referer: req.headers.referer });
    const a = answer();
    if (typeof a === "number") res.writeHead(a).end();
    else res.end(a);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { asked, maps: new WebMaps({ tileUrl: `${base}/{z}/{x}/{y}.png`, searchUrl: `${base}/search`, cacheDir: tempDir(t) }) };
}

test("a map picture is fetched once, and nothing says who asked", async (t) => {
  const { asked, maps } = await service(t, () => "png");
  assert.equal(String(await maps.tile(3, 2, 1)), "png");
  assert.equal(String(await maps.tile(3, 2, 1)), "png");
  assert.deepEqual(asked, [{ url: "/3/2/1.png", agent: "GetItDone/0.1 (self-hosted to-do app)", referer: undefined }]);
});

test("search reads the places found, and says when the service is down", async (t) => {
  let answer: string | number = JSON.stringify([{ display_name: "Big Ben", lat: "51.5", lon: "-0.12" }]);
  const { asked, maps } = await service(t, () => answer);
  assert.deepEqual(await maps.find("big ben & co"), [{ name: "Big Ben", lat: 51.5, lon: -0.12 }]);
  assert.match(asked[0]!.url, /q=big\+ben\+%26\+co/);
  answer = 503;
  await assert.rejects(maps.find("x"), MapUnavailable);
});
