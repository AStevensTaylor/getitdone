// A partner someone trusts sees their tasks and progress, and has to agree before they're replaced or trusted no longer.
// Without that, taking the partner away would be a way out of being accountable.

import type { DatabaseSync } from "node:sqlite";
import type { Settings } from "./settings.ts";
import { pointsFor, type Stats } from "./stats.ts";
import type { Task } from "./store.ts";

/** What someone wants instead of the partner they trust now. */
export interface PartnerAsk {
  userId: string;
  /** Who has to agree. */
  partnerId: string;
  /** Who they'd have then. Null: nobody. The same partner: they'd only stop being trusted. */
  toId: string | null;
  /** Whether the new one would be trusted, and would set up their shop. */
  trusted: boolean;
  shop: boolean;
  askedAt: string;
}

export const PARTNERS_SCHEMA = `
CREATE TABLE IF NOT EXISTS partner_asks (
  userId TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, partnerId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  toId TEXT, trusted INTEGER NOT NULL, shop INTEGER NOT NULL, askedAt TEXT NOT NULL
) STRICT;
`;

type PartnerSettings = Pick<Settings, "partnerId" | "partnerTrusted" | "partnerShop">;
const asAsk = (row: unknown): PartnerAsk => {
  const r = row as Omit<PartnerAsk, "trusted" | "shop"> & { trusted: number; shop: number };
  return { ...r, trusted: r.trusted === 1, shop: r.shop === 1 };
};

export class Partners {
  #db: DatabaseSync;
  #now: () => number;

  constructor(db: DatabaseSync, now: () => number) {
    this.#db = db;
    this.#now = now;
  }

  /** The people who trust this one as their partner. */
  trustedBy(partnerId: string): string[] {
    return this.#db.prepare("SELECT id FROM users WHERE settings ->> 'partnerId' = ? AND settings ->> 'partnerTrusted' = 1 ORDER BY name").all(partnerId).map((r) => (r as { id: string }).id);
  }

  /** What this person has asked for and not had an answer to. */
  asked(userId: string): PartnerAsk | null {
    const row = this.#db.prepare("SELECT * FROM partner_asks WHERE userId = ?").get(userId);
    return row ? asAsk(row) : null;
  }

  /** What this person has yet to answer. */
  waiting(partnerId: string): PartnerAsk[] {
    return this.#db.prepare("SELECT * FROM partner_asks WHERE partnerId = ? ORDER BY askedAt").all(partnerId).map(asAsk);
  }

  /** Ask for something else than what was asked before, if anything. False if it's the same. */
  ask(a: Omit<PartnerAsk, "askedAt">): boolean {
    const was = this.asked(a.userId);
    if (was && was.partnerId === a.partnerId && was.toId === a.toId && was.trusted === a.trusted && was.shop === a.shop) return false;
    this.#db.prepare("INSERT OR REPLACE INTO partner_asks (userId, partnerId, toId, trusted, shop, askedAt) VALUES (?, ?, ?, ?, ?, ?)").run(a.userId, a.partnerId, a.toId, a.trusted ? 1 : 0, a.shop ? 1 : 0, new Date(this.#now()).toISOString());
    return true;
  }

  withdraw(userId: string): void {
    this.#db.prepare("DELETE FROM partner_asks WHERE userId = ?").run(userId);
  }

  /** Someone who's about to go can't become anyone's partner. */
  withdrawFor(toId: string): void {
    this.#db.prepare("DELETE FROM partner_asks WHERE toId = ?").run(toId);
  }
}

/**
 * The partner someone gets when they save `want`, and what they have to ask for first. Being let into the shop or
 * trusted is meant for one person, so for a new one it only counts if the request names them (`named`). So does
 * turning trust on, and asking a trusted partner for something else: an older app sends back all it knows, which may be
 * from before there was any trust.
 */
export function partnerChange(was: PartnerSettings, want: PartnerSettings, named: unknown): { now: PartnerSettings; ask: PartnerSettings | null } {
  const { partnerId } = want;
  if (partnerId === null && !was.partnerTrusted) return { now: { partnerId, partnerTrusted: false, partnerShop: false }, ask: null };
  const same = partnerId === was.partnerId, meant = named === partnerId;
  const next = {
    partnerId,
    partnerTrusted: partnerId !== null && want.partnerTrusted && (meant || (same && was.partnerTrusted)),
    partnerShop: partnerId !== null && want.partnerShop && (meant || same),
  };
  if (!was.partnerTrusted || (same && next.partnerTrusted)) return { now: next, ask: null };
  // Closing the shop to them needs no one's agreement
  return { now: { partnerId: was.partnerId, partnerTrusted: true, partnerShop: same ? next.partnerShop : was.partnerShop }, ask: meant ? next : null };
}

/** What a trusted partner sees of a task: how it's going, but not the notes, photos or places. */
const forTrusted = (t: Task, points: number, run: number) => ({
  id: t.id, title: t.title, due: t.due, opensAt: t.opensAt, startTime: t.startTime, startDays: t.startDays, repeat: t.repeat, locked: t.locked, snoozed: t.snoozed,
  status: t.status, closedAt: t.closedAt, proof: t.proof, size: t.size, points, run,
  steps: { done: t.steps.filter((s) => s.done).length, total: t.steps.length },
});
export type TrustedTask = ReturnType<typeof forTrusted>;
export interface TrustedView {
  id: string;
  timeZone: string;
  stats: Stats;
  open: TrustedTask[];
  closed: TrustedTask[];
}

/** Everything a trusted partner sees of someone. */
export function trustedView(store: { timeZone(id: string): string; stats(id: string, timeZone: string): Stats; open(id: string): Task[]; ended(id: string, limit: number): Task[]; pointsOf(id: string): number; runOf(seriesId: string, userId: string): number }, id: string): TrustedView {
  const timeZone = store.timeZone(id);
  const show = (t: Task) => forTrusted(t, t.status === "open" ? pointsFor(t, Date.now()) : store.pointsOf(t.id), t.seriesId ? store.runOf(t.seriesId, t.ownerId) : 0);
  return { id, timeZone, stats: store.stats(id, timeZone), open: store.open(id).map(show), closed: store.ended(id, 50).map(show) };
}
