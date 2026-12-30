// What the server sends for the Rewards page (see server/shop.ts), and what it will look like once the changes still on
// this phone have reached it.

import type { Op } from "./model";

export type Limit = "day" | "week" | "month" | null;
/** Loosest first. */
const LIMITS: Limit[] = [null, "day", "week", "month"];
interface Coming<V> { to: V; at: string }
export interface Reward {
  id: string; ownerId: string; buyerId: string; name: string; price: number; every: Limit;
  next: { price?: Coming<number>; every?: Coming<Limit> }; hidden?: boolean; reached?: boolean;
  /** On this phone, not sent yet. */
  unsent?: boolean;
}
export interface Purchase {
  id: string; userId: string; rewardId: string; name: string; price: number; giverId: string | null;
  boughtAt: string; usedAt: string | null; returnedAt: string | null; savedDay: string | null;
}
export interface Shop {
  me: string; balance: number; returnMs: number;
  saver: { id: string; name: string; price: number; every: "week"; most: number; held: number; reached: boolean };
  ideas: Array<{ name: string; price: number; every: Limit }>;
  rewards: Reward[]; offered: Reward[]; purchases: Purchase[]; toGive: Purchase[];
  /** The shops of people this person is the partner for. Older servers leave it out. */
  managed?: Array<{ id: string; rewards: Reward[] }>;
}
export interface RewardBody { id: string; name: string; price: number; every: Limit; forId?: string; own?: boolean }

/** A value after an edit: raised now, or lowered in a day. `rank` puts looser ones lower. */
function adjust<V>(was: V, coming: Coming<V> | undefined, to: V, at: number, rank: (v: V) => number): [V, Coming<V>?] {
  if (rank(to) >= rank(was)) return [to];
  return [was, { to, at: coming && rank(to) >= rank(coming.to) ? coming.at : new Date(at + 24 * 3_600_000).toISOString() }];
}

export function shopWithChanges(shop: Shop, ops: Op[]): Shop {
  const view = JSON.parse(JSON.stringify(shop)) as Shop;
  for (const op of ops) {
    const [what, id, action] = op.path.split("/");
    if (what === "purchases") {
      const p = [...view.purchases, ...view.toGive].find((x) => x.id === id);
      if (p) p.usedAt ??= new Date(op.at).toISOString();
      view.toGive = view.toGive.filter((x) => !x.usedAt);
    }
    if (what !== "rewards") continue;
    if (!id) {
      const { forId = shop.me, own, ...fields } = op.body as RewardBody;
      const shared = own ? view.managed?.find((m) => m.id === forId) : undefined;
      (shared ? shared.rewards : forId === shop.me ? view.rewards : view.offered).push({ ...fields, ownerId: shared ? forId : shop.me, buyerId: forId, next: {}, unsent: true });
      continue;
    }
    const r = [...view.rewards, ...view.offered, ...(view.managed ?? []).flatMap((m) => m.rewards)].find((x) => x.id === id);
    if (!r) continue;
    if (op.method === "DELETE") {
      view.rewards = view.rewards.filter((x) => x !== r);
      view.offered = view.offered.filter((x) => x !== r);
      for (const m of view.managed ?? []) m.rewards = m.rewards.filter((x) => x !== r);
    } else if (op.method === "PUT") {
      const body = op.body as RewardBody;
      const [price, nextPrice] = adjust(r.price, r.next.price, body.price, op.at, (n) => n);
      const [every, nextEvery] = adjust(r.every, r.next.every, body.every, op.at, (l) => LIMITS.indexOf(l));
      Object.assign(r, { name: body.name, price, every, next: { ...(nextPrice && { price: nextPrice }), ...(nextEvery && { every: nextEvery }) } });
    } else if (action === "hide") r.hidden = (op.body as { hidden: boolean }).hidden;
  }
  return view;
}
