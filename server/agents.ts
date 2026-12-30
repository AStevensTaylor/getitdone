// Scripts and AI agents that use the API with an access token, as a user of their own or as the person who connected
// them. See docs/automation.md.

import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";

export const AgentBody = z.object({
  name: z.string().trim().min(1, "Give the agent a name.").max(40),
  /** "itself": it's a user of its own. "me": what it does, the person connecting it did. */
  as: z.enum(["itself", "me"]),
});
export type AgentBody = z.infer<typeof AgentBody>;

export interface Agent {
  id: string;
  name: string;
  /** Who it acts as. */
  userId: string;
  /** Who connected it, and so can disconnect it. */
  ownerId: string;
  createdAt: string;
  usedAt: string | null;
}

export const AGENTS_SCHEMA = `
CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, name TEXT NOT NULL, userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ownerId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, createdAt TEXT NOT NULL, usedAt TEXT
) STRICT;
`;

/** The login of a user that is an agent. No one can sign in with it, as Tailscale's logins don't look like this. */
export const AGENT_LOGIN = "agent:";
const COLUMNS = "id, name, userId, ownerId, createdAt, usedAt";
const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");
const newToken = () => `gid_${randomBytes(32).toString("base64url")}`;

export class Agents {
  #db: DatabaseSync;
  #now: () => number;

  constructor(db: DatabaseSync, now: () => number) {
    this.#db = db;
    this.#now = now;
  }

  /** Connect one. The token is only known now: all that's kept is its hash. */
  add({ name, as }: AgentBody, ownerId: string): { id: string; token: string } {
    const id = randomUUID(), token = newToken();
    if (as === "itself") this.#db.prepare("INSERT INTO users (id, login, name) VALUES (?, ?, ?)").run(id, AGENT_LOGIN + id, `${name} (agent)`);
    this.#db
      .prepare("INSERT INTO agents (id, hash, name, userId, ownerId, createdAt) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, hashOf(token), name, as === "itself" ? id : ownerId, ownerId, new Date(this.#now()).toISOString());
    return { id, token };
  }

  /** A new token instead of the one it has, which stops working. */
  renew(id: string): { id: string; token: string } {
    const token = newToken();
    this.#db.prepare("UPDATE agents SET hash = ? WHERE id = ?").run(hashOf(token), id);
    return { id, token };
  }

  list(ownerId: string): Agent[] {
    return this.#db.prepare(`SELECT ${COLUMNS} FROM agents WHERE ownerId = ? ORDER BY createdAt`).all(ownerId) as unknown as Agent[];
  }

  get(id: string): Agent | null {
    return (this.#db.prepare(`SELECT ${COLUMNS} FROM agents WHERE id = ?`).get(id) as unknown as Agent | undefined) ?? null;
  }

  /** The user that a token stands for. */
  userOf(token: string): string | null {
    const agent = this.#db.prepare(`SELECT ${COLUMNS} FROM agents WHERE hash = ?`).get(hashOf(token)) as unknown as Agent | undefined;
    if (!agent) return null;
    if (this.#now() - Date.parse(agent.usedAt ?? agent.createdAt) > 60_000 || !agent.usedAt) this.#db.prepare("UPDATE agents SET usedAt = ? WHERE id = ?").run(new Date(this.#now()).toISOString(), agent.id);
    return agent.userId;
  }

  remove(id: string): void {
    this.#db.prepare("DELETE FROM agents WHERE id = ?").run(id);
  }
}
