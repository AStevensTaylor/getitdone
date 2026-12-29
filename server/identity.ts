// Who is asking. Tailscale Serve passes each request on with the name of the tailnet user who made it, after removing
// any such headers the client sent itself. That only holds for requests that came through it, so in this mode the
// server must listen on this machine alone (main.ts makes sure of that).

import type { IncomingMessage } from "node:http";
import { LOCAL_LOGIN } from "./store.ts";

/** "local": no sign-in, for one person on this machine. "tailscale": people are known by their Tailscale login. */
export type AuthMode = "local" | "tailscale";

export interface Identity {
  login: string;
  name: string;
}

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
const TAILNET_HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net$/i;

/** Names outside ASCII arrive encoded, as in email headers: =?utf-8?q?Zo=C3=AB?= */
function decodeName(value: string): string {
  return value.replace(/=\?utf-8\?q\?([^?]*)\?=/gi, (_, body: string) => {
    const bytes = body.replace(/_/g, " ").replace(/=([0-9a-f]{2})/gi, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    return Buffer.from(bytes, "latin1").toString("utf8");
  });
}

/** The person behind a request, or null when it can't be told. */
export function identify(req: IncomingMessage, mode: AuthMode): Identity | null {
  // The Host check stops a website from reaching the app through a domain name it points at this machine
  const host = req.headers.host ?? "";
  if (mode === "local") return LOCAL_HOST.test(host) ? { login: LOCAL_LOGIN, name: "Me" } : null;
  const login = req.headers["tailscale-user-login"];
  const name = req.headers["tailscale-user-name"];
  if (!TAILNET_HOST.test(host) || typeof login !== "string" || !login) return null;
  return { login: login.toLowerCase(), name: (typeof name === "string" && decodeName(name).trim()) || login };
}
