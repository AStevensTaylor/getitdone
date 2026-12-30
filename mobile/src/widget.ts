// What the home screen widget shows. It draws itself without the app running, from the little that's kept for it here.

import kv from "expo-sqlite/kv-store";
import Widget from "../modules/widget";
import type { State } from "./model";

/** Plenty for the few it shows and for counting what's left over the next days. */
const MOST = 100;
const HIDE = "widgetHidesNames";

export const widgetNames = () => kv.getItemSync(HIDE) === null;
export function setWidgetNames(show: boolean, view: State | null): void {
  if (show) kv.removeItemSync(HIDE);
  else kv.setItemSync(HIDE, "1");
  showOnWidget(view);
}

let last = "";
/** Keep the widget the same as the list: null when the app isn't connected to a server. */
export function showOnWidget(view: State | null): void {
  const names = widgetNames();
  // The list is in order of due time already. A task whose photo is being checked needs nothing more for now.
  const tasks = view?.open
    .filter((t) => !t.after || t.after.check?.verdict === "fail")
    .slice(0, MOST)
    .map((t) => ({ id: t.id, title: names ? t.title : null, due: t.due && Date.parse(t.due) }));
  const next = JSON.stringify(tasks ? { tasks } : {});
  if (next === last) return;
  try {
    Widget.show(next);
    last = next;
  } catch (e) {
    console.warn("Widget:", e);
  }
}
