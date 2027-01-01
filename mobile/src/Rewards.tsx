// The Rewards page: things to spend points on. Changes to rewards go through the queue like any other. Buying and
// returning don't, as only the server knows what's left to spend.

import * as Crypto from "expo-crypto";
import kv from "expo-sqlite/kv-store";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Alert, View } from "react-native";
import { api, ApiError, change, personName, sync, useData, waitingOps } from "./data";
import type { Op } from "./model";
import { shopWithChanges, type Limit, type Purchase, type Reward, type RewardBody, type Shop } from "./shop";
import { Button, Choice, Field, Linked, Page, s, T, useTheme } from "./ui";
import { timeZone, when } from "./when";

const LIMIT_TEXT = { day: "once a day", week: "once a week", month: "once a month" };
const HAD_TEXT = { day: "You've had this today", week: "You've had this this week", month: "You've had this this month" };
const points = (n: number) => `${n.toLocaleString()} ${n === 1 ? "point" : "points"}`;
const dayName = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
const ask = (title: string, message: string, yes: string, then: () => void) => Alert.alert(title, message, [{ text: "Cancel", style: "cancel" }, { text: yes, onPress: then }]);

const cost = (r: { price: number; every: Limit }) => (r.every ? `${points(r.price)}, ${LIMIT_TEXT[r.every]}` : points(r.price));
/** Changes still to come in. */
const coming = ({ next }: Reward) => [
  next.price && `${points(next.price.to)} from ${when(next.price.at)}`,
  next.every && `${next.every.to ? LIMIT_TEXT[next.every.to].replace(/^o/, "O") : "No limit"} from ${when(next.every.at)}`,
];
const kept = (me: string): Shop | null => {
  const shop = JSON.parse(kv.getItemSync("shop") ?? "null") as Shop | null;
  return shop?.me === me ? shop : null;
};

function Row({ title, notes, children }: { title: string; notes: Array<string | false | undefined>; children?: ReactNode }) {
  const c = useTheme();
  return (
    <View style={{ paddingVertical: 10, borderTopWidth: 1, borderColor: c.line, gap: 2 }}>
      <T kind="name"><Linked>{title}</Linked></T>
      {notes.filter(Boolean).map((n) => <T key={String(n)} kind="soft">{n}</T>)}
      {children && <View style={[s.row, { marginTop: 6 }]}>{children}</View>}
    </View>
  );
}

export function Rewards({ onClose }: { onClose: () => void }) {
  const c = useTheme();
  const { state, waiting } = useData();
  const me = state!.me;
  const [shop, setShop] = useState<Shop | null>(() => kept(me));
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [form, setForm] = useState<{ reward: Reward | null; shopOf?: string; from?: { name: string; price: number; every: Limit } } | null>(null);
  const [folds, setFolds] = useState({ hidden: false, history: false });
  /** What was asked for and not answered, by reward: asking again with the same id can't pay twice. */
  const asked = useRef(new Map<string, string>());
  /** Changes made since the shop was last read. They count until it's read again, or it would look undone for a moment. */
  const made = useRef<Op[]>([]);
  for (const op of waitingOps()) if (!made.current.some((o) => o.id === op.id)) made.current.push(op);

  const load = async () => {
    try {
      const next = await api<Shop>("GET", `shop?timeZone=${encodeURIComponent(timeZone())}`);
      kv.setItemSync("shop", JSON.stringify(next));
      // One of these went through after all
      for (const [reward, id] of asked.current) if (next.purchases.some((p) => p.id === id)) { asked.current.delete(reward); setError(""); }
      made.current = [];
      setShop(next);
      setOffline(false);
    } catch (e) {
      const unreachable = e instanceof ApiError && e.status === 0;
      setOffline(unreachable);
      if (!unreachable) setError((e as Error).message);
    }
  };
  // Now, and whenever a change has gone out
  useEffect(() => void load(), [waiting]);

  const queue = (about: { id: string; name: string }, method: "POST" | "PUT" | "DELETE", path: string, body?: unknown) => {
    setError("");
    change({ id: about.id, title: about.name }, method, path, body);
  };
  /** Do something only the server can. */
  const direct = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      // Points for work that's still in the queue count too
      if (waiting) await sync();
      await work();
    } catch (e) {
      setError((e as Error).message);
    }
    await load();
    setBusy(false);
    void sync();
  };
  const buy = (r: { id: string; name: string; price: number }) =>
    ask(`Get "${r.name}"?`, `It costs ${points(r.price)}. You'll have ${points(shop!.balance - r.price)} left.`, "Get it", () => void direct(async () => {
      const id = asked.current.get(r.id) ?? Crypto.randomUUID();
      asked.current.set(r.id, id);
      try {
        await api("POST", `rewards/${r.id}/buy`, { id, price: r.price, timeZone: timeZone() });
      } catch (e) {
        if (e instanceof ApiError && e.status === 0) throw new Error("The server didn't answer. You can try again: you won't pay twice.");
        asked.current.delete(r.id);
        throw e;
      }
    }));

  if (form) return <RewardForm {...form} onClose={() => setForm(null)} onSave={(body) => { queue(body, form.reward ? "PUT" : "POST", form.reward ? `rewards/${body.id}` : "rewards", body); setForm(null); }} />;

  const view = shop && shopWithChanges(shop, made.current);
  const manage = (r: Reward) => (
    <>
      <Button kind="quiet" label="Edit" onPress={() => setForm({ reward: r })} />
      <Button kind="quiet" label="Remove" onPress={() => ask(`Remove "${r.name}"?`, "What's been bought already stays.", "Remove", () => queue(r, "DELETE", `rewards/${r.id}`))} />
    </>
  );
  const shopRow = (r: Reward, balance: number) => {
    const short = r.price - balance;
    return (
      <Row key={r.id} title={r.name} notes={[cost(r), r.ownerId !== me && `From ${personName(r.ownerId)}`, ...coming(r), r.reached && r.every ? HAD_TEXT[r.every] : short > 0 && `${points(short)} to go`]}>
        <Button label="Get it" disabled={busy || offline || r.unsent || r.reached || short > 0} onPress={() => buy(r)} />
        {r.ownerId === me ? manage(r) : <Button kind="quiet" label="Hide" onPress={() => queue(r, "POST", `rewards/${r.id}/hide`, { hidden: true })} />}
      </Row>
    );
  };
  const saverRow = ({ saver, balance }: Shop) => {
    const short = saver.price - balance, full = saver.held >= saver.most;
    return (
      <Row title={saver.name} notes={[`${cost(saver)}, ${saver.most} at most`, "If a day would end your streak, one is used by itself and the streak carries on. It can't bring back a streak that has ended.", full ? `You have ${saver.held}` : saver.reached ? HAD_TEXT[saver.every] : short > 0 && `${points(short)} to go`]}>
        <Button label="Get it" disabled={busy || offline || full || saver.reached || short > 0} onPress={() => buy(saver)} />
      </Row>
    );
  };
  const useRow = (p: Purchase, v: Shop) => {
    const saver = p.rewardId === v.saver.id;
    return (
      <Row key={p.id} title={p.name} notes={[`Bought ${when(p.boughtAt)}`, saver ? "Used by itself when you need it" : !!p.giverId && `Waiting for ${personName(p.giverId)} to give it`]}>
        {!saver && !p.giverId && <Button label="Mark as used" onPress={() => queue(p, "POST", `purchases/${p.id}/used`)} />}
        {Date.now() - Date.parse(p.boughtAt) < v.returnMs && (
          <Button kind="quiet" label="Return" disabled={busy || offline} onPress={() => ask(`Return "${p.name}"?`, `You get ${points(p.price)} back.`, "Return", () => void direct(() => api("POST", `purchases/${p.id}/return`, { timeZone: timeZone() })))} />
        )}
      </Row>
    );
  };
  const ended = (p: Purchase) => (p.returnedAt ? "returned" : p.savedDay ? `saved ${dayName(p.savedDay)}` : p.usedAt ? `${p.giverId ? "given" : "used"} ${when(p.usedAt)}` : "not used yet");
  const toUse = view?.purchases.filter((p) => !p.usedAt && !p.returnedAt && !p.savedDay) ?? [];
  const hidden = view?.rewards.filter((r) => r.hidden) ?? [];
  const ideas = view?.ideas.filter((i) => !view.rewards.some((r) => r.name.toLowerCase() === i.name.toLowerCase())) ?? [];
  return (
    <Page title="Rewards" onClose={onClose}>
      {offline && <View style={[s.banner, { backgroundColor: c.wait }]}><T>You're offline. Buying and returning need a connection.</T></View>}
      {!!error && <T kind="error" accessibilityLiveRegion="polite" style={{ marginBottom: 10 }}>{error}</T>}
      {!view && <T kind="soft">{offline ? "Connect to the server once to see your rewards." : "Loading…"}</T>}
      {view && (
        <>
          <T style={{ fontSize: 22, lineHeight: 28, fontWeight: "700" }}>{`${points(view.balance)} to spend`}</T>
          {view.toGive.length > 0 && <T kind="heading">To give</T>}
          {view.toGive.map((p) => (
            <Row key={p.id} title={p.name} notes={[`${personName(p.userId)} bought this ${when(p.boughtAt)}`]}>
              <Button label="Mark as given" onPress={() => queue(p, "POST", `purchases/${p.id}/given`)} />
            </Row>
          ))}
          {toUse.length > 0 && <T kind="heading">Yours to use</T>}
          {toUse.map((p) => useRow(p, view))}
          <T kind="heading">Shop</T>
          {view.rewards.filter((r) => !r.hidden).map((r) => shopRow(r, view.balance))}
          {saverRow(view)}
          <View style={{ alignItems: "flex-start" }}><Button label="Add a reward" onPress={() => setForm({ reward: null })} /></View>
          {ideas.length > 0 && <T kind="heading">Ideas</T>}
          {ideas.length > 0 && <T kind="soft" style={{ marginBottom: 8 }}>Pick one to change it and add it to your shop.</T>}
          <View style={s.row}>{ideas.map((i) => <Button key={i.name} label={i.name} onPress={() => setForm({ reward: null, from: i })} />)}</View>
          {view.offered.length > 0 && <T kind="heading">Offered to others</T>}
          {view.offered.map((r) => <Row key={r.id} title={r.name} notes={[`For ${personName(r.buyerId)}`, cost(r), ...coming(r)]}>{manage(r)}</Row>)}
          {view.managed?.map((m) => (
            <View key={m.id}>
              <T kind="heading">{`${personName(m.id)}'s shop`}</T>
              <T kind="soft" style={{ marginBottom: 8 }}>You set these up together. They buy and use them by themselves.</T>
              {m.rewards.map((r) => <Row key={r.id} title={r.name} notes={[cost(r), ...coming(r)]}>{manage(r)}</Row>)}
              <View style={{ alignItems: "flex-start" }}><Button label="Add a reward" onPress={() => setForm({ reward: null, shopOf: m.id })} /></View>
            </View>
          ))}
          <View style={[s.row, { marginTop: 16 }]}>
            {hidden.length > 0 && <Button kind="quiet" label={folds.hidden ? "Close hidden rewards" : `Hidden (${hidden.length})`} onPress={() => setFolds({ ...folds, hidden: !folds.hidden })} />}
            {view.purchases.length > 0 && <Button kind="quiet" label={folds.history ? "Close history" : `History (${view.purchases.length})`} onPress={() => setFolds({ ...folds, history: !folds.history })} />}
          </View>
          {folds.hidden && hidden.length > 0 && <T kind="heading">Hidden</T>}
          {folds.hidden && hidden.map((r) => (
            <Row key={r.id} title={r.name} notes={[cost(r), `From ${personName(r.ownerId)}`]}>
              <Button kind="quiet" label="Show" onPress={() => queue(r, "POST", `rewards/${r.id}/hide`, { hidden: false })} />
            </Row>
          ))}
          {folds.history && <T kind="heading">History</T>}
          {folds.history && view.purchases.map((p) => <Row key={p.id} title={p.name} notes={[`${points(p.price)}, bought ${when(p.boughtAt)}, ${ended(p)}`]} />)}
        </>
      )}
    </Page>
  );
}

function RewardForm({ reward, shopOf, from, onClose, onSave }: { reward: Reward | null; shopOf?: string; from?: { name: string; price: number; every: Limit }; onClose: () => void; onSave: (body: RewardBody) => void }) {
  const { state } = useData();
  const me = state!.me;
  const start = reward ?? from;
  const [name, setName] = useState(start?.name ?? "");
  // What was asked for last, or saving another change would call it off
  const [price, setPrice] = useState(String(reward?.next.price?.to ?? start?.price ?? ""));
  const [every, setEvery] = useState<Limit>(reward?.next.every ? reward.next.every.to : (start?.every ?? null));
  const [forId, setForId] = useState(me);
  const [error, setError] = useState("");
  const save = () => {
    const n = Number(price);
    if (!name.trim()) return setError("What's the reward?");
    if (!Number.isInteger(n) || n < 1 || n > 100_000) return setError("The price has to be a whole number of points, from 1 to 100,000.");
    onSave({ id: reward?.id ?? Crypto.randomUUID(), name: name.trim(), price: n, every, ...(reward ? {} : shopOf ? { forId: shopOf, own: true } : { forId }) });
  };
  return (
    <Page title={reward ? "Edit reward" : shopOf ? `Add to ${personName(shopOf)}'s shop` : "Add a reward"} onClose={onClose} footer={<><Button label="Cancel" onPress={onClose} /><Button kind="primary" label="Save" onPress={save} /></>}>
      <Field label="What is it?" value={name} onChangeText={setName} maxLength={80} placeholder="An episode of something" />
      <Field label="Price in points" value={price} onChangeText={setPrice} keyboardType="number-pad" maxLength={6} />
      <Choice<Limit> label="Limit" value={every} onChange={setEvery} options={[[null, "No limit"], ["day", "Once a day"], ["week", "Once a week"], ["month", "Once a month"]]} />
      {!reward && !shopOf && state!.people.length > 1 && <Choice label="Who can buy it?" value={forId} onChange={setForId} options={state!.people.map((p) => [p.id, p.id === me ? "Me" : p.name] as const)} />}
      <T kind="soft">A busy day earns about 100 to 200 points.</T>
      {reward && <T kind="soft">A lower price or a looser limit starts 24 hours after you save it.</T>}
      {!!error && <T kind="error" style={{ marginTop: 10 }}>{error}</T>}
    </Page>
  );
}
