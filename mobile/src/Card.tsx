import { useState } from "react";
import { Alert, Image, Pressable, View } from "react-native";
import { asks } from "./amounts";
import { api, change, isManaged, isMine, personName, setState, snapshot, sync } from "./data";
import { position } from "./location";
import { early, photoProof, snoozes, type Photo, type State, type Step, type Task } from "./model";
import { PeopleLines } from "./People";
import { Snooze } from "./Snooze";
import { ProofButton, TimerButtons } from "./Proofs";
import { Button, Linked, Page, s, T, Tick, useTheme } from "./ui";
import { when } from "./when";
import { computer, device } from "./platform";

/** A computer's screen or file, or a phone's camera. */
const take = computer ? "Add" : "Take";

export const REPEATS = { daily: "every day", weekdays: "every weekday", weekly: "every week", fortnightly: "every two weeks", monthly: "every month" };
const SOURCES = { camera: "taken in the app", screenshot: "screenshot", existing: "existing photo" };
const sourceOf = (p: Photo) => (p.source ? SOURCES[p.source] : "unknown source") + (p.verified ? ", verified phone" : "");

const confirm = (title: string, message: string, yes: string, then: () => void) => Alert.alert(title, message, [{ text: "Cancel", style: "cancel" }, { text: yes, onPress: then }]);

export interface Actions {
  edit(task: Task): void;
  duplicate(task: Task): void;
  take(task: Task, slot: string, title: string): void;
}

function Meta({ task }: { task: Task }) {
  const late = task.status === "open" && task.due !== null && Date.parse(task.due) < Date.now();
  const parts = [
    task.repeat && REPEATS[task.repeat],
    !isMine(task) ? `for ${personName(task.ownerId)}` : !isManaged(task) ? `from ${personName(task.creatorId)}` : null,
    task.status === "open" && task.locked && (task.unlockAsked ? `waiting for ${personName(task.partnerId ?? "")} to agree to unlock it` : task.unlockAt ? `unlocks ${when(task.unlockAt)}` : "locked"),
    task.run > 1 && `${task.run} in a row`,
  ].filter(Boolean);
  if (!task.due && !parts.length) return null;
  const line = parts.join(", ");
  return (
    <T kind="soft">
      {task.due && <T kind={late ? "error" : "soft"} style={{ fontSize: 14 }}>{`Due ${when(task.due)}`}</T>}
      {task.due && line ? `, ${line}` : line.charAt(0).toUpperCase() + line.slice(1)}
    </T>
  );
}

function Picture({ photo, label, size }: { photo: Photo; label: string; size?: number }) {
  const [open, setOpen] = useState(false);
  const c = useTheme();
  const source = { uri: photo.uri ?? `${snapshot().server}/api/photos/${photo.id}` };
  return (
    <>
      <Pressable accessibilityRole="imagebutton" accessibilityLabel={label} onPress={() => setOpen(true)}>
        <Image source={source} style={[{ borderRadius: 10, backgroundColor: c.line }, size ? { width: size, height: size } : { width: "100%", aspectRatio: 4 / 3 }]} />
      </Pressable>
      {open && (
        <Page title={label} onClose={() => setOpen(false)}>
          <Image source={source} style={{ width: "100%", aspectRatio: 3 / 4 }} resizeMode="contain" />
        </Page>
      )}
    </>
  );
}

function Verdict({ photo, pass = "Passed.", fail = "Not done yet." }: { photo: Photo; pass?: string; fail?: string }) {
  const { offline, state } = snapshot();
  if (photo.uri) return <T kind="soft">{offline ? `Saved on this ${device}. It will be sent and checked when you're back online.` : "Sending photo…"}</T>;
  if (!photo.check) return <T kind="soft">{state?.problem ? `Waiting to be checked. ${state.problem}` : "Checking your photo…"}</T>;
  const ok = photo.check.verdict === "pass";
  return (
    <View>
      <T><T kind={ok ? "good" : "error"} style={{ fontWeight: "700", fontSize: 16 }}>{ok ? pass : fail}</T>{` ${photo.check.reason}`}</T>
      {!ok && photo.check.missing.map((m, i) => <T key={i}>{`•  ${m}`}</T>)}
    </View>
  );
}

function StepRow({ task, step, actions, busy }: { task: Task; step: Step; actions: Actions; busy: boolean }) {
  const canTake = step.needsPhoto && isMine(task) && task.status === "open" && !step.done && !early(task) && (!step.photo || step.photo.check !== null) && (task.proof !== "before_after" || task.before !== null);
  return (
    <View>
      <Tick label={step.title} checked={step.done} disabled={step.needsPhoto || !isMine(task) || task.status !== "open" || busy} onChange={(done) => change(task, "POST", `tasks/${task.id}/steps/${step.id}`, { done })} />
      {step.needsPhoto && (
        <View style={{ flexDirection: "row", gap: 10, marginLeft: 36, marginBottom: 8 }}>
          {step.photo && <Picture photo={step.photo} label={`Photo of ${step.title}`} size={72} />}
          <View style={{ flex: 1, gap: 6, alignItems: "flex-start" }}>
            {step.photo && <T kind="soft">{`Photo: ${sourceOf(step.photo)}`}</T>}
            {step.photo && <Verdict photo={step.photo} />}
            {!step.photo && !step.done && !canTake && <T kind="soft">Needs a photo</T>}
            {canTake && <Button label={step.photo ? "Retake step photo" : "Take step photo"} disabled={busy} onPress={() => actions.take(task, `steps/${step.id}/photo`, step.title)} />}
          </View>
        </View>
      )}
    </View>
  );
}

export function Card({ task, actions }: { task: Task; actions: Actions }) {
  const c = useTheme();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [snoozing, setSnoozing] = useState(false);
  const mine = isMine(task), managed = isManaged(task), open = task.status === "open";
  const post = (action: string, body?: unknown) => {
    setError("");
    change(task, "POST", `tasks/${task.id}/${action}`, body);
  };
  const during = async (message: string, work: () => Promise<void>) => {
    setBusy(message);
    setError("");
    try {
      await work();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy("");
  };
  const breakDown = () => {
    const go = () =>
      void during("Working out the steps…", async () => {
        // The server needs what's been done so far to work out the rest
        await sync();
        setState(await api<State>("POST", `tasks/${task.id}/breakdown`));
      });
    if (task.steps.some((x) => !x.done)) confirm("New steps?", "The steps you haven't ticked will be replaced.", "Replace", go);
    else go();
  };
  const remove = () => confirm(`Delete "${task.title}"?`, open && task.repeat ? "It will stop repeating." : "Its photos are deleted too.", "Delete", () => change(task, "DELETE", `tasks/${task.id}`));

  const inTurns = task.rotation?.length > 0;
  const handBack = () => inTurns
    ? confirm("Stop taking turns?", `"${task.title}" goes to the next person.`, "Stop", () => post("handback"))
    : confirm("Hand it back?", `"${task.title}" goes back to ${personName(task.creatorId)}.`, "Hand back", () => post("handback"));

  const needsStepPhoto = task.steps.some((x) => x.needsPhoto && !x.done && (!x.photo || x.photo.check !== null));
  const needsBefore = task.proof === "before_after" && !task.after && (!task.before || task.before.check?.verdict === "fail");
  const main = () => {
    if (!mine) return <T kind="soft">{task.timerAt || task.before || task.after || task.steps.some((x) => x.done || x.photo) ? "Started" : "Not started yet"}</T>;
    if (busy) return <T kind="soft" accessibilityLiveRegion="polite">{busy}</T>;
    if (early(task)) return <T kind="soft">{`Opens ${when(task.opensAt!)}`}</T>;
    if (task.proof === "timer") return <TimerButtons task={task} blocked={task.steps.some((x) => x.needsPhoto && !x.done)} during={during} />;
    if (needsBefore) return <Button kind="primary" label={task.before ? "Retake before photo" : `${take} before photo`} onPress={() => actions.take(task, "photos/before", "Before photo")} />;
    if (needsStepPhoto || (!photoProof(task) && task.steps.some((x) => x.needsPhoto && !x.done))) return <T kind="soft">Steps still need a photo</T>;
    if (task.proof === "none") return <Button kind="primary" label="Done" onPress={() => post("done")} />;
    if (computer && ["tag", "health", "place"].includes(task.proof)) return <T kind="soft">Finish this one on your phone</T>;
    if (task.proof === "tag" || task.proof === "health") return <ProofButton task={task} during={during} />;
    if (task.proof === "place") return <Button kind="primary" label="I'm here" onPress={() => void during("Finding where you are…", async () => post("checkin", await position()))} />;
    if (!task.after) return <Button kind="primary" label={task.proof === "photo" ? `${take} photo` : `${take} after photo`} onPress={() => actions.take(task, "photos/after", "Finished photo")} />;
    if (task.after.check?.verdict === "pass") return <T kind="soft">Waiting for the step photos</T>;
    if (!task.after.check) return null;
    return (
      <>
        <Button kind="primary" label="Take another" onPress={() => actions.take(task, "photos/after", "Finished photo")} />
        <Button label="Check again" onPress={() => post("recheck")} />
      </>
    );
  };
  const fixed = task.locked || !managed;
  const partner = task.partnerId && personName(task.partnerId);
  const canBreakDown = mine && !busy && !early(task) && !(fixed && task.steps.some((x) => !x.done)) && (!task.after || task.after.check?.verdict === "fail");
  const later = open && task.due && (!fixed || task.maxSnooze !== null) ? snoozes(task) : [];
  const photo = photoProof(task) ? (task.after ?? task.before) : null;

  return (
    <View style={[s.card, { backgroundColor: c.card, borderColor: c.line }]}>
      <T kind="name"><Linked>{task.title}</Linked></T>
      <Meta task={task} />
      <PeopleLines task={task} />
      {!!task.notes && <T><Linked>{task.notes}</Linked></T>}
      {task.proof === "place" && <T kind="soft">{`Be at: ${task.place?.name}`}</T>}
      {asks(task) && <T kind="soft">{asks(task)}</T>}
      {task.evidence && <T kind="soft">{`Proof: ${task.evidence.text}${task.evidence.verified ? ", verified phone" : ""}`}</T>}
      {photoProof(task) && !!task.standard && <T kind="soft"><Linked>{`Photo must show: ${task.standard}`}</Linked></T>}
      {(task.before || task.after) && (
        <View style={{ flexDirection: "row", gap: 10 }}>
          {([["Before", task.before], ["After", task.after]] as const).map(([label, p]) => p && (
            <View key={label} style={{ flex: 1, gap: 4 }}>
              <Picture photo={p} label={label} />
              <T kind="soft">{`${label}: ${sourceOf(p)}`}</T>
            </View>
          ))}
        </View>
      )}
      {photo && (photo === task.before ? <Verdict photo={photo} pass="Before photo saved." fail="That before photo won't work." /> : <Verdict photo={photo} />)}
      {task.steps.length > 0 && (
        <View>
          <T kind="soft">{`Steps: ${task.steps.filter((x) => x.done).length} of ${task.steps.length} done`}</T>
          {task.steps.map((x) => <StepRow key={x.id} task={task} step={x} actions={actions} busy={!!busy} />)}
        </View>
      )}
      {!!error && <T kind="error">{error}</T>}
      {open ? (
        <>
          <View style={s.row}>
            {main()}
            {canBreakDown && <Button label={task.steps.length ? "Redo steps" : "Break it down"} onPress={breakDown} />}
          </View>
          <View style={[s.row, { justifyContent: "flex-end", gap: 0 }]}>
            {mine && !managed && <Button kind="quiet" label={inTurns ? "Stop taking turns" : "Hand back"} onPress={handBack} />}
            {managed && !task.locked && <Button kind="quiet" label="Lock" onPress={() => confirm(`Lock "${task.title}"?`, `You won't be able to ${task.due && !task.maxSnooze ? "change, skip, put off or delete" : "change, skip or delete"} it until it's done. ${partner ? `Only ${partner} can agree to unlock it.` : "Unlocking takes 24 hours."}`, "Lock", () => post("lock"))} />}
            {managed && task.locked && partner && (task.unlockAsked ? <Button kind="quiet" label="Withdraw request" onPress={() => post("lock")} /> : <Button kind="quiet" label="Ask to unlock" onPress={() => confirm("Ask to unlock?", `${partner} has to agree. Until then the task stays as it is.`, "Ask", () => post("unlock"))} />)}
            {managed && task.locked && !partner && (task.unlockAt ? <Button kind="quiet" label="Keep locked" onPress={() => post("lock")} /> : <Button kind="quiet" label="Unlock" onPress={() => confirm("Start unlocking?", "It takes 24 hours. Until then the task stays as it is.", "Start", () => post("unlock"))} />)}
            {later.length > 0 && <Button kind="quiet" label="Snooze" onPress={() => setSnoozing(true)} />}
            {task.repeat && !task.locked && <Button kind="quiet" label="Skip" onPress={() => confirm("Skip it this time?", `"${task.title}" comes back next time.`, "Skip", () => post("skip"))} />}
            {!fixed && <Button kind="quiet" label="Edit" onPress={() => actions.edit(task)} />}
            <Button kind="quiet" label="Duplicate" onPress={() => actions.duplicate(task)} />
            {!fixed && <Button kind="quiet" label="Delete" onPress={remove} />}
          </View>
        </>
      ) : (
        <View style={[s.row, { justifyContent: "flex-end" }]}>
          <Button kind="quiet" label="Duplicate" onPress={() => actions.duplicate(task)} />
          {managed && <Button kind="quiet" label="Delete" onPress={remove} />}
        </View>
      )}
      {snoozing && (
        <Snooze
          task={task}
          times={later}
          can={{
            ...(canBreakDown && !snapshot().offline ? { breakDown } : {}),
            ...(fixed ? {} : { smaller: () => actions.edit(task), drop: remove }),
            ...(mine && !managed && !inTurns ? { handBack } : {}),
          }}
          onPick={(until, reason) => post("snooze", { until: until.toISOString(), reason })}
          onClose={() => setSnoozing(false)}
        />
      )}
    </View>
  );
}

const STATUS = { open: "", done: "Done", missed: "Missed", skipped: "Skipped" };
export function ClosedRow({ task, actions }: { task: Task; actions: Actions }) {
  const [open, setOpen] = useState(false);
  const c = useTheme();
  return (
    <View style={{ borderTopWidth: 1, borderColor: c.line }}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)} style={{ flexDirection: "row", gap: 12, paddingVertical: 12 }}>
        <T style={{ flex: 1 }}>{task.title}</T>
        <T kind="soft">{`${STATUS[task.status]} ${when(task.closedAt!)}${task.points ? `, +${task.points}` : ""}`}</T>
      </Pressable>
      {open && <Card task={task} actions={actions} />}
    </View>
  );
}
