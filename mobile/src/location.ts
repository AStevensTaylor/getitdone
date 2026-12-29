import * as Location from "expo-location";

export interface Position { lat: number; lon: number; accuracy: number }

/** Where this phone is. Pretend locations from developer tools are refused. */
export async function position(): Promise<Position> {
  const { granted } = await Location.requestForegroundPermissionsAsync();
  if (!granted) throw new Error("Allow location for this app in Android's settings, then try again.");
  const stop = new Promise<never>((_, fail) => setTimeout(() => fail(new Error("Your phone can't tell where you are right now. Try again near a window or outside.")), 20_000));
  const { coords, mocked } = await Promise.race([Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }), stop]);
  if (mocked) throw new Error("Your phone is using a pretend location. Turn that off in the developer settings.");
  return { lat: coords.latitude, lon: coords.longitude, accuracy: coords.accuracy ?? 1000 };
}
