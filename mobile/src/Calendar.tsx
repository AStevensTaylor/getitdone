import { useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { useData } from "./data";
import { time, type Task } from "./model";
import { phoneEvents, setPhoneCalendar, usePhoneCalendar, type PhoneEvent } from "./phone-calendar";
import { Button, Page, s, T, useTheme } from "./ui";
import { startOfDay, when } from "./when";
import { computer } from "./platform";

const WEEKS = 4;
const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

interface Entry { key: string; at: number; task?: Task; event?: PhoneEvent; upcoming?: boolean }

/** What's on one day, in order. Overdue tasks are under today. Runs still to come can't be done yet. */
function entriesOn(n: number, tasks: Task[], events: PhoneEvent[]): Entry[] {
  const from = startOfDay(n), to = startOfDay(n + 1);
  const within = (t: number) => t < to && (t >= from || n === 0);
  return [
    ...events.filter((e) => e.start < to && (e.end > from || e.start >= from)).map((e) => ({ key: e.id, at: Math.max(e.start, from), event: e })),
    ...tasks.flatMap((task) => [
      ...(task.due && within(time(task.due)) ? [{ key: task.id, at: time(task.due), task, upcoming: time(task.opensAt ?? new Date(0).toISOString()) > Date.now() }] : []),
      ...(task.upcoming ?? []).filter((d) => within(time(d))).map((d) => ({ key: task.id + d, at: time(d), task, upcoming: true })),
    ]),
  ].sort((a, b) => a.at - b.at);
}

/** A week at a time, with what's due each day and, if they want, what's in the phone's own calendar. */
export function Calendar({ onClose, onShow }: { onClose: () => void; onShow: (id: string) => void }) {
  const c = useTheme();
  const { view } = useData();
  const on = usePhoneCalendar();
  const [week, setWeek] = useState(0);
  const [chosen, setChosen] = useState<number | null>(null);
  const [events, setEvents] = useState<PhoneEvent[]>([]);
  const [error, setError] = useState("");
  const asked = useRef(0);
  useEffect(() => {
    const mine = ++asked.current;
    phoneEvents(new Date(startOfDay(week * 7)), new Date(startOfDay(week * 7 + 7))).then(
      (found) => { if (mine === asked.current) { setEvents(found); setError(""); } },
      (e: Error) => { if (mine === asked.current) { setEvents([]); setError(e.message); } },
    );
  }, [week, on]);
  const turnOn = () => setPhoneCalendar(true).then(() => setError(""), (e: Error) => setError(e.message));

  const open = view!.open;
  const days = Array.from({ length: 7 }, (_, i) => week * 7 + i).map((n) => ({ n, date: new Date(startOfDay(n)), entries: entriesOn(n, open, events) }));
  const name = (d: (typeof days)[number]) => `${d.n === 0 ? "Today, " : d.n === 1 ? "Tomorrow, " : ""}${d.date.toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })}`;
  const later = open.filter((t) => t.due && time(t.due) >= startOfDay(WEEKS * 7));
  const anytime = open.filter((t) => !t.due);

  const taskRow = (task: Task, at: string, late = false) => (
    <Pressable key={task.id} accessibilityRole="button" accessibilityHint="Goes to the task" onPress={() => onShow(task.id)} android_ripple={{ color: c.line }} style={[s.button, { justifyContent: "flex-start", alignItems: "flex-start", marginBottom: 6, borderColor: c.line, backgroundColor: c.card }]}>
      {!!at && <T kind={late ? "error" : "body"} style={{ maxWidth: "45%", fontSize: 16, lineHeight: 23 }}>{at}</T>}
      <T style={{ flex: 1 }}>{task.title}</T>
    </Pressable>
  );
  const plain = (key: string, at: string, title: string, bar: boolean) => (
    <View key={key} accessible style={{ flexDirection: "row", gap: 8, paddingVertical: 8, paddingLeft: bar ? 13 : 17, borderLeftWidth: bar ? 4 : 0, borderColor: c.soft, marginBottom: 6 }}>
      <T kind="soft" style={{ fontSize: 16, lineHeight: 23 }}>{at}</T>
      <T kind="soft" style={{ flex: 1, fontSize: 16, lineHeight: 23 }}>{title}</T>
    </View>
  );
  const row = (e: Entry) => {
    if (e.event) return plain(e.key, e.event.allDay ? "All day" : `${clock(e.at)}–${clock(e.event.end)}`, e.event.title, true);
    if (e.upcoming) return plain(e.key, clock(e.at), `${e.task!.title} (upcoming)`, false);
    const late = e.at < Date.now();
    return taskRow(e.task!, late ? `Overdue, ${when(new Date(e.at))}` : clock(e.at), late);
  };
  const move = (by: number) => {
    setWeek(week + by);
    setChosen(null);
  };
  return (
    <Page title="Calendar" onClose={onClose}>
      <View style={{ flexDirection: "row", marginHorizontal: -8 }}>
        {days.map((d) => (
          <Pressable
            key={d.n}
            accessibilityRole="button"
            accessibilityState={{ selected: chosen === d.n }}
            accessibilityLabel={`${name(d)}: ${d.entries.length || "nothing"} on`}
            onPress={() => setChosen(chosen === d.n ? null : d.n)}
            style={{ flex: 1, alignItems: "center", paddingVertical: 8, borderRadius: 10, backgroundColor: chosen === d.n ? c.accent : "transparent" }}
          >
            <T kind="soft" style={chosen === d.n && { color: c.onAccent }}>{d.date.toLocaleDateString([], { weekday: "short" })}</T>
            <T style={{ fontWeight: "700", color: chosen === d.n ? c.onAccent : d.n === 0 ? c.accent : c.ink }}>{d.date.getDate()}</T>
            <View style={{ width: 6, height: 6, borderRadius: 3, marginTop: 2, backgroundColor: !d.entries.length ? "transparent" : chosen === d.n ? c.onAccent : c.accent }} />
          </Pressable>
        ))}
      </View>
      <View style={[s.row, { justifyContent: "space-between" }]}>
        <Button kind="quiet" label="Week before" disabled={week === 0} onPress={() => move(-1)} />
        {chosen !== null && <Button kind="quiet" label="Whole week" onPress={() => setChosen(null)} />}
        <Button kind="quiet" label="Week after" disabled={week === WEEKS - 1} onPress={() => move(1)} />
      </View>
      {!computer && (!on || !!error) && (
        <View style={[s.banner, { backgroundColor: c.wait, marginTop: 8 }]}>
          <T>{error || "This page can also show what's in this phone's calendar, and new tasks can be planned around it. Your server only learns when you're busy, never what with."}</T>
          <View style={{ alignItems: "flex-start" }}><Button label="Use this phone's calendar" onPress={() => void turnOn()} /></View>
        </View>
      )}
      {days.filter((d) => chosen === null || chosen === d.n).map((d) => (
        <View key={d.n}>
          <T kind="heading">{name(d)}</T>
          {d.entries.length ? d.entries.map(row) : <T kind="soft">Nothing due.</T>}
        </View>
      ))}
      {chosen === null && week === WEEKS - 1 && later.length > 0 && <View><T kind="heading">Later</T>{later.map((t) => taskRow(t, when(t.due!)))}</View>}
      {chosen === null && anytime.length > 0 && <View><T kind="heading">No due time</T>{anytime.map((t) => taskRow(t, ""))}</View>}
    </Page>
  );
}
