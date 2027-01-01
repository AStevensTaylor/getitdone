import { useRef, useState } from "react";
import { View } from "react-native";
import { canStart, choose, type Choice as Chosen, type Situation } from "./choose";
import { api, snapshot } from "./data";
import { Button, Choice, Field, Linked, Page, T } from "./ui";
import { timeZone } from "./when";

/** What has been turned down, and when that last happened. The next sitting starts afresh, even if the app stayed open. */
const turnedDown = { ids: new Set<string>(), at: 0 };
const SITTING = 2 * 3_600_000;

type Answer = { title: string; why: string; choice: Chosen | null; unread: boolean; again: boolean };

/** Asks the server for one task to do now, or picks one here by the same rules it falls back on. */
export function Now({ onClose, onShow }: { onClose: () => void; onShow: (id: string) => void }) {
  const [minutes, setMinutes] = useState<number | null>(null);
  const [energy, setEnergy] = useState<Situation["energy"]>(null);
  const [words, setWords] = useState("");
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const opened = useRef(false);
  if (!opened.current) {
    opened.current = true;
    if (Date.now() - turnedDown.at > SITTING) turnedDown.ids.clear();
  }

  const ask = async () => {
    setBusy(true);
    const { state, view, offline } = snapshot();
    const able = view!.open.filter((t) => canStart(t));
    const tasks = able.filter((t) => !turnedDown.ids.has(t.id));
    const note = words.trim();
    let choice: (Chosen & { by?: string }) | null = null;
    if (tasks.length && !offline) {
      // Tasks that are finished here, with that still on its way, aren't to be offered either
      const not = state!.open.map((t) => t.id).filter((id) => !tasks.some((t) => t.id === id));
      choice = await api<Chosen & { by: string }>("POST", "now", { minutes, energy, note, not, timeZone: timeZone() }).catch(() => null);
    }
    if (!tasks.some((t) => t.id === choice?.id)) choice = choose(tasks, { minutes, energy });
    const task = tasks.find((t) => t.id === choice?.id);
    setAnswer({
      title: task?.title ?? (able.length ? "That was everything." : "Nothing can be started right now."),
      why: choice?.why ?? (able.length ? "You've been through all the tasks you can start now." : ""),
      choice, unread: Boolean(choice && note && choice.by !== "model"), again: !choice && able.length > 0,
    });
    setBusy(false);
  };

  if (!answer) {
    return (
      <Page title="What should I do now?" onClose={onClose} footer={<Button kind="primary" label={busy ? "Choosing…" : "Choose for me"} busy={busy} onPress={() => void ask()} />}>
        <Choice<number | null> label="How long have you got?" value={minutes} onChange={setMinutes} options={[[10, "10 minutes"], [20, "20 minutes"], [60, "An hour"], [180, "Longer"]]} />
        <Choice<Situation["energy"]> label="How are you feeling?" value={energy} onChange={setEnergy} options={[["tired", "Tired"], ["normal", "Normal"], ["full", "Full of energy"]]} />
        <Field label="Or say it in your own words" value={words} onChangeText={setWords} multiline maxLength={500} placeholder="20 minutes and I'm tired, not at home" />
      </Page>
    );
  }
  const { choice } = answer;
  return (
    <Page
      title="What should I do now?"
      onClose={onClose}
      footer={
        <>
          {choice && <Button label={busy ? "Choosing…" : "Something else"} busy={busy} onPress={() => { turnedDown.ids.add(choice.id); turnedDown.at = Date.now(); void ask(); }} />}
          {choice && <Button kind="primary" label="Do this one" disabled={busy} onPress={() => onShow(choice.id)} />}
          {answer.again && <Button label="Go through them again" busy={busy} onPress={() => { turnedDown.ids.clear(); void ask(); }} />}
        </>
      }
    >
      <View accessibilityLiveRegion="polite" style={{ gap: 10 }}>
        <T style={{ fontSize: 20, lineHeight: 27, fontWeight: "700" }}><Linked>{answer.title}</Linked></T>
        {!!answer.why && <T>{answer.why}</T>}
        {choice && <T><T style={{ fontWeight: "700" }}>Start with: </T><Linked>{choice.first}</Linked></T>}
        {answer.unread && <T kind="soft">What you wrote couldn't be read this time, so this goes by the due times and what you picked.</T>}
      </View>
    </Page>
  );
}
