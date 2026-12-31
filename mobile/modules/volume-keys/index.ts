import { requireNativeView } from "expo";

/** While this is on screen, the volume keys call `onPress` and leave the volume alone. Holding one down counts once. */
export default requireNativeView<{ onPress: () => void }>("VolumeKeys");
