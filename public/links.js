// @ts-check
// Web addresses in what people write, such as a task's notes, as links. mobile/src/links.ts finds them the same way.

const ADDRESS = /(?<![\w@./-])(?:https?:\/\/|www\.)[^\s<>"]+/gi;
/** What can't be the end of an address, but of the sentence it's in. */
const AFTER = /[.,;:!?'*_…’”»]$/;
const PAIRS = { ")": "(", "]": "[", "}": "{" };
const count = (/** @type {string} */ text, /** @type {string} */ c) => text.split(c).length - 1;

/**
 * Cut a text where its addresses start and end. Those have a `url`. Put together, the parts are the text again.
 * @param {string} text
 * @returns {Array<{ text: string, url?: string }>}
 */
export function split(text) {
  const parts = [];
  let from = 0;
  for (const { 0: found, index } of text.matchAll(ADDRESS)) {
    let address = found;
    for (;;) {
      const last = address.slice(-1), opens = PAIRS[/** @type {keyof typeof PAIRS} */ (last)];
      // A bracket belongs to the address only when it was opened in there too
      if (!AFTER.test(address) && !(opens && count(address, last) > count(address, opens))) break;
      address = address.slice(0, -1);
    }
    if (!/^(?:https?:\/\/[^\s/?#:]|www\.[^\s./?#:]+\.[^\s./?#:])/i.test(address)) continue;
    if (index > from) parts.push({ text: text.slice(from, index) });
    parts.push({ text: address, url: /^www\./i.test(address) ? `https://${address}` : address });
    from = index + address.length;
  }
  if (from < text.length) parts.push({ text: text.slice(from) });
  return parts;
}

/** The text for the page, with links that open outside the app. @param {string} text */
export const linked = (text) =>
  split(text).map((part) => (part.url ? Object.assign(/** @type {any} */ (globalThis).document.createElement("a"), { href: part.url, target: "_blank", rel: "noopener noreferrer", textContent: part.text }) : part.text));
