import { View, type ViewProps } from "react-native";

/** Windows have no notches. */
export const SafeAreaProvider = (props: ViewProps) => <View {...props} style={[{ flex: 1 }, props.style]} />;
export const SafeAreaView = View;
