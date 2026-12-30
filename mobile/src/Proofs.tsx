import { useEffect, useState } from "react";
import { Alert, View } from "react-native";
import { timerEnds } from "./amounts";
import { api, change, prove, setState, snapshot } from "./data";
import type { ExtraInput, Proof, State, Tag, Task } from "./model";
import { goalReached, readTag, stopReading } from "./evidence";
import { remind } from "./reminders";
import { Button, Choice, Field, Page, s, T } from "./ui";
import { computer } from "./platform";

const clock = (ms: number) => {
  const left = Math.max(0, Math.ceil(ms / 1000)), two = (n: number) => String(n).padStart(2, "0");
  return `${left >= 3600 ? `${Math.floor(left / 3600)}:` : ""}${two(Math.floor(left / 60) % 60)}:${two(left % 60)}`;
};

/** Start, stop and finish a timer. It runs from when it was started, whether or not the app is open. */
export function TimerButtons({ task, blocked, during }: { task: Task; blocked: boolean; during: (message: string, work: () => Promise<void>) => Promise<void> }) {
  const [, tick] = useState(0);
  const ends = timerEnds(task), over = ends !== null && ends <= Date.now();
  useEffect(() => {
    if (ends === null || over) return;
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [ends, over]);
  const set = (running: boolean) => {
    change(task, "POST", `tasks/${task.id}/timer`, { running });
    // Now, not once the server has answered: the app may be closed straight away
    void remind(snapshot().view!).catch((e: unknown) => console.warn("Reminders:", e));
  };
  const stop = () => Alert.alert("Stop the timer?", "Next time, it starts again from the beginning.", [{ text: "Keep going", style: "cancel" }, { text: "Stop", onPress: () => set(false) }]);
  if (ends === null) return <Button kind="primary" label="Start" onPress={() => set(true)} />;
  if (!over) {
    return (
      <>
        <T accessibilityRole="timer" style={{ fontSize: 22, fontWeight: "600", fontVariant: ["tabular-nums"] }}>{clock(ends - Date.now())}</T>
        <Button label="Stop" onPress={stop} />
      </>
    );
  }
  const ran = () => Math.floor((Date.now() - Date.parse(task.timerAt!)) / 1000);
  return (
    <>
      <T kind="soft" accessibilityLiveRegion="polite">{blocked ? "Time's up. Steps still need a photo" : "Time's up"}</T>
      {!blocked && <Button kind="primary" label="Finish" onPress={() => void during("Finishing…", () => prove(task, "timer", String(ran())))} />}
    </>
  );
}

/** Finish a task by tapping its tag or reaching its goal. */
export function ProofButton({ task, during }: { task: Task; during: (message: string, work: () => Promise<void>) => Promise<void> }) {
  const [reading, setReading] = useState(false);
  useEffect(() => (reading ? stopReading : undefined), [reading]);
  const tap = async () => {
    setReading(true);
    try {
      const id = await readTag();
      if (id === null) return;
      // Someone else's tag is known here only by name, so then the server has to compare them
      if (task.tag?.id && id !== task.tag.id) throw new Error(`That's a different tag. Tap ${task.tag.name}.`);
      await prove(task, "tag", id);
    } finally {
      setReading(false);
    }
  };
  if (task.proof === "health") return <Button kind="primary" label="Check my goal" onPress={() => void during("Checking Health Connect…", async () => prove(task, "health", await goalReached(task)))} />;
  return (
    <>
      <Button kind="primary" label="Tap the tag" onPress={() => void during("", tap)} />
      {reading && (
        <Page title="Tap the tag" onClose={stopReading}>
          <T accessibilityLiveRegion="polite">{`Hold the back of your phone to "${task.tag?.name}".`}</T>
        </Page>
      )}
    </>
  );
}

/** Save a tag by tapping it and naming it. */
export function AddTag({ onClose }: { onClose: (id?: string) => void }) {
  const [id, setId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let open = true;
    readTag().then((found) => { if (open) setId(found); }, (e: Error) => { if (open) setError(e.message); });
    return () => {
      open = false;
      stopReading();
    };
  }, [attempt]);
  const save = async () => {
    if (!name.trim()) return setError("Give the tag a name.");
    setBusy(true);
    setError("");
    try {
      setState(await api<State>("POST", "tags", { id, name: name.trim() }));
      onClose(id!);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Page title="Add a tag" onClose={() => onClose()} footer={id && <Button kind="primary" label="Add" busy={busy} onPress={() => void save()} />}>
      {id ? (
        <Field label="Name" value={name} onChangeText={setName} maxLength={60} autoFocus placeholder="Pill box" />
      ) : (
        <T accessibilityLiveRegion="polite">Hold the back of your phone to the tag. Any plain NFC tag or sticker works, and nothing on it is changed.</T>
      )}
      {!!error && <T kind="error" style={{ marginTop: 10 }}>{error}</T>}
      {!!error && !id && <View style={{ alignItems: "flex-start", marginTop: 10 }}><Button label="Try again" onPress={() => { setError(""); setAttempt(attempt + 1); }} /></View>}
    </Page>
  );
}

/** The person's saved tags, in the settings. */
export function TagList({ tags, busy, onRemove }: { tags: Tag[]; busy: boolean; onRemove: (tag: Tag) => void }) {
  const [adding, setAdding] = useState(false);
  return (
    <>
      <T kind="heading">NFC tags</T>
      {tags.map((t) => (
        <View key={t.id} style={[s.row, { justifyContent: "space-between" }]}>
          <T style={{ flex: 1 }}>{t.name}</T>
          <Button kind="quiet" label="Remove" disabled={busy} onPress={() => onRemove(t)} />
        </View>
      ))}
      {computer ? <T kind="soft">Add tags on your phone.</T> : <View style={{ alignItems: "flex-start" }}><Button label="Add a tag" onPress={() => setAdding(true)} /></View>}
      {adding && <AddTag onClose={() => setAdding(false)} />}
    </>
  );
}

// ---- In the editor ----

type Goal = NonNullable<ExtraInput["goal"]>;
export type ProofDraft = Partial<Pick<ExtraInput, "goal" | "minutes">> & { tagId?: string | null };
/** Sleep is easier to think of in hours. */
const perUnit = (what: string) => (what === "sleep" ? 60 : 1);
const USUAL: Record<Goal["what"], number> = { steps: 8000, exercise: 30, sleep: 480 };
const NEW_GOAL: Goal = { what: "steps", amount: USUAL.steps };
const NEW_MINUTES = 25;

/** What the server is to get for a kind of proof, or what's missing. */
export function readProof(proof: Proof, d: ProofDraft): { problem: string } | { fields: Required<ProofDraft> } {
  const goal = d.goal ?? NEW_GOAL, minutes = d.minutes ?? NEW_MINUTES;
  if (proof === "tag" && !d.tagId) return { problem: "Pick a tag to tap." };
  if (proof === "health" && !(goal.amount >= 1 && goal.amount <= 100_000)) return { problem: "Set a goal to reach." };
  if (proof === "timer" && !(minutes >= 1 && minutes <= 600)) return { problem: "Pick how long to stay on it, up to 600 minutes." };
  return { fields: { tagId: proof === "tag" ? d.tagId! : null, goal: proof === "health" ? goal : null, minutes: proof === "timer" ? minutes : null } };
}

function Amount({ label, value, onChange }: { label: string; value: number; onChange: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  return <Field label={label} value={text} keyboardType="decimal-pad" maxLength={6} onChangeText={(t) => { setText(t); onChange(Number(t.replace(",", ".")) || 0); }} />;
}

export function ProofFields({ proof, draft, own, tags, set }: { proof: Proof; draft: ProofDraft; own: Tag | null; tags: Tag[]; set: (part: ProofDraft) => void }) {
  const [adding, setAdding] = useState(false);
  if (proof === "timer") return <Amount label="How many minutes?" value={draft.minutes ?? NEW_MINUTES} onChange={(n) => set({ minutes: Math.round(n) })} />;
  if (proof === "health") {
    const goal = draft.goal ?? NEW_GOAL;
    return (
      <View>
        <Choice<Goal["what"]> label="Goal" value={goal.what} onChange={(what) => set({ goal: { what, amount: USUAL[what] } })} options={[["steps", "Steps"], ["exercise", "Exercise"], ["sleep", "Sleep"]]} />
        <Amount key={goal.what} label={{ steps: "How many steps?", exercise: "How many minutes?", sleep: "How many hours?" }[goal.what]} value={goal.amount / perUnit(goal.what)} onChange={(n) => set({ goal: { what: goal.what, amount: Math.round(n * perUnit(goal.what)) } })} />
      </View>
    );
  }
  if (proof !== "tag") return null;
  // The task's own stays, even if it's no longer on the list
  const all = own?.id && !tags.some((t) => t.id === own.id) ? [...tags, own] : tags;
  return (
    <View>
      {all.length > 0 && <Choice label="Which tag?" value={draft.tagId ?? null} onChange={(tagId) => set({ tagId })} options={all.map((t) => [t.id, t.name] as const)} />}
      {computer ? <T kind="soft" style={{ marginBottom: 16 }}>Add tags on your phone.</T> : <View style={{ alignItems: "flex-start", marginBottom: 16 }}><Button label="Add a tag" onPress={() => setAdding(true)} /></View>}
      {adding && <AddTag onClose={(tagId) => { setAdding(false); if (tagId) set({ tagId }); }} />}
    </View>
  );
}
