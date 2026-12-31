import { CameraView, useCameraPermissions, type CameraType } from "expo-camera";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { useRef, useState } from "react";
import { Image, View } from "react-native";
import { Dimensions, PixelRatio } from "react-native";
import VolumeKeys from "../modules/volume-keys";
import type { Shot } from "./data";
import type { Source } from "./model";
import { Button, Page, T } from "./ui";

const LONG_SIDE = 1600;

/** Shrink a picture to what the model needs. Writing it again also drops its location and other details. */
async function shrink(uri: string, width: number, height: number): Promise<string> {
  const edit = ImageManipulator.manipulate(uri);
  if (Math.max(width, height) > LONG_SIDE) edit.resize(width > height ? { width: LONG_SIDE } : { height: LONG_SIDE });
  return (await (await edit.renderAsync()).saveAsync({ compress: 0.88, format: SaveFormat.JPEG })).uri;
}

export function isScreenshot({ fileName, mimeType, width, height }: Pick<ImagePicker.ImagePickerAsset, "fileName" | "mimeType" | "width" | "height">): boolean {
  if (/screen.?shot|screen.?capture/i.test(fileName ?? "")) return true;
  const screen = Dimensions.get("screen");
  const sides = [screen.width, screen.height].map((n) => Math.round(n * PixelRatio.get())).sort((a, b) => a - b);
  return mimeType === "image/png" && [width, height].sort((a, b) => a - b).every((n, i) => Math.abs(n - sides[i]!) <= 2);
}

export function Camera({ title, cameraOnly, onUse, onClose }: { title: string; cameraOnly: boolean; onUse: (shot: Shot) => void; onClose: () => void }) {
  const [permission, ask] = useCameraPermissions();
  const [facing, setFacing] = useState<CameraType>("back");
  const [shot, setShot] = useState<Shot | null>(null);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const camera = useRef<CameraView>(null);
  const working = useRef(false);

  const work = async (get: () => Promise<Shot | null>) => {
    // Both volume keys at once come before the screen shows it's busy
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError("");
    try {
      const got = await get();
      if (got) setShot(got);
    } catch {
      setError("That photo couldn't be used. Try another.");
    }
    working.current = false;
    setBusy(false);
  };
  const take = () =>
    work(async () => {
      const at = Date.now();
      const p = await camera.current!.takePictureAsync({ quality: 1, shutterSound: false });
      return { uri: await shrink(p.uri, p.width, p.height), source: "camera", at };
    });
  const pick = () =>
    work(async () => {
      const { assets } = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 1 });
      const a = assets?.[0];
      if (!a) return null;
      const source: Source = isScreenshot(a) ? "screenshot" : "existing";
      return { uri: await shrink(a.uri, a.width, a.height), source, at: Date.now() };
    });

  return (
    <Page
      title={title}
      onClose={onClose}
      footer={
        shot ? (
          <>
            <Button label="Try again" onPress={() => { setReady(false); setShot(null); }} />
            <Button kind="primary" label="Use photo" onPress={() => onUse(shot)} />
          </>
        ) : (
          <>
            {!cameraOnly && <Button label="Choose a photo" onPress={pick} disabled={busy} />}
            {permission?.granted && <Button label="Flip" onPress={() => setFacing(facing === "back" ? "front" : "back")} disabled={busy} />}
            {permission?.granted && <Button kind="primary" label="Take" onPress={take} busy={busy} disabled={!ready} />}
          </>
        )
      }
    >
      {/* Also there once the photo is taken, so that a key that's still held doesn't change the volume */}
      {permission?.granted && <VolumeKeys onPress={() => { if (ready && !shot) void take(); }} />}
      <View style={{ aspectRatio: 3 / 4, borderRadius: 12, overflow: "hidden", backgroundColor: "#000" }}>
        {shot ? (
          <Image source={{ uri: shot.uri }} style={{ flex: 1 }} resizeMode="contain" accessibilityLabel="The photo you took" />
        ) : (
          permission?.granted && <CameraView ref={camera} style={{ flex: 1 }} facing={facing} onCameraReady={() => setReady(true)} />
        )}
      </View>
      {permission && !permission.granted && (
        <View style={{ gap: 10, marginTop: 12 }}>
          <T>The app needs the camera to take photos of your work.</T>
          {permission.canAskAgain ? <Button kind="primary" label="Allow the camera" onPress={() => void ask()} /> : <T kind="soft">Allow it in Android's settings for this app.</T>}
        </View>
      )}
      {!!error && <T kind="error" style={{ marginTop: 10 }}>{error}</T>}
    </Page>
  );
}
