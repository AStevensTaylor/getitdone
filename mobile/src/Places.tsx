import { useRef, useState } from "react";
import { View } from "react-native";
import { WebView } from "react-native-webview";
import { api, setState, snapshot } from "./data";
import { position } from "./location";
import type { State } from "./model";
import { Button, Field, Page, s, T, useTheme } from "./ui";

interface Found { name: string; lat: number; lon: number }

/** Pick a place by moving the map under a pin. The map is a page of the server's, so phones never contact a map service. */
export function AddPlace({ onClose }: { onClose: (id?: string) => void }) {
  const c = useTheme();
  const map = useRef<WebView<object>>(null);
  const [name, setName] = useState("");
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Found[]>([]);
  const [centre, setCentre] = useState<{ lat: number; lon: number; zoom: number } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const goTo = (at: { lat: number; lon: number }) => map.current?.injectJavaScript(`goTo(${Number(at.lat)}, ${Number(at.lon)}); true;`);
  const work = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  const find = () => work(async () => {
    if (!query.trim()) return;
    const r = await api<{ found: Found[] }>("GET", `find?q=${encodeURIComponent(query.trim())}`);
    setFound(r.found);
    if (!r.found.length) setError("Nothing found. Try a postcode, or move the map yourself.");
  });
  const save = () => work(async () => {
    if (!name.trim()) throw new Error("Give the place a name.");
    if (!centre || centre.zoom < 14) throw new Error("Zoom in on the place first, or search for it.");
    const state = await api<State>("POST", "places", { name: name.trim(), lat: centre.lat, lon: centre.lon });
    setState(state);
    onClose(state.places.find((p) => p.name === name.trim())?.id);
  });
  return (
    <Page title="Add a place" onClose={() => onClose()} footer={<Button kind="primary" label="Add" busy={busy} onPress={() => void save()} />}>
      <Field label="Name" value={name} onChangeText={setName} maxLength={60} placeholder="Gym" />
      <Field label="Find an address or postcode" value={query} onChangeText={setQuery} maxLength={200} returnKeyType="search" onSubmitEditing={() => void find()} />
      <View style={[s.row, { marginBottom: 10 }]}>
        <Button label="Find" disabled={busy} onPress={() => void find()} />
        <Button label="Use where I am now" disabled={busy} onPress={() => void work(async () => goTo(await position()))} />
      </View>
      {found.map((f, i) => <View key={i} style={{ marginBottom: 6 }}><Button label={f.name} onPress={() => { setFound([]); goTo(f); }} /></View>)}
      <View style={{ height: 340, borderRadius: 12, borderWidth: 1, borderColor: c.line, overflow: "hidden" }}>
        <WebView<object> ref={map} source={{ uri: `${snapshot().server}/map.html` }} nestedScrollEnabled originWhitelist={["https://*", "http://*"]} onMessage={(e) => setCentre(JSON.parse(e.nativeEvent.data) as { lat: number; lon: number; zoom: number })} onError={() => setError("The map needs a connection to your server.")} />
      </View>
      <T kind="soft" style={{ marginTop: 8 }}>Move the map until the pin is on the place. Anywhere in the circle counts as there.</T>
      {!!error && <T kind="error" style={{ marginTop: 10 }}>{error}</T>}
    </Page>
  );
}
