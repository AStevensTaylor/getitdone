import { useEffect, useState } from "react";
import { View } from "react-native";
import { api } from "./data";
import { REASONS, type Reason } from "./Snooze";
import { Page, T } from "./ui";
import { timeZone } from "./when";

interface Ended { count: number; titles: Array<{ title: string; count: number }> }
interface Weekly { from: string; done: Ended; missed: Ended; putOff: Array<{ id: string; title: string; snoozed: number; reason: Reason | null }>; reasons: Array<{ reason: Reason; count: number }>; suggestion: string }

const MOST = 8;
const times = (n: number) => (n === 1 ? "once" : n === 2 ? "twice" : `${n} times`);
/** The tasks by name, then how many aren't named. */
function named({ count, titles }: Ended): string[] {
  const lines = titles.slice(0, MOST).map((t) => (t.count > 1 ? `${t.title}, ${times(t.count)}` : t.title));
  const rest = count - titles.slice(0, MOST).reduce((sum, t) => sum + t.count, 0);
  return rest ? [...lines, lines.length ? `${rest} more` : `${rest} since deleted`] : lines;
}

function List({ title, lines }: { title: string; lines: string[] }) {
  if (!lines.length) return null;
  return (
    <View>
      <T kind="heading">{title}</T>
      {lines.map((l, i) => <T key={i}>{`•  ${l}`}</T>)}
    </View>
  );
}

export function Review({ onClose }: { onClose: () => void }) {
  const [r, setR] = useState<Weekly | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api<Weekly>("GET", `review?timeZone=${encodeURIComponent(timeZone())}`).then(setR, (e: Error) => setError(e.message));
  }, []);
  return (
    <Page title="Weekly review" onClose={onClose}>
      {!!error && <T kind="error">{error}</T>}
      {r && (
        <>
          <T kind="soft">{`Since ${new Date(`${r.from}T12:00:00`).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })}: ${r.done.count} done, ${r.missed.count} missed.`}</T>
          <T kind="heading">One thing to try</T>
          <T>{r.suggestion}</T>
          <List title="Done" lines={named(r.done)} />
          <List title="Missed" lines={named(r.missed)} />
          <List title="Put off most" lines={r.putOff.map((t) => `${t.title}, ${times(t.snoozed)}${t.reason ? `: ${REASONS[t.reason].label.toLowerCase()}` : ""}`)} />
          <List title="What was in the way, last 30 days" lines={r.reasons.map((x) => `${REASONS[x.reason].label}, ${times(x.count)}`)} />
        </>
      )}
    </Page>
  );
}
