import { useState } from "react";
import { Alert, View } from "react-native";
import { api, personName, setState, useData, verification } from "./data";
import type { Settings as Values, State } from "./model";
import { askedText } from "./People";
import { setPhoneCalendar, usePhoneCalendar } from "./phone-calendar";
import { AddPlace } from "./Places";
import { TagList } from "./Proofs";
import { Button, Choice, Page, s, T, Tick } from "./ui";
import { checkForUpdate, install, useUpdate, version } from "./updates";
import { setWidgetNames, widgetNames } from "./widget";

export function Settings({ onClose, onServer }: { onClose: () => void; onServer: () => void }) {
  const { state, server, view } = useData();
  const [names, setNames] = useState(widgetNames);
  const [v, setV] = useState<Values>(state!.settings);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (part: Partial<Values>) => setV({ ...v, ...part });
  const work = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  const [was] = useState(v);
  /** Send what's set. The partner only when it was touched, as they may have stepped down since. */
  const save = () => work(async () => {
    const { partnerId, partnerTrusted, partnerShop, ...rest } = v;
    const touched = partnerId !== was.partnerId || partnerTrusted !== was.partnerTrusted || partnerShop !== was.partnerShop;
    const same = partnerId === was.partnerId;
    const ask = was.partnerTrusted && !(same && partnerTrusted) ? ["Ask your partner?", `${personName(was.partnerId!)} has to agree to this, as you trust them. Until then they stay your partner.`, "Ask"] as const
      : partnerTrusted && !(same && was.partnerTrusted) ? [`Trust ${personName(partnerId!)}?`, "They'll see your tasks and progress. You won't be able to change or remove them unless they agree.", "Trust"] as const : null;
    if (ask && !(await new Promise<boolean>((done) => Alert.alert(ask[0], ask[1], [{ text: "Cancel", style: "cancel", onPress: () => done(false) }, { text: ask[2], onPress: () => done(true) }], { onDismiss: () => done(false) })))) return;
    setState(await api<State>("PUT", "settings", {
      ...rest,
      ...(same ? {} : { partnerId }), ...(same && partnerTrusted === was.partnerTrusted ? {} : { partnerTrusted }), ...(same && partnerShop === was.partnerShop ? {} : { partnerShop }),
      ...(touched ? { forPartner: partnerId } : {}),
    }));
    onClose();
  });
  const update = useUpdate();
  const [checked, setChecked] = useState(false);
  const phoneCalendar = usePhoneCalendar();
  const { ok, why } = verification();
  if (adding) return <AddPlace onClose={() => setAdding(false)} />;
  return (
    <Page title="Settings" onClose={onClose} footer={<Button kind="primary" label="Save" busy={busy} onPress={() => void save()} />}>
      <T kind="heading" style={{ marginTop: 0 }}>New tasks</T>
      <T kind="soft">Tasks you've already added keep the rules they were added with, so changing these isn't a way out.</T>
      <Tick label="Lock every task when I add it" checked={v.lockNew} onChange={(lockNew) => set({ lockNew })} />
      <Tick label="Only accept photos taken in the app" checked={v.cameraOnly} onChange={(cameraOnly) => set({ cameraOnly })} />
      <Choice<number | null> label="Tasks can be put off" value={v.maxSnooze} onChange={(maxSnooze) => set({ maxSnooze })} options={[[0, "Not at all"], [1, "1 hour"], [3, "3 hours"], [24, "1 day"], [72, "3 days"], [168, "1 week"], [null, "As long as I like"]]} />
      <Choice<Values["persist"]> label="Keep reminding me until it's done" value={v.persist} onChange={(persist) => set({ persist })} options={[["none", "Only when I say so"], ["locked", "For locked tasks"], ["all", "For every task"]]} />
      <Choice label="Photo checks" value={v.strictness} onChange={(strictness) => set({ strictness })} options={[["lenient", "Lenient"], ["normal", "Normal"], ["strict", "Strict"]]} />
      {state!.people.length > 1 && <Choice<string | null> label="Accountability partner" value={v.partnerId ?? null} onChange={(partnerId) => set({ partnerId, ...(partnerId === v.partnerId ? {} : { partnerShop: false, partnerTrusted: v.partnerTrusted === undefined ? undefined : false }) })} options={[[null, "Nobody"], ...state!.people.filter((p) => p.id !== state!.me).map((p) => [p.id, p.name] as const)]} />}
      {v.partnerId && v.partnerTrusted !== undefined && (
        <>
          <Tick label="I trust this partner" checked={v.partnerTrusted} onChange={(partnerTrusted) => set({ partnerTrusted })} />
          <T kind="soft">They see your tasks and progress. You can only change or remove them, or stop trusting them, if they agree.</T>
        </>
      )}
      {state!.partnerAsked && (
        <View style={{ marginVertical: 8 }}>
          <T>{askedText(state!.partnerAsked)}</T>
          <View style={{ alignItems: "flex-start" }}><Button label="Keep it as it is" disabled={busy} onPress={() => void work(async () => setState(await api<State>("POST", `partners/${state!.partnerAsked!.partnerId}/withdraw`)))} /></View>
        </View>
      )}
      {v.partnerId && v.partnerShop !== undefined && (
        <>
          <Tick label="Let them set up my rewards too" checked={v.partnerShop} onChange={(partnerShop) => set({ partnerShop })} />
          <T kind="soft">They can see, add, change and remove your own rewards, and you're told when they do.</T>
        </>
      )}
      <T kind="heading">Planning</T>
      <Choice label="Break tasks down" value={v.detail} onChange={(detail) => set({ detail })} options={[["none", "Never, unless I ask"], ["few", "A few big steps"], ["normal", "When it helps"], ["many", "Lots of small steps"]]} />
      <Choice label="Ask for photos" value={v.photos} onChange={(photos) => set({ photos })} options={[["fewer", "As little as possible"], ["normal", "When it helps"], ["more", "Whenever possible"]]} />
      <Choice label="Remind me" value={v.remindBefore} onChange={(remindBefore) => set({ remindBefore })} options={[[0, "When it's due"], [15, "15 minutes before"], [60, "1 hour before"], [180, "3 hours before"], [1440, "1 day before"]]} />
      <Tick label="Tell me on Sunday evening when my weekly review is ready" checked={v.weeklyReview} onChange={(weeklyReview) => set({ weeklyReview })} />
      <T kind="heading">Places</T>
      {state!.places.map((p) => (
        <View key={p.id} style={[s.row, { justifyContent: "space-between" }]}>
          <T style={{ flex: 1 }}>{p.name}</T>
          <Button kind="quiet" label="Remove" disabled={busy} onPress={() => void work(async () => setState(await api<State>("DELETE", `places/${p.id}`)))} />
        </View>
      ))}
      <View style={{ alignItems: "flex-start" }}><Button label="Add a place" onPress={() => setAdding(true)} /></View>
      <TagList tags={state!.tags ?? []} busy={busy} onRemove={(t) => void work(async () => setState(await api<State>("DELETE", `tags/${t.id}`)))} />
      <T kind="heading">This phone</T>
      <Tick label="Use this phone's calendar" checked={phoneCalendar} disabled={busy} onChange={(on) => void work(() => setPhoneCalendar(on))} />
      <T kind="soft" style={{ marginBottom: 10 }}>Shows your events on the Calendar page, and plans new tasks around them. Your server only learns when you're busy, never what with.</T>
      <Tick label="Show task names on the widget" checked={names} onChange={(show) => { setNames(show); setWidgetNames(show, view); }} />
      <T kind="soft">{ok ? "Verified: photos are signed in this phone's secure hardware." : `Not verified${why ? `: ${why}` : " yet."}`}</T>
      <T kind="soft">{`Server: ${server}`}</T>
      <View style={{ alignItems: "flex-start", marginTop: 8 }}><Button label="Change server" onPress={onServer} /></View>
      <T kind="soft" style={{ marginTop: 16 }}>{update ? `Version ${version}. Version ${update.version} is ready.` : `Version ${version}${checked ? ". That's the latest." : ""}`}</T>
      <T kind="soft">New versions come from your server, over Wi-Fi. Once you've let this app install them, they go in by themselves on Android 12 and later, while you're not using it.</T>
      <View style={{ alignItems: "flex-start", marginTop: 8 }}>
        {update ? <Button label="Update now" busy={busy} onPress={() => void work(install)} /> : <Button label="Check for updates" busy={busy} onPress={() => void work(async () => { await checkForUpdate(true); setChecked(true); })} />}
      </View>
      {!!error && <T kind="error" style={{ marginTop: 10 }}>{error}</T>}
    </Page>
  );
}
