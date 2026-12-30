// What comes in from outside the app: text and pictures shared from other apps, and links, such as the widget's.
// Links only open a page. Something shared fills in a new task, which is saved only once the person has checked it.

import * as Crypto from "expo-crypto";
import { useEffect, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from "react";
import { AccessibilityInfo, ScrollView, View } from "react-native";
import Incoming, { type Incoming as Item } from "../modules/incoming";
import { isScreenshot } from "./Camera";
import type { Shot } from "./data";
import { s, useTheme } from "./ui";

const LONGEST = 2000;

/** What to fill a new task in with. */
export interface Start {
  id: string;
  words: string;
  photo: Shot | null;
  /** What couldn't be used, and why. */
  note: string;
  /** There's something to plan from. */
  plan: boolean;
}

function startFrom(item: Item, cameraOnly: boolean): Start {
  const notes: string[] = [];
  let words = item.text ?? "";
  if (words.length > LONGEST) {
    // Not halfway through an emoji
    words = words.slice(0, LONGEST).replace(/[\uD800-\uDBFF]$/, "");
    notes.push("That was too long, so only the first 2,000 characters are here.");
  }
  if (item.problem) notes.push(item.problem);
  let photo: Shot | null = null;
  if (item.picture && cameraOnly) notes.push("Your settings only accept photos taken in the app, so the picture wasn't added. You can take one here instead.");
  else if (item.picture) photo = { uri: item.picture.uri, source: isScreenshot(item.picture) ? "screenshot" : "existing", at: Date.now() };
  return { id: item.id, words, photo, note: notes.join(" "), plan: Boolean(words || photo) };
}

/** Whether something is waiting until the app is connected to a server. */
export function useWaitingShare(): boolean {
  const [waiting, setWaiting] = useState(() => Incoming.peek()?.page === "share");
  useEffect(() => {
    const sub = Incoming.addListener("incoming", () => setWaiting(Incoming.peek()?.page === "share"));
    return () => sub.remove();
  }, []);
  return waiting;
}

/** Call `onItem` with each thing that comes in, including what came before the app was ready. */
function useIncoming(onItem: (item: Item) => void) {
  const latest = useRef(onItem);
  latest.current = onItem;
  useEffect(() => {
    const take = () => {
      const item = Incoming.take();
      if (item) latest.current(item);
    };
    const sub = Incoming.addListener("incoming", take);
    take();
    return () => sub.remove();
  }, []);
}

/** The new tasks to show, one over the other so that nothing half written is lost, and the task to go to. */
export function useStarts({ cameraOnly, adding, has, onTask }: { cameraOnly: boolean; adding: boolean; has: (taskId: string) => boolean; onTask: () => void }) {
  const [starts, setStarts] = useState<Start[]>([]);
  const [target, setTarget] = useState<{ id: string; taskId: string } | null>(null);
  const [gone, setGone] = useState(false);
  const goTo = (taskId: string) => setTarget({ id: Crypto.randomUUID(), taskId });
  useIncoming((item) => {
    if (item.page === "task") {
      goTo(item.taskId!);
      setGone(!has(item.taskId!));
      onTask();
    } else if (item.page === "share") setStarts((all) => [...all, startFrom(item, cameraOnly)]);
    else if (!adding) setStarts((all) => (all.length ? all : [startFrom(item, cameraOnly)]));
  });
  return { starts, close: (id: string) => setStarts((all) => all.filter((x) => x.id !== id)), goTo, target, gone, dismiss: () => setGone(false) };
}

/** Around a card. When a link or another page asks for its task, the list moves to it, and it's outlined for a moment. */
export function Spot({ wanted, list, content, children }: { wanted: string | null; list: RefObject<ComponentRef<typeof ScrollView> | null>; content: RefObject<ComponentRef<typeof View> | null>; children: ReactNode }) {
  const c = useTheme();
  const box = useRef<ComponentRef<typeof View>>(null);
  const [lit, setLit] = useState(false);
  useEffect(() => {
    if (!wanted) return;
    setLit(true);
    const go = setTimeout(() => {
      if (!box.current || !content.current) return;
      box.current.measureLayout(content.current, (_x, y) => list.current?.scrollTo({ y: Math.max(0, y - 12), animated: true }));
    }, 100);
    // Once any page over the list has gone
    const focus = setTimeout(() => box.current && AccessibilityInfo.sendAccessibilityEvent(box.current, "focus"), 600);
    const off = setTimeout(() => setLit(false), 2500);
    return () => {
      clearTimeout(go);
      clearTimeout(focus);
      clearTimeout(off);
    };
  }, [wanted]);
  return (
    <View ref={box}>
      {children}
      {lit && <View pointerEvents="none" style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: s.card.marginBottom, borderWidth: 2, borderColor: c.accent, borderRadius: s.card.borderRadius }} />}
    </View>
  );
}
