import { Linking, View } from "react-native";
import { snapshot } from "./data";
import { Button, Page, T } from "./ui";

/** Picking a place needs a map, which this app doesn't have. */
export function AddPlace({ onClose }: { onClose: (id?: string) => void }) {
  return (
    <Page title="Add a place" onClose={() => onClose()}>
      <T>Add places on your phone, or in the web app under Settings. They show up here too.</T>
      <View style={{ alignItems: "flex-start", marginTop: 12 }}><Button label="Open the web app" onPress={() => void Linking.openURL(snapshot().server)} /></View>
    </Page>
  );
}
