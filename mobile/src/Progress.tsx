import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { api, personName } from "./data";
import { REPEATS } from "./Card";
import type { TrustedTask } from "./model";
import { Button, Linked, Page, T, useTheme } from "./ui";
import { timeZone, when } from "./when";

interface Day { date: string; points: number; done: number }
interface Stats { points: number; streak: number; bestStreak: number; days: Day[]; done: number; onTime: number; missed: number; snoozed: number; saved?: Array<{ date: string }> }
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const dayName = (d: { date: string }) => new Date(`${d.date}T12:00:00`).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
const describe = (d: Day) => `${dayName(d)}: ${plural(d.points, "point")}, ${plural(d.done, "task")} done`;

/** One line about a task in a trusted partner's view of someone. */
function taskLine(t: TrustedTask): string {
  const open = t.status === "open", late = open && t.due && Date.parse(t.due) < Date.now();
  return [
    open ? (t.due ? `${late ? "Overdue since" : "Due"} ${when(t.due)}` : "No due time") : `${{ open: "", done: "Done", missed: "Missed", skipped: "Skipped" }[t.status]} ${when(t.closedAt!)}`,
    t.repeat && REPEATS[t.repeat], open && t.locked && "locked", t.snoozed > 0 && `put off ${t.snoozed === 1 ? "once" : `${t.snoozed} times`}`,
    t.steps.total > 0 && `${t.steps.done} of ${t.steps.total} steps`, (open || t.status === "done") && `${t.points} points`,
  ].filter(Boolean).join(", ");
}
const Tasks = ({ title, tasks }: { title: string; tasks: TrustedTask[] }) => (
  <>
    <T kind="heading">{title}</T>
    {!tasks.length && <T kind="soft">Nothing yet.</T>}
    {tasks.map((t) => <View key={t.id} style={{ paddingVertical: 6 }}><T><Linked>{t.title}</Linked></T><T kind="soft">{taskLine(t)}</T></View>)}
  </>
);

/** This person's own progress, or with `of`, that of someone who trusts them as a partner, with their tasks. */
export function Progress({ of, onClose, onReview }: { of?: string; onClose: () => void; onReview?: () => void }) {
  const c = useTheme();
  const [stats, setStats] = useState<Stats | null>(null);
  const [tasks, setTasks] = useState<{ open: TrustedTask[]; closed: TrustedTask[] } | null>(null);
  const [error, setError] = useState("");
  const [chosen, setChosen] = useState(29);
  useEffect(() => {
    const load = async () => {
      if (!of) return setStats(await api<Stats>("GET", `stats?timeZone=${encodeURIComponent(timeZone())}`));
      const them = await api<{ stats: Stats; open: TrustedTask[]; closed: TrustedTask[] }>("GET", `partners/${of}`);
      setStats(them.stats);
      setTasks(them);
    };
    load().catch((e: Error) => setError(e.message));
  }, [of]);
  const saved = stats?.saved?.filter((x) => x.date >= stats.days[0]!.date) ?? [];
  const describeDay = (d: Day) => `${describe(d)}${saved.some((x) => x.date === d.date) ? ", streak saved" : ""}`;
  const most = Math.max(1, ...(stats?.days.map((d) => d.points) ?? []));
  const numbers: Array<[string, string]> = stats
    ? [
        [stats.points.toLocaleString(), "points in all"], [plural(stats.streak, "day"), "streak"], [plural(stats.bestStreak, "day"), "best streak"],
        [stats.done ? `${Math.round((100 * stats.onTime) / stats.done)}%` : "None yet", stats.done ? `on time, of ${stats.done} done` : "done in 30 days"], [String(stats.missed), "missed in 30 days"], [String(stats.snoozed), "put off in 30 days"],
      ]
    : [];
  return (
    <Page title={of ? `${personName(of)}'s progress` : "Progress"} onClose={onClose} footer={onReview && <Button label="Weekly review" onPress={onReview} />}>
      {!!error && <T kind="error">{error}</T>}
      {stats && (
        <>
          <View style={{ flexDirection: "row", flexWrap: "wrap", rowGap: 16 }}>
            {numbers.map(([value, label]) => (
              <View key={label} accessible style={{ width: "33.3%", paddingRight: 8 }}>
                <T style={{ fontSize: 22, lineHeight: 28, fontWeight: "700" }}>{value}</T>
                <T kind="soft">{label}</T>
              </View>
            ))}
          </View>
          {saved.length > 0 && <T kind="soft" style={{ marginTop: 12 }}>{`A streak saver kept your streak going on ${saved.map(dayName).join(", ")}.`}</T>}
          <T kind="heading">Points a day, last 30 days</T>
          <T kind="soft" accessibilityLiveRegion="polite">{describeDay(stats.days[chosen]!)}</T>
          <View style={{ flexDirection: "row", height: 140, marginTop: 6, borderBottomWidth: 1, borderColor: c.line }}>
            {stats.days.map((d, i) => (
              <Pressable key={d.date} accessibilityRole="button" accessibilityLabel={describeDay(d)} onPressIn={() => setChosen(i)} style={{ flex: 1, justifyContent: "flex-end", paddingHorizontal: 1 }}>
                <View style={{ height: `${(100 * d.points) / most}%`, borderTopLeftRadius: 4, borderTopRightRadius: 4, backgroundColor: i === chosen ? c.ink : c.accent }} />
              </Pressable>
            ))}
          </View>
          <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 4, marginBottom: 16 }}>
            <T kind="soft">{dayName(stats.days[0]!)}</T>
            <T kind="soft">Today</T>
          </View>
          {!of && <T kind="soft">Proving a task, with a photo for example, is worth half as much again. After its first due time, a task is worth half.</T>}
          {tasks && <Tasks title="To do" tasks={tasks.open} />}
          {tasks && <Tasks title="Finished" tasks={tasks.closed} />}
        </>
      )}
    </Page>
  );
}
