// Accountability partners and taking turns: what's shown about them, and their fields in the editor.

import { useState } from "react";
import { Alert, View } from "react-native";
import { api, change, personName, setState, useData } from "./data";
import type { OthersTurn, PartnerAsk, PartnerTask, State, Task, TaskBody } from "./model";
import { Button, Choice, Linked, s, T, Tick, useTheme } from "./ui";
import { when } from "./when";

function TurnText({ task }: { task: Pick<Task, "rotation" | "ownerId"> }) {
  const { state } = useData();
  // A list kept from before there were turns doesn't have them
  const at = task.rotation?.indexOf(task.ownerId) ?? -1;
  if (at === -1) return null;
  const whose = task.ownerId === state?.me ? "Your" : `${personName(task.ownerId)}'s`;
  return <T kind="soft">{`${whose} turn. Next: ${personName(task.rotation[(at + 1) % task.rotation.length]!)}.`}</T>;
}

/** On a task's own card: whose turn it is, and who the partner is. */
export const PeopleLines = ({ task }: { task: Task }) => (
  <>
    <TurnText task={task} />
    {task.partnerId && <T kind="soft">{`Accountability partner: ${personName(task.partnerId)}`}</T>}
  </>
);

function Due({ due }: { due: string | null }) {
  const late = due !== null && Date.parse(due) < Date.now();
  return <T kind={late ? "error" : "soft"} style={{ fontSize: 14 }}>{due ? `Due ${when(due)}` : "No due time"}</T>;
}

/** Someone else's task that this person is the partner for. */
export function PartnerCard({ task }: { task: PartnerTask }) {
  const c = useTheme();
  const post = (action: string) => change(task, "POST", `tasks/${task.id}/${action}`, { asked: task.unlockAsked });
  const stepDown = () => Alert.alert("Step down?", `You'll no longer be the partner for "${task.title}". Unlocking it will then take 24 hours.`, [{ text: "Cancel", style: "cancel" }, { text: "Step down", onPress: () => post("stepdown") }]);
  return (
    <View style={[s.card, { backgroundColor: c.card, borderColor: c.line }]}>
      <T kind="name"><Linked>{task.title}</Linked></T>
      <T kind="soft"><Due due={task.due} />{`, for ${personName(task.ownerId)}${task.locked ? ", locked" : ""}, ${task.points} points`}</T>
      {task.unlockAsked && <T>{`${personName(task.creatorId)} asks to unlock this. Unlocked, it can be changed, put off or deleted.`}</T>}
      {task.unlockAsked && (
        <View style={s.row}>
          <Button kind="primary" label="Unlock it" onPress={() => post("agree")} />
          <Button label="Keep it locked" onPress={() => post("decline")} />
        </View>
      )}
      <View style={[s.row, { justifyContent: "flex-end" }]}><Button kind="quiet" label="Step down" onPress={stepDown} /></View>
    </View>
  );
}

/** What a person's own request says, while it's waiting for an answer. */
export const askedText = (ask: PartnerAsk) => `You've asked ${personName(ask.partnerId)} ${ask.toId === ask.partnerId ? "to agree that you stop trusting them" : ask.toId ? `to agree to ${personName(ask.toId)} as your partner` : "to agree to no longer be your partner"}. Until they do, nothing changes.`;

/** Someone who trusts this person as their partner, and what they ask, if anything. */
export function TrustCard({ id, ask, onSee }: { id: string; ask: PartnerAsk | undefined; onSee: () => void }) {
  const c = useTheme();
  const name = personName(id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const post = async (action: string) => {
    setBusy(true);
    setError("");
    try {
      setState(await api<State>("POST", `partners/${id}/${action}`, { asked: ask?.askedAt }));
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  const stepDown = () => Alert.alert("Step down?", `You'll no longer see ${name}'s tasks and progress. Tasks you're already the partner for stay with you.`, [{ text: "Cancel", style: "cancel" }, { text: "Step down", onPress: () => void post("stepdown") }]);
  return (
    <View style={[s.card, { backgroundColor: c.card, borderColor: c.line }]}>
      <T kind="name">{name}</T>
      <T kind="soft">Trusts you as their partner</T>
      {ask && <T>{`${name} ${ask.toId === ask.partnerId ? "asks to stop trusting you as their partner. You'd no longer see their tasks and progress." : ask.toId ? `asks to have ${personName(ask.toId)} as their partner instead of you${ask.trusted ? "" : `, without trusting them. They could then drop ${personName(ask.toId)} without anyone agreeing`}.` : "asks to have no partner any more."}`}</T>}
      {!!error && <T kind="error">{error}</T>}
      {ask && (
        <View style={s.row}>
          <Button kind="primary" label="Agree" disabled={busy} onPress={() => void post("agree")} />
          <Button label="Don't agree" disabled={busy} onPress={() => void post("decline")} />
        </View>
      )}
      <View style={s.row}>
        <Button label="See tasks and progress" onPress={onSee} />
        <Button kind="quiet" label="Step down" disabled={busy} onPress={stepDown} />
      </View>
    </View>
  );
}

/** A task this person takes turns at, while it's someone else's turn. */
export function OthersTurnCard({ task }: { task: OthersTurn }) {
  const c = useTheme();
  return (
    <View style={[s.card, { backgroundColor: c.card, borderColor: c.line }]}>
      <T kind="name"><Linked>{task.title}</Linked></T>
      <Due due={task.due} />
      <TurnText task={task} />
    </View>
  );
}

interface Draft { ownerId: string; repeat: Task["repeat"]; partnerId: string | null; rotation: string[] }

/** The draft's turns and partner as the rest of it allows: turns need repeats, and a partner is neither owner nor taking turns. */
function settle({ ownerId, repeat, partnerId, rotation }: Draft, me: string) {
  const turns = repeat && rotation?.length ? (rotation.includes(ownerId) ? rotation : [...rotation, ownerId]) : [];
  const barred = (id: string) => id === me || id === ownerId || turns.includes(id);
  return { turns, partnerId: partnerId && !barred(partnerId) ? partnerId : null, barred };
}

/** The editor's fields for them. */
export function PeopleFields({ draft, onChange }: { draft: Draft; onChange: (part: Partial<Draft>) => void }) {
  const { state } = useData();
  const { me, people } = state!;
  const { turns, partnerId, barred } = settle(draft, me);
  if (people.length < 2) return null;
  const toggle = (id: string, on: boolean) => {
    const next = on ? [...(turns.length ? turns : [draft.ownerId]), id] : turns.filter((p) => p !== id);
    onChange({ rotation: next.length > 1 ? next : [] });
  };
  const at = turns.indexOf(draft.ownerId);
  const line = [...turns.slice(at), ...turns.slice(0, at)].map(personName).join(", then ").replace(/^you,/, "You,");
  const able = people.filter((p) => !barred(p.id));
  return (
    <>
      {draft.repeat && (
        <View style={s.field}>
          <T kind="soft">Take turns with (optional), in the order you tick them</T>
          {people.filter((p) => p.id !== draft.ownerId).map((p) => <Tick key={p.id} label={p.id === me ? "Me" : p.name} checked={turns.includes(p.id)} onChange={(on) => toggle(p.id, on)} />)}
          {turns.length > 0 && <T kind="soft" accessibilityLiveRegion="polite">{`${line}, and round again. Doing it passes the turn on. Missing or skipping it doesn't.`}</T>}
        </View>
      )}
      {able.length > 0 && (
        <View>
          <Choice<string | null> label="Accountability partner" value={partnerId} onChange={(id) => onChange({ partnerId: id })} options={[[null, "Nobody"], ...able.map((p) => [p.id, p.name] as const)]} />
          {partnerId && <T kind="soft" style={{ marginTop: -8, marginBottom: 16 }}>Once it's locked, they're told if it's missed, and have to agree before it can be unlocked. They don't see notes, photos, steps or places.</T>}
        </View>
      )}
    </>
  );
}

/**
 * What to save of them. When editing, only what was changed: the turn may have moved, or the partner stepped down, since
 * this phone last heard.
 */
export function peopleBody(draft: Draft, was: Task | null, me: string): Pick<TaskBody, "ownerId" | "partnerId" | "rotation"> {
  const { turns, partnerId } = settle(draft, me);
  if (!was) return { ownerId: draft.ownerId, partnerId, rotation: turns };
  const partner = partnerId === (was.partnerId ?? null) ? {} : { partnerId };
  const before = was.rotation ?? [];
  if (!before.length && !turns.length) return { ownerId: draft.ownerId, ...partner };
  const moved = draft.ownerId !== was.ownerId;
  return { ...partner, ...(moved ? { ownerId: draft.ownerId } : {}), ...(moved || turns.join() !== before.join() ? { rotation: turns } : {}) };
}
