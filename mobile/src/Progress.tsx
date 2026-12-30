import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { api } from "./data";
import { Button, Page, T, useTheme } from "./ui";
import { timeZone } from "./when";

interface Day { date: string; points: number; done: number }
interface Stats { points: number; streak: number; bestStreak: number; days: Day[]; done: number; onTime: number; missed: number; snoozed: number; saved?: Array<{ date: string }> }
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const dayName = (d: { date: string }) => new Date(`${d.date}T12:00:00`).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
const describe = (d: Day) => `${dayName(d)}: ${plural(d.points, "point")}, ${plural(d.done, "task")} done`;

export function Progress({ onClose, onReview }: { onClose: () => void; onReview: () => void }) {
  const c = useTheme();
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState("");
  const [chosen, setChosen] = useState(29);
  useEffect(() => {
    api<Stats>("GET", `stats?timeZone=${encodeURIComponent(timeZone())}`).then(setStats, (e: Error) => setError(e.message));
  }, []);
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
    <Page title="Progress" onClose={onClose} footer={<Button label="Weekly review" onPress={onReview} />}>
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
          <T kind="soft">Proving a task with a photo or by being there is worth half as much again. After its first due time, a task is worth half.</T>
        </>
      )}
    </Page>
  );
}
