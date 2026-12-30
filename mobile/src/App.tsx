import { useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { AppState, RefreshControl, ScrollView, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { startBackgroundSync } from "./background";
import { Calendar } from "./Calendar";
import { Camera } from "./Camera";
import { Card, ClosedRow, type Actions } from "./Card";
import { connect, dismissProblems, sendPhoto, sync, useData } from "./data";
import { Editor } from "./Editor";
import { Spot, useStarts, useWaitingShare } from "./Incoming";
import { early, photoProof, time, type Task } from "./model";
import { device } from "./platform";
import { OthersTurnCard, PartnerCard, TrustCard } from "./People";
import { Now } from "./Now";
import { Progress } from "./Progress";
import { Rewards } from "./Rewards";
import { onReviewTapped } from "./reminders";
import { Review } from "./Review";
import { Settings } from "./Settings";
import { Button, Field, Root, s, T, useTheme } from "./ui";
import { checkForUpdate, install, useUpdate } from "./updates";
import { startOfDay } from "./when";

export const App = () => (
  <Root>
    <Main />
  </Root>
);

function Main() {
  const { state } = useData();
  const [connecting, setConnecting] = useState(false);
  return !state || connecting ? <Connect onDone={() => setConnecting(false)} /> : <Home onServer={() => setConnecting(true)} />;
}

function Connect({ onDone }: { onDone: () => void }) {
  const c = useTheme();
  const { server } = useData();
  const shared = useWaitingShare();
  const [address, setAddress] = useState(server);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const go = async () => {
    setBusy(true);
    setError("");
    try {
      await connect(address);
      onDone();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg, padding: 20 }}>
      <T kind="title" style={{ marginTop: 40, marginBottom: 8 }}>GetItDone</T>
      <T style={{ marginBottom: 20 }}>Turn on Tailscale, then enter the address you open the app at in a browser.</T>
      {shared && <T style={{ marginBottom: 20 }}>What you shared is kept, and opens once you're connected.</T>}
      <Field label="Address" value={address} onChangeText={setAddress} autoCapitalize="none" autoCorrect={false} keyboardType="url" placeholder="todo.example.ts.net" onSubmitEditing={() => void go()} />
      <Button kind="primary" label="Connect" busy={busy} disabled={!address.trim()} onPress={() => void go()} />
      {!!error && <T kind="error" style={{ marginTop: 12 }}>{error}</T>}
    </SafeAreaView>
  );
}

const beingChecked = (t: Task) => (photoProof(t) && [t.before, t.after].some((p) => p && !p.check && !p.uri)) || t.steps.some((x) => x.photo && !x.photo.check && !x.photo.uri);

function Home({ onServer }: { onServer: () => void }) {
  const c = useTheme();
  const { view, state, waiting, offline, problems, error } = useData();
  const [page, setPage] = useState<"settings" | "progress" | "rewards" | "review" | "add" | "now" | "calendar" | null>(null);
  const [editing, setEditing] = useState<Task | null>(null);
  const [seeing, setSeeing] = useState<string | null>(null);
  const [copying, setCopying] = useState<Task | null>(null);
  const [shot, setShot] = useState<{ task: Task; slot: string; title: string } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [photoError, setPhotoError] = useState("");
  const update = useUpdate();
  const [updating, setUpdating] = useState(false);
  const [updateError, setUpdateError] = useState("");
  const [, tick] = useState(0);
  const list = useRef<ComponentRef<typeof ScrollView>>(null), content = useRef<ComponentRef<typeof View>>(null);

  const checking = [...state!.open, ...state!.given].some(beingChecked);
  const pause = offline ? 20_000 : checking ? (state!.problem ? 30_000 : 3_000) : 60_000;
  useEffect(() => {
    void sync();
    void startBackgroundSync().catch((e: unknown) => console.warn("Background sync:", e));
    const sub = AppState.addEventListener("change", (now) => void (now === "active" && sync()));
    return () => sub.remove();
  }, []);
  useEffect(() => {
    const timer = setInterval(() => {
      if (AppState.currentState === "active") void sync();
      // Tasks become late without anything else changing
      tick((n) => n + 1);
    }, pause);
    return () => clearInterval(timer);
  }, [pause]);

  useEffect(() => {
    if (!offline) void checkForUpdate().catch((e: unknown) => console.warn("Update:", e));
  }, [offline, state]);
  const updateNow = async () => {
    setUpdating(true);
    setUpdateError("");
    await install().catch((e: Error) => setUpdateError(e.message));
    setUpdating(false);
  };
  useEffect(() => onReviewTapped(() => setPage("review")), []);

  const actions = useMemo<Actions>(() => ({ edit: setEditing, duplicate: setCopying, take: (task, slot, title) => setShot({ task, slot, title }) }), []);
  const { open, given, closed, counting = [], turns = [], trustedBy = [], partnerAsks = [] } = view!;
  const { starts, close, goTo, target, gone, dismiss } = useStarts({
    cameraOnly: state!.settings.cameraOnly,
    adding: page === "add",
    has: (id) => [...open, ...given].some((t) => t.id === id),
    onTask: () => setPage((p) => (p === "add" ? p : null)),
  });
  /** Close the page over the list, and go to a task's card. */
  const show = (id: string) => {
    setPage(null);
    goTo(id);
  };
  const now = Date.now(), tonight = startOfDay(1);
  const groups: Array<[string, Task[]]> = [
    ["Overdue", open.filter((t) => time(t.due) < now)],
    ["Today", open.filter((t) => time(t.due) >= now && time(t.due) < tonight && !early(t))],
    ["Any time", open.filter((t) => !t.due)],
    ["Coming up", open.filter((t) => t.due && time(t.due) >= now && (time(t.due) >= tonight || early(t)))],
    ["Given to others", given],
  ];
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
      <View style={[s.bar, { borderColor: c.line, paddingVertical: 8, paddingRight: 12 }]}>
        <T kind="title" style={{ flex: 1 }}>GetItDone</T>
        {state!.balance !== undefined && <View style={{ marginRight: 8 }}><Button label={`${state!.balance.toLocaleString()} ${state!.balance === 1 ? "point" : "points"}`} onPress={() => setPage("rewards")} /></View>}
        <Button kind="primary" label="Add task" onPress={() => setPage("add")} />
      </View>
      <ScrollView ref={list} innerViewRef={content as never} contentContainerStyle={{ padding: 16, paddingBottom: 40 }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void sync().finally(() => setRefreshing(false)); }} />}>
        {offline && (
          <View style={[s.banner, { backgroundColor: c.wait }]}>
            <T>{waiting ? `You're offline. ${waiting} ${waiting === 1 ? "change is" : "changes are"} saved on this ${device} and will be sent when you're back.` : "You're offline. You can carry on, and it will catch up when you're back."}</T>
          </View>
        )}
        {!!(error || photoError) && <View style={[s.banner, { backgroundColor: c.wait }]}><T>{error || photoError}</T></View>}
        {gone && (
          <View style={[s.banner, { backgroundColor: c.wait }]}>
            <T>That task isn't on your list any more.</T>
            <View style={{ alignItems: "flex-start" }}><Button label="OK" onPress={dismiss} /></View>
          </View>
        )}
        {problems.length > 0 && (
          <View style={[s.banner, { backgroundColor: c.wait }]}>
            <T>These changes couldn't be saved:</T>
            {problems.map((p) => <T key={p.taskId}>{`${p.title}: ${p.message}`}</T>)}
            <View style={{ alignItems: "flex-start" }}><Button label="OK" onPress={dismissProblems} /></View>
          </View>
        )}
        {update && (
          <View style={[s.banner, { backgroundColor: c.wait }]}>
            <T>{`Version ${update.version} is ready. The app closes to install it.`}</T>
            {!!updateError && <T kind="error">{updateError}</T>}
            <View style={{ alignItems: "flex-start" }}><Button label="Update now" busy={updating} onPress={() => void updateNow()} /></View>
          </View>
        )}
        {!!state!.toGive && (
          <View style={[s.banner, { backgroundColor: c.wait }]}>
            <T>{state!.toGive === 1 ? "Someone bought a reward from you." : `${state!.toGive} rewards were bought from you.`}</T>
            <View style={{ alignItems: "flex-start" }}><Button label="See what to give" onPress={() => setPage("rewards")} /></View>
          </View>
        )}
        {open.length > 0 && (
          <View style={s.row}>
            <View style={{ flexGrow: 1 }}><Button label="What should I do now?" onPress={() => setPage("now")} /></View>
            <Button label="Calendar" onPress={() => setPage("calendar")} />
          </View>
        )}
        {!open.length && <T kind="soft" style={{ textAlign: "center", paddingVertical: 40, fontSize: 16 }}>Nothing to do. Add a task to get started.</T>}
        {groups.map(([name, tasks]) => tasks.length > 0 && (
          <View key={name}>
            <T kind="heading">{name}</T>
            {tasks.map((t) => <Spot key={t.id} wanted={target?.taskId === t.id ? target.id : null} list={list} content={content}><Card task={t} actions={actions} /></Spot>)}
          </View>
        ))}
        {(counting.length > 0 || trustedBy.length > 0) && <T kind="heading">People counting on you</T>}
        {trustedBy.map((id) => <TrustCard key={id} id={id} ask={partnerAsks.find((a) => a.userId === id)} onSee={() => setSeeing(id)} />)}
        {counting.map((t) => <PartnerCard key={t.id} task={t} />)}
        {turns.length > 0 && <T kind="heading">Someone else's turn</T>}
        {turns.map((t) => <OthersTurnCard key={t.id} task={t} />)}
        {closed.length > 0 && <T kind="heading">Finished</T>}
        {closed.map((t) => <ClosedRow key={t.id} task={t} actions={actions} />)}
        <View style={[s.row, { justifyContent: "center", marginTop: 24 }]}>
          <Button kind="quiet" label="Progress" onPress={() => setPage("progress")} />
          {state!.balance !== undefined && <Button kind="quiet" label="Rewards" onPress={() => setPage("rewards")} />}
          <Button kind="quiet" label="Settings" onPress={() => setPage("settings")} />
        </View>
      </ScrollView>
      {page === "settings" && <Settings onClose={() => setPage(null)} onServer={onServer} />}
      {page === "progress" && <Progress onClose={() => setPage(null)} onReview={() => setPage("review")} />}
      {seeing && <Progress of={seeing} onClose={() => setSeeing(null)} />}
      {page === "review" && <Review onClose={() => setPage(null)} />}
      {page === "rewards" && <Rewards onClose={() => setPage(null)} />}
      {page === "now" && <Now onClose={() => setPage(null)} onShow={show} />}
      {page === "calendar" && <Calendar onClose={() => setPage(null)} onShow={show} />}
      {(page === "add" || editing || copying) && <Editor task={editing} copy={copying} onClose={() => { setPage(null); setEditing(null); setCopying(null); }} />}
      {starts.map((x) => <Editor key={x.id} task={null} copy={null} start={x} onClose={() => close(x.id)} />)}
      {shot && (
        <Camera
          title={shot.title}
          cameraOnly={shot.task.cameraOnly}
          onClose={() => setShot(null)}
          onUse={(photo) => {
            setShot(null);
            setPhotoError("");
            sendPhoto(shot.task, shot.slot, photo).catch((e: Error) => setPhotoError(`The photo couldn't be saved: ${e.message}`));
          }}
        />
      )}
    </SafeAreaView>
  );
}
