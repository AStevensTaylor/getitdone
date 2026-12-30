import { useEffect, useState, type ComponentType } from "react";
import { AppRegistry, Text, View } from "react-native";
import { fillInDates } from "./dates";
import { info, shots, start } from "./host";

/** Loads the app once what it keeps has been read. */
function Main() {
  const [App, setApp] = useState<{ it: ComponentType } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    void start().then(() => {
      fillInDates(info.timeZone);
      shots.sweep(Date.now());
      setApp({ it: (require("./src/App") as { App: ComponentType }).App });
    }).catch((e: Error) => setError(e.message));
  }, []);
  if (App) return <App.it />;
  return <View style={{ padding: 24 }}>{!!error && <Text>{`GetItDone couldn't start: ${error}`}</Text>}</View>;
}
AppRegistry.registerComponent("GetItDone", () => Main);
