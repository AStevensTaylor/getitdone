import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { split } from "../public/links.js";

/** Each text with the addresses in it. */
const TEXTS: Array<[string, string[]]> = [
  ["Nothing here, not even at 10:30 or in main.ts", []],
  ["", []],
  ["https://example.com", ["https://example.com"]],
  ["Read https://example.com/a?b=c&d=%20#e, then http://example.org.", ["https://example.com/a?b=c&d=%20#e", "http://example.org"]],
  ["First\nhttp://192.0.2.1:8080/x/\nlast", ["http://192.0.2.1:8080/x/"]],
  ["(see https://example.com/a_(b))", ["https://example.com/a_(b)"]],
  ["[this](https://example.com/a)!", ["https://example.com/a"]],
  ["\"https://example.com\" and <https://example.org>", ["https://example.com", "https://example.org"]],
  ["Try www.example.com/a.", ["https://www.example.com/a"]],
  ["HTTPS://EXAMPLE.COM", ["HTTPS://EXAMPLE.COM"]],
  ["https:// and https://... and www. and www.a", []],
  ["javascript:alert(1) file:///etc/hosts alice@www.example.com", []],
  ["https://example.com/?to=https://example.org", ["https://example.com/?to=https://example.org"]],
];

test("finds web addresses without the punctuation around them, and loses no text", () => {
  for (const [text, urls] of TEXTS) {
    assert.deepEqual(split(text).flatMap((p) => p.url ?? []), urls, text);
    assert.equal(split(text).map((p) => p.text).join(""), text);
  }
});
test("the Android app finds the same ones", { skip: !existsSync(join(import.meta.dirname, "../mobile")) }, async () => {
  const mobile = await import(join(import.meta.dirname, "../mobile/src/links.ts"));
  for (const [text] of TEXTS) assert.deepEqual(mobile.split(text), split(text));
});
