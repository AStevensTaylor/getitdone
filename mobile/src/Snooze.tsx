import { useState } from "react";
import { View } from "react-native";
import type { Task } from "./model";
import { Button, Page, T } from "./ui";
import { when } from "./when";

/** Put off this often, it's asked why. */
const ASK_AFTER = 2;

type Offer = "breakDown" | "smaller" | "drop" | "handBack";
const OFFERS: Record<Offer, string> = { breakDown: "Break it down", smaller: "Make it smaller", drop: "Drop it", handBack: "Hand it back" };
export type Reason = "too_big" | "no_start" | "no_time" | "no_mood" | "waiting" | "pointless";
/** Each reason, what may help, and what to offer for it. The same as in public/snooze.js. */
export const REASONS: Record<Reason, { label: string; tip: string; offers: Offer[] }> = {
  too_big: { label: "Too big", tip: "Smaller pieces are easier to start.", offers: ["breakDown", "smaller"] },
  no_start: { label: "Don't know where to start", tip: "A list of steps gives you a first one.", offers: ["breakDown"] },
  no_time: { label: "Not enough time", tip: "Part of it may fit in the time you have.", offers: ["smaller", "breakDown"] },
  no_mood: { label: "Don't feel like it", tip: "One small step is often enough to get going.", offers: ["breakDown", "smaller"] },
  waiting: { label: "Waiting for someone", tip: "", offers: [] },
  pointless: { label: "It doesn't matter any more", tip: "Then it needn't be on your list.", offers: ["drop", "handBack"] },
};

/** Put a task off. One that's been put off twice already gets a question first. `can`: what's possible instead. */
export function Snooze({ task, times, can, onPick, onClose }: { task: Task; times: Date[]; can: Partial<Record<Offer, () => void>>; onPick: (until: Date, reason?: Reason) => void; onClose: () => void }) {
  const [reason, setReason] = useState<Reason>();
  const [anyway, setAnyway] = useState(false);
  const possible = reason ? REASONS[reason].offers.filter((o) => can[o]) : [];

  if (!reason && task.snoozed >= ASK_AFTER) {
    return (
      <Page title="What's in the way?" onClose={onClose}>
        <View style={{ gap: 10 }}>
          <T kind="soft">{`"${task.title}" has been put off ${task.snoozed === 2 ? "twice" : `${task.snoozed} times`}.`}</T>
          {(Object.keys(REASONS) as Reason[]).map((r) => <Button key={r} label={REASONS[r].label} onPress={() => setReason(r)} />)}
        </View>
      </Page>
    );
  }
  if (reason && possible.length && !anyway) {
    return (
      <Page title={REASONS[reason].label} onClose={onClose}>
        <View style={{ gap: 10 }}>
          <T kind="soft" accessibilityLiveRegion="polite">{REASONS[reason].tip}</T>
          {possible.map((o) => <Button key={o} label={OFFERS[o]} onPress={() => { onClose(); can[o]!(); }} />)}
          <Button label="Put it off anyway" onPress={() => setAnyway(true)} />
        </View>
      </Page>
    );
  }
  return (
    <Page title="Put it off until" onClose={onClose}>
      <View style={{ gap: 10 }}>
        {times.map((t) => <Button key={t.getTime()} label={when(t)} onPress={() => { onClose(); onPick(t, reason); }} />)}
        {task.firstDue && <T kind="soft">Done after its first due time, a task is worth half its points.</T>}
      </View>
    </Page>
  );
}
