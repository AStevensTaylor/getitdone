import { StatusBar } from "expo-status-bar";
import { createContext, useContext, type ReactNode } from "react";
import { ActivityIndicator, Alert, KeyboardAvoidingView, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, useColorScheme, View, type AccessibilityActionEvent, type TextInputProps, type TextProps } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { Layers, Modal } from "./layers";
import { split } from "./links";

const light = { bg: "#faf8f5", card: "#ffffff", ink: "#211d18", soft: "#6b6359", line: "#e3ddd4", accent: "#a84f05", onAccent: "#ffffff", good: "#27703f", bad: "#b3261e", wait: "#f6ecdc" };
const dark: typeof light = { bg: "#171411", card: "#221e1a", ink: "#f1ece5", soft: "#aaa095", line: "#3a342d", accent: "#f0a04b", onAccent: "#231300", good: "#7fcf97", bad: "#ff9c92", wait: "#33291b" };
const Theme = createContext(light);
export const useTheme = () => useContext(Theme);

export function Root({ children }: { children: ReactNode }) {
  const scheme = useColorScheme();
  return (
    <SafeAreaProvider>
      <Theme.Provider value={scheme === "dark" ? dark : light}>
        <StatusBar style="auto" />
        {children}
        <Layers />
      </Theme.Provider>
    </SafeAreaProvider>
  );
}

type Kind = "title" | "heading" | "name" | "body" | "soft" | "error" | "good";
export function T({ kind = "body", style, ...props }: TextProps & { kind?: Kind }) {
  const c = useTheme();
  const colour = kind === "soft" ? c.soft : kind === "error" ? c.bad : kind === "good" ? c.good : c.ink;
  return <Text {...props} accessibilityRole={kind === "title" || kind === "heading" ? "header" : props.accessibilityRole} style={[text[kind], { color: colour }, style]} />;
}
const text = StyleSheet.create({
  title: { fontSize: 22, fontWeight: "700" },
  heading: { fontSize: 16, fontWeight: "700", marginTop: 20, marginBottom: 8 },
  name: { fontSize: 17, fontWeight: "700" },
  body: { fontSize: 16, lineHeight: 23 },
  soft: { fontSize: 14, lineHeight: 20 },
  error: { fontSize: 15, lineHeight: 21 },
  good: { fontSize: 16, lineHeight: 23 },
});

const openLink = (url: string) => void Linking.openURL(url).catch(() => Alert.alert("That link couldn't be opened", url));
/** What someone wrote, with its web addresses as links. Goes inside a text. */
export function Linked({ children }: { children: string }) {
  const c = useTheme();
  return split(children).map((part, i) => (part.url ? <Text key={i} accessibilityRole="link" onPress={() => openLink(part.url!)} style={{ color: c.accent, textDecorationLine: "underline" }}>{part.text}</Text> : part.text));
}

export function Button({ label, onPress, kind = "plain", disabled, busy }: { label: string; onPress: () => void; kind?: "primary" | "plain" | "quiet"; disabled?: boolean | undefined; busy?: boolean }) {
  const c = useTheme();
  const colour = kind === "primary" ? c.onAccent : kind === "quiet" ? c.soft : c.ink;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: Boolean(disabled || busy), busy: Boolean(busy) }}
      disabled={disabled || busy}
      onPress={onPress}
      android_ripple={{ color: c.line }}
      style={[s.button, kind === "quiet" ? s.quiet : { borderColor: kind === "primary" ? c.accent : c.line, backgroundColor: kind === "primary" ? c.accent : c.card }, (disabled || busy) && { opacity: 0.6 }]}
    >
      {busy && <ActivityIndicator size="small" color={colour} />}
      <Text style={{ color: colour, fontSize: 16, fontWeight: kind === "primary" ? "700" : "400" }}>{label}</Text>
    </Pressable>
  );
}

export function Field({ label, style, ...props }: TextInputProps & { label: string }) {
  const c = useTheme();
  return (
    <View style={s.field}>
      <T kind="soft">{label}</T>
      <TextInput accessibilityLabel={label} placeholderTextColor={c.soft} {...props} style={[s.input, { borderColor: c.line, backgroundColor: c.card, color: c.ink }, props.multiline && { minHeight: 72, textAlignVertical: "top" }, style]} />
    </View>
  );
}

/** Pick one of a few. */
export function Choice<V>({ label, value, options, onChange }: { label: string; value: V; options: ReadonlyArray<readonly [V, string]>; onChange: (v: V) => void }) {
  const c = useTheme();
  return (
    <View style={s.field} accessibilityRole="radiogroup" accessibilityLabel={label}>
      <T kind="soft">{label}</T>
      <View style={s.chips}>
        {options.map(([v, name]) => (
          <Pressable key={String(v)} accessibilityRole="radio" accessibilityState={{ checked: v === value }} onPress={() => onChange(v)} style={[s.chip, { borderColor: v === value ? c.accent : c.line, backgroundColor: v === value ? c.accent : c.card }]}>
            <Text style={{ color: v === value ? c.onAccent : c.ink, fontSize: 15 }}>{name}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

export function Tick({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const c = useTheme();
  // A screen reader takes the whole row as one thing, so it gets the links as actions of it
  const links = [...new Set(split(label).flatMap((p) => p.url ?? []))];
  const actions = links.length > 0 && { accessibilityActions: links.map((url) => ({ name: url, label: `Open ${url}` })), onAccessibilityAction: (e: AccessibilityActionEvent) => openLink(e.nativeEvent.actionName) };
  return (
    <Pressable {...actions} accessibilityRole="checkbox" accessibilityState={{ checked, disabled: Boolean(disabled) }} disabled={disabled} onPress={() => onChange(!checked)} style={s.tick}>
      <View style={[s.box, { borderColor: checked ? c.accent : c.soft, backgroundColor: checked ? c.accent : "transparent" }, disabled && { opacity: 0.6 }]}>{checked && <Text style={{ color: c.onAccent, fontWeight: "700", lineHeight: 20 }}>✓</Text>}</View>
      <Text style={{ flex: 1, color: checked ? c.soft : c.ink, fontSize: 16, lineHeight: 22 }}><Linked>{label}</Linked></Text>
    </Pressable>
  );
}

/** A full page over the list. */
export function Page({ title, onClose, children, footer }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  const c = useTheme();
  return (
    <Modal visible animationType="slide" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <SafeAreaProvider>
       <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
          <View style={[s.bar, { borderColor: c.line }]}>
            <T kind="title" style={{ flex: 1 }}>{title}</T>
            <Button kind="quiet" label="Close" onPress={onClose} />
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.page}>{children}</ScrollView>
          {footer && <View style={[s.footer, { borderColor: c.line }]}>{footer}</View>}
        </SafeAreaView>
       </KeyboardAvoidingView>
      </SafeAreaProvider>
    </Modal>
  );
}

export const s = StyleSheet.create({
  button: { minHeight: 46, paddingHorizontal: 16, paddingVertical: 10, borderWidth: 1, borderRadius: 10, flexDirection: "row", gap: 8, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  quiet: { borderColor: "transparent", paddingHorizontal: 10 },
  field: { gap: 6, marginBottom: 16 },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, minHeight: 46 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { minHeight: 42, justifyContent: "center", paddingHorizontal: 14, borderWidth: 1, borderRadius: 21 },
  tick: { flexDirection: "row", gap: 12, minHeight: 44, alignItems: "center" },
  box: { width: 24, height: 24, borderWidth: 2, borderRadius: 6, alignItems: "center", justifyContent: "center" },
  bar: { flexDirection: "row", alignItems: "center", paddingLeft: 16, paddingRight: 6, paddingVertical: 6, borderBottomWidth: 1 },
  page: { padding: 16, paddingBottom: 48 },
  footer: { flexDirection: "row", justifyContent: "flex-end", gap: 8, padding: 12, borderTopWidth: 1 },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  card: { borderWidth: 1, borderRadius: 14, padding: 14, marginBottom: 10, gap: 6 },
  banner: { borderRadius: 10, padding: 12, marginBottom: 10, gap: 8 },
});
