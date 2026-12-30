// What this build runs on: a computer. The phone's copy is in mobile/src.

import { useState } from "react";
import { info, Native } from "../host";
import { T, Tick } from "./ui";

export const computer: boolean = true;
export const device: string = "computer";

export function ComputerSettings() {
  const [on, setOn] = useState(info.startsAtLogin);
  const [error, setError] = useState("");
  if (on === null) return null;
  const set = (next: boolean) => {
    setOn(next);
    setError("");
    Native.startAtLogin(next).then(() => void (info.startsAtLogin = next), (e: Error) => { setOn(!next); setError(e.message); });
  };
  return (
    <>
      <Tick label="Open when I sign in" checked={on} onChange={set} />
      <T kind="soft">Reminders only come while the app is open. It stays open in the background when you close its window.</T>
      {!!error && <T kind="error">{error}</T>}
    </>
  );
}
