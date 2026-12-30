// Pages, questions and the date picker, over everything else in the same window. React Native's own Modal and Alert
// aren't on all desktops, or look different on each.

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { Button, s, T, useTheme } from "./ui";

interface Layer { id: number; node: ReactNode }
let layers: Layer[] = [], last = 0;
const listeners = new Set<() => void>();
function set(next: Layer[]) {
  layers = next;
  for (const l of listeners) l();
}
const put = (id: number, node: ReactNode) => set(layers.some((l) => l.id === id) ? layers.map((l) => (l.id === id ? { id, node } : l)) : [...layers, { id, node }]);
const remove = (id: number) => set(layers.filter((l) => l.id !== id));

/** Where they show: last in the window, so over the rest. */
export function Layers() {
  const all = useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => layers);
  return <>{all.map((l) => <View key={l.id} style={StyleSheet.absoluteFill}>{l.node}</View>)}</>;
}

/** The part of React Native's Modal that the app uses. */
export function Modal({ children }: { children?: ReactNode; [other: string]: unknown }) {
  const [id] = useState(() => ++last);
  // An element that's the same as before isn't drawn again, so a page within a page doesn't go round in circles
  useLayoutEffect(() => put(id, children));
  useEffect(() => () => remove(id), [id]);
  return null;
}

function Box({ onAway, children }: { onAway?: (() => void) | undefined; children: ReactNode }) {
  const c = useTheme();
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 20 }}>
      <Pressable accessible={false} focusable={false} style={[StyleSheet.absoluteFill, { backgroundColor: "rgba(0, 0, 0, 0.45)" }]} onPress={onAway} />
      <View style={{ width: "100%", maxWidth: 420, maxHeight: "100%", padding: 20, gap: 12, borderRadius: 14, backgroundColor: c.card, borderWidth: 1, borderColor: c.line }}>{children}</View>
    </View>
  );
}

interface AlertButton { text?: string; style?: string; onPress?: (value?: string) => void }
/** React Native's Alert, drawn by the app. */
export const Alert = {
  alert(title: string, message?: string, buttons: AlertButton[] = [{ text: "OK" }], options?: { onDismiss?: () => void }) {
    const id = ++last;
    const press = (then?: () => void) => () => {
      remove(id);
      then?.();
    };
    const cancel = buttons.find((b) => b.style === "cancel");
    put(id, (
      <Box onAway={press(cancel ? () => cancel.onPress?.() : options?.onDismiss)}>
        <T kind="name">{title}</T>
        {!!message && <ScrollView style={{ flexGrow: 0 }}><T>{message}</T></ScrollView>}
        <View style={[s.row, { justifyContent: "flex-end" }]}>
          {buttons.map((b, i) => <Button key={i} label={b.text ?? "OK"} kind={b === cancel ? "plain" : "primary"} onPress={press(() => b.onPress?.())} />)}
        </View>
      </Box>
    ));
  },
};

type Picked = (event: { type: "set" | "dismissed" }, date?: Date) => void;
/** A date or a time of day, for the date picker's shim. */
export function pickDate({ value, mode, onChange }: { value: Date; mode: "date" | "time"; onChange: Picked }) {
  const id = ++last;
  const done = (date?: Date) => {
    remove(id);
    onChange({ type: date ? "set" : "dismissed" }, date);
  };
  put(id, <Box onAway={() => done()}>{mode === "date" ? <Day from={value} done={done} /> : <Clock from={value} done={done} />}</Box>);
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
function Day({ from, done }: { from: Date; done: (date?: Date) => void }) {
  const c = useTheme();
  const [chosen, setChosen] = useState(from);
  const [month, setMonth] = useState(new Date(from.getFullYear(), from.getMonth(), 1));
  const move = (n: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1));
  // From the Monday on or before the 1st
  const first = 1 - ((month.getDay() + 6) % 7);
  const weeks = Array.from({ length: 6 }, (_, w) => Array.from({ length: 7 }, (_, d) => new Date(month.getFullYear(), month.getMonth(), first + w * 7 + d)));
  return (
    <>
      <View style={[s.row, { justifyContent: "space-between" }]}>
        <Button kind="quiet" label="Before" onPress={() => move(-1)} />
        <T kind="name">{`${MONTHS[month.getMonth()]} ${month.getFullYear()}`}</T>
        <Button kind="quiet" label="After" onPress={() => move(1)} />
      </View>
      <View style={{ flexDirection: "row" }}>{["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((d) => <T key={d} kind="soft" style={{ flex: 1, textAlign: "center" }}>{d}</T>)}</View>
      {weeks.map((week, i) => (
        <View key={i} style={{ flexDirection: "row" }}>
          {week.map((d) => {
            const on = d.toDateString() === chosen.toDateString();
            return (
              <Pressable key={d.getTime()} accessibilityRole="button" accessibilityLabel={`${d.getDate()} ${MONTHS[d.getMonth()]}`} accessibilityState={{ selected: on }} onPress={() => setChosen(d)} style={{ flex: 1, height: 38, alignItems: "center", justifyContent: "center", borderRadius: 8, ...(on ? { backgroundColor: c.accent } : {}) }}>
                <T style={{ color: on ? c.onAccent : d.getMonth() === month.getMonth() ? c.ink : c.soft }}>{String(d.getDate())}</T>
              </Pressable>
            );
          })}
        </View>
      ))}
      <Ends done={done} value={() => chosen} />
    </>
  );
}

function Clock({ from, done }: { from: Date; done: (date?: Date) => void }) {
  const [minutes, setMinutes] = useState(from.getHours() * 60 + from.getMinutes());
  const two = (n: number) => String(n).padStart(2, "0");
  const held = useRef<ReturnType<typeof setInterval> | null>(null);
  const stop = () => held.current && clearInterval(held.current);
  useEffect(() => () => void stop(), []);
  const by = (n: number) => setMinutes((m) => (m + n + 1440) % 1440);
  /** One step, or many while it's held. */
  const step = (label: string, n: number) => (
    <Pressable accessibilityRole="button" accessibilityLabel={`${label} ${n > 0 ? "later" : "earlier"}`} onPress={() => by(n)} onLongPress={() => { stop(); held.current = setInterval(() => by(n), 90); }} onPressOut={stop} style={{ width: 64, height: 40, alignItems: "center", justifyContent: "center" }}>
      <T kind="name">{n > 0 ? "+" : "−"}</T>
    </Pressable>
  );
  const part = (label: string, value: number, n: number) => (
    <View style={{ alignItems: "center" }}>
      {step(label, n)}
      <T style={{ fontSize: 34, lineHeight: 42, fontWeight: "600" }}>{two(value)}</T>
      {step(label, -n)}
    </View>
  );
  return (
    <>
      <T kind="name">Time</T>
      <View style={{ flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 10 }}>
        {part("An hour", Math.floor(minutes / 60), 60)}
        <T style={{ fontSize: 34, lineHeight: 42 }}>:</T>
        {part("Five minutes", minutes % 60, 5)}
      </View>
      <View style={[s.row, { justifyContent: "center" }]}>{["09:00", "12:00", "18:00", "21:00"].map((t) => <Button key={t} label={t} onPress={() => setMinutes(Number(t.slice(0, 2)) * 60)} />)}</View>
      <Ends done={done} value={() => new Date(from.getFullYear(), from.getMonth(), from.getDate(), Math.floor(minutes / 60), minutes % 60)} />
    </>
  );
}

const Ends = ({ done, value }: { done: (date?: Date) => void; value: () => Date }) => (
  <View style={[s.row, { justifyContent: "flex-end" }]}>
    <Button label="Cancel" onPress={() => done()} />
    <Button kind="primary" label="OK" onPress={() => done(value())} />
  </View>
);
