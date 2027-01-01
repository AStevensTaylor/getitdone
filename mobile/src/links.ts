// Web addresses in what people write, such as a task's notes. The same as public/links.js, which says more, and a test
// compares the two.

const ADDRESS = /(?<![\w@./-])(?:https?:\/\/|www\.)[^\s<>"]+/gi;
const AFTER = /[.,;:!?'*_…’”»]$/;
const PAIRS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
const count = (text: string, c: string) => text.split(c).length - 1;

export function split(text: string): Array<{ text: string; url?: string }> {
  const parts: Array<{ text: string; url?: string }> = [];
  let from = 0;
  for (const match of text.matchAll(ADDRESS)) {
    let address = match[0];
    for (;;) {
      const last = address.slice(-1), opens = PAIRS[last];
      if (!AFTER.test(address) && !(opens && count(address, last) > count(address, opens))) break;
      address = address.slice(0, -1);
    }
    if (!/^(?:https?:\/\/[^\s/?#:]|www\.[^\s./?#:]+\.[^\s./?#:])/i.test(address)) continue;
    if (match.index > from) parts.push({ text: text.slice(from, match.index) });
    parts.push({ text: address, url: /^www\./i.test(address) ? `https://${address}` : address });
    from = match.index + address.length;
  }
  if (from < text.length) parts.push({ text: text.slice(from) });
  return parts;
}
