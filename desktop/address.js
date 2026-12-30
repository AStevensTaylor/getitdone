// @ts-check

/**
 * The server's address as someone types it, as an origin. Your photos go there, and whoever answers gets to show the
 * app, so it has to be HTTPS unless it's this computer.
 * @param {string} typed
 */
export function serverAddress(typed) {
  const text = typed.trim();
  const url = URL.parse(/^[a-z]+:\/\//i.test(text) ? text : /^(localhost|127\.0\.0\.1)(:|\/|$)/.test(text) ? `http://${text}` : `https://${text}`);
  if (!text || !url?.hostname) throw new Error("That isn't an address. It looks like https://todo.example.ts.net.");
  const here = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && here)) throw new Error("The address has to start with https://.");
  return url.origin;
}
