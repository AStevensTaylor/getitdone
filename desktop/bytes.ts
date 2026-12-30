// Base64 and UTF-8. Not every system's Hermes has its own.

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const VALUES = new Uint8Array(128);
for (let i = 0; i < 64; i++) VALUES[LETTERS.charCodeAt(i)] = i;
const CODES = Uint8Array.from(LETTERS, (c) => c.charCodeAt(0));
const EQUALS = 61;

const text = (codes: Uint8Array) => {
  const parts: string[] = [];
  // Too many arguments at once don't fit on the stack
  for (let i = 0; i < codes.length; i += 8192) parts.push(String.fromCharCode(...codes.subarray(i, i + 8192)));
  return parts.join("");
};

export function toBase64(bytes: Uint8Array): string {
  const out = new Uint8Array(Math.ceil(bytes.length / 3) * 4);
  for (let i = 0, o = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out[o++] = CODES[n >> 18]!;
    out[o++] = CODES[(n >> 12) & 63]!;
    out[o++] = i + 1 < bytes.length ? CODES[(n >> 6) & 63]! : EQUALS;
    out[o++] = i + 2 < bytes.length ? CODES[n & 63]! : EQUALS;
  }
  return text(out);
}
export const toBase64Url = (bytes: Uint8Array) => toBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

export function fromBase64(base64: string): Uint8Array {
  const clean = base64.replace(/[^A-Za-z0-9+/]/g, "");
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  for (let i = 0, o = 0; i < clean.length; i += 4) {
    const v = (j: number) => (i + j < clean.length ? VALUES[clean.charCodeAt(i + j)]! : 0);
    const n = (v(0) << 18) | (v(1) << 12) | (v(2) << 6) | v(3);
    if (o < out.length) out[o++] = n >> 16;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

export const utf8 = {
  // encodeURIComponent knows UTF-8, and refuses half an emoji, which becomes the usual mark for that
  encode(s: string): Uint8Array {
    const escaped = encodeURIComponent(s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\uFFFD"));
    const out = new Uint8Array(escaped.length);
    let o = 0;
    for (let i = 0; i < escaped.length; i++) {
      if (escaped[i] === "%") {
        out[o++] = parseInt(escaped.slice(i + 1, i + 3), 16);
        i += 2;
      } else out[o++] = escaped.charCodeAt(i);
    }
    return out.slice(0, o);
  },
  decode(bytes: Uint8Array): string {
    const plain = bytes.every((b) => b < 128);
    if (plain) return text(bytes);
    const parts: string[] = [];
    for (const b of bytes) parts.push(b === 37 || b > 127 ? `%${b.toString(16).padStart(2, "0")}` : String.fromCharCode(b));
    return decodeURIComponent(parts.join(""));
  },
};
