import DateTimePicker, { DateTimePickerAndroid } from "@react-native-community/datetimepicker";
import * as Crypto from "expo-crypto";
import { File } from "expo-file-system";
import { useEffect, useState } from "react";
import { Image, View } from "react-native";
import { Camera } from "./Camera";
import { api, ApiError, change, sendPhoto, useData, type Shot } from "./data";
import type { Start } from "./Incoming";
import { persistNew, startBase, type Proof, type Repeat, type Size, type Step, type Task, type TaskBody } from "./model";
import { peopleBody, PeopleFields } from "./People";
import { busyTimes } from "./phone-calendar";
import { AddPlace } from "./Places";
import { ProofFields, readProof, type ProofDraft } from "./Proofs";
import { Button, Choice, Field, Page, s, T, Tick } from "./ui";
import { daysBetween, dueAgain, opensFrom, timeZone, when } from "./when";
import { computer } from "./platform";

void DateTimePicker;

type DraftStep = Pick<Step, "id" | "title" | "needsPhoto" | "fromPhoto">;
interface Draft extends ProofDraft { title: string; notes: string; due: string | null; startTime?: string | null; startDays?: number; repeat: Repeat | null; size: Size; proof: Proof; standard: string; placeId: string | null; ownerId: string; partnerId: string | null; rotation: string[]; persistent: boolean; steps: DraftStep[] }
type Plan = Omit<Draft, "ownerId" | "partnerId" | "rotation" | "persistent" | "steps"> & { steps: Array<Omit<DraftStep, "id">>; movedFrom?: string };

function pickTime(start: Date, done: (picked: Date) => void) {
  DateTimePickerAndroid.open({
    value: start, mode: "date",
    onChange: (event, day) => {
      if (event.type !== "set" || !day) return;
      DateTimePickerAndroid.open({
        value: start, mode: "time", is24Hour: true,
        onChange: (e, clock) => {
          if (e.type === "set" && clock) done(new Date(day.getFullYear(), day.getMonth(), day.getDate(), clock.getHours(), clock.getMinutes()));
        },
      });
    },
  });
}

const clockOf = (d: Date) => [d.getHours(), d.getMinutes()].map((n) => String(n).padStart(2, "0")).join(":");
const pickDue = (from: string | null, done: (iso: string) => void) => pickTime(from ? new Date(from) : new Date(new Date().setHours(18, 0, 0, 0)), (d) => done(d.toISOString()));

/** Edit a task, or add one, filled in from `copy` or planned from `start` if there is one. */
export function Editor({ task, copy, start, onClose }: { task: Task | null; copy: Task | null; start?: Start; onClose: () => void }) {
  const { state } = useData();
  const me = state!.me;
  const blank: Draft = { title: "", notes: "", due: null, repeat: null, size: "small", proof: "none", standard: "", placeId: null, ownerId: me, partnerId: state!.settings.partnerId ?? null, rotation: [], persistent: persistNew(state!.settings), steps: [] };
  const [draft, setDraft] = useState<Draft | null>(() => {
    if (task) return { ...task, placeId: task.place?.id ?? null, tagId: task.tag?.id ?? null };
    if (!copy) return null;
    return {
      ...copy, due: dueAgain(copy.due, copy.repeat), steps: copy.steps.map((x) => ({ id: Crypto.randomUUID(), title: x.title, needsPhoto: x.needsPhoto, fromPhoto: false })),
      // A place that someone else saved can only be used in their tasks
      placeId: state!.places.find((p) => p.id === copy.place?.id)?.id ?? null,
      tagId: state!.tags?.find((t) => t.id === copy.tag?.id)?.id ?? null,
    };
  });
  const [words, setWords] = useState(start?.words ?? "");
  const [photo, setPhoto] = useState<Shot | null>(start?.photo ?? null);
  const [camera, setCamera] = useState(false);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  /** Shown by the start itself, as the end of the page is out of view then. */
  const [startError, setStartError] = useState("");
  /** The due time the planner chose, and the one it moved from because of the phone's calendar. */
  const [moved, setMoved] = useState<{ from: string; to: string } | null>(null);
  const set = (part: Partial<Draft>) => setDraft((d) => ({ ...(d ?? blank), ...part }));

  const plan = async () => {
    if (!words.trim() && !photo) return setError("What needs doing?");
    setBusy(true);
    setError("");
    try {
      // Without a connection this fails within seconds, where the plan is given minutes
      await api("GET", "tasks");
      const p = await api<Plan>("POST", "plan", { description: words.trim(), proofs: computer ? ["timer"] : ["tag", "health", "timer"], timeZone: timeZone(), photo: photo ? await new File(photo.uri).base64() : null, busy: await busyTimes() });
      setMoved(p.movedFrom && p.due ? { from: p.movedFrom, to: p.due } : null);
      setDraft({ ...blank, ...p, steps: p.steps.map((x) => ({ ...x, id: Crypto.randomUUID() })) });
    } catch (e) {
      setError(e instanceof ApiError && e.status === 0 ? "Planning needs a connection to your server. Try again when you have one, or add it by hand." : (e as Error).message);
    }
    setBusy(false);
  };
  useEffect(() => {
    if (start?.plan) void plan();
  }, []);
  const byHand = () => {
    const text = words.trim();
    setError("");
    // What doesn't fit in the title goes in the notes
    setDraft({ ...blank, title: text.split("\n")[0]!.slice(0, 120), notes: text.length > 120 || text.includes("\n") ? text.slice(0, 1000) : "" });
  };

  if (camera) return <Camera title="How it looks now" cameraOnly={state!.settings.cameraOnly} onClose={() => setCamera(false)} onUse={(shot) => { setPhoto(shot); setCamera(false); }} />;
  if (adding) return <AddPlace onClose={(id) => { setAdding(false); if (id) set({ placeId: id }); }} />;

  if (!draft) {
    return (
      <Page
        title="Add task"
        onClose={onClose}
        footer={
          <>
            <Button label="By hand" disabled={busy} onPress={byHand} />
            <Button kind="primary" label={busy ? "Planning…" : "Plan it"} busy={busy} onPress={() => void plan()} />
          </>
        }
      >
        <Field label="What needs doing?" value={words} onChangeText={setWords} multiline maxLength={2000} autoFocus={!start?.plan} style={{ minHeight: 130 }} placeholder="Clean the kitchen properly every Sunday evening, including the oven" />
        {photo ? (
          <View style={[s.row, { marginBottom: 12 }]}>
            <Image source={{ uri: photo.uri }} style={{ width: 110, height: 82, borderRadius: 8 }} accessibilityLabel="How it looks now" />
            <Button kind="quiet" label="Remove" onPress={() => setPhoto(null)} />
          </View>
        ) : (
          <View style={{ marginBottom: 12, alignItems: "flex-start" }}><Button label="Add a photo of how it looks now" onPress={() => setCamera(true)} /></View>
        )}
        {!!start?.note && <T style={{ marginBottom: 12 }}>{start.note}</T>}
        <T kind="soft">Say it however you like. You'll see the due time, steps and checks before it's saved.</T>
        {!!error && <T kind="error" style={{ marginTop: 10 }}>{error}</T>}
      </Page>
    );
  }

  const save = async () => {
    const title = draft.title.trim();
    if (!title) return setError("What needs doing?");
    if (draft.repeat && !draft.due) return setError("Pick when it's first due, so it can repeat from then.");
    const startTime = (draft.due && draft.startTime) || null;
    if (draft.proof === "place" && !draft.placeId) return setError("Pick where to be.");
    const proof = readProof(draft.proof, draft);
    if ("problem" in proof) return setError(proof.problem);
    // A step that now asks for different proof is a new one, as its old photo doesn't answer it
    const steps = draft.steps.filter((x) => x.title.trim()).map((x) => {
      const was = task?.steps.find((o) => o.id === x.id);
      const id = was && x.needsPhoto && (!was.needsPhoto || was.title !== x.title.trim()) ? Crypto.randomUUID() : x.id;
      return { id, title: x.title.trim(), needsPhoto: x.needsPhoto, fromPhoto: x.fromPhoto };
    });
    const body: TaskBody = {
      id: task?.id ?? Crypto.randomUUID(), title, notes: draft.notes.trim(), due: draft.due, startTime, startDays: startTime ? (draft.startDays ?? 0) : 0, repeat: draft.repeat, size: draft.size, proof: draft.proof,
      standard: draft.standard.trim(), placeId: draft.proof === "place" ? draft.placeId : null, ...peopleBody(draft, task, me), persistent: draft.persistent, timeZone: timeZone(), steps, ...proof.fields,
    };
    change(body, task ? "PUT" : "POST", task ? `tasks/${task.id}` : "tasks", body);
    onClose();
    // They've taken the before photo already
    if (!task && photo && body.proof === "before_after" && body.ownerId === me) await sendPhoto(body, "photos/before", photo);
  };
  // Put off, it still opens when it did
  const startsBy = task?.due && task.due === draft.due ? startBase(task) : draft.due;
  const opens = opensFrom(startsBy, draft.startTime, draft.startDays);
  const pickStart = () => {
    const by = new Date(startsBy!);
    pickTime(opens ? new Date(opens) : new Date(new Date(by).setHours(6, 0, 0, 0)), (start) => {
      const startDays = daysBetween(start, by);
      if (start >= by) return setStartError(startsBy === draft.due ? "The start has to be before it's due." : `The start has to be before ${when(by)}, when it was due before it was put off.`);
      if (startDays > 3650) return setStartError("That start is too long before it's due.");
      setStartError("");
      set({ startTime: clockOf(start), startDays });
    });
  };
  const step = (id: string, part: Partial<DraftStep>) => set({ steps: draft.steps.map((x) => (x.id === id ? { ...x, ...part } : x)) });
  const places = [...state!.places];
  if (task?.place && !places.some((p) => p.id === task.place!.id)) places.push(task.place);

  return (
    <Page title={task ? "Edit task" : copy ? "Duplicate task" : "Check the plan"} onClose={onClose} footer={<><Button label="Cancel" onPress={onClose} /><Button kind="primary" label={!task && state!.settings.lockNew ? "Save and lock" : "Save"} onPress={() => void save()} /></>}>
      <Field label="What needs doing?" value={draft.title} onChangeText={(title) => set({ title })} maxLength={120} />
      <Field label="Notes" value={draft.notes} onChangeText={(notes) => set({ notes })} multiline maxLength={1000} />
      {state!.people.length > 1 && <Choice label="For" value={draft.ownerId} onChange={(ownerId) => set({ ownerId })} options={state!.people.map((p) => [p.id, p.id === me ? "Me" : p.name] as const)} />}
      <View style={s.field}>
        <T kind="soft">Due</T>
        <View style={s.row}>
          <Button label={draft.due ? when(draft.due) : "Pick a time"} onPress={() => pickDue(draft.due, (due) => { setStartError(""); set({ due }); })} />
          {draft.due && <Button kind="quiet" label="Clear" onPress={() => set({ due: null })} />}
        </View>
        {moved && draft.due === moved.to && <T kind="soft">{`You're busy ${when(moved.from)}, so it's planned around that.`}</T>}
      </View>
      {draft.due && (
        <View style={s.field}>
          <T kind="soft">Start</T>
          <View style={s.row}>
            <Button label={opens ? when(opens) : "Pick a start"} onPress={pickStart} />
            {opens && <Button kind="quiet" label="Clear" onPress={() => { setStartError(""); set({ startTime: null, startDays: 0 }); }} />}
          </View>
          {opens && <T kind="soft">{`It waits under "Coming up", and can't be done before then.${draft.repeat ? " Each repeat starts as long before it's due." : ""}`}</T>}
          {!!startError && <T kind="error">{startError}</T>}
        </View>
      )}
      <Choice<Repeat | null> label="Repeats" value={draft.repeat} onChange={(repeat) => set({ repeat })} options={[[null, "Just once"], ["daily", "Every day"], ["weekdays", "Weekdays"], ["weekly", "Every week"], ["fortnightly", "Every two weeks"], ["monthly", "Every month"]]} />
      <PeopleFields draft={draft} onChange={set} />
      <View style={{ marginBottom: 10 }}><Tick label="Keep reminding me until it's done" checked={draft.persistent} onChange={(persistent) => set({ persistent })} /></View>
      <Choice<Size> label="How big is it?" value={draft.size} onChange={(size) => set({ size })} options={[["tiny", "Tiny, 10"], ["small", "Small, 20"], ["medium", "Medium, 30"], ["large", "Large, 50"], ["huge", "Huge, 80"]]} />
      <Choice<Proof> label="How is it checked?" value={draft.proof} onChange={(proof) => set({ proof })} options={[["none", "I tick it off"], ["photo", "A photo when it's done"], ["before_after", "Before and after photos"], ["place", "Being there"], ["timer", "Staying on it for a set time"], ["tag", "Tapping an NFC tag"], ["health", "Steps, exercise or sleep"]]} />
      {(draft.proof === "photo" || draft.proof === "before_after") && <Field label="What must the photo show?" value={draft.standard} onChangeText={(standard) => set({ standard })} multiline maxLength={500} />}
      {draft.proof === "place" && (
        <View>
          {places.length > 0 && <Choice label="Where?" value={draft.placeId} onChange={(placeId) => set({ placeId })} options={places.map((p) => [p.id, p.name] as const)} />}
          <View style={{ alignItems: "flex-start", marginBottom: 16 }}><Button label="Add a place" onPress={() => setAdding(true)} /></View>
        </View>
      )}
      <ProofFields key={draft.proof} proof={draft.proof} draft={draft} own={task?.tag ?? null} tags={state!.tags ?? []} set={set} />
      <T kind="soft">Steps. Tick "Photo" for steps you want checked.</T>
      {draft.steps.map((x, i) => (
        <View key={x.id} style={{ marginTop: 10 }}>
          <Field label={`Step ${i + 1}`} value={x.title} onChangeText={(title) => step(x.id, { title })} maxLength={200} style={{ marginBottom: -10 }} />
          <View style={[s.row, { justifyContent: "space-between" }]}>
            <View style={{ flex: 1 }}><Tick label="Photo" checked={x.needsPhoto} onChange={(needsPhoto) => step(x.id, { needsPhoto })} /></View>
            <Button kind="quiet" label="Remove" onPress={() => set({ steps: draft.steps.filter((o) => o.id !== x.id) })} />
          </View>
        </View>
      ))}
      <View style={{ alignItems: "flex-start", marginTop: 10 }}><Button label="Add a step" onPress={() => set({ steps: [...draft.steps, { id: Crypto.randomUUID(), title: "", needsPhoto: false, fromPhoto: false }] })} /></View>
      {!!error && <T kind="error" style={{ marginTop: 12 }}>{error}</T>}
    </Page>
  );
}
