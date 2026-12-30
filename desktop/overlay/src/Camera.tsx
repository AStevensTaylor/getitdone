// Proof from a computer: a picture of the screen, or a photo that's there already. Photos of your work are for the
// phone, so this has no camera.

import { useState } from "react";
import { Dimensions, Image, PixelRatio, View } from "react-native";
import * as Crypto from "expo-crypto";
import { info, Native, shots, uriOf, type Picture } from "../host";
import type { Shot } from "./data";
import { Button, Page, T } from "./ui";

const LONG_SIDE = 1600;
/** For a screen, whose text would be too small to read at that. */
const LONG_SCREEN = 2560;
const LABELS = { screen: "Capture the screen", pick: "Capture a window or area" };

export function isScreenshot({ fileName, mimeType, width, height }: { fileName?: string | null; mimeType?: string; width: number; height: number }): boolean {
  if (/screen.?shot|screen.?capture/i.test(fileName ?? "")) return true;
  const screen = Dimensions.get("screen");
  const sides = [screen.width, screen.height].map((n) => Math.round(n * PixelRatio.get())).sort((a, b) => a - b);
  return mimeType === "image/png" && [width, height].sort((a, b) => a - b).every((n, i) => Math.abs(n - sides[i]!) <= 2);
}

export function Camera({ title, cameraOnly, onUse, onClose }: { title: string; cameraOnly: boolean; onUse: (shot: Shot) => void; onClose: () => void }) {
  const [shot, setShot] = useState<Shot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const get = async (how: "screen" | "pick" | "file") => {
    setBusy(true);
    setError("");
    try {
      // One that's older was for a task that wasn't added after all
      shots.sweep(Date.now() - 24 * 3_600_000);
      const path = shots.add(Crypto.randomUUID());
      const got = how === "file" ? await Native.pick(path, LONG_SIDE) : await Native.capture(how, path, LONG_SCREEN);
      if (got !== null) {
        const { name, type, width, height } = JSON.parse(got) as Picture;
        setShot({ uri: uriOf(path), source: how !== "file" || isScreenshot({ fileName: name, mimeType: type, width, height }) ? "screenshot" : "existing", at: Date.now() });
      }
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  const drop = () => {
    if (shot) shots.remove(shot.uri);
    setShot(null);
  };
  if (cameraOnly) return <Page title={title} onClose={onClose}><T>This task only takes photos from a camera in the app. Take it on your phone.</T></Page>;
  return (
    <Page
      title={title}
      onClose={() => { drop(); onClose(); }}
      footer={shot ? <><Button label="Try again" onPress={drop} /><Button kind="primary" label={shot.source === "screenshot" ? "Use screenshot" : "Use photo"} onPress={() => onUse(shot)} /></> : undefined}
    >
      {shot ? (
        <Image source={{ uri: shot.uri }} style={{ width: "100%", aspectRatio: 16 / 10, borderRadius: 12, backgroundColor: "#000" }} resizeMode="contain" accessibilityLabel={shot.source === "screenshot" ? "The screenshot" : "The photo you chose"} />
      ) : (
        <View style={{ gap: 10 }}>
          <T style={{ marginBottom: 6 }}>For work on this computer, show the screen. This window hides while the screen it's on is captured, and the picture is labelled as a screenshot.</T>
          {info.captures.map((how, i) => <Button key={how} kind={i ? "plain" : "primary"} label={LABELS[how]} disabled={busy} onPress={() => void get(how)} />)}
          <Button label="Choose a photo" disabled={busy} onPress={() => void get("file")} />
        </View>
      )}
      {!!error && <T kind="error" style={{ marginTop: 10 }}>{error}</T>}
    </Page>
  );
}
