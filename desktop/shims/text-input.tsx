// A text field that keeps what was typed itself. What a page gets from its owner arrives a moment later (see Modal in
// layers.tsx), and React Native's own field would take each letter back until then, and lose the cursor's place.

import { useLayoutEffect, useRef, useState } from "react";
import { TextInput as Native, type TextInputProps } from "react-native";

export function TextInput({ value, onChangeText, ...props }: TextInputProps) {
  const [text, setText] = useState(value);
  /** What was typed, and hasn't come back as the value yet. */
  const typed = useRef<string[]>([]);
  useLayoutEffect(() => {
    const at = typed.current.indexOf(value ?? "");
    if (at >= 0) return void typed.current.splice(0, at + 1);
    // Not from here
    typed.current = [];
    setText(value);
  }, [value]);
  return (
    <Native
      {...props}
      {...(value === undefined ? {} : { value: text })}
      onChangeText={(next) => {
        typed.current.push(next);
        setText(next);
        onChangeText?.(next);
      }}
    />
  );
}
