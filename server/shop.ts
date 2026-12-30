// The shop: rewards people put up for themselves or offer to others, and what was bought with the points. What's left
// to spend is worked out from what was earned and bought, so there's no total that could go wrong.

import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { isTimeZone } from "./schedule.ts";
import type { Saver, Stats } from "./stats.ts";

/** How often something can be bought, loosest first. */
export const LIMITS = [null, "day", "week", "month"] as const;
export type Limit = (typeof LIMITS)[number];

/** How long a lower price or a looser limit takes to come in, like unlocking a task. */
const LOOSEN_MS = 24 * 3_600_000;
/** How long something unused can be returned. */
const RETURN_MS = 10 * 60_000;
const HISTORY = 100;

/** Keeps a streak going over a day that would have ended it. See summarise(). */
export const SAVER = { id: "saver", name: "Streak saver", price: 150, every: "week", most: 2 } as const;

/** Somewhere to start from. Nobody gets one without choosing it. */
export const IDEAS: Array<{ name: string; price: number; every: Limit }> = [
  { name: "An episode of something", price: 50, every: "day" },
  { name: "A small treat", price: 80, every: null },
  { name: "A lie-in", price: 150, every: "week" },
  { name: "A takeaway", price: 300, every: "week" },
];

export const RewardBody = z.object({
  /** Chosen by the device, as for tasks. */
  id: z.uuid(),
  name: z.string().trim().min(1, "What's the reward?").max(80),
  price: z.number().int("The price has to be a whole number.").min(1, "The price has to be at least 1 point.").max(100_000, "That's too many points."),
  every: z.enum(["day", "week", "month"]).nullable().default(null),
  /** Who can buy it. Left out: the person adding it. */
  forId: z.string().optional(),
  /** It goes in that person's own shop, as if they'd added it themselves. Only their partner can, if they allow it. */
  own: z.boolean().optional(),
});
export type RewardBody = z.infer<typeof RewardBody>;
const Zone = z.string().refine(isTimeZone, "Unknown time zone");
/** `id` is the purchase's. `price` is what the person was shown, so they never pay another. */
export const BuyBody = z.object({ id: z.uuid(), price: z.number().int(), timeZone: Zone });
export const ReturnBody = z.object({ timeZone: Zone });
export const HideBody = z.object({ hidden: z.boolean() });

/** A change that's on its way: what to, and from when. */
interface Coming<T> {
  to: T;
  at: string;
}
export interface Reward {
  id: string;
  /** Who put it up, and so decides what it costs. */
  ownerId: string;
  /** Who can buy it. */
  buyerId: string;
  name: string;
  price: number;
  every: Limit;
  next: { price?: Coming<number>; every?: Coming<Limit> };
  /** The buyer doesn't want to see it. */
  hidden: boolean;
}

export interface Purchase {
  id: string;
  userId: string;
  rewardId: string;
  /** Both as they were when it was bought. */
  name: string;
  price: number;
  /** Who is to give it. Null: it's the buyer's own. */
  giverId: string | null;
  boughtAt: string;
  /** When it was used, or given when that's up to someone else. */
  usedAt: string | null;
  returnedAt: string | null;
  /** The day a streak saver was used for. */
  savedDay: string | null;
}

export const SHOP_SCHEMA = `
CREATE TABLE IF NOT EXISTS rewards (
  id TEXT PRIMARY KEY, ownerId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, buyerId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, price INTEGER NOT NULL, every TEXT, next TEXT NOT NULL DEFAULT '{}', hidden INTEGER NOT NULL DEFAULT 0
) STRICT;
-- Outlives the reward. A returned one stays too, without counting
CREATE TABLE IF NOT EXISTS purchases (
  id TEXT PRIMARY KEY, userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, rewardId TEXT NOT NULL, name TEXT NOT NULL, price INTEGER NOT NULL,
  giverId TEXT, boughtAt TEXT NOT NULL, usedAt TEXT, returnedAt TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS purchases_user ON purchases(userId, boughtAt);
`;

/**
 * Change a price, or a limit's place in LIMITS: either way, lower is looser. Raising it is immediate, lowering it takes
 * until `later`. Saving the same lower value again, or one less low, doesn't start the wait over.
 */
export function adjust(now: number, coming: Coming<number> | undefined, to: number, later: string): { now: number; coming?: Coming<number> } {
  if (to >= now) return { now: to };
  return { now, coming: { to, at: coming && to >= coming.to ? coming.at : later } };
}

/** When this day, week (from Monday) or month began for the person. */
export function periodStart(every: NonNullable<Limit>, timeZone: string, now: number): string {
  const today = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(timeZone).toPlainDate();
  const first = every === "day" ? today : every === "week" ? today.subtract({ days: today.dayOfWeek - 1 }) : today.with({ day: 1 });
  return new Date(first.toZonedDateTime(timeZone).epochMilliseconds).toISOString();
}

export class Shop {
  #db: DatabaseSync;
  #now: () => number;
  #stats: (userId: string, timeZone: string) => Stats;
  #zoneOf: (userId: string) => string;

  constructor(db: DatabaseSync, now: () => number, stats: (userId: string, timeZone: string) => Stats, zoneOf: (userId: string) => string) {
    this.#db = db;
    this.#now = now;
    this.#stats = stats;
    this.#zoneOf = zoneOf;
  }

  #iso(plus = 0): string {
    return new Date(this.#now() + plus).toISOString();
  }

  /** A reward as it is now, with the changes made whose time has come. */
  #asReward(row: unknown): Reward {
    const r = row as Omit<Reward, "next" | "hidden"> & { next: string; hidden: number };
    const next = JSON.parse(r.next) as Reward["next"];
    const now = this.#iso();
    const { price, every } = next;
    return {
      ...r,
      hidden: r.hidden === 1,
      price: price && price.at <= now ? price.to : r.price,
      every: every && every.at <= now ? every.to : r.every,
      next: { ...(price && price.at > now ? { price } : {}), ...(every && every.at > now ? { every } : {}) },
    };
  }

  reward(id: string): Reward | null {
    const row = this.#db.prepare("SELECT * FROM rewards WHERE id = ?").get(id);
    return row ? this.#asReward(row) : null;
  }

  add(ownerId: string, r: RewardBody): Reward {
    this.#db.prepare("INSERT INTO rewards (id, ownerId, buyerId, name, price, every) VALUES (?, ?, ?, ?, ?, ?)").run(r.id, ownerId, r.forId ?? ownerId, r.name, r.price, r.every);
    return this.reward(r.id)!;
  }

  edit(was: Reward, r: Pick<RewardBody, "name" | "price" | "every">): void {
    const later = this.#iso(LOOSEN_MS);
    const rank = (l: Limit) => LIMITS.indexOf(l);
    const price = adjust(was.price, was.next.price, r.price, later);
    const every = adjust(rank(was.every), was.next.every && { to: rank(was.next.every.to), at: was.next.every.at }, rank(r.every), later);
    const next: Reward["next"] = {
      ...(price.coming ? { price: price.coming } : {}),
      ...(every.coming ? { every: { to: LIMITS[every.coming.to]!, at: every.coming.at } } : {}),
    };
    this.#db.prepare("UPDATE rewards SET name = ?, price = ?, every = ?, next = ? WHERE id = ?").run(r.name, price.now, LIMITS[every.now]!, JSON.stringify(next), was.id);
  }

  remove(id: string): void {
    this.#db.prepare("DELETE FROM rewards WHERE id = ?").run(id);
  }

  hide(id: string, hidden: boolean): void {
    this.#db.prepare("UPDATE rewards SET hidden = ? WHERE id = ?").run(hidden ? 1 : 0, id);
  }

  /** Points earned and not spent. */
  balance(userId: string): number {
    const { left } = this.#db
      .prepare("SELECT (SELECT coalesce(sum(points), 0) FROM results WHERE userId = :id AND status = 'done') - (SELECT coalesce(sum(price), 0) FROM purchases WHERE userId = :id AND returnedAt IS NULL) AS left")
      .get({ id: userId }) as { left: number };
    return left;
  }

  /** Why this can't be bought now, or null. Only sure to hold inside the transaction that buys it. */
  whyNot(userId: string, item: Pick<Reward, "id" | "price" | "every" | "ownerId">, shownPrice: number, timeZone: string): string | null {
    if (item.price !== shownPrice) return `The price is ${item.price} points now.`;
    if (this.#reached(userId, item, timeZone)) return `You can only get this once a ${item.every}.`;
    if (item.id === SAVER.id && this.#held(userId, timeZone) >= SAVER.most) return `You can hold ${SAVER.most} streak savers at most.`;
    const short = item.price - this.balance(userId);
    return short > 0 ? `You need ${short} more ${short === 1 ? "point" : "points"} for this.` : null;
  }

  #reached(userId: string, { id, every, ownerId }: Pick<Reward, "id" | "every" | "ownerId">, timeZone: string): boolean {
    if (!every) return false;
    // A day is the giver's, so that changing the time on the buyer's phone doesn't start another
    if (ownerId !== userId) timeZone = this.#zoneOf(ownerId);
    return this.#db.prepare("SELECT 1 FROM purchases WHERE userId = ? AND rewardId = ? AND returnedAt IS NULL AND boughtAt >= ?").get(userId, id, periodStart(every, timeZone, this.#now())) !== undefined;
  }

  buy(id: string, userId: string, item: Pick<Reward, "id" | "name" | "price" | "ownerId">): Purchase {
    this.#db
      .prepare("INSERT INTO purchases (id, userId, rewardId, name, price, giverId, boughtAt) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, userId, item.id, item.name, item.price, item.ownerId === userId ? null : item.ownerId, this.#iso());
    return this.purchase(id)!;
  }

  purchase(id: string): Purchase | null {
    const row = this.#db.prepare("SELECT * FROM purchases WHERE id = ?").get(id) as Omit<Purchase, "savedDay"> | undefined;
    return row ? { ...row, savedDay: null } : null;
  }

  whyNoReturn(p: Purchase, timeZone: string): string | null {
    if (p.returnedAt) return "You've returned this already.";
    if (p.usedAt || (p.rewardId === SAVER.id && this.#stats(p.userId, timeZone).saved.some((s) => s.saver === p.id))) return "This has been used, so it can't be returned.";
    return this.#now() - Date.parse(p.boughtAt) > RETURN_MS ? "Things can only be returned within 10 minutes." : null;
  }

  /** It leaves the balance and the limits as if it was never bought. */
  giveBack(id: string): void {
    this.#db.prepare("UPDATE purchases SET returnedAt = ? WHERE id = ?").run(this.#iso(), id);
  }

  use(p: Purchase, at: number): void {
    // A device's clock may be behind
    this.#db.prepare("UPDATE purchases SET usedAt = ? WHERE id = ?").run(new Date(Math.max(at, Date.parse(p.boughtAt))).toISOString(), p.id);
  }

  /** Every streak saver bought and kept, used or not. */
  savers(userId: string): Saver[] {
    return this.#db.prepare("SELECT id, boughtAt FROM purchases WHERE userId = ? AND rewardId = ? AND returnedAt IS NULL ORDER BY boughtAt").all(userId, SAVER.id) as unknown as Saver[];
  }

  #held(userId: string, timeZone: string): number {
    return this.savers(userId).length - this.#stats(userId, timeZone).saved.length;
  }

  /** What others have bought from this person and are waiting for. */
  toGive(userId: string): Purchase[] {
    const rows = this.#db.prepare("SELECT * FROM purchases WHERE giverId = ? AND usedAt IS NULL AND returnedAt IS NULL ORDER BY boughtAt").all(userId) as unknown as Array<Omit<Purchase, "savedDay">>;
    return rows.map((p) => ({ ...p, savedDay: null }));
  }

  /** What someone put up for themselves, or had their partner put up. */
  #ownRewards(userId: string): Array<Omit<Reward, "hidden">> {
    return this.#db.prepare("SELECT * FROM rewards WHERE ownerId = ?1 AND buyerId = ?1 ORDER BY price, name").all(userId).map((r) => this.#asReward(r)).map(({ hidden: _, ...r }) => r);
  }

  /** Everything the Rewards page shows. `manages`: whose shops they set up as a partner. */
  view(userId: string, timeZone: string, manages: string[] = []) {
    const saved = new Map(this.#stats(userId, timeZone).saved.map((s) => [s.saver, s.date]));
    const rewards = (this.#db.prepare("SELECT * FROM rewards WHERE ownerId = ? OR buyerId = ? ORDER BY price, name").all(userId, userId)).map((r) => this.#asReward(r));
    const reached = (item: Pick<Reward, "id" | "every" | "ownerId">) => this.#reached(userId, item, timeZone);
    const purchases = (this.#db.prepare("SELECT * FROM purchases WHERE userId = ? ORDER BY boughtAt DESC, rowid DESC").all(userId) as unknown as Array<Omit<Purchase, "savedDay">>).map((p) => ({ ...p, savedDay: saved.get(p.id) ?? null }));
    return {
      me: userId,
      balance: this.balance(userId),
      saver: { ...SAVER, held: this.#held(userId, timeZone), reached: reached({ ...SAVER, ownerId: userId }) },
      ideas: IDEAS,
      rewards: rewards.filter((r) => r.buyerId === userId).map((r) => ({ ...r, reached: reached(r) })),
      // Whether they've hidden it is their business
      offered: rewards.filter((r) => r.buyerId !== userId).map(({ hidden: _, ...r }) => r),
      // The shops of people this person is the partner for. What they've bought and have left stays theirs
      managed: manages.map((id) => ({ id, rewards: this.#ownRewards(id) })),
      purchases: purchases.filter((p, n) => n < HISTORY || !(p.usedAt || p.returnedAt || p.savedDay)),
      toGive: this.toGive(userId),
      returnMs: RETURN_MS,
    };
  }
}
